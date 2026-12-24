import { usePreferences } from "../components/Preferences";
import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  History,
  Search,
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  Loader2,
  Phone,
  RotateCcw,
  Reply,
  Send,
  Smile,
  Users,
  Video,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/apiClient';
import { AvatarBadge } from '../components/AvatarBadge';
import type { ChatMessage, Conversation, UserProfile } from '../types';

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '🎉', '🤝', '✨', '👌', '☕'];

function SignedImage({ mediaId, alt, className }: { mediaId: string; alt: string; className: string }) {
  const { t } = usePreferences();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getSignedMediaUrl(mediaId)
      .then((res) => {
        if (!cancelled) setSrc(res.url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [mediaId]);

  if (failed) {
    return (
      <span className="block px-3 py-2 rounded-lg bg-slate-100 text-xs text-slate-500">
        {t("Không thể tải ảnh")}
      </span>
    );
  }
  if (!src) return <span role="status" className="block w-48 rounded-xl bg-slate-200/70 p-4 text-sm text-slate-700">{t("Đang tải ảnh…")}</span>;

  return <img src={src} alt={alt} className={className} onError={() => setFailed(true)} />;
}

function ImageViewer({ mediaId, position, total, onMove, onClose }: {
  mediaId: string;
  position: number;
  total: number;
  onMove: (direction: -1 | 1) => void;
  onClose: () => void;
}) {
  const { t } = usePreferences();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const control = "grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/15 text-white hover:bg-white/25 disabled:opacity-30";
  return (
    <dialog
      ref={dialogRef}
      aria-label={t("Xem ảnh trong cuộc trò chuyện")}
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-screen max-w-none bg-transparent p-0 backdrop:bg-black/90"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          onMove(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div className="flex h-full flex-col px-2 py-4 sm:px-6">
        <div className="flex items-center justify-between px-2 text-sm text-white">
          <span aria-live="polite">{position + 1} / {total}</span>
          <button type="button" className={control} aria-label={t("Đóng trình xem ảnh")} onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:gap-4">
          <button type="button" className={control} aria-label={t("Ảnh trước")} disabled={position === 0} onClick={() => onMove(-1)}>
            <ChevronLeft aria-hidden="true" />
          </button>
          <div className="flex h-full min-h-0 items-center justify-center">
            <SignedImage key={mediaId} mediaId={mediaId} alt={t("Ảnh đính kèm")} className="max-h-full max-w-full object-contain" />
          </div>
          <button type="button" className={control} aria-label={t("Ảnh tiếp theo")} disabled={position === total - 1} onClick={() => onMove(1)}>
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function ChatThread({
  currentUser,
  typingName,
  reactionVersion,
  conversation,
  messages,
  hasMore,
  loadingOlder,
  onBackMobile,
  onOpenProfile,
  onLoadOlder,
  onSendText,
  onSendImage,
  onStartCall,
  onJoinExistingCall,
  onOpenGroupMembers,
}: {
  currentUser: UserProfile;
  typingName?: string;
  reactionVersion: number;
  conversation: Conversation;
  messages: ChatMessage[];
  hasMore: boolean;
  loadingOlder: boolean;
  onOpenProfile: (id: string) => void;
  onBackMobile: () => void;
  onLoadOlder: () => void;
  onSendText: (body: string, retryClientMessageId?: string, replyToId?: number) => Promise<void>;
  onSendImage: (file: File) => Promise<void>;
  onStartCall: (callType: 'audio' | 'video') => void;
  onJoinExistingCall: (callId: string) => void;
  onOpenGroupMembers: () => void;
}) {
  const { t, locale } = usePreferences();
  const [details, setDetails] = useState<{ conversationId: string; mode: "search" | "calls" } | null>(null);
  const typingSent = useRef({ conversationId: "", time: 0 });
  const [draft, setDraft] = useState('');
  const [reply, setReply] = useState<ChatMessage | null>(null);
  const replyTarget = reply?.conversationId === conversation.id ? reply : null;
  const [reactionPicker, setReactionPicker] = useState<number | null>(null);
  const [reactionError, setReactionError] = useState("");
  const [reactionRefresh, setReactionRefresh] = useState(0);
  const [reactionPending, setReactionPending] = useState(false);
  const [reactionData, setReactionData] = useState<{ conversationId: string; reactions: Awaited<ReturnType<typeof api.listReactions>>["reactions"] } | null>(null);
  const reactions = reactionData?.conversationId === conversation.id ? reactionData.reactions : [];
  const firstMessage = messages.find((message) => message.id > 0)?.id;
  const lastMessage = [...messages].reverse().find((message) => message.id > 0)?.id;
  const messagesById = new Map(messages.map((message) => [message.id, message]));


  useEffect(() => {
    if (!firstMessage || !lastMessage) return;
    const request = new AbortController();
    void api.listReactions(conversation.id, firstMessage, lastMessage, request.signal)
      .then(({ reactions }) => { if (!request.signal.aborted) setReactionData({ conversationId: conversation.id, reactions }); })
      .catch(() => { if (!request.signal.aborted) setReactionError("Không tải được cảm xúc của tin nhắn."); });
    return () => request.abort();
  }, [conversation.id, firstMessage, lastMessage, reactionVersion, reactionRefresh]);

  async function reactTo(messageId: number, emoji: string) {
    setReactionPicker(null);
    setReactionError("");
    setReactionPending(true);
    try {
      const existing = reactions.find((entry) => entry.messageId === messageId && entry.emoji === emoji);
      const active = !existing?.mine;
      await api.setReaction(conversation.id, messageId, emoji, active);
      setReactionData((current) => {
        const previous = current?.conversationId === conversation.id ? current.reactions : [];
        const entry = previous.find((r) => r.messageId === messageId && r.emoji === emoji);
        if (Boolean(entry?.mine) === active) return current;
        const count = (entry?.count ?? 0) + (active ? 1 : -1);
        return { conversationId: conversation.id, reactions: [
          ...previous.filter((r) => r.messageId !== messageId || r.emoji !== emoji),
          ...(count > 0 ? [{ messageId, emoji, count, mine: active }] : []),
        ] };
      });
      setReactionRefresh((value) => value + 1);
    } catch (err) { setReactionError(err instanceof Error ? err.message : "Không thể cập nhật cảm xúc."); }
    finally { setReactionPending(false); }
  }
  const [viewing, setViewing] = useState<{ conversationId: string; mediaId: string } | null>(null);
  const imageIds = [...new Set(messages.flatMap((message) => message.kind === 'image' && message.mediaId ? [message.mediaId] : []))];
  const imagePosition = viewing?.conversationId === conversation.id ? imageIds.indexOf(viewing.mediaId) : -1;

  const [showEmoji, setShowEmoji] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const latestMessage = messages[messages.length - 1];
  const latestMessageKey = latestMessage && `${latestMessage.senderId}:${latestMessage.clientMessageId || latestMessage.id}`;

  const peer =
    conversation.kind === 'direct'
      ? conversation.members.find((m) => m.id !== currentUser.id) ?? conversation.members[0]
      : null;

  const title =
    conversation.kind === 'group'
      ? conversation.title || t("Nhóm chat")
      : peer?.displayName || t("Trò chuyện");

  const subtitle =
    conversation.kind === 'group'
      ? `${conversation.members.length} ${t("thành viên")}`
      : peer?.username
        ? `@${peer.username}`
        : '';

  useEffect(() => {
    if (latestMessageKey) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [latestMessageKey]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    setShowEmoji(false);
    setReply(null);
    await onSendText(text, undefined, replyTarget?.id);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setUploadError('Chỉ hỗ trợ ảnh JPEG, PNG hoặc WebP.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setUploadError('Ảnh vượt quá giới hạn tối đa 5 MB.');
      return;
    }
    setUploading(true);
    try {
      await onSendImage(file);
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : 'Tải ảnh thất bại.');
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="flex-1 flex flex-col h-full bg-[#F4F6F9]">
      <header className="bg-white border-b border-slate-200 px-3 sm:px-5 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            aria-label={t("Quay lại danh sách")}
            className="md:hidden p-2 -ml-1 rounded-xl hover:bg-slate-100 text-slate-700"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          {peer ? <button type="button" aria-label={t("Hồ sơ cá nhân")} onClick={() => onOpenProfile(peer.id)} className="rounded-full">
            <AvatarBadge name={title} src={peer.avatarUrl} />
          </button> : <AvatarBadge name={title} />}
          <div className="min-w-0">
            <h2 className="font-semibold text-slate-900 truncate text-sm sm:text-base">{title}</h2>
            {subtitle && <p className="text-xs text-slate-500 truncate">{subtitle}</p>}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button type="button" aria-label={t("Tìm tin nhắn")} title={t("Tìm tin nhắn")} className="rounded-xl p-2 hover:bg-slate-100"
            onClick={() => setDetails({ conversationId: conversation.id, mode: "search" })}><Search className="h-5 w-5" /></button>
          <button type="button" aria-label={t("Lịch sử cuộc gọi")} title={t("Lịch sử cuộc gọi")} className="rounded-xl p-2 hover:bg-slate-100"
            onClick={() => setDetails({ conversationId: conversation.id, mode: "calls" })}><History className="h-5 w-5" /></button>
          {conversation.activeCall ? (
            <button
              type="button"
              onClick={() => onJoinExistingCall(conversation.activeCall!.id)}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium flex items-center gap-1.5"
            >
              <Phone className="w-3.5 h-3.5" />
              {t("Tham gia")} ({conversation.activeCall.joinedCount}/{conversation.activeCall.maxParticipants})
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onStartCall('audio')}
                title={t("Gọi thoại")}
                className="p-2 rounded-xl hover:bg-slate-100 text-slate-700 transition"
              >
                <Phone className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => onStartCall('video')}
                title={t("Gọi video")}
                className="p-2 rounded-xl hover:bg-slate-100 text-slate-700 transition"
              >
                <Video className="w-5 h-5" />
              </button>
            </>
          )}
          {conversation.kind === 'group' && (
            <button
              type="button"
              onClick={onOpenGroupMembers}
              title={t("Thành viên nhóm")}
              className="p-2 rounded-xl hover:bg-slate-100 text-slate-700 transition"
            >
              <Users className="w-5 h-5" />
            </button>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4 space-y-2.5">
        {hasMore && (
          <div className="flex justify-center pb-2">
            <button
              type="button"
              disabled={loadingOlder}
              onClick={onLoadOlder}
              className="px-3.5 py-1.5 rounded-full bg-white border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              {loadingOlder ? t("Đang tải...") : t("Tải tin cũ hơn")}
            </button>
          </div>
        )}

        {messages.length === 0 && (
          <div className="h-full flex items-center justify-center text-sm text-slate-400">
            {t("Hãy gửi lời chào đầu tiên trong cuộc trò chuyện này.")}
          </div>
        )}

        {messages.map((m) => {
          const isMine = m.senderId.toLowerCase() === currentUser.id.toLowerCase();
          const readers = isMine && m.id > 0 ? conversation.members.filter(
            (member) => member.id.toLowerCase() !== currentUser.id.toLowerCase() && (member.lastReadMessageId ?? 0) >= m.id,
          ) : [];
          return (
            <div
              key={`${m.senderId.toLowerCase()}:${m.clientMessageId?.toLowerCase() || m.id}`}
              className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
            >
              {!isMine && conversation.kind === 'group' && (
                <button type="button" onClick={() => onOpenProfile(m.senderId)} className="text-[11px] text-slate-500 mb-0.5 px-1 hover:underline">
                  {m.senderDisplayName}
                </button>
              )}

              <div
                className={`max-w-[78%] sm:max-w-[65%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
                  isMine
                    ? 'bg-hen-600 text-white rounded-br-md'
                    : 'bg-white text-slate-900 border border-slate-200/80 rounded-bl-md'
                } ${m.localStatus === 'sending' ? 'opacity-70' : ''}`}
              >
                {m.replyToId && <MessageQuote key={m.replyToId} conversationId={conversation.id} messageId={m.replyToId} cached={messagesById.get(m.replyToId)} />}
                {m.kind === 'image' && m.mediaId ? (
                  <div className="space-y-1.5">
                    <button type="button" aria-label={t("Xem ảnh đính kèm")} className="block max-w-full cursor-zoom-in"
                      onClick={() => { if (m.mediaId) setViewing({ conversationId: conversation.id, mediaId: m.mediaId }); }}>
                      <SignedImage key={m.mediaId} mediaId={m.mediaId} alt={t("Ảnh đính kèm")}
                        className="max-h-[280px] w-auto max-w-full rounded-xl border border-black/5 object-contain sm:max-w-[260px]" />
                    </button>
                    {m.body && <p className="whitespace-pre-wrap break-words">{m.body}</p>}
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                )}
              </div>

              {m.id > 0 && (
                <div className="flex max-w-full flex-wrap items-center gap-1 px-1 text-xs text-slate-600">
                  {reactions.filter((r) => r.messageId === m.id).map((r) => (
                    <button key={r.emoji} type="button" aria-label={"Cảm xúc " + r.emoji} aria-pressed={r.mine} disabled={reactionPending}
                      className={"rounded-full border px-2 py-0.5 " + (r.mine ? "border-hen-400 bg-hen-50" : "border-slate-200 bg-white")}
                      onClick={() => void reactTo(m.id, r.emoji)}>{r.emoji} {r.count}</button>
                  ))}
                  <button type="button" aria-label={t("Thả cảm xúc")} title={t("Thả cảm xúc")} aria-expanded={reactionPicker === m.id}
                    className="rounded-lg p-1 hover:bg-slate-200" onClick={() => setReactionPicker(reactionPicker === m.id ? null : m.id)}><Smile className="h-4 w-4" /></button>
                  <button type="button" aria-label={t("Trả lời tin nhắn")} title={t("Trả lời tin nhắn")} className="rounded-lg p-1 hover:bg-slate-200"
                    onClick={() => setReply(m)}><Reply className="h-4 w-4" /></button>
                  {reactionPicker === m.id && <div className="flex flex-wrap gap-1 rounded-xl border bg-white px-1">
                    {["👍", "❤️", "😂", "😮", "😢", "🙏"].map((emoji) => <button key={emoji} type="button" disabled={reactionPending}
                      aria-label={"Thả " + emoji} className="p-1.5 text-base" onClick={() => void reactTo(m.id, emoji)}>{emoji}</button>)}
                  </div>}
                </div>
              )}
              <div className="flex items-center gap-2 mt-0.5 px-1">
                {isMine && m.id > 0 && (
                  <span className={readers.length ? "text-xs text-hen-700" : "text-xs text-slate-500"} title={readers.map((member) => member.displayName).join(", ")}>
                    {readers.length ? (conversation.kind === "group" ? t("Đã xem · ") + readers.length : t("Đã xem")) : t(m.localStatus === "sent" ? "Đã gửi" : "Chưa xem")}
                  </span>
                )}
                {m.localStatus === "sending" && <span className="text-xs text-slate-500">{t("Đang gửi…")}</span>}
                <span className="text-[10px] text-slate-400">
                  {new Date(m.createdAt).toLocaleTimeString(locale, {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                {m.localStatus === 'failed' && (
                  <button
                    type="button"
                    onClick={() => onSendText(m.body, m.clientMessageId, m.replyToId)}
                    className="text-[11px] text-rose-600 hover:underline flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    {t("Gửi lại")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      <footer className="bg-white border-t border-slate-200 px-3 sm:px-5 py-3 relative">
        {reactionError && <p role="alert" className="text-xs text-rose-700">{reactionError}</p>}
        {replyTarget && <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border bg-slate-50 px-3 py-1.5 text-xs">
          <div className="min-w-0"><p className="font-medium">{t("Trả lời")} {replyTarget.senderDisplayName}</p><p className="truncate">{replyTarget.body || t("Ảnh đính kèm")}</p></div>
          <button type="button" aria-label={t("Hủy trả lời")} className="p-2" onClick={() => setReply(null)}><X className="h-4 w-4" /></button>
        </div>}
        {typingName && <p role="status" className="mb-1 px-2 text-xs text-slate-500">{typingName} {t("đang nhập…")}</p>}
        {uploadError && (
          <div className="mb-2 text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-1.5">
            {uploadError}
          </div>
        )}

        {showEmoji && (
          <div className="absolute bottom-16 left-4 bg-white border border-slate-200 shadow-lg rounded-2xl p-2.5 flex flex-wrap gap-1.5 max-w-[260px]">
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => setDraft((prev) => prev + emoji)}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 text-lg flex items-center justify-center"
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={handleFileChange}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            title={t("Gửi ảnh (tối đa 5 MB)")}
            className="p-2 rounded-xl hover:bg-slate-100 text-slate-600 disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <ImagePlus className="w-5 h-5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowEmoji((v) => !v)}
            title={t("Chèn emoji")}
            className="p-2 rounded-xl hover:bg-slate-100 text-slate-600"
          >
            <Smile className="w-5 h-5" />
          </button>

          <input
            type="text"
            value={draft}
            onChange={(event) => {
              const value = event.target.value;
              setDraft(value);
              const now = Date.now();
              if (!value.trim() || (typingSent.current.conversationId === conversation.id && now - typingSent.current.time < 2300)) return;
              typingSent.current = { conversationId: conversation.id, time: now };
              void api.sendTyping(conversation.id).catch(() => {});
            }}
            placeholder={t("Nhập tin nhắn...")}
            className="flex-1 px-4 py-2.5 rounded-full bg-[#F4F6F9] border border-transparent focus:bg-white focus:border-hen-600 focus:outline-none text-sm"
          />

          <button
            type="submit"
            disabled={!draft.trim()}
            aria-label={t("Gửi tin nhắn")}
            className="p-2.5 rounded-full bg-hen-600 hover:bg-hen-700 disabled:opacity-40 text-white transition"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </footer>
      {details?.conversationId === conversation.id && (
        <ConversationDetails key={details.mode} conversationId={conversation.id} mode={details.mode} onClose={() => setDetails(null)} />
      )}
      {imagePosition >= 0 && (
        <ImageViewer
          mediaId={imageIds[imagePosition]}
          position={imagePosition}
          total={imageIds.length}
          onMove={(direction) => {
            const mediaId = imageIds[imagePosition + direction];
            if (mediaId) setViewing({ conversationId: conversation.id, mediaId });
          }}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}

function MessageQuote({ conversationId, messageId, cached }: { conversationId: string; messageId: number; cached?: ChatMessage }) {
  const { t } = usePreferences();
  const [fetched, setFetched] = useState<Awaited<ReturnType<typeof api.getMessageQuote>>["quote"] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (cached) return;
    const request = new AbortController();
    void api.getMessageQuote(conversationId, messageId, request.signal)
      .then(({ quote }) => { if (!request.signal.aborted) setFetched(quote); })
      .catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [cached, conversationId, messageId]);
  const quote = cached ?? fetched;
  return <div className="mb-2 border-l-2 border-current pl-2 text-xs opacity-80">
    <p className="font-semibold">{quote?.senderDisplayName ?? t("Tin nhắn được trả lời")}</p>
    <p className="line-clamp-2">{quote ? (quote.body || (quote.kind === "image" ? t("Ảnh đính kèm") : "")) : (failed ? t("Không tải được tin nhắn gốc.") : t("Đang tải tin nhắn gốc…"))}</p>
  </div>;
}

function ConversationDetails({ conversationId, mode, onClose }: {
  conversationId: string;
  mode: "search" | "calls";
  onClose: () => void;
}) {
  const { t, locale } = usePreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [rows, setRows] = useState<Array<{ id: string; title: string; text: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (mode === "search" && !term) return;
    const request = new AbortController();
    const date = (value: string | null) => value ? new Date(value).toLocaleString(locale) : "";
    const statuses: Record<string, string> = { ringing: t("Đang đổ chuông"), active: t("Đang diễn ra"), ended: t("Đã kết thúc"), missed: t("Cuộc gọi nhỡ"), declined: t("Đã từ chối") };
    const result = mode === "search"
      ? api.searchMessages(conversationId, term, request.signal).then(({ messages }) => messages.map((m) => ({ id: m.id, title: m.sender + " · " + date(m.createdAt), text: m.body })))
      : api.callHistory(conversationId, request.signal).then(({ calls }) => calls.map((call) => ({
          id: call.id, title: (call.type === "video" ? t("Cuộc gọi video") : t("Cuộc gọi thoại")) + " · " + call.caller,
          text: [statuses[call.status], date(call.startedAt)].filter(Boolean).join(" · "),
        })));
    setLoading(true);
    setError("");
    setRows([]);
    void result.then((items) => { if (!request.signal.aborted) setRows(items); })
      .catch((err) => { if (!request.signal.aborted) setError(err instanceof Error ? err.message : "Không tải được dữ liệu."); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [conversationId, mode, term, locale, t]);

  const title = mode === "search" ? t("Tìm tin nhắn") : t("Lịch sử cuộc gọi");
  return (
    <dialog ref={dialog} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="w-[calc(100%_-_2rem)] max-w-lg rounded-2xl p-5 backdrop:bg-black/40">
      <header className="mb-4 flex items-center justify-between gap-3">
        <h3 className="font-semibold">{title}</h3>
        <button type="button" onClick={onClose} aria-label={t("Đóng")} className="rounded-lg p-2 hover:bg-slate-100"><X className="h-5 w-5" /></button>
      </header>
      {mode === "search" && <form className="mb-4 flex gap-2" onSubmit={(event) => { event.preventDefault(); setTerm(query.trim()); }}>
        <input aria-label={t("Từ khóa")} value={query} required maxLength={100} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 rounded-xl border px-3 py-2" />
        <button type="submit" className="rounded-xl bg-hen-600 px-4 text-white">{t("Tìm")}</button>
      </form>}
      {loading && <p role="status">{t("Đang tải…")}</p>}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {!loading && !error && (mode === "calls" || term) && !rows.length && <p>{t("Chưa có kết quả.")}</p>}
      <ul className="max-h-[60dvh] divide-y overflow-auto">
        {rows.map((row) => <li key={row.id} className="py-2.5"><p className="text-xs text-slate-500">{row.title}</p><p className="whitespace-pre-wrap break-words text-sm">{row.text}</p></li>)}
      </ul>
    </dialog>
  );
}
