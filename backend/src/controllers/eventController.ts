import type { Response } from 'express';
import type { SseHub } from '../realtime/sseHub.js';
import type { AuthenticatedRequest } from '../auth/sessionService.js';

export function createEventController({
  sseHub,
}: {
  sseHub: SseHub;
}) {
  return {
    stream: (req: AuthenticatedRequest, res: Response) => {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
  
      const unregister = sseHub.registerClient(
        res,
        req.auth!.id,
        req.auth!.sessionId,
        req.auth!.sessionExpiresAt,
      );
      res.once('close', unregister);
    },
  };
}
