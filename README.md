# Universal Data Donor

> ⚠️ **BETA VERSION**: This application is currently in beta. Users may encounter bugs or unexpected behavior. Please report any issues to the development team.

A React application that allows users to donate their gaming platform data for academic research while maintaining full control over what data is shared. Currently supports:
- **PlayStation** data exports (.xlsx)
- **Google Play Games Services** data from Google Takeout (.zip)
- **ActivityWatch** exports
- **Google Takeout** (all parts at once): Fit, Google Health/Fitbit, Play Games, Play Movies & TV and YouTube — see [Wearable & social-media exports](#wearable--social-media-exports)
- Wearables and social media — see [Wearable & social-media exports](#wearable--social-media-exports)

## 🚀 Live Demo

Try the application here:
- **PlayStation**: [https://digital-wellbeing.github.io/universal-data-donor/?platform=playstation](https://digital-wellbeing.github.io/universal-data-donor/?platform=playstation)
- **Google Play Games**: [https://digital-wellbeing.github.io/universal-data-donor/?platform=android](https://digital-wellbeing.github.io/universal-data-donor/?platform=android)

> **Note**: Use the `?platform=` URL parameter to select the platform. Defaults to PlayStation if no parameter is provided.

### Study details in the URL (optional)

Each link can carry the name of the study and its ethics code. They are shown to
the participant in parentheses on the consent page and recorded in the donation.

| Parameter | Example | Shown as |
|---|---|---|
| `study` | `study=Sleep%20and%20Screens` | "…to our study (Sleep and Screens)" |
| `ethics` | `ethics=ETH-2026-001` | "…to our study (ethics approval: ETH-2026-001)" |

```
https://digital-wellbeing.github.io/universal-data-donor/?platform=googletakeout&study=Sleep%20and%20Screens&ethics=ETH-2026-001
→ "You are about to start the process of donating data from your Google Takeout
   export to our study (Sleep and Screens; ethics approval: ETH-2026-001). …"
```

- Both are optional and work with every platform; without them the text is unchanged.
  The details go right after "our study" (or "our <Name> study") in the consent
  intro, so no per-platform config change is needed. If the intro has no such
  phrase they are appended to it.
- They are read once when the page loads (the query string is lost when the app
  moves from page to page) and saved in the donation package as `studyInfo`
  (`null` when none was given).
- They are only a label: anyone can type anything into a URL, so they prove nothing
  about ethics approval. Values are shown as plain text (never as HTML), stripped of
  control characters and cut to 120 characters.
- Code: `src/utils/studyInfo.js`.

### Study configurations (`?studyId=`)

`?study=` above is only a label. `?studyId=` is different: it selects a study's own
configuration, which narrows what a platform extracts and replaces its wording.

```
https://iemabot.surrey.ac.uk/datadonation/?studyId=wisp                          # picker, study's platforms only
https://iemabot.surrey.ac.uk/datadonation/?studyId=wisp&platform=applehealth
https://iemabot.surrey.ac.uk/datadonation/?studyId=wisp&platform=garmin
https://iemabot.surrey.ac.uk/datadonation/?studyId=wisp&platform=samsunghealth
https://iemabot.surrey.ac.uk/datadonation/?studyId=wisp&platform=fitbit          # Google Health / Fitbit via Takeout
```

- **Fail closed.** A malformed or unknown identifier, a misspelt parameter name
  (`studyid`, `study_id`), a repeated parameter, a platform the study does not offer,
  or a study file that does not load or validate shows an error page. The app never
  falls back to the platform picker or to a platform's full extraction.
  The one exception is Prolific's own `STUDY_ID`, ignored when `PROLIFIC_PID` is beside it.
- The study parameters are put back in the address bar after each page change, so
  reload and "Back to start" stay in the study.
- A study file (`public/config/studies/<id>.json`) names a **profile** defined in
  `src/study/studyConfig.js`, which fixes the parser per platform. The file cannot
  choose a parser or add tables beyond the profile's.
- Profile `sleep-only`: only the `Sleep` table, built by `src/parsers/sleep/`. Those
  parsers open only the sleep files of an export and emit no device, app or source
  names.
- **Date window** (`window.months`, fixed by the file; the participant cannot widen
  it). With S the donor's local date, both when the file is read and again when
  "Yes, donate" is clicked: a record is kept if the local date on which it *started*
  is on or after S minus that many calendar months (day clamped, so 31 March minus
  one month is 28 or 29 February). A night that started earlier is dropped whole.
  "Local" is the offset stored with the record, or the browser's time zone where the
  export has none (Garmin). Records without a readable start, or dated after S + 1,
  are dropped.
- The study guard (`src/study/enforceStudy.js`) re-applies tables, columns and window
  to whatever a parser returns, and the server checks them again (`server/studies.py`,
  see `server/README.md`, which also covers exporting one study's donations).
- To add a study: add `public/config/studies/<id>.json`, add the same limits to
  `server/studies.py`, and run both test suites. A new kind of restriction needs a new
  profile and its parsers.

## Features

### Multi-Platform Support
- **PlayStation**: Upload PlayStation data files (.xlsx format)
- **Google Play Games**: Upload Google Takeout files (.zip format) containing Google Play Games Services data
- Platform selection via URL parameter (`?platform=playstation` or `?platform=android`)
- Automatic format detection for Google Play data (JSON or HTML)

### Wearable & social-media exports

All parsing happens in the browser. Wearable parsers emit daily summaries
(plus per-night sleep and per-session exercise rows); none emit raw sample
streams, GPS, profiles, device identifiers or free text.

| `?platform=` | Upload | Tables |
|---|---|---|
| `garmin` | Garmin "Export Your Data" .zip | Daily Wellness, VO2max, Sleep, Activities, Devices |
| `googlefit` | Google Takeout "Fit" .zip | Daily metrics, Sessions |
| `applehealth` | iPhone Health → Export All Health Data: `export.zip` or `export.xml` (multi-GB, streamed) | Daily Activity, Sleep, Workouts |
| `healthconnect` | Android Health Connect → Export data: `Health Connect.zip` (SQLite, read by a pure-JS reader) | Daily Activity, Sleep, Exercise |
| `fitbit` | Google Takeout "Fitbit" / "Google Health" .zip (legacy JSON and 2024–2026 CSV layouts) | Daily Activity, Sleep, Exercise |
| `samsunghealth` | Samsung Health → Download personal data, folder compressed to .zip | Daily Activity, Sleep, Exercise |
| `instagram` | Instagram "Download your information" (JSON format) .zip | Daily Activity (counts only), Activity Totals, Topics |
| `googletakeout` | Google Takeout, **all .zip parts at once**: Fit, Google Health/Fitbit, Play Games Services, Play Movies & TV (watchlist, viewing history), YouTube history (HTML or JSON) | Source-labelled tables (`Google Fit - …`, `Google Health - …`, `Play Games - …`, `Play Movies & TV - Watchlist` / `Viewing History`, `YouTube - Viewing Sessions` / `Daily Activity`) |

Cross-cutting rules:
- **Overlapping sources are never summed** (phone + watch + mirrored apps all
  write steps): each platform uses its own reconciled stream where one exists
  (Fitbit Global Export, Samsung "Combined" device) and otherwise the largest
  single-source daily total.
- **Local days** come from each record's own UTC offset (Apple, Health
  Connect, Samsung) or from offsets observed in sleep/exercise rows (Fitbit,
  falling back to the donor's browser time zone). Sleep nights run 18:00→18:00
  and are dated by the wake-up day.
- **Instagram** is reduced to per-day counts: no usernames, links, message or
  comment text, captions, media or search terms leave the parser.
- **Google Takeout** (`googletakeout`) takes every part of a split export at
  once, finds which services each zip holds, and keeps only the last
  `general.parserOptions.windowMonths` months (default 6; 0 disables the
  window). Rows dropped by the window (including rows whose date cannot be
  read, and the "first played" date of a game still played recently if it
  predates the window) are counted per table and recorded as `windowFilter`
  in the donation. Identical zips selected twice are read once. YouTube history keeps only *when* things
  happened: no titles, URLs, channels or search text. Takeout has no watch
  durations, so "viewing sessions" are estimated by grouping watch events
  at most `youtubeSessionGapMinutes` (default 30) apart. YouTube timestamps
  are read in English only; other languages are reported, not guessed. The
  server's `ALLOWED_PLATFORMS` must include `googletakeout`.
  **Play Movies & TV** reads only `Watchlist.json` and a viewing-history file
  (title and date/time; purchases, rentals and ratings are never opened). Its file
  layout is unverified against a populated export (the available one was empty and
  has no viewing-history file), so the parser accepts an `{"items": [...]}` object or
  a bare array and reports entries it cannot recognise.
- Large uploads report progress; the streaming zip reader (`src/utils/zipReader.js`)
  supports ZIP64 and keeps memory flat (a 700 MB `export.xml` parses in ~5 s
  with a ~60 MB heap).
- Test fixtures are synthetic (`scripts/fixtures/` regenerates the binary ones).

### Data Upload & Processing
- Automatic parsing and extraction of relevant data tables
- Support for multiple data categories per platform
- **PlayStation**: Account Device, Gameplay Online, Transaction Details, etc.
- **Google Play Games**: Daily playtime data (package name, duration, sessions)
- **NEW**: Intelligent failsafe detection for incorrect or corrupted files
- Warning system when uploaded files lack expected platform data

### Data Review & Control
- Interactive data tables with filtering capabilities
- Row-by-row deletion control
- Real-time tracking of deleted rows per table
- Responsive design for various screen sizes

### Privacy-First Data Donation
- **NEW**: Comprehensive JSON export when donating data
- Automatic removal of internal application fields
- Complete tracking of user deletions
- Metadata generation for transparency
- **Browser-side encryption (opt-in)**: set `"encryptInBrowser": true` in a platform's
  `general` config and the donation is sealed in the participant's browser to the
  study's public key (libsodium sealed box) before it is sent, so the server and host
  never see plaintext. The stored format is the same `enc:v1:` string the server's own
  at-rest encryption produces, so `server/donation_crypto.py decrypt` opens both. The
  public key is read from `GET /datadonation/submit` (the key the server encrypts with).
  It fails closed: if the browser cannot encrypt, nothing is sent. **Trade-off:** the
  server can no longer validate the *contents* of an encrypted donation (only the
  envelope and a client-reported table/row summary), so check data after decrypting.
  Once every platform has it on, set `ACCEPT_PLAINTEXT=0` on the API to refuse plaintext.
  Base64 makes the request ~1.33x the data, so an 80 MiB limit holds ~60 MiB of data.
  Off by default.

### Data Export Structure
When users click "Yes, donate", a JSON file is automatically downloaded containing:
```json
{
  "submissionId": "16-digit-unique-id",
  "timestamp": "ISO-8601-timestamp",
  "studyInfo": { "study": "Sleep and Screens", "ethics": "ETH-2026-001" }, // null without ?study= / ?ethics=
  "data": {
    "TableName1": [/* remaining user data */],
    "TableName2": [/* remaining user data */]
  },
  "deletedRowCounts": {
    "TableName1": 5,
    "TableName2": 2
  },
  "parsingErrors": {
    "sheetsNotFound": ["Sheet1", "Sheet2"],
    "tablesNotParsed": [
      {
        "sheetName": "Sheet3",
        "reason": "Could not find expected header row",
        "expectedColumns": ["Column1", "Column2"]
      }
    ]
  },
  "metadata": {
    "totalTables": 2,
    "totalRemainingRows": 150,
    "totalDeletedRows": 7,
    "totalSheetsNotFound": 2,
    "totalTablesNotParsed": 1
  }
}
```

## How to Obtain Your Data

### PlayStation Data
1. Request your PlayStation data export from Sony
2. Download the .xlsx file when ready
3. Use the PlayStation URL: `?platform=playstation`

### Google Play Games Data
1. Go to [Google Takeout](https://takeout.google.com/)
2. **Deselect all** products (click "Deselect all")
3. Scroll down and select **only** "Google Play Games Services"
4. Click "Next step" at the bottom
5. Choose:
   - **File type**: Either `.zip` (recommended) or `.tgz`
   - **Delivery method**: "Send download link via email" or "Add to Drive"
6. Click "Create export"
7. Wait for the email notification (usually within minutes to hours)
8. Download the ZIP file
9. Use the Google Play Games URL: `?platform=android`

> **Note**: The Google Play Games data may be in either JSON or HTML format. The parser automatically detects and handles both formats.

## Application Flow

1. **Consent Page**: Users review and agree to data donation terms
2. **Upload Page**: Users upload their data file
   - **PlayStation**: .xlsx file
   - **Google Play Games**: .zip file from Google Takeout
   - **File Validation**: Automatic detection of incorrect or corrupted files
   - **Warning System**: Users are alerted if the file lacks expected platform data
   - **User Choice**: Option to try again or proceed anyway
3. **Filter Page**: Users review data tables and can delete specific rows
4. **Donation Process**: When "Yes, donate" is clicked:
   - All remaining data is collected
   - Deleted row counts are tracked
   - JSON package is created and downloaded
   - User is redirected to thank you page
5. **Thank You Page**: Confirmation with submission ID

## Technical Stack

- **Frontend**: React 19.1.0 with React Router
- **UI Components**: Material-UI (MUI) with Bootstrap
- **Data Processing**:
  - ExcelJS for PlayStation (.xlsx) parsing
  - JSZip for Google Takeout (.zip) extraction
  - DOMParser for HTML format parsing
- **Data Display**: MUI DataGrid for interactive tables
- **Build Tool**: Create React App
- **Architecture**: Factory pattern for dynamic parser/validator loading

## Available Scripts

In the project directory, you can run:

### `npm start`

Runs the app in development mode.\
Open [http://localhost:3000](http://localhost:3000) to view it in your browser.

The page will reload when you make changes and you may see lint errors in the console.

### `npm test`

Launches the test runner in interactive watch mode.\
Tests cover the core functionality including data parsing and export features.

### `npm run build`

Builds the app for production to the `build` folder.\
The build is optimized and minified for deployment.

## Deployment (containers)

The platform runs as two containers defined in `docker-compose.yml`:

| Container | What | Listens on |
|---|---|---|
| `datadonation-web` | the built SPA, served by an unprivileged Caddy (multi-stage `Dockerfile`) | `127.0.0.1:8084` |
| `datadonation-api` | the Flask submission API (`server/`) | `127.0.0.1:8083` |

Both run with a read-only root filesystem, `cap_drop: ALL` and `no-new-privileges`,
and neither runs as root. The host's Caddy is the edge: it proxies `/datadonation/submit` to the API
and `/datadonation/*` to the web container, and adds the security headers and IP
allow-list from `deploy/harden-host.sh`.

**Run locally:**

```bash
cp server/datadonation-api.env.example server/datadonation-api.env   # once; TEST Turnstile secret
DATA_DIR=$PWD/.data docker compose up -d --build
# web: http://127.0.0.1:8084  (paths are root-relative; the app expects /datadonation in front)
```

**Deploy to the VPS:** deploys are pulled from this public repo by a self-hosted
GitHub Actions runner on the VPS (`.github/workflows/deploy-vps.yml`). `main` stays
open for collaborators; what's live is the `production` branch, and only commits
signed by the owner's SSH key get deployed:

```bash
deploy/promote.sh              # promote origin/main to production (signed) and push
deploy/promote.sh <commit>     # promote, or roll back to, a specific main commit
```

The push triggers the workflow on the runner. The runner can do exactly one thing: run
`/usr/local/sbin/datadonation-deploy` as the deploy user. That root-owned wrapper:
- fetches the repo from GitHub itself;
- checks that the commit is the current tip of `production`;
- verifies its signature against `/etc/datadonation/allowed_signers`, a root-owned file on the host;
- checks the commit out and runs `deploy-datadonation.sh`, which builds both images, swaps the containers and waits until they're healthy.

So changes to GitHub permissions alone cannot put code on the server. The host
keeps its secrets in `server/datadonation-api.env` inside the checkout, which
deploys never touch.

| Who / what | Can do |
|---|---|
| Collaborators | merge to `main` as usual; cannot deploy |
| You (signing key holder) | `deploy/promote.sh` → signed push to `production` → deploy |
| Runner (`ghrunner`, unprivileged) | `sudo -u <deploy user> datadonation-deploy <sha>`, nothing else |
| Repo code | runs as the deploy user in containers; cannot edit Caddy (root-only, manual) |

One-time host setup: `sudo bash deploy/host/install-runner.sh` (runner user,
wrapper, allowed signer, systemd hardening), then `sudo bash deploy-datadonation.sh`
once to point Caddy at the containers. Manual deploy or rollback on the host:
`sudo -u tf0011 /usr/local/sbin/datadonation-deploy [<sha>]`.

## Development Notes

### Recent Updates
- **Colour themes**: the look is set by `public/themes/<name>.json` (University of Surrey by default; `?theme=default` for the neutral one; see [Colour themes](#colour-themes))
- **About page**: `/about` describes the tool and lists the project team, edited in `public/config/about.json` (see [About page](#about-page))
- **Footer**: a brand block (logo, name, tagline, © year, GitHub link) and Support / Legal link columns, set in `public/footer.json` (see [Footer](#footer))
- **Study details in the URL**: optional `?study=` and `?ethics=` parameters appear in parentheses after "our study" on the consent page and are saved as `studyInfo` in the donation (see [Study details in the URL](#study-details-in-the-url-optional))
- **Play Movies & TV**: the Google Takeout parser now reads the watchlist and viewing history (titles and dates)
- **Google Takeout logo**: a neutral tile showing a box of mixed items, so it does not suggest a single service
- **File Validation Failsafe**: Added intelligent detection for incorrect or corrupted PlayStation data files
- **Platform-Specific Validators**: Configurable validators ensure uploaded files contain usable data
- **Data Donation Enhancement**: Added comprehensive JSON export functionality
- **Privacy Controls**: Implemented automatic removal of internal application fields
- **Deletion Tracking**: Added per-table deleted row count tracking
- **Parsing Error Tracking**: Added tracking of sheets that couldn't be found or parsed
- **Metadata Generation**: Included donation statistics and timestamps

### Key Components
- `FilterPage.js`: Main data review interface with donation functionality
- `UploadPage.js`: File upload and processing with platform-agnostic design
- `ConfigContext.js`: Dynamic configuration loading based on URL parameter
- **Parsers**:
  - `playstationParser.js`: Excel file parsing logic
  - `androidParser.js`: Google Takeout ZIP parsing (JSON/HTML auto-detection)
- **Validators**:
  - `playstationValidator.js`: PlayStation data validation
  - `androidValidator.js`: Google Play Games data validation
- **Factories**:
  - `parserFactory.js`: Dynamic parser loading
  - `validatorFactory.js`: Dynamic validator loading
- `ConsentPage.js`: User consent and terms
- `ThankYouPage.js`: Donation confirmation

### Adding New Platforms
To add support for a new platform:
1. Create a new parser in `src/parsers/[platform]Parser.js`
2. Create a new validator in `src/validators/[platform]Validator.js`
3. Register both in `parserFactory.js` and `validatorFactory.js`
4. Create a configuration file in `public/config/platforms/[platform].json`
5. Add the platform name to the `validPlatforms` array in `ConfigContext.js`
6. Add a card (and its id in `ENABLED_PLATFORM_IDS`) in `PlatformSelector.js`
7. Add the id to `ALLOWED_PLATFORMS` in `server/app.py`, or submissions are rejected with `unknown_platform`
8. Test with sample data files (parsers receive `(file, onProgress)`; call `onProgress(0..1)` for long parses)

## Data Privacy & Security

### Privacy Features
- **Local Processing**: All data processing happens locally in the browser
- **User Control**: Users can delete specific rows before donation
- **Transparent Export**: Clear visibility into what data is being donated
- **Clean Data**: Internal application fields are automatically removed

### Supported Data Categories

#### PlayStation
- Account Device information
- Gameplay Online sessions
- Friend count data
- PS Stars campaigns and collectibles
- Transaction details
- Subscription information
- PS VR usage data

#### Google Play Games Services
- Daily playtime data
  - Date of play
  - Package name (app identifier)
  - Duration (formatted as hours/minutes/seconds)
  - First session start time
  - Last session end time
  - Number of sessions

### File Validation & Failsafe System
The application includes an intelligent failsafe system that automatically detects potentially incorrect or corrupted PlayStation data files:

#### Detection Criteria
- **No Data Found**: Triggers warning when no PlayStation data sheets contain any actual data
- **Empty File Detection**: Identifies files that may be corrupted, incomplete, or not PlayStation exports
- **Data Validation**: Ensures at least one sheet of interest has recognizable PlayStation data

#### User Experience
When a problematic file is detected, users see:
- **Clear Warning Message**: Explanation of the potential issue
- **Detailed Information**: List of missing or unparseable sheets
- **Action Options**: 
  - "Try Again" - Upload a different file
  - "Proceed Anyway" - Continue with available data
- **Guidance**: Recommendation to contact researchers if needed

#### Expected PlayStation Data Sheets
The system expects to find these sheets in a valid PlayStation data export:
- Account Device
- Gameplay Online
- No of Friends
- PS Now
- Ps Stars Campaigns
- Ps Stars Collectibles
- Ps Stars Enrollments
- Ps Stars Points History
- PS VR
- Subscription
- Transaction Detail

### Colour themes

The look of the app (page title bars, buttons, links, accents and the data grid) is
set by a small theme file in `public/themes/`. This deployment uses the
**University of Surrey** theme by default (navy `#25384A` and gold `#F1B53D`,
taken from surrey.ac.uk); `?theme=default` gives the neutral blue/grey look.

```
https://iemabot.surrey.ac.uk/datadonation/?platform=googletakeout&theme=default
```

- **Add a theme:** copy `public/themes/surrey.json` to `public/themes/<name>.json`
  (lowercase letters, digits and hyphens) and change the colours. Keys: `primary`,
  `primaryHover`, `onPrimary`, `onPrimaryHover` (button and its text colour),
  `secondary`, `accent` (the rule under each title bar), `link`, `headerBackground`,
  `headerText`. Open it with `?theme=<name>`.
- **Change the default:** edit `DEFAULT_THEME` in `src/utils/theme.js`.
- A theme file can only set colours: each value must be a 6-digit hex code and
  anything else is ignored. An unknown `?theme=` falls back to the `default` theme,
  and the app still works if no theme file can be loaded.
- Like the study details, the theme is read once when the page loads, so it
  carries across pages. Fonts are not themed: the content security policy only
  allows self-hosted fonts.
- Code: `src/utils/theme.js`, `src/ThemeLoader.js`, `src/theme.css`.

### Header

Every page starts with a header panel that matches the footer (same theme colours and
accent rule): the tool's name, linking to the start page, a one-line description and
an "About" link. Its text is `public/config/header.json` (`title`, `tagline`); delete the file
to show no header. The platform picker (homepage) sits on a plain light background
between the two panels. Code: `src/components/Header.js`, `src/utils/headerConfig.js`,
`src/theme.css`.

### Footer

Every page ends with a footer. On the left is the brand block (logo, name, tagline, "© <current year>
<copyright holder>" and a GitHub icon); on the right are link columns, by default **Support** (About,
email, phone, GitHub issues) and **Legal** (data protection, cookies, disclaimer, accessibility). It takes its
colours from the active theme and stacks into one column on phones.

- **Edit it:** the content is `public/footer.json`: `brand` (`name`, `tagline`, `logo`, a file under
  `public/` such as `/logo-mark.png` or an `https:` URL), `copyright` holder, `github` (an `https:` link) and
  `columns` (up to four, each `{ "title", "links": [...] }`). Delete the file to show no footer.
- The copyright line names the project (`copyright`, matching the MIT licence), **not**
  the organisation: "© University of Surrey" would state that the university owns or
  endorses the site. The line is omitted when `copyright` is empty.
- Links may be `https:`, `http:`, `tel:`, `mailto:` or an in-app path such as `/about`;
  anything else, and entries with no label, are ignored. Web links open in a new tab.
- **Phone and email are hidden from scrapers.** Put them in a column's `links` as
  `{ "kind": "phone" | "contact", "reveal": "Show phone number", "encoded": "<base64>" }` (`contact` is an
  email address), so neither the number nor the address is in `footer.json` or in the page HTML. The footer shows a button; pressing it
  decodes the value, replaces the button with a real `tel:`/`mailto:` link and moves focus
  to it (keyboard and screen-reader friendly). To change one, encode the new value:
  `printf '%s' 'name@example.ac.uk' | base64` and paste the result into `encoded`.
  A value that does not decode to a phone number or an email address is dropped.
  This stops harvesters that read the page or the JSON; it does not stop a bot that runs
  the page, presses the button and decodes it, and it cannot hide anything already in
  the git history or on other public pages. The plain `{label, href}` form still works for
  a contact page or form. To point participants at the study's
  participant information or privacy notice, add it under `links`.
  The consent text and the Accessibility page still print the email in plain text on
  purpose, so participants can find out how to withdraw.
- Code: `src/components/Footer.js`, `src/utils/footerConfig.js`, `src/theme.css`.

### About page

`/about` (linked as "About" in the footer) says what the tool is, links to the
source code and lists the project team, with a link to each person's profile where
there is one. It works without `?platform=` (it does not need a platform config), so
it can be opened or shared directly.

- **Edit it:** the content is `public/config/about.json`: `title`, `paragraphs`, `source`
  (`{label, href}`), `peopleTitle` and `people` (each `{name, role, detail, href}`,
  `href` optional; `"newRow": true` starts a new row in the team grid). Only `https:`/`http:` links are used. Email addresses are
  deliberately not shown.
- "Back" returns to the page the visitor came from; when the page was opened
  directly it reloads the start page.
- Code: `src/pages/AboutPage.js`, `src/utils/aboutConfig.js`.

### Cookies and accessibility

This website follows the University of Surrey's cookie and accessibility policies,
and says so on two in-app pages linked from the footer (`/cookies`, `/accessibility`).
Both policies are written for the University's own website, so these pages describe
*this* tool and point to the University's pages for reference.

- **Cookies:** the tool sets no cookies, has no analytics or advertising, and keeps a
  single `localStorage` item (`dd_filter_tour_seen_v1`, the "tour seen" flag). The one
  third party is Cloudflare Turnstile (the bot check), which loads on every page.
  Cookies set by www.surrey.ac.uk can be scoped to the whole `surrey.ac.uk` domain, so a
  browser may send them to this site too; the cookie page says they are not ours and are
  not read, used or stored (the API never reads the `Cookie` header, and Caddy redacts it
  in access logs unless `log_credentials` is enabled on the host).
  A test checks that the cookie page names the key the code really uses. **If you add
  analytics or any non-essential cookie, ask for consent first and update
  `public/content/cookies.json`.**
- **Accessibility:** the target is WCAG 2.2 AA, the University's standard. Every page
  is scanned with axe-core (zero violations on the platform picker and the consent,
  upload, About, Cookies and Accessibility pages, in both themes) and the build adds a
  "Skip to main content" link, a `<main>` landmark, one `<h1>` per page, visible
  keyboard focus and underlined text links. Not yet covered: the data-review table
  and a manual screen-reader test; the Accessibility page says so.
- **Edit the statements:** `public/content/cookies.json` and
  `public/content/accessibility.json` (`title`, `intro` and `sections` with
  `paragraphs`, `items` and `links`). Code: `src/pages/ContentPage.js`,
  `src/utils/contentConfig.js`.

## File Structure

```
src/
├── components/          # Reusable UI components
│   ├── Header.js
│   └── CopyToClipboard.js
├── pages/              # Main application pages
│   ├── ConsentPage.js
│   ├── UploadPage.js
│   ├── FilterPage.js
│   └── ThankYouPage.js
├── parsers/            # Platform-specific parsers
│   ├── playstationParser.js
│   └── androidParser.js
├── validators/         # Platform-specific validators
│   ├── playstationValidator.js
│   └── androidValidator.js
├── utils/              # Factory utilities
│   ├── parserFactory.js
│   └── validatorFactory.js
├── ConfigContext.js    # Configuration management
└── App.js              # Main application component

public/
├── index.html, manifest.json, robots.txt   # browser entry points (kept at the root)
├── favicon.ico, apple-touch-icon.png, logo192.png, logo512.png
├── footer.json              # footer content
├── config/
│   ├── platforms/           # one <platform>.json per data source (playstation, android, ...)
│   ├── header.json          # site title and tagline
│   └── about.json           # About page text
├── images/
│   └── platforms/           # one <platform>.svg logo per data source
├── content/                 # statement pages (cookies, accessibility)
├── themes/                  # colour themes
└── vendor/                  # bundled third-party CSS and icons
```

## Contributing

This project is designed for academic research purposes. When contributing:

1. Ensure data privacy is maintained
2. Test with sample data files
3. Verify export functionality works correctly
4. Follow React best practices
5. Update tests for new features

## License

This project is intended for academic research purposes.
