import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyLevels } from '../shared/levels.js';
import { CHECKS, buildHtf } from '../shared/strategies.js';
import { vwap } from '../shared/analysis.js';
import { modeOf, MARKETS } from '../shared/markets.js';

// 40 days of hourly candles oscillating between 95 and 105 around 100.
function hours(days, now) {
  const out = [];
  const start = Math.floor(now / 86400) * 86400 - days * 86400;
  for (let i = 0; i < days * 24 + 5; i++) {
    const t = start + i * 3600;
    const mid = 100 + 5 * Math.sin(i / 9);
    out.push({ time: t, open: mid - 0.3, high: mid + 0.8, low: mid - 0.8, close: mid + 0.3, volume: 10 });
  }
  return out;
}

test('daily levels: fixed at the open, resistance above and support below, nearest first', () => {
  const now = Date.UTC(2026, 11, 15, 6) / 1000;
  const h = hours(40, now);
  const a = dailyLevels(h, { now, round: 5 });
  assert.ok(a, 'levels drawn');
  assert.equal(a.day, Math.floor(now / 86400) * 86400);
  assert.ok(a.resistance.length && a.support.length);
  for (const l of a.resistance) assert.ok(l.price > a.ref, 'resistance above the open');
  for (const l of a.support) assert.ok(l.price < a.ref, 'support below the open');
  assert.deepEqual(a.resistance.map((l) => l.id), a.resistance.map((_, i) => `R${i + 1}`));
  for (let i = 1; i < a.resistance.length; i++) assert.ok(a.resistance[i].price > a.resistance[i - 1].price);
  for (let i = 1; i < a.support.length; i++) assert.ok(a.support[i].price < a.support[i - 1].price);
  assert.equal(a.resistance[0].tier, 'decision');
  if (a.resistance[1]) assert.equal(a.resistance[1].tier, 'reaction');
  assert.ok(a.plan.length >= 2);
  // Candles added later in the same day do not move the levels.
  const later = h.concat([{ time: h.at(-1).time + 3600, open: 100, high: 140, low: 60, close: 100, volume: 10 }]);
  const b = dailyLevels(later, { now: now + 3600, round: 5 });
  assert.deepEqual(b.resistance.map((l) => l.price), a.resistance.map((l) => l.price));
  assert.equal(dailyLevels(h.slice(0, 30), { now }), null);
});

test('VWAP reclaim scalp: only in the morning window, with the 1H EMA 50 trend', () => {
  // NY 09:00 on a weekday (14:00 UTC in December).
  const t0 = Date.UTC(2026, 11, 15, 12) / 1000;
  const w = [];
  for (let i = 0; i < 30; i++) {
    const t = t0 + i * 300;
    const p = 100 - 0.05 * i;
    w.push({ time: t, open: p, high: p + 0.2, low: p - 0.2, close: p, volume: 5 });
  }
  // Last bar closes back above the day's VWAP.
  const L = w.length - 1;
  w[L] = { ...w[L], open: w[L - 1].close, high: 101.5, low: w[L - 1].close - 0.1, close: 101.2 };
  const h = [];
  for (let i = 0; i < 80; i++) h.push({ time: t0 - (80 - i) * 3600, open: 90 + i * 0.1, high: 90.5 + i * 0.1, low: 89.5 + i * 0.1, close: 90.1 + i * 0.1, volume: 1 });
  const htf = buildHtf(h);
  assert.equal(htf.slopeTrend, 'bull');
  const ctx = { w, a: w.map(() => 1), vw: vwap(w, (t) => Math.floor(t / 86400)), htf };
  const s = CHECKS.vwap_rc_ny(ctx);
  assert.ok(s, 'setup in the NY window');
  assert.equal(s.dir, 'bull');
  assert.ok(s.stop < Math.min(...w.slice(L - 5).map((x) => x.low)));
  // Same pattern outside the window: nothing.
  const off = w.map((x) => ({ ...x, time: x.time - 6 * 3600 }));
  assert.equal(CHECKS.vwap_rc_ny({ ...ctx, w: off, vw: vwap(off, (t) => Math.floor(t / 86400)) }), null);
});

test('scalp and swing modes split the plays by timeframe', () => {
  assert.equal(modeOf('M5'), 'scalp');
  assert.equal(modeOf('M15'), 'scalp');
  assert.equal(modeOf('H1'), 'swing');
  assert.equal(modeOf('H4'), 'swing');
  const gold = MARKETS.find((m) => m.id === 'gold');
  assert.ok(gold.plays.M5.strategies.some((s) => s.id === 'vwap_rc_ny'));
  assert.ok(MARKETS.find((m) => m.id === 'btc').plays.M15.strategies.some((s) => s.id === 'vwap_rc_ln'));
});

test('levels flip role when a 1H candle closes through them', async () => {
  const { levelRoles } = await import('../shared/levels.js');
  const day = Date.UTC(2026, 11, 15) / 1000;
  const daily = { day, resistance: [{ id: 'R1', price: 110, side: 'res' }], support: [{ id: 'S1', price: 90, side: 'sup' }] };
  const bar = (h, close) => ({ time: day + h * 3600, open: close, high: close + 1, low: close - 1, close });
  // Before any close above 110, R1 is resistance.
  let r = levelRoles(daily, [bar(0, 100), bar(1, 109)], day + 3 * 3600);
  assert.deepEqual(r.map((l) => l.role), ['res', 'sup']);
  // A 1H close above 110: R1 becomes support.
  r = levelRoles(daily, [bar(0, 100), bar(1, 111)], day + 3 * 3600);
  assert.equal(r[0].role, 'sup');
  assert.equal(r[0].flipped, true);
  assert.equal(r[0].brokeAt, day + 2 * 3600);
  // A forming candle does not count yet.
  assert.equal(levelRoles(daily, [bar(0, 100), bar(1, 111)], day + 1.5 * 3600)[0].role, 'res');
  // Back below: resistance again. S1 broken down: resistance.
  r = levelRoles(daily, [bar(0, 111), bar(1, 108), bar(2, 89)], day + 4 * 3600);
  assert.deepEqual(r.map((l) => [l.role, l.flips]), [['res', 2], ['res', 1]]);
});
