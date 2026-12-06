import { validateAdminAuth, unauthorizedResponse } from '@/lib/admin-auth.js';
import { supabaseAdmin } from '@/lib/supabase-server.js';
import { billstackMarketSetting, readBillstackMarketSettings } from '@/lib/market-billstack.js';
import { logChange } from '@/lib/changeHistory';

const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  if (!(await validateAdminAuth(request))) return unauthorizedResponse();
  try { return reply(await readBillstackMarketSettings()); }
  catch { return reply({ error: 'Could not load BillStack settings.' }, 503); }
}

export async function POST(request) {
  if (!(await validateAdminAuth(request))) return unauthorizedResponse();
  const input = await request.json().catch(() => null);
  if (typeof input?.enabled !== 'boolean') return reply({ error: 'Choose whether to enable BillStack.' }, 400);
  try {
    const before = await readBillstackMarketSettings();
    if (input.enabled && !before.configured) return reply({ error: 'Configure the BillStack key and bank in the server environment first.' }, 409);
    const { error } = await supabaseAdmin.from('app_settings').upsert({
      key: billstackMarketSetting, value: { enabled: input.enabled }, updated_at: new Date().toISOString(),
    }, { onConflict: 'key' });
    if (error) throw error;
    await logChange({ category: 'payment-gateway', action: 'update',
      summary: `${input.enabled ? 'Enabled' : 'Disabled'} BillStack voucher checkout`,
      beforeState: { enabled: before.enabled }, afterState: { enabled: input.enabled } });
    return reply({ ...before, enabled: input.enabled });
  } catch { return reply({ error: 'Could not save BillStack settings.' }, 503); }
}
