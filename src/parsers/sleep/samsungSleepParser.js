/**
 * Sleep-only reading of a zipped Samsung Health "Download personal data" folder, for study
 * configurations.
 *
 * Only the sleep and sleep-stage CSV files are opened. Steps, heart rate, stress, exercise and
 * every other file stay compressed. One row per sleep session; where several devices recorded
 * the same sleep, the one with stages, then the most time, is used. Device ids are used only to
 * tell sources apart.
 */
import { openZip } from '../../utils/zipReader';
import { createCsvRecordStream } from '../../utils/csv';
import {
  fmtNum, formatDuration, formatLocal, localDay, sleepDay,
} from '../../utils/wearableFormat';
import { parseIso } from '../fitbitTime';
import { TYPES, STAGES, makeGetter, detectCsvLayout, instant } from '../samsungHealthParser';
import { requireWindow, nearWindow, bestSourceClusters, sleepRecord, sleepResult, fileProblem } from './common';
import { inWindow } from '../../study/studyWindow';

const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));

const toRow = (s) => {
  const duration = (s.end - s.start) / 60000;
  const asleep = s.staged ? s.light + s.deep + s.rem : duration;
  const stage = (v) => (s.staged ? fmtNum(v, 0) : '');
  return sleepRecord({
    Date: sleepDay(s.start, s.offset),
    'Sleep Start': formatLocal(s.start, s.offset),
    'Sleep End': formatLocal(s.end, s.offset),
    'Total Asleep': formatDuration(asleep * 60),
    'Asleep (min)': fmtNum(asleep, 0),
    'Recorded (min)': fmtNum(duration, 0),
    'Light (min)': stage(s.light),
    'Deep (min)': stage(s.deep),
    'REM (min)': stage(s.rem),
    'Awake (min)': stage(s.awake),
    'Efficiency (%)': fmtNum(s.efficiency, 0),
    'Sleep Score': fmtNum(s.score, 0),
  }, s.startDay);
};

export default async function parseSamsungSleep(file, onProgress, options) {
  const window = requireWindow(options);
  const parsingErrors = { sheetsNotFound: [], tablesNotParsed: [] };
  let zip;
  try {
    zip = await openZip(file);
  } catch (error) {
    fileProblem(parsingErrors, 'The ZIP file could not be opened.');
    return sleepResult([], window, parsingErrors);
  }

  // `<type>.<12-14 digit stamp>.csv`, outside the jsons/ and files/ folders.
  const filesOf = (type) => zip.entries.filter((e) => {
    if (/(?:^|\/)(?:jsons|files)\//.test(e.name)) return false;
    const m = e.name.slice(e.name.lastIndexOf('/') + 1).match(/^(.+)\.(\d{12,14})\.csv$/);
    return Boolean(m) && m[1] === type;
  });
  const sleepFiles = filesOf(TYPES.sleep);
  const stageFiles = filesOf(TYPES.stages);
  if (sleepFiles.length === 0) {
    fileProblem(parsingErrors, 'No Samsung Health sleep file was found in the ZIP file.');
    return sleepResult([], window, parsingErrors);
  }

  const total = sleepFiles.length + stageFiles.length;
  let done = 0;
  const read = async (entries, onRecord) => {
    for (const entry of entries) {
      try {
        let get = null;
        const csv = createCsvRecordStream((rec, header) => {
          if (!get) get = makeGetter(header);
          onRecord(rec, get);
        }, { detect: detectCsvLayout });
        // eslint-disable-next-line no-await-in-loop
        await zip.streamText(entry, (t) => csv.push(t));
        csv.end();
      } catch (error) {
        fileProblem(parsingErrors, 'A sleep file could not be read.');
      }
      done += 1;
      if (onProgress) onProgress(done / total);
    }
  };

  const sessions = new Map();
  await read(sleepFiles, (r, get) => {
    const { ms: start, offset } = instant(get, r);
    const end = parseIso(get(r, 'end_time'));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    const startDay = localDay(start, offset);
    if (!nearWindow(startDay, window)) return;
    sessions.set(get(r, 'datauuid'), {
      start, end, offset, startDay, source: get(r, 'deviceuuid') || '',
      efficiency: num(get(r, 'efficiency')), score: num(get(r, 'sleep_score')),
      awake: 0, light: 0, deep: 0, rem: 0, staged: false,
    });
  });
  await read(stageFiles, (r, get) => {
    const session = sessions.get(get(r, 'sleep_id'));
    if (!session) return;
    const key = STAGES[get(r, 'stage')];
    const length = (parseIso(get(r, 'end_time')) - parseIso(get(r, 'start_time'))) / 60000;
    if (!key || !(length > 0)) return;
    session[key] += length;
    session.staged = true;
  });

  const records = [...sessions.values()].map((s) => ({ ...s, amount: (s.end - s.start) / 60000 }));
  const rows = bestSourceClusters(records)
    .flatMap(({ chosen }) => chosen.filter((s) => inWindow(s.startDay, window)).map(toRow));
  return sleepResult(rows, window, parsingErrors);
}
