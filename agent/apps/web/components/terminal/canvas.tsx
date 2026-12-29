'use client';
import { useEffect, useRef } from 'react';

export const INK = '#eaf6fb', DIM = '#8fa3b0', UP = '#3ee6ff', DOWN = '#ff5a68', WARN = '#ffb03b', LINE = '#1b2a33';
export const SANS = '"Space Grotesk Variable", sans-serif', MONO = '"JetBrains Mono Variable", monospace';
export const ease = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;

export interface Frame { c: CanvasRenderingContext2D; w: number; h: number; /** Seconds since the drawing started. */ t: number; /** Seconds since the last frame. */ dt: number; still: boolean }

/** Draws with every frame of the screen, up to 60 a second, while visible. A slow device draws every second one instead. With reduced motion, twice a second and without movement. */
export function Canvas({ draw, label, className, onPick }: { draw: (f: Frame) => void; label: string; className?: string; onPick?: (x: number, y: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const latest = useRef(draw);
  useEffect(() => { latest.current = draw; });
  useEffect(() => {
    const el = ref.current!, c = el.getContext('2d')!;
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    let w = 0, h = 0, seen = true, before = 0, raf = 0, cost = 0;
    const start = performance.now();
    const size = new ResizeObserver(([e]) => {
      const dpr = Math.min(2, devicePixelRatio || 1);
      ({ width: w, height: h } = e!.contentRect);
      el.width = Math.round(w * dpr); el.height = Math.round(h * dpr);
      before = 0;
    });
    const view = new IntersectionObserver(([e]) => { seen = e!.isIntersecting; });
    size.observe(el); view.observe(el);
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!seen || !w || !h || now - before < (calm.matches ? 500 : cost > 7 ? 30 : 14)) return;
      const dt = before ? Math.min(0.25, (now - before) / 1000) : 0;
      before = now;
      c.setTransform(el.width / w, 0, 0, el.height / h, 0, 0);
      c.clearRect(0, 0, w, h);
      const begun = performance.now();
      latest.current({ c, w, h, t: calm.matches ? 0 : (now - start) / 1000, dt: calm.matches ? 9 : dt, still: calm.matches });
      cost = mix(cost, performance.now() - begun, 0.1);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); size.disconnect(); view.disconnect(); };
  }, []);
  return <canvas ref={ref} role="img" aria-label={label} className={className} onClick={onPick && ((e) => { const b = e.currentTarget.getBoundingClientRect(); onPick(e.clientX - b.left, e.clientY - b.top); })} />;
}

/** A number that counts to its new value. Assistive technology only gets the final value. */
export function Count({ value, format = (n) => Math.round(n).toLocaleString() }: { value: number; format?: (n: number) => string }) {
  const el = useRef<HTMLSpanElement>(null);
  const shown = useRef(value), fmt = useRef(format);
  useEffect(() => { fmt.current = format; });
  useEffect(() => {
    const from = shown.current, start = performance.now();
    let raf = 0;
    const set = (n: number) => { shown.current = n; if (el.current) el.current.textContent = fmt.current(n); };
    if (from === value || matchMedia('(prefers-reduced-motion: reduce)').matches) { set(value); return; }
    const step = (now: number) => { const k = ease((now - start) / 700); set(k >= 1 ? value : mix(from, value, k)); if (k < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <><span ref={el} aria-hidden>{format(value)}</span><span className="sr-only">{format(value)}</span></>;
}
