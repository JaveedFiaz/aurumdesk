import type { LogEntry } from '@agent/shared';
import { time } from '../lib/api';

const TONE = { INFO: 'text-dim', WARN: 'text-warn', ERROR: 'text-down' } as const;

export function LogList({ logs, details = false }: { logs: LogEntry[]; details?: boolean }) {
  return (
    <ul className="@container divide-y divide-line/60">
      {logs.map((l) => (
        <li key={l.id} className="grid gap-x-4 gap-y-0.5 px-5 py-2.5 @2xl:grid-cols-[9.5rem_3.5rem_minmax(0,1fr)_auto]">
          <time dateTime={l.createdAt} className="text-xs leading-5 text-dim tabular-nums">{time(l.createdAt)}</time>
          <span className={`text-xs leading-5 font-medium ${TONE[l.level]}`}>{l.level}</span>
          <div className="min-w-0">
            <p className="wrap-break-word">{l.message}</p>
            {details && Object.keys(l.data).length > 0 && (
              <details className="mt-1 text-dim">
                <summary className="cursor-pointer text-xs">{l.event}</summary>
                <pre className="mt-1 overflow-x-auto rounded-xl bg-ground p-2 font-mono text-xs">{JSON.stringify(l.data, null, 2)}</pre>
              </details>
            )}
          </div>
          <span className="text-dim">{l.actor ?? 'agent'}</span>
        </li>
      ))}
    </ul>
  );
}
