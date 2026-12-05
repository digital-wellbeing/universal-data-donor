/**
 * Sleep-only reading of a Garmin account data export, for study configurations.
 *
 * Only DI_CONNECT/DI-Connect-Wellness/*sleepData.json is opened; wellness summaries, VO2max,
 * activities, devices, profile and account files are never decompressed.
 *
 * Garmin writes sleep times in GMT without a local offset, so the record's local start date is
 * taken in the browser's time zone. A record also needs a calendar date inside the window, and
 * one without a start time is dropped.
 */
// TODO(WISP): naps are not extracted from Garmin exports. Also, Garmin can take up to 30 days to
// send a file, against a donation deadline of 3 days after the final session: decide how late
// Garmin files are handled.
import { openZip } from '../../utils/zipReader';
import { fmtNum, formatDuration, formatLocal } from '../../utils/wearableFormat';
import { SLEEP_RE, parseGmtTimestamp } from '../garminParser';
import { requireWindow, sleepRecord, sleepResult, fileProblem } from './common';
import { inWindow, localDateString } from '../../study/studyWindow';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const minutes = (seconds) => fmtNum(Number(seconds ?? NaN) / 60, 0);

const toRow = (rec, startMs, startDay) => {
  const endMs = parseGmtTimestamp(rec.sleepEndTimestampGMT);
  const stages = [rec.deepSleepSeconds, rec.lightSleepSeconds, rec.remSleepSeconds]
    .map((v) => Number(v ?? NaN)).filter(Number.isFinite);
  const total = stages.length > 0 ? stages.reduce((a, b) => a + b, 0) : NaN;
  return sleepRecord({
    Date: rec.calendarDate,
    'Sleep Start (GMT)': formatLocal(startMs, 0),
    'Sleep End (GMT)': formatLocal(endMs, 0),
    'Total Sleep': Number.isFinite(total) ? formatDuration(total) : '',
    'Deep (min)': minutes(rec.deepSleepSeconds),
    'Light (min)': minutes(rec.lightSleepSeconds),
    'REM (min)': minutes(rec.remSleepSeconds),
    'Awake (min)': minutes(rec.awakeSleepSeconds),
    Awakenings: fmtNum(rec.awakeCount, 0),
    'Restless Moments': fmtNum(rec.restlessMomentCount, 0),
    'Avg Respiration (brpm)': fmtNum(rec.averageRespiration, 1),
    'Sleep Score': fmtNum(rec.sleepScores && rec.sleepScores.overallScore, 0),
  }, startDay);
};

export default async function parseGarminSleep(file, onProgress, options) {
  const window = requireWindow(options);
  const parsingErrors = { sheetsNotFound: [], tablesNotParsed: [] };
  let zip;
  try {
    zip = await openZip(file);
  } catch (error) {
    fileProblem(parsingErrors, 'The ZIP file could not be opened.');
    return sleepResult([], window, parsingErrors);
  }
  const entries = zip.entries.filter((e) => SLEEP_RE.test(e.name));
  if (entries.length === 0) {
    fileProblem(parsingErrors, 'No sleep data files were found in the export.');
    return sleepResult([], window, parsingErrors);
  }

  const rows = new Map(); // overlapping files repeat records: one per start time
  let unreadable = 0;
  for (let i = 0; i < entries.length; i += 1) {
    let records = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      records = JSON.parse(await zip.readText(entries[i]));
    } catch (error) {
      unreadable += 1;
    }
    if (Array.isArray(records)) {
      records.forEach((rec) => {
        if (!rec || !DAY_RE.test(rec.calendarDate || '') || rec.calendarDate < window.from) return;
        const startMs = parseGmtTimestamp(rec.sleepStartTimestampGMT);
        if (!Number.isFinite(startMs)) return;
        const startDay = localDateString(new Date(startMs));
        if (inWindow(startDay, window)) rows.set(startMs, toRow(rec, startMs, startDay));
      });
    }
    if (onProgress) onProgress((i + 1) / entries.length);
  }
  if (unreadable === entries.length) fileProblem(parsingErrors, 'The sleep data files could not be read.');
  return sleepResult([...rows.values()], window, parsingErrors);
}
