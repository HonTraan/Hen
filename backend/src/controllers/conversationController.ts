import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import type { ConversationService } from '../chat/conversationService.js';
import type { AuthenticatedRequest } from '../auth/sessionService.js';

export function createConversationController({
  conversationService,
}: {
  conversationService: ConversationService;
}) {
  return {
    listConversations: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const conversations = await conversationService.listConversations(req.auth!.id);
        res.json({ conversations });
      } catch (err) {
        next(err);
      }
    },

    createDirect: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { targetUserId } = z.object({ targetUserId: z.string().uuid() }).parse(req.body);
        const conversation = await conversationService.createOrGetDirect(req.auth!.id, targetUserId);
        res.status(201).json({ conversation });
      } catch (err) {
        next(err);
      }
    },

    createGroup: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { title, memberIds } = z
          .object({ title: z.string().min(1).max(100), memberIds: z.array(z.string().uuid()).default([]) })
          .parse(req.body);
        const conversation = await conversationService.createGroup(req.auth!.id, title, memberIds);
        res.status(201).json({ conversation });
      } catch (err) {
        next(err);
      }
    },

    addMembers: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { memberIds } = z.object({ memberIds: z.array(z.string().uuid()).min(1) }).parse(req.body);
        const added = await conversationService.addGroupMembers(
          req.auth!.id,
          String(req.params.id),
          memberIds,
        );
        res.json({ added });
      } catch (err) {
        next(err);
      }
    },

    removeMember: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await conversationService.removeGroupMember(
          req.auth!.id,
          String(req.params.id),
          String(req.params.userId),
        );
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },

    createGroupInvite: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = z.string().uuid().parse(req.params.id);
        res.status(201).json({ token: await conversationService.createGroupInvite(req.auth!.id, id) });
      } catch (err) { next(err); }
    },

    redeemGroupInvite: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const { token } = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) }).parse(req.body);
        res.json({ conversationId: await conversationService.redeemGroupInvite(req.auth!.id, token) });
      } catch (err) { next(err); }
    },
  };
}
