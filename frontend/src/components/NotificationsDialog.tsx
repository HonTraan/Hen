import { usePreferences } from "../components/Preferences";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/apiClient";

export function NotificationsDialog({ onClose }: { onClose: () => void }) {
  const { t, locale } = usePreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<Awaited<ReturnType<typeof api.listNotifications>>["notifications"] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    const request = new AbortController();
    element?.showModal();
    void api.listNotifications(request.signal).then(({ notifications }) => setItems(notifications))
      .catch(() => { if (!request.signal.aborted) setError(t("Không tải được thông báo.")); });
    return () => { request.abort(); element?.close(); };
  }, []);

  async function markRead() {
    if (!items?.length) return;
    setSaving(true);
    try { await api.markNotificationsRead(items[0].id); setItems(items.map((item) => ({ ...item, read: true }))); }
    catch { setError(t("Không thể cập nhật trạng thái đã đọc.")); }
    finally { setSaving(false); }
  }

  return (
    <dialog ref={dialog} aria-label={t("Thông báo")} className="w-[calc(100%_-_2rem)] max-w-lg rounded-2xl p-5 backdrop:bg-black/40"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="mb-4 flex items-center justify-between gap-3">
        <h2 className="font-semibold">{t("Thông báo")}</h2>
        <button type="button" onClick={onClose} className="rounded-lg border px-3 py-1 text-sm">{t("Đóng")}</button>
      </header>
      {items?.some((item) => !item.read) && <button type="button" disabled={saving} onClick={() => void markRead()} className="mb-3 text-sm text-hen-700">{t("Đánh dấu đã đọc")}</button>}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {!error && !items && <p role="status">{t("Đang tải…")}</p>}
      {items?.length === 0 && <p>{t("Chưa có thông báo.")}</p>}
      <ul className="max-h-[60dvh] divide-y overflow-auto">
        {items?.map((item) => <li key={item.id} className="py-2.5">
          <p className={item.read ? "text-sm" : "text-sm font-semibold"}>{item.message}</p>
          <p className="text-xs text-slate-500">{new Date(item.createdAt).toLocaleString(locale)}</p>
        </li>)}
      </ul>
    </dialog>
  );
}
