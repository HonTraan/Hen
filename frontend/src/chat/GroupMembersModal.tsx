import { usePreferences } from "../components/Preferences";
import { useEffect, useState } from 'react';
import { Plus, Trash2, UserPlus, X } from 'lucide-react';
import { api, ApiError } from '../api/apiClient';
import type { Conversation, UserProfile } from '../types';

export function GroupMembersModal({
  conversation,
  currentUserId,
  onClose,
  onChanged,
  onOpenProfile,
}: {
  conversation: Conversation;
  currentUserId: string;
  onClose: () => void;
  onOpenProfile: (id: string) => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = usePreferences();
  const isOwner = conversation.ownerId === currentUserId;
  const [inviteLink, setInviteLink] = useState("");
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<UserProfile[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q || !isOwner) {
      setCandidates([]);
      return;
    }
    const t = window.setTimeout(async () => {
      const res = await api.searchUsers(q);
      const existing = new Set(conversation.members.map((m) => m.id));
      setCandidates(res.users.filter((u) => !existing.has(u.id)));
    }, 200);
    return () => window.clearTimeout(t);
  }, [query, isOwner, conversation.members]);

  async function addMember(userId: string) {
    setError(null);
    try {
      await api.addGroupMembers(conversation.id, [userId]);
      setQuery('');
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể thêm thành viên.');
    }
  }

  async function removeMember(userId: string) {
    setError(null);
    try {
      await api.removeGroupMember(conversation.id, userId);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể xóa thành viên.');
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-slate-900">{t("Thành viên nhóm")}</h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
            {error}
          </div>
        )}

        {isOwner && (
          <div className="space-y-2">
            <button type="button" disabled={creatingInvite} className="rounded-xl border px-3 py-2 text-sm"
              onClick={async () => {
                setCreatingInvite(true);
                setError(null);
                try {
                  const { token } = await api.createGroupInvite(conversation.id);
                  setInviteLink(window.location.origin + window.location.pathname + "#group-invite=" + token);
                } catch (err) { setError(err instanceof Error ? err.message : "Không thể tạo link."); }
                finally { setCreatingInvite(false); }
              }}>{t("Tạo link mời dùng một lần")}</button>
            {inviteLink && <input aria-label={t("Link mời nhóm")} readOnly value={inviteLink} onFocus={(event) => event.target.select()} className="w-full rounded-lg border px-3 py-2 text-sm" />}
            <div className="relative">
              <UserPlus className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("Thêm thành viên theo @username...")}
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-hen-600"
              />
            </div>
            {candidates.length > 0 && (
              <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-36 overflow-y-auto">
                {candidates.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => addMember(u.id)}
                    className="w-full flex items-center justify-between px-3 py-2 hover:bg-slate-50 text-left text-sm"
                  >
                    <span>
                      {u.displayName}{' '}
                      {u.username && <span className="text-xs text-slate-400">@{u.username}</span>}
                    </span>
                    <Plus className="w-4 h-4 text-hen-600" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
          {conversation.members.map((m) => (
            <div key={m.id} className="flex items-center justify-between py-2.5">
              <div>
                <button type="button" className="text-sm font-medium text-slate-900 hover:underline" onClick={() => onOpenProfile(m.id)}>
                  {m.displayName} {m.id === currentUserId ? t("(Bạn)") : ''}
                </button>
                <p className="text-xs text-slate-500">
                  {m.username ? `@${m.username} · ` : ''}
                  {m.role === 'owner' ? t("Chủ nhóm") : t("Thành viên")}
                </p>
              </div>
              {isOwner && m.id !== currentUserId && (
                <button
                  type="button"
                  onClick={() => removeMember(m.id)}
                  title={t("Xóa khỏi nhóm")}
                  className="p-2 rounded-lg text-rose-600 hover:bg-rose-50"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
