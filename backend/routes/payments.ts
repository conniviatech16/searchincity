import mongoose from 'mongoose';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import Stripe from 'stripe';
import setupGateways from '../payments/gateways.js';
import { revokePurchase } from '../payments/ledger.js';
import { SignedDataVerifier, Environment } from '@apple/app-store-server-library';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export default function setup(app: any, io: any, models: any, helpers: any) {
  const { User, Gift, History, Message, Report, ContactMessage, Notification, Settings, Purchase, Pack, VipPlan, Admin } = models;
  const { sendPurchaseEmail, authMiddleware, upload, sendSystemEmail, sendPushNotification, JWT_SECRET, DEMO_MODE } = helpers;
  
  // StoreKit 2: the app sends a transaction signed by Apple (JWS). Apple's library checks the
  // signature and certificate chain up to the pinned Apple root.
  const appleRoot = () => fs.readFileSync(path.join(process.cwd(), 'backend', 'certs', 'AppleRootCA-G3.pem'));
  function appleVerifier(claimedEnvironment: unknown) {
    const environment = claimedEnvironment === 'Production' ? Environment.PRODUCTION : Environment.SANDBOX;
    const appAppleId = Number(process.env.APPLE_APP_ID) || undefined;
    if (environment === Environment.PRODUCTION && !appAppleId) throw new Error('Server is not configured with APPLE_APP_ID');
    const root = Buffer.from(appleRoot().toString().replace(/-----[^-]+-----|\s/g, ''), 'base64');   // DER
    return new SignedDataVerifier([root], true, environment, process.env.APPLE_BUNDLE_ID || 'com.sicuser.app', appAppleId);
  }
  async function verifyAppleTransaction(jws: string, expectedProductId: string): Promise<{ valid: boolean; transactionId?: string; error?: string }> {
    try {
      // Read (unverified) only to pick which environment to verify against.
      const claimed = JSON.parse(Buffer.from(jws.split('.')[1], 'base64url').toString('utf8'));
      const t = await appleVerifier(claimed.environment).verifyAndDecodeTransaction(jws);
      if (t.productId !== expectedProductId) return { valid: false, error: 'Receipt does not contain this product' };
      if (t.revocationDate) return { valid: false, error: 'This purchase was refunded' };
      if (!t.transactionId) return { valid: false, error: 'Missing transaction id' };
      return { valid: true, transactionId: t.transactionId };
    } catch (e: any) {
      return { valid: false, error: `Apple verification failed: ${e.message || e.status}` };
    }
  }

  // Helper: Verify Apple App Store Receipt (StoreKit 1)
  async function verifyAppleReceipt(receiptData: string, sharedSecret: string | undefined, expectedProductId: string): Promise<{ valid: boolean; productId?: string; transactionId?: string; error?: string }> {
    try {
      const payload: any = { 'receipt-data': receiptData };
      if (sharedSecret) payload.password = sharedSecret;

      // 1. Try Production Apple verifyReceipt endpoint
      let res = await fetch('https://buy.itunes.apple.com/verifyReceipt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      let data: any = await res.json();

      // 2. Status 21007 indicates sandbox receipt sent to production URL -> retry against sandbox endpoint
      if (data && data.status === 21007) {
        res = await fetch('https://sandbox.itunes.apple.com/verifyReceipt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        data = await res.json();
      }

      if (data && data.status === 0) {
        const inApp = data.receipt?.in_app || data.latest_receipt_info || [];
        // A genuine receipt is not enough: it must be from OUR app and contain the claimed
        // product, otherwise a cheap purchase could be redeemed for the biggest pack.
        const bundleId = process.env.APPLE_BUNDLE_ID || 'com.sicuser.app';
        if (data.receipt?.bundle_id !== bundleId) return { valid: false, error: 'Receipt belongs to a different app' };
        const latest = [...inApp].reverse().find((t: any) => t.product_id === expectedProductId && !t.cancellation_date);
        if (!latest?.transaction_id) return { valid: false, error: 'Receipt does not contain this product' };
        return {
          valid: true,
          productId: latest.product_id,
          transactionId: latest.transaction_id
        };
      }
      return { valid: false, error: `Apple verification returned status code: ${data?.status ?? 'unknown'}` };
    } catch (err: any) {
      return { valid: false, error: err.message };
    }
  }

  // ---- Google Play Developer API ----
  // Outside production the two Google hosts can be pointed at a local fake for tests.
  const googleHost = (real: string) =>
    process.env.NODE_ENV !== 'production' && process.env.GOOGLE_API_BASE ? process.env.GOOGLE_API_BASE : real;
  const googlePackage = () => process.env.GOOGLE_PLAY_PACKAGE || 'com.sicuser.app';
  const googlePurchaseUrl = (productId: string, token: string) =>
    `${googleHost('https://androidpublisher.googleapis.com')}/androidpublisher/v3/applications/${googlePackage()}` +
    `/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`;

  async function googleAccessToken(): Promise<string> {
    const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    // Fail closed: without credentials no purchase can be verified.
    if (!json) throw new Error('Server is not configured with GOOGLE_SERVICE_ACCOUNT_JSON');
    const creds = JSON.parse(json);
    const now = Math.floor(Date.now() / 1000);
    const encode = (o: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iss: creds.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now
    })}`;
    const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(creds.private_key, 'base64url');
    const r = await fetch(`${googleHost('https://oauth2.googleapis.com')}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${unsigned}.${signature}`
    });
    const data: any = await r.json();
    if (!data.access_token) throw new Error('Failed to obtain Google OAuth access token');
    return data.access_token;
  }

  // The app sends the purchase token itself, or JSON that contains it.
  function googlePurchaseToken(receipt: string): string | null {
    try {
      const parsed = JSON.parse(receipt);
      if (typeof parsed?.purchaseToken === 'string') return parsed.purchaseToken;
    } catch (_) {}
    const raw = receipt.trim();
    return raw.length > 20 && !raw.startsWith('{') ? raw : null;
  }

  async function verifyGoogleReceipt(receipt: string, productId: string): Promise<{ valid: boolean; pending?: boolean; purchaseToken?: string; accessToken?: string; acknowledged?: boolean; error?: string }> {
    try {
      const purchaseToken = googlePurchaseToken(receipt);
      if (!purchaseToken) return { valid: false, error: 'Invalid Google Play receipt payload: missing purchaseToken' };
      const accessToken = await googleAccessToken();
      const r = await fetch(googlePurchaseUrl(productId, purchaseToken), { headers: { Authorization: `Bearer ${accessToken}` } });
      const data: any = await r.json();
      // purchaseState: 0 = Purchased, 1 = Canceled, 2 = Pending
      if (r.ok && data.purchaseState === 0) {
        return { valid: true, purchaseToken, accessToken, acknowledged: data.acknowledgementState === 1 || data.consumptionState === 1 };
      }
      if (r.ok && data.purchaseState === 2) return { valid: false, pending: true, error: 'Payment is still pending' };
      return { valid: false, error: data?.error?.message || `Google Play purchase is not valid (state: ${data.purchaseState})` };
    } catch (e: any) {
      return { valid: false, error: `Google Play receipt verification failed: ${e.message}` };
    }
  }

  // Google refunds a purchase that is not acknowledged within 3 days. Called only AFTER the gems
  // are credited. A failure is not fatal: the app consumes the purchase (which also acknowledges
  // it), and any repeat verify call tries again.
  async function acknowledgeGooglePurchase(productId: string, purchaseToken: string, accessToken: string) {
    try {
      const r = await fetch(`${googlePurchaseUrl(productId, purchaseToken)}:acknowledge`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (!r.ok) console.error(`[google-play] acknowledge failed (${r.status}) for ${productId}`);
    } catch (e: any) {
      console.error('[google-play] acknowledge failed:', e.message);
    }
  }

  // ---- Google Play refunds ----
  // Google does not call us about a refund by default, so we ask for the list of voided purchases.
  // It covers the last 30 days; revoking is idempotent, so reading the same entry again is harmless.
  // Refunds issued in Play Console WITHOUT "revoke" are not in this list.
  async function sweepGoogleVoided(): Promise<{ checked: number; revoked: number }> {
    const accessToken = await googleAccessToken();
    const url = `${googleHost('https://androidpublisher.googleapis.com')}/androidpublisher/v3/applications/${googlePackage()}/purchases/voidedpurchases`;
    let checked = 0, revoked = 0, token = '';
    for (let page = 0; page < 25; page++) {   // 25 pages x 1000; Google allows 30 calls per 30 s
      const r = await fetch(token ? `${url}?token=${encodeURIComponent(token)}` : url, { headers: { Authorization: `Bearer ${accessToken}` } });
      const data: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`Voided purchases request failed (${r.status}): ${data?.error?.message || ''}`);
      for (const v of data.voidedPurchases || []) {
        if (!v.purchaseToken) continue;
        checked++;
        const key = `google_${crypto.createHash('sha256').update(v.purchaseToken).digest('hex')}`;
        // voidedReason 7 = chargeback
        if (await revokePurchase(models, key, Number(v.voidedReason) === 7 ? 'disputed' : 'refunded')) revoked++;
      }
      token = data.tokenPagination?.nextPageToken || '';
      if (!token) break;
    }
    return { checked, revoked };
  }
  const runVoidedSweep = () => {
    if (!process.env.GOOGLE_SERVICE_ACCOUNT_JSON || mongoose.connection.readyState !== 1) return;
    sweepGoogleVoided().catch((e: any) => console.error('[google-play] refund check failed:', e.message));
  };
  setTimeout(runVoidedSweep, 60_000).unref();
  setInterval(runVoidedSweep, 3600_000).unref();

  // Same check on demand, for an admin who has just issued a refund.
  app.post('/api/admin/payments/google/sweep-voided', authMiddleware, async (req: any, res: any) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    try { res.json({ success: true, ...(await sweepGoogleVoided()) }); }
    catch (e: any) { res.status(502).json({ error: e.message }); }
  });

  // ---- Apple refunds ----
  // App Store Server Notifications V2. Set this URL in App Store Connect. Authenticated by Apple's
  // signature on the payload, not by a login.
  app.post('/api/payments/apple/notifications', async (req: any, res: any) => {
    const signed = req.body?.signedPayload;
    if (!signed || typeof signed !== 'string') return res.status(400).json({ error: 'Missing signedPayload' });
    let note: any, transaction: any;
    try {
      const claimed = JSON.parse(Buffer.from(signed.split('.')[1], 'base64url').toString('utf8'));
      const verifier = appleVerifier((claimed.data || claimed.summary)?.environment);
      note = await verifier.verifyAndDecodeNotification(signed);
      if (note.data?.signedTransactionInfo) transaction = await verifier.verifyAndDecodeTransaction(note.data.signedTransactionInfo);
    } catch (e: any) {
      console.error('[apple] notification rejected:', e.message || e.status);
      return res.status(400).json({ error: 'Invalid notification' });
    }
    try {
      if ((note.notificationType === 'REFUND' || note.notificationType === 'REVOKE') && transaction?.transactionId) {
        await revokePurchase(models, `apple_${transaction.transactionId}`, 'refunded');
      } else if (note.notificationType === 'REFUND_REVERSED') {
        console.warn('[apple] refund reversed, restore gems by hand:', transaction?.transactionId);
      }
      res.json({ received: true });
    } catch (e: any) {
      console.error('[apple] notification handling failed:', e.message);
      res.status(500).json({ error: 'Notification handler failed' });   // Apple retries
    }
  });

  // Real Server-Side Native In-App Purchase Verification Endpoint
  app.post('/api/payments/native/verify', authMiddleware, async (req: any, res: any) => {
    try {
      // Any client-sent price, gem count or payment id is ignored.
      const { receipt, packId, platform } = req.body;

      // 1. Strict Receipt Validation
      if (!receipt || typeof receipt !== 'string' || !receipt.trim()) {
        return res.status(400).json({ error: 'Purchase receipt is required for server verification' });
      }

      // 2. Strict Pack Lookup - Only credit gems configured in database, NEVER trust client
      if (!packId) {
        return res.status(400).json({ error: 'packId is required' });
      }
      const pack = await Pack.findOne({
        $or: [
          { id: String(packId) },
          { googlePayId: String(packId) },
          { applePayId: String(packId) }
        ]
      });
      if (!pack || !pack.gems || pack.gems <= 0) {
        return res.status(400).json({ error: 'Invalid or unrecognized diamond pack' });
      }

      const user = await User.findOne({ id: req.user.id });
      if (!user) return res.status(404).json({ error: 'User not found' });

      // 3. Server-side Receipt Verification with Apple App Store / Google Play APIs
      const isIos = platform === 'applepay' || platform === 'ios';
      const productId: string = (isIos ? pack.applePayId : pack.googlePayId) || pack.id;
      let paymentKey: string;      // one per real store purchase: the idempotency lock
      let google: { purchaseToken: string; accessToken: string; acknowledged: boolean } | null = null;

      if (isIos) {
        const settings = (await Settings.findOne({ type: 'admin_settings' }).lean()) as any;
        const appleSecret = settings?.appleSharedSecret || process.env.APPLE_SHARED_SECRET;
        const v = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(receipt.trim())
          ? await verifyAppleTransaction(receipt.trim(), productId)
          : await verifyAppleReceipt(receipt, appleSecret, productId);
        if (!v.valid) return res.status(400).json({ error: `Receipt verification failed: ${v.error || 'Invalid or revoked receipt'}` });
        paymentKey = `apple_${v.transactionId}`;
      } else {
        const v = await verifyGoogleReceipt(receipt, productId);
        if (!v.valid) {
          return res.status(v.pending ? 202 : 400).json({ success: false, pending: !!v.pending, error: `Receipt verification failed: ${v.error}` });
        }
        google = { purchaseToken: v.purchaseToken!, accessToken: v.accessToken!, acknowledged: !!v.acknowledged };
        // Derived from the token Google verified, so re-wrapping the receipt cannot credit twice.
        paymentKey = `google_${crypto.createHash('sha256').update(google.purchaseToken).digest('hex')}`;
      }

      const alreadyCredited = async () => {
        const existing = await Purchase.findOne({ id: paymentKey });
        if (!existing) return res.status(409).json({ error: 'Purchase is being processed, try again' });
        if (existing.userId !== user.id) return res.status(409).json({ success: false, error: 'This purchase belongs to another account' });
        if (google && !google.acknowledged) await acknowledgeGooglePurchase(productId, google.purchaseToken, google.accessToken);
        const fresh = await User.findOne({ id: user.id });
        return res.json({ success: true, message: 'Purchase already processed and credited', newGems: fresh?.gems });
      };

      // 4. Record the purchase first: the unique id lets exactly one request through.
      let purchase: any;
      try {
        purchase = await Purchase.create({
          id: paymentKey,
          receiptHash: crypto.createHash('sha256').update(receipt).digest('hex'),
          userId: user.id,
          username: user.username || req.user.username || 'Unknown',
          packId: pack.id,
          packName: pack.name || 'Diamond Pack',
          price: pack.price || 0,
          gems: pack.gems,
          providerRef: paymentKey,
          paymentMethod: isIos ? 'apple_in_app_purchase' : 'google_in_app_purchase',
          status: 'completed'
        });
      } catch (err: any) {
        if (err.code === 11000) return await alreadyCredited();
        throw err;
      }

      // 5. Credit gems atomically using only the database pack amount
      let updated: any;
      try {
        updated = await User.findOneAndUpdate({ id: user.id }, { $inc: { gems: pack.gems } }, { returnDocument: 'after' });
        if (!updated) throw new Error('User not found while crediting');
      } catch (err) {
        await Purchase.deleteOne({ _id: purchase._id }); // let a retry credit it
        throw err;
      }

      // 6. Tell Google the goods were delivered
      if (google && !google.acknowledged) await acknowledgeGooglePurchase(productId, google.purchaseToken, google.accessToken);

      try { sendPurchaseEmail(updated, purchase.packName, purchase.price || 0); } catch (_) {}
      res.json({ success: true, newGems: updated.gems });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ===================== STRIPE =====================
  // Money rules: the price and the number of gems ALWAYS come from our own Pack table, never from
  // the client. Gems are credited by ONE idempotent function that both the webhook and the
  // return-page verify call, so a payment is credited exactly once and also if the user closes
  // the app before coming back.
  const STRIPE_CURRENCY = (process.env.STRIPE_CURRENCY || 'usd').toLowerCase();

  async function stripeConfig() {
    const settings: any = await Settings.findOne({ type: 'admin_settings' }).lean();
    const secretKey = settings?.stripeSecretKey || process.env.STRIPE_SECRET_KEY;
    const webhookSecret = settings?.stripeWebhookSecret || process.env.STRIPE_WEBHOOK_SECRET;
    return { settings, secretKey, webhookSecret };
  }
  function stripeClient(secretKey: string) {
    // Local testing can point the SDK at a fake Stripe server. Ignored in production.
    if (process.env.NODE_ENV !== 'production' && process.env.STRIPE_API_HOST) {
      return new Stripe(secretKey, {
        host: process.env.STRIPE_API_HOST,
        port: process.env.STRIPE_API_PORT,
        protocol: (process.env.STRIPE_API_PROTOCOL as any) || 'http',
      } as any);
    }
    return new Stripe(secretKey);
  }

  type Fulfil = { ok: boolean; credited: boolean; newGems?: number; reason?: string };
  async function fulfilStripeSession(session: any): Promise<Fulfil> {
    if (session.payment_status !== 'paid') return { ok: false, credited: false, reason: 'not paid' };
    const userId = session.metadata?.userId;
    const packId = session.metadata?.packId;
    if (!userId || !packId) return { ok: false, credited: false, reason: 'missing metadata' };

    const pack: any = await Pack.findOne({ id: packId });
    if (!pack || !(pack.gems > 0)) return { ok: false, credited: false, reason: 'unknown pack' };
    // Defence in depth: what was actually charged must match our price for that pack.
    const expected = Math.round((pack.price || 0) * 100);
    if (session.amount_total !== expected || String(session.currency || '').toLowerCase() !== STRIPE_CURRENCY) {
      console.error(`[stripe] amount/currency mismatch for ${session.id}: got ${session.amount_total} ${session.currency}, expected ${expected} ${STRIPE_CURRENCY}. NOT credited.`);
      return { ok: false, credited: false, reason: 'amount mismatch' };
    }
    const user: any = await User.findOne({ id: userId });
    if (!user) return { ok: false, credited: false, reason: 'user not found' };

    // The unique Purchase.id (= Stripe session id) is the idempotency lock. Whoever inserts it
    // first credits; every concurrent or later attempt hits the duplicate-key error.
    try {
      await Purchase.create({
        id: session.id, userId: user.id, username: user.username || 'Unknown', packId: pack.id,
        packName: pack.name || 'Diamond Pack', price: expected / 100, paymentMethod: 'stripe', status: 'completed',
        gems: pack.gems, providerRef: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
      });
    } catch (e: any) {
      if (e.code === 11000) return { ok: true, credited: false, newGems: user.gems };
      throw e;
    }
    try {
      const updated: any = await User.findOneAndUpdate({ id: user.id }, { $inc: { gems: pack.gems } }, { new: true });
      try { sendPurchaseEmail(updated, pack.name || 'Diamond Pack', expected / 100); } catch (_) {}
      return { ok: true, credited: true, newGems: updated?.gems };
    } catch (e) {
      await Purchase.deleteOne({ id: session.id });   // let a retry credit instead of losing the payment
      throw e;
    }
  }

  app.post('/api/payments/stripe/create-checkout', authMiddleware, async (req: any, res: any) => {
    try {
      const { packId } = req.body || {};   // price / gems / name from the client are ignored on purpose
      const { settings, secretKey } = await stripeConfig();
      if (!secretKey) return res.status(400).json({ error: 'Stripe is not configured' });
      const pack: any = packId ? await Pack.findOne({ id: String(packId) }) : null;
      if (!pack || !(pack.price > 0) || !(pack.gems > 0)) return res.status(400).json({ error: 'Unknown diamond pack' });
      const userId = req.user.id;
      if (!userId) return res.status(401).json({ error: 'Unauthorized' });

      // Where Stripe sends the buyer back to: admin setting, else SITE_URL, else the address this request came in on.
      const base = (settings?.siteUrl || process.env.SITE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
      const stripe = stripeClient(secretKey);
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ['card'],
        line_items: [{
          price_data: { currency: STRIPE_CURRENCY, product_data: { name: pack.name || 'Diamond Pack' }, unit_amount: Math.round(pack.price * 100) },
          quantity: 1,
        }],
        mode: 'payment',
        client_reference_id: userId,
        success_url: `${base}/payment-callback?status=success&method=stripe&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/payment-callback?status=cancel`,
        metadata: { userId, packId: pack.id },
      });
      res.json({ url: session.url });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Called when the user returns from Stripe. The webhook is the source of truth; this just lets
  // the app show the new balance immediately, and is harmless if the webhook already credited.
  app.post('/api/payments/stripe/verify', authMiddleware, async (req: any, res: any) => {
    try {
      const { session_id } = req.body || {};
      if (!session_id || typeof session_id !== 'string') return res.status(400).json({ error: 'session_id required' });
      const { secretKey } = await stripeConfig();
      if (!secretKey) return res.status(400).json({ error: 'Stripe is not configured' });
      const session: any = await stripeClient(secretKey).checkout.sessions.retrieve(session_id);
      if (session.metadata?.userId !== req.user.id) return res.status(403).json({ error: 'This payment belongs to another account' });
      if (session.payment_status !== 'paid') return res.status(400).json({ error: 'Payment not verified' });
      const r = await fulfilStripeSession(session);
      if (!r.ok) return res.status(400).json({ error: 'Payment could not be applied: ' + r.reason });
      res.json({ success: true, newGems: r.newGems, message: r.credited ? undefined : 'Already processed' });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Stripe -> us. Authenticated by the signature, not by a login. Register
  // <your-domain>/api/payments/stripe/webhook in the Stripe dashboard for
  // checkout.session.completed, checkout.session.async_payment_succeeded,
  // charge.refunded and charge.dispute.created.
  app.post('/api/payments/stripe/webhook', async (req: any, res: any) => {
    try {
      const { secretKey, webhookSecret } = await stripeConfig();
      if (!secretKey || !webhookSecret) return res.status(400).json({ error: 'Stripe webhook is not configured' });
      const sig = req.headers['stripe-signature'];
      if (!sig || !req.rawBody) return res.status(400).json({ error: 'Missing signature' });
      let event: any;
      try {
        event = stripeClient(secretKey).webhooks.constructEvent(req.rawBody, sig as string, webhookSecret);
      } catch (e: any) {
        return res.status(400).json({ error: 'Invalid signature' });
      }
      if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
        const r = await fulfilStripeSession(event.data.object);
        if (!r.ok && r.reason !== 'not paid') console.error('[stripe] webhook not applied:', r.reason, event.data.object?.id);
      }
      // Money returned: full refunds and chargebacks take the gems back.
      const obj: any = event.data.object;
      if (event.type === 'charge.refunded' && obj.payment_intent) {
        if (obj.refunded) await revokePurchase(models, String(obj.payment_intent), 'refunded');
        else console.warn('[stripe] partial refund, adjust gems by hand:', obj.payment_intent);
      }
      if (event.type === 'charge.dispute.created' && obj.payment_intent) {
        await revokePurchase(models, String(obj.payment_intent), 'disputed');
      }
      res.json({ received: true });   // 2xx for everything we understood, so Stripe stops retrying
    } catch (err: any) {
      console.error('[stripe] webhook error:', err.message);
      res.status(500).json({ error: 'Webhook handler failed' });   // 5xx makes Stripe retry later
    }
  });

  app.get('/api/admin/gifts', authMiddleware, async (req: any, res: any) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    try {
      const gifts = await Gift.find().sort({ createdAt: -1 });
      res.json({ gifts });
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch gifts' });
    }
  });
  
  app.post('/api/admin/gifts', authMiddleware, upload.single('giftImage'), async (req: any, res: any) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    try {
      const { name, price } = req.body;
      const imagePath = req.file ? `/images/gift/${req.file.filename}` : '';
      
      if (!name || !price || !imagePath) {
        return res.status(400).json({ error: 'Name, price, and image are required' });
      }
  
      const newGift = await Gift.create({
        id: `g_${Date.now()}`,
        name,
        price: Number(price),
        imagePath
      });
  
      res.json({ success: true, gift: newGift });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  
  app.put('/api/admin/gifts/:id', authMiddleware, upload.single('giftImage'), async (req: any, res: any) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    try {
      const { name, price } = req.body;
      const gift = await Gift.findOne({ id: req.params.id });
      
      if (!gift) return res.status(404).json({ error: 'Gift not found' });
  
      gift.name = name || gift.name;
      if (price !== undefined) gift.price = Number(price);
  
      if (req.file) {
        if (gift.imagePath && gift.imagePath.startsWith('/images/gift/')) {
          const oldPath = path.join(process.cwd(), 'public', gift.imagePath);
          if (fs.existsSync(oldPath)) {
            fs.unlinkSync(oldPath);
          }
        }
        gift.imagePath = `/images/gift/${req.file.filename}`;
      }
  
      await gift.save();
      res.json({ success: true, gift });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  
  app.delete('/api/admin/gifts/:id', authMiddleware, async (req: any, res: any) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    try {
      const gift = await Gift.findOne({ id: req.params.id });
      if (!gift) return res.status(404).json({ error: 'Gift not found' });
  
      if (gift.imagePath && gift.imagePath.startsWith('/images/gift/')) {
        const oldPath = path.join(process.cwd(), 'public', gift.imagePath);
        if (fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      }
  
      await Gift.deleteOne({ id: req.params.id });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  setupGateways(app, models, helpers);
}
