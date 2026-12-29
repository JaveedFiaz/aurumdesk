'use client';
import type { EstimateView } from '@agent/shared';
import { Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorText, time } from '../lib/api';
import { useAgent, useLive } from './session';
import { Badge } from './ui';

type Item = EstimateView['markets'][number];
const STATE: Record<Item['state'], [string, 'up' | 'warn' | 'dim' | 'down']> = { OK: ['Ready', 'up'], CHECK: ['Compare now', 'warn'], CLOSED: ['Closed', 'dim'], WAIT: ['One moment', 'dim'], DOWN: ['No price', 'down'] };

/** Paper trading with a phone only. */
export function EstimatePanel() {
  const { user } = useAgent(), owner = user.role === 'OWNER';
  const { data: v, error, reload } = useLive<EstimateView>('/estimate', 'sources');
  const [balance, setBalance] = useState('10000'), [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  useEffect(() => { const t = setInterval(() => void reload(), 3000); return () => clearInterval(t); }, [reload]);
  async function run(fn: () => Promise<unknown>, done: string) {
    setMessage(null);
    try { await fn(); await reload(); setMessage({ bad: false, text: done }); return true; } catch (e) { setMessage({ bad: true, text: errorText(e) }); return false; }
  }
  return (
    <section className="panel" aria-label="Paper trading without a PC">
      <h2 className="panel-title"><Smartphone aria-hidden className="size-5 text-sky" />Paper trading without a PC {v && <Badge tone={v.enabled ? 'up' : 'dim'}>{v.enabled ? 'On' : 'Off'}</Badge>}</h2>
      <div className="space-y-4 px-5 py-4">
        {error && <p role="alert" className="text-down">{error}</p>}
        <p className="text-dim">The agent follows a public price and adds the difference to your Exness price. You measure that difference every three days for gold and every day for Bitcoin. Simulated money only, for gold and Bitcoin.</p>
        {v?.exness && <p className="text-up">Your PC sends real Exness prices now, so new trades use those.</p>}
        {v?.markets.map((m) => <Market key={m.instrument} m={m} owner={owner} onSave={(bid, ask) => run(() => api('POST', '/estimate/check', { instrument: m.instrument, bid, ask }), `${m.name} compared.`)} />)}
        {v && owner && (
          <form className="flex flex-wrap items-end gap-3 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); void run(() => api('PUT', '/estimate', { enabled: !v.enabled, ...(!v.enabled && v.needsBalance && { balance: Number(balance) }) }), v.enabled ? 'Turned off.' : 'Turned on.'); }}>
            {!v.enabled && v.needsBalance && <label className="min-w-40 flex-1">Simulated money (USD)<input className="field mt-1" inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} required /></label>}
            <button className={`btn ${v.enabled ? '' : 'btn-primary'}`}>{v.enabled ? 'Turn off' : 'Turn on'}</button>
          </form>
        )}
        {v?.enabled && <p className="text-dim">Trades start when Trading mode is “Demo auto trading” and New trading is on. Keep this page open while a trade runs: the free server sleeps after about 15 minutes without visitors, and then nobody watches the stop.</p>}
        {message && <p role={message.bad ? 'alert' : 'status'} className={message.bad ? 'text-down' : 'text-up'}>{message.text}</p>}
      </div>
    </section>
  );
}

function Market({ m, owner, onSave }: { m: Item; owner: boolean; onSave: (bid: number, ask: number) => Promise<boolean> }) {
  const [bid, setBid] = useState(''), [ask, setAsk] = useState(''), [busy, setBusy] = useState(false), c = m.check;
  const number = (s: string) => Number(s.replace(/[\s,]/g, ''));
  return (
    <form className="rounded-xl border border-line p-4" aria-label={m.name} onSubmit={async (e) => { e.preventDefault(); setBusy(true); if (await onSave(number(bid), number(ask))) { setBid(''); setAsk(''); } setBusy(false); }}>
      <div className="flex flex-wrap items-center gap-2.5"><h3 className="font-semibold">{m.name}</h3><Badge tone={STATE[m.state][1]}>{STATE[m.state][0]}</Badge>{m.bid !== null && <span className="ml-auto font-mono text-sm">{m.bid} / {m.ask}</span>}</div>
      <p className="mt-1 text-sm text-dim">{m.detail} Follows {m.source}.</p>
      {c && <p className="mt-1 text-sm text-dim">Difference {c.difference > 0 ? '+' : ''}{c.difference}, sure to about {c.unsure}. Measured {time(c.at)}.{c.moved && ` It changed by ${Math.abs(c.moved.by)} in ${c.moved.hours} hours.`}</p>}
      {owner && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="min-w-28 flex-1 text-sm">Sell price in Exness<input className="field mt-1" inputMode="decimal" value={bid} onChange={(e) => setBid(e.target.value)} required /></label>
          <label className="min-w-28 flex-1 text-sm">Buy price in Exness<input className="field mt-1" inputMode="decimal" value={ask} onChange={(e) => setAsk(e.target.value)} required /></label>
          <button className="btn" disabled={busy}>Save</button>
        </div>
      )}
    </form>
  );
}
