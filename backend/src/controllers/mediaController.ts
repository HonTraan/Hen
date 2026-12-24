import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { AppMetrics } from '../config/logger.js';
import type { EventAndRateBus } from '../redis/bus.js';
import type { MediaService } from '../chat/mediaService.js';
import type { AuthenticatedRequest } from '../auth/sessionService.js';
import { AppError } from '../auth/authInviteService.js';

export function createMediaController({
  config,
  bus,
  metrics,
  mediaService,
}: {
  config: AppConfig;
  bus: EventAndRateBus;
  metrics: AppMetrics;
  mediaService: MediaService;
}) {
  const activeMediaUploads = new Set<string>();

  return {
    limitUpload: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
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

    upload: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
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

    getSignedUrl: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const signed = await mediaService.issueSignedUrl(req.auth!.id, String(req.params.mediaId));
        res.json(signed);
      } catch (err) {
        next(err);
      }
    },

    getFile: async (req: Request, res: Response, next: NextFunction) => {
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
    },
  };
}
