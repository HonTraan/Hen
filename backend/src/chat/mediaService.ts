import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../auth/authInviteService.js';
import type { AppConfig } from '../config/env.js';
import { logger } from '../config/logger.js';
import type { DbAdapter } from '../db/types.js';
import type { ConversationService } from './conversationService.js';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_USER_MEDIA_BYTES = 250 * 1024 * 1024;
const MIN_FREE_DISK_BYTES = 512 * 1024 * 1024;
export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export function detectImageMime(buffer: Buffer): AllowedImageMime | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function extFromMime(mime: AllowedImageMime): string {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/png') return 'png';
  return 'webp';
}

export class MediaService {
  constructor(
    private readonly db: DbAdapter,
    private readonly config: AppConfig,
    private readonly conversationService: ConversationService,
  ) {}

  async uploadImage(params: {
    userId: string;
    conversationId: string;
    buffer: Buffer;
  }): Promise<{ id: string; mimeType: AllowedImageMime; byteSize: number }> {
    await this.conversationService.requireActiveMember(params.conversationId, params.userId);

    if (params.buffer.length === 0) throw new AppError(400, 'EMPTY_FILE', 'Tệp ảnh rỗng.');
    if (params.buffer.length > MAX_IMAGE_BYTES) {
      throw new AppError(413, 'FILE_TOO_LARGE', 'Ảnh vượt quá giới hạn tối đa 5 MB.');
    }

    const detectedMime = detectImageMime(params.buffer);
    if (!detectedMime) {
      throw new AppError(415, 'UNSUPPORTED_IMAGE', 'Chỉ hỗ trợ ảnh định dạng JPEG, PNG hoặc WebP.');
    }

    const sha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');
    const storageKey = `${params.conversationId}/${crypto.randomUUID()}.${extFromMime(detectedMime)}`;
    const fullPath = path.join(this.config.mediaStorageDir, storageKey);

    const res = await this.db.withTransaction(async (tx) => {
      await tx.query((tx.dialect === 'sqlserver'
                       ? `SELECT id FROM users WITH (UPDLOCK, HOLDLOCK) WHERE id = $1`
                       : 'SELECT id FROM users WHERE id = $1 FOR UPDATE'), [params.userId]);
      const usage = await tx.query<{ bytes: string }>(
        'SELECT COALESCE(SUM(byte_size), 0) AS bytes FROM media_objects WHERE uploader_id = $1',
        [params.userId],
      );
      if (Number(usage.rows[0].bytes) + params.buffer.length > MAX_USER_MEDIA_BYTES) {
        throw new AppError(413, 'MEDIA_QUOTA_EXCEEDED', 'Bạn đã dùng hết dung lượng lưu ảnh.');
      }

      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      const disk = await fs.statfs(path.dirname(fullPath));
      if (disk.bavail * disk.bsize < MIN_FREE_DISK_BYTES + params.buffer.length) {
        throw new AppError(503, 'MEDIA_STORAGE_FULL', 'Kho ảnh tạm thời không còn đủ dung lượng.');
      }

      try {
        await fs.writeFile(fullPath, params.buffer);
        return await tx.query<{ id: string; mime_type: AllowedImageMime; byte_size: number }>(
          (tx.dialect === 'sqlserver'
            ? `INSERT INTO media_objects (conversation_id, uploader_id, storage_key, mime_type, byte_size, sha256)
              OUTPUT inserted.id, inserted.mime_type, inserted.byte_size
              VALUES ($1, $2, $3, $4, $5, $6)`
            : `INSERT INTO media_objects (conversation_id, uploader_id, storage_key, mime_type, byte_size, sha256)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, mime_type, byte_size`),
          [params.conversationId, params.userId, storageKey, detectedMime, params.buffer.length, sha256],
        );
      } catch (error) {
        await fs.rm(fullPath, { force: true }).catch((cleanupError) => {
          logger.error('media_cleanup_failed', { storageKey, error: String(cleanupError) });
        });
        throw error;
      }
    });

    return {
      id: res.rows[0].id,
      mimeType: res.rows[0].mime_type,
      byteSize: Number(res.rows[0].byte_size),
    };
  }

  async issueSignedUrl(
    userId: string,
    mediaId: string,
  ): Promise<{ url: string; expiresAt: string; mimeType: string }> {
    const res = await this.db.query<{
      id: string;
      conversation_id: string;
      mime_type: string;
    }>((this.db.dialect === 'sqlserver'
         ? `SELECT TOP (1) id, conversation_id, mime_type FROM media_objects WHERE id = $1`
         : 'SELECT id, conversation_id, mime_type FROM media_objects WHERE id = $1 LIMIT 1'), [mediaId]);

    const row = res.rows[0];
    if (!row) throw new AppError(404, 'MEDIA_NOT_FOUND', 'Không tìm thấy tệp ảnh.');

    await this.conversationService.requireActiveMember(row.conversation_id, userId);

    const exp = Math.floor(Date.now() / 1000) + this.config.mediaUrlTtlSeconds;
    const sig = this.signMediaParams(row.id, exp);
    return {
      url: `/api/media/file/${row.id}?exp=${exp}&sig=${sig}`,
      expiresAt: new Date(exp * 1000).toISOString(),
      mimeType: row.mime_type,
    };
  }

  async readSignedMedia(
    mediaId: string,
    expRaw: string | undefined,
    sig: string | undefined,
  ): Promise<{ buffer: Buffer; mimeType: string }> {
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || !sig) {
      throw new AppError(403, 'INVALID_MEDIA_SIGNATURE', 'Liên kết ảnh không hợp lệ.');
    }
    if (Math.floor(Date.now() / 1000) > exp) {
      throw new AppError(403, 'MEDIA_URL_EXPIRED', 'Liên kết ảnh đã hết hạn.');
    }

    const expectedSig = this.signMediaParams(mediaId, exp);
    const actualBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      throw new AppError(403, 'INVALID_MEDIA_SIGNATURE', 'Chữ ký ảnh không hợp lệ.');
    }

    const res = await this.db.query<{ storage_key: string; mime_type: string }>(
      (this.db.dialect === 'sqlserver'
        ? `SELECT TOP (1) storage_key, mime_type FROM media_objects WHERE id = $1`
        : 'SELECT storage_key, mime_type FROM media_objects WHERE id = $1 LIMIT 1'),
      [mediaId],
    );
    const row = res.rows[0];
    if (!row) throw new AppError(404, 'MEDIA_NOT_FOUND', 'Không tìm thấy tệp ảnh.');

    const fullPath = path.join(this.config.mediaStorageDir, row.storage_key);
    const buffer = await fs.readFile(fullPath);
    return { buffer, mimeType: row.mime_type };
  }

  private signMediaParams(mediaId: string, exp: number): string {
    return crypto
      .createHmac('sha256', this.config.mediaSigningSecret)
      .update(`${mediaId}:${exp}`)
      .digest('base64url');
  }
}
