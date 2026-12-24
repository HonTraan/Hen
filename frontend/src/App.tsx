import { usePreferences } from "./components/Preferences";
import { ProfileDialog } from './components/ProfileDialog';
import { NotificationsDialog } from './components/NotificationsDialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from './api/apiClient';
import { grpcChatClient, GrpcWebError } from './api/grpcChatClient';
import { connectSseStream } from './api/sseClient';
import { signOutFirebaseIfConfigured } from './auth/firebaseClient';
import { LoginScreen } from './auth/LoginScreen';
import { ProfileSetupModal } from './auth/ProfileSetupModal';
import { ActiveCallModal, IncomingCallBanner } from './calls/CallOverlay';
import { CreateGroupModal, FindUserModal, InvitesModal } from './chat/ChatActionModals';
import { ChatThread } from './chat/ChatThread';
import { ConversationSidebar } from './chat/ConversationSidebar';
import { GroupMembersModal } from './chat/GroupMembersModal';
import { ToastBanner } from './components/ToastBanner';
import type {
  ActiveCallSession,
  ChatMessage,
  Conversation,
  IncomingCallEvent,
  UserProfile,
} from './types';

function createMessageId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // HTTP on the local network still supports cryptographically random bytes.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function mergeMessagesSorted(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byKey = new Map<string, ChatMessage>();
  for (const message of [...existing, ...incoming]) {
    const key = message.senderId.toLowerCase() + ":" + (message.clientMessageId?.toLowerCase() || message.id);
    const previous = byKey.get(key);
    if (message.id > 0 || (previous?.id ?? 0) <= 0) {
      byKey.set(key, previous?.localStatus === 'sent' && previous.id === message.id
        ? { ...message, localStatus: 'sent' }
        : message);
    }
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.id > 0 && b.id > 0) return a.id - b.id;
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
}

export function App() {
  const { t } = usePreferences();
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messagesByConv, setMessagesByConv] = useState<Record<string, ChatMessage[]>>({});
  const [hasMoreByConv, setHasMoreByConv] = useState<Record<string, boolean>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [sseStatus, setSseStatus] = useState<'connected' | 'reconnecting'>('reconnecting');
  const [toast, setToast] = useState<string | null>(null);

  const [showFindUser, setShowFindUser] = useState(false);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [showGroupMembers, setShowGroupMembers] = useState(false);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [showInvites, setShowInvites] = useState(false);

  const [groupInvite, setGroupInvite] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("group-invite"));
  const [joiningGroup, setJoiningGroup] = useState(false);
  const [notificationsFor, setNotificationsFor] = useState<string | null>(null);
  const [reactionVersion, setReactionVersion] = useState(0);
  const [typing, setTyping] = useState<{ conversationId: string; name: string } | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCallEvent | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);

  const activeConvIdRef = useRef<string | null>(null);
  activeConvIdRef.current = activeConvId;

  const messagesByConvRef = useRef(messagesByConv);
  messagesByConvRef.current = messagesByConv;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 4000);
  }, []);

  const refreshConversations = useCallback(async () => {
    try {
      const res = await api.listConversations();
      setConversations((current) => {
        const byId = new Map(current.map((conversation) => [conversation.id, conversation]));
        return res.conversations.map((conversation) => {
          const previous = byId.get(conversation.id);
          if (!previous) return conversation;
          const readers = new Map(previous.members.map((member) => [member.id, member.lastReadMessageId ?? 0]));
          return { ...conversation, members: conversation.members.map((member) => ({
            ...member, lastReadMessageId: Math.max(member.lastReadMessageId ?? 0, readers.get(member.id) ?? 0),
          })) };
        });
      });
      return res.conversations;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setUser(null);
    }
  }, []);

  const openConversation = useCallback(
    async (convId: string) => {
      activeConvIdRef.current = convId;
      setActiveConvId(convId);
      try {
        const res = await grpcChatClient.listMessages({ conversationId: convId, limit: 30 });
        setMessagesByConv((prev) => ({
          ...prev,
          [convId]: mergeMessagesSorted(prev[convId] ?? [], res.messages),
        }));
        setHasMoreByConv((prev) => ({ ...prev, [convId]: res.hasMore }));

        const latestId = res.messages[res.messages.length - 1]?.id ?? 0;
        if (latestId > res.lastReadMessageId && document.visibilityState === "visible" && activeConvIdRef.current === convId) {
          const readRes = await grpcChatClient.markRead({
            conversationId: convId,
            lastReadMessageId: latestId,
          });
          setConversations((prev) =>
            prev.map((c) => (c.id === convId ? { ...c, unreadCount: readRes.unreadCount } : c)),
          );
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Không tải được lịch sử tin nhắn.');
      }
    },
    [showToast],
  );

  useEffect(() => {
    api
      .getSession()
      .then((res) => setUser(res.user))
      .catch(() => setUser(null))
      .finally(() => setBooting(false));
  }, []);

  useEffect(() => {
    if (!user) return;
    let running = false;
    let closed = false;
    let streamConnected = false;
    let lastSync = 0;
    const notified = new Map<string, number>();
    let initialized = false;

    function notifyIncoming(conversationId: string, message: NonNullable<Conversation["lastMessage"]> | ChatMessage) {
      const previous = notified.get(conversationId) ?? 0;
      if (message.id <= previous) return;
      notified.set(conversationId, message.id);
      if (message.senderId !== user?.id && activeConvIdRef.current !== conversationId) {
        const action = message.kind === "image" ? t("đã gửi một ảnh") : t("đã gửi tin nhắn mới");
        showToast(message.senderDisplayName + " " + action + ".");
      }
    }

    async function syncMessages(force = false) {
      if (closed || running || (!force && document.visibilityState !== "visible")) return;
      running = true;
      lastSync = Date.now();
      try {
        const snapshot = await refreshConversations();
        if (!snapshot || closed) return;
        for (const conversation of snapshot) {
          if (initialized && conversation.unreadCount > 0 && conversation.lastMessage) {
            notifyIncoming(conversation.id, conversation.lastMessage);
          } else {
            notified.set(conversation.id, Math.max(notified.get(conversation.id) ?? 0, conversation.lastMessageId));
          }
        }
        initialized = true;
        const conversationId = activeConvIdRef.current;
        const conversation = snapshot.find((entry) => entry.id === conversationId);
        if (!conversationId || !conversation) return;
        let cursor = (messagesByConvRef.current[conversationId] ?? []).reduce((max, message) => Math.max(max, message.id), 0);
        if (conversation.lastMessageId <= cursor) return;
        const limit = 100;
        let more: boolean;
        do {
          const page = await grpcChatClient.listMessages({ conversationId, afterId: cursor, limit });
          if (closed || activeConvIdRef.current !== conversationId || !page.messages.length) return;
          more = cursor > 0 && page.hasMore;
          cursor = page.messages[page.messages.length - 1].id;
          setMessagesByConv((current) => ({
            ...current, [conversationId]: mergeMessagesSorted(current[conversationId] ?? [], page.messages),
          }));
        } while (more && cursor < conversation.lastMessageId);
        if (document.visibilityState === "visible" && activeConvIdRef.current === conversationId) {
          await grpcChatClient.markRead({ conversationId, lastReadMessageId: cursor });
        }
      } catch {
        // A temporary outage is retried on the next tick.
      } finally {
        running = false;
      }
    }

    void syncMessages(true);
    const timer = window.setInterval(() => {
      if (Date.now() - lastSync >= (streamConnected ? 12000 : 3000)) void syncMessages();
    }, 3000);
    const stopStream = connectSseStream({
      onConnected: () => {
        streamConnected = true;
        setSseStatus("connected");
        setReactionVersion((version) => version + 1);
        void syncMessages(true);
      },
      onReconnecting: () => {
        streamConnected = false;
        setSseStatus("reconnecting");
        void syncMessages();
      },
      onRead: ({ conversationId, userId, lastReadMessageId }) => {
        setConversations((current) => current.map((conversation) => conversation.id !== conversationId ? conversation : {
          ...conversation, members: conversation.members.map((member) => member.id.toLowerCase() !== userId.toLowerCase() ? member : {
            ...member, lastReadMessageId: Math.max(member.lastReadMessageId ?? 0, lastReadMessageId),
          }),
        }));
      },
      onReaction: ({ conversationId }) => {
        if (activeConvIdRef.current === conversationId) setReactionVersion((version) => version + 1);
      },
      onTyping: (payload) => {
        if (activeConvIdRef.current !== payload.conversationId) return;
        setTyping(payload);
        window.setTimeout(() => setTyping((current) => current === payload ? null : current), 3500);
      },
      onMessageNew: (payload) => {
        notifyIncoming(payload.conversationId, payload.message);
        setMessagesByConv((prev) => ({
          ...prev,
          [payload.conversationId]: mergeMessagesSorted(prev[payload.conversationId] ?? [], [
            payload.message,
          ]),
        }));
        setConversations((prev) =>
          prev
            .map((c) =>
              c.id === payload.conversationId && c.lastMessageId <= payload.message.id
                ? {
                    ...c,
                    lastMessageId: Math.max(c.lastMessageId, payload.message.id),
                    lastMessageAt: payload.message.createdAt,
                    lastMessage: {
                      id: payload.message.id,
                      kind: payload.message.kind,
                      body: payload.message.body,
                      senderId: payload.message.senderId,
                      senderDisplayName: payload.message.senderDisplayName,
                      createdAt: payload.message.createdAt,
                    },
                  }
                : c,
            )
            .sort(
              (a, b) =>
                new Date(b.lastMessageAt ?? 0).getTime() - new Date(a.lastMessageAt ?? 0).getTime(),
            ),
        );

        if (
          document.visibilityState === "visible" && activeConvIdRef.current === payload.conversationId &&
          payload.message.senderId !== user.id
        ) {
          void grpcChatClient.markRead({
            conversationId: payload.conversationId,
            lastReadMessageId: payload.message.id,
          }).catch(() => {});
        }
      },
      onConversationUnread: (payload) => {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === payload.conversationId ? { ...c, unreadCount: payload.unreadCount } : c,
          ),
        );
      },
      onConversationUpdated: () => {
        void refreshConversations();
      },
      onMemberAdded: ({ title, actorName, members, source }) => {
        const names = members.map((member) => member.id === user.id ? 'bạn' : member.name).join(', ');
        showToast(source === 'link' ? names + ' đã tham gia nhóm ' + title + ' qua link của ' + actorName + '.' : actorName + ' đã thêm ' + names + ' vào nhóm ' + title + '.');
      },
      onFriendAdded: ({ actorName }) => showToast(actorName + " đã thêm bạn bằng mã mời."),
      onMemberRemoved: (payload) => {
        setConversations((prev) => prev.filter((c) => c.id !== payload.conversationId));
        setMessagesByConv((prev) => {
          const next = { ...prev };
          delete next[payload.conversationId];
          return next;
        });
        if (activeConvIdRef.current === payload.conversationId) {
          setActiveConvId(null);
          setShowGroupMembers(false);
        }
        setActiveCall((prev) => (prev?.conversationId === payload.conversationId ? null : prev));
        setIncomingCall((prev) => (prev?.conversationId === payload.conversationId ? null : prev));
        showToast(t("Bạn đã bị xóa khỏi nhóm trò chuyện."));
      },
      onCallIncoming: (payload) => setIncomingCall(payload),
      onCallParticipant: (payload) => {
        if (payload.started) showToast(payload.callType === "video" ? t("Cuộc gọi video đang diễn ra.") : t("Cuộc gọi thoại đang diễn ra."));
        if (payload.userId === user.id && payload.state === 'kicked') {
          setActiveCall((prev) => (prev?.callId === payload.callId ? null : prev));
        }
        void refreshConversations();
      },
      onCallEnded: (payload) => {
        showToast(payload.status === "missed" ? t("Cuộc gọi nhỡ.") : t("Cuộc gọi đã kết thúc."));
        setIncomingCall((prev) => (prev?.callId === payload.callId ? null : prev));
        setActiveCall((prev) => (prev?.callId === payload.callId ? null : prev));
        void refreshConversations();
      },
      onSessionRevoked: () => {
        setUser(null);
        setActiveCall(null);
        setIncomingCall(null);
        setAuthNotice('Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.');
      },
    });
    return () => {
      closed = true;
      window.clearInterval(timer);
      stopStream();
    };
  }, [user, refreshConversations, showToast, t]);

  useEffect(() => {
    if (!user) return;
    function markVisibleConversation() {
      const conversationId = activeConvIdRef.current;
      if (!conversationId || document.visibilityState !== "visible") return;
      const lastReadMessageId = (messagesByConvRef.current[conversationId] ?? []).reduce((last, message) => Math.max(last, message.id), 0);
      if (lastReadMessageId) void grpcChatClient.markRead({ conversationId, lastReadMessageId }).catch(() => {});
    }
    document.addEventListener("visibilitychange", markVisibleConversation);
    return () => document.removeEventListener("visibilitychange", markVisibleConversation);
  }, [user]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConvId) ?? null,
    [conversations, activeConvId],
  );

  async function handleLogout() {
    try {
      await api.deleteSession();
    } catch {
      // Ignore
    }
    await signOutFirebaseIfConfigured();
    setUser(null);
    setConversations([]);
    setActiveConvId(null);
    setActiveCall(null);
    setIncomingCall(null);
  }

  async function handleLoadOlder() {
    if (!activeConvId || loadingOlder) return;
    const current = messagesByConv[activeConvId] ?? [];
    const oldestId = current.find((m) => m.id > 0)?.id ?? 0;
    if (!oldestId) return;
    setLoadingOlder(true);
    try {
      const res = await grpcChatClient.listMessages({
        conversationId: activeConvId,
        beforeId: oldestId,
        limit: 30,
      });
      setMessagesByConv((prev) => ({
        ...prev,
        [activeConvId]: mergeMessagesSorted(res.messages, prev[activeConvId] ?? []),
      }));
      setHasMoreByConv((prev) => ({ ...prev, [activeConvId]: res.hasMore }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('Không tải được tin cũ hơn.'));
    } finally {
      setLoadingOlder(false);
    }
  }

  function confirmSentMessage(conversationId: string, message: ChatMessage) {
    setMessagesByConv((prev) => ({
      ...prev,
      [conversationId]: mergeMessagesSorted(prev[conversationId] ?? [], [{ ...message, localStatus: 'sent' }]),
    }));

    window.setTimeout(() => {
      setMessagesByConv((prev) => {
        const messages = prev[conversationId];
        if (!messages?.some((entry) => entry.id === message.id && entry.localStatus === 'sent')) return prev;
        return {
          ...prev,
          [conversationId]: messages.map((entry) =>
            entry.id === message.id ? { ...entry, localStatus: undefined } : entry,
          ),
        };
      });
    }, 1000);
  }

  async function handleSendText(body: string, retryClientMessageId?: string, replyToId?: number) {
    if (!activeConvId || !user) return;
    const clientMessageId = retryClientMessageId || createMessageId();
    const optimistic: ChatMessage = {
      id: -Date.now(),
      conversationId: activeConvId,
      senderId: user.id,
      senderUsername: user.username,
      senderDisplayName: user.displayName,
      senderAvatarUrl: user.avatarUrl,
      clientMessageId,
      kind: 'text',
      body,
      mediaId: null,
      replyToId,
      createdAt: new Date().toISOString(),
      localStatus: 'sending',
    };

    setMessagesByConv((prev) => ({
      ...prev,
      [activeConvId]: mergeMessagesSorted(prev[activeConvId] ?? [], [optimistic]),
    }));

    try {
      const res = await grpcChatClient.sendMessage({
        conversationId: activeConvId,
        clientMessageId,
        kind: 'text',
        body,
        replyToId,
      });
      confirmSentMessage(activeConvId, res.message);
    } catch (err) {
      setMessagesByConv((prev) => ({
        ...prev,
        [activeConvId]: (prev[activeConvId] ?? []).map((m) =>
          m.senderId === user.id && m.clientMessageId === clientMessageId && m.id < 0 ? { ...m, localStatus: 'failed' } : m,
        ),
      }));
      showToast(err instanceof GrpcWebError ? err.message : t("Gửi tin nhắn thất bại."));
    }
  }

  async function handleSendImage(file: File) {
    if (!activeConvId) return;
    const uploaded = await api.uploadImage(activeConvId, file);
    const clientMessageId = createMessageId();
    const res = await grpcChatClient.sendMessage({
      conversationId: activeConvId,
      clientMessageId,
      kind: 'image',
      body: '',
      mediaId: uploaded.media.id,
    });
    confirmSentMessage(activeConvId, res.message);
  }

  async function handleStartCall(callType: 'audio' | 'video') {
    if (!activeConvId) return;
    try {
      setActiveCall(await api.startCall(activeConvId, callType));
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Không thể bắt đầu cuộc gọi.');
    }
  }

  async function handleJoinCall(callId: string) {
    try {
      const res = await api.joinCall(callId);
      setIncomingCall(null);
      setActiveCall(res);
    } catch (err) {
      setIncomingCall(null);
      showToast(err instanceof ApiError ? err.message : 'Không thể tham gia cuộc gọi.');
    }
  }

  async function handleDeclineCall(callId: string) {
    setIncomingCall(null);
    try {
      await api.declineCall(callId);
    } catch {
      // Ignore
    }
  }

  const activeCallId = activeCall?.callId;
  const handleLeaveCall = useCallback(async () => {
    if (!activeCallId) return;
    setActiveCall((current) => current?.callId === activeCallId ? null : current);
    try {
      await api.leaveCall(activeCallId);
    } catch {
      // The room can already be closed by the other participant.
    }
  }, [activeCallId]);

  if (booting) {
    return (
      <div className="h-full flex items-center justify-center bg-[#F4F6F9] text-sm text-slate-500">
        {t("Đang tải Hẹn...")}
      </div>
    );
  }

  if (!user) {
    return (
      <LoginScreen
        notice={authNotice}
        onAuthenticated={(u) => {
          setAuthNotice(null);
          setUser(u);
        }}
      />
    );
  }

  return (
    <div className="h-full flex bg-[#F4F6F9] text-slate-900 overflow-hidden">
      {!user.username && <ProfileSetupModal user={user} onUpdated={setUser} />}

      <ConversationSidebar
        user={user}
        conversations={conversations}
        activeConvId={activeConvId}
        sseStatus={sseStatus}
        hiddenOnMobile={Boolean(activeConversation)}
        onSelectConversation={(id) => void openConversation(id)}
        onOpenFindUser={() => setShowFindUser(true)}
        onOpenCreateGroup={() => setShowCreateGroup(true)}
        onOpenProfile={() => setProfileId(user.id)}
        onOpenInvites={() => setShowInvites(true)}
        onOpenNotifications={() => setNotificationsFor(user.id)}
        onLogout={() => void handleLogout()}
      />

      <main className={`${activeConversation ? 'flex' : 'hidden md:flex'} flex-1 h-full min-w-0`}>
        {activeConversation ? (
          <ChatThread
            key={activeConversation.id}
            reactionVersion={reactionVersion}
            typingName={typing && typing.conversationId === activeConversation.id ? typing.name : undefined}
            currentUser={user}
            conversation={activeConversation}
            messages={messagesByConv[activeConversation.id] ?? []}
            hasMore={Boolean(hasMoreByConv[activeConversation.id])}
            loadingOlder={loadingOlder}
            onOpenProfile={setProfileId}
            onBackMobile={() => {
              activeConvIdRef.current = null;
              setActiveConvId(null);
            }}
            onLoadOlder={() => void handleLoadOlder()}
            onSendText={handleSendText}
            onSendImage={handleSendImage}
            onStartCall={(type) => void handleStartCall(type)}
            onJoinExistingCall={(callId) => void handleJoinCall(callId)}
            onOpenGroupMembers={() => setShowGroupMembers(true)}
          />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-6 bg-[#F4F6F9]">
            <div className="w-16 h-16 rounded-2xl bg-hen-600 text-white text-2xl font-bold flex items-center justify-center mb-4">
              H
            </div>
            <h2 className="text-lg font-semibold text-slate-900">{t("Chào mừng đến với Hẹn")}</h2>
            <p className="text-sm text-slate-500 max-w-sm mt-1">
              {t("Chọn một cuộc trò chuyện bên trái hoặc tìm bạn theo @username để bắt đầu nhắn tin và gọi nhóm.")}
            </p>
          </div>
        )}
      </main>

      {showFindUser && (
        <FindUserModal
          onClose={() => setShowFindUser(false)}
          onSelectUser={async (targetUserId) => {
            setShowFindUser(false);
            const res = await api.createDirectConversation(targetUserId);
            await refreshConversations();
            await openConversation(res.conversation.id);
          }}
        />
      )}

      {showCreateGroup && (
        <CreateGroupModal
          onClose={() => setShowCreateGroup(false)}
          onCreated={async (conv) => {
            setShowCreateGroup(false);
            await refreshConversations();
            await openConversation(conv.id);
          }}
        />
      )}

      {showGroupMembers && activeConversation && (
        <GroupMembersModal
          conversation={activeConversation}
          currentUserId={user.id}
          onClose={() => setShowGroupMembers(false)}
          onOpenProfile={(id) => { setShowGroupMembers(false); setProfileId(id); }}
          onChanged={async () => { await refreshConversations(); }}
        />
      )}

      {showInvites && (
        <InvitesModal onClose={() => setShowInvites(false)} onAdded={async (id) => {
          setShowInvites(false);
          await refreshConversations();
          await openConversation(id);
        }} />
      )}

      {incomingCall && !activeCall && (
        <IncomingCallBanner
          incoming={incomingCall}
          onAccept={() => void handleJoinCall(incomingCall.callId)}
          onDecline={() => void handleDeclineCall(incomingCall.callId)}
        />
      )}

      {activeCall && <ActiveCallModal session={activeCall} onLeave={handleLeaveCall} />}

      {groupInvite && (
        <div className="fixed bottom-4 left-4 right-4 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl bg-white p-3 shadow-xl">
          <span className="text-sm">{t("Bạn có lời mời tham gia nhóm.")}</span>
          <button type="button" disabled={joiningGroup} className="rounded-lg bg-hen-600 px-3 py-2 text-sm text-white"
            onClick={async () => {
              setJoiningGroup(true);
              try {
                const { conversationId } = await api.redeemGroupInvite(groupInvite);
                window.history.replaceState(null, "", window.location.pathname + window.location.search);
                setGroupInvite(null);
                await refreshConversations();
                await openConversation(conversationId);
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Không thể tham gia nhóm.");
              } finally { setJoiningGroup(false); }
            }}>{t("Tham gia")}</button>
        </div>
      )}
      {notificationsFor === user.id && <NotificationsDialog onClose={() => setNotificationsFor(null)} />}
      {profileId && <ProfileDialog key={profileId} user={user} targetId={profileId}
        onClose={() => setProfileId(null)} onUpdated={(updated) => { setUser(updated); void refreshConversations(); }}
        onMessage={async (id) => {
          const { conversation } = await api.createDirectConversation(id);
          setProfileId(null);
          await refreshConversations();
          await openConversation(conversation.id);
        }} />}
      <ToastBanner message={toast} />
    </div>
  );
}

export default App;
