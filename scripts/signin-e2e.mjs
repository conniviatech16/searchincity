// Sign-in rules. Needs NO Firebase account: the server is started with
//   FIREBASE_PROJECT_ID=searchincity-test FIREBASE_AUTH_EMULATOR_HOST=localhost:9099
// and this script plays the emulator. Run against a throwaway database:
//   ADMIN_USER=.. ADMIN_PASS=.. node scripts/signin-e2e.mjs
// With REAL=1 (server started WITHOUT the emulator setting) it checks that unsigned tokens are refused.
import http from 'http';

const B = process.env.API || 'http://localhost:3111/api';
const PROJECT = 'searchincity-test';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + JSON.stringify(x)?.slice(0, 300))); };
async function api(t, method, p, body) {
  const r = await fetch(B + p, { method, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  return { ...j, s: r.status };
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));

/** An unsigned ID token, which only the emulator mode accepts. */
function idToken(uid, provider, claims = {}, project = PROJECT) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc({
    iss: `https://securetoken.google.com/${project}`, aud: project, sub: uid, user_id: uid,
    iat: now - 5, auth_time: now - 5, exp: now + 3600, firebase: { sign_in_provider: provider }, ...claims,
  })}.`;
}
const social = (token, extra = {}) => api(null, 'POST', '/auth/social', { idToken: token, ...extra });
const login = (username, password, extraData) => api(null, 'POST', '/auth/login', { username, password, extraData });

const emulator = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const uid = JSON.parse(body || '{}').localId?.[0];
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ users: [{ localId: uid }] }));
  });
});

if (process.env.REAL) {
  const r = await social(idToken('forged', 'google.com', { email: 'a@b.com', email_verified: true }));
  ok(r.s === 401 && !r.token, 'without the emulator an unsigned token is refused', r);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

await new Promise(r => emulator.listen(9099, r));
let A;
try {
  A = (await login(process.env.ADMIN_USER, process.env.ADMIN_PASS)).token;
  ok(A, 'admin logs in with their password');
  const member = async (id) => (await api(A, 'GET', `/admin/members/${id}`)).user;

  // ---------- the old holes ----------
  for (const pw of ['guest123', 'google123', 'phone123', 'GOOGLE123']) {
    const r = await login('someone@example.com', pw, { email: 'someone@example.com' });
    ok(r.s === 401 && !r.token, `no account is created or opened with "${pw}"`, r);
  }
  ok((await login('brand_new_user', 'a-long-password')).s === 401, 'password log-in never creates an account');
  ok((await login({ $ne: null }, { $ne: null })).s === 400, 'query objects refused');

  // ---------- Google ----------
  const g1 = await social(idToken('uid-alice', 'google.com', { email: 'Alice@example.com', email_verified: true, name: 'Alice' }), { gender: 'female' });
  ok(g1.token && g1.isNewUser && g1.user.name === 'Alice' && g1.user.email === 'alice@example.com', 'Google sign-in creates the account', g1);
  ok(!('passwordHash' in g1.user) && !('guestSecretHash' in g1.user), 'no hashes in the reply');
  ok((await api(g1.token, 'GET', '/auth/me')).user?.id === g1.user.id, 'the session works');
  const g2 = await social(idToken('uid-alice', 'google.com', { email: 'alice@example.com', email_verified: true }));
  ok(g2.user?.id === g1.user.id && !g2.isNewUser, 'signing in again opens the same account', g2);
  ok((await login('alice@example.com', 'google123')).s === 401, "nobody gets in with Alice's email and google123");
  const other = await social(idToken('uid-mallory', 'google.com', { email: 'alice@example.com', email_verified: false }));
  ok(other.user?.id !== g1.user.id, 'an unverified email never opens an existing account', other);
  const taken = await social(idToken('uid-mallory2', 'google.com', { email: 'alice@example.com', email_verified: true }));
  ok(taken.user?.id !== g1.user.id, 'an account already tied to one sign-in is not handed to another', taken);
  ok((await social(idToken('x', 'google.com', {}, 'another-project'))).s === 401, 'a token for another Firebase project is refused');
  ok((await social('not-a-token')).s === 401 && (await social(undefined)).s === 400, 'junk and empty tokens refused');
  ok((await social(idToken('uid-pw', 'password', { email: 'p@example.com' }))).s === 403, 'unsupported sign-in method refused');

  // ---------- an account made before this check, with a proven email ----------
  const old = await api(null, 'POST', '/auth/guest', {});
  await api(A, 'PATCH', `/admin/members/${old.user.id}`, { email: 'carol@example.com', newPassword: 'set-by-someone-1' });
  const held = (await login(old.user.id, 'set-by-someone-1')).token;
  ok(held, 'a password an admin set works');
  ok((await api(A, 'PATCH', `/admin/members/${old.user.id}`, { newPassword: 'google123' })).s === 400, 'an admin cannot set a publicly known password');
  await wait(1100);   // sessions are stamped in whole seconds
  const carol = await social(idToken('uid-carol', 'google.com', { email: 'carol@example.com', email_verified: true }));
  ok(carol.user?.id === old.user.id, 'the proven owner of the email gets the existing account', carol);
  ok((await api(held, 'GET', '/notifications')).s === 401 && (await login(old.user.id, 'set-by-someone-1')).s === 401, 'and every earlier way in is closed');
  ok((await api(null, 'POST', '/auth/guest', { guestKey: old.guestKey })).user?.id !== old.user.id, 'including the old guest key');

  // ---------- phone ----------
  const p1 = await social(idToken('uid-phone', 'phone', { phone_number: '+919800000001' }));
  ok(p1.token && p1.user.phone === '+919800000001', 'phone sign-in works', p1);
  ok((await social(idToken('uid-phone', 'phone', { phone_number: '+919800000001' }))).user.id === p1.user.id, 'and returns to the same account');
  await api(g1.token, 'PUT', '/users/me', { phone: '+919800000002' });
  const p2 = await social(idToken('uid-phone2', 'phone', { phone_number: '+919800000002' }));
  ok(p2.user?.id !== g1.user.id, 'typing a number into your profile does not capture its owner', p2);

  // ---------- guests ----------
  const a = await api(null, 'POST', '/auth/guest', {});
  ok(a.token && a.guestKey?.length === 48 && a.isNewUser, 'guest gets a secret key', a);
  const back = await api(null, 'POST', '/auth/guest', { guestKey: a.guestKey });
  ok(back.user?.id === a.user.id && !back.isNewUser, 'the key brings the same guest back', back);
  const stranger = await api(null, 'POST', '/auth/guest', { guestKey: 'f'.repeat(48) });
  ok(stranger.user?.id !== a.user.id, 'a wrong key opens nothing');
  ok((await login(a.user.id, 'guest123')).s === 401, 'a guest id and guest123 open nothing');
  const data = JSON.stringify([await api(A, 'GET', '/admin/data/users'), await member(a.user.id), await api(A, 'GET', '/admin/members')]);
  ok(!data.includes(a.guestKey) && !/"guestSecretHash":"[0-9a-f]{64}"/.test(data), 'admin screens never show guest keys or their hashes');

  // ---------- admin controls ----------
  await api(A, 'POST', `/admin/users/${a.user.id}/toggle-ban`, { reason: 't' });
  ok((await api(null, 'POST', '/auth/guest', { guestKey: a.guestKey })).s === 403, 'a banned guest cannot come back with the key');
  await api(A, 'POST', `/admin/users/${g1.user.id}/toggle-ban`, { reason: 't' });
  ok((await social(idToken('uid-alice', 'google.com'))).s === 403, 'a banned member cannot sign in with Google');
  await api(A, 'POST', `/admin/users/${g1.user.id}/toggle-ban`);
  await api(A, 'PUT', '/admin/controls', { registrationEnabled: false });
  ok((await social(idToken('uid-new', 'google.com'))).s === 403 && (await api(null, 'POST', '/auth/guest', {})).s === 403, 'closed sign-ups block new accounts');
  await wait(1100);
  ok((await social(idToken('uid-alice', 'google.com'))).token, 'existing members still sign in');
  await api(A, 'PUT', '/admin/controls', { registrationEnabled: true, maintenanceMode: true });
  ok((await social(idToken('uid-new', 'google.com'))).s === 503, 'maintenance mode blocks new accounts');
  await api(A, 'PUT', '/admin/controls', { maintenanceMode: false });
  await api(A, 'POST', '/admin/settings', { googleLogin: false, guestLogin: false });
  ok((await social(idToken('uid-alice', 'google.com'))).s === 403 && (await api(null, 'POST', '/auth/guest', {})).s === 403, 'switched-off sign-in methods are refused');
  ok((await social(idToken('uid-phone', 'phone', { phone_number: '+919800000001' }))).token, 'others keep working');
  await api(A, 'POST', '/admin/settings', { googleLogin: true, guestLogin: true });
} catch (e) {
  ok(false, 'test run crashed', e.stack);
} finally {
  emulator.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
