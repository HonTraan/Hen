import type { ChatMessage, IncomingCallEvent } from '../types';

export interface SseHandlers {
  onConnected: (isReconnect: boolean) => void;
  onReconnecting: () => void;
  onRead: (payload: { conversationId: string; userId: string; lastReadMessageId: number }) => void;
  onReaction: (payload: { conversationId: string }) => void;
  onTyping: (payload: { conversationId: string; name: string }) => void;
  onMessageNew: (payload: { conversationId: string; message: ChatMessage }) => void;
  onConversationUnread: (payload: { conversationId: string; unreadCount: number }) => void;
  onConversationUpdated: (payload: { conversationId: string }) => void;
  onMemberAdded: (payload: { title: string; actorName: string; source?: "direct" | "link"; members: Array<{ id: string; name: string }> }) => void;
  onFriendAdded: (payload: { actorName: string }) => void;
  onMemberRemoved: (payload: { conversationId: string }) => void;
  onCallIncoming: (payload: IncomingCallEvent) => void;
  onCallParticipant: (payload: { callId: string; userId: string; state: string; started?: boolean; callType?: "audio" | "video" }) => void;
  onCallEnded: (payload: { callId: string; status: string }) => void;
  onSessionRevoked: () => void;
}

export function connectSseStream(handlers: SseHandlers): () => void {
  let everConnected = false;
  const es = new EventSource('/api/events', { withCredentials: true });

  es.addEventListener('connected', () => {
    const isReconnect = everConnected;
    everConnected = true;
    handlers.onConnected(isReconnect);
  });

  es.onerror = () => {
    handlers.onReconnecting();
  };

  const listen = <T>(eventName: string, fn: (payload: T) => void) => {
    es.addEventListener(eventName, (ev) => {
      try {
        fn(JSON.parse((ev as MessageEvent).data) as T);
      } catch {
        // Ignore malformed event payloads
      }
    });
  };

  listen('conversation.read', handlers.onRead);
  listen('message.reaction', handlers.onReaction);
  listen('conversation.typing', handlers.onTyping);
  listen('message.new', handlers.onMessageNew);
  listen('conversation.unread', handlers.onConversationUnread);
  listen('conversation.updated', handlers.onConversationUpdated);
  listen('member.added', handlers.onMemberAdded);
  listen('friend.added', handlers.onFriendAdded);
  listen('member.removed', handlers.onMemberRemoved);
  listen('call.incoming', handlers.onCallIncoming);
  listen('call.participant', handlers.onCallParticipant);
  listen('call.ended', handlers.onCallEnded);
  es.addEventListener('session.revoked', () => {
    es.close();
    handlers.onSessionRevoked();
  });

  const handleOnline = () => {
    if (everConnected) handlers.onConnected(true);
  };
  window.addEventListener('online', handleOnline);

  return () => {
    window.removeEventListener('online', handleOnline);
    es.close();
  };
}
