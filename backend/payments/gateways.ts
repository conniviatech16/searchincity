// PayPal, Razorpay, Flutterwave, Cashfree, PayU and PhonePe.
// Rules: the price and gems come from our Pack table; every checkout is saved as a PaymentOrder;
// gems are credited only after the gateway itself (server to server) confirms that order was paid
// for the saved amount. Callback bodies are treated as hints, never as proof.
// NOTE: none of these has been tried against the real gateway yet.
import crypto from 'crypto';
import express from 'express';
import Razorpay from 'razorpay';
import { creditOnce } from './ledger.js';

export default function setupGateways(app: any, models: any, helpers: any) {
  const { Pack, Settings, PaymentOrder, Purchase, User } = models;
  const { authMiddleware, sendPurchaseEmail } = helpers;
  const settingsDoc = () => Settings.findOne({ type: 'admin_settings' }).lean() as Promise<any>;
  const baseUrl = (s: any, req: any) =>
    (s?.siteUrl || process.env.SITE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const minor = (v: any) => Math.round(Number(v) * 100);
  const newId = (prefix: string) => `${prefix}${crypto.randomBytes(9).toString('hex')}`;   // <= 20 chars
  const safeEqual = (a: string, b: string) =>
    a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

  class PayError extends Error { constructor(msg: string, public status = 400) { super(msg); } }
  const route = (fn: (req: any, res: any) => Promise<any>) => async (req: any, res: any) => {
    try { await fn(req, res); } catch (e: any) {
      if (!(e instanceof PayError)) console.error('[payments]', e.message);
      res.status(e instanceof PayError ? e.status : 500).json({ error: e instanceof PayError ? e.message : 'Payment could not be processed' });
    }
  };

  async function packFor(packId: any) {
    const pack: any = packId ? await Pack.findOne({ id: String(packId) }) : null;
    if (!pack || !(pack.price > 0) || !(pack.gems > 0)) throw new PayError('Unknown diamond pack');
    return pack;
  }
  async function findOrder(gateway: string, id: any) {
    const order: any = id ? await PaymentOrder.findOne({ id: String(id), gateway }) : null;
    if (!order) throw new PayError('Unknown order', 404);
    return order;
  }
  const mustOwn = (order: any, req: any) => {
    if (order.userId !== req.user.id) throw new PayError('This payment belongs to another account', 403);
  };

  /** Call only with an amount and currency read from the gateway's own API (or a verified hash). */
  async function fulfil(order: any, paidMinor: number, currency: string, providerRef?: string) {
    if (paidMinor !== order.amount || String(currency).toUpperCase() !== order.currency) {
      throw new PayError('Paid amount does not match the order');
    }
    const pack: any = await Pack.findOne({ id: order.packId });
    if (!pack) throw new PayError('Pack no longer exists');
    const purchaseId = `${order.gateway}_${order.id}`;
    const r = await creditOnce(models, {
      purchaseId, userId: order.userId, pack, price: order.amount / 100, method: order.gateway, providerRef,
    });
    if (r.credited) { try { sendPurchaseEmail(r.user, pack.name || 'Diamond Pack', order.amount / 100); } catch (_) {} }
    return { success: true, newGems: r.user.gems };
  }
  const alreadyDone = async (order: any) => {
    if (!(await Purchase.findOne({ id: `${order.gateway}_${order.id}` }))) return null;
    const u: any = await User.findOne({ id: order.userId });
    return { success: true, newGems: u?.gems, message: 'Already processed' };
  };
  const saveOrder = (id: string, gateway: string, req: any, pack: any, currency: string) =>
    PaymentOrder.create({ id, gateway, userId: req.user.id, packId: pack.id, amount: minor(pack.price), currency });

  // ---------------- PayPal ----------------
  const paypalBase = () => process.env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  async function paypalAuth(s: any) {
    if (!s?.paypalClientId || !s?.paypalClientSecret) throw new PayError('PayPal is not configured');
    const r = await fetch(`${paypalBase()}/v1/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${s.paypalClientId}:${s.paypalClientSecret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    const d: any = await r.json();
    if (!d.access_token) throw new PayError('Failed to authenticate with PayPal');
    return { Authorization: `Bearer ${d.access_token}`, 'Content-Type': 'application/json' };
  }

  app.post('/api/payments/paypal/create-order', authMiddleware, route(async (req, res) => {
    const pack = await packFor(req.body?.packId);
    const s = await settingsDoc();
    const headers = await paypalAuth(s);
    const r = await fetch(`${paypalBase()}/v2/checkout/orders`, {
      method: 'POST', headers,
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{ amount: { currency_code: 'USD', value: Number(pack.price).toFixed(2) } }],
        application_context: {
          return_url: `${baseUrl(s, req)}/payment-callback?status=success&method=paypal`,
          cancel_url: `${baseUrl(s, req)}/payment-callback?status=cancel`,
        },
      }),
    });
    const d: any = await r.json();
    if (!r.ok) throw new PayError('Failed to create PayPal order');
    await saveOrder(d.id, 'paypal', req, pack, 'USD');
    const url = d.links?.find((l: any) => l.rel === 'approve')?.href;
    res.json({ url, approveUrl: url, orderId: d.id });
  }));

  app.post('/api/payments/paypal/verify', authMiddleware, route(async (req, res) => {
    const order = await findOrder('paypal', req.body?.token);
    mustOwn(order, req);
    const done = await alreadyDone(order);
    if (done) return res.json(done);
    const headers = await paypalAuth(await settingsDoc());
    const url = `${paypalBase()}/v2/checkout/orders/${encodeURIComponent(order.id)}`;
    let d: any = await (await fetch(`${url}/capture`, { method: 'POST', headers })).json();
    // Already captured earlier (e.g. we crashed before crediting): read the order instead.
    if (d.status !== 'COMPLETED') d = await (await fetch(url, { headers })).json();
    const capture = d.purchase_units?.[0]?.payments?.captures?.[0];
    if (d.status !== 'COMPLETED' || capture?.status !== 'COMPLETED') throw new PayError('Payment is not complete');
    res.json(await fulfil(order, minor(capture.amount.value), capture.amount.currency_code, capture.id));
  }));

  // ---------------- Razorpay ----------------
  function razorpay(s: any) {
    if (!s?.razorpayKeyId || !s?.razorpayKeySecret) throw new PayError('Razorpay is not configured');
    return new Razorpay({ key_id: s.razorpayKeyId, key_secret: s.razorpayKeySecret });
  }

  app.post('/api/payments/razorpay/create-order', authMiddleware, route(async (req, res) => {
    const pack = await packFor(req.body?.packId);
    const s = await settingsDoc();
    const currency = process.env.RAZORPAY_CURRENCY || 'INR';
    const o: any = await razorpay(s).orders.create({ amount: minor(pack.price), currency, receipt: newId('rp') });
    await saveOrder(o.id, 'razorpay', req, pack, currency);
    res.json({ orderId: o.id, amount: minor(pack.price), currency, key: s.razorpayKeyId, keyId: s.razorpayKeyId });
  }));

  app.post('/api/payments/razorpay/verify', authMiddleware, route(async (req, res) => {
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
    const s = await settingsDoc();
    const rz: any = razorpay(s);
    const expected = crypto.createHmac('sha256', s.razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
    if (!safeEqual(expected, String(signature || ''))) throw new PayError('Invalid signature');
    const order = await findOrder('razorpay', orderId);
    mustOwn(order, req);
    let p: any = await rz.payments.fetch(paymentId);
    if (p.order_id !== order.id) throw new PayError('Payment does not belong to this order');
    if (p.status === 'authorized') p = await rz.payments.capture(paymentId, order.amount, order.currency);
    if (p.status !== 'captured') throw new PayError('Payment is not complete');
    res.json(await fulfil(order, Number(p.amount), p.currency, p.id));
  }));

  // ---------------- Flutterwave ----------------
  app.post('/api/payments/flutterwave/init', authMiddleware, route(async (req, res) => {
    const s = await settingsDoc();
    if (!s?.flutterwaveSecretKey || !s.flutterwaveEnabled) throw new PayError('Flutterwave is not configured or disabled');
    const pack = await packFor(req.body?.packId);
    const txRef = newId('fw');
    await saveOrder(txRef, 'flutterwave', req, pack, 'USD');
    const user: any = await User.findOne({ id: req.user.id });
    const r = await fetch('https://api.flutterwave.com/v3/payments', {
      method: 'POST',
      headers: { Authorization: `Bearer ${s.flutterwaveSecretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tx_ref: txRef, amount: pack.price, currency: 'USD',
        redirect_url: `${baseUrl(s, req)}/payment-callback?method=flutterwave`,
        customer: { email: user?.email || 'customer@example.com', name: user?.name || user?.username || 'User' },
        customizations: { title: s.siteName || 'SearchInCity', description: `Payment for ${pack.name || 'Diamond Pack'}` },
      }),
    });
    const d: any = await r.json();
    if (d.status !== 'success' || !d.data?.link) throw new PayError(d.message || 'Flutterwave initialization failed');
    res.json({ success: true, link: d.data.link, url: d.data.link, txRef });
  }));

  async function flutterwaveSettle(transactionId: any, s: any, ownerReq?: any) {
    if (!s?.flutterwaveSecretKey) throw new PayError('Flutterwave is not configured');
    if (!/^\d+$/.test(String(transactionId))) throw new PayError('Invalid transaction id');
    const r = await fetch(`https://api.flutterwave.com/v3/transactions/${transactionId}/verify`, {
      headers: { Authorization: `Bearer ${s.flutterwaveSecretKey}` },
    });
    const d: any = await r.json();
    if (d.status !== 'success' || d.data?.status !== 'successful') throw new PayError('Payment is not complete');
    const order = await findOrder('flutterwave', d.data.tx_ref);   // tx_ref from Flutterwave, not the caller
    if (ownerReq) mustOwn(order, ownerReq);
    return fulfil(order, minor(d.data.amount), d.data.currency, String(d.data.id));
  }
  app.post('/api/payments/flutterwave/verify', authMiddleware, route(async (req, res) => {
    res.json(await flutterwaveSettle(req.body?.transactionId, await settingsDoc(), req));
  }));
  app.post('/api/payments/flutterwave/webhook', route(async (req, res) => {
    if (req.body?.event === 'charge.completed' && req.body.data?.status === 'successful') {
      await flutterwaveSettle(req.body.data.id, await settingsDoc());
    }
    res.status(200).send('OK');
  }));

  // ---------------- Cashfree ----------------
  const cashfreeUrl = (s: any) => s.cashfreeEnvironment === 'production'
    ? 'https://api.cashfree.com/pg/orders' : 'https://sandbox.cashfree.com/pg/orders';
  const cashfreeHeaders = (s: any) => ({
    'x-client-id': s.cashfreeAppId, 'x-client-secret': s.cashfreeSecretKey || '',
    'x-api-version': '2023-08-01', 'Content-Type': 'application/json',
  });

  app.post('/api/payments/cashfree/init', authMiddleware, route(async (req, res) => {
    const s = await settingsDoc();
    if (!s?.cashfreeAppId || !s.cashfreeEnabled) throw new PayError('Cashfree is not configured or disabled');
    const pack = await packFor(req.body?.packId);
    const orderId = newId('cf');
    await saveOrder(orderId, 'cashfree', req, pack, 'INR');
    const user: any = await User.findOne({ id: req.user.id });
    const r = await fetch(cashfreeUrl(s), {
      method: 'POST', headers: cashfreeHeaders(s),
      body: JSON.stringify({
        order_id: orderId, order_amount: pack.price, order_currency: 'INR',
        customer_details: { customer_id: String(req.user.id), customer_email: user?.email || 'customer@example.com', customer_phone: user?.phone || '9999999999' },
        order_meta: { return_url: `${baseUrl(s, req)}/payment-callback?status=success&method=cashfree&order_id={order_id}` },
      }),
    });
    const d: any = await r.json();
    if (!d.payment_session_id) throw new PayError(d.message || 'Cashfree initialization failed');
    res.json({
      success: true, sessionId: d.payment_session_id, orderId,
      mode: s.cashfreeEnvironment === 'production' ? 'production' : 'sandbox',   // the web SDK must match
    });
  }));

  async function cashfreeSettle(orderId: any, s: any, ownerReq?: any) {
    const order = await findOrder('cashfree', orderId);
    if (ownerReq) mustOwn(order, ownerReq);
    if (!s?.cashfreeAppId) throw new PayError('Cashfree is not configured');
    const r = await fetch(`${cashfreeUrl(s)}/${encodeURIComponent(order.id)}`, { headers: cashfreeHeaders(s) });
    const d: any = await r.json();
    if (d.order_status !== 'PAID') throw new PayError('Payment is not complete');
    return fulfil(order, minor(d.order_amount), d.order_currency, String(d.cf_order_id || order.id));
  }
  app.post('/api/payments/cashfree/verify', authMiddleware, route(async (req, res) => {
    res.json(await cashfreeSettle(req.body?.orderId, await settingsDoc(), req));
  }));
  app.post('/api/payments/cashfree/webhook', route(async (req, res) => {
    if (req.body?.type === 'PAYMENT_SUCCESS_WEBHOOK') await cashfreeSettle(req.body.data?.order?.order_id, await settingsDoc());
    res.status(200).send('OK');
  }));

  // ---------------- PayU ----------------
  // PayU confirms with a hash that only someone holding the merchant salt can make.
  const sha512 = (v: string) => crypto.createHash('sha512').update(v).digest('hex');

  app.post('/api/payments/payu/init', authMiddleware, route(async (req, res) => {
    const s = await settingsDoc();
    if (!s?.payuMerchantKey || !s.payuMerchantSalt || !s.payuEnabled) throw new PayError('PayU is not configured or disabled');
    const pack = await packFor(req.body?.packId);
    const txnid = newId('pu');
    await saveOrder(txnid, 'payu', req, pack, 'INR');
    const user: any = await User.findOne({ id: req.user.id });
    const amount = Number(pack.price).toFixed(2), productinfo = String(pack.id);
    const firstname = user?.username || 'User', email = user?.email || 'customer@example.com';
    const hash = sha512(`${s.payuMerchantKey}|${txnid}|${amount}|${productinfo}|${firstname}|${email}|||||||||||${s.payuMerchantSalt}`);
    res.json({
      success: true, key: s.payuMerchantKey, txnid, amount, productinfo, firstname, email, hash,
      surl: `${baseUrl(s, req)}/api/payments/payu/webhook`, furl: `${baseUrl(s, req)}/payment-callback?status=cancel`,
    });
  }));

  app.post('/api/payments/payu/webhook', express.urlencoded({ extended: true }), async (req: any, res: any) => {
    try {
      const b = req.body || {};
      const s = await settingsDoc();
      if (!s?.payuMerchantSalt) throw new PayError('PayU is not configured');
      const core = `${s.payuMerchantSalt}|${b.status}|||||||||||${b.email}|${b.firstname}|${b.productinfo}|${b.amount}|${b.txnid}|${s.payuMerchantKey}`;
      const expected = sha512(b.additionalCharges ? `${b.additionalCharges}|${core}` : core);
      if (!safeEqual(expected, String(b.hash || ''))) throw new PayError('Invalid PayU hash', 403);
      if (b.status !== 'success') return res.redirect('/payment-callback?status=cancel');
      const order = await findOrder('payu', b.txnid);
      await fulfil(order, minor(b.amount), 'INR', String(b.mihpayid || b.txnid));
      res.redirect('/payment-callback?status=success&method=done');
    } catch (e: any) {
      console.error('[payu]', e.message);
      res.redirect('/payment-callback?status=cancel');
    }
  });

  // ---------------- PhonePe ----------------
  const phonepeHost = (s: any) => String(s.phonepeEnvironment || '').toLowerCase() === 'production'
    ? 'https://api.phonepe.com/apis/hermes' : 'https://api-preprod.phonepe.com/apis/pg-sandbox';
  const phonepeSign = (v: string, s: any) =>
    crypto.createHash('sha256').update(v + (s.phonepeSaltKey || '')).digest('hex') + '###' + (s.phonepeSaltIndex || '1');

  app.post('/api/payments/phonepe/init', authMiddleware, route(async (req, res) => {
    const s = await settingsDoc();
    if (!s?.phonepeMerchantId || !s.phonepeEnabled) throw new PayError('PhonePe is not configured or disabled');
    const pack = await packFor(req.body?.packId);
    const txnid = newId('pp');
    await saveOrder(txnid, 'phonepe', req, pack, 'INR');
    const callback = `${baseUrl(s, req)}/api/payments/phonepe/webhook`;
    const body = Buffer.from(JSON.stringify({
      merchantId: s.phonepeMerchantId, merchantTransactionId: txnid, merchantUserId: req.user.id,
      amount: minor(pack.price), redirectUrl: callback, redirectMode: 'POST', callbackUrl: callback,
      paymentInstrument: { type: 'PAY_PAGE' },
    })).toString('base64');
    const r = await fetch(`${phonepeHost(s)}/pg/v1/pay`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-VERIFY': phonepeSign(body + '/pg/v1/pay', s) },
      body: JSON.stringify({ request: body }),
    });
    const d: any = await r.json();
    if (!d.success) throw new PayError(d.message || 'PhonePe init failed');
    res.json({ paymentUrl: d.data.instrumentResponse.redirectInfo.url });
  }));

  app.post('/api/payments/phonepe/webhook', express.urlencoded({ extended: true }), async (req: any, res: any) => {
    const serverCall = !!req.body?.response;
    try {
      const s = await settingsDoc();
      if (!s?.phonepeMerchantId) throw new PayError('PhonePe is not configured');
      const txnid = serverCall
        ? JSON.parse(Buffer.from(req.body.response, 'base64').toString('utf8')).data?.merchantTransactionId
        : req.body?.transactionId;
      const order = await findOrder('phonepe', txnid);
      // Whatever the callback claims, ask PhonePe for the real status.
      const path = `/pg/v1/status/${s.phonepeMerchantId}/${order.id}`;
      const r = await fetch(phonepeHost(s) + path, { headers: { 'X-VERIFY': phonepeSign(path, s), 'X-MERCHANT-ID': s.phonepeMerchantId } });
      const d: any = await r.json();
      if (d.code !== 'PAYMENT_SUCCESS') throw new PayError('Payment is not complete');
      await fulfil(order, Number(d.data?.amount), 'INR', String(d.data?.transactionId || order.id));
      return serverCall ? res.status(200).send('OK') : res.redirect('/payment-callback?status=success&method=done');
    } catch (e: any) {
      console.error('[phonepe]', e.message);
      // A non-2xx makes PhonePe retry the server callback.
      return serverCall ? res.status(e.status || 500).send('Error') : res.redirect('/payment-callback?status=cancel');
    }
  });
}
