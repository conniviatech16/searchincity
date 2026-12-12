import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Page, Card, Btn, Badge, Field, RecordTable, ReloadBtn, inputClass, useLoad, act, sendJson, when } from './ui';

const SECTIONS: [string, string][] = [
  ['purchases', 'Purchases'], ['checkouts', 'Checkout attempts'], ['withdrawals', 'Withdrawals'],
  ['matches', 'Matches'], ['swipes', 'Swipes'], ['messages', 'Messages'], ['gifts', 'Gifts'], ['calls', 'Calls & views'],
  ['reportsAgainst', 'Reports against'], ['reportsMade', 'Reports made'], ['verifications', 'Selfie checks'],
  ['notifications', 'Notifications'], ['adminActions', 'Admin activity'],
];
const PROFILE = ['name', 'username', 'email', 'phone', 'age', 'gender', 'country', 'address', 'bio', 'adminNote'];
const LABELS: Record<string, string> = { name: 'Name', username: 'Username', email: 'Email', phone: 'Phone', age: 'Age', gender: 'Gender', country: 'Country', address: 'Address', bio: 'Bio', adminNote: 'Private admin note' };

export const MemberDetail = ({ id }: { id: string }) => {
  const navigate = useNavigate();
  const url = `/api/admin/members/${encodeURIComponent(id)}`;
  const { data, error, loading, reload } = useLoad(url);
  const [form, setForm] = useState<Record<string, string>>({});
  const [section, setSection] = useState('purchases');
  const [gems, setGems] = useState('');
  const [vipDays, setVipDays] = useState('30');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const u = data?.user;

  useEffect(() => { setForm({}); setGems(''); setPassword(''); setSection('purchases'); }, [id]);

  const back = <Btn onClick={() => navigate('/admin/users')}><ArrowLeft className="w-4 h-4" />All members</Btn>;
  if (!u) return <Page title="Member" actions={back}><Card><p className={`text-sm ${error ? 'text-red-300' : 'text-gray-400'}`}>{error || (loading ? 'Loading…' : 'Not found')}</p></Card></Page>;

  const run = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    const done = await act(fn, ok);
    if (done) await reload();
    setBusy(false);
    return done;
  };
  const patch = (body: object, ok: string) => run(() => sendJson(url, 'PATCH', body), ok);
  const value = (f: string) => form[f] ?? String(u[f] ?? '');
  const isVip = u.vipExpiry && new Date(u.vipExpiry) > new Date();
  const photos: string[] = u.photos?.length ? u.photos : u.avatar ? [u.avatar] : [];
  const open = (other: string) => navigate(`/admin/users/${encodeURIComponent(other)}`);

  const remove = async () => {
    if (!window.confirm(`Permanently delete ${u.name || u.username}, with their chats, matches and swipes? Payment records are kept. This cannot be undone.`)) return;
    if (await act(() => sendJson(`/api/admin/users/${encodeURIComponent(id)}`, 'DELETE'), 'Member deleted')) navigate('/admin/users');
  };

  return (
    <Page title={u.name || u.username} hint={`@${u.username} · ID ${u.id} · joined ${when(u.createdAt)} · last active ${when(u.lastActive)}`}
      actions={<>{back}<ReloadBtn onClick={reload} /></>}>
      <div className="flex flex-wrap gap-2">
        {u.isBanned && <Badge tone="red">Banned{u.banReason ? `: ${u.banReason}` : ''}</Badge>}
        {u.isConnected && <Badge tone="green">Online now</Badge>}
        {isVip && <Badge tone="amber">VIP until {when(u.vipExpiry)}</Badge>}
        {u.isPhotoVerified && <Badge tone="green">Photo verified</Badge>}
        {u.datingHidden && <Badge>Hidden from Dating</Badge>}
        <Badge>{(u.gems || 0).toLocaleString()} gems</Badge>
        <Badge>{(u.earnedGems || 0).toLocaleString()} earned gems</Badge>
        <Badge>${data.totalSpent.toFixed(2)} spent</Badge>
      </div>

      {photos.length > 0 && (
        <div className="flex gap-3 overflow-x-auto">
          {photos.map(p => <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="Member photo" className="w-24 h-32 object-cover rounded-xl bg-gray-800" /></a>)}
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        <Card title="Profile">
          <form onSubmit={async e => { e.preventDefault(); if (await patch(form, 'Profile saved')) setForm({}); }} className="space-y-3">
            <div className="grid sm:grid-cols-2 gap-3">
              {PROFILE.map(f => (
                <div key={f} className={f === 'bio' || f === 'adminNote' ? 'sm:col-span-2' : ''}>
                  <Field label={LABELS[f]}>
                    {f === 'bio' || f === 'adminNote'
                      ? <textarea className={inputClass} rows={2} value={value(f)} onChange={e => setForm({ ...form, [f]: e.target.value })} />
                      : <input className={inputClass} type={f === 'age' ? 'number' : 'text'} value={value(f)} onChange={e => setForm({ ...form, [f]: e.target.value })} />}
                  </Field>
                </div>
              ))}
            </div>
            <Btn tone="primary" type="submit" disabled={busy || !Object.keys(form).length}>Save profile</Btn>
          </form>
        </Card>

        <div className="space-y-4">
          <Card title="Gems and VIP">
            <div className="space-y-3">
              <div className="flex items-end gap-2">
                <Field label="Add gems (use a minus sign to remove)"><input className={inputClass} type="number" value={gems} onChange={e => setGems(e.target.value)} /></Field>
                <Btn disabled={busy || !Number(gems)} onClick={async () => { if (await run(() => sendJson(`/api/admin/users/${encodeURIComponent(id)}/gems`, 'POST', { amount: Number(gems) }), 'Balance updated')) setGems(''); }}>Apply</Btn>
              </div>
              <div className="flex items-end gap-2">
                <Field label="VIP days to add"><input className={inputClass} type="number" min={1} value={vipDays} onChange={e => setVipDays(e.target.value)} /></Field>
                <Btn disabled={busy || !(Number(vipDays) > 0)} onClick={() => patch({ vipDays: Number(vipDays) }, 'VIP added')}>Give VIP</Btn>
                {isVip && <Btn tone="danger" disabled={busy} onClick={() => patch({ vipDays: 0 }, 'VIP removed')}>Remove</Btn>}
              </div>
            </div>
          </Card>

          <Card title="Account controls">
            <div className="flex flex-wrap gap-2">
              <Btn tone={u.isBanned ? 'plain' : 'danger'} disabled={busy} onClick={() => {
                const reason = u.isBanned ? '' : window.prompt('Reason for the ban (the member is signed out at once):', '');
                if (reason === null) return;
                run(() => sendJson(`/api/admin/users/${encodeURIComponent(id)}/toggle-ban`, 'POST', { reason }), u.isBanned ? 'Ban lifted' : 'Member banned');
              }}>{u.isBanned ? 'Lift ban' : 'Ban member'}</Btn>
              <Btn disabled={busy} onClick={() => patch({ isPhotoVerified: !u.isPhotoVerified }, 'Verification updated')}>{u.isPhotoVerified ? 'Remove verified badge' : 'Mark photo verified'}</Btn>
              <Btn disabled={busy} onClick={() => patch({ datingHidden: !u.datingHidden }, 'Dating visibility updated')}>{u.datingHidden ? 'Show in Dating' : 'Hide from Dating'}</Btn>
              {u.boostUntil && new Date(u.boostUntil) > new Date() && <Btn disabled={busy} onClick={() => patch({ removeBoost: true }, 'Boost ended')}>End boost</Btn>}
              <Btn disabled={busy} onClick={() => patch({ signOut: true }, 'Signed out on all devices')}>Sign out everywhere</Btn>
              <Btn tone="danger" disabled={busy} onClick={remove}>Delete member</Btn>
            </div>
            <div className="flex items-end gap-2 mt-4">
              <Field label="Set a new password (8 characters or more)"><input className={inputClass} type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
              <Btn disabled={busy || password.length < 8} onClick={async () => { if (await patch({ newPassword: password }, 'Password changed')) setPassword(''); }}>Change</Btn>
            </div>
          </Card>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {SECTIONS.map(([key, label]) => (
          <Btn key={key} tone={section === key ? 'primary' : 'plain'} onClick={() => setSection(key)}>{label} ({data.sections[key].total})</Btn>
        ))}
      </div>
      <RecordTable rows={data.sections[section].rows} names={data.names} onMember={open} />
      {data.sections[section].total > 50 && <p className="text-xs text-gray-500">Showing the latest 50. Open “All data” to browse or export the rest.</p>}
    </Page>
  );
};
