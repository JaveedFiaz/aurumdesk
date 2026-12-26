'use client';
import type { SessionUser } from '@agent/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText } from '../lib/api';

export function SignIn({ needsSetup, onDone }: { needsSetup: boolean; onDone: (u: SessionUser) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // The setup link carries a one-time code after "#", which browsers never send along with the address.
  const [code, setCode] = useState<string>();
  useEffect(() => {
    const found = new URLSearchParams(location.hash.slice(1)).get('setup');
    if (found) { setCode(found); history.replaceState(null, '', location.pathname); }
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (needsSetup && f.get('password') !== f.get('confirm')) return setError('The two passwords do not match.');
    setBusy(true);
    setError('');
    try {
      const { user } = await api<{ user: SessionUser }>('POST', needsSetup ? '/auth/setup' : '/auth/login', { username: f.get('username'), password: f.get('password'), ...(needsSetup && code && { code }) });
      onDone(user);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <form onSubmit={submit} className="panel w-full max-w-md p-7 sm:p-9">
        <h1 className="text-2xl font-bold tracking-tight">{needsSetup ? 'Create the owner account' : 'Sign in to AurumDesk Agent'}</h1>
        {needsSetup && <p className="mt-2 text-dim">This account controls the agent. Choose any name and password you can remember. Use a new password, not your Exness one.</p>}
        <label className="mt-6 block">
          <span className="mb-1.5 block text-dim">Username</span>
          <input name="username" className="field" autoComplete="username" required autoFocus />
        </label>
        <label className="mt-4 block">
          <span className="mb-1.5 block text-dim">Password{needsSetup && ' (at least 12 characters)'}</span>
          <input name="password" type="password" className="field" autoComplete={needsSetup ? 'new-password' : 'current-password'} minLength={needsSetup ? 12 : undefined} required />
        </label>
        {needsSetup && (
          <label className="mt-4 block">
            <span className="mb-1.5 block text-dim">Repeat password</span>
            <input name="confirm" type="password" className="field" autoComplete="new-password" required />
          </label>
        )}
        <p role="alert" className="mt-4 min-h-5 text-down">{error}</p>
        <button className="btn btn-primary mt-2 min-h-11 w-full" disabled={busy}>{busy ? 'Please wait…' : needsSetup ? 'Create account' : 'Sign in'}</button>
      </form>
    </main>
  );
}
