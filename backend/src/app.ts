import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { AppError, AuthInviteService } from './auth/authInviteService.js';
import type { FirebaseTokenVerifier } from './auth/firebaseAuth.js';
import { SessionService, type AuthenticatedRequest } from './auth/sessionService.js';
import { CallService, type LiveKitGateway } from './calls/callService.js';
import { ChatService } from './chat/chatService.js';
import { ConversationService } from './chat/conversationService.js';
import { MAX_IMAGE_BYTES, MediaService } from './chat/mediaService.js';
import type { AppConfig } from './config/env.js';
import { logger, type AppMetrics } from './config/logger.js';
import type { DbAdapter } from './db/types.js';
import { createGrpcWebExpressMiddleware } from './grpc/chatGrpc.js';
import { SseHub } from './realtime/sseHub.js';
import type { EventAndRateBus } from './redis/bus.js';

export interface AppRuntime {
  app: express.Express;
  services: {
    sessionService: SessionService;
    authInviteService: AuthInviteService;
    conversationService: ConversationService;
    mediaService: MediaService;
    chatService: ChatService;
    callService: CallService;
    sseHub: SseHub;
  };
}

const readUploadBody = express.raw({
  type: 'multipart/form-data',
  limit: MAX_IMAGE_BYTES + 4096,
  inflate: false,
});

export async function createApp(deps: {
  config: AppConfig;
  db: DbAdapter;
  bus: EventAndRateBus;
  verifier: FirebaseTokenVerifier;
  livekit: LiveKitGateway;
  metrics: AppMetrics;
}): Promise<AppRuntime> {
  const { config, db, bus, verifier, livekit, metrics } = deps;

  const sseHub = new SseHub(bus, metrics, db);
  const sessionService = new SessionService(db, config, metrics);
  const authInviteService = new AuthInviteService(db, verifier, sessionService);
  const conversationService = new ConversationService(db, sseHub);
  const mediaService = new MediaService(db, config, conversationService);
  const chatService = new ChatService(db, bus, conversationService, sseHub, metrics);
  const callService = new CallService(
    db,
    bus,
    config,
    conversationService,
    sseHub,
    livekit,
    metrics,
  );

  conversationService.setMemberRemovedHook(async (conversationId, targetUserId) => {
    await callService.kickParticipantFromActiveCall(conversationId, targetUserId);
  });

  const app = express();
  app.set('trust proxy', 1);
  app.use(cookieParser());
  app.use(sessionService.requireTrustedOrigin);

  app.use(
    '/hen.chat.v1.ChatService/:method',
    express.raw({
      type: ['application/grpc-web+proto', 'application/grpc-web-text', 'application/grpc-web'],
      limit: '1mb',
    }),
    createGrpcWebExpressMiddleware({ sessionService, chatService, metrics }),
  );

  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', async (_req: Request, res: Response) => {
    let dbOk = false;
    try {
      await db.query('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const redisOk = await bus.ping();
    const ok = dbOk && redisOk;
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      db: dbOk,
      redis: redisOk,
      sseConnections: sseHub.activeConnectionCount(),
      metrics: metrics.snapshot(),
    });
  });

  app.get('/api/metrics', (_req: Request, res: Response) => {
    res.json({
      sseConnections: sseHub.activeConnectionCount(),
      counters: metrics.snapshot(),
    });
  });

  app.post('/api/session', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = z
        .object({ idToken: z.string().min(4), contactEmail: z.string().trim().email().max(254).optional() })
        .parse(req.body);
      const result = await authInviteService.loginWithFirebase({
        idToken: body.idToken,
        contactEmail: body.contactEmail,
        userAgent: req.get('user-agent'),
        ipAddress: req.ip ?? null,
      });
      sessionService.setSessionCookie(res, result.rawToken, result.expiresAt);
      res.status(200).json({
        user: result.user,
        isNewUser: result.isNewUser,
        expiresAt: result.expiresAt.toISOString(),
      });
    } catch (err) {
      metrics.inc('auth_errors');
      logger.warn('auth_session_failed', { error: err instanceof Error ? err.message : String(err) });
      next(err);
    }
  });

  app.get('/api/session', sessionService.requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.json({
      user: {
        id: req.auth!.id,
        username: req.auth!.username,
        displayName: req.auth!.displayName,
        avatarUrl: req.auth!.avatarUrl,
        email: req.auth!.email,
        authProvider: req.auth!.authProvider,
      },
      sessionExpiresAt: req.auth!.sessionExpiresAt.toISOString(),
    });
  });

  app.delete(
    '/api/session',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const sessionId = req.auth!.sessionId;
        await sessionService.revokeSessionById(sessionId);
        await sseHub.closeSession(sessionId, 'LOGGED_OUT');
        sessionService.clearSessionCookie(res);
        res.status(200).json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/users/me',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = z
          .object({
            username: z.string().optional(), displayName: z.string().optional(),
            bio: z.string().trim().max(200).optional(),
            avatarUrl: z.string().trim().max(2048).url().refine((value) => {
              try {
                const url = new URL(value);
                return url.protocol === "https:" && !url.username && !url.password;
              } catch { return false; }
            }).nullable().optional(),
          })
          .parse(req.body);
        const updated = await authInviteService.updateProfile(req.auth!, body);
        res.json({ user: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/users/search',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const q = String(req.query.q ?? '');
        const users = await authInviteService.searchUsers(req.auth!.id, q);
        res.json({ users });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get('/api/users/:id/profile', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const viewerId = req.auth!.id;
      const id = req.params.id === "me" ? viewerId : z.string().uuid().parse(req.params.id);
      res.json({ profile: await authInviteService.getProfile(id, viewerId) });
    } catch (err) { next(err); }
  });

  app.post(
    '/api/invites',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = z
          .object({
            code: z.string().min(6).max(64).optional(),
            note: z.string().max(120).optional(),
            expiresInDays: z.number().int().min(1).max(90).optional(),
          })
          .parse(req.body ?? {});
        const invite = await authInviteService.createInviteCode(req.auth!.id, body);
        res.status(201).json({ invite });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/invites/redeem',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { code } = z.object({ code: z.string().trim().min(6).max(64) }).parse(req.body);
        const conversation = await conversationService.createOrGetDirect(req.auth!.id, { inviteCode: code.toUpperCase() });
        res.json({ conversation });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/invites',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const invites = await authInviteService.listMyInvites(req.auth!.id);
        res.json({ invites });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/conversations',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const conversations = await conversationService.listConversations(req.auth!.id);
        res.json({ conversations });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/conversations/direct',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { targetUserId } = z.object({ targetUserId: z.string().uuid() }).parse(req.body);
        const conversation = await conversationService.createOrGetDirect(req.auth!.id, targetUserId);
        res.status(201).json({ conversation });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/conversations/group',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { title, memberIds } = z
          .object({ title: z.string().min(1).max(100), memberIds: z.array(z.string().uuid()).default([]) })
          .parse(req.body);
        const conversation = await conversationService.createGroup(req.auth!.id, title, memberIds);
        res.status(201).json({ conversation });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/conversations/:id/members',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { memberIds } = z.object({ memberIds: z.array(z.string().uuid()).min(1) }).parse(req.body);
        const added = await conversationService.addGroupMembers(
          req.auth!.id,
          String(req.params.id),
          memberIds,
        );
        res.json({ added });
      } catch (err) {
        next(err);
      }
    },
  );

  app.delete(
    '/api/conversations/:id/members/:userId',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await conversationService.removeGroupMember(
          req.auth!.id,
          String(req.params.id),
          String(req.params.userId),
        );
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  const activeMediaUploads = new Set<string>();
  app.post(
    '/api/media/upload',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res, next) => {
      const userId = req.auth!.id;
      try {
        const limit = await bus.consumeRateLimit(`media:${userId}`, 10, 60);
        if (req.destroyed || res.destroyed) return;
        if (!limit.allowed || activeMediaUploads.has(userId) || activeMediaUploads.size >= 16) {
          metrics.inc('rate_limited_requests');
          throw new AppError(429, 'UPLOAD_RATE_LIMIT', 'Bạn đang tải ảnh quá nhanh. Vui lòng thử lại.');
        }
        activeMediaUploads.add(userId);
        const release = () => {
          res.off('finish', release);
          res.off('close', release);
          activeMediaUploads.delete(userId);
        };
        res.once('finish', release);
        res.once('close', release);
        next();
      } catch (err) {
        next(err);
      }
    },
    readUploadBody,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        if (!Buffer.isBuffer(req.body)) {
          throw new AppError(400, 'INVALID_UPLOAD', 'Dữ liệu tải ảnh không hợp lệ.');
        }
        const form = await new Request(config.publicOrigin, {
          method: 'POST',
          headers: { 'content-type': req.get('content-type') ?? '' },
          body: new Uint8Array(req.body),
        }).formData().catch(() => {
          throw new AppError(400, 'INVALID_UPLOAD', 'Dữ liệu tải ảnh không hợp lệ.');
        });
        const conversationId = form.get('conversationId');
        if (conversationId === null || conversationId === '') {
          throw new AppError(400, 'MISSING_CONVERSATION_ID', 'Thiếu conversationId.');
        }
        if (typeof conversationId !== 'string' || !z.string().uuid().safeParse(conversationId).success) {
          throw new AppError(400, 'INVALID_CONVERSATION_ID', 'conversationId không hợp lệ.');
        }
        const file = form.get('file');
        if (!file || typeof file === 'string') {
          throw new AppError(400, 'MISSING_FILE', 'Vui lòng chọn tệp ảnh.');
        }
        if (Array.from(form.keys()).length !== 2) {
          throw new AppError(400, 'INVALID_UPLOAD', 'Dữ liệu tải ảnh không hợp lệ.');
        }
        const media = await mediaService.uploadImage({
          userId: req.auth!.id,
          conversationId,
          buffer: Buffer.from(await file.arrayBuffer()),
        });
        res.status(201).json({ media });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/media/:mediaId/url',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const signed = await mediaService.issueSignedUrl(req.auth!.id, String(req.params.mediaId));
        res.json(signed);
      } catch (err) {
        next(err);
      }
    },
  );

  app.get('/api/media/file/:mediaId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { buffer, mimeType } = await mediaService.readSignedMedia(
        String(req.params.mediaId),
        req.query.exp ? String(req.query.exp) : undefined,
        req.query.sig ? String(req.query.sig) : undefined,
      );
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buffer);
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/calls/start',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = z
          .object({ conversationId: z.string().uuid(), callType: z.enum(['audio', 'video']).default('video') })
          .parse(req.body);
        const result = await callService.startCall({
          userId: req.auth!.id,
          userName: req.auth!.displayName,
          conversationId: body.conversationId,
          callType: body.callType,
        });
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/calls/:callId/join',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const result = await callService.joinCall({
          userId: req.auth!.id,
          userName: req.auth!.displayName,
          callId: String(req.params.callId),
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/calls/:callId/decline',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await callService.declineCall(req.auth!.id, String(req.params.callId));
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/calls/:callId/leave',
    sessionService.requireAuth,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await callService.leaveCall(req.auth!.id, String(req.params.callId));
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post('/api/conversations/:id/group-invites', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      res.status(201).json({ token: await conversationService.createGroupInvite(req.auth!.id, id) });
    } catch (err) { next(err); }
  });

  app.post('/api/group-invites/redeem', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const { token } = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) }).parse(req.body);
      res.json({ conversationId: await conversationService.redeemGroupInvite(req.auth!.id, token) });
    } catch (err) { next(err); }
  });

  app.get('/api/conversations/:id/search', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const term = z.string().trim().min(1).max(100).parse(req.query.q);
      res.json({ messages: await chatService.searchMessages(req.auth!.id, id, term) });
    } catch (err) { next(err); }
  });

  app.get('/api/conversations/:id/call-history', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      await conversationService.requireActiveMember(id, req.auth!.id);
      const { rows } = await db.query(
        (db.dialect === 'sqlserver'
          ? `SELECT TOP (30) c.id, c.call_type AS type, c.status, c.started_at AS "startedAt", c.ended_at AS "endedAt", u.display_name AS caller FROM calls c JOIN users u ON u.id = c.initiated_by WHERE c.conversation_id = $1 ORDER BY c.created_at DESC`
          : "SELECT c.id, c.call_type AS type, c.status, c.started_at AS \"startedAt\", c.ended_at AS \"endedAt\", u.display_name AS caller " +
        "FROM calls c JOIN users u ON u.id = c.initiated_by WHERE c.conversation_id = $1 ORDER BY c.created_at DESC LIMIT 30"),
        [id],
      );
      res.json({ calls: rows });
    } catch (err) { next(err); }
  });

  app.post('/api/conversations/:id/typing', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const conversationId = z.string().uuid().parse(req.params.id);
      const user = req.auth!;
      await conversationService.requireActiveMember(conversationId, user.id);
      const limit = await bus.consumeRateLimit("typing:" + user.id + ":" + conversationId, 1, 2);
      if (limit.allowed) {
        const members = await conversationService.getActiveMemberIds(conversationId);
        await sseHub.emitToUsers(members.filter((id) => id !== user.id), "conversation.typing", { conversationId, name: user.displayName });
      }
      res.status(204).end();
    } catch (err) { next(err); }
  });

  app.get('/api/notifications', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const { rows } = await db.query(
        (db.dialect === 'sqlserver'
          ? `SELECT TOP (50) CONVERT(varchar(20), id) AS id, message, created_at AS createdAt, CAST(CASE WHEN read_at IS NULL THEN 0 ELSE 1 END AS bit) AS [read]
            FROM notifications WHERE user_id = $1 ORDER BY notifications.id DESC`
          : "SELECT id::text AS id, message, created_at AS \"createdAt\", read_at IS NOT NULL AS read " +
        "FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50"), [req.auth!.id],
      );
      res.json({ notifications: rows });
    } catch (err) { next(err); }
  });

  app.patch('/api/notifications/read', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const { throughId } = z.object({ throughId: z.string().regex(/^[1-9][0-9]{0,18}$/) }).parse(req.body);
      await db.query((db.dialect === 'sqlserver'
                       ? `UPDATE notifications SET read_at = SYSUTCDATETIME() WHERE user_id = $1 AND id <= CONVERT(decimal(38, 0), $2) AND read_at IS NULL`
                       : "UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND id <= $2::numeric AND read_at IS NULL"), [req.auth!.id, throughId]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  app.get('/api/conversations/:id/messages/:messageId/quote', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const messageId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(req.params.messageId);
      await conversationService.requireActiveMember(id, req.auth!.id);
      const { rows: [quote] } = await db.query(
        "SELECT u.display_name AS \"senderDisplayName\", m.body, m.kind " +
        "FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = $1 AND m.id = $2", [id, messageId],
      );
      if (!quote) throw new AppError(404, "MESSAGE_NOT_FOUND", "Không tìm thấy tin nhắn gốc.");
      res.json({ quote });
    } catch (err) { next(err); }
  });

  app.get('/api/conversations/:id/reactions', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const bound = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
      const { first, last } = z.object({ first: bound, last: bound }).parse(req.query);
      await conversationService.requireActiveMember(id, req.auth!.id);
      const { rows } = await db.query(
        (db.dialect === 'sqlserver'
          ? `SELECT r.message_id AS "messageId", r.emoji, COUNT(*) AS count, CAST(MAX(CASE WHEN r.user_id = $4 THEN 1 ELSE 0 END) AS bit) AS mine FROM messages m JOIN message_reactions r ON r.message_id = m.id WHERE m.conversation_id = $1 AND m.id BETWEEN $2 AND $3 GROUP BY r.message_id, r.emoji`
          : "SELECT r.message_id AS \"messageId\", r.emoji, COUNT(*)::int AS count, bool_or(r.user_id = $4) AS mine " +
        "FROM messages m JOIN message_reactions r ON r.message_id = m.id " +
        "WHERE m.conversation_id = $1 AND m.id BETWEEN $2 AND $3 GROUP BY r.message_id, r.emoji"),
        [id, first, last, req.auth!.id],
      );
      res.json({ reactions: rows.map((row) => ({ ...row, messageId: Number(row.messageId) })) });
    } catch (err) { next(err); }
  });

  app.put('/api/conversations/:id/messages/:messageId/reaction', sessionService.requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const messageId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(req.params.messageId);
      const { emoji, active } = z.object({ emoji: z.enum(["👍", "❤️", "😂", "😮", "😢", "🙏"]), active: z.boolean() }).parse(req.body);
      const userId = req.auth!.id;
      await conversationService.requireActiveMember(id, userId);
      const result = active
        ? await db.query((db.dialect === 'sqlserver'
                           ? `INSERT INTO message_reactions (message_id, user_id, emoji)
                             SELECT id, $3, $4 FROM messages WHERE id = $2 AND conversation_id = $1
                             AND NOT EXISTS (SELECT 1 FROM message_reactions WITH (UPDLOCK, HOLDLOCK)
                             WHERE message_id = $2 AND user_id = $3 AND emoji = $4)`
                           : "INSERT INTO message_reactions (message_id, user_id, emoji) SELECT id, $3, $4 FROM messages WHERE id = $2 AND conversation_id = $1 ON CONFLICT DO NOTHING"), [id, messageId, userId, emoji])
        : await db.query((db.dialect === 'sqlserver'
                           ? `DELETE r FROM message_reactions r JOIN messages m ON m.id = r.message_id
                             WHERE m.id = $2 AND m.conversation_id = $1 AND r.user_id = $3 AND r.emoji = $4`
                           : "DELETE FROM message_reactions r USING messages m WHERE r.message_id = m.id AND m.id = $2 AND m.conversation_id = $1 AND r.user_id = $3 AND r.emoji = $4"), [id, messageId, userId, emoji]);
      if (result.rowCount) await sseHub.emitToUsers(await conversationService.getActiveMemberIds(id), "message.reaction", { conversationId: id });
      res.status(204).end();
    } catch (err) { next(err); }
  });

  app.get('/api/events', sessionService.requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const unregister = sseHub.registerClient(
      res,
      req.auth!.id,
      req.auth!.sessionId,
      req.auth!.sessionExpiresAt,
    );
    res.once('close', unregister);
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({ error: err.code, message: err.message });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Dữ liệu gửi lên không hợp lệ.',
        issues: err.issues,
      });
      return;
    }
    if (_req.path === '/api/media/upload' && err instanceof Error && 'type' in err && err.type === 'entity.too.large') {
      res.status(413).json({ error: 'FILE_TOO_LARGE', message: 'Ảnh vượt quá giới hạn tối đa 5 MB.' });
      return;
    }
    if (err instanceof Error && 'type' in err && err.type === 'encoding.unsupported') {
      res.status(415).json({ error: 'UNSUPPORTED_ENCODING', message: 'Kiểu nén dữ liệu không được hỗ trợ.' });
      return;
    }
    logger.error('unhandled_http_error', { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại.' });
  });

  return {
    app,
    services: {
      sessionService,
      authInviteService,
      conversationService,
      mediaService,
      chatService,
      callService,
      sseHub,
    },
  };
}
