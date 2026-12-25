'use client';
import type { ComponentState } from '@agent/shared';
import Link from 'next/link';
import { LogList } from '../components/log-table';
import { useAgent } from '../components/session';

const STATE: Record<ComponentState, [string, string]> = {
  UP: ['Up', 'text-up'], DOWN: ['Down', 'text-down'], NOT_CONFIGURED: ['Not set up', 'text-dim'], PAUSED: ['Paused', 'text-warn'],
};

export default function OverviewPage() {
  const { account: a, trades, components, recent, settings } = useAgent().overview!;
  const money = (n: number | null) => n === null ? null
    : a.currency ? n.toLocaleString(undefined, { style: 'currency', currency: a.currency }) : n.toFixed(2);
  const pnlTone = !a.dailyPnl ? '' : a.dailyPnl > 0 ? 'text-up' : 'text-down';
  return (
    <>
      <h1 className="text-lg font-semibold">Overview</h1>
      <section className="panel mt-4" aria-label="Account">
        <div className="panel-title flex flex-wrap justify-between gap-x-4">
          <h2>Account</h2>
          <span className="font-normal text-dim">
            {a.environment === null ? 'No account connected' : a.environment === 'PAPER' ? 'Paper account (simulated)' : 'Exness demo account'}
          </span>
        </div>
        <dl className="grid grid-cols-2 gap-px bg-line sm:grid-cols-4">
          <Figure label="Balance" value={money(a.balance)} />
          <Figure label="Equity" value={money(a.equity)} />
          <Figure label="Available margin" value={money(a.freeMargin)} />
          <Figure label="Profit today" value={money(a.dailyPnl)} tone={pnlTone} />
          <Figure label="Closed trades" value={trades.total} />
          <Figure label="Winning" value={trades.winning} />
          <Figure label="Losing" value={trades.losing} />
          <Figure label="Open positions" value={`${trades.openPositions} of ${settings.risk.maxOpenTrades}`} />
        </dl>
      </section>
      <div className="mt-4 grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className="panel">
          <h2 className="panel-title">System status</h2>
          <ul className="divide-y divide-line">
            {components.map((c) => (
              <li key={c.id} className="grid grid-cols-[1fr_auto] gap-x-4 px-4 py-2">
                <span>{c.label}</span>
                <span className={`font-medium ${STATE[c.state][1]}`}>{STATE[c.state][0]}</span>
                <span className="text-xs text-dim">{c.detail}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="panel">
          <div className="panel-title flex justify-between"><h2>Recent activity</h2><Link className="font-normal text-dim hover:text-ink" href="/logs/">All logs</Link></div>
          <LogList logs={recent} />
        </section>
      </div>
    </>
  );
}

function Figure({ label, value, tone = '' }: { label: string; value: string | number | null; tone?: string }) {
  return (
    <div className="bg-panel px-4 py-3">
      <dt className="text-xs text-dim">{label}</dt>
      <dd className={`mt-0.5 font-mono text-lg ${value === null ? 'text-dim' : tone}`}>
        {value ?? <><span aria-hidden>–</span><span className="sr-only">No data</span></>}
      </dd>
    </div>
  );
}
