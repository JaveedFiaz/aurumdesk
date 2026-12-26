import type { ChartPlan, ChartReading } from '@agent/shared';
import sharp from 'sharp';
import { findInstruments } from '../signals/instruments.js';
import { normalize } from '../signals/normalize.js';
import { timeframeOf } from '../signals/rules.js';
import { chartArea, findBands, findBoxes, fitScale, type Box, type Image, type Rect, type Scale, type Tone } from './geometry.js';
import type { Line, TextReader } from './ocr.js';

export const PICTURE_TYPES = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;
export type PictureType = (typeof PICTURE_TYPES)[keyof typeof PICTURE_TYPES];
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const LIMITS = { limitInputPixels: 40_000_000 };
/** Chart text is too small to read below this width, so smaller pictures are enlarged first. */
const GOOD_WIDTH = 1100;

/** The real type of a picture, whatever its sender calls it, or null when it is not one we read. */
export async function pictureType(bytes: Buffer): Promise<PictureType | null> {
  try {
    const { format } = await sharp(bytes, LIMITS).metadata();
    return PICTURE_TYPES[format as keyof typeof PICTURE_TYPES] ?? null;
  } catch { return null; }
}

/** A copy that stays within the size the AI service accepts. */
export async function smallCopy(bytes: Buffer): Promise<{ bytes: Buffer; type: PictureType }> {
  return { type: 'image/jpeg', bytes: await sharp(bytes, LIMITS).autoOrient().flatten({ background: '#fff' }).resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer() };
}

/**
 * Reads a chart with drawn long and short positions. Each price is found twice: by
 * measuring the box against the price scale, and by reading the printed label. A label
 * counts only when it stands where the scale says that price is.
 */
export async function readChart(bytes: Buffer, reader: TextReader): Promise<ChartReading> {
  let img = await decode(bytes);
  let area = chartArea(img);
  const factor = Math.min(3, GOOD_WIDTH / area.width);
  if (factor > 1.05) {
    img = await decode(bytes, Math.round(img.width * factor));
    area = chartArea(img);
  }
  const text = await readText(img, area, reader);
  const written = text.map((l) => l.text);
  const all = normalize(written.join('\n'));
  const symbols = [...new Set(findInstruments(all).map((m) => m.symbol))];
  const base = { instrument: symbols.length === 1 ? symbols[0]! : null, timeframe: timeframeOf(all), price: null, text: written, plans: [] };
  const boxes = findBoxes(img, area);
  if (!boxes.length) return { ...base, problem: 'No long or short box was found on it.' };
  const { scale, strip, seen } = await readScale(img, area, reader);
  if (!scale) return { ...base, problem: 'The price scale could not be read.' };

  const { labels, price } = await readLabels(img, strip, scale, seen, reader);
  return { ...base, price, plans: boxes.map((b) => planOf(b, scale, labels, area)), problem: null };
}

async function decode(bytes: Buffer, width?: number): Promise<Image> {
  const source = sharp(bytes, LIMITS).autoOrient().flatten({ background: '#fff' }).toColourspace('srgb');
  const { data, info } = await (width ? source.resize({ width, kernel: 'cubic' }) : source.resize({ width: 3000, height: 3000, fit: 'inside', withoutEnlargement: true }))
    .raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error(`Unexpected picture format with ${info.channels} channels.`);
  return { data, width: info.width, height: info.height };
}

const crop = (img: Image, r: Rect) => sharp(img.data, { raw: { width: img.width, height: img.height, channels: 3 } }).extract(r);

/** Letters in any colour as dark on light. `darkest` keeps coloured text that has the same brightness as its background. */
async function forReading(img: Image, r: Rect, zoom: number, darkest: boolean): Promise<Buffer> {
  const { data, info } = await crop(img, r).raw().toBuffer({ resolveWithObject: true });
  const grey = Buffer.alloc(info.width * info.height);
  let sum = 0;
  for (let i = 0; i < grey.length; i++) {
    const [a, b, c] = [data[3 * i]!, data[3 * i + 1]!, data[3 * i + 2]!];
    grey[i] = darkest ? Math.min(a, b, c) : Math.round(0.3 * a + 0.59 * b + 0.11 * c);
    sum += grey[i]!;
  }
  if (sum / grey.length < 110) for (let i = 0; i < grey.length; i++) grey[i] = 255 - grey[i]!;
  return sharp(grey, { raw: { width: info.width, height: info.height, channels: 1 } })
    .normalise().resize({ width: Math.round(info.width * zoom), kernel: 'cubic' })
    .extend({ top: 16, bottom: 16, left: 16, right: 16, background: '#fff' }).withMetadata({ density: 200 }).png().toBuffer();
}

const priceIn = (text: string): number | null => {
  const m = /^\D{0,2}(\d[\d, ]*(?:\.\d+)?)\D{0,2}$/.exec(text.trim());
  const n = m ? Number(m[1]!.replace(/[, ]/g, '')) : NaN;
  return n > 0 ? n : null;
};

async function readScale(img: Image, area: Rect, reader: TextReader): Promise<{ scale: Scale | null; strip: Rect; seen: number[] }> {
  const zoom = 4;
  let best: { scale: Scale | null; strip: Rect; seen: number[] } | null = null;
  // The scale is as wide as its longest price, which differs between instruments.
  for (const share of [0.07, 0.1, 0.14]) {
    const width = Math.round(area.width * share);
    const strip = { ...area, left: area.left + area.width - width, width };
    const lines = await reader.read(await forReading(img, strip, zoom, false), 'SCATTERED', '0123456789.,');
    const ticks = lines.flatMap((l) => { const price = priceIn(l.text); return price ? [{ price, y: strip.top + ((l.top + l.bottom) / 2 - 16) / zoom }] : []; });
    const scale = fitScale(ticks, area.height);
    if (!best || (scale?.ticks ?? 0) > (best.scale?.ticks ?? 0)) best = { scale, strip, seen: ticks.map((t) => t.price) };
    if ((scale?.ticks ?? 0) >= 8) break;
  }
  return best!;
}

interface Label { price: number; tone: Tone }

async function readLabels(img: Image, strip: Rect, scale: Scale, seen: number[], reader: TextReader): Promise<{ labels: Label[]; price: number | null }> {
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
    const value = await readLabel(img, cropped, reader, seen, (v) => Math.abs(v - expected) <= usual * 2.2 * scale.perPixel);
    if (value === null) continue;
    // The label of the current price also shows the time left in the candle, which makes it taller.
    if (b.height > usual * 1.5) price = value;
    else labels.push({ price: value, tone: b.tone });
  }
  return { labels, price };
}

/** Small print is easily misread, so a label is read at several sizes and needs two equal answers that fit its place. */
async function readLabel(img: Image, r: Rect, reader: TextReader, seen: number[], fits: (value: number) => boolean): Promise<number | null> {
  const { data } = await crop(img, r).raw().toBuffer({ resolveWithObject: true });
  const n = r.width * r.height;
  const dark = Array.from({ length: n }, (_, i) => Math.min(data[3 * i]!, data[3 * i + 1]!, data[3 * i + 2]!));
  const sorted = [...dark].sort((a, b) => a - b);
  // White letters on a filled label become black letters on pure white.
  const [paper, ink] = [sorted[Math.floor(n * 0.4)]!, sorted[Math.floor(n * 0.98)]!];
  if (ink - paper < 40) return null;
  const grey = Buffer.from(dark.map((v) => 255 - Math.min(255, Math.max(0, ((v - paper) / (ink - paper)) * 255))));
  const votes = new Map(seen.filter(fits).map((v) => [v, 1]));
  for (const height of [44, 60, 36, 88, 52, 70]) {
    const png = await sharp(grey, { raw: { width: r.width, height: r.height, channels: 1 } }).resize({ height, kernel: 'cubic' })
      .extend({ top: 20, bottom: 20, left: 20, right: 20, background: '#fff' }).withMetadata({ density: 200 }).png().toBuffer();
    const value = priceIn((await reader.read(png, 'ONE_LINE', '0123456789.,'))[0]?.text ?? '');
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
async function readText(img: Image, area: Rect, reader: TextReader): Promise<Line[]> {
  const zoom = 1.5;
  const found: Line[] = [];
  for (const darkest of [false, true]) {
    for (const l of await reader.read(await forReading(img, area, zoom, darkest), 'SCATTERED')) {
      const text = l.text.replace(/^[^\p{L}\d]+|[^\p{L}\d)%]+$/gu, '');
      if (l.confidence < 60 || !/\p{L}{2}/u.test(text)) continue;
      const same = found.findIndex((f) => Math.min(f.bottom, l.bottom) - Math.max(f.top, l.top) > 0.5 * Math.min(f.bottom - f.top, l.bottom - l.top) && Math.min(f.right, l.right) > Math.max(f.left, l.left));
      if (same < 0) found.push({ ...l, text });
      else if (l.confidence > found[same]!.confidence) found[same] = { ...l, text };
    }
  }
  return found.sort((a, b) => a.top - b.top);
}
