import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../auth/authInviteService.js';
import type { FirebaseTokenVerifier, VerifiedFirebaseIdentity } from '../auth/firebaseAuth.js';
import { logger, type AppMetrics } from '../config/logger.js';

const loginBody = z.object({
  idToken: z.string().min(4),
  contactEmail: z.string().trim().email().max(254).optional(),
});

export type FirebaseLoginResponse = Response<unknown, {
  firebaseLogin: { identity: VerifiedFirebaseIdentity; contactEmail?: string };
}>;

export function createFirebaseJwtMiddleware(verifier: FirebaseTokenVerifier, metrics: AppMetrics) {
  return async (req: Request, res: FirebaseLoginResponse, next: NextFunction) => {
    try {
      const { idToken, contactEmail } = loginBody.parse(req.body);
      const identity = await verifier.verifyIdToken(idToken).catch((err: unknown) => {
        throw new AppError(
          401,
          'INVALID_FIREBASE_TOKEN',
          err instanceof Error ? err.message : 'Token ??ng nh?p kh?ng h?p l?.',
        );
      });
      res.locals.firebaseLogin = { identity, contactEmail };
    } catch (err) {
      metrics.inc('auth_errors');
      logger.warn('auth_session_failed', { error: err instanceof Error ? err.message : String(err) });
      next(err);
      return;
    }
    next();
  };
}
