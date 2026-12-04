# Data-donation submission API

A tiny Flask + SQLite service that receives donation packages from the frontend
and stores them, gated by **server-verified Cloudflare Turnstile** + per-IP rate
limiting + a payload-size cap + shape validation.

- Endpoint: `POST /datadonation/submit`  (reverse-proxied by Caddy → `127.0.0.1:8083`)
- Storage: `/srv/datadonation-data/donations.sqlite` (bind-mounted volume)
- Health: `GET /datadonation/submit` → `{"ok": true}`

## Request body

```json
{
  "platform": "activitywatch",
  "turnstileToken": "<token from the Turnstile widget>",
  "donation": { "submissionId": "...", "data": { "...": [] }, "metadata": { } }
}
```

Responses: `200 {ok:true,id}` · `403 captcha_failed` · `429 rate_limited` ·
`400 invalid_payload|invalid_json|unknown_platform|unknown_study|platform_not_offered|outside_window` ·
`409 duplicate_submission` · `503 server_busy|storage_low|storage_unavailable|study_unavailable`.

The payload is validated strictly (`validation.py`): a known platform, a 16-digit
`submissionId` that has not been used before, only known top-level keys, at most
50 tables / 1.5M rows / 60 columns, finite scalar cells, and, for `googlefit` and
`googletakeout`, only that platform's table names. Row and table totals are
counted by the server, never taken from the client's `metadata`. A rejected
payload gets a generic `invalid_payload`; the reason is only logged.

**Encrypted donations (opt-in browser-side encryption).** A body with
`{"platform", "encrypted": {"v":1, "submissionId", "summary": {"tables", "totalRows"}, "payload": "enc:v1:<base64>"}}`
instead of `"donation"` is stored as-is (it is already sealed to the study key; see
`src/utils/encryptDonation.js`). The server can only validate the envelope: a known
platform, a 16-digit unused `submissionId`, a well-formed `enc:v1:` payload of at least
the sealed-box overhead, and a summary whose table names are on the platform's
allow-list and whose `totalRows` equals the sum of the counts. The counts are the
client's own claim; the contents can only be checked after decryption. Set
`ACCEPT_PLAINTEXT=0` to refuse plaintext donations (`400 encryption_required`).
The health response includes `publicKey` for the browser to seal to.

## Study donations

A donation made through a study link (`?studyId=wisp`, see the root README) carries
`studyId` both in the request body and inside `donation`. `studies.py` is the server's
own list of studies, and such a donation is stored only if:

- the study exists (`unknown_study`) and offers the platform (`platform_not_offered`);
- `DONATION_PUBLIC_KEY` is set, so it is encrypted at rest (`study_unavailable`);
- it is plaintext in the request, unless the study allows browser-side encryption (WISP
  does not: the server could not check a sealed package). So `ACCEPT_PLAINTEXT=0`
  would also stop WISP donations;
- it has only the study's tables and columns, every cell has the expected form (dates,
  numbers, durations; no free text), and the fields around the data are fixed too;
- every record is inside the study's window, judged against the server's UTC date with
  two days of slack for time zones (`outside_window`).

Non-study requests are handled exactly as before. A server from before study links
refuses study donations (`studyId` is an unknown key to it).

The study id is stored in the `study_id` column. SQLite adds the column at start-up. An
existing MySQL table needs it added once by an administrator (see `mysql_schema.sql`):
`ALTER TABLE datadonation_donations ADD COLUMN study_id VARCHAR(32) NULL;`

Exporting one study, without decrypting:

```bash
docker exec datadonation-api python export_donations.py --study wisp              # CSV index
docker exec datadonation-api python export_donations.py --study wisp --payload <submission_id> > donation.enc
python server/donation_crypto.py decrypt <private_key_file> donation.enc           # offline
```

A study must be added in two places: `public/config/studies/<id>.json` (what the browser
collects and says) and `studies.py` (what the server accepts). `tests/test_studies.py`
fails when they differ.

`GET /datadonation/submit` is the health check and also the disk alert: it returns
`503 storage_low` (so the container turns unhealthy) when free space drops below
`MIN_FREE_BYTES`.

## Storage: SQLite (default) or MySQL

`STORAGE_BACKEND=mysql` stores donations in a MySQL server instead of the local file
(`storage.py`). Setup, in this order:

1. A DB administrator runs `mysql_schema.sql` once in the target database (two tables,
   prefixed `datadonation_`, so they cannot collide with another application's) and
   creates the API's account with `SELECT, INSERT` on those two tables only (the
   commented block at the end of the file). The API itself needs no DDL rights.
2. Put `STORAGE_BACKEND=mysql` and the `MYSQL_*` settings in `datadonation-api.env`
   (see the example; use `MYSQL_PASSWORD_FILE` rather than the password itself).
3. Copy the rows already in SQLite:
   `docker exec datadonation-api python migrate_sqlite_to_mysql.py --dry-run`, then
   without `--dry-run`. It is idempotent, checks each copied row byte for byte, and
   refuses to run while any source row is unencrypted.

The ciphertext is stored in chunks of at most 4 MiB, inside one transaction, because a
managed MySQL's `max_allowed_packet` is often 16 MiB and a donation can be ~100 MiB.
Only ciphertext may be stored: the API will not start with `STORAGE_BACKEND=mysql`
unless `REQUIRE_ENCRYPTION=1` and `DONATION_PUBLIC_KEY` are set, and the store itself
rejects any payload that is not `enc:v1:`. While MySQL is unreachable, donations
get `503 storage_unavailable` and the health check turns unhealthy. The rate limiter
keeps using its small local SQLite file either way. Withdrawing a donation is an
administrator `DELETE ... WHERE submission_id = ...` (the chunks cascade).

Tests: `uv run --with flask==3.0.3 --with pynacl==1.5.0 --with pymysql==1.1.1 --with cryptography==43.0.3 --with pytest python -m pytest server/tests`.
The MySQL tests start a throwaway `mysql:8.4` container (they skip when Docker is not
available) and apply `mysql_schema.sql` exactly as an administrator would.

## Config (env, see `datadonation-api.env.example`)

`TURNSTILE_SECRET` (real secret in prod; defaults to Cloudflare's always-pass
TEST secret), `TURNSTILE_ACTION` (optional; require siteverify's echoed action
to equal it — the widget sends `donate`), `TURNSTILE_HOSTNAMES` (optional
comma-separated allow-list checked against siteverify's `hostname`), `IP_SALT`,
`RATE_MAX`, `RATE_WINDOW`, `MAX_BYTES`, `MIN_FREE_BYTES`, `MAX_DB_BYTES`,
`MAX_CONCURRENT_SUBMITS`, `XFF_TRUSTED_HOPS`, `STORAGE_BACKEND` and `MYSQL_*` (above).

Behind a gateway the rate limit only works per client once Caddy trusts the
gateway's `X-Forwarded-For` (`sudo bash deploy/host/trust-gateway-xff.sh`) and
`XFF_TRUSTED_HOPS=1` is set; until then all participants share one bucket.

## Deploy

This service runs as the `datadonation-api` container next to the frontend's
`datadonation-web` container, both defined in the repo-root `docker-compose.yml`.
Its config lives in `server/datadonation-api.env` (gitignored; copy the example).
See the root README's "Deployment" section: a signed push to `production`
(`deploy/promote.sh`) makes the VPS's self-hosted runner run
`../deploy-datadonation.sh`, which builds/starts both containers, creates the
data dir + env file, and points Caddy at them.

## Inspect donations

```bash
docker compose exec datadonation-api \
  python -c "import sqlite3,json; \
  [print(r) for r in sqlite3.connect('/data/donations.sqlite').execute( \
  'select id,received_at,platform,submission_id,total_rows from donations order by id desc limit 20')]"

# Export one donation's full payload:
sqlite3 /srv/datadonation-data/donations.sqlite \
  "select payload from donations where id=1;" > donation-1.json
```

## DB schema

`donations(id, submission_id, platform, received_at, ip_hash, user_agent,
total_tables, total_rows, payload, study_id)` — `payload` is the full donation JSON;
`ip_hash` is a salted SHA-256 (no raw IPs stored). Plus `rate_events(ip_hash, ts)`
for rate limiting.
