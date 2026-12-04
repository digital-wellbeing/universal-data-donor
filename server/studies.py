"""Studies whose donations the server accepts, and exactly what each may contain.

A study donation arrives with `studyId` (links of the form ?studyId=wisp). The browser builds it
under public/config/studies/<studyId>.json, but nothing stops a caller from POSTing anything, so
the server keeps its own copy of the limits and checks every plaintext study donation against it:
the platform, the table and column names, the form of every cell (no free text), and the date
window. server/tests/test_studies.py checks that the two copies agree.

(The server image is built from server/ alone, so it cannot read public/config.)
"""

import datetime
import re

from validation import ALLOWED_TOP_LEVEL_KEYS, PayloadError, validate_donation

# Cell forms. Every cell is a string; "" means the export had no value.
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
_DATETIME = re.compile(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}")
_NUMBER = re.compile(r"-?\d{1,7}(\.\d{1,3})?")
_DURATION = re.compile(r"\d{1,5} (hour|minute|second)s?( \d{1,2} (minute|second)s?){0,2}")
_YES_NO = re.compile(r"Yes|No")
_SLEEP_TYPE = re.compile(r"Stages|Classic")

_KINDS = {
    "Date": _DATE,
    "Sleep Start": _DATETIME, "Sleep End": _DATETIME,
    "Sleep Start (GMT)": _DATETIME, "Sleep End (GMT)": _DATETIME,
    "Total Asleep": _DURATION, "Total Sleep": _DURATION,
    "Main Sleep": _YES_NO, "Type": _SLEEP_TYPE,
}  # every other column is a number

# The window is judged against the server's clock in UTC. The browser works in the participant's
# local date, and GMT or other-zone records can fall a day either side, hence the slack. It only
# stops a wrong device clock or a hand-made request from widening the window by more than that.
WINDOW_SLACK_DAYS = 2

STUDY_KEYS = ALLOWED_TOP_LEVEL_KEYS | {"studyId"}


def _sleep(start, *columns):
    return {"Sleep": {"columns": ("Date", *columns), "start": start}}


STUDIES = {
    "wisp": {
        "window_months": 1,
        # Browser-side encryption would hide the contents from the checks below.
        "browser_encryption": False,
        "platforms": {
            "applehealth": _sleep(
                "Sleep Start", "Sleep Start", "Sleep End", "Total Asleep", "Asleep (min)", "In Bed (min)",
                "Core (min)", "Deep (min)", "REM (min)", "Awake (min)", "Unstaged Asleep (min)"),
            "garmin": _sleep(
                "Sleep Start (GMT)", "Sleep Start (GMT)", "Sleep End (GMT)", "Total Sleep", "Deep (min)",
                "Light (min)", "REM (min)", "Awake (min)", "Awakenings", "Restless Moments",
                "Avg Respiration (brpm)", "Sleep Score"),
            "samsunghealth": _sleep(
                "Sleep Start", "Sleep Start", "Sleep End", "Total Asleep", "Asleep (min)", "Recorded (min)",
                "Light (min)", "Deep (min)", "REM (min)", "Awake (min)", "Efficiency (%)", "Sleep Score"),
            "fitbit": _sleep(
                "Sleep Start", "Sleep Start", "Sleep End", "Main Sleep", "Type", "Total Asleep",
                "Asleep (min)", "Awake (min)", "In Bed (min)", "Deep (min)", "Light (min)", "REM (min)",
                "Wake (min)", "Restless (min)", "Efficiency (%)", "Sleep Score"),
        },
    },
}


class OutsideWindow(PayloadError):
    """A record is older than the study's window (or in the future)."""


def find_study(study_id):
    return STUDIES.get(study_id) if type(study_id) is str else None


def months_before(day, months):
    """`day` minus whole calendar months, the day of month clamped (31 March -> 28 February)."""
    index = day.year * 12 + day.month - 1 - months
    year, month = divmod(index, 12)
    month += 1
    first_of_next = datetime.date(year + month // 12, month % 12 + 1, 1)
    return datetime.date(year, month, min(day.day, (first_of_next - datetime.timedelta(days=1)).day))


def _day(text, what):
    try:
        return datetime.date.fromisoformat(text[:10])
    except (TypeError, ValueError) as exc:
        raise PayloadError(f"{what} is not a date") from exc


def _is_count(value):
    return type(value) is int and 0 <= value <= 10_000_000


def _check_surroundings(donation, tables):
    """Everything outside `data` is fixed in form, so it cannot carry other information."""
    if donation.get("studyInfo") is not None:
        raise PayloadError("a study donation has no studyInfo")
    if donation.get("parsingErrors") != {"sheetsNotFound": [], "tablesNotParsed": []}:
        raise PayloadError("a study donation carries no parser messages")

    timestamp = donation.get("timestamp")
    if type(timestamp) is not str or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T[\d:.]{8,12}Z", timestamp):
        raise PayloadError("bad timestamp")

    filters = donation.get("appliedFilters")
    if type(filters) is not dict or set(filters) != {"startDate", "endDate", "excludedApps"}:
        raise PayloadError("bad appliedFilters")
    for key in ("startDate", "endDate"):
        value = filters[key]
        if value is not None and (type(value) is not str or not _DATE.fullmatch(value)):
            raise PayloadError("bad appliedFilters date")
    if filters["excludedApps"] != []:
        raise PayloadError("a study donation excludes no apps")

    deleted = donation.get("deletedRowCounts")
    if type(deleted) is not dict or not set(deleted) <= set(tables) or not all(map(_is_count, deleted.values())):
        raise PayloadError("bad deletedRowCounts")

    metadata = donation.get("metadata")
    names = {"totalTables", "totalRemainingRows", "totalDeletedRows", "totalSheetsNotFound", "totalTablesNotParsed"}
    if type(metadata) is not dict or not set(metadata) <= names or not all(map(_is_count, metadata.values())):
        raise PayloadError("bad metadata")


def validate_study_donation(donation, platform, study_id, study, today):
    """Validate a plaintext study donation; return (total_tables, total_rows).

    `today` is the server's UTC date. Raises PayloadError (OutsideWindow for dates).
    """
    if type(donation) is not dict or donation.get("studyId") != study_id:
        raise PayloadError("the donation does not belong to the study named in the request")
    if donation.get("platform") != platform:
        raise PayloadError("platform inside the donation differs from the request platform")
    # The general shape checks (submission id, sizes, scalar cells).
    total_tables, total_rows = validate_donation({k: v for k, v in donation.items() if k != "studyId"}, platform)
    unknown = set(donation) - STUDY_KEYS
    if unknown:
        raise PayloadError("unexpected top-level keys")

    tables = study["platforms"][platform]
    data = donation["data"]
    if not set(data) <= set(tables):
        raise PayloadError("a table that is not part of this study")
    if total_rows == 0:
        raise PayloadError("a study donation with no records")
    _check_surroundings(donation, tables)

    months = study["window_months"]
    slack = datetime.timedelta(days=WINDOW_SLACK_DAYS)
    oldest = months_before(today, months) - slack
    newest = today + slack
    window = donation.get("windowFilter")
    if type(window) is not dict or set(window) != {"months", "from", "to"} or window["months"] != months:
        raise PayloadError("bad windowFilter")
    first, last = _day(window["from"], "windowFilter.from"), _day(window["to"], "windowFilter.to")
    if len(window["from"]) != 10 or len(window["to"]) != 10 or first != months_before(last, months):
        raise PayloadError("windowFilter does not span the study window")
    if not (oldest <= first and last <= newest):
        raise OutsideWindow("the donation window does not match today's date")

    for table, rows in data.items():
        columns, start = tables[table]["columns"], tables[table]["start"]
        for row in rows:
            if not set(row) <= set(columns):
                raise PayloadError(f"table {table!r}: a column that is not part of this study")
            for column, value in row.items():
                if type(value) is not str or (value and not _KINDS.get(column, _NUMBER).fullmatch(value)):
                    raise PayloadError(f"table {table!r}: unexpected content in column {column!r}")
            if not row.get(start) or not row.get("Date"):
                raise PayloadError(f"table {table!r}: a record without a start or date")
            began = _day(row[start], start)
            # A night's date may be the day after it began; its end likewise.
            later = [_day(row[c], c) for c in columns if (c == "Date" or "End" in c) and row.get(c)]
            if not (oldest <= began <= newest) or any(not (oldest <= d <= newest + slack) for d in later):
                raise OutsideWindow(f"table {table!r}: a record outside the study window")
    return total_tables, total_rows
