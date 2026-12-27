import type { ChartPlan, ChartReading } from './signals.js';
import { chartArea, findBands, findBoxes, fitScale, type Box, type Image, type Rect, type Scale, type Tone } from './chart-geometry.js';

export interface TextLine { text: string; confidence: number; left: number; top: number; right: number; bottom: number }
export interface Grey { data: Uint8Array; width: number; height: number }
/** What reading a chart needs from the place where it runs: the server, or the owner's browser. `P` is a picture the text reader accepts. */
export interface ChartTools<P> {
  /** The picture, enlarged or reduced to `width` when given. */
  decode(width?: number): Image | Promise<Image>;
  /** Enlarges black letters on white and adds a white margin. `stretch` uses the full range from black to white. */
  prepare(grey: Grey, o: { width?: number; height?: number; margin: number; stretch: boolean }): P | Promise<P>;
  read(picture: P, what: 'SCATTERED' | 'ONE_LINE', allowed?: string): Promise<TextLine[]>;
}
export type RawReading = Omit<ChartReading, 'instrument' | 'timeframe'>;

/** Chart text is too small to read below this width, so smaller pictures are enlarged first. */
const GOOD_WIDTH = 1100;

async function open<P>(tools: ChartTools<P>): Promise<{ img: Image; area: Rect }> {
  let img = await tools.decode(), area = chartArea(img);
  const factor = Math.min(3, GOOD_WIDTH / area.width);
  if (factor > 1.05) {
    img = await tools.decode(Math.round(img.width * factor));
    area = chartArea(img);
  }
  return { img, area };
}

/** Only the words on the chart, which takes less time than its prices. */
export async function readChartText<P>(tools: ChartTools<P>): Promise<string[]> {
  const { img, area } = await open(tools);
  return (await readText(img, area, tools)).map((l) => l.text);
}

/**
 * Reads a chart with drawn long and short positions. Each price is found twice: by
 * measuring the box against the price scale, and by reading the printed label. A label
 * counts only when it stands where the scale says that price is.
 */
export async function readChartPrices<P>(tools: ChartTools<P>): Promise<RawReading> {
  const { img, area } = await open(tools);
  const text = (await readText(img, area, tools)).map((l) => l.text), base = { price: null, text, plans: [] };
  const boxes = findBoxes(img, area);
  if (!boxes.length) return { ...base, problem: 'No long or short box was found on it.' };
  const { scale, strip, seen } = await readScale(img, area, tools);
  if (!scale) return { ...base, problem: 'The price scale could not be read.' };

  const { labels, price } = await readLabels(img, strip, scale, seen, tools);
  return { text, price, plans: boxes.map((b) => planOf(b, scale, labels, area)), problem: null };
}

/** The colours of a part of the picture. */
function crop(img: Image, r: Rect): Uint8Array {
  const out = new Uint8Array(3 * r.width * r.height);
  for (let y = 0, o = 0; y < r.height; y++) for (let i = 3 * ((r.top + y) * img.width + r.left), end = i + 3 * r.width; i < end; i++) out[o++] = img.data[i]!;
  return out;
}

/** Letters in any colour as dark on light. `darkest` keeps coloured text that has the same brightness as its background. */
function forReading<P>(img: Image, r: Rect, zoom: number, darkest: boolean, tools: ChartTools<P>): P | Promise<P> {
  const data = crop(img, r), grey = new Uint8Array(r.width * r.height);
  let sum = 0;
  for (let i = 0; i < grey.length; i++) {
    const a = data[3 * i]!, b = data[3 * i + 1]!, c = data[3 * i + 2]!;
    grey[i] = darkest ? Math.min(a, b, c) : Math.round(0.3 * a + 0.59 * b + 0.11 * c);
    sum += grey[i]!;
  }
  if (sum / grey.length < 110) for (let i = 0; i < grey.length; i++) grey[i] = 255 - grey[i]!;
  return tools.prepare({ data: grey, width: r.width, height: r.height }, { width: Math.round(r.width * zoom), margin: 16, stretch: true });
}

const priceIn = (text: string): number | null => {
  const m = /^\D{0,2}(\d[\d, ]*(?:\.\d+)?)\D{0,2}$/.exec(text.trim());
  const n = m ? Number(m[1]!.replace(/[, ]/g, '')) : NaN;
  return n > 0 ? n : null;
};

async function readScale<P>(img: Image, area: Rect, tools: ChartTools<P>): Promise<{ scale: Scale | null; strip: Rect; seen: number[] }> {
  const zoom = 4;
  let best: { scale: Scale | null; strip: Rect; seen: number[] } | null = null;
  // The scale is as wide as its longest price, which differs between instruments.
  for (const share of [0.07, 0.1, 0.14]) {
    const width = Math.round(area.width * share);
    const strip = { ...area, left: area.left + area.width - width, width };
    const lines = await tools.read(await forReading(img, strip, zoom, false, tools), 'SCATTERED', '0123456789.,');
    const ticks = lines.flatMap((l) => { const price = priceIn(l.text); return price ? [{ price, y: strip.top + ((l.top + l.bottom) / 2 - 16) / zoom }] : []; });
    const scale = fitScale(ticks, area.height);
    if (!best || (scale?.ticks ?? 0) > (best.scale?.ticks ?? 0)) best = { scale, strip, seen: ticks.map((t) => t.price) };
    if ((scale?.ticks ?? 0) >= 8) break;
  }
  return best!;
}

interface Label { price: number; tone: Tone }

async function readLabels<P>(img: Image, strip: Rect, scale: Scale, seen: number[], tools: ChartTools<P>): Promise<{ labels: Label[]; price: number | null }> {
  const bands = findBands(img, strip);
  const usual = bands.map((b) => b.height).sort((a, b) => a - b)[bands.length >> 1] ?? 0;
  const labels: Label[] = [];
  let price: number | null = null;
  for (const b of bands) {
    const height = Math.min(b.height, usual + 2);
    const cropped = { left: b.left + 2, top: b.top + 1, width: b.right - b.left - 4, height: height - 2 };
    if (cropped.width < 20 || cropped.height < 8) continue;
    // Labels that are close together are pushed apart a little, but never far from their price.
    const expected = scale.priceAt(b.top + height / 2);
    const value = await readLabel(img, cropped, tools, seen, (v) => Math.abs(v - expected) <= usual * 2.2 * scale.perPixel);
    if (value === null) continue;
    // The label of the current price also shows the time left in the candle, which makes it taller.
    if (b.height > usual * 1.5) price = value;
    else labels.push({ price: value, tone: b.tone });
  }
  return { labels, price };
}

/** Small print is easily misread, so a label is read at several sizes and needs two equal answers that fit its place. */
async function readLabel<P>(img: Image, r: Rect, tools: ChartTools<P>, seen: number[], fits: (value: number) => boolean): Promise<number | null> {
  const data = crop(img, r);
  const n = r.width * r.height;
  const dark = Array.from({ length: n }, (_, i) => Math.min(data[3 * i]!, data[3 * i + 1]!, data[3 * i + 2]!));
  const sorted = [...dark].sort((a, b) => a - b);
  // White letters on a filled label become black letters on pure white.
  const [paper, ink] = [sorted[Math.floor(n * 0.4)]!, sorted[Math.floor(n * 0.98)]!];
  if (ink - paper < 40) return null;
  const grey = Uint8Array.from(dark.map((v) => 255 - Math.min(255, Math.max(0, ((v - paper) / (ink - paper)) * 255))));
  const votes = new Map(seen.filter(fits).map((v) => [v, 1]));
  for (const height of [44, 60, 36, 88, 52, 70]) {
    const picture = await tools.prepare({ data: grey, width: r.width, height: r.height }, { height, margin: 20, stretch: false });
    const value = priceIn((await tools.read(picture, 'ONE_LINE', '0123456789.,'))[0]?.text ?? '');
    if (value === null || !fits(value)) continue;
    votes.set(value, (votes.get(value) ?? 0) + 1);
    if (votes.get(value) === 2) return value;
  }
  return null;
}

function planOf(b: Box, scale: Scale, labels: Label[], area: Rect): ChartPlan {
  const measured: ChartPlan['measured'] = [];
  const near = Math.max(4, area.height * 0.004) * scale.perPixel;
  const round = (v: number) => Number(v.toFixed(Math.max(0, -Math.floor(Math.log10(scale.perPixel)))));
  const at = (name: 'entry' | 'stop' | 'target', y: number, tone: Tone) => {
    const estimate = scale.priceAt(y);
    const distance = (l: Label) => Math.abs(l.price - estimate) + (l.tone === tone ? 0 : near / 2);
    const label = labels.filter((l) => distance(l) <= near).sort((x, y2) => distance(x) - distance(y2))[0];
    if (label) return label.price;
    measured.push(name);
    return round(estimate);
  };
  return {
    direction: b.direction, entry: at('entry', b.entry, 'OTHER'), stop: at('stop', b.stop, 'STOP'), target: at('target', b.target, 'TARGET'),
    measured, lines: b.lines.map((y) => round(scale.priceAt(y))),
  };
}

/** Text is read twice, because each way of removing the colours loses some of them. */
async function readText<P>(img: Image, area: Rect, tools: ChartTools<P>): Promise<TextLine[]> {
  const zoom = 1.5;
  const found: TextLine[] = [];
  for (const darkest of [false, true]) {
    const lines = await tools.read(await forReading(img, area, zoom, darkest, tools), 'SCATTERED');
    // Every chart shows at least some prices. Without any, it is a photo, and looking harder takes very long.
    if (!lines.some((l) => l.confidence >= 60 && /[\p{L}\d]{2}/u.test(l.text))) break;
    for (const l of lines) {
      const text = l.text.replace(/^[^\p{L}\d]+|[^\p{L}\d)%]+$/gu, '');
      if (l.confidence < 60 || !/\p{L}{2}/u.test(text)) continue;
      const same = found.findIndex((f) => Math.min(f.bottom, l.bottom) - Math.max(f.top, l.top) > 0.5 * Math.min(f.bottom - f.top, l.bottom - l.top) && Math.min(f.right, l.right) > Math.max(f.left, l.left));
      if (same < 0) found.push({ ...l, text });
      else if (l.confidence > found[same]!.confidence) found[same] = { ...l, text };
    }
  }
  return found.sort((a, b) => a.top - b.top);
}
