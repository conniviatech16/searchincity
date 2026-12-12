import React, { useCallback, useEffect, useState } from 'react';
import { Camera, Heart, BadgeCheck, EyeOff, Eye, Ban, Trash2, Search, RefreshCw, Flag, Users, Zap, Crown, MessageCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiFetch } from '../../lib/auth';
import { VerificationQueue } from './VerificationQueue';

type Profile = {
  id: string; name: string; username: string; age?: number; gender?: string; bio?: string;
  photos: string[]; interests: string[]; lookingFor?: string;
  isPhotoVerified: boolean; datingHidden: boolean; isBanned: boolean; isVip: boolean;
  createdAt: string; lastActive?: string; reportCount: number;
};
type Stats = {
  profiles: number; verified: number; hidden: number; banned: number; vip: number; boosted: number;
  matches: number; swipes24h: number; newProfiles24h: number; pendingReports: number; pendingVerifications: number;
};

const FILTERS: { id: string; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unverified', label: 'Unverified' },
  { id: 'verified', label: 'Verified' },
  { id: 'reported', label: 'Reported' },
  { id: 'hidden', label: 'Hidden' },
  { id: 'banned', label: 'Banned' },
];

const photoSrc = (p: string) => p;
// Shown when a photo file is missing so moderators can still see and remove the entry.
const BROKEN_PHOTO =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='96' height='128'><rect width='96' height='128' fill='#111827'/>` +
    `<text x='48' y='68' font-family='sans-serif' font-size='10' text-anchor='middle' fill='#6b7280'>Photo missing</text></svg>`
  );

export const DatingTab = (_props: any) => {
  const [stats, setStats] = useState<Stats | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [filter, setFilter] = useState('unverified');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [view, setView] = useState<'profiles' | 'selfies'>('selfies');

  const loadStats = useCallback(async () => {
    try { setStats(await apiFetch('/api/admin/dating/stats')); } catch (e: any) { toast.error(e.message); }
  }, []);

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ filter, page: String(page), limit: '12' });
      if (query.trim()) qs.set('q', query.trim());
      const d = await apiFetch(`/api/admin/dating/profiles?${qs}`);
      setProfiles(d.profiles); setPages(d.pages); setTotal(d.total);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  }, [filter, page, query]);

  useEffect(() => { loadStats(); }, [loadStats]);
  useEffect(() => { const t = setTimeout(loadProfiles, query ? 250 : 0); return () => clearTimeout(t); }, [loadProfiles, query]);

  const act = async (id: string, fn: () => Promise<any>, ok: string) => {
    setBusyId(id);
    try { await fn(); toast.success(ok); await Promise.all([loadProfiles(), loadStats()]); }
    catch (e: any) { toast.error(e.message || 'Action failed'); }
    finally { setBusyId(null); }
  };
  const post = (url: string, body: any) =>
    apiFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const toggleVerify = (p: Profile) =>
    act(p.id, () => post(`/api/admin/dating/profiles/${p.id}/verify`, { verified: !p.isPhotoVerified }),
      p.isPhotoVerified ? 'Verification removed' : 'Profile verified');
  const toggleHide = (p: Profile) =>
    act(p.id, () => post(`/api/admin/dating/profiles/${p.id}/hide`, { hidden: !p.datingHidden }),
      p.datingHidden ? 'Profile visible again' : 'Profile hidden from discovery');
  const toggleBan = (p: Profile) => {
    if (!p.isBanned && !window.confirm(`Ban ${p.name}? They will be locked out of the whole app.`)) return;
    act(p.id, () => post(`/api/admin/users/${p.id}/toggle-ban`, {}), p.isBanned ? 'User unbanned' : 'User banned');
  };
  const removePhoto = (p: Profile, i: number) => {
    const last = p.photos.length === 1;
    if (!window.confirm(last ? 'This is the only photo. Removing it takes the profile out of discovery until they add another. Continue?' : 'Remove this photo?')) return;
    act(p.id, () => apiFetch(`/api/admin/dating/profiles/${p.id}/photos/${i}`, { method: 'DELETE' }), 'Photo removed');
  };

  const cards: { label: string; value: number | undefined; icon: any; tone: string }[] = [
    { label: 'Dating profiles', value: stats?.profiles, icon: Users, tone: 'text-sky-400' },
    { label: 'New (24h)', value: stats?.newProfiles24h, icon: Heart, tone: 'text-rose-400' },
    { label: 'Verified', value: stats?.verified, icon: BadgeCheck, tone: 'text-emerald-400' },
    { label: 'Matches', value: stats?.matches, icon: MessageCircle, tone: 'text-pink-400' },
    { label: 'Swipes (24h)', value: stats?.swipes24h, icon: Zap, tone: 'text-violet-400' },
    { label: 'VIP', value: stats?.vip, icon: Crown, tone: 'text-amber-400' },
    { label: 'Boosted now', value: stats?.boosted, icon: Zap, tone: 'text-fuchsia-400' },
    { label: 'Selfies to review', value: stats?.pendingVerifications, icon: Camera, tone: 'text-amber-400' },
    { label: 'Pending reports', value: stats?.pendingReports, icon: Flag, tone: 'text-red-400' },
  ];

  return (
    <div className="space-y-6 animate-fadeIn">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-white flex items-center space-x-3">
            <Heart className="w-8 h-8 text-rose-500" />
            <span>Dating moderation</span>
          </h1>
          <p className="text-xs text-gray-400 mt-1">Review profiles and photos, verify real people, hide or ban bad actors. Reports from users also appear in the Reports tab.</p>
        </div>
        <button onClick={() => { loadStats(); loadProfiles(); }} className="flex items-center space-x-2 px-4 py-2 rounded-2xl bg-gray-800 hover:bg-gray-700 text-xs font-bold text-gray-200">
          <RefreshCw className="w-4 h-4" /><span>Refresh</span>
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {cards.map(c => {
          const Icon = c.icon;
          return (
            <div key={c.label} className="bg-[#181a20] border border-gray-800 rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-wider font-bold text-gray-500">{c.label}</span>
                <Icon className={`w-4 h-4 ${c.tone}`} />
              </div>
              <div className="text-2xl font-black text-white mt-2">{c.value ?? '–'}</div>
            </div>
          );
        })}
      </div>

      <div className="flex gap-2 border-b border-gray-800 pb-3">
        <button onClick={() => setView('selfies')} className={`px-5 py-2.5 rounded-2xl text-xs font-bold ${view === 'selfies' ? 'bg-amber-500 text-black' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
          Selfie review{stats?.pendingVerifications ? ` (${stats.pendingVerifications})` : ''}
        </button>
        <button onClick={() => setView('profiles')} className={`px-5 py-2.5 rounded-2xl text-xs font-bold ${view === 'profiles' ? 'bg-rose-500 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>Profiles</button>
      </div>

      {view === 'selfies' && <VerificationQueue onChanged={() => { loadStats(); loadProfiles(); }} />}

      {view === 'profiles' && (<>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-2">
          {FILTERS.map(f => (
            <button key={f.id} onClick={() => { setFilter(f.id); setPage(1); }}
              className={`px-4 py-2 rounded-2xl text-xs font-bold transition-all ${filter === f.id ? 'bg-rose-500 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative ml-auto">
          <Search className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} placeholder="Search name, username or ID"
            className="bg-[#181a20] border border-gray-800 rounded-2xl pl-9 pr-4 py-2 text-xs text-white w-64 focus:outline-none focus:border-rose-500/50" />
        </div>
      </div>

      {loading ? (
        <div className="text-center text-gray-500 text-sm py-16">Loading…</div>
      ) : profiles.length === 0 ? (
        <div className="bg-[#181a20] border border-gray-800 rounded-3xl p-12 text-center">
          <BadgeCheck className="w-14 h-14 text-emerald-400 mx-auto mb-3 opacity-60" />
          <h2 className="text-lg font-bold text-white">Nothing in this view</h2>
          <p className="text-sm text-gray-400">No profiles match this filter.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {profiles.map(p => (
            <div key={p.id} className={`bg-[#181a20] border rounded-3xl p-5 ${p.reportCount ? 'border-red-500/40' : 'border-gray-800'} ${busyId === p.id ? 'opacity-60 pointer-events-none' : ''}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-base font-black text-white truncate">{p.name}{p.age ? `, ${p.age}` : ''}</span>
                    {p.isPhotoVerified && <BadgeCheck className="w-4 h-4 text-sky-400" aria-label="Verified" />}
                    {p.isVip && <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold">VIP</span>}
                    {p.datingHidden && <span className="text-[10px] px-2 py-0.5 rounded-full bg-gray-700 text-gray-300 font-bold">HIDDEN</span>}
                    {p.isBanned && <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-500/20 text-red-300 font-bold">BANNED</span>}
                    {p.reportCount > 0 && <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-500/20 text-red-300 font-bold">{p.reportCount} report{p.reportCount > 1 ? 's' : ''}</span>}
                  </div>
                  <div className="text-[11px] text-gray-500 mt-0.5">@{p.username} · {p.gender || '—'} · {p.lookingFor || '—'} · joined {new Date(p.createdAt).toLocaleDateString()}</div>
                </div>
              </div>

              {p.bio && <p className="text-xs text-gray-300 bg-gray-900/80 border border-gray-800 rounded-2xl p-3 mt-3">{p.bio}</p>}
              {p.interests.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-3">
                  {p.interests.map(i => <span key={i} className="text-[10px] px-2 py-0.5 rounded-full bg-gray-800 text-gray-300">{i}</span>)}
                </div>
              )}

              <div className="flex gap-2 mt-3 overflow-x-auto pb-1">
                {p.photos.map((ph, i) => (
                  <div key={i} className="relative flex-shrink-0 group">
                    <img src={photoSrc(ph)} alt="" className="w-24 h-32 object-cover rounded-xl border border-gray-800 bg-gray-900"
                      onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = BROKEN_PHOTO; }} />
                    <button onClick={() => removePhoto(p, i)} title="Remove photo"
                      className="absolute top-1 right-1 p-1 rounded-full bg-black/70 text-red-300 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-2 mt-4">
                <button onClick={() => toggleVerify(p)} className={`flex items-center space-x-1.5 px-3 py-2 rounded-xl text-xs font-bold ${p.isPhotoVerified ? 'bg-gray-800 text-gray-300' : 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'}`}>
                  <BadgeCheck className="w-4 h-4" /><span>{p.isPhotoVerified ? 'Unverify' : 'Verify'}</span>
                </button>
                <button onClick={() => toggleHide(p)} className="flex items-center space-x-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-gray-800 text-gray-200 hover:bg-gray-700">
                  {p.datingHidden ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}<span>{p.datingHidden ? 'Unhide' : 'Hide'}</span>
                </button>
                <button onClick={() => toggleBan(p)} className={`flex items-center space-x-1.5 px-3 py-2 rounded-xl text-xs font-bold ${p.isBanned ? 'bg-gray-800 text-gray-200' : 'bg-red-500/20 text-red-300 hover:bg-red-500/30'}`}>
                  <Ban className="w-4 h-4" /><span>{p.isBanned ? 'Unban' : 'Ban'}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-xs text-gray-400">
          <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-4 py-2 rounded-xl bg-gray-800 disabled:opacity-40">Prev</button>
          <span>Page {page} of {pages} · {total} profiles</span>
          <button disabled={page >= pages} onClick={() => setPage(page + 1)} className="px-4 py-2 rounded-xl bg-gray-800 disabled:opacity-40">Next</button>
        </div>
      )}
      </>)}
    </div>
  );
};
