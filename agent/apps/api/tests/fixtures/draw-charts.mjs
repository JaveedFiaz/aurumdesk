// Draws the artificial charts used by the tests: node apps/api/tests/fixtures/draw-charts.mjs
// They imitate the style of real chart posts. All prices are invented.
import path from 'node:path';
import { chromium } from '@playwright/test';

const W = 1280, H = 1100, AXIS = 92;
const LIGHT = { bg: '#ffffff', ink: '#111111', dim: '#787b86', grid: '#f0f0f0' };
const DARK = { bg: '#131722', ink: '#d1d4dc', dim: '#9598a1', grid: '#1e222d' };

function chart({ theme, top, perPixel, step, digits, boxes = [], texts, price, zones = [], symbol }) {
  const y = (p) => (top - p) / perPixel;
  const plot = W - AXIS;
  const s = [`<rect width="${W}" height="${H}" fill="${theme.bg}"/>`];
  for (let p = Math.ceil((top - H * perPixel) / step) * step; p < top; p += step) {
    s.push(`<path d="M0 ${y(p)}H${plot}" stroke="${theme.grid}"/><text x="${plot + 10}" y="${y(p) + 5}" font-size="15" fill="${theme.dim}">${p.toFixed(digits)}</text>`);
  }
  let last = price + 60 * perPixel;
  for (let i = 0; i < 22; i++) {
    const next = i === 21 ? price : price + Math.sin(i * 1.7) * 55 * perPixel;
    const up = next > last, colour = up ? '#089981' : '#f23645', x = 40 + i * 26;
    s.push(`<path d="M${x + 7} ${y(Math.max(last, next)) - 14}V${y(Math.min(last, next)) + 14}" stroke="${colour}"/><rect x="${x}" y="${y(Math.max(last, next))}" width="15" height="${Math.max(2, Math.abs(last - next) / perPixel)}" fill="${colour}"/>`);
    last = next;
  }
  for (const z of zones) s.push(`<rect x="0" y="${y(z.from)}" width="${plot - 30}" height="${(z.from - z.to) / perPixel}" fill="${z.colour}" fill-opacity=".15" stroke="${z.colour}"/>`);
  const label = (p, colour, more = '') => `<rect x="${plot}" y="${y(p) - 12}" width="${AXIS - 2}" height="${more ? 42 : 24}" rx="2" fill="${colour}"/><text x="${plot + 10}" y="${y(p) + 5}" font-size="15" fill="#fff">${p.toFixed(digits)}</text>${more && `<text x="${plot + 10}" y="${y(p) + 24}" font-size="14" fill="#fff">${more}</text>`}`;
  for (const b of boxes) {
    const part = (a, c, colour) => `<rect x="720" y="${Math.min(y(a), y(c))}" width="290" height="${Math.abs(y(a) - y(c))}" fill="${colour}" fill-opacity=".2"/>`;
    s.push(part(b.entry, b.target, '#089981'), part(b.entry, b.stop, '#f23645'), `<path d="M720 ${y(b.entry)}h290" stroke="#787b86" stroke-width="2"/>`);
    if (b.half) s.push(`<path d="M720 ${y(b.half)}h290" stroke="#f23645" stroke-width="2"/>`);
    if (b.labels !== false) s.push(label(b.entry, '#787b86'), label(b.stop, '#f23645'), label(b.target, '#089981'));
  }
  s.push(label(price, '#f23645', '04:15'), `<rect x="${plot - 76}" y="${y(price) - 12}" width="75" height="24" fill="#f23645"/><text x="${plot - 70}" y="${y(price) + 5}" font-size="14" fill="#fff">${symbol}</text>`);
  for (const t of texts) s.push(`<text x="${t.x}" y="${t.y ?? y(t.at)}" font-size="${t.size ?? 21}" font-weight="600" fill="${t.colour ?? theme.ink}">${t.text}</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="DejaVu Sans">${s.join('')}</svg>`;
}

const charts = {
  'btc-two-plans': chart({
    theme: LIGHT, top: 61500, perPixel: 2, step: 100, digits: 2, symbol: 'BTCUSD', price: 60402.5,
    boxes: [{ entry: 60631.2, stop: 60552.4, target: 61310.6, half: 60970 }, { entry: 59938.4, stop: 60014.8, target: 59402.6, half: 59670 }],
    zones: [{ from: 60631, to: 60550, colour: '#2962ff' }, { from: 59480, to: 59402, colour: '#ff9800' }],
    texts: [{ x: 90, y: 50, text: 'BTC USD 15 MIN TF' }, { x: 100, y: 85, text: 'WAIT FOR RETEST' }, { x: 100, y: 112, text: 'NO RETEST NO TRADE' },
      { x: 60, at: 60650, text: 'LONG ABOVE 60,620 / 60,650 WITH RETEST', colour: '#089981', size: 20 }, { x: 60, at: 59880, text: 'SHORT ENTRY BELOW 59,940 WITH RETEST', colour: '#f23645', size: 20 },
      { x: 725, at: 60300, text: 'Need Retest &amp; cc' }],
  }),
  'gold-dark': chart({
    theme: DARK, top: 4360, perPixel: 0.05, step: 5, digits: 2, symbol: 'XAUUSD', price: 4334.2,
    boxes: [{ entry: 4338.5, stop: 4343.75, target: 4322.25 }], texts: [{ x: 90, y: 60, text: 'GOLD M5' }, { x: 90, y: 95, text: 'SELL FROM RESISTANCE' }],
  }),
  'gold-no-labels': chart({
    theme: LIGHT, top: 4360, perPixel: 0.05, step: 5, digits: 2, symbol: 'XAUUSD', price: 4326.4,
    boxes: [{ entry: 4328.5, stop: 4323.5, target: 4343.5, labels: false }], texts: [{ x: 90, y: 60, text: 'GOLD 5 MIN' }],
  }),
  'gold-no-trade': chart({ theme: LIGHT, top: 4360, perPixel: 0.05, step: 5, digits: 2, symbol: 'XAUUSD', price: 4334.2, texts: [{ x: 90, y: 60, text: 'GOLD H1 SUPPORT AND RESISTANCE' }] }),
};
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await browser.newPage({ viewport: { width: W, height: H } });
for (const [name, svg] of Object.entries(charts)) {
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  await page.screenshot({ path: path.join(import.meta.dirname, `${name}.jpg`), type: 'jpeg', quality: 80 });
}
await browser.close();
