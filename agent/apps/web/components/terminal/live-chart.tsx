'use client';
import { average, findZones, MARKET_INTERVALS, type Area, type Market, type MarketInterval, type MarketPlan, type Position, type Signal } from '@agent/shared';
import { Expand, Minus, Plus, Shapes, Shrink, SkipForward } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgent } from '../session';
import { amount } from '../ui';
import { change, COLOR, last, pct, priceText, useCandles } from './data';
import { AXIS, FOOT, useGestures, type Cross } from './gestures';
import { camera, closesIn, goHome, hold, HOME, indexAt, isAway, priceLines, rest, timeStep, zoom } from './view';
import { Canvas, Count, DIM, ease, DOWN, INK, MONO, mix, UP, WARN, type Frame } from './canvas';

const GREEN = '#3df0a0', ROSE = '#ff7ac6';

const WAITS = ['PENDING', 'NEEDS_APPROVAL', 'APPROVED'];

/** "4h + 1h, turned 3×" */
export const areaFacts = (z: Pick<Area, 'lengths' | 'touches' | 'flipped' | 'yesterday'>) => [z.lengths.join(' + '), ...(z.touches > 1 ? [`turned ${z.touches}×`] : []), ...(z.flipped ? ['broken before'] : []), ...(z.yesterday ? ["yesterday's edge"] : [])].join(', ');

/**
 * Moving candles that can be swiped, zoomed and moved back in time. Drawn on them: a long or short box for each open trade, the areas where the price turned before,
 * the entry areas of waiting signals, and marks for signals and closed trades.
 */
export function LiveChart({ market: m, plan, interval, onInterval, source, signals, trades, error }: {
  market: Market | null; plan: MarketPlan | null; interval: MarketInterval; onInterval: (i: MarketInterval) => void; source: 'EXNESS' | 'BINANCE' | null; signals: Signal[]; trades: Position[]; error: string;
}) {
  const cam = useRef(camera()), cross = useRef<Cross | null>(null), count = useRef(0), box = useRef<HTMLDivElement>(null), born = useRef(new Map<string, number>());
  const [drawings, setDrawings] = useState(true), [away, setAway] = useState(false), [full, setFull] = useState(false);
  const { figures, overview } = useAgent(), currency = overview!.account.currency;
  const { list: all, older } = useCandles(m, interval, source);
  useEffect(() => { count.current = all.length; }, [all]);
  // Another market or candle length starts at the newest candle again.
  useEffect(() => { goHome(cam.current); cross.current = null; setAway(false); }, [m?.id, interval]);
  // Fills the screen, and lets the chart move at once.
  useEffect(() => { if (m) void older(); }, [m?.id, interval, source, older]);
  useGestures(box, cam, count, cross, setAway);
  useEffect(() => {
    if (!full) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false); };
    document.body.style.overflow = 'hidden';
    addEventListener('keydown', close);
    return () => { document.body.style.overflow = ''; removeEventListener('keydown', close); };
  }, [full]);
  const step = (by: number) => { const w = box.current!.clientWidth - AXIS; zoom(cam.current, by, w, w); hold(cam.current, all.length, w); setAway(isAway(cam.current)); };

  /** The areas of the longer candles. On short candles also the nearest turns of the chart itself, where they add something. */
  const zones = useMemo(() => {
    if (!drawings || !all.length) return [];
    const main = (plan?.areas ?? []).map((z) => ({ ...z, own: false, text: `${z.side} AREA  ${z.lengths.join('+')}${z.touches > 1 ? ` ×${z.touches}` : ''}` }));
    const own = plan && !['1m', '5m'].includes(interval) ? [] : findZones(all.slice(-300)).filter((z) => !main.some((x) => x.low <= z.high && x.high >= z.low)).map((z) => ({ ...z, own: true, text: `${z.side} AREA  ${interval}${z.touches > 1 ? ` ×${z.touches}` : ''}` }));
    return [...main, ...own];
  }, [all, drawings, plan, interval]);
  const lines = useMemo(() => { const closes = all.map((q) => q[4]); return closes.length ? [average(closes, 21), average(closes, 9)] : []; }, [all]);
  const draw = useCallback(({ c, w, h, t, dt, still }: Frame) => {
    if (!m || !all.length) return;
    const plotW = w - AXIS, plotH = h - FOOT, body = plotH * 0.84, n = all.length, v = cam.current, key = m.id + interval, k = Math.min(1, dt * 7), length = n > 1 ? Math.min(all[1]![0] - all[0]![0], all[n - 1]![0] - all[n - 2]![0]) : 60_000;
    const now = all[n - 1]!, fresh = v.key !== key;
    if (fresh) Object.assign(v, { key, price: now[4], open: now[0], slide: 0 });
    const open = m.exact ? trades.filter((p) => !p.closedAt) : [];
    rest(v, open.length ? Math.min(HOME, -Math.min(270, plotW * 0.5) / v.step) : HOME);
    if (now[0] !== v.open) {
      const added = n - 1 - Math.max(0, indexAt(all, v.open));
      // The newest candle slides in. Someone who looks at older ones keeps them in place.
      if (Math.abs(v.shift - v.home) < 1) v.slide = Math.min(3, added); else v.shift += added;
      v.open = now[0];
    }
    if (v.speed) { v.shift += v.speed * dt; v.speed *= Math.exp(-dt * 4.2); if (Math.abs(v.speed) < 0.4) v.speed = 0; const was = v.shift; hold(v, n, plotW); if (was !== v.shift) v.speed = 0; }
    const S = v.step, right = n - v.shift, from = Math.max(0, Math.floor(right - plotW / S) - 1), to = Math.min(n - 1, Math.ceil(right) + 1), list = all.slice(from, to + 1);
    if (from < 80) void older();
    if (!list.length) return;
    let lo = Math.min(...list.map((x) => x[3])), hi = Math.max(...list.map((x) => x[2]));
    const span = hi - lo, home = v.shift < plotW / S / 2;
    // Makes room for the whole trade and the nearest areas, but not so much that the candles become flat.
    const show = (p: number | null | undefined, most: number) => { if (p != null && Math.max(hi, p) - Math.min(lo, p) <= span * most) { lo = Math.min(lo, p); hi = Math.max(hi, p); } };
    if (home) {
      for (const side of ['BUY', 'SELL']) { const z = zones.find((x) => x.side === side); if (z) { show(z.low, 1.9); show(z.high, 1.9); } }
      for (const p of open) { show(p.entryPrice, 5); show(p.stopLoss, 5); p.takeProfit.forEach((x) => show(x, 5)); }
    }
    const pad = Math.max((hi - lo) * 0.1, (hi * 0.0008 - hi + lo) / 2); lo -= pad; hi += pad;
    if (v.auto) { if (fresh || !(v.hi > v.lo)) { v.lo = lo; v.hi = hi; } else { v.lo = mix(v.lo, lo, k); v.hi = mix(v.hi, hi, k); } }
    v.slide = mix(v.slide, 0, Math.min(1, dt * 5)); v.price = mix(v.price, now[4], k);
    const y = (p: number) => 8 + (1 - (p - v.lo) / (v.hi - v.lo)) * (body - 8), x = (i: number) => plotW - (n - i - 0.5 - v.shift - v.slide) * S;
    const xTime = (time: number) => { const i = indexAt(all, time); return i < 0 ? null : x(i); };
    c.textBaseline = 'middle'; c.font = `500 11px ${MONO}`;

    const timer = closesIn(now[0], interval, Date.now());
    c.strokeStyle = '#14212a'; c.lineWidth = 1; c.fillStyle = DIM; c.textAlign = 'left';
    for (const p of priceLines(v.lo - (v.hi - v.lo) * 0.18, v.hi, Math.max(3, body / 62))) { const Y = Math.round(y(p)) + 0.5; if (Y > plotH - 4 || Y < 4) continue; c.beginPath(); c.moveTo(0, Y); c.lineTo(plotW, Y); c.stroke(); if (Y - y(v.price) < -18 || Y - y(v.price) > (timer ? 34 : 18)) c.fillText(priceText(p), plotW + 9, Y); }
    c.save(); c.beginPath(); c.rect(0, 0, plotW, h); c.clip();
    c.textAlign = 'center';
    const every = timeStep(length, S), zone = new Date(now[0]).getTimezoneOffset() * 60_000;
    list.forEach((q, i) => {
      const local = q[0] - zone;
      // Marks where a new step of local time begins, also when candles are missing, such as at a weekend.
      if (Math.floor(local / every) === Math.floor(((all[from + i - 1]?.[0] ?? q[0]) - zone) / every)) return;
      const X = Math.round(x(from + i)) + 0.5, d = new Date(q[0]), day = every >= 86_400_000 || local % 86_400_000 < length;
      c.beginPath(); c.moveTo(X, 0); c.lineTo(X, plotH); c.stroke(); c.fillText(day ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : clock(d), X, plotH + 13);
    });

    // How far a drawing has appeared, 0 to 1. Each one grows in once.
    const grown = (id: string) => { const k = `${key} ${id}`; if (still) return 1; if (!born.current.has(k)) born.current.set(k, t); return ease((t - born.current.get(k)!) / 0.9); };
    const clampY = (p: number) => Math.min(body, Math.max(8, y(p)));

    // Areas where the price turned before, and where waiting signals want to enter.
    const areas = [
      ...zones.map((z) => ({ id: `z${z.side}${z.from}`, low: z.low, high: z.high, from: Math.max(0, xTime(z.from) ?? 0), color: z.side === 'BUY' ? GREEN : ROSE, text: z.text, buy: z.side === 'BUY', dashed: false })),
      ...(m.exact && drawings ? signals.filter((s) => WAITS.includes(s.status) && s.entryType !== 'MARKET' && s.entryMin !== null).map((s) => ({ id: `s${s.id}`, low: s.entryMin!, high: s.entryMax ?? s.entryMin!, from: Math.max(0, xTime(Date.parse(s.signalledAt)) ?? 0), color: WARN, text: `SIGNAL: ${s.direction} HERE`, buy: s.direction === 'BUY', dashed: true })) : []),
    ].filter((z) => z.high > v.lo && z.low < v.hi && z.from < plotW);
    if (plan?.yesterday && drawings) for (const [name, p] of [['YESTERDAY HIGH', plan.yesterday.high], ['YESTERDAY LOW', plan.yesterday.low]] as const) if (p > v.lo && p < v.hi) { const Y = y(p); c.strokeStyle = DIM; c.globalAlpha = 0.6; c.setLineDash([2, 4]); c.beginPath(); c.moveTo(0, Y); c.lineTo(plotW, Y); c.stroke(); c.setLineDash([]); c.globalAlpha = 1; label(c, plotW - 118, Y, name, DIM); }
    for (const z of areas) {
      const g = grown(z.id), top = clampY(z.high), tall = Math.max(5, clampY(z.low) - top), wide = (plotW - z.from) * g;
      const paint = c.createLinearGradient(z.from, 0, plotW, 0); paint.addColorStop(0, `${z.color}12`); paint.addColorStop(1, `${z.color}40`);
      c.fillStyle = paint; c.fillRect(z.from, top, wide, tall);
      if (!still) { const at = z.from + ((t * 0.16) % 1.3) * (plotW - z.from), light = c.createLinearGradient(at - 70, 0, at, 0); light.addColorStop(0, `${z.color}00`); light.addColorStop(1, `${z.color}38`); c.save(); c.beginPath(); c.rect(z.from, top, wide, tall); c.clip(); c.fillStyle = light; c.fillRect(at - 70, top, 70, tall); c.restore(); }
      c.strokeStyle = z.color; c.globalAlpha = 0.75 * g; c.setLineDash(z.dashed ? [5, 4] : []); const edge = z.buy ? top : top + tall; c.beginPath(); c.moveTo(z.from, edge); c.lineTo(z.from + wide, edge); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
    }

    // Time spent in closed trades.
    for (const p of trades.filter((p) => p.closedAt)) {
      const from = xTime(Date.parse(p.openedAt)) ?? 0, to = p.closedAt ? xTime(Date.parse(p.closedAt)) : plotW;
      if (to !== null) { c.fillStyle = '#3ee6ff14'; c.fillRect(from, 0, to - from, plotH); }
    }
    // The long or short box: what can be won above the entry of a buy, what can be lost below it. Mirrored for a sell.
    const boxes = open.map((p) => {
      const g = grown(`t${p.id}`), sign = p.direction === 'BUY' ? 1 : -1, left = xTime(Date.parse(p.openedAt)) ?? x(0), end = x(n - 1) + (0.5 - v.home) * S;
      // The box belongs to its candles and moves with them. Its text stays readable while a part of the box is on screen.
      return { p, g, sign, left, text: Math.max(left, Math.min(4, end - 176)) + 6, wide: (end - left) * g, E: clampY(p.entryPrice), far: p.takeProfit.at(-1), safe: p.stopLoss !== null && (p.stopLoss - p.entryPrice) * sign >= 0 };
    });
    for (const { p, g, sign, left, wide, E, far, safe } of boxes) {
      const fill = (to: number, color: string) => { const Y = clampY(to), end = E + (Y - E) * g, paint = c.createLinearGradient(0, E, 0, Y); paint.addColorStop(0, `${color}26`); paint.addColorStop(1, `${color}5c`); c.fillStyle = paint; c.fillRect(left, Math.min(E, end), wide, Math.abs(end - E)); };
      if (far !== undefined) fill(far, GREEN);
      if (p.stopLoss !== null && !safe) fill(p.stopLoss, DOWN);
      // The part of the way the price has gone already.
      const P = clampY(v.price); c.globalAlpha = 0.2 + (still ? 0 : 0.08 * Math.sin(t * 3)); c.fillStyle = (v.price - p.entryPrice) * sign >= 0 ? GREEN : DOWN; c.fillRect(left, Math.min(E, P), wide, Math.abs(P - E)); c.globalAlpha = 1;
    }

    const most = Math.max(...list.map((q) => q[5])) || 1;
    const half = Math.max(0.6, S * 0.34);
    list.forEach(([, o, H, L, C, vol], j) => {
      const i = from + j, live = i === n - 1, close = live ? v.price : C, X = x(i), color = close >= o ? UP : DOWN;
      c.fillStyle = color; c.globalAlpha = 0.38; const vh = (vol / most) * plotH * 0.13; c.fillRect(X - half, plotH - vh, half * 2, vh); c.globalAlpha = 1;
      if (live) { c.shadowColor = color; c.shadowBlur = 12; }
      c.strokeStyle = color; c.lineWidth = 1.2; c.beginPath(); c.moveTo(X, y(live ? Math.max(o, H, close) : H)); c.lineTo(X, y(live ? Math.min(o, L, close) : L)); c.stroke();
      const top = y(Math.max(o, close)); c.fillRect(X - half, top, half * 2, Math.max(1.6, y(Math.min(o, close)) - top)); c.shadowBlur = 0;
    });
    lines.forEach((e, j) => { c.strokeStyle = j ? INK : WARN; c.globalAlpha = 0.85; c.lineWidth = 1.6; c.lineJoin = 'round'; c.beginPath(); for (let i = from; i <= to; i++) { if (i > from) c.lineTo(x(i), y(e[i]!)); else c.moveTo(x(i), y(e[i]!)); } c.stroke(); c.globalAlpha = 1; });

    // Labels of the areas, over the candles so they stay readable.
    for (const z of areas) { const g = grown(z.id); c.globalAlpha = g; label(c, boxes.some((x) => x.text < 120 && x.text > -170) ? Math.min(140, plotW - 110) : Math.max(6, Math.min(z.from + 6, plotW - 150)), Math.min(body - 8, Math.max(18, z.buy ? clampY(z.low) + 11 : clampY(z.high) - 11)), z.text, z.color); c.globalAlpha = 1; }

    for (const { p, g, sign, left, text: at, wide, E, far, safe } of boxes) {
      const rule = (price: number, text: string, color: string, dash: number[]) => {
        const out = price > v.hi || price < v.lo;
        // Someone who moves the prices away sees the line leave with them.
        if (out && !v.auto) return;
        const Y = clampY(price); c.strokeStyle = color; c.lineWidth = 1.5; c.setLineDash(dash); c.lineDashOffset = still ? 0 : -t * 14; c.beginPath(); c.moveTo(left, Y); c.lineTo(left + wide, Y); c.stroke(); c.setLineDash([]); c.lineDashOffset = 0;
        label(c, at, Y, `${text} ${priceText(price)}${out ? (price > v.hi ? ' ↑' : ' ↓') : ''}`, color);
      };
      c.globalAlpha = g;
      p.takeProfit.forEach((x, i) => rule(x, p.takeProfit.length > 1 ? `TARGET ${i + 1}` : 'TARGET', GREEN, [7, 5]));
      // At the entry itself the box's own label says it.
      const even = safe && Math.abs(clampY(p.stopLoss!) - E) < 18;
      if (p.stopLoss !== null && !even) rule(p.stopLoss, safe ? 'STOP, SAFE' : 'STOP', safe ? WARN : DOWN, [7, 5]);
      const result = figures[p.id]?.openPnl ?? p.openPnl, risk = p.stopLoss === null ? 0 : (p.entryPrice - p.stopLoss) * sign, ratio = risk > 0 && far !== undefined ? `  1:${(((far - p.entryPrice) * sign) / risk).toFixed(1)}` : '';
      if (v.auto || (p.entryPrice <= v.hi && p.entryPrice >= v.lo)) {
        c.strokeStyle = INK; c.lineWidth = 1.6; c.beginPath(); c.moveTo(left, E); c.lineTo(left + wide, E); c.stroke();
        tag(c, at, E, `${sign > 0 ? '▲ LONG' : '▼ SHORT'} ${p.volumeOpen}${ratio}${result === null ? '' : `  ${amount(result, currency, true)}`}${even ? '  SAFE' : ''}`, result !== null && result < 0 ? DOWN : GREEN, 'left');
      }
      c.globalAlpha = 1;
    }
    const marks: { time: number; text: string; color: string; up: boolean }[] = [
      ...signals.map((s) => ({ time: Date.parse(s.signalledAt), text: s.direction ?? '?', color: s.direction === 'SELL' ? DOWN : UP, up: s.direction === 'SELL' })),
      ...trades.filter((p) => p.closedAt).map((p) => ({ time: Date.parse(p.closedAt!), text: `${p.realizedPnl > 0 ? '+' : ''}${p.realizedPnl.toFixed(2)}`, color: WARN, up: true })),
    ];
    for (const s of marks) {
      const i = indexAt(all, s.time);
      if (i < from || i > to) continue;
      const X = x(i), Y = y(i === n - 1 ? v.price : all[i]![4]), end = Math.min(plotH - 14, Math.max(14, Y + (s.up ? -44 : 44)));
      c.strokeStyle = s.color; c.lineWidth = 1.5; c.beginPath(); c.moveTo(X, Y); c.lineTo(X, end); c.stroke();
      c.beginPath(); c.arc(X, Y, 3.4, 0, 7); c.fillStyle = '#fff'; c.fill(); tag(c, Math.max(28, Math.min(plotW - 28, X)), end, s.text, s.color);
    }
    const Y = y(v.price), color = now[4] >= now[1] ? UP : DOWN;
    c.setLineDash([5, 5]); c.strokeStyle = color; c.globalAlpha = 0.7; c.lineWidth = 1; c.beginPath(); c.moveTo(0, Y); c.lineTo(plotW, Y); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
    const beat = (t * 0.8) % 1; c.beginPath(); c.arc(x(n - 1), Y, 3 + beat * 12, 0, 7); c.strokeStyle = color; c.globalAlpha = 1 - beat; c.stroke(); c.globalAlpha = 1;
    // The cross hair, with the numbers of its candle.
    const at = cross.current;
    if (at) {
      const i = Math.max(from, Math.min(to, Math.round(n - 0.5 - v.shift - (plotW - at.x) / S))), q = all[i]!, X = x(i), Yc = Math.min(plotH, Math.max(0, at.y));
      c.strokeStyle = '#9fb6c4'; c.lineWidth = 1; c.setLineDash([4, 4]); c.beginPath(); c.moveTo(X, 0); c.lineTo(X, plotH); c.moveTo(0, Yc); c.lineTo(plotW, Yc); c.stroke(); c.setLineDash([]);
      const d = new Date(q[0]); tag(c, Math.max(62, Math.min(plotW - 62, X)), plotH + 12, `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${clock(d)}`, '#c9d8e1');
      const parts = [['O', q[1]], ['H', q[2]], ['L', q[3]], ['C', q[4]]].map(([a, p]) => `${a} ${priceText(p as number)}`), wide = plotW > 430;
      (wide ? [`${parts.join('  ')}  ${pct((q[4] / q[1] - 1) * 100)}`] : [parts.slice(0, 2).join('  '), parts.slice(2).join('  ')]).forEach((t2, j) => label(c, 8, 14 + j * 21, t2, q[4] >= q[1] ? UP : DOWN));
    }
    c.restore();
    const price = (p: number, Y2: number, paint: string, below: string | null = null) => { c.fillStyle = paint; c.beginPath(); c.roundRect(plotW + 3, Y2 - 12, AXIS - 5, below ? 40 : 24, 4); c.fill(); c.fillStyle = '#05090c'; c.textAlign = 'center'; c.font = `700 11.5px ${MONO}`; c.fillText(priceText(p), plotW + 3 + (AXIS - 5) / 2, Y2 + 0.5); if (below) { c.font = `600 11px ${MONO}`; c.fillText(below, plotW + 3 + (AXIS - 5) / 2, Y2 + 16.5); } };
    // The price stays readable at the edge when the chart is moved away from it.
    // Below it, the time until this candle closes.
    price(v.price, Math.min(plotH - (timer ? 29 : 13), Math.max(13, Y)), color, timer);
    if (at) { const Yc = Math.min(plotH, Math.max(0, at.y)); price(v.lo + (1 - (Yc - 8) / (body - 8)) * (v.hi - v.lo), Yc, '#c9d8e1'); }
  }, [m, all, older, interval, signals, trades, zones, lines, plan, drawings, figures, currency]);

  return (
    <section className={`panel flex min-w-0 flex-col overflow-hidden ${full ? 'full-chart' : ''}`} aria-label="Live candles">
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5">
        {m && <><span aria-hidden className="grid size-8 place-items-center rounded-full text-[10px] font-bold text-ground" style={{ background: COLOR[m.id] }}>{m.id}</span>
          <h2 className="text-lg font-bold">{m.name}</h2>
          <span className={`font-mono font-semibold ${change(m) >= 0 ? 'text-up' : 'text-down'}`}><Count value={last(m)} format={priceText} /></span>
          <span className={`font-mono text-xs ${change(m) >= 0 ? 'text-up' : 'text-down'}`}>{pct(change(m))}</span></>}
        <div className="ml-auto flex gap-2">
          <button className="icon-btn" aria-label="Zoom out" title="Zoom out" onClick={() => step(0.75)}><Minus aria-hidden className="size-5" /></button>
          <button className="icon-btn" aria-label="Zoom in" title="Zoom in" onClick={() => step(1.33)}><Plus aria-hidden className="size-5" /></button>
          <button className="icon-btn" aria-label={full ? 'Close full screen' : 'Full screen'} title={full ? 'Close full screen' : 'Full screen'} onClick={() => setFull(!full)}>{full ? <Shrink aria-hidden className="size-5" /> : <Expand aria-hidden className="size-5" />}</button>
        </div>
        <button className="btn min-h-9! px-3.5!" aria-pressed={drawings} onClick={() => setDrawings(!drawings)}><Shapes aria-hidden className={`size-4 ${drawings ? 'text-up' : 'text-dim'}`} />Areas {drawings ? 'on' : 'off'}</button>
        <div className="segments" role="group" aria-label="Live candle length">{MARKET_INTERVALS.map((i) => <button key={i} aria-pressed={i === interval} onClick={() => onInterval(i)}>{i}</button>)}</div>
      </div>
      {error && <p role="status" className="px-4 pt-3 text-warn">{error}{m && ' The candles below have stopped.'}</p>}
      <div ref={box} role="group" tabIndex={0} aria-label="Chart. Arrow keys move it, plus and minus zoom, Home goes back to now." className="relative min-h-[23rem] flex-1 cursor-crosshair touch-none select-none outline-offset-[-2px] lg:min-h-[30rem]">
        {m ? <Canvas draw={draw} label={`${m.name} candles, ${interval}. Price ${priceText(last(m))}.`} className="absolute inset-0 size-full" /> : !error && <p className="empty">Loading prices…</p>}
        {m && away && <button className="btn btn-primary absolute right-24 bottom-10 min-h-9! px-3.5!" onClick={() => { goHome(cam.current); setAway(false); }}><SkipForward aria-hidden className="size-4" />Now</button>}
      </div>
      <p className="border-t border-line px-4 py-2 text-xs text-dim">Swipe to move, pinch to zoom, double tap to go back, hold for exact prices. {source === 'EXNESS' ? 'Live from your Exness demo account.' : m?.shift !== undefined ? 'Estimated Exness prices: a public price, corrected by the difference you measured. Older candles can be off by a few dollars.' : `Public Binance prices until your Exness prices are connected. ${m && !m.exact ? 'PAXG is a token backed by gold, so its prices and areas differ a little from Exness gold.' : 'Exness prices can differ slightly.'}`}</p>
    </section>
  );
}

function tag(c: CanvasRenderingContext2D, x: number, y: number, text: string, color: string, align: 'center' | 'left' = 'center') {
  c.font = `700 11px ${MONO}`; const w = c.measureText(text).width + 14, from = align === 'left' ? x : x - w / 2;
  c.fillStyle = color; c.beginPath(); c.roundRect(from, y - 11, w, 22, 6); c.fill(); c.fillStyle = '#05090c'; c.textAlign = 'left'; c.fillText(text, from + 7, y + 0.5);
}

/** Quieter than a tag: coloured text on dark glass. */
function label(c: CanvasRenderingContext2D, x: number, y: number, text: string, color: string) {
  c.font = `600 10.5px ${MONO}`; const w = c.measureText(text).width + 12, from = x;
  c.fillStyle = '#060c10d9'; c.beginPath(); c.roundRect(from, y - 9, w, 18, 5); c.fill(); c.strokeStyle = `${color}80`; c.lineWidth = 1; c.stroke(); c.fillStyle = color; c.textAlign = 'left'; c.fillText(text, from + 6, y + 0.5);
}
const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
