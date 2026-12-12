// The one place that decides who somebody is and what may leave the server.
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { User, Admin } from './models/index.js';

export class AuthError extends Error {
  constructor(message: string, public status = 401) { super(message); }
}

/**
 * Turns a token into a live identity. The token only says WHO; whether they still exist, are
 * banned or are an admin is always read from the database, never from the token.
 */
export async function identify(token: string, secret: string) {
  let decoded: any;
  try { decoded = jwt.verify(token, secret); } catch { throw new AuthError('Unauthorized: Token expired or invalid'); }
  const id = decoded?.id;
  if (!id || typeof id !== 'string') throw new AuthError('Unauthorized: Token expired or invalid');

  const admin: any = await Admin.findOne({ id }).lean();
  const account: any = admin || await User.findOne({ id }).lean();
  if (!account) throw new AuthError('Unauthorized: Account no longer exists');
  // iat is in whole seconds, so compare at that precision.
  if (account.sessionsRevokedAt && (decoded.iat || 0) < Math.floor(new Date(account.sessionsRevokedAt).getTime() / 1000)) {
    throw new AuthError('Unauthorized: Signed out. Please log in again.');
  }
  if (account.isBanned || account.disabled) throw new AuthError('This account has been suspended', 403);
  return { id, username: account.username, role: admin ? 'admin' : account.role || 'user', isAdminAccount: !!admin };
}

export const bearer = (req: any): string => {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : '';
};

// ---------- what may leave the server ----------

// Any field whose name looks like a credential. Public identifiers that merely look like one are listed.
const SECRET_NAME = /secret|passw|(^|[a-z])pass$|passhash|passwordhash|smtp|serviceaccount|privatekey|salt|saltkey|authtoken|apikey|appkey|accesskey|accesstoken|fcmtoken|licensekey|purchasecode|keyid$/i;
const PUBLIC_NAMES = new Set(['razorpayKeyId', 'recaptchaSiteKey']);
export const isSecretName = (name: string) => SECRET_NAME.test(name) && !PUBLIC_NAMES.has(name);

/** Settings as any visitor or the mobile app may see them. */
export function publicSettings(settings: any) {
  const s = settings?.toObject ? settings.toObject() : { ...(settings || {}) };
  for (const key of Object.keys(s)) {
    // Mail templates, TURN credentials and storage config are server-side only.
    if (isSecretName(key) || /^template|^twilio|^xirsys|^metered|^gcp|^b2|^s3|^do[A-Z]|^bunny/.test(key)) delete s[key];
  }
  return s;
}

/** Deep copy with every credential replaced, for admin data browsing, exports and the audit log. */
export function maskSecrets(value: any): any {
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (!value || typeof value !== 'object' || value instanceof Date || value._bsontype) return value;
  const out: any = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = isSecretName(k) && v ? '••••••' : maskSecrets(v);
  }
  return out;
}

/** What one member may see about another. */
export const publicUser = (u: any) => ({
  id: u.id, name: u.name, username: u.username, avatar: u.avatar, gender: u.gender, age: u.age,
  country: u.country, countryCode: u.countryCode, bio: u.bio, interests: u.interests,
  isOnline: u.isOnline, isDemo: u.isDemo, videoUrl: u.videoUrl, likesCount: u.likesCount || 0,
  isPhotoVerified: u.isPhotoVerified, vipExpiry: u.vipExpiry,
});

/** A member's own account, as sent back to them. */
export function selfUser(u: any) {
  const o = u?.toObject ? u.toObject() : { ...u };
  delete o.passwordHash;
  delete o.guestSecretHash;
  return o;
}

/** A full account for the admin screens: everything except credentials. */
export function adminUser(u: any) {
  const o = u?.toObject ? u.toObject() : { ...u };
  delete o.passwordHash;
  delete o.guestSecretHash;
  delete o.fcmToken;
  return o;
}

// ---------- account removal ----------

/** Removes a member and the records that belong to them. Money records are kept for accounting. */
export async function deleteUserCascade(models: any, userId: string) {
  const { User, Swipe, Match, Message, History, Notification, Report, Verification } = models;
  const user: any = await User.findOne({ id: userId });
  if (!user) return false;
  const files = [user.avatar, ...(user.photos || [])].filter((p: any) => typeof p === 'string' && p.startsWith('/images/users/'));
  const root = path.join(process.cwd(), 'public', 'images', 'users');
  for (const file of new Set<string>(files)) {
    const full = path.join(process.cwd(), 'public', file.split('?')[0]);
    // The path comes from a user-editable field: never leave the uploads folder, never remove a shared file.
    if (path.dirname(full) !== root || !fs.existsSync(full)) continue;
    if (await User.exists({ id: { $ne: userId }, $or: [{ avatar: file }, { photos: file }] })) continue;
    fs.unlinkSync(full);
  }
  const selfieDir = process.env.SELFIE_DIR || path.resolve(process.cwd(), '..', 'searchincity-private', 'selfies');
  for (const v of await Verification.find({ userId })) {
    if (v.fileName) fs.rmSync(path.join(selfieDir, path.basename(v.fileName)), { force: true });
  }
  await Promise.all([
    Swipe.deleteMany({ $or: [{ userId }, { targetId: userId }] }),
    Match.deleteMany({ users: userId }),
    Message.deleteMany({ $or: [{ senderId: userId }, { receiverId: userId }] }),
    History.deleteMany({ $or: [{ userId }, { partnerId: userId }] }),
    Notification.deleteMany({ $or: [{ userId }, { fromUserId: userId }] }),
    Report.deleteMany({ $or: [{ reporterId: userId }, { reportedUserId: userId }] }),
    Verification.deleteMany({ userId }),
    User.updateMany({ $or: [{ followers: userId }, { following: userId }, { blockedUsers: userId }] },
      { $pull: { followers: userId, following: userId, blockedUsers: userId } }),
  ]);
  await User.deleteOne({ id: userId });
  return true;
}

// ---------- gifts ----------

/**
 * Charges the sender and credits the receiver, once, atomically. The amount must be the price of
 * a gift that exists: the client is never trusted to name its own number.
 */
export async function chargeGift(models: any, senderId: string, receiverId: string, amount: any) {
  const { User, Gift, Settings } = models;
  const cost = Number(amount);
  if (!Number.isInteger(cost) || cost <= 0 || !(await Gift.exists({ price: cost }))) return { ok: false, error: 'Unknown gift' };
  if (senderId === receiverId) return { ok: false, error: 'You cannot send a gift to yourself' };
  const settings: any = await Settings.findOne({ type: 'admin_settings' }).lean();
  if (settings?.giftsEnabled === false) return { ok: false, error: 'Gifts are switched off' };
  if (!(await User.exists({ id: receiverId }))) return { ok: false, error: 'Receiver not found' };
  const sender = await User.findOneAndUpdate({ id: senderId, gems: { $gte: cost } }, { $inc: { gems: -cost } });
  if (!sender) return { ok: false, error: 'Not enough gems to send this gift' };
  const commission = Math.min(100, Math.max(0, Number(settings?.giftCommissionPercentage) || 0));
  await User.updateOne({ id: receiverId }, { $inc: { earnedGems: Math.floor(cost * (1 - commission / 100)) } });
  return { ok: true as const, cost };
}
