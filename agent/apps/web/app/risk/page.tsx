'use client';
import { fixedLots, sizePosition, USUAL_CONTRACTS, type RiskConfig, type SystemSettings } from '@agent/shared';
import { Calculator, LockKeyhole, Plus, ShieldCheck, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { RiskSummary } from '../../components/risk-summary';
import { useAgent } from '../../components/session';
import { api, ApiError, errorText, time } from '../../lib/api';

type NumberKey = Exclude<keyof RiskConfig, 'telegramRetest' | 'telegramCloseOnly' | 'ownPictures' | 'blockedInstruments' | 'stopDistances' | 'breakevenDistances' | 'fixedLots'>;
const FIELDS: { key: NumberKey; label: string; unit: string; help: string; max: number; step: number; min?: number }[] = [
  { key: 'riskPerTradePct', label: 'Risk per trade', unit: '% of equity', help: 'The most one trade can lose at its stop. Not used for markets with your own size in lots.', max: 2, step: 0.01 },
  { key: 'maxDailyLossPct', label: 'Daily loss limit', unit: '% of equity', help: 'New trading locks at this loss, until you unlock it the next day.', max: 10, step: 0.01 },
  { key: 'maxLosingTrades', label: 'Losing trades a day', unit: 'trades', help: 'After this many losses nothing new opens until the next trading day. Then it goes on by itself. A trade stopped at its entry does not count.', max: 20, step: 1 },
  { key: 'maxOpenTrades', label: 'Open trades', unit: 'trades', help: 'The most positions open at once.', max: 20, step: 1 },
  { key: 'maxCombinedRiskPct', label: 'Combined open risk', unit: '% of equity', help: 'Total loss if every open trade hits its stop.', max: 10, step: 0.01 },
  { key: 'maxSpreadPctOfStop', label: 'Maximum spread', unit: '% of stop distance', help: 'A signal is rejected when the spread is wider.', max: 100, step: 0.1 },
  { key: 'maxEntryDriftPctOfStop', label: 'Late entry', unit: '% of stop distance', help: 'A signal to enter now is dropped when the price has moved further past its entry.', max: 100, step: 0.1 },
  { key: 'maxLeverage', label: 'Maximum leverage', unit: 'times equity', help: 'Market value of all trades together. A larger trade is made smaller.', max: 100, step: 0.1, min: 1 },
  { key: 'dailyResetHourUtc', label: 'New trading day starts', unit: 'hour, UTC', help: 'The daily loss is counted from here. A change applies from the next day.', max: 23, step: 1, min: 0 },
  { key: 'marketSignalMinutes', label: 'Market signal lifetime', unit: 'minutes', help: 'A signal to enter now expires after this.', max: 240, step: 1 },
  { key: 'pendingSignalHours', label: 'Pending signal lifetime', unit: 'hours', help: 'A limit or stop order signal expires after this.', max: 168, step: 1 },
];

export default function RiskPage() {
  const { overview, applySettings, user } = useAgent();
  const risk = overview!.settings.risk;
  const readOnly = user.role !== 'OWNER';
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = overview!.settings.controls.dailyLockUntil;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      ...Object.fromEntries(FIELDS.map(({ key }) => [key, Number(f.get(key))])),
      stopDistances: Object.fromEntries(f.getAll('stopMarket').map((m, i) => [String(m).trim().toUpperCase(), Number(f.getAll('stopDistance')[i])] as const).filter(([m]) => m)),
      breakevenDistances: Object.fromEntries(f.getAll('stopMarket').map((m, i) => [String(m).trim().toUpperCase(), Number(f.getAll('breakeven')[i])] as const).filter(([m, v]) => m && v)),
      fixedLots: Object.fromEntries(f.getAll('stopMarket').map((m, i) => [String(m).trim().toUpperCase(), Number(f.getAll('lots')[i])] as const).filter(([m, v]) => m && v)),
      telegramRetest: f.get('telegramRetest') === 'on',
      telegramCloseOnly: f.get('telegramCloseOnly') === 'on',
      ownPictures: f.get('ownPictures') === 'on',
      blockedInstruments: String(f.get('blockedInstruments')).split(/[\s,]+/).filter(Boolean),
    };
    setBusy(true);
    setStatus(null);
    setIssues({});
    try {
      applySettings(await api<SystemSettings>('PUT', '/settings/risk', body));
      setStatus({ ok: true, text: 'Risk limits saved.' });
    } catch (err) {
      if (err instanceof ApiError) setIssues(Object.fromEntries(err.issues.map((i) => [i.path.split('.')[0]!, i.message])));
      setStatus({ ok: false, text: errorText(err) });
    }
    setBusy(false);
  }

  return (
    <>
      <h1 className="page-title">Risk management</h1>
      <p className="mt-1 max-w-prose text-dim">Your stop distances, signal lifetimes and blocked instruments apply to every signal now. The other limits are checked before each trade. A signal without a stop loss, or a duplicate, is always rejected.</p>
      {locked && <Locked until={locked} />}
      <div className="mt-5 grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
      {/* Remounts when limits change elsewhere, so the form never shows old values. */}
      <form key={JSON.stringify(risk)} onSubmit={submit} className="panel">
        <div className="divide-y divide-line/60">
          <label className="flex items-start gap-3 px-5 py-4"><input type="checkbox" name="telegramRetest" defaultChecked={risk.telegramRetest} disabled={readOnly} className="mt-1 size-5 shrink-0 accent-sky" />
            <span><span className="font-medium">Telegram plans wait for a candle close</span><span className="block text-dim">A sell waits for a candle to close below its level, a buy for one to close above. A message that says “now” starts at once.</span></span></label>
          <label className="flex items-start gap-3 px-5 py-4"><input type="checkbox" name="telegramCloseOnly" defaultChecked={risk.telegramCloseOnly} disabled={readOnly} className="mt-1 size-5 shrink-0 accent-sky" />
            <span><span className="font-medium">Enter at the candle close, without the retest</span><span className="block text-dim">The trade starts as soon as that candle has closed, even when the message says “after retest”. Switched off, the price also has to come back to the level.</span></span></label>
          <label className="flex items-start gap-3 px-5 py-4"><input type="checkbox" name="ownPictures" defaultChecked={risk.ownPictures} disabled={readOnly} className="mt-1 size-5 shrink-0 accent-sky" />
            <span><span className="font-medium">Trade the pictures I send to my bot</span><span className="block text-dim">A chart with a long or short box waits like your other Telegram plans, without asking first. When anything on it is not clear, the agent still asks.</span></span></label>
          <StopDistances risk={risk} readOnly={readOnly} issue={issues.stopDistances ?? issues.breakevenDistances ?? issues.fixedLots} />
          {FIELDS.map((x) => (
            <Row key={x.key} id={x.key} label={x.label} help={x.help} issue={issues[x.key]}>
              <input id={x.key} name={x.key} type="number" inputMode="decimal" min={x.min ?? x.step} max={x.max} step={x.step} required readOnly={readOnly}
                defaultValue={risk[x.key]} aria-invalid={!!issues[x.key]} aria-describedby={`${x.key}-help`} className="field w-28 text-right tabular-nums" />
              <span className="text-dim">{x.unit}</span>
            </Row>
          ))}
          <Row id="blockedInstruments" label="Blocked instruments" help="Broker symbols never to trade, such as BTCUSD. Leave empty to allow all." issue={issues.blockedInstruments}>
            <input id="blockedInstruments" name="blockedInstruments" readOnly={readOnly} defaultValue={risk.blockedInstruments.join(', ')}
              aria-invalid={!!issues.blockedInstruments} aria-describedby="blockedInstruments-help" className="field" />
          </Row>
        </div>
        <div className="flex flex-wrap items-center gap-4 border-t border-line/60 px-5 py-4">
          {readOnly ? <p className="text-dim">Only the owner can change these limits.</p> : <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save limits'}</button>}
          {status && !status.ok && <p role="alert" className="text-down">{status.text}</p>}
        </div>
      </form>
      <div className="grid gap-4">
      <section className="panel" aria-label="Limits in force"><h2 className="panel-title"><ShieldCheck aria-hidden className="size-5 text-sky" />In force now</h2><RiskSummary /></section>
      <SizeCalculator risk={risk} />
      </div>
      </div>
      <p role="status" className="mt-3 min-h-5 text-up">{status?.ok && status.text}</p>
    </>
  );
}

function Row({ id, label, help, issue, children }: { id: string; label: string; help: string; issue?: string; children: React.ReactNode }) {
  return (
    <div className="grid items-center gap-x-6 gap-y-2 px-5 py-4 sm:grid-cols-2">
      <div>
        <label htmlFor={id} className="font-medium">{label}</label>
        <p id={`${id}-help`} className={issue ? 'text-down' : 'text-dim'}>{issue ?? help}</p>
      </div>
      <div className="flex items-center gap-3">{children}</div>
    </div>
  );
}

function StopDistances({ risk, readOnly, issue }: { risk: RiskConfig; readOnly: boolean; issue?: string }) {
  const [rows, setRows] = useState(() => [...new Set([...Object.keys(risk.stopDistances), ...Object.keys(risk.breakevenDistances), ...Object.keys(risk.fixedLots)])]
    .map((market, id) => ({ id, market, stop: String(risk.stopDistances[market] ?? ''), breakeven: String(risk.breakevenDistances[market] ?? ''), lots: String(risk.fixedLots[market] ?? '') })));
  const columns = 'grid grid-cols-3 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_7.5rem_7.5rem_7.5rem_2.75rem]';
  return (
    <fieldset className="space-y-3 px-5 py-4" disabled={readOnly}>
      <div>
        <legend className="float-left w-full font-medium">Stop, breakeven and size</legend>
        <p className={issue ? 'text-down' : 'text-dim'}>{issue ?? 'Stop and breakeven are price distances from the entry. Your stop replaces the one in the signal. When a trade is in profit by the breakeven distance, its stop moves to the entry. Leave breakeven empty to keep the stop where it is. Size is in lots and always the same; leave it empty to use the risk per trade. Markets not listed here ask you every time.'}</p>
      </div>
      <div className="space-y-2">
        <div aria-hidden className={`${columns} text-xs text-dim max-sm:hidden!`}><span>Market</span><span className="text-right">Stop</span><span className="text-right">Breakeven</span><span className="text-right">Lots</span></div>
        {rows.map((r) => (
          <div key={r.id} className={columns}>
            <input name="stopMarket" aria-label="Market" defaultValue={r.market} placeholder="XAGUSD" pattern="[A-Za-z0-9._#\-]{2,32}" title="A symbol such as XAGUSD" required spellCheck={false} className="field uppercase max-sm:order-1 max-sm:col-span-2" />
            <label className="max-sm:order-3"><span className="text-xs text-dim sm:hidden">Stop</span><input name="stopDistance" aria-label={`Stop distance${r.market && ` for ${r.market}`}`} type="number" inputMode="decimal" step="any" min="0.00001" required defaultValue={r.stop} className="field text-right tabular-nums" /></label>
            <label className="max-sm:order-3"><span className="text-xs text-dim sm:hidden">Breakeven</span><input name="breakeven" aria-label={`Breakeven${r.market && ` for ${r.market}`}`} type="number" inputMode="decimal" step="any" min="0.00001" defaultValue={r.breakeven} className="field text-right tabular-nums" /></label>
            <label className="max-sm:order-3"><span className="text-xs text-dim sm:hidden">Lots</span><input name="lots" aria-label={`Lots${r.market && ` for ${r.market}`}`} type="number" inputMode="decimal" step="any" min="0.00001" max="10" defaultValue={r.lots} className="field text-right tabular-nums" /></label>
            {!readOnly && <button type="button" className="icon-btn max-sm:order-2 max-sm:justify-self-end" aria-label={`Remove ${r.market || 'this market'}`} onClick={() => setRows(rows.filter((x) => x !== r))}><X aria-hidden className="size-4" /></button>}
          </div>
        ))}
        {!readOnly && <button type="button" className="btn" onClick={() => setRows([...rows, { id: Math.max(-1, ...rows.map((r) => r.id)) + 1, market: '', stop: '', breakeven: '', lots: '' }])}><Plus aria-hidden className="size-4" />Add a market</button>}
      </div>
    </fieldset>
  );
}

function Locked({ until }: { until: string }) {
  const { applySettings, user } = useAgent();
  const [error, setError] = useState('');
  const release = async () => { try { applySettings(await api<SystemSettings>('POST', '/controls/daily-lock/release')); } catch (e) { setError(errorText(e)); } };
  return (
    <section className="panel mt-5 border-down/50! p-5" aria-label="Daily loss lock">
      <h2 className="flex items-center gap-2 font-semibold"><LockKeyhole aria-hidden className="size-5 text-down" />New trading is locked</h2>
      <p className="mt-1 text-dim">The daily loss limit was reached. Open trades keep their stops and targets. You can unlock from {time(until)}. New trading then stays off until you turn it on.</p>
      {error && <p role="alert" className="mt-2 text-down">{error}</p>}
      {user.role === 'OWNER' && <button className="btn mt-3" onClick={release}>Unlock</button>}
    </section>
  );
}

/** Uses the same calculation as the risk engine. */
function SizeCalculator({ risk }: { risk: RiskConfig }) {
  const [balance, setBalance] = useState('1000');
  const markets = Object.keys(USUAL_CONTRACTS).filter((m) => risk.stopDistances[m]);
  const [picked, setPicked] = useState('XAUUSD');
  const market = markets.includes(picked) ? picked : markets[0];
  if (!market) return null;
  const spec = USUAL_CONTRACTS[market]!, distance = risk.stopDistances[market]!, equity = Number(balance);
  const lots = fixedLots(market, risk.fixedLots), limit = lots === null ? risk.riskPerTradePct : Math.min(risk.maxCombinedRiskPct, risk.maxDailyLossPct);
  const allowed = (equity * limit) / 100, least = lots ?? spec.minLot;
  const loss = (sizePosition({ budget: 0, distance, spec }).smallestRisk / spec.minLot) * least;
  const size = lots === null ? sizePosition({ budget: allowed, distance, spec }) : { volume: loss <= allowed + 1e-9 ? lots : 0, risk: loss };
  const needed = Math.ceil((loss / limit) * 100);
  return (
    <section className="panel" aria-label="Position size">
      <h2 className="panel-title"><Calculator aria-hidden className="size-5 text-sky" />Position size</h2>
      <div className="space-y-3 p-5">
        <label className="block">Account balance (USD)<input className="field mt-1 tabular-nums" type="number" inputMode="decimal" min="0" value={balance} onChange={(e) => setBalance(e.target.value)} /></label>
        <label className="block">Market<select className="field mt-1" value={market} onChange={(e) => setPicked(e.target.value)}>{markets.map((m) => <option key={m}>{m}</option>)}</select></label>
        <dl className="space-y-2 tabular-nums" aria-live="polite">
          {[['Your stop', `${distance} from entry`], [`Allowed loss (${limit}%)`, equity > 0 ? `$${allowed.toFixed(2)}` : '–'], ['Position', size.volume ? `${size.volume} lots` : 'No trade'], ['Loss at the stop', size.volume ? `$${size.risk.toFixed(2)}` : '–']].map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt className="text-dim">{k}</dt><dd className="font-semibold">{v}</dd></div>)}
        </dl>
        {equity > 0 && !size.volume && <p className="text-warn">{lots === null ? 'The smallest trade' : 'Your size'}, {least} lots, would lose ${loss.toFixed(2)}. That needs a balance of at least ${needed.toLocaleString('en-US')} at {limit}% risk.</p>}
        <p className="text-xs text-dim">Uses your saved limits and the usual contract ({spec.size}), without commission. Real trades use the values of your Exness account.</p>
      </div>
    </section>
  );
}
