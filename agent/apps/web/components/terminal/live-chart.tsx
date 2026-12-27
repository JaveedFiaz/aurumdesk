'use client';
import { findZones, MARKET_INTERVALS, type Market, type MarketInterval, type Position, type Signal } from '@agent/shared';
import { Shapes } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useAgent } from '../session';
import { amount } from '../ui';
import { change, COLOR, last, pct, priceText } from './data';
import { Canvas, Count, DIM, ease, DOWN, INK, MONO, mix, UP, WARN, type Frame } from './canvas';

const GREEN = '#3df0a0', ROSE = '#ff7ac6', AXIS = 82, FOOT = 24, STEP = 9.5;
const average = (values: number[], n: number) => { let e = values[0]!; return values.map((v) => (e += (v - e) * (2 / (n + 1)))); };

const WAITS = ['PENDING', 'NEEDS_APPROVAL', 'APPROVED'];

/**
 * Moving candles. Drawn on them: a long or short box for each open trade, the areas where the price turned before,
 * the entry areas of waiting signals, and marks for signals and closed trades.
 */
export function LiveChart({ market: m, interval, onInterval, source, signals, trades, error }: {
  market: Market | null; interval: MarketInterval; onInterval: (i: MarketInterval) => void; source: 'EXNESS' | 'BINANCE' | null; signals: Signal[]; trades: Position[]; error: string;
}) {
  const view = useRef({ key: '', lo: 0, hi: 0, price: 0, open: 0, slide: 0 }), born = useRef(new Map<string, number>());
  const [drawings, setDrawings] = useState(true);
  const { figures, overview } = useAgent(), currency = overview!.account.currency;
  const zones = useMemo(() => (m && drawings ? findZones(m.candles) : []), [m, drawings]);
  const draw = useCallback(({ c, w, h, t, dt, still }: Frame) => {
    if (!m) return;
    const plotW = w - AXIS, plotH = h - FOOT, count = Math.min(m.candles.length, Math.floor(plotW / STEP)), all = m.candles, list = all.slice(-count);
    const now = list.at(-1)!, v = view.current, key = m.id + interval, k = Math.min(1, dt * 5);
    let lo = Math.min(...list.map((x) => x[3])), hi = Math.max(...list.map((x) => x[2]));
    const open = m.exact ? trades.filter((p) => !p.closedAt) : [], span = hi - lo;
    // Makes room for the whole trade, but not so much that the candles become flat.
    const show = (p: number | null | undefined) => { if (p != null && Math.max(hi, p) - Math.min(lo, p) <= span * 5) { lo = Math.min(lo, p); hi = Math.max(hi, p); } };
    for (const p of open) { show(p.entryPrice); show(p.stopLoss); p.takeProfit.forEach(show); }
    const pad = Math.max((hi - lo) * 0.1, (hi * 0.0008 - hi + lo) / 2); lo -= pad; hi += pad;
    if (v.key !== key) Object.assign(v, { key, lo, hi, price: now[4], open: now[0], slide: 0 });
    if (now[0] !== v.open) { v.slide = Math.min(3, (now[0] - v.open) / (list[1]![0] - list[0]![0])); v.open = now[0]; }
    v.slide = mix(v.slide, 0, k); v.lo = mix(v.lo, lo, k); v.hi = mix(v.hi, hi, k); v.price = mix(v.price, now[4], k);
    const body = plotH * 0.84;
    const y = (p: number) => 8 + (1 - (p - v.lo) / (v.hi - v.lo)) * (body - 8), x = (i: number) => plotW - (list.length - i - 0.5 - v.slide) * STEP;
    const xTime = (time: number) => { const i = list.findLastIndex((q) => q[0] <= time); return i < 0 ? null : x(i); };
    c.textBaseline = 'middle'; c.font = `500 11px ${MONO}`;

    c.strokeStyle = '#14212a'; c.lineWidth = 1; c.fillStyle = DIM; c.textAlign = 'left';
    for (let i = 0; i < 6; i++) { const p = v.lo + ((v.hi - v.lo) * (i + 0.5)) / 6, Y = Math.round(y(p)) + 0.5; c.beginPath(); c.moveTo(0, Y); c.lineTo(plotW, Y); c.stroke(); if (Math.abs(y(v.price) - Y) > 18) c.fillText(priceText(p), plotW + 9, Y); }
    c.save(); c.beginPath(); c.rect(0, 0, plotW, h); c.clip();
    c.textAlign = 'center';
    const gap = Math.max(1, Math.round(110 / STEP));
    list.forEach((q, i) => { if ((q[0] / (list[1]![0] - list[0]![0])) % gap) return; const X = Math.round(x(i)) + 0.5; c.beginPath(); c.moveTo(X, 0); c.lineTo(X, plotH); c.stroke(); c.fillText(new Date(q[0]).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }), X, plotH + 13); });

    // How far a drawing has appeared, 0 to 1. Each one grows in once.
    const grown = (id: string) => { const k = `${key} ${id}`; if (still) return 1; if (!born.current.has(k)) born.current.set(k, t); return ease((t - born.current.get(k)!) / 0.9); };
    const clampY = (p: number) => Math.min(body, Math.max(8, y(p)));

    // Areas where the price turned before, and where waiting signals want to enter.
    const areas = [
      ...zones.map((z) => ({ id: `z${z.side}${z.from}`, low: z.low, high: z.high, from: xTime(z.from) ?? 0, color: z.side === 'BUY' ? GREEN : ROSE, text: `${z.side === 'BUY' ? 'BUY' : 'SELL'} AREA${z.touches > 1 ? ` ×${z.touches}` : ''}`, buy: z.side === 'BUY', dashed: false })),
      ...(m.exact && drawings ? signals.filter((s) => WAITS.includes(s.status) && s.entryType !== 'MARKET' && s.entryMin !== null).map((s) => ({ id: `s${s.id}`, low: s.entryMin!, high: s.entryMax ?? s.entryMin!, from: xTime(Date.parse(s.signalledAt)) ?? 0, color: WARN, text: `SIGNAL: ${s.direction} HERE`, buy: s.direction === 'BUY', dashed: true })) : []),
    ].filter((z) => z.high > v.lo && z.low < v.hi);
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
      const g = grown(`t${p.id}`), sign = p.direction === 'BUY' ? 1 : -1, start = xTime(Date.parse(p.openedAt)) ?? 0, left = Math.max(4, Math.min(start, plotW - Math.min(260, plotW * 0.55)));
      return { p, g, sign, left, wide: (plotW - left) * g, E: clampY(p.entryPrice), far: p.takeProfit.at(-1), safe: p.stopLoss !== null && (p.stopLoss - p.entryPrice) * sign >= 0 };
    });
    for (const { p, g, sign, left, wide, E, far, safe } of boxes) {
      const fill = (to: number, color: string) => { const Y = clampY(to), end = E + (Y - E) * g, paint = c.createLinearGradient(0, E, 0, Y); paint.addColorStop(0, `${color}26`); paint.addColorStop(1, `${color}5c`); c.fillStyle = paint; c.fillRect(left, Math.min(E, end), wide, Math.abs(end - E)); };
      if (far !== undefined) fill(far, GREEN);
      if (p.stopLoss !== null && !safe) fill(p.stopLoss, DOWN);
      // The part of the way the price has gone already.
      const P = clampY(v.price); c.globalAlpha = 0.2 + (still ? 0 : 0.08 * Math.sin(t * 3)); c.fillStyle = (v.price - p.entryPrice) * sign >= 0 ? GREEN : DOWN; c.fillRect(left, Math.min(E, P), wide, Math.abs(P - E)); c.globalAlpha = 1;
    }

    const most = Math.max(...list.map((q) => q[5])) || 1;
    list.forEach(([, o, H, L, C, vol], i) => {
      const live = i === list.length - 1, close = live ? v.price : C, X = x(i), color = close >= o ? UP : DOWN;
      c.fillStyle = color; c.globalAlpha = 0.38; const vh = (vol / most) * plotH * 0.13; c.fillRect(X - 3.2, plotH - vh, 6.4, vh); c.globalAlpha = 1;
      if (live) { c.shadowColor = color; c.shadowBlur = 12; }
      c.strokeStyle = color; c.lineWidth = 1.2; c.beginPath(); c.moveTo(X, y(live ? Math.max(o, H, close) : H)); c.lineTo(X, y(live ? Math.min(o, L, close) : L)); c.stroke();
      const top = y(Math.max(o, close)); c.fillRect(X - 3.2, top, 6.4, Math.max(1.6, y(Math.min(o, close)) - top)); c.shadowBlur = 0;
    });
    const closes = all.map((q) => q[4]);
    for (const [n, color] of [[21, WARN], [9, INK]] as const) {
      const e = average(closes, n).slice(-count); c.strokeStyle = color; c.globalAlpha = 0.85; c.lineWidth = 1.6; c.lineJoin = 'round'; c.beginPath(); e.forEach((p, i) => (i ? c.lineTo(x(i), y(p)) : c.moveTo(x(i), y(p)))); c.stroke(); c.globalAlpha = 1;
    }

    // Labels of the areas, over the candles so they stay readable.
    for (const z of areas) { const g = grown(z.id); c.globalAlpha = g; label(c, boxes.some((x) => x.left < 120) ? Math.min(140, plotW - 110) : Math.max(6, Math.min(z.from + 6, plotW - 150)), Math.min(body - 8, Math.max(18, z.buy ? clampY(z.low) + 11 : clampY(z.high) - 11)), z.text, z.color); c.globalAlpha = 1; }

    for (const { p, g, sign, left, wide, E, far, safe } of boxes) {
      const rule = (price: number, text: string, color: string, dash: number[]) => {
        const out = price > v.hi || price < v.lo, Y = clampY(price); c.strokeStyle = color; c.lineWidth = 1.5; c.setLineDash(dash); c.lineDashOffset = still ? 0 : -t * 14; c.beginPath(); c.moveTo(left, Y); c.lineTo(left + wide, Y); c.stroke(); c.setLineDash([]); c.lineDashOffset = 0;
        label(c, left + 6, Y, `${text} ${priceText(price)}${out ? (price > v.hi ? ' ↑' : ' ↓') : ''}`, color);
      };
      c.globalAlpha = g;
      p.takeProfit.forEach((x, i) => rule(x, p.takeProfit.length > 1 ? `TARGET ${i + 1}` : 'TARGET', GREEN, [7, 5]));
      // At the entry itself the box's own label says it.
      const even = safe && Math.abs(clampY(p.stopLoss!) - E) < 18;
      if (p.stopLoss !== null && !even) rule(p.stopLoss, safe ? 'STOP, SAFE' : 'STOP', safe ? WARN : DOWN, [7, 5]);
      const result = figures[p.id]?.openPnl ?? p.openPnl, risk = p.stopLoss === null ? 0 : (p.entryPrice - p.stopLoss) * sign, ratio = risk > 0 && far !== undefined ? `  1:${(((far - p.entryPrice) * sign) / risk).toFixed(1)}` : '';
      c.strokeStyle = INK; c.lineWidth = 1.6; c.beginPath(); c.moveTo(left, E); c.lineTo(left + wide, E); c.stroke();
      tag(c, left + 6, E, `${sign > 0 ? '▲ LONG' : '▼ SHORT'} ${p.volumeOpen}${ratio}${result === null ? '' : `  ${amount(result, currency, true)}`}${even ? '  SAFE' : ''}`, result !== null && result < 0 ? DOWN : GREEN, 'left');
      c.globalAlpha = 1;
    }
    const marks: { time: number; text: string; color: string; up: boolean }[] = [
      ...signals.map((s) => ({ time: Date.parse(s.signalledAt), text: s.direction ?? '?', color: s.direction === 'SELL' ? DOWN : UP, up: s.direction === 'SELL' })),
      ...trades.filter((p) => p.closedAt).map((p) => ({ time: Date.parse(p.closedAt!), text: `${p.realizedPnl > 0 ? '+' : ''}${p.realizedPnl.toFixed(2)}`, color: WARN, up: true })),
    ];
    for (const s of marks) {
      const i = list.findLastIndex((q) => q[0] <= s.time);
      if (i < 0) continue;
      const X = x(i), Y = y(i === list.length - 1 ? v.price : list[i]![4]), to = Math.min(plotH - 14, Math.max(14, Y + (s.up ? -44 : 44)));
      c.strokeStyle = s.color; c.lineWidth = 1.5; c.beginPath(); c.moveTo(X, Y); c.lineTo(X, to); c.stroke();
      c.beginPath(); c.arc(X, Y, 3.4, 0, 7); c.fillStyle = '#fff'; c.fill(); tag(c, Math.max(28, Math.min(plotW - 28, X)), to, s.text, s.color);
    }
    const Y = y(v.price), color = now[4] >= now[1] ? UP : DOWN;
    c.setLineDash([5, 5]); c.strokeStyle = color; c.globalAlpha = 0.7; c.lineWidth = 1; c.beginPath(); c.moveTo(0, Y); c.lineTo(plotW, Y); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
    const beat = (t * 0.8) % 1; c.beginPath(); c.arc(x(list.length - 1), Y, 3 + beat * 12, 0, 7); c.strokeStyle = color; c.globalAlpha = 1 - beat; c.stroke(); c.globalAlpha = 1;
    c.restore();
    c.fillStyle = color; c.beginPath(); c.roundRect(plotW + 3, Y - 12, AXIS - 5, 24, 4); c.fill(); c.fillStyle = '#05090c'; c.textAlign = 'center'; c.font = `700 11.5px ${MONO}`; c.fillText(priceText(v.price), plotW + 3 + (AXIS - 5) / 2, Y + 0.5);
  }, [m, interval, signals, trades, zones, drawings, figures, currency]);

  return (
    <section className="panel flex min-w-0 flex-col overflow-hidden" aria-label="Live candles">
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5">
        {m && <><span aria-hidden className="grid size-8 place-items-center rounded-full text-[10px] font-bold text-ground" style={{ background: COLOR[m.id] }}>{m.id}</span>
          <h2 className="text-lg font-bold">{m.name}</h2>
          <span className={`font-mono font-semibold ${change(m) >= 0 ? 'text-up' : 'text-down'}`}><Count value={last(m)} format={priceText} /></span>
          <span className={`font-mono text-xs ${change(m) >= 0 ? 'text-up' : 'text-down'}`}>{pct(change(m))}</span></>}
        <button className="btn ml-auto min-h-9! px-3.5!" aria-pressed={drawings} onClick={() => setDrawings(!drawings)}><Shapes aria-hidden className={`size-4 ${drawings ? 'text-up' : 'text-dim'}`} />Areas {drawings ? 'on' : 'off'}</button>
        <div className="segments" role="group" aria-label="Live candle length">{MARKET_INTERVALS.map((i) => <button key={i} aria-pressed={i === interval} onClick={() => onInterval(i)}>{i}</button>)}</div>
      </div>
      {error && <p role="status" className="px-4 pt-3 text-warn">{error}{m && ' The candles below have stopped.'}</p>}
      <div className="relative min-h-[21rem] flex-1 lg:min-h-[27rem]">
        {m ? <Canvas draw={draw} label={`${m.name} candles, ${interval}. Price ${priceText(last(m))}.`} className="absolute inset-0 size-full" /> : !error && <p className="empty">Loading prices…</p>}
      </div>
      <p className="border-t border-line px-4 py-2 text-xs text-dim">{source === 'EXNESS' ? 'Live from your Exness demo account. Open trades are drawn as a long or short box. ' : 'Public Binance prices until your Exness prices are connected, updated every 2 seconds. '}{source === 'EXNESS' ? '' : m && !m.exact ? 'PAXG is a token backed by gold, so it differs a little from OANDA and Exness gold.' : 'Exness prices can differ slightly.'}{drawings && ' Buy and sell areas show where the price turned before. They are only drawn, the agent does not trade them.'}</p>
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
