const parserImporters = {
  playstationParser: () => import('../parsers/playstationParser.js'),
  androidParser: () => import('../parsers/androidParser.js'),
  activitywatchParser: () => import('../parsers/activitywatchParser.js'),
  googlefitParser: () => import('../parsers/googlefitParser.js'),
  garminParser: () => import('../parsers/garminParser.js'),
  appleHealthParser: () => import('../parsers/appleHealthParser.js'),
  healthConnectParser: () => import('../parsers/healthConnectParser.js'),
  fitbitParser: () => import('../parsers/fitbitParser.js'),
  samsungHealthParser: () => import('../parsers/samsungHealthParser.js'),
  instagramParser: () => import('../parsers/instagramParser.js'),
  googleTakeoutParser: () => import('../parsers/googleTakeoutParser.js'),
  // Sleep-only readers, selected by study configurations (src/study/studyConfig.js).
  appleHealthSleepParser: () => import('../parsers/sleep/appleHealthSleepParser.js'),
  garminSleepParser: () => import('../parsers/sleep/garminSleepParser.js'),
  samsungSleepParser: () => import('../parsers/sleep/samsungSleepParser.js'),
  fitbitSleepParser: () => import('../parsers/sleep/fitbitSleepParser.js'),
};

export const getParser = async (parserName) => {
  const importer = parserImporters[parserName];
  if (!importer) {
    throw new Error(`Unknown parser: ${parserName}`);
  }
  const module = await importer();
  return module.default;
};

