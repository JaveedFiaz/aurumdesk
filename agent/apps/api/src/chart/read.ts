import { readChartPrices, type ChartReading, type Image } from '@agent/shared';
import sharp from 'sharp';
import { findInstruments } from '../signals/instruments.js';
import { normalize } from '../signals/normalize.js';
import { timeframeOf } from '../signals/rules.js';
import type { TextReader } from './ocr.js';

export const PICTURE_TYPES = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;
export type PictureType = (typeof PICTURE_TYPES)[keyof typeof PICTURE_TYPES];
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const LIMITS = { limitInputPixels: 40_000_000 };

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

/** Reads a chart on this computer. A shared stream is read by the owner's browser instead, with the same steps. */
export async function readChart(bytes: Buffer, reader: TextReader): Promise<ChartReading> {
  return named(await readChartPrices<Buffer>({
    decode: (width) => decode(bytes, width),
    prepare: (g, o) => {
      const source = sharp(g.data, { raw: { width: g.width, height: g.height, channels: 1 } });
      return (o.stretch ? source.normalise() : source).resize({ width: o.width, height: o.height, kernel: 'cubic' })
        .extend({ top: o.margin, bottom: o.margin, left: o.margin, right: o.margin, background: '#fff' }).withMetadata({ density: 200 }).png().toBuffer();
    },
    read: (picture, what, allowed) => reader.read(picture, what, allowed),
  }));
}

/** Adds the market and timeframe that are written on the chart. */
export function named(r: Omit<ChartReading, 'instrument' | 'timeframe'>): ChartReading {
  // Brokers add letters to a market's name, and the point before them is easily lost: "XAUUSD.p", "XAUUSDp".
  const lines = r.text.map((t) => normalize(t).replace(/\b([a-z]{3}(?:usd|eur|gbp|jpy|chf|cad|aud|nzd))\.?[a-z]{1,2}\b/g, '$1')), symbols = [...new Set(findInstruments(lines.join('\n')).map((m) => m.symbol))];
  // "XAUUSD . 5" above the chart. Otherwise the words on it, but not the row of buttons with every candle length.
  const own = lines.map((l) => /^\W*[a-z]{6}(?:\.[a-z]{1,3})?\s*\W?\s*(1|3|5|15|30|60|240)(?![\d.,])/.exec(l)?.[1]).find(Boolean);
  const words = lines.filter((l) => (l.match(/\b(?:\d{1,2}\s?[mhd]|[1-9]\s?(?:w|day))\b/g) ?? []).length < 3).join('\n');
  return { ...r, instrument: symbols.length === 1 ? symbols[0]! : null, timeframe: own ? (Number(own) < 60 ? `M${own}` : `H${Number(own) / 60}`) : timeframeOf(words) };
}

async function decode(bytes: Buffer, width?: number): Promise<Image> {
  const source = sharp(bytes, LIMITS).autoOrient().flatten({ background: '#fff' }).toColourspace('srgb');
  const { data, info } = await (width ? source.resize({ width, kernel: 'cubic' }) : source.resize({ width: 3000, height: 3000, fit: 'inside', withoutEnlargement: true }))
    .raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error(`Unexpected picture format with ${info.channels} channels.`);
  return { data, width: info.width, height: info.height };
}
