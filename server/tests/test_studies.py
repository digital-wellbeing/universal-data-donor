"""Study donations: what the server accepts for a study link, how it is stored and exported."""
import base64
import csv
import datetime
import io
import json
import re
import sqlite3
from pathlib import Path

import app as appmod
import export_donations
import migrate_sqlite_to_mysql as migrate
import pytest
import storage
import studies
from donation_crypto import decrypt_payload
from nacl.public import PrivateKey
from test_submit import post

ROOT = Path(__file__).resolve().parents[2]
SID = "1234567890123456"
TODAY = datetime.datetime.now(datetime.timezone.utc).date()
FROM = studies.months_before(TODAY, 1)
RECENT = TODAY - datetime.timedelta(days=5)


@pytest.fixture(autouse=True)
def fresh_db(monkeypatch):
    monkeypatch.setattr(appmod, "verify_turnstile", lambda token, ip: token == "ok")
    with sqlite3.connect(appmod.DONATION_DB) as c:
        c.execute("DELETE FROM donations")
        c.execute("DELETE FROM rate_events")
    yield


@pytest.fixture
def client():
    return appmod.app.test_client()


@pytest.fixture
def key(monkeypatch):
    """A throwaway key pair made for this test, so that stored payloads can be opened."""
    private = PrivateKey.generate()
    monkeypatch.setattr(appmod, "DONATION_PUBLIC_KEY", base64.b64encode(bytes(private.public_key)).decode())
    return base64.b64encode(bytes(private)).decode()


def row(platform, day=RECENT):
    """One valid record of a platform, starting on `day`."""
    columns = studies.STUDIES["wisp"]["platforms"][platform]["Sleep"]["columns"]
    next_day = day + datetime.timedelta(days=1)
    values = {}
    for column in columns:
        if column == "Date":
            values[column] = next_day.isoformat()
        elif column.startswith("Sleep Start"):
            values[column] = f"{day.isoformat()} 23:30"
        elif column.startswith("Sleep End"):
            values[column] = f"{next_day.isoformat()} 07:00"
        elif column.startswith("Total"):
            values[column] = "6 hours 40 minutes"
        elif column == "Main Sleep":
            values[column] = "Yes"
        elif column == "Type":
            values[column] = "Stages"
        elif column == "Efficiency (%)":
            values[column] = ""
        else:
            values[column] = "14.2" if "Respiration" in column else "60"
    return values


def package(platform="applehealth", rows=None, sid=SID):
    rows = [row(platform)] if rows is None else rows
    return {"platform": platform, "studyId": "wisp", "donation": {
        "submissionId": sid, "timestamp": f"{TODAY.isoformat()}T10:20:30.123Z", "platform": platform,
        "studyId": "wisp", "studyInfo": None, "data": {"Sleep": rows}, "deletedRowCounts": {"Sleep": 1},
        "parsingErrors": {"sheetsNotFound": [], "tablesNotParsed": []},
        "windowFilter": {"months": 1, "from": FROM.isoformat(), "to": TODAY.isoformat()},
        "appliedFilters": {"startDate": None, "endDate": None, "excludedApps": []},
        "metadata": {"totalTables": 1, "totalRemainingRows": len(rows), "totalDeletedRows": 1,
                     "totalSheetsNotFound": 0, "totalTablesNotParsed": 0},
    }}


def stored():
    with sqlite3.connect(appmod.DONATION_DB) as c:
        return c.execute("select submission_id, platform, study_id, total_tables, total_rows, payload from donations").fetchall()


def refused(client, body, error="invalid_payload", status=400):
    r = post(client, body)
    assert (r.status_code, r.get_json()["error"]) == (status, error)
    assert stored() == []


@pytest.mark.parametrize("platform", sorted(studies.STUDIES["wisp"]["platforms"]))
def test_a_study_donation_is_stored_encrypted_with_its_study(client, key, platform):
    body = package(platform, [row(platform), row(platform, FROM)])
    assert post(client, body).status_code == 200
    [(sid, stored_platform, study_id, tables, total, payload)] = stored()
    assert (sid, stored_platform, study_id, tables, total) == (SID, platform, "wisp", 1, 2)
    assert payload.startswith("enc:v1:")
    assert json.loads(decrypt_payload(payload, key)) == body["donation"]


@pytest.mark.parametrize("table", ["Daily Activity", "Activities", "Devices", "sleep"])
def test_any_other_table_is_refused(client, table):
    body = package()
    body["donation"]["data"][table] = [{"Date": RECENT.isoformat()}]
    refused(client, body)


@pytest.mark.parametrize("column", ["Source", "Sources Recorded", "Device", "Resting HR", "_app", "id"])
def test_any_other_column_is_refused(client, column):
    body = package()
    body["donation"]["data"]["Sleep"][0][column] = "1"
    refused(client, body)


@pytest.mark.parametrize("column,value", [
    ("Total Asleep", "Jane's iPhone"), ("Asleep (min)", "51.2432,-0.5876"), ("Sleep Start", "last night"),
    ("Date", "2026-13-45"), ("Deep (min)", 60), ("In Bed (min)", None), ("Awake (min)", "1" * 40),
    ("Total Asleep", "6 hours at 12 High Street"),
])
def test_cells_cannot_carry_anything_else(client, column, value):
    body = package()
    body["donation"]["data"]["Sleep"][0][column] = value
    refused(client, body)


@pytest.mark.parametrize("change", [
    lambda d: d.update(studyInfo={"study": "Jane Doe", "ethics": None}),
    lambda d: d.update(parsingErrors={"sheetsNotFound": ["/Users/jane/export.zip"], "tablesNotParsed": []}),
    lambda d: d["appliedFilters"].update(excludedApps=["SECRET app"]),
    lambda d: d["appliedFilters"].update(startDate="my birthday"),
    lambda d: d["metadata"].update(note="Jane"),
    lambda d: d["deletedRowCounts"].update({"Jane Doe": 1}),
    lambda d: d.update(timestamp="Jane"),
    lambda d: d.update(email="jane@example.com"),
    lambda d: d.update(windowFilter=None),
    lambda d: d.update(studyId="other"),
    lambda d: d.pop("studyId"),
    lambda d: d.update(platform="garmin"),
    lambda d: d.update(data={}),
    lambda d: d.update(data={"Sleep": []}),
    lambda d: d["data"]["Sleep"][0].pop("Sleep Start"),
    lambda d: d["data"]["Sleep"][0].update({"Sleep Start": ""}),
    lambda d: d["windowFilter"].update(months=6),
    lambda d: d["windowFilter"].update({"from": (FROM - datetime.timedelta(days=60)).isoformat()}),
])
def test_the_rest_of_the_package_is_fixed_in_form(client, change):
    body = package()
    change(body["donation"])
    refused(client, body)


@pytest.mark.parametrize("platform", sorted(studies.STUDIES["wisp"]["platforms"]))
@pytest.mark.parametrize("day", [FROM - datetime.timedelta(days=3), TODAY - datetime.timedelta(days=200),
                                 TODAY + datetime.timedelta(days=3)])
def test_records_outside_the_window_are_refused(client, platform, day):
    refused(client, package(platform, [row(platform), row(platform, day)]), error="outside_window")


def test_a_recent_start_cannot_smuggle_in_another_date(client):
    body = package()
    body["donation"]["data"]["Sleep"][0]["Date"] = "2020-01-01"
    refused(client, body, error="outside_window")


def test_a_wrong_device_clock_cannot_widen_the_window(client):
    body = package()
    last_year = TODAY - datetime.timedelta(days=365)
    body["donation"]["windowFilter"] = {
        "months": 1, "from": studies.months_before(last_year, 1).isoformat(), "to": last_year.isoformat()}
    refused(client, body, error="outside_window")


def test_window_slack_covers_time_zones_only(client):
    assert post(client, package(rows=[row("applehealth", FROM - datetime.timedelta(days=2))])).status_code == 200


@pytest.mark.parametrize("study_id", ["", "WISP", "wisp ", "nope", None, 5, ["wisp"], {"a": 1}])
def test_unknown_studies_are_refused_not_treated_as_ordinary(client, study_id):
    body = package()
    body["studyId"] = study_id
    refused(client, body, error="unknown_study")


@pytest.mark.parametrize("platform", ["googletakeout", "healthconnect", "playstation"])
def test_a_platform_the_study_does_not_offer(client, platform):
    body = package()
    body["platform"] = body["donation"]["platform"] = platform
    refused(client, body, error="platform_not_offered")


def test_browser_encrypted_study_donations_are_refused(client):
    envelope = {"v": 1, "submissionId": SID, "summary": {"tables": {"Sleep": 1}, "totalRows": 1},
                "payload": "enc:v1:" + base64.b64encode(b"x" * 100).decode()}
    refused(client, {"platform": "applehealth", "studyId": "wisp", "encrypted": envelope})


def test_no_study_donation_without_encryption_at_rest(client, monkeypatch):
    monkeypatch.setattr(appmod, "DONATION_PUBLIC_KEY", "")
    refused(client, package(), error="study_unavailable", status=503)


def test_duplicate_submission_id(client):
    assert post(client, package()).status_code == 200
    r = post(client, package())
    assert r.status_code == 409 and len(stored()) == 1


def test_ordinary_donations_are_unchanged_and_carry_no_study(client):
    body = {"platform": "applehealth", "donation": {"submissionId": SID, "platform": "applehealth",
            "data": {"Daily Activity": [{"Date": "2020-01-01", "Steps": "5"}]}, "studyInfo": None}}
    assert post(client, body).status_code == 200
    assert stored()[0][2] is None


def test_a_study_package_without_the_request_study_id_is_refused(client):
    """Also what a server from before study links does with it: it never stores it unchecked."""
    body = package()
    del body["studyId"]
    refused(client, body)


def test_months_before_matches_the_browser_definition():
    d = datetime.date
    assert studies.months_before(d(2026, 12, 4), 1) == d(2026, 11, 4)
    assert studies.months_before(d(2027, 3, 31), 1) == d(2027, 2, 28)
    assert studies.months_before(d(2028, 3, 31), 1) == d(2028, 2, 29)
    assert studies.months_before(d(2027, 1, 15), 1) == d(2026, 12, 15)
    assert studies.months_before(d(2027, 1, 15), 13) == d(2025, 12, 15)


def test_server_registry_matches_the_study_files():
    files = {p.stem: json.loads(p.read_text()) for p in (ROOT / "public" / "config" / "studies").glob("*.json")}
    assert set(files) == set(studies.STUDIES)
    for study_id, config in files.items():
        server = studies.STUDIES[study_id]
        assert config["studyId"] == study_id
        assert config["window"] == {"months": server["window_months"]}
        assert set(config["platforms"]) == set(server["platforms"]) <= appmod.ALLOWED_PLATFORMS
        assert bool(config["general"].get("encryptInBrowser")) == server["browser_encryption"]
        for platform, entry in config["platforms"].items():
            assert "encryptInBrowser" not in entry.get("general", {})
            tables = server["platforms"][platform]
            assert set(entry["tables"]) == set(tables)
            for table, columns in entry["tables"].items():
                assert columns == list(tables[table]["columns"])
                assert tables[table]["start"] in columns


def test_the_server_image_contains_every_module_it_imports():
    server = ROOT / "server"
    copied = re.search(r"^COPY (app\.py.*) \./$", (server / "Dockerfile").read_text(), re.M).group(1).split()
    local = {p.stem for p in server.glob("*.py")}
    for name in copied:
        for imported in re.findall(r"^(?:from|import) (\w+)", (server / name).read_text(), re.M):
            if imported in local:
                assert f"{imported}.py" in copied, f"{name} imports {imported}, missing from the Dockerfile"
    assert {"studies.py", "export_donations.py"} <= set(copied)


OLD_TABLE = ("CREATE TABLE donations (id INTEGER PRIMARY KEY AUTOINCREMENT, submission_id TEXT, platform TEXT,"
             " received_at TEXT NOT NULL, ip_hash TEXT, user_agent TEXT, total_tables INTEGER, total_rows INTEGER,"
             " payload TEXT NOT NULL)")


def old_database(path):
    with sqlite3.connect(path) as c:
        c.execute(OLD_TABLE)
        c.execute("INSERT INTO donations (submission_id, platform, received_at, payload)"
                  " VALUES ('1000000000000001', 'garmin', '2026-01-01T00:00:00+00:00', 'enc:v1:aaaa')")
    return str(path)


def test_an_existing_sqlite_file_gains_the_column(tmp_path, monkeypatch):
    path = old_database(tmp_path / "old.sqlite")
    monkeypatch.setattr(appmod, "DONATION_DB", path)
    appmod.init_db()
    appmod.init_db()  # and only once
    with sqlite3.connect(path) as c:
        assert c.execute("SELECT submission_id, study_id FROM donations").fetchall() == [("1000000000000001", None)]


def test_migration_reads_old_and_new_sources(tmp_path, client):
    [old] = migrate.read_source(old_database(tmp_path / "old.sqlite"))
    assert dict(zip(migrate.COLUMNS, old))["study_id"] is None and old[-1] == "enc:v1:aaaa"
    assert post(client, package()).status_code == 200
    [new] = migrate.read_source(appmod.DONATION_DB)
    record = dict(zip(migrate.COLUMNS, new))
    assert record["study_id"] == "wisp" and new[-1].startswith("enc:v1:")


def test_export_returns_one_study_only(client, key):
    assert post(client, package()).status_code == 200
    ordinary = {"platform": "applehealth", "donation": {"submissionId": "2234567890123456", "data": {}}}
    assert post(client, ordinary).status_code == 200

    out = io.StringIO()
    env = {"DONATION_DB": appmod.DONATION_DB}
    assert export_donations.main(["--study", "wisp"], env=env, out=out) == 0
    table = list(csv.reader(io.StringIO(out.getvalue())))
    assert table[0] == list(export_donations.COLUMNS)
    assert [r[:3] for r in table[1:]] == [[SID, "wisp", "applehealth"]]
    assert "enc:v1:" not in out.getvalue()

    sealed = io.StringIO()
    assert export_donations.main(["--study", "wisp", "--payload", SID], env=env, out=sealed) == 0
    assert json.loads(decrypt_payload(sealed.getvalue(), key))["data"]["Sleep"]
    other = io.StringIO()
    assert export_donations.main(["--study", "wisp", "--payload", "2234567890123456"], env=env, out=other) == 1
    assert other.getvalue() == ""


def test_export_reports_an_unreadable_source(tmp_path, capsys):
    assert export_donations.main(["--study", "wisp"], env={"DONATION_DB": str(tmp_path / "none.sqlite")}) == 1
    assert "ERROR" in capsys.readouterr().err


class FakeCursor:
    lastrowid = 7

    def __init__(self, log):
        self.log = log

    def execute(self, sql, values=()):
        self.log.append((sql, tuple(values)))

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeConnection:
    def __init__(self):
        self.log = []

    def cursor(self):
        return FakeCursor(self.log)

    def commit(self):
        pass

    def close(self):
        pass


@pytest.mark.parametrize("study_id", ["wisp", None])
def test_mysql_names_the_study_column_only_for_study_donations(monkeypatch, study_id):
    store = storage.MysqlStore(host="h", port=1, database="d", user="u", password="p", ssl_mode="off")
    connection = FakeConnection()
    monkeypatch.setattr(store, "_open", lambda: connection)
    fields = dict(submission_id=SID, platform="garmin", received_at="2026-12-04T10:00:00+00:00", ip_hash="a",
                  user_agent="b", total_tables=1, total_rows=1, payload="enc:v1:abcd", study_id=study_id)
    assert store.add(**fields) == 7
    sql, values = connection.log[0]
    assert ("study_id" in sql) == (study_id is not None)
    assert sql.count("%s") == len(values) and (("wisp" in values) == (study_id is not None))


def test_the_mysql_schema_has_the_column():
    schema = (ROOT / "server" / "mysql_schema.sql").read_text()
    assert re.search(r"^\s+study_id\s+VARCHAR\(32\)\s+NULL", schema, re.M)
