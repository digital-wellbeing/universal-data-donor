/**
 * A study's date window: "the N months before the day you donate".
 *
 * Definition:
 *   - S is the participant's local calendar date (their browser's clock) at the moment of reading
 *     the file, and again at the moment of donating.
 *   - `from` is S minus N calendar months, with the day of month clamped (31 Mar minus one month
 *     is 28 or 29 Feb).
 *   - A record belongs to the window when the local calendar date on which it STARTED is `from`
 *     or later. "Local" is the offset stored with the record, or the browser's time zone where
 *     the export has none. A night that began before `from` is dropped whole, never trimmed.
 *   - A record without a readable start is dropped.
 *   - `latest` (S + 1 day) only rejects dates in the future; the extra day allows for a record
 *     made in a time zone ahead of the browser's.
 */
import { windowCutoff } from '../utils/timeWindow';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD of an instant in the browser's local time. */
export const localDateString = (date) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** A YYYY-MM-DD day moved by a number of days. */
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * @param {number|Date} now
 * @param {number} months - whole months, at least 1
 * @returns {{months: number, from: string, to: string, latest: string}}
 * @throws when there is no usable window: a study must never run without one.
 */
export const studyWindow = (now, months) => {
  if (!Number.isInteger(months) || months < 1) throw new Error('A study date window of at least one month is required');
  const today = new Date(now);
  if (Number.isNaN(today.getTime())) throw new Error('The current date could not be read');
  const to = localDateString(today);
  const cutoff = windowCutoff(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()), months);
  return { months, from: new Date(cutoff).toISOString().slice(0, 10), to, latest: addDays(to, 1) };
};

/** Whether a record that started on local day `day` belongs to the window. Unknown days do not. */
export const inWindow = (day, window) => typeof day === 'string' && DAY_RE.test(day)
  && day >= window.from && day <= window.latest;
