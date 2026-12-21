# NotesKA

NotesKA is a student notes portal that displays files and folders from Google Drive and supports an optional contribution flow with Razorpay.

## Features

- Browse the root Google Drive folder and its subfolders
- Search Drive files by name
- Open Google Drive files and folders from the web interface
- Responsive light and dark themes
- Optional Razorpay contribution modal with server-side payment verification
- Health and configuration endpoints for deployments

## Tech Stack

- Node.js
- Express
- Google Drive API
- Razorpay
- HTML, CSS, and JavaScript

## Prerequisites

- Node.js 18 or later
- A Google Cloud service account with read-only Drive access
- A Google Drive folder shared with the service account
- Razorpay API credentials, if contribution payments should be enabled

## Installation

1. Clone the repository and enter the project directory.

   ```bash
   git clone https://github.com/PKH08/NotesKA.git
   cd NotesKA
   ```

2. Install dependencies.

   ```bash
   npm install
   ```

3. Create a `.env` file in the project root if you need to configure environment variables:

   ```env
   PORT=3000
   RAZORPAY_KEY_ID=your_razorpay_key_id
   RAZORPAY_KEY_SECRET=your_razorpay_key_secret
   GOOGLE_JSON_KEY={"type":"service_account","project_id":"...","private_key_id":"...","private_key":"...","client_email":"...","client_id":"...","auth_uri":"https://accounts.google.com/o/oauth2/auth","token_uri":"https://oauth2.googleapis.com/token","auth_provider_x509_cert_url":"https://www.googleapis.com/oauth2/v1/certs","client_x509_cert_url":"..."}
   ```

   `.env` is ignored by Git. Never commit service-account credentials or Razorpay secrets.

## Google Drive Setup

The server can authenticate in either of these ways:

1. Set `GOOGLE_JSON_KEY` to the complete service-account JSON.
2. Place a `service-account-key.json` file in the project root.

The service account must have read access to the configured Drive folder. The default folder ID is set in `server.js` as `FOLDER_ID`. Update it if the portal should list a different folder.

## Running the Project

Start the server:

```bash
npm start
```

Open `http://localhost:3000` in a browser. The server also serves the static frontend directly.

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/` | Serves the student notes portal |
| `GET` | `/api/health` | Reports whether Razorpay is configured |
| `GET` | `/api/stats` | Returns portal visit, download, search, and file-view statistics |
| `GET` | `/api/analytics/stream` | Opens an SSE stream for realtime analytics updates |
| `POST` | `/api/analytics/event` | Records a visit, download, search, or file-view event |
| `GET` | `/api/razorpay-config` | Returns the Razorpay public key |
| `POST` | `/api/create-order` | Creates a Razorpay order |
| `POST` | `/api/verify-payment` | Verifies a Razorpay payment signature |
| `GET` | `/api/files?folderId=<id>` | Lists files and folders in a Drive folder |
| `GET` | `/api/search?q=<term>` | Searches Drive files by name |

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | No | Server port; defaults to `3000` |
| `RAZORPAY_KEY_ID` | For payments | Razorpay public API key |
| `RAZORPAY_KEY_SECRET` | For payments | Razorpay secret used to verify signatures |
| `GOOGLE_JSON_KEY` | No | Inline Google service-account credentials; alternatively use `service-account-key.json` |
| `ANALYTICS_FILE` | No | Absolute or project-relative path for the persistent analytics JSON file |
| `DATABASE_URL` | Recommended on Render | Render PostgreSQL connection URL; provides permanent analytics across restarts |
| `PGSSL` | No | Set to `disable` only when SSL should be disabled |
| `ANALYTICS_DRIVE_FOLDER_ID` | No | Google Drive folder for `analytics.json`; defaults to the NotesKA folder |
| `ANALYTICS_DRIVE_FILE_ID` | No | Optional existing Google Drive analytics file ID |
| `ANALYTICS_DRIVE_FILENAME` | No | Analytics JSON filename; defaults to `analytics.json` |

## Analytics Persistence

Analytics are stored in `analytics.json` in the project directory. On hosts with ephemeral
filesystem storage, set `ANALYTICS_FILE` to a path on a persistent mounted volume, for
example `ANALYTICS_FILE=/home/data/noteska-analytics.json`. The server creates the file and
any parent directories automatically and updates it after every analytics event.

For Render, the recommended permanent setup is:

1. Create a Render PostgreSQL database.
2. Add the database's `DATABASE_URL` value to the NotesKA web service environment variables.
3. Redeploy the service.

When `DATABASE_URL` is present, analytics are loaded from and saved to PostgreSQL. The
`/api/health` response reports `postgresql`, `google-drive`, or `file` as the active persistence backend.

When PostgreSQL is not configured, NotesKA can also persist analytics to Google Drive using
the existing service account credentials. The service account must have editor access to the
configured folder. NotesKA searches for `analytics.json`, creates it if missing, and updates
it after every analytics event. Set `ANALYTICS_DRIVE_FILE_ID` to reuse a known file directly,
or use `ANALYTICS_DRIVE_FOLDER_ID` and `ANALYTICS_DRIVE_FILENAME` to customize storage.

## Deployment

Set `PORT`, `GOOGLE_JSON_KEY`, `RAZORPAY_KEY_ID`, and `RAZORPAY_KEY_SECRET` through the hosting provider's environment/settings panel. Keep secret values out of source control.
