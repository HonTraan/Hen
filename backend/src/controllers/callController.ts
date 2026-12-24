import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import type { CallService } from '../calls/callService.js';
import type { AuthenticatedRequest } from '../auth/sessionService.js';

export function createCallController({
  callService,
}: {
  callService: CallService;
}) {
  return {
    start: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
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

    join: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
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

    decline: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await callService.declineCall(req.auth!.id, String(req.params.callId));
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },

    leave: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await callService.leaveCall(req.auth!.id, String(req.params.callId));
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },

    listHistory: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = z.string().uuid().parse(req.params.id);
        res.json({ calls: await callService.listHistory(req.auth!.id, id) });
      } catch (err) { next(err); }
    },
  };
}
