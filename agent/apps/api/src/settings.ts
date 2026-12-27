import { riskConfigSchema, type LogEntry, type RiskConfig, type SystemSettings, type TradingMode } from '@agent/shared';
import { writeAudit, type AuditInput } from './audit.js';
import type { Bus } from './bus.js';
import { transaction, type Db, type Queryable } from './db/index.js';
import { HttpError } from './errors.js';

interface Row {
  mode: TradingMode;
  monitoring_enabled: boolean;
  new_trading_enabled: boolean;
  emergency_stop: boolean;
  daily_lock_until: Date | null;
  demo_orders: boolean;
  risk: unknown;
  updated_at: Date;
}

const toSettings = (r: Row): SystemSettings => ({
  mode: r.mode,
  demoOrders: r.demo_orders,
  controls: {
    monitoringEnabled: r.monitoring_enabled,
    newTradingEnabled: r.new_trading_enabled,
    emergencyStop: r.emergency_stop,
    dailyLockUntil: r.daily_lock_until?.toISOString() ?? null,
  },
  // Parsed on every read: a corrupted risk row must stop the system, not be used.
  risk: riskConfigSchema.parse(r.risk),
  updatedAt: r.updated_at.toISOString(),
});

export async function getSettings(q: Queryable): Promise<SystemSettings> {
  const { rows } = await q.query<Row>('SELECT * FROM settings');
  if (!rows[0]) throw new Error('Settings row is missing. Run the migrations.');
  return toSettings(rows[0]);
}

export class SettingsService {
  constructor(private readonly db: Db, private readonly bus: Bus) {}

  /** Locks the row, applies the change and its audit record together, then announces both. */
  private async change(fn: (current: SystemSettings) => { next: SystemSettings; audit: AuditInput } | null): Promise<SystemSettings> {
    const out = await transaction(this.db, async (tx): Promise<{ settings: SystemSettings; log?: LogEntry }> => {
      const { rows } = await tx.query<Row>('SELECT * FROM settings FOR UPDATE');
      const current = toSettings(rows[0]!);
      const result = fn(current);
      if (!result) return { settings: current };
      const { mode, controls: c, risk, demoOrders } = result.next;
      const updated = await tx.query<Row>(
        `UPDATE settings SET mode=$1, monitoring_enabled=$2, new_trading_enabled=$3, emergency_stop=$4, risk=$5, daily_lock_until=$6, demo_orders=$7, updated_at=now() RETURNING *`,
        [mode, c.monitoringEnabled, c.newTradingEnabled, c.emergencyStop, risk, c.dailyLockUntil, demoOrders],
      );
      return { settings: toSettings(updated.rows[0]!), log: await writeAudit(tx, result.audit) };
    });
    if (out.log) {
      this.bus.publish({ type: 'settings', payload: out.settings });
      this.bus.publish({ type: 'log', payload: out.log });
    }
    return out.settings;
  }

  setMode(mode: TradingMode, actorId: string) {
    return this.change((s) => {
      if (s.mode === mode) return null;
      return {
        // Either way new trading starts switched off: turning it on is a separate, deliberate step.
        next: { ...s, mode, controls: { ...s.controls, newTradingEnabled: false } },
        audit: { category: 'SETTINGS', event: 'MODE_CHANGED', message: `Trading mode changed from ${s.mode} to ${mode}`, actorId, data: { from: s.mode, to: mode } },
      };
    });
  }

  /** Off stops new orders only. Trades that are open on the demo account are still looked after. */
  setDemoOrders(on: boolean, actorId: string | null) {
    return this.change((s) => s.demoOrders === on ? null : {
      next: { ...s, demoOrders: on },
      audit: { level: 'WARN', category: 'SETTINGS', event: on ? 'DEMO_ORDERS_ON' : 'DEMO_ORDERS_OFF', message: on ? 'New trades are now also placed on the Exness demo account' : 'New trades are no longer placed on the Exness demo account', actorId },
    });
  }

  setRisk(risk: RiskConfig, actorId: string) {
    return this.change((s) => {
      const changed = (Object.keys(risk) as (keyof RiskConfig)[]).filter((k) => JSON.stringify(s.risk[k]) !== JSON.stringify(risk[k]));
      if (!changed.length) return null;
      return {
        next: { ...s, risk },
        audit: { category: 'RISK', event: 'RISK_CHANGED', message: `Risk limits changed: ${changed.join(', ')}`, actorId, data: { from: s.risk, to: risk } },
      };
    });
  }

  setMonitoring(enabled: boolean, actorId: string) {
    return this.change((s) => s.controls.monitoringEnabled === enabled ? null : {
      next: { ...s, controls: { ...s.controls, monitoringEnabled: enabled } },
      audit: { category: 'CONTROL', event: enabled ? 'MONITORING_RESUMED' : 'MONITORING_PAUSED', message: `Signal monitoring ${enabled ? 'resumed' : 'paused'}`, actorId },
    });
  }

  setNewTrading(enabled: boolean, actorId: string) {
    return this.change((s) => {
      if (s.controls.newTradingEnabled === enabled) return null;
      if (enabled && s.mode === 'MONITORING') throw new HttpError(409, 'Choose "Demo auto trading" in Settings first. "Monitoring only" never places a trade.');
      if (enabled && s.controls.emergencyStop) throw new HttpError(409, 'Release the emergency stop before enabling new trading.');
      if (enabled && s.controls.dailyLockUntil) throw new HttpError(409, 'New trading is locked after the daily loss limit. Unlock it in Risk management first.');
      return {
        next: { ...s, controls: { ...s.controls, newTradingEnabled: enabled } },
        audit: { level: 'WARN', category: 'CONTROL', event: enabled ? 'NEW_TRADING_ENABLED' : 'NEW_TRADING_DISABLED', message: `New trading ${enabled ? 'enabled' : 'disabled'}`, actorId },
      };
    });
  }

  /** The daily loss limit was reached. Open positions keep their stops and targets. */
  lockDay(until: Date, data: Record<string, unknown>) {
    return this.change((s) => s.controls.dailyLockUntil ? null : {
      next: { ...s, controls: { ...s.controls, dailyLockUntil: until.toISOString(), newTradingEnabled: false } },
      audit: { level: 'ERROR', category: 'RISK', event: 'DAILY_LOCK', message: 'Daily loss limit reached: new trading is locked', data: { ...data, until: until.toISOString() } },
    });
  }

  unlockDay(actorId: string) {
    return this.change((s) => {
      const until = s.controls.dailyLockUntil;
      if (!until) return null;
      if (Date.parse(until) > Date.now()) throw new HttpError(409, 'The trading day has not ended yet, so the lock stays.');
      return {
        next: { ...s, controls: { ...s.controls, dailyLockUntil: null } },
        audit: { level: 'WARN', category: 'RISK', event: 'DAILY_LOCK_RELEASED', message: 'Daily loss lock released: new trading stays off until you turn it on', actorId },
      };
    });
  }

  /** Releasing never re-enables trading: that is a separate, deliberate step. */
  setEmergencyStop(active: boolean, actorId: string) {
    return this.change((s) => s.controls.emergencyStop === active ? null : {
      next: { ...s, controls: { ...s.controls, emergencyStop: active, newTradingEnabled: false } },
      audit: {
        level: 'WARN', category: 'CONTROL', event: active ? 'EMERGENCY_STOP' : 'EMERGENCY_STOP_RELEASED', actorId,
        message: active ? 'Emergency stop activated: new trading is blocked' : 'Emergency stop released: new trading stays disabled',
      },
    });
  }
}
