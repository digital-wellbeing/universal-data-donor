/**
 * The last guard in front of the review page and the donation package. The study parsers already
 * read nothing else; this makes the study configuration the outer limit even if a parser changes.
 */
import { inWindow, studyWindow } from './studyWindow';

const INTERNAL_KEYS = ['id', '_timestamp', '_studyDay'];
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * Keep only the study's columns of the study's tables, and only rows inside its date window.
 *
 * @param {Object<string, Object[]>} data
 * @param {{window: {months: number}, tables: Object<string, string[]>}} study
 * @param {number|Date} [now]
 * @returns {{data: Object<string, Object[]>, window: Object}}
 * @throws on a table the study does not collect.
 */
export const enforceStudy = (data, study, now = Date.now()) => {
  const window = studyWindow(now, study.window.months);
  const out = {};
  Object.entries(data || {}).forEach(([table, rows]) => {
    if (!has(study.tables, table)) throw new Error(`The table "${table}" is not part of this study`);
    const columns = study.tables[table];
    out[table] = rows.filter((row) => inWindow(row._studyDay, window)).map((row) => {
      const kept = {};
      [...columns, ...INTERNAL_KEYS].forEach((key) => {
        if (has(row, key)) kept[key] = row[key];
      });
      return kept;
    });
  });
  return { data: out, window };
};
