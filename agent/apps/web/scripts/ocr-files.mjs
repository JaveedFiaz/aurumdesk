// Puts the text reader beside the pages, so the browser gets it from the agent and from nowhere else.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url), to = path.resolve(import.meta.dirname, '../public/ocr');
const core = path.dirname(createRequire(require.resolve('tesseract.js')).resolve('tesseract.js-core'));
mkdirSync(to, { recursive: true });
copyFileSync(path.resolve(path.dirname(require.resolve('tesseract.js/package.json')), 'dist/worker.min.js'), path.join(to, 'worker.min.js'));
for (const kind of ['', '-simd', '-relaxedsimd']) copyFileSync(path.join(core, `tesseract-core${kind}-lstm.wasm.js`), path.join(to, `tesseract-core${kind}-lstm.wasm.js`));
copyFileSync(path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int/eng.traineddata.gz'), path.join(to, 'eng.traineddata.gz'));
