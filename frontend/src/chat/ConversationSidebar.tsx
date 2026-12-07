import { usePreferences } from "../components/Preferences";
import { Bell, KeyRound, LogOut, MessageSquarePlus, Phone, Users, WifiOff } from 'lucide-react';
import { AvatarBadge } from '../components/AvatarBadge';
import type { Conversation, UserProfile } from '../types';

export function ConversationSidebar({
  user,
  conversations,
  activeConvId,
  sseStatus,
  hiddenOnMobile,
  onSelectConversation,
  onOpenFindUser,
  onOpenCreateGroup,
  onOpenInvites,
  onOpenProfile,
  onOpenNotifications,
  onLogout,
}: {
  user: UserProfile;
  conversations: Conversation[];
  activeConvId: string | null;
  sseStatus: 'connected' | 'reconnecting';
  hiddenOnMobile: boolean;
  onSelectConversation: (id: string) => void;
  onOpenFindUser: () => void;
  onOpenCreateGroup: () => void;
  onOpenProfile: () => void;
  onOpenInvites: () => void;
  onOpenNotifications: () => void;
  onLogout: () => void;
}) {
  const { t, locale } = usePreferences();
  return (
    <aside
      className={`${
        hiddenOnMobile ? 'hidden md:flex' : 'flex'
      } w-full md:w-[340px] shrink-0 flex-col bg-white border-r border-slate-200 h-full`}
    >
      <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
        <button type="button" onClick={onOpenProfile} aria-label={t("Hồ sơ & Cài đặt")} title={t("Hồ sơ & Cài đặt")} className="min-w-0 rounded-lg text-left hover:bg-slate-50 flex items-center gap-2.5">
          <AvatarBadge name={user.displayName} src={user.avatarUrl} size="sm" />
          <div className="min-w-0">
            <p className="font-semibold text-sm truncate">{user.displayName}</p>
            <p className="text-xs text-slate-500 truncate">
              {user.username ? `@${user.username}` : t("Chưa đặt username")}
            </p>
          </div>
        </button>

        <div className="flex items-center gap-1">
          <button type="button" onClick={onOpenNotifications} aria-label={t("Thông báo")} title={t("Thông báo")} className="rounded-xl p-2 text-slate-600 hover:bg-slate-100"><Bell className="h-4 w-4" /></button>
          <button
            type="button"
            onClick={onOpenInvites}
            title={t("Thêm bạn bằng mã mời")}
            className="p-2 rounded-xl hover:bg-slate-100 text-slate-600"
          >
            <KeyRound className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onLogout}
            title={t("Đăng xuất")}
            className="p-2 rounded-xl hover:bg-rose-50 text-slate-600 hover:text-rose-600"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="p-3 grid grid-cols-2 gap-2 border-b border-slate-100">
        <button
          type="button"
          onClick={onOpenFindUser}
          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-hen-50 hover:bg-hen-100 text-hen-700 text-xs font-semibold transition"
        >
          <MessageSquarePlus className="w-4 h-4" />
          {t("Nhắn riêng")}
        </button>
        <button
          type="button"
          onClick={onOpenCreateGroup}
          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition"
        >
          <Users className="w-4 h-4" />
          {t("Tạo nhóm")}
        </button>
      </div>

      {sseStatus === 'reconnecting' && (
        <div className="mx-3 mt-2 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          {t("Mất kết nối, đang đồng bộ lại...")}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {conversations.length === 0 && (
          <div className="text-center text-xs text-slate-400 py-10 px-4">
            {t("Chưa có cuộc trò chuyện nào. Hãy tìm bạn theo @username hoặc tạo nhóm mới.")}
          </div>
        )}

        {conversations.map((conv) => {
          const peer =
            conv.kind === 'direct'
              ? conv.members.find((m) => m.id !== user.id) ?? conv.members[0]
              : null;
          const name =
            conv.kind === 'group' ? conv.title || t("Nhóm chat") : peer?.displayName || t("Trò chuyện");
          const selected = conv.id === activeConvId;

          return (
            <button
              key={conv.id}
              type="button"
              onClick={() => onSelectConversation(conv.id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl text-left transition ${
                selected ? 'bg-hen-50' : 'hover:bg-slate-50'
              }`}
            >
              <AvatarBadge name={name} />

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-sm text-slate-900 truncate">{name}</span>
                  {conv.lastMessage && (
                    <span className="text-[11px] text-slate-400 shrink-0">
                      {new Date(conv.lastMessage.createdAt).toLocaleTimeString(locale, {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 mt-0.5">
                  <p className="text-xs text-slate-500 truncate">
                    {conv.lastMessage
                      ? conv.lastMessage.kind === 'image'
                        ? `${conv.lastMessage.senderDisplayName}: [Hình ảnh]`
                        : conv.lastMessage.body
                      : t("Chưa có tin nhắn")}
                  </p>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {conv.activeCall && (
                      <span className="p-1 rounded-full bg-emerald-100 text-emerald-700">
                        <Phone className="w-3 h-3" />
                      </span>
                    )}
                    {conv.unreadCount > 0 && (
                      <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-rose-600 text-white text-[11px] font-semibold flex items-center justify-center">
                        {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
