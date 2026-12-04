/**
 * Shared by the sleep-only parsers that study configurations select (see src/study/studyConfig.js).
 * They build one table, "Sleep", with one row per night or nap, from records inside the study's
 * date window, and never build anything else.
 */
import { addDays, inWindow, studyWindow } from '../../study/studyWindow';
import { dayTimestamp } from '../../utils/wearableFormat';

/** The window these options ask for. These parsers refuse to run without one. */
export const requireWindow = (options) => {
  if (!options || options.sleepOnly !== true) throw new Error('This parser only runs with a study configuration');
  return studyWindow(options.now === undefined ? Date.now() : options.now, options.windowMonths);
};

/**
 * Whether a record starting on `day` is worth holding while records are grouped: the window
 * plus two days before it, so that a night which began just before the window is recognised as
 * one record (and then dropped whole) instead of being cut at the window's edge.
 */
export const nearWindow = (day, window) => day >= addDays(window.from, -2) && day <= window.latest;

/**
 * Several devices or apps often record the same sleep. Records that overlap in time form a
 * cluster, and only the best source's records in it are used: the one with sleep stages, then
 * the most sleep. Records need {start, end, source, staged, amount}.
 *
 * @returns {{chosen: Object[], others: Object[]}[]}
 */
export const bestSourceClusters = (records) => {
  const clusters = [];
  let current = null;
  [...records].sort((a, b) => a.start - b.start || a.end - b.end).forEach((record) => {
    if (current && record.start < current.end) {
      current.items.push(record);
      current.end = Math.max(current.end, record.end);
    } else {
      current = { end: record.end, items: [record] };
      clusters.push(current);
    }
  });
  return clusters.map(({ items }) => {
    const totals = new Map();
    items.forEach((r) => {
      const t = totals.get(r.source) || { staged: false, amount: 0 };
      totals.set(r.source, { staged: t.staged || r.staged, amount: t.amount + r.amount });
    });
    let best = null;
    let bestScore = -1;
    totals.forEach((t, source) => {
      const score = (t.staged ? 1e9 : 0) + t.amount;
      if (score > bestScore) { best = source; bestScore = score; }
    });
    return { chosen: items.filter((r) => r.source === best), others: items.filter((r) => r.source !== best) };
  });
};

/**
 * Add the hidden helpers the review page and the study guard use.
 * `startDay` is the local calendar date on which the record started.
 */
export const sleepRecord = (columns, startDay) => ({
  ...columns,
  _timestamp: dayTimestamp(columns.Date),
  _studyDay: startDay,
});

/**
 * The parser result. Messages are fixed text: nothing from the file (names, paths) goes into
 * them.
 *
 * @param {Object[]} rows
 * @param {Object} window
 * @param {{sheetsNotFound: string[], tablesNotParsed: Object[]}} parsingErrors
 */
export const sleepResult = (rows, window, parsingErrors) => {
  const kept = rows.filter((row) => inWindow(row._studyDay, window))
    .sort((a, b) => a._studyDay.localeCompare(b._studyDay) || a.Date.localeCompare(b.Date));
  const data = {};
  if (kept.length > 0) {
    data.Sleep = kept;
  } else if (parsingErrors.tablesNotParsed.length === 0) {
    parsingErrors.sheetsNotFound.push('Sleep');
    parsingErrors.tablesNotParsed.push({
      sheetName: 'Sleep', reason: `No sleep records starting on or after ${window.from} were found.`,
    });
  }
  return { data, parsingErrors, metadata: { studyWindow: { months: window.months, from: window.from, to: window.to } } };
};

export const fileProblem = (parsingErrors, reason) => {
  parsingErrors.tablesNotParsed.push({ sheetName: 'Sleep', reason });
};
