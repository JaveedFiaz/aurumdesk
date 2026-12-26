'use client';
import { SIGNAL_STATUSES, SOURCES, type Message, type Signal, type SignalEvent, type SignalLevels, type SignalStatus } from '@agent/shared';
import { Fragment, useState, type FormEvent } from 'react';
import { useAgent, useLive } from '../../components/session';
import { entryText, eventText, Origin, Picture, Quote, Reasons, SOURCE_LABEL, Status, statusLabel, StopText, Trade } from '../../components/signal';
import { api, errorText, time } from '../../lib/api';

export default function SignalsPage() {
  const { user } = useAgent();
  const [view, setView] = useState<'signals' | 'messages'>('signals');
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-title">Live signals</h1>
        <div className="segments" role="group" aria-label="Show">
          {(['signals', 'messages'] as const).map((v) => (
            <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'signals' ? 'Signals' : 'All messages'}</button>
          ))}
        </div>
      </div>
      {user.role !== 'VIEWER' && <TestMessage />}
      {view === 'signals' ? <Feed /> : <Messages />}
    </>
  );
}

function TestMessage() {
  const [text, setText] = useState('');
  const [picture, setPicture] = useState<File | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const { data } = useLive<{ messages: Message[] }>('/messages');
  const sent = id ? data?.messages.find((m) => m.id === id) : undefined;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      setId((await (picture ? api<{ id: string }>('POST', `/messages/test-picture?${new URLSearchParams({ text })}`, picture) : api<{ id: string }>('POST', '/messages/test', { text }))).id);
    } catch (x) { setError(errorText(x)); }
  }
  return (
    <form onSubmit={submit} className="panel mt-5 p-5">
      <label htmlFor="test-message" className="font-semibold">Test a message</label>
      <p className="text-dim">Paste a signal or choose a chart picture to see how it is read. Tests are marked and never mixed with real signals.</p>
      <textarea id="test-message" className="field mt-3 max-w-3xl py-2" rows={3} maxLength={4096} required={!picture} value={text} onChange={(e) => setText(e.target.value)} placeholder="Gold buy now 4320 SL 4315 TP 4330" />
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <label>Chart picture<input type="file" accept="image/jpeg,image/png,image/webp" className="mt-1 block text-dim file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-line file:bg-raised file:px-4 file:text-ink" onChange={(e) => setPicture(e.target.files?.[0] ?? null)} /></label>
        <button className="btn btn-primary">Read message</button>
        {error && <p role="alert" className="text-down">{error}</p>}
        {!error && id && <p role="status">{sent?.events ? <Reading m={sent} /> : 'Reading…'}</p>}
      </div>
    </form>
  );
}

function Reading({ m }: { m: Message }) {
  if (!m.events) return <span className="text-dim">Waiting to be read</span>;
  if (!m.events.length) return <span className="text-down">Could not be processed. See the system logs.</span>;
  if (m.media && !m.chart && !m.text.trim()) return <span className="text-warn">{`A ${m.media}, which was not read`}</span>;
  if (m.chart?.problem && m.events.every((e) => e.event_type === 'COMMENTARY')) return <span className="text-dim">No trade read. {m.chart.problem}</span>;
  return <>{m.events.map((e, i) => <span key={i} className={`block ${e.event_type === 'COMMENTARY' ? 'text-dim' : e.event_type === 'UNKNOWN' ? 'text-warn' : ''}`}>{eventText(e)}</span>)}</>;
}

function Messages() {
  const { data, error } = useLive<{ messages: Message[] }>('/messages');
  return (
    <section className="panel mt-4 overflow-hidden" aria-label="Messages">
      {error && <p role="alert" className="px-4 py-3 text-down">{error}</p>}
      {data?.messages.length === 0 && <p className="empty">No messages yet. Connect one in Signal sources.</p>}
      <ul className="divide-y divide-line">
        {data?.messages.map((m) => (
          <li key={m.id} className="grid gap-x-6 gap-y-2 px-4 py-3 lg:grid-cols-[9rem_1fr_1fr]">
            <p className="text-dim"><span className="block tabular-nums">{time(m.occurredAt)}</span>{m.channel ? `${SOURCE_LABEL[m.source]}, ${m.channel}` : SOURCE_LABEL[m.source]}{m.revision > 0 && ', edited'}</p>
            <div className="space-y-2"><p className="break-words whitespace-pre-wrap">{m.text}</p>{m.picture && <Picture of={m.id} small />}</div>
            <div><Reading m={m} />{m.media && !m.chart && m.text.trim() && <span className="block text-dim">The attached {m.media} was not read</span>}{m.extractor && m.extractor !== 'rules' && <span className="text-dim">Read by {m.extractor}</span>}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const EMPTY = { source: '', instrument: '', direction: '', status: '' };
function Feed() {
  const [filter, setFilter] = useState(EMPTY);
  const [limit, setLimit] = useState(50);
  const [open, setOpen] = useState<string | null>(null);
  const query = new URLSearchParams({ ...Object.fromEntries(Object.entries(filter).filter(([, v]) => v)), limit: String(limit) });
  const { data, error } = useLive<{ signals: Signal[] }>(`/signals?${query}`);
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setFilter({ ...filter, [k]: e.target.value });
  const filtered = Object.values(filter).some(Boolean);

  return (
    <section className="panel mt-4 overflow-hidden" aria-label="Signals">
      <div className="grid grid-cols-2 gap-3 border-b border-line/60 p-5 lg:grid-cols-4">
        <label>Source<select className="field mt-1" value={filter.source} onChange={set('source')}><option value="">All</option>{SOURCES.filter((s) => s !== 'WHATSAPP').map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}</select></label>
        <label>Instrument<input className="field mt-1 uppercase placeholder:normal-case" value={filter.instrument} onChange={set('instrument')} placeholder="All" spellCheck={false} /></label>
        <label>Direction<select className="field mt-1" value={filter.direction} onChange={set('direction')}><option value="">All</option><option value="BUY">Buy</option><option value="SELL">Sell</option></select></label>
        <label>Status<select className="field mt-1" value={filter.status} onChange={set('status')}><option value="">All</option>{SIGNAL_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}</select></label>
      </div>
      {error && <p role="alert" className="px-4 py-3 text-down">{error}</p>}
      {data?.signals.length === 0 && <p className="empty">{filtered ? 'No signals match these filters.' : 'No signals yet. Test one above, or connect Telegram in Signal sources.'}</p>}
      {!!data?.signals.length && (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="text-dim"><tr className="[&>th]:px-5 [&>th]:py-2.5 [&>th]:font-normal"><th>Time</th><th>Source</th><th>Trade</th><th>Entry</th><th>Stop</th><th>Target</th><th title="How sure the reading is. Not a chance of winning.">Reading</th><th>Status</th></tr></thead>
            <tbody>
              {data.signals.map((s) => (
                <Fragment key={s.id}>
                  <tr className="cursor-pointer border-t border-line/60 tabular-nums transition-colors hover:bg-raised/50 [&>td]:px-5 [&>td]:py-3" onClick={() => setOpen(open === s.id ? null : s.id)}>
                    <td className="whitespace-nowrap text-dim">{time(s.signalledAt)}</td><td><Origin s={s} /></td>
                    <td><button aria-expanded={open === s.id} className="hover:underline"><Trade s={s} /></button></td>
                    <td className="whitespace-nowrap">{entryText(s)}</td><td><StopText s={s} /></td><td>{s.takeProfit.join(', ') || 'none'}</td>
                    <td>{Math.round(s.confidence * 100)}%</td><td><Status status={s.status} /></td>
                  </tr>
                  {open === s.id && <tr><td colSpan={8} className="bg-ground/40 p-5"><Detail s={s} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.signals.length === limit && limit < 200 && <button className="btn m-4" onClick={() => setLimit(200)}>Show more</button>}
    </section>
  );
}

const TITLES: Record<string, string> = {
  NEW_TRADE: 'Received', ENTRY_UPDATE: 'Entry update', SL_UPDATE: 'Stop update', TP_UPDATE: 'Target update', PARTIAL_CLOSE: 'Partial close', CLOSE_TRADE: 'Closed', CANCEL_SIGNAL: 'Cancelled', STATUS_CHANGE: 'Status change',
};
const WHY: Record<string, string> = { approved: 'Approved', rejected: 'Rejected', edited: 'Message edited', limits: 'Your limits changed' };
type Snapshot = { levels: SignalLevels; status: SignalStatus };

function changes(e: SignalEvent): string {
  const { from, to } = e.payload as { from?: Snapshot; to?: Snapshot };
  if (!from || !to) return '';
  const rows = (s: Snapshot) => ({ instrument: s.levels.instrument ?? 'unknown', direction: s.levels.direction?.toLowerCase() ?? 'unclear', entry: entryText(s.levels), stop: s.levels.stopLoss ?? 'none', target: s.levels.takeProfit.join(', ') || 'none', status: statusLabel(s.status).toLowerCase() });
  const a = rows(from), b = rows(to);
  return (Object.keys(a) as (keyof typeof a)[]).filter((k) => a[k] !== b[k]).map((k) => `${k} ${a[k]} → ${b[k]}`).join('; ');
}

function ReplayButton({ id }: { id: string }) {
  const [text, setText] = useState('');
  const run = async () => { setText('Please wait…'); try { await api('POST', '/replays', { signalId: id, at: null }); setText('Started. The result appears in Trade history.'); } catch (e) { setText(errorText(e)); } };
  return <p><button className="btn" onClick={run}>Replay on past prices</button> <span role="status" className="text-dim">{text}</span></p>;
}

function Detail({ s }: { s: Signal }) {
  const { data, error } = useLive<{ events: SignalEvent[] }>(`/signals/${s.id}/history`);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-3">
        <Quote text={s.text} />
        {s.pictureOf && <Picture of={s.pictureOf} />}
        {s.reasons.length > 0 && <Reasons reasons={s.reasons} />}
        <p className="text-dim">{s.channel && `From ${s.channel}. `}Read by {s.extractor}.{s.timeframe && ` Timeframe ${s.timeframe}.`}{s.expiresAt && ` Valid until ${time(s.expiresAt)}.`}{['PENDING', 'APPROVED'].includes(s.status) && ' Waiting to be paper traded.'}</p>
        {s.instrument && s.direction && <ReplayButton id={s.id} />}
      </div>
      <div>
        <h3 className="font-semibold">History</h3>
        {error && <p role="alert" className="text-down">{error}</p>}
        <ol className="mt-1 space-y-2">
          {data?.events.map((e) => (
            <li key={e.id}><span className="text-dim tabular-nums">{time(e.createdAt)}</span> {WHY[String(e.payload.why)] ?? TITLES[e.type] ?? e.type}
              {changes(e) && <span className="block text-dim">{changes(e)}</span>}
              {e.type !== 'NEW_TRADE' && e.type !== 'STATUS_CHANGE' && e.text && <span className="block break-words text-dim">“{e.text}”</span>}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
