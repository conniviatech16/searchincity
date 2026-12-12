// "See everything, control everything" APIs for the admin panel. Every route here sits behind the
// single /api/admin gate in server.ts, so only a live admin account reaches it.
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { adminUser, maskSecrets, deleteUserCascade } from '../security.js';
import { getControls, saveControls, CONTROL_FIELDS } from '../controls.js';
import { isBuiltInPassword } from '../signin.js';

/** Writes down every change an admin makes (not reads). */
export const auditTrail = (AuditLog: any) => (req: any, res: any, next: any) => {
  if (req.method === 'GET') return next();
  // Taken now: Express rewrites req.path and routes may edit the body before the response ends.
  const action = `${req.method} ${req.path}`;
  const body = req.body && typeof req.body === 'object' ? { ...req.body } : undefined;
  res.on('finish', () => {
    let details: any = maskSecrets(body ?? req.body);
    const text = JSON.stringify(details ?? {});
    if (text.length > 2000) details = { fields: Object.keys(details || {}) };
    AuditLog.create({
      adminId: req.user?.id, adminName: req.user?.username, action,
      target: action.split('/')[2], details, status: res.statusCode, ip: req.ip,
    }).catch((e: any) => console.error('[audit]', e.message));
  });
  next();
};

// Everything stored by the app. `search` lists the text fields the search box looks through.
const SETS: { key: string; model: string; label: string; time: string; search: string[] }[] = [
  { key: 'users', model: 'User', label: 'Users', time: 'createdAt', search: ['id', 'username', 'name', 'email', 'phone', 'country'] },
  { key: 'swipes', model: 'Swipe', label: 'Swipes', time: 'createdAt', search: ['userId', 'targetId', 'action'] },
  { key: 'matches', model: 'Match', label: 'Matches', time: 'createdAt', search: ['id', 'users', 'lastMessage'] },
  { key: 'messages', model: 'Message', label: 'Messages', time: 'timestamp', search: ['senderId', 'receiverId', 'text'] },
  { key: 'histories', model: 'History', label: 'Video calls & views', time: 'timestamp', search: ['userId', 'partnerId', 'partnerName', 'type'] },
  { key: 'notifications', model: 'Notification', label: 'Notifications', time: 'timestamp', search: ['userId', 'fromUserId', 'type', 'title'] },
  { key: 'reports', model: 'Report', label: 'Reports', time: 'timestamp', search: ['reporterId', 'reportedUserId', 'reportedUserName', 'reason', 'status'] },
  { key: 'verifications', model: 'Verification', label: 'Selfie checks', time: 'createdAt', search: ['userId', 'status', 'reason'] },
  { key: 'purchases', model: 'Purchase', label: 'Purchases', time: 'createdAt', search: ['id', 'userId', 'username', 'packName', 'paymentMethod', 'status', 'providerRef'] },
  { key: 'payment-orders', model: 'PaymentOrder', label: 'Checkout attempts', time: 'createdAt', search: ['id', 'userId', 'gateway', 'packId'] },
  { key: 'withdrawals', model: 'WithdrawalRequest', label: 'Withdrawals', time: 'timestamp', search: ['userId', 'userName', 'paymentMethod', 'status'] },
  { key: 'packs', model: 'Pack', label: 'Gem packs', time: 'createdAt', search: ['id', 'name'] },
  { key: 'vip-plans', model: 'VipPlan', label: 'VIP plans', time: 'createdAt', search: ['id', 'name'] },
  { key: 'gifts', model: 'Gift', label: 'Gifts', time: 'createdAt', search: ['id', 'name'] },
  { key: 'contact-messages', model: 'ContactMessage', label: 'Contact messages', time: 'timestamp', search: ['name', 'email', 'message', 'status'] },
  { key: 'pages', model: 'Page', label: 'Pages', time: 'createdAt', search: ['title', 'slug'] },
  { key: 'admins', model: 'Admin', label: 'Admin accounts', time: 'createdAt', search: ['username', 'name', 'email'] },
  { key: 'settings', model: 'Settings', label: 'Settings & languages', time: '_id', search: ['type', 'siteName', 'code', 'name'] },
  { key: 'audit', model: 'AuditLog', label: 'Admin activity', time: 'createdAt', search: ['adminName', 'action', 'target'] },
];

const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const int = (v: any, fallback: number, max: number) => Math.min(max, Math.max(1, Math.floor(Number(v)) || fallback));
const clean = (v: any) => String(v ?? '').trim();

// A cell that starts like a formula would run when the file is opened in a spreadsheet.
const csvCell = (v: any) => {
  let s = v == null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export default function setup(app: any, io: any, models: any, helpers: any) {
  const { User, Swipe, Match, Message, History, Report, Purchase, PaymentOrder, WithdrawalRequest,
    Verification, Notification, Admin, AuditLog } = models;
  const { authMiddleware, sendPushNotification } = helpers;

  const route = (fn: (req: any, res: any) => Promise<any>) => [authMiddleware, async (req: any, res: any) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    try { await fn(req, res); } catch (e: any) {
      console.error('[admin]', req.method, req.path, e.message);
      res.status(500).json({ error: 'The server could not complete this action' });
    }
  }];

  const namesFor = async (ids: any[]) => {
    const list = await User.find({ id: { $in: [...new Set(ids.filter(Boolean))] } }).select('id name username').lean();
    const admins = await Admin.find({ id: { $in: ids.filter(Boolean) } }).select('id username').lean();
    return Object.fromEntries([...admins, ...list].map((u: any) => [u.id, u.name || u.username]));
  };
  const ID_FIELDS = ['userId', 'targetId', 'senderId', 'receiverId', 'partnerId', 'reporterId', 'reportedUserId', 'fromUserId', 'unmatchedBy'];
  const idsIn = (rows: any[]) => rows.flatMap(r => [...ID_FIELDS.map(f => r[f]), ...(Array.isArray(r.users) ? r.users : [])]);

  // ===================== Data explorer =====================
  const queryFor = (set: typeof SETS[number], q: string, userId: string) => {
    const and: any[] = [];
    if (q) {
      const rx = new RegExp(escapeRx(q.slice(0, 100)), 'i');
      and.push({ $or: set.search.map(f => ({ [f]: rx })) });
    }
    if (userId) {
      const own = set.key === 'users' ? [{ id: userId }] : set.key === 'matches' ? [{ users: userId }] : ID_FIELDS.map(f => ({ [f]: userId }));
      and.push({ $or: own });
    }
    return and.length ? { $and: and } : {};
  };
  // strictQuery is off, so fields a model does not declare are still matched instead of silently dropped.
  const rowsFor = (set: typeof SETS[number], where: any, skip: number, limit: number) =>
    models[set.model].find(where).setOptions({ strictQuery: false }).sort({ [set.time]: -1 }).skip(skip).limit(limit).lean();

  app.get('/api/admin/data', ...route(async (_req, res) => {
    const collections = await Promise.all(SETS.map(async s => ({ key: s.key, label: s.label, count: await models[s.model].countDocuments() })));
    res.json({ collections });
  }));

  app.get('/api/admin/data/:key', ...route(async (req, res) => {
    const set = SETS.find(s => s.key === req.params.key);
    if (!set) return res.status(404).json({ error: 'Unknown data set' });
    const page = int(req.query.page, 1, 100000), limit = int(req.query.limit, 25, 100);
    const where = queryFor(set, clean(req.query.q), clean(req.query.userId));
    const [total, rows] = await Promise.all([
      models[set.model].countDocuments(where).setOptions({ strictQuery: false }),
      rowsFor(set, where, (page - 1) * limit, limit),
    ]);
    res.json({ total, page, pages: Math.max(1, Math.ceil(total / limit)), rows: maskSecrets(rows), names: await namesFor(idsIn(rows)) });
  }));

  const EXPORT_LIMIT = 50000;
  app.get('/api/admin/export/:key', ...route(async (req, res) => {
    const set = SETS.find(s => s.key === req.params.key);
    if (!set) return res.status(404).json({ error: 'Unknown data set' });
    const rows: any[] = maskSecrets(await rowsFor(set, queryFor(set, clean(req.query.q), clean(req.query.userId)), 0, EXPORT_LIMIT));
    const columns = [...new Set(rows.flatMap(r => Object.keys(r)))].filter(c => c !== '__v');
    const csv = [columns.map(csvCell).join(','), ...rows.map(r => columns.map(c => csvCell(c === '_id' ? String(r[c]) : r[c])).join(','))].join('\r\n');
    await AuditLog.create({ adminId: req.user.id, adminName: req.user.username, action: `EXPORT /${set.key}`, target: set.key, details: { rows: rows.length }, status: 200, ip: req.ip });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${set.key}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.setHeader('X-Row-Count', String(rows.length));
    res.send('﻿' + csv);
  }));

  // ===================== Members =====================
  app.get('/api/admin/members', ...route(async (req, res) => {
    const page = int(req.query.page, 1, 100000), limit = int(req.query.limit, 20, 100);
    const filter = clean(req.query.filter) || 'all', q = clean(req.query.q).slice(0, 100);
    const now = new Date();
    const filters: Record<string, any> = {
      all: {}, online: { id: { $in: app.locals.liveState?.().signedIn || [] } }, vip: { vipExpiry: { $gt: now } },
      banned: { isBanned: true }, verified: { isPhotoVerified: true }, guests: { id: /^guest_/ },
      today: { createdAt: { $gte: new Date(Date.now() - 86400000) } },
    };
    if (!filters[filter]) return res.status(400).json({ error: 'Unknown filter' });
    const and: any[] = [{ isDemo: { $ne: true }, role: { $ne: 'admin' } }, filters[filter]];
    if (q) {
      const rx = new RegExp(escapeRx(q), 'i');
      and.push({ $or: [{ id: q }, { name: rx }, { username: rx }, { email: rx }, { phone: rx }] });
    }
    const sorts: Record<string, any> = { newest: { createdAt: -1 }, active: { lastActive: -1 }, gems: { gems: -1 }, earned: { earnedGems: -1 } };
    const where = { $and: and };
    const [total, users] = await Promise.all([
      User.countDocuments(where),
      User.find(where).sort(sorts[clean(req.query.sort)] || sorts.newest).skip((page - 1) * limit).limit(limit),
    ]);
    const online = new Set(app.locals.liveState?.().signedIn || []);
    res.json({ total, page, pages: Math.max(1, Math.ceil(total / limit)), members: users.map((u: any) => ({ ...adminUser(u), isConnected: online.has(u.id) })) });
  }));

  app.get('/api/admin/members/:id', ...route(async (req, res) => {
    const id = req.params.id;
    const user = await User.findOne({ id });
    if (!user) return res.status(404).json({ error: 'User not found' });
    const latest = (model: any, where: any, sort: string) => model.find(where).sort({ [sort]: -1 }).limit(50).lean();
    const sections: Record<string, [any, any, string]> = {
      purchases: [Purchase, { userId: id }, 'createdAt'],
      checkouts: [PaymentOrder, { userId: id }, 'createdAt'],
      withdrawals: [WithdrawalRequest, { userId: id }, 'timestamp'],
      matches: [Match, { users: id }, 'createdAt'],
      swipes: [Swipe, { $or: [{ userId: id }, { targetId: id }] }, 'createdAt'],
      messages: [Message, { $or: [{ senderId: id }, { receiverId: id }] }, 'timestamp'],
      gifts: [Message, { isGift: true, $or: [{ senderId: id }, { receiverId: id }] }, 'timestamp'],
      calls: [History, { userId: id }, 'timestamp'],
      reportsAgainst: [Report, { reportedUserId: id }, 'timestamp'],
      reportsMade: [Report, { reporterId: id }, 'timestamp'],
      verifications: [Verification, { userId: id }, 'createdAt'],
      notifications: [Notification, { userId: id }, 'timestamp'],
      adminActions: [AuditLog, { action: new RegExp(`/${escapeRx(id)}(/|$)`) }, 'createdAt'],
    };
    const entries = await Promise.all(Object.entries(sections).map(async ([name, [model, where, sort]]) =>
      [name, { total: await model.countDocuments(where), rows: await latest(model, where, sort) }] as const));
    const data: any = Object.fromEntries(entries);
    const spent = await Purchase.aggregate([{ $match: { userId: id, status: 'completed' } }, { $group: { _id: null, total: { $sum: '$price' } } }]);
    res.json({
      user: { ...adminUser(user), isConnected: (app.locals.liveState?.().signedIn || []).includes(id) },
      totalSpent: Math.round((spent[0]?.total || 0) * 100) / 100,
      sections: maskSecrets(data),
      names: await namesFor(idsIn(entries.flatMap(([, v]) => v.rows))),
    });
  }));

  // Edit any profile or account field. Balances move through /gems so they are always atomic.
  app.patch('/api/admin/members/:id', ...route(async (req, res) => {
    const user: any = await User.findOne({ id: req.params.id });
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.role === 'admin') return res.status(400).json({ error: 'Admin accounts are managed on the Admins page' });
    const b = req.body || {};
    const bad = (m: string) => res.status(400).json({ error: m });
    for (const f of ['name', 'email', 'phone', 'address', 'country', 'countryCode', 'gender', 'bio', 'lookingFor', 'adminNote']) {
      if (b[f] !== undefined) user[f] = String(b[f]).slice(0, f === 'bio' || f === 'adminNote' ? 1000 : 200);
    }
    if (b.age !== undefined) {
      const age = Number(b.age);
      if (!Number.isInteger(age) || age < 18 || age > 99) return bad('Age must be from 18 to 99');
      user.age = age;
    }
    if (b.earnedGems !== undefined) {
      const n = Number(b.earnedGems);
      if (!Number.isInteger(n) || n < 0) return bad('Earned gems must be zero or more');
      user.earnedGems = n;
    }
    if (b.username !== undefined && b.username !== user.username) {
      const name = String(b.username).toLowerCase();
      if (!/^[a-z0-9_]{3,20}$/.test(name)) return bad('Username: 3-20 letters, numbers or _');
      if (await User.exists({ username: name }) || await Admin.exists({ username: name })) return bad('Username is already taken');
      user.username = name;
    }
    if (b.vipDays !== undefined) {
      const days = Number(b.vipDays);
      if (!Number.isInteger(days) || days < 0 || days > 3650) return bad('VIP days must be from 0 (remove) to 3650');
      // Days are added to whatever is left; 0 removes VIP.
      user.vipExpiry = days === 0 ? undefined : new Date(Math.max(Date.now(), +new Date(user.vipExpiry || 0)) + days * 86400000);
    }
    if (b.isPhotoVerified !== undefined) {
      user.isPhotoVerified = b.isPhotoVerified === true;
      user.verificationStatus = user.isPhotoVerified ? 'approved' : 'none';
    }
    if (b.datingHidden !== undefined) user.datingHidden = b.datingHidden === true;
    if (b.removeBoost === true) user.boostUntil = undefined;
    if (b.newPassword !== undefined) {
      if (String(b.newPassword).length < 8) return bad('Use a password of at least 8 characters');
      if (isBuiltInPassword(b.newPassword)) return bad('That password is publicly known. Choose another.');
      user.passwordHash = await bcrypt.hash(String(b.newPassword), 10);
      user.sessionsRevokedAt = new Date();
    }
    if (b.signOut === true) user.sessionsRevokedAt = new Date();
    await user.save();
    if (b.signOut === true || b.newPassword !== undefined) app.locals.disconnectUser?.(user.id, 'Please log in again');
    res.json({ success: true, user: adminUser(user) });
  }));

  app.post('/api/admin/members/bulk', ...route(async (req, res) => {
    const { ids, action } = req.body || {};
    if (!Array.isArray(ids) || !ids.length || ids.length > 100) return res.status(400).json({ error: 'Choose 1 to 100 members' });
    const members: any = { id: { $in: ids.map(String) }, role: { $ne: 'admin' } };
    let done = 0;
    if (action === 'ban' || action === 'unban') {
      done = (await User.updateMany(members, { isBanned: action === 'ban' })).modifiedCount;
      if (action === 'ban') for (const id of ids) app.locals.disconnectUser?.(String(id), 'Your account has been suspended');
    } else if (action === 'delete') {
      for (const u of await User.find(members).select('id')) {
        app.locals.disconnectUser?.(u.id, 'Account removed');
        if (await deleteUserCascade(models, u.id)) done++;
      }
    } else return res.status(400).json({ error: 'Unknown action' });
    res.json({ success: true, done });
  }));

  // Moderators can read a conversation to act on a report.
  app.get('/api/admin/conversation', ...route(async (req, res) => {
    const a = clean(req.query.a), b = clean(req.query.b);
    if (!a || !b) return res.status(400).json({ error: 'Two members are required' });
    const rows = await Message.find({ $or: [{ senderId: a, receiverId: b }, { senderId: b, receiverId: a }] }).sort({ timestamp: -1 }).limit(200).lean();
    res.json({ messages: rows.reverse(), names: await namesFor([a, b]) });
  }));

  app.delete('/api/admin/messages/:id', ...route(async (req, res) => {
    const r = await Message.deleteOne({ id: req.params.id });
    r.deletedCount ? res.json({ success: true }) : res.status(404).json({ error: 'Message not found' });
  }));

  app.delete('/api/admin/matches/:id', ...route(async (req, res) => {
    const r = await Match.updateOne({ id: req.params.id }, { unmatchedBy: req.user.id });
    r.matchedCount ? res.json({ success: true }) : res.status(404).json({ error: 'Match not found' });
  }));

  // ===================== Live =====================
  app.get('/api/admin/live', ...route(async (_req, res) => {
    const state = app.locals.liveState();
    const users = await User.find({ id: { $in: state.signedIn } }).select('id name username country isBanned').limit(500).lean();
    res.json({ ...state, signedIn: users.map((u: any) => ({ id: u.id, name: u.name, username: u.username, country: u.country })) });
  }));

  app.post('/api/admin/live/end-call', ...route(async (req, res) => {
    (await app.locals.endCall(String(req.body?.callId || '')))
      ? res.json({ success: true }) : res.status(404).json({ error: 'That call has already ended' });
  }));

  app.post('/api/admin/live/disconnect', ...route(async (req, res) => {
    const user: any = await User.findOne({ id: String(req.body?.userId || ''), role: { $ne: 'admin' } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    await User.updateOne({ id: user.id }, { sessionsRevokedAt: new Date() });
    res.json({ success: true, connectionsClosed: app.locals.disconnectUser(user.id, 'You have been signed out') });
  }));

  // ===================== App controls =====================
  app.get('/api/admin/controls', ...route(async (_req, res) => {
    const limits = Object.fromEntries(Object.entries(CONTROL_FIELDS).map(([k, f]: [string, any]) => [k, { type: f.type, min: f.min, max: f.max }]));
    res.json({ controls: await getControls(), limits });
  }));

  app.put('/api/admin/controls', ...route(async (req, res) => {
    let controls;
    try { controls = await saveControls(req.body); } catch (e: any) { return res.status(400).json({ error: e.message }); }
    if (controls.maintenanceMode || !controls.videoChatEnabled) {
      for (const c of app.locals.liveState().calls) await app.locals.endCall(c.id);
    }
    io.emit('controls_changed');
    res.json({ success: true, controls });
  }));

  // ===================== Broadcast =====================
  const audiences: Record<string, () => any> = {
    all: () => ({}), vip: () => ({ vipExpiry: { $gt: new Date() } }), free: () => ({ $or: [{ vipExpiry: null }, { vipExpiry: { $lte: new Date() } }] }),
    male: () => ({ gender: 'male' }), female: () => ({ gender: 'female' }),
    inactive: () => ({ lastActive: { $lt: new Date(Date.now() - 7 * 86400000) } }),
  };
  const audienceQuery = (audience: string, userId: string) => {
    const base = { isDemo: { $ne: true }, isBanned: { $ne: true }, role: { $ne: 'admin' } };
    if (audience === 'one') return userId ? { ...base, id: userId } : null;
    return audiences[audience] ? { $and: [base, audiences[audience]()] } : null;
  };

  app.get('/api/admin/broadcast/count', ...route(async (req, res) => {
    const where = audienceQuery(clean(req.query.audience) || 'all', clean(req.query.userId));
    res.json({ recipients: where ? await User.countDocuments(where) : 0 });
  }));

  app.post('/api/admin/broadcast', ...route(async (req, res) => {
    const title = clean(req.body?.title).slice(0, 100), body = clean(req.body?.body).slice(0, 500);
    if (!title || !body) return res.status(400).json({ error: 'Write a title and a message' });
    const where = audienceQuery(clean(req.body?.audience), clean(req.body?.userId));
    if (!where) return res.status(400).json({ error: 'Choose who should receive it' });
    const users = await User.find(where).select('id fcmToken').lean();
    if (!users.length) return res.status(400).json({ error: 'Nobody matches that audience' });
    for (let i = 0; i < users.length; i += 1000) {
      await Notification.insertMany(users.slice(i, i + 1000).map((u: any) => ({
        id: crypto.randomUUID(), userId: u.id, fromUserName: 'SearchInCity', type: 'admin_message', title, body,
      })));
    }
    for (const u of users) io.to(u.id).emit('admin_message', { title, body });
    const withDevice = users.filter((u: any) => u.fcmToken);
    // Push is sent in the background; it only works once a Firebase service account is saved in Settings.
    (async () => { for (const u of withDevice) await sendPushNotification(u.id, title, body, { type: 'admin_message' }); })();
    res.json({ success: true, recipients: users.length, devicesForPush: withDevice.length });
  }));

  // ===================== Admin accounts =====================
  const adminView = (a: any, me: string) => ({ id: a.id, username: a.username, name: a.name, email: a.email, disabled: !!a.disabled, lastLoginAt: a.lastLoginAt, createdAt: a.createdAt, isYou: a.id === me });

  app.get('/api/admin/admins', ...route(async (req, res) => {
    const [admins, legacy] = await Promise.all([Admin.find().sort({ createdAt: 1 }), User.find({ role: 'admin' })]);
    res.json({
      admins: admins.map((a: any) => adminView(a, req.user.id)),
      // Created by the installer as an ordinary user with the admin role.
      owners: legacy.filter((a: any) => !admins.some((x: any) => x.id === a.id)).map((a: any) => adminView(a, req.user.id)),
    });
  }));

  app.post('/api/admin/admins', ...route(async (req, res) => {
    const username = clean(req.body?.username).toLowerCase(), password = String(req.body?.password || '');
    if (!/^[a-z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: 'Username: 3-20 letters, numbers or _' });
    if (password.length < 10) return res.status(400).json({ error: 'Admin passwords need at least 10 characters' });
    if (await Admin.exists({ username }) || await User.exists({ username })) return res.status(400).json({ error: 'Username is already taken' });
    const admin = await Admin.create({ id: `adm_${crypto.randomUUID()}`, username, name: clean(req.body?.name), email: clean(req.body?.email), passwordHash: await bcrypt.hash(password, 10) });
    res.json({ success: true, admin: adminView(admin, req.user.id) });
  }));

  app.patch('/api/admin/admins/:id', ...route(async (req, res) => {
    const admin: any = await Admin.findOne({ id: req.params.id });
    if (!admin) return res.status(404).json({ error: 'Admin not found' });
    const { disabled, password } = req.body || {};
    if (disabled !== undefined) {
      if (admin.id === req.user.id) return res.status(400).json({ error: 'You cannot switch off your own account' });
      admin.disabled = disabled === true;
    }
    if (password !== undefined) {
      if (String(password).length < 10) return res.status(400).json({ error: 'Admin passwords need at least 10 characters' });
      admin.passwordHash = await bcrypt.hash(String(password), 10);
      admin.sessionsRevokedAt = new Date();
    }
    await admin.save();
    res.json({ success: true, admin: adminView(admin, req.user.id) });
  }));

  app.delete('/api/admin/admins/:id', ...route(async (req, res) => {
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });
    const r = await Admin.deleteOne({ id: req.params.id });
    r.deletedCount ? res.json({ success: true }) : res.status(404).json({ error: 'Admin not found' });
  }));
}
