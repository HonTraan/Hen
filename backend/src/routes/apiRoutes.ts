import express from 'express';
import type { createFirebaseJwtMiddleware } from '../middlewares/firebaseJwt.js';
import type { SessionService } from '../auth/sessionService.js';
import { MAX_IMAGE_BYTES } from '../chat/mediaService.js';
import type { createStatusController } from '../controllers/statusController.js';
import type { createAuthController } from '../controllers/authController.js';
import type { createConversationController } from '../controllers/conversationController.js';
import type { createMediaController } from '../controllers/mediaController.js';
import type { createCallController } from '../controllers/callController.js';
import type { createChatController } from '../controllers/chatController.js';
import type { createNotificationController } from '../controllers/notificationController.js';
import type { createEventController } from '../controllers/eventController.js';

const readUploadBody = express.raw({
  type: 'multipart/form-data',
  limit: MAX_IMAGE_BYTES + 4096,
  inflate: false,
});

export function createApiRouter({
  sessionService,
  verifyFirebaseJwt,
  status,
  auth,
  conversation,
  media,
  call,
  chat,
  notification,
  event,
}: {
  sessionService: SessionService;
  verifyFirebaseJwt: ReturnType<typeof createFirebaseJwtMiddleware>;
  status: ReturnType<typeof createStatusController>;
  auth: ReturnType<typeof createAuthController>;
  conversation: ReturnType<typeof createConversationController>;
  media: ReturnType<typeof createMediaController>;
  call: ReturnType<typeof createCallController>;
  chat: ReturnType<typeof createChatController>;
  notification: ReturnType<typeof createNotificationController>;
  event: ReturnType<typeof createEventController>;
}) {
  const router = express.Router();

  router.get('/api/health', status.health);
  router.get('/api/metrics', status.getMetrics);
  router.post('/api/session', verifyFirebaseJwt, auth.login);
  router.get('/api/session', sessionService.requireAuth, auth.getSession);
  router.delete('/api/session', sessionService.requireAuth, auth.logout);
  router.patch('/api/users/me', sessionService.requireAuth, auth.updateProfile);
  router.get('/api/users/search', sessionService.requireAuth, auth.searchUsers);
  router.get('/api/users/:id/profile', sessionService.requireAuth, auth.getProfile);
  router.post('/api/invites', sessionService.requireAuth, auth.createInvite);
  router.post('/api/invites/redeem', sessionService.requireAuth, auth.redeemInvite);
  router.get('/api/invites', sessionService.requireAuth, auth.listInvites);
  router.get('/api/conversations', sessionService.requireAuth, conversation.listConversations);
  router.post('/api/conversations/direct', sessionService.requireAuth, conversation.createDirect);
  router.post('/api/conversations/group', sessionService.requireAuth, conversation.createGroup);
  router.post('/api/conversations/:id/members', sessionService.requireAuth, conversation.addMembers);
  router.delete('/api/conversations/:id/members/:userId', sessionService.requireAuth, conversation.removeMember);
  router.post('/api/media/upload', sessionService.requireAuth, media.limitUpload, readUploadBody, media.upload);
  router.get('/api/media/:mediaId/url', sessionService.requireAuth, media.getSignedUrl);
  router.get('/api/media/file/:mediaId', media.getFile);
  router.post('/api/calls/start', sessionService.requireAuth, call.start);
  router.post('/api/calls/:callId/join', sessionService.requireAuth, call.join);
  router.post('/api/calls/:callId/decline', sessionService.requireAuth, call.decline);
  router.post('/api/calls/:callId/leave', sessionService.requireAuth, call.leave);
  router.post('/api/conversations/:id/group-invites', sessionService.requireAuth, conversation.createGroupInvite);
  router.post('/api/group-invites/redeem', sessionService.requireAuth, conversation.redeemGroupInvite);
  router.get('/api/conversations/:id/search', sessionService.requireAuth, chat.search);
  router.get('/api/conversations/:id/call-history', sessionService.requireAuth, call.listHistory);
  router.post('/api/conversations/:id/typing', sessionService.requireAuth, chat.notifyTyping);
  router.get('/api/notifications', sessionService.requireAuth, notification.list);
  router.patch('/api/notifications/read', sessionService.requireAuth, notification.markRead);
  router.get('/api/conversations/:id/messages/:messageId/quote', sessionService.requireAuth, chat.getQuote);
  router.get('/api/conversations/:id/reactions', sessionService.requireAuth, chat.listReactions);
  router.put('/api/conversations/:id/messages/:messageId/reaction', sessionService.requireAuth, chat.setReaction);
  router.get('/api/events', sessionService.requireAuth, event.stream);

  return router;
}
