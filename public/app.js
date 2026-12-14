'use strict';
const $ = id => document.getElementById(id);
const PAIRS = ['EUR/USD','GBP/USD','USD/JPY','AUD/USD','USD/CAD','EUR/GBP','USD/CHF','NZD/USD',
  'EUR/USD OTC','GBP/USD OTC','USD/JPY OTC','AUD/USD OTC','USD/INR OTC','USD/PKR OTC'];
const TIMEFRAMES = ['5s','10s','15s','30s','1m','5m'];
let timeframe = '1m';
let token = localStorage.getItem('hqp_token') || '';
let me = null;

// Stable per-browser device id (for license device limits)
let deviceId = localStorage.getItem('hqp_device');
if (!deviceId) {
  deviceId = 'dev-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  localStorage.setItem('hqp_device', deviceId);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
  return data;
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtDate = d => d ? new Date(d).toLocaleString() : 'Lifetime / —';

/* ---------- auth UI ---------- */
$('tabLogin').onclick = () => switchTab(true);
$('tabRegister').onclick = () => switchTab(false);
function switchTab(login) {
  $('tabLogin').classList.toggle('active', login);
  $('tabRegister').classList.toggle('active', !login);
  $('loginForm').classList.toggle('hidden', !login);
  $('registerForm').classList.toggle('hidden', login);
  showAuthError('');
}
function showAuthError(msg) {
  $('authError').textContent = msg;
  $('authError').classList.toggle('hidden', !msg);
}
$('loginForm').onsubmit = async e => {
  e.preventDefault(); showAuthError('');
  try {
    const d = await api('/api/auth/login', { method: 'POST', body: {
      username: $('loginUser').value, password: $('loginPass').value, deviceId } });
    token = d.token; localStorage.setItem('hqp_token', token); me = d.user; enterApp();
  } catch (err) { showAuthError(err.message); }
};
$('registerForm').onsubmit = async e => {
  e.preventDefault(); showAuthError('');
  try {
    const d = await api('/api/auth/register', { method: 'POST', body: {
      username: $('regUser').value, password: $('regPass').value,
      licenseKey: $('regLicense').value, deviceId } });
    token = d.token; localStorage.setItem('hqp_token', token); me = d.user; enterApp();
  } catch (err) { showAuthError(err.message); }
};
$('logoutBtn').onclick = async () => {
  try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch {}
  token = ''; me = null; localStorage.removeItem('hqp_token');
  $('appView').classList.add('hidden'); $('authView').classList.remove('hidden');
  $('logoutBtn').classList.add('hidden');
};

/* ---------- app ---------- */
function enterApp() {
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  $('logoutBtn').classList.remove('hidden');
  $('meName').textContent = me.username + (me.role === 'admin' ? ' (Admin)' : '');
  const lic = me.license || {};
  $('mePlan').textContent = lic.plan || '—';
  $('meStatus').textContent = lic.status || '—';
  $('meExpiry').textContent = fmtDate(lic.expiresAt);
  $('adminView').classList.toggle('hidden', me.role !== 'admin');
  loadHistory();
  if (me.role === 'admin') loadAdmin();
}

PAIRS.forEach(p => { const o = document.createElement('option'); o.value = o.textContent = p; $('pairSelect').appendChild(o); });
TIMEFRAMES.forEach(tf => {
  const b = document.createElement('button');
  b.className = 'tf' + (tf === timeframe ? ' active' : ''); b.textContent = tf;
  b.onclick = () => { timeframe = tf; document.querySelectorAll('.tf').forEach(x => x.classList.toggle('active', x.textContent === tf)); };
  $('tfRow').appendChild(b);
});

$('analyzeBtn').onclick = async () => {
  const pair = $('pairSelect').value, mode = $('modeSelect').value;
  const btn = $('analyzeBtn'); btn.disabled = true; btn.textContent = 'Analyzing…';
  try {
    const d = await api(`/api/market?pair=${encodeURIComponent(pair)}&timeframe=${timeframe}&mode=${mode}`);
    const status = $('dataStatus');
    status.textContent = d.dataStatus + (d.message ? ' — ' + d.message : '');
    status.className = 'data-status ' + (d.dataStatus.includes('UNAVAILABLE') ? 'unavailable' : mode === 'demo' ? 'demo' : 'live');
    if (!d.analysis) { $('signalBox').classList.add('hidden'); return; }
    const a = d.analysis;
    $('signalBox').classList.remove('hidden');
    const dir = $('signalDirection');
    dir.textContent = (mode === 'demo' ? 'DEMO ' : '') + a.direction;
    dir.className = 'signal-direction ' + a.direction.toLowerCase();
    $('sigPair').textContent = pair + ' / ' + timeframe;
    $('sigPrice').textContent = d.price;
    $('sigTime').textContent = new Date(d.at).toLocaleTimeString();
    $('sigMode').textContent = mode.toUpperCase();
    $('strengthVal').textContent = a.strength + '%';
    $('strengthFill').style.width = a.strength + '%';
    $('indRsi').textContent = a.indicators.rsi == null ? '—' : a.indicators.rsi;
    $('indEma').textContent = a.indicators.emaTrend.toUpperCase();
    $('indMacd').textContent = a.indicators.macd == null ? '—' : a.indicators.macd;
    $('reasons').innerHTML = a.reasons.map(r => `<li>${esc(r)}</li>`).join('') +
      '<li>Strength = how much indicators agree. It is NOT a win probability.</li>';
    drawChart(d.candles);
    await api('/api/signals', { method: 'POST', body: { pair, timeframe, direction: a.direction,
      mode, strength: a.strength, rsi: a.indicators.rsi, emaTrend: a.indicators.emaTrend, macd: a.indicators.macd } });
    loadHistory();
  } catch (err) {
    $('dataStatus').textContent = 'Error: ' + err.message;
    $('dataStatus').className = 'data-status unavailable';
  } finally { btn.disabled = false; btn.textContent = 'Get Signal Analysis'; }
};

function drawChart(candles) {
  const c = $('chart'), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  if (!candles || !candles.length) return;
  const closes = candles.map(x => x.close);
  const min = Math.min(...closes), max = Math.max(...closes), range = (max - min) || 1;
  ctx.strokeStyle = '#00c2ff'; ctx.lineWidth = 2; ctx.beginPath();
  closes.forEach((v, i) => {
    const x = i / (closes.length - 1) * (c.width - 20) + 10;
    const y = c.height - 15 - (v - min) / range * (c.height - 30);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
}

async function loadHistory() {
  try {
    const d = await api('/api/signals');
    $('historyList').innerHTML = d.signals.length ? d.signals.map(s => `
      <div class="hist-item">
        <span><span class="badge ${s.direction.toLowerCase()}">${esc(s.mode === 'demo' ? 'DEMO ' : '')}${esc(s.direction)}</span>
        <strong>${esc(s.pair)}</strong> ${esc(s.timeframe)} • Strength ${s.strength}% • RSI ${s.rsi == null ? '—' : s.rsi}</span>
        <span class="muted">${new Date(s.at).toLocaleString()}</span>
      </div>`).join('') : '<p class="muted">No signals yet.</p>';
  } catch (e) { $('historyList').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('clearHistory').onclick = async () => { await api('/api/signals/clear', { method: 'POST', body: {} }); loadHistory(); };

/* ---------- admin ---------- */
async function loadAdmin() {
  try {
    const [ov, lics, users, act] = await Promise.all([
      api('/api/admin/overview'), api('/api/admin/licenses'),
      api('/api/admin/users'), api('/api/admin/activity')]);
    $('adminCounts').innerHTML = Object.entries(ov.counts).map(([k, v]) =>
      `<div class="count"><strong>${v}</strong><small>${esc(k)}</small></div>`).join('');
    $('licenseList').innerHTML = lics.licenses.length ? `<table><tr>
      <th>Key</th><th>Plan</th><th>Status</th><th>User</th><th>Devices</th><th>Expires</th><th>Actions</th></tr>
      ${lics.licenses.map(l => `<tr>
        <td style="font-family:monospace">${esc(l.key)}</td><td>${esc(l.plan)}</td>
        <td><strong>${esc(l.status)}</strong></td><td>${esc(l.boundUsername || '—')}</td>
        <td>${l.devicesUsed}/${l.deviceLimit}</td><td>${fmtDate(l.expiresAt)}</td>
        <td>
          <button class="mini-btn" onclick="licAction('${l.id}','activate')">Activate</button>
          <button class="mini-btn" onclick="licAction('${l.id}','deactivate')">Deactivate</button>
          <button class="mini-btn" onclick="licAction('${l.id}','revoke')">Revoke</button>
          <button class="mini-btn" onclick="licAction('${l.id}','unrevoke')">Unrevoke</button>
          <button class="mini-btn" onclick="licAction('${l.id}','reset-devices')">Reset Devices</button>
          <button class="mini-btn" onclick="licExpiry('${l.id}')">Set Expiry</button>
        </td></tr>`).join('')}</table>` : '<p class="muted">No licenses yet. Generate keys above.</p>';
    $('userList').innerHTML = `<table><tr><th>Username</th><th>Role</th><th>License</th><th>Status</th><th>Expires</th><th>Devices</th><th>Last Login</th></tr>
      ${users.users.map(u => `<tr><td>${esc(u.username)}</td><td>${esc(u.role)}</td>
        <td>${esc(u.license ? u.license.plan : '—')}</td><td>${esc(u.license ? u.license.status : '—')}</td>
        <td>${u.license ? fmtDate(u.license.expiresAt) : '—'}</td><td>${u.devices}</td>
        <td>${u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}</td></tr>`).join('')}</table>`;
    $('activityList').innerHTML = act.activity.length ? `<table><tr><th>Time</th><th>User</th><th>Action</th><th>Detail</th></tr>
      ${act.activity.map(a => `<tr><td>${new Date(a.at).toLocaleString()}</td><td>${esc(a.username)}</td>
        <td>${esc(a.action)}</td><td>${esc(a.detail)}</td></tr>`).join('')}</table>` : '<p class="muted">No activity yet.</p>';
  } catch (e) { alert(e.message); }
}
window.licAction = async (id, action) => {
  try { await api(`/api/admin/licenses/${id}/${action}`, { method: 'POST', body: {} }); loadAdmin(); }
  catch (e) { alert(e.message); }
};
window.licExpiry = async id => {
  const v = prompt('New expiry date (YYYY-MM-DD). Leave empty for lifetime:');
  if (v === null) return;
  try {
    await api(`/api/admin/licenses/${id}/expiry`, { method: 'POST',
      body: { expiresAt: v.trim() ? new Date(v.trim() + 'T23:59:59').toISOString() : null } });
    loadAdmin();
  } catch (e) { alert(e.message); }
};
$('genBtn').onclick = async () => {
  try {
    const d = await api('/api/admin/licenses/generate', { method: 'POST', body: {
      plan: $('genPlan').value, count: Number($('genCount').value),
      deviceLimit: Number($('genDevices').value) } });
    $('genResult').innerHTML = d.licenses.map(l => `
      <div class="key-row"><span style="flex:1">${esc(l.key)} (${esc(l.plan)})</span>
      <button class="mini-btn" onclick="navigator.clipboard&&navigator.clipboard.writeText('${esc(l.key)}');this.textContent='Copied'">Copy</button></div>`).join('');
    loadAdmin();
  } catch (e) { alert(e.message); }
};

/* ---------- PWA ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); deferredInstall = e; $('installBtn').classList.remove('hidden');
});
$('installBtn').onclick = async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt(); await deferredInstall.userChoice;
  deferredInstall = null; $('installBtn').classList.add('hidden');
};

/* ---------- restore session ---------- */
(async () => {
  if (!token) return;
  try { const d = await api('/api/me'); me = d.user; enterApp(); }
  catch { token = ''; localStorage.removeItem('hqp_token'); }
})();
