import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import type { AppMetrics } from '../config/logger.js';
import type { DbAdapter } from '../db/types.js';

export const SESSION_COOKIE_NAME = 'hen_session';

export interface AuthUser {
  id: string;
  firebaseUid: string;
  authProvider: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  email: string | null;
  sessionId: string;
  sessionExpiresAt: Date;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthUser;
}

export function hashSessionToken(rawToken: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawToken).digest('hex');
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = val;
  }
  return result;
}

export class SessionService {
  constructor(
    private readonly db: DbAdapter,
    private readonly config: AppConfig,
    private readonly metrics: AppMetrics,
  ) {}

  async createSession(
    userId: string,
    meta: { userAgent?: string; ipAddress?: string | null },
  ): Promise<{ rawToken: string; sessionId: string; expiresAt: Date }> {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken, this.config.sessionSecret);
    const expiresAt = new Date(Date.now() + this.config.sessionTtlHours * 3600 * 1000);

    const res = await this.db.query<{ id: string }>(
      (this.db.dialect === 'sqlserver'
        ? `INSERT INTO user_sessions (user_id, token_hash, user_agent, ip_address, expires_at)
          OUTPUT inserted.id
          VALUES ($1, $2, $3, $4, $5)`
        : `INSERT INTO user_sessions (user_id, token_hash, user_agent, ip_address, expires_at)
       VALUES ($1, $2, $3, $4::inet, $5)
       RETURNING id`),
      [userId, tokenHash, meta.userAgent ?? null, meta.ipAddress ?? null, expiresAt.toISOString()],
    );
    return { rawToken, sessionId: res.rows[0].id, expiresAt };
  }

  async verifyRawToken(rawToken: string | undefined): Promise<AuthUser | null> {
    if (!rawToken) return null;
    const tokenHash = hashSessionToken(rawToken, this.config.sessionSecret);
    const res = await this.db.query<{
      session_id: string;
      expires_at: string | Date;
      user_id: string;
      firebase_uid: string;
      auth_provider: string;
      username: string | null;
      display_name: string;
      avatar_url: string | null;
      email: string | null;
    }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1)
          s.id AS session_id,
          s.expires_at,
          u.id AS user_id,
          u.firebase_uid,
          u.auth_provider,
          u.username,
          u.display_name,
          u.avatar_url,
          u.email
          FROM user_sessions s
          JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1
          AND s.revoked_at IS NULL
          AND s.expires_at > SYSUTCDATETIME()
          AND u.is_active = 1`
        : `SELECT
         s.id AS session_id,
         s.expires_at,
         u.id AS user_id,
         u.firebase_uid,
         u.auth_provider,
         u.username,
         u.display_name,
         u.avatar_url,
         u.email
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > NOW()
         AND u.is_active = TRUE
       LIMIT 1`),
      [tokenHash],
    );

    const row = res.rows[0];
    if (!row) return null;

    await this.db.query(
      (this.db.dialect === 'sqlserver'
        ? `UPDATE user_sessions
          SET last_seen_at = SYSUTCDATETIME()
          WHERE id = $1 AND last_seen_at < DATEADD(minute, -1, SYSUTCDATETIME())`
        : `UPDATE user_sessions
          SET last_seen_at = NOW()
        WHERE id = $1 AND last_seen_at < NOW() - INTERVAL '1 minute'`),
      [row.session_id],
    );

    return {
      id: row.user_id,
      firebaseUid: row.firebase_uid,
      authProvider: row.auth_provider,
      username: row.username,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      email: row.email,
      sessionId: row.session_id,
      sessionExpiresAt: new Date(row.expires_at),
    };
  }

  async revokeSessionById(sessionId: string): Promise<void> {
    await this.db.query(
      (this.db.dialect === 'sqlserver'
        ? `UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, SYSUTCDATETIME()) WHERE id = $1`
        : 'UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1'),
      [sessionId],
    );
  }

  setSessionCookie(res: Response, rawToken: string, expiresAt: Date): void {
    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      secure: this.config.cookieSecure,
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });
  }

  clearSessionCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: this.config.cookieSecure,
      sameSite: 'lax',
      path: '/',
    });
  }

  requireTrustedOrigin = (req: Request, res: Response, next: NextFunction): void => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }

    const origin = req.get('origin');
    const referer = req.get('referer');
    if (!origin && !referer) {
      next();
      return;
    }

    if (origin && this.config.allowedOrigins.has(origin)) {
      next();
      return;
    }

    if (!origin && referer) {
      try {
        if (this.config.allowedOrigins.has(new URL(referer).origin)) {
          next();
          return;
        }
      } catch {
        // Invalid referer
      }
    }

    this.metrics.inc('auth_errors');
    res.status(403).json({
      error: 'ORIGIN_NOT_ALLOWED',
      message: 'Yêu cầu bị từ chối vì Origin không hợp lệ.',
    });
  };

  requireAuth = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const user = await this.verifyRawToken(cookieToken);
      if (!user) {
        this.metrics.inc('auth_errors');
        res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
        });
        return;
      }
      req.auth = user;
      next();
    } catch (err) {
      this.metrics.inc('auth_errors');
      next(err);
    }
  };
}
