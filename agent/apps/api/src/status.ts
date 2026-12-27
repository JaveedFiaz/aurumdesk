import type { ComponentState, ComponentStatus } from '@agent/shared';
import { audit } from './audit.js';
import type { Bus } from './bus.js';
import type { Db } from './db/index.js';

export const HEARTBEAT_KEY = 'agent:worker:heartbeat';
const HEARTBEAT_STALE_MS = 30_000;

const LABELS: Record<string, string> = { YOUTUBE: 'YouTube', TELEGRAM: 'Telegram bot', TELEGRAM_ACCOUNT: 'Telegram account', EXNESS: 'Exness prices', AI: 'AI reader' };
const NEXT_STEP: Record<string, string> = {
  YOUTUBE: 'Optional. Set it up under Live stream', TELEGRAM: 'Optional. Connect it in Signal sources', TELEGRAM_ACCOUNT: 'Sign in under Signal sources', EXNESS: 'Connect your PC in Settings', AI: 'Optional. Messages are read by the built-in rules',
};

async function probe(id: string, label: string, fn: () => Promise<{ state: ComponentState; detail: string }>): Promise<ComponentStatus> {
  try {
    return { id, label, ...(await fn()) };
  } catch (e) {
    console.error(`[status] ${label}:`, (e as Error).message);
    return { id, label, state: 'DOWN', detail: 'Not reachable' };
  }
}

/** Every value comes from a check made now, not from configuration. */
export async function checkInfrastructure(db: Db, bus: Bus): Promise<ComponentStatus[]> {
  const ms = async (fn: () => Promise<unknown>) => {
    const t = performance.now();
    await fn();
    return `Responding in ${Math.max(1, Math.round(performance.now() - t))} ms`;
  };
  return Promise.all([
    probe('database', 'Database', async () => ({ state: 'UP', detail: await ms(() => db.query('SELECT 1')) })),
    probe('redis', 'Queue store', async () => ({ state: 'UP', detail: await ms(() => bus.redis.ping()) })),
    probe('worker', 'Background worker', async () => {
      const beat = Number(await bus.redis.get(HEARTBEAT_KEY));
      if (!beat) return { state: 'DOWN', detail: 'No heartbeat received' };
      const age = Date.now() - beat;
      return age > HEARTBEAT_STALE_MS
        ? { state: 'DOWN', detail: `Last heartbeat ${Math.round(age / 1000)} s ago` }
        : { state: 'UP', detail: `Heartbeat ${Math.max(0, Math.round(age / 1000))} s ago` };
    }),
  ]);
}

export async function listIntegrations(db: Db): Promise<ComponentStatus[]> {
  const { rows } = await db.query<{ id: string; status: string; status_detail: string; silent: boolean }>(
    // The readers report at least every 40 seconds. Without that, "connected" is only a memory.
    `SELECT id, status, status_detail, status = 'CONNECTED' AND ((id IN ('TELEGRAM','TELEGRAM_ACCOUNT') AND updated_at < now() - interval '90 seconds') OR (id = 'YOUTUBE' AND updated_at < now() - interval '4 minutes') OR (id = 'EXNESS' AND updated_at < now() - interval '15 seconds')) AS silent FROM integrations WHERE id <> 'WHATSAPP' ORDER BY array_position(ARRAY['TELEGRAM_ACCOUNT','TELEGRAM','YOUTUBE','AI','EXNESS'], id)`,
  );
  const state: Record<string, ComponentState> = { CONNECTED: 'UP', DISCONNECTED: 'DOWN', PAUSED: 'PAUSED' };
  return rows.map((r) => ({
    id: r.id.toLowerCase(),
    label: LABELS[r.id] ?? r.id,
    state: r.silent ? 'DOWN' : state[r.status] ?? 'NOT_CONFIGURED',
    detail: r.silent ? (r.id === 'EXNESS' ? 'No prices are arriving. Open exness-on.bat on the PC' : 'The background worker is not reading') : r.status_detail || NEXT_STEP[r.id] || '',
  }));
}

/** Records every change of state. An outage of the database itself is recorded once it returns. */
export function startStatusMonitor(db: Db, bus: Bus, intervalMs = 5000, startupGraceMs = 30_000): () => void {
  const startedAt = Date.now();
  const last = new Map<string, { state: ComponentState; since: number }>();
  const pending: { state: ComponentState; message: string; at: string }[] = [];
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      const all = await checkInfrastructure(db, bus);
      for (const c of all) {
        const prev = last.get(c.id);
        // Services that are still starting are not failures.
        if (!prev && c.state === 'DOWN' && now - startedAt < startupGraceMs) continue;
        // The first reading is recorded only when it is bad.
        if (prev ? prev.state !== c.state : c.state === 'DOWN') {
          const message = prev && c.state === 'UP'
            ? `${c.label} recovered after ${Math.round((now - prev.since) / 1000)} s`
            : `${c.label} is down: ${c.detail}`;
          pending.push({ state: c.state, message, at: new Date(now).toISOString() });
        }
        if (prev?.state !== c.state) last.set(c.id, { state: c.state, since: now });
      }
      if (all.find((c) => c.id === 'database')?.state === 'UP') {
        for (const p of pending.splice(0)) {
          const up = p.state === 'UP';
          await audit(db, bus, {
            level: up ? 'INFO' : 'ERROR', category: 'SYSTEM', event: up ? 'COMPONENT_RECOVERED' : 'COMPONENT_DOWN',
            message: p.message, data: { observedAt: p.at },
          });
        }
      }
    } catch (e) {
      console.error('[status] check failed:', (e as Error).message);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  return () => clearInterval(timer);
}
