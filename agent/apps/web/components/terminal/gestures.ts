import { useEffect, useRef, type RefObject } from 'react';
import { goHome, hold, isAway, pan, stretch, zoom, type Camera } from './view';

/** Widths of the price scale and height of the time scale. */
export const AXIS = 82, FOOT = 24;
export interface Cross { x: number; y: number }

/**
 * Moves the chart like other trading charts: swipe or drag in any direction, pinch or turn the wheel to zoom, drag the
 * price scale to stretch it, double tap to go back, hold a finger still for the cross hair, arrow keys and plus and minus.
 */
export function useGestures(box: RefObject<HTMLDivElement | null>, cam: RefObject<Camera>, count: RefObject<number>, cross: RefObject<Cross | null>, onAway: (away: boolean) => void) {
  const told = useRef(onAway);
  useEffect(() => { told.current = onAway; });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const down = new Map<number, Cross>();
    let mode: 'none' | 'wait' | 'along' | 'free' | 'price' | 'time' | 'cross' | 'pinch' = 'none', start: Cross = { x: 0, y: 0 }, apart = 0, middle = 0, moved: { x: number; at: number }[] = [], tapped = 0, tapAt: Cross = { x: 0, y: 0 }, holding: ReturnType<typeof setTimeout> | undefined;
    const size = () => ({ w: el.clientWidth - AXIS, h: (el.clientHeight - FOOT) * 0.84 });
    const at = (e: { clientX: number; clientY: number }): Cross => { const b = el.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    const done = () => { hold(cam.current, count.current, size().w); told.current(isAway(cam.current)); };
    const two = () => { const [a, b] = [...down.values()] as [Cross, Cross]; return { apart: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)), middle: (a.x + b.x) / 2 }; };

    const press = (e: PointerEvent) => {
      if ((e.pointerType === 'mouse' && e.button !== 0) || (e.target as Element).closest('button')) return;
      const p = at(e), { w } = size();
      el.setPointerCapture(e.pointerId);
      down.set(e.pointerId, p);
      cam.current.speed = 0;
      clearTimeout(holding);
      if (down.size === 2) { mode = 'pinch'; ({ apart, middle } = two()); cross.current = null; return; }
      if (down.size > 2) return;
      start = p; moved = [{ x: p.x, at: e.timeStamp }];
      mode = p.x > w ? 'price' : p.y > el.clientHeight - FOOT ? 'time' : 'wait';
      if (mode === 'wait' && e.pointerType !== 'mouse') holding = setTimeout(() => { mode = 'cross'; cross.current = p; }, 380);
    };
    const move = (e: PointerEvent) => {
      const p = at(e), before = down.get(e.pointerId), { w, h } = size(), v = cam.current;
      if (!before) { if (e.pointerType === 'mouse') cross.current = p.x < w && p.y < el.clientHeight - FOOT ? p : null; return; }
      if (mode === 'wait') {
        const [dx, dy] = [Math.abs(p.x - start.x), Math.abs(p.y - start.y)];
        if (Math.hypot(dx, dy) < 6) return;
        clearTimeout(holding);
        // A swipe that is mostly sideways keeps the prices fitted. Up or down moves them freely.
        mode = dy > dx * 0.7 ? 'free' : 'along';
        if (e.pointerType !== 'mouse') cross.current = null;
      }
      down.set(e.pointerId, p);
      const [dx, dy] = [p.x - before.x, p.y - before.y];
      if (mode === 'pinch' && down.size >= 2) { const n = two(); pan(v, n.middle - middle, 0, h); zoom(v, n.apart / apart, n.middle, w); ({ apart, middle } = n); }
      else if (mode === 'along') pan(v, dx, v.auto ? 0 : dy, h);
      else if (mode === 'free') pan(v, dx, dy, h);
      else if (mode === 'price') { if (dy) stretch(v, Math.exp(dy / 130)); }
      else if (mode === 'time') zoom(v, Math.exp(-dx / 160), w, w);
      else if (mode === 'cross') cross.current = { x: Math.min(w, p.x), y: p.y };
      if (e.pointerType === 'mouse' && cross.current) cross.current = p.x < w ? p : null;
      moved = [...moved.filter((m) => e.timeStamp - m.at < 90), { x: p.x, at: e.timeStamp }];
      done();
    };
    const release = (e: PointerEvent) => {
      if (!down.delete(e.pointerId)) return;
      clearTimeout(holding);
      if (down.size) { mode = down.size === 1 ? 'along' : mode; moved = []; return; }
      if (mode === 'wait' && e.type === 'pointerup') {
        if (e.pointerType !== 'mouse') cross.current = null;
        const p = at(e);
        if (e.timeStamp - tapped < 320 && Math.hypot(p.x - tapAt.x, p.y - tapAt.y) < 30) { goHome(cam.current); tapped = 0; } else { tapped = e.timeStamp; tapAt = p; }
      }
      if (mode === 'price' && e.timeStamp - tapped < 320) { cam.current.auto = true; tapped = 0; } else if (mode === 'price') tapped = e.timeStamp;
      const first = moved[0], final = moved.at(-1);
      if ((mode === 'along' || mode === 'free') && first && final && final.at > first.at && e.timeStamp - final.at < 60 && !matchMedia('(prefers-reduced-motion: reduce)').matches) cam.current.speed = ((final.x - first.x) / (final.at - first.at)) * 1000 / cam.current.step;
      mode = 'none';
      done();
    };
    const leave = (e: PointerEvent) => { if (e.pointerType === 'mouse' && !down.size) cross.current = null; };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : 1, { w, h } = size(), v = cam.current;
      v.speed = 0;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) pan(v, -(e.deltaX || e.deltaY) * unit, 0, h);
      else zoom(v, Math.exp(-Math.max(-120, Math.min(120, e.deltaY * unit)) * (e.ctrlKey ? 0.008 : 0.0016)), Math.min(w, at(e).x), w);
      done();
    };
    const key = (e: KeyboardEvent) => {
      const { w, h } = size(), v = cam.current, act: Record<string, () => void> = {
        ArrowLeft: () => pan(v, 60, 0, h), ArrowRight: () => pan(v, -60, 0, h), ArrowUp: () => pan(v, 0, 30, h), ArrowDown: () => pan(v, 0, -30, h),
        '+': () => zoom(v, 1.25, w, w), '=': () => zoom(v, 1.25, w, w), '-': () => zoom(v, 0.8, w, w), Home: () => goHome(v),
      };
      if (!act[e.key] || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault(); act[e.key]!(); done();
    };
    el.addEventListener('pointerdown', press); el.addEventListener('pointermove', move); el.addEventListener('pointerup', release); el.addEventListener('pointercancel', release); el.addEventListener('pointerleave', leave);
    el.addEventListener('wheel', wheel, { passive: false }); el.addEventListener('keydown', key);
    return () => {
      clearTimeout(holding);
      el.removeEventListener('pointerdown', press); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', release); el.removeEventListener('pointercancel', release); el.removeEventListener('pointerleave', leave);
      el.removeEventListener('wheel', wheel); el.removeEventListener('keydown', key);
    };
  }, [box, cam, count, cross]);
}
