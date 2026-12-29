'use client';
import { PLAN_LENGTHS, type Area, type MarketPlan, type PlanView, type Trend } from '@agent/shared';
import { ArrowDownRight, ArrowUpRight, MoveRight } from 'lucide-react';
import { COLOR, priceText } from './data';
import { areaFacts } from './live-chart';

const TREND: Record<Trend, [string, string, typeof MoveRight]> = { UP: ['up', 'text-up', ArrowUpRight], DOWN: ['down', 'text-down', ArrowDownRight], FLAT: ['sideways', 'text-dim', MoveRight] };

/** Buy and sell areas, trends and room to the next area, for every market. Facts to plan with, not advice. */
export function Areas({ plans, error, selected, onSelect }: { plans: PlanView | null; error: string; selected: string; onSelect: (id: string) => void }) {
  return (
    <section className="panel mt-3 min-w-0 overflow-hidden" aria-label="Buy and sell areas">
      <div className="panel-title"><h2>Buy and sell areas</h2><span className="ml-auto font-mono text-xs font-normal text-dim">{plans ? (plans.source === 'EXNESS' ? 'Exness prices' : 'Public Binance prices') : ''}</span></div>
      {!plans?.markets.length ? <p className="empty" role="status">{error || (plans ? 'Loading candles from Exness…' : 'Finding the areas…')}</p> : (
        <ul className="grid gap-3 p-3 md:grid-cols-2 2xl:grid-cols-4">
          {plans.markets.map((m) => <li key={m.id}><MarketCard m={m} on={m.id === selected} onSelect={() => onSelect(m.id)} /></li>)}
        </ul>
      )}
      <p className="border-t border-line px-4 py-2.5 text-xs text-dim"><strong className="text-ink">Use the areas to plan, not as a reason to trade.</strong> In a test on 180 days of public prices, a trade at an area reached a target as far away as its stop 45 times in 100. At a random price it was 47 times. More touches, longer candles, the trend or waiting for a confirming candle did not reliably help. The agent never trades an area by itself.</p>
    </section>
  );
}

function MarketCard({ m, on, onSelect }: { m: MarketPlan; on: boolean; onSelect: () => void }) {
  const nearest = (side: Area['side']) => m.areas.find((z) => z.side === side);
  return (
    <button aria-pressed={on} onClick={onSelect} className="flex size-full flex-col gap-3 rounded-xl border border-line bg-white/[.02] p-3.5 text-left transition hover:border-up/50 hover:bg-white/5 aria-pressed:border-up aria-pressed:bg-up/8">
      <span className="flex w-full items-center gap-2.5"><span aria-hidden className="grid size-7 place-items-center rounded-full text-[9px] font-bold text-ground" style={{ background: COLOR[m.id] }}>{m.id}</span><span className="font-semibold">{m.name}</span><span className="ml-auto font-mono text-sm">{priceText(m.price)}</span></span>
      <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {PLAN_LENGTHS.map((l) => { const [word, tone, Icon] = TREND[m.trends[l]]; return <span key={l} className={`inline-flex items-center gap-1 ${tone}`}><Icon aria-hidden className="size-3.5" />{l} {word}</span>; })}
        {m.rsi !== null && <span className="text-dim">RSI {Math.round(m.rsi)}</span>}
      </span>
      <Row z={nearest('SELL')} m={m} side="SELL" /><Row z={nearest('BUY')} m={m} side="BUY" />
    </button>
  );
}

function Row({ z, m, side }: { z: Area | undefined; m: MarketPlan; side: Area['side'] }) {
  const buy = side === 'BUY', tone = buy ? 'border-[#3df0a0] text-[#3df0a0]' : 'border-[#ff7ac6] text-[#ff7ac6]';
  if (!z) return <span className={`block border-l-2 pl-2.5 text-xs ${tone}`}>No {buy ? 'buy' : 'sell'} area near</span>;
  const edge = buy ? z.high : z.low, away = Math.abs(m.price - edge), inside = m.price >= z.low && m.price <= z.high;
  return (
    <span className={`block w-full border-l-2 pl-2.5 ${tone}`}>
      <span className="flex items-baseline gap-2"><span className="text-xs font-bold">{buy ? 'BUY' : 'SELL'}</span><span className="font-mono text-sm font-semibold">{priceText(z.low)} to {priceText(z.high)}</span></span>
      <span className="block text-xs text-dim">{inside ? <strong className="text-warn">Price is in it now</strong> : `${priceText(away, m.price)} away`}, {areaFacts(z)}</span>
      <span className="block font-mono text-xs text-dim">stop {priceText(z.stop)}{z.target !== null && ` · next area ${priceText(z.target)}${z.ratio ? ` · 1:${z.ratio.toFixed(1)}` : ''}`}</span>
    </span>
  );
}
