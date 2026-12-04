/**
 * Each study platform, on a synthetic export holding non-sleep data, personal details and nights
 * outside the window: none of it may come out of the parser.
 */
import { getParser } from '../utils/parserFactory';
import { getValidator } from '../utils/validatorFactory';
import { PROFILES } from './studyConfig';
import { enforceStudy } from './enforceStudy';
import { addDays } from './studyWindow';
import { BUILDERS, MARKERS, excludedDays, fixtureDays } from './__fixtures__/studyExports';

const study = require('../../public/config/studies/wisp.json');
const NOW = new Date(2026, 11, 4, 12, 0, 0); // local noon, 4 December 2026
const days = fixtureDays(NOW);

const parse = async (platform, files) => {
  const parser = await getParser(PROFILES['sleep-only'].parsers[platform]);
  const input = platform === 'fitbit' ? files : files[0];
  return parser(input, undefined, { sleepOnly: true, windowMonths: 1, now: NOW });
};

const publicColumns = (row) => Object.keys(row).filter((key) => !key.startsWith('_'));
const startColumn = (platform) => (platform === 'garmin' ? 'Sleep Start (GMT)' : 'Sleep Start');

test('the window these tests use', () => {
  expect(days).toMatchObject({ from: '2026-11-04', edge: '2026-11-04', before: '2026-11-03' });
});

describe.each(Object.keys(study.platforms))('%s, sleep only', (platform) => {
  let result;
  beforeAll(async () => {
    result = await parse(platform, await BUILDERS[platform](days));
  });

  test('builds the Sleep table and nothing else, with exactly the study columns', () => {
    expect(Object.keys(result.data)).toEqual(['Sleep']);
    const columns = study.platforms[platform].tables.Sleep;
    result.data.Sleep.forEach((row) => expect(publicColumns(row)).toEqual(columns));
  });

  test('no activity, heart rate, location, profile, device or source detail comes out', () => {
    const text = JSON.stringify(result);
    MARKERS.forEach((marker) => expect(text).not.toContain(marker));
  });

  test('only records that started inside the window, including its first day', () => {
    const startDays = result.data.Sleep.map((row) => row._studyDay);
    expect(startDays).toContain(days.edge);
    expect(startDays).toContain(days.recent);
    startDays.forEach((day) => {
      expect(day >= days.from).toBe(true);
      expect(day <= days.today).toBe(true);
    });
    excludedDays(days).forEach((day) => expect(startDays).not.toContain(day));
    if (platform !== 'garmin') { // Garmin writes GMT: compared through _studyDay above
      result.data.Sleep.forEach((row) => expect(row[startColumn(platform)].slice(0, 10) >= days.from).toBe(true));
    }
    expect(result.metadata.studyWindow).toEqual({ months: 1, from: '2026-11-04', to: '2026-12-04' });
  });

  test('passes the platform validator and the study guard unchanged', async () => {
    const validator = await getValidator(platform === 'samsunghealth' ? 'samsungHealthValidator'
      : require(`../../public/config/platforms/${platform}.json`).general.validator);
    expect(validator(result).valid).toBe(true);
    const guarded = enforceStudy(result.data, { window: { months: 1 }, tables: study.platforms[platform].tables }, NOW);
    expect(guarded.data.Sleep).toHaveLength(result.data.Sleep.length);
  });

  test('refuses to run without a study configuration or a window', async () => {
    const parser = await getParser(PROFILES['sleep-only'].parsers[platform]);
    const [file] = await BUILDERS[platform](days);
    await expect(parser(file)).rejects.toThrow('study configuration');
    await expect(parser(file, undefined, { sleepOnly: true })).rejects.toThrow('window');
    await expect(parser(file, undefined, { sleepOnly: true, windowMonths: 0 })).rejects.toThrow('window');
  });

  test('an export with nothing recent enough gives no table and says why', async () => {
    const stale = { ...days, recent: days.old, edge: days.ancient, future: days.before };
    const files = await BUILDERS[platform](stale);
    const nothing = await parse(platform, files);
    // the fitbit fixture's "recent minus one day" nap moves with `recent`, so it is old too
    expect(nothing.data).toEqual({});
    expect(nothing.parsingErrors.tablesNotParsed[0].reason).toContain('2026-11-04');
  });
});

describe('platform details', () => {
  test('apple: one row per night or nap, overlapping sources not summed, phone in-bed time borrowed', async () => {
    const { data } = await parse('applehealth', await BUILDERS.applehealth(days));
    expect(data.Sleep.map((r) => [r._studyDay, r['Sleep Start']])).toEqual([
      [days.edge, `${days.edge} 23:30`],
      [days.recent, `${days.recent} 13:00`], // nap
      [days.recent, `${days.recent} 23:30`],
    ]);
    expect(data.Sleep[2]).toMatchObject({
      Date: addDays(days.recent, 1),
      'Sleep End': `${addDays(days.recent, 1)} 06:40`,
      'Asleep (min)': '420',
      'Core (min)': '150', 'Deep (min)': '60', 'REM (min)': '210', 'Awake (min)': '10',
      'In Bed (min)': '450',
    });
  });

  test('samsung: the staged watch record is used, not the phone copy', async () => {
    const { data } = await parse('samsunghealth', await BUILDERS.samsunghealth(days));
    expect(data.Sleep).toHaveLength(2);
    expect(data.Sleep[1]).toMatchObject({
      'Recorded (min)': '450', 'Light (min)': '150', 'Deep (min)': '60', 'REM (min)': '60', 'Sleep Score': '81',
    });
  });

  test('fitbit: both ZIP parts are read; JSON nights get their score, CSV naps are added', async () => {
    const { data } = await parse('fitbit', await BUILDERS.fitbit(days));
    expect(data.Sleep.map((r) => r['Sleep Start'])).toEqual([
      `${days.edge} 23:30`, `${addDays(days.recent, -1)} 14:00`, `${days.recent} 23:30`,
    ]);
    expect(data.Sleep[2]).toMatchObject({ 'Sleep Score': '80', 'Main Sleep': 'Yes', Type: 'Stages', 'Asleep (min)': '400' });
    expect(data.Sleep[1]).toMatchObject({ 'Sleep Score': '', Type: 'Classic', 'Asleep (min)': '40' });
  });

  test('a night starting just after midnight on the first day is kept', async () => {
    const parser = await getParser('fitbitSleepParser');
    const JSZip = require('jszip');
    const zip = new JSZip();
    const log = (id, start, end) => ({ logId: id, startTime: `${start}.000`, endTime: `${end}.000`, minutesAsleep: 300 });
    zip.file('Takeout/Fitbit/Global Export Data/sleep-2026-01-01.json', JSON.stringify([
      log(1, `${days.edge}T00:00:00`, `${days.edge}T07:00:00`),
      log(2, `${days.before}T23:59:00`, `${days.edge}T08:00:00`),
    ]));
    const file = new File([await zip.generateAsync({ type: 'uint8array' })], 't.zip');
    const { data } = await parser([file], undefined, { sleepOnly: true, windowMonths: 1, now: NOW });
    expect(data.Sleep.map((r) => r['Sleep Start'])).toEqual([`${days.edge} 00:00`]);
  });
});
