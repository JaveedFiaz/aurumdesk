/** Finds the coloured long and short boxes, the price scale and the price labels in a chart. No text is read here. */
/** `data`: red, green and blue of each pixel, row by row. */
export interface Image { data: ArrayLike<number>; width: number; height: number }
export interface Rect { left: number; top: number; width: number; height: number }
export interface Box { direction: 'BUY' | 'SELL'; left: number; right: number; target: number; entry: number; stop: number; /** Lines drawn across the profit side. */ lines: number[] }
export interface Scale { priceAt: (y: number) => number; perPixel: number; ticks: number }
export type Tone = 'TARGET' | 'STOP' | 'OTHER';
export interface Band { top: number; height: number; left: number; right: number; tone: Tone }

type Rgb = readonly [number, number, number];
const pixel = (i: Image, x: number, y: number): Rgb => {
  const o = 3 * (y * i.width + x);
  return [i.data[o]!, i.data[o + 1]!, i.data[o + 2]!];
};
const median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]!;

/** The chart without the bars, headers and buttons a phone or screenshot puts around it. */
export function chartArea(img: Image): Rect {
  const rows = mainRange(img.height, img.width, (y, x) => pixel(img, x, y), 0.12);
  // Columns inside a long or short box have its colour, so wider gaps are normal here.
  const columns = mainRange(img.width, rows.size, (x, y) => pixel(img, x, rows.start + y), 0.6);
  return { left: columns.start, width: columns.size, top: rows.start, height: rows.size };
}

/** The longest stretch of lines that share a background colour and have something drawn on them. */
function mainRange(lines: number, across: number, at: (line: number, i: number) => Rgb, maxGap: number): { start: number; size: number } {
  const step = Math.max(1, across >> 7);
  const groups: { colour: Rgb; first: number; last: number; drawn: number }[] = [];
  const gap = lines * maxGap;
  for (let l = 0; l < lines; l++) {
    const samples: Rgb[] = [];
    for (let i = 0; i < across; i += step) samples.push(at(l, i));
    const colour = [0, 1, 2].map((c) => median(samples.map((s) => s[c]!))) as unknown as Rgb;
    const far = (a: Rgb, b: Rgb, d: number) => a.some((v, c) => Math.abs(v - b[c]!) > d);
    const drawn = samples.some((s) => far(s, colour, 25)) ? 1 : 0;
    const g = groups.find((x) => !far(x.colour, colour, 10) && l - x.last <= gap);
    if (g) { g.last = l; g.drawn += drawn; } else groups.push({ colour, first: l, last: l, drawn });
  }
  const best = groups.reduce((a, b) => (b.drawn > a.drawn ? b : a));
  return { start: best.first, size: best.last - best.first + 1 };
}

type Side = 'PROFIT' | 'LOSS';
/** A see-through green or red layer shifts every colour under it the same way, on light and on dark charts. */
function tint(p: Rgb, under: Rgb): Side | null {
  const [r, g, b] = [p[0] - under[0], p[1] - under[1], p[2] - under[2]];
  if (g - r > 14 && b - r > 8) return 'PROFIT';
  if (r - g > 14 && r - b > 6) return 'LOSS';
  return null;
}
const GREY: Rgb = [0, 0, 0];
const seeThrough = (p: Rgb) => Math.max(...p) - Math.min(...p) < 90;

interface Region { side: Side; left: number; right: number; top: number; bottom: number }

/** Long and short position drawings: a green and a red rectangle of the same width that touch. */
export function findBoxes(img: Image, area: Rect): Box[] {
  const regions = joinSplit(findRegions(img, area), area);
  const boxes: Box[] = [];
  for (const p of regions.filter((r) => r.side === 'PROFIT')) {
    for (const l of regions.filter((r) => r.side === 'LOSS')) {
      const close = Math.max(6, area.width * 0.008);
      const width = (r: Region) => r.right - r.left;
      // A label on top of the box can hide one of its sides.
      const sameWidth = Math.abs(p.left - l.left) <= close || Math.abs(p.right - l.right) <= close;
      if (!sameWidth || Math.min(width(p), width(l)) < 0.7 * Math.max(width(p), width(l))) continue;
      const reach = Math.max(10, area.height * 0.03);
      const long = Math.abs(l.top - p.bottom) <= reach;
      const short = Math.abs(p.top - l.bottom) <= reach;
      if (long === short) continue;
      const profit = grow(img, area, grow(img, area, p, 'UP'), 'DOWN');
      const loss = grow(img, area, grow(img, area, l, 'UP'), 'DOWN');
      if (Math.abs(long ? loss.top - profit.bottom : profit.top - loss.bottom) > thinGap(area)) continue;
      const box: Box = {
        direction: long ? 'BUY' : 'SELL', left: Math.min(p.left, l.left), right: Math.max(p.right, l.right),
        target: long ? profit.top : profit.bottom + 1, stop: long ? loss.bottom + 1 : loss.top,
        entry: long ? (profit.bottom + loss.top + 1) / 2 : (profit.top + loss.bottom + 1) / 2,
        lines: linesIn(img, p),
      };
      // Pieces of one box can be found more than once.
      const twin = boxes.find((b) => b.direction === box.direction && Math.abs(b.entry - box.entry) <= reach && Math.abs(b.left - box.left) <= close);
      if (!twin) boxes.push(box);
    }
  }
  for (const p of regions) if (p.side === 'PROFIT') boxes.push(...[besideProfit(img, area, p)].filter((b) => b !== null));
  // One box can be found twice, and a scrap beside a label can look like a small box at the same entry. Only the largest is real.
  const size = (b: Box) => (b.right - b.left) * Math.abs(b.target - b.stop), same = Math.max(10, area.height * 0.03);
  const over = (o: Box, b: Box) => Math.abs(o.entry - b.entry) <= same && b.left >= o.left - 8 && b.right <= o.right + 8;
  return boxes.filter((b, i) => !boxes.some((o, j) => o !== b && over(o, b) && (size(o) > size(b) * 1.1 || (size(o) * 1.1 >= size(b) && j < i))));
}

const thinGap = (area: Rect) => Math.max(8, area.height * 0.012);

/**
 * Looks for the stop side along the whole width of a profit side. A label can cut a thin stop side
 * into pieces, and text along the entry can hide some rows, but most of each row still has its colour.
 */
function besideProfit(img: Image, area: Rect, part: Region): Box | null {
  const p = { ...part }, width = p.right - p.left, end = Math.max(4, Math.round(width * 0.08)), bottom = area.top + area.height;
  const share = (y: number, side: Side, from: number, to: number) => {
    let n = 0, hit = 0;
    for (let x = Math.max(area.left, from); x < Math.min(to, area.left + area.width); x += 2, n++) { const c = pixel(img, x, y); if (seeThrough(c) && tint(c, GREY) === side) hit++; }
    return n ? hit / n : 0;
  };
  // Lines and text across the profit side can cut it too.
  for (let y = p.top - 1, missed = 0; y >= area.top && missed <= thinGap(area); y--) if (share(y, 'PROFIT', p.left, p.right + 1) >= 0.3) { p.top = y; missed = 0; } else missed++;
  for (let y = p.bottom + 1, missed = 0; y < bottom && missed <= thinGap(area); y++) if (share(y, 'PROFIT', p.left, p.right + 1) >= 0.3) { p.bottom = y; missed = 0; } else missed++;
  const follow = (from: number, step: number, side: Side, wait: number) => {
    let first = -1, last = -1;
    for (let y = from, missed = 0; y >= area.top && y < bottom && missed <= (first < 0 ? wait : 3); y += step) {
      if (share(y, side, p.left, p.right + 1) >= 0.4) { if (first < 0) first = y; last = y; missed = 0; } else missed++;
    }
    return first < 0 ? null : { first, last };
  };
  const found = ([-1, 1] as const).flatMap((step) => {
    const start = step < 0 ? p.top : p.bottom, loss = follow(start + step, step, 'LOSS', thinGap(area));
    if (!loss || Math.abs(loss.last - loss.first) < 4) return [];
    if (Math.abs(loss.first - start) > thinGap(area)) return [];
    // It begins and ends where the profit side does. A red zone behind the box goes on, and a scrap ends early.
    const rows = Array.from({ length: Math.abs(loss.last - loss.first) + 1 }, (_, i) => loss.first + i * step);
    const often = (from: number, to: number) => rows.filter((y) => share(y, 'LOSS', from, to) >= 0.5).length / rows.length;
    if (often(p.left, p.left + end) < 0.6 || often(p.right - end, p.right) < 0.6 || often(p.left - end - 3, p.left - 3) > 0.3 || often(p.right + 4, p.right + end + 4) > 0.3) return [];
    const short = step < 0;
    return [{ direction: short ? 'SELL' : 'BUY', left: p.left, right: p.right, target: short ? p.bottom + 1 : p.top, stop: short ? loss.last : loss.last + 1, entry: (start + loss.first + 1) / 2, lines: linesIn(img, p) } satisfies Box];
  });
  return found.length === 1 ? found[0]! : null;
}

/** A line drawn across the profit side cuts it in two. Two green parts of one width with a thin gap are one box. */
function joinSplit(regions: Region[], area: Rect): Region[] {
  const thin = thinGap(area);
  const near = Math.max(6, area.width * 0.008);
  // The widest parts first, so that a scrap beside a label never takes the place of the box.
  const parts = [...regions].sort((a, b) => (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top));
  const out: Region[] = [];
  for (const r of parts) {
    const joined = r.side === 'PROFIT' && out.find((o) => o.side === r.side && Math.max(r.top - o.bottom, o.top - r.bottom) <= thin
      && Math.abs(o.left - r.left) <= near && Math.abs(o.right - r.right) <= near);
    if (joined) Object.assign(joined, { top: Math.min(joined.top, r.top), bottom: Math.max(joined.bottom, r.bottom) });
    else if (!out.some((o) => o.side === r.side && r.top >= o.top - thin && r.bottom <= o.bottom + thin && r.left >= o.left - near && r.right <= o.right + near)) out.push({ ...r });
  }
  // What is left of the line itself is not a stop.
  return out.filter((r) => r.side === 'PROFIT' || !out.some((p) => p.side === 'PROFIT' && r.top > p.top && r.bottom < p.bottom && Math.abs(p.left - r.left) <= near));
}

function findRegions(img: Image, area: Rect): Region[] {
  const shortest = Math.max(16, area.width * 0.03);
  const slack = Math.max(4, area.width * 0.005);
  interface Open extends Region { lefts: number[]; rights: number[]; rows: number }
  const open: Open[] = [];
  const done: Open[] = [];
  for (let y = area.top; y < area.top + area.height; y++) {
    for (let i = open.length - 1; i >= 0; i--) if (y - open[i]!.bottom > slack * 2) done.push(...open.splice(i, 1));
    const runs: { side: Side; left: number; right: number }[] = [];
    let run: (typeof runs)[number] | null = null;
    for (let x = area.left; x < area.left + area.width; x++) {
      const p = pixel(img, x, y);
      const side = seeThrough(p) ? tint(p, GREY) : null;
      if (run && side === run.side && x - run.right <= 4) run.right = x;
      else if (side) { if (run && run.right - run.left >= shortest) runs.push(run); run = { side, left: x, right: x }; }
    }
    if (run && run.right - run.left >= shortest) runs.push(run);
    for (const r of runs) {
      // A label or candle on top of the box hides part of a row, so one matching side is enough.
      const match = open.find((o) => {
        const [l, rt] = [median([...o.lefts]), median([...o.rights])];
        return o.side === r.side && (Math.abs(l - r.left) <= slack || Math.abs(rt - r.right) <= slack) && r.left >= l - slack && r.right <= rt + slack;
      });
      if (match) {
        match.bottom = y; match.rows++;
        if (match.lefts.length < 400) { match.lefts.push(r.left); match.rights.push(r.right); }
      } else open.push({ ...r, top: y, bottom: y, lefts: [r.left], rights: [r.right], rows: 1 });
    }
  }
  return [...done, ...open].filter((o) => o.rows >= 4)
    .map((o) => ({ side: o.side, top: o.top, bottom: o.bottom, left: median(o.lefts), right: median(o.rights) }));
}

/** Follows a box across other drawings, such as a coloured zone, by comparing it with what is just beside it. */
function grow(img: Image, area: Rect, r: Region, way: 'UP' | 'DOWN'): Region {
  const step = way === 'UP' ? -1 : 1;
  const inside = [0.15, 0.3, 0.5, 0.7, 0.85].map((f) => Math.round(r.left + (r.right - r.left) * f));
  const outside = [r.left - 8, r.right + 8].filter((x) => x >= area.left && x < area.left + area.width);
  let edge = way === 'UP' ? r.top : r.bottom;
  if (!outside.length) return r;
  for (let y = edge + step, missed = 0; missed < 6 && y >= area.top && y < area.top + area.height; y += step) {
    const votes = inside.filter((x) => outside.some((o) => tint(pixel(img, x, y), pixel(img, o, y)) === r.side)).length;
    if (votes >= 3) { edge = y; missed = 0; } else missed++;
  }
  return { ...r, ...(way === 'UP' ? { top: edge } : { bottom: edge }) };
}

function linesIn(img: Image, r: Region): number[] {
  const out: number[] = [];
  let last = -Infinity;
  const xs = [0.15, 0.3, 0.5, 0.7, 0.85].map((f) => Math.round(r.left + (r.right - r.left) * f));
  for (let y = r.top + 6; y < r.bottom - 6; y++) {
    const drawn = xs.filter((x) => { const p = pixel(img, x, y); return !(seeThrough(p) && tint(p, GREY) === 'PROFIT'); }).length;
    if (drawn < 4) continue;
    if (y - last > 3) out.push(y);
    last = y;
  }
  return out;
}

/** The straight line through the prices on the scale. Wrongly read prices do not fit it and are ignored. */
export function fitScale(ticks: { y: number; price: number }[], height: number): Scale | null {
  const tolerance = Math.max(2, height * 0.0025);
  let best: typeof ticks = [];
  for (const a of ticks) {
    for (const b of ticks) {
      if (b.y - a.y < height * 0.02 || b.price >= a.price) continue;
      const slope = (b.price - a.price) / (b.y - a.y);
      const fits = ticks.filter((t) => Math.abs(t.y - (a.y + (t.price - a.price) / slope)) <= tolerance);
      if (fits.length > best.length) best = fits;
    }
  }
  if (best.length < 4) return null;
  const mean = (f: (t: { y: number; price: number }) => number) => best.reduce((s, t) => s + f(t), 0) / best.length;
  const [my, mp] = [mean((t) => t.y), mean((t) => t.price)];
  const slope = mean((t) => (t.y - my) * (t.price - mp)) / mean((t) => (t.y - my) ** 2);
  return { priceAt: (y) => mp + slope * (y - my), perPixel: -slope, ticks: best.length };
}

/** The filled price labels on the scale. */
export function findBands(img: Image, strip: Rect): Band[] {
  const out: Band[] = [];
  let open: Band | null = null;
  const close = () => { if (open && open.height >= 8) out.push({ top: open.top, height: open.height, left: open.left, right: open.right, tone: open.tone }); open = null; };
  for (let y = strip.top; y < strip.top + strip.height; y++) {
    const tones: Partial<Record<Tone, number[]>> = {};
    for (let x = strip.left; x < strip.left + strip.width; x++) {
      const t = labelTone(pixel(img, x, y));
      if (t) (tones[t] ??= []).push(x);
    }
    const [tone, xs] = (Object.entries(tones) as [Tone, number[]][]).sort((a, b) => b[1].length - a[1].length)[0] ?? [];
    const filled = xs && xs.length > strip.width * 0.3;
    if (!filled || (open && open.tone !== tone)) close();
    if (!filled) continue;
    if (open) { open.height++; open.left = Math.min(open.left, xs[0]!); open.right = Math.max(open.right, xs.at(-1)!); } else open = { top: y, height: 1, left: xs[0]!, right: xs.at(-1)!, tone: tone! };
  }
  close();
  return out;
}

function labelTone([r, g, b]: Rgb): Tone | null {
  if (g - r > 70 && g > b) return 'TARGET';
  if (r - g > 90 && r - b > 70) return 'STOP';
  if (Math.max(r, g, b) < 165 && Math.max(r, g, b) > 70 && Math.max(r, g, b) - Math.min(r, g, b) < 40) return 'OTHER';
  if (b - r > 90) return 'OTHER';
  return null;
}
