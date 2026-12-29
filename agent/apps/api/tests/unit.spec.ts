import { DEFAULT_RISK, credentialsSchema, riskConfigSchema } from '@agent/shared';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/passwords.js';
import { decryptSecret, encryptSecret, redact } from '../src/secrets.js';
import { KEY, testConfig } from './helpers.js';

describe('configuration', () => {
  it('listens on this computer only by default', () => {
    expect(testConfig().HOST).toBe('127.0.0.1');
    expect(() => testConfig({ HOST: '0.0.0.0' })).toThrow(/Refusing to listen/);
    expect(testConfig({ HOST: '0.0.0.0', ALLOW_NON_LOOPBACK: '1' }).HOST).toBe('0.0.0.0');
  });
  it('names the bad setting without printing its value', () => {
    expect(() => testConfig({ ENCRYPTION_KEY: 'hunter2' })).toThrow(/ENCRYPTION_KEY/);
    expect(() => testConfig({ ENCRYPTION_KEY: 'hunter2' })).not.toThrow(/hunter2/);
  });
});

describe('credential encryption', () => {
  const stored = encryptSecret('bot-token', KEY, 'TELEGRAM');
  it('round-trips and hides the value', () => {
    expect(stored).not.toContain('bot-token');
    expect(decryptSecret(stored, KEY, 'TELEGRAM')).toBe('bot-token');
    expect(encryptSecret('bot-token', KEY, 'TELEGRAM')).not.toBe(stored);
  });
  it('fails on tampering, the wrong key or the wrong integration', () => {
    const parts = stored.split('.');
    const body = Buffer.from(parts[3]!, 'base64');
    body[0]! ^= 1;
    expect(() => decryptSecret([...parts.slice(0, 3), body.toString('base64')].join('.'), KEY, 'TELEGRAM')).toThrow();
    expect(() => decryptSecret(stored, Buffer.alloc(32, 8).toString('base64'), 'TELEGRAM')).toThrow();
    expect(() => decryptSecret(stored, KEY, 'EXNESS')).toThrow();
  });
  it('redacts sensitive keys at any depth, and only those', () => {
    expect(redact({ a: [{ apiKey: 'x', botToken: 'y' }], password: 'z', symbol: 'XAUUSD', n: null }))
      .toEqual({ a: [{ apiKey: '[redacted]', botToken: '[redacted]' }], password: '[redacted]', symbol: 'XAUUSD', n: null });
  });
});

describe('passwords', () => {
  it('verifies only the right password', async () => {
    const h = await hashPassword('correct horse battery');
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('correct horse batterz', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
  it('requires 12 characters', () => {
    expect(credentialsSchema.safeParse({ username: 'owner', password: 'short' }).success).toBe(false);
  });
});

describe('risk limits', () => {
  const ok = (o: object) => riskConfigSchema.safeParse({ ...DEFAULT_RISK, ...o }).success;
  it('uses the requested demo defaults', () => {
    expect(DEFAULT_RISK).toMatchObject({ riskPerTradePct: 0.25, maxDailyLossPct: 1, maxOpenTrades: 2, maxCombinedRiskPct: 0.5 });
    expect(ok({})).toBe(true);
  });
  it.each([
    { riskPerTradePct: 0 }, { riskPerTradePct: -1 }, { riskPerTradePct: 50 }, { riskPerTradePct: NaN }, { riskPerTradePct: '0.25' },
    { maxOpenTrades: 1.5 }, { maxOpenTrades: 0 }, { maxCombinedRiskPct: 0.1 }, { maxDailyLossPct: 0.1 },
    { blockedInstruments: ['XAU USD;'] }, { surprise: 1 },
  ])('rejects %j', (o) => expect(ok(o)).toBe(false));
  it('normalises blocked symbols', () => {
    expect(riskConfigSchema.parse({ ...DEFAULT_RISK, blockedInstruments: ['xauusd', 'XAUUSD '] }).blockedInstruments).toEqual(['XAUUSD']);
  });
});
