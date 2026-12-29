'use client';
import type { Market, Signal } from '@agent/shared';
import { useCallback, useRef } from 'react';
import { answers, change, CHECKS, COLOR, MOOD, moodOf, pct, type Answer } from './data';
import { Canvas, DIM, DOWN, ease, INK, LINE, MONO, SANS, UP, WARN, type Frame } from './canvas';

const TAU = Math.PI * 2, SHOWN = 26;
const TONE: Record<Answer, string> = { yes: UP, ask: WARN, no: DOWN };
const alpha = (hex: string, a: number) => hex + Math.round(a * 255).toString(16).padStart(2, '0');

/** Markets on the outside, the agent's checks inside, and its verdict on one signal in the middle. */
export function Wheel({ markets, signal, onMarket }: { markets: Market[] | null; signal: Signal | null; onMarket: (id: string) => void }) {
  const icons = useRef<Path2D[] | null>(null);
  const shown = useRef({ id: '', at: 0 });
  const nodes = useRef<{ id: string; x: number; y: number }[]>([]);
  const votes = signal && answers(signal);

  const draw = useCallback(({ c, w, h, t, still }: Frame) => {
    icons.current ??= CHECKS.map((k) => new Path2D(k.icon));
    const id = signal ? `${signal.id}${signal.version}${signal.status}` : '';
    if (shown.current.id !== id) shown.current = { id, at: t };
    const age = still ? 99 : t - shown.current.at;
    const mood = signal && MOOD[moodOf(signal)], color = mood?.color ?? UP;
    const S = Math.min(w, h), R = S / 2, X = w / 2, Y = h / 2, turn = (t * TAU) / 110 - TAU / 4;
    const at = (a: number, r: number): [number, number] => [X + Math.cos(a) * r, Y + Math.sin(a) * r];
    const ring = (r: number, from: number, to: number, stroke: string, width: number, back = false) => { c.beginPath(); c.arc(X, Y, r, from, to, back); c.strokeStyle = stroke; c.lineWidth = width; c.stroke(); };
    const slice = (r1: number, r2: number, a1: number, a2: number, fill: string | CanvasGradient) => { c.beginPath(); c.arc(X, Y, r2, a1, a2); c.arc(X, Y, r1, a2, a1, true); c.closePath(); c.fillStyle = fill; c.fill(); };
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineCap = 'butt';

    // Soft light behind the centre.
    const glow = c.createRadialGradient(X, Y, R * 0.1, X, Y, R * 0.72);
    glow.addColorStop(0, alpha(color, 0.2)); glow.addColorStop(1, alpha(color, 0));
    c.fillStyle = glow; c.fillRect(0, 0, w, h);

    // Ticks and sweeping arcs.
    c.beginPath();
    for (let i = 0; i < 120; i++) { const a = turn + (i / 120) * TAU, [x1, y1] = at(a, R * (i % 10 ? 0.7 : 0.685)), [x2, y2] = at(a, R * 0.715); c.moveTo(x1, y1); c.lineTo(x2, y2); }
    c.strokeStyle = '#31454f'; c.lineWidth = 1; c.stroke();
    c.shadowColor = UP; c.shadowBlur = 12;
    for (let i = 0; i < 3; i++) { const a = -t * 0.22 + (i * TAU) / 3; ring(R * 0.735, a, a + 0.55 + 0.25 * Math.sin(t * 0.7 + i * 2), UP, 2); }
    c.shadowBlur = 0;

    // Markets: real candles bent around the wheel.
    const n = markets?.length || 8, wide = TAU / n;
    const active = signal && markets ? markets.findIndex((m) => m.instrument === signal.instrument) : -1;
    nodes.current = [];
    for (let i = 0; i < n; i++) {
      const mid = turn + i * wide, from = mid - wide * 0.46, to = mid + wide * 0.46, on = i === active;
      slice(R * 0.495, R * 0.675, from, to, on ? alpha(color, 0.2) : '#0d171d');
      const m = markets?.[i];
      if (!m) continue;
      const list = m.candles.slice(-SHOWN), lo = Math.min(...list.map((k) => k[3])), top = Math.max(...list.map((k) => k[2]));
      // A market that barely moves is drawn as nearly flat, not blown up to full height.
      const span = Math.max(top - lo, top * 0.0008), base = (lo + top - span) / 2;
      const radius = (p: number) => R * (0.515 + 0.14 * ((p - base) / span));
      const thick = Math.max(1.5, (R * 0.585 * wide * 0.86) / SHOWN - 1.4);
      list.forEach(([, o, H, L, C], k) => {
        const a = from + ((k + 0.7) / (SHOWN + 0.4)) * (to - from);
        c.strokeStyle = C >= o ? UP : DOWN;
        c.globalAlpha = on ? 1 : 0.8;
        c.beginPath(); c.moveTo(...at(a, radius(L))); c.lineTo(...at(a, radius(H))); c.lineWidth = 0.8; c.stroke();
        const a1 = radius(Math.min(o, C)), b1 = Math.max(a1 + 1.5, radius(Math.max(o, C)));
        c.beginPath(); c.moveTo(...at(a, a1)); c.lineTo(...at(a, b1)); c.lineWidth = thick; c.stroke();
      });
      c.globalAlpha = 1;
      const [x, y] = at(mid, R * 0.77), r = R * (on ? 0.066 : 0.056), move = change(m);
      nodes.current.push({ id: m.id, x, y });
      if (on) { c.shadowColor = color; c.shadowBlur = 18; c.beginPath(); c.arc(x, y, r + 4, 0, TAU); c.strokeStyle = color; c.lineWidth = 2; c.stroke(); }
      c.beginPath(); c.arc(x, y, r, 0, TAU); c.fillStyle = COLOR[m.id] ?? INK; c.fill(); c.shadowBlur = 0;
      c.fillStyle = '#05090c'; c.font = `700 ${R * 0.036}px ${SANS}`; c.fillText(m.id, x, y + 0.5);
      const [lx, ly] = at(mid, R * 0.92);
      c.font = `600 ${Math.max(10, R * 0.036)}px ${MONO}`; c.fillStyle = move >= 0 ? UP : DOWN; const half = c.measureText(pct(move)).width / 2 + 2; c.fillText(pct(move), Math.min(w - half, Math.max(half, lx + Math.cos(mid) * R * 0.05)), ly);
    }

    // The checks, answered one after another.
    const per = TAU / CHECKS.length;
    const important = votes ? Math.max(0, votes.includes('no') ? votes.indexOf('no') : votes.includes('ask') ? votes.indexOf('ask') : 2) : -1;
    const mids = CHECKS.map((_, i) => turn + i * per);
    CHECKS.forEach((k, i) => {
      const lit = votes ? ease((age - 0.25 - i * 0.07) / 0.35) : 0, tone = votes ? TONE[votes[i]!] : UP, mid = mids[i]!;
      const strong = i === important;
      slice(R * 0.245, R * 0.455, mid - per * 0.48, mid + per * 0.48, '#0c161c');
      if (lit) slice(R * 0.245, R * 0.455, mid - per * 0.48, mid + per * 0.48, alpha(tone, lit * (strong ? 0.55 : votes![i] === 'yes' ? 0.13 : 0.3)));
      ring(R * 0.455, mid - per * 0.48, mid + per * 0.48, lit ? alpha(tone, 0.35 + 0.65 * lit) : LINE, 1.5);
      const [x, y] = at(mid, R * 0.365), z = (R * 0.066) / 24;
      c.save(); c.translate(x - 12 * z, y - 15 * z); c.scale(z, z); c.strokeStyle = lit ? (strong ? '#fff' : tone) : DIM; c.lineWidth = 2; c.lineJoin = 'round'; c.lineCap = 'round'; c.stroke(icons.current![i]!); c.restore();
      c.font = `500 ${Math.max(8.5, R * 0.029)}px ${MONO}`; c.fillStyle = strong && lit ? '#fff' : '#b6c6cf'; c.fillText(k.name, x, y + Math.max(8, R * 0.05));
    });

    // The beam: market, around the ring, into the check that decided.
    if (active >= 0) {
      const a = turn + active * wide, b = mids[important]!, r = R * 0.475;
      let span = (b - a) % TAU;
      if (span > Math.PI) span -= TAU; else if (span < -Math.PI) span += TAU;
      const go = ease(age / 0.9);
      c.shadowColor = color; c.shadowBlur = 14; c.strokeStyle = color; c.lineWidth = 2.5; c.lineCap = 'round';
      c.beginPath(); c.moveTo(...at(a, R * 0.73)); c.lineTo(...at(a, r)); c.stroke();
      ring(r, a, a + span * go, color, 2.5, span < 0);
      if (go >= 1) { c.beginPath(); c.moveTo(...at(b, r)); c.lineTo(...at(b, R * 0.43)); c.stroke(); }
      if (!still) for (let i = 0; i < 3; i++) { const p = (t * 0.45 + i / 3) % 1; if (p <= go) { c.beginPath(); c.arc(...at(a + span * p, r), 3.2, 0, TAU); c.fillStyle = '#fff'; c.fill(); } }
      c.shadowBlur = 0;
    } else if (!signal && !still) {
      const a = t * 0.9, sweep = c.createConicGradient(a - 0.9, X, Y);
      sweep.addColorStop(0, alpha(UP, 0)); sweep.addColorStop(0.9 / TAU, alpha(UP, 0.3)); sweep.addColorStop(0.9 / TAU + 0.001, alpha(UP, 0)); sweep.addColorStop(1, alpha(UP, 0));
      slice(R * 0.245, R * 0.675, 0, TAU, sweep);
    }

    // Verdict.
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.4);
    c.beginPath(); c.arc(X, Y, R * 0.21, 0, TAU); c.fillStyle = '#05090c'; c.fill();
    c.shadowColor = color; c.shadowBlur = 16 + 10 * pulse; ring(R * 0.21, 0, TAU, color, 3.5); c.shadowBlur = 0;
    ring(R * 0.183, t * 0.9, t * 0.9 + 1.3, alpha(color, 0.7), 2); ring(R * 0.183, t * 0.9 + Math.PI, t * 0.9 + Math.PI + 0.8, alpha(INK, 0.5), 2);
    const word = mood?.text ?? 'READY', big = word.length > 7 ? 0.05 : 0.072;
    c.font = `600 ${R * 0.04}px ${MONO}`; c.fillStyle = INK; c.fillText(signal ? signal.instrument ?? 'unknown' : 'agent', X, Y - R * 0.075);
    c.font = `700 ${R * big}px ${SANS}`; c.fillStyle = color; c.fillText(word, X, Y + R * 0.002);
    c.font = `500 ${R * 0.034}px ${MONO}`; c.fillStyle = DIM;
    c.fillText(signal ? `${votes!.filter((v) => v === 'yes').length} of 12` : 'no signal yet', X, Y + R * 0.075);
  }, [markets, signal, votes]);

  const label = signal ? `Agent wheel. ${signal.instrument ?? 'Unknown instrument'}: ${MOOD[moodOf(signal)].text.toLowerCase()}, ${votes!.filter((v) => v === 'yes').length} of 12 checks passed.` : 'Agent wheel. No signal yet.';
  return <Canvas draw={draw} label={label} className="mx-auto block aspect-square w-full max-w-[42rem]" onPick={(x, y) => { const hit = nodes.current.find((k) => Math.hypot(k.x - x, k.y - y) < 26); if (hit) onMarket(hit.id); }} />;
}
