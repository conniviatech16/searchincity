import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Page, Card, Table, Btn, Badge, ReloadBtn, useLoad, act, sendJson, when } from './ui';

export const LiveTab = () => {
  const navigate = useNavigate();
  const { data, error, loading, reload } = useLoad('/api/admin/live', 5000);
  const member = (id: string, name: string) => (
    <button className="text-[#00E676] hover:underline text-left" onClick={() => navigate(`/admin/users/${encodeURIComponent(id)}`)}>{name || id}</button>
  );
  const run = async (fn: () => Promise<any>, ok: string) => { await act(fn, ok); reload(); };

  return (
    <Page title="Live now" hint="Updates every 5 seconds." actions={<ReloadBtn onClick={reload} />}>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[['Open connections', data?.connections], ['Signed-in members', data?.signedIn.length], ['Calls in progress', data?.calls.length], ['Waiting for a partner', data?.queue.length]].map(([label, n]) => (
          <Card key={label as string}><div className="text-2xl font-black text-white">{n ?? '—'}</div><div className="text-xs text-gray-400 mt-1">{label}</div></Card>
        ))}
      </div>
      <h2 className="text-sm font-black text-white">Calls in progress</h2>
      <Table rows={data?.calls} loading={loading} error={error} empty="No calls right now." columns={[
        { label: 'Between', render: (c: any) => <div className="space-y-1">{c.users.map((u: any) => <div key={u.userId}>{member(u.userId, u.name)} {u.isDemo && <Badge>Demo video</Badge>}</div>)}</div> },
        { label: 'Started', render: (c: any) => when(c.startedAt) },
        { label: '', right: true, render: (c: any) => <Btn tone="danger" onClick={() => window.confirm('End this call for both people?') && run(() => sendJson('/api/admin/live/end-call', 'POST', { callId: c.id }), 'Call ended')}>End call</Btn> },
      ]} />
      <h2 className="text-sm font-black text-white">Waiting for a partner</h2>
      <Table rows={data?.queue} loading={loading} error={error} empty="Nobody is waiting." columns={[
        { label: 'Member', render: (q: any) => member(q.userId, q.name) },
        { label: 'Looking for', render: (q: any) => [q.genderPref, q.countryPref].filter(Boolean).join(', ') },
        { label: 'Since', render: (q: any) => when(q.since) },
      ]} />
      <h2 className="text-sm font-black text-white">Signed-in members</h2>
      <Table rows={data?.signedIn} loading={loading} error={error} empty="Nobody is connected." columns={[
        { label: 'Member', render: (u: any) => member(u.id, u.name || u.username) },
        { label: 'Country', render: (u: any) => u.country || '—' },
        { label: '', right: true, render: (u: any) => <Btn tone="danger" onClick={() => window.confirm(`Sign ${u.name || u.username} out on all devices?`) && run(() => sendJson('/api/admin/live/disconnect', 'POST', { userId: u.id }), 'Signed out')}>Sign out</Btn> },
      ]} />
    </Page>
  );
};
