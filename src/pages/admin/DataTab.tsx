import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Page, Pager, Btn, RecordTable, ExportBtn, ReloadBtn, inputClass, useLoad, useDebounced } from './ui';

/** Every record the app stores, searchable and downloadable. Passwords and keys are never shown. */
export const DataTab = () => {
  const navigate = useNavigate();
  const key = useLocation().pathname.split('/')[3] || 'users';
  const [query, setQuery] = useState('');
  const [userId, setUserId] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(query), uid = useDebounced(userId);
  const index = useLoad('/api/admin/data');
  const list = useLoad(`/api/admin/data/${key}?${new URLSearchParams({ q, userId: uid.trim(), page: String(page) })}`);
  useEffect(() => setPage(1), [key, q, uid]);

  return (
    <Page title="All data" hint="Click a row to see the whole record. Passwords and secret keys are hidden."
      actions={<><ReloadBtn onClick={() => { list.reload(); index.reload(); }} /><ExportBtn set={key} params={{ q, userId: uid.trim() }} /></>}>
      <div className="flex flex-wrap gap-2">
        {index.error && <p className="text-xs text-red-300">{index.error}</p>}
        {index.data?.collections.map((c: any) => (
          <Btn key={c.key} tone={c.key === key ? 'primary' : 'plain'} onClick={() => navigate(`/admin/data/${c.key}`)}>
            {c.label}<span className="opacity-60">{c.count.toLocaleString()}</span>
          </Btn>
        ))}
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        <input className={inputClass} value={query} onChange={e => setQuery(e.target.value)} aria-label="Search" placeholder="Search text" />
        <input className={inputClass} value={userId} onChange={e => setUserId(e.target.value)} aria-label="Member ID" placeholder="Only records of this member ID" />
      </div>
      <RecordTable key={key} rows={list.data?.rows} names={list.data?.names} loading={list.loading} error={list.error}
        onMember={id => navigate(`/admin/users/${encodeURIComponent(id)}`)} />
      {list.data && <Pager page={list.data.page} pages={list.data.pages} total={list.data.total} onPage={setPage} />}
    </Page>
  );
};
