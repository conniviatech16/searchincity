import { getControls } from '../controls.js';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';

// Dating layer: profile, discovery deck, swipe, matches, match chat, block/unmatch.
export default function setup(app: any, io: any, models: any, helpers: any) {
  const { User, Swipe, Match, Message, Notification, Report, Verification } = models;
  const { authMiddleware } = helpers;

  // Gem prices / limits. Tune here (or move into Settings later).
  const isBoosted = (u: any) => !!u.boostUntil && new Date(u.boostUntil) > new Date();

  // Atomic spend: only succeeds if the balance covers it, so concurrent taps can't overdraw.
  const spendGems = (userId: string, cost: number) =>
    User.findOneAndUpdate({ id: userId, gems: { $gte: cost } }, { $inc: { gems: -cost } }, { new: true });
  const isVip = (u: any) => !!u.vipExpiry && new Date(u.vipExpiry) > new Date();
  const ageFromDob = (dob?: Date) =>
    dob ? Math.floor((Date.now() - new Date(dob).getTime()) / 31557600000) : undefined;

  // The mobile app cannot draw SVG (and an uploaded SVG can carry script), so photos are raster only.
  const isSvg = (p: string) => /^data:image\/svg|\.svg(\?|#|$)/i.test(p);
  // Public card shown to other users; never leaks email/phone/gems.
  const card = (u: any, distanceKm?: number) => ({
    id: u.id, name: u.name, username: u.username, age: u.age, gender: u.gender,
    bio: u.bio, photos: (u.photos?.length ? u.photos : (u.avatar ? [u.avatar] : [])).filter((p: string) => !isSvg(p)),
    interests: u.interests, lookingFor: u.lookingFor, country: u.country,
    isPhotoVerified: u.isPhotoVerified, isOnline: u.isOnline,
    distanceKm: distanceKm != null ? Math.round(distanceKm) : undefined
  });

  // --- My dating profile ---
  app.get('/api/dating/me', authMiddleware, async (req: any, res: any) => {
    const u = await User.findOne({ id: req.user.id });
    if (!u) return res.status(404).json({ error: 'User not found' });
    res.json({
      profile: { ...card(u), interestedIn: u.interestedIn, ageMin: u.ageMin, ageMax: u.ageMax,
        maxDistanceKm: u.maxDistanceKm, hasLocation: u.hasLocation, profileComplete: u.profileComplete }
    });
  });

  app.put('/api/dating/profile', authMiddleware, async (req: any, res: any) => {
    try {
      const b = req.body || {};
      const u = await User.findOne({ id: req.user.id });
      if (!u) return res.status(404).json({ error: 'User not found' });

      if (b.dob) {
        const age = ageFromDob(new Date(b.dob));
        if (age == null || age < 18) return res.status(400).json({ error: 'You must be 18 or older' });
        u.dob = new Date(b.dob); u.age = age;
      }
      if (typeof b.name === 'string') u.name = b.name.trim().slice(0, 50);
      if (typeof b.bio === 'string') u.bio = b.bio.slice(0, 500);
      if (typeof b.gender === 'string') u.gender = b.gender;
      if (Array.isArray(b.photos)) {
        const next = b.photos.filter((p: any) => typeof p === 'string' && !isSvg(p)).slice(0, 6);
        // A new photo could be someone else, so it voids an earlier verification. Pure removals don't.
        if (u.isPhotoVerified && next.some((p: string) => !(u.photos || []).includes(p))) {
          u.isPhotoVerified = false;
          u.verificationStatus = 'none';
        }
        u.photos = next;
      }
      if (Array.isArray(b.interests)) u.interests = b.interests.map(String).slice(0, 10);
      if (typeof b.lookingFor === 'string') u.lookingFor = b.lookingFor;
      if (Array.isArray(b.interestedIn)) u.interestedIn = b.interestedIn.map(String);
      if (b.ageMin != null) u.ageMin = Math.max(18, Number(b.ageMin));
      if (b.ageMax != null) u.ageMax = Math.min(99, Number(b.ageMax));
      if (b.maxDistanceKm != null) u.maxDistanceKm = Math.max(1, Math.min(20000, Number(b.maxDistanceKm)));
      if (typeof b.lat === 'number' && typeof b.lng === 'number') {
        u.location = { type: 'Point', coordinates: [b.lng, b.lat] };
        u.hasLocation = true;
      }
      u.profileComplete = !!(u.photos.length && u.dob && u.gender && u.name);
      await u.save();
      res.json({ ok: true, profileComplete: u.profileComplete });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Photo upload. Separate from /api/users/upload, which deletes the user's old avatar file.
  const photoUpload = (req: any, res: any, next: any) =>
    helpers.upload.single('avatar')(req, res, (err: any) => err ? res.status(400).json({ error: err.message }) : next());
  app.post('/api/dating/photo', authMiddleware, photoUpload, async (req: any, res: any) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    res.json({ url: `/images/users/${req.file.filename}` });
  });

  // --- Discovery deck ---
  app.get('/api/dating/discover', authMiddleware, async (req: any, res: any) => {
    try {
      const me = await User.findOne({ id: req.user.id });
      if (!me) return res.status(404).json({ error: 'User not found' });
      if (!me.profileComplete) return res.status(400).json({ error: 'Complete your profile first' });

      const limit = Math.min(Number(req.query.limit) || 20, 50);
      const seen = await Swipe.find({ userId: me.id }).select('targetId');
      const exclude = [me.id, ...seen.map((s: any) => s.targetId), ...(me.blockedUsers || [])];

      const filter: any = {
        id: { $nin: exclude },
        isBanned: false, datingHidden: { $ne: true }, isDemo: { $ne: true }, role: 'user', profileComplete: true,
        age: { $gte: me.ageMin, $lte: me.ageMax },
        blockedUsers: { $ne: me.id }   // they haven't blocked me
      };
      if (me.interestedIn?.length) filter.gender = { $in: me.interestedIn };

      const near = me.hasLocation
        ? { location: { $near: { $geometry: me.location, $maxDistance: me.maxDistanceKm * 1000 } } }
        : {};
      const run = (f: any, n: number) =>
        me.hasLocation ? User.find({ ...f, ...near }).limit(n) : User.find(f).sort({ lastActive: -1 }).limit(n);

      // Boosted profiles are fetched on their own (within the same filters/radius) so they
      // can't be cut off by the nearest-N limit, then the deck is filled with everyone else.
      const boosted = await run({ ...filter, boostUntil: { $gt: new Date() } }, 5);
      const rest = await run({ ...filter, id: { $nin: [...exclude, ...boosted.map((b: any) => b.id)] } }, limit);
      let users: any[] = [...boosted, ...rest];

      // Respect their preferences too: I must fit what they're looking for.
      users = users.filter((u: any) =>
        (!u.interestedIn?.length || u.interestedIn.includes(me.gender)) &&
        me.age >= u.ageMin && me.age <= u.ageMax);
      // Boosted profiles first; sort is stable so distance/recency order is kept within each group.
      users.sort((a: any, b: any) => Number(isBoosted(b)) - Number(isBoosted(a)));

      const hav = (a: number[], b: number[]) => {
        const r = Math.PI / 180, R = 6371;
        const dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
        const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(x));
      };
      res.json({
        users: users.map((u: any) =>
          card(u, me.hasLocation && u.hasLocation ? hav(me.location.coordinates, u.location.coordinates) : undefined))
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // --- Swipe ---
  app.post('/api/dating/swipe', authMiddleware, async (req: any, res: any) => {
    try {
      const { targetId, action } = req.body || {};
      if (!targetId || !['like', 'pass', 'superlike'].includes(action))
        return res.status(400).json({ error: 'targetId and action (like|pass|superlike) required' });
      if (targetId === req.user.id) return res.status(400).json({ error: 'Cannot swipe yourself' });

      const me = await User.findOne({ id: req.user.id });
      const target = await User.findOne({ id: targetId });
      if (!me || !target || target.isBanned || target.datingHidden) return res.status(404).json({ error: 'User not found' });
      if ((me.blockedUsers || []).includes(targetId) || (target.blockedUsers || []).includes(me.id))
        return res.status(403).json({ error: 'Not available' });

      const controls = await getControls();
      const { dailyFreeLikes: DAILY_FREE_LIKES, superLikeCostGems: SUPERLIKE_COST_GEMS, vipFreeSuperLikesPerDay: VIP_FREE_SUPERLIKES_PER_DAY } = controls;
      const since = new Date(Date.now() - 24 * 3600 * 1000);
      if (action !== 'pass' && !isVip(me)) {
        const used = await Swipe.countDocuments({ userId: me.id, action: { $ne: 'pass' }, createdAt: { $gte: since } });
        if (used >= DAILY_FREE_LIKES)
          return res.status(402).json({ error: 'Daily like limit reached. Upgrade to VIP for unlimited likes.', code: 'LIKE_LIMIT' });
      }

      // Super-like: VIP gets a few free per day, otherwise it costs gems. Charged only
      // after the swipe row is inserted so a duplicate swipe never costs anything.
      let chargeSuperLike = false;
      if (action === 'superlike') {
        const usedToday = await Swipe.countDocuments({ userId: me.id, action: 'superlike', createdAt: { $gte: since } });
        chargeSuperLike = !(isVip(me) && usedToday < VIP_FREE_SUPERLIKES_PER_DAY);
        if (chargeSuperLike && (me.gems || 0) < SUPERLIKE_COST_GEMS)
          return res.status(402).json({ error: `Super-like costs ${SUPERLIKE_COST_GEMS} gems`, code: 'NEED_GEMS' });
      }

      try {
        await Swipe.create({ userId: me.id, targetId, action });
      } catch (e: any) {
        if (e.code === 11000) return res.json({ matched: false, alreadySwiped: true });
        throw e;
      }
      if (chargeSuperLike && !(await spendGems(me.id, SUPERLIKE_COST_GEMS))) {
        await Swipe.deleteOne({ userId: me.id, targetId });   // balance changed under us: undo
        return res.status(402).json({ error: `Super-like costs ${SUPERLIKE_COST_GEMS} gems`, code: 'NEED_GEMS' });
      }
      if (action === 'pass') return res.json({ matched: false });

      const mutual = await Swipe.findOne({ userId: targetId, targetId: me.id, action: { $in: ['like', 'superlike'] } });
      if (!mutual) {
        await Notification.create({
          id: crypto.randomUUID(), userId: targetId,
          fromUserId: action === 'superlike' ? me.id : undefined,   // likes stay anonymous unless superlike
          fromUserName: action === 'superlike' ? me.name : undefined,
          fromUserAvatar: action === 'superlike' ? me.photos?.[0] || me.avatar : undefined,
          type: action === 'superlike' ? 'superlike' : 'new_like'
        });
        io.to(targetId).emit('dating:like', { superlike: action === 'superlike' });
        return res.json({ matched: false });
      }

      const users = [me.id, targetId].sort();
      const match = await Match.findOneAndUpdate(
        { users },
        { $setOnInsert: { id: crypto.randomUUID(), users, createdAt: new Date() }, $unset: { unmatchedBy: 1 } },
        { upsert: true, new: true }
      );
      for (const [uid, other] of [[me.id, target], [targetId, me]] as any[]) {
        await Notification.create({
          id: crypto.randomUUID(), userId: uid, fromUserId: other.id, fromUserName: other.name,
          fromUserUsername: other.username, fromUserAvatar: other.photos?.[0] || other.avatar, type: 'match'
        });
        io.to(uid).emit('dating:match', { matchId: match.id, user: card(other) });
      }
      res.json({ matched: true, matchId: match.id, user: card(target) });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Who liked me (blurred count for free users, full list for VIP)
  app.get('/api/dating/likes-me', authMiddleware, async (req: any, res: any) => {
    const me = await User.findOne({ id: req.user.id });
    const mine = await Swipe.find({ userId: me.id }).select('targetId');
    const done = new Set(mine.map((s: any) => s.targetId));
    const likes = await Swipe.find({ targetId: me.id, action: { $in: ['like', 'superlike'] } }).sort({ createdAt: -1 });
    const pending = likes.filter((l: any) => !done.has(l.userId));
    if (!isVip(me)) return res.json({ count: pending.length, users: [] });
    const users = await User.find({ id: { $in: pending.map((l: any) => l.userId) }, isBanned: false });
    res.json({ count: pending.length, users: users.map((u: any) => card(u)) });
  });

  // --- Matches ---
  app.get('/api/dating/matches', authMiddleware, async (req: any, res: any) => {
    const me = req.user.id;
    const matches = await Match.find({ users: me, unmatchedBy: { $exists: false } }).sort({ lastMessageAt: -1, createdAt: -1 });
    const otherIds = matches.map((m: any) => m.users.find((x: string) => x !== me));
    const others = await User.find({ id: { $in: otherIds }, isBanned: false });
    const byId = new Map(others.map((u: any) => [u.id, u]));
    const unread = await Message.aggregate([
      { $match: { receiverId: me, isRead: false, senderId: { $in: otherIds } } },
      { $group: { _id: '$senderId', n: { $sum: 1 } } }
    ]);
    const unreadBy = new Map(unread.map((x: any) => [x._id, x.n]));
    res.json({
      matches: matches.filter((m: any, i: number) => byId.has(otherIds[i])).map((m: any) => {
        const oid = m.users.find((x: string) => x !== me);
        return { matchId: m.id, user: card(byId.get(oid)), lastMessage: m.lastMessage,
          lastMessageAt: m.lastMessageAt, createdAt: m.createdAt, unread: unreadBy.get(oid) || 0 };
      })
    });
  });

  async function getMatchFor(me: string, matchId: string) {
    const m = await Match.findOne({ id: matchId, users: me, unmatchedBy: { $exists: false } });
    return m;
  }

  app.get('/api/dating/matches/:matchId/messages', authMiddleware, async (req: any, res: any) => {
    const m = await getMatchFor(req.user.id, req.params.matchId);
    if (!m) return res.status(404).json({ error: 'Match not found' });
    const other = m.users.find((x: string) => x !== req.user.id);
    const messages = await Message.find({
      $or: [{ senderId: req.user.id, receiverId: other }, { senderId: other, receiverId: req.user.id }]
    }).sort({ timestamp: 1 }).limit(200);
    await Message.updateMany({ senderId: other, receiverId: req.user.id, isRead: false }, { isRead: true });
    res.json({ messages });
  });

  app.post('/api/dating/matches/:matchId/messages', authMiddleware, async (req: any, res: any) => {
    const text = String(req.body?.text || '').trim().slice(0, 1000);
    if (!text) return res.status(400).json({ error: 'text required' });
    const m = await getMatchFor(req.user.id, req.params.matchId);
    if (!m) return res.status(404).json({ error: 'Match not found' });
    const other = m.users.find((x: string) => x !== req.user.id);
    const msg = await Message.create({ id: crypto.randomUUID(), senderId: req.user.id, receiverId: other, text });
    m.lastMessage = text.slice(0, 80); m.lastMessageAt = new Date(); await m.save();
    io.to(other).emit('dating:message', { matchId: m.id, message: msg });
    res.json({ message: msg });
  });

  app.delete('/api/dating/matches/:matchId', authMiddleware, async (req: any, res: any) => {
    const m = await getMatchFor(req.user.id, req.params.matchId);
    if (!m) return res.status(404).json({ error: 'Match not found' });
    m.unmatchedBy = req.user.id; await m.save();
    res.json({ ok: true });
  });

  // --- Safety ---
  app.post('/api/dating/block/:userId', authMiddleware, async (req: any, res: any) => {
    const target = req.params.userId;
    await User.updateOne({ id: req.user.id }, { $addToSet: { blockedUsers: target } });
    await Match.updateMany({ users: { $all: [req.user.id, target] } }, { unmatchedBy: req.user.id });
    res.json({ ok: true });
  });

  app.post('/api/dating/report/:userId', authMiddleware, async (req: any, res: any) => {
    const target = await User.findOne({ id: req.params.userId });
    if (!target) return res.status(404).json({ error: 'User not found' });
    await Report.create({
      id: crypto.randomUUID(), reporterId: req.user.id, reportedUserId: target.id,
      reportedUserName: target.name, reportedUserAvatar: target.photos?.[0] || target.avatar,
      reason: String(req.body?.reason || 'other').slice(0, 100), details: String(req.body?.details || '').slice(0, 1000)
    });
    res.json({ ok: true });
  });

  // --- Boost & pricing ---
  // Prices/limits for the app to render paywalls without hard-coding them.
  app.get('/api/dating/pricing', authMiddleware, async (req: any, res: any) => {
    const me = await User.findOne({ id: req.user.id });
    const { boostCostGems: BOOST_COST_GEMS, boostMinutes: BOOST_MINUTES, superLikeCostGems: SUPERLIKE_COST_GEMS, vipFreeSuperLikesPerDay: VIP_FREE_SUPERLIKES_PER_DAY, dailyFreeLikes: DAILY_FREE_LIKES } = await getControls();
    res.json({
      boost: { costGems: BOOST_COST_GEMS, minutes: BOOST_MINUTES, activeUntil: isBoosted(me) ? me.boostUntil : null },
      superLike: { costGems: SUPERLIKE_COST_GEMS, vipFreePerDay: VIP_FREE_SUPERLIKES_PER_DAY },
      freeLikesPerDay: DAILY_FREE_LIKES, isVip: isVip(me), gems: me.gems
    });
  });

  app.post('/api/dating/boost', authMiddleware, async (req: any, res: any) => {
    try {
      const me = await User.findOne({ id: req.user.id });
      if (!me?.profileComplete) return res.status(400).json({ error: 'Complete your profile first' });
      const { boostCostGems: BOOST_COST_GEMS, boostMinutes: BOOST_MINUTES } = await getControls();
      // One atomic update checks "not boosted", "enough gems", charges and activates, so
      // simultaneous taps can't both succeed and double-charge.
      const now = new Date();
      const boostUntil = new Date(now.getTime() + BOOST_MINUTES * 60000);
      const done = await User.findOneAndUpdate(
        { id: me.id, gems: { $gte: BOOST_COST_GEMS }, $or: [{ boostUntil: { $exists: false } }, { boostUntil: null }, { boostUntil: { $lte: now } }] },
        { $inc: { gems: -BOOST_COST_GEMS }, $set: { boostUntil } },
        { new: true }
      );
      if (!done) {
        const cur = await User.findOne({ id: me.id });
        if (isBoosted(cur)) return res.status(409).json({ error: 'Boost already active', boostUntil: cur.boostUntil });
        return res.status(402).json({ error: `Boost costs ${BOOST_COST_GEMS} gems`, code: 'NEED_GEMS' });
      }
      res.json({ ok: true, boostUntil, gems: done.gems });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Heartbeat so discovery can sort by recent activity
  app.post('/api/dating/ping', authMiddleware, async (req: any, res: any) => {
    await User.updateOne({ id: req.user.id }, { lastActive: new Date() });
    res.json({ ok: true });
  });


  // ===================== Selfie verification (user side) =====================
  // Selfies are sensitive: stored OUTSIDE the web root, never served statically, readable only by
  // admins through an authenticated route, and deleted as soon as a decision is made.
  const SELFIE_DIR = process.env.SELFIE_DIR || path.resolve(process.cwd(), '..', 'searchincity-private', 'selfies');
  fs.mkdirSync(SELFIE_DIR, { recursive: true });
  const POSES = [
    'Show a peace sign next to your face',
    'Give a thumbs up',
    'Touch your nose with one finger',
    'Hold up three fingers',
    'Cover one eye with your hand',
    'Tilt your head and smile',
    'Hold up your open palm',
  ];
  const CHALLENGE_MINUTES = 15;
  const MAX_ATTEMPTS_PER_DAY = 3;
  const selfieUpload = multer({
    storage: multer.diskStorage({
      destination: (_r: any, _f: any, cb: any) => cb(null, SELFIE_DIR),
      filename: (_r: any, f: any, cb: any) => cb(null, crypto.randomBytes(16).toString('hex') + (path.extname(f.originalname).toLowerCase() === '.png' ? '.png' : '.jpg')),
    }),
    limits: { fileSize: 6 * 1024 * 1024, files: 1 },
    fileFilter: (_r: any, f: any, cb: any) =>
      /^image\/(jpeg|png|webp|heic|heif)$/.test(f.mimetype) ? cb(null, true) : cb(new Error('Only photos are allowed')),
  });
  const rmSelfie = (name?: string) => {
    if (name && /^[a-f0-9]{32}\.(jpg|png)$/.test(name)) fs.promises.unlink(path.join(SELFIE_DIR, name)).catch(() => {});
  };
  // The declared content type is client-controlled, so also check the real file signature.
  const looksLikeImage = async (file: string) => {
    try {
      const fh = await fs.promises.open(file, 'r');
      const b = Buffer.alloc(12);
      await fh.read(b, 0, 12, 0);
      await fh.close();
      const hex = b.toString('hex');
      return hex.startsWith('ffd8ff') || hex.startsWith('89504e47') ||
        (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') ||
        b.toString('ascii', 4, 8) === 'ftyp';   // HEIC/HEIF
    } catch { return false; }
  };
  const attemptsToday = (userId: string) =>
    Verification.countDocuments({ userId, submittedAt: { $gte: new Date(Date.now() - 24 * 3600 * 1000) } });

  // Retention: a selfie nobody reviewed in time is deleted and the user asked to retake it.
  // Also removes expired prompts and any stray file left by a crash.
  const RETENTION_DAYS = Number(process.env.SELFIE_RETENTION_DAYS) || 14;
  const sweepSelfies = async () => {
    try {
      const cutoff = new Date(Date.now() - RETENTION_DAYS * 86400000);
      for (const old of await Verification.find({ status: 'pending', submittedAt: { $lt: cutoff } })) {
        // Claim it first so an admin deciding at the same moment wins or loses cleanly.
        const claimed = await Verification.findOneAndUpdate(
          { id: old.id, status: 'pending' },
          { $set: { status: 'rejected', reason: 'The review window expired. Please take a new selfie.', reviewedAt: new Date(), reviewedBy: 'system' }, $unset: { fileName: 1 } },
        );
        if (!claimed) continue;
        rmSelfie(claimed.fileName);
        await User.updateOne({ id: claimed.userId, verificationStatus: 'pending' }, { verificationStatus: 'rejected', verificationReason: 'The review window expired. Please take a new selfie.' });
      }
      await Verification.deleteMany({ status: 'challenge', expiresAt: { $lt: new Date() } });
      for (const name of await fs.promises.readdir(SELFIE_DIR)) {
        if (!/^[a-f0-9]{32}\.(jpg|png)$/.test(name)) continue;
        const info = await fs.promises.stat(path.join(SELFIE_DIR, name)).catch(() => null);
        if (!info || Date.now() - info.mtimeMs < 86400000) continue;
        if (!(await Verification.exists({ fileName: name, status: 'pending' }))) rmSelfie(name);
      }
    } catch (e: any) {
      console.error('[dating] selfie cleanup failed:', e.message);
    }
  };
  setInterval(sweepSelfies, 3600000).unref();
  setTimeout(sweepSelfies, 60000).unref();   // once after start-up, when the database is connected

  app.get('/api/dating/verification', authMiddleware, async (req: any, res: any) => {
    try {
      const me = await User.findOne({ id: req.user.id });
      if (!me) return res.status(404).json({ error: 'User not found' });
      const used = await attemptsToday(me.id);
      const out: any = {
        status: me.isPhotoVerified ? 'approved' : (me.verificationStatus || 'none'),
        isVerified: !!me.isPhotoVerified, reason: me.verificationReason || null,
        attemptsLeft: Math.max(0, MAX_ATTEMPTS_PER_DAY - used),
      };
      if (!me.isPhotoVerified && out.status !== 'pending' && me.profileComplete && out.attemptsLeft > 0) {
        let ch = await Verification.findOne({ userId: me.id, status: 'challenge', expiresAt: { $gt: new Date() } });
        if (!ch) {
          await Verification.deleteMany({ userId: me.id, status: 'challenge' });
          ch = await Verification.create({
            id: crypto.randomUUID(), userId: me.id, pose: POSES[crypto.randomInt(POSES.length)],
            expiresAt: new Date(Date.now() + CHALLENGE_MINUTES * 60000),
          });
        }
        out.challenge = { id: ch.id, pose: ch.pose, expiresAt: ch.expiresAt };
      }
      res.json(out);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/dating/verification/selfie', authMiddleware, (req: any, res: any) => {
    selfieUpload.single('selfie')(req, res, async (err: any) => {
      const file = req.file;
      const fail = (code: number, msg: string) => { rmSelfie(file?.filename); return res.status(code).json({ error: msg }); };
      try {
        if (err) return fail(400, err.code === 'LIMIT_FILE_SIZE' ? 'Photo is too large (max 6 MB)' : err.message);
        if (!file) return fail(400, 'No selfie uploaded');
        if (!(await looksLikeImage(file.path))) return fail(400, 'That file is not a valid photo');
        const me = await User.findOne({ id: req.user.id });
        if (!me?.profileComplete) return fail(400, 'Complete your profile first');
        if (me.isPhotoVerified) return fail(409, 'You are already verified');
        if (me.verificationStatus === 'pending') return fail(409, 'Your selfie is already under review');
        if ((await attemptsToday(me.id)) >= MAX_ATTEMPTS_PER_DAY) return fail(429, 'Too many attempts today. Try again tomorrow.');

        // Claim the challenge atomically so one challenge can only ever be submitted once.
        const ch = await Verification.findOneAndUpdate(
          { id: String(req.body?.challengeId || ''), userId: me.id, status: 'challenge', expiresAt: { $gt: new Date() } },
          { $set: { status: 'pending', fileName: file.filename, submittedAt: new Date() } },
          { new: true }
        );
        if (!ch) return fail(400, 'This prompt expired. Go back and start again.');
        await User.updateOne({ id: me.id }, { verificationStatus: 'pending', verificationReason: null });
        res.json({ status: 'pending' });
      } catch (e: any) {
        fail(500, e.message);
      }
    });
  });

  // ===================== ADMIN: dating moderation =====================
  // Mounted under /api/admin so the DEMO_MODE write guard in server.ts applies.
  const adminOnly = (req: any, res: any, next: any) =>
    req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Forbidden' });

  app.get('/api/admin/dating/stats', authMiddleware, adminOnly, async (_req: any, res: any) => {
    try {
      const day = new Date(Date.now() - 24 * 3600 * 1000);
      const base = { role: 'user', isDemo: { $ne: true }, profileComplete: true };
      const [profiles, verified, hidden, banned, vip, boosted, matches, swipes24h, newProfiles24h, pendingReports, pendingVerifications] = await Promise.all([
        User.countDocuments(base),
        User.countDocuments({ ...base, isPhotoVerified: true }),
        User.countDocuments({ ...base, datingHidden: true }),
        User.countDocuments({ ...base, isBanned: true }),
        User.countDocuments({ ...base, vipExpiry: { $gt: new Date() } }),
        User.countDocuments({ ...base, boostUntil: { $gt: new Date() } }),
        Match.countDocuments({ unmatchedBy: { $exists: false } }),
        Swipe.countDocuments({ createdAt: { $gte: day } }),
        User.countDocuments({ ...base, createdAt: { $gte: day } }),
        Report.countDocuments({ status: 'pending' }),
        Verification.countDocuments({ status: 'pending' }),
      ]);
      res.json({ profiles, verified, hidden, banned, vip, boosted, matches, swipes24h, newProfiles24h, pendingReports, pendingVerifications });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get('/api/admin/dating/profiles', authMiddleware, adminOnly, async (req: any, res: any) => {
    try {
      const filter = String(req.query.filter || 'all');
      const q = String(req.query.q || '').trim();
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));

      // pending report counts per reported user
      const rc = await Report.aggregate([
        { $match: { status: 'pending' } },
        { $group: { _id: '$reportedUserId', n: { $sum: 1 } } },
      ]);
      const reportCount = new Map<string, number>(rc.map((x: any) => [x._id, x.n]));

      const where: any = { role: 'user', isDemo: { $ne: true }, profileComplete: true };
      if (filter === 'unverified') where.isPhotoVerified = { $ne: true };
      else if (filter === 'verified') where.isPhotoVerified = true;
      else if (filter === 'hidden') where.datingHidden = true;
      else if (filter === 'banned') where.isBanned = true;
      else if (filter === 'reported') where.id = { $in: [...reportCount.keys()] };
      if (q) {
        const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        where.$or = [{ name: rx }, { username: rx }, { id: q }];
      }

      const [total, users] = await Promise.all([
        User.countDocuments(where),
        User.find(where).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
      ]);
      res.json({
        total, page, pages: Math.max(1, Math.ceil(total / limit)),
        profiles: users.map((u: any) => ({
          id: u.id, name: u.name, username: u.username, age: u.age, gender: u.gender, bio: u.bio,
          photos: u.photos || [], interests: u.interests || [], lookingFor: u.lookingFor,
          isPhotoVerified: !!u.isPhotoVerified, datingHidden: !!u.datingHidden, isBanned: !!u.isBanned,
          isVip: !!u.vipExpiry && new Date(u.vipExpiry) > new Date(),
          createdAt: u.createdAt, lastActive: u.lastActive, reportCount: reportCount.get(u.id) || 0,
        })),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/admin/dating/profiles/:id/verify', authMiddleware, adminOnly, async (req: any, res: any) => {
    const verified = !!req.body?.verified;
    const r = await User.updateOne({ id: req.params.id }, { isPhotoVerified: verified, verificationStatus: verified ? 'approved' : 'none' });
    r.matchedCount ? res.json({ success: true }) : res.status(404).json({ error: 'User not found' });
  });

  app.post('/api/admin/dating/profiles/:id/hide', authMiddleware, adminOnly, async (req: any, res: any) => {
    const r = await User.updateOne({ id: req.params.id }, { datingHidden: !!req.body?.hidden });
    r.matchedCount ? res.json({ success: true }) : res.status(404).json({ error: 'User not found' });
  });

  // Remove one photo. If it was the last one the profile drops out of discovery until re-completed.
  app.delete('/api/admin/dating/profiles/:id/photos/:index', authMiddleware, adminOnly, async (req: any, res: any) => {
    const u = await User.findOne({ id: req.params.id });
    if (!u) return res.status(404).json({ error: 'User not found' });
    const i = Number(req.params.index);
    if (!Number.isInteger(i) || i < 0 || i >= (u.photos || []).length) return res.status(400).json({ error: 'Invalid photo index' });
    u.photos.splice(i, 1);
    if (!u.photos.length) { u.profileComplete = false; u.isPhotoVerified = false; }
    u.markModified('photos');
    await u.save();
    res.json({ success: true, photos: u.photos, profileComplete: u.profileComplete });
  });

  // ---- selfie review queue ----
  app.get('/api/admin/dating/verifications', authMiddleware, adminOnly, async (req: any, res: any) => {
    try {
      const status = ['pending', 'approved', 'rejected'].includes(String(req.query.status)) ? String(req.query.status) : 'pending';
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 10));
      const where: any = { status };
      const [total, rows] = await Promise.all([
        Verification.countDocuments(where),
        Verification.find(where).sort(status === 'pending' ? { submittedAt: 1 } : { reviewedAt: -1 }).skip((page - 1) * limit).limit(limit),
      ]);
      const users = await User.find({ id: { $in: rows.map((r: any) => r.userId) } });
      const byId = new Map(users.map((u: any) => [u.id, u]));
      res.json({
        total, page, pages: Math.max(1, Math.ceil(total / limit)),
        items: rows.map((r: any) => {
          const u: any = byId.get(r.userId) || {};
          return {
            id: r.id, status: r.status, pose: r.pose, submittedAt: r.submittedAt, reviewedAt: r.reviewedAt, reason: r.reason,
            hasSelfie: !!r.fileName,
            user: { id: u.id, name: u.name, username: u.username, age: u.age, gender: u.gender, bio: u.bio, photos: u.photos || [] },
          };
        }),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Streams the selfie to an authenticated admin only. The file name is never exposed.
  app.get('/api/admin/dating/verifications/:id/selfie', authMiddleware, adminOnly, async (req: any, res: any) => {
    const v = await Verification.findOne({ id: req.params.id });
    if (!v?.fileName || !/^[a-f0-9]{32}\.(jpg|png)$/.test(v.fileName)) return res.status(404).json({ error: 'Selfie not available' });
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(SELFIE_DIR, v.fileName), (e: any) => { if (e && !res.headersSent) res.status(404).json({ error: 'Selfie not available' }); });
  });

  const decide = async (req: any, res: any, approve: boolean) => {
    try {
      const reason = approve ? undefined : String(req.body?.reason || '').trim().slice(0, 200);
      if (!approve && !reason) return res.status(400).json({ error: 'Give the user a reason' });
      const v = await Verification.findOneAndUpdate(
        { id: req.params.id, status: 'pending' },
        { $set: { status: approve ? 'approved' : 'rejected', reviewedAt: new Date(), reviewedBy: req.user.id, reason } },
        { new: false }
      );
      if (!v) return res.status(409).json({ error: 'Already reviewed or not found' });
      rmSelfie(v.fileName);   // privacy: the selfie is not kept after a decision
      await Verification.updateOne({ id: v.id }, { $unset: { fileName: 1 } });
      await User.updateOne({ id: v.userId }, approve
        ? { isPhotoVerified: true, verificationStatus: 'approved', verificationReason: null }
        : { isPhotoVerified: false, verificationStatus: 'rejected', verificationReason: reason });
      await Notification.create({ id: crypto.randomUUID(), userId: v.userId, type: approve ? 'verification_approved' : 'verification_rejected' });
      io.to(v.userId).emit('dating:verification', { status: approve ? 'approved' : 'rejected', reason: reason || null });
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  };
  app.post('/api/admin/dating/verifications/:id/approve', authMiddleware, adminOnly, (req: any, res: any) => decide(req, res, true));
  app.post('/api/admin/dating/verifications/:id/reject', authMiddleware, adminOnly, (req: any, res: any) => decide(req, res, false));
}
