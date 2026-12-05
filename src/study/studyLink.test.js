import { readStudyRequest, getStudyRequest, setStudyPlatform, studySearch, keepStudyInUrl, resetStudyRequest } from './studyRequest';
import { studyWindow, inWindow, addDays } from './studyWindow';
import { enforceStudy } from './enforceStudy';
import { loadStudyConfig, loadStudyPlatformConfig, validateStudyConfig, mergeStudyConfig } from './studyConfig';

const fs = require('fs');
const path = require('path');

const wisp = () => JSON.parse(fs.readFileSync(path.join(__dirname, '../../public/config/studies/wisp.json'), 'utf8'));
const platformFile = (id) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../public/config/platforms/${id}.json`), 'utf8'));

/** Serves public/ the way the web server does: an unknown path gets index.html with status 200. */
const servePublic = async (url) => {
  const file = path.join(__dirname, '../../public', url.replace(/^\/datadonation/, ''));
  const exists = fs.existsSync(file);
  return { ok: true, status: 200, json: async () => JSON.parse(exists ? fs.readFileSync(file, 'utf8') : '<!doctype html>') };
};
let publicFetch;

beforeEach(() => { publicFetch = jest.fn(servePublic); });
afterEach(() => { resetStudyRequest(); window.history.pushState({}, '', '/'); });

describe('study links', () => {
  test.each([
    '', '?platform=applehealth', '?platform=googletakeout&study=Sleep%20Study&ethics=X', '?theme=default&study=wisp',
    '?platform=fitbit&PROLIFIC_PID=a&STUDY_ID=b&SESSION_ID=c',
  ])('%j is not a study link', (search) => {
    expect(readStudyRequest(search)).toBeNull();
  });

  test('a well-formed link', () => {
    expect(readStudyRequest('?studyId=wisp&platform=garmin')).toMatchObject({ valid: true, studyId: 'wisp', platform: 'garmin' });
    expect(readStudyRequest('?studyId=wisp')).toMatchObject({ valid: true, studyId: 'wisp', platform: null });
  });

  test.each([
    '?studyId=', '?studyId', '?studyid=wisp', '?StudyId=wisp', '?study_id=wisp', '?study-id=wisp',
    '?studyId=WISP', '?studyId=../platforms/garmin', '?studyId=wisp%20', '?studyId=wisp.json',
    '?studyId=wisp&studyId=wisp', '?studyId=wisp&studyid=other', `?studyId=${'a'.repeat(33)}`,
    '?studyId=wisp&platform=', '?studyId=wisp&platform=Garmin', '?studyId=wisp&platform=garmin&platform=fitbit',
    '?studyId=wisp&Platform=garmin', '?studyId=wisp&platform=../x',
    '?STUDY_ID=wisp', '?platform=applehealth&amp;studyId=wisp', '?platform=applehealth%26studyId=wisp', '?platform=applehealth%26studyid%3Dwisp',
  ])('%j was meant to name a study but does not: invalid, never "no study"', (search) => {
    expect(readStudyRequest(search)).toMatchObject({ valid: false });
  });

  test('the identifier is remembered and put back after navigation drops the query string', () => {
    window.history.pushState({}, '', '/?studyId=wisp&platform=garmin');
    expect(getStudyRequest().studyId).toBe('wisp');
    window.history.pushState({ key: 'kept' }, '', '/upload');
    expect(getStudyRequest().studyId).toBe('wisp');
    keepStudyInUrl();
    expect(window.location.pathname).toBe('/upload');
    expect(window.location.search).toBe('?studyId=wisp&platform=garmin');
    expect(window.history.state).toEqual({ key: 'kept' });
  });

  test('the platform chosen on a study picker is recorded', () => {
    window.history.pushState({}, '', '/?studyId=wisp');
    getStudyRequest();
    setStudyPlatform('fitbit');
    expect(studySearch()).toBe('?studyId=wisp&platform=fitbit');
  });

  test('outside a study the address is left alone', () => {
    window.history.pushState({}, '', '/?platform=garmin');
    getStudyRequest();
    window.history.pushState({}, '', '/upload');
    keepStudyInUrl();
    expect(window.location.search).toBe('');
    expect(studySearch()).toBe('');
  });
});

describe('the date window', () => {
  const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h);

  test('is the calendar month before the local day, clamped', () => {
    expect(studyWindow(at(2026, 12, 4), 1)).toEqual({ months: 1, from: '2026-11-04', to: '2026-12-04', latest: '2026-12-05' });
    expect(studyWindow(at(2027, 3, 31), 1).from).toBe('2027-02-28');
    expect(studyWindow(at(2028, 3, 31), 1).from).toBe('2028-02-29');
    expect(studyWindow(at(2027, 1, 15), 1).from).toBe('2026-12-15');
    expect(studyWindow(at(2026, 12, 4, 0), 1).from).toBe('2026-11-04');
    expect(studyWindow(at(2026, 12, 4, 23), 1).from).toBe('2026-11-04');
  });

  test('includes its first day, excludes the day before, unknown days and the future', () => {
    const w = studyWindow(at(2026, 12, 4), 1);
    expect(inWindow('2026-11-04', w)).toBe(true);
    expect(inWindow('2026-11-03', w)).toBe(false);
    expect(inWindow('2026-12-05', w)).toBe(true);
    expect(inWindow('2026-12-06', w)).toBe(false);
    ['', undefined, null, 'yesterday', 20261201].forEach((day) => expect(inWindow(day, w)).toBe(false));
  });

  test.each([0, -1, 1.5, '1', undefined, null, Infinity])('never runs without a whole number of months (%p)', (months) => {
    expect(() => studyWindow(Date.now(), months)).toThrow();
  });
});

describe('the study guard', () => {
  const study = { window: { months: 1 }, tables: { Sleep: ['Date'] } };
  const now = new Date(2026, 11, 4, 12);

  test('drops other columns and old or undated rows', () => {
    const { data } = enforceStudy({
      Sleep: [
        { Date: 'a', 'Device Name': 'x', _app: 'y', _studyDay: '2026-11-04', id: 1 },
        { Date: 'b', _studyDay: '2026-11-03' },
        { Date: 'c' },
      ],
    }, study, now);
    expect(data.Sleep).toEqual([{ Date: 'a', _studyDay: '2026-11-04', id: 1 }]);
  });

  test('throws on any other table', () => {
    expect(() => enforceStudy({ Sleep: [], 'Daily Activity': [] }, study, now)).toThrow('Daily Activity');
  });

  test('applied later, the window has moved on', () => {
    const rows = { Sleep: [{ Date: 'a', _studyDay: '2026-11-04' }] };
    expect(enforceStudy(rows, study, new Date(2026, 11, 5, 0, 1)).data.Sleep).toEqual([]);
    expect(addDays('2026-11-04', 1)).toBe('2026-11-05');
  });
});

describe('study configurations', () => {
  const platformJson = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../public/config/platforms/${name}.json`), 'utf8'));
  const consentText = (platform) => JSON.stringify(mergeStudyConfig(platformJson(platform), wisp(), platform).page.consent.sections);

  test('wording about one service shows only on the link for that service', () => {
    expect(consentText('garmin')).toContain('Garmin emails a download link');
    ['applehealth', 'samsunghealth', 'fitbit'].forEach((platform) => {
      expect(consentText(platform)).not.toContain('Garmin');
      expect(consentText(platform)).toContain('Please donate within 3 days of your final session.');
    });
  });

  test('platform paragraphs for a section that does not exist are refused', () => {
    const study = wisp();
    study.platforms.garmin.page.consent.sectionParagraphs = { nowhere: ['text'] };
    expect(() => mergeStudyConfig(platformJson('garmin'), study, 'garmin')).toThrow('no consent section nowhere');
  });

  test('WISP offers the four platforms, each with a sleep-only parser and a one-month window', async () => {
    const study = await loadStudyConfig('wisp', publicFetch);
    expect(Object.keys(study.platforms).sort()).toEqual(['applehealth', 'fitbit', 'garmin', 'samsunghealth']);
    for (const platform of Object.keys(study.platforms)) {
      // eslint-disable-next-line no-await-in-loop
      const config = await loadStudyPlatformConfig(study, platform, publicFetch);
      expect(config.general.parser).toMatch(/SleepParser$/);
      expect(config.general.parserOptions).toEqual({ sleepOnly: true, windowMonths: 1 });
      expect(config.general.encryptInBrowser).toBe(false);
      expect(config.general.turnstileSitekey).toBe(platformFile(platform).general.turnstileSitekey);
      expect(config.study).toMatchObject({ studyId: 'wisp', window: { months: 1 } });
      expect(Object.keys(config.study.tables)).toEqual(['Sleep']);
      expect(config.page.consent.title).toBe(study.page.consent.title);
      // none of the platform's own consent wording is carried over
      const own = platformFile(platform).page.consent;
      expect(config.page.consent.agreementPoints).toEqual(study.page.consent.agreementPoints);
      expect(JSON.stringify(config.page.consent)).not.toContain(own.intro);
    }
    expect(Boolean((await loadStudyPlatformConfig(study, 'fitbit', publicFetch)).general.multipleFiles)).toBe(true);
  });

  test('the wording states the decided deadlines and marks what is still open', () => {
    const text = JSON.stringify(wisp());
    ['within 3 days of your final session', 'up to 4 weeks after your final session', 'the month before the day you donate',
      'raw sleep records you donate are never shared', 'Zenodo',
      '[TO BE COMPLETED: ethics reference]', '[TO BE COMPLETED: collaborating institutions]',
      '[TO BE COMPLETED: deletion from the study server]', '[TO BE COMPLETED: retention period]',
    ].forEach((phrase) => expect(text).toContain(phrase));
    expect(text).not.toMatch(/preregist|6 months|six months/i);
  });

  test('an unknown study fails, also when the server answers with the app page', async () => {
    await expect(loadStudyConfig('nope', publicFetch)).rejects.toMatchObject({ code: 'unknown_study' });
    await expect(loadStudyConfig('wisp', async () => ({ ok: false, status: 404 }))).rejects.toMatchObject({ code: 'unknown_study' });
    await expect(loadStudyConfig('wisp', async () => { throw new Error('offline'); })).rejects.toMatchObject({ code: 'unknown_study' });
  });

  test('a platform the study does not offer is refused without fetching it', async () => {
    const study = wisp();
    for (const platform of ['googletakeout', 'healthconnect', 'playstation', 'constructor', '__proto__']) {
      // eslint-disable-next-line no-await-in-loop
      await expect(loadStudyPlatformConfig(study, platform, publicFetch)).rejects.toMatchObject({ code: 'platform_not_offered' });
    }
    expect(publicFetch).not.toHaveBeenCalled();
  });

  test.each([
    ['another study', (s) => { s.studyId = 'other'; }],
    ['no profile', (s) => { delete s.profile; }],
    ['unknown profile', (s) => { s.profile = 'everything'; }],
    ['no window', (s) => { delete s.window; }],
    ['no window length', (s) => { s.window.months = 0; }],
    ['a table outside the profile', (s) => { s.platforms.garmin.tables.Activities = ['Date']; }],
    ['a platform outside the profile', (s) => { s.platforms.googletakeout = s.platforms.garmin; }],
    ['no columns', (s) => { s.platforms.garmin.tables.Sleep = []; }],
    ['no consent wording', (s) => { delete s.page.consent.ethics; }],
    ['no agreement points', (s) => { s.page.consent.agreementPoints = []; }],
  ])('a study file with %s is rejected', (_, damage) => {
    const study = wisp();
    damage(study);
    expect(() => validateStudyConfig(study, 'wisp')).toThrow(expect.objectContaining({ code: 'invalid_config' }));
  });

  test('a study file cannot choose the parser or switch off the sleep-only options', () => {
    const study = wisp();
    study.general.parser = 'garminParser';
    study.platforms.garmin.general = { parser: 'garminParser', parserOptions: { windowMonths: 0 } };
    const config = mergeStudyConfig(platformFile('garmin'), study, 'garmin');
    expect(config.general.parser).toBe('garminSleepParser');
    expect(config.general.parserOptions).toEqual({ sleepOnly: true, windowMonths: 1 });
  });

  test('a study cannot run without somewhere to send the donation, or on the wrong platform file', () => {
    const base = platformFile('garmin');
    expect(() => mergeStudyConfig({ ...base, general: { ...base.general, turnstileSitekey: '' } }, wisp(), 'garmin'))
      .toThrow('submission is not configured');
    expect(() => mergeStudyConfig(platformFile('fitbit'), wisp(), 'garmin')).toThrow('mismatch');
  });
});
