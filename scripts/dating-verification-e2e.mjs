// Selfie-verification API test. Usage: ADMIN_USER=.. ADMIN_PASS=.. node scripts/dating-verification-e2e.mjs
// Backend on :3111 (API=... to override). Set SELFIE_DIR to the same dir the server uses to check file deletion.
import fs from 'fs';
import path from 'path';
const B = process.env.API || 'http://localhost:3111/api';
const DIR = process.env.SELFIE_DIR || path.resolve(process.cwd(), '..', 'searchincity-private', 'selfies');
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + JSON.stringify(x))); };
async function api(t, method, p, body) {
  const r = await fetch(B + p, { method, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, ...j };
}
// minimal valid-looking JPEG (SOI + APP0 JFIF + EOI)
const JPEG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
async function upload(token, challengeId, bytes = JPEG, type = 'image/jpeg', name = 's.jpg') {
  const fd = new FormData();
  if (challengeId) fd.set('challengeId', challengeId);
  fd.set('selfie', new Blob([bytes], { type }), name);
  const r = await fetch(B + '/dating/verification/selfie', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, ...j };
}
const yr = n => new Date(Date.now() - n * 365.25 * 864e5).toISOString();
async function mk(name, photos = ['/images/users/a.jpg']) {
  const g = await api(null, 'POST', '/auth/guest');
  await api(g.token, 'PUT', '/dating/profile', { name, gender: 'female', dob: yr(26), photos, interestedIn: [] });
  return { token: g.token, id: g.user.id };
}
const files = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).length : 0);

const al = await api(null, 'POST', '/auth/login', { username: process.env.ADMIN_USER, password: process.env.ADMIN_PASS });
ok(al.token, 'admin login', al);
const A = al.token;
const U = await mk('Selfie1');
const other = await mk('Other1');

// ---- challenge ----
let r = await api(null, 'GET', '/dating/verification');
ok(r.s === 401, 'unauthenticated rejected', r);
r = await api(U.token, 'GET', '/dating/verification');
ok(r.s === 200 && r.status === 'none' && r.challenge?.pose && r.challenge?.id && r.attemptsLeft === 3, 'new user gets a pose challenge', r);
const ch1 = r.challenge;
const again = await api(U.token, 'GET', '/dating/verification');
ok(again.challenge?.id === ch1.id, 'same live challenge is reused, not re-rolled', again);

// ---- upload validation ----
r = await upload(U.token, null);
ok(r.s === 400, 'upload without challengeId rejected', r);
r = await upload(U.token, 'not-a-real-id');
ok(r.s === 400, 'upload with unknown challenge rejected', r);
r = await upload(U.token, ch1.id, Buffer.from('this is not an image at all'), 'image/jpeg');
ok(r.s === 400, 'fake image (bad signature) rejected', r);
r = await upload(U.token, ch1.id, JPEG, 'application/pdf', 's.pdf');
ok(r.s === 400, 'non-image content type rejected', r);
r = await upload(other.token, ch1.id);
ok(r.s === 400, "someone else's challenge cannot be used", r);
const before = files();
ok(true, `private dir has ${before} files before the real upload`);

// ---- submit ----
r = await upload(U.token, ch1.id);
ok(r.s === 200 && r.status === 'pending', 'valid selfie accepted -> pending', r);
ok(files() === before + 1, 'selfie stored in the private dir (not public)', { before, after: files() });
r = await upload(U.token, ch1.id);
ok(r.s === 409 || r.s === 400, 'challenge cannot be reused / double submit blocked', r);
r = await api(U.token, 'GET', '/dating/verification');
ok(r.status === 'pending' && !r.challenge, 'status pending, no new challenge while waiting', r);

// ---- admin queue ----
r = await api(U.token, 'GET', '/admin/dating/verifications');
ok(r.s === 403, 'non-admin cannot list queue', r);
r = await api(A, 'GET', '/admin/dating/verifications?status=pending&limit=30');
const item = (r.items || []).find(i => i.user.id === U.id);
ok(item && item.pose === ch1.pose && item.hasSelfie && item.user.photos.length === 1, 'queue shows the submission with pose + profile photos', r.items?.map(i => i.user.name));
ok(!JSON.stringify(r).includes('fileName'), 'queue does not leak the stored file name');
let selfieRes = await fetch(B + `/admin/dating/verifications/${item.id}/selfie`, { headers: { Authorization: 'Bearer ' + A } });
ok(selfieRes.status === 200 && selfieRes.headers.get('content-type')?.startsWith('image/') && (await selfieRes.arrayBuffer()).byteLength === JPEG.length, 'admin can fetch the selfie bytes');
selfieRes = await fetch(B + `/admin/dating/verifications/${item.id}/selfie`, { headers: { Authorization: 'Bearer ' + U.token } });
ok(selfieRes.status === 403, 'non-admin cannot fetch selfie');
selfieRes = await fetch(B + `/admin/dating/verifications/${item.id}/selfie`);
ok(selfieRes.status === 401, 'unauthenticated cannot fetch selfie');
r = await api(A, 'GET', '/admin/dating/stats');
ok(r.pendingVerifications >= 1, 'stats count pending verifications', r.pendingVerifications);

// ---- reject ----
r = await api(A, 'POST', `/admin/dating/verifications/${item.id}/reject`, {});
ok(r.s === 400, 'reject requires a reason', r);
r = await api(A, 'POST', `/admin/dating/verifications/${item.id}/reject`, { reason: 'Face not clearly visible' });
ok(r.success, 'reject with reason', r);
ok(files() === before, 'selfie file deleted after the decision', { before, after: files() });
selfieRes = await fetch(B + `/admin/dating/verifications/${item.id}/selfie`, { headers: { Authorization: 'Bearer ' + A } });
ok(selfieRes.status === 404, 'selfie no longer retrievable');
r = await api(A, 'POST', `/admin/dating/verifications/${item.id}/approve`, {});
ok(r.s === 409, 'cannot decide the same submission twice', r);
r = await api(U.token, 'GET', '/dating/verification');
ok(r.status === 'rejected' && r.reason === 'Face not clearly visible' && r.challenge?.id && r.challenge.id !== ch1.id && r.attemptsLeft === 2, 'user sees rejection reason, fresh challenge, 2 attempts left', r);

// ---- attempt limit (3 / day) ----
let last = r.challenge;
for (let i = 0; i < 2; i++) {
  const up = await upload(U.token, last.id);
  const q = await api(A, 'GET', '/admin/dating/verifications?status=pending&limit=30');
  const it = q.items.find(x => x.user.id === U.id);
  await api(A, 'POST', `/admin/dating/verifications/${it.id}/reject`, { reason: 'Try again' });
  r = await api(U.token, 'GET', '/dating/verification');
  last = r.challenge;
  if (i === 1) ok(!r.challenge && r.attemptsLeft === 0, 'after 3 attempts no more challenges today', r);
}
// the 4th upload must be refused even with a stale challenge id
const stale = await upload(U.token, last?.id || ch1.id);
ok(stale.s === 429 || stale.s === 400, '4th attempt in 24h refused', stale);

// ---- approve path (fresh user) ----
const V = await mk('Selfie2');
const vc = (await api(V.token, 'GET', '/dating/verification')).challenge;
await upload(V.token, vc.id);
const q2 = await api(A, 'GET', '/admin/dating/verifications?status=pending&limit=30');
const it2 = q2.items.find(x => x.user.id === V.id);
r = await api(A, 'POST', `/admin/dating/verifications/${it2.id}/approve`, {});
ok(r.success, 'approve', r);
r = await api(V.token, 'GET', '/dating/verification');
ok(r.status === 'approved' && r.isVerified && !r.challenge, 'user is verified, no more challenges', r);
const viewer = await mk('Viewer2');
const deck = await api(viewer.token, 'GET', '/dating/discover');
ok((deck.users || []).find(u => u.id === V.id)?.isPhotoVerified === true, 'verified badge shows on the discovery card');
r = await upload(V.token, vc.id);
ok(r.s === 409 || r.s === 400, 'verified user cannot resubmit', r);
r = await api(A, 'GET', '/admin/dating/verifications?status=approved&limit=30');
ok((r.items || []).some(i => i.user.id === V.id && !i.hasSelfie), 'approved history kept without the selfie file');

// ---- verification voided by a NEW photo, not by removing one ----
r = await api(V.token, 'PUT', '/dating/profile', { photos: ['/images/users/a.jpg', '/images/users/new.jpg'] });
r = await api(V.token, 'GET', '/dating/verification');
ok(r.status !== 'approved' && r.isVerified === false, 'adding a new photo voids verification', r);

const W = await mk('Selfie3', ['/images/users/a.jpg', '/images/users/b.jpg']);
const wc = (await api(W.token, 'GET', '/dating/verification')).challenge;
await upload(W.token, wc.id);
const q3 = await api(A, 'GET', '/admin/dating/verifications?status=pending&limit=30');
await api(A, 'POST', `/admin/dating/verifications/${q3.items.find(x => x.user.id === W.id).id}/approve`, {});
await api(W.token, 'PUT', '/dating/profile', { photos: ['/images/users/a.jpg'] });
r = await api(W.token, 'GET', '/dating/verification');
ok(r.status === 'approved' && r.isVerified === true, 'removing a photo keeps verification', r);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
