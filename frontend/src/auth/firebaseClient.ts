import { getApps, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  FacebookAuthProvider,
  getAuth,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId,
);

export const isDevAuthBypassEnabled = import.meta.env.VITE_DEV_AUTH_BYPASS === 'true';

function getFirebaseAuth() {
  if (!isFirebaseConfigured) {
    throw new Error('Firebase Web SDK chưa được cấu hình trong biến môi trường.');
  }
  const app = getApps()[0] ?? initializeApp(firebaseConfig);
  return getAuth(app);
}

export async function signInWithFirebaseProvider(provider: 'google' | 'facebook'): Promise<string> {
  const auth = getFirebaseAuth();
  const authProvider =
    provider === 'google' ? new GoogleAuthProvider() : new FacebookAuthProvider();
  const credential = await signInWithPopup(auth, authProvider);
  return await credential.user.getIdToken();
}

export async function authenticateWithPassword(identifier: string, password: string, register: boolean): Promise<string> {
  const auth = getFirebaseAuth();
  // Firebase requires an email-shaped identifier even for username-only accounts.
  const email = !register && identifier.includes("@") ? identifier : identifier.toLowerCase() + "@accounts.hen.invalid";
  const credential = register
    ? await createUserWithEmailAndPassword(auth, email, password)
    : await signInWithEmailAndPassword(auth, email, password);
  return credential.user.getIdToken();
}

export async function signOutFirebaseIfConfigured(): Promise<void> {
  if (!isFirebaseConfigured) return;
  try {
    await signOut(getFirebaseAuth());
  } catch {
    // Ignore client sign-out error
  }
}
