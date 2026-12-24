export interface UserProfile {
  id: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  email: string | null;
  authProvider: string;
}

export interface MemberSummary {
  id: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  role: 'owner' | 'member';
  lastReadMessageId?: number;
}

export interface ActiveCallSummary {
  id: string;
  callType: 'audio' | 'video';
  status: string;
  initiatedBy: string;
  joinedCount: number;
  maxParticipants: number;
}

export interface Conversation {
  id: string;
  kind: 'direct' | 'group';
  title: string | null;
  ownerId: string | null;
  lastMessageId: number;
  lastMessageAt: string | null;
  unreadCount: number;
  lastReadMessageId: number;
  lastMessage: {
    id: number;
    kind: string;
    body: string;
    senderId: string;
    senderDisplayName: string;
    createdAt: string;
  } | null;
  members: MemberSummary[];
  activeCall: ActiveCallSummary | null;
}

export interface ChatMessage {
  id: number;
  conversationId: string;
  senderId: string;
  senderUsername: string | null;
  senderDisplayName: string;
  senderAvatarUrl: string | null;
  clientMessageId: string;
  kind: 'text' | 'image' | 'system';
  body: string;
  mediaId: string | null;
  replyToId?: number;
  createdAt: string;
  localStatus?: 'sending' | 'sent' | 'failed';
}

export interface IncomingCallEvent {
  callId: string;
  conversationId: string;
  conversationKind: 'direct' | 'group';
  conversationTitle: string | null;
  callType: 'audio' | 'video';
  initiatedBy: string;
  initiatorName: string;
  ringExpiresAt: string;
  maxParticipants: number;
}

export interface ActiveCallSession {
  callId: string;
  conversationId: string;
  livekitUrl: string;
  livekitRoom: string;
  token: string;
  callType: 'audio' | 'video';
}
