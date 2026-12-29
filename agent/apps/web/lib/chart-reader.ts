import { readChartPrices, readChartText, type ChartTools, type Grey, type RawReading, type TextLine } from '@agent/shared';
import type { Worker } from 'tesseract.js';

/** Reads charts in this browser. The server does the same for pictures from Telegram, but a stream needs it at once. */
export class ChartReader {
  private worker: Promise<Worker> | null = null;

  private async read(picture: HTMLCanvasElement, what: 'SCATTERED' | 'ONE_LINE', allowed = ''): Promise<TextLine[]> {
    this.worker ??= import('tesseract.js').then(({ createWorker }) => createWorker('eng', 1, { workerPath: '/ocr/worker.min.js', corePath: '/ocr', langPath: '/ocr', workerBlobURL: false, gzip: true }));
    try {
      const w = await this.worker;
      // 7: one line. 11: words anywhere.
      await w.setParameters({ tessedit_pageseg_mode: (what === 'ONE_LINE' ? '7' : '11') as never, tessedit_char_whitelist: allowed, user_defined_dpi: '200' });
      const { data } = await w.recognize(picture, {}, { blocks: true, text: false });
      return (data.blocks ?? []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines).map((l) => ({ text: l.text.trim(), confidence: l.confidence, left: l.bbox.x0, top: l.bbox.y0, right: l.bbox.x1, bottom: l.bbox.y1 }));
    } catch (e) { this.close(); throw e instanceof Error ? e : new Error(String(e)); }
  }

  private tools(source: HTMLCanvasElement): ChartTools<HTMLCanvasElement> {
    return { decode: (width) => rgb(width ? scaled(source, width, Math.round((source.height * width) / source.width)) : source), prepare, read: (p, what, allowed) => this.read(p, what, allowed) };
  }
  prices(source: HTMLCanvasElement): Promise<RawReading> { return readChartPrices(this.tools(source)); }
  text(source: HTMLCanvasElement): Promise<string[]> { return readChartText(this.tools(source)); }
  close(): void { const w = this.worker; this.worker = null; void w?.then((x) => x.terminate()).catch(() => {}); }
}

const canvas = (width: number, height: number) => { const c = document.createElement('canvas'); c.width = width; c.height = height; return c; };
const paint = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;
function scaled(source: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement {
  const out = canvas(width, height), c = paint(out);
  c.imageSmoothingQuality = 'high';
  c.drawImage(source, 0, 0, width, height);
  return out;
}

export function rgb(source: HTMLCanvasElement) {
  const { width, height } = source, { data } = paint(source).getImageData(0, 0, width, height), out = new Uint8Array(width * height * 3);
  for (let i = 0, o = 0; i < data.length; i += 4) { out[o++] = data[i]!; out[o++] = data[i + 1]!; out[o++] = data[i + 2]!; }
  return { data: out, width, height };
}

function prepare(g: Grey, o: { width?: number; height?: number; margin: number; stretch: boolean }): HTMLCanvasElement {
  let [low, high] = [0, 255];
  if (o.stretch) {
    // The darkest and the brightest hundredth become black and white.
    const count = new Uint32Array(256), part = g.data.length / 100;
    for (const v of g.data) count[v]!++;
    for (let sum = 0; low < 255 && (sum += count[low]!) <= part; low++);
    for (let sum = 0; high > 0 && (sum += count[high]!) <= part; high--);
    if (high <= low) [low, high] = [0, 255];
  }
  const small = canvas(g.width, g.height), image = new ImageData(g.width, g.height);
  for (let i = 0; i < g.data.length; i++) { const v = ((g.data[i]! - low) * 255) / (high - low); image.data[4 * i] = image.data[4 * i + 1] = image.data[4 * i + 2] = v; image.data[4 * i + 3] = 255; }
  paint(small).putImageData(image, 0, 0);
  const width = o.width ?? Math.round((g.width * o.height!) / g.height), height = o.height ?? Math.round((g.height * width) / g.width);
  const out = canvas(width + 2 * o.margin, height + 2 * o.margin), c = paint(out);
  c.fillStyle = '#fff'; c.fillRect(0, 0, out.width, out.height);
  c.imageSmoothingQuality = 'high'; c.drawImage(small, o.margin, o.margin, width, height);
  return out;
}
