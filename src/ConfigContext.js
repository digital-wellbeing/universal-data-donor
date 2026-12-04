import React, { createContext, useState, useEffect, useContext } from 'react';
import { useLocation } from 'react-router-dom';
import PlatformSelector from './components/PlatformSelector';
import { getStudyInfo } from './utils/studyInfo';
import { getStudyRequest, keepStudyInUrl, setStudyPlatform } from './study/studyRequest';
import { loadStudyConfig, loadStudyPlatformConfig, StudyError } from './study/studyConfig';
import StudyLinkError from './study/StudyLinkError';

export const ConfigContext = createContext();

export const useConfig = () => {
  return useContext(ConfigContext);
};

export const ConfigProvider = ({ children }) => {
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showPlatformSelector, setShowPlatformSelector] = useState(false);
  const [study, setStudy] = useState(null); // the study file, when the link names a study
  const [studyError, setStudyError] = useState(null); // a StudyError code: a dead end
  const location = useLocation();
  // Information pages need no platform, so they show on their own route, also from the platform picker.
  const onInfoPage = /^\/(about|cookies|accessibility)\/?$/.test(location.pathname);

  const fetchConfig = async (platform) => {
    try {
      setLoading(true);

      // Validate platform to prevent directory traversal
      const validPlatforms = ['playstation', 'android', 'activitywatch', 'googlefit', 'garmin', 'applehealth', 'healthconnect', 'fitbit', 'samsunghealth', 'instagram', 'googletakeout'];
      const safePlatform = validPlatforms.includes(platform) ? platform : 'playstation';

      const response = await fetch(`${process.env.PUBLIC_URL}/config/platforms/${safePlatform}.json`);
      if (!response.ok) {
        throw new Error('Failed to fetch config');
      }
      const data = await response.json();
      setConfig(data);
      setShowPlatformSelector(false);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  // A study link (?studyId=..). Every failure ends on the error page: never on the platform
  // picker or a platform's own configuration, which would extract more than the study asks for.
  const openStudy = async (request) => {
    try {
      if (!request.valid) throw new StudyError('invalid_link');
      const loaded = await loadStudyConfig(request.studyId);
      setStudy(loaded);
      if (request.platform) {
        setConfig(await loadStudyPlatformConfig(loaded, request.platform));
      } else {
        setShowPlatformSelector(true);
      }
    } catch (err) {
      setStudyError(err instanceof StudyError ? err.code : 'invalid_config');
    } finally {
      setLoading(false);
    }
  };

  const openStudyPlatform = async (platform) => {
    try {
      setLoading(true);
      setStudyPlatform(platform);
      setConfig(await loadStudyPlatformConfig(study, platform));
      setShowPlatformSelector(false);
    } catch (err) {
      setStudyError(err instanceof StudyError ? err.code : 'invalid_config');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Remember the study identifier and the optional study details (?study=..&ethics=..) before
    // navigation drops the query string.
    const request = getStudyRequest();
    if (request) {
      openStudy(request);
      return;
    }
    getStudyInfo();

    // Get platform from URL parameter
    const urlParams = new URLSearchParams(window.location.search);
    const platform = urlParams.get('platform');

    if (platform) {
      // Platform specified in URL, load config directly
      fetchConfig(platform);
    } else {
      // No platform specified, show selector
      setShowPlatformSelector(true);
      setLoading(false);
    }
  }, []);

  useEffect(() => { keepStudyInUrl(); }, [location]);

  const handlePlatformSelect = (platform) => {
    if (study) openStudyPlatform(platform);
    else fetchConfig(platform);
  };

  if (onInfoPage) {
    return <ConfigContext.Provider value={config}>{children}</ConfigContext.Provider>;
  }

  if (loading) {
    return <div>Loading configuration...</div>;
  }

  if (studyError) {
    return <StudyLinkError code={studyError} />;
  }

  if (showPlatformSelector) {
    return (
      <PlatformSelector
        onSelectPlatform={handlePlatformSelect}
        allowedPlatformIds={study ? Object.keys(study.platforms) : undefined}
        heading={study ? study.selector : undefined}
      />
    );
  }

  if (error) {
    return <div>Error loading configuration: {error.message}</div>;
  }

  return (
    <ConfigContext.Provider value={config}>
      {children}
    </ConfigContext.Provider>
  );
};
