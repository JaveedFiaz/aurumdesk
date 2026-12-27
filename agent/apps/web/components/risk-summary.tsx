'use client';
import { useAgent } from './session';
import { Badge } from './ui';

/** The limits in force and what is known to be used of them. */
export function RiskSummary() {
  const { settings: { risk, controls }, trades } = useAgent().overview!;
  const lots = Object.entries(risk.fixedLots);
  const rows = [...lots.map(([k, v]) => [`${k} size`, `${v} lots`]), [lots.length ? 'Risk per trade, other markets' : 'Risk per trade', `${risk.riskPerTradePct}%`], ['Daily loss limit', `${risk.maxDailyLossPct}%`], ['Combined open risk', `${risk.maxCombinedRiskPct}%`], ['Losing trades today', `${trades.losingToday} of ${risk.maxLosingTrades}`], ['Open trades', `${trades.openPositions} of ${risk.maxOpenTrades}`],
    ...Object.entries(risk.stopDistances).slice(0, 4).map(([k, v]) => [`${k} stop`, risk.breakevenDistances[k] ? `${v}, breakeven at +${risk.breakevenDistances[k]}` : `${v} from entry`])];
  return (
    <div className="p-5">
      <p className="mb-3 flex items-center justify-between gap-4 text-dim">New trades {controls.emergencyStop ? <Badge tone="down">Stopped</Badge> : controls.dailyLockUntil ? <Badge tone="down">Locked</Badge> : controls.newTradingEnabled && trades.losingToday >= risk.maxLosingTrades ? <Badge tone="warn">Stopped until tomorrow</Badge> : controls.newTradingEnabled ? <Badge tone="up">Allowed</Badge> : <Badge tone="warn">Off</Badge>}</p>
      <dl className="space-y-2.5 tabular-nums">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt className="text-dim">{k}</dt><dd className="font-semibold">{v}</dd></div>)}</dl>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10" aria-hidden><div className="h-full rounded-full bg-linear-to-r from-up to-warn" style={{ width: `${Math.min(100, (trades.openPositions / risk.maxOpenTrades) * 100)}%` }} /></div>
    </div>
  );
}
