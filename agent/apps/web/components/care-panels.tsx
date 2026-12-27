'use client';
import type { ExnessLink, SystemSettings } from '@agent/shared';
import { BellRing, DatabaseBackup, Download, Rocket } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorText, time } from '../lib/api';
import { useAgent, useLive } from './session';
import { amount, Badge } from './ui';

type Note = { bad: boolean; text: string } | null;
const Message = ({ note }: { note: Note }) => note && <p role={note.bad ? 'alert' : 'status'} className={note.bad ? 'text-down' : 'text-up'}>{note.text}</p>;

/** Orders on the Exness demo account. */
export function DemoPanel() {
  const { overview, applySettings, user } = useAgent(), { demoOrders, mode, controls } = overview!.settings;
  const { data: x, reload } = useLive<ExnessLink>('/exness', 'sources');
  const [note, setNote] = useState<Note>(null), [busy, setBusy] = useState(false);
  useEffect(() => { const t = setInterval(() => void reload(), 5000); return () => clearInterval(t); }, [reload]);
  const problem = x ? x.state === 'LIVE' ? x.demo.problem : 'Connect MetaTrader 5 first, see Exness prices.' : null;
  async function set(enabled: boolean) {
    setBusy(true); setNote(null);
    try { applySettings(await api<SystemSettings>('PUT', '/settings/demo-orders', { enabled })); } catch (e) { setNote({ bad: true, text: errorText(e) }); }
    setBusy(false);
  }
  return (
    <section className="panel" aria-label="Exness demo orders">
      <h2 className="panel-title"><Rocket aria-hidden className="size-5 text-sky" />Exness demo orders <Badge tone={!demoOrders ? 'dim' : problem ? 'down' : 'up'}>{!demoOrders ? 'Off' : problem ? 'Problem' : 'On'}</Badge></h2>
      <div className="space-y-3 px-5 py-4">
        <p>When this is on, every new paper trade is also placed on your Exness <strong>demo</strong> account in MetaTrader 5, with its stop and target. The demo trade then follows the paper trade.</p>
        {demoOrders && !problem && x?.demo.equity != null && <p>Demo account equity: <span className="font-semibold tabular-nums">{amount(x.demo.equity, x.currency)}</span></p>}
        {problem && <p role="alert" className={demoOrders ? 'text-down' : 'text-warn'}>{problem}</p>}
        {demoOrders && (mode !== 'DEMO_AUTO' || !controls.newTradingEnabled) && <p className="text-warn">Nothing opens yet: choose “Demo auto trading” and switch on “New trading”.</p>}
        <p className="text-dim">Each order is checked again with the demo account&rsquo;s own money. A real account is always refused. Switching this off stops new orders; open demo trades are still looked after.</p>
        {user.role === 'OWNER' && <button className={`btn ${demoOrders ? '' : 'btn-primary'}`} disabled={busy || (!demoOrders && (!x || !!problem))} onClick={() => set(!demoOrders)}>{demoOrders ? 'Turn off demo orders' : 'Turn on demo orders'}</button>}
        <Message note={note} />
      </div>
    </section>
  );
}

interface Devices { devices: { id: string; label: string; createdAt: string; endpoint: string }[] }
const bytes = (key: string) => Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
function deviceName(): string {
  const a = navigator.userAgent;
  const what = /iPhone/.test(a) ? 'iPhone' : /iPad/.test(a) ? 'iPad' : /Android/.test(a) ? 'Android phone' : /Windows/.test(a) ? 'Windows PC' : /Mac/.test(a) ? 'Mac' : 'Computer';
  return `${what}, ${/Edg\//.test(a) ? 'Edge' : /Firefox/.test(a) ? 'Firefox' : /SamsungBrowser/.test(a) ? 'Samsung Internet' : /Chrome/.test(a) ? 'Chrome' : 'Safari'}`;
}

export function AlertsPanel() {
  const [data, setData] = useState<(Devices & { key: string }) | null>(null), [mine, setMine] = useState<string | null>(null);
  const [able, setAble] = useState<'yes' | 'no' | 'home'>('yes'), [note, setNote] = useState<Note>(null), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await api('GET', '/alerts')); } catch (e) { setNote({ bad: true, text: errorText(e) }); }
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return setAble(/iPhone|iPad/.test(navigator.userAgent) ? 'home' : 'no');
    const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();
    setMine(sub?.endpoint ?? null);
  }, []);
  useEffect(() => { void load(); }, [load]);
  async function run(fn: () => Promise<string>) {
    setBusy(true); setNote(null);
    try { setNote({ bad: false, text: await fn() }); } catch (e) { setNote({ bad: true, text: errorText(e) }); }
    await load();
    setBusy(false);
  }
  const turnOn = () => run(async () => {
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('Your browser blocks alerts for this page. Allow notifications in its site settings, then try again.');
    await navigator.serviceWorker.register('/sw.js');
    const at = await navigator.serviceWorker.ready;
    // One made for an earlier key would never arrive.
    await (await at.pushManager.getSubscription())?.unsubscribe();
    const s = (await at.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(data!.key) })).toJSON();
    await api('POST', '/alerts/devices', { endpoint: s.endpoint, keys: { p256dh: s.keys!.p256dh, auth: s.keys!.auth }, label: deviceName() });
    return 'Alerts are on for this device.';
  });
  const remove = (id: string, here: boolean) => run(async () => {
    if (here) await (await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription())?.unsubscribe();
    await api('POST', `/alerts/devices/${id}/remove`);
    return 'Removed.';
  });
  const test = () => run(async () => {
    const { sent } = await api<{ sent: number }>('POST', '/alerts/test');
    if (!sent) throw new Error('The test alert could not be delivered. Turn alerts off and on again on that device.');
    return 'Test alert sent. It should appear in a few seconds.';
  });
  const on = data?.devices.some((d) => d.endpoint === mine);
  return (
    <section className="panel" aria-label="Phone alerts">
      <h2 className="panel-title"><BellRing aria-hidden className="size-5 text-sky" />Phone alerts {data && <Badge tone={on ? 'up' : 'dim'}>{on ? 'On for this device' : 'Off for this device'}</Badge>}</h2>
      <div className="space-y-3 px-5 py-4">
        <p>Get an alert when a trade opens or closes, a signal needs your approval, the daily loss limit is reached, or the prices stop.</p>
        {able === 'home' && <p className="text-warn">On an iPhone or iPad, first add this page to your Home Screen: Share, then “Add to Home Screen”. Open it from there and come back here.</p>}
        {able === 'no' && <p className="text-warn">This browser cannot show alerts. Use Chrome, Edge or Firefox.</p>}
        <div className="flex flex-wrap gap-2">
          {able === 'yes' && !on && <button className="btn btn-primary" disabled={busy || !data} onClick={turnOn}>Turn on for this device</button>}
          {!!data?.devices.length && <button className="btn" disabled={busy} onClick={test}>Send a test alert</button>}
        </div>
        <Message note={note} />
        {!!data?.devices.length && <ul className="divide-y divide-line border-t border-line">{data.devices.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-3 py-2.5"><span>{d.label}{d.endpoint === mine && <span className="text-dim"> (this device)</span>}<span className="block text-xs text-dim">since {time(d.createdAt)}</span></span><button className="btn" disabled={busy} onClick={() => remove(d.id, d.endpoint === mine)} aria-label={`Remove ${d.label}`}>Remove</button></li>
        ))}</ul>}
      </div>
    </section>
  );
}

export function BackupPanel() {
  const { user } = useAgent();
  const { data, error, reload } = useLive<{ last: { at: string; where: 'PC' | 'DOWNLOAD' } | null }>('/backup', 'trades');
  useEffect(() => { const t = setInterval(() => void reload(), 15_000); return () => clearInterval(t); }, [reload]);
  return (
    <section className="panel" aria-label="Backups">
      <h2 className="panel-title"><DatabaseBackup aria-hidden className="size-5 text-sky" />Backups</h2>
      <div className="space-y-3 px-5 py-4">
        {error && <p role="alert" className="text-down">{error}</p>}
        <p>{data?.last ? `Last backup: ${time(data.last.at)}, ${data.last.where === 'PC' ? 'saved on your PC' : 'downloaded'}.` : 'No backup yet.'}</p>
        <p className="text-dim">While the program on your PC runs, it keeps a new backup every day and the last 14 of them. The file holds everything: signals, trades, settings and connections. It is encrypted and opens only with this agent&rsquo;s encryption key, so keep a copy of that key too.</p>
        {user.role === 'OWNER' && <a className="btn" href="/api/backup/file" download><Download aria-hidden className="size-4" />Download a backup now</a>}
      </div>
    </section>
  );
}
