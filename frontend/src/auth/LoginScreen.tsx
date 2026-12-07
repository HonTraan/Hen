import { PreferenceFields, usePreferences } from '../components/Preferences';
import { useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../api/apiClient';
import type { UserProfile } from '../types';
import {
  authenticateWithPassword,
  isDevAuthBypassEnabled,
  isFirebaseConfigured,
  signInWithFirebaseProvider,
} from './firebaseClient';

interface LoginScreenProps {
  notice?: string | null;
  onAuthenticated: (user: UserProfile) => void;
}

export function LoginScreen({ notice, onAuthenticated }: LoginScreenProps) {
  const { t } = usePreferences();
  const [identifier, setIdentifier] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [password, setPassword] = useState('');
  const [register, setRegister] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devName, setDevName] = useState('Minh Anh');

  async function submitToken(idToken: string, email?: string) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.createSession(idToken, email);
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(t("Không thể đăng nhập lúc này. Vui lòng thử lại."));
      }
    } finally {
      setLoading(false);
    }
  }

  async function handlePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const username = identifier.trim().toLowerCase();
    if (register && !/^[a-z0-9_]{3,30}$/.test(username)) {
      setError(t("Tên đăng nhập cần từ 3 đến 30 ký tự, gồm chữ cái, chữ số hoặc dấu gạch dưới."));
      return;
    }
    if (register && password !== confirmPassword) {
      setError(t("Mật khẩu nhập lại không khớp."));
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await submitToken(
        await authenticateWithPassword(identifier.trim(), password, register),
        register ? contactEmail.trim() || undefined : undefined,
      );
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const messages: Record<string, string> = {
        'auth/invalid-credential': t("Tên đăng nhập hoặc mật khẩu không đúng."),
        'auth/email-already-in-use': t("Tên đăng nhập này đã được sử dụng."),
        'auth/weak-password': t("Mật khẩu chưa đáp ứng yêu cầu bảo mật."),
        'auth/operation-not-allowed': 'Phương thức Email/Password chưa được bật trong Firebase.',
      };
      setError((code && messages[code]) || t("Không thể đăng nhập hoặc đăng ký. Vui lòng thử lại."));
      setLoading(false);
    }
  }

  async function handleOAuth(provider: 'google' | 'facebook') {
    setLoading(true);
    setError(null);
    try {
      const idToken = await signInWithFirebaseProvider(provider);
      await submitToken(idToken);
    } catch (err) {
      setLoading(false);
      setError(err instanceof Error ? err.message : 'Đăng nhập bị hủy hoặc thất bại.');
    }
  }

  async function handleDevLogin(provider: 'google' | 'facebook') {
    const slug = devName.trim().toLowerCase().replace(/[^a-z0-9]/g, '') || 'user1';
    const token = `dev:dev-${slug}:${provider}:${devName.trim()}:${slug}@hen.local`;
    await submitToken(token);
  }

  return (
    <div className="min-h-full flex items-center justify-center px-4 py-10 bg-[#F4F6F9]">
      <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200/90 shadow-sm p-7 sm:p-9">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-xl bg-hen-600 text-white flex items-center justify-center font-bold text-xl tracking-tight">
            H
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Hẹn</h1>
            <p className="text-sm text-slate-500">{t("Nhắn tin & gọi nhóm riêng tư")}</p>
          </div>
        </div>

        <div className="mb-5"><PreferenceFields /></div>

        {notice && (
          <div className="mb-4 rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-sm text-amber-900">
            {notice}
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-sm text-rose-800">
            {error}
          </div>
        )}

        <form onSubmit={handlePassword} className="mb-5 space-y-3">
          <label className="block text-sm font-medium text-slate-700">
            {register ? t("Tên đăng nhập") : t("Tên đăng nhập hoặc email cũ")}
            <input required type="text" autoComplete="username" autoCapitalize="none" value={identifier} onChange={(e) => setIdentifier(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5" />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            {t("Mật khẩu")}
            <input required type="password" minLength={register ? 6 : undefined} autoComplete={register ? "new-password" : "current-password"}
              value={password} onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5" />
          </label>
          {register && (
            <>
              <label className="block text-sm font-medium text-slate-700">
                {t("Nhập lại mật khẩu")}
                <input required type="password" autoComplete="new-password" value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5" />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                {t("Email liên hệ (không bắt buộc)")}
                <input type="email" autoComplete="email" maxLength={254} value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5" />
              </label>
            </>
          )}
          <button type="submit" disabled={loading || !isFirebaseConfigured}
            className="w-full rounded-xl bg-hen-600 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">
            {register ? t("Đăng ký") : t("Đăng nhập")}
          </button>
          <button type="button" disabled={loading} onClick={() => { setRegister(!register); setPassword(""); setConfirmPassword(""); setError(null); }}
            className="w-full text-sm font-medium text-hen-700">
            {register ? t("Đã có tài khoản? Đăng nhập") : t("Chưa có tài khoản? Đăng ký")}
          </button>
        </form>

        <div className="space-y-3">
            <button
              type="button"
              disabled={loading || !isFirebaseConfigured}
              onClick={() => handleOAuth('google')}
              className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 font-medium text-sm transition"
            >
              <span className="w-5 h-5 rounded-full bg-slate-100 flex items-center justify-center text-xs font-bold text-slate-700">
                G
              </span>
              {t("Tiếp tục với Google")}
            </button>

            <button
              type="button"
              disabled={loading || !isFirebaseConfigured}
              onClick={() => handleOAuth('facebook')}
              className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 rounded-xl bg-[#1877F2] hover:bg-[#166FE5] disabled:opacity-50 text-white font-medium text-sm transition"
            >
              <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center text-xs font-bold">
                f
              </span>
              {t("Tiếp tục với Facebook")}
            </button>

            {!isFirebaseConfigured && !isDevAuthBypassEnabled && (
              <p className="text-xs text-slate-500 text-center pt-1">
                Chưa cấu hình khóa Firebase Web SDK trong file{' '}
                <code className="bg-slate-100 px-1 rounded">frontend/.env</code>.
              </p>
            )}
        </div>

        {isDevAuthBypassEnabled && (
          <div className="mt-6 pt-5 border-t border-slate-200 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
              <ShieldCheck className="w-4 h-4 text-hen-600" />
              Chế độ thử nghiệm cục bộ (VITE_DEV_AUTH_BYPASS)
            </div>
            <input
              type="text"
              value={devName}
              onChange={(e) => setDevName(e.target.value)}
              placeholder="Tên tài khoản thử"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={() => handleDevLogin('google')}
                className="py-2 px-3 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-medium"
              >
                Vào nhanh (Google)
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => handleDevLogin('facebook')}
                className="py-2 px-3 rounded-lg bg-hen-600 hover:bg-hen-700 text-white text-xs font-medium"
              >
                Vào nhanh (Facebook)
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
