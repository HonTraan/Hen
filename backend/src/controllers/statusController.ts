import type { Request, Response } from 'express';
import type { StatusService } from '../system/statusService.js';

export function createStatusController({
  statusService,
}: {
  statusService: StatusService;
}) {
  return {
    health: async (_req: Request, res: Response) => {
      const health = await statusService.health();
      res.status(health.status === 'ok' ? 200 : 503).json(health);
    },

    getMetrics: (_req: Request, res: Response) => {
      res.json(statusService.getMetrics());
    },
  };
}
