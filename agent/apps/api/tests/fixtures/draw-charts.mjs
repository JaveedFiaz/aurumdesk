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

/** The small, wide picture of a phone or tablet: buttons above, tiny names, a thin stop side, and drawings on top of the box. */
function wide() {
  const w = 1280, h = 508, plot = 1193, y = (p) => 46 + (3610 - p) * 8.7, t = (x, at, text, size, colour = '#111', more = '') => `<text x="${x}" y="${at}" font-size="${size}" fill="${colour}" ${more}>${text}</text>`;
  const s = [`<rect width="${w}" height="${h}" fill="#fff"/>`, ...['3m', '5m', '15m', '30m', '1h', '4h', '1D'].map((x, i) => t(5 + i * 29, 20, x, 11, '#555')), t(260, 20, 'Indicators', 11, '#555'), t(317, 20, 'Bracket', 11, '#555'), `<path d="M0 31H${w}" stroke="#ddd"/>`,
    t(34, 48, 'XAUUSD.p . 5', 9.5, '#222'), t(102, 48, 'O3,590.47 H3,590.77 L3,590.26 C3,590.77 +0.40 (+0.01%)', 9, '#26a69a')];
  s.push(`<rect x="10" y="${y(3605)}" width="${plot - 10}" height="43.5" fill="#ccc" stroke="#888"/>`);
  let last = 3598;
  for (let i = 0; i < 70; i++) {
    const next = i === 69 ? 3590.77 : 3592 + Math.sin(i * 0.9) * 4 + Math.cos(i * 0.37) * 3, colour = next > last ? '#0fa97f' : '#e5484d', x = 12 + i * 10.3;
    s.push(`<path d="M${x + 4} ${y(Math.max(last, next) + 0.9)}V${y(Math.min(last, next) - 0.9)}" stroke="${colour}"/><rect x="${x}" y="${y(Math.max(last, next))}" width="8" height="${Math.max(1, Math.abs(last - next) * 8.7)}" fill="${colour}"/>`);
    last = next;
  }
  s.push(t(555, 290, 'elefin', 50, '#dfe6fa', 'font-weight="700"'), `<rect x="706" y="${y(3585.67)}" width="324" height="${1.99 * 8.7}" fill="#f8c3ca"/><rect x="706" y="${y(3583.68)}" width="324" height="${16.59 * 8.7}" fill="#a5dbd2"/>`);
  s.push(`<rect x="10" y="${y(3583.68) - 1}" width="${plot - 10}" height="4" fill="#ccc" stroke="#888"/><rect x="706" y="336" width="324" height="6" fill="#8bb5ae" stroke="#667"/><path d="M706 394.500h324" stroke="#466" stroke-width="2"/><rect x="695" y="420" width="335" height="3" fill="#ccc" stroke="#888"/>`);
  s.push('<path d="M893 276l14-14h12z" fill="#4a5bd0"/><rect x="901" y="244" width="65" height="19" rx="3" fill="#e5344a" stroke="#4a5bd0" stroke-width="2"/>', t(909, 258, '3,583.77', 11, '#fff'));
  s.push('<path d="M10 187.500H1165M998.500 31V475" stroke="#333" stroke-dasharray="4 4"/>', t(438, 125, 'GOOD NIGHT SETUP', 15.5, '#111', 'font-weight="600"'), t(730, 117, 'LONG 3605 ABOVE', 15.5, '#111', 'font-weight="600"'), t(771, 203, 'Wait for active', 15, '#111', 'font-weight="600"'), t(719, 293, 'SHORT TRADE  3582 FTER RETEST', 15, '#c2255c', 'font-weight="600"'));
  s.push(`<path d="M${plot} 31V508M10 475H${w}" stroke="#444"/>`);
  for (let p = 3610; p >= 3565; p -= 5) s.push(t(1203, y(p) + 6, `${p.toLocaleString('en')}.00`, 17, '#222', p % 10 ? '' : 'font-weight="700"'));
  const tag = (at, text, colour, height = 23) => s.push(`<rect x="${plot}" y="${at - 12}" width="86" height="${height}" fill="${colour}"/>`, t(1203, at + 6, text, 17, '#fff'));
  tag(187, '3,593.83', '#111'); tag(y(3590.77), '3,590.77', '#12b886', 41); s.push(t(1203, y(3590.77) + 24, '04:53', 17, '#fff'), `<rect x="1108" y="${y(3590.77) - 11}" width="83" height="22" fill="#12b886"/>`, t(1113, y(3590.77) + 5, 'XAUUSD.p', 15, '#fff'));
  tag(258, '3,585.67', '#e5344a'); tag(281, '3,583.68', '#787b86'); tag(y(3567.09), '3,567.09', '#0b9b7d');
  for (let i = 0; i < 7; i++) s.push(t(79 + i * 125, 496, `${16 + i}:00`, 16, '#222'));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="Liberation Sans, Arial">${s.join('')}</svg>`;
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
  'gold-wide': wide(),
  'gold-no-trade': chart({ theme: LIGHT, top: 4360, perPixel: 0.05, step: 5, digits: 2, symbol: 'XAUUSD', price: 4334.2, texts: [{ x: 90, y: 60, text: 'GOLD H1 SUPPORT AND RESISTANCE' }] }),
};
// gold-wide-round.jpg is gold-wide in the font Urbanist (@fontsource/urbanist, not installed here) with pale letters on the labels, saved twice at quality 80 and 60.
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await browser.newPage({ viewport: { width: W, height: H } });
// Names behind the command draw only those charts.
for (const [name, svg] of Object.entries(charts).filter(([n]) => process.argv.length < 3 || process.argv.includes(n))) {
  await page.setContent(`<body style="margin:0">${svg}</body>`);
  const size = /width="(\d+)" height="(\d+)"/.exec(svg);
  await page.setViewportSize({ width: Number(size[1]), height: Number(size[2]) });
  await page.screenshot({ path: path.join(import.meta.dirname, `${name}.jpg`), type: 'jpeg', quality: 80 });
}
await browser.close();
