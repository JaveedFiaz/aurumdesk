'use client';
import type { StreamChannel, YouTubeSource } from '@agent/shared';
import { ExternalLink, KeyRound, MonitorPlay, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAgent, useLive } from '../../components/session';
import { StreamReader } from '../../components/stream-reader';
import { Badge, PageHead } from '../../components/ui';
import { api, errorText, time } from '../../lib/api';

interface Found { id: string; title: string; about: string }
const MARKETS = { XAUUSD: 'Gold', BTCUSD: 'Bitcoin', XAGUSD: 'Silver', EURUSD: 'Euro', '': 'Always ask me' };
const MASTER = 'Bullish Bull Master', PAT = 'Trade with Pat';

export default function LivePage() {
  const { data, error, reload } = useLive<YouTubeSource>('/sources/youtube', 'sources');
  const { user } = useAgent(), owner = user.role === 'OWNER';
  const [problem, setProblem] = useState(''), [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setProblem('');
    try { await fn(); } catch (e) { setProblem(errorText(e)); }
    await reload(); setBusy(false);
  }
  return (
    <>
      <PageHead title="Live stream">Follow a trader while they are live: what they say, and what they draw and write on the chart.</PageHead>
      {(error || problem) && <p role="alert" className="mt-4 text-down">{error || problem}</p>}
      {data && <>
        {data.status === 'DISCONNECTED' && <p role="alert" className="mt-4 text-down">{data.detail}</p>}
        <div className="mt-5 grid gap-4 xl:grid-cols-2">{data.channels.map((c) => <Channel key={c.id} c={c} known={data.status === 'CONNECTED'} busy={busy} owner={owner} run={run} />)}</div>
        {owner && <Setup s={data} busy={busy} run={run} />}
        <StreamReader channels={data.channels} />
      </>}
    </>
  );
}

type Run = (fn: () => Promise<unknown>) => Promise<void>;

function Channel({ c, known, busy, owner, run }: { c: StreamChannel; known: boolean; busy: boolean; owner: boolean; run: Run }) {
  const set = (change: Partial<Pick<StreamChannel, 'auto' | 'leads' | 'market'>>) => run(() => api('PUT', `/sources/youtube/channels/${c.id}`, change));
  return (
    <section className="panel" aria-label={c.title}>
      <h2 className="panel-title"><MonitorPlay aria-hidden className="size-5 text-sky" />{c.title}<Badge tone={c.live ? 'up' : 'dim'}>{c.live ? 'Live now' : known ? 'Not live' : 'Unknown'}</Badge></h2>
      <div className="space-y-4 px-5 py-4">
        {c.live ? <><p>{c.live.title}<span className="text-dim">, since {time(c.live.since)}</span></p>
          <a className="btn btn-primary" href={`https://www.youtube.com/watch?v=${encodeURIComponent(c.live.videoId)}`} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden className="size-4" />Open the stream</a></> : <p className="text-dim">The agent looks every minute. Turn on phone alerts in Settings to hear about it at once.</p>}
        {c.live && c.leads && <p className="text-warn">New trades from Telegram are paused until this stream ends. Open trades keep their stops and targets.</p>}
        <Tick checked={c.leads} disabled={busy || !owner} onChange={(leads) => set({ leads })} label="While live, follow the stream and not Telegram">For the trader whose Telegram plans you follow too.</Tick>
        <Tick checked={c.auto} disabled={busy || !owner} onChange={(auto) => set({ auto })} label="Trade without asking when it is clear">Only when the entry is said or written as active, and every price can be read in the box. The risk rules still apply. Leave it off until you have seen some trades read correctly. Paper and demo only.</Tick>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <label>Market, when none is named<select className="field mt-1" value={c.market ?? ''} disabled={busy || !owner} onChange={(e) => set({ market: e.target.value || null })}>{Object.entries(MARKETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          {owner && <button className="btn" disabled={busy} aria-label={`Remove ${c.title}`} onClick={() => run(() => api('DELETE', `/sources/youtube/channels/${c.id}`))}><Trash2 aria-hidden className="size-4" />Remove</button>}
        </div>
      </div>
    </section>
  );
}

const Tick = ({ checked, disabled, onChange, label, children }: { checked: boolean; disabled: boolean; onChange: (on: boolean) => void; label: string; children: string }) => (
  <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 size-5 shrink-0 accent-sky" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{label}<span className="block text-dim">{children}</span></span></label>
);

function Setup({ s, busy, run }: { s: YouTubeSource; busy: boolean; run: Run }) {
  const next = [MASTER, PAT].find((n) => !s.channels.some((c) => c.title.toLowerCase().includes(n.toLowerCase()))) ?? '';
  const [key, setKey] = useState(''), [typed, setTyped] = useState<string | null>(null), [found, setFound] = useState<{ name: string; list: Found[] } | null>(null), name = typed ?? next;
  const submit = (fn: () => Promise<unknown>) => (e: FormEvent) => { e.preventDefault(); void run(fn); };
  if (!s.hasKey) return (
    <section className="panel mt-4" aria-label="YouTube key">
      <h2 className="panel-title"><KeyRound aria-hidden className="size-5 text-sky" />YouTube key</h2>
      <form onSubmit={submit(async () => { await api('PUT', '/sources/youtube/key', { key }); setKey(''); })} className="space-y-3 px-5 py-4">
        <p>To know when {MASTER} or {PAT} is live, the agent uses YouTube&rsquo;s official service. It needs a free key:</p>
        <ol className="list-decimal space-y-1 pl-5 text-dim">
          <li>Open console.cloud.google.com and create a project.</li>
          <li>Search for “YouTube Data API v3” and press Enable.</li>
          <li>Under Credentials, choose Create credentials, then API key. Restrict it to YouTube Data API v3.</li>
        </ol>
        <label className="block max-w-md">YouTube key<input className="field mt-1" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} required /></label>
        <button className="btn btn-primary" disabled={busy}>Save key</button>
        <p className="text-dim">Reading a stream below works without a key too, but then Telegram does not pause by itself.</p>
      </form>
    </section>
  );
  return (
    <section className="panel mt-4" aria-label="Add a channel">
      <h2 className="panel-title"><Plus aria-hidden className="size-5 text-sky" />Add a channel</h2>
      <div className="space-y-4 px-5 py-4">
        <form onSubmit={submit(async () => setFound({ name, list: (await api<{ channels: Found[] }>('POST', '/sources/youtube/search', { name })).channels }))} className="flex flex-wrap items-end gap-3">
          <label className="min-w-56 flex-1">Name, @handle or link of the channel<input className="field mt-1" value={name} onChange={(e) => setTyped(e.target.value)} required /></label>
          <button className="btn btn-primary" disabled={busy}>Search</button>
        </form>
        {found && (found.list.length ? <ul className="divide-y divide-line">{found.list.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-3 py-2.5"><span className="min-w-0"><a className="font-semibold underline-offset-2 hover:underline" href={`https://www.youtube.com/channel/${c.id}`} target="_blank" rel="noopener noreferrer">{c.title}</a><span className="block truncate text-xs text-dim">{c.about}</span></span>
            <button className="btn" disabled={busy} aria-label={`Watch ${c.title}`} onClick={() => run(async () => { await api('POST', '/sources/youtube/channels', { id: c.id, leads: /bullish\s*bull/i.test(`${found.name} ${c.title}`) }); setFound(null); setTyped(null); })}>Choose</button></li>
        ))}</ul> : <p className="text-dim">No channel was found. Try the link of the channel.</p>)}
        <button className="btn" disabled={busy} onClick={() => run(() => api('POST', '/sources/youtube/disconnect'))}>Remove the key and all channels</button>
      </div>
    </section>
  );
}
