// Stripe money-path test. Needs NO Stripe account: it runs a tiny fake Stripe API.
// Start the backend with:
//   STRIPE_SECRET_KEY=sk_test_fake STRIPE_WEBHOOK_SECRET=whsec_testsecret \
//   STRIPE_API_HOST=localhost STRIPE_API_PORT=12111 STRIPE_API_PROTOCOL=http PORT=3111 npx tsx server.ts
// then: ADMIN_USER=.. ADMIN_PASS=.. node scripts/stripe-e2e.mjs
import http from 'http';
import crypto from 'crypto';
import Stripe from 'stripe';

const B = process.env.API || 'http://localhost:3111/api';
const WHSEC = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_testsecret';
const PORT = Number(process.env.STRIPE_API_PORT || 12111);
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + JSON.stringify(x))); };
async function api(t, method, p, body, extraHeaders = {}) {
  const r = await fetch(B + p, { method, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}), ...extraHeaders }, body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, ...j };
}

// ---------- fake Stripe API ----------
const sessions = new Map();       // id -> session object we "hold"
let lastCreate = null;            // what the backend asked Stripe to create
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
      const q = Object.fromEntries(new URLSearchParams(body));
      lastCreate = q;
      const id = 'cs_test_' + crypto.randomBytes(6).toString('hex');
      const s = { id, object: 'checkout.session', url: `https://checkout.stripe.test/${id}`, payment_status: 'unpaid', currency: q['line_items[0][price_data][currency]'], amount_total: Number(q['line_items[0][price_data][unit_amount]']), metadata: { userId: q['metadata[userId]'], packId: q['metadata[packId]'] } };
      sessions.set(id, s);
      return res.end(JSON.stringify(s));
    }
    const m = req.url.match(/^\/v1\/checkout\/sessions\/([\w]+)/);
    if (req.method === 'GET' && m && sessions.has(m[1])) return res.end(JSON.stringify(sessions.get(m[1])));
    res.statusCode = 404; res.end(JSON.stringify({ error: { message: 'not found' } }));
  });
});
await new Promise(r => fake.listen(PORT, r));

const stripeLib = new Stripe('sk_test_fake');
const sign = (payload) => stripeLib.webhooks.generateTestHeaderString({ payload, secret: WHSEC });
const eventFor = (session, type = 'checkout.session.completed') => JSON.stringify({ id: 'evt_' + crypto.randomBytes(5).toString('hex'), object: 'event', type, data: { object: session } });
const sendWebhook = (payload, sig = sign(payload)) => api(null, 'POST', '/payments/stripe/webhook', payload, { 'stripe-signature': sig });
const paid = (s, over = {}) => ({ ...s, payment_status: 'paid', ...over });

const gems = async (t) => (await api(t, 'GET', '/dating/pricing')).gems;
async function guest() { const g = await api(null, 'POST', '/auth/guest'); return { token: g.token, id: g.user.id }; }

try {
  const al = await api(null, 'POST', '/auth/login', { username: process.env.ADMIN_USER, password: process.env.ADMIN_PASS });
  ok(al.token, 'admin login', al);
  const A = al.token;
  const pk = await api(A, 'POST', '/admin/packs', { name: 'Test 500 gems', price: 4.99, gems: 500 });
  const pack = pk.pack;
  ok(pack?.id, 'admin created a pack ($4.99 = 500 gems)', pk);

  const U = await guest(), V = await guest();
  const g0 = await gems(U.token);
  const v0 = await gems(V.token);

  // ---- create-checkout: client cannot choose price or gems ----
  let r = await api(U.token, 'POST', '/payments/stripe/create-checkout', { packId: 'does_not_exist', price: 0.01, gemsToAdd: 99999 });
  ok(r.s === 400, 'unknown pack id is refused (old code credited client-chosen gems)', r);
  r = await api(U.token, 'POST', '/payments/stripe/create-checkout', {});
  ok(r.s === 400, 'missing pack id refused', r);
  r = await api(null, 'POST', '/payments/stripe/create-checkout', { packId: pack.id });
  ok(r.s === 401, 'unauthenticated refused', r);

  r = await api(U.token, 'POST', '/payments/stripe/create-checkout', { packId: pack.id, price: 0.01, gemsToAdd: 99999, packName: 'hacked' });
  ok(r.s === 200 && r.url?.startsWith('https://checkout.stripe.test/'), 'valid pack returns a Stripe checkout url', r);
  ok(lastCreate['line_items[0][price_data][unit_amount]'] === '499', 'Stripe is asked to charge the SERVER price (499 cents), not the tampered 1', lastCreate);
  ok(lastCreate['line_items[0][price_data][product_data][name]'] === 'Test 500 gems', 'product name comes from the server');
  ok(lastCreate['metadata[userId]'] === U.id && lastCreate['metadata[packId]'] === pack.id && !('metadata[gemsToAdd]' in lastCreate), 'metadata carries only userId + packId, no client gem count');
  const sess = sessions.get(r.url.split('/').pop());

  // ---- verify before paying / wrong owner ----
  r = await api(U.token, 'POST', '/payments/stripe/verify', { session_id: sess.id });
  ok(r.s === 400, 'verify refuses an unpaid session', r);
  sessions.set(sess.id, paid(sess));
  r = await api(V.token, 'POST', '/payments/stripe/verify', { session_id: sess.id });
  ok(r.s === 403, "someone else cannot claim another user's paid session", r);
  ok((await gems(V.token)) === v0, 'bystander balance untouched');

  // ---- webhook security ----
  const evt = eventFor(paid(sess));
  r = await sendWebhook(evt, 't=1,v1=deadbeef');
  ok(r.s === 400, 'webhook with a bad signature is rejected', r);
  r = await api(null, 'POST', '/payments/stripe/webhook', evt);
  ok(r.s === 400, 'webhook with no signature is rejected', r);
  ok((await gems(U.token)) === g0, 'nothing credited by rejected webhooks');

  // ---- webhook credits once ----
  r = await sendWebhook(evt);
  ok(r.s === 200 && r.received, 'signed webhook accepted', r);
  ok((await gems(U.token)) === g0 + 500, 'gems credited from OUR pack (+500), user never returned to the app');
  r = await sendWebhook(evt);
  ok(r.s === 200 && (await gems(U.token)) === g0 + 500, 'replayed webhook does not credit twice');
  r = await api(U.token, 'POST', '/payments/stripe/verify', { session_id: sess.id });
  ok(r.s === 200 && r.success && (await gems(U.token)) === g0 + 500, 'return-page verify after the webhook does not credit twice', r);

  // ---- concurrency: same payment hammered in parallel ----
  const W = await guest();
  const w0 = await gems(W.token);
  const c1 = await api(W.token, 'POST', '/payments/stripe/create-checkout', { packId: pack.id });
  const s2 = paid(sessions.get(c1.url.split('/').pop()));
  sessions.set(s2.id, s2);
  const ev2 = eventFor(s2);
  const burst = await Promise.all([...Array(4)].map(() => sendWebhook(ev2)).concat([...Array(3)].map(() => api(W.token, 'POST', '/payments/stripe/verify', { session_id: s2.id }))));
  ok(burst.every(x => x.s === 200), 'parallel webhook + verify calls all succeed', burst.map(x => x.s));
  ok((await gems(W.token)) === w0 + 500, '7 simultaneous deliveries credit exactly once');

  // ---- anomalies are not credited ----
  const X = await guest(); const x0 = await gems(X.token);
  const c3 = await api(X.token, 'POST', '/payments/stripe/create-checkout', { packId: pack.id });
  const s3 = sessions.get(c3.url.split('/').pop());
  r = await sendWebhook(eventFor(paid(s3, { amount_total: 100 })));
  ok(r.s === 200 && (await gems(X.token)) === x0, 'underpaid session (amount mismatch) is NOT credited');
  r = await sendWebhook(eventFor(paid(s3, { currency: 'eur' })));
  ok((await gems(X.token)) === x0, 'wrong currency is NOT credited');
  r = await sendWebhook(eventFor({ ...s3, payment_status: 'unpaid' }));
  ok((await gems(X.token)) === x0, 'unpaid session is NOT credited');
  r = await sendWebhook(eventFor(paid(s3, { metadata: { userId: X.id, packId: 'forged_pack' } })));
  ok((await gems(X.token)) === x0, 'forged pack id in metadata is NOT credited');
  r = await sendWebhook(eventFor(paid(s3, { metadata: { userId: 'no_such_user', packId: pack.id } })));
  ok(r.s === 200, 'unknown user does not crash the webhook (2xx, no retry storm)', r);
  r = await sendWebhook(eventFor(paid(s3), 'charge.refunded'));
  ok(r.s === 200 && (await gems(X.token)) === x0, 'unrelated event types are acknowledged and ignored');
  r = await sendWebhook(eventFor(paid(s3), 'checkout.session.async_payment_succeeded'));
  ok((await gems(X.token)) === x0 + 500, 'async_payment_succeeded (delayed methods) credits');

  // ---- secrets are not exposed ----
  const pub = await api(null, 'GET', '/admin/settings');
  ok(!JSON.stringify(pub).includes('stripeWebhookSecret') && !JSON.stringify(pub).includes('whsec_') && !JSON.stringify(pub).includes('sk_test'), 'public settings expose no Stripe secrets');
  const init = await api(null, 'GET', '/init');
  ok(!JSON.stringify(init).includes('stripeWebhookSecret') && !JSON.stringify(init).includes('stripeSecretKey'), '/init exposes no Stripe secrets');

  await api(A, 'DELETE', `/admin/packs/${pack.id}`);
} finally {
  fake.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
