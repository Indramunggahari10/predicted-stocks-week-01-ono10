// Harborline Equity Desk — live US equities PAPER bot for predicted-stocks-week-01.
// Runs on the entrant's machine against https://api.predicted.gg (paper only).
//
// Idea: the race is scored by MPPM(gamma=10) over five NYSE day splits, so a
// steady, repeatable daily edge beats a lottery ticket. Each sleeve is a
// 3x leveraged ETF pair (long/inverse) on one underlying. Every poll the bot
// scores each underlying's intraday trend (day return + 1.5x last-hour return
// + distance from the day's mean price, from a public chart feed), takes the
// four strongest trends in their direction, and sizes them to a capped gross
// exposure. Entries ramp in slices (which also builds the required tagged
// fills), a sleeve is cut when its trend flips, the whole book flattens on a
// -1.8% day, half is banked at +2.5% with a trailing lock on the rest, and
// everything is flat before the close — no overnight gap variance.
//
// Env (never commit keys): CT_API_KEY, RACE_COMMIT8, optional
// PREDICTED_API_URL, POLL_INTERVAL_SEC, STATE_FILE, ONCE=1.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SLEEVES = [
  { under: 'SOXX', long: 'SOXL', short: 'SOXS', lev: 3 },
  { under: 'QQQ', long: 'TQQQ', short: 'SQQQ', lev: 3 },
  { under: 'SPY', long: 'UPRO', short: 'SPXS', lev: 3 },
  { under: 'XLK', long: 'TECL', short: 'TECS', lev: 3 },
  { under: 'XLF', long: 'FAS', short: 'FAZ', lev: 3 },
  { under: 'XBI', long: 'LABU', short: 'LABD', lev: 3 },
  { under: 'GDX', long: 'NUGT', short: 'DUST', lev: 2 },
  { under: 'UNG', long: 'BOIL', short: 'KOLD', lev: 2 },
  { under: 'TLT', long: 'TMF', short: 'TMV', lev: 3 },
];
const GROSS_CAP = 1.85;      // fraction of equity, under the 2x buying power
const SLEEVE_CAP = 0.65;
const TOP_N = 4;
const MIN_SCORE = 0.0035;    // 0.35% trend before a sleeve trades
const DAY_STOP = -0.018;
const DAY_LOCK = 0.025;
const TRAIL = 0.008;

export function trendScore(dayRet, hourRet, vsMean) {
  return dayRet + 1.5 * hourRet + 0.5 * vsMean;
}

export function allocate(scored, equity) {
  // scored: [{symbol, score}] already direction-chosen; returns target $ each.
  const picks = scored
    .filter((s) => Math.abs(s.score) >= MIN_SCORE)
    .sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
    .slice(0, TOP_N);
  const total = picks.reduce((a, s) => a + Math.abs(s.score), 0);
  if (!picks.length || total <= 0) return [];
  return picks.map((s) => ({
    symbol: s.symbol,
    target: Math.min(SLEEVE_CAP, (GROSS_CAP * Math.abs(s.score)) / total) * equity,
  }));
}

export function mppmGamma10(dailyReturns) {
  const gamma = 10;
  const mean = dailyReturns.reduce((a, r) => a + Math.pow(1 + r, 1 - gamma), 0) / dailyReturns.length;
  return (252 / (1 - gamma)) * Math.log(mean);
}

function etNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
}

async function api(state, path, init = {}) {
  const res = await fetch(`${state.baseUrl}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${state.apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

async function chart(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=5m`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`chart ${symbol} HTTP ${res.status}`);
  const doc = await res.json();
  const r = doc.chart.result[0];
  const days = new Map();
  r.timestamp.forEach((t, i) => {
    const c = r.indicators.quote[0].close[i];
    if (!c) return;
    const day = new Date(t * 1000).toISOString().slice(0, 10);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(c);
  });
  const keys = [...days.keys()].sort();
  const today = days.get(keys[keys.length - 1]);
  const prev = days.get(keys[keys.length - 2]);
  if (!today?.length || !prev?.length) return null;
  const last = today[today.length - 1];
  const hourAgo = today[Math.max(0, today.length - 13)];
  const mean = today.reduce((a, b) => a + b, 0) / today.length;
  return {
    dayRet: last / prev[prev.length - 1] - 1,
    hourRet: last / hourAgo - 1,
    vsMean: last / mean - 1,
  };
}

function loadState(path) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fresh */ }
  }
  return { seq: 0, day: '', dayStartEquity: 0, peakEquity: 0, haltedDay: '', bankedDay: '' };
}

async function order(state, req) {
  state.seq += 1;
  const clientOrderId = `mf1.${state.commit8}.${state.seq}`;
  const accepted = await api(state, '/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: 'stock', time_in_force: 'day', ...req }),
  });
  const o = accepted.order ?? {};
  console.log(`[${new Date().toISOString()}] ${req.side} ${req.symbol} ${req.notional ?? req.qty} id=${clientOrderId} status=${o.status} filled=${o.filled_qty ?? '?'}`);
  return accepted;
}

async function flatten(state, positions, only = null) {
  for (const p of positions.values()) {
    if (only && !only.has(p.symbol)) continue;
    if (Math.abs(p.qty) < 1e-9) continue;
    await order(state, {
      symbol: p.symbol,
      side: p.qty > 0 ? 'sell' : 'buy',
      type: 'market',
      qty: Math.abs(p.qty).toFixed(6),
    }).catch((e) => console.error(`flatten ${p.symbol}: ${e.message}`));
  }
}

async function step(state) {
  const et = etNow();
  const day = et.toISOString().slice(0, 10);
  const mins = et.getHours() * 60 + et.getMinutes();
  const [account, posList] = await Promise.all([api(state, '/v1/account'), api(state, '/v1/positions')]);
  const equity = Number(account.equity);
  const positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), {
    symbol: String(p.symbol),
    qty: Number(p.qty ?? 0),
    mark: p.mark_price != null ? Number(p.mark_price) : null,
  }]));
  if (state.day !== day) {
    state.day = day;
    state.dayStartEquity = equity;
    state.peakEquity = equity;
  }
  state.peakEquity = Math.max(state.peakEquity, equity);
  const dayRet = equity / state.dayStartEquity - 1;
  console.log(`[${new Date().toISOString()}] equity=${equity.toFixed(2)} dayRet=${(dayRet * 100).toFixed(3)}% positions=${[...positions.values()].filter((p) => p.qty).map((p) => `${p.symbol}:${p.qty.toFixed(2)}`).join(',') || 'flat'}`);

  const marketOpen = mins >= 9 * 60 + 35 && mins < 15 * 60 + 52 && et.getDay() >= 1 && et.getDay() <= 5;
  if (!marketOpen) {
    if (mins >= 15 * 60 + 52) await flatten(state, positions);
    return;
  }
  if (state.haltedDay === day) return;
  if (dayRet <= DAY_STOP) {
    console.log('day stop hit, flattening and halting for the day');
    await flatten(state, positions);
    state.haltedDay = day;
    return;
  }
  if (dayRet >= DAY_LOCK && state.bankedDay !== day) {
    console.log('day lock reached, banking half');
    for (const p of positions.values()) {
      if (Math.abs(p.qty) > 1e-9) {
        await order(state, { symbol: p.symbol, side: p.qty > 0 ? 'sell' : 'buy', type: 'market', qty: (Math.abs(p.qty) / 2).toFixed(6) })
          .catch((e) => console.error(e.message));
      }
    }
    state.bankedDay = day;
    return;
  }
  if (state.bankedDay === day && equity < state.peakEquity * (1 - TRAIL)) {
    console.log('trailing lock hit, flattening');
    await flatten(state, positions);
    state.haltedDay = day;
    return;
  }

  const scored = [];
  for (const s of SLEEVES) {
    try {
      const c = await chart(s.under);
      if (!c) continue;
      const score = trendScore(c.dayRet, c.hourRet, c.vsMean);
      scored.push({ symbol: score >= 0 ? s.long : s.short, score, under: s.under });
      console.log(`  ${s.under} day=${(c.dayRet * 100).toFixed(2)}% hour=${(c.hourRet * 100).toFixed(2)}% score=${(score * 100).toFixed(2)}% -> ${score >= 0 ? s.long : s.short}`);
    } catch (e) {
      console.error(`chart ${s.under}: ${e.message}`);
    }
  }
  const targets = new Map(allocate(scored, equity).map((t) => [t.symbol, t.target]));

  // Cut sleeves whose trend flipped or dropped out.
  const stale = new Set([...positions.values()].filter((p) => p.qty && !targets.has(p.symbol)).map((p) => p.symbol));
  if (stale.size) await flatten(state, positions, stale);

  // Ramp toward targets in slices of 30% of target per poll.
  for (const [symbol, target] of targets) {
    const pos = positions.get(symbol);
    const current = pos && pos.mark ? pos.qty * pos.mark : 0;
    const delta = target - current;
    if (delta < equity * 0.01) continue;
    const slice = Math.min(delta, Math.max(target * 0.3, equity * 0.02));
    await order(state, { symbol, side: 'buy', type: 'market', notional: slice.toFixed(2) })
      .catch((e) => console.error(`buy ${symbol}: ${e.message}`));
  }
}

async function main() {
  const apiKey = process.env.CT_API_KEY?.trim();
  const commit8 = process.env.RACE_COMMIT8?.trim().toLowerCase();
  if (!apiKey) throw new Error('CT_API_KEY required');
  if (!/^[0-9a-f]{8}$/.test(commit8 ?? '')) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const statePath = process.env.STATE_FILE ?? resolve('bot-state.json');
  const saved = loadState(statePath);
  const state = {
    baseUrl: (process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg').replace(/\/+$/, ''),
    apiKey, commit8, ...saved,
  };
  const pollSec = Math.max(30, Number(process.env.POLL_INTERVAL_SEC ?? '300'));
  console.log(`Harborline bot start commit8=${commit8} poll=${pollSec}s seq=${state.seq}`);
  for (;;) {
    try { await step(state); } catch (e) { console.error(`cycle: ${e.message}`); }
    const { baseUrl, apiKey: _k, commit8: _c, ...persist } = state;
    writeFileSync(statePath, JSON.stringify(persist, null, 2));
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

function selftest() {
  const assert = (cond, msg) => { if (!cond) throw new Error(`selftest: ${msg}`); };
  assert(trendScore(-0.02, -0.005, -0.01) < -0.03, 'downtrend scores negative');
  assert(trendScore(0.01, 0.002, 0.004) > 0.01, 'uptrend scores positive');
  const alloc = allocate([
    { symbol: 'SOXS', score: -0.04 }, { symbol: 'SQQQ', score: -0.01 },
    { symbol: 'SPXS', score: -0.008 }, { symbol: 'TMV', score: 0.005 },
    { symbol: 'BOIL', score: 0.002 },
  ], 100000);
  assert(alloc.length === 4, 'top four sleeves only');
  assert(alloc[0].symbol === 'SOXS', 'strongest trend first');
  const gross = alloc.reduce((a, t) => a + t.target, 0);
  assert(gross <= GROSS_CAP * 100000 + 1, 'gross cap respected');
  assert(alloc.every((t) => t.target <= SLEEVE_CAP * 100000 + 1), 'sleeve cap respected');
  assert(Math.abs(mppmGamma10([0, 0, 0, 0, 0])) < 1e-12, 'cash par is zero');
  assert(mppmGamma10([0, 0, 0, 0.019, 0.019]) > 1.7, 'two steady +1.9% days score well');
  assert(mppmGamma10([0, 0, 0, 0.05, -0.03]) < mppmGamma10([0, 0, 0, 0.01, 0.01]),
    'gamma=10 punishes swingy returns');
  console.log('SELFTEST OK');
}

if (process.argv.includes('--selftest')) {
  selftest();
} else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
