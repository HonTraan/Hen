import { usePreferences } from "../components/Preferences";
import { useEffect, useState } from 'react';
import { Copy, Search, X } from 'lucide-react';
import { api, ApiError } from '../api/apiClient';
import type { Conversation, UserProfile } from '../types';

export function FindUserModal({
  onClose,
  onSelectUser,
}: {
  onClose: () => void;
  onSelectUser: (userId: string) => void;
}) {
  const { t } = usePreferences();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.searchUsers(q);
        setResults(res.users);
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-slate-900">{t("Tìm bạn theo tên người dùng")}</h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Nhập @username hoặc tên hiển thị...")}
            className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-hen-600"
          />
        </div>

        <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
          {loading && <p className="text-xs text-slate-400 py-3 text-center">{t("Đang tìm kiếm...")}</p>}
          {!loading && query.trim() && results.length === 0 && (
            <p className="text-xs text-slate-400 py-3 text-center">{t("Không tìm thấy người dùng phù hợp.")}</p>
          )}
          {results.map((u) => (
            <button
              key={u.id}
              type="button"
              onClick={() => onSelectUser(u.id)}
              className="w-full flex items-center justify-between py-2.5 px-2 hover:bg-slate-50 rounded-xl text-left"
            >
              <div>
                <p className="text-sm font-medium text-slate-900">{u.displayName}</p>
                <p className="text-xs text-slate-500">
                  {u.username ? `@${u.username}` : t("Chưa đặt username")}
                </p>
              </div>
              <span className="text-xs text-hen-600 font-medium">{t("Nhắn tin")}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function CreateGroupModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (conv: Conversation) => void;
}) {
  const { t } = usePreferences();
  const [title, setTitle] = useState('');
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<UserProfile[]>([]);
  const [selected, setSelected] = useState<UserProfile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setCandidates([]);
      return;
    }
    const t = window.setTimeout(async () => {
      const res = await api.searchUsers(q);
      setCandidates(res.users);
    }, 200);
    return () => window.clearTimeout(t);
  }, [query]);

  function toggleUser(u: UserProfile) {
    setSelected((prev) =>
      prev.some((x) => x.id === u.id) ? prev.filter((x) => x.id !== u.id) : [...prev, u],
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.createGroupConversation(
        title.trim(),
        selected.map((u) => u.id),
      );
      onCreated(res.conversation);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể tạo nhóm.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-slate-900">{t("Tạo nhóm trò chuyện")}</h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
            {error}
          </div>
        )}

        <input
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t("Tên nhóm (vd: Nhóm đồ án K65)")}
          className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-hen-600"
        />

        {selected.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {selected.map((u) => (
              <span
                key={u.id}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-hen-50 text-hen-700 text-xs font-medium"
              >
                {u.displayName}
                <button type="button" onClick={() => toggleUser(u)}>
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("Tìm thành viên theo @username...")}
          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none"
        />

        <div className="max-h-44 overflow-y-auto divide-y divide-slate-100">
          {candidates.map((u) => {
            const picked = selected.some((x) => x.id === u.id);
            return (
              <button
                key={u.id}
                type="button"
                onClick={() => toggleUser(u)}
                className="w-full flex items-center justify-between py-2 px-2 hover:bg-slate-50 rounded-lg text-left"
              >
                <div>
                  <p className="text-sm font-medium">{u.displayName}</p>
                  {u.username && <p className="text-xs text-slate-500">@{u.username}</p>}
                </div>
                <span className={`text-xs font-medium ${picked ? 'text-rose-600' : 'text-hen-600'}`}>
                  {picked ? t("Bỏ chọn") : t("Thêm")}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="submit"
          disabled={saving || !title.trim()}
          className="w-full py-2.5 rounded-xl bg-hen-600 hover:bg-hen-700 disabled:opacity-50 text-white text-sm font-medium"
        >
          {saving ? 'Đang tạo nhóm...' : t("Tạo nhóm")}
        </button>
      </form>
    </div>
  );
}

export function InvitesModal({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const { t, locale } = usePreferences();
  const [invites, setInvites] = useState<
    Array<{ id: string; code: string; note: string | null; used: boolean; expiresAt: string }>
  >([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  async function handleRedeem() {
    setError('');
    setRedeeming(true);
    try {
      const { conversation } = await api.redeemInvite(code.trim());
      onAdded(conversation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể thêm bạn.');
    } finally {
      setRedeeming(false);
    }
  }
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  useEffect(() => {
    void api.listInvites().then((res) => setInvites(res.invites));
  }, []);

  async function handleCreate() {
    const res = await api.createInvite();
    setInvites((prev) => [{ ...res.invite, used: false }, ...prev]);
  }

  async function copyCode(code: string) {
    await navigator.clipboard.writeText(code);
    setCopiedCode(code);
    window.setTimeout(() => setCopiedCode(null), 1500);
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-slate-900">{t("Thêm bạn bằng mã mời")}</h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void handleRedeem(); }}>
          <input aria-label={t("Mã mời của bạn bè")} placeholder={t("Nhập mã của bạn bè")} value={code} minLength={6} maxLength={64}
            required onChange={(event) => setCode(event.target.value)} className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-sm" />
          <button type="submit" disabled={redeeming} className="rounded-xl bg-hen-600 px-3 py-2 text-sm text-white disabled:opacity-50">{t("Thêm bạn")}</button>
        </form>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <button
          type="button"
          onClick={handleCreate}
          className="w-full py-2.5 rounded-xl bg-hen-600 hover:bg-hen-700 text-white text-sm font-medium"
        >
          {t("Tạo mã mời mới (dùng 1 lần)")}
        </button>

        <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
          {invites.map((inv) => (
            <div key={inv.id} className="py-2.5 flex items-center justify-between gap-2">
              <div>
                <p className="text-sm font-mono font-semibold text-slate-900">{inv.code}</p>
                <p className="text-xs text-slate-500">
                  {inv.used ? t("Đã sử dụng") : t("Chưa dùng")} · HSD{' '}
                  {new Date(inv.expiresAt).toLocaleDateString(locale)}
                </p>
              </div>
              {!inv.used && (
                <button
                  type="button"
                  onClick={() => copyCode(inv.code)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs flex items-center gap-1"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedCode === inv.code ? t("Đã chép") : t("Chép")}
                </button>
              )}
            </div>
          ))}
          {invites.length === 0 && (
            <p className="text-xs text-slate-400 text-center py-4">{t("Bạn chưa tạo mã mời nào.")}</p>
          )}
        </div>
      </div>
    </div>
  );
}
