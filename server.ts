import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';
import http from 'http';
import { createServer as createViteServer } from 'vite';
import { Server as SocketIOServer } from 'socket.io';
import multer from 'multer';
import fs from 'fs';

import * as models from './backend/models/index.js';
import * as helpers from './backend/helpers.js';
import setupSocket from './backend/socket.js';

import setupAuthRoutes from './backend/routes/auth.js';
import setupSocialRoutes from './backend/routes/social.js';
import setupAdminRoutes from './backend/routes/admin.js';
import setupDemoRoutes from './backend/routes/demo.js';
import setupGiftsRoutes from './backend/routes/gifts.js';
import setupPaymentsRoutes from './backend/routes/payments.js';
import setupVipRoutes from './backend/routes/vip.js';
import setupCoreRoutes from './backend/routes/core.js';
import setupUsersRoutes from './backend/routes/users.js';
import setupDatingRoutes from './backend/routes/dating.js';
import setupAdminDataRoutes, { auditTrail } from './backend/routes/adminData.js';
import { identify, bearer } from './backend/security.js';
import { controlGate } from './backend/controls.js';

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;

// Stripe signs the exact raw bytes, so keep them for the webhook route only.
app.use(express.json({
  verify: (req: any, _res: any, buf: Buffer) => {
    if (req.originalUrl?.startsWith('/api/payments/stripe/webhook')) req.rawBody = buf;
  },
}));

// Expose public directories
app.use(express.static('public'));

// Member-facing switches (maintenance mode, features) come before every route.
app.use(controlGate(async (req) => {
  try { return (await identify(bearer(req), helpers.JWT_SECRET)).role === 'admin'; } catch { return false; }
}));

// ONE gate for everything under /api/admin. It runs before any route, so nothing (not even a file
// upload) is processed for someone who is not an admin. Reading settings is the only public call.
app.use('/api/admin', async (req: any, res: any, next: any) => {
  if (req.method === 'GET' && req.path.toLowerCase().replace(/\/$/, '') === '/settings') return next();
  helpers.authMiddleware(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    if (helpers.DEMO_MODE && req.method !== 'GET') {
      return res.status(403).json({ error: 'Demo Mode is enabled. Please disable it in .env to save changes.' });
    }
    next();
  });
});
app.use('/api/admin', auditTrail(models.AuditLog));

setupAuthRoutes(app, io, models, helpers);
setupSocialRoutes(app, io, models, helpers);
setupAdminRoutes(app, io, models, helpers);
setupDemoRoutes(app, io, models, helpers);
setupGiftsRoutes(app, io, models, helpers);
setupPaymentsRoutes(app, io, models, helpers);
setupVipRoutes(app, io, models, helpers);
setupCoreRoutes(app, io, models, helpers);
setupUsersRoutes(app, io, models, helpers);
setupDatingRoutes(app, io, models, helpers);
setupAdminDataRoutes(app, io, models, helpers);

setupSocket(app, io, models, helpers);

helpers.connectDB();

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use('/images', express.static(path.join(process.cwd(), 'public', 'images')));
    app.use('/videos', express.static(path.join(process.cwd(), 'public', 'videos')));
    app.use(express.static(distPath, { index: false }));
    app.get('*', async (req, res) => {
      try {
        const indexPath = path.join(distPath, 'index.html');
        let html = fs.readFileSync(indexPath, 'utf-8');
        const st = await models.Settings.findOne({ type: 'admin_settings' });
        if (st && (st.seoTitle || st.siteName)) {
          const title = st.seoTitle || st.siteName;
          html = html.replace(/<title>.*?<\/title>/, `<title>${title}</title>`);
        }
        res.send(html);
      } catch (err) {
        res.sendFile(path.join(distPath, 'index.html'));
      }
    });
  }

  server.listen(Number(PORT), '0.0.0.0', () => console.log(`Server active on http://0.0.0.0:${PORT}`));
}

startServer();
