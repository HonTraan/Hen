import type { NextFunction, Request, Response } from 'express';
import type { FirebaseLoginResponse } from '../middlewares/firebaseJwt.js';
import { z } from 'zod';
import type { AuthenticatedRequest, SessionService } from '../auth/sessionService.js';
import type { AuthInviteService } from '../auth/authInviteService.js';
import type { ConversationService } from '../chat/conversationService.js';
import type { SseHub } from '../realtime/sseHub.js';
import { logger, type AppMetrics } from '../config/logger.js';

export function createAuthController({
  sessionService,
  authInviteService,
  conversationService,
  sseHub,
  metrics,
}: {
  sessionService: SessionService;
  authInviteService: AuthInviteService;
  conversationService: ConversationService;
  sseHub: SseHub;
  metrics: AppMetrics;
}) {
  return {
    login: async (req: Request, res: FirebaseLoginResponse, next: NextFunction) => {
      try {
        const result = await authInviteService.loginWithVerifiedIdentity({
          ...res.locals.firebaseLogin,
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
    },

    getSession: (req: AuthenticatedRequest, res: Response) => {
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
    },

    logout: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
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

    updateProfile: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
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

    searchUsers: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const q = String(req.query.q ?? '');
        const users = await authInviteService.searchUsers(req.auth!.id, q);
        res.json({ users });
      } catch (err) {
        next(err);
      }
    },

    getProfile: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const viewerId = req.auth!.id;
        const id = req.params.id === "me" ? viewerId : z.string().uuid().parse(req.params.id);
        res.json({ profile: await authInviteService.getProfile(id, viewerId) });
      } catch (err) { next(err); }
    },

    createInvite: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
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

    redeemInvite: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { code } = z.object({ code: z.string().trim().min(6).max(64) }).parse(req.body);
        const conversation = await conversationService.createOrGetDirect(req.auth!.id, { inviteCode: code.toUpperCase() });
        res.json({ conversation });
      } catch (err) {
        next(err);
      }
    },

    listInvites: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const invites = await authInviteService.listMyInvites(req.auth!.id);
        res.json({ invites });
      } catch (err) {
        next(err);
      }
    },
  };
}
