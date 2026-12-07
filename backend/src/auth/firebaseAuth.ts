import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { AppConfig } from '../config/env.js';

export interface VerifiedFirebaseIdentity {
  firebaseUid: string;
  provider: 'google' | 'facebook' | 'password' | 'dev';
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
}

export interface FirebaseTokenVerifier {
  verifyIdToken(idToken: string): Promise<VerifiedFirebaseIdentity>;
}

function mapProvider(rawProvider: string | undefined): 'google' | 'facebook' | 'password' | 'dev' {
  if (rawProvider === 'password') return 'password';
  if (rawProvider === 'google.com') return 'google';
  if (rawProvider === 'facebook.com') return 'facebook';
  throw new Error(`Nhà cung cấp đăng nhập không được hỗ trợ: ${rawProvider ?? 'unknown'}`);
}

export class FirebaseAdminVerifier implements FirebaseTokenVerifier {
  private readonly app: App | null;
  private readonly devBypass: boolean;

  constructor(config: AppConfig) {
    this.devBypass = config.devAuthBypass && config.nodeEnv !== 'production';
    if (config.firebaseProjectId && config.firebaseClientEmail && config.firebasePrivateKey) {
      const existing = getApps()[0];
      this.app =
        existing ??
        initializeApp({
          credential: cert({
            projectId: config.firebaseProjectId,
            clientEmail: config.firebaseClientEmail,
            privateKey: config.firebasePrivateKey,
          }),
        });
    } else {
      this.app = null;
    }
  }

  async verifyIdToken(idToken: string): Promise<VerifiedFirebaseIdentity> {
    if (this.devBypass && idToken.startsWith('dev:')) {
      const [, uid, rawProvider = 'google', displayName = 'Người dùng thử', email = ''] =
        idToken.split(':');
      if (!uid) throw new Error('Dev token thiếu UID');
      const provider =
        rawProvider === 'google' || rawProvider === 'facebook' || rawProvider === 'dev'
          ? rawProvider
          : 'dev';
      return {
        firebaseUid: uid,
        provider,
        email: email || null,
        displayName,
        avatarUrl: null,
      };
    }

    if (!this.app) {
      throw new Error('Firebase Admin SDK chưa được cấu hình trên máy chủ.');
    }

    const decoded = await getAuth(this.app).verifyIdToken(idToken, true);
    const provider = mapProvider(decoded.firebase?.sign_in_provider);
    return {
      firebaseUid: decoded.uid,
      provider,
      email: decoded.email ?? null,
      displayName: decoded.name || decoded.email?.split('@')[0] || 'Thành viên Hẹn',
      avatarUrl: decoded.picture ?? null,
    };
  }
}
