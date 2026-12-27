'use client';
import type { SystemSettings } from '@agent/shared';
import { Smartphone } from 'lucide-react';
import { useState } from 'react';
import { AiPanel } from '../../components/ai-panel';
import { AlertsPanel, BackupPanel, DemoPanel } from '../../components/care-panels';
import { EstimatePanel } from '../../components/estimate-panel';
import { ExnessPanel, PaperPanel } from '../../components/paper-panels';
import { useAgent } from '../../components/session';
import { api, errorText } from '../../lib/api';

const MODES = [
  { id: 'MONITORING', label: 'Monitoring only', text: 'Reads sources and shows signals. Never places a trade.' },
  { id: 'DEMO_AUTO', label: 'Demo auto trading', text: 'Paper trades clear signals with simulated money at Exness prices, and asks about unclear ones. Then switch on “New trading”.' },
] as const;

export default function SettingsPage() {
  const { overview, applySettings, user } = useAgent();
  const [error, setError] = useState('');
  const mode = overview!.settings.mode;

  async function choose(next: string) {
    setError('');
    try { applySettings(await api<SystemSettings>('PUT', '/settings/mode', { mode: next })); } catch (e) { setError(errorText(e)); }
  }

  return (
    <>
      <h1 className="page-title">Settings</h1>
      <div className="mt-5 grid items-start gap-4 2xl:grid-cols-2">
      <fieldset className="panel min-w-0" disabled={user.role !== 'OWNER'}>
        <legend className="sr-only">Trading mode</legend>
        <h2 className="panel-title">Trading mode</h2>
        <div className="divide-y divide-line">
          {MODES.map((m) => (
            <label key={m.id} className="flex cursor-pointer gap-3 px-5 py-4">
              <input type="radio" name="mode" className="mt-1" checked={mode === m.id} onChange={() => choose(m.id)} />
              <span><span className="font-medium">{m.label}</span><span className="block text-dim">{m.text}</span></span>
            </label>
          ))}
          <div className="px-5 py-4 pl-12 text-dim"><span className="font-medium">Live trading</span><span className="block">Not available. This software has no path to a real-money account.</span></div>
        </div>
        {error && <p role="alert" className="border-t border-line px-4 py-3 text-down">{error}</p>}
      </fieldset>
      <EstimatePanel />
      <ExnessPanel />
      <DemoPanel />
      <PaperPanel />
      <AlertsPanel />
      <BackupPanel />
      <AiPanel />
      {!overview!.hosted && <section className="panel" aria-label="Phone">
        <h2 className="panel-title"><Smartphone aria-hidden className="size-5 text-sky" />Phone</h2>
        <div className="space-y-2 px-5 py-4">
          {overview!.phoneUrl
            ? <><p>Phone access is on. Open this address on your phone, with Tailscale switched on:</p><p className="font-semibold break-all select-all">{overview!.phoneUrl}</p><p className="text-dim">Sign in with your usual name and password. To turn it off, run phone-off.bat on the PC.</p></>
            : <><p>Phone access is off.</p><p className="text-dim">Run phone-on.bat in the agent folder on the PC. It uses Tailscale, a free private connection between your own devices. docs/PHONE.md has the steps.</p></>}
        </div>
      </section>}
      <section className="panel">
        <h2 className="panel-title">Connections</h2>
        <ul className="divide-y divide-line">
          {overview!.components.filter((c) => c.state === 'NOT_CONFIGURED').map((c) => (
            <li key={c.id} className="flex justify-between gap-4 px-5 py-3"><span>{c.label}</span><span className="text-dim">{c.detail}</span></li>
          ))}
        </ul>
      </section>
      </div>
    </>
  );
}
