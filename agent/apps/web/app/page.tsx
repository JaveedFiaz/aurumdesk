'use client';
import type { Approval, MarketInterval, Position, Signal } from '@agent/shared';
import { ArrowRight, Check, CircleAlert, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { LogList } from '../components/log-table';
import { MarketChart } from '../components/market-chart';
import { RiskSummary } from '../components/risk-summary';
import { useAgent, useLive } from '../components/session';
import { entryText, eventText, Reasons, StopText, Trade } from '../components/signal';
import { Areas } from '../components/terminal/areas';
import { Count } from '../components/terminal/canvas';
import { movePlan, useMarkets, usePlans } from '../components/terminal/data';
import { Journal, Verdict } from '../components/terminal/decisions';
import { LiveChart } from '../components/terminal/live-chart';
import { Markets, Race } from '../components/terminal/markets';
import { Wheel } from '../components/terminal/wheel';
import { Performance, PositionTable, usePositions } from '../components/trades';
import { amount, Badge, NoData, STATE } from '../components/ui';
import { api, errorText } from '../lib/api';

export default function OverviewPage() {
  const { account: a, trades, components, recent, settings, signals: counts } = useAgent().overview!;
  const [marketId, setMarketId] = useState('BTC');
  const [interval, setInterval] = useState<MarketInterval>('1m');
  const { markets, source, error } = useMarkets(interval);
  const { plans: found, error: planError } = usePlans();
  const plans = useMemo(() => found && (found.source === source ? { ...found, markets: found.markets.map((p) => movePlan(p, markets?.find((m) => m.id === p.id))) } : found), [found, source, markets]);
  const { data, error: signalError } = useLive<{ signals: Signal[] }>('/signals?limit=7');
  const signals = data?.signals ?? null;
  const open = usePositions('open').data?.positions, closed = usePositions('closed').data?.positions, demoOpen = usePositions('open', 'DEMO').data?.positions, demoClosed = usePositions('closed', 'DEMO').data?.positions;
  const market = markets?.find((m) => m.id === marketId) ?? markets?.[0] ?? null;

  // The wheel steps through the latest decisions. A new signal, or a click, comes first.
  const [picked, setPicked] = useState<{ id: string; newest: string } | null>(null);
  const [playing, setPlaying] = useState(true);
  const newest = signals?.[0]?.id ?? '';
  const shown = signals?.find((s) => s.id === picked?.id && picked.newest === newest) ?? signals?.[0] ?? null;
  useEffect(() => {
    if (!playing || !signals || signals.length < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setTimeout(() => setPicked({ id: signals[(signals.findIndex((s) => s.id === shown?.id) + 1) % signals.length]!.id, newest }), 6000);
    return () => clearTimeout(t);
  }, [playing, signals, shown?.id, newest]);

  const mine = useMemo(() => (signals ?? []).filter((s) => s.direction && s.instrument === market?.instrument), [signals, market?.instrument]);
  const ours = useMemo(() => {
    const here = (list?: Position[]) => (list ?? []).filter((p) => p.name === market?.instrument), real = [...here(demoOpen), ...here(demoClosed)];
    // The trade on the Exness demo account and its paper twin would lie on top of each other.
    return settings.demoOrders || here(demoOpen).length ? [...real, ...here(open).filter((p) => !real.some((r) => r.direction === p.direction && !r.closedAt))] : [...here(open), ...here(closed)];
  }, [open, closed, demoOpen, demoClosed, settings.demoOrders, market?.instrument]);
  const none = a.environment === null ? 'No account connected' : a.environment === 'PAPER' ? 'Paper account' : 'Exness demo account';
  const money = (n: number | null, sign = false) => (n === null ? <NoData /> : <Count value={n} format={(v) => amount(v, a.currency, sign)} />);
  return (
    <>
      <h1 className="sr-only">Overview</h1>
      <section className="panel readouts grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6" aria-label="Account">
        <Readout label="balance" note={none}>{money(a.balance)}</Readout>
        <Readout label="equity" note={none}>{money(a.equity)}</Readout>
        <Readout label="profit today" note={none} tone={a.dailyPnl === null ? '' : a.dailyPnl < 0 ? 'text-down' : 'text-up'}>{money(a.dailyPnl, true)}</Readout>
        <Readout label="open positions" note={`${settings.risk.maxOpenTrades} allowed at once`} tone="text-up"><Count value={trades.openPositions} /></Readout>
        <Readout label="signals received" note="tests not counted"><Count value={counts.total} /></Readout>
        <Readout label="blocked by checks" note="tests not counted" tone="text-down"><Count value={counts.blocked} /></Readout>
      </section>
      <Waiting />

      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <section className="panel grid-lines overflow-hidden" aria-label="Agent wheel">
          <div className="panel-title border-0!"><h2>Agent wheel</h2><span className="ml-auto font-mono text-xs font-normal text-up">{markets ? `${markets.length} markets, live` : error || 'connecting'}</span></div>
          <div className="px-2 pb-3 sm:px-4"><Wheel markets={markets} signal={shown} onMarket={setMarketId} /></div>
        </section>
        <div className="grid content-start gap-3"><Markets markets={markets} selected={marketId} onSelect={setMarketId} error={error} /><Race markets={markets} /></div>
      </div>

      {/* The public chart only stands in while Exness prices are missing. */}
      <div className={`mt-3 grid gap-3 ${source === 'BINANCE' ? 'xl:grid-cols-2' : ''}`}>
        {source === 'BINANCE' && <MarketChart />}
        <LiveChart market={market} plan={(plans?.source === source && plans?.markets.find((m) => m.id === market?.id)) || null} interval={interval} onInterval={setInterval} source={source} signals={mine} trades={ours} error={error} />
      </div>
      <Areas plans={plans} error={planError} selected={market?.id ?? ''} onSelect={(id) => { setMarketId(id); document.querySelector('[aria-label="Live candles"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }} />

      <div className="mt-3 grid gap-3 lg:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.1fr)]">
        <Verdict signal={shown} />
        <Journal signals={signals} shown={shown} onShow={(id) => { setPicked({ id, newest }); setPlaying(false); }} playing={playing} onPlay={() => setPlaying(!playing)} error={signalError} />
        <Panel title="Performance" href="/history/" className="lg:col-span-2 xl:col-span-1"><Performance /><div className="border-t border-line"><PositionTable state="open" limit={3} /></div></Panel>
      </div>

      <div className="mt-3 grid items-start gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1.6fr)]">
        <Panel title="Risk management" href="/risk/" link="Change"><RiskSummary /></Panel>
        <Panel title="System status">
          <ul className="divide-y divide-line">
            {components.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-4 px-4 py-2">
                <span className="min-w-0"><span className="block font-medium">{c.label}</span><span className="font-mono text-xs text-dim">{c.detail}</span></span>
                <Badge tone={STATE[c.state][1]}>{STATE[c.state][0]}</Badge>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Recent activity" href="/logs/" className="md:col-span-2 xl:col-span-1"><LogList logs={recent.slice(0, 7)} /></Panel>
      </div>
    </>
  );
}

const Readout = ({ label, note, tone = '', children }: { label: string; note: string; tone?: string; children: ReactNode }) => (
  <div className="px-5 py-3.5"><p className="font-mono text-xs text-dim">{label}</p><p className={`text-2xl font-bold tabular-nums ${tone}`}>{children}</p><p className="font-mono text-[11px] text-dim">{note}</p></div>
);

function Panel({ title, href, link = 'View all', className = '', children }: { title: string; href?: string; link?: string; className?: string; children: ReactNode }) {
  return (
    <section className={`panel min-w-0 overflow-hidden ${className}`} aria-label={title}>
      <div className="panel-title"><h2>{title}</h2>{href && <Link href={href} aria-label={`${title}: ${link.toLowerCase()}`} className="ml-auto inline-flex min-h-9 items-center gap-1 text-sm font-medium text-sky hover:text-ink">{link}<ArrowRight aria-hidden className="size-4" /></Link>}</div>
      {children}
    </section>
  );
}

const Levels = ({ s }: { s: Signal }) => (
  <dl className="mt-2 grid grid-cols-3 gap-2 tabular-nums">
    {[['Entry', entryText(s)], ['Stop', <StopText key="stop" s={s} />], ['Target', s.takeProfit.join(', ') || 'none']].map(([k, v]) => <div key={String(k)} className="min-w-0"><dt className="text-xs text-dim">{k}</dt><dd className="font-medium break-words">{v}</dd></div>)}
  </dl>
);

function Waiting() {
  const { user, overview } = useAgent(), settings = overview!.settings;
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
    <section className={`mt-3 overflow-hidden rounded-xl border ${a ? 'border-warn/60 bg-linear-to-r from-warn/20 to-warn/5 shadow-[0_0_28px_-8px] shadow-warn/50' : 'panel'}`} aria-label="Trade approval">
      <div className={`flex items-center gap-2.5 px-5 text-base font-semibold ${a ? 'pt-2' : 'py-2.5'}`}><CircleAlert aria-hidden className={`size-5 ${a ? 'text-warn' : 'text-sky'}`} /><h2>Trade approval</h2>{data && !a && <span className="text-sm font-normal text-dim">Nothing needs your decision.</span>}
        {a && <Link href="/approvals/" aria-label="Open all waiting decisions" className="ml-auto inline-flex min-h-9 items-center text-sm font-medium text-warn hover:text-ink">{data!.approvals.length} waiting</Link>}
      </div>
      {(error || problem) && <p role="alert" className="px-5 pt-4 text-down">{problem || error}</p>}
      {a && (
        <div className="grid items-center gap-x-8 gap-y-3 px-5 pt-1 pb-4 md:grid-cols-[minmax(14rem,1fr)_minmax(0,1.6fr)_auto]">
          <div>{s ? <Trade s={s} /> : <span className="font-semibold">{eventText(a.update!)}</span>}{s && <Levels s={s} />}</div>
          <Reasons reasons={a.reasons} />
          <div className="flex gap-2 md:min-w-64">
            {simple && user.role !== 'VIEWER' ? (
              <>
                <button className="btn btn-good flex-1" disabled={busy} onClick={() => decide('approve')}><Check aria-hidden className="size-4" />Approve</button>
                <button className="btn btn-bad flex-1" disabled={busy} onClick={() => decide('reject')}><X aria-hidden className="size-4" />Reject</button>
              </>
            ) : <Link href="/approvals/" className="btn btn-primary flex-1">Review</Link>}
          </div>
          {simple && <p className="text-xs text-dim md:col-span-3">{settings.controls.newTradingEnabled ? 'After approval it is paper traded if every risk check passes.' : 'New trading is off, so approving only records your decision.'}</p>}
        </div>
      )}
    </section>
  );
}
