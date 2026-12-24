import { AppError } from '../auth/authInviteService.js';
import { logger, type AppMetrics } from '../config/logger.js';
import type { DbAdapter } from '../db/types.js';
import type { SseHub } from '../realtime/sseHub.js';
import type { EventAndRateBus } from '../redis/bus.js';
import type { ConversationService } from './conversationService.js';

export type MessageKindStr = 'text' | 'image' | 'system';

export interface ChatMessageDto {
  id: number;
  conversationId: string;
  senderId: string;
  senderUsername: string | null;
  senderDisplayName: string;
  senderAvatarUrl: string | null;
  clientMessageId: string;
  kind: MessageKindStr;
  body: string;
  mediaId: string | null;
  replyToId?: number;
  createdAt: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ChatService {
  async notifyTyping(user: { id: string; displayName: string }, conversationId: string) {
    await this.conversationService.requireActiveMember(conversationId, user.id);
    const limit = await this.bus.consumeRateLimit("typing:" + user.id + ":" + conversationId, 1, 2);
    if (limit.allowed) {
      const members = await this.conversationService.getActiveMemberIds(conversationId);
      await this.sseHub.emitToUsers(members.filter((id) => id !== user.id), "conversation.typing", { conversationId, name: user.displayName });
    }
  }
  async getQuote(userId: string, id: string, messageId: number) {
    await this.conversationService.requireActiveMember(id, userId);
    const { rows: [quote] } = await this.db.query(
      "SELECT u.display_name AS \"senderDisplayName\", m.body, m.kind " +
      "FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = $1 AND m.id = $2", [id, messageId],
    );
    if (!quote) throw new AppError(404, "MESSAGE_NOT_FOUND", "Không tìm thấy tin nhắn gốc.");
    return quote;
  }
  async listReactions(userId: string, id: string, first: number, last: number) {
    await this.conversationService.requireActiveMember(id, userId);
    const { rows } = await this.db.query(
      (this.db.dialect === 'sqlserver'
        ? `SELECT r.message_id AS "messageId", r.emoji, COUNT(*) AS count, CAST(MAX(CASE WHEN r.user_id = $4 THEN 1 ELSE 0 END) AS bit) AS mine FROM messages m JOIN message_reactions r ON r.message_id = m.id WHERE m.conversation_id = $1 AND m.id BETWEEN $2 AND $3 GROUP BY r.message_id, r.emoji`
        : "SELECT r.message_id AS \"messageId\", r.emoji, COUNT(*)::int AS count, bool_or(r.user_id = $4) AS mine " +
      "FROM messages m JOIN message_reactions r ON r.message_id = m.id " +
      "WHERE m.conversation_id = $1 AND m.id BETWEEN $2 AND $3 GROUP BY r.message_id, r.emoji"),
      [id, first, last, userId],
    );
    return rows.map((row) => ({ ...row, messageId: Number(row.messageId) }));
  }
  async setReaction(userId: string, id: string, messageId: number, emoji: string, active: boolean) {
    await this.conversationService.requireActiveMember(id, userId);
    const result = active
      ? await this.db.query((this.db.dialect === 'sqlserver'
                         ? `INSERT INTO message_reactions (message_id, user_id, emoji)
                           SELECT id, $3, $4 FROM messages WHERE id = $2 AND conversation_id = $1
                           AND NOT EXISTS (SELECT 1 FROM message_reactions WITH (UPDLOCK, HOLDLOCK)
                           WHERE message_id = $2 AND user_id = $3 AND emoji = $4)`
                         : "INSERT INTO message_reactions (message_id, user_id, emoji) SELECT id, $3, $4 FROM messages WHERE id = $2 AND conversation_id = $1 ON CONFLICT DO NOTHING"), [id, messageId, userId, emoji])
      : await this.db.query((this.db.dialect === 'sqlserver'
                         ? `DELETE r FROM message_reactions r JOIN messages m ON m.id = r.message_id
                           WHERE m.id = $2 AND m.conversation_id = $1 AND r.user_id = $3 AND r.emoji = $4`
                         : "DELETE FROM message_reactions r USING messages m WHERE r.message_id = m.id AND m.id = $2 AND m.conversation_id = $1 AND r.user_id = $3 AND r.emoji = $4"), [id, messageId, userId, emoji]);
    if (result.rowCount) await this.sseHub.emitToUsers(await this.conversationService.getActiveMemberIds(id), "message.reaction", { conversationId: id });
  }

  constructor(
    private readonly db: DbAdapter,
    private readonly bus: EventAndRateBus,
    private readonly conversationService: ConversationService,
    private readonly sseHub: SseHub,
    private readonly metrics: AppMetrics,
  ) {}

  async searchMessages(userId: string, conversationId: string, term: string) {
    await this.conversationService.requireActiveMember(conversationId, userId);
    // shortcut: SQL Server scans for literal terms, switch to full-text indexing when search volume warrants it.
    const { rows } = await this.db.query<{ id: string; body: string; sender: string; created_at: Date }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (30) m.id, m.body, u.display_name AS sender, m.created_at
          FROM messages m JOIN users u ON u.id = m.sender_id
          WHERE m.conversation_id = $1 AND m.body IS NOT NULL
          AND EXISTS (SELECT 1 FROM STRING_SPLIT($2, ' ') WHERE value <> '')
          AND NOT EXISTS (SELECT 1 FROM STRING_SPLIT($2, ' ') q
          WHERE q.value <> '' AND CHARINDEX(LOWER(q.value), LOWER(m.body)) = 0)
          ORDER BY m.id DESC`
        : "SELECT m.id, m.body, u.display_name AS sender, m.created_at " +
      "FROM messages m JOIN users u ON u.id = m.sender_id " +
      "WHERE m.conversation_id = $1 AND to_tsvector('simple', m.body) @@ plainto_tsquery('simple', $2) " +
      "ORDER BY m.id DESC LIMIT 30"),
      [conversationId, term],
    );
    return rows.map((row) => ({ id: row.id, body: row.body, sender: row.sender, createdAt: row.created_at }));
  }

  async sendMessage(params: {
    userId: string;
    conversationId: string;
    clientMessageId: string;
    kind: MessageKindStr;
    body: string;
    mediaId?: string | null;
    replyToId?: number;
  }): Promise<{ message: ChatMessageDto; deduplicated: boolean }> {
    if (!UUID_REGEX.test(params.conversationId)) {
      throw new AppError(400, 'INVALID_CONVERSATION_ID', 'Mã hội thoại không hợp lệ.');
    }
    if (!UUID_REGEX.test(params.clientMessageId)) {
      throw new AppError(400, 'INVALID_CLIENT_MESSAGE_ID', 'client_message_id phải là UUID hợp lệ.');
    }

    await this.conversationService.requireActiveMember(params.conversationId, params.userId);

    const rl = await this.bus.consumeRateLimit(`msg:${params.userId}`, 30, 10);
    if (!rl.allowed) {
      this.metrics.inc('rate_limited_requests');
      throw new AppError(
        429,
        'RATE_LIMITED',
        `Bạn gửi tin quá nhanh. Vui lòng thử lại sau ${rl.retryAfterSeconds} giây.`,
      );
    }

    const trimmedBody = params.body.trim();
    if (params.kind === 'text' && (!trimmedBody || trimmedBody.length > 4000)) {
      throw new AppError(400, 'INVALID_MESSAGE_BODY', 'Nội dung tin nhắn phải từ 1 đến 4000 ký tự.');
    }
    if (params.kind === 'image') {
      if (!params.mediaId || !UUID_REGEX.test(params.mediaId)) {
        throw new AppError(400, 'INVALID_MEDIA_ID', 'Thiếu mã ảnh hợp lệ.');
      }
      const mediaCheck = await this.db.query<{ id: string }>(
        (this.db.dialect === 'sqlserver'
          ? `SELECT TOP (1) id FROM media_objects WHERE id = $1 AND conversation_id = $2`
          : 'SELECT id FROM media_objects WHERE id = $1 AND conversation_id = $2 LIMIT 1'),
        [params.mediaId, params.conversationId],
      );
      if (mediaCheck.rows.length === 0) {
        throw new AppError(403, 'MEDIA_FORBIDDEN', 'Ảnh không thuộc hội thoại này.');
      }
    }

    const { row, deduplicated } = await this.db.withTransaction(async (tx) => {
      if (params.replyToId !== undefined) {
        if (!Number.isSafeInteger(params.replyToId) || params.replyToId <= 0) throw new AppError(400, "INVALID_REPLY", "Tin nhắn trả lời không hợp lệ.");
        const target = await tx.query((tx.dialect === 'sqlserver'
                                        ? `SELECT id FROM messages WITH (HOLDLOCK) WHERE id = $1 AND conversation_id = $2`
                                        : "SELECT id FROM messages WHERE id = $1 AND conversation_id = $2 FOR KEY SHARE"), [params.replyToId, params.conversationId]);
        if (!target.rows.length) throw new AppError(400, "INVALID_REPLY", "Tin nhắn gốc không thuộc cuộc trò chuyện này.");
      }
      const insertRes = await tx.query<{ id: string | number }>(
        (tx.dialect === 'sqlserver'
          ? `DECLARE @sent TABLE (id bigint);
            INSERT INTO messages (conversation_id, sender_id, client_message_id, kind, body, media_id, reply_to_id)
            OUTPUT inserted.id INTO @sent
            SELECT $1, $2, $3, $4, $5, $6, $7
            WHERE NOT EXISTS (SELECT 1 FROM messages WITH (UPDLOCK, HOLDLOCK)
            WHERE conversation_id = $1 AND sender_id = $2 AND client_message_id = $3);
            SELECT id FROM @sent`
          : `INSERT INTO messages (conversation_id, sender_id, client_message_id, kind, body, media_id, reply_to_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (conversation_id, sender_id, client_message_id) DO NOTHING
         RETURNING id`),
        [
          params.conversationId,
          params.userId,
          params.clientMessageId,
          params.kind,
          trimmedBody,
          params.kind === 'image' ? params.mediaId : null,
          params.replyToId ?? null,
        ],
      );

      let messageId: number;
      let isDedup = false;
      if (insertRes.rows.length > 0) {
        messageId = Number(insertRes.rows[0].id);
        await tx.query(
          (tx.dialect === 'sqlserver'
            ? `UPDATE conversation_members
              SET last_read_message_id = CASE WHEN last_read_message_id > $3 THEN last_read_message_id ELSE $3 END
              WHERE conversation_id = $1 AND user_id = $2`
            : `UPDATE conversation_members
              SET last_read_message_id = GREATEST(last_read_message_id, $3)
            WHERE conversation_id = $1 AND user_id = $2`),
          [params.conversationId, params.userId, messageId],
        );
      } else {
        isDedup = true;
        const existing = await tx.query<{ id: string | number }>(
          (tx.dialect === 'sqlserver'
            ? `SELECT TOP (1) id
              FROM messages
              WHERE conversation_id = $1 AND sender_id = $2 AND client_message_id = $3`
            : `SELECT id
             FROM messages
            WHERE conversation_id = $1 AND sender_id = $2 AND client_message_id = $3
            LIMIT 1`),
          [params.conversationId, params.userId, params.clientMessageId],
        );
        messageId = Number(existing.rows[0].id);
      }

      const full = await tx.query<{
        id: string | number;
        conversation_id: string;
        sender_id: string;
        sender_username: string | null;
        sender_display_name: string;
        sender_avatar_url: string | null;
        client_message_id: string;
        kind: MessageKindStr;
        body: string;
        media_id: string | null;
        reply_to_id: string | number | null;
        created_at: string | Date;
      }>(
        (tx.dialect === 'sqlserver'
          ? `SELECT TOP (1)
            m.id, m.conversation_id, m.sender_id,
            u.username AS sender_username, u.display_name AS sender_display_name, u.avatar_url AS sender_avatar_url,
            m.client_message_id, m.kind, m.body, m.media_id, m.reply_to_id, m.created_at
            FROM messages m
            JOIN users u ON u.id = m.sender_id
            WHERE m.id = $1`
          : `SELECT
           m.id, m.conversation_id, m.sender_id,
           u.username AS sender_username, u.display_name AS sender_display_name, u.avatar_url AS sender_avatar_url,
           m.client_message_id, m.kind, m.body, m.media_id, m.reply_to_id, m.created_at
         FROM messages m
         JOIN users u ON u.id = m.sender_id
         WHERE m.id = $1
         LIMIT 1`),
        [messageId],
      );

      return { row: full.rows[0], deduplicated: isDedup };
    });

    const dto: ChatMessageDto = {
      id: Number(row.id),
      conversationId: row.conversation_id,
      senderId: row.sender_id,
      senderUsername: row.sender_username,
      senderDisplayName: row.sender_display_name,
      senderAvatarUrl: row.sender_avatar_url,
      clientMessageId: row.client_message_id,
      kind: row.kind,
      body: row.body,
      mediaId: row.media_id,
      replyToId: Number(row.reply_to_id) || undefined,
      createdAt: new Date(row.created_at).toISOString(),
    };

    if (!deduplicated) {
      try {
        const memberIds = await this.conversationService.getActiveMemberIds(params.conversationId);
        await this.sseHub.emitToUsers(memberIds, 'message.new', {
          conversationId: params.conversationId,
          message: dto,
        });

        const unreadRes = await this.db.query<{ user_id: string; unread_count: number }>(
          `SELECT user_id, unread_count
             FROM v_conversation_unread_counts
             WHERE conversation_id = $1 AND user_id <> $2`,
          [params.conversationId, params.userId],
        );
        await Promise.all(
          unreadRes.rows.map((u) =>
            this.sseHub.emitToUsers([u.user_id], 'conversation.unread', {
              conversationId: params.conversationId,
              unreadCount: Number(u.unread_count),
            }),
          ),
        );
      } catch (error) {
        // The transaction already committed, so report delivery failure separately.
        logger.warn('message_realtime_delivery_failed', {
          conversationId: params.conversationId,
          messageId: dto.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { message: dto, deduplicated };
  }

  async listMessages(params: {
    userId: string;
    conversationId: string;
    beforeId?: number;
    afterId?: number;
    limit?: number;
  }): Promise<{ messages: ChatMessageDto[]; hasMore: boolean; lastReadMessageId: number }> {
    if (!UUID_REGEX.test(params.conversationId)) {
      throw new AppError(400, 'INVALID_CONVERSATION_ID', 'Mã hội thoại không hợp lệ.');
    }

    await this.conversationService.requireActiveMember(params.conversationId, params.userId);

    const limit = Math.min(100, Math.max(1, params.limit || 30));
    const afterId = Number(params.afterId ?? 0);
    const beforeId = Number(params.beforeId ?? 0);

    let rows;
    let hasMore = false;

    const baseSelect = `SELECT
           m.id, m.conversation_id, m.sender_id,
           u.username AS sender_username, u.display_name AS sender_display_name, u.avatar_url AS sender_avatar_url,
           m.client_message_id, m.kind, m.body, m.media_id, m.reply_to_id, m.created_at
         FROM messages m
         JOIN users u ON u.id = m.sender_id`;

    if (afterId > 0) {
      const res = await this.db.query<{
        id: string | number;
        conversation_id: string;
        sender_id: string;
        sender_username: string | null;
        sender_display_name: string;
        sender_avatar_url: string | null;
        client_message_id: string;
        kind: MessageKindStr;
        body: string;
        media_id: string | null;
        reply_to_id: string | number | null;
        created_at: string | Date;
      }>((this.db.dialect === 'sqlserver'
           ? `${baseSelect} WHERE m.conversation_id = $1 AND m.id > $2 ORDER BY m.id ASC OFFSET 0 ROWS FETCH NEXT $3 ROWS ONLY`
           : `${baseSelect} WHERE m.conversation_id = $1 AND m.id > $2 ORDER BY m.id ASC LIMIT $3`), [
        params.conversationId,
        afterId,
        limit + 1,
      ]);
      hasMore = res.rows.length > limit;
      rows = res.rows.slice(0, limit);
    } else if (beforeId > 0) {
      const res = await this.db.query<{
        id: string | number;
        conversation_id: string;
        sender_id: string;
        sender_username: string | null;
        sender_display_name: string;
        sender_avatar_url: string | null;
        client_message_id: string;
        kind: MessageKindStr;
        body: string;
        media_id: string | null;
        reply_to_id: string | number | null;
        created_at: string | Date;
      }>((this.db.dialect === 'sqlserver'
           ? `${baseSelect} WHERE m.conversation_id = $1 AND m.id < $2 ORDER BY m.id DESC OFFSET 0 ROWS FETCH NEXT $3 ROWS ONLY`
           : `${baseSelect} WHERE m.conversation_id = $1 AND m.id < $2 ORDER BY m.id DESC LIMIT $3`), [
        params.conversationId,
        beforeId,
        limit + 1,
      ]);
      hasMore = res.rows.length > limit;
      rows = res.rows.slice(0, limit).reverse();
    } else {
      const res = await this.db.query<{
        id: string | number;
        conversation_id: string;
        sender_id: string;
        sender_username: string | null;
        sender_display_name: string;
        sender_avatar_url: string | null;
        client_message_id: string;
        kind: MessageKindStr;
        body: string;
        media_id: string | null;
        reply_to_id: string | number | null;
        created_at: string | Date;
      }>((this.db.dialect === 'sqlserver'
           ? `${baseSelect} WHERE m.conversation_id = $1 ORDER BY m.id DESC OFFSET 0 ROWS FETCH NEXT $2 ROWS ONLY`
           : `${baseSelect} WHERE m.conversation_id = $1 ORDER BY m.id DESC LIMIT $2`), [
        params.conversationId,
        limit + 1,
      ]);
      hasMore = res.rows.length > limit;
      rows = res.rows.slice(0, limit).reverse();
    }

    const readRes = await this.db.query<{ last_read_message_id: string | number }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) last_read_message_id
          FROM conversation_members
          WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL`
        : `SELECT last_read_message_id
         FROM conversation_members
        WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL
        LIMIT 1`),
      [params.conversationId, params.userId],
    );

    return {
      messages: rows.map((r) => ({
        id: Number(r.id),
        conversationId: r.conversation_id,
        senderId: r.sender_id,
        senderUsername: r.sender_username,
        senderDisplayName: r.sender_display_name,
        senderAvatarUrl: r.sender_avatar_url,
        clientMessageId: r.client_message_id,
        kind: r.kind,
        body: r.body,
        mediaId: r.media_id,
        replyToId: Number(r.reply_to_id) || undefined,
        createdAt: new Date(r.created_at).toISOString(),
      })),
      hasMore,
      lastReadMessageId: Number(readRes.rows[0]?.last_read_message_id ?? 0),
    };
  }

  async markRead(params: {
    userId: string;
    conversationId: string;
    lastReadMessageId: number;
  }): Promise<{ conversationId: string; lastReadMessageId: number; unreadCount: number }> {
    if (!UUID_REGEX.test(params.conversationId)) {
      throw new AppError(400, 'INVALID_CONVERSATION_ID', 'Mã hội thoại không hợp lệ.');
    }

    await this.conversationService.requireActiveMember(params.conversationId, params.userId);

    const maxRes = await this.db.query<{ max_id: string | number }>(
      'SELECT COALESCE(MAX(id), 0) AS max_id FROM messages WHERE conversation_id = $1',
      [params.conversationId],
    );
    const maxId = Number(maxRes.rows[0]?.max_id ?? 0);
    const clampedId = Math.min(maxId, Math.max(0, Math.floor(params.lastReadMessageId || maxId)));

    const updateRes = await this.db.query<{ last_read_message_id: string | number }>(
      (this.db.dialect === 'sqlserver'
        ? `UPDATE conversation_members
          SET last_read_message_id = CASE WHEN last_read_message_id > $3 THEN last_read_message_id ELSE $3 END
          OUTPUT inserted.last_read_message_id
          WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL`
        : `UPDATE conversation_members
          SET last_read_message_id = GREATEST(last_read_message_id, $3)
        WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL
        RETURNING last_read_message_id`),
      [params.conversationId, params.userId, clampedId],
    );

    const unreadRes = await this.db.query<{ unread_count: number }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) COALESCE(unread_count, 0) AS unread_count
          FROM v_conversation_unread_counts
          WHERE conversation_id = $1 AND user_id = $2`
        : `SELECT COALESCE(unread_count, 0) AS unread_count
         FROM v_conversation_unread_counts
        WHERE conversation_id = $1 AND user_id = $2
        LIMIT 1`),
      [params.conversationId, params.userId],
    );

    const unreadCount = Number(unreadRes.rows[0]?.unread_count ?? 0);
    const finalReadId = Number(updateRes.rows[0]?.last_read_message_id ?? clampedId);

    await this.sseHub.emitToUsers([params.userId], 'conversation.unread', {
      conversationId: params.conversationId,
      unreadCount,
      lastReadMessageId: finalReadId,
    });

    if (updateRes.rows.length) {
      const members = await this.conversationService.getActiveMemberIds(params.conversationId);
      await this.sseHub.emitToUsers(members.filter((id) => id !== params.userId), "conversation.read", {
        conversationId: params.conversationId, userId: params.userId, lastReadMessageId: finalReadId,
      });
    }
    return {
      conversationId: params.conversationId,
      lastReadMessageId: finalReadId,
      unreadCount,
    };
  }
}
