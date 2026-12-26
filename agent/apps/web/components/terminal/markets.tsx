'use client';
import type { Market } from '@agent/shared';
import { change, COLOR, last, pct, place, priceText } from './data';

const ROW = 38, LANE = 25;
const Coin = ({ id, small }: { id: string; small?: boolean }) => <span aria-hidden className={`grid shrink-0 place-items-center rounded-full font-bold text-ground ${small ? 'relative size-6 text-[8px]' : 'size-7 text-[9px]'}`} style={{ background: COLOR[id] }}>{id}</span>;

/** Strongest first. Rows slide to their new place when the order changes. */
export function Markets({ markets, selected, onSelect, error }: { markets: Market[] | null; selected: string; onSelect: (id: string) => void; error: string }) {
  const rank = new Map([...(markets ?? [])].sort((a, b) => change(b) - change(a)).map((m, i) => [m.id, i]));
  return (
    <section className="panel overflow-hidden" aria-label="Markets">
      <div className="panel-title"><h2>Market ranking</h2><span className="ml-auto font-mono text-xs font-normal text-dim">last 120 candles</span></div>
      {!markets ? <p className="empty" role="status">{error || 'Loading prices…'}</p> : (
        <div className="relative m-1.5" style={{ height: markets.length * ROW }}>
          {markets.map((m) => {
            const move = change(m), tone = move >= 0 ? 'text-up' : 'text-down';
            return (
              <button key={m.id} aria-pressed={m.id === selected} onClick={() => onSelect(m.id)} style={{ transform: `translateY(${rank.get(m.id)! * ROW}px)`, height: ROW - 3 }}
                className="absolute inset-x-0 top-0 flex items-center gap-3 rounded-md border-l-2 border-transparent px-2.5 text-left font-mono text-xs transition-[transform,background-color,border-color] duration-700 ease-soft hover:bg-white/5 aria-pressed:border-up aria-pressed:bg-up/12">
                <Coin id={m.id} /><span className="w-20 truncate font-sans text-sm font-semibold">{m.name}</span>
                <span className={`w-16 text-right font-semibold ${tone}`}>{pct(move)}</span><span className="w-20 text-right text-dim max-sm:hidden">{priceText(last(m))}</span>
                <Spark m={m} tone={tone} />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Spark({ m, tone }: { m: Market; tone: string }) {
  const v = m.candles.slice(-60).map((c) => c[4]), lo = Math.min(...v), span = Math.max(...v) - lo || 1;
  const at = (p: number) => 25 - ((p - lo) / span) * 20;
  return (
    <svg aria-hidden viewBox="0 0 120 30" preserveAspectRatio="none" className={`h-7 min-w-0 flex-1 ${tone}`}>
      <polyline points={v.map((p, i) => `${((i / (v.length - 1)) * 118).toFixed(1)},${at(p).toFixed(1)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** How far each price stands between the lowest and highest on screen. */
export function Race({ markets }: { markets: Market[] | null }) {
  return (
    <section className="panel overflow-hidden" aria-label="Price race">
      <div className="panel-title"><h2>Price race</h2><span className="ml-auto font-mono text-xs font-normal text-dim">low to high</span></div>
      <ul className="relative mx-4 my-3 border-r-2 border-up/70" style={{ height: (markets?.length ?? 8) * LANE + 4 }}>
        {markets?.map((m, i) => {
          const p = place(m);
          return (
            <li key={m.id} className="absolute inset-x-0" style={{ top: i * LANE }}>
              <span className="sr-only">{m.name}: {Math.round(p * 100)}% of the way from low to high</span>
              <span aria-hidden className="absolute top-3 left-0 h-px w-full bg-line" />
              <span aria-hidden className="absolute top-0 left-0 transition-[left] duration-1000 ease-soft" style={{ left: `calc(${p} * (100% - 1.5rem))` }}>
                <span className="absolute top-[11px] right-full h-0.5 w-14" style={{ background: `linear-gradient(90deg, transparent, ${COLOR[m.id]})` }} /><Coin id={m.id} small />
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
