// Creates an admin account, or resets its password. Reads the values from the environment so the
// password never appears in the command history:
//   ADMIN_USER=name ADMIN_PASS='at least 10 characters' node scripts/create-admin.mjs
import 'dotenv/config';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';

const username = String(process.env.ADMIN_USER || '').toLowerCase();
const password = process.env.ADMIN_PASS || '';
if (!/^[a-z0-9_]{3,20}$/.test(username) || password.length < 10) {
  console.error('Set ADMIN_USER (3-20 letters, numbers or _) and ADMIN_PASS (at least 10 characters).');
  process.exit(1);
}
await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/searchincity');
const db = mongoose.connection.db;
if (await db.collection('users').findOne({ username })) {
  console.error('A member already uses that username. Choose another.');
  process.exit(1);
}
await db.collection('admins').updateOne(
  { username },
  {
    $set: { passwordHash: await bcrypt.hash(password, 10), role: 'admin', disabled: false, sessionsRevokedAt: new Date() },
    $setOnInsert: { id: `adm_${crypto.randomUUID()}`, createdAt: new Date() },
  },
  { upsert: true },
);
console.log(`Admin "${username}" is ready.`);
await mongoose.disconnect();
