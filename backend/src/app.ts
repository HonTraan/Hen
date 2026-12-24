import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { AuthInviteService } from './auth/authInviteService.js';
import type { FirebaseTokenVerifier } from './auth/firebaseAuth.js';
import { SessionService } from './auth/sessionService.js';
import { CallService, type LiveKitGateway } from './calls/callService.js';
import { ChatService } from './chat/chatService.js';
import { ConversationService } from './chat/conversationService.js';
import { MediaService } from './chat/mediaService.js';
import type { AppConfig } from './config/env.js';
import { logger, type AppMetrics } from './config/logger.js';
import type { DbAdapter } from './db/types.js';
import { AppError } from './errors/appError.js';
import { createGrpcWebExpressMiddleware } from './grpc/chatGrpc.js';
import { SseHub } from './realtime/sseHub.js';
import type { EventAndRateBus } from './redis/bus.js';

import { createStatusController } from './controllers/statusController.js';
import { createAuthController } from './controllers/authController.js';
import { createConversationController } from './controllers/conversationController.js';
import { createMediaController } from './controllers/mediaController.js';
import { createCallController } from './controllers/callController.js';
import { createChatController } from './controllers/chatController.js';
import { createNotificationController } from './controllers/notificationController.js';
import { createEventController } from './controllers/eventController.js';
import { createFirebaseJwtMiddleware } from './middlewares/firebaseJwt.js';
import { NotificationService } from './notifications/notificationService.js';
import { createApiRouter } from './routes/apiRoutes.js';
import { StatusService } from './system/statusService.js';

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
  const authInviteService = new AuthInviteService(db, sessionService);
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

  const notificationService = new NotificationService(db);
  const statusService = new StatusService(db, bus, sseHub, metrics);
  app.use(createApiRouter({
    verifyFirebaseJwt: createFirebaseJwtMiddleware(verifier, metrics),
    sessionService,
    status: createStatusController({ statusService }),
    auth: createAuthController({ sessionService, authInviteService, conversationService, sseHub, metrics }),
    conversation: createConversationController({ conversationService }),
    media: createMediaController({ config, bus, metrics, mediaService }),
    call: createCallController({ callService }),
    chat: createChatController({ chatService }),
    notification: createNotificationController({ notificationService }),
    event: createEventController({ sseHub }),
  }));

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
