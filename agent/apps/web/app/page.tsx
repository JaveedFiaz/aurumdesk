'use client';
import type { Approval, Signal } from '@agent/shared';
import { Activity, ArrowRight, BriefcaseBusiness, ChartColumn, Check, CircleAlert, Landmark, RadioTower, Server, ShieldCheck, TrendingUp, Wallet, X, Zap, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { LogList } from '../components/log-table';
import { MarketChart } from '../components/market-chart';
import { RiskSummary } from '../components/risk-summary';
import { useAgent, useLive } from '../components/session';
import { entryText, eventText, Origin, Reasons, Status, Trade } from '../components/signal';
import { Performance, PositionTable } from '../components/trades';
import { amount, Badge, NoData, STATE } from '../components/ui';
import { api, errorText, time } from '../lib/api';

export default function OverviewPage() {
  const { account: a, trades, components, recent, settings } = useAgent().overview!;
  const none = a.environment === null ? 'No account connected' : a.environment === 'PAPER' ? 'Paper account' : 'Exness demo account';
  const money = (n: number | null, sign = false) => (n === null ? null : amount(n, a.currency, sign));
  return (
    <>
      <h1 className="sr-only">Overview</h1>
      <section className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4" aria-label="Account">
        <Figure icon={Wallet} look="from-[#2466ea] to-[#112f86]" label="Balance" value={money(a.balance)} note={none} />
        <Figure icon={Landmark} look="from-[#0c7f6d] to-[#07413f]" label="Equity" value={money(a.equity)} note={a.freeMargin === null ? none : `${money(a.freeMargin)} available`} />
        <Figure icon={TrendingUp} look="from-[#7c3fe0] to-[#3c1b85]" label="Profit today" value={money(a.dailyPnl, true)} note={none} />
        <Figure icon={BriefcaseBusiness} look="from-[#b85c0a] to-[#5f2b06]" label="Open positions" value={`${trades.openPositions}`} note={`${settings.risk.maxOpenTrades} allowed at once`} />
      </section>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
        <MarketChart />
        <div className="grid content-start gap-4 md:grid-cols-2 xl:grid-cols-1"><Waiting /><LiveSignals /></div>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1.05fr)_minmax(0,.95fr)]">
        <Panel icon={BriefcaseBusiness} title="Open positions" href="/positions/" className="md:col-span-2 xl:col-span-1"><PositionTable state="open" limit={4} /></Panel>
        <Panel icon={ChartColumn} title="Performance" href="/history/"><Performance trades={trades} /></Panel>
        <Panel icon={ShieldCheck} title="Risk management" href="/risk/" link="Change"><RiskSummary /></Panel>
      </div>

      <div className="mt-4 grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Panel icon={Server} title="System status">
          <ul className="divide-y divide-line/60">
            {components.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-4 px-5 py-2.5">
                <span className="min-w-0"><span className="block font-medium">{c.label}</span><span className="text-xs text-dim">{c.detail}</span></span>
                <Badge tone={STATE[c.state][1]}>{STATE[c.state][0]}</Badge>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel icon={Activity} title="Recent activity" href="/logs/"><LogList logs={recent.slice(0, 7)} /></Panel>
      </div>
    </>
  );
}

function Figure({ icon: Icon, look, label, value, note }: { icon: LucideIcon; look: string; label: string; value: string | null; note: string }) {
  return (
    <div className={`flex items-center gap-4 rounded-2xl border border-white/15 bg-linear-to-br p-4 shadow-lg shadow-black/30 lg:p-5 ${look}`}>
      <span className="grid size-13 shrink-0 place-items-center rounded-2xl bg-white/15 shadow-[inset_0_1px_0_#ffffff40] max-sm:hidden"><Icon aria-hidden className="size-7" /></span>
      <div className="min-w-0"><p className="text-white/90">{label}</p><p className="text-xl font-bold tracking-tight tabular-nums sm:text-2xl">{value ?? <NoData />}</p><p className="text-xs text-white/85">{note}</p></div>
    </div>
  );
}

function Panel({ icon: Icon, title, href, link = 'View all', className = '', children }: { icon: LucideIcon; title: string; href?: string; link?: string; className?: string; children: ReactNode }) {
  return (
    <section className={`panel min-w-0 overflow-hidden ${className}`} aria-label={title}>
      <div className="panel-title"><Icon aria-hidden className="size-5 text-sky" /><h2>{title}</h2>
        {href && <Link href={href} aria-label={`${title}: ${link.toLowerCase()}`} className="ml-auto inline-flex min-h-9 items-center gap-1 text-sm font-medium text-sky hover:text-ink">{link}<ArrowRight aria-hidden className="size-4" /></Link>}
      </div>
      {children}
    </section>
  );
}

function LiveSignals() {
  const { data, error } = useLive<{ signals: Signal[] }>('/signals?limit=3');
  return (
    <Panel icon={Zap} title="Latest signals" href="/signals/">
      {error && <p role="alert" className="px-5 pt-4 text-down">{error}</p>}
      {data?.signals.length === 0 && <div className="empty"><RadioTower aria-hidden className="mx-auto mb-2 size-7" />No signals yet. <Link href="/sources/" className="text-sky underline">Connect Telegram</Link></div>}
      <ul className="divide-y divide-line/60">
        {data?.signals.map((s) => (
          <li key={s.id} className="px-5 py-3">
            <div className="flex items-center justify-between gap-3"><Trade s={s} /><Status status={s.status} /></div>
            <Levels s={s} />
            <p className="mt-1 text-xs text-dim"><Origin s={s} />, {time(s.signalledAt)}</p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

const Levels = ({ s }: { s: Signal }) => (
  <dl className="mt-2 grid grid-cols-3 gap-2 tabular-nums">
    {[['Entry', entryText(s)], ['Stop', s.stopLoss ?? 'none'], ['Target', s.takeProfit.join(', ') || 'none']].map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-xs text-dim">{k}</dt><dd className="font-medium break-words">{v}</dd></div>)}
  </dl>
);

function Waiting() {
  const { user } = useAgent();
  const { data, error, reload } = useLive<{ approvals: Approval[] }>('/approvals');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const a = data?.approvals[0], s = a?.signal;
  // Only a complete new trade can be decided here. Corrections and updates need the full page.
  const simple = s && !a.reasons.some((r) => r.level === 'FIX' || r.level === 'REJECT');

  async function decide(what: 'approve' | 'reject') {
    setBusy(true);
    setProblem('');
    try { await api('POST', `/approvals/${a!.id}/${what}`, what === 'approve' ? { version: s!.version } : undefined); } catch (e) { setProblem(errorText(e)); }
    await reload();
    setBusy(false);
  }
  return (
    <section className={`overflow-hidden rounded-2xl border ${a ? 'border-warn/50 bg-linear-to-br from-[#5b3208] to-[#24160c] shadow-[0_0_28px_-10px] shadow-warn/60' : 'panel'}`} aria-label="Trade approval">
      <div className="panel-title border-white/10!"><CircleAlert aria-hidden className={`size-5 ${a ? 'text-warn' : 'text-sky'}`} /><h2>Trade approval</h2>
        {a && <Link href="/approvals/" aria-label="Open all waiting decisions" className="ml-auto inline-flex min-h-9 items-center text-sm font-medium text-warn hover:text-ink">{data!.approvals.length} waiting</Link>}
      </div>
      {(error || problem) && <p role="alert" className="px-5 pt-4 text-down">{problem || error}</p>}
      {data && !a && <p className="empty">Nothing needs your decision.</p>}
      {a && (
        <div className="space-y-3 px-5 py-4">
          <div>{s ? <Trade s={s} /> : <span className="font-semibold">{eventText(a.update!)}</span>}{s && <Levels s={s} />}</div>
          <Reasons reasons={a.reasons} />
          <div className="flex gap-2">
            {simple && user.role !== 'VIEWER' ? (
              <>
                <button className="btn btn-good flex-1" disabled={busy} onClick={() => decide('approve')}><Check aria-hidden className="size-4" />Approve</button>
                <button className="btn btn-bad flex-1" disabled={busy} onClick={() => decide('reject')}><X aria-hidden className="size-4" />Reject</button>
              </>
            ) : <Link href="/approvals/" className="btn btn-primary flex-1">Review</Link>}
          </div>
          {simple && <p className="text-xs text-dim">Approving records your decision. No trade is placed yet.</p>}
        </div>
      )}
    </section>
  );
}
