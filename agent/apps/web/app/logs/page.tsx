'use client';
import { LOG_CATEGORIES, LOG_LEVELS, type LogEntry } from '@agent/shared';
import { useCallback, useEffect, useState } from 'react';
import { LogList } from '../../components/log-table';
import { useAgent } from '../../components/session';
import { api, errorText } from '../../lib/api';

const PAGE = 100;

export default function LogsPage() {
  const { onEvent, live } = useAgent();
  const [level, setLevel] = useState('');
  const [category, setCategory] = useState('');
  const [logs, setLogs] = useState<LogEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');

  const fetchPage = useCallback(async (before?: string) => {
    const q = new URLSearchParams({ limit: String(PAGE), ...(level && { level }), ...(category && { category }), ...(before && { before }) });
    return (await api<{ logs: LogEntry[] }>('GET', `/logs?${q}`)).logs;
  }, [level, category]);

  // Also reloads after a reconnect, to pick up anything missed.
  useEffect(() => {
    let current = true;
    fetchPage().then(
      (page) => { if (current) { setLogs(page); setMore(page.length === PAGE); setError(''); } },
      (e) => { if (current) setError(errorText(e)); },
    );
    return () => { current = false; };
  }, [fetchPage, live]);

  useEffect(() => onEvent((e) => {
    if (e.type !== 'log' || (level && e.payload.level !== level) || (category && e.payload.category !== category)) return;
    setLogs((l) => (l && !l.some((x) => x.id === e.payload.id) ? [e.payload, ...l] : l));
  }), [onEvent, level, category]);

  async function loadOlder() {
    try {
      const page = await fetchPage(logs!.at(-1)!.id);
      setLogs((l) => [...l!, ...page]);
      setMore(page.length === PAGE);
    } catch (e) { setError(errorText(e)); }
  }

  const title = (s: string) => s === 'AI' ? s : s[0] + s.slice(1).toLowerCase();
  return (
    <>
      <h1 className="page-title">System logs</h1>
      <div className="mt-4 flex flex-wrap gap-3">
        <select aria-label="Level" className="field w-auto" value={level} onChange={(e) => setLevel(e.target.value)}>
          <option value="">All levels</option>
          {LOG_LEVELS.map((l) => <option key={l} value={l}>{title(l)}</option>)}
        </select>
        <select aria-label="Category" className="field w-auto" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {LOG_CATEGORIES.map((c) => <option key={c} value={c}>{title(c)}</option>)}
        </select>
      </div>
      {error && <p role="alert" className="mt-3 text-down">{error}</p>}
      <section className="panel mt-4 overflow-hidden" aria-label="Log entries">
        {logs === null ? <p className="p-4 text-dim">Loading…</p> : logs.length ? <LogList logs={logs} details /> : <p className="p-4 text-dim">Nothing recorded for this filter.</p>}
      </section>
      {more && <button className="btn mt-4" onClick={loadOlder}>Load older entries</button>}
    </>
  );
}
