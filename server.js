import express from 'express';
import cors from 'cors';
import fetch from 'node-fetch';
import cron from 'node-cron';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

dotenv.config();

const {
  YOUTUBE_API_KEY,
  CHANNEL_ID,
  ADMIN_KEY = 'change-me',
  PORT = 3000,
} = process.env;

// ---------- Simple file-based storage (MVP) ----------
const dataFile = path.join(process.cwd(), 'storage.json');
function readStore() {
  try {
    const raw = fs.readFileSync(dataFile, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return { tokens: [], lastVideoId: null };
  }
}
function writeStore(store) {
  fs.writeFileSync(dataFile, JSON.stringify(store, null, 2));
}
let store = readStore();

// ---------- Express setup ----------
const app = express();
app.use(cors());
app.use(express.json());

// Health check
app.get('/health', (_req, res) => {
  res.json({ ok: true, tokensCount: store.tokens.length, lastVideoId: store.lastVideoId });
});

// Register Expo push token
app.post('/register-token', (req, res) => {
  const { token } = req.body || {};
  if (!token || typeof token !== 'string') {
    return res.status(400).json({ error: 'token required' });
  }
  if (!store.tokens.includes(token)) {
    store.tokens.push(token);
    writeStore(store);
    console.log('Registered token:', token);
  }
  res.json({ ok: true });
});

// Manually broadcast a message to all tokens (protected)
app.post('/send-broadcast', async (req, res) => {
  if (req.headers['x-admin-key'] !== ADMIN_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const { title = 'New YouTube Video!', body = 'Check out the latest video!', data = {} } = req.body || {};
  try {
    const result = await sendExpoPushToAll({ title, body, data });
    res.json({ ok: true, result });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: 'push failed' });
  }
});

// (Optional) list tokens (protected)
app.get('/tokens', (req, res) => {
  if (req.headers['x-admin-key'] !== ADMIN_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  res.json({ tokens: store.tokens });
});

// ---------- Push helper (Expo Push API) ----------
async function sendExpoPushToAll({ title, body, data }) {
  if (!store.tokens.length) return { message: 'no tokens registered' };

  // Expo allows up to 100 notifications per request
  const chunks = [];
  const messages = store.tokens.map((to) => ({
    to,
    sound: 'default',
    title,
    body,
    data,
  }));
  while (messages.length) chunks.push(messages.splice(0, 100));

  const results = [];
  for (const chunk of chunks) {
    const r = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chunk),
    });
    const json = await r.json();
    results.push(json);
  }
  return results;
}

// ---------- YouTube polling ----------
async function fetchLatestVideoId() {
  const url =
    `https://www.googleapis.com/youtube/v3/search` +
    `?part=snippet&channelId=${CHANNEL_ID}&order=date&type=video&maxResults=1&key=${YOUTUBE_API_KEY}`;
  const r = await fetch(url);
  if (!r.ok) {
    const text = await r.text();
    throw new Error(`YouTube API failed: ${r.status} ${text}`);
  }
  const json = await r.json();
  const item = (json.items && json.items[0]) || null;
  return item ? item.id.videoId : null;
}

async function checkYouTubeAndNotify() {
  try {
    const latestId = await fetchLatestVideoId();
    if (!latestId) return;

    if (store.lastVideoId && store.lastVideoId === latestId) {
      // No new video
      return;
    }

    // New video found!
    store.lastVideoId = latestId;
    writeStore(store);

    const title = 'New YouTube Video!';
    const body = 'Tap to watch the latest upload 🎬';
    const data = { videoId: latestId };

    console.log(`[YouTube] New video detected: ${latestId} — sending push...`);
    await sendExpoPushToAll({ title, body, data });
  } catch (e) {
    console.error('[YouTube] check failed:', e.message);
  }
}

// Run once on boot (so if you deploy while a new video is up, it still notifies)
checkYouTubeAndNotify();

// Run every 5 minutes
cron.schedule('*/5 * * * *', () => {
  console.log('[Cron] Checking YouTube…');
  checkYouTubeAndNotify();
});

// ---------- Start server ----------
app.listen(PORT, () => {
  console.log(`Backend running on port ${PORT}`);
});
