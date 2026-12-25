'use client';
import type { Overview, Position } from '@agent/shared';
import { useId } from 'react';
import { time } from '../lib/api';
import { useAgent, useLive } from './session';
import { Trade } from './signal';
import { amount, Badge, NoData, pnlTone } from './ui';

export const usePositions = (state: 'open' | 'closed') => useLive<{ positions: Position[] }>(`/positions?state=${state}`);

export function PositionTable({ state, limit = 500 }: { state: 'open' | 'closed'; limit?: number }) {
  const { data, error } = usePositions(state);
  const currency = useAgent().overview!.account.currency;
  const closed = state === 'closed';
  if (!data) return <p className="empty" role={error ? 'alert' : 'status'}>{error || 'Loading…'}</p>;
  if (!data.positions.length) return <p className="empty">{closed ? 'No closed trades yet.' : 'No open positions.'} Trades appear here once paper trading is built (Phase 7).</p>;
  return (
    <>
      {error && <p role="alert" className="px-5 pt-3 text-down">{error}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-left tabular-nums">
          <thead className="text-dim"><tr className="[&>th]:px-5 [&>th]:py-2.5 [&>th]:font-normal"><th>Trade</th><th>Lots</th><th>Entry</th><th>Stop</th><th>Target</th><th>Opened</th>{closed && <><th>Closed</th><th className="text-right">Result</th></>}</tr></thead>
          <tbody>
            {data.positions.slice(0, limit).map((p) => (
              <tr key={p.id} className="border-t border-line/60 [&>td]:px-5 [&>td]:py-3 [&>td]:whitespace-nowrap">
                <td><Trade s={{ instrument: p.symbol, direction: p.direction }} /> <Badge tone="info">{p.environment === 'PAPER' ? 'Paper' : 'Demo'}</Badge></td>
                <td>{closed ? p.volumeOpened : p.volumeOpen}</td><td>{p.entryPrice}</td><td>{p.stopLoss ?? 'none'}</td><td>{p.takeProfit.join(', ') || 'none'}</td><td className="text-dim">{time(p.openedAt)}</td>
                {closed && <><td className="text-dim">{time(p.closedAt!)}</td><td className={`text-right font-semibold ${pnlTone(p.realizedPnl)}`}>{amount(p.realizedPnl, currency, true)}</td></>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Results of closed trades only. Nothing is estimated. */
export function Performance({ trades: t }: { trades: Overview['trades'] }) {
  const { data } = usePositions('closed');
  const currency = useAgent().overview!.account.currency;
  const rate = t.total ? Math.round((t.winning / t.total) * 100) : null;
  let sum = 0;
  const curve = [0, ...[...(data?.positions ?? [])].reverse().map((p) => (sum += p.realizedPnl))];
  return (
    <div className="flex flex-wrap items-center gap-6 p-5">
      <div className="relative grid size-28 shrink-0 place-items-center">
        <svg aria-hidden viewBox="0 0 100 100" className="absolute inset-0 -rotate-90 fill-none" strokeWidth="9" strokeLinecap="round">
          <circle cx="50" cy="50" r="44" className="stroke-white/10" />
          {!!rate && <circle cx="50" cy="50" r="44" pathLength="100" strokeDasharray={`${rate} 100`} className="stroke-up" />}
        </svg>
        <p className="text-center"><span className="block text-2xl font-bold tabular-nums">{rate === null ? <NoData /> : `${rate}%`}</span><span className="text-xs text-dim">Win rate</span></p>
      </div>
      <dl className="grid min-w-32 flex-1 grid-cols-[1fr_auto] [&>dd]:text-right gap-x-4 gap-y-1.5 tabular-nums">
        <dt className="text-dim">Closed trades</dt><dd className="font-semibold">{t.total}</dd>
        <dt className="text-dim">Winning</dt><dd className="font-semibold text-up">{t.winning}</dd>
        <dt className="text-dim">Losing</dt><dd className="font-semibold text-down">{t.losing}</dd>
        <dt className="text-dim">Result</dt><dd className={`font-semibold ${pnlTone(sum)}`}>{t.total && data ? amount(sum, currency, true) : <NoData />}</dd>
      </dl>
      {curve.length > 2 && <Curve values={curve} />}
    </div>
  );
}

function Curve({ values }: { values: number[] }) {
  const fill = useId();
  const min = Math.min(...values), span = Math.max(...values) - min || 1;
  const points = values.map((v, i) => `${((i / (values.length - 1)) * 300).toFixed(1)},${(76 - ((v - min) / span) * 70).toFixed(1)}`).join(' L');
  const color = values.at(-1)! >= 0 ? 'text-up' : 'text-down';
  return (
    <svg role="img" aria-label="Total result after each closed trade" viewBox="0 0 300 80" preserveAspectRatio="none" className={`h-24 w-full ${color}`}>
      <defs><linearGradient id={fill} x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".4" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
      <path d={`M0,80 L${points} L300,80Z`} fill={`url(#${fill})`} />
      <path d={`M${points}`} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}
