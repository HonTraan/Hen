import { AccessToken, RoomServiceClient, TwirpError } from 'livekit-server-sdk';
import { AppError } from '../auth/authInviteService.js';
import type { ConversationService } from '../chat/conversationService.js';
import type { AppConfig } from '../config/env.js';
import { logger, type AppMetrics } from '../config/logger.js';
import type { DbAdapter, DbClient } from '../db/types.js';
import type { SseHub } from '../realtime/sseHub.js';
import type { EventAndRateBus } from '../redis/bus.js';

export const MAX_CALL_PARTICIPANTS = 6;
export const RING_TIMEOUT_SECONDS = 30;
const LIVEKIT_JOIN_GRACE_MS = 60_000;

type EndedCallStatus = 'ended' | 'missed' | 'declined';

export interface LiveKitGateway {
  createToken(params: { roomName: string; identity: string; name: string }): Promise<string>;
  removeParticipant(roomName: string, identity: string): Promise<void>;
  deleteRoom(roomName: string): Promise<void>;
  listOpenRoomNames(roomNames: string[]): Promise<string[]>;
}

export class SdkLiveKitGateway implements LiveKitGateway {
  private readonly roomClient: RoomServiceClient | null;

  constructor(private readonly config: AppConfig) {
    if (config.livekitUrl && config.livekitApiKey && config.livekitApiSecret) {
      const httpUrl = config.livekitUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
      this.roomClient = new RoomServiceClient(
        httpUrl,
        config.livekitApiKey,
        config.livekitApiSecret,
        { requestTimeout: 3 },
      );
    } else {
      this.roomClient = null;
    }
  }

  async createToken(params: { roomName: string; identity: string; name: string }): Promise<string> {
    if (!this.config.livekitUrl || !this.config.livekitApiKey || !this.config.livekitApiSecret) {
      throw new AppError(
        503,
        'LIVEKIT_NOT_CONFIGURED',
        'LiveKit chưa được cấu hình đầy đủ.',
      );
    }
    const token = new AccessToken(this.config.livekitApiKey, this.config.livekitApiSecret, {
      identity: params.identity,
      name: params.name,
      ttl: '10m',
    });
    token.addGrant({
      room: params.roomName,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });
    return await token.toJwt();
  }

  async removeParticipant(roomName: string, identity: string): Promise<void> {
    if (!this.roomClient) return;
    // shortcut: two attempts in this request, persist retries if LiveKit outages need to be recoverable.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.roomClient.removeParticipant(roomName, identity);
        return;
      } catch (err) {
        if (err instanceof TwirpError && err.code === 'not_found') return;
        logger.warn('livekit_remove_participant_failed', {
          roomName,
          identity,
          attempt,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  async deleteRoom(roomName: string): Promise<void> {
    if (!this.roomClient) return;
    try {
      await this.roomClient.deleteRoom(roomName);
    } catch (err) {
      if (err instanceof TwirpError && err.status === 404) return;
      throw err;
    }
  }

  async listOpenRoomNames(roomNames: string[]): Promise<string[]> {
    if (!this.roomClient) throw new Error('LiveKit room service is not configured');
    return (await this.roomClient.listRooms(roomNames)).map((room) => room.name);
  }
}

export class CallService {
  async listHistory(userId: string, id: string) {
    await this.conversationService.requireActiveMember(id, userId);
    const { rows } = await this.db.query(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (30) c.id, c.call_type AS type, c.status, c.started_at AS "startedAt", c.ended_at AS "endedAt", u.display_name AS caller FROM calls c JOIN users u ON u.id = c.initiated_by WHERE c.conversation_id = $1 ORDER BY c.created_at DESC`
        : "SELECT c.id, c.call_type AS type, c.status, c.started_at AS \"startedAt\", c.ended_at AS \"endedAt\", u.display_name AS caller " +
      "FROM calls c JOIN users u ON u.id = c.initiated_by WHERE c.conversation_id = $1 ORDER BY c.created_at DESC LIMIT 30"),
      [id],
    );
    return rows;
  }

  private readonly ringTimers = new Map<string, NodeJS.Timeout>();
  private sweepInterval: NodeJS.Timeout | null = null;
  private sweepRunning = false;

  constructor(
    private readonly db: DbAdapter,
    private readonly bus: EventAndRateBus,
    private readonly config: AppConfig,
    private readonly conversationService: ConversationService,
    private readonly sseHub: SseHub,
    private readonly livekit: LiveKitGateway,
    private readonly metrics: AppMetrics,
  ) {}

  startExpiryMonitor(): void {
    if (this.sweepInterval) return;
    this.sweepInterval = setInterval(() => {
      void this.sweepExpiredCalls();
    }, 5_000);
    this.sweepInterval.unref();
  }

  stop(): void {
    if (this.sweepInterval) {
      clearInterval(this.sweepInterval);
      this.sweepInterval = null;
    }
    for (const timer of this.ringTimers.values()) clearTimeout(timer);
    this.ringTimers.clear();
  }

  async startCall(params: {
    userId: string;
    userName: string;
    conversationId: string;
    callType: 'audio' | 'video';
  }) {
    await this.conversationService.requireActiveMember(params.conversationId, params.userId);

    const rl = await this.bus.consumeRateLimit(`call:${params.userId}`, 6, 60);
    if (!rl.allowed) {
      this.metrics.inc('rate_limited_requests');
      throw new AppError(
        429,
        'RATE_LIMITED',
        `Bạn thực hiện gọi quá nhanh. Vui lòng đợi ${rl.retryAfterSeconds} giây.`,
      );
    }

    await this.expireStaleRingingCalls(params.conversationId);

    const memberIds = await this.conversationService.getActiveMemberIds(params.conversationId);
    if (memberIds.length < 2) {
      throw new AppError(400, 'NO_OTHER_MEMBERS', 'Hội thoại chưa có thành viên khác để gọi.');
    }

    const convInfo = await this.db.query<{ kind: string; title: string | null }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) kind, title FROM conversations WHERE id = $1`
        : 'SELECT kind, title FROM conversations WHERE id = $1 LIMIT 1'),
      [params.conversationId],
    );

    const existingLive = await this.db.query<{ id: string }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) id FROM calls WHERE conversation_id = $1 AND status IN ('ringing', 'active')`
        : `SELECT id FROM calls WHERE conversation_id = $1 AND status IN ('ringing', 'active') LIMIT 1`),
      [params.conversationId],
    );
    if (existingLive.rows.length > 0) {
      throw new AppError(
        409,
        'CALL_ALREADY_ACTIVE',
        'Hội thoại này đang có cuộc gọi diễn ra. Bạn có thể tham gia cuộc gọi hiện tại.',
      );
    }

    const ringExpiresAt = new Date(Date.now() + RING_TIMEOUT_SECONDS * 1000);

    const created = await this.db.withTransaction(async (tx) => {
      const roomTemp = `hen-${params.conversationId.slice(0, 8)}-${Date.now()}`;
      const res = await tx.query<{ id: string }>(
        (tx.dialect === 'sqlserver'
          ? `INSERT INTO calls (
            conversation_id, initiated_by, livekit_room, call_type, status,
            max_participants, ring_expires_at, started_at
            )
            OUTPUT inserted.id
            VALUES ($1, $2, $3, $4, 'ringing', $5, $6, SYSUTCDATETIME())`
          : `INSERT INTO calls (
           conversation_id, initiated_by, livekit_room, call_type, status,
           max_participants, ring_expires_at, started_at
         )
         VALUES ($1, $2, $3, $4, 'ringing', $5, $6, NOW())
         RETURNING id`),
        [
          params.conversationId,
          params.userId,
          roomTemp,
          params.callType,
          MAX_CALL_PARTICIPANTS,
          ringExpiresAt.toISOString(),
        ],
      );

      const callId = res.rows[0].id;
      const roomName = `hen-call-${callId}`;
      await tx.query('UPDATE calls SET livekit_room = $2 WHERE id = $1', [callId, roomName]);

      await tx.query(
        (tx.dialect === 'sqlserver'
          ? `INSERT INTO call_participants (call_id, user_id, state, joined_at)
            VALUES ($1, $2, 'joined', SYSUTCDATETIME())`
          : `INSERT INTO call_participants (call_id, user_id, state, joined_at)
         VALUES ($1, $2, 'joined', NOW())`),
        [callId, params.userId],
      );

      for (const uid of memberIds) {
        if (uid === params.userId) continue;
        await tx.query(
          `INSERT INTO call_participants (call_id, user_id, state) VALUES ($1, $2, 'invited')`,
          [callId, uid],
        );
      }
      const token = await this.livekit.createToken({
        roomName,
        identity: params.userId,
        name: params.userName,
      });
      return { callId, roomName, token };
    });

    this.scheduleRingTimeout(created.callId);

    const callees = memberIds.filter((id) => id !== params.userId);
    await this.sseHub.emitToUsers(callees, 'call.incoming', {
      callId: created.callId,
      conversationId: params.conversationId,
      conversationKind: convInfo.rows[0]?.kind ?? 'direct',
      conversationTitle: convInfo.rows[0]?.title ?? null,
      callType: params.callType,
      initiatedBy: params.userId,
      initiatorName: params.userName,
      ringExpiresAt: ringExpiresAt.toISOString(),
      maxParticipants: MAX_CALL_PARTICIPANTS,
    });

    await this.sseHub.emitToUsers(memberIds, 'conversation.updated', {
      conversationId: params.conversationId,
    });

    return {
      callId: created.callId,
      conversationId: params.conversationId,
      livekitUrl: this.config.livekitUrl,
      livekitRoom: created.roomName,
      token: created.token,
      callType: params.callType,
      ringExpiresAt: ringExpiresAt.toISOString(),
    };
  }

  async joinCall(params: { userId: string; userName: string; callId: string }) {
    const callMeta = await this.db.query<{
      id: string;
      conversation_id: string;
      livekit_room: string;
      call_type: 'audio' | 'video';
      status: string;
      max_participants: number;
      ring_expires_at: string | Date;
    }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) id, conversation_id, livekit_room, call_type, status, max_participants, ring_expires_at
          FROM calls WHERE id = $1`
        : `SELECT id, conversation_id, livekit_room, call_type, status, max_participants, ring_expires_at
         FROM calls WHERE id = $1 LIMIT 1`),
      [params.callId],
    );

    const call = callMeta.rows[0];
    if (!call) {
      this.metrics.inc('call_join_errors');
      throw new AppError(404, 'CALL_NOT_FOUND', 'Không tìm thấy cuộc gọi.');
    }

    await this.conversationService.requireActiveMember(call.conversation_id, params.userId);

    if (call.status !== 'ringing' && call.status !== 'active') {
      this.metrics.inc('call_join_errors');
      throw new AppError(410, 'CALL_ENDED', 'Cuộc gọi đã kết thúc.');
    }

    if (call.status === 'ringing' && new Date(call.ring_expires_at) <= new Date()) {
      await this.expireStaleRingingCalls(call.conversation_id);
      this.metrics.inc('call_join_errors');
      throw new AppError(410, 'CALL_MISSED', 'Cuộc gọi đã hết thời gian đổ chuông.');
    }

    const { joinedCount, started, token } = await this.db.withTransaction(async (tx) => {
      const locked = await tx.query<{ status: string; max_participants: number }>(
        (tx.dialect === 'sqlserver'
          ? `SELECT status, max_participants FROM calls WITH (UPDLOCK, HOLDLOCK) WHERE id = $1`
          : 'SELECT status, max_participants FROM calls WHERE id = $1 FOR UPDATE'),
        [params.callId],
      );
      if (locked.rows.length === 0 || (locked.rows[0].status !== 'ringing' && locked.rows[0].status !== 'active')) {
        throw new AppError(410, 'CALL_ENDED', 'Cuộc gọi đã kết thúc.');
      }

      const countRes = await tx.query<{ cnt: string | number }>(
        (tx.dialect === 'sqlserver'
          ? `SELECT COUNT(*) AS cnt
            FROM call_participants
            WHERE call_id = $1 AND state = 'joined' AND user_id <> $2`
          : `SELECT COUNT(*)::INTEGER AS cnt
           FROM call_participants
          WHERE call_id = $1 AND state = 'joined' AND user_id <> $2`),
        [params.callId, params.userId],
      );
      const othersJoined = Number(countRes.rows[0]?.cnt ?? 0);
      if (othersJoined >= locked.rows[0].max_participants) {
        throw new AppError(
          409,
          'CALL_ROOM_FULL',
          `Phòng gọi đã đầy (tối đa ${locked.rows[0].max_participants} người).`,
        );
      }

      await tx.query(
        (tx.dialect === 'sqlserver'
          ? `UPDATE call_participants SET state = 'joined', joined_at = COALESCE(joined_at, SYSUTCDATETIME()), left_at = NULL
            WHERE call_id = $1 AND user_id = $2;
            IF @@ROWCOUNT = 0
            INSERT INTO call_participants (call_id, user_id, state, joined_at) VALUES ($1, $2, 'joined', SYSUTCDATETIME())`
          : `INSERT INTO call_participants (call_id, user_id, state, joined_at, left_at)
         VALUES ($1, $2, 'joined', NOW(), NULL)
         ON CONFLICT (call_id, user_id) DO UPDATE
           SET state = 'joined',
               joined_at = COALESCE(call_participants.joined_at, NOW()),
               left_at = NULL`),
        [params.callId, params.userId],
      );

      await tx.query(`UPDATE calls SET status = 'active' WHERE id = $1 AND status = 'ringing'`, [
        params.callId,
      ]);
      const token = await this.livekit.createToken({
        roomName: call.livekit_room,
        identity: params.userId,
        name: params.userName,
      });
      return { joinedCount: othersJoined + 1, started: locked.rows[0].status === 'ringing', token };
    });

    const memberIds = await this.conversationService.getActiveMemberIds(call.conversation_id);
    await this.sseHub.emitToUsers(memberIds, 'call.participant', {
      callId: call.id,
      conversationId: call.conversation_id,
      userId: params.userId,
      state: 'joined',
      joinedCount,
      started,
      callType: call.call_type,
    });
    await this.sseHub.emitToUsers(memberIds, 'conversation.updated', {
      conversationId: call.conversation_id,
    });

    return {
      callId: call.id,
      conversationId: call.conversation_id,
      livekitUrl: this.config.livekitUrl,
      livekitRoom: call.livekit_room,
      token,
      callType: call.call_type,
      joinedCount,
      maxParticipants: Number(call.max_participants),
    };
  }

  async declineCall(userId: string, callId: string): Promise<void> {
    const callRes = await this.db.query<{ id: string; conversation_id: string; status: string }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) id, conversation_id, status FROM calls WHERE id = $1`
        : 'SELECT id, conversation_id, status FROM calls WHERE id = $1 LIMIT 1'),
      [callId],
    );
    const call = callRes.rows[0];
    if (!call) throw new AppError(404, 'CALL_NOT_FOUND', 'Không tìm thấy cuộc gọi.');

    await this.conversationService.requireActiveMember(call.conversation_id, userId);

    await this.db.query(
      (this.db.dialect === 'sqlserver'
        ? `UPDATE call_participants SET state = 'declined', left_at = SYSUTCDATETIME()
          WHERE call_id = $1 AND user_id = $2 AND state = 'invited'`
        : `UPDATE call_participants SET state = 'declined', left_at = NOW()
        WHERE call_id = $1 AND user_id = $2 AND state = 'invited'`),
      [callId, userId],
    );

    const remainingRes = await this.db.query<{ invited_cnt: number; joined_cnt: number }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT
          COUNT(CASE WHEN state = 'invited' THEN 1 END) AS invited_cnt,
          COUNT(CASE WHEN state = 'joined' THEN 1 END) AS joined_cnt
          FROM call_participants WHERE call_id = $1`
        : `SELECT
         COUNT(*) FILTER (WHERE state = 'invited')::INTEGER AS invited_cnt,
         COUNT(*) FILTER (WHERE state = 'joined')::INTEGER AS joined_cnt
       FROM call_participants WHERE call_id = $1`),
      [callId],
    );
    const { invited_cnt, joined_cnt } = remainingRes.rows[0];
    const memberIds = await this.conversationService.getActiveMemberIds(call.conversation_id);

    if (call.status === 'ringing' && Number(invited_cnt) === 0 && Number(joined_cnt) <= 1) {
      await this.endCallInternal(callId, call.conversation_id, 'declined', 'ALL_DECLINED', 'ringing');
      return;
    }

    await this.sseHub.emitToUsers(memberIds, 'call.participant', {
      callId,
      conversationId: call.conversation_id,
      userId,
      state: 'declined',
    });
  }

  async leaveCall(userId: string, callId: string): Promise<void> {
    const callRes = await this.db.query<{
      conversation_id: string;
      livekit_room: string;
    }>((this.db.dialect === 'sqlserver'
         ? `SELECT TOP (1) conversation_id, livekit_room FROM calls WHERE id = $1`
         : 'SELECT conversation_id, livekit_room FROM calls WHERE id = $1 LIMIT 1'), [callId]);
    const call = callRes.rows[0];
    if (!call) throw new AppError(404, 'CALL_NOT_FOUND', 'Không tìm thấy cuộc gọi.');

    await this.conversationService.requireActiveMember(call.conversation_id, userId);
    const reason = 'PARTICIPANT_LEFT';
    const result = await this.db.withTransaction(async (tx) => {
      const locked = await tx.query<{ status: string; kind: string }>(
        (tx.dialect === 'sqlserver'
          ? `SELECT calls.status, conversations.kind FROM calls WITH (UPDLOCK, HOLDLOCK)
            JOIN conversations ON conversations.id = calls.conversation_id
            WHERE calls.id = $1 AND calls.status IN ('ringing', 'active')`
          : `SELECT calls.status, conversations.kind FROM calls
           JOIN conversations ON conversations.id = calls.conversation_id
          WHERE calls.id = $1 AND calls.status IN ('ringing', 'active') FOR UPDATE OF calls`),
        [callId],
      );
      const current = locked.rows[0];
      if (!current) return null;

      const left = await tx.query<{ user_id: string }>(
        (tx.dialect === 'sqlserver'
          ? `DECLARE @changed TABLE (user_id uniqueidentifier);
            UPDATE call_participants SET state = 'left', left_at = SYSUTCDATETIME()
            OUTPUT inserted.user_id INTO @changed
            WHERE call_id = $1 AND user_id = $2 AND state = 'joined';
            SELECT user_id FROM @changed`
          : `UPDATE call_participants SET state = 'left', left_at = NOW()
          WHERE call_id = $1 AND user_id = $2 AND state = 'joined'
          RETURNING user_id`),
        [callId, userId],
      );
      if (left.rows.length === 0) return null;

      const joined = await tx.query<{ joined_cnt: number }>(
        (tx.dialect === 'sqlserver'
          ? `SELECT COUNT(*) AS joined_cnt FROM call_participants WHERE call_id = $1 AND state = 'joined'`
          : `SELECT COUNT(*)::INTEGER AS joined_cnt FROM call_participants WHERE call_id = $1 AND state = 'joined'`),
        [callId],
      );
      const remaining = Number(joined.rows[0]?.joined_cnt ?? 0);
      if (remaining === 0 || (current.kind === 'direct' && remaining <= 1)) {
        const status: EndedCallStatus = current.status === 'ringing' ? 'missed' : 'ended';
        await this.markCallEnded(tx, callId, status, reason);
        return { remaining, status };
      }
      return { remaining, status: null };
    });
    if (!result) return;
    if (result.status) {
      await this.finishCall(callId, call.conversation_id, call.livekit_room, result.status, reason);
      return;
    }

    await this.livekit.removeParticipant(call.livekit_room, userId);
    const memberIds = await this.conversationService.getActiveMemberIds(call.conversation_id);
    await this.sseHub.emitToUsers(memberIds, 'call.participant', {
      callId,
      conversationId: call.conversation_id,
      userId,
      state: 'left',
      joinedCount: result.remaining,
    });
  }

  async kickParticipantFromActiveCall(conversationId: string, targetUserId: string): Promise<void> {
    const res = await this.db.query<{ id: string; livekit_room: string; status: string }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) id, livekit_room, status FROM calls
          WHERE conversation_id = $1 AND status IN ('ringing', 'active')`
        : `SELECT id, livekit_room, status FROM calls
        WHERE conversation_id = $1 AND status IN ('ringing', 'active') LIMIT 1`),
      [conversationId],
    );
    const call = res.rows[0];
    if (!call) return;

    await this.db.query(
      (this.db.dialect === 'sqlserver'
        ? `UPDATE call_participants SET state = 'kicked', left_at = SYSUTCDATETIME()
          WHERE call_id = $1 AND user_id = $2`
        : `UPDATE call_participants SET state = 'kicked', left_at = NOW()
        WHERE call_id = $1 AND user_id = $2`),
      [call.id, targetUserId],
    );
    await this.livekit.removeParticipant(call.livekit_room, targetUserId);

    const joinedRes = await this.db.query<{ joined_cnt: number }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT COUNT(*) AS joined_cnt FROM call_participants WHERE call_id = $1 AND state = 'joined'`
        : `SELECT COUNT(*)::INTEGER AS joined_cnt FROM call_participants WHERE call_id = $1 AND state = 'joined'`),
      [call.id],
    );
    const remaining = Number(joinedRes.rows[0]?.joined_cnt ?? 0);
    if (remaining === 0) {
      await this.endCallInternal(call.id, conversationId, 'ended', 'NO_PARTICIPANTS');
      return;
    }

    const memberIds = await this.conversationService.getActiveMemberIds(conversationId);
    await this.sseHub.emitToUsers(memberIds, 'call.participant', {
      callId: call.id,
      conversationId,
      userId: targetUserId,
      state: 'kicked',
      joinedCount: remaining,
    });
  }

  async expireStaleRingingCalls(conversationId?: string): Promise<void> {
    const res = await this.db.query<{ id: string; conversation_id: string }>(
      conversationId ? (this.db.dialect === 'sqlserver'
        ? `SELECT id, conversation_id FROM calls
          WHERE conversation_id = $1 AND status = 'ringing' AND ring_expires_at <= SYSUTCDATETIME()`
        : `SELECT id, conversation_id FROM calls
            WHERE conversation_id = $1 AND status = 'ringing' AND ring_expires_at <= NOW()`) : (this.db.dialect === 'sqlserver'
        ? `SELECT id, conversation_id FROM calls
          WHERE status = 'ringing' AND ring_expires_at <= SYSUTCDATETIME()`
        : `SELECT id, conversation_id FROM calls
            WHERE status = 'ringing' AND ring_expires_at <= NOW()`),
      conversationId ? [conversationId] : [],
    );

    for (const row of res.rows) {
      await this.endCallInternal(row.id, row.conversation_id, 'missed', 'RING_TIMEOUT', 'ringing');
    }
  }

  async reconcileActiveCalls(): Promise<void> {
    const cutoff = new Date(Date.now() - LIVEKIT_JOIN_GRACE_MS).toISOString();
    const recentJoin = `SELECT 1 FROM call_participants WHERE call_id = calls.id AND state = 'joined' AND updated_at > $1`;
    const { rows } = await this.db.query<{ id: string; conversation_id: string; livekit_room: string }>(
      `SELECT id, conversation_id, livekit_room FROM calls WHERE status = 'active' AND NOT EXISTS (${recentJoin})`,
      [cutoff],
    );
    if (rows.length === 0) return;

    const openRooms = new Set(await this.livekit.listOpenRoomNames(rows.map((row) => row.livekit_room)));
    for (const row of rows) {
      if (openRooms.has(row.livekit_room)) continue;

      const room = await this.db.withTransaction(async (tx) => {
        // A join can reserve a participant slot while LiveKit answers the room listing.
        const locked = await tx.query(
          tx.dialect === 'sqlserver'
            ? `SELECT id FROM calls WITH (UPDLOCK, HOLDLOCK) WHERE id = $1 AND status = 'active'`
            : `SELECT id FROM calls WHERE id = $1 AND status = 'active' FOR UPDATE`,
          [row.id],
        );
        if (locked.rows.length === 0) return;
        const recentlyJoined = await tx.query(
          `SELECT id FROM calls WHERE id = $2 AND EXISTS (${recentJoin})`,
          [cutoff, row.id],
        );
        if (recentlyJoined.rows.length > 0) return;
        return this.markCallEnded(tx, row.id, 'ended', 'LIVEKIT_ROOM_CLOSED');
      });
      if (room) await this.finishCall(row.id, row.conversation_id, room, 'ended', 'LIVEKIT_ROOM_CLOSED');
    }
  }

  private async sweepExpiredCalls(): Promise<void> {
    if (this.sweepRunning) return;
    this.sweepRunning = true;
    try {
      await this.expireStaleRingingCalls();
      await this.reconcileActiveCalls();
    } catch (err) {
      logger.warn('call_expiry_sweep_failed', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.sweepRunning = false;
    }
  }

  private scheduleRingTimeout(callId: string): void {
    const existing = this.ringTimers.get(callId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.ringTimers.delete(callId);
      void this.sweepExpiredCalls();
    }, RING_TIMEOUT_SECONDS * 1000 + 250);
    timer.unref();
    this.ringTimers.set(callId, timer);
  }

  private async endCallInternal(
    callId: string,
    conversationId: string,
    status: EndedCallStatus,
    reason: string,
    expectedStatus?: 'ringing',
  ): Promise<void> {
    const room = await this.db.withTransaction((tx) => this.markCallEnded(tx, callId, status, reason, expectedStatus));
    if (room) await this.finishCall(callId, conversationId, room, status, reason);
  }

  private async markCallEnded(
    tx: DbClient,
    callId: string,
    status: EndedCallStatus,
    reason: string,
    expectedStatus?: 'ringing',
  ): Promise<string | undefined> {
    const currentStatus = expectedStatus ? `status = 'ringing'` : `status IN ('ringing', 'active')`;
    const updated = await tx.query<{ livekit_room: string }>(
      (tx.dialect === 'sqlserver'
        ? `UPDATE calls
          SET status = $2,
          ended_at = COALESCE(ended_at, SYSUTCDATETIME()),
          end_reason = COALESCE(end_reason, $3)
          OUTPUT inserted.livekit_room
          WHERE id = $1 AND ${currentStatus}`
        : `UPDATE calls
          SET status = $2,
              ended_at = COALESCE(ended_at, NOW()),
              end_reason = COALESCE(end_reason, $3)
        WHERE id = $1 AND ${currentStatus}
        RETURNING livekit_room`),
      [callId, status, reason],
    );
    if (updated.rows.length === 0) return;

    await tx.query(
      (tx.dialect === 'sqlserver'
        ? `UPDATE call_participants
          SET state = CASE WHEN state = 'invited' THEN 'missed' ELSE 'left' END,
          left_at = COALESCE(left_at, SYSUTCDATETIME())
          WHERE call_id = $1 AND state IN ('invited', 'joined')`
        : `UPDATE call_participants
          SET state = CASE WHEN state = 'invited' THEN 'missed' ELSE 'left' END,
              left_at = COALESCE(left_at, NOW())
        WHERE call_id = $1 AND state IN ('invited', 'joined')`),
      [callId],
    );
    return updated.rows[0].livekit_room;
  }

  private async finishCall(
    callId: string,
    conversationId: string,
    roomName: string,
    status: EndedCallStatus,
    reason: string,
  ): Promise<void> {
    const timer = this.ringTimers.get(callId);
    if (timer) {
      clearTimeout(timer);
      this.ringTimers.delete(callId);
    }

    // shortcut: retries run in-process, use durable reconciliation if teardown must survive restarts.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.livekit.deleteRoom(roomName);
        break;
      } catch (err) {
        logger.warn('livekit_delete_room_failed', {
          callId,
          attempt,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const memberIds = await this.conversationService.getActiveMemberIds(conversationId);
    await this.sseHub.emitToUsers(memberIds, 'call.ended', { callId, conversationId, status, reason });
    await this.sseHub.emitToUsers(memberIds, 'conversation.updated', { conversationId });
  }
}
