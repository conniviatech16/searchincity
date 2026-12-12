// Admin dating-moderation API test. Usage: ADMIN_USER=... ADMIN_PASS=... node scripts/dating-admin-e2e.mjs
// Expects the backend on :3111 (override with API=http://host:port/api).
const B = process.env.API || 'http://localhost:3111/api';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + JSON.stringify(x))); };
async function api(t, method, path, body) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, ...j };
}
const RUN = Date.now().toString(36);   // unique names so the script can be re-run on a used database
const yr = n => new Date(Date.now() - n * 365.25 * 864e5).toISOString();
async function mk(name, gender, photos) {
  const g = await api(null, 'POST', '/auth/guest');
  await api(g.token, 'PUT', '/dating/profile', { name, gender, dob: yr(27), photos, interestedIn: [], bio: 'test bio' });
  return { token: g.token, id: g.user.id };
}

const al = await api(null, 'POST', '/auth/login', { username: process.env.ADMIN_USER, password: process.env.ADMIN_PASS });
ok(al.token, 'admin login', al);
const A = al.token;

const u1 = await mk('ModTarget' + RUN, 'male', ['/images/users/a.jpg', '/images/users/b.jpg']);
const viewer = await mk('Viewer', 'female', ['/images/users/v.jpg']);
const reporter = await mk('Reporter', 'female', ['/images/users/r.jpg']);

let r = await api(u1.token, 'GET', '/admin/dating/stats');
ok(r.s === 403, 'non-admin cannot read stats', r);
r = await api(u1.token, 'POST', `/admin/dating/profiles/${u1.id}/verify`, { verified: true });
ok(r.s === 403, 'non-admin cannot self-verify', r);
r = await api(null, 'GET', '/admin/dating/profiles');
ok(r.s === 401, 'unauthenticated rejected', r);

r = await api(A, 'GET', '/admin/dating/stats');
ok(r.s === 200 && typeof r.profiles === 'number' && r.profiles >= 3 && 'pendingReports' in r, 'stats shape', r);

r = await api(A, 'GET', `/admin/dating/profiles?filter=unverified&q=ModTarget${RUN}`);
ok(r.profiles?.length === 1 && r.profiles[0].id === u1.id && r.profiles[0].photos.length === 2, 'search + unverified filter finds profile', r);
ok(!JSON.stringify(r).includes('passwordHash') && !JSON.stringify(r).includes('email'), 'admin list has no secrets');

// verify
r = await api(A, 'POST', `/admin/dating/profiles/${u1.id}/verify`, { verified: true });
ok(r.success, 'verify', r);
r = await api(A, 'GET', `/admin/dating/profiles?filter=verified&q=ModTarget${RUN}`);
ok(r.profiles?.length === 1 && r.profiles[0].isPhotoVerified, 'shows under verified', r);
r = await api(viewer.token, 'GET', '/dating/discover');
const card = (r.users || []).find(u => u.id === u1.id);
ok(card && card.isPhotoVerified === true, 'verified badge reaches the discovery card', card);

// hide
r = await api(A, 'POST', `/admin/dating/profiles/${u1.id}/hide`, { hidden: true });
ok(r.success, 'hide', r);
r = await api(viewer.token, 'GET', '/dating/discover');
ok(!(r.users || []).some(u => u.id === u1.id), 'hidden profile vanishes from discovery');
r = await api(viewer.token, 'POST', '/dating/swipe', { targetId: u1.id, action: 'like' });
ok(r.s === 404, 'cannot swipe a hidden profile', r);
r = await api(A, 'GET', `/admin/dating/profiles?filter=hidden&q=ModTarget${RUN}`);
ok(r.profiles?.length === 1, 'shows under hidden filter', r);
await api(A, 'POST', `/admin/dating/profiles/${u1.id}/hide`, { hidden: false });
r = await api(viewer.token, 'GET', '/dating/discover');
ok((r.users || []).some(u => u.id === u1.id), 'unhide restores discovery');

// report -> reported filter
r = await api(reporter.token, 'POST', `/dating/report/${u1.id}`, { reason: 'fake photos' });
ok(r.s === 200, 'user files a report', r);
r = await api(A, 'GET', '/admin/dating/profiles?filter=reported');
const rep = (r.profiles || []).find(p => p.id === u1.id);
ok(rep && rep.reportCount >= 1, 'reported filter lists profile with count', r.profiles?.map(p => [p.name, p.reportCount]));

// photo removal
r = await api(A, 'DELETE', `/admin/dating/profiles/${u1.id}/photos/9`);
ok(r.s === 400, 'bad photo index rejected', r);
r = await api(A, 'DELETE', `/admin/dating/profiles/${u1.id}/photos/0`);
ok(r.success && r.photos.length === 1 && r.profileComplete === true, 'remove one of two photos', r);
r = await api(A, 'DELETE', `/admin/dating/profiles/${u1.id}/photos/0`);
ok(r.success && r.photos.length === 0 && r.profileComplete === false, 'removing last photo drops profile out of discovery', r);
r = await api(viewer.token, 'GET', '/dating/discover');
ok(!(r.users || []).some(u => u.id === u1.id), 'photoless profile not in deck');

// ban (existing admin endpoint)
const u2 = await mk('BanTarget' + RUN, 'male', ['/images/users/x.jpg']);
r = await api(A, 'POST', `/admin/users/${u2.id}/toggle-ban`, {});
ok(r.success, 'ban', r);
r = await api(A, 'GET', `/admin/dating/profiles?filter=banned&q=BanTarget${RUN}`);
ok(r.profiles?.length === 1 && r.profiles[0].isBanned, 'listed under banned', r);
r = await api(viewer.token, 'GET', '/dating/discover');
ok(!(r.users || []).some(u => u.id === u2.id), 'banned user not in deck');

// pagination
r = await api(A, 'GET', '/admin/dating/profiles?filter=all&limit=2&page=1');
ok(r.profiles?.length === 2 && r.pages >= 2 && r.total >= 4, 'pagination', { n: r.profiles?.length, pages: r.pages, total: r.total });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
