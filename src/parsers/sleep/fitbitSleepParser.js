/**
 * Sleep-only reading of Fitbit / Google Health data from Google Takeout, for study
 * configurations.
 *
 * Only these files are opened: sleep-*.json, UserSleeps*.csv, UserSleepStages*.csv and
 * sleep_score.csv. Steps, heart rate, exercise, profile, device and location files stay
 * compressed, as does everything from other Google products in the same archive. Google may
 * split an export into several ZIP files, so more than one can be given.
 *
 * One row per sleep log. The reconciled JSON log wins over the CSV copies; among overlapping
 * CSV logs from several sources, the one with stages, then the most sleep, is used. Source and
 * log-type fields are not emitted.
 */
import { openZip } from '../../utils/zipReader';
import { createCsvRecordStream } from '../../utils/csv';
import { fmtNum, formatDuration } from '../../utils/wearableFormat';
import { FOLDER_HINT, JSON_FILES, CSV_FILES } from '../fitbitParser';
import { parseIso, parseOffset, formatWall, wallDay } from '../fitbitTime';
import { requireWindow, nearWindow, bestSourceClusters, sleepRecord, sleepResult, fileProblem } from './common';
import { inWindow } from '../../study/studyWindow';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
const duration = (m) => (Number.isFinite(m) ? formatDuration(m * 60) : '');

const KINDS = [
  ['sleep', JSON_FILES.sleep], ['sleeps', CSV_FILES.sleeps],
  ['stages', CSV_FILES.stages], ['sleepScore', CSV_FILES.sleepScore],
];

/** Open every archive and sort its sleep files by kind. */
const collect = async (files, parsingErrors) => {
  const found = { sleep: [], sleeps: [], stages: [], sleepScore: [] };
  for (const file of files) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const zip = await openZip(file);
      zip.entries.filter((e) => FOLDER_HINT.test(e.name)).forEach((entry) => {
        const base = entry.name.slice(entry.name.lastIndexOf('/') + 1);
        const kind = KINDS.find(([, re]) => re.test(base));
        if (kind) found[kind[0]].push({ zip, entry });
      });
    } catch (error) {
      fileProblem(parsingErrors, 'A ZIP file could not be opened.');
    }
  }
  return found;
};

const jsonRecord = (s) => {
  const start = parseIso(s.startTime);
  const end = parseIso(s.endTime);
  if (!Number.isFinite(start)) return null;
  const summary = (s.levels && s.levels.summary) || {};
  const stages = s.type === 'stages';
  const level = (k) => (summary[k] ? num(summary[k].minutes) : NaN);
  const stage = (k) => (stages ? fmtNum(level(k), 0) : '');
  const date = DAY_RE.test(s.dateOfSleep || '') ? s.dateOfSleep : wallDay(end);
  return {
    start, end, startDay: wallDay(start), logId: String(s.logId),
    columns: {
      Date: date,
      'Sleep Start': formatWall(start),
      'Sleep End': formatWall(end),
      'Main Sleep': s.mainSleep === true ? 'Yes' : s.mainSleep === false ? 'No' : '',
      Type: stages ? 'Stages' : 'Classic',
      'Total Asleep': duration(num(s.minutesAsleep)),
      'Asleep (min)': fmtNum(s.minutesAsleep, 0),
      'Awake (min)': fmtNum(s.minutesAwake, 0),
      'In Bed (min)': fmtNum(s.timeInBed, 0),
      'Deep (min)': stage('deep'),
      'Light (min)': stage('light'),
      'REM (min)': stage('rem'),
      'Wake (min)': stage('wake'),
      'Restless (min)': stages ? '' : fmtNum(level('restless'), 0),
      'Efficiency (%)': fmtNum(s.efficiency, 0),
      'Sleep Score': '',
    },
  };
};

const csvColumns = (s) => {
  const stage = (v) => (s.staged ? fmtNum(v, 0) : '');
  return {
    Date: wallDay(s.end), // dated by local wake date
    'Sleep Start': formatWall(s.start),
    'Sleep End': formatWall(s.end),
    'Main Sleep': '',
    Type: s.staged || s.type === 'stages' ? 'Stages' : 'Classic',
    'Total Asleep': duration(s.asleep),
    'Asleep (min)': fmtNum(s.asleep, 0),
    'Awake (min)': fmtNum(s.awake, 0),
    'In Bed (min)': fmtNum(Number.isFinite(s.inBed) ? s.inBed : (s.end - s.start) / 60000, 0),
    'Deep (min)': stage(s.stages.deep),
    'Light (min)': stage(s.stages.light),
    'REM (min)': stage(s.stages.rem),
    'Wake (min)': stage(s.stages.wake),
    'Restless (min)': '',
    'Efficiency (%)': '',
    'Sleep Score': '',
  };
};

export default async function parseFitbitSleep(input, onProgress, options) {
  const window = requireWindow(options);
  const parsingErrors = { sheetsNotFound: [], tablesNotParsed: [] };
  const found = await collect(Array.isArray(input) ? input : [input], parsingErrors);
  const all = [].concat(found.sleep, found.sleeps, found.stages, found.sleepScore);
  if (found.sleep.length + found.sleeps.length === 0) {
    if (parsingErrors.tablesNotParsed.length === 0) {
      fileProblem(parsingErrors, 'No Fitbit / Google Health sleep files were found in the ZIP file.');
    }
    return sleepResult([], window, parsingErrors);
  }

  let done = 0;
  const each = async (kind, handle) => {
    for (const item of found[kind]) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await handle(item);
      } catch (error) {
        fileProblem(parsingErrors, 'A sleep file could not be read.');
      }
      done += 1;
      if (onProgress) onProgress(done / all.length);
    }
  };
  const csv = (onRecord) => async ({ zip, entry }) => {
    const stream = createCsvRecordStream(onRecord);
    await zip.streamText(entry, (t) => stream.push(t));
    stream.end();
  };

  // ---- JSON logs (naive local wall-clock times) --------------------------
  const logs = new Map(); // local start minute -> record
  await each('sleep', async ({ zip, entry }) => {
    const list = JSON.parse(await zip.readText(entry));
    (Array.isArray(list) ? list : []).forEach((item) => {
      const record = item && typeof item === 'object' ? jsonRecord(item) : null;
      if (record && inWindow(record.startDay, window)) logs.set(record.columns['Sleep Start'], record);
    });
  });

  // ---- Google-data CSVs (UTC instants with their own offsets) ------------
  const csvSleeps = new Map();
  await each('sleeps', csv((r) => {
    const startUtc = parseIso(r.sleep_start);
    const endUtc = parseIso(r.sleep_end);
    if (!Number.isFinite(startUtc) || !Number.isFinite(endUtc) || endUtc <= startUtc) return;
    const offset = (text, ms) => {
      const own = parseOffset(text);
      return Number.isFinite(own) ? own : -new Date(ms).getTimezoneOffset();
    };
    const start = startUtc + offset(r.start_utc_offset, startUtc) * 60000; // local wall clock
    const end = endUtc + offset(r.end_utc_offset, endUtc) * 60000;
    const startDay = wallDay(start);
    if (!nearWindow(startDay, window)) return;
    const asleep = num(r.minutes_asleep);
    csvSleeps.set(r.sleep_id, {
      start, end, startUtc, endUtc, startDay, type: (r.sleep_type || '').toLowerCase(),
      asleep, awake: num(r.minutes_awake), inBed: num(r.minutes_in_sleep_period),
      source: r.data_source || '', staged: false,
      stages: { deep: 0, light: 0, rem: 0, wake: 0, asleep: 0 },
    });
  }));
  await each('stages', csv((r) => {
    const s = csvSleeps.get(r.sleep_id);
    if (!s) return;
    const length = (parseIso(r.sleep_stage_end) - parseIso(r.sleep_stage_start)) / 60000;
    const key = { DEEP: 'deep', LIGHT: 'light', REM: 'rem', AWAKE: 'wake', WAKE: 'wake', ASLEEP: 'asleep' }[
      (r.sleep_stage_type || '').toUpperCase()];
    if (!key || !(length > 0)) return;
    s.stages[key] += length;
    if (key === 'deep' || key === 'light' || key === 'rem') s.staged = true;
  }));

  const wanted = new Set([...logs.values()].map((record) => record.logId));
  await each('sleepScore', csv((r) => {
    const id = String(r.sleep_log_entry_id);
    if (!wanted.has(id)) return;
    logs.forEach((record) => {
      if (record.logId === id) record.columns['Sleep Score'] = fmtNum(num(r.overall_score), 0);
    });
  }));

  const rows = [...logs.values()].map((record) => sleepRecord(record.columns, record.startDay));
  const jsonSpans = [...logs.values()];
  const copies = [...csvSleeps.values()]
    .filter((s) => !jsonSpans.some((log) => s.start < log.end && log.start < s.end))
    .map((s) => ({
      // clusters are formed on UTC instants, rows are written in local time
      start: s.startUtc, end: s.endUtc, source: s.source, staged: s.staged,
      amount: Number.isFinite(s.asleep) ? s.asleep : (s.endUtc - s.startUtc) / 60000,
      sleep: s,
    }));
  bestSourceClusters(copies).forEach(({ chosen }) => {
    chosen.filter((c) => inWindow(c.sleep.startDay, window))
      .forEach((c) => rows.push(sleepRecord(csvColumns(c.sleep), c.sleep.startDay)));
  });
  return sleepResult(rows, window, parsingErrors);
}
