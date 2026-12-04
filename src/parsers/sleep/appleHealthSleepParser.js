/**
 * Sleep-only reading of an Apple Health export, for study configurations.
 *
 * export.xml is streamed. Only <Record type="HKCategoryTypeIdentifierSleepAnalysis"> elements
 * are looked at; every other record, <Me>, activity summaries and workouts pass through unread.
 * Samples that cannot belong to the study window are not kept.
 *
 * One row per night or nap: a source's samples belong to the same episode while the gap between
 * them is at most an hour. Where several sources overlap, the one with stages, then the most
 * sleep, is used. Source and device names are used only to tell sources apart.
 */
import { openZip, isZip, streamBlobText } from '../../utils/zipReader';
import { createTagScanner, getAttr } from '../../utils/xmlTagStream';
import {
  fmtNum, formatDuration, formatLocal, localDay, sleepDay, detach, getOrCreate,
} from '../../utils/wearableFormat';
import { parseAppleDate, exportXmlCandidates, SLEEP_TYPE, SLEEP_STAGE } from '../appleHealthParser';
import { requireWindow, nearWindow, bestSourceClusters, sleepRecord, sleepResult, fileProblem } from './common';
import { inWindow } from '../../study/studyWindow';

const EPISODE_GAP_MS = 60 * 60000;

const newEpisode = (sample) => ({
  source: sample.source,
  start: sample.start,
  startOffset: sample.startOffset,
  end: sample.end,
  inBed: 0, unspecified: 0, core: 0, deep: 0, rem: 0, awake: 0,
  asleepStart: null, asleepEnd: null, bedStart: null, bedEnd: null,
});

const earlier = (a, ms, offset) => (!a || ms < a.ms ? { ms, offset } : a);
const later = (a, ms, offset) => (!a || ms > a.ms ? { ms, offset } : a);

const addSample = (episode, s) => {
  episode.end = Math.max(episode.end, s.end);
  episode[s.stage] += (s.end - s.start) / 60000;
  if (s.stage === 'inBed') {
    episode.bedStart = earlier(episode.bedStart, s.start, s.startOffset);
    episode.bedEnd = later(episode.bedEnd, s.end, s.endOffset);
  } else if (s.stage !== 'awake') {
    episode.asleepStart = earlier(episode.asleepStart, s.start, s.startOffset);
    episode.asleepEnd = later(episode.asleepEnd, s.end, s.endOffset);
  }
};

const asleepMinutes = (e) => e.unspecified + e.core + e.deep + e.rem;

const toEpisodes = (bySource) => {
  const episodes = [];
  bySource.forEach((samples) => {
    let current = null;
    samples.sort((a, b) => a.start - b.start || a.end - b.end).forEach((sample) => {
      if (!current || sample.start > current.end + EPISODE_GAP_MS) {
        current = newEpisode(sample);
        episodes.push(current);
      }
      addSample(current, sample);
    });
  });
  episodes.forEach((e) => {
    const asleep = asleepMinutes(e);
    e.staged = e.core + e.deep + e.rem > 0;
    e.amount = asleep > 0 ? asleep : e.inBed / 1e3;
    e.startDay = localDay(e.start, e.startOffset);
  });
  return episodes;
};

const toRow = (e, inBedElsewhere) => {
  const asleep = asleepMinutes(e);
  const from = asleep > 0 ? e.asleepStart : e.bedStart;
  const to = asleep > 0 ? e.asleepEnd : e.bedEnd;
  const inBed = e.inBed > 0 ? e.inBed : inBedElsewhere;
  return sleepRecord({
    Date: sleepDay(e.start, e.startOffset),
    'Sleep Start': formatLocal(from.ms, from.offset),
    'Sleep End': formatLocal(to.ms, to.offset),
    'Total Asleep': asleep > 0 ? formatDuration(asleep * 60) : '',
    'Asleep (min)': fmtNum(asleep > 0 ? asleep : NaN, 0),
    'In Bed (min)': fmtNum(inBed > 0 ? inBed : NaN, 0),
    'Core (min)': e.staged ? fmtNum(e.core, 0) : '',
    'Deep (min)': e.staged ? fmtNum(e.deep, 0) : '',
    'REM (min)': e.staged ? fmtNum(e.rem, 0) : '',
    'Awake (min)': e.staged || e.awake > 0 ? fmtNum(e.awake, 0) : '',
    'Unstaged Asleep (min)': e.unspecified > 0 ? fmtNum(e.unspecified, 0) : '',
  }, e.startDay);
};

export default async function parseAppleHealthSleep(file, onProgress, options) {
  const window = requireWindow(options);
  const parsingErrors = { sheetsNotFound: [], tablesNotParsed: [] };
  const bySource = new Map();
  const sourceIds = new Map();
  let correlationDepth = 0;
  let sawHealthData = false;

  const onRecord = (tag) => {
    if (getAttr(tag, 'type') !== SLEEP_TYPE) return;
    const stage = SLEEP_STAGE[getAttr(tag, 'value')];
    const start = parseAppleDate(getAttr(tag, 'startDate'));
    const end = parseAppleDate(getAttr(tag, 'endDate'));
    if (!stage || !start || !end || end.ms <= start.ms) return;
    if (!nearWindow(localDay(start.ms, start.offset), window)) return;
    const model = ((getAttr(tag, 'device') || '').match(/model:[^,>]*/) || [''])[0];
    const key = detach(`${getAttr(tag, 'sourceName') || ''}|${model}`);
    const source = getOrCreate(sourceIds, key, () => sourceIds.size);
    getOrCreate(bySource, source, () => []).push({
      source, stage, start: start.ms, end: end.ms, startOffset: start.offset, endOffset: end.offset,
    });
  };

  const scanner = createTagScanner((name, tag, kind) => {
    if (name === 'HealthData') sawHealthData = true;
    else if (name === 'Correlation') {
      if (kind === 'open') correlationDepth++;
      else if (kind === 'close') correlationDepth = Math.max(0, correlationDepth - 1);
    } else if (name === 'Record' && kind !== 'close' && correlationDepth === 0) onRecord(tag);
  });

  try {
    if (await isZip(file)) {
      const zip = await openZip(file);
      const [main] = exportXmlCandidates(zip.entries);
      if (!main) {
        fileProblem(parsingErrors, 'No export.xml was found inside the ZIP file.');
        return sleepResult([], window, parsingErrors);
      }
      await zip.streamText(main, (t) => scanner.push(t), onProgress);
    } else {
      await streamBlobText(file, (t) => scanner.push(t), onProgress);
    }
    scanner.end();
  } catch (error) {
    fileProblem(parsingErrors, 'The file could not be read. Is it the export.zip or export.xml from the Health app?');
    return sleepResult([], window, parsingErrors);
  }
  if (!sawHealthData) {
    fileProblem(parsingErrors, 'The file is not an Apple Health export.');
    return sleepResult([], window, parsingErrors);
  }

  const rows = [];
  bestSourceClusters(toEpisodes(bySource)).forEach(({ chosen, others }) => {
    // An episode with nothing but "awake" samples is not a sleep record.
    const used = chosen.filter((e) => inWindow(e.startDay, window) && (asleepMinutes(e) > 0 || e.inBed > 0));
    // Watches often record no "in bed" time: borrow the phone's for the same single night.
    const borrowed = chosen.length === 1
      ? Math.max(0, ...others.filter((e) => inWindow(e.startDay, window)).map((e) => e.inBed))
      : 0;
    used.forEach((e) => rows.push(toRow(e, borrowed)));
  });
  return sleepResult(rows, window, parsingErrors);
}
