'use client';
import { fixedLots, stopPlan, type Approval, type Signal, type SignalEdit } from '@agent/shared';
import { useState } from 'react';
import { useAgent, useLive } from '../../components/session';
import { entryText, eventText, Picture, Quote, Reasons, SOURCE_LABEL, StopText, Trade } from '../../components/signal';
import { api, errorText, time } from '../../lib/api';

export default function ApprovalsPage() {
  const { data, error, reload } = useLive<{ approvals: Approval[] }>('/approvals');
  return (
    <>
      <h1 className="page-title">Approvals</h1>
      <p className="mt-1 max-w-prose text-dim">Signals that are not clear enough to handle automatically. An approved signal is paper traded when new trading is on and every risk check passes.</p>
      {error && <p role="alert" className="mt-4 text-down">{error}</p>}
      {data?.approvals.length === 0 && <p className="panel empty mt-5">Nothing is waiting for you.</p>}
      <div className="mt-4 space-y-4">
        {/* A changed signal starts over, so old edits are never applied to new prices. */}
        {data?.approvals.map((a) => <Card key={`${a.id}:${a.signal?.version ?? ''}`} a={a} reload={reload} />)}
      </div>
    </>
  );
}

type Form = Record<'instrument' | 'direction' | 'entryType' | 'entryMin' | 'entryMax' | 'stopLoss' | 'takeProfit', string>;
const toForm = (s: Signal): Form => ({
  instrument: s.instrument ?? '', direction: s.direction ?? '', entryType: s.entryType ?? '', entryMin: `${s.entryMin ?? ''}`, entryMax: `${s.entryMax ?? ''}`, stopLoss: `${s.stopLoss ?? ''}`, takeProfit: s.takeProfit.join(', '),
});

function toEdit(f: Form): SignalEdit {
  const price = (v: string, name: string) => {
    if (!v.trim()) return null;
    const n = Number(v);
    if (!(n > 0)) throw new Error(`${name} must be a price.`);
    return n;
  };
  if (!f.instrument.trim()) throw new Error('Enter the instrument.');
  if (!f.direction) throw new Error('Choose buy or sell.');
  if (!f.entryType) throw new Error('Choose the entry type.');
  return {
    instrument: f.instrument, direction: f.direction as SignalEdit['direction'], entryType: f.entryType as SignalEdit['entryType'],
    entryMin: price(f.entryMin, 'Entry from'), entryMax: price(f.entryMax, 'Entry to'), stopLoss: price(f.stopLoss, 'Stop loss'),
    takeProfit: f.takeProfit.split(/[\s,]+/).filter(Boolean).map((v) => price(v, 'Every take profit')!),
  };
}

/** Says so when the stop typed here will be replaced by the owner's distance. */
function OwnStop({ form }: { form: Form }) {
  const { stopDistances } = useAgent().overview!.settings.risk;
  const n = (v: string) => (Number(v) > 0 ? Number(v) : null);
  const plan = stopPlan({ instrument: form.instrument.trim().toUpperCase(), direction: (form.direction || null) as SignalEdit['direction'], entryType: (form.entryType || null) as SignalEdit['entryType'],
    entryMin: n(form.entryMin) ?? n(form.entryMax), entryMax: n(form.entryMax) ?? n(form.entryMin), stopLoss: n(form.stopLoss), takeProfit: [] }, stopDistances);
  return plan.own && <p className="col-span-full text-dim">The trade uses your stop distance of {plan.distance}{plan.stop !== null && `, so the stop is ${plan.stop}`}. The stop above stays in the history.</p>;
}

function Card({ a, reload }: { a: Approval; reload: () => Promise<void> }) {
  const { user, overview } = useAgent();
  const s = a.signal;
  const original = s && toForm(s);
  const [form, setForm] = useState<Form | null>(s && s.reasons.some((r) => r.level === 'FIX') ? original : null);
  const [chosen, setChosen] = useState(a.candidates.length === 1 ? a.candidates[0]!.id : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = form && JSON.stringify(form) !== JSON.stringify(original);

  async function decide(what: 'approve' | 'reject') {
    setError('');
    setBusy(true);
    try {
      const body = what === 'reject' ? undefined : s ? { version: s.version, ...(changed && { edit: toEdit(form) }) } : { signalId: chosen };
      await api('POST', `/approvals/${a.id}/${what}`, body);
    } catch (e) { setError(errorText(e)); }
    await reload();
    setBusy(false);
  }
  const field = (k: keyof Form, label: string) => (
    <label>{label}<input className="field mt-1" value={form![k]} spellCheck={false} inputMode={k === 'instrument' || k === 'takeProfit' ? 'text' : 'decimal'} onChange={(e) => setForm({ ...form!, [k]: e.target.value })} /></label>
  );

  return (
    <article className="panel p-5" aria-label={s ? `${s.direction ?? 'Unclear'} ${s.instrument ?? 'unknown'}` : eventText(a.update!)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="text-base font-semibold">{s ? <Trade s={s} /> : eventText(a.update!)}</h2>
        <p className="text-dim">{SOURCE_LABEL[a.source]}{a.channel && ` (${a.channel})`}, {time(s?.signalledAt ?? a.requestedAt)}{s?.expiresAt && `, valid until ${time(s.expiresAt)}`}</p>
      </div>
      <div className="mt-3 grid gap-5 lg:grid-cols-2">
        <div><h3 className="mb-1 text-dim">Original message</h3><div className="space-y-3"><Quote text={a.text} />{a.pictureOf && <Picture of={a.pictureOf} />}</div></div>
        <div><h3 className="mb-1 text-dim">What needs your decision</h3><Reasons reasons={a.reasons} /></div>
      </div>
      {s && !form && (
        <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-2 tabular-nums">
          {[['Entry', entryText(s)], ['Stop', <StopText key="stop" s={s} />], ['Target', s.takeProfit.join(', ') || 'none'], ['Reading certainty', `${Math.round(s.confidence * 100)}%`]].map(([k, v]) => <div key={String(k)}><dt className="text-dim">{k}</dt><dd>{v}</dd></div>)}
          <div><dt className="text-dim">Size</dt><dd>{fixedLots(s.instrument, overview!.settings.risk.fixedLots) !== null ? `${fixedLots(s.instrument, overview!.settings.risk.fixedLots)} lots` : `at most ${overview!.settings.risk.riskPerTradePct}% of equity at risk`}</dd></div>
        </dl>
      )}
      {form && (
        <fieldset className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4" disabled={user.role === 'VIEWER' || busy}>
          {field('instrument', 'Instrument')}
          <label>Direction<select className="field mt-1" value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}><option value="">Choose</option><option value="BUY">Buy</option><option value="SELL">Sell</option></select></label>
          <label>Entry type<select className="field mt-1" value={form.entryType} onChange={(e) => setForm({ ...form, entryType: e.target.value })}><option value="">Choose</option><option value="MARKET">Now</option><option value="LIMIT">Limit order</option><option value="STOP">Stop order</option></select></label>
          {field('entryMin', 'Entry from')}{field('entryMax', 'Entry to')}{field('stopLoss', 'Stop loss')}{field('takeProfit', 'Take profit')}
          <OwnStop form={form} />
        </fieldset>
      )}
      {!s && (
        <fieldset className="mt-4" disabled={user.role === 'VIEWER' || busy}>
          <legend className="text-dim">Which signal does this change?</legend>
          {a.candidates.length === 0 && <p className="mt-1">None of the matching signals is open any more. Reject this update.</p>}
          {a.candidates.map((c) => (
            <label key={c.id} className="mt-2 flex cursor-pointer gap-3"><input type="radio" name={a.id}  checked={chosen === c.id} onChange={() => setChosen(c.id)} />
              <span className="tabular-nums"><Trade s={c} /> <span className="text-dim">entry {entryText(c)}, stop {c.stopLoss ?? 'none'}, target {c.takeProfit.join(', ') || 'none'}, {SOURCE_LABEL[c.source]} {time(c.signalledAt)}</span></span></label>
          ))}
        </fieldset>
      )}
      {error && <p role="alert" className="mt-3 text-down">{error}</p>}
      {user.role !== 'VIEWER' && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="btn btn-good" disabled={busy || (!s && !chosen)} onClick={() => decide('approve')}>{s ? (changed ? 'Approve with changes' : 'Approve') : 'Apply to this signal'}</button>
          <button className="btn btn-bad" disabled={busy} onClick={() => decide('reject')}>Reject</button>
          {s && !form && <button className="btn" disabled={busy} onClick={() => setForm(original)}>Edit</button>}
        </div>
      )}
    </article>
  );
}
