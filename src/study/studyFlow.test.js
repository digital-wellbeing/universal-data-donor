/**
 * The whole app, from a study link to the request that would be sent: consent, upload of a
 * synthetic export, review, "Yes, donate". Only the Cloudflare widget and the network are faked.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import App from '../App';
import { ConfigProvider } from '../ConfigContext';
import postWithProgress from '../utils/postWithProgress';
import { resetStudyRequest } from './studyRequest';
import { BUILDERS, MARKERS, excludedDays, fixtureDays } from './__fixtures__/studyExports';

jest.mock('../utils/postWithProgress');
jest.mock('../components/TurnstileWidget', () => {
  const { useEffect } = require('react');
  return function FakeTurnstile({ onToken }) {
    useEffect(() => { onToken('test-token'); }, [onToken]);
    return null;
  };
});
jest.mock('../components/filterTour', () => ({ startFilterTour: jest.fn(), hasSeenFilterTour: () => true }));

jest.setTimeout(30000);

// The data grid hashes its styles with TextEncoder.encodeInto, which the test polyfill lacks.
global.TextEncoder.prototype.encodeInto = function encodeInto(text, target) {
  const bytes = this.encode(text).subarray(0, target.length);
  target.set(bytes);
  return { read: text.length, written: bytes.length };
};

const fs = require('fs');
const path = require('path');

const study = require('../../public/config/studies/wisp.json');
const PUBLIC = path.join(__dirname, '../../public');
let requested;

beforeEach(() => {
  requested = [];
  resetStudyRequest();
  postWithProgress.mockReset();
  postWithProgress.mockResolvedValue({ status: 200, json: { ok: true } });
  global.fetch = jest.fn(async (url) => {
    requested.push(url);
    const file = path.join(PUBLIC, url.replace(/^\/datadonation/, ''));
    const exists = fs.existsSync(file) && fs.statSync(file).isFile();
    // like the web server: unknown paths get index.html with status 200
    return { ok: true, status: 200, json: async () => JSON.parse(exists ? fs.readFileSync(file, 'utf8') : '<!doctype html>') };
  });
  URL.createObjectURL = jest.fn(() => 'blob:test');
  URL.revokeObjectURL = jest.fn();
  HTMLAnchorElement.prototype.click = jest.fn();
});

afterEach(() => { delete global.fetch; window.history.pushState({}, '', '/'); });

const open = (search) => {
  window.history.pushState({}, '', `/${search}`);
  return render(<BrowserRouter><ConfigProvider><App /></ConfigProvider></BrowserRouter>);
};

const toReview = async (platform, files) => {
  fireEvent.click(await screen.findByLabelText(study.page.consent.agreementCheckbox));
  fireEvent.click(screen.getByRole('button', { name: study.page.consent.agreeButton }));
  fireEvent.change(await screen.findByTestId('file-input'), { target: { files } });
  fireEvent.click(screen.getByTestId('proceed-button'));
  await screen.findByText(study.page.filter.donationPrompt, {}, { timeout: 15000 });
};

describe.each(Object.keys(study.platforms))('WISP link, %s', (platform) => {
  test('only recent sleep records reach the donation', async () => {
    const days = fixtureDays(new Date());
    const search = `?studyId=wisp&platform=${platform}&study=Injected%20Label&ethics=FAKE-1`;
    open(search);
    expect(await screen.findByRole('heading', { name: study.page.consent.title })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Injected Label|FAKE-1/);
    expect(document.body.textContent).toContain('up to 4 weeks after your final session');
    expect(document.body.textContent).toContain('within 3 days of your final session');

    await toReview(platform, await BUILDERS[platform](days));
    expect(window.location.pathname).toBe('/filter');
    expect(window.location.search).toBe(search); // a reload stays in the study
    expect(screen.getByTestId('study-window-notice').textContent).toContain(days.from);
    MARKERS.forEach((marker) => expect(document.body.textContent).not.toContain(marker));

    fireEvent.click(screen.getByRole('button', { name: study.page.filter.donateButton }));
    await waitFor(() => expect(postWithProgress).toHaveBeenCalledTimes(1));
    const raw = postWithProgress.mock.calls[0][1];
    const body = JSON.parse(raw);

    expect(Object.keys(body).sort()).toEqual(['donation', 'platform', 'studyId']);
    expect(body).toMatchObject({ platform, studyId: 'wisp' });
    const { donation } = body;
    expect(donation).toMatchObject({ studyId: 'wisp', platform, studyInfo: null });
    expect(donation.submissionId).toMatch(/^\d{16}$/);
    expect(donation.windowFilter).toEqual({ months: 1, from: days.from, to: days.today });
    expect(donation.parsingErrors).toEqual({ sheetsNotFound: [], tablesNotParsed: [] });
    expect(Object.keys(donation.data)).toEqual(['Sleep']);
    expect(donation.data.Sleep.length).toBeGreaterThanOrEqual(2);
    donation.data.Sleep.forEach((row) => expect(Object.keys(row)).toEqual(study.platforms[platform].tables.Sleep));
    MARKERS.forEach((marker) => expect(raw).not.toContain(marker));
    if (platform !== 'garmin') {
      donation.data.Sleep.forEach((row) => expect(row['Sleep Start'].slice(0, 10) >= days.from).toBe(true));
      excludedDays(days).forEach((day) => expect(raw).not.toContain(`"Sleep Start":"${day}`));
    }
    expect(raw).not.toContain(days.old);
    expect(raw).not.toContain(days.ancient);
    expect(raw).not.toContain(days.future);

    expect(await screen.findByText(study.page.thankyou.successMessage)).toBeInTheDocument();
    expect(screen.getByText(study.page.thankyou.saveId)).toBeInTheDocument();
    expect(window.location.search).toBe(search);
  });
});

const deleteButton = () => screen.queryByRole('button', { name: new RegExp(study.page.filter.deleteSelectedRows, 'i') });

test('nothing is ticked for deletion on arrival; deleting every ticked row sends nothing', async () => {
  open('?studyId=wisp&platform=garmin');
  await toReview('garmin', await BUILDERS.garmin(fixtureDays(new Date())));
  expect(deleteButton()).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: /select all rows/i }));
  fireEvent.click(deleteButton());
  fireEvent.click(screen.getByRole('button', { name: study.page.filter.donateButton }));
  expect(await screen.findByText(/nothing was sent/i)).toBeInTheDocument();
  expect(postWithProgress).not.toHaveBeenCalled();
});

test('only the ticked row is deleted; the others are sent', async () => {
  open('?studyId=wisp&platform=garmin');
  await toReview('garmin', await BUILDERS.garmin(fixtureDays(new Date())));
  const before = screen.getAllByRole('checkbox', { name: /select row/i }).length;
  expect(before).toBeGreaterThanOrEqual(2);
  fireEvent.click(screen.getAllByRole('checkbox', { name: /select row/i })[0]);
  fireEvent.click(deleteButton());
  fireEvent.click(screen.getByRole('button', { name: study.page.filter.donateButton }));
  await waitFor(() => expect(postWithProgress).toHaveBeenCalledTimes(1));
  expect(JSON.parse(postWithProgress.mock.calls[0][1]).donation.data.Sleep).toHaveLength(before - 1);
});

test('the picker of a study link shows only the study platforms and loads the study configuration', async () => {
  open('?studyId=wisp');
  expect(await screen.findByRole('heading', { level: 1, name: study.selector.title })).toBeInTheDocument();
  const text = document.body.textContent;
  ['Apple Health', 'Garmin', 'Samsung Health', 'Fitbit'].forEach((name) => expect(text).toContain(name));
  ['PlayStation', 'Instagram', 'Google Takeout (all)', 'Health Connect', 'ActivityWatch'].forEach((name) => expect(text).not.toContain(name));
  fireEvent.click(screen.getByText(study.selector.descriptions.garmin));
  expect(await screen.findByRole('heading', { name: study.page.consent.title })).toBeInTheDocument();
  expect(window.location.search).toBe('?studyId=wisp&platform=garmin');
});

describe('fail closed', () => {
  test.each([
    ['an unknown study', '?studyId=nope&platform=applehealth'],
    ['an unknown study without a platform', '?studyId=wsip'],
    ['a platform the study does not offer', '?studyId=wisp&platform=googletakeout'],
    ['a platform that does not exist', '?studyId=wisp&platform=nothing'],
    ['an empty identifier', '?studyId=&platform=applehealth'],
    ['a misspelt parameter', '?studyid=wisp&platform=applehealth'],
    ['an HTML-encoded link', '?platform=applehealth&amp;studyId=wisp'],
    ['a malformed identifier', '?studyId=WISP!&platform=applehealth'],
  ])('%s shows an error, with no way to upload', async (_, search) => {
    open(search);
    expect(await screen.findByTestId('study-error')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByTestId('file-input')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    // in particular the full-extraction fallback is never fetched
    expect(requested.some((url) => url.includes('playstation'))).toBe(false);
    expect(requested.every((url) => url.includes('/config/studies/'))).toBe(true);
    expect(postWithProgress).not.toHaveBeenCalled();
  });

  test('a study whose platform file cannot be loaded is an error too', async () => {
    const serve = global.fetch;
    global.fetch = jest.fn((url) => (url.includes('/platforms/') ? Promise.reject(new Error('offline')) : serve(url)));
    open('?studyId=wisp&platform=applehealth');
    expect(await screen.findByTestId('study-error')).toBeInTheDocument();
  });
});

test('a link without a study identifier behaves as before', async () => {
  open('?platform=garmin&study=Some%20Study');
  const garmin = require('../../public/config/platforms/garmin.json');
  expect(await screen.findByRole('heading', { name: garmin.page.consent.title })).toBeInTheDocument();
  expect(document.body.textContent).toContain('Some Study');
  expect(requested.some((url) => url.includes('/config/studies/'))).toBe(false);
});

// Last in the file: the app remembers the study label of its first visit.
test('outside a study too, nothing is selected for deletion on arrival; only ticked rows go', async () => {
  const { page } = require('../../public/config/platforms/garmin.json');
  const remove = () => screen.queryByRole('button', { name: new RegExp(page.filter.deleteSelectedRows, 'i') });
  open('?platform=garmin');
  fireEvent.click(await screen.findByLabelText(page.consent.agreementCheckbox));
  fireEvent.click(screen.getByRole('button', { name: page.consent.agreeButton }));
  fireEvent.change(await screen.findByTestId('file-input'), { target: { files: await BUILDERS.garmin(fixtureDays(new Date())) } });
  fireEvent.click(screen.getByTestId('proceed-button'));
  await screen.findByText(page.filter.donationPrompt, {}, { timeout: 15000 });
  expect(remove()).toBeNull();

  const rows = screen.getAllByRole('checkbox', { name: /select row/i });
  expect(rows.length).toBeGreaterThanOrEqual(2);
  fireEvent.click(rows[0]);
  fireEvent.click(remove());
  expect(screen.getAllByRole('checkbox', { name: /select row/i })).toHaveLength(rows.length - 1);
  expect(remove()).toBeNull();
});
