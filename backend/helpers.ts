import dotenv from 'dotenv';
dotenv.config();
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import bcrypt from 'bcryptjs';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import mongoose from 'mongoose';
import { User, Admin, Settings } from './models/index.js';
import { identify, bearer, AuthError } from './security.js';
import { seedDummyData } from './dummyData.js';

if (!process.env.JWT_SECRET) {
  console.error("FATAL ERROR: JWT_SECRET environment variable is not set. Refusing to start for security reasons.");
  process.exit(1);
}
const JWT_SECRET = process.env.JWT_SECRET;
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/searchincity';
const DEMO_MODE = process.env.DEMO_MODE === 'true';

let isMongoConnected = false;



// Mailer Utility
const sendSystemEmail = async (to: string, subject: string, html: string) => {
  const settings = await Settings.findOne({ type: 'admin_settings' });
  if (!settings) return false;

  const mailDriver = (settings as any).mailDriver || 'sendmail';
  const fromName = (settings as any).mailFromName || 'SearchInCity';
  const fromEmail = (settings as any).mailFromEmail || 'noreply@searchincity.com';
  const sender = `"${fromName}" <${fromEmail}>`;

  let transporter;
  if (mailDriver === 'smtp') {
    transporter = nodemailer.createTransport({
      host: (settings as any).smtpHost,
      port: parseInt((settings as any).smtpPort || '587'),
      secure: parseInt((settings as any).smtpPort || '587') === 465,
      auth: {
        user: (settings as any).smtpUser,
        pass: (settings as any).smtpPass,
      }
    });
  } else {
    // sendmail
    transporter = nodemailer.createTransport({
      sendmail: true,
      newline: 'unix',
      path: '/usr/sbin/sendmail'
    });
  }

  try {
    const info = await transporter.sendMail({
      from: sender,
      to,
      subject,
      html
    });
    console.log('Email sent: ' + info.messageId);
    return true;
  } catch (err) {
    console.error('Error sending email:', err);
    return false;
  }
};

const sendPurchaseEmail = async (user: any, packName: string, price: number) => {
  if (user && user.email) {
    const settings = await Settings.findOne({ type: 'admin_settings' });
    if (settings && (settings as any).templatePurchase) {
      const html = (settings as any).templatePurchase
        .replace(/%nameuser%/g, user.name || user.username)
        .replace(/%packname%/g, packName)
        .replace(/%price%/g, price.toString());
      sendSystemEmail(user.email, 'Purchase Confirmation', html);
    }
  }
};



// First start on a new server: creates the first admin from the environment. Does nothing once
// any admin exists, so changing these values later cannot take over an account.
async function bootstrapAdmin() {
  const username = String(process.env.BOOTSTRAP_ADMIN_USER || '').toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
  if (!username || !password) return;
  if (await Admin.countDocuments() || await User.countDocuments({ role: 'admin' })) return;
  if (!/^[a-z0-9_]{3,20}$/.test(username) || password.length < 10) {
    console.warn('BOOTSTRAP_ADMIN_USER needs 3-20 letters/numbers/_ and BOOTSTRAP_ADMIN_PASSWORD 10+ characters. No admin created.');
    return;
  }
  await Admin.create({ id: `adm_${crypto.randomUUID()}`, username, passwordHash: await bcrypt.hash(password, 10) });
  console.log(`First admin "${username}" created.`);
}

// TESTING ONLY (EMBEDDED_DB=true): a throwaway MongoDB inside this server, so a demo needs no
// database account. Everything in it is lost when the server restarts.
async function startTestDatabase(): Promise<string> {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const server = await MongoMemoryServer.create({ instance: { args: ['--wiredTigerCacheSizeGB', '0.25'] } });
  console.warn('[database] TEST DATABASE in use: all data is lost when the server restarts.');
  return server.getUri('searchincity');
}

// Attempt MongoDB Connection
async function connectDB() {
  try {
    mongoose.set('strictQuery', false);
    await mongoose.connect(process.env.EMBEDDED_DB === 'true' ? await startTestDatabase() : MONGODB_URI, {
      serverSelectionTimeoutMS: 15000,
    });
    isMongoConnected = true;
    console.log('Successfully connected to MongoDB server!');
    await bootstrapAdmin();
    await seedDummyData().catch((e: any) => console.error('[database] dummy data failed:', e.message));
  } catch (err: any) {
    isMongoConnected = false;
    console.warn('MongoDB connection failed or timed out. Check IP whitelist.', err.message);
  }
}



// Helper: JWT Sign / Verify
function generateToken(payload: object): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

async function authMiddleware(req: any, res: any, next: any) {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
  try {
    req.user = await identify(token, JWT_SECRET);
    next();
  } catch (err: any) {
    if (err instanceof AuthError) return res.status(err.status).json({ error: err.message });
    console.error('[auth]', err.message);
    res.status(500).json({ error: 'Could not check your sign-in' });
  }
}



async function sendPushNotification(userId: string, title: string, body: string, data: any = {}) {
  try {
    const user = await User.findOne({ id: userId });
    if (!user || !user.fcmToken) return;

    const settings: any = await Settings.findOne({ type: 'admin_settings' });
    if (!settings || !settings.firebaseServiceAccount || settings.firebaseServiceAccount.length < 10) return;

    if (!getApps().some(a => a.name === '[DEFAULT]')) {
      initializeApp({ credential: cert(JSON.parse(settings.firebaseServiceAccount)) });
    }

    const message = {
      notification: { title, body },
      data: data,
      token: user.fcmToken
    };

    await getMessaging().send(message);
  } catch (err) {
    console.error('Push Notification Error:', err);
  }
}


// File Upload Configuration
const storage = multer.diskStorage({
  destination: (req: any, file: any, cb: any) => {
    let dir = 'public/images/';
    if (file.fieldname === 'avatar') dir = 'public/images/users/';
    else if (file.fieldname === 'logo' || file.fieldname === 'favicon') dir = 'public/images/';
    else if (file.fieldname === 'giftImage') dir = 'public/images/gift/';
    else if (file.fieldname === 'video') dir = 'public/uploads/videos/';
    
    if (!fs.existsSync(dir)){
      fs.mkdirSync(dir, { recursive: true });
    }
    cb(null, dir);
  },
  filename: (req: any, file: any, cb: any) => {
    if (file.fieldname === 'logo') {
      cb(null, 'logo.png');
    } else if (file.fieldname === 'favicon') {
      const ext = path.extname(file.originalname);
      cb(null, `favicon${ext}`);
    } else {
      cb(null, file.fieldname + '-' + Date.now() + path.extname(file.originalname));
    }
  }
});
const upload = multer({ 
  storage: storage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (file.fieldname === 'video') {
      if (ext !== '.mp4' && ext !== '.webm' && ext !== '.mkv' && ext !== '.mov') {
        return cb(new Error('Only videos are allowed for video field'));
      }
    } else if (file.fieldname === 'backup') {
        if (ext !== '.zip') return cb(new Error('Only ZIP backups are allowed'));
    } else if (file.fieldname === 'avatar' && ext === '.svg') {
        return cb(new Error('SVG images are not allowed for profile photos'));
    } else {
      if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg' && ext !== '.gif' && ext !== '.webp' && ext !== '.ico' && ext !== '.svg') {
        return cb(new Error('Only images are allowed'));
      }
    }
    cb(null, true);
  },
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB limit
});

export { generateToken, sendPurchaseEmail, 
  authMiddleware, upload, sendSystemEmail, sendPushNotification, JWT_SECRET, DEMO_MODE, isMongoConnected, connectDB
};
