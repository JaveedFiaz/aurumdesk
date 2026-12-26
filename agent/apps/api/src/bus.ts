import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { RealtimeEvent } from '@agent/shared';
import { Redis } from 'ioredis';

const CHANNEL = 'agent:events';

/**
 * Live events between processes. Delivery is best effort: PostgreSQL is the
 * source of truth and the dashboard re-reads it, so a Redis outage never
 * blocks or fails the operation that raised the event.
 */
export class Bus {
  private readonly id = randomUUID();
  private readonly local = new EventEmitter().setMaxListeners(0);
  private readonly sub: Redis;
  readonly redis: Redis;

  constructor(url: string) {
    const retryStrategy = (n: number) => Math.min(n * 500, 5000);
    this.redis = new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 2000, retryStrategy });
    this.sub = new Redis(url, { maxRetriesPerRequest: null, retryStrategy });
    // Reported by the status monitor; the handlers stop unhandled 'error' events.
    this.redis.on('error', () => {});
    this.sub.on('error', () => {});
    this.sub.on('message', (_c, raw) => {
      try {
        const { from, event } = JSON.parse(raw) as { from: string; event: RealtimeEvent };
        if (from !== this.id) this.local.emit('event', event);
      } catch (e) {
        console.error('[bus] ignored a malformed message:', (e as Error).message);
      }
    });
    this.sub.subscribe(CHANNEL).catch((e: Error) => console.error('[bus] subscribe failed:', e.message));
  }

  publish(event: RealtimeEvent): void {
    this.local.emit('event', event);
    this.redis.publish(CHANNEL, JSON.stringify({ from: this.id, event })).catch(() => {});
  }

  subscribe(fn: (e: RealtimeEvent) => void): () => void {
    this.local.on('event', fn);
    return () => this.local.off('event', fn);
  }

  close(): void {
    this.redis.disconnect();
    this.sub.disconnect();
  }
}
