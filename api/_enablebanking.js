// Shared Enable Banking (enablebanking.com) helpers.
// Files prefixed with "_" are NOT deployed as routes by Vercel, so this is
// import-only. Enable Banking replaces GoCardless Bank Account Data, which
// stopped onboarding new users in 2025. https://enablebanking.com/docs/
import crypto from 'crypto';

export const EB_BASE = 'https://api.enablebanking.com';

// The public app URL, used for the OAuth redirect back to /api/ob-callback and
// for server-to-server calls between our own API routes. Deliberately NOT
// VERCEL_URL: that is the per-deployment URL, which sits behind Vercel
// Authentication and never matches the redirect URL registered at Enable Banking.
export function appUrl() {
  return process.env.APP_URL || 'https://reay-family-budget.vercel.app';
}

function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// Enable Banking authenticates with a short-lived JWT (RS256) signed by the
// application's private key. `kid` is the Application ID from the control panel.
// We mint a fresh JWT per invocation (cheap, and avoids storing any token) and
// send it as a Bearer header on every request.
export function getJWT() {
  const appId = process.env.ENABLEBANKING_APP_ID;
  const pem = (process.env.ENABLEBANKING_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!appId || !pem) {
    throw new Error('Missing Enable Banking config (ENABLEBANKING_APP_ID / ENABLEBANKING_PRIVATE_KEY)');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = { typ: 'JWT', alg: 'RS256', kid: appId };
  const payload = {
    iss: 'enablebanking.com',
    aud: 'api.enablebanking.com',
    iat: now,
    exp: now + 3600, // 1 hour; Enable Banking allows up to 24h
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signature = crypto.createSign('RSA-SHA256').update(signingInput).sign(pem);
  return `${signingInput}.${base64url(signature)}`;
}

// Thin authenticated GET/POST/DELETE helper against the Enable Banking API.
// The JWT is minted per call, so callers just pass the path + options.
export async function eb(path, options = {}) {
  const jwt = getJWT();
  const res = await fetch(`${EB_BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${jwt}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(options.headers || {}),
    },
  });
  let body = null;
  try {
    body = await res.json();
  } catch (_) {
    body = null;
  }
  return { ok: res.ok, status: res.status, body };
}

export function createSupabase() {
  return import('@supabase/supabase-js').then(({ createClient }) =>
    createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
  );
}

// Resolves the calling user from a Supabase access token in the Authorization
// header. Verifies the JWT against Supabase Auth (rather than just decoding it)
// so a forged token cannot act as another user. Returns the user id or null.
export async function verifyUser(sb, req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const { data, error } = await sb.auth.getUser(header.slice(7));
  if (error || !data?.user?.id) return null;
  return data.user.id;
}

// Adds `delta` (negative to remove) to the actual spend for one budget line in
// one month. month_actuals is keyed on (month_id, item_id) with `actual_amount`.
export async function adjustActual(sb, monthId, itemId, delta) {
  if (!monthId || !itemId || !delta) return;
  const { data: existing } = await sb
    .from('month_actuals')
    .select('actual_amount')
    .eq('month_id', monthId)
    .eq('item_id', itemId)
    .maybeSingle();
  const current = parseFloat(existing?.actual_amount) || 0;
  const { error } = await sb
    .from('month_actuals')
    .upsert(
      { month_id: monthId, item_id: itemId, actual_amount: Math.max(0, current + delta) },
      { onConflict: 'month_id,item_id' }
    );
  if (error) throw error;
}

// Picks the budget month a transaction date falls in. Budget months run payday
// to payday (start_date, about the 25th), so a payment on the 24th belongs to
// the previous month. `months` must be sorted ascending by month_date. Returns
// null for a date before the first month (callers skip those rows); an
// unreadable date goes to the latest month.
export function monthIdFor(months, dateStr) {
  if (!months?.length) return null;
  const t = dateStr ? new Date(dateStr + 'T00:00:00Z').getTime() : NaN;
  if (Number.isNaN(t)) return months[months.length - 1].id;
  let chosen = null;
  for (const m of months) {
    const start = new Date((m.start_date || m.month_date) + 'T00:00:00Z').getTime();
    if (start <= t) chosen = m;
    else break;
  }
  return chosen ? chosen.id : null;
}

// Income is budgeted at what actually arrived. Once a credit is confirmed
// against a line in the Income category, that month's budget for the line is
// set to the line's actual total, so the plan for the month uses real pay
// (Jarryd's varies). Never lowers it to zero: an undone credit leaves the last
// figure in place for the user to adjust.
export async function syncIncomeBudget(sb, monthId, itemId, { knownIncome = false } = {}) {
  if (!monthId || !itemId) return;
  if (!knownIncome) {
    const { data: item } = await sb.from('budget_items').select('category_id').eq('id', itemId).maybeSingle();
    if (!item?.category_id) return;
    const { data: cat } = await sb.from('budget_categories').select('name').eq('id', item.category_id).maybeSingle();
    if (cat?.name !== 'Income') return;
  }
  const { data: actual } = await sb
    .from('month_actuals')
    .select('actual_amount')
    .eq('month_id', monthId)
    .eq('item_id', itemId)
    .maybeSingle();
  const amount = parseFloat(actual?.actual_amount) || 0;
  if (amount <= 0) return;
  const { error } = await sb
    .from('month_budgets')
    .upsert({ month_id: monthId, item_id: itemId, budget_amount: amount }, { onConflict: 'month_id,item_id' });
  if (error) throw error;
}
