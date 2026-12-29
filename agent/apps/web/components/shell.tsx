'use client';
import type { SystemSettings } from '@agent/shared';
import { Bell, BriefcaseBusiness, CircleCheckBig, History, LayoutDashboard, LogOut, Menu, MonitorPlay, OctagonX, RadioTower, ScrollText, Settings, ShieldCheck, X, Zap, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, errorText, MODE_LABEL } from '../lib/api';
import { useAgent } from './session';
import { Dot, STATE, type Tone } from './ui';

const PAGES: { href: string; label: string; icon: LucideIcon }[] = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/signals/', label: 'Live signals', icon: Zap },
  { href: '/live/', label: 'Live stream', icon: MonitorPlay },
  { href: '/approvals/', label: 'Approvals', icon: CircleCheckBig },
  { href: '/positions/', label: 'Positions', icon: BriefcaseBusiness },
  { href: '/history/', label: 'Trade history', icon: History },
  { href: '/risk/', label: 'Risk management', icon: ShieldCheck },
  { href: '/sources/', label: 'Signal sources', icon: RadioTower },
  { href: '/logs/', label: 'System logs', icon: ScrollText },
  { href: '/settings/', label: 'Settings', icon: Settings },
];

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { overview, problem, live } = useAgent();
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col overflow-y-auto border-r border-line/60 bg-ground/50 lg:flex"><Navigation /></aside>
      <div className="flex min-h-dvh min-w-0 flex-col">
        <TopBar />
        {(problem || !live) && overview && (
          <p role="status" className="mx-4 mt-3 rounded-xl bg-warn/12 px-4 py-2.5 text-warn lg:mx-6">
            {problem ? `${problem} The figures below may be out of date.` : 'Live updates are reconnecting. Figures refresh every 10 seconds.'}
          </p>
        )}
        {overview?.settings.controls.emergencyStop && (
          <p role="status" className="mx-4 mt-3 rounded-xl border border-down/50 bg-down/15 px-4 py-2.5 font-semibold lg:mx-6">Emergency stop is active. No new trades can open.</p>
        )}
        {overview?.settings.controls.dailyLockUntil && (
          <p role="status" className="mx-4 mt-3 rounded-xl border border-down/50 bg-down/15 px-4 py-2.5 font-semibold lg:mx-6">Daily loss limit reached. New trading is locked. <Link href="/risk/" className="underline">See Risk management</Link></p>
        )}
        <main className="flex-1 p-3 lg:p-4">
          {overview ? children : <p className="text-dim" role="status">{problem ?? 'Loading…'}</p>}
        </main>
        {/* The key clears an old error message on the next page. */}
        <Controls key={path} />
      </div>
    </div>
  );
}

function Navigation({ onLeave }: { onLeave?: () => void }) {
  const path = usePathname();
  const { user, overview, signOut } = useAgent();
  const parts = overview?.components.filter((c) => ['database', 'redis', 'worker'].includes(c.id)) ?? [];
  const down = parts.filter((c) => c.state === 'DOWN');
  return (
    <>
      <div className="flex items-center gap-3 px-5 pt-6 pb-5">
        <span className="grid size-10 place-items-center rounded-xl border border-up/50 bg-up/12 shadow-[0_0_22px_-6px] shadow-up">
          <svg aria-hidden viewBox="0 0 24 24" className="size-6 fill-none stroke-up" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 17l5-6 4 3 7-9M15 5h5v5" /></svg>
        </span>
        <p className="text-lg leading-tight font-bold tracking-tight">AurumDesk<span className="block text-sm font-medium text-dim">Trading agent</span></p>
      </div>
      <nav aria-label="Pages" className="flex flex-1 flex-col gap-1 px-3">
        {PAGES.map(({ href, label, icon: Icon }) => (
          <Link key={href} href={href} onClick={onLeave} aria-current={path === href ? 'page' : undefined}
            className="flex min-h-11 items-center gap-3 rounded-xl border border-transparent px-3 font-medium text-dim transition duration-300 ease-soft hover:translate-x-0.5 hover:bg-white/6 hover:text-ink active:scale-97 aria-[current]:border-up/30 aria-[current]:bg-linear-to-b aria-[current]:from-up/22 aria-[current]:to-up/8 aria-[current]:text-up aria-[current]:shadow-[inset_0_1px_1px_#ffffff33,0_6px_18px_-10px_#3ee6ff]">
            <Icon aria-hidden className="size-5 shrink-0" /><span className="flex-1">{label}</span>
            {href === '/approvals/' && !!overview?.openApprovals && <span className="badge bg-warn text-ground">{overview.openApprovals}</span>}
          </Link>
        ))}
      </nav>
      {overview && (
        <div className="panel mx-3 mt-4 px-4 py-3">
          <p className="flex items-center gap-2 font-semibold"><Dot tone={down.length ? 'down' : 'up'} />{down.length ? 'System problem' : 'System running'}</p>
          <p className="mt-0.5 text-xs text-dim">{down.length ? `${down.map((c) => c.label).join(', ')}: down` : MODE_LABEL[overview.settings.mode]}</p>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 px-5 py-3">
        <span className="truncate text-dim">{user.username}</span>
        <button className="inline-flex min-h-10 items-center gap-1.5 text-dim hover:text-ink" onClick={signOut}><LogOut aria-hidden className="size-4" />Sign out</button>
      </div>
    </>
  );
}

function TopBar() {
  const { overview } = useAgent();
  const drawer = useRef<HTMLDialogElement>(null);
  const find = (id: string) => overview?.components.find((c) => c.id === id);
  const worker = find('worker'), broker = find('exness'), telegram = find('telegram_account')?.state !== 'NOT_CONFIGURED' ? find('telegram_account') : find('telegram')?.state !== 'NOT_CONFIGURED' ? find('telegram') : find('telegram_account');
  const monitoring = overview?.settings.controls.monitoringEnabled;
  const [agent, tone]: [string, Tone] = !worker ? ['Connecting', 'dim'] : worker.state !== 'UP' ? ['Agent offline', 'down'] : monitoring ? ['Agent online', 'up'] : ['Monitoring paused', 'warn'];
  const waiting = overview?.openApprovals ?? 0;
  return (
    <header className="glass sticky top-0 z-20 flex min-h-16 items-center gap-2.5 border-b border-line/60 px-4 lg:px-6">
      <button className="icon-btn lg:hidden" aria-label="Open menu" onClick={() => drawer.current?.showModal()}><Menu aria-hidden className="size-5" /></button>
      <dialog ref={drawer} aria-label="Menu" onClick={(e) => { if (e.target === e.currentTarget) drawer.current?.close(); }}
        className="m-0 h-dvh max-h-none w-72 max-w-[85vw] border-r border-line bg-ground text-ink backdrop:bg-black/60 lg:hidden">
        <div className="flex min-h-full flex-col">
          <button className="icon-btn absolute top-5 right-4" aria-label="Close menu" onClick={() => drawer.current?.close()}><X aria-hidden className="size-5" /></button>
          <Navigation onLeave={() => drawer.current?.close()} />
        </div>
      </dialog>
      <p className="flex items-center gap-2 font-semibold whitespace-nowrap"><Dot tone={tone} />{agent}</p>
      <Clock />
      <div className="ml-auto flex items-center gap-2.5">
        {telegram && <Chip href="/sources/" label="Telegram" state={STATE[telegram.state]} title={telegram.detail} className="hidden md:flex" />}
        {broker && <Chip href="/settings/" label="Exness demo" state={broker.state === 'NOT_CONFIGURED' ? ['Not connected', 'warn'] : STATE[broker.state]} title={broker.detail} className="flex" />}
        <Link href="/approvals/" aria-label={waiting ? `Decisions waiting: ${waiting}` : 'No decisions waiting'} className="icon-btn relative max-sm:hidden">
          <Bell aria-hidden className="size-5" />{waiting > 0 && <span aria-hidden className="absolute -top-1 -right-1 grid h-5 min-w-5 place-items-center rounded-full bg-[#d32f3f] px-1 text-xs font-bold text-white">{waiting}</span>}
        </Link>
      </div>
    </header>
  );
}

const Chip = ({ href, label, state: [text, tone], title, className }: { href: string; label: string; state: [string, Tone]; title: string; className: string }) => (
  <Link href={href} title={title} className={`${className} min-h-11 items-center gap-2.5 rounded-full border border-white/12 bg-linear-to-b from-white/12 to-white/4 px-4 shadow-[inset_0_1px_1px_#ffffff40] transition duration-300 ease-soft hover:border-white/30 active:scale-95`}>
    <Dot tone={tone} /><span className="text-xs leading-tight font-semibold whitespace-nowrap">{label}<span className="block font-normal text-dim">{text}</span></span>
  </Link>
);

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return (
    <time dateTime={now.toISOString().slice(0, 19)} className="hidden pl-3 text-dim tabular-nums xl:block">
      {now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, {now.toLocaleTimeString(undefined, { hour12: false, timeZoneName: 'short' })}
    </time>
  );
}

function Controls() {
  const { overview, applySettings, user } = useAgent();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const c = overview?.settings.controls, risk = overview?.settings.risk;

  async function run(method: 'PUT' | 'POST', path: string, body?: unknown) {
    setBusy(true);
    setError('');
    try { applySettings(await api<SystemSettings>(method, path, body)); } catch (e) { setError(errorText(e)); }
    setBusy(false);
  }

  if (user.role === 'VIEWER') return null;
  return (
    <section aria-label="Trading controls" className="glass sticky bottom-0 z-20 border-t border-line/60 px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] lg:px-6">
      {error && <p role="alert" className="pb-2 text-down">{error}</p>}
      <div className="flex items-center gap-x-6 gap-y-2 max-sm:justify-between max-sm:gap-x-3">
        {risk && (
          <Link href="/risk/" aria-label="Limits" className="hidden items-center gap-3 text-dim hover:text-ink xl:flex">
            <ShieldCheck aria-hidden className="size-5 text-sky" />{Object.keys(risk.fixedLots).length ? <>Fixed size <b className="text-ink">{Object.entries(risk.fixedLots).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(', ')}</b></> : <>Risk per trade <b className="text-ink">{risk.riskPerTradePct}%</b></>}<span aria-hidden className="text-line">|</span>Daily loss limit <b className="text-ink">{risk.maxDailyLossPct}%</b>
          </Link>
        )}
        <div className="flex items-center gap-x-6 max-sm:gap-x-4 xl:ml-auto">
          <Toggle label="Monitoring" on={c?.monitoringEnabled} disabled={!c || busy} onChange={(v) => run('PUT', '/controls/monitoring', { enabled: v })} />
          <Toggle label="New trading" on={c?.newTradingEnabled} disabled={!c || busy} onChange={(v) => run('PUT', '/controls/new-trading', { enabled: v })} />
        </div>
        {/* The stop is never disabled and never asks twice. Releasing it does. */}
        {c?.emergencyStop
          ? <button className="btn border-down! text-down sm:ml-auto xl:ml-0" aria-label="Release emergency stop" onClick={() => dialog.current?.showModal()} disabled={user.role !== 'OWNER'}><span>Release<span className="max-sm:hidden"> emergency stop</span></span></button>
          : <button className="btn btn-stop min-h-11 sm:ml-auto xl:ml-0" aria-label="Emergency stop" onClick={() => run('POST', '/controls/emergency-stop')}><OctagonX aria-hidden className="size-5" /><span className="max-sm:hidden">Emergency stop</span><span className="sm:hidden">Stop</span></button>}
      </div>
      <dialog ref={dialog} aria-labelledby="release-title" className="panel m-auto w-[calc(100%-2rem)] max-w-md p-6 text-ink backdrop:bg-black/70">
        <h2 id="release-title" className="text-lg font-semibold">Release the emergency stop?</h2>
        <p className="mt-2 text-dim">New trading stays disabled until you turn it on yourself.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" autoFocus onClick={() => dialog.current?.close()}>Keep stopped</button>
          <button className="btn btn-bad" onClick={() => { dialog.current?.close(); void run('POST', '/controls/emergency-stop/release'); }}>Release</button>
        </div>
      </dialog>
    </section>
  );
}

function Toggle({ label, on, disabled, onChange }: { label: string; on?: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <button role="switch" aria-checked={!!on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className="flex min-h-11 items-center gap-2.5 text-left leading-tight font-medium disabled:opacity-60 max-sm:gap-2 max-sm:text-xs">
      <span className={`h-7 w-12 shrink-0 rounded-full p-0.5 shadow-[inset_0_2px_5px_#0007,inset_0_-1px_0_#ffffff2e] transition duration-300 ${on ? 'bg-[#1597ad] shadow-up/40' : 'bg-[#3b4c57]'}`}>
        <span className={`block size-6 rounded-full bg-linear-to-b from-white to-[#d5e6ec] shadow-[0_2px_6px_#0008] transition-transform duration-500 ease-spring ${on ? 'translate-x-5' : ''}`} />
      </span>
      {label}
    </button>
  );
}
