import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { api } from "../api/apiClient";
import type { UserProfile } from "../types";
import { AvatarBadge } from "./AvatarBadge";
import { PreferenceFields, usePreferences } from "./Preferences";

export function ProfileDialog({ user, targetId, onClose, onUpdated, onMessage }: {
  user: UserProfile; targetId: string; onClose: () => void;
  onUpdated: (user: UserProfile) => void; onMessage: (id: string) => Promise<void>;
}) {
  const { t } = usePreferences();
  const own = user.id === targetId;
  const title = own ? t("Hồ sơ & Cài đặt") : t("Hồ sơ cá nhân");
  const dialog = useRef<HTMLDialogElement>(null);
  const [profile, setProfile] = useState<Awaited<ReturnType<typeof api.getProfile>>["profile"] | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void api.getProfile(targetId, controller.signal).then(({ profile }) => {
      if (!controller.signal.aborted) setProfile(profile);
    }).catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [targetId]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile || busy) return;
    setBusy(true); setError(""); setSaved(false);
    try {
      const { user: updated } = await api.updateProfile({ displayName: profile.displayName,
        username: profile.username ?? "", bio: profile.bio, avatarUrl: profile.avatarUrl?.trim() || null });
      onUpdated(updated);
      setSaved(true);
    } catch (err) { setError(err instanceof Error ? err.message : "Không thể lưu hồ sơ."); }
    finally { setBusy(false); }
  }

  return <dialog ref={dialog} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}
    className="hen-dialog max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-md rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 backdrop:bg-black/45">
    <header className="mb-4 flex items-center justify-between gap-3">
      <h2 className="font-semibold">{title}</h2>
      <button type="button" aria-label={t("Đóng")} onClick={onClose} className="rounded-lg p-2 hover:bg-slate-100"><X className="h-5 w-5" /></button>
    </header>
    {own && <PreferenceFields />}
    {error && <p role="alert" className="my-2 text-sm text-rose-700">{t(error)}</p>}
    {saved && <p role="status" className="my-2 text-sm text-hen-700">{t("Đã lưu hồ sơ.")}</p>}
    {!profile && !error && <p role="status" className="mt-4 text-sm">{t("Đang tải…")}</p>}
    {profile && <div className="mt-4 space-y-4">
      <div className="flex items-center gap-3">
        <AvatarBadge name={profile.displayName} src={profile.avatarUrl} size="lg" />
        <div className="min-w-0 break-words"><p className="font-semibold">{profile.displayName}</p>
          {profile.username && <p className="text-sm text-slate-500">@{profile.username}</p>}</div>
      </div>
      {own ? <form onSubmit={save} className="space-y-3">
        <label className="grid gap-1 text-sm">{t("Tên hiển thị")}<input required maxLength={80} className="rounded-lg border border-slate-300 px-3 py-2"
          value={profile.displayName} onChange={(e) => setProfile({ ...profile, displayName: e.target.value })} /></label>
        <label className="grid gap-1 text-sm">{t("Tên hồ sơ công khai")}<input required pattern="[a-z0-9_]{3,30}" className="rounded-lg border border-slate-300 px-3 py-2"
          value={profile.username ?? ""} onChange={(e) => setProfile({ ...profile, username: e.target.value.toLowerCase() })} /></label>
        <p className="text-xs text-slate-500">{t("Tên này dùng để bạn bè tìm bạn và không đổi tên đăng nhập.")}</p>
        <label className="grid gap-1 text-sm">{t("Link ảnh đại diện HTTPS")}<input type="url" maxLength={2048} className="rounded-lg border border-slate-300 px-3 py-2"
          value={profile.avatarUrl ?? ""} onChange={(e) => setProfile({ ...profile, avatarUrl: e.target.value })} /></label>
        <label className="grid gap-1 text-sm">{t("Giới thiệu")}<textarea rows={2} maxLength={200} className="resize-y rounded-lg border border-slate-300 px-3 py-2"
          value={profile.bio} onChange={(e) => setProfile({ ...profile, bio: e.target.value })} /></label>
        {profile.email && <p className="break-all text-xs text-slate-500">{t("Email riêng tư")} · {profile.email}</p>}
        <button disabled={busy} className="w-full rounded-xl bg-hen-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{t(busy ? "Đang lưu…" : "Lưu hồ sơ")}</button>
      </form> : <>
        <p className="whitespace-pre-wrap break-words text-sm">{profile.bio || t("Chưa có giới thiệu.")}</p>
        <button type="button" disabled={busy} className="w-full rounded-xl bg-hen-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
          onClick={async () => { setBusy(true); setError(""); try { await onMessage(targetId); }
            catch (err) { setError(err instanceof Error ? err.message : "Không thể mở cuộc trò chuyện."); } finally { setBusy(false); } }}>
          {t("Nhắn riêng")}
        </button>
      </>}
    </div>}
  </dialog>;
}
