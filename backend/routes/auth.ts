import mongoose from 'mongoose';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import Stripe from 'stripe';
import Razorpay from 'razorpay';
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import path from 'path';
import { selfUser } from '../security.js';
import { verifyFirebaseToken, PROVIDER_SWITCH, SignInError, isBuiltInPassword, sha256 } from '../signin.js';
import { getControls } from '../controls.js';

// Slows password guessing: 10 wrong tries per address and name, then a 15 minute pause.
const failed = new Map<string, { n: number; until: number }>();
const LIMIT = 10, WINDOW = 15 * 60_000;

export default function setup(app: any, io: any, models: any, helpers: any) {
  const { User, Gift, History, Message, Report, ContactMessage, Notification, Settings, Purchase, Pack, VipPlan, Admin, Page } = models;
  const { generateToken, authMiddleware, upload, sendSystemEmail, sendPushNotification, JWT_SECRET, DEMO_MODE } = helpers;
  
  // REST API ROUTES

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    mongoConnected: mongoose.connection.readyState === 1,
    demoMode: DEMO_MODE,
    timestamp: new Date().toISOString()
  });
});


// ==========================================
// INSTALLER API ROUTES
// ==========================================

app.get('/api/install/status', async (req, res) => {
  try {
    let dbName = null;
    if (mongoose.connection.readyState === 1) {
      dbName = mongoose.connection.name;
    } else if (process.env.MONGODB_URI) {
      const match = process.env.MONGODB_URI.match(/\/([^/?]+)(\?|$)/);
      if (match) dbName = match[1];
    }

    console.log('ReadyState:', mongoose.connection.readyState); if (mongoose.connection.readyState !== 1) {
      return res.json({ installed: false, error: 'Database not connected', dbName });
    }
    const adminCount = await User.countDocuments({ role: 'admin' }) + await Admin.countDocuments();   // create-admin.mjs adds to Admin
      // Setup English language by default if no languages exist
      const langCount = await Settings.countDocuments({ type: 'language' });
      if (langCount === 0) {
        await Settings.create({
          type: 'language',
          code: 'en',
          name: 'English',
          flag: 'us.svg',
          rtl: false,
          translations: {}
        });
      }

    const settings = await Settings.findOne({ type: 'admin_settings' });
    
    if (!settings) { await Settings.create({ type: 'admin_settings', siteName: 'SearchInCity', defaultLanguage: 'en', demoMode: false, guestLogin: true, googleLogin: true, facebookLogin: true, appleLogin: true, twitterLogin: true, phoneLogin: true , templateWelcome: `<div style="background-color: #0F172A; color: #ffffff; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; padding: 40px 20px; text-align: center;">
  <div style="max-width: 600px; margin: 0 auto; background-color: #1E293B; border-radius: 16px; padding: 40px; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
    <h1 style="color: #00E676; margin-bottom: 20px; font-size: 28px;">Welcome to SearchInCity!</h1>
    <p style="font-size: 16px; line-height: 1.6; color: #cbd5e1; margin-bottom: 20px;">
      Hi <strong>%nameuser%</strong>,
    </p>
    <p style="font-size: 16px; line-height: 1.6; color: #cbd5e1; margin-bottom: 30px;">
      We're thrilled to have you join our community! Get ready to meet new people, make connections, and experience the best video chat platform.
    </p>
    <a href="https://searchincity.com" style="display: inline-block; background-color: #00E676; color: #000000; font-weight: bold; padding: 14px 28px; border-radius: 8px; text-decoration: none; font-size: 16px;">
      Start Chatting Now
    </a>
  </div>
</div>`, templatePurchase: `<div style="background-color: #0F172A; color: #ffffff; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; padding: 40px 20px; text-align: center;">
  <div style="max-width: 600px; margin: 0 auto; background-color: #1E293B; border-radius: 16px; padding: 40px; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
    <h1 style="color: #00E676; margin-bottom: 20px; font-size: 28px;">Payment Successful!</h1>
    <p style="font-size: 16px; line-height: 1.6; color: #cbd5e1; margin-bottom: 20px;">
      Hi <strong>%nameuser%</strong>,
    </p>
    <p style="font-size: 16px; line-height: 1.6; color: #cbd5e1; margin-bottom: 10px;">
      Thank you for your purchase. We've successfully processed your payment for <strong style="color: #00E676;">%packname%</strong>.
    </p>
    <a href="https://searchincity.com" style="display: inline-block; background-color: #00E676; color: #000000; font-weight: bold; padding: 14px 28px; border-radius: 8px; text-decoration: none; font-size: 16px;">
      Return to App
    </a>
  </div>
</div>`}); } if (adminCount === 0) {
      return res.json({ installed: false, error: 'No admin or settings found', dbName });
    }
    
    
    // Setup default pages
    const ppCount = await Page.countDocuments({ slug: 'privacy-policy' });
    if (ppCount === 0) {
      await Page.create({
        slug: 'privacy-policy',
        title: 'Privacy Policy',
        content: '<h2>Privacy Policy</h2><p>This is the generated privacy policy.</p>',
        showInFooter: true
      });
    }

    const tosCount = await Page.countDocuments({ slug: 'terms-of-service' });
    if (tosCount === 0) {
      await Page.create({
        slug: 'terms-of-service',
        title: 'Terms of Service',
        content: '<h2>Terms of Service</h2><p>This is the generated terms of service.</p>',
        showInFooter: true
      });
    }

      res.json({ installed: true, dbName });
  } catch (err) {
    console.error('Install check error:', err); res.json({ installed: false, error: err.message });
  }
});

app.post('/api/install/verify-license', async (req, res) => {
  try {
    const { purchaseCode, domain } = req.body;
    
    // Proxy request to DevSnaplix API to avoid CORS issues
    const response = await fetch('https://devsnaplix-api.gadohost.com/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purchaseCode, domain })
    });
    
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (err) {
    console.error('License verification proxy error:', err);
    res.status(500).json({ success: false, error: 'Failed to contact license server.' });
  }
});

app.post('/api/install/test-db', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1 && (await Admin.countDocuments() || await User.countDocuments({ role: 'admin' }))) {
      return res.status(403).json({ success: false, error: 'Application is already installed.' });
    }
    const uri = process.env.MONGODB_URI;
    if (!uri) return res.status(400).json({ success: false, error: 'Missing MONGODB_URI in .env file' });
    
    if (mongoose.connection.readyState === 1) {
      return res.json({ success: true, message: 'Connection successful!' });
    }

    const testConn = await mongoose.createConnection(uri, {
      serverSelectionTimeoutMS: 5000,
    }).asPromise();
    
    await testConn.close();
    res.json({ success: true, message: 'Connection successful!' });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/install/finalize', async (req, res) => {
  try {
    const { adminUsername, adminEmail, adminPassword, siteName, siteUrl, licenseKey, purchaseCode } = req.body;
    
    if (!adminUsername || !adminEmail || !adminPassword || !siteName || !siteUrl) {
      return res.status(400).json({ success: false, error: 'Missing required fields' });
    }

    const mongodbUri = process.env.MONGODB_URI;
    if (!mongodbUri) {
      return res.status(400).json({ success: false, error: 'MONGODB_URI not found in .env' });
    }

    // Connect if not already connected
    console.log('ReadyState:', mongoose.connection.readyState); if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(mongodbUri);
    }

    // Security check: Prevent re-installing over an existing production setup
    const existingAdmin = await User.countDocuments({ role: 'admin' });
    const existingRealAdmin = await Admin.countDocuments();
    if (existingAdmin > 0 || existingRealAdmin > 0) {
      return res.status(403).json({ success: false, error: 'Application is already installed and protected.' });
    }
    
    // Never erase members. A database with people in it but no admin is repaired with scripts/create-admin.mjs.
    if (await User.countDocuments() > 0) {
      return res.status(403).json({ success: false, error: 'This database already has members. Use scripts/create-admin.mjs to add an admin.' });
    }
    if (String(adminPassword).length < 8) return res.status(400).json({ success: false, error: 'Use a password of at least 8 characters' });

    // 4. Create Admin User
    const hashedPassword = await bcrypt.hash(adminPassword, 10);
    const adminUser = new User({
      id: `admin_${Date.now()}`,
      username: adminUsername,
      email: adminEmail,
      passwordHash: hashedPassword,
      role: 'admin',
      gems: 999999,
      country: 'Global',
      gender: 'other',
      createdAt: new Date(),
    });
    await adminUser.save();
    
    // 5. Create / Update Settings
    await Settings.deleteMany({ type: 'admin_settings' });
    const newSettings = new Settings({
      type: 'admin_settings',
      siteName: siteName,
      logoUrl: '',
      faviconUrl: 'V',
      seoTitle: siteName,
      seoDescription: '',
      seoKeywords: '',
      googleAnalyticsId: '',
      paypalClientId: '',
      paypalSecret: '',
      stripePublishableKey: '',
      stripeSecretKey: '',
      razorpayKeyId: '',
      razorpayKeySecret: '',
      defaultGemsForNewUser: 100,
      licenseKey: licenseKey,
      purchaseCode: purchaseCode,
      updatedAt: new Date()
    });
    await newSettings.save();
    
    res.json({ success: true, message: 'Installation successful!' });
  } catch (err) {
    console.error('Installation error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Auth Login

app.post('/api/auth/fcm-token', authMiddleware, async (req: any, res: any) => {
  try {
    const { token } = req.body;
    if (token && req.user) {
      await User.findOneAndUpdate({ id: req.user.id }, { fcmToken: token });
      return res.json({ success: true });
    }
    res.status(400).json({ error: 'Token required' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save FCM token' });
  }
});


  // ---- member sign-in ----
  const GENDERS = ['male', 'female', 'other'];
  const session = (user: any, extra: object = {}) => ({
    token: generateToken({ id: user.id, username: user.username, role: user.role }),
    user: selfUser(user), ...extra,
  });
  /** Creates an account, unless the admin has closed sign-ups. */
  const newMember = async (fields: any) => {
    const controls = await getControls();
    if (controls.maintenanceMode) throw new SignInError(controls.maintenanceMessage, 503);
    if (!controls.registrationEnabled) throw new SignInError('New sign-ups are closed at the moment.', 403);
    const hex = crypto.randomBytes(5).toString('hex');
    const id = `${fields.prefix}_${hex}`;
    delete fields.prefix;
    return User.create({
      id, username: id, name: `Guest ${hex.slice(0, 5)}`, email: `${id}@guest.searchincity.com`,
      avatar: `https://api.dicebear.com/9.x/avataaars/png?seed=${id}`, gender: 'other',
      interests: ['Chat', 'Fun'], gems: controls.bonusGems, ...fields,
    });
  };
  const switchedOff = async (key: string) =>
    ((await Settings.findOne({ type: 'admin_settings' }).lean()) as any)?.[key] === false;
  const signInRoute = (fn: (req: any) => Promise<any>) => async (req: any, res: any) => {
    try {
      res.json(await fn(req));
    } catch (e: any) {
      if (e instanceof SignInError) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error('[signin]', e.message);
      res.status(500).json({ error: 'Sign-in failed' });
    }
  };

  // A guest without Firebase. The key returned here is the only way back into the account.
  app.post('/api/auth/guest', signInRoute(async (req) => {
    if (await switchedOff('guestLogin')) throw new SignInError('Guest sign-in is switched off', 403);
    const gender = GENDERS.includes(req.body?.gender) ? req.body.gender : 'other';
    const key = req.body?.guestKey;
    if (typeof key === 'string' && key.length >= 32) {
      const user = await User.findOne({ guestSecretHash: sha256(key) });
      if (user) {
        if (user.isBanned) throw new SignInError('This account has been suspended', 403);
        return session(user, { guestKey: key });
      }
    }
    const guestKey = crypto.randomBytes(24).toString('hex');
    const user = await newMember({ prefix: 'guest', gender, guestSecretHash: sha256(guestKey) });
    return session(user, { guestKey, isNewUser: true });
  }));

  // Google, phone, Apple, Facebook, X and Firebase guests: the app sends the Firebase ID token.
  app.post('/api/auth/social', signInRoute(async (req) => {
    const { idToken, gender, name } = req.body || {};
    if (typeof idToken !== 'string' || !idToken) throw new SignInError('Sign-in token is missing', 400);
    const t: any = await verifyFirebaseToken(idToken);
    const provider = t.firebase?.sign_in_provider;
    const toggle = PROVIDER_SWITCH[provider];
    if (!toggle) throw new SignInError('This sign-in method is not supported', 403);
    if (await switchedOff(toggle)) throw new SignInError('This sign-in method is switched off', 403);

    const email = t.email_verified && t.email ? String(t.email).toLowerCase() : '';
    const phone = t.phone_number ? String(t.phone_number) : '';
    let user: any = await User.findOne({ firebaseUid: t.uid });

    // An account from before this check existed, for an address or number that is now proven.
    if (!user && (email || phone)) {
      user = await User.findOne({
        role: 'user', isDemo: { $ne: true }, firebaseUid: null,
        $or: [...(email ? [{ email }] : []), ...(phone ? [{ verifiedPhone: phone }, { email: phone }] : [])],
      });
      if (user) {
        // Whoever could get into it before (old shared password, old session) is shut out.
        user.firebaseUid = t.uid;
        user.passwordHash = undefined;
        user.guestSecretHash = undefined;
        user.sessionsRevokedAt = new Date();
        if (phone) user.verifiedPhone = phone;
        await user.save();
      }
    }

    let isNewUser = false;
    if (user) {
      if (user.role !== 'user') throw new SignInError('Admins sign in with their password', 403);
      if (user.isBanned) throw new SignInError('This account has been suspended', 403);
    } else {
      const shownName = String(t.name || (provider === 'anonymous' ? '' : name) || '').trim().slice(0, 50);
      user = await newMember({
        prefix: provider === 'anonymous' ? 'guest' : 'user',
        firebaseUid: t.uid,
        gender: GENDERS.includes(gender) ? gender : 'other',
        ...(shownName ? { name: shownName } : {}),
        ...(email ? { email } : {}),
        ...(phone ? { phone, verifiedPhone: phone } : {}),
        ...(t.picture ? { avatar: t.picture } : {}),
        age: 22, country: 'United States', countryCode: 'US',
      });
      isNewUser = true;
      if (email) {
        const st: any = await Settings.findOne({ type: 'admin_settings' }).lean();
        if (st?.templateWelcome) sendSystemEmail(email, 'Welcome to SearchInCity!', st.templateWelcome.replace(/%nameuser%/g, user.name.replace(/[<>&]/g, '')));
      }
    }
    return session(user, { isNewUser });
  }));

  // Password log-in for accounts that have a password: admins, and members an admin gave one to.
  // It never creates an account.
  app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const normalizedUsername = username.toLowerCase().replace(/[^a-z0-9_]/g, '_').substring(0, 20);

    const key = `${req.socket.remoteAddress}|${normalizedUsername}`;
    const tries = failed.get(key);
    if (tries && tries.until > Date.now() && tries.n >= LIMIT) {
      return res.status(429).json({ error: 'Too many wrong passwords. Try again in 15 minutes.' });
    }
    const wrong = () => {
      if (failed.size > 10000) failed.clear();
      const t = failed.get(key);
      failed.set(key, { n: t && t.until > Date.now() ? t.n + 1 : 1, until: Date.now() + WINDOW });
      return res.status(401).json({ error: 'Invalid credentials' });
    };

    let adminUser = await Admin.findOne({ username: normalizedUsername });
    if (adminUser) {
      if (bcrypt.compareSync(password, adminUser.passwordHash as string)) {
        if (adminUser.disabled) return res.status(403).json({ error: 'This admin account is switched off' });
        failed.delete(key);
        await Admin.updateOne({ _id: adminUser._id }, { lastLoginAt: new Date() });
        const token = generateToken({ id: adminUser.id, username: adminUser.username, role: adminUser.role });
        const adminObj = adminUser.toObject();
        delete adminObj.passwordHash;
        return res.json({ token, user: adminObj });
      } else {
        return wrong();
      }
    }

    // The exact id first: ids longer than a username would otherwise be cut short.
    const user = await User.findOne({ $or: [{ username }, { username: normalizedUsername }, { email: username }] });

    if (user) {
      if (!isBuiltInPassword(password) && user.passwordHash && bcrypt.compareSync(password, user.passwordHash as string)) {
        if (user.isBanned) return res.status(403).json({ error: 'This account has been suspended' });
        failed.delete(key);
        const token = generateToken({ id: user.id, username: user.username, role: user.role });
        return res.json({ token, user: selfUser(user) });
      } else {
        return wrong();
      }
    }

    return wrong();
  } catch (e: any) {
    console.error('[signin] password log-in:', e.message);
    res.status(500).json({ error: 'Log-in failed' });
  }
});

app.get('/api/webrtc/ice-servers', async (req: any, res: any) => {
  try {
    const settings = await Settings.findOne({ type: 'admin_settings' });
    const provider = settings?.activeWebrtcProvider || 'default';

    if (provider === 'twilio' && settings?.twilioAccountSid && settings?.twilioAuthToken) {
      // Basic auth for Twilio REST API to generate ephemeral Network Traversal Service tokens
      const sid = settings.twilioAccountSid;
      const token = settings.twilioAuthToken;
      const auth = Buffer.from(`${sid}:${token}`).toString('base64');
      
      const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Tokens.json`, {
        method: 'POST',
        headers: { 'Authorization': `Basic ${auth}` }
      });
      if (response.ok) {
        const data = await response.json();
        return res.json({ iceServers: data.ice_servers });
      }
    } else if (provider === 'metered' && settings?.meteredApiKey) {
      // Metered Video TURN API
      const response = await fetch(`https://${settings.meteredApiKey}.metered.live/api/v1/turn/credentials?apiKey=${settings.meteredApiKey}`);
      if (response.ok) {
        const data = await response.json();
        return res.json({ iceServers: data });
      }
    } else if (provider === 'xirsys' && settings?.xirsysDomain && settings?.xirsysSecret) {
      const auth = Buffer.from(`${settings.xirsysDomain}:${settings.xirsysSecret}`).toString('base64');
      const response = await fetch(`https://global.xirsys.net/_turn/MyFirstApp`, {
        method: 'PUT',
        headers: { 'Authorization': `Basic ${auth}` }
      });
      if (response.ok) {
        const data = await response.json();
        if (data.v && data.v.iceServers) {
          return res.json({ iceServers: [data.v.iceServers] });
        }
      }
    }

    // Default fallback (Google STUN only)
    return res.json({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });
  } catch (error) {
    console.error('ICE Server fetch error:', error);
    return res.json({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });
  }
});

app.get('/api/auth/me', authMiddleware, async (req: any, res: any) => {
  try {
    if (req.user.isAdminAccount) {
      return res.json({ user: { id: req.user.id, username: req.user.username, role: 'admin' } });
    }
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user: selfUser(user) });
  } catch (e) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.put('/api/users/me', authMiddleware, async (req: any, res: any) => {
  try {
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ error: 'User not found' });
    
    const allowedUpdates = ['name', 'username', 'avatar', 'bio', 'age', 'phone', 'address', 'gender', 'country', 'countryCode'];
    
    // Check if username is being updated and is valid
    if (req.body.username && req.body.username !== user.username) {
      const username = req.body.username.toLowerCase();
      if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        return res.status(400).json({ error: 'Username must be 3-20 characters long and can only contain lowercase letters, numbers, and underscores.' });
      }
      const existingUser = await User.findOne({ username }) || await Admin.findOne({ username });
      if (existingUser) {
        return res.status(400).json({ error: 'Username is already taken' });
      }
      user.username = username;
    }

    allowedUpdates.forEach(field => {
      if (req.body[field] !== undefined) {
        (user as any)[field] = req.body[field];
      }
    });

    // Auto-update default avatar if gender changed and they are using a default one
    if (req.body.gender && user.avatar && user.avatar.startsWith('/images/avatars/')) {
       const randomAvatarNum = Math.floor(Math.random() * 10) + 1;
       user.avatar = `/images/avatars/${req.body.gender}-${randomAvatarNum}.svg`;
    }
    
    await user.save();
    res.json({ success: true, user: selfUser(user) });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});


}
