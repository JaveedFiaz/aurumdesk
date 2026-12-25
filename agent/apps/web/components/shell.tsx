'use client';
import type { SystemSettings } from '@agent/shared';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useRef, useState, type ReactNode } from 'react';
import { api, errorText, MODE_LABEL } from '../lib/api';
import { useAgent } from './session';

const PAGES = [
  { href: '/', label: 'Overview' },
  { href: '/signals/', label: 'Signal feed' },
  { href: '/approvals/', label: 'Approvals' },
  { label: 'Open positions', phase: 7 },
  { href: '/sources/', label: 'Signal sources' },
  { href: '/risk/', label: 'Risk limits' },
  { label: 'Trade history', phase: 7 },
  { href: '/logs/', label: 'System logs' },
  { href: '/settings/', label: 'Settings' },
];

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { user, overview, problem, live, signOut } = useAgent();
  const mode = overview?.settings.mode;
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[13rem_1fr]">
      <aside className="border-line max-lg:border-b lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:border-r">
        <div className="flex items-center justify-between px-4 py-3 lg:block lg:py-4">
          <p className="font-semibold">AurumDesk Agent</p>
          <p className="text-dim">{mode ? MODE_LABEL[mode] : '…'}</p>
        </div>
        <nav aria-label="Pages" className="flex gap-1 overflow-x-auto px-2 pb-2 lg:flex-1 lg:flex-col">
          {PAGES.map((p) => p.href ? (
            <Link key={p.label} href={p.href} aria-current={path === p.href ? 'page' : undefined}
              className="rounded px-2.5 py-2 whitespace-nowrap text-dim hover:text-ink aria-[current]:bg-raised aria-[current]:text-ink">
              {p.label}{p.href === '/approvals/' && !!overview?.openApprovals && <span className="ml-2 rounded bg-warn px-1.5 font-medium text-ground">{overview.openApprovals}</span>}
            </Link>
          ) : (
            <span key={p.label} className="flex justify-between gap-3 px-2.5 py-2 whitespace-nowrap text-dim/80 max-lg:hidden">
              {p.label}<span className="text-xs leading-5">Phase {p.phase}</span>
            </span>
          ))}
        </nav>
        <div className="hidden items-center justify-between border-t border-line px-4 py-3 lg:flex">
          <span className="truncate text-dim">{user.username}</span>
          <button className="hover:underline" onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <div className="min-w-0">
        {/* The key clears an old error message on the next page. */}
        <Controls key={path} />
        {(problem || !live) && overview && (
          <p role="status" className="border-b border-line bg-raised px-4 py-2 text-warn lg:px-6">
            {problem ? `${problem} The figures below may be out of date.` : 'Live updates are reconnecting. Figures refresh every 10 seconds.'}
          </p>
        )}
        <main className="p-4 lg:p-6">
          {overview ? children : <p className="text-dim" role="status">{problem ?? 'Loading…'}</p>}
        </main>
        <button className="mx-4 mb-6 text-dim underline lg:hidden" onClick={signOut}>Sign out {user.username}</button>
      </div>
    </div>
  );
}

function Controls() {
  const { overview, applySettings, user } = useAgent();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const c = overview?.settings.controls;

  async function run(method: 'PUT' | 'POST', path: string, body?: unknown) {
    setBusy(true);
    setError('');
    try { applySettings(await api<SystemSettings>(method, path, body)); } catch (e) { setError(errorText(e)); }
    setBusy(false);
  }

  if (user.role === 'VIEWER') return null;
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-ground px-4 py-2.5 lg:px-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Toggle label="Monitoring" on={c?.monitoringEnabled} disabled={!c || busy} onChange={(v) => run('PUT', '/controls/monitoring', { enabled: v })} />
        <Toggle label="New trading" on={c?.newTradingEnabled} disabled={!c || busy} onChange={(v) => run('PUT', '/controls/new-trading', { enabled: v })} />
        {/* The stop is never disabled and never asks twice. Releasing it does. */}
        {c?.emergencyStop
          ? <button className="btn ml-auto border-down text-down" onClick={() => dialog.current?.showModal()} disabled={user.role !== 'OWNER'}>Release emergency stop</button>
          : <button className="btn btn-stop ml-auto" onClick={() => run('POST', '/controls/emergency-stop')}>Emergency stop</button>}
      </div>
      {error && <p role="alert" className="mt-2 text-down">{error}</p>}
      {c?.emergencyStop && <p role="status" className="mt-2 text-down">Emergency stop is active. No new trades can open.</p>}
      <dialog ref={dialog} aria-labelledby="release-title" className="m-auto w-full max-w-md rounded border border-line bg-panel p-5 text-ink backdrop:bg-black/60">
        <h2 id="release-title" className="text-base font-semibold">Release the emergency stop?</h2>
        <p className="mt-2 text-dim">New trading stays disabled until you turn it on yourself.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" autoFocus onClick={() => dialog.current?.close()}>Keep stopped</button>
          <button className="btn border-down text-down" onClick={() => { dialog.current?.close(); void run('POST', '/controls/emergency-stop/release'); }}>Release</button>
        </div>
      </dialog>
    </header>
  );
}

function Toggle({ label, on, disabled, onChange }: { label: string; on?: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
  return (
    <button role="switch" aria-checked={!!on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className="flex min-h-9 items-center gap-2 disabled:opacity-60">
      <span className={`flex h-5 w-9 items-center rounded-full border px-0.5 ${on ? 'justify-end border-up bg-up/25' : 'border-dim'}`}>
        <span className={`size-3.5 rounded-full ${on ? 'bg-up' : 'bg-dim'}`} />
      </span>
      {label}<span className="text-dim">{on === undefined ? '' : on ? 'On' : 'Off'}</span>
    </button>
  );
}
