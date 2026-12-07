import { expect, it, vi } from 'vitest';
import { ChatService } from '../src/chat/chatService.js';
import type { ConversationService } from '../src/chat/conversationService.js';
import { AppMetrics, logger } from '../src/config/logger.js';
import type { DbAdapter } from '../src/db/types.js';
import type { SseHub } from '../src/realtime/sseHub.js';
import { InMemoryEventAndRateBus } from '../src/redis/bus.js';

it('acknowledges a committed message when realtime publication fails', async () => {
  const conversationId = '00000000-0000-4000-8000-000000000001';
  const userId = '00000000-0000-4000-8000-000000000002';
  const clientMessageId = '00000000-0000-4000-8000-000000000003';
  const withTransaction = vi.fn().mockResolvedValue({
    row: {
      id: 1,
      conversation_id: conversationId,
      sender_id: userId,
      sender_username: null,
      sender_display_name: 'An',
      sender_avatar_url: null,
      client_message_id: clientMessageId,
      kind: 'text',
      body: 'Chào bạn',
      media_id: null,
      created_at: new Date('2026-01-01'),
    },
    deduplicated: false,
  });
  const emitToUsers = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  const chat = new ChatService(
    { withTransaction } as unknown as DbAdapter,
    new InMemoryEventAndRateBus(),
    {
      requireActiveMember: vi.fn().mockResolvedValue(undefined),
      getActiveMemberIds: vi.fn().mockResolvedValue([userId]),
    } as unknown as ConversationService,
    { emitToUsers } as unknown as SseHub,
    new AppMetrics(),
  );

  try {
    await expect(chat.sendMessage({ userId, conversationId, clientMessageId, kind: 'text', body: 'Chào bạn' }))
      .resolves.toMatchObject({ message: { id: 1, clientMessageId }, deduplicated: false });
    expect(emitToUsers).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledOnce();
  } finally {
    warning.mockRestore();
  }
});
