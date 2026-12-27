'use client';
import type { ExnessLink, PaperView } from '@agent/shared';
import { Download, MonitorSmartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import { useAgent, useLive } from './session';
import { amount, Badge } from './ui';

export function ExnessPanel() {
  const { user } = useAgent();
  const { data: x, error, reload } = useLive<ExnessLink>('/exness', 'sources');
  // The state also changes when nothing arrives any more, and nothing announces that.
  useEffect(() => { const t = setInterval(() => void reload(), 5000); return () => clearInterval(t); }, [reload]);
  return (
    <section className="panel" aria-label="Exness prices">
      <h2 className="panel-title"><MonitorSmartphone aria-hidden className="size-5 text-sky" />Exness prices {x && <Badge tone={x.state === 'LIVE' ? 'up' : x.state === 'PROBLEM' ? 'down' : 'dim'}>{x.state === 'LIVE' ? 'Live' : x.state === 'PROBLEM' ? 'Problem' : 'Not connected'}</Badge>}</h2>
      <div className="space-y-3 px-5 py-4">
        {error && <p role="alert" className="text-down">{error}</p>}
        {x?.state === 'LIVE' ? <p>{x.detail}. {x.instruments} markets, account in {x.currency}, leverage 1:{x.leverage}.</p> : <>
          {x?.state === 'PROBLEM' && <p role="alert" className="text-down">{x.detail}</p>}
          <p className="text-dim">Prices come from MetaTrader 5 on your Windows PC. Paper trading runs while they arrive.</p>
          <ol className="list-decimal space-y-1 pl-5"><li>On the PC, install MetaTrader 5 from Exness and sign in to your <strong>demo</strong> account there.</li><li>Open this page on the PC and download the file below.</li><li>Open the file and leave its window open.</li></ol>
          <p className="text-dim">The file sends prices, carries out the agent&rsquo;s orders on a demo account if you allow it below, and keeps backups. It stops at a real account, and your Exness password stays in MetaTrader. It holds a private key for this agent, so do not share it.</p>
        </>}
        {user.role === 'OWNER' && <a className={`btn ${x?.state === 'LIVE' ? '' : 'btn-primary'}`} href="/api/exness/program" download><Download aria-hidden className="size-4" />Download for Windows</a>}
      </div>
    </section>
  );
}

export function PaperPanel() {
  const { user } = useAgent();
  const { data, error, reload } = useLive<PaperView>('/paper', 'trades');
  const a = data?.account;
  const [draft, setDraft] = useState<{ commission: string; slippage: string; swap: boolean } | null>(null), [balance, setBalance] = useState('');
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const v = draft ?? (a ? { commission: String(a.costs.commissionPerLot), slippage: String(a.costs.slippagePct), swap: a.costs.chargeSwap } : null);
  async function run(fn: () => Promise<unknown>, done: string) {
    setMessage(null);
    try { await fn(); await reload(); setDraft(null); setMessage({ bad: false, text: done }); } catch (e) { setMessage({ bad: true, text: errorText(e) }); }
  }
  return (
    <section className="panel" aria-label="Paper account">
      <h2 className="panel-title">Paper account</h2>
      {error && <p role="alert" className="px-5 pt-4 text-down">{error}</p>}
      {data && !a && <p className="px-5 py-4 text-dim">It starts with the balance of your Exness demo account when the first prices arrive. The money is simulated.</p>}
      {a && v && (
        <fieldset disabled={user.role !== 'OWNER'} className="space-y-5 p-5">
          <p>Started with {amount(a.startBalance, a.currency)}, leverage 1:{a.leverage}. The money is simulated.</p>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api('PUT', '/paper/costs', { commissionPerLot: Number(v.commission), slippagePct: Number(v.slippage), chargeSwap: v.swap }), 'Costs saved. They apply from now on.'); }}>
            <div className="grid gap-4 sm:grid-cols-2">
              <label>Commission per lot ({a.currency})<input className="field mt-1" inputMode="decimal" value={v.commission} onChange={(e) => setDraft({ ...v, commission: e.target.value })} /><span className="mt-1 block text-xs text-dim">Opening and closing together. Standard accounts: 0.</span></label>
              <label>Slippage (% of the spread)<input className="field mt-1" inputMode="decimal" value={v.slippage} onChange={(e) => setDraft({ ...v, slippage: e.target.value })} /><span className="mt-1 block text-xs text-dim">How much worse than the price a trade fills.</span></label>
            </div>
            <label className="flex items-center gap-2.5"><input type="checkbox" checked={v.swap} onChange={(e) => setDraft({ ...v, swap: e.target.checked })} />Charge overnight costs. Turn off for a swap-free account.</label>
            <button className="btn btn-primary">Save costs</button>
          </form>
          <form className="flex flex-wrap items-end gap-3 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); void run(() => api('POST', '/paper/restart', { balance: Number(balance) }), 'The paper account started again.'); }}>
            <label className="min-w-44 flex-1">Start again with ({a.currency})<input className="field mt-1" inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} required /></label>
            <button className="btn">Start again</button>
          </form>
        </fieldset>
      )}
      {message && <p role={message.bad ? 'alert' : 'status'} className={`px-5 pb-4 ${message.bad ? 'text-down' : 'text-up'}`}>{message.text}</p>}
    </section>
  );
}
