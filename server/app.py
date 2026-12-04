"""
Data-donation submission endpoint for the Universal Data Donor.

Receives donation packages POSTed by the frontend at /datadonation/submit,
gates them behind a server-verified Cloudflare Turnstile challenge + per-IP rate
limiting + a payload-size cap + a free-disk guard + strict payload validation
(see validation.py), and stores accepted donations in a SQLite database.
A donation that names a study (`studyId`) must also satisfy that study's limits
(see studies.py) and is only accepted when DONATION_PUBLIC_KEY is set.

Config via environment (all optional; safe test defaults for local dev):
  DONATION_DB       Path to the SQLite file (default ./donations.sqlite)
  TURNSTILE_SECRET  Cloudflare Turnstile secret. Defaults to Cloudflare's
                    "always passes" TEST secret so the flow works before you
                    provision real keys. MUST be set to the real secret in prod.
  TURNSTILE_ACTION  Optional. If set, siteverify's echoed `action` must equal it
                    (the widget sends action="donate"). Unset = don't check.
  TURNSTILE_HOSTNAMES  Optional comma-separated allow-list. If set, siteverify's
                    `hostname` must be one of them (e.g. iemabot.surrey.ac.uk).
                    Unset = don't check.
  IP_SALT           Salt for hashing client IPs (we store a salted hash, never
                    the raw IP). Set to a long random string in prod.
  MAX_BYTES         Max request body size (default 25 MiB).
  RATE_MAX          Max accepted submissions per IP per window (default 5).
  RATE_WINDOW       Rate-limit window in seconds (default 3600).
  STORAGE_BACKEND   sqlite (default) or mysql. With mysql, donations go to the MySQL server
                    configured below (schema: mysql_schema.sql); only ciphertext is ever
                    stored there, so it requires REQUIRE_ENCRYPTION=1 and DONATION_PUBLIC_KEY.
  MYSQL_HOST, MYSQL_PORT (3306), MYSQL_DATABASE, MYSQL_USER
                    Where and as whom. The account needs only SELECT and INSERT on the two
                    datadonation_* tables.
  MYSQL_PASSWORD / MYSQL_PASSWORD_FILE
                    The password, or a file holding it (the file wins).
  MYSQL_SSL_MODE    required (default: encrypted, certificate not verified), verify-ca,
                    verify-full (also checks the host name) or off (tests only).
  MYSQL_CA_FILE     CA bundle for verify-*; defaults to the system store.
  ACCEPT_PLAINTEXT  Default 1. Set to 0 once browser-side encryption is on for every
                    platform (general.encryptInBrowser in the platform configs) to refuse
                    plaintext donations, so nothing can bypass it.
  MIN_FREE_BYTES    Refuse donations (and report unhealthy) when the data volume has
                    less than this much free space, counting twice the incoming body
                    (default 2 GiB). Fails closed if the volume cannot be inspected.
  MAX_DB_BYTES      Optional cap on the SQLite file size; 0 = no cap (default).
  DONATION_PUBLIC_KEY  Base64 X25519 public key. When set, every donation payload
                    is stored sealed-box encrypted ("enc:v1:..."); only the offline
                    private key can read it (see donation_crypto.py). Unset = plaintext.
  REQUIRE_ENCRYPTION   Set to 1 to refuse to start without DONATION_PUBLIC_KEY.
  XFF_TRUSTED_HOPS  How many entries, counted from the RIGHT of X-Forwarded-For,
                    were appended by proxies we trust (Caddy and anything in
                    front of it that Caddy trusts). The client IP is the entry
                    just left of those. Default 0 = take the rightmost entry
                    (the address Caddy itself saw), which a client can never
                    spoof. Raise to 1 once Caddy `trusted_proxies` is set to the
                    upstream gateway so real client IPs reach this app.

The Turnstile token must arrive in the `CF-Turnstile-Response` header so it can
be verified BEFORE the (up to MAX_BYTES) JSON body is read and parsed.
"""

import os
import json
import time
import hmac
import shutil
import hashlib
import sqlite3
import threading
import datetime
import urllib.parse
import urllib.request

from flask import Flask, request, jsonify

from donation_crypto import encrypt_payload
from storage import DuplicateSubmission, SqliteStore, StorageError, mysql_store_from_env
from studies import OutsideWindow, find_study, validate_study_donation
from validation import PayloadError, validate_donation, validate_envelope

DONATION_DB = os.environ.get("DONATION_DB", os.path.join(os.path.dirname(__file__), "donations.sqlite"))
# Cloudflare's documented "always passes" test secret. Override in production.
TURNSTILE_SECRET = os.environ.get("TURNSTILE_SECRET", "1x0000000000000000000000000000000AA")
TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
# Optional extra siteverify assertions (recommended in prod). Empty = not enforced.
TURNSTILE_ACTION = os.environ.get("TURNSTILE_ACTION", "").strip()
TURNSTILE_HOSTNAMES = {
    h.strip().lower()
    for h in os.environ.get("TURNSTILE_HOSTNAMES", "").split(",")
    if h.strip()
}
IP_SALT = os.environ.get("IP_SALT", "dev-insecure-salt-change-me")
MAX_BYTES = int(os.environ.get("MAX_BYTES", 25 * 1024 * 1024))
ACCEPT_PLAINTEXT = os.environ.get("ACCEPT_PLAINTEXT", "1") != "0"
MIN_FREE_BYTES = int(os.environ.get("MIN_FREE_BYTES", str(2 * 1024 ** 3)))
MAX_DB_BYTES = int(os.environ.get("MAX_DB_BYTES", "0"))
RATE_MAX = int(os.environ.get("RATE_MAX", "5"))
RATE_WINDOW = int(os.environ.get("RATE_WINDOW", "3600"))
DONATION_PUBLIC_KEY = os.environ.get("DONATION_PUBLIC_KEY", "").strip()
REQUIRE_ENCRYPTION = os.environ.get("REQUIRE_ENCRYPTION", "") == "1"
XFF_TRUSTED_HOPS = max(0, int(os.environ.get("XFF_TRUSTED_HOPS", "0")))
ALLOWED_PLATFORMS = {"playstation", "android", "activitywatch", "googlefit", "garmin", "applehealth", "healthconnect", "fitbit", "samsunghealth", "instagram", "googletakeout"}
STORAGE_BACKEND = os.environ.get("STORAGE_BACKEND", "sqlite").strip().lower()

if REQUIRE_ENCRYPTION and not DONATION_PUBLIC_KEY:
    raise SystemExit("REQUIRE_ENCRYPTION=1 but DONATION_PUBLIC_KEY is not set")

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = MAX_BYTES

_write_lock = threading.Lock()

# An upload costs ~12x its body in RAM (parse + re-serialise + encrypt; measured),
# so only this many are processed at once. Others get 503 and the client retries.
MAX_CONCURRENT_SUBMITS = max(1, int(os.environ.get("MAX_CONCURRENT_SUBMITS", "1")))
_submit_slots = threading.BoundedSemaphore(MAX_CONCURRENT_SUBMITS)


def _connect():
    conn = sqlite3.connect(DONATION_DB, timeout=10)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


def init_db():
    with _connect() as c:
        c.execute(
            """
            CREATE TABLE IF NOT EXISTS donations (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                submission_id  TEXT,
                platform       TEXT,
                received_at    TEXT NOT NULL,
                ip_hash        TEXT,
                user_agent     TEXT,
                total_tables   INTEGER,
                total_rows     INTEGER,
                payload        TEXT NOT NULL,
                study_id       TEXT
            )
            """
        )
        if "study_id" not in {row[1] for row in c.execute("PRAGMA table_info(donations)")}:
            c.execute("ALTER TABLE donations ADD COLUMN study_id TEXT")
        c.execute(
            """
            CREATE TABLE IF NOT EXISTS rate_events (
                ip_hash TEXT NOT NULL,
                ts      INTEGER NOT NULL
            )
            """
        )
        c.execute("CREATE INDEX IF NOT EXISTS idx_rate_events ON rate_events (ip_hash, ts)")
        c.execute("CREATE INDEX IF NOT EXISTS idx_donations_submission ON donations (submission_id)")


def build_store():
    if STORAGE_BACKEND == "sqlite":
        return SqliteStore(_connect, _write_lock)
    if STORAGE_BACKEND != "mysql":
        raise SystemExit(f"STORAGE_BACKEND must be sqlite or mysql, got {STORAGE_BACKEND!r}")
    if not (REQUIRE_ENCRYPTION and DONATION_PUBLIC_KEY):
        raise SystemExit("STORAGE_BACKEND=mysql requires REQUIRE_ENCRYPTION=1 and DONATION_PUBLIC_KEY: "
                         "the MySQL server must only ever hold ciphertext")
    try:
        return mysql_store_from_env(os.environ)
    except (ValueError, OSError) as exc:
        raise SystemExit(f"STORAGE_BACKEND=mysql: {exc}") from exc


store = build_store()


def storage_ok(incoming_bytes=0):
    """True when the data volume can safely take another donation.

    Needs MIN_FREE_BYTES free after reserving twice the incoming body (stored
    encrypted + base64 + WAL), and the database under MAX_DB_BYTES when that is set.
    Fails closed: if the volume cannot be inspected, report it as full.
    """
    try:
        free = shutil.disk_usage(os.path.dirname(os.path.abspath(DONATION_DB))).free
        if free - 2 * max(0, incoming_bytes) < MIN_FREE_BYTES:
            return False
        if MAX_DB_BYTES and os.path.getsize(DONATION_DB) > MAX_DB_BYTES:
            return False
    except OSError as exc:
        app.logger.error("Storage check failed, refusing donations: %s", exc)
        return False
    return True


def _strip_port(addr):
    """Drop a trailing :port (Azure gateways append "ip:port"); keep bare IPv6."""
    addr = addr.strip()
    if addr.startswith("[") and "]" in addr:
        return addr[1:addr.index("]")]
    if addr.count(":") == 1:
        return addr.split(":")[0]
    return addr


def client_ip():
    """Client IP from X-Forwarded-For, trusting only the proxies we control.

    Entries are appended left-to-right by each hop, so only the right-hand
    XFF_TRUSTED_HOPS + 1 entries are trustworthy; anything further left is
    client-supplied and ignored. Falls back to the socket peer.
    """
    parts = [p for p in request.headers.get("X-Forwarded-For", "").split(",") if p.strip()]
    if parts:
        idx = len(parts) - 1 - XFF_TRUSTED_HOPS
        return _strip_port(parts[max(idx, 0)])
    return request.remote_addr or "unknown"


def hash_ip(ip):
    return hmac.new(IP_SALT.encode(), ip.encode(), hashlib.sha256).hexdigest()[:32]


def verify_turnstile(token, ip):
    """Server-side verification of a Turnstile token. Returns True on success."""
    if not token:
        return False
    data = urllib.parse.urlencode(
        {"secret": TURNSTILE_SECRET, "response": token, "remoteip": ip}
    ).encode()
    try:
        req = urllib.request.Request(TURNSTILE_VERIFY_URL, data=data)
        with urllib.request.urlopen(req, timeout=10) as resp:
            result = json.load(resp)
    except Exception as exc:  # network / parse failure -> fail closed
        app.logger.warning("Turnstile verification error: %s", exc)
        return False

    if not result.get("success"):
        app.logger.info("Turnstile rejected token: %s", result.get("error-codes"))
        return False
    # Optional hardening (only enforced when the env vars are set).
    if TURNSTILE_ACTION and result.get("action") != TURNSTILE_ACTION:
        app.logger.warning("Turnstile action mismatch: %r != %r", result.get("action"), TURNSTILE_ACTION)
        return False
    if TURNSTILE_HOSTNAMES and str(result.get("hostname", "")).lower() not in TURNSTILE_HOSTNAMES:
        app.logger.warning("Turnstile hostname not allowed: %r", result.get("hostname"))
        return False
    return True


def rate_ok(ip_hash_value):
    """Sliding-window per-IP rate limit. Records the event when allowed."""
    now = int(time.time())
    with _write_lock, _connect() as c:
        c.execute("DELETE FROM rate_events WHERE ts < ?", (now - RATE_WINDOW,))
        count = c.execute(
            "SELECT COUNT(*) FROM rate_events WHERE ip_hash = ?", (ip_hash_value,)
        ).fetchone()[0]
        if count >= RATE_MAX:
            return False
        c.execute("INSERT INTO rate_events (ip_hash, ts) VALUES (?, ?)", (ip_hash_value, now))
        return True


@app.get("/datadonation/submit")
def health():
    # Doubles as the alert hook: the container healthcheck (and any uptime monitor
    # polling this URL) turns unhealthy when the data volume is nearly full.
    if store.name == "mysql":
        try:
            store.ping()
        except StorageError as exc:  # unreachable, access denied, table missing...
            app.logger.error("Health: %s", exc)
            return jsonify(ok=False, error="storage_unavailable"), 503
    elif not storage_ok():
        app.logger.error("Health: storage is low (free space below MIN_FREE_BYTES or DB over MAX_DB_BYTES)")
        return jsonify(ok=False, error="storage_low"), 503
    info = {"ok": True, "service": "datadonation-submit"}
    if DONATION_PUBLIC_KEY:
        # Public by design: the browser seals donations to it when browser-side
        # encryption is enabled. Served here so there is one source of truth.
        info["publicKey"] = DONATION_PUBLIC_KEY
    return jsonify(info)


@app.post("/datadonation/submit")
def submit():
    ip = client_ip()
    ip_hash_value = hash_ip(ip)

    # 1) Human check — server-verified Turnstile token, taken from a header so
    #    unauthenticated callers are rejected before we read or parse the body.
    token = request.headers.get("CF-Turnstile-Response")
    if not verify_turnstile(token, ip):
        return jsonify(ok=False, error="captcha_failed"), 403

    # Do not read a large body onto a volume that cannot hold it.
    if store.name == "sqlite" and not storage_ok(request.content_length or 0):
        app.logger.error("Refusing a donation: storage is low")
        return jsonify(ok=False, error="storage_low"), 503

    # Reading and parsing the body is the memory-heavy part: gate it.
    if not _submit_slots.acquire(blocking=False):
        return jsonify(ok=False, error="server_busy"), 503
    try:
        return _handle_body(ip_hash_value)
    finally:
        _submit_slots.release()


def _handle_body(ip_hash_value):
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify(ok=False, error="invalid_json"), 400

    # 2) Rate limit per IP (prevents flooding).
    if not rate_ok(ip_hash_value):
        return jsonify(ok=False, error="rate_limited"), 429

    # 3) Validate the donation payload: a known platform, then a strictly checked
    #    shape (see validation.py). Totals are counted here, not taken from the client.
    platform = str(body.get("platform") or "").lower()
    if platform not in ALLOWED_PLATFORMS:
        return jsonify(ok=False, error="unknown_platform"), 400
    now = datetime.datetime.now(datetime.timezone.utc)
    received_at = now.isoformat()

    # A study donation is held to the study's own limits, and is refused rather than treated
    # as an ordinary one when anything about the study does not add up.
    study = study_id = None
    if "studyId" in body:
        study = find_study(body["studyId"])
        if study is None:
            return jsonify(ok=False, error="unknown_study"), 400
        study_id = body["studyId"]
        if platform not in study["platforms"]:
            return jsonify(ok=False, error="platform_not_offered"), 400
        if not DONATION_PUBLIC_KEY:
            app.logger.error("Refusing a %s study donation: DONATION_PUBLIC_KEY is not set", study_id)
            return jsonify(ok=False, error="study_unavailable"), 503
        if "encrypted" in body and not study["browser_encryption"]:
            app.logger.warning("Rejected a browser-encrypted %s study donation: it cannot be checked", study_id)
            return jsonify(ok=False, error="invalid_payload"), 400

    if "encrypted" in body:
        # Browser-side encrypted donation: the server cannot see inside it. It stores
        # the sealed payload as-is (same enc:v1: format as server-side encryption);
        # totals are the client's own summary, not independently counted.
        if "donation" in body:
            return jsonify(ok=False, error="invalid_payload"), 400
        try:
            total_tables, total_rows = validate_envelope(body["encrypted"], platform, MAX_BYTES)
        except PayloadError as exc:
            app.logger.warning("Rejected a %s encrypted donation: %s", platform, exc)
            return jsonify(ok=False, error="invalid_payload"), 400
        submission_id = body["encrypted"]["submissionId"]
        stored_payload = body["encrypted"]["payload"]
    else:
        if not ACCEPT_PLAINTEXT:
            return jsonify(ok=False, error="encryption_required"), 400
        # Strictly validate the plaintext package (see validation.py). Totals are
        # counted here, not taken from the client.
        donation = body.get("donation")
        try:
            if study is None:
                total_tables, total_rows = validate_donation(donation, platform)
            else:
                total_tables, total_rows = validate_study_donation(donation, platform, study_id, study, now.date())
        except OutsideWindow as exc:
            app.logger.warning("Rejected a %s donation: %s", platform, exc)
            return jsonify(ok=False, error="outside_window"), 400
        except PayloadError as exc:
            # Log why (no payload content), tell the caller only that it was invalid.
            app.logger.warning("Rejected a %s donation: %s", platform, exc)
            return jsonify(ok=False, error="invalid_payload"), 400
        payload_json = json.dumps(donation, ensure_ascii=False)
        stored_payload = encrypt_payload(payload_json, DONATION_PUBLIC_KEY) if DONATION_PUBLIC_KEY else payload_json
        submission_id = donation["submissionId"]

    try:
        row_id = store.add(
            submission_id=submission_id,
            platform=platform,
            received_at=received_at,
            ip_hash=ip_hash_value,
            user_agent=(request.headers.get("User-Agent") or "")[:300],
            total_tables=total_tables,
            total_rows=total_rows,
            payload=stored_payload,
            study_id=study_id,
        )
    except DuplicateSubmission:
        return jsonify(ok=False, error="duplicate_submission"), 409
    except StorageError as exc:
        app.logger.error("Could not store a %s donation: %s", platform, exc)
        return jsonify(ok=False, error="storage_unavailable"), 503

    return jsonify(ok=True, id=row_id, submissionId=submission_id)


init_db()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8083)
