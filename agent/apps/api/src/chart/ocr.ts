import { createRequire } from 'node:module';
import path from 'node:path';
import { createWorker, PSM, type Worker } from 'tesseract.js';

/** The language file is installed with the app, so nothing is downloaded and no picture leaves the PC. */
const LANGUAGE = path.join(path.dirname(createRequire(import.meta.url).resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
const TIMEOUT_MS = 60_000;

export interface Line { text: string; confidence: number; left: number; top: number; right: number; bottom: number }

/** Reads text in pictures. One worker thread, started on first use and used one picture at a time. */
export class TextReader {
  private worker: Promise<Worker> | null = null;

  async read(png: Buffer, what: 'SCATTERED' | 'ONE_LINE', allowed = ''): Promise<Line[]> {
    this.worker ??= createWorker('eng', 1, { langPath: LANGUAGE, cacheMethod: 'none', gzip: true, errorHandler: () => {} });
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Reading the picture took too long.')), TIMEOUT_MS); });
      const work = (async () => {
        const w = await this.worker!;
        await w.setParameters({ tessedit_pageseg_mode: what === 'ONE_LINE' ? PSM.SINGLE_LINE : PSM.SPARSE_TEXT, tessedit_char_whitelist: allowed });
        return w.recognize(png, {}, { blocks: true, text: false });
      })();
      const { data } = await Promise.race([work, timeout]);
      return (data.blocks ?? []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines)
        .map((l) => ({ text: l.text.trim(), confidence: l.confidence, left: l.bbox.x0, top: l.bbox.y0, right: l.bbox.x1, bottom: l.bbox.y1 }));
    } catch (e) {
      // The worker may be broken, so the next picture gets a new one.
      await this.close();
      throw e instanceof Error ? e : new Error(String(e));
    } finally { clearTimeout(timer); }
  }

  async close(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    await w?.then((x) => x.terminate()).catch(() => {});
  }
}
