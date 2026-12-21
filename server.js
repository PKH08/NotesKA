const path = require('path');

// FIXED: Standardized dotenv config. It will now automatically find the .env file in the root directory.
const dotenvResult = require('dotenv').config();

if (dotenvResult.error) {
  console.warn('⚠️ Note: No .env file found locally. The server will rely on system environment variables (this is expected behavior for live hosting).');
}

const express = require('express');
const { google } = require('googleapis');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const Razorpay = require('razorpay');
const app = express();
const analyticsClients = new Set();
let analyticsPersistence = 'file';
let analyticsPersistenceDetail = '';
const databaseUrl = process.env.DATABASE_URL?.trim();
const postgres = databaseUrl ? require('pg') : null;
const postgresPool = postgres
  ? new postgres.Pool({
      connectionString: databaseUrl,
      ssl: process.env.PGSSL === 'disable'
        ? false
        : process.env.NODE_ENV === 'production'
          ? { rejectUnauthorized: false }
          : undefined,
    })
  : null;

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

const configuredAnalyticsFile = process.env.ANALYTICS_FILE?.trim();
const ANALYTICS_FILE = configuredAnalyticsFile
  ? (path.isAbsolute(configuredAnalyticsFile)
      ? configuredAnalyticsFile
      : path.resolve(__dirname, configuredAnalyticsFile))
  : path.join(__dirname, 'analytics.json');
const emptyAnalytics = {
  visits: 0,
  uniqueVisitors: 0,
  downloads: 0,
  searches: 0,
  fileViews: 0,
  visitorHashes: [],
  daily: {},
};

function loadAnalytics() {
  try {
    const saved = JSON.parse(fs.readFileSync(ANALYTICS_FILE, 'utf8'));
    return {
      ...emptyAnalytics,
      ...saved,
      visitorHashes: Array.isArray(saved.visitorHashes) ? saved.visitorHashes : [],
      daily: saved.daily && typeof saved.daily === 'object' ? saved.daily : {},
    };
  } catch (error) {
    return { ...emptyAnalytics, visitorHashes: [], daily: {} };
  }
}

let analytics = loadAnalytics();

async function initializePostgresAnalytics() {
  if (!postgresPool) return false;

  try {
    await postgresPool.query(`
      CREATE TABLE IF NOT EXISTS analytics_state (
        id SMALLINT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const result = await postgresPool.query(
      'SELECT data FROM analytics_state WHERE id = 1'
    );

    if (result.rows.length > 0) {
      const saved = result.rows[0].data;
      analytics = {
        ...emptyAnalytics,
        ...saved,
        visitorHashes: Array.isArray(saved.visitorHashes) ? saved.visitorHashes : [],
        daily: saved.daily && typeof saved.daily === 'object' ? saved.daily : {},
      };
    } else {
      analyticsPersistence = 'postgresql';
      await saveAnalytics();
    }

    analyticsPersistence = 'postgresql';
    console.log('Analytics persistence: PostgreSQL');
    return true;
  } catch (error) {
    console.error('Unable to initialize PostgreSQL analytics:', error.message || error);
    return false;
  }
}

let analyticsDriveFileId = process.env.ANALYTICS_DRIVE_FILE_ID?.trim() || '';

function normalizeAnalytics(saved) {
  return {
    ...emptyAnalytics,
    ...saved,
    visitorHashes: Array.isArray(saved.visitorHashes) ? saved.visitorHashes : [],
    daily: saved.daily && typeof saved.daily === 'object' ? saved.daily : {},
  };
}

async function initializeGoogleDriveAnalytics() {
  if (!auth || !process.env.GOOGLE_JSON_KEY && !fs.existsSync(path.join(__dirname, 'service-account-key.json'))) {
    analyticsPersistenceDetail = 'Google Drive credentials are missing';
    return false;
  }

  const folderId = process.env.ANALYTICS_DRIVE_FOLDER_ID?.trim() || FOLDER_ID;
  const filename = process.env.ANALYTICS_DRIVE_FILENAME?.trim() || 'analytics.json';

  try {
    if (!analyticsDriveFileId) {
      const escapedFilename = filename.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const search = await drive.files.list({
        q: `name='${escapedFilename}' and '${folderId}' in parents and trashed=false`,
        fields: 'files(id,name)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        pageSize: 10,
      });
      analyticsDriveFileId = search.data.files?.[0]?.id || '';
    }

    if (analyticsDriveFileId) {
      const result = await drive.files.get({
        fileId: analyticsDriveFileId,
        alt: 'media',
        supportsAllDrives: true,
      });
      const saved = typeof result.data === 'string'
        ? JSON.parse(result.data)
        : result.data;
      analytics = normalizeAnalytics(saved);
    }

    analyticsPersistence = 'google-drive';
    analyticsPersistenceDetail = `Loaded or created ${filename} in Google Drive folder ${folderId}`;
    console.log(`Analytics persistence: Google Drive (${filename})`);
    return true;
  } catch (error) {
    analyticsPersistenceDetail = error.message || 'Google Drive initialization failed';
    console.error('Unable to initialize Google Drive analytics:', error.message || error);
    return false;
  }
}

async function saveGoogleDriveAnalytics() {
  if (!auth) return false;

  const folderId = process.env.ANALYTICS_DRIVE_FOLDER_ID?.trim() || FOLDER_ID;
  const filename = process.env.ANALYTICS_DRIVE_FILENAME?.trim() || 'analytics.json';
  const content = JSON.stringify(analytics, null, 2);

  try {
    if (analyticsDriveFileId) {
      await drive.files.update({
        fileId: analyticsDriveFileId,
        media: {
          mimeType: 'application/json',
          body: content,
        },
        fields: 'id',
        supportsAllDrives: true,
      });
      return true;
    }

    const created = await drive.files.create({
      requestBody: {
        name: filename,
        mimeType: 'application/json',
        parents: [folderId],
      },
      media: {
        mimeType: 'application/json',
        body: content,
      },
      fields: 'id',
      supportsAllDrives: true,
    });
    analyticsDriveFileId = created.data.id;
    return true;
  } catch (error) {
    console.error('Unable to persist analytics to Google Drive:', error.message || error);
    return false;
  }
}

async function saveAnalytics() {
  if (analyticsPersistence === 'postgresql' && postgresPool) {
    try {
      await postgresPool.query(
        `INSERT INTO analytics_state (id, data, updated_at)
         VALUES (1, $1::jsonb, NOW())
         ON CONFLICT (id) DO UPDATE
         SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
        [JSON.stringify(analytics)]
      );
      return true;
    } catch (error) {
      console.error('Unable to persist analytics to PostgreSQL:', error.message || error);
    }
  }

  if (analyticsPersistence === 'google-drive') {
    return saveGoogleDriveAnalytics();
  }

  try {
    const directory = path.dirname(ANALYTICS_FILE);
    fs.mkdirSync(directory, { recursive: true });

    const temporaryFile = `${ANALYTICS_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify(analytics, null, 2), 'utf8');
    fs.copyFileSync(temporaryFile, ANALYTICS_FILE);
    fs.unlinkSync(temporaryFile);
    return true;
  } catch (error) {
    console.error(`Unable to persist analytics to ${ANALYTICS_FILE}:`, error.message || error);
    return false;
  }
}

function getToday() {
  return new Date().toISOString().slice(0, 10);
}

function incrementDaily(metric) {
  const today = getToday();
  analytics.daily[today] ||= {};
  analytics.daily[today][metric] = (analytics.daily[today][metric] || 0) + 1;

  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - 30);
  for (const date of Object.keys(analytics.daily)) {
    if (date < cutoff.toISOString().slice(0, 10)) delete analytics.daily[date];
  }
}

function getAnalyticsSummary() {
  const today = getToday();
  return {
    visits: analytics.visits,
    uniqueVisitors: analytics.uniqueVisitors,
    downloads: analytics.downloads,
    searches: analytics.searches,
    fileViews: analytics.fileViews,
    today: analytics.daily[today] || {},
  };
}

function broadcastAnalytics() {
  const payload = `data: ${JSON.stringify(getAnalyticsSummary())}\n\n`;
  for (const client of analyticsClients) {
    client.write(payload);
  }
}

function getRazorpayCredentials() {
  return {
    keyId: process.env.RAZORPAY_KEY_ID?.trim(),
    keySecret: process.env.RAZORPAY_KEY_SECRET?.trim(),
  };
}

function createRazorpayClient() {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) return null;
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

// Google Drive Auth Setup
let auth;
if (process.env.GOOGLE_JSON_KEY) {
  try {
    const credentials = typeof process.env.GOOGLE_JSON_KEY === 'string' 
      ? JSON.parse(process.env.GOOGLE_JSON_KEY) 
      : process.env.GOOGLE_JSON_KEY;

    if (credentials.private_key) {
      credentials.private_key = credentials.private_key.replace(/\\n/g, '\n');
    }

    auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/drive'],
    });
  } catch (err) {
    console.error('Failed to parse GOOGLE_JSON_KEY:', err);
  }
} else {
  auth = new google.auth.GoogleAuth({
    keyFile: path.join(__dirname, 'service-account-key.json'),
    scopes: ['https://www.googleapis.com/auth/drive'],
  });
}

const drive = google.drive({ version: 'v3', auth });
const FOLDER_ID = '1_JvyLzENHeXDc743WSt68ix5JTcoHEVo';

// Root Route
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/health', (req, res) => {
  const { keyId, keySecret } = getRazorpayCredentials();
  const razorpayConfigured = Boolean(keyId && keySecret);
  res.status(razorpayConfigured ? 200 : 503).json({
    status: razorpayConfigured ? 'ok' : 'degraded',
    razorpayConfigured,
    analyticsPersistence,
    analyticsPersistenceDetail,
    googleDriveConfigured: Boolean(auth),
  });
});

app.get('/api/stats', (req, res) => {
  res.json(getAnalyticsSummary());
});

app.get('/api/analytics/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  analyticsClients.add(res);
  res.write(`data: ${JSON.stringify(getAnalyticsSummary())}\n\n`);

  const heartbeat = setInterval(() => {
    res.write(': keep-alive\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    analyticsClients.delete(res);
  });
});

app.post('/api/analytics/event', async (req, res) => {
  const type = req.body && req.body.type;
  const visitorId = typeof req.body.visitorId === 'string'
    ? req.body.visitorId.slice(0, 128)
    : '';
  const allowedTypes = new Set(['visit', 'download', 'search', 'fileView']);

  if (!allowedTypes.has(type)) {
    return res.status(400).json({ error: 'Invalid analytics event' });
  }

  if (type === 'visit') {
    analytics.visits += 1;
    incrementDaily('visits');

    if (visitorId) {
      const visitorHash = crypto.createHash('sha256').update(visitorId).digest('hex');
      if (!analytics.visitorHashes.includes(visitorHash)) {
        analytics.visitorHashes.push(visitorHash);
        analytics.uniqueVisitors += 1;
        if (analytics.visitorHashes.length > 10000) {
          analytics.visitorHashes.shift();
        }
      }
    }
  } else if (type === 'download') {
    analytics.downloads += 1;
    incrementDaily('downloads');
  } else if (type === 'search') {
    analytics.searches += 1;
    incrementDaily('searches');
  } else if (type === 'fileView') {
    analytics.fileViews += 1;
    incrementDaily('fileViews');
  }

  await saveAnalytics();
  const summary = getAnalyticsSummary();
  broadcastAnalytics();
  res.json(summary);
});

app.get('/api/razorpay-config', (req, res) => {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    return res.status(500).json({ error: 'Razorpay is not configured' });
  }
  res.json({ key_id: keyId });
});

app.post('/api/create-order', async (req, res) => {
  const amount = Number(req.body.amount);
  if (!Number.isInteger(amount) || amount < 100) {
    return res.status(400).json({ error: 'Amount must be at least 100 paise' });
  }

  const razorpay = createRazorpayClient();
  if (!razorpay) {
    return res.status(500).json({ error: 'Razorpay not configured on server' });
  }

  try {
    const order = await razorpay.orders.create({
      amount,
      currency: req.body.currency || 'INR',
      receipt: `noteska_${Date.now()}`,
    });
    res.json({ order_id: order.id, amount: order.amount, currency: order.currency });
  } catch (error) {
    console.error('Error creating Razorpay order:', error.message || error);
    let status = 500;
    let message = 'Failed to create payment order';
    
    if (error.statusCode === 401 || error.statusCode === 403) {
      status = 401;
      message = 'Razorpay credentials are invalid or expired. Please configure valid API keys.';
    } else if (error.statusCode === 400) {
      status = 400;
      message = error.message || 'Invalid payment parameters';
    }
    res.status(status).json({ error: message });
  }
});

app.post('/api/verify-payment', (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ error: 'Missing payment verification fields' });
  }
  const { keySecret } = getRazorpayCredentials();
  if (!keySecret) {
    return res.status(500).json({ error: 'Razorpay secret is not configured on server' });
  }

  const expectedSignature = crypto
    .createHmac('sha256', keySecret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');
  const signaturesMatch = expectedSignature.length === razorpay_signature.length &&
    crypto.timingSafeEqual(Buffer.from(expectedSignature), Buffer.from(razorpay_signature));

  if (!signaturesMatch) {
    return res.status(400).json({ error: 'Payment signature verification failed' });
  }
  res.json({ success: true, message: 'Payment verified successfully' });
});

// Drive Files by Folder ID
app.get('/api/files', async (req, res) => {
  const folderId = req.query.folderId || FOLDER_ID;

  try {
    const response = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'files(id, name, mimeType, webViewLink, webContentLink)',
    });
    res.json(response.data.files);
  } catch (error) {
    console.error('Error fetching files:', error);
    res.status(500).json({ error: 'Failed to retrieve files from Google Drive' });
  }
});

// Global Search Endpoint
app.get('/api/search', async (req, res) => {
  const term = req.query.q || '';
  if (!term.trim()) {
    return res.json([]);
  }

  try {
    const response = await drive.files.list({
      q: `name contains '${term.replace(/'/g, "\\'")}' and trashed = false`,
      fields: 'files(id, name, mimeType, webViewLink, webContentLink)',
      pageSize: 30
    });
    res.json(response.data.files);
  } catch (error) {
    console.error('Error searching files:', error);
    res.status(500).json({ error: 'Search failed' });
  }
});

async function startServer() {
  const postgresInitialized = await initializePostgresAnalytics();
  if (!postgresInitialized) {
    await initializeGoogleDriveAnalytics();
  }
  await saveAnalytics();

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`NotesKA running on port ${PORT}`);

    const { keyId, keySecret } = getRazorpayCredentials();
    console.log(`Razorpay Key ID Status: ${keyId ? '✅ Loaded' : '❌ Missing'}`);
    console.log(`Razorpay Key Secret Status: ${keySecret ? '✅ Loaded' : '❌ Missing'}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start NotesKA:', error);
  process.exit(1);
});