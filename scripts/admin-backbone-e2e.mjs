// Security rules and admin controls. Run against a throwaway database:
//   ADMIN_USER=.. ADMIN_PASS=.. node scripts/admin-backbone-e2e.mjs
import { io } from 'socket.io-client';

const HOST = process.env.HOST || 'http://localhost:3111';
const B = HOST + '/api';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + JSON.stringify(x)?.slice(0, 400))); };
async function api(t, method, p, body) {
  const r = await fetch(B + p, { method, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j = {}; try { j = JSON.parse(text); } catch {}
  return Array.isArray(j) ? { s: r.status, list: j } : { ...j, s: r.status, text, headers: r.headers };
}
const guest = async () => { const g = await api(null, 'POST', '/auth/guest'); return { t: g.token, id: g.user.id, s: g.s }; };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const once = (sock, event, ms = 5000) => new Promise(r => { const t = setTimeout(() => r(null), ms); sock.once(event, d => { clearTimeout(t); r(d ?? true); }); });
const connect = (token) => new Promise(r => {
  const s = io(HOST, { auth: token ? { token } : {}, transports: ['websocket'], reconnection: false, forceNew: true });
  s.once('connect', () => r(s)); s.once('connect_error', e => r({ refused: e.message, close() {} }));
});
const sockets = [], madePacks = [], madeGifts = [];
let A;

try {
  const login = await api(null, 'POST', '/auth/login', { username: process.env.ADMIN_USER, password: process.env.ADMIN_PASS });
  A = login.token;
  ok(A && login.user.role === 'admin', 'admin can log in', login);

  const u = await guest(), v = await guest(), w = await guest();
  const detail = async (id) => (await api(A, 'GET', `/admin/members/${id}`));
  const gems = async (id) => (await detail(id)).user.gems;
  const patch = (id, body) => api(A, 'PATCH', `/admin/members/${id}`, body);

  // ---------- who may use admin APIs ----------
  const adminCalls = [['GET', '/admin/users'], ['GET', '/admin/metrics'], ['GET', '/admin/backup'], ['POST', '/admin/backup'], ['GET', '/admin/data/users'],
    ['GET', '/admin/export/users'], ['GET', `/admin/members/${v.id}`], ['PATCH', `/admin/members/${v.id}`], ['GET', '/admin/live'], ['GET', '/admin/controls'],
    ['PUT', '/admin/controls'], ['POST', '/admin/broadcast'], ['GET', '/admin/admins'], ['POST', '/admin/admins'], ['POST', '/admin/settings'],
    ['POST', '/admin/upload'], ['POST', '/admin/gifts'], ['POST', `/admin/users/${v.id}/gems`], ['DELETE', `/admin/users/${v.id}`]];
  const open = [], member = [];
  for (const [m, p] of adminCalls) {
    const a = await api(null, m, p, m === 'GET' ? undefined : {}); if (a.s !== 401) open.push([m, p, a.s]);
    const b = await api(u.t, m, p, m === 'GET' ? undefined : {}); if (b.s !== 403) member.push([m, p, b.s]);
  }
  ok(!open.length, 'every admin API refuses visitors', open);
  ok(!member.length, 'every admin API refuses members', member);
  let r = await api(u.t, 'GET', '/ADMIN/live');
  ok(r.s === 403, 'upper-case address is refused too', r.s);

  // the old "demo" username backdoor
  r = await api(u.t, 'PUT', '/users/me', { username: 'demo' });
  ok(r.s === 200 && (await api(u.t, 'GET', '/admin/backup')).s === 403, 'a member called "demo" gets no admin power', r);
  await api(u.t, 'PUT', '/users/me', { username: u.id });
  ok((await api(null, 'GET', '/install/status')).installed === true, 'an app with only a script-made admin counts as installed');
  r = await api(u.t, 'PUT', '/users/me', { username: process.env.ADMIN_USER });
  ok(r.s === 400, "a member cannot take an admin's username", r);
  r = await api(u.t, 'PUT', '/users/me', { role: 'admin', gems: 999999 });
  ok((await detail(u.id)).user.role === 'user' && (await gems(u.id)) !== 999999, 'a member cannot promote themselves or set gems', r.s);

  // ---------- nothing secret leaves ----------
  await api(A, 'POST', '/admin/settings', { smtpPass: 'S3CRET-smtp', paypalSecret: 'S3CRET-paypal', cashfreeSecretKey: 'S3CRET-cf', twilioAuthToken: 'S3CRET-tw', s3SecretKey: 'S3CRET-s3', flutterwaveSecretKey: 'S3CRET-fw', phonepeSaltKey: 'S3CRET-pp', siteName: 'SearchInCity' });
  const pubs = [(await api(null, 'GET', '/admin/settings')).text, (await api(u.t, 'GET', '/admin/settings')).text, (await api(null, 'GET', '/init')).text];
  ok(pubs.every(t => !t.includes('S3CRET')), 'public settings and app start-up carry no secrets', pubs.map(t => t.match(/S3CRET-\w+/g)));
  ok((await api(A, 'GET', '/admin/settings')).text.includes('S3CRET-smtp'), 'the admin still sees settings to edit them');
  const disc = (await api(null, 'GET', '/discover')).text;
  ok(!/passwordHash|fcmToken|"email"|"phone"/.test(disc), 'discover shows no private fields', disc.slice(0, 200));
  await patch(u.id, { newPassword: 'member-pass-1' });
  u.t = (await api(null, 'POST', '/auth/login', { username: u.id, password: 'member-pass-1' })).token;
  ok(u.t, 'admin-set password works');
  for (const p of [`/admin/members/${u.id}`, '/admin/data/users', '/admin/data/admins', '/admin/data/settings', '/admin/export/users', '/admin/export/admins', '/admin/users', '/admin/data/audit']) {
    const t = (await api(A, 'GET', p)).text;
    ok(!/\$2[aby]\$|S3CRET|member-pass-1/.test(t), `no password hash or secret in ${p}`, t.match(/.{40}(\$2[aby]\$|S3CRET|member-pass-1).{10}/)?.[0]);
  }

  // ---------- seeing data ----------
  r = await api(A, 'GET', '/admin/data');
  ok(r.collections?.length >= 18 && r.collections.find(c => c.key === 'users').count >= 3, 'data overview lists every collection', r);
  r = await api(A, 'GET', `/admin/data/users?q=${u.id}`);
  ok(r.total === 1 && r.rows[0].id === u.id, 'search finds one member', r);
  ok((await api(A, 'GET', '/admin/data/users?q=(((')).s === 200, 'odd search text is harmless');
  ok((await api(A, 'GET', '/admin/data/nothing')).s === 404, 'unknown data set refused');
  await patch(v.id, { name: '=HYPERLINK("x")' });
  r = await api(A, 'GET', `/admin/export/users?userId=${v.id}`);
  ok(r.headers.get('content-type').includes('text/csv') && r.headers.get('x-row-count') === '1' && r.text.includes(`"'=HYPERLINK`), 'CSV export works and neutralises formulas', r.text);
  r = await api(A, 'GET', '/admin/members?filter=guests&limit=2&sort=newest');
  ok(r.members?.length === 2 && r.total >= 3, 'member list pages and filters', r.total);

  // ---------- controlling a member ----------
  r = await patch(v.id, { name: 'Vee', age: 30, vipDays: 10, isPhotoVerified: true });
  ok(r.s === 200 && r.user.name === 'Vee' && r.user.isPhotoVerified && new Date(r.user.vipExpiry) > new Date(Date.now() + 9 * 86400000), 'edit profile, give VIP, verify', r);
  ok((await patch(v.id, { age: 12 })).s === 400, 'under-18 age refused');
  await api(A, 'POST', `/admin/users/${v.id}/gems`, { amount: -1000000 });
  ok((await gems(v.id)) === 0, 'removing gems stops at zero');
  ok((await api(A, 'POST', `/admin/users/${v.id}/gems`, { amount: 'abc' })).s === 400, 'junk gem amount refused');
  await api(A, 'POST', `/admin/users/${v.id}/gems`, { amount: 500 });

  // ---------- chat and gifts ----------
  r = await api(A, 'POST', '/admin/packs', { name: 'T', price: 1, gems: 5 }); madePacks.push(r.pack.id);
  const fd = new FormData(); fd.append('name', 'Rose'); fd.append('price', '77'); fd.append('giftImage', new Blob(['x'], { type: 'image/png' }), 'rose.png');
  const gift = await (await fetch(B + '/admin/gifts', { method: 'POST', headers: { Authorization: 'Bearer ' + A }, body: fd })).json(); madeGifts.push(gift.gift.id);
  await patch(w.id, { vipDays: 1 });
  await api(v.t, 'POST', `/users/${w.id}/follow`); await api(w.t, 'POST', `/users/${v.id}/follow`);
  ok((await api(null, 'POST', '/messages', { senderId: v.id, receiverId: w.id, text: 'x' })).s === 401, 'chat needs a login');
  r = await api(w.t, 'POST', '/messages', { senderId: v.id, receiverId: u.id, text: 'spoof', isGift: true, giftAmount: 77 });
  ok((await gems(v.id)) === 500, "nobody can spend another member's gems", r);
  const wg = await gems(w.id);
  r = await api(v.t, 'POST', '/messages', { receiverId: w.id, text: 'rose', isGift: true, giftAmount: 77 });
  ok(r.s === 200 && (await gems(v.id)) === 423 && (await detail(w.id)).user.earnedGems === 77, 'a real gift charges once and credits the receiver', r);
  ok((await api(v.t, 'POST', '/messages', { receiverId: w.id, text: 'x', isGift: true, giftAmount: -500 })).s === 400 && (await gems(v.id)) === 423, 'negative gift refused');
  ok((await api(v.t, 'POST', '/messages', { receiverId: w.id, text: 'x', isGift: true, giftAmount: 3 })).s === 400, 'made-up gift price refused');
  await api(A, 'POST', `/admin/users/${v.id}/gems`, { amount: -323 });   // 100 left
  const burst = await Promise.all([...Array(5)].map(() => api(v.t, 'POST', '/messages', { receiverId: w.id, text: 'r', isGift: true, giftAmount: 77 })));
  ok(burst.filter(x => x.s === 200).length === 1 && (await gems(v.id)) === 23, 'simultaneous gifts cannot overspend', burst.map(x => x.s));
  ok((await api(null, 'DELETE', `/messages/conversations/${w.id}`)).s === 401, 'deleting a chat needs a login');
  r = await api(A, 'GET', `/admin/conversation?a=${v.id}&b=${w.id}`);
  ok(r.messages.length >= 2, 'moderator can read a conversation', r);

  // ---------- withdrawals ----------
  await patch(w.id, { earnedGems: 6000 });
  const wd = await Promise.all([...Array(4)].map(() => api(w.t, 'POST', '/withdrawals', { amount: 50, paymentMethod: 'paypal', paymentDetails: 'x@y.z' })));
  ok(wd.filter(x => x.s === 200).length === 1 && (await detail(w.id)).user.earnedGems === 1000, 'simultaneous withdrawals cannot overspend', wd.map(x => x.s));
  const req = wd.find(x => x.s === 200).request;
  ok((await api(A, 'DELETE', `/admin/withdrawals/${req.id}`)).s === 400, 'a pending withdrawal cannot just be deleted');
  const dec = await Promise.all([...Array(3)].map(() => api(A, 'POST', `/admin/withdrawals/${req.id}/status`, { status: 'rejected' })));
  ok(dec.filter(x => x.s === 200).length === 1 && (await detail(w.id)).user.earnedGems === 6000, 'rejecting returns the gems exactly once', dec.map(x => x.s));

  // ---------- sockets ----------
  const bad = await connect('not-a-token'); ok(bad.refused, 'socket with a forged token refused');
  const anon = await connect(); sockets.push(anon);
  anon.emit('join_queue', { userId: v.id }); const err = await once(anon, 'match_error');
  ok(err && !(await api(A, 'GET', '/admin/live')).queue.some(q => q.userId === v.id), 'cannot join video chat as someone else', err);
  const sv = await connect(v.t), sw = await connect(w.t); sockets.push(sv, sw);
  await wait(300);
  r = await api(A, 'GET', '/admin/live');
  ok(r.signedIn.some(x => x.id === v.id) && r.connections >= 3, 'live screen shows who is connected', r);

  // ---------- broadcast ----------
  const got = once(sv, 'admin_message');
  r = await api(A, 'POST', '/admin/broadcast', { audience: 'one', userId: v.id, title: 'Hello', body: 'Welcome' });
  ok(r.recipients === 1 && (await got)?.title === 'Hello', 'message to one member arrives live', r);
  ok((await api(v.t, 'GET', '/notifications')).notifications.some(n => n.title === 'Hello' && n.body === 'Welcome'), 'and is kept in notifications');
  ok((await api(A, 'POST', '/admin/broadcast', { audience: 'everyone!', title: 'a', body: 'b' })).s === 400, 'unknown audience refused');

  // ---------- switches ----------
  const set = (c) => api(A, 'PUT', '/admin/controls', c);
  await set({ datingEnabled: false });
  ok((await api(v.t, 'GET', '/dating/me')).s === 503 && (await api(v.t, 'GET', '/DATING/me')).s === 503, 'dating switch works');
  await set({ datingEnabled: true, superLikeCostGems: 33, boostCostGems: 44 });
  r = await api(v.t, 'GET', '/dating/pricing');
  ok(r.superLike.costGems === 33 && r.boost.costGems === 44, 'dating prices change at once', r);
  await set({ superLikeCostGems: 20, boostCostGems: 100, videoChatEnabled: false });
  sv.emit('join_queue', {}); ok(/switched off/.test((await once(sv, 'match_error'))?.message || ''), 'video chat switch works');
  await set({ videoChatEnabled: true, registrationEnabled: false });
  ok((await api(null, 'POST', '/auth/guest')).s === 403, 'sign-ups can be closed');
  ok((await api(null, 'POST', '/auth/login', { username: 'brand_new_x', password: 'abcdefgh1' })).s === 401, 'log in never creates an account');
  await set({ registrationEnabled: true, maintenanceMode: true, maintenanceMessage: 'Back soon' });
  r = await api(v.t, 'GET', '/notifications');
  ok(r.s === 503 && r.error === 'Back soon', 'maintenance mode closes the app to members', r);
  ok((await api(A, 'GET', '/admin/controls')).s === 200 && (await api(null, 'GET', '/init')).controls.maintenanceMode === true, 'admin and app start-up still work');
  await set({ maintenanceMode: false, bonusGems: 41 });
  const newbie = await guest();
  ok((await gems(newbie.id)) === 41, 'welcome gems setting applies to new guests');
  await set({ bonusGems: 300 });
  await api(A, 'DELETE', `/admin/users/${newbie.id}`);
  await set({ datingEnabled: false });
  await api(A, 'POST', '/admin/settings', { datingEnabled: true, siteName: 'SearchInCity' });
  ok((await api(A, 'GET', '/admin/controls')).controls.datingEnabled === false, 'saving Settings cannot undo a switch');
  await set({ datingEnabled: true });
  ok((await set({ giftCommissionPercentage: 150 })).s === 400 && (await set({ boostMinutes: 0 })).s === 400, 'out-of-range settings refused');

  // ---------- sign out, ban ----------
  const kicked = once(sw, 'force_logout');
  await wait(1100);   // tokens are stamped in whole seconds
  await api(A, 'POST', '/admin/live/disconnect', { userId: w.id });
  ok(await kicked, 'admin can disconnect a member');
  ok((await api(w.t, 'GET', '/notifications')).s === 401, 'their old login stops working');
  await api(A, 'POST', `/admin/users/${v.id}/toggle-ban`, { reason: 'test' });
  ok((await api(v.t, 'GET', '/notifications')).s === 403, 'a banned member is blocked at once');
  await api(A, 'POST', `/admin/users/${v.id}/toggle-ban`);
  ok((await api(v.t, 'GET', '/notifications')).s === 200, 'and works again when unbanned');

  // ---------- admins ----------
  const name = 'mod_' + Date.now().toString(36);
  ok((await api(A, 'POST', '/admin/admins', { username: name, password: 'short' })).s === 400, 'weak admin password refused');
  r = await api(A, 'POST', '/admin/admins', { username: name, password: 'second-admin-pw' });
  const second = r.admin;
  const s2 = await api(null, 'POST', '/auth/login', { username: name, password: 'second-admin-pw' });
  ok(second && (await api(s2.token, 'GET', '/admin/live')).s === 200, 'new admin can work', r);
  const me = (await api(A, 'GET', '/admin/admins')).admins.find(a => a.isYou);
  if (me) ok((await api(A, 'DELETE', `/admin/admins/${me.id}`)).s === 400, 'an admin cannot delete themselves');
  await api(A, 'PATCH', `/admin/admins/${second.id}`, { disabled: true });
  ok((await api(s2.token, 'GET', '/admin/live')).s === 403, 'switched-off admin loses access at once');
  await api(A, 'DELETE', `/admin/admins/${second.id}`);
  ok((await api(s2.token, 'GET', '/admin/live')).s === 401, 'deleted admin token is useless');

  // ---------- password guessing ----------
  const guesses = [];
  for (let i = 0; i < 12; i++) guesses.push((await api(null, 'POST', '/auth/login', { username: w.id, password: 'wrong' + i })).s);
  ok(guesses.includes(429), 'repeated wrong passwords are slowed down', guesses);

  // ---------- refunds and deletion ----------
  r = await api(A, 'DELETE', '/admin/purchases/anything');
  ok(r.s === 404 || r.s === 200 && !r.success, 'purchase records can no longer be deleted', r.s);
  await api(v.t, 'POST', `/users/${w.id}/view`);
  ok((await api(A, 'DELETE', `/admin/users/${v.id}`)).s === 200, 'admin deletes a member');
  r = await api(A, 'GET', `/admin/data/messages?userId=${v.id}`);
  ok(r.total === 0 && (await detail(v.id)).s === 404 && (await api(v.t, 'GET', '/notifications')).s === 401, 'their chats go with them and the token dies', r.total);

  r = await api(A, 'GET', '/admin/data/audit?limit=100');
  ok(r.rows.some(x => x.action === `DELETE /users/${v.id}`) && r.rows.some(x => x.action === 'PUT /controls') && r.rows.some(x => x.status === 400), 'every change is in the activity log', r.rows.slice(0, 3));
  ok((await api(A, 'GET', '/admin/metrics?period=alltime')).s === 200, 'overview numbers load');
  await api(A, 'DELETE', `/admin/users/${u.id}`); await api(A, 'DELETE', `/admin/users/${w.id}`);
} catch (e) {
  ok(false, 'test run crashed', e.stack);
} finally {
  if (A) {
    await api(A, 'PUT', '/admin/controls', { maintenanceMode: false, registrationEnabled: true, datingEnabled: true, videoChatEnabled: true });
    await api(A, 'POST', '/admin/settings', { smtpPass: '', paypalSecret: '', cashfreeSecretKey: '', twilioAuthToken: '', s3SecretKey: '', flutterwaveSecretKey: '', phonepeSaltKey: '' });
    for (const id of madePacks) await api(A, 'DELETE', `/admin/packs/${id}`);
    for (const id of madeGifts) await api(A, 'DELETE', `/admin/gifts/${id}`);
  }
  sockets.forEach(s => s.close());
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
