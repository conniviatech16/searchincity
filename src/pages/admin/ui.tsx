// Small shared pieces for the admin screens.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, RefreshCw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiFetch, authStorage } from '../../lib/auth';

export const sendJson = (url: string, method: string, body?: unknown) =>
  apiFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

/** Loads a URL, reloads when it changes (or every `everyMs`), and ignores answers that arrive late. */
export function useLoad<T = any>(url: string, everyMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);
  const load = useCallback(async (quiet = false) => {
    const n = ++latest.current;
    if (!quiet) setLoading(true);
    try {
      const d = await apiFetch(url);
      if (n === latest.current) { setData(d); setError(''); }
    } catch (e: any) {
      if (n === latest.current) setError(e.message);
    } finally {
      if (n === latest.current) setLoading(false);
    }
  }, [url]);
  useEffect(() => { setData(null); load(); }, [load]);
  useEffect(() => {
    if (!everyMs) return;
    const t = setInterval(() => load(true), everyMs);
    return () => clearInterval(t);
  }, [load, everyMs]);
  return { data, error, loading, reload: () => load(true) };
}

export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Runs an action, shows the result, and reports whether it worked. */
export async function act(fn: () => Promise<any>, ok: string) {
  try { await fn(); toast.success(ok); return true; } catch (e: any) { toast.error(e.message); return false; }
}

export async function downloadCsv(key: string, params: Record<string, string> = {}) {
  try {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
    const res = await fetch(`/api/admin/export/${key}?${qs}`, { headers: { Authorization: `Bearer ${authStorage.getToken()}` } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Export failed');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = `${key}.csv`; a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${res.headers.get('X-Row-Count')} rows`);
  } catch (e: any) { toast.error(e.message); }
}

export const when = (v: any) => (v ? new Date(v).toLocaleString() : '—');

export const Page = ({ title, hint, actions, children }: { title: string; hint?: string; actions?: React.ReactNode; children: React.ReactNode }) => (
  <div className="space-y-6">
    <div className="flex flex-wrap justify-between items-center gap-4">
      <div>
        <h1 className="text-2xl font-black text-white">{title}</h1>
        {hint && <p className="text-xs text-gray-400 mt-1">{hint}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
    {children}
  </div>
);

export const Card = ({ title, children, className = '' }: { key?: React.Key; title?: string; children: React.ReactNode; className?: string }) => (
  <section className={`bg-[#181a20] border border-gray-800 rounded-2xl p-5 ${className}`}>
    {title && <h2 className="text-sm font-black text-white mb-4">{title}</h2>}
    {children}
  </section>
);

const TONES = {
  plain: 'bg-gray-800 hover:bg-gray-700 text-white border border-gray-700',
  primary: 'bg-[#00E676] hover:bg-[#00C853] text-black',
  danger: 'bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/30',
};
export const Btn = ({ tone = 'plain', className = '', ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof TONES }) => (
  <button type="button" {...p} className={`inline-flex items-center justify-center gap-2 text-xs font-bold px-3.5 py-2.5 rounded-xl transition disabled:opacity-40 disabled:cursor-not-allowed ${TONES[tone]} ${className}`} />
);

export const inputClass = 'bg-gray-900 border border-gray-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#00E676] w-full';
export const Field = ({ label, children }: { key?: React.Key; label: string; children: React.ReactNode }) => (
  <label className="block">
    <span className="block text-xs font-bold text-gray-400 mb-1.5">{label}</span>
    {children}
  </label>
);

export const Badge = ({ tone = 'grey', children }: { tone?: 'grey' | 'green' | 'red' | 'amber'; children: React.ReactNode }) => {
  const c = { grey: 'bg-gray-800 text-gray-300', green: 'bg-emerald-500/15 text-emerald-300', red: 'bg-red-500/15 text-red-300', amber: 'bg-amber-500/15 text-amber-300' }[tone];
  return <span className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap ${c}`}>{children}</span>;
};

export type Column<T> = { label: string; render: (row: T) => React.ReactNode; right?: boolean };
export function Table<T>({ rows, columns, loading, error, empty = 'Nothing here yet.', onRow }: {
  rows?: T[]; columns: Column<T>[]; loading?: boolean; error?: string; empty?: string; onRow?: (row: T) => void;
}) {
  const message = error || (loading && !rows ? 'Loading…' : !rows?.length ? empty : '');
  return (
    <div className="bg-[#181a20] border border-gray-800 rounded-2xl overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="bg-[#1f232b] text-gray-400 font-bold">
          <tr>{columns.map((c, i) => <th key={i} className={`p-3 whitespace-nowrap ${c.right ? 'text-right' : ''}`}>{c.label}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-gray-800 text-gray-300">
          {message ? (
            <tr><td colSpan={columns.length} className={`p-6 text-center ${error ? 'text-red-300' : 'text-gray-500'}`}>{message}</td></tr>
          ) : rows!.map((row, i) => (
            <tr key={(row as any)._id || (row as any).id || i} onClick={onRow ? () => onRow(row) : undefined}
              className={`hover:bg-gray-800/40 ${onRow ? 'cursor-pointer' : ''}`}>
              {columns.map((c, j) => <td key={j} className={`p-3 align-top ${c.right ? 'text-right' : ''}`}>{c.render(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const Pager = ({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (p: number) => void }) => (
  <div className="flex items-center justify-between text-xs text-gray-400">
    <span>{total.toLocaleString()} in total</span>
    <div className="flex items-center gap-2">
      <Btn aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft className="w-4 h-4" /></Btn>
      <span>Page {page} of {pages}</span>
      <Btn aria-label="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)}><ChevronRight className="w-4 h-4" /></Btn>
    </div>
  </div>
);

export const ExportBtn = ({ set, params }: { set: string; params?: Record<string, string> }) => (
  <Btn onClick={() => downloadCsv(set, params)}><Download className="w-4 h-4" />Export CSV</Btn>
);
export const ReloadBtn = ({ onClick }: { onClick: () => void }) => (
  <Btn onClick={onClick}><RefreshCw className="w-4 h-4" />Refresh</Btn>
);

export const Modal = ({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) => {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 bg-black/70 z-[80] flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-label={title} className="bg-[#181a20] border border-gray-800 rounded-2xl p-5 w-full max-w-2xl max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-base font-black text-white">{title}</h3>
          <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-white p-1"><X className="w-5 h-5" /></button>
        </div>
        <div className="overflow-y-auto">{children}</div>
      </div>
    </div>
  );
};

const ID_KEYS = new Set(['userId', 'targetId', 'senderId', 'receiverId', 'partnerId', 'reporterId', 'reportedUserId', 'fromUserId', 'unmatchedBy', 'users', 'adminId']);
const HIDE = new Set(['_id', '__v']);

/** A table for records of any shape: columns come from the data, member ids show as names. */
export function RecordTable({ rows, names = {}, loading, error, onMember }: {
  key?: React.Key;
  rows?: any[]; names?: Record<string, string>; loading?: boolean; error?: string; onMember?: (id: string) => void;
}) {
  const [open, setOpen] = useState<any>(null);
  const keys = [...new Set((rows || []).flatMap(r => Object.keys(r)))].filter(k => !HIDE.has(k) && k !== 'passwordHash');
  const cell = (key: string, v: any): React.ReactNode => {
    if (v === null || v === undefined || v === '') return <span className="text-gray-600">—</span>;
    if (ID_KEYS.has(key)) {
      return (Array.isArray(v) ? v : [v]).map((id: string) => (
        <button key={id} title={id} disabled={!onMember} onClick={e => { e.stopPropagation(); onMember?.(id); }}
          className={`block max-w-[14rem] truncate text-left ${onMember ? 'text-[#00E676] hover:underline' : ''}`}>{names[id] || id}</button>
      ));
    }
    if (typeof v === 'boolean') return <Badge tone={v ? 'green' : 'grey'}>{v ? 'Yes' : 'No'}</Badge>;
    if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) return <span className="whitespace-nowrap">{when(v)}</span>;
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return <span className="block max-w-[16rem] truncate" title={s.slice(0, 300)}>{s}</span>;
  };
  return (
    <>
      <Table rows={rows} loading={loading} error={error} onRow={setOpen}
        columns={keys.length ? keys.map(k => ({ label: k, render: (r: any) => cell(k, r[k]) })) : [{ label: 'Records', render: () => null }]} />
      {open && (
        <Modal title="Full record" onClose={() => setOpen(null)}>
          <pre className="text-[11px] text-gray-300 whitespace-pre-wrap break-all">{JSON.stringify(open, null, 2)}</pre>
        </Modal>
      )}
    </>
  );
}
