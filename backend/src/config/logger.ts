export type MetricName =
  | 'auth_errors'
  | 'send_message_errors'
  | 'sse_errors'
  | 'call_join_errors'
  | 'rate_limited_requests';

export class AppMetrics {
  private counters: Record<MetricName, number> = {
    auth_errors: 0,
    send_message_errors: 0,
    sse_errors: 0,
    call_join_errors: 0,
    rate_limited_requests: 0,
  };

  inc(name: MetricName, by = 1): void {
    this.counters[name] += by;
  }

  snapshot(): Record<MetricName, number> {
    return { ...this.counters };
  }
}

export const logger = {
  info(event: string, fields: Record<string, unknown> = {}): void {
    if (process.env.NODE_ENV === 'test') return;
    console.log(JSON.stringify({ level: 'info', ts: new Date().toISOString(), event, ...fields }));
  },
  warn(event: string, fields: Record<string, unknown> = {}): void {
    if (process.env.NODE_ENV === 'test') return;
    console.warn(JSON.stringify({ level: 'warn', ts: new Date().toISOString(), event, ...fields }));
  },
  error(event: string, fields: Record<string, unknown> = {}): void {
    if (process.env.NODE_ENV === 'test') return;
    console.error(JSON.stringify({ level: 'error', ts: new Date().toISOString(), event, ...fields }));
  },
};
