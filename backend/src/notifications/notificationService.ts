import type { DbAdapter } from '../db/types.js';

export class NotificationService {
  constructor(private readonly db: DbAdapter) {}

  async list(userId: string) {
    const { rows } = await this.db.query(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (50) CONVERT(varchar(20), id) AS id, message, created_at AS createdAt, CAST(CASE WHEN read_at IS NULL THEN 0 ELSE 1 END AS bit) AS [read]
          FROM notifications WHERE user_id = $1 ORDER BY notifications.id DESC`
        : "SELECT id::text AS id, message, created_at AS \"createdAt\", read_at IS NOT NULL AS read " +
      "FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 50"), [userId],
    );
    return rows;
  }

  async markRead(userId: string, throughId: string) {
    await this.db.query((this.db.dialect === 'sqlserver'
                     ? `UPDATE notifications SET read_at = SYSUTCDATETIME() WHERE user_id = $1 AND id <= CONVERT(decimal(38, 0), $2) AND read_at IS NULL`
                     : "UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND id <= $2::numeric AND read_at IS NULL"), [userId, throughId]);
  }
}
