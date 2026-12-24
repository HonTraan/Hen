import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import type { NotificationService } from '../notifications/notificationService.js';
import type { AuthenticatedRequest } from '../auth/sessionService.js';

export function createNotificationController({
  notificationService,
}: {
  notificationService: NotificationService;
}) {
  return {
    list: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        res.json({ notifications: await notificationService.list(req.auth!.id) });
      } catch (err) { next(err); }
    },

    markRead: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { throughId } = z.object({ throughId: z.string().regex(/^[1-9][0-9]{0,18}$/) }).parse(req.body);
        await notificationService.markRead(req.auth!.id, throughId);
        res.status(204).end();
      } catch (err) { next(err); }
    },
  };
}
