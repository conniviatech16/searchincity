import React, { useState } from 'react';
import { Page, Card, Table, Btn, Badge, Field, Pager, ExportBtn, ReloadBtn, inputClass, useLoad, act, sendJson, when } from './ui';

export const AdminsTab = () => {
  const admins = useLoad('/api/admin/admins');
  const [page, setPage] = useState(1);
  const log = useLoad(`/api/admin/data/audit?page=${page}&limit=25`);
  const [form, setForm] = useState({ username: '', name: '', password: '' });
  const reload = () => { admins.reload(); log.reload(); };
  const run = async (fn: () => Promise<any>, ok: string) => { const done = await act(fn, ok); if (done) reload(); return done; };

  const newPassword = (a: any) => {
    const password = window.prompt(`New password for ${a.username} (at least 10 characters). They are signed out.`);
    if (password) run(() => sendJson(`/api/admin/admins/${a.id}`, 'PATCH', { password }), 'Password changed');
  };

  return (
    <Page title="Admins and activity" hint="Who can open this panel, and every change made in it." actions={<><ReloadBtn onClick={reload} /><ExportBtn set="audit" /></>}>
      <Table rows={admins.data ? [...admins.data.owners.map((a: any) => ({ ...a, owner: true })), ...admins.data.admins] : undefined} loading={admins.loading} error={admins.error} columns={[
        { label: 'Username', render: (a: any) => <span className="font-bold text-white">{a.username} {a.isYou && <Badge tone="green">You</Badge>}</span> },
        { label: 'Name', render: (a: any) => a.name || '—' },
        { label: 'Status', render: (a: any) => (a.owner ? <Badge tone="amber">Owner</Badge> : a.disabled ? <Badge tone="red">Switched off</Badge> : <Badge tone="green">Active</Badge>) },
        { label: 'Last log in', render: (a: any) => (a.owner ? '—' : when(a.lastLoginAt)) },
        { label: '', right: true, render: (a: any) => a.owner ? <span className="text-gray-500">Changes own password under profile</span> : (
          <div className="flex flex-wrap justify-end gap-2">
            <Btn onClick={() => newPassword(a)}>New password</Btn>
            {!a.isYou && <Btn onClick={() => run(() => sendJson(`/api/admin/admins/${a.id}`, 'PATCH', { disabled: !a.disabled }), 'Updated')}>{a.disabled ? 'Switch on' : 'Switch off'}</Btn>}
            {!a.isYou && <Btn tone="danger" onClick={() => window.confirm(`Delete admin ${a.username}?`) && run(() => sendJson(`/api/admin/admins/${a.id}`, 'DELETE'), 'Admin deleted')}>Delete</Btn>}
          </div>) },
      ]} />
      <Card title="Add an admin">
        <form className="grid md:grid-cols-4 gap-3 items-end" onSubmit={async e => { e.preventDefault(); if (await run(() => sendJson('/api/admin/admins', 'POST', form), 'Admin added')) setForm({ username: '', name: '', password: '' }); }}>
          <Field label="Username"><input className={inputClass} required value={form.username} onChange={e => setForm({ ...form, username: e.target.value })} autoComplete="off" /></Field>
          <Field label="Name"><input className={inputClass} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Password (10 or more)"><input className={inputClass} type="password" required minLength={10} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} autoComplete="new-password" /></Field>
          <Btn tone="primary" type="submit">Add admin</Btn>
        </form>
        <p className="text-xs text-gray-500 mt-3">Every admin has full access.</p>
      </Card>
      <h2 className="text-sm font-black text-white">Activity</h2>
      <Table rows={log.data?.rows} loading={log.loading} error={log.error} empty="No changes recorded yet." columns={[
        { label: 'When', render: (r: any) => <span className="whitespace-nowrap">{when(r.createdAt)}</span> },
        { label: 'Admin', render: (r: any) => r.adminName },
        { label: 'Action', render: (r: any) => <code className="text-[11px]">{r.action}</code> },
        { label: 'Details', render: (r: any) => <span className="block max-w-md truncate" title={JSON.stringify(r.details)}>{r.details && Object.keys(r.details).length ? JSON.stringify(r.details) : '—'}</span> },
        { label: 'Result', render: (r: any) => <Badge tone={r.status < 400 ? 'green' : 'red'}>{r.status < 400 ? 'Done' : `Refused (${r.status})`}</Badge> },
      ]} />
      {log.data && <Pager page={log.data.page} pages={log.data.pages} total={log.data.total} onPage={setPage} />}
    </Page>
  );
};
