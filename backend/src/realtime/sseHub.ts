import type { Response } from 'express';
import type { DbAdapter } from '../db/types.js';
import { logger, type AppMetrics } from '../config/logger.js';
import type { EventAndRateBus, SseEnvelope } from '../redis/bus.js';

interface ClientStream {
  res: Response;
  userId: string;
  sessionId: string;
  expiresAt: Date;
}

export class SseHub {
  private readonly clientsByUser = new Map<string, Set<ClientStream>>();
  private readonly clientsBySession = new Map<string, Set<ClientStream>>();
  private unsubscribeBus: (() => Promise<void>) | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly bus: EventAndRateBus,
    private readonly metrics: AppMetrics,
    private readonly db: DbAdapter,
  ) {}

  async start(): Promise<void> {
    this.unsubscribeBus = await this.bus.subscribe((envelope) => {
      this.deliverLocally(envelope);
    });
    this.heartbeatTimer = setInterval(() => {
      const now = new Date();
      for (const streams of this.clientsBySession.values()) {
        for (const stream of [...streams]) {
          if (stream.expiresAt <= now) {
            this.writeEvent(stream.res, 'session.revoked', { reason: 'SESSION_EXPIRED' });
            this.removeClient(stream);
            stream.res.end();
          } else {
            this.writeEvent(stream.res, 'ping', { ts: now.toISOString() });
          }
        }
      }
    }, 20_000);
    this.heartbeatTimer.unref();
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.unsubscribeBus) {
      await this.unsubscribeBus();
      this.unsubscribeBus = null;
    }
    for (const streams of this.clientsByUser.values()) {
      for (const stream of [...streams]) {
        this.removeClient(stream);
        stream.res.end();
      }
    }
  }

  registerClient(res: Response, userId: string, sessionId: string, expiresAt: Date): () => void {
    const client: ClientStream = { res, userId, sessionId, expiresAt };

    let userSet = this.clientsByUser.get(userId);
    if (!userSet) {
      userSet = new Set();
      this.clientsByUser.set(userId, userSet);
    }
    userSet.add(client);

    let sessionSet = this.clientsBySession.get(sessionId);
    if (!sessionSet) {
      sessionSet = new Set();
      this.clientsBySession.set(sessionId, sessionSet);
    }
    sessionSet.add(client);

    this.writeEvent(res, 'connected', { userId, sessionId, serverTime: new Date().toISOString() });

    return () => {
      this.removeClient(client);
    };
  }

  async emitToUsers(targetUserIds: string[], event: string, data: Record<string, unknown>): Promise<void> {
    if (targetUserIds.length === 0) return;
    const notification = this.describeNotification(event, data);
    if (notification && typeof data.conversationId === "string") {
      const senderId = (data.message as { senderId?: string } | undefined)?.senderId;
      try {
        await this.db.query(
          (this.db.dialect === 'sqlserver'
            ? `INSERT INTO notifications (user_id, conversation_id, message)
                SELECT u.id, $2, $3 FROM users u
                WHERE u.id IN (SELECT CONVERT(uniqueidentifier, [value]) FROM OPENJSON($1))`
            : "INSERT INTO notifications (user_id, conversation_id, message) " +
          "SELECT u.id, $2::uuid, $3::text FROM users u WHERE u.id = ANY($1::uuid[])"),
          [targetUserIds.filter((id) => id !== senderId), data.conversationId, notification],
        );
      } catch (err) {
        logger.warn("notification_write_failed", { error: err instanceof Error ? err.message : String(err) });
      }
    }
    await this.bus.publish({ targetUserIds, event, data });
  }

  private describeNotification(event: string, data: Record<string, unknown>): string | null {
    switch (event) {
      case "message.new": {
        const message = data.message as { senderDisplayName: string; kind: string };
        return message.senderDisplayName + (message.kind === "image" ? " đã gửi ảnh." : " đã gửi tin nhắn.");
      }
      case "member.added": {
        const names = (data.members as Array<{ name: string }>).map((member) => member.name).join(", ");
        return data.source === "link" ? names + " đã tham gia " + data.title + " qua link của " + data.actorName + "."
          : data.actorName + " đã thêm " + names + " vào " + data.title + ".";
      }
      case "friend.added": return data.actorName + " đã thêm bạn bằng mã mời.";
      case "member.removed": return "Bạn đã bị xóa khỏi một nhóm.";
      case "call.incoming": return "Có cuộc gọi đến.";
      case "call.participant": return data.started ? (data.callType === "video" ? "Cuộc gọi video đang diễn ra." : "Cuộc gọi thoại đang diễn ra.") : null;
      case "call.ended": return data.status === "missed" ? "Cuộc gọi nhỡ." : "Cuộc gọi đã kết thúc.";
      default: return null;
    }
  }

  async closeSession(sessionId: string, reason = 'SESSION_REVOKED'): Promise<void> {
    await this.bus.publish({
      targetUserIds: [],
      event: '__internal.close_session',
      data: { sessionId, reason },
    });
  }

  private deliverLocally(envelope: SseEnvelope): void {
    if (envelope.event === '__internal.close_session') {
      const sessionId = String(envelope.data.sessionId ?? '');
      const reason = String(envelope.data.reason ?? 'SESSION_REVOKED');
      const set = this.clientsBySession.get(sessionId);
      if (!set) return;
      for (const client of [...set]) {
        this.writeEvent(client.res, 'session.revoked', { reason });
        this.removeClient(client);
        client.res.end();
      }
      return;
    }

    for (const userId of envelope.targetUserIds) {
      const set = this.clientsByUser.get(userId);
      if (!set) continue;
      for (const client of [...set]) {
        if (client.expiresAt <= new Date()) {
          this.writeEvent(client.res, 'session.revoked', { reason: 'SESSION_EXPIRED' });
          this.removeClient(client);
          client.res.end();
          continue;
        }
        this.writeEvent(client.res, envelope.event, envelope.data);
      }
    }
  }

  private writeEvent(res: Response, event: string, data: Record<string, unknown>): void {
    try {
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch {
      this.metrics.inc('sse_errors');
    }
  }

  private removeClient(client: ClientStream): void {
    const userSet = this.clientsByUser.get(client.userId);
    if (userSet) {
      userSet.delete(client);
      if (userSet.size === 0) this.clientsByUser.delete(client.userId);
    }
    const sessionSet = this.clientsBySession.get(client.sessionId);
    if (sessionSet) {
      sessionSet.delete(client);
      if (sessionSet.size === 0) this.clientsBySession.delete(client.sessionId);
    }
  }

  activeConnectionCount(): number {
    let total = 0;
    for (const set of this.clientsByUser.values()) {
      total += set.size;
    }
    return total;
  }
}
