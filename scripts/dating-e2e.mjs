const B = process.env.API || 'http://localhost:3111/api';
let pass = 0, fail = 0;
const ok = (c, m, extra) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + JSON.stringify(extra))); };

async function api(token, method, path, body) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, ...j };
}
async function guest() { const r = await api(null, 'POST', '/auth/guest'); return { token: r.token, id: r.user?.id, raw: r }; }

const yr = (n) => new Date(Date.now() - n * 365.25 * 864e5).toISOString();
const A = await guest(), Bb = await guest(), C = await guest();
ok(A.token && Bb.token && C.token, 'guest login x3', A.raw);

// profiles: A (male, wants female), B (female, wants male), C (female, wants male)
const prof = (name, gender, interestedIn, lat, lng) => ({ name, gender, dob: yr(28), photos: ['/images/users/a.jpg'], interestedIn, bio: 'hi', interests: ['music'], lat, lng, maxDistanceKm: 3000 });

let r = await api(A.token, 'PUT', '/dating/profile', { ...prof('Alex', 'male', ['female'], 19.07, 72.87), dob: yr(16) });
ok(r.s === 400, 'under-18 rejected', r);

r = await api(A.token, 'PUT', '/dating/profile', prof('Alex', 'male', ['female'], 19.07, 72.87));
ok(r.s === 200 && r.profileComplete === true, 'A profile saved + complete', r);
r = await api(Bb.token, 'PUT', '/dating/profile', prof('Bea', 'female', ['male'], 19.2, 72.9));
ok(r.profileComplete === true, 'B profile saved', r);
r = await api(C.token, 'PUT', '/dating/profile', prof('Cara', 'female', ['male'], 28.6, 77.2)); // Delhi, far
ok(r.profileComplete === true, 'C profile saved', r);

// discovery respects preference and distance ordering
r = await api(A.token, 'GET', '/dating/discover');
const ids = (r.users || []).map(u => u.id);
ok(r.s === 200 && ids.includes(Bb.id) && ids.includes(C.id) && !ids.includes(A.id), 'A discovers B and C, not self', r);
ok(ids[0] === Bb.id, 'nearest (B, Mumbai) ranked before C (Delhi)', (r.users || []).map(u => [u.name, u.distanceKm]));
ok(!JSON.stringify(r).includes('passwordHash') && !JSON.stringify(r).includes('email'), 'no sensitive fields leaked in cards');
r = await api(Bb.token, 'GET', '/dating/discover');
ok(!(r.users || []).some(u => u.id === C.id), 'B (wants male) does not see female C');

// one-sided like -> no match, B sees likes count only (not VIP)
r = await api(A.token, 'POST', '/dating/swipe', { targetId: Bb.id, action: 'like' });
ok(r.s === 200 && r.matched === false, 'A likes B: no match yet', r);
r = await api(A.token, 'POST', '/dating/swipe', { targetId: Bb.id, action: 'like' });
ok(r.s === 200 && r.alreadySwiped === true, 'duplicate swipe is idempotent', r);
r = await api(Bb.token, 'GET', '/dating/likes-me');
ok(r.count === 1 && r.users.length === 0, 'B (free) sees count=1 but no profiles', r);

// mutual like -> match
r = await api(Bb.token, 'POST', '/dating/swipe', { targetId: A.id, action: 'like' });
ok(r.matched === true && r.matchId, 'B likes A: MATCH', r);
const matchId = r.matchId;
r = await api(A.token, 'GET', '/dating/matches');
ok(r.matches?.length === 1 && r.matches[0].user.id === Bb.id, 'A matches list has B', r);
r = await api(A.token, 'GET', '/dating/discover');
ok(!(r.users || []).some(u => u.id === Bb.id), 'swiped user no longer in deck');

// chat
r = await api(A.token, 'POST', `/dating/matches/${matchId}/messages`, { text: 'hey Bea' });
ok(r.s === 200 && r.message?.text === 'hey Bea', 'A sends message', r);
r = await api(Bb.token, 'GET', '/dating/matches');
ok(r.matches[0].unread === 1 && r.matches[0].lastMessage === 'hey Bea', 'B sees unread=1 + last message', r.matches);
r = await api(Bb.token, 'GET', `/dating/matches/${matchId}/messages`);
ok(r.messages?.length === 1, 'B reads thread', r);
r = await api(Bb.token, 'GET', '/dating/matches');
ok(r.matches[0].unread === 0, 'unread cleared after read');
r = await api(C.token, 'GET', `/dating/matches/${matchId}/messages`);
ok(r.s === 404, 'non-participant C cannot read thread', r);
r = await api(C.token, 'POST', `/dating/matches/${matchId}/messages`, { text: 'intruder' });
ok(r.s === 404, 'non-participant C cannot post', r);

// gems: super-like costs 20, boost 100 (start = the admin's welcome gems, 300 by default)
r = await api(A.token, 'GET', '/dating/pricing');
const g0 = r.gems; ok(g0 === 300 && r.isVip === false, 'pricing: welcome gems, not VIP', r);
r = await api(A.token, 'POST', '/dating/swipe', { targetId: C.id, action: 'superlike' });
ok(r.s === 200, 'super-like C', r);
r = await api(A.token, 'GET', '/dating/pricing');
ok(r.gems === g0 - 20, 'super-like charged 20 gems', r.gems);
r = await api(Bb.token, 'POST', '/dating/boost'); // B boosts
ok(r.s === 200 && r.gems === g0 - 100, 'B boost charged 100 gems', r);
r = await api(Bb.token, 'POST', '/dating/boost');
ok(r.s === 409, 'second boost while active rejected', r);
// concurrent boosts for a user with <200 gems must not overdraw: A has 230 -> only one succeeds
const rs = await Promise.all([1, 2, 3].map(() => api(C.token, 'POST', '/dating/boost')));
ok(rs.filter(x => x.s === 200).length === 1, 'concurrent boosts: exactly one succeeds', rs.map(x => x.s));
// C notification from superlike is visible
r = await api(C.token, 'GET', '/dating/likes-me');
ok(r.count >= 1, 'C sees superlike in likes count', r);

// boost ranking: D new user sees boosted C or B first
const D = await guest();
await api(D.token, 'PUT', '/dating/profile', prof('Dan', 'male', ['female'], 19.1, 72.8));
r = await api(D.token, 'GET', '/dating/discover');
const top2 = (r.users || []).slice(0, 2).map(u => u.id);
ok(top2.includes(Bb.id) && top2.includes(C.id), 'boosted profiles ranked first for new viewer', (r.users || []).map(u => u.name));

// safety: block + unmatch
r = await api(A.token, 'POST', `/dating/block/${Bb.id}`);
ok(r.s === 200, 'A blocks B', r);
r = await api(A.token, 'GET', '/dating/matches');
ok(r.matches.length === 0, 'block removes match', r);
r = await api(Bb.token, 'GET', '/dating/discover');
ok(!(r.users || []).some(u => u.id === A.id), 'blocker hidden from blocked user deck');
r = await api(Bb.token, 'POST', '/dating/swipe', { targetId: A.id, action: 'like' });
ok(r.s === 403 || r.alreadySwiped, 'cannot swipe on blocker', r);
r = await api(C.token, 'POST', `/dating/report/${Bb.id}`, { reason: 'spam' });
ok(r.s === 200, 'report created', r);

// auth required
r = await api(null, 'GET', '/dating/discover');
ok(r.s === 401, 'unauthenticated rejected', r);

// like limit for free users (50/day): make 50 likes then 51st must 402
const L = await guest();
await api(L.token, 'PUT', '/dating/profile', prof('Lim', 'male', [], 19, 72));
const targets = [];
for (let i = 0; i < 52; i++) { const t = await guest(); await api(t.token, 'PUT', '/dating/profile', prof('T' + i, 'female', [], 19, 72)); targets.push(t.id); }
let limited = null, okCount = 0;
for (const t of targets) { const x = await api(L.token, 'POST', '/dating/swipe', { targetId: t, action: 'like' }); if (x.s === 200) okCount++; else { limited = x; break; } }
ok(okCount === 50 && limited?.code === 'LIKE_LIMIT', 'free like limit: 50 allowed then LIKE_LIMIT (402)', { okCount, limited });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
