'use client';
import type { LiveFigures, Overview, RealtimeEvent, SessionUser, SystemSettings } from '@agent/shared';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, errorText } from '../lib/api';
import { SignIn } from './sign-in';

interface Agent {
  user: SessionUser;
  overview: Overview | null;
  /** Set while the figures on screen may be out of date. */
  problem: string | null;
  live: boolean;
  /** Price and result of each open trade, about once a second. Empty while nothing arrives. */
  figures: LiveFigures['positions'];
  applySettings: (s: SystemSettings) => void;
  signOut: () => Promise<void>;
  onEvent: (fn: (e: RealtimeEvent) => void) => () => void;
}

const Ctx = createContext<Agent | null>(null);

/** Runs at once, then at most once a second. Many messages at the same time must not use up the request limit. */
function calm(fn: () => void) {
  let last = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => { timer = undefined; last = Date.now(); fn(); };
  return { call: () => { timer ??= setTimeout(run, Math.max(0, last + 1000 - Date.now())); }, cancel: () => clearTimeout(timer) };
}

/** Loads data, keeps it current while the page is open, and keeps showing the last good copy on errors. */
export function useLive<T>(path: string, topic: 'signals' | 'sources' | 'trades' = 'signals') {
  const { onEvent, live } = useAgent();
  const [state, setState] = useState<{ path: string; data: T | null; error: string }>({ path, data: null, error: '' });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const n = ++latest.current;
    try {
      const data = await api<T>('GET', path);
      if (n === latest.current) setState({ path, data, error: '' });
    } catch (e) {
      if (n === latest.current) setState((s) => ({ path, data: s.path === path ? s.data : null, error: errorText(e) }));
    }
  }, [path]);
  useEffect(() => { void reload(); }, [reload, live]);
  useEffect(() => {
    const again = calm(() => void reload());
    const off = onEvent((e) => { if (e.type === topic) again.call(); });
    return () => { off(); again.cancel(); };
  }, [onEvent, reload, topic]);
  return { ...state, reload };
}

export const useAgent = () => {
  const a = useContext(Ctx);
  if (!a) throw new Error('useAgent needs a signed-in session');
  return a;
};

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ user: SessionUser | null; needsSetup: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ user: SessionUser | null; needsSetup: boolean }>('GET', '/auth/session').then(
      (s) => { setState(s); setError(null); },
      (e) => setError(errorText(e)),
    );
  }, []);
  useEffect(load, [load]);
  // Keeps trying while the agent starts up after a reboot.
  useEffect(() => {
    if (!error) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [error, load]);

  const signedOut = useCallback(() => setState({ user: null, needsSetup: false }), []);

  if (!state) {
    return (
      <main className="grid min-h-dvh place-items-center p-6 text-dim" role="status">
        {error ? `${error} Trying again…` : 'Connecting to the agent…'}
      </main>
    );
  }
  if (!state.user) return <SignIn needsSetup={state.needsSetup} onDone={(user) => setState({ user, needsSetup: false })} />;
  return <Connected user={state.user} onSignedOut={signedOut}>{children}</Connected>;
}

function Connected({ user, onSignedOut, children }: { user: SessionUser; onSignedOut: () => void; children: ReactNode }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [figures, setFigures] = useState<LiveFigures['positions']>({});
  const listeners = useRef(new Set<(e: RealtimeEvent) => void>());

  const applySettings = useCallback((settings: SystemSettings) => {
    // A slow response must not overwrite a newer change.
    setOverview((o) => (o && settings.updatedAt >= o.settings.updatedAt ? { ...o, settings } : o));
  }, []);

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout>, quiet: ReturnType<typeof setTimeout>;

    const refresh = async () => {
      try {
        const next = await api<Overview>('GET', '/overview');
        if (stopped) return;
        setOverview((o) => (o && o.settings.updatedAt > next.settings.updatedAt ? { ...next, settings: o.settings } : next));
        setProblem(null);
      } catch (e) {
        if (stopped) return;
        if (e instanceof ApiError && e.status === 401) onSignedOut();
        else setProblem(errorText(e));
      }
    };
    const again = calm(() => void refresh());
    const connect = () => {
      const host = process.env.NODE_ENV === 'development' ? `${location.hostname}:4000` : location.host;
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${host}/api/ws`);
      socket.onopen = () => { setLive(true); void refresh(); };
      socket.onmessage = (m) => {
        const event = JSON.parse(m.data) as RealtimeEvent;
        if (event.type === 'settings') applySettings(event.payload);
        else if (event.type === 'signals' || event.type === 'sources' || event.type === 'trades') again.call();
        else if (event.type === 'figures') {
          setFigures(event.payload.positions);
          setOverview((o) => o && { ...o, account: event.payload.account });
          clearTimeout(quiet);
          quiet = setTimeout(() => setFigures({}), 15_000);
        }
        else if (event.type === 'log') setOverview((o) => (o && !o.recent.some((r) => r.id === event.payload.id) ? { ...o, recent: [event.payload, ...o.recent].slice(0, 12) } : o));
        listeners.current.forEach((fn) => fn(event));
      };
      socket.onclose = () => {
        if (stopped) return;
        setLive(false);
        void refresh();
        retry = setTimeout(connect, 3000);
      };
    };
    void refresh();
    connect();
    const poll = setInterval(refresh, 10_000);
    return () => { stopped = true; again.cancel(); clearInterval(poll); clearTimeout(retry); clearTimeout(quiet); socket?.close(); };
  }, [applySettings, onSignedOut]);

  const onEvent = useCallback((fn: (e: RealtimeEvent) => void) => {
    listeners.current.add(fn);
    return () => { listeners.current.delete(fn); };
  }, []);
  const signOut = useCallback(async () => {
    try { await api('POST', '/auth/logout'); onSignedOut(); } catch (e) { setProblem(errorText(e)); }
  }, [onSignedOut]);

  return <Ctx.Provider value={{ user, overview, problem, live, figures, applySettings, signOut, onEvent }}>{children}</Ctx.Provider>;
}
