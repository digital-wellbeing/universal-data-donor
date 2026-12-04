import React from 'react';

const REASONS = {
  invalid_link: 'The study identifier in this link is incomplete or mistyped.',
  unknown_study: 'This page does not recognise the study named in this link, or could not load it.',
  platform_not_offered: 'This study does not accept data from the service named in this link.',
  invalid_config: 'The settings for this study could not be loaded.',
};

/**
 * A study link that cannot be honoured. Deliberately a dead end: there is no way from here to
 * the platform picker or an upload, because those would extract more than the study asks for.
 */
const StudyLinkError = ({ code }) => (
  <div className="container mt-5">
    <div className="alert alert-danger" role="alert" data-testid="study-error">
      <h1 className="h4">This study link cannot be used</h1>
      <p>{REASONS[code] || REASONS.invalid_config}</p>
      <p className="mb-0">
        No file has been read and nothing has been sent. Please open the link on your study page again.
        If it still does not work, contact the researchers running your study.
      </p>
    </div>
  </div>
);

export default StudyLinkError;
