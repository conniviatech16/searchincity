import React, { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, XCircle, Camera, RefreshCw, Clock } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiFetch, authStorage } from '../../lib/auth';

type Item = {
  id: string; status: string; pose: string; submittedAt?: string; reviewedAt?: string; reason?: string; hasSelfie: boolean;
  user: { id: string; name: string; username: string; age?: number; gender?: string; bio?: string; photos: string[] };
};

const REJECT_REASONS = [
  'Face not clearly visible',
  'Did not match the requested pose',
  'Selfie does not match the profile photos',
  'Photo looks like a screenshot or a photo of a screen',
  'Poor lighting or blurry',
];

// Selfies are served only to an authenticated admin, so <img src> can't be used; fetch with the
// bearer token and show a short-lived object URL.
function SelfieImage({ id }: { id: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let url: string | null = null;
    let live = true;
    (async () => {
      try {
        const r = await fetch(`/api/admin/dating/verifications/${id}/selfie`, { headers: { Authorization: `Bearer ${authStorage.getToken()}` } });
        if (!r.ok) throw new Error('unavailable');
        url = URL.createObjectURL(await r.blob());
        if (live) setSrc(url);
      } catch { if (live) setErr(true); }
    })();
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [id]);
  if (err) return <div className="w-full h-72 rounded-2xl bg-gray-900 border border-gray-800 flex items-center justify-center text-xs text-gray-500">Selfie not available</div>;
  if (!src) return <div className="w-full h-72 rounded-2xl bg-gray-900 border border-gray-800 animate-pulse" />;
  return <img src={src} alt="Live selfie" className="w-full max-h-96 object-contain rounded-2xl border border-gray-800 bg-black" />;
}

export const VerificationQueue = ({ onChanged }: { onChanged?: () => void }) => {
  const [status, setStatus] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [items, setItems] = useState<Item[]>([]);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await apiFetch(`/api/admin/dating/verifications?status=${status}&page=${page}&limit=5`);
      setItems(d.items); setPages(d.pages); setTotal(d.total);
    } catch (e: any) { toast.error(e.message); } finally { setLoading(false); }
  }, [status, page]);
  useEffect(() => { load(); }, [load]);

  const decide = async (id: string, approve: boolean) => {
    if (!approve && !reason.trim()) return toast.error('Choose or write a reason for the user');
    setBusy(id);
    try {
      await apiFetch(`/api/admin/dating/verifications/${id}/${approve ? 'approve' : 'reject'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(approve ? {} : { reason: reason.trim() }),
      });
      toast.success(approve ? 'Verified. Selfie deleted.' : 'Rejected. Selfie deleted.');
      setRejecting(null); setReason('');
      await load(); onChanged?.();
    } catch (e: any) { toast.error(e.message || 'Action failed'); } finally { setBusy(null); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {(['pending', 'approved', 'rejected'] as const).map(s => (
          <button key={s} onClick={() => { setStatus(s); setPage(1); }}
            className={`px-4 py-2 rounded-2xl text-xs font-bold capitalize ${status === s ? 'bg-rose-500 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>{s}</button>
        ))}
        <button onClick={load} className="ml-auto flex items-center space-x-2 px-3 py-2 rounded-2xl bg-gray-800 text-xs font-bold text-gray-200"><RefreshCw className="w-4 h-4" /><span>Refresh</span></button>
      </div>
      <p className="text-[11px] text-gray-500">Compare the live selfie with the profile photos and check the person did the requested pose. Selfies are deleted the moment you decide; only the result is kept.</p>

      {loading ? <div className="text-center text-gray-500 text-sm py-16">Loading…</div> : items.length === 0 ? (
        <div className="bg-[#181a20] border border-gray-800 rounded-3xl p-12 text-center">
          <BadgeCheck className="w-14 h-14 text-emerald-400 mx-auto mb-3 opacity-60" />
          <h2 className="text-lg font-bold text-white">{status === 'pending' ? 'Queue is empty' : 'Nothing here yet'}</h2>
        </div>
      ) : items.map(it => (
        <div key={it.id} className={`bg-[#181a20] border border-gray-800 rounded-3xl p-5 ${busy === it.id ? 'opacity-60 pointer-events-none' : ''}`}>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <span className="text-base font-black text-white">{it.user.name}{it.user.age ? `, ${it.user.age}` : ''}</span>
              <span className="text-[11px] text-gray-500 ml-2">@{it.user.username} · {it.user.gender || '—'}</span>
            </div>
            {it.submittedAt && <span className="text-[11px] text-gray-500 flex items-center gap-1"><Clock className="w-3.5 h-3.5" />submitted {new Date(it.submittedAt).toLocaleString()}</span>}
          </div>

          <div className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/10 text-amber-300 text-xs font-bold">
            <Camera className="w-4 h-4" /> Asked to: {it.pose}
          </div>

          <div className="grid md:grid-cols-2 gap-4 mt-4">
            <div>
              <div className="text-[10px] uppercase tracking-wider font-bold text-gray-500 mb-2">Live selfie</div>
              {it.hasSelfie ? <SelfieImage id={it.id} /> : <div className="w-full h-40 rounded-2xl bg-gray-900 border border-gray-800 flex items-center justify-center text-xs text-gray-500">Selfie deleted after review</div>}
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider font-bold text-gray-500 mb-2">Profile photos</div>
              <div className="flex gap-2 flex-wrap">
                {it.user.photos.map((p, i) => <img key={i} src={p} alt="" className="w-24 h-32 object-cover rounded-xl border border-gray-800 bg-gray-900" onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }} />)}
                {it.user.photos.length === 0 && <span className="text-xs text-gray-500">No photos</span>}
              </div>
              {it.user.bio && <p className="text-xs text-gray-300 bg-gray-900/80 border border-gray-800 rounded-2xl p-3 mt-3">{it.user.bio}</p>}
            </div>
          </div>

          {it.status === 'pending' ? (
            rejecting === it.id ? (
              <div className="mt-4 space-y-2">
                <div className="flex flex-wrap gap-2">
                  {REJECT_REASONS.map(r => (
                    <button key={r} onClick={() => setReason(r)} className={`px-3 py-1.5 rounded-xl text-[11px] font-bold ${reason === r ? 'bg-rose-500 text-white' : 'bg-gray-800 text-gray-300'}`}>{r}</button>
                  ))}
                </div>
                <input value={reason} onChange={e => setReason(e.target.value)} maxLength={200} placeholder="Reason shown to the user"
                  className="w-full bg-[#0f1116] border border-gray-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-500/50" />
                <div className="flex gap-2">
                  <button onClick={() => decide(it.id, false)} className="px-4 py-2 rounded-xl text-xs font-bold bg-red-500 text-white">Confirm reject</button>
                  <button onClick={() => { setRejecting(null); setReason(''); }} className="px-4 py-2 rounded-xl text-xs font-bold bg-gray-800 text-gray-300">Cancel</button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2 mt-4">
                <button onClick={() => decide(it.id, true)} className="flex items-center space-x-1.5 px-4 py-2.5 rounded-xl text-xs font-bold bg-emerald-500 text-black"><BadgeCheck className="w-4 h-4" /><span>Approve</span></button>
                <button onClick={() => { setRejecting(it.id); setReason(''); }} className="flex items-center space-x-1.5 px-4 py-2.5 rounded-xl text-xs font-bold bg-red-500/20 text-red-300 hover:bg-red-500/30"><XCircle className="w-4 h-4" /><span>Reject</span></button>
              </div>
            )
          ) : (
            <div className="mt-4 text-xs text-gray-400">{it.status === 'approved' ? 'Approved' : `Rejected: ${it.reason || ''}`}{it.reviewedAt ? ` · ${new Date(it.reviewedAt).toLocaleString()}` : ''}</div>
          )}
        </div>
      ))}

      {pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-xs text-gray-400">
          <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-4 py-2 rounded-xl bg-gray-800 disabled:opacity-40">Prev</button>
          <span>Page {page} of {pages} · {total} total</span>
          <button disabled={page >= pages} onClick={() => setPage(page + 1)} className="px-4 py-2 rounded-xl bg-gray-800 disabled:opacity-40">Next</button>
        </div>
      )}
    </div>
  );
};
