'use client';
import type { SourceCheck, TelegramChat, TelegramSource } from '@agent/shared';
import Link from 'next/link';
import { useState } from 'react';
import { TelegramAccountPanel } from '../../components/telegram-account';
import { useAgent, useLive } from '../../components/session';
import { api, errorText, time } from '../../lib/api';

const STATUS = { CONNECTED: ['Connected', 'text-up'], DISCONNECTED: ['Disconnected', 'text-down'], PAUSED: ['Paused', 'text-warn'], NOT_CONFIGURED: ['Not set up', 'text-dim'] } as const;

export default function SourcesPage() {
  return (
    <>
      <h1 className="page-title">Signal sources</h1>
      <div className="mt-5 grid items-start gap-4 2xl:grid-cols-2">
      <TelegramAccountPanel />
      <Telegram />
      <section className="panel">
        <h2 className="sr-only">Other sources</h2>
        <ul className="divide-y divide-line">
          <li className="flex items-center justify-between gap-3 px-5 py-4"><span className="text-base font-semibold">YouTube</span><Link className="btn" href="/live/">Open Live stream</Link></li>
        </ul>
      </section>
      </div>
    </>
  );
}

function Telegram() {
  const { user, overview } = useAgent();
  const { data, error, reload } = useLive<TelegramSource>('/sources/telegram', 'sources');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [checks, setChecks] = useState<SourceCheck[] | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [open, setOpen] = useState(false);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setProblem('');
    setChecks(null);
    try { await fn(); } catch (e) { setProblem(errorText(e)); }
    await reload();
    setBusy(false);
  }

  if (!data) return <p className="mt-4 text-dim" role="status">{error || 'Loading…'}</p>;
  // The overview also knows when the background worker has gone quiet.
  const silent = data.status === 'CONNECTED' && overview?.components.find((c) => c.id === 'telegram' && c.state === 'DOWN');
  const [label, tone] = silent ? STATUS.DISCONNECTED : STATUS[data.status];
  const owner = user.role === 'OWNER';
  return (
    <section className="panel" aria-label="Telegram bot">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-line/60 px-5 py-4">
        <h2 className="font-semibold">Telegram bot</h2>
        <p role="status"><span className={tone}>{label}</span>{(silent || data.detail) && <span className="text-dim">. {silent ? silent.detail : data.detail}</span>}</p>
      </div>
      {error && <p role="alert" className="px-5 pt-3 text-down">{error}</p>}
      {data.bot === null && !open ? (
        <div className="flex flex-wrap items-center justify-between gap-2 p-5">
          <p className="text-dim">Another way: forward signals to your own bot. Not needed when your account reads the chat.</p>
          <button className="btn" onClick={() => setOpen(true)}>Set up a bot</button>
        </div>
      ) : data.bot === null || replacing ? (
        <Connect owner={owner} busy={busy} onCancel={() => { setReplacing(false); setOpen(false); }}
          onConnect={(token) => run(async () => { await api('PUT', '/sources/telegram', { token }); setReplacing(false); })} />
      ) : (
        <>
          <Chats data={data} owner={owner} busy={busy} onAllow={(c, allowed) => run(() => api('PUT', `/sources/telegram/chats/${c.id}`, { allowed }))} />
          {user.role !== 'VIEWER' && (
            <div className="flex flex-wrap gap-2 border-t border-line p-5">
              <button className="btn" disabled={busy} onClick={() => run(async () => setChecks((await api<{ checks: SourceCheck[] }>('POST', '/sources/telegram/test')).checks))}>Test connection</button>
              <button className="btn" disabled={busy} onClick={() => run(() => api('PUT', '/sources/telegram/paused', { paused: !data.paused }))}>{data.paused ? 'Resume' : 'Pause'}</button>
              {owner && <button className="btn" disabled={busy} onClick={() => setReplacing(true)}>Change token</button>}
              {owner && <button className="btn" disabled={busy} onClick={() => run(() => api('POST', '/sources/telegram/disconnect'))}>Remove bot</button>}
            </div>
          )}
        </>
      )}
      {checks && <ul className="space-y-1 px-5 pb-4" aria-label="Test result">{checks.map((c, i) => <li key={i} className={c.ok ? 'text-up' : 'text-down'}>{c.text}</li>)}</ul>}
      {problem && <p role="alert" className="px-5 pb-4 text-down">{problem}</p>}
    </section>
  );
}

function Connect({ owner, busy, onConnect, onCancel }: { owner: boolean; busy: boolean; onConnect: (token: string) => void; onCancel?: () => void }) {
  const [token, setToken] = useState('');
  return (
    <form className="space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); onConnect(token); }}>
      <ol className="max-w-prose list-decimal space-y-1 pl-5">
        <li>In Telegram, open <span className="font-medium">@BotFather</span>, send <span className="font-mono">/newbot</span> and follow the steps.</li>
        <li>Copy the token it gives you and paste it here. It is stored encrypted on this PC.</li>
      </ol>
      <fieldset disabled={!owner || busy} className="flex flex-wrap items-end gap-2">
        <label className="min-w-64 flex-1">Bot token<input className="field mt-1" type="password" autoComplete="off" spellCheck={false} required value={token} onChange={(e) => setToken(e.target.value)} /></label>
        <button className="btn btn-primary">{busy ? 'Checking…' : 'Connect'}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
      </fieldset>
      {!owner && <p className="text-dim">Only the owner can connect a bot.</p>}
    </form>
  );
}

function chatState(c: TelegramChat): [string, string] {
  if (c.type === 'GROUP') return ['Groups are not read, because any member could post a signal', 'text-dim'];
  if (c.status === 'NEW') return [c.canRead ? 'Waiting for your decision' : 'The bot is not an administrator', 'text-warn'];
  if (c.status === 'BLOCKED') return ['Not read', 'text-dim'];
  if (!c.canRead) return [c.type === 'CHANNEL' ? 'No access. Make the bot an administrator again' : 'You blocked the bot in Telegram', 'text-down'];
  return [c.lastMessageAt ? `Last message ${time(c.lastMessageAt)}` : 'Waiting for the first message', 'text-dim'];
}

function Chats({ data, owner, busy, onAllow }: { data: TelegramSource; owner: boolean; busy: boolean; onAllow: (c: TelegramChat, allowed: boolean) => void }) {
  const allowed = data.chats.some((c) => c.status === 'ALLOWED');
  return (
    <div className="p-5">
      {!allowed && (
        <div className="mb-4 max-w-prose space-y-3">
          <p className="font-semibold">Choose how messages reach the agent</p>
          <p><span className="font-medium">Read the channel directly.</span> A channel administrator adds <span className="font-medium">@{data.bot}</span> as an administrator. No extra rights are needed.</p>
          <p><span className="font-medium">Forward messages yourself.</span> Open a chat with <span className="font-medium">@{data.bot}</span> in Telegram and press Start. Then forward each signal to it, or paste it if the channel blocks forwarding.</p>
          <p className="text-dim">The channel or chat then appears below. Messages sent before you allow it are not kept.</p>
        </div>
      )}
      {data.chats.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line" aria-label="Channels and chats">
          {data.chats.map((c) => {
            const [text, tone] = chatState(c);
            return (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5">
                <div className="min-w-0"><p className="font-medium break-words">{c.title} <span className="font-normal text-dim">{{ CHANNEL: 'channel', PRIVATE: 'private chat', GROUP: 'group' }[c.type]}</span></p><p className={tone}>{text}</p></div>
                {owner && c.type !== 'GROUP' && (
                  <div className="flex gap-2">
                    {c.status !== 'ALLOWED' && <button className="btn btn-good" disabled={busy} onClick={() => onAllow(c, true)}>Allow</button>}
                    {c.status !== 'BLOCKED' && <button className="btn" disabled={busy} onClick={() => onAllow(c, false)}>{c.status === 'NEW' ? 'Ignore' : 'Stop reading'}</button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
