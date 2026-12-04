/**
 * Synthetic exports for the study tests, one per platform a study offers. Each holds what a real
 * export holds besides sleep (activity, heart rate, location, names, devices), nights older than
 * the study window, and nights on both sides of its edge. Nothing here is real data.
 */
import JSZip from 'jszip';
import { addDays, localDateString, studyWindow } from '../studyWindow';

/** Strings and numbers that must never reach a donation. */
export const MARKERS = [
  'SECRET', 'Jane', 'jane@example.com', '1990-01-01', '51.2432', '-0.5876', '987654', '191919',
  'VfS0qUERdZ', 'watchUUID', 'phoneUUID', 'AutoSleep', 'Apple Watch', 'iPhone', 'DEVICE', 'Pixel',
  '3461959534', '119668965', 'auto_detected',
];

/**
 * The start days of the fixtures' records, relative to `now`:
 *   recent  well inside the window                  edge    the first day of the window
 *   before  the day before it (ends inside)         old / ancient / future  never donated
 */
export const fixtureDays = (now = new Date(), months = 1) => {
  const { from } = studyWindow(now, months);
  const today = localDateString(new Date(now));
  return {
    from,
    today,
    recent: addDays(today, -5),
    edge: from,
    before: addDays(from, -1),
    old: addDays(from, -30),
    ancient: addDays(from, -365),
    future: addDays(today, 10),
  };
};

/** Days whose records must not appear (as a start date) anywhere in a result. */
export const excludedDays = (d) => [d.before, d.old, d.ancient, d.future];

const asFile = async (entries, name = 'export.zip') => {
  const zip = new JSZip();
  Object.entries(entries).forEach(([path, content]) => zip.file(path, content));
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return new File([bytes], name, { type: 'application/zip' });
};

// Every night runs from 23:30 on its start day to 07:00 the next, so the one that starts the day
// before the window ends inside it.
const startDays = (d) => [d.recent, d.edge, d.before, d.old, d.ancient, d.future];
const START = '23:30:00';
const endDay = (day) => addDays(day, 1);

// ---- Apple Health ------------------------------------------------------------------------

const WATCH = 'device="&lt;&lt;HKDevice: 0x1&gt;, name:Apple Watch, model:Watch, hardware:Watch6,1&gt;"';
const PHONE = 'device="&lt;&lt;HKDevice: 0x2&gt;, name:iPhone, model:iPhone, hardware:iPhone13,2&gt;"';
const appleRecord = (type, value, start, end, source, device = '') =>
  `<Record type="${type}" sourceName="${source}" ${device} creationDate="${end}" startDate="${start}" endDate="${end}" value="${value}"/>`;
const appleSleep = (stage, start, end, source, device) =>
  appleRecord('HKCategoryTypeIdentifierSleepAnalysis', `HKCategoryValueSleepAnalysis${stage}`,
    `${start} +0000`, `${end} +0000`, source, device);

export const appleExport = async (d = fixtureDays()) => {
  const watch = 'Jane’s Apple Watch';
  const nights = startDays(d).map((day) => {
    const next = endDay(day);
    return [
      appleSleep('InBed', `${day} ${START}`, `${next} 07:00:00`, 'Jane’s iPhone', PHONE),
      appleSleep('AsleepCore', `${day} ${START}`, `${next} 02:00:00`, watch, WATCH),
      appleSleep('AsleepDeep', `${next} 02:00:00`, `${next} 03:00:00`, watch, WATCH),
      appleSleep('Awake', `${next} 03:00:00`, `${next} 03:10:00`, watch, WATCH),
      appleSleep('AsleepREM', `${next} 03:10:00`, `${next} 06:40:00`, watch, WATCH),
      // another app recording the same night: not summed
      appleSleep('Asleep', `${next} 00:30:00`, `${next} 05:00:00`, 'AutoSleep SECRET', ''),
    ].join('\n');
  });
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_GB">
 <ExportDate value="${d.today} 09:00:00 +0000"/>
 <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01" HKCharacteristicTypeIdentifierBiologicalSex="SECRET"/>
 ${appleRecord('HKQuantityTypeIdentifierStepCount', '987654', `${d.recent} 08:00:00 +0000`, `${d.recent} 09:00:00 +0000`, watch, WATCH)}
 ${appleRecord('HKQuantityTypeIdentifierHeartRate', '191919', `${d.recent} 08:00:00 +0000`, `${d.recent} 08:00:00 +0000`, watch, WATCH)}
 ${appleRecord('HKQuantityTypeIdentifierBodyMass', '987654', `${d.recent} 07:00:00 +0000`, `${d.recent} 07:00:00 +0000`, 'SECRET scales')}
 ${appleRecord('HKCategoryTypeIdentifierSexualActivity', 'SECRET', `${d.recent} 22:00:00 +0000`, `${d.recent} 22:00:00 +0000`, 'Jane’s iPhone', PHONE)}
 ${nights.join('\n')}
 ${appleSleep('AsleepCore', `${d.recent} 13:00:00`, `${d.recent} 13:40:00`, watch, WATCH)}
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" sourceName="SECRET run" startDate="${d.recent} 17:00:00 +0000" endDate="${d.recent} 17:30:00 +0000">
  <WorkoutRoute><FileReference path="/workout-routes/SECRET.gpx"/></WorkoutRoute>
 </Workout>
 <ActivitySummary dateComponents="${d.recent}" activeEnergyBurned="987654"/>
</HealthData>`;
  return asFile({
    'apple_health_export/export.xml': xml,
    'apple_health_export/export_cda.xml': '<ClinicalDocument>SECRET Jane</ClinicalDocument>',
    'apple_health_export/workout-routes/route.gpx': '<trkpt lat="51.2432" lon="-0.5876"/>',
  });
};

// ---- Garmin ------------------------------------------------------------------------------

// Garmin stores GMT only, and the parser takes the day in the browser's zone, so the GMT stamps
// are derived from local wall-clock times: the test then holds in any zone.
const gmt = (day, time) => new Date(`${day}T${time}`).toISOString().replace('Z', '').slice(0, 21);

export const garminExport = async (d = fixtureDays()) => {
  const night = (day) => ({
    calendarDate: endDay(day),
    sleepStartTimestampGMT: gmt(day, START),
    sleepEndTimestampGMT: gmt(endDay(day), '07:00:00'),
    deepSleepSeconds: 3600,
    lightSleepSeconds: 14400,
    remSleepSeconds: 5400,
    awakeSleepSeconds: 600,
    awakeCount: 2,
    restlessMomentCount: 31,
    averageRespiration: 14.2,
    sleepScores: { overallScore: 77, feedback: 'SECRET feedback' },
    deviceId: 3461959534,
    userProfilePK: 119668965,
    retro: 'SECRET',
    restingHeartRate: 191919,
  });
  const wellness = 'DI_CONNECT/DI-Connect-Wellness/';
  return asFile({
    [`${wellness}a_b_1_sleepData.json`]: JSON.stringify([
      ...startDays(d).map(night),
      { calendarDate: d.recent, deepSleepSeconds: 987654 }, // no start time: dropped
    ]),
    [`${wellness}1_userBioMetrics.json`]: JSON.stringify([{ name: 'SECRET Jane', weight: 987654 }]),
    'DI_CONNECT/DI-Connect-Aggregator/UDSFile_1.json': JSON.stringify([{ calendarDate: d.recent, totalSteps: 987654 }]),
    'DI_CONNECT/DI-Connect-Fitness/1_summarizedActivities.json': JSON.stringify(
      [{ summarizedActivitiesExport: [{ name: 'SECRET run', startLatitude: 51.2432, startLongitude: -0.5876 }] }]),
    'DI_CONNECT/DI-Connect-User/user_profile.json': JSON.stringify({ emailAddress: 'jane@example.com' }),
  });
};

// ---- Samsung Health ----------------------------------------------------------------------

const STAMP = '20260110120000';
const samsungFile = (type, header, rows) => [
  `﻿${type},6305105,7`,
  header.join(','),
  ...rows.map((r) => `${r.join(',')},`),
].join('\n') + '\n';
const prefixed = (type, columns) => columns.map((c) => `com.samsung.health.${type}.${c}`);

export const samsungExport = async (d = fixtureDays()) => {
  const dir = 'Samsung Health/samsunghealth_jane.doe_20260110120000/';
  const days = startDays(d);
  const sleepRows = days.flatMap((day, i) => {
    const start = `${day} ${START}.000`;
    const end = `${endDay(day)} 07:00:00.000`;
    return [
      [92, 81, start, end, 'UTC+0000', 'watchUUID01', 'SECRET comment', `sleep-${i}`],
      // the phone records the same night without stages: not used
      ['', '', start, end, 'UTC+0000', 'phoneUUID01', '', `phone-${i}`],
    ];
  });
  const stageRows = days.flatMap((day, i) => {
    const next = endDay(day);
    return [
      [`${day} ${START}.000`, `${next} 02:00:00.000`, 40002, `sleep-${i}`, 'UTC+0000', 'watchUUID01'],
      [`${next} 02:00:00.000`, `${next} 03:00:00.000`, 40003, `sleep-${i}`, 'UTC+0000', 'watchUUID01'],
      [`${next} 03:00:00.000`, `${next} 04:00:00.000`, 40004, `sleep-${i}`, 'UTC+0000', 'watchUUID01'],
    ];
  });
  const named = (type) => `${dir}${type}.${STAMP}.csv`;
  return asFile({
    [named('com.samsung.shealth.sleep')]: samsungFile('com.samsung.shealth.sleep',
      ['efficiency', 'sleep_score', ...prefixed('sleep', ['start_time', 'end_time', 'time_offset', 'deviceuuid', 'comment', 'datauuid'])],
      sleepRows),
    [named('com.samsung.health.sleep_stage')]: samsungFile('com.samsung.health.sleep_stage',
      ['start_time', 'end_time', 'stage', 'sleep_id', 'time_offset', 'deviceuuid'], stageRows),
    [named('com.samsung.shealth.tracker.pedometer_day_summary')]: samsungFile(
      'com.samsung.shealth.tracker.pedometer_day_summary', ['day_time', 'step_count'], [[`${d.recent} 00:00:00.000`, 987654]]),
    [named('com.samsung.shealth.tracker.heart_rate')]: samsungFile(
      'com.samsung.shealth.tracker.heart_rate', ['start_time', 'heart_rate'], [[`${d.recent} 09:00:00.000`, 191919]]),
    [named('com.samsung.shealth.exercise')]: samsungFile(
      'com.samsung.shealth.exercise', ['title', 'start_latitude', 'start_longitude'], [['SECRET run', 51.2432, -0.5876]]),
    [named('com.samsung.health.user_profile')]: samsungFile(
      'com.samsung.health.user_profile', ['key', 'value'], [['birth_date', '1990-01-01']]),
  });
};

// ---- Google Health / Fitbit (Google Takeout) ----------------------------------------------

const G = 'Takeout/Google Health/';
const PA = `${G}Physical Activity_GoogleData/`;
const HF = `${G}Health Fitness Data_GoogleData/`;
const GE = `${G}Global Export Data/`;
const csv = (header, rows) => [header, ...rows].join('\n') + '\n';

/** Two ZIP parts, as Google may split an export: JSON logs in one, the CSVs in the other. */
export const fitbitExport = async (d = fixtureDays()) => {
  const days = startDays(d);
  const json = days.map((day, i) => ({
    logId: 100 + i,
    dateOfSleep: endDay(day),
    startTime: `${day}T${START}.000`,
    endTime: `${endDay(day)}T07:00:00.000`,
    minutesAsleep: 400, minutesAwake: 40, timeInBed: 440, efficiency: 92,
    type: 'stages', logType: 'auto_detected', mainSleep: true, infoCode: 'SECRET',
    levels: { summary: { deep: { minutes: 60 }, light: { minutes: 250 }, rem: { minutes: 90 }, wake: { minutes: 40 } } },
  }));
  // CSV-only afternoon naps, on days with no overlapping JSON log
  const napDays = [addDays(d.recent, -1), d.old];
  const first = await asFile({
    [`${GE}sleep-2026-01-01.json`]: JSON.stringify(json),
    [`${GE}steps-2026-01-01.json`]: JSON.stringify([{ dateTime: '01/10/26 08:00:00', value: '987654' }]),
    [`${GE}heart_rate-2026-01-10.json`]: JSON.stringify([{ dateTime: '01/10/26 08:00:05', value: { bpm: 191919 } }]),
    [`${GE}exercise-0.json`]: JSON.stringify([{ logId: 9, activityName: 'SECRET run' }]),
  }, 'takeout-001.zip');
  const second = await asFile({
    [`${G}Sleep Score/sleep_score.csv`]: csv('sleep_log_entry_id,timestamp,overall_score,resting_heart_rate',
      days.map((day, i) => `${100 + i},${endDay(day)}T07:00:00Z,80,191919`)),
    [`${HF}UserSleeps_2026-01-01.csv`]: csv(
      'sleep_id,sleep_type,minutes_in_sleep_period,minutes_asleep,minutes_awake,start_utc_offset,sleep_start,end_utc_offset,sleep_end,data_source',
      napDays.map((day, i) => `${700 + i},CLASSIC,45,40,5,+00:00,${day}T14:00:00Z,+00:00,${day}T14:45:00Z,SECRET DEVICE`)),
    [`${PA}Steps/steps_2026-01-01.csv`]: csv('timestamp,steps,data source', [`${d.recent}T09:00:00Z,987654,Google Pixel Watch 3`]),
    [`${PA}Coarse Physical Location/coarse_location_2026-01-01.csv`]: csv('timestamp,latitude,longitude', [`${d.recent}T09:00:00Z,51.2432,-0.5876`]),
    [`${G}Your Profile/Profile.csv`]: csv('id,full_name,email_address,date_of_birth', ['X,Jane Doe,jane@example.com,1990-01-01']),
    [`${G}Paired Devices/Trackers.csv`]: csv('tracker_id,device_type', ['1,Pixel Watch 3']),
    'Takeout/YouTube and YouTube Music/history/watch-history.json': '[{"title":"SECRET video"}]',
  }, 'takeout-002.zip');
  return [first, second];
};

export const BUILDERS = {
  applehealth: async (d) => [await appleExport(d)],
  garmin: async (d) => [await garminExport(d)],
  samsunghealth: async (d) => [await samsungExport(d)],
  fitbit: fitbitExport,
};
