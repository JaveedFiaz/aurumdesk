'use client';
import type { SessionUser } from '@agent/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText } from '../lib/api';

export function SignIn({ needsSetup, onDone }: { needsSetup: boolean; onDone: (u: SessionUser) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false), [restored, setRestored] = useState(false), [forgot, setForgot] = useState(false), choosing = needsSetup || forgot;
  // The setup link carries a one-time code after "#", which browsers never send along with the address.
  const [code, setCode] = useState<string>();
  useEffect(() => {
    const found = new URLSearchParams(location.hash.slice(1)).get('setup');
    if (found) { setCode(found); history.replaceState(null, '', location.pathname); }
  }, []);

  async function restore(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/backup/restore', { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...(code && { 'x-setup-code': code }) }, body: file });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? 'The backup could not be loaded.');
      setRestored(true);
    } catch (err) { setError(errorText(err)); }
    setBusy(false);
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (choosing && f.get('password') !== f.get('confirm')) return setError('The two passwords do not match.');
    setBusy(true);
    setError('');
    try {
      const { user } = await api<{ user: SessionUser }>('POST', needsSetup ? '/auth/setup' : forgot ? '/auth/reset' : '/auth/login', { username: f.get('username'), password: f.get('password'), ...(needsSetup && code && { code }), ...(forgot && { code: f.get('code') }) });
      onDone(user);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  if (restored) return <main className="grid min-h-dvh place-items-center p-6"><div className="panel max-w-md p-7"><h1 className="text-2xl font-bold">Your backup is back</h1><p className="mt-2 text-dim">The agent restarts now. In about a minute, sign in with your old name and password. New trading stays off until you turn it on.</p><button className="btn btn-primary mt-5" onClick={() => location.reload()}>Go to sign in</button></div></main>;
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <form key={String(forgot)} onSubmit={submit} className="panel w-full max-w-md p-7 sm:p-9">
        <h1 className="text-2xl font-bold tracking-tight">{needsSetup ? 'Create the owner account' : forgot ? 'Set a new sign-in' : 'Sign in to AurumDesk Agent'}</h1>
        {needsSetup && <p className="mt-2 text-dim">This account controls the agent. Choose any name and password you can remember. Use a new password, not your Exness one.</p>}
        {forgot && <>
          <p className="mt-2 text-dim">Your trades and settings stay. Every device has to sign in again.</p>
          <label className="mt-6 block">
            <span className="mb-1.5 block text-dim">Reset code</span>
            <input name="code" type="password" className="field" autoComplete="off" required />
            <span className="mt-1.5 block text-dim">Open your agent on render.com, choose Environment and copy the value of RESET_CODE.</span>
          </label>
        </>}
        <label className="mt-6 block">
          <span className="mb-1.5 block text-dim">{forgot && 'New username'}{!forgot && 'Username'}</span>
          <input name="username" className="field" autoComplete="username" required autoFocus />
        </label>
        <label className="mt-4 block">
          <span className="mb-1.5 block text-dim">{forgot ? 'New password' : 'Password'}{choosing && ' (at least 12 characters)'}</span>
          <input name="password" type="password" className="field" autoComplete={choosing ? 'new-password' : 'current-password'} minLength={choosing ? 12 : undefined} required />
        </label>
        {choosing && (
          <label className="mt-4 block">
            <span className="mb-1.5 block text-dim">Repeat password</span>
            <input name="confirm" type="password" className="field" autoComplete="new-password" required />
          </label>
        )}
        <p role="alert" className="mt-4 min-h-5 text-down">{error}</p>
        <button className="btn btn-primary mt-2 min-h-11 w-full" disabled={busy}>{busy ? 'Please wait…' : needsSetup ? 'Create account' : forgot ? 'Save and sign in' : 'Sign in'}</button>
        {!needsSetup && <button type="button" className="mt-4 min-h-11 w-full text-dim underline underline-offset-4" onClick={() => { setError(''); setForgot(!forgot); }}>{forgot ? 'Back to sign in' : 'Forgot username or password?'}</button>}
        {needsSetup && <label className="mt-6 block border-t border-line pt-5 text-dim">Or load a backup of an earlier agent. It needs the same encryption key.<input type="file" accept=".backup" className="field mt-2 py-2" disabled={busy} onChange={(e) => void restore(e.target.files?.[0])} /></label>}
      </form>
    </main>
  );
}
