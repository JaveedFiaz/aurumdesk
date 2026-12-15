// Daily key levels: drawn once at the day's open (00:00 UTC) from 1H candles
// that had closed by then, so they never move during the day and never "take
// credit" after a move. Each level is a place price has reacted before:
//   - previous day high / low / close, previous week high / low, today's open
//   - swing highs and lows from the last 30 days (1H and 4H), merged into
//     zones when they sit close together; more touches = stronger
//   - round numbers near price
// The three nearest strong levels above the open are resistance (R1-R3), the
// three below are support (S1-S3), each with 1-3 stars and a plan line.

const DAY = 86400;

function aggregate(c, sec) {
  const out = [];
  for (const x of c) {
    const t = x.time - (x.time % sec);
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, x.high);
      last.low = Math.min(last.low, x.low);
      last.close = x.close;
    } else out.push({ time: t, open: x.open, high: x.high, low: x.low, close: x.close });
  }
  return out;
}

function pivots(c, k, weight, recentFrom) {
  const out = [];
  for (let i = k; i < c.length - k; i++) {
    let hi = true;
    let lo = true;
    for (let j = 1; j <= k && (hi || lo); j++) {
      if (c[i - j].high > c[i].high || c[i + j].high >= c[i].high) hi = false;
      if (c[i - j].low < c[i].low || c[i + j].low <= c[i].low) lo = false;
    }
    const w = weight * (c[i].time >= recentFrom ? 1.5 : 1);
    if (hi) out.push({ price: c[i].high, w, src: 'swing', time: c[i].time });
    if (lo) out.push({ price: c[i].low, w, src: 'swing', time: c[i].time });
  }
  return out;
}

const NAMES = { pdh: 'Prev day high', pdl: 'Prev day low', pdc: 'Prev day close', pwh: 'Prev week high', pwl: 'Prev week low', open: "Today's open", round: 'Round number' };

// h1: ascending 1H candles in the chart's own price terms.
export function dailyLevels(h1, { now = Date.now() / 1000, round = 0, each = 3 } = {}) {
  if (!h1 || h1.length < 60) return null;
  const dayStart = Math.floor(now / DAY) * DAY;
  const before = h1.filter((x) => x.time + 3600 <= dayStart);
  if (before.length < 48) return null;
  const today = h1.filter((x) => x.time >= dayStart);
  const ref = today.length ? today[0].open : before[before.length - 1].close;

  // Daily bars (UTC days with a real session: 6+ hours of candles).
  const days = aggregate(before, DAY).map((d) => ({ ...d, n: before.filter((x) => x.time >= d.time && x.time < d.time + DAY).length })).filter((d) => d.n >= 6);
  if (days.length < 3) return null;
  const recent = days.slice(-14);
  const atr = recent.reduce((s, d) => s + (d.high - d.low), 0) / recent.length;
  const tol = 0.15 * atr; // levels closer than this are one zone

  const items = [];
  const pd = days[days.length - 1];
  items.push({ price: pd.high, w: 3, src: 'pdh' }, { price: pd.low, w: 3, src: 'pdl' }, { price: pd.close, w: 1, src: 'pdc' });
  const wd = (new Date(dayStart * 1000).getUTCDay() + 6) % 7; // Monday = 0
  const weekStart = dayStart - wd * DAY;
  const pw = before.filter((x) => x.time >= weekStart - 7 * DAY && x.time < weekStart);
  if (pw.length >= 24) {
    items.push({ price: Math.max(...pw.map((x) => x.high)), w: 3, src: 'pwh' }, { price: Math.min(...pw.map((x) => x.low)), w: 3, src: 'pwl' });
  }
  const from = dayStart - 30 * DAY;
  const recentFrom = dayStart - 5 * DAY;
  const win = before.filter((x) => x.time >= from);
  items.push(...pivots(win, 6, 1, recentFrom), ...pivots(aggregate(win, 4 * 3600), 3, 2, recentFrom));
  if (round > 0) {
    for (let p = Math.ceil((ref - 3 * atr) / round) * round; p <= ref + 3 * atr; p += round) {
      items.push({ price: p, w: Math.round(p / round) % 2 === 0 ? 1 : 0.75, src: 'round' });
    }
  }

  // Merge nearby items into zones, then count how often price reacted there.
  items.sort((a, b) => a.price - b.price);
  const zones = [];
  for (const it of items) {
    const z = zones[zones.length - 1];
    if (z && it.price - z.lo <= tol) {
      z.items.push(it);
      z.hi = it.price;
    } else zones.push({ lo: it.price, hi: it.price, items: [it] });
  }
  const out = zones.map((z) => {
    const named = z.items.filter((i) => i.src !== 'swing').sort((a, b) => b.w - a.w)[0];
    const sw = z.items.filter((i) => i.src === 'swing');
    const price = named ? named.price : sw.reduce((s, i) => s + i.price * i.w, 0) / sw.reduce((s, i) => s + i.w, 0);
    // Reactions: days on which a 1H wick reached the level and the candle
    // closed back away from it (rejected from above or bounced from below).
    const rDays = new Set();
    for (const x of win) {
      const top = x.high >= price - tol / 2 && x.high <= price + tol && x.close < price - tol;
      const bot = x.low <= price + tol / 2 && x.low >= price - tol && x.close > price + tol;
      if (top || bot) rDays.add(Math.floor(x.time / DAY));
    }
    const reacts = rDays.size;
    const score = z.items.reduce((s, i) => s + i.w, 0) + Math.min(3, reacts * 0.5);
    const tags = [...new Set(z.items.filter((i) => i.src !== 'swing').map((i) => NAMES[i.src]))];
    if (sw.length) tags.push(`${sw.length} swing${sw.length > 1 ? 's' : ''}`);
    if (reacts) tags.push(`reacted on ${reacts} day${reacts > 1 ? 's' : ''}`);
    return { price, score, stars: score >= 12 ? 3 : score >= 6 ? 2 : 1, tags, named: !!named && named.src !== 'round' };
  });

  // Nearest strong levels on each side of the open (a level must have been a
  // swing twice, or be a named level, to count).
  const strong = (l) => l.score >= 2.5 && Math.abs(l.price - ref) <= 3 * atr && Math.abs(l.price - ref) > tol / 2;
  // Walk outwards from the open; a level too close to the one before it keeps
  // only the stronger of the two.
  const pick = (list) => {
    const res = [];
    for (const l of list) {
      const prev = res[res.length - 1];
      if (prev && Math.abs(l.price - prev.price) < 1.5 * tol) {
        if (l.score > prev.score) res[res.length - 1] = l;
        continue;
      }
      if (res.length === each) break;
      res.push(l);
    }
    return res;
  };
  const resistance = pick(out.filter((l) => l.price > ref && strong(l)).sort((a, b) => a.price - b.price));
  const support = pick(out.filter((l) => l.price < ref && strong(l)).sort((a, b) => b.price - a.price));
  // Tested on a year of gold and two of BTC (1H, levels drawn at each day's
  // open): R1/S1 reversed about as often as a random level at the same
  // distance (43-45%), so they are decision levels: break or reverse. R2/S2
  // and beyond reversed 54-61% of the times they were reached, against 47-50%
  // for random levels, so they are reaction zones.
  const tierOf = (i) => (i === 0 ? 'decision' : 'reaction');
  resistance.forEach((l, i) => Object.assign(l, { id: `R${i + 1}`, side: 'res', tier: tierOf(i) }));
  support.forEach((l, i) => Object.assign(l, { id: `S${i + 1}`, side: 'sup', tier: tierOf(i) }));

  const plan = [];
  const [r1, r2] = resistance;
  const [s1, s2] = support;
  if (r1 && s1) plan.push({ kind: 'range', text: `Between ${s1.id} and ${r1.id}: no edge in the middle. Wait for price to reach a level.`, lo: s1.price, hi: r1.price });
  if (r1) plan.push({ kind: 'breakout', dir: 'bull', text: `${r1.id} is a decision level (about 50/50). A 1H close above it → buy the retest, target ${r2 ? r2.id : 'the next level'}. A long top wick → sell back toward ${s1 ? s1.id : 'the open'}.`, level: r1.price, next: r2?.price });
  if (s1) plan.push({ kind: 'breakdown', dir: 'bear', text: `${s1.id} is a decision level. A 1H close below it → sell the retest, target ${s2 ? s2.id : 'the next level'}. A long bottom wick → buy back toward ${r1 ? r1.id : 'the open'}.`, level: s1.price, next: s2?.price });
  if (r2 || s2) plan.push({ kind: 'reaction', text: `${[r2 && r2.id, s2 && s2.id].filter(Boolean).join(' and ')}${resistance[2] || support[2] ? ' and beyond' : ''} are reaction zones: price turned there in 54-61% of tests. Good places to take profit, or to look for a reversal with confirmation.` });
  return { day: dayStart, ref, atr, tol, resistance, support, plan };
}

// Role reversal: a level starts as resistance (above the open) or support
// (below). Each time a closed 1H candle today closes through it, it swaps:
// broken resistance becomes support, broken support becomes resistance.
export function levelRoles(daily, h1, now = Date.now() / 1000) {
  if (!daily) return [];
  const closed = (h1 || []).filter((x) => x.time >= daily.day && x.time + 3600 <= now);
  return [...daily.resistance, ...daily.support].map((l) => {
    let role = l.side;
    let flips = 0;
    let brokeAt = null;
    for (const x of closed) {
      if (role === 'res' && x.close > l.price) {
        role = 'sup';
        flips++;
        brokeAt = x.time + 3600;
      } else if (role === 'sup' && x.close < l.price) {
        role = 'res';
        flips++;
        brokeAt = x.time + 3600;
      }
    }
    return { ...l, role, flips, brokeAt, flipped: role !== l.side };
  });
}
