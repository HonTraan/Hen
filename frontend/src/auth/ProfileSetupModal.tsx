import { usePreferences } from "../components/Preferences";
import { useState } from 'react';
import { api, ApiError } from '../api/apiClient';
import type { UserProfile } from '../types';

export function ProfileSetupModal({
  user,
  onUpdated,
}: {
  user: UserProfile;
  onUpdated: (user: UserProfile) => void;
}) {
  const { t } = usePreferences();
  const [username, setUsername] = useState(user.username ?? '');
  const [displayName, setDisplayName] = useState(user.displayName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateProfile({ username, displayName });
      onUpdated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Không thể cập nhật hồ sơ.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 space-y-4"
      >
        <div>
          <h2 className="text-lg font-bold text-slate-900">{t("Đặt tên người dùng của bạn")}</h2>
          <p className="text-sm text-slate-500 mt-1">
            {t("Bạn bè sẽ tìm thấy bạn trên Hẹn qua tên người dùng này.")}
          </p>
        </div>

        {error && (
          <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-800">
            {error}
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">{t("Tên hiển thị")}</label>
          <input
            type="text"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-hen-500/30 focus:border-hen-600"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">{t("Tên người dùng")}</label>
          <div className="flex items-center rounded-xl border border-slate-300 focus-within:ring-2 focus-within:ring-hen-500/30 focus-within:border-hen-600 px-3">
            <span className="text-slate-400 text-sm mr-1">@</span>
            <input
              type="text"
              required
              pattern="[a-z0-9_]{3,30}"
              value={username}
              onChange={(e) => setUsername(e.target.value.toLowerCase())}
              placeholder="minh_anh_99"
              className="w-full py-2.5 text-sm focus:outline-none"
            />
          </div>
          <p className="text-xs text-slate-400 mt-1">
            {t("Dài 3–30 ký tự, chỉ dùng chữ thường không dấu, số và dấu gạch dưới (_).")}
          </p>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="w-full py-2.5 rounded-xl bg-hen-600 hover:bg-hen-700 disabled:opacity-50 text-white text-sm font-medium transition"
        >
          {saving ? t("Đang lưu...") : t("Lưu và bắt đầu nhắn tin")}
        </button>
      </form>
    </div>
  );
}
