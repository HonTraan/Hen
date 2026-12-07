import type { DbAdapter } from '../db/types.js';
import type { FirebaseTokenVerifier } from './firebaseAuth.js';
import { SessionService, type AuthUser } from './sessionService.js';

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface UserProfileDto {
  id: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  email: string | null;
  authProvider: string;
}

export class AuthInviteService {
  constructor(
    private readonly db: DbAdapter,
    private readonly verifier: FirebaseTokenVerifier,
    private readonly sessionService: SessionService,
  ) {}

  async loginWithFirebase(params: {
    idToken: string;
    contactEmail?: string;
    userAgent?: string;
    ipAddress?: string | null;
  }): Promise<{
    user: UserProfileDto;
    isNewUser: boolean;
    rawToken: string;
    sessionId: string;
    expiresAt: Date;
  }> {
    let identity;
    try {
      identity = await this.verifier.verifyIdToken(params.idToken);
    } catch (err) {
      throw new AppError(
        401,
        'INVALID_FIREBASE_TOKEN',
        err instanceof Error ? err.message : 'Token đăng nhập không hợp lệ.',
      );
    }

    const usernameLogin = identity.provider === "password" && /^[a-z0-9_]{3,30}@accounts\.hen\.invalid$/.test(identity.email ?? "");
    const { user, isNewUser } = await this.db.withTransaction(async (tx) => {
      const existing = await tx.query<{
        id: string;
        username: string | null;
        display_name: string;
        avatar_url: string | null;
        email: string | null;
        auth_provider: string;
        is_active: boolean;
      }>(
        (tx.dialect === 'sqlserver'
          ? `SELECT TOP (1) id, username, display_name, avatar_url, email, auth_provider, is_active
            FROM users
            WHERE firebase_uid = $1`
          : `SELECT id, username, display_name, avatar_url, email, auth_provider, is_active
           FROM users
          WHERE firebase_uid = $1
          LIMIT 1`),
        [identity.firebaseUid],
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (!row.is_active) {
          throw new AppError(403, 'USER_DISABLED', 'Tài khoản đã bị vô hiệu hóa.');
        }
        return {
          isNewUser: false,
          user: {
            id: row.id,
            username: row.username,
            displayName: row.display_name,
            avatarUrl: row.avatar_url,
            email: row.email,
            authProvider: row.auth_provider,
          },
        };
      }

      const inserted = await tx.query<{
        id: string;
        username: string | null;
        display_name: string;
        avatar_url: string | null;
        email: string | null;
        auth_provider: string;
      }>(
        (tx.dialect === 'sqlserver'
          ? `INSERT INTO users (firebase_uid, auth_provider, display_name, avatar_url, email)
            OUTPUT inserted.id, inserted.username, inserted.display_name, inserted.avatar_url, inserted.email, inserted.auth_provider
            VALUES ($1, $2, $3, $4, $5)`
          : `INSERT INTO users (firebase_uid, auth_provider, display_name, avatar_url, email)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, username, display_name, avatar_url, email, auth_provider`),
        [
          identity.firebaseUid,
          identity.provider,
          identity.displayName,
          identity.avatarUrl,
          usernameLogin ? params.contactEmail ?? null : identity.email,
        ],
      );
      const newUser = inserted.rows[0];

      return {
        isNewUser: true,
        user: {
          id: newUser.id,
          username: newUser.username,
          displayName: newUser.display_name,
          avatarUrl: newUser.avatar_url,
          email: newUser.email,
          authProvider: newUser.auth_provider,
        },
      };
    });

    const session = await this.sessionService.createSession(user.id, {
      userAgent: params.userAgent,
      ipAddress: params.ipAddress,
    });

    return {
      user,
      isNewUser,
      rawToken: session.rawToken,
      sessionId: session.sessionId,
      expiresAt: session.expiresAt,
    };
  }

  async getProfile(id: string, viewerId: string) {
    const { rows: [row] } = await this.db.query<{ id: string; username: string | null; display_name: string; avatar_url: string | null; bio: string; email: string | null }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT id, username, display_name, avatar_url, bio, CASE WHEN id = $2 THEN email END AS email FROM users WHERE id = $1 AND is_active = 1`
        : "SELECT id, username, display_name, avatar_url, bio, CASE WHEN id = $2 THEN email END AS email " +
      "FROM users WHERE id = $1 AND is_active = TRUE"), [id, viewerId],
    );
    if (!row) throw new AppError(404, "USER_NOT_FOUND", "Không tìm thấy người dùng.");
    return { id: row.id, username: row.username, displayName: row.display_name,
      avatarUrl: row.avatar_url, bio: row.bio, ...(id === viewerId ? { email: row.email } : {}) };
  }

  async updateProfile(
    user: AuthUser,
    patch: { username?: string; displayName?: string; bio?: string; avatarUrl?: string | null },
  ): Promise<UserProfileDto & { bio: string }> {
    const cleanUsername = patch.username?.trim().toLowerCase();
    const cleanDisplayName = patch.displayName?.trim();

    if (cleanUsername !== undefined && !/^[a-z0-9_]{3,30}$/.test(cleanUsername)) {
      throw new AppError(
        400,
        'INVALID_USERNAME',
        'Tên người dùng phải dài 3–30 ký tự, chỉ gồm chữ thường, số và dấu gạch dưới (_).',
      );
    }

    if (cleanDisplayName !== undefined && (cleanDisplayName.length < 1 || cleanDisplayName.length > 80)) {
      throw new AppError(400, 'INVALID_DISPLAY_NAME', 'Tên hiển thị phải từ 1 đến 80 ký tự.');
    }

    try {
      const res = await this.db.query<{
        id: string;
        username: string | null;
        display_name: string;
        avatar_url: string | null;
        email: string | null;
        bio: string;
        auth_provider: string;
      }>(
        (this.db.dialect === 'sqlserver'
          ? `DECLARE @changed TABLE (
              id uniqueidentifier, username nvarchar(30), display_name nvarchar(160),
              avatar_url nvarchar(max), email nvarchar(max), auth_provider varchar(16), bio nvarchar(400)
            );
            UPDATE users
            SET username     = COALESCE($2, username),
            display_name = COALESCE($3, display_name),
            bio = COALESCE($4, bio),
            avatar_url = CASE WHEN $5 = 1 THEN $6 ELSE avatar_url END
            OUTPUT inserted.id, inserted.username, inserted.display_name, inserted.avatar_url, inserted.email, inserted.auth_provider, inserted.bio INTO @changed
            WHERE id = $1;
            SELECT id, username, display_name, avatar_url, email, auth_provider, bio FROM @changed`
          : `UPDATE users
            SET username     = COALESCE($2, username),
                display_name = COALESCE($3, display_name),
                bio = COALESCE($4, bio),
                avatar_url = CASE WHEN $5::boolean THEN $6::text ELSE avatar_url END
          WHERE id = $1
          RETURNING id, username, display_name, avatar_url, email, auth_provider, bio`),
        [user.id, cleanUsername ?? null, cleanDisplayName ?? null, patch.bio ?? null, patch.avatarUrl !== undefined, patch.avatarUrl ?? null],
      );
      const row = res.rows[0];
      return {
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        avatarUrl: row.avatar_url,
        email: row.email,
        bio: row.bio,
        authProvider: row.auth_provider,
      };
    } catch (err: unknown) {
      const databaseError = err as { code?: string; number?: number } | null;
      if (databaseError?.code === '23505' || databaseError?.number === 2601 || databaseError?.number === 2627) {
        throw new AppError(409, 'USERNAME_TAKEN', 'Tên người dùng này đã có người sử dụng.');
      }
      throw err;
    }
  }

  async searchUsers(currentUserId: string, query: string): Promise<UserProfileDto[]> {
    const q = query.trim().replace(/^@/, '').toLowerCase();
    if (!q) return [];

    const res = await this.db.query<{
      id: string;
      username: string | null;
      display_name: string;
      avatar_url: string | null;
      auth_provider: string;
    }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (20) id, username, display_name, avatar_url, auth_provider
          FROM users
          WHERE is_active = 1
          AND id <> $1
          AND (
          (username IS NOT NULL AND lower(username) LIKE $2)
          OR lower(display_name) LIKE $2
          )
          ORDER BY
          CASE WHEN username IS NOT NULL AND lower(username) = $3 THEN 0 ELSE 1 END,
          CASE WHEN username IS NULL THEN 1 ELSE 0 END, username,
          display_name`
        : `SELECT id, username, display_name, avatar_url, auth_provider
         FROM users
        WHERE is_active = TRUE
          AND id <> $1
          AND (
            (username IS NOT NULL AND lower(username) LIKE $2)
            OR lower(display_name) LIKE $2
          )
        ORDER BY
          CASE WHEN username IS NOT NULL AND lower(username) = $3 THEN 0 ELSE 1 END,
          username NULLS LAST,
          display_name
        LIMIT 20`),
      [currentUserId, `%${q}%`, q],
    );

    return res.rows.map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      avatarUrl: r.avatar_url,
      email: null,
      authProvider: r.auth_provider,
    }));
  }

  async createInviteCode(
    createdByUserId: string,
    options: { code?: string; note?: string; expiresInDays?: number },
  ): Promise<{ id: string; code: string; expiresAt: string; note: string | null }> {
    const code =
      options.code?.trim().toUpperCase() ||
      `HEN-${Math.random().toString(36).slice(2, 6).toUpperCase()}-${Math.random()
        .toString(36)
        .slice(2, 6)
        .toUpperCase()}`;
    const days = options.expiresInDays ?? 14;
    const expiresAt = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();

    const res = await this.db.query<{ id: string; code: string; expires_at: string; note: string | null }>(
      (this.db.dialect === 'sqlserver'
        ? `INSERT INTO invite_codes (code, note, created_by, expires_at)
          OUTPUT inserted.id, inserted.code, inserted.expires_at, inserted.note
          VALUES ($1, $2, $3, $4)`
        : `INSERT INTO invite_codes (code, note, created_by, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, code, expires_at, note`),
      [code, options.note ?? null, createdByUserId, expiresAt],
    );

    return {
      id: res.rows[0].id,
      code: res.rows[0].code,
      expiresAt: new Date(res.rows[0].expires_at).toISOString(),
      note: res.rows[0].note,
    };
  }

  async listMyInvites(userId: string) {
    const res = await this.db.query<{
      id: string;
      code: string;
      note: string | null;
      used_by: string | null;
      used_at: string | null;
      expires_at: string;
      created_at: string;
    }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (50) id, code, note, used_by, used_at, expires_at, created_at
          FROM invite_codes
          WHERE created_by = $1
          ORDER BY created_at DESC`
        : `SELECT id, code, note, used_by, used_at, expires_at, created_at
         FROM invite_codes
        WHERE created_by = $1
        ORDER BY created_at DESC
        LIMIT 50`),
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      code: r.code,
      note: r.note,
      used: Boolean(r.used_by),
      usedAt: r.used_at ? new Date(r.used_at).toISOString() : null,
      expiresAt: new Date(r.expires_at).toISOString(),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
}
