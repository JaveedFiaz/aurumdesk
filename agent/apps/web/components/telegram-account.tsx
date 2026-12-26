'use client';
import type { AccountChat, TelegramAccount } from '@agent/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errorText, time } from '../lib/api';
import { useAgent, useLive } from './session';

const STATUS = { CONNECTED: ['Connected', 'text-up'], DISCONNECTED: ['Disconnected', 'text-down'], PAUSED: ['Paused', 'text-warn'], NOT_CONFIGURED: ['Not set up', 'text-dim'] } as const;
const KIND = { CHANNEL: 'channel', PRIVATE: 'private chat', GROUP: 'group' } as const;
const URL = '/sources/telegram-account';

/** Reading one chat with the owner's own Telegram account. */
export function TelegramAccountPanel() {
  const { user, overview } = useAgent();
  const { data, error, reload } = useLive<TelegramAccount>(URL, 'sources');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [again, setAgain] = useState(false);
  const [choosing, setChoosing] = useState(false);

  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setProblem('');
    let ok = true;
    try { await fn(); } catch (e) { ok = false; setProblem(errorText(e)); }
    await reload();
    setBusy(false);
    return ok;
  }

  if (!data) return <p className="mt-4 text-dim" role="status">{error || 'Loading…'}</p>;
  const silent = data.status === 'CONNECTED' && overview?.components.find((c) => c.id === 'telegram_account' && c.state === 'DOWN');
  const [label, tone] = silent ? STATUS.DISCONNECTED : STATUS[data.status];
  const owner = user.role === 'OWNER';
  const signedIn = data.name !== null;

  return (
    <section className="panel" aria-label="Telegram account">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-line/60 px-5 py-4">
        <h2 className="font-semibold">Your Telegram account</h2>
        <p role="status"><span className={tone}>{label}</span>{(silent || data.detail) && <span className="text-dim">. {silent ? silent.detail : data.detail}</span>}</p>
      </div>
      {error && <p role="alert" className="px-5 pt-3 text-down">{error}</p>}
      {!owner && !signedIn && <p className="p-5 text-dim">Only the owner can sign in.</p>}
      {owner && (data.step ? <Confirm step={data.step} busy={busy} onSend={(path, body) => run(async () => { await api('POST', `${URL}/${path}`, body); if (path !== 'cancel') setAgain(false); })} />
        : !signedIn || again ? <Start busy={busy} onStart={(body) => run(() => api('POST', `${URL}/start`, body))} onCancel={again ? () => setAgain(false) : undefined} />
        : !data.chat || choosing ? <Choose busy={busy} current={data.chat} onChoose={async (id) => { if (await run(() => api('PUT', `${URL}/chat`, { id }))) setChoosing(false); }} onCancel={data.chat ? () => setChoosing(false) : undefined} />
        : null)}
      {signedIn && data.chat && !choosing && !again && !data.step && (
        <div className="p-5">
          <p className="font-medium break-words">{data.chat.title} <span className="font-normal text-dim">{KIND[data.chat.type]}</span></p>
          <p className="text-dim">{data.lastEventAt ? `Last new message ${time(data.lastEventAt)}` : 'Waiting for the first new message'}. No other chat is read.{data.chat.type === 'GROUP' && ' Only messages from administrators count.'}</p>
        </div>
      )}
      {signedIn && !again && !data.step && user.role !== 'VIEWER' && (
        <div className="flex flex-wrap gap-2 border-t border-line p-5">
          {data.chat && <button className="btn" disabled={busy} onClick={() => run(() => api('PUT', `${URL}/paused`, { paused: !data.paused }))}>{data.paused ? 'Resume' : 'Pause'}</button>}
          {owner && data.chat && !choosing && <button className="btn" disabled={busy} onClick={() => setChoosing(true)}>Choose another chat</button>}
          {owner && data.status === 'DISCONNECTED' && <button className="btn" disabled={busy} onClick={() => setAgain(true)}>Sign in again</button>}
          {owner && <button className="btn" disabled={busy} onClick={() => run(async () => {
            setChoosing(false);
            const r = await api<{ ended: boolean }>('POST', `${URL}/disconnect`);
            if (!r.ended) throw new Error('The saved sign-in was deleted here, but Telegram could not be told. In Telegram, open Settings, Devices and end "AurumDesk Agent".');
          })}>Sign out</button>}
        </div>
      )}
      {problem && <p role="alert" className="px-5 pb-4 text-down">{problem}</p>}
    </section>
  );
}

function Start({ busy, onStart, onCancel }: { busy: boolean; onStart: (body: object) => void; onCancel?: () => void }) {
  const send = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); onStart(Object.fromEntries(new FormData(e.currentTarget))); };
  return (
    <form className="space-y-4 p-5" onSubmit={send}>
      <p className="max-w-prose">Sign in once, then choose the one chat to read. The agent cannot send, change or delete anything.</p>
      <ol className="max-w-prose list-decimal space-y-1 pl-5">
        <li>Open <span className="font-mono">my.telegram.org</span>, sign in, and choose <span className="font-medium">API development tools</span>.</li>
        <li>Create an application. Any name works. Then copy the API ID and API hash here.</li>
        <li>Enter your phone number. Telegram sends you a code for the next step.</li>
      </ol>
      <p className="max-w-prose text-warn">The sign-in is kept encrypted on this PC and could open your whole account, so never share this PC&apos;s agent folder. Telegram can limit accounts used by programs.</p>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label>API ID<input className="field mt-1" name="apiId" inputMode="numeric" autoComplete="off" required /></label>
        <label>API hash<input className="field mt-1" name="apiHash" type="password" autoComplete="off" spellCheck={false} required /></label>
        <label>Phone number<input className="field mt-1" name="phone" type="tel" autoComplete="off" placeholder="With + and country code" required /></label>
        <div className="flex items-end gap-2">
          <button className="btn btn-primary">{busy ? 'Asking Telegram…' : 'Send code'}</button>
          {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
        </div>
      </fieldset>
    </form>
  );
}

function Confirm({ step, busy, onSend }: { step: NonNullable<TelegramAccount['step']>; busy: boolean; onSend: (path: string, body?: object) => void }) {
  const code = step.need === 'CODE';
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const value = String(new FormData(e.currentTarget).get('value'));
    onSend(code ? 'code' : 'password', code ? { code: value } : { password: value });
  };
  return (
    <form key={step.need} className="space-y-4 p-5" onSubmit={send}>
      <p className="max-w-prose">{code ? `Telegram sent a code ${step.sentTo}. Enter it here and nowhere else.` : 'Your account has two-step verification. The password is used once and not stored.'}</p>
      <fieldset disabled={busy} className="flex flex-wrap items-end gap-2">
        <label className="min-w-48">{code ? 'Code' : 'Telegram password'}<input className="field mt-1" name="value" type={code ? 'text' : 'password'} inputMode={code ? 'numeric' : undefined} autoComplete={code ? 'one-time-code' : 'off'} autoFocus required /></label>
        <button className="btn btn-primary">{busy ? 'Checking…' : 'Continue'}</button>
        <button type="button" className="btn" onClick={() => onSend('cancel')}>Cancel</button>
      </fieldset>
    </form>
  );
}

function Choose({ busy, current, onChoose, onCancel }: { busy: boolean; current: AccountChat | null; onChoose: (id: string) => void; onCancel?: () => void }) {
  const [data, setData] = useState<{ chats: AccountChat[] } | null>(null);
  const [error, setError] = useState('');
  // Asked once, not on every change: each request goes to Telegram.
  const reload = useCallback(async () => {
    setError('');
    try { setData(await api('GET', `${URL}/chats`)); } catch (e) { setError(errorText(e)); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const [find, setFind] = useState('');
  const shown = data?.chats.filter((c) => c.title.toLowerCase().includes(find.trim().toLowerCase())) ?? [];
  return (
    <div className="space-y-3 p-5">
      <p className="font-semibold">Choose the chat to read</p>
      <p className="text-dim">This list is not stored. Only messages sent after you choose are read.</p>
      {error && <p role="alert" className="text-down">{error} <button className="underline" onClick={() => void reload()}>Try again</button></p>}
      {!data && !error && <p role="status" className="text-dim">Loading your chats…</p>}
      {data && (
        <>
          <label className="block max-w-sm">Find<input className="field mt-1" type="search" value={find} onChange={(e) => setFind(e.target.value)} /></label>
          <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-xl border border-line" aria-label="Your chats">
            {shown.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-4 px-3 py-2">
                <p className="min-w-0 break-words">{c.title} <span className="text-dim">{KIND[c.type]}</span></p>
                {c.id === current?.id ? <span className="text-dim">Being read</span> : <button className="btn btn-primary" disabled={busy} aria-label={`Read ${c.title}`} onClick={() => onChoose(c.id)}>Read this chat</button>}
              </li>
            ))}
            {!shown.length && <li className="px-3 py-2 text-dim">No chat with this name.</li>}
          </ul>
        </>
      )}
      {onCancel && <button className="btn" onClick={onCancel}>Cancel</button>}
    </div>
  );
}
