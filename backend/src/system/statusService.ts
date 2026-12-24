import type { AppMetrics } from '../config/logger.js';
import type { DbAdapter } from '../db/types.js';
import type { SseHub } from '../realtime/sseHub.js';
import type { EventAndRateBus } from '../redis/bus.js';

export class StatusService {
  constructor(
    private readonly db: DbAdapter,
    private readonly bus: EventAndRateBus,
    private readonly sseHub: SseHub,
    private readonly metrics: AppMetrics,
  ) {}

  async health() {
    let dbOk = false;
    try {
      await this.db.query('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const redisOk = await this.bus.ping();
    const ok = dbOk && redisOk;
    return {
      status: ok ? 'ok' : 'degraded',
      db: dbOk,
      redis: redisOk,
      sseConnections: this.sseHub.activeConnectionCount(),
      metrics: this.metrics.snapshot(),
    };
  }

  getMetrics() {
    return {
      sseConnections: this.sseHub.activeConnectionCount(),
      counters: this.metrics.snapshot(),
    };
  }
}
