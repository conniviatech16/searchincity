import React, { useState } from 'react';
import { Page, Card, Btn, Field, RecordTable, inputClass, useLoad, useDebounced, act, sendJson } from './ui';

const AUDIENCES = [
  ['all', 'All members'], ['vip', 'VIP members'], ['free', 'Free members'], ['male', 'Men'], ['female', 'Women'],
  ['inactive', 'Not seen for 7 days'], ['one', 'One member'],
];

export const BroadcastTab = () => {
  const [audience, setAudience] = useState('all');
  const [userId, setUserId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const uid = useDebounced(userId.trim());
  const count = useLoad(`/api/admin/broadcast/count?${new URLSearchParams({ audience, userId: uid })}`);
  const sent = useLoad('/api/admin/data/notifications?q=admin_message&limit=20');
  const n = count.data?.recipients ?? 0;

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.confirm(`Send "${title}" to ${n} member(s)? A sent message cannot be recalled.`)) return;
    setBusy(true);
    if (await act(() => sendJson('/api/admin/broadcast', 'POST', { audience, userId: userId.trim(), title, body }), 'Message sent')) {
      setTitle(''); setBody(''); sent.reload();
    }
    setBusy(false);
  };

  return (
    <Page title="Send a message" hint="Goes to the member's notifications. A phone push is also sent when a Firebase service account is saved in Settings.">
      <Card>
        <form onSubmit={send} className="space-y-4 max-w-xl">
          <Field label="Who receives it">
            <select className={inputClass} value={audience} onChange={e => setAudience(e.target.value)}>
              {AUDIENCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          {audience === 'one' && <Field label="Member ID"><input className={inputClass} value={userId} onChange={e => setUserId(e.target.value)} required /></Field>}
          <Field label="Title"><input className={inputClass} maxLength={100} value={title} onChange={e => setTitle(e.target.value)} required /></Field>
          <Field label="Message"><textarea className={inputClass} rows={4} maxLength={500} value={body} onChange={e => setBody(e.target.value)} required /></Field>
          <Btn tone="primary" type="submit" disabled={busy || !n || !title.trim() || !body.trim()}>
            {count.error ? count.error : count.loading ? 'Counting…' : `Send to ${n} member(s)`}
          </Btn>
        </form>
      </Card>
      <h2 className="text-sm font-black text-white">Recently delivered</h2>
      <RecordTable rows={sent.data?.rows} names={sent.data?.names} loading={sent.loading} error={sent.error} />
    </Page>
  );
};
