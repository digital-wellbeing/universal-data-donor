/**
 * Study links: `?studyId=wisp&platform=applehealth`.
 *
 * `studyId` selects a study configuration (public/config/studies/<id>.json) that narrows what a
 * platform extracts. It is separate from `?study=`, which is only a display label.
 *
 * Everything here fails closed. A link that looks as if it was meant to carry a study identifier
 * but does not carry exactly one well-formed one is an error. It must never be treated as a link
 * without a study, because those extract everything the platform's parser reads.
 */

export const STUDY_PARAM = 'studyId';
export const STUDY_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const PLATFORM_ID_RE = /^[a-z]{1,32}$/;

// "studyid", "StudyID", "study_id", "study-id", "amp;studyId" (a link copied from HTML source)...
const looksLikeStudyKey = (key) => key.replace(/^(amp;)+/i, '').toLowerCase().replace(/[^a-z]/g, '') === 'studyid';
// Prolific appends its own STUDY_ID next to PROLIFIC_PID to links by default; that pair is not ours.
const isProlificStudyKey = (key, entries) => key === 'STUDY_ID' && entries.some(([other]) => other === 'PROLIFIC_PID');
// "?platform=applehealth%26studyId=wisp": an encoded "&" buries the identifier in the platform.
const mentionsStudyKey = (value) => /study[\s_-]?id\s*=/i.test(value);

/**
 * @param {string} search - window.location.search
 * @returns {null | {valid: boolean, studyId: ?string, platform: ?string, search: string}}
 *   null when the link has nothing to do with a study.
 */
export const readStudyRequest = (search) => {
  const entries = Array.from(new URLSearchParams(search || ''));
  const studyEntries = entries.filter(([key]) => looksLikeStudyKey(key) && !isProlificStudyKey(key, entries));
  const platforms = entries.filter(([key]) => key.toLowerCase() === 'platform');
  const buried = platforms.some(([, value]) => mentionsStudyKey(value));
  if (studyEntries.length === 0 && !buried) return null;

  const invalid = { valid: false, studyId: null, platform: null, search };
  if (buried || studyEntries.length !== 1) return invalid;
  const [[key, studyId]] = studyEntries;
  if (key !== STUDY_PARAM || !STUDY_ID_RE.test(studyId)) return invalid;
  if (platforms.length > 1) return invalid;
  if (platforms.length === 1 && (platforms[0][0] !== 'platform' || !PLATFORM_ID_RE.test(platforms[0][1]))) {
    return invalid;
  }
  return { valid: true, studyId, platform: platforms.length === 1 ? platforms[0][1] : null, search };
};

let captured; // undefined until read; null when the link had no study

/** The study request of this visit, remembered because in-app navigation drops the query string. */
export const getStudyRequest = () => {
  if (captured === undefined) captured = readStudyRequest(window.location.search);
  return captured;
};

/** Record the platform chosen on a study's platform picker. */
export const setStudyPlatform = (platform) => {
  const request = getStudyRequest();
  if (!request || !request.valid) return;
  const params = new URLSearchParams({ [STUDY_PARAM]: request.studyId, platform });
  captured = readStudyRequest(`?${params}`);
};

/** The query string that keeps a study visit a study visit; '' outside a study. */
export const studySearch = () => {
  const request = getStudyRequest();
  return request ? request.search : '';
};

/**
 * Put the study query string back into the address bar after in-app navigation, so that a reload,
 * a restored tab or a bookmark cannot turn a study visit into a full-extraction visit.
 */
export const keepStudyInUrl = () => {
  const search = studySearch();
  if (search && window.location.search !== search) {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}${window.location.hash}`);
  }
};

/** For tests: forget what was captured. */
export const resetStudyRequest = () => { captured = undefined; };
