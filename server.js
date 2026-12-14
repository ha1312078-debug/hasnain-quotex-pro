'use strict';
/* HASNAIN QUOTEX PRO — backend (Node.js, zero dependencies)
   Security: scrypt password hashing, hashed session tokens, server-side
   license verification, admin secrets only from environment variables.
   Market data: modular provider layer (src/market.js). Without an
   authorized provider configured, live mode returns DATA UNAVAILABLE.
   Demo mode is simulated, clearly labelled, and never presented as real. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getMarketData, PAIRS, TIMEFRAMES } = require('./src/market');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || (process.env.VERCEL ? '/tmp/hqp-data' : path.join(ROOT, 'data'));
const DB_FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

/* ---------- database ----------
   Persistent mode (recommended on Vercel): Upstash Redis via its REST API,
   enabled automatically when UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
   (or KV_REST_API_URL + KV_REST_API_TOKEN from the Vercel Marketplace
   integration) are set. The whole JSON db is stored under one key, loaded
   fresh at the start of every API request and flushed before the response
   is sent, so serverless restarts / cold starts cannot lose users or
   licenses. Without those env vars it falls back to a local JSON file
   (on Vercel that is /tmp, i.e. temporary — demo only). */
const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/$/, '');
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const PERSISTENT_DB = !!(REDIS_URL && REDIS_TOKEN);
const DB_KEY = process.env.DB_KEY || 'hqp:db:v1';

let db;
function normalizeDb() {
  if (!db || typeof db !== 'object') db = { users: [], licenses: [], sessions: [], signals: [], activity: [] };
  for (const k of ['users','licenses','sessions','signals','activity']) if (!Array.isArray(db[k])) db[k] = [];
}
function loadDb() {
  if (fs.existsSync(DB_FILE)) {
    try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch { db = null; }
  }
  normalizeDb();
}
async function redisCmd(cmd) {
  const r = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + REDIS_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error('Database request failed (' + r.status + ')');
  const data = await r.json();
  if (data.error) throw new Error('Database error: ' + data.error);
  return data.result;
}
let dbDirty = false;
let saveTimer = null;
let saveChain = Promise.resolve();
function saveDb() {
  if (!PERSISTENT_DB) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
      fs.renameSync(tmp, DB_FILE);
    }, 30);
    return;
  }
  dbDirty = true;
}
/* Flush pending changes to Redis; awaited before every API response. */
function flushDb() {
  if (!PERSISTENT_DB || !dbDirty) return saveChain;
  dbDirty = false;
  const snapshot = JSON.stringify(db);
  saveChain = saveChain.then(() => redisCmd(['SET', DB_KEY, snapshot]));
  return saveChain;
}
async function loadRemoteDb() {
  if (!PERSISTENT_DB) return;
  const raw = await redisCmd(['GET', DB_KEY]);
  if (raw) {
    try { db = JSON.parse(raw); } catch { db = null; }
    normalizeDb();
  }
  seedAdmin();
  await flushDb();
}
loadDb();

/* ---------- crypto helpers ---------- */
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}
const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
function newLicenseKey() {
  const part = () => crypto.randomBytes(2).toString('hex').toUpperCase();
  return `HQP-${part()}${part()}-${part()}${part()}-${part()}${part()}`;
}

/* ---------- seed admin from environment ---------- */
function seedAdmin() {
  const username = (process.env.ADMIN_USERNAME || 'admin').toLowerCase();
  if (db.users.some(u => u.role === 'admin')) return;
  const password = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
  db.users.push({ id: id(), username, passwordHash: hashPassword(password), role: 'admin',
    licenseId: null, devices: [], createdAt: now(), lastLoginAt: null });
  saveDb();
  if (!process.env.ADMIN_PASSWORD) console.warn('[WARN] ADMIN_PASSWORD not set — default admin password in use. Set ADMIN_USERNAME/ADMIN_PASSWORD env vars before going public.');
}
seedAdmin();

/* ---------- activity log ---------- */
function logActivity(userId, username, action, detail) {
  db.activity.unshift({ id: id(), userId, username, action, detail: detail || '', at: now() });
  db.activity = db.activity.slice(0, 1000);
  saveDb();
}

/* ---------- license logic ---------- */
const DURATIONS = { '7d': 7, '30d': 30, '90d': 90, 'lifetime': null };
function licenseStatus(lic) {
  if (!lic) return 'none';
  if (lic.revoked) return 'revoked';
  if (!lic.active) return 'inactive';
  if (lic.expiresAt && new Date(lic.expiresAt) <= new Date()) return 'expired';
  return 'active';
}
function publicLicense(lic) {
  if (!lic) return null;
  return { id: lic.id, key: lic.key, plan: lic.plan, status: licenseStatus(lic),
    active: lic.active, revoked: lic.revoked, deviceLimit: lic.deviceLimit,
    devicesUsed: (lic.devices || []).length, boundUsername: lic.boundUsername || null,
    createdAt: lic.createdAt, activatedAt: lic.activatedAt, expiresAt: lic.expiresAt };
}
function checkUserLicense(user) {
  if (user.role === 'admin') return { ok: true, status: 'admin', license: null };
  const lic = db.licenses.find(l => l.id === user.licenseId);
  const status = licenseStatus(lic);
  if (status !== 'active') return { ok: false, status, license: lic };
  return { ok: true, status, license: lic };
}

/* ---------- sessions ---------- */
function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions.push({ tokenHash: sha256(token), userId: user.id,
    expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(), createdAt: now() });
  saveDb();
  return token;
}
function authUser(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const s = db.sessions.find(x => x.tokenHash === sha256(token));
  if (!s || new Date(s.expiresAt) <= new Date()) return null;
  return db.users.find(u => u.id === s.userId) || null;
}

/* ---------- http helpers ---------- */
async function send(res, code, obj) {
  /* Persist before responding so a serverless freeze right after the
     response can never lose a just-created user/license/session. */
  try { await flushDb(); } catch (e) { console.error('DB flush failed:', e.message); }
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) reject(new Error('Body too large')); });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
const clean = (v, max = 100) => String(v == null ? '' : v).trim().slice(0, max);
function validUsername(u) { return /^[a-zA-Z0-9_.-]{3,32}$/.test(u); }

/* ---------- rate limit (simple, per IP) ---------- */
const hits = new Map();
function rateLimited(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const t = Date.now();
  const arr = (hits.get(ip) || []).filter(x => t - x < 60000);
  arr.push(t); hits.set(ip, arr);
  return arr.length > 120;
}

/* ---------- API ---------- */
async function api(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  if (rateLimited(req)) return send(res, 429, { error: 'Too many requests. Try again in a minute.' });
  try { await loadRemoteDb(); }
  catch (e) { console.error('DB load failed:', e.message); return send(res, 503, { error: 'Database unavailable. Please try again.' }); }
  let body = {};
  if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    try { body = await readBody(req); } catch (e) { return send(res, 400, { error: e.message }); }
  }

  /* --- public --- */
  if (p === '/api/health') return send(res, 200, { ok: true, app: 'HASNAIN QUOTEX PRO', time: now(),
    persistentDb: PERSISTENT_DB,
    liveProviderConfigured: !!process.env.MARKET_API_KEY });

  if (p === '/api/auth/register' && method === 'POST') {
    const username = clean(body.username, 32).toLowerCase();
    const password = String(body.password || '');
    const licenseKey = clean(body.licenseKey, 64).toUpperCase();
    const deviceId = clean(body.deviceId, 80) || 'unknown-device';
    if (!validUsername(username)) return send(res, 400, { error: 'Username must be 3-32 characters (letters, numbers, _ . -).' });
    if (password.length < 6) return send(res, 400, { error: 'Password must be at least 6 characters.' });
    if (!licenseKey) return send(res, 400, { error: 'License key is required.' });
    if (db.users.some(u => u.username === username)) return send(res, 409, { error: 'Username already taken.' });
    const lic = db.licenses.find(l => l.key === licenseKey);
    if (!lic) return send(res, 404, { error: 'License key not found.' });
    const status = licenseStatus(lic);
    if (status === 'revoked') return send(res, 403, { error: 'This license has been revoked.' });
    if (status === 'inactive') return send(res, 403, { error: 'This license is inactive. Contact admin.' });
    if (status === 'expired') return send(res, 403, { error: 'This license has expired.' });
    if (lic.boundUserId) return send(res, 409, { error: 'This license is already bound to another account (one account per license).' });
    const user = { id: id(), username, passwordHash: hashPassword(password), role: 'user',
      licenseId: lic.id, devices: [deviceId], createdAt: now(), lastLoginAt: now() };
    lic.boundUserId = user.id; lic.boundUsername = username;
    lic.devices = [deviceId];
    if (!lic.activatedAt) {
      lic.activatedAt = now();
      const days = DURATIONS[lic.plan];
      lic.expiresAt = days === null ? null : new Date(Date.now() + days * 864e5).toISOString();
    }
    db.users.push(user); saveDb();
    logActivity(user.id, username, 'register', 'License ' + lic.plan);
    return send(res, 201, { token: createSession(user), user: mePayload(user) });
  }

  if (p === '/api/auth/login' && method === 'POST') {
    const username = clean(body.username, 32).toLowerCase();
    const password = String(body.password || '');
    const deviceId = clean(body.deviceId, 80) || 'unknown-device';
    const user = db.users.find(u => u.username === username);
    if (!user || !verifyPassword(password, user.passwordHash))
      return send(res, 401, { error: 'Invalid username or password.' });
    const chk = checkUserLicense(user);
    if (!chk.ok) {
      const msg = { expired: 'Your license has expired. Renew to continue.',
        revoked: 'Your license has been revoked. Contact admin.',
        inactive: 'Your license is inactive. Contact admin.',
        none: 'No license attached to this account.' }[chk.status] || 'License not active.';
      logActivity(user.id, username, 'login_blocked', chk.status);
      return send(res, 403, { error: msg, licenseStatus: chk.status });
    }
    if (user.role !== 'admin') {
      const lic = chk.license;
      lic.devices = lic.devices || [];
      if (!lic.devices.includes(deviceId)) {
        if (lic.devices.length >= (lic.deviceLimit || 1))
          return send(res, 403, { error: `Device limit reached (${lic.deviceLimit || 1}). This license is already used on another device.` });
        lic.devices.push(deviceId);
      }
      if (!user.devices.includes(deviceId)) user.devices.push(deviceId);
    }
    user.lastLoginAt = now(); saveDb();
    logActivity(user.id, username, 'login', '');
    return send(res, 200, { token: createSession(user), user: mePayload(user) });
  }

  /* --- authenticated --- */
  const user = authUser(req);
  if (!user) return send(res, 401, { error: 'Please log in.' });

  if (p === '/api/auth/logout' && method === 'POST') {
    const token = (req.headers.authorization || '').slice(7);
    db.sessions = db.sessions.filter(s => s.tokenHash !== sha256(token)); saveDb();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/me' && method === 'GET') return send(res, 200, { user: mePayload(user) });

  const chk = checkUserLicense(user);
  if (!chk.ok && user.role !== 'admin')
    return send(res, 403, { error: 'License ' + chk.status + '. Access blocked.', licenseStatus: chk.status });

  if (p === '/api/market' && method === 'GET') {
    const pair = clean(url.searchParams.get('pair'), 20).toUpperCase();
    const timeframe = clean(url.searchParams.get('timeframe'), 10);
    const mode = clean(url.searchParams.get('mode'), 10) === 'live' ? 'live' : 'demo';
    if (!PAIRS.includes(pair)) return send(res, 400, { error: 'Unknown currency pair.' });
    if (!TIMEFRAMES.includes(timeframe)) return send(res, 400, { error: 'Unknown timeframe.' });
    try {
      const data = await getMarketData({ pair, timeframe, mode });
      return send(res, 200, data);
    } catch (e) {
      return send(res, 502, { error: 'Market data provider error: ' + e.message, dataStatus: 'DATA UNAVAILABLE' });
    }
  }

  if (p === '/api/signals' && method === 'POST') {
    const pair = clean(body.pair, 20).toUpperCase();
    const timeframe = clean(body.timeframe, 10);
    const direction = clean(body.direction, 10).toUpperCase();
    const mode = clean(body.mode, 10) === 'live' ? 'live' : 'demo';
    if (!PAIRS.includes(pair) || !TIMEFRAMES.includes(timeframe) || !['CALL','PUT','WAIT'].includes(direction))
      return send(res, 400, { error: 'Invalid signal data.' });
    const sig = { id: id(), userId: user.id, username: user.username, pair, timeframe, direction,
      mode, strength: Math.max(0, Math.min(100, Number(body.strength) || 0)),
      rsi: body.rsi == null ? null : Number(body.rsi),
      emaTrend: clean(body.emaTrend, 20), macd: body.macd == null ? null : Number(body.macd),
      at: now() };
    db.signals.unshift(sig); db.signals = db.signals.slice(0, 5000); saveDb();
    logActivity(user.id, user.username, 'signal', `${pair} ${timeframe} ${direction} (${mode})`);
    return send(res, 201, { signal: sig });
  }
  if (p === '/api/signals' && method === 'GET') {
    const list = db.signals.filter(s => user.role === 'admin' || s.userId === user.id).slice(0, 100);
    return send(res, 200, { signals: list });
  }
  if (p === '/api/signals/clear' && method === 'POST') {
    db.signals = db.signals.filter(s => s.userId !== user.id); saveDb();
    return send(res, 200, { ok: true });
  }

  /* --- admin only --- */
  if (p.startsWith('/api/admin/')) {
    if (user.role !== 'admin') return send(res, 403, { error: 'Admin access required.' });

    if (p === '/api/admin/overview' && method === 'GET') {
      const counts = { users: db.users.filter(u => u.role === 'user').length,
        licenses: db.licenses.length, active: 0, expired: 0, revoked: 0, inactive: 0, unbound: 0 };
      for (const l of db.licenses) {
        counts[licenseStatus(l)] = (counts[licenseStatus(l)] || 0) + 1;
        if (!l.boundUserId) counts.unbound++;
      }
      return send(res, 200, { counts });
    }
    if (p === '/api/admin/licenses' && method === 'GET')
      return send(res, 200, { licenses: db.licenses.map(publicLicense) });

    if (p === '/api/admin/licenses/generate' && method === 'POST') {
      const plan = clean(body.plan, 20);
      const count = Math.max(1, Math.min(50, parseInt(body.count, 10) || 1));
      const deviceLimit = Math.max(1, Math.min(10, parseInt(body.deviceLimit, 10) || 1));
      if (!(plan in DURATIONS)) return send(res, 400, { error: 'Plan must be 7d, 30d, 90d or lifetime.' });
      const made = [];
      for (let i = 0; i < count; i++) {
        let key = newLicenseKey();
        while (db.licenses.some(l => l.key === key)) key = newLicenseKey();
        const lic = { id: id(), key, plan, active: true, revoked: false, deviceLimit,
          devices: [], boundUserId: null, boundUsername: null,
          createdAt: now(), activatedAt: null, expiresAt: null };
        db.licenses.unshift(lic); made.push(publicLicense(lic));
      }
      saveDb();
      logActivity(user.id, user.username, 'admin_generate_license', `${count} x ${plan}`);
      return send(res, 201, { licenses: made });
    }

    const licMatch = p.match(/^\/api\/admin\/licenses\/([^/]+)\/(activate|deactivate|revoke|unrevoke|expiry|reset-devices)$/);
    if (licMatch && method === 'POST') {
      const lic = db.licenses.find(l => l.id === licMatch[1]);
      if (!lic) return send(res, 404, { error: 'License not found.' });
      const action = licMatch[2];
      if (action === 'activate') lic.active = true;
      if (action === 'deactivate') lic.active = false;
      if (action === 'revoke') { lic.revoked = true; lic.active = false; }
      if (action === 'unrevoke') { lic.revoked = false; lic.active = true; }
      if (action === 'reset-devices') lic.devices = [];
      if (action === 'expiry') {
        if (body.expiresAt === null || body.expiresAt === '') lic.expiresAt = null;
        else {
          const d = new Date(body.expiresAt);
          if (isNaN(d)) return send(res, 400, { error: 'Invalid expiry date.' });
          lic.expiresAt = d.toISOString();
          if (!lic.activatedAt) lic.activatedAt = now();
        }
      }
      saveDb();
      logActivity(user.id, user.username, 'admin_license_' + action, lic.key);
      return send(res, 200, { license: publicLicense(lic) });
    }

    if (p === '/api/admin/users' && method === 'GET') {
      const users = db.users.map(u => {
        const lic = db.licenses.find(l => l.id === u.licenseId);
        return { id: u.id, username: u.username, role: u.role, createdAt: u.createdAt,
          lastLoginAt: u.lastLoginAt, devices: (u.devices || []).length,
          license: lic ? publicLicense(lic) : null };
      });
      return send(res, 200, { users });
    }
    if (p === '/api/admin/activity' && method === 'GET')
      return send(res, 200, { activity: db.activity.slice(0, 200) });
  }

  return send(res, 404, { error: 'Not found.' });
}

function mePayload(user) {
  const lic = db.licenses.find(l => l.id === user.licenseId);
  return { id: user.id, username: user.username, role: user.role,
    createdAt: user.createdAt, lastLoginAt: user.lastLoginAt,
    license: user.role === 'admin' ? { status: 'admin', plan: 'admin', expiresAt: null } : publicLicense(lic) };
}

/* ---------- static files (PWA) ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, url) {
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(PUBLIC, file);
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    // SPA fallback
    const index = path.join(PUBLIC, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    return res.end(fs.readFileSync(index));
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': file.endsWith('.html') ? 'no-cache' : 'public, max-age=86400' });
  res.end(fs.readFileSync(full));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Server error. Please try again.' });
  }
});
if (require.main === module) server.listen(PORT, () => console.log(`HASNAIN QUOTEX PRO running on http://localhost:${PORT}`));
module.exports = server;
