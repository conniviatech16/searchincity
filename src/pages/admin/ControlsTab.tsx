import React, { useEffect, useState } from 'react';
import { Page, Card, Btn, Field, inputClass, useLoad, act, sendJson } from './ui';

const GROUPS: { title: string; items: [string, string, string?][] }[] = [
  { title: 'App switches', items: [
    ['maintenanceMode', 'Maintenance mode', 'Closes the app for everyone except admins and ends calls.'],
    ['maintenanceMessage', 'Maintenance message'],
    ['registrationEnabled', 'New sign-ups', 'Existing members can still log in.'],
    ['videoChatEnabled', 'Random video chat'],
    ['datingEnabled', 'Dating'],
    ['giftsEnabled', 'Gifts'],
    ['withdrawalsEnabled', 'Withdrawal requests'],
  ] },
  { title: 'Dating limits and prices', items: [
    ['dailyFreeLikes', 'Free likes per day (non-VIP)'],
    ['superLikeCostGems', 'Super-like price in gems'],
    ['vipFreeSuperLikesPerDay', 'Free super-likes per day for VIP'],
    ['boostCostGems', 'Boost price in gems'],
    ['boostMinutes', 'Boost length in minutes'],
  ] },
  { title: 'Money', items: [
    ['bonusGems', 'Welcome gems for a new member'],
    ['giftCommissionPercentage', 'Your commission on gifts (%)'],
    ['withdrawalRate', 'Earned gems needed per 1 USD'],
    ['minWithdrawalAmount', 'Smallest withdrawal (USD)'],
  ] },
];

export const ControlsTab = () => {
  const { data, error, reload } = useLoad('/api/admin/controls');
  const [draft, setDraft] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft({}), [data]);
  const changed = Object.keys(draft).filter(k => String(draft[k]) !== String(data?.controls[k]));

  const save = async () => {
    const body = Object.fromEntries(changed.map(k => [k, draft[k]]));
    if (body.maintenanceMode === true && !window.confirm('Turn maintenance mode on? Members cannot use the app until you turn it off.')) return;
    setBusy(true);
    if (await act(() => sendJson('/api/admin/controls', 'PUT', body), 'Saved. Changes apply immediately.')) await reload();
    setBusy(false);
  };

  return (
    <Page title="App controls" hint="Switch features on or off and set prices. Changes apply at once, without a restart."
      actions={<><Btn disabled={!changed.length} onClick={() => setDraft({})}>Undo</Btn><Btn tone="primary" disabled={busy || !changed.length} onClick={save}>Save changes{changed.length ? ` (${changed.length})` : ''}</Btn></>}>
      {error && <Card><p className="text-sm text-red-300">{error}</p></Card>}
      {data && GROUPS.map(g => (
        <Card key={g.title} title={g.title}>
          <div className="grid md:grid-cols-2 gap-4">
            {g.items.map(([key, label, hint]) => {
              const limit = data.limits[key];
              const value = draft[key] ?? data.controls[key];
              const set = (v: any) => setDraft({ ...draft, [key]: v });
              if (limit.type === 'boolean') return (
                <label key={key} className="flex items-center justify-between gap-4 bg-gray-900 rounded-xl p-3.5 cursor-pointer">
                  <span><span className="block text-sm font-bold text-white">{label}</span>{hint && <span className="block text-xs text-gray-500 mt-0.5">{hint}</span>}</span>
                  <span className="flex items-center gap-2 text-xs font-bold text-gray-400">{value ? 'On' : 'Off'}
                    <input type="checkbox" role="switch" className="w-5 h-5 accent-[#00E676]" checked={!!value} onChange={e => set(e.target.checked)} />
                  </span>
                </label>
              );
              return (
                <Field key={key} label={label}>
                  <input className={inputClass} type={limit.type === 'number' ? 'number' : 'text'} min={limit.min} max={limit.max} value={value} onChange={e => set(e.target.value)} />
                </Field>
              );
            })}
          </div>
        </Card>
      ))}
    </Page>
  );
};
