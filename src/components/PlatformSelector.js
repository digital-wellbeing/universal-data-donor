import React from 'react';
import { Box, Container } from '@mui/material';
import './PlatformSelector.css';

// Homepage sections, in display order. Every platform names one via `group`.
const PLATFORM_GROUPS = [
  { id: 'health', label: 'Health & wearables' },
  { id: 'screen', label: 'Screen time & gaming' },
  { id: 'social', label: 'Social media' },
];

/**
 * @param {Object} props
 * @param {(id: string) => void} props.onSelectPlatform
 * @param {string[]} [props.allowedPlatformIds] - a study's platforms; only these are offered
 * @param {{title: string, intro?: string, descriptions?: Object<string, string>}} [props.heading]
 *   a study's wording for the picker
 */
const PlatformSelector = ({ onSelectPlatform, allowedPlatformIds, heading }) => {
  const platforms = [
    {
      id: 'playstation',
      group: 'screen',
      name: 'PlayStation',
      logo: '/images/platforms/playstation.svg',
      description: 'Donate your PlayStation gaming data',
      color: '#003791'
    },
    {
      id: 'android',
      group: 'screen',
      name: 'Google Play Games',
      logo: '/images/platforms/android.svg',
      description: 'Donate your Google Play Games data',
      color: '#1E7F4F' // darker than Android green so labels meet 4.5:1 contrast
    },
    {
      id: 'activitywatch',
      group: 'screen',
      name: 'ActivityWatch',
      logo: '/images/platforms/activitywatch.svg',
      description: 'Donate your ActivityWatch usage data',
      color: '#5C5CD6'
    },
    {
      id: 'googlefit',
      group: 'health',
      name: 'Google Fit',
      logo: '/images/platforms/googlefit.svg',
      description: 'Donate your Google Fit activity data',
      color: '#1A73E8'
    },
    {
      id: 'garmin',
      group: 'health',
      name: 'Garmin',
      logo: '/images/platforms/garmin.svg',
      description: 'Donate your Garmin wearable health data',
      color: '#006BB6'
    },
    {
      id: 'applehealth',
      group: 'health',
      name: 'Apple Health',
      logo: '/images/platforms/applehealth.svg',
      description: 'Donate your iPhone and Apple Watch health data',
      color: '#E0234E'
    },
    {
      id: 'healthconnect',
      group: 'health',
      name: 'Health Connect',
      logo: '/images/platforms/healthconnect.svg',
      description: 'Donate the health data your Android apps and wearables share',
      color: '#3B7A57'
    },
    {
      id: 'fitbit',
      group: 'health',
      name: 'Fitbit',
      logo: '/images/platforms/fitbit.svg',
      description: 'Donate your Fitbit / Google Health data via Google Takeout',
      color: '#00747B' // darker than Fitbit's brand teal so labels meet 4.5:1 contrast
    },
    {
      id: 'samsunghealth',
      group: 'health',
      name: 'Samsung Health',
      logo: '/images/platforms/samsunghealth.svg',
      description: 'Donate your Galaxy Watch and Samsung Health data',
      color: '#0F7A4A' // darker so labels meet 4.5:1 contrast
    },
    {
      id: 'instagram',
      group: 'social',
      name: 'Instagram',
      logo: '/images/platforms/instagram.svg',
      description: 'Donate counts of your Instagram activity (no content)',
      color: '#C13584'
    },
    {
      id: 'googletakeout',
      group: 'screen',
      name: 'Google Takeout',
      logo: '/images/platforms/googletakeout.svg',
      description: 'Donate recent YouTube viewing times and Google health & gaming data',
      color: '#1A73E8'
    }
  ];

  // Only these platforms are shown on the homepage. The others remain fully
  // functional via a direct ?platform=<id> URL — add an id here to re-enable it.
  const ENABLED_PLATFORM_IDS = ['activitywatch', 'googlefit', 'googletakeout', 'garmin', 'applehealth', 'healthconnect', 'fitbit', 'samsunghealth', 'instagram'];
  const shownIds = allowedPlatformIds || ENABLED_PLATFORM_IDS;
  const descriptions = (heading && heading.descriptions) || {};
  // A study's picker never shows a platform's own description: it promises other data.
  const visiblePlatforms = platforms.filter((p) => shownIds.includes(p.id))
    .map((p) => (allowedPlatformIds ? { ...p, description: descriptions[p.id] || '' } : p));

  const handlePlatformClick = (platformId) => {
    // Update URL with platform parameter
    const url = new URL(window.location);
    url.searchParams.set('platform', platformId);
    window.history.pushState({}, '', url);

    // Notify parent component
    onSelectPlatform(platformId);
  };

  return (
    <Box className="platform-selector-wrapper">
      <Container maxWidth={false} disableGutters className="container platform-selector-container">
        {/* The visible title and subtitle live in the site header; this keeps the page's own <h1> for screen readers. */}
        {heading ? (
          <div className="text-center my-4">
            <h1 className="h3">{heading.title}</h1>
            {heading.intro && <p>{heading.intro}</p>}
          </div>
        ) : (
          <h1 className="sr-only">Select the platform you want to donate data from</h1>
        )}

        <div className="platform-groups">
          {PLATFORM_GROUPS.map((group) => {
            const groupPlatforms = visiblePlatforms.filter((p) => p.group === group.id);
            if (groupPlatforms.length === 0) return null;
            return (
              <section
                key={group.id}
                className="platform-group"
                data-count={Math.min(groupPlatforms.length, 3)}
                aria-labelledby={`group-${group.id}`}
              >
                <h2 id={`group-${group.id}`} className="platform-group-title">{group.label}</h2>
                <ul className="platform-grid">
                  {groupPlatforms.map((platform) => (
                    <li key={platform.id} className="platform-grid-item">
                      <button
                        type="button"
                        className="platform-card"
                        style={{ '--platform-color': platform.color }}
                        onClick={() => handlePlatformClick(platform.id)}
                      >
                        <span className="platform-logo-container">
                          <img
                            src={process.env.PUBLIC_URL + platform.logo}
                            alt=""
                            className="platform-logo"
                          />
                        </span>
                        <span className="platform-name">{platform.name}</span>
                        <span className="platform-description">{platform.description}</span>
                        <span className="platform-select-btn" aria-hidden="true">Select</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </Container>
    </Box>
  );
};

export default PlatformSelector;
