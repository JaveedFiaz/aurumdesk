'use client';
import type { RiskConfig, SystemSettings } from '@agent/shared';
import { ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { RiskSummary } from '../../components/risk-summary';
import { useAgent } from '../../components/session';
import { api, ApiError, errorText } from '../../lib/api';

type NumberKey = Exclude<keyof RiskConfig, 'blockedInstruments'>;
const FIELDS: { key: NumberKey; label: string; unit: string; help: string; max: number; step: number }[] = [
  { key: 'riskPerTradePct', label: 'Risk per trade', unit: '% of equity', help: 'The most one trade can lose at its stop.', max: 2, step: 0.01 },
  { key: 'maxDailyLossPct', label: 'Daily loss limit', unit: '% of equity', help: 'New trading locks for the day at this loss.', max: 10, step: 0.01 },
  { key: 'maxOpenTrades', label: 'Open trades', unit: 'trades', help: 'The most positions open at once.', max: 20, step: 1 },
  { key: 'maxCombinedRiskPct', label: 'Combined open risk', unit: '% of equity', help: 'Total loss if every open trade hits its stop.', max: 10, step: 0.01 },
  { key: 'maxSpreadPctOfStop', label: 'Maximum spread', unit: '% of stop distance', help: 'A signal is rejected when the spread is wider.', max: 100, step: 0.1 },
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

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      ...Object.fromEntries(FIELDS.map(({ key }) => [key, Number(f.get(key))])),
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
      <p className="mt-1 max-w-prose text-dim">Signal lifetimes and blocked instruments apply now. The other limits apply once trading exists. A signal without a stop loss, or a duplicate, is always rejected and cannot be allowed here.</p>
      <div className="mt-5 grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
      {/* Remounts when limits change elsewhere, so the form never shows old values. */}
      <form key={JSON.stringify(risk)} onSubmit={submit} className="panel">
        <div className="divide-y divide-line/60">
          {FIELDS.map((x) => (
            <Row key={x.key} id={x.key} label={x.label} help={x.help} issue={issues[x.key]}>
              <input id={x.key} name={x.key} type="number" inputMode="decimal" min={x.step} max={x.max} step={x.step} required readOnly={readOnly}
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
      <section className="panel" aria-label="Limits in force"><h2 className="panel-title"><ShieldCheck aria-hidden className="size-5 text-sky" />In force now</h2><RiskSummary /></section>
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
