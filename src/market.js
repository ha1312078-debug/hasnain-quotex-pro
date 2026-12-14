'use strict';
/* Modular market-data integration layer.
 *
 * LIVE mode: only works with a legitimate, authorized provider.
 * Configure via environment variables (never in frontend code):
 *   MARKET_PROVIDER=twelvedata   (example adapter included)
 *   MARKET_API_KEY=your_key_here
 * Quotex OTC prices are broker-generated and are NOT available from any
 * legitimate public provider — for OTC pairs live mode honestly returns
 * DATA UNAVAILABLE instead of fabricating prices.
 *
 * DEMO mode: simulated random-walk series, generated on the server and
 * labelled DEMO / SIMULATED in every response. Demo signals are for
 * learning the interface only — never real trading signals. */

const PAIRS = ['EUR/USD','GBP/USD','USD/JPY','AUD/USD','USD/CAD','EUR/GBP','USD/CHF','NZD/USD',
  'EUR/USD OTC','GBP/USD OTC','USD/JPY OTC','AUD/USD OTC','USD/INR OTC','USD/PKR OTC'];
const TIMEFRAMES = ['5s','10s','15s','30s','1m','5m'];

/* ---------- indicators ---------- */
function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
function rsi(closes, period = 14) {
  if (closes.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gains += d; else losses -= d;
  }
  if (losses === 0) return 100;
  const rs = (gains / period) / (losses / period);
  return 100 - 100 / (1 + rs);
}
function macd(closes) {
  const fast = ema(closes, 12), slow = ema(closes, 26);
  if (fast == null || slow == null) return null;
  return fast - slow;
}
function analyze(closes) {
  const r = rsi(closes);
  const emaFast = ema(closes, 9), emaSlow = ema(closes, 21);
  const m = macd(closes);
  let score = 0; const reasons = [];
  if (r != null) {
    if (r < 30) { score += 2; reasons.push('RSI oversold (<30)'); }
    else if (r > 70) { score -= 2; reasons.push('RSI overbought (>70)'); }
    else if (r > 55) { score += 1; reasons.push('RSI above 55'); }
    else if (r < 45) { score -= 1; reasons.push('RSI below 45'); }
    else reasons.push('RSI neutral');
  }
  let emaTrend = 'flat';
  if (emaFast != null && emaSlow != null) {
    if (emaFast > emaSlow) { score += 2; emaTrend = 'up'; reasons.push('EMA9 above EMA21'); }
    else if (emaFast < emaSlow) { score -= 2; emaTrend = 'down'; reasons.push('EMA9 below EMA21'); }
  }
  if (m != null) {
    if (m > 0) { score += 1; reasons.push('MACD positive'); }
    else if (m < 0) { score -= 1; reasons.push('MACD negative'); }
  }
  const strength = Math.min(100, Math.round(Math.abs(score) / 5 * 100));
  const direction = score >= 2 ? 'CALL' : score <= -2 ? 'PUT' : 'WAIT';
  return { direction, strength, score, reasons,
    indicators: { rsi: r == null ? null : +r.toFixed(1),
      emaFast: emaFast == null ? null : +emaFast.toFixed(5),
      emaSlow: emaSlow == null ? null : +emaSlow.toFixed(5),
      emaTrend, macd: m == null ? null : +m.toFixed(5) } };
}

/* ---------- demo (simulated) series ---------- */
function demoSeries(pair, timeframe) {
  // Seed changes every timeframe window so the demo chart moves over time.
  const tfSec = { '5s':5,'10s':10,'15s':15,'30s':30,'1m':60,'5m':300 }[timeframe] || 60;
  let seed = 0;
  const bucket = Math.floor(Date.now() / 1000 / tfSec);
  const str = pair + timeframe + bucket;
  for (const c of str) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let price = 1.05 + rand() * 0.2;
  const candles = [];
  for (let i = 0; i < 60; i++) {
    const open = price;
    const drift = (rand() - 0.495) * 0.0012;
    const close = open + drift;
    candles.push({ open: +open.toFixed(5), close: +close.toFixed(5),
      high: +Math.max(open, close).toFixed(5), low: +Math.min(open, close).toFixed(5) });
    price = close;
  }
  return candles;
}

/* ---------- live provider adapter (example: Twelve Data) ---------- */
async function liveSeries(pair, timeframe) {
  const provider = (process.env.MARKET_PROVIDER || '').toLowerCase();
  const key = process.env.MARKET_API_KEY || '';
  if (!provider || !key) return null; // not configured
  if (pair.includes('OTC')) return null; // OTC = broker-generated, no legit provider
  if (provider === 'twelvedata') {
    const interval = { '5s':'1min','10s':'1min','15s':'1min','30s':'1min','1m':'1min','5m':'5min' }[timeframe];
    const symbol = encodeURIComponent(pair); // Twelve Data forex symbols keep the slash, e.g. EUR/USD
    const url = `https://api.twelvedata.com/time_series?symbol=${symbol}&interval=${interval}&outputsize=60&apikey=${encodeURIComponent(key)}`;
    const res = await fetch(url);
    const json = await res.json();
    if (!json.values) throw new Error(json.message || 'Provider returned no data');
    return json.values.reverse().map(v => ({ open:+v.open, high:+v.high, low:+v.low, close:+v.close }));
  }
  throw new Error('Unknown MARKET_PROVIDER: ' + provider);
}

async function getMarketData({ pair, timeframe, mode }) {
  const disclaimer = 'Educational tool only. No signal guarantees profit or accuracy. Binary options are high-risk; most retail traders lose money.';
  if (mode === 'live') {
    const candles = await liveSeries(pair, timeframe);
    if (!candles) {
      return { pair, timeframe, mode, dataStatus: 'DATA UNAVAILABLE',
        message: pair.includes('OTC')
          ? 'OTC prices are generated inside the broker and are not available from any legitimate market-data provider. No fake price is shown.'
          : 'No authorized market-data provider is configured on the server (set MARKET_PROVIDER and MARKET_API_KEY). No fake price is shown.',
        candles: [], analysis: null, disclaimer, at: new Date().toISOString() };
    }
    const closes = candles.map(c => c.close);
    return { pair, timeframe, mode, dataStatus: 'LIVE (authorized provider)',
      price: closes[closes.length - 1], candles, analysis: analyze(closes),
      disclaimer, at: new Date().toISOString() };
  }
  const candles = demoSeries(pair, timeframe);
  const closes = candles.map(c => c.close);
  return { pair, timeframe, mode, dataStatus: 'DEMO — SIMULATED DATA (not real market prices)',
    price: closes[closes.length - 1], candles, analysis: analyze(closes),
    disclaimer, at: new Date().toISOString() };
}

module.exports = { getMarketData, PAIRS, TIMEFRAMES, analyze };
