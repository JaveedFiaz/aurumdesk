import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { freshDb } from './helpers.js';

let db: Db;
beforeAll(async () => { db = await freshDb(); });
afterAll(() => db.end());

const insertEvent = (rev = 0) => db.query<{ id: string }>(
  `INSERT INTO source_events (source, channel_id, external_id, revision, kind, body, content_hash, occurred_at)
   VALUES ('TELEGRAM','vip','42',$1,'TEXT','Gold buy now','h',now()) RETURNING id`, [rev]);

describe('database', () => {
  it('has every table the specification asks for', async () => {
    const { rows } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public'");
    expect(rows.map((r) => r.tablename)).toEqual(expect.arrayContaining(['users', 'integrations', 'source_events', 'media_assets', 'transcripts',
      'signals', 'signal_events', 'approvals', 'instruments', 'market_snapshots', 'risk_checks', 'orders', 'positions', 'deals', 'audit_logs']));
  });

  it('migrates once, even when two processes start together', async () => {
    expect(await Promise.all([migrate(db), migrate(db)])).toEqual([[], []]);
  });

  it('refuses to run when an applied migration was edited', async () => {
    await db.query("UPDATE schema_migrations SET sha256 = 'x'");
    await expect(migrate(db)).rejects.toThrow(/changed after it was applied/);
  });

  it('stores a message once and an edit as a new revision', async () => {
    await insertEvent();
    await expect(insertEvent()).rejects.toThrow(/duplicate key/);
    await insertEvent(1);
    expect((await db.query('SELECT 1 FROM source_events')).rowCount).toBe(2);
  });

  it('never changes or removes permanent records', async () => {
    await db.query("INSERT INTO audit_logs (level, category, event, message) VALUES ('INFO','SYSTEM','X','x')");
    for (const sql of ["UPDATE audit_logs SET message='y'", 'DELETE FROM audit_logs', 'TRUNCATE audit_logs',
      "UPDATE source_events SET body='y'", 'DELETE FROM source_events']) {
      await expect(db.query(sql), sql).rejects.toThrow(/not allowed/);
    }
  });

  it('cannot hold a live order, an order without a stop, or the same execution twice', async () => {
    // The guard that asks for a risk check is tested in risk.spec.ts. Here the table's own rules are.
    await db.query('ALTER TABLE orders DISABLE TRIGGER orders_guard');
    const { rows } = await db.query("INSERT INTO instruments (broker, symbol) VALUES ('test','XAUUSD') RETURNING id");
    const order = (key: string, env: string, stop: number | null) => db.query(
      `INSERT INTO orders (execution_key, environment, instrument_id, direction, type, volume, stop_loss, status)
       VALUES ($1,$2,$3,'BUY','MARKET',0.01,$4,'CREATED')`, [key, env, rows[0].id, stop]);
    await expect(order('a', 'LIVE', 4315)).rejects.toThrow(/check constraint/);
    await expect(order('a', 'PAPER', null)).rejects.toThrow(/null value/);
    await order('a', 'PAPER', 4315);
    await expect(order('a', 'PAPER', 4315)).rejects.toThrow(/duplicate key/);
    await expect(order('d', 'DEMO', 4315)).rejects.toThrow(/switched off/);
    await expect(db.query('DELETE FROM orders')).rejects.toThrow(/not allowed/);
    await db.query('ALTER TABLE orders ENABLE TRIGGER orders_guard');
    await expect(order('b', 'PAPER', 4315)).rejects.toThrow(/New trading is not allowed/);
  });

  it('cannot be put in live mode or trade during an emergency stop', async () => {
    await expect(db.query("UPDATE settings SET mode='LIVE'")).rejects.toThrow(/check constraint/);
    await expect(db.query('UPDATE settings SET emergency_stop=true, new_trading_enabled=true')).rejects.toThrow(/check constraint/);
  });
});
