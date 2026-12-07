import type { ActiveCallSession, Conversation, UserProfile } from '../types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      res.status,
      String(data.error ?? 'API_ERROR'),
      String(data.message ?? 'Yêu cầu thất bại. Vui lòng thử lại.'),
    );
  }
  return data as T;
}

export const api = {
  createSession(idToken: string, contactEmail?: string) {
    return requestJson<{ user: UserProfile; isNewUser: boolean; expiresAt: string }>(
      '/api/session',
      { method: 'POST', body: JSON.stringify({ idToken, contactEmail }) },
    );
  },

  getSession() {
    return requestJson<{ user: UserProfile; sessionExpiresAt: string }>('/api/session');
  },

  deleteSession() {
    return requestJson<{ ok: boolean }>('/api/session', { method: 'DELETE' });
  },

  getProfile(id: string, signal: AbortSignal) {
    return requestJson<{ profile: Pick<UserProfile, "id" | "username" | "displayName" | "avatarUrl"> & { bio: string; email?: string | null } }>("/api/users/" + id + "/profile", { signal });
  },

  updateProfile(patch: { username?: string; displayName?: string; bio?: string; avatarUrl?: string | null }) {
    return requestJson<{ user: UserProfile }>('/api/users/me', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  searchUsers(q: string) {
    return requestJson<{ users: UserProfile[] }>(`/api/users/search?q=${encodeURIComponent(q)}`);
  },

  createInvite(note?: string) {
    return requestJson<{ invite: { id: string; code: string; expiresAt: string; note: string | null } }>(
      '/api/invites',
      { method: 'POST', body: JSON.stringify({ note }) },
    );
  },

  redeemInvite(code: string) {
    return requestJson<{ conversation: Conversation }>('/api/invites/redeem', {
      method: 'POST', body: JSON.stringify({ code }),
    });
  },

  listInvites() {
    return requestJson<{
      invites: Array<{
        id: string;
        code: string;
        note: string | null;
        used: boolean;
        usedAt: string | null;
        expiresAt: string;
      }>;
    }>('/api/invites');
  },

  listConversations() {
    return requestJson<{ conversations: Conversation[] }>('/api/conversations');
  },

  createDirectConversation(targetUserId: string) {
    return requestJson<{ conversation: Conversation }>('/api/conversations/direct', {
      method: 'POST',
      body: JSON.stringify({ targetUserId }),
    });
  },

  createGroupConversation(title: string, memberIds: string[]) {
    return requestJson<{ conversation: Conversation }>('/api/conversations/group', {
      method: 'POST',
      body: JSON.stringify({ title, memberIds }),
    });
  },

  addGroupMembers(conversationId: string, memberIds: string[]) {
    return requestJson<{ added: string[] }>(`/api/conversations/${conversationId}/members`, {
      method: 'POST',
      body: JSON.stringify({ memberIds }),
    });
  },

  removeGroupMember(conversationId: string, userId: string) {
    return requestJson<{ ok: boolean }>(`/api/conversations/${conversationId}/members/${userId}`, {
      method: 'DELETE',
    });
  },

  uploadImage(conversationId: string, file: File) {
    const form = new FormData();
    form.append('conversationId', conversationId);
    form.append('file', file);
    return requestJson<{ media: { id: string; mimeType: string; byteSize: number } }>(
      '/api/media/upload',
      { method: 'POST', body: form },
    );
  },

  getSignedMediaUrl(mediaId: string) {
    return requestJson<{ url: string; expiresAt: string; mimeType: string }>(
      `/api/media/${mediaId}/url`,
    );
  },

  listNotifications(signal?: AbortSignal) {
    return requestJson<{ notifications: Array<{ id: string; message: string; createdAt: string; read: boolean }> }>("/api/notifications", { signal });
  },

  markNotificationsRead(throughId: string) {
    return requestJson<unknown>("/api/notifications/read", { method: "PATCH", body: JSON.stringify({ throughId }) });
  },

  createGroupInvite(conversationId: string) {
    return requestJson<{ token: string }>("/api/conversations/" + conversationId + "/group-invites", { method: "POST" });
  },

  redeemGroupInvite(token: string) {
    return requestJson<{ conversationId: string }>("/api/group-invites/redeem", { method: "POST", body: JSON.stringify({ token }) });
  },

  getMessageQuote(conversationId: string, messageId: number, signal: AbortSignal) {
    return requestJson<{ quote: { senderDisplayName: string; body: string; kind: string } }>(
      "/api/conversations/" + conversationId + "/messages/" + messageId + "/quote", { signal },
    );
  },

  listReactions(id: string, first: number, last: number, signal: AbortSignal) {
    return requestJson<{ reactions: Array<{ messageId: number; emoji: string; count: number; mine: boolean }> }>(
      "/api/conversations/" + id + "/reactions?first=" + first + "&last=" + last, { signal },
    );
  },
  setReaction(id: string, messageId: number, emoji: string, active: boolean) {
    return requestJson<unknown>("/api/conversations/" + id + "/messages/" + messageId + "/reaction", {
      method: "PUT", body: JSON.stringify({ emoji, active }),
    });
  },

  sendTyping(conversationId: string) {
    return requestJson<unknown>("/api/conversations/" + conversationId + "/typing", { method: "POST" });
  },

  searchMessages(conversationId: string, term: string, signal: AbortSignal) {
    return requestJson<{ messages: Array<{ id: string; body: string; sender: string; createdAt: string }> }>(
      '/api/conversations/' + conversationId + '/search?q=' + encodeURIComponent(term), { signal },
    );
  },

  callHistory(conversationId: string, signal: AbortSignal) {
    return requestJson<{ calls: Array<{ id: string; type: "audio" | "video"; status: string; caller: string; startedAt: string | null }> }>(
      '/api/conversations/' + conversationId + '/call-history', { signal },
    );
  },

  startCall(conversationId: string, callType: 'audio' | 'video') {
    return requestJson<ActiveCallSession & { ringExpiresAt: string }>('/api/calls/start', {
      method: 'POST',
      body: JSON.stringify({ conversationId, callType }),
    });
  },

  joinCall(callId: string) {
    return requestJson<ActiveCallSession & { joinedCount: number; maxParticipants: number }>(
      `/api/calls/${callId}/join`,
      { method: 'POST' },
    );
  },

  declineCall(callId: string) {
    return requestJson<{ ok: boolean }>(`/api/calls/${callId}/decline`, { method: 'POST' });
  },

  leaveCall(callId: string) {
    return requestJson<{ ok: boolean }>(`/api/calls/${callId}/leave`, { method: 'POST' });
  },
};
