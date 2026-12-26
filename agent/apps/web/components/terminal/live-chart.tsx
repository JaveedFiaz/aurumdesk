'use client';
import { MARKET_INTERVALS, type Market, type MarketInterval, type Position, type Signal } from '@agent/shared';
import { useCallback, useRef } from 'react';
import { change, COLOR, last, pct, priceText } from './data';
import { Canvas, Count, DIM, DOWN, INK, MONO, mix, UP, WARN, type Frame } from './canvas';

const AXIS = 82, FOOT = 24, STEP = 9.5;
const average = (values: number[], n: number) => { let e = values[0]!; return values.map((v) => (e += (v - e) * (2 / (n + 1)))); };

/** Moving candles with the agent's signals and recorded trades drawn on them. */
export function LiveChart({ market: m, interval, onInterval, source, signals, trades, error }: {
  market: Market | null; interval: MarketInterval; onInterval: (i: MarketInterval) => void; source: 'EXNESS' | 'BINANCE' | null; signals: Signal[]; trades: Position[]; error: string;
}) {
  const view = useRef({ key: '', lo: 0, hi: 0, price: 0, open: 0, slide: 0 });
  const draw = useCallback(({ c, w, h, t, dt }: Frame) => {
    if (!m) return;
    const plotW = w - AXIS, plotH = h - FOOT, count = Math.min(m.candles.length, Math.floor(plotW / STEP)), all = m.candles, list = all.slice(-count);
    const now = list.at(-1)!, v = view.current, key = m.id + interval, k = Math.min(1, dt * 5);
    let lo = Math.min(...list.map((x) => x[3])), hi = Math.max(...list.map((x) => x[2]));
    // An open trade's stop and target are shown when they are close enough to keep the candles readable.
    const lines = m.exact ? trades.filter((p) => !p.closedAt).flatMap((p) => [{ y: p.entryPrice, text: `${p.direction} ${p.volumeOpen}`, color: INK }, ...(p.stopLoss === null ? [] : [{ y: p.stopLoss, text: 'STOP', color: DOWN }]), ...p.takeProfit.map((y) => ({ y, text: 'TARGET', color: UP }))])
      .filter((l) => l.y > lo - (hi - lo) && l.y < hi + (hi - lo)) : [];
    lo = Math.min(lo, ...lines.map((l) => l.y)); hi = Math.max(hi, ...lines.map((l) => l.y));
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

    // Time spent in recorded trades.
    for (const p of trades) {
      const from = xTime(Date.parse(p.openedAt)) ?? 0, to = p.closedAt ? xTime(Date.parse(p.closedAt)) : plotW;
      if (to !== null) { c.fillStyle = '#3ee6ff14'; c.fillRect(from, 0, to - from, plotH); }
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
    for (const l of lines) { const Y = y(l.y); c.setLineDash([7, 5]); c.strokeStyle = l.color; c.beginPath(); c.moveTo(0, Y); c.lineTo(plotW, Y); c.stroke(); c.setLineDash([]); tag(c, 44, Y, l.text, l.color); }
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
  }, [m, interval, signals, trades]);

  return (
    <section className="panel flex min-w-0 flex-col overflow-hidden" aria-label="Live candles">
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5">
        {m && <><span aria-hidden className="grid size-8 place-items-center rounded-full text-[10px] font-bold text-ground" style={{ background: COLOR[m.id] }}>{m.id}</span>
          <h2 className="text-lg font-bold">{m.name}</h2>
          <span className={`font-mono font-semibold ${change(m) >= 0 ? 'text-up' : 'text-down'}`}><Count value={last(m)} format={priceText} /></span>
          <span className={`font-mono text-xs ${change(m) >= 0 ? 'text-up' : 'text-down'}`}>{pct(change(m))}</span></>}
        <div className="segments ml-auto" role="group" aria-label="Live candle length">{MARKET_INTERVALS.map((i) => <button key={i} aria-pressed={i === interval} onClick={() => onInterval(i)}>{i}</button>)}</div>
      </div>
      {error && <p role="status" className="px-4 pt-3 text-warn">{error}{m && ' The candles below have stopped.'}</p>}
      <div className="relative min-h-[21rem] flex-1 lg:min-h-[27rem]">
        {m ? <Canvas draw={draw} label={`${m.name} candles, ${interval}. Price ${priceText(last(m))}.`} className="absolute inset-0 size-full" /> : !error && <p className="empty">Loading prices…</p>}
      </div>
      <p className="border-t border-line px-4 py-2 text-xs text-dim">{source === 'EXNESS' ? 'Live from your Exness demo account. Open paper trades are drawn on the candles.' : 'Public Binance prices until your Exness prices are connected, updated every 2 seconds. '}{source === 'EXNESS' ? '' : m && !m.exact ? 'PAXG is a token backed by gold, so it differs a little from OANDA and Exness gold.' : 'Exness prices can differ slightly.'}</p>
    </section>
  );
}

function tag(c: CanvasRenderingContext2D, x: number, y: number, text: string, color: string) {
  c.font = `700 11px ${MONO}`; const w = c.measureText(text).width + 14;
  c.fillStyle = color; c.beginPath(); c.roundRect(x - w / 2, y - 11, w, 22, 4); c.fill(); c.fillStyle = '#05090c'; c.textAlign = 'center'; c.fillText(text, x, y + 0.5);
}
