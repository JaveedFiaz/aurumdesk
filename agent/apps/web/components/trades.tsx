'use client';
import type { PaperView, Position, Replay, WaitingOrder } from '@agent/shared';
import { useId, useState } from 'react';
import { api, errorText, time } from '../lib/api';
import { useAgent, useLive } from './session';
import { Trade } from './signal';
import { amount, Badge, NoData, pnlTone } from './ui';

export type Environment = Position['environment'];
export const usePositions = (state: 'open' | 'closed', environment: Environment = 'PAPER') => useLive<{ positions: Position[] }>(`/positions?state=${state}&environment=${environment}`, 'trades');
const CLOSED_BY: Record<string, string> = { STOP: 'Stop loss', BREAKEVEN: 'Stop at breakeven or better', TARGET: 'Target', MESSAGE: 'Channel message', OWNER: 'Closed by you', MARGIN: 'Account ran out of money' };
const HEAD = '[&>th]:px-5 [&>th]:py-2.5 [&>th]:font-normal', ROW = 'border-t border-line/60 [&>td]:px-5 [&>td]:py-3 [&>td]:whitespace-nowrap';

/** Asks once more on the button itself, then acts. */
function ConfirmButton({ label, sure, onConfirm }: { label: string; sure: string; onConfirm: () => Promise<unknown> }) {
  const [step, setStep] = useState<'idle' | 'sure' | 'busy'>('idle'), [error, setError] = useState('');
  async function act() {
    if (step === 'idle') return setStep('sure');
    setStep('busy');
    try { await onConfirm(); } catch (e) { setError(errorText(e)); }
    setStep('idle');
  }
  return <><button className={`btn ${step === 'idle' ? '' : 'btn-bad'}`} disabled={step === 'busy'} onClick={act} onBlur={() => step === 'sure' && setStep('idle')}>{step === 'idle' ? label : step === 'sure' ? sure : 'Please wait…'}</button>{error && <span role="alert" className="block text-xs text-down">{error}</span>}</>;
}

export function PositionTable({ state, limit = 500, environment }: { state: 'open' | 'closed'; limit?: number; environment?: Environment }) {
  const { data, error } = usePositions(state, environment);
  const { overview, figures, user } = useAgent();
  const currency = overview!.account.currency, closed = state === 'closed';
  if (!data) return <p className="empty" role={error ? 'alert' : 'status'}>{error || 'Loading…'}</p>;
  if (!data.positions.length) return <p className="empty">{environment === 'DEMO' ? closed ? 'No closed trades on the demo account yet.' : 'Nothing is open on the demo account.' : closed ? 'No closed trades yet.' : 'No open positions.'}</p>;
  return (
    <>
      {error && <p role="alert" className="px-5 pt-3 text-down">{error}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-left tabular-nums">
          <thead className="text-dim"><tr className={HEAD}><th>Trade</th><th className="text-right">Result</th><th>Lots</th><th>Entry</th>{!closed && <th>Price now</th>}<th>Stop</th><th>Target</th><th>Opened</th>{closed && <><th>Closed</th><th>Closed by</th></>}{!closed && <th><span className="sr-only">Action</span></th>}</tr></thead>
          <tbody>
            {data.positions.slice(0, limit).map((p) => {
              const now = figures[p.id] ?? p, result = closed ? p.realizedPnl : now.openPnl === null ? null : now.openPnl + p.realizedPnl;
              return (
                <tr key={p.id} className={ROW}>
                  <td><Trade s={{ instrument: p.name ?? p.symbol, direction: p.direction }} /> <Badge tone="info">{p.environment === 'PAPER' ? 'Paper' : 'Demo'}</Badge>{p.estimated && <> <Badge tone="dim">Estimated prices</Badge></>}{p.source && <span className="block text-xs text-dim">{p.source}</span>}</td>
                  <td className={`text-right font-semibold ${pnlTone(result ?? 0)}`}>{result === null ? <NoData /> : amount(result, currency, true)}</td>
                  <td>{closed ? p.volumeOpened : p.volumeOpen}</td><td>{p.entryPrice}</td>{!closed && <td>{now.price ?? <NoData />}</td>}<td>{p.stopLoss ?? 'none'}</td><td>{p.takeProfit.join(', ') || 'none'}</td><td className="text-dim">{time(p.openedAt)}</td>
                  {closed && <><td className="text-dim">{time(p.closedAt!)}</td><td className="text-dim">{CLOSED_BY[p.closeReason ?? ''] ?? <NoData />}</td></>}
                  {!closed && <td className="text-right">{user.role !== 'VIEWER' && <ConfirmButton label="Close" sure="Close now?" onConfirm={() => api('POST', `/positions/${p.id}/close`)} />}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function WaitingOrders() {
  const { data, error } = useLive<{ orders: WaitingOrder[] }>('/orders', 'trades');
  const { user } = useAgent();
  if (!data) return <p className="empty" role={error ? 'alert' : 'status'}>{error || 'Loading…'}</p>;
  if (!data.orders.length) return <p className="empty">No orders are waiting for their price.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left tabular-nums">
        <thead className="text-dim"><tr className={HEAD}><th>Order</th><th>Lots</th><th>Entry</th><th>Price now</th><th>Stop</th><th>Target</th><th>Valid until</th><th><span className="sr-only">Action</span></th></tr></thead>
        <tbody>
          {data.orders.map((o) => (
            <tr key={o.id} className={ROW}>
              <td><Trade s={{ instrument: o.name ?? o.symbol, direction: o.direction }} /> <Badge tone="info">Paper {o.type.toLowerCase()}</Badge></td><td>{o.volume}</td><td>{o.price}</td><td>{o.market ?? <NoData />}</td><td>{o.stopLoss}</td><td>{o.takeProfit.join(', ')}</td><td className="text-dim">{o.expiresAt ? time(o.expiresAt) : <NoData />}</td>
              <td className="text-right">{user.role !== 'VIEWER' && <ConfirmButton label="Cancel" sure="Cancel order?" onConfirm={() => api('POST', `/orders/${o.id}/cancel`)} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Results of closed paper trades. */
export function Performance({ full = false }: { full?: boolean }) {
  const { data: view, error } = useLive<PaperView>('/paper', 'trades');
  const { data } = usePositions('closed');
  const p = view?.performance, currency = view?.account?.currency ?? null;
  if (!p) return <p className="empty" role={error ? 'alert' : 'status'}>{error || 'Loading…'}</p>;
  const rate = p.trades ? Math.round((p.winning / p.trades) * 100) : null;
  let sum = 0;
  const curve = [0, ...[...(data?.positions ?? [])].reverse().map((x) => (sum += x.realizedPnl))];
  const money = (n: number | null, sign = false) => (n === null ? <NoData /> : amount(n, currency, sign));
  const more: [string, React.ReactNode][] = [
    ['Average win', money(p.averageWin, true)], ['Average loss', money(p.averageLoss, true)], ['Won for each 1 lost', p.profitFactor?.toFixed(2) ?? <NoData />], ['Largest fall', p.trades ? `${money(p.maxDrawdown)} (${p.maxDrawdownPct.toFixed(1)}%)` : <NoData />],
    ['Average result against risk', p.averageR === null ? <NoData /> : `${p.averageR > 0 ? '+' : ''}${p.averageR.toFixed(2)} × risk`], ['Average time open', p.averageHours === null ? <NoData /> : p.averageHours < 1 ? `${Math.round(p.averageHours * 60)} min` : `${p.averageHours.toFixed(1)} h`], ['Commission', money(p.commission)], ['Overnight cost', money(p.swap)],
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-6 p-5">
        <div className="relative grid size-28 shrink-0 place-items-center">
          <svg aria-hidden viewBox="0 0 100 100" className="absolute inset-0 -rotate-90 fill-none" strokeWidth="9" strokeLinecap="round">
            <circle cx="50" cy="50" r="44" className="stroke-white/10" />
            {!!rate && <circle cx="50" cy="50" r="44" pathLength="100" strokeDasharray={`${rate} 100`} className="stroke-up" />}
          </svg>
          <p className="text-center"><span className="block text-2xl font-bold tabular-nums">{rate === null ? <NoData /> : `${rate}%`}</span><span className="text-xs text-dim">Win rate</span></p>
        </div>
        <dl className="grid min-w-32 flex-1 grid-cols-[1fr_auto] [&>dd]:text-right gap-x-4 gap-y-1.5 tabular-nums">
          <dt className="text-dim">Closed trades</dt><dd className="font-semibold">{p.trades}</dd>
          <dt className="text-dim">Winning</dt><dd className="font-semibold text-up">{p.winning}</dd>
          <dt className="text-dim">Losing</dt><dd className="font-semibold text-down">{p.losing}</dd>
          <dt className="text-dim">Result</dt><dd className={`font-semibold ${pnlTone(p.net)}`}>{p.trades ? money(p.net, true) : <NoData />}</dd>
        </dl>
        {curve.length > 2 && <Curve values={curve} />}
      </div>
      {full && (
        <div className="grid gap-x-10 border-t border-line px-5 py-4 md:grid-cols-2">
          <dl className="grid grid-cols-[1fr_auto] content-start gap-x-4 gap-y-1.5 tabular-nums [&>dd]:text-right [&>dd]:font-semibold">{more.map(([k, v]) => <div key={k} className="contents"><dt className="text-dim">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>)}</dl>
          <ul className="mt-4 space-y-1.5 tabular-nums md:mt-0">{p.markets.map((m) => <li key={m.name} className="flex justify-between gap-4"><span>{m.name} <span className="text-dim">{m.winning} of {m.trades} won</span></span><span className={`font-semibold ${pnlTone(m.net)}`}>{money(m.net, true)}</span></li>)}</ul>
        </div>
      )}
      <p className="border-t border-line px-5 py-2.5 text-xs text-dim">Simulated paper trades, not real trading results.{view.earlier > 0 && ` ${view.earlier} earlier paper ${view.earlier === 1 ? 'account is' : 'accounts are'} not counted.`}</p>
    </>
  );
}

const OUTCOME = { TRADED: 'Traded', NOT_FILLED: 'No entry', BLOCKED: 'Not traded' } as const;
export function Replays() {
  const { data, error } = useLive<{ replays: Replay[] }>('/replays', 'trades');
  if (!data) return <p className="empty" role={error ? 'alert' : 'status'}>{error || 'Loading…'}</p>;
  if (!data.replays.length) return <p className="empty">Open a signal in Live signals and choose &ldquo;Replay on past prices&rdquo; to see how the agent would have handled it.</p>;
  return (
    <ul className="divide-y divide-line">
      {data.replays.map((r) => (
        <li key={r.id} className="px-5 py-3.5">
          <details>
            <summary className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1"><Trade s={{ instrument: r.instrument, direction: r.direction }} /><span className="text-dim tabular-nums">{time(r.from)}</span>
              <Badge tone={r.status === 'FAILED' ? 'down' : r.result?.outcome === 'TRADED' ? 'up' : 'dim'}>{r.status === 'WAITING' ? 'Loading prices' : r.status === 'FAILED' ? 'Failed' : OUTCOME[r.result!.outcome]}</Badge>
              {r.result?.net != null && <span className={`ml-auto font-semibold tabular-nums ${pnlTone(r.result.net)}`}>{amount(r.result.net, r.currency, true)}{r.result.open && ', still open'}</span>}</summary>
            {r.error && <p className="mt-2 text-down">{r.error}</p>}
            {r.status === 'WAITING' && <p className="mt-2 text-dim">The prices come from MetaTrader 5, so your PC must be connected.</p>}
            <ol className="mt-2 space-y-1">{r.result?.steps.map((s, i) => <li key={i}><span className="text-dim tabular-nums">{time(s.at)}</span> {s.text}</li>)}</ol>
          </details>
        </li>
      ))}
    </ul>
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
