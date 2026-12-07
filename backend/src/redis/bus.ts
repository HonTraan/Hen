import crypto from 'node:crypto';
import { Redis } from 'ioredis';
import { logger } from '../config/logger.js';

export interface SseEnvelope {
  targetUserIds: string[];
  event: string;
  data: Record<string, unknown>;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface EventAndRateBus {
  consumeRateLimit(key: string, maxRequests: number, windowSeconds: number): Promise<RateLimitResult>;
  publish(envelope: SseEnvelope): Promise<void>;
  subscribe(handler: (envelope: SseEnvelope) => void): Promise<() => Promise<void>>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

const CHANNEL = 'hen:events';

export class RedisEventAndRateBus implements EventAndRateBus {
  private readonly client: Redis;
  private readonly subClient: Redis;

  constructor(redisUrl: string) {
    this.client = new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
    this.subClient = new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
    this.client.on('error', (err: Error) => logger.warn('redis_client_error', { error: err.message }));
    this.subClient.on('error', (err: Error) => logger.warn('redis_sub_error', { error: err.message }));
  }

  async connect(): Promise<void> {
    await Promise.all([this.client.connect(), this.subClient.connect()]);
  }

  async consumeRateLimit(
    key: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const minScore = now - windowMs;
    const member = `${now}-${crypto.randomUUID()}`;
    const redisKey = `hen:rl:${key}`;

    const results = await this.client
      .multi()
      .zremrangebyscore(redisKey, 0, minScore)
      .zcard(redisKey)
      .zadd(redisKey, now, member)
      .pexpire(redisKey, windowMs)
      .exec();

    const currentCount = Number(results?.[1]?.[1] ?? 0);
    if (currentCount >= maxRequests) {
      await this.client.zrem(redisKey, member);
      const oldest = await this.client.zrange(redisKey, 0, 0, 'WITHSCORES');
      const oldestTs = oldest.length >= 2 ? Number(oldest[1]) : now;
      const retryAfterMs = Math.max(1000, oldestTs + windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - (currentCount + 1)),
      retryAfterSeconds: 0,
    };
  }

  async publish(envelope: SseEnvelope): Promise<void> {
    await this.client.publish(CHANNEL, JSON.stringify(envelope));
  }

  async subscribe(handler: (envelope: SseEnvelope) => void): Promise<() => Promise<void>> {
    await this.subClient.subscribe(CHANNEL);
    const onMessage = (channel: string, raw: string) => {
      if (channel !== CHANNEL) return;
      try {
        handler(JSON.parse(raw) as SseEnvelope);
      } catch (err) {
        logger.warn('redis_invalid_pubsub_payload', { error: String(err) });
      }
    };
    this.subClient.on('message', onMessage);
    return async () => {
      this.subClient.off('message', onMessage);
      await this.subClient.unsubscribe(CHANNEL);
    };
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.client.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.client.quit(), this.subClient.quit()]);
  }
}

export class InMemoryEventAndRateBus implements EventAndRateBus {
  private readonly windows = new Map<string, number[]>();
  private readonly handlers = new Set<(envelope: SseEnvelope) => void>();

  async consumeRateLimit(
    key: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const arr = (this.windows.get(key) ?? []).filter((ts) => ts > now - windowMs);
    if (arr.length >= maxRequests) {
      this.windows.set(key, arr);
      const oldest = arr[0] ?? now;
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
      };
    }
    arr.push(now);
    this.windows.set(key, arr);
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - arr.length),
      retryAfterSeconds: 0,
    };
  }

  async publish(envelope: SseEnvelope): Promise<void> {
    for (const handler of this.handlers) {
      handler(envelope);
    }
  }

  async subscribe(handler: (envelope: SseEnvelope) => void): Promise<() => Promise<void>> {
    this.handlers.add(handler);
    return async () => {
      this.handlers.delete(handler);
    };
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {
    this.handlers.clear();
    this.windows.clear();
  }
}
