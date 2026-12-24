import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import type { ChatService } from '../chat/chatService.js';
import type { AuthenticatedRequest } from '../auth/sessionService.js';

export function createChatController({
  chatService,
}: {
  chatService: ChatService;
}) {
  return {
    search: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = z.string().uuid().parse(req.params.id);
        const term = z.string().trim().min(1).max(100).parse(req.query.q);
        res.json({ messages: await chatService.searchMessages(req.auth!.id, id, term) });
      } catch (err) { next(err); }
    },

    notifyTyping: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const conversationId = z.string().uuid().parse(req.params.id);
        const user = req.auth!;
        await chatService.notifyTyping(user, conversationId);
        res.status(204).end();
      } catch (err) { next(err); }
    },

    getQuote: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = z.string().uuid().parse(req.params.id);
        const messageId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(req.params.messageId);
        res.json({ quote: await chatService.getQuote(req.auth!.id, id, messageId) });
      } catch (err) { next(err); }
    },

    listReactions: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = z.string().uuid().parse(req.params.id);
        const bound = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
        const { first, last } = z.object({ first: bound, last: bound }).parse(req.query);
        res.json({ reactions: await chatService.listReactions(req.auth!.id, id, first, last) });
      } catch (err) { next(err); }
    },

    setReaction: async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = z.string().uuid().parse(req.params.id);
        const messageId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(req.params.messageId);
        const { emoji, active } = z.object({ emoji: z.enum(["👍", "❤️", "😂", "😮", "😢", "🙏"]), active: z.boolean() }).parse(req.body);
        const userId = req.auth!.id;
        await chatService.setReaction(userId, id, messageId, emoji, active);
        res.status(204).end();
      } catch (err) { next(err); }
    },
  };
}
