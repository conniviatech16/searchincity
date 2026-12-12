// Switches and numbers an admin can change while the app is running. Stored on the settings document.
import { Settings } from './models/index.js';

const num = (env: string, fallback: number) => Number(process.env[env]) || fallback;

export const CONTROL_FIELDS = {
  maintenanceMode:       { type: 'boolean', fallback: () => false },
  maintenanceMessage:    { type: 'string',  fallback: () => 'We are doing maintenance. Please try again soon.' },
  registrationEnabled:   { type: 'boolean', fallback: () => true },
  videoChatEnabled:      { type: 'boolean', fallback: () => true },
  datingEnabled:         { type: 'boolean', fallback: () => true },
  giftsEnabled:          { type: 'boolean', fallback: () => true },
  withdrawalsEnabled:    { type: 'boolean', fallback: () => true },
  dailyFreeLikes:        { type: 'number', min: 0, max: 100000, fallback: () => num('DAILY_FREE_LIKES', 50) },
  superLikeCostGems:     { type: 'number', min: 0, max: 1000000, fallback: () => num('SUPERLIKE_COST_GEMS', 20) },
  vipFreeSuperLikesPerDay: { type: 'number', min: 0, max: 1000, fallback: () => num('VIP_FREE_SUPERLIKES_PER_DAY', 5) },
  boostCostGems:         { type: 'number', min: 0, max: 1000000, fallback: () => num('BOOST_COST_GEMS', 100) },
  boostMinutes:          { type: 'number', min: 1, max: 10080, fallback: () => num('BOOST_MINUTES', 30) },
  bonusGems:             { type: 'number', min: 0, max: 1000000, fallback: () => 300 },
  giftCommissionPercentage: { type: 'number', min: 0, max: 100, fallback: () => 0 },
  withdrawalRate:        { type: 'number', min: 1, max: 1000000, fallback: () => 100 },
  minWithdrawalAmount:   { type: 'number', min: 0, max: 1000000, fallback: () => 50 },
} as const;

export type Controls = {
  maintenanceMode: boolean; maintenanceMessage: string; registrationEnabled: boolean;
  videoChatEnabled: boolean; datingEnabled: boolean; giftsEnabled: boolean; withdrawalsEnabled: boolean;
  dailyFreeLikes: number; superLikeCostGems: number; vipFreeSuperLikesPerDay: number; boostCostGems: number;
  boostMinutes: number; bonusGems: number; giftCommissionPercentage: number; withdrawalRate: number;
  minWithdrawalAmount: number;
};

export async function getControls(): Promise<Controls> {
  const s: any = (await Settings.findOne({ type: 'admin_settings' }).lean()) || {};
  const out: any = {};
  for (const [key, f] of Object.entries(CONTROL_FIELDS)) out[key] = s[key] ?? f.fallback();
  return out;
}

export async function saveControls(input: any): Promise<Controls> {
  const set: any = {};
  for (const [key, f] of Object.entries(CONTROL_FIELDS) as [string, any][]) {
    const v = input?.[key];
    if (v === undefined) continue;
    if (f.type === 'boolean') {
      if (typeof v !== 'boolean') throw new Error(`${key} must be on or off`);
      set[key] = v;
    } else if (f.type === 'number') {
      const n = Number(v);
      if (v === '' || !Number.isInteger(n) || n < f.min || n > f.max) throw new Error(`${key} must be a whole number from ${f.min} to ${f.max}`);
      set[key] = n;
    } else set[key] = String(v).slice(0, 300);
  }
  // strict:false is not applied to updates by default, and some of these fields are new.
  await Settings.updateOne({ type: 'admin_settings' }, { $set: set }, { upsert: true, strict: false });
  return getControls();
}

/** Enforces the switches for member-facing routes. Admin, login and payment callbacks keep working. */
export function controlGate(isAdminRequest: (req: any) => Promise<boolean>) {
  const exempt = /^\/api\/(admin|health|install|init|settings|languages|pages|auth\/(login|me)|payments\/[a-z]+\/(webhook|notifications)|stats)/;
  return async (req: any, res: any, next: any) => {
    // Express matches routes without regard to case, so the check must as well.
    const p = req.path.toLowerCase();
    if (!p.startsWith('/api/') || exempt.test(p)) return next();
    try {
      const c = await getControls();
      const off = (message: string) => res.status(503).json({ error: message, code: 'SWITCHED_OFF' });
      if (c.maintenanceMode && !(await isAdminRequest(req))) return off(c.maintenanceMessage);
      if (!c.datingEnabled && p.startsWith('/api/dating')) return off('Dating is switched off at the moment.');
      if (!c.giftsEnabled && p.startsWith('/api/gifts/send')) return off('Gifts are switched off at the moment.');
      if (!c.withdrawalsEnabled && p.startsWith('/api/withdrawals') && req.method !== 'GET') return off('Withdrawals are switched off at the moment.');
      next();
    } catch (e) { next(e); }
  };
}
