import { afterEach, expect, it, vi } from 'vitest';
import { HEARTBEAT_KEY, startStatusMonitor } from '../src/status.js';
import { startApp } from './helpers.js';

let cleanup: (() => Promise<void>) | undefined;
afterEach(() => cleanup?.());

async function run(graceMs: number) {
  const ctx = await startApp();
  await ctx.bus.redis.del(HEARTBEAT_KEY);
  const stop = startStatusMonitor(ctx.db, ctx.bus, 50, graceMs);
  cleanup = async () => { stop(); await ctx.close(); };
  const events = async () => (await ctx.db.query("SELECT event, message FROM audit_logs WHERE event LIKE 'COMPONENT%' ORDER BY id")).rows;
  return { ...ctx, events };
}

it('records an outage once and its recovery once', async () => {
  const { bus, events } = await run(0);
  await vi.waitFor(async () => expect(await events()).toHaveLength(1));
  await bus.redis.set(HEARTBEAT_KEY, Date.now());
  await vi.waitFor(async () => expect(await events()).toHaveLength(2));
  await new Promise((r) => setTimeout(r, 200));
  const log = await events();
  expect(log.map((e) => e.event)).toEqual(['COMPONENT_DOWN', 'COMPONENT_RECOVERED']);
  expect(log[0].message).toBe('Background worker is down: No heartbeat received');
});

it('does not report services that are still starting', async () => {
  const { events } = await run(60_000);
  await new Promise((r) => setTimeout(r, 300));
  expect(await events()).toEqual([]);
});
