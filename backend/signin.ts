// Member sign-in. A person is who Firebase (or the guest key only their device holds) says they are;
// nothing the client merely claims (email, phone, id) is ever used to open an account.
import crypto from 'crypto';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { Settings } from './models/index.js';

/** Passwords older apps and the web client sent for every account. They never open anything again. */
export const isBuiltInPassword = (p: unknown) => /^(guest|google|phone|facebook|apple|twitter|anonymous)123$/i.test(String(p));

export const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

export class SignInError extends Error {
  constructor(message: string, public status = 401, public code?: string) { super(message); }
}

async function projectId(): Promise<string> {
  if (process.env.FIREBASE_PROJECT_ID) return process.env.FIREBASE_PROJECT_ID;
  // Otherwise the web config saved in Settings, which may be JSON or a pasted JavaScript snippet.
  const s: any = await Settings.findOne({ type: 'admin_settings' }).lean();
  const id = String(s?.firebaseConfig || '').match(/["']?projectId["']?\s*:\s*["'`]([a-z0-9-]+)["'`]/i)?.[1];
  return id && id !== 'your-project-id' ? id : '';
}

/** Checks a Firebase ID token: Google's signature, expiry, and that it was issued for OUR project. */
export async function verifyFirebaseToken(idToken: string) {
  const id = await projectId();
  if (!id) throw new SignInError('Google and phone sign-in are not set up on the server yet', 503, 'SIGNIN_NOT_CONFIGURED');
  // The emulator setting makes the library accept unsigned tokens, so it must never reach a live server.
  if (process.env.NODE_ENV === 'production' && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new SignInError('Sign-in is misconfigured on the server', 503);
  }
  const name = `signin-${id}`;
  const app = getApps().find(a => a.name === name) || initializeApp({ projectId: id }, name);
  try {
    return await getAuth(app).verifyIdToken(idToken);
  } catch (e: any) {
    console.warn('[signin] token refused:', e.code || e.message);
    throw new SignInError('Your sign-in could not be verified. Please try again.');
  }
}

/** Which admin switch controls each Firebase sign-in method. A method not listed here is refused. */
export const PROVIDER_SWITCH: Record<string, string> = {
  'google.com': 'googleLogin', 'apple.com': 'appleLogin', 'facebook.com': 'facebookLogin',
  'twitter.com': 'twitterLogin', phone: 'phoneLogin', anonymous: 'guestLogin',
};
