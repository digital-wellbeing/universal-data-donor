"""List or fetch the donations of one study, without decrypting anything.

    python export_donations.py --study wisp                    # CSV index of that study
    python export_donations.py --study wisp --payload <id>     # one donation's ciphertext

Only rows stored with that study id are ever returned, so another study's donations (or
ordinary ones) cannot come along. Payloads stay sealed: decrypt offline, with the private
key, using `python donation_crypto.py decrypt <key> <file>`.

Reads the same settings as the API: DONATION_DB, or STORAGE_BACKEND=mysql with MYSQL_*.
In the running container:
    docker exec datadonation-api python export_donations.py --study wisp > wisp-index.csv
"""

# TODO(WISP): settle how this index is matched to the submission IDs entered on the WISP study
# page, who does it and how often, and how the 2 extra SONA credits are then given.

import argparse
import contextlib
import csv
import os
import sqlite3
import sys

from storage import CHUNKS_TABLE, DONATIONS_TABLE, StorageError, mysql_store_from_env

COLUMNS = ("submission_id", "study_id", "platform", "received_at", "total_tables", "total_rows")


def sqlite_index(path, study_id):
    with contextlib.closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as conn:
        return conn.execute(
            f"SELECT {', '.join(COLUMNS)} FROM donations WHERE study_id = ? ORDER BY id", (study_id,)
        ).fetchall()


def sqlite_payload(path, study_id, submission_id):
    with contextlib.closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as conn:
        row = conn.execute(
            "SELECT payload FROM donations WHERE study_id = ? AND submission_id = ?", (study_id, submission_id)
        ).fetchone()
    return row[0] if row else None


def mysql_query(store, sql, values):
    import pymysql  # imported on use so the SQLite default needs no MySQL driver

    try:
        conn = store._open()
        try:
            with conn.cursor() as cur:
                cur.execute(sql, values)
                return cur.fetchall()
        finally:
            conn.close()
    except pymysql.err.MySQLError as exc:  # unreachable, access denied, no study_id column...
        raise StorageError(str(exc)) from exc


def mysql_index(store, study_id):
    return mysql_query(
        store, f"SELECT {', '.join(COLUMNS)} FROM {DONATIONS_TABLE} WHERE study_id = %s ORDER BY id", (study_id,))


def mysql_payload(store, study_id, submission_id):
    rows = mysql_query(
        store,
        f"SELECT c.chunk FROM {CHUNKS_TABLE} c JOIN {DONATIONS_TABLE} d ON d.id = c.donation_id"
        " WHERE d.study_id = %s AND d.submission_id = %s ORDER BY c.seq",
        (study_id, submission_id))
    return "".join(r[0] for r in rows) if rows else None


def main(argv=None, env=None, out=None):
    env = os.environ if env is None else env
    out = sys.stdout if out is None else out
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--study", required=True)
    parser.add_argument("--payload", metavar="SUBMISSION_ID")
    parser.add_argument("--sqlite", default=env.get("DONATION_DB", "donations.sqlite"))
    args = parser.parse_args(argv)
    try:
        if (env.get("STORAGE_BACKEND") or "sqlite").strip().lower() == "mysql":
            source = mysql_store_from_env(env)
            index, payload = mysql_index, mysql_payload
        else:
            source = args.sqlite
            index, payload = sqlite_index, sqlite_payload
        if args.payload:
            sealed = payload(source, args.study, args.payload)
            if sealed is None:
                print(f"No donation {args.payload} in study {args.study}.", file=sys.stderr)
                return 1
            out.write(sealed)
            return 0
        writer = csv.writer(out)
        writer.writerow(COLUMNS)
        writer.writerows(index(source, args.study))
        return 0
    except (ValueError, OSError, sqlite3.Error, StorageError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
