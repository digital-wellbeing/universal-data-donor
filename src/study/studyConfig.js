/**
 * Study configurations (public/config/studies/<studyId>.json) override a platform configuration.
 *
 * To add a study: add that JSON file and the matching entry in server/studies.py (the server
 * refuses donations for studies it does not know; server/tests/test_studies.py checks that the
 * two agree).
 *
 * The extraction profile decides which parser runs, from the table below. A study file cannot
 * name a parser, so it can never select one that extracts more than its profile.
 */

// TODO(WISP): before the WISP link goes to participants:
//   - fill the four [TO BE COMPLETED] placeholders in public/config/studies/wisp.json (they show on
//     the live page): ethics reference, collaborating institutions, deletion from the study server,
//     retention period;
//   - get ethics approval and update the "awaiting review" sentence in that file;
//   - add the study_id column to the live database (see server/mysql_schema.sql);
//   - test each platform below with a real export on a real phone, after agreeing how the test
//     donations are deleted; only then list it in WISP_DONATION_PLATFORMS in the WISP study app.
export const PROFILES = {
  'sleep-only': {
    tables: ['Sleep'],
    parsers: {
      applehealth: 'appleHealthSleepParser',
      garmin: 'garminSleepParser',
      samsunghealth: 'samsungSleepParser',
      fitbit: 'fitbitSleepParser',
    },
  },
};

const MAX_WINDOW_MONTHS = 120;

export class StudyError extends Error {
  /** @param {'invalid_link'|'unknown_study'|'platform_not_offered'|'invalid_config'} code */
  constructor(code, detail = '') {
    super(detail || code);
    this.name = 'StudyError';
    this.code = code;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

const requireThat = (condition, detail) => {
  if (!condition) throw new StudyError('invalid_config', detail);
};

/** Check a study file; throws StudyError rather than letting a half-written study run. */
export const validateStudyConfig = (study, studyId) => {
  requireThat(isObject(study), 'the study file is not an object');
  requireThat(study.studyId === studyId, 'the study file belongs to another study');
  requireThat(has(PROFILES, study.profile), 'unknown extraction profile');
  const profile = PROFILES[study.profile];
  const months = study.window && study.window.months;
  requireThat(Number.isInteger(months) && months >= 1 && months <= MAX_WINDOW_MONTHS, 'missing date window');
  requireThat(isObject(study.platforms) && Object.keys(study.platforms).length > 0, 'no platforms');
  Object.entries(study.platforms).forEach(([platform, entry]) => {
    requireThat(has(profile.parsers, platform), `profile ${study.profile} does not support ${platform}`);
    requireThat(isObject(entry) && isObject(entry.tables) && Object.keys(entry.tables).length > 0, 'no tables');
    Object.entries(entry.tables).forEach(([table, columns]) => {
      requireThat(profile.tables.includes(table), `profile ${study.profile} does not allow the table ${table}`);
      requireThat(Array.isArray(columns) && columns.length > 0 && columns.every(isText), 'bad column list');
    });
  });
  requireThat(isObject(study.page), 'no wording');
  ['consent', 'upload', 'filter', 'thankyou'].forEach((name) => requireThat(isObject(study.page[name]), `no ${name} wording`));
  const { consent, thankyou } = study.page;
  ['title', 'ethics', 'intro', 'process', 'donationAgreement', 'agreementCheckbox', 'agreeButton']
    .forEach((key) => requireThat(isText(consent[key]), `no consent ${key}`));
  requireThat(Array.isArray(consent.agreementPoints) && consent.agreementPoints.length > 0, 'no agreement points');
  ['successMessage', 'saveId', 'deleteFile', 'declineMessage']
    .forEach((key) => requireThat(isText(thankyou[key]), `no thank-you ${key}`));
  return study;
};

const fetchJson = async (url, fetchImpl) => {
  const response = await fetchImpl(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  // The static server answers unknown paths with index.html and status 200: parsing fails then.
  return response.json();
};

/** Load and check a study. `studyId` must already match STUDY_ID_RE (see studyRequest.js). */
export const loadStudyConfig = async (studyId, fetchImpl = fetch) => {
  let json;
  try {
    json = await fetchJson(`${process.env.PUBLIC_URL}/config/studies/${studyId}.json`, fetchImpl);
  } catch (error) {
    throw new StudyError('unknown_study', error.message);
  }
  return validateStudyConfig(json, studyId);
};

/**
 * A platform's own paragraphs (`sectionParagraphs`, keyed by section id) go at the end of that
 * section, so wording about one service shows only to people whose link names it. An id that no
 * section has is an error: the wording would otherwise disappear unnoticed.
 */
const addPlatformParagraphs = ({ sectionParagraphs = {}, ...consent }) => {
  const sections = consent.sections || [];
  Object.entries(sectionParagraphs).forEach(([id, paragraphs]) => {
    requireThat(sections.some((section) => section.id === id), `no consent section ${id}`);
    requireThat(Array.isArray(paragraphs) && paragraphs.every(isText), `bad paragraphs for section ${id}`);
  });
  if (Object.keys(sectionParagraphs).length === 0) return consent;
  return {
    ...consent,
    sections: sections.map((section) => (sectionParagraphs[section.id]
      ? { ...section, paragraphs: [...(section.paragraphs || []), ...sectionParagraphs[section.id]] }
      : section)),
  };
};

/**
 * The app configuration for one platform of a study. The consent wording replaces the platform's
 * entirely (nothing of its wording may leak into the study); other wording is overridden key by key.
 */
export const mergeStudyConfig = (base, study, platform) => {
  if (!has(study.platforms, platform)) throw new StudyError('platform_not_offered');
  const entry = study.platforms[platform];
  requireThat(isObject(base) && isObject(base.general) && isObject(base.page), 'unreadable platform configuration');
  requireThat(base.general.platformId === platform, 'platform configuration mismatch');
  const overrides = entry.page || {};
  const layer = (name) => ({ ...base.page[name], ...study.page[name], ...overrides[name] });
  const general = {
    ...base.general,
    ...study.general,
    ...entry.general,
    platformId: platform,
    parser: PROFILES[study.profile].parsers[platform],
    parserOptions: { sleepOnly: true, windowMonths: study.window.months },
  };
  // Without a site key the review page offers a download only: a study must be able to receive.
  requireThat(isText(general.turnstileSitekey), 'submission is not configured');
  return {
    ...base,
    general,
    page: {
      consent: addPlatformParagraphs({ ...study.page.consent, ...overrides.consent }),
      upload: layer('upload'),
      filter: layer('filter'),
      thankyou: layer('thankyou'),
    },
    study: {
      studyId: study.studyId,
      name: study.name,
      window: { months: study.window.months },
      tables: entry.tables,
    },
  };
};

export const loadStudyPlatformConfig = async (study, platform, fetchImpl = fetch) => {
  // Checked before fetching: only platforms listed in the study file are ever requested.
  if (!has(study.platforms, platform)) throw new StudyError('platform_not_offered');
  let base;
  try {
    base = await fetchJson(`${process.env.PUBLIC_URL}/config/platforms/${platform}.json`, fetchImpl);
  } catch (error) {
    throw new StudyError('invalid_config', error.message);
  }
  return mergeStudyConfig(base, study, platform);
};
