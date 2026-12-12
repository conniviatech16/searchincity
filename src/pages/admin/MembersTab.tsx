import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Page, Table, Pager, Btn, Badge, ExportBtn, ReloadBtn, inputClass, useLoad, useDebounced, act, sendJson, when } from './ui';
import { MemberDetail } from './MemberDetail';

const FILTERS = [
  ['all', 'All'], ['online', 'Online now'], ['today', 'New today'], ['vip', 'VIP'],
  ['verified', 'Verified'], ['banned', 'Banned'], ['guests', 'Guests'],
];

export const MembersTab = () => {
  const id = useLocation().pathname.split('/')[3];
  return id ? <MemberDetail id={decodeURIComponent(id)} /> : <MemberList />;
};

const MemberList = () => {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('newest');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<string[]>([]);
  const q = useDebounced(query);
  const qs = new URLSearchParams({ filter, sort, page: String(page), q });
  const { data, error, loading, reload } = useLoad(`/api/admin/members?${qs}`);
  useEffect(() => setPage(1), [filter, sort, q]);
  useEffect(() => setChosen([]), [filter, sort, q, page]);

  const bulk = async (action: 'ban' | 'unban' | 'delete') => {
    const n = chosen.length;
    if (action !== 'unban' && !window.confirm(action === 'delete'
      ? `Permanently delete ${n} member(s) and their chats, matches and swipes? This cannot be undone.`
      : `Ban ${n} member(s)? They are signed out at once.`)) return;
    if (await act(() => sendJson('/api/admin/members/bulk', 'POST', { ids: chosen, action }), 'Done')) { setChosen([]); reload(); }
  };
  const toggle = (id: string) => setChosen(c => (c.includes(id) ? c.filter(x => x !== id) : [...c, id]));
  const members: any[] | undefined = data?.members;

  return (
    <Page title="Members" hint="Search any member and open them to see and change everything."
      actions={<><ReloadBtn onClick={reload} /><ExportBtn set="users" /></>}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[16rem]">
          <Search className="w-4 h-4 absolute left-3 top-3 text-gray-500" />
          <input className={`${inputClass} pl-9`} value={query} onChange={e => setQuery(e.target.value)} aria-label="Search members" placeholder="Name, username, email, phone or ID" />
        </div>
        <select className={`${inputClass} !w-auto`} value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort by">
          <option value="newest">Newest first</option>
          <option value="active">Recently active</option>
          <option value="gems">Most gems</option>
          <option value="earned">Most earned gems</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        {FILTERS.map(([key, label]) => (
          <Btn key={key} tone={filter === key ? 'primary' : 'plain'} onClick={() => setFilter(key)}>{label}</Btn>
        ))}
      </div>
      {chosen.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 bg-[#1f232b] rounded-xl p-3 text-xs text-gray-300">
          <span className="font-bold mr-2">{chosen.length} selected</span>
          <Btn onClick={() => bulk('ban')}>Ban</Btn>
          <Btn onClick={() => bulk('unban')}>Unban</Btn>
          <Btn tone="danger" onClick={() => bulk('delete')}>Delete</Btn>
        </div>
      )}
      <Table rows={members} loading={loading} error={error} empty="No members match." onRow={(u: any) => navigate(`/admin/users/${encodeURIComponent(u.id)}`)} columns={[
        { label: '', render: (u: any) => <input type="checkbox" aria-label={`Select ${u.name}`} checked={chosen.includes(u.id)} onClick={e => e.stopPropagation()} onChange={() => toggle(u.id)} /> },
        { label: 'Member', render: (u: any) => (
          <div className="flex items-center gap-3">
            <img src={u.photos?.[0] || u.avatar} alt="" className="w-9 h-9 rounded-full object-cover bg-gray-800" />
            <div><div className="font-bold text-white">{u.name || u.username}</div><div className="text-gray-500">@{u.username}</div></div>
          </div>) },
        { label: 'Email', render: (u: any) => u.email || '—' },
        { label: 'About', render: (u: any) => [u.gender, u.age, u.country].filter(Boolean).join(', ') || '—' },
        { label: 'Gems', right: true, render: (u: any) => (u.gems || 0).toLocaleString() },
        { label: 'Earned', right: true, render: (u: any) => (u.earnedGems || 0).toLocaleString() },
        { label: 'Status', render: (u: any) => (
          <div className="flex flex-wrap gap-1">
            {u.isBanned ? <Badge tone="red">Banned</Badge> : u.isConnected ? <Badge tone="green">Online</Badge> : <Badge>Offline</Badge>}
            {u.vipExpiry && new Date(u.vipExpiry) > new Date() && <Badge tone="amber">VIP</Badge>}
            {u.isPhotoVerified && <Badge tone="green">Verified</Badge>}
          </div>) },
        { label: 'Joined', render: (u: any) => when(u.createdAt) },
      ]} />
      {data && <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />}
    </Page>
  );
};
