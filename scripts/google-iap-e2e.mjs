// Google Play money-path test. Needs NO Google account: it runs a tiny fake Google API.
// 1. node scripts/google-iap-e2e.mjs --env          -> prints a throwaway GOOGLE_SERVICE_ACCOUNT_JSON
// 2. start the backend with that JSON and GOOGLE_API_BASE=http://localhost:12112 PORT=3111
// 3. ADMIN_USER=.. ADMIN_PASS=.. node scripts/google-iap-e2e.mjs
// The fake accepts any signature, so never point it at real credentials.
import http from 'http';
import crypto from 'crypto';

if (process.argv.includes('--env')) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  console.log(JSON.stringify({ client_email: 'fake@test.local', private_key: privateKey }));
  process.exit(0);
}

const B = process.env.API || 'http://localhost:3111/api';
const PORT = Number(process.env.GOOGLE_FAKE_PORT || 12112);
const PKG = process.env.GOOGLE_PLAY_PACKAGE || 'com.sicuser.app';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + JSON.stringify(x))); };
async function api(t, method, p, body) {
  const r = await fetch(B + p, { method, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, ...j };
}

// ---------- fake Google API ----------
const buys = new Map();   // token -> { product, purchaseState, acknowledgementState, consumptionState }
const acks = [];
const voided = [];
let ackBroken = false;
const fake = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    const send = (code, o) => { res.statusCode = code; res.end(JSON.stringify(o)); };
    if (req.url === '/token') return send(200, { access_token: 'fake-access' });
    if (req.url.startsWith(`/androidpublisher/v3/applications/${PKG}/purchases/voidedpurchases`)) {
      const at = Number(new URL(req.url, 'http://x').searchParams.get('token') || 0);   // one entry per page
      return send(200, { voidedPurchases: voided.slice(at, at + 1), ...(at + 1 < voided.length ? { tokenPagination: { nextPageToken: String(at + 1) } } : {}) });
    }
    const m = req.url.match(/^\/androidpublisher\/v3\/applications\/([^/]+)\/purchases\/products\/([^/]+)\/tokens\/([^:/]+)(:acknowledge)?$/);
    if (!m || req.headers.authorization !== 'Bearer fake-access') return send(404, { error: { message: 'bad request' } });
    const [, pkg, product, token, ack] = m;
    const b = buys.get(decodeURIComponent(token));
    if (pkg !== PKG || !b || b.product !== product) return send(404, { error: { message: 'purchase not found' } });
    if (ack) {
      if (ackBroken) return send(500, { error: { message: 'boom' } });
      acks.push(decodeURIComponent(token)); b.acknowledgementState = 1; return send(200, {});
    }
    send(200, b);
  });
});
await new Promise(r => fake.listen(PORT, r));

const buy = (product, over = {}) => { const t = 'tok_' + crypto.randomBytes(16).toString('hex'); buys.set(t, { product, purchaseState: 0, acknowledgementState: 0, consumptionState: 0, ...over }); return t; };
const gems = async (t) => (await api(t, 'GET', '/dating/pricing')).gems;
async function guest() { const g = await api(null, 'POST', '/auth/guest'); return { token: g.token, id: g.user.id }; }
const verify = (u, packId, receipt, extra = {}) => api(u.token, 'POST', '/payments/native/verify', { packId, receipt, platform: 'googlepay', ...extra });
const made = [];

try {
  const al = await api(null, 'POST', '/auth/login', { username: process.env.ADMIN_USER, password: process.env.ADMIN_PASS });
  ok(al.token, 'admin login', al);
  const A = al.token, run = Date.now().toString(36);
  const mk = async (price, g, sku) => { const r = await api(A, 'POST', '/admin/packs', { name: `T ${g}`, price, gems: g, googlePayId: sku, applePayId: sku }); made.push(r.pack.id); return r.pack; };
  const small = await mk(0.99, 100, 'gems_small_' + run);
  const big = await mk(49.99, 9000, 'gems_big_' + run);

  const U = await guest(), V = await guest();
  const u0 = await gems(U.token), v0 = await gems(V.token);

  const t1 = buy(small.googlePayId);
  let r = await verify(U, small.googlePayId, t1, { gemsToAdd: 99999 });
  ok(r.s === 200 && r.success && r.newGems === u0 + 100, 'paid purchase credits the pack gems (found by product id)', r);
  ok(acks.includes(t1), 'server acknowledged it to Google');

  r = await verify(U, small.googlePayId, t1);
  ok(r.s === 200 && r.success && (await gems(U.token)) === u0 + 100, 'retry says success but credits nothing more', r);
  r = await verify(U, small.id, t1, { paymentId: 'different' });
  ok((await gems(U.token)) === u0 + 100, 'a new client paymentId does not credit again', r);
  r = await verify(U, small.id, JSON.stringify({ purchaseToken: t1, x: 1 }));
  ok((await gems(U.token)) === u0 + 100, 're-wrapped receipt does not credit again', r);
  r = await verify(V, small.id, t1);
  ok(r.s === 409 && (await gems(V.token)) === v0, "another account cannot claim the same purchase", r);

  const t2 = buy(small.googlePayId);
  r = await verify(U, big.id, t2);
  ok(r.s === 400 && (await gems(U.token)) === u0 + 100, 'cheap purchase cannot be redeemed for the big pack', r);

  const burst = await Promise.all([...Array(6)].map(() => verify(U, small.id, t2)));
  ok((await gems(U.token)) === u0 + 200, '6 simultaneous requests credit exactly once', burst.map(x => x.s));
  ok(burst.some(x => x.s === 200 && x.success), 'at least one of them reports success');

  const tp = buy(small.googlePayId, { purchaseState: 2 });
  r = await verify(U, small.id, tp);
  ok(r.s === 202 && r.success === false && r.pending && (await gems(U.token)) === u0 + 200, 'pending payment: no gems, app told to wait', r);
  ok(!acks.includes(tp), 'pending payment is not acknowledged');
  buys.get(tp).purchaseState = 0;
  r = await verify(U, small.id, tp);
  ok(r.success && (await gems(U.token)) === u0 + 300, 'credited once the pending payment clears', r);

  const tc = buy(small.googlePayId, { purchaseState: 1 });
  r = await verify(U, small.id, tc);
  ok(r.s === 400 && (await gems(U.token)) === u0 + 300 && !acks.includes(tc), 'cancelled purchase refused', r);
  r = await verify(U, small.id, 'forged_token_that_google_never_issued');
  ok(r.s === 400, 'forged token refused', r);
  r = await verify({}, small.id, buy(small.googlePayId));
  ok(r.s === 401, 'unauthenticated refused', r);

  ackBroken = true;
  const t3 = buy(small.googlePayId);
  r = await verify(U, small.id, t3);
  ok(r.success && (await gems(U.token)) === u0 + 400, 'acknowledge failure still reports the credited purchase', r);
  ackBroken = false;
  r = await verify(U, small.id, t3);
  ok(r.success && acks.includes(t3) && (await gems(U.token)) === u0 + 400, 'next retry acknowledges without crediting again', r);

  r = await api(U.token, 'POST', '/payments/native/verify', { packId: big.id, receipt: 'x'.repeat(60), platform: 'applepay' });
  ok(r.s === 400 && (await gems(U.token)) === u0 + 400, 'junk Apple receipt refused', r);

  voided.push({ purchaseToken: 'someone_elses_unknown_token', voidedReason: 1 },
    { purchaseToken: t1, voidedReason: 1 }, { purchaseToken: t2, voidedReason: 7 });
  r = await api(U.token, 'POST', '/admin/payments/google/sweep-voided');
  ok(r.s === 403 && (await gems(U.token)) === u0 + 400, 'only an admin can run the refund check', r);
  r = await api(A, 'POST', '/admin/payments/google/sweep-voided');
  ok(r.s === 200 && r.checked === 3 && r.revoked === 2 && (await gems(U.token)) === u0 + 200, 'refunded and charged-back purchases lose their gems (all pages read)', r);
  r = await api(A, 'POST', '/admin/payments/google/sweep-voided');
  ok(r.revoked === 0 && (await gems(U.token)) === u0 + 200, 'running it again removes nothing more', r);
  r = await verify(U, small.id, t1);
  ok((await gems(U.token)) === u0 + 200, 'a refunded purchase cannot be credited again', r);

  r = await api(null, 'POST', '/payments/apple/notifications', {});
  ok(r.s === 400, 'Apple notification without a payload refused', r);
  const forged = [{ alg: 'ES256' }, { notificationType: 'REFUND', data: { environment: 'Sandbox' } }].map(o => Buffer.from(JSON.stringify(o)).toString('base64url')).join('.') + '.sig';
  r = await api(null, 'POST', '/payments/apple/notifications', { signedPayload: forged });
  ok(r.s === 400 && (await gems(U.token)) === u0 + 200, 'forged Apple notification refused', r);
} finally {
  const al = await api(null, 'POST', '/auth/login', { username: process.env.ADMIN_USER, password: process.env.ADMIN_PASS });
  for (const id of made) await api(al.token, 'DELETE', `/admin/packs/${id}`);
  fake.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
