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
// A valid login is not enough: these routes use the service role, and the
// Supabase project also holds other apps' users, so the caller must be one of
// the household's logins. The list lives in the database function
// is_family_user (beside the reay_family_only policies), not in this public
// repo. Anything but a clear yes is refused.
export async function verifyUser(sb, req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const { data, error } = await sb.auth.getUser(header.slice(7));
  if (error || !data?.user?.id) return null;
  const { data: family, error: familyError } = await sb.rpc('is_family_user', { p_user: data.user.id });
  if (familyError || family !== true) return null;
  return data.user.id;
}

// Recomputes a line's actual for a month: the sum of its confirmed, non-ignored
// bank lines plus any manual amount (cash, corrections). Idempotent, so calling
// it twice, or after an undo, can never drift or double count. The `delta`
// argument is accepted for old call sites and ignored.
export async function recomputeActual(sb, monthId, itemId) {
  if (!monthId || !itemId) return;
  const [{ data: rows, error }, { data: item }] = await Promise.all([
    sb.from('ob_transaction_mappings').select('ob_transactions(amount)').eq('month_id', monthId).eq('item_id', itemId).eq('confirmed', true).eq('ignored', false),
    sb.from('budget_items').select('budget_categories(name)').eq('id', itemId).maybeSingle(),
  ]);
  if (error) throw error;
  const isIncome = item?.budget_categories?.name === 'Income';
  // Spending lines: debits add, credits (refunds) subtract. Income lines: credits add.
  const bank = Math.round((rows || []).reduce((s, m) => {
    const a = parseFloat(m.ob_transactions?.amount) || 0;
    return s + (isIncome ? Math.abs(a) : a < 0 ? Math.abs(a) : -Math.abs(a));
  }, 0) * 100) / 100;
  const { data: existing } = await sb
    .from('month_actuals')
    .select('manual_amount')
    .eq('month_id', monthId)
    .eq('item_id', itemId)
    .maybeSingle();
  const manual = parseFloat(existing?.manual_amount) || 0;
  const { error: upErr } = await sb
    .from('month_actuals')
    .upsert({ month_id: monthId, item_id: itemId, actual_amount: bank + manual, manual_amount: manual }, { onConflict: 'month_id,item_id' });
  if (upErr) throw upErr;
  return bank + manual;
}
export const adjustActual = (sb, monthId, itemId) => recomputeActual(sb, monthId, itemId);

// Payday rule shared with the page: the 25th of the previous calendar month, or
// the Friday before when that is a weekend.
// England & Wales bank holidays for a year, as YYYY-MM-DD (substitute days included). Pay due on a holiday or a
// weekend lands on the working day before.
export function ukBankHolidays(y) {
  const iso = (d) => d.toISOString().slice(0, 10);
  const day = (m, d) => new Date(Date.UTC(y, m, d));
  const nextMonday = (d) => { while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d; };
  const lastMonday = (m) => { const d = new Date(Date.UTC(y, m + 1, 0)); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() - 1); return d; };
  // Easter Sunday (anonymous Gregorian computus)
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d0 = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d0 - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const em = Math.floor((h + l - 7 * m + 114) / 31) - 1, ed = ((h + l - 7 * m + 114) % 31) + 1;
  const easter = day(em, ed);
  const out = new Set();
  const ny = day(0, 1); out.add(iso(ny.getUTCDay() === 0 || ny.getUTCDay() === 6 ? nextMonday(ny) : ny));
  out.add(iso(new Date(easter.getTime() - 2 * 864e5)));
  out.add(iso(new Date(easter.getTime() + 864e5)));
  out.add(iso(nextMonday(day(4, 1))));
  out.add(iso(lastMonday(4)));
  out.add(iso(lastMonday(7)));
  const xmas = day(11, 25).getUTCDay();
  if (xmas === 6) { out.add(`${y}-12-27`); out.add(`${y}-12-28`); }
  else if (xmas === 0) { out.add(`${y}-12-26`); out.add(`${y}-12-27`); }
  else if (xmas === 5) { out.add(`${y}-12-25`); out.add(`${y}-12-28`); }
  else { out.add(`${y}-12-25`); out.add(`${y}-12-26`); }
  return out;
}
export function isWorkingDay(d) {
  const wd = d.getUTCDay();
  return wd !== 0 && wd !== 6 && !ukBankHolidays(d.getUTCFullYear()).has(d.toISOString().slice(0, 10));
}
// The working day on or before a date.
export function workingDayOnOrBefore(y, m, dayOfMonth) {
  const dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const d = new Date(Date.UTC(y, m, Math.min(dayOfMonth, dim)));
  while (!isWorkingDay(d)) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Payday (and so the start of a budget month): the 25th, or the working day before when the 25th is a weekend or a
// bank holiday (25 December 2026 is a Friday and Christmas Day: paid Thursday 24th).
function paydayFor(year, monthIndex) {
  return workingDayOnOrBefore(year, monthIndex, 25);
}

// Makes sure budget months exist to cover `dateStr`, creating them forward one
// at a time from the latest month (same rules as "+ Add month" on the Budget
// page: standing amounts copied in, non-income overrides carried forward).
// Returns the full sorted month list.
export async function ensureMonthsThrough(sb, dateStr) {
  const load = () => sb.from('budget_months').select('id, month_label, month_date, start_date').order('month_date', { ascending: true });
  let { data: months } = await load();
  if (!months?.length || !dateStr) return months || [];
  let guard = 0;
  while (guard++ < 24) {
    const last = months[months.length - 1];
    const d = new Date(last.month_date + 'T00:00:00Z');
    const ny = d.getUTCMonth() === 11 ? d.getUTCFullYear() + 1 : d.getUTCFullYear();
    const nm = (d.getUTCMonth() + 1) % 12;
    const nextStartIso = (() => {
      // previous calendar month of (ny, nm)
      const py = nm === 0 ? ny - 1 : ny;
      const pm = nm === 0 ? 11 : nm - 1;
      return paydayFor(py, pm);
    })();
    if (dateStr < nextStartIso) break; // date falls inside the current latest month
    const label = new Date(Date.UTC(ny, nm, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const monthDate = `${ny}-${String(nm + 1).padStart(2, '0')}-01`;
    const { data: created, error } = await sb
      .from('budget_months')
      .insert({ month_label: label, month_date: monthDate, start_date: nextStartIso, notes: 'Created automatically by a statement import.' })
      .select('id, month_label, month_date, start_date')
      .single();
    if (error) throw error;
    const [{ data: items }, { data: cats }, { data: prevOv }] = await Promise.all([
      sb.from('budget_items').select('id, budget_amount, category_id').eq('is_active', true),
      sb.from('budget_categories').select('id, name'),
      sb.from('month_budgets').select('item_id, budget_amount').eq('month_id', last.id),
    ]);
    const incomeId = (cats || []).find((c) => c.name === 'Income')?.id;
    const commitIds = new Set((cats || []).filter((c) => /saving|debt/i.test(c.name)).map((c) => c.id));
    // Savings & debt lines are set by each month's plan, not carried forward.
    const entries = (items || []).filter((it) => !commitIds.has(it.category_id)).map((it) => {
      const prev = (prevOv || []).find((o) => o.item_id === it.id);
      const amount = it.category_id !== incomeId && prev ? parseFloat(prev.budget_amount) : parseFloat(it.budget_amount) || 0;
      return { month_id: created.id, item_id: it.id, budget_amount: amount };
    });
    if (entries.length) await sb.from('month_budgets').upsert(entries, { onConflict: 'month_id,item_id' });
    ({ data: months } = await load());
  }
  return months || [];
}

// The start of the budget month after `month`.
export function nextMonthStart(months, month) {
  const i = months.findIndex((m) => m.id === month.id);
  if (months[i + 1]) return months[i + 1].start_date || months[i + 1].month_date;
  const d = new Date(month.month_date + 'T00:00:00Z');
  return paydayFor(d.getUTCFullYear(), d.getUTCMonth());
}

// Pay that lands early (December's, before Christmas) is the next budget month's pay. A credit on a pay line (an
// Income line with a standing amount, so not "Other Income") belongs to the next month when all three hold:
//   - it lands in the last 14 days of its month;
//   - that month already has this line's pay, from another credit;
//   - it is pay-sized: at least half the line's standing amount (a top-up or a refund stays where it is).
// Returns the next month's id (creating the month if needed), or null when the credit stays in its own month.
export const EARLY_PAY_DAYS = 14;
export async function earlyPayMonth(sb, { transactionId, itemId, amount, date }) {
  if (!itemId || !date || !(parseFloat(amount) > 0)) return null;
  const { data: item } = await sb.from('budget_items').select('budget_amount, budget_categories(name)').eq('id', itemId).maybeSingle();
  const usual = parseFloat(item?.budget_amount) || 0;
  if (item?.budget_categories?.name !== 'Income' || usual <= 0 || parseFloat(amount) < usual / 2) return null;
  const { data: months } = await sb.from('budget_months').select('id, month_label, month_date, start_date').order('month_date', { ascending: true });
  const own = (months || []).find((m) => m.id === monthIdFor(months, date));
  if (!own) return null;
  const nextStart = nextMonthStart(months, own);
  if (Date.parse(nextStart + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z') > EARLY_PAY_DAYS * 864e5) return null;
  const { data: held } = await sb.from('ob_transaction_mappings').select('transaction_id, ob_transactions(amount)').eq('month_id', own.id).eq('item_id', itemId).eq('confirmed', true).eq('ignored', false);
  if (!(held || []).some((h) => h.transaction_id !== transactionId && (parseFloat(h.ob_transactions?.amount) || 0) >= usual / 2)) return null;
  return monthIdFor(await ensureMonthsThrough(sb, nextStart), nextStart);
}

// Picks the budget month a transaction date falls in. Budget months run payday
// to payday (start_date, about the 25th), so a payment on the 24th belongs to
// the previous month. `months` must be sorted ascending by month_date. Returns
// null for a date before the first month (callers skip those rows); an
// unreadable date goes to the latest month.
// Bank lines in the months in use, and those of older months kept for the averages (budget_months.history_only) by
// month id. Older months are matched one at a time, when the household asks, so each month's review teaches the next.
export async function splitOlder(sb, transactions, months) {
  const { data: rows } = await sb.from('budget_months').select('id').eq('history_only', true);
  const older = new Set((rows || []).map((m) => m.id));
  const live = [];
  const history = new Map();
  for (const t of transactions || []) {
    const id = monthIdFor(months, t.transaction_date);
    if (!older.has(id)) live.push(t);
    else history.set(id, (history.get(id) || []).concat(t));
  }
  return { live, history };
}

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

// A Fixed line is paid once per payday month. When payday moves to the Friday before a
// weekend, a direct debit dated near payday can land twice in one payday month and not
// at all in the next (EMAC: 26 Oct and 24 Nov both inside 23 Oct to 24 Nov 2026). The
// later payment is the next period's, so it moves to the next month, cascading if that
// month then holds two. Only a payment in the last 7 days of a month moves; a genuine
// double charge mid-month stays put. Returns the ids of the months whose actuals changed.
export async function settleFixedPeriods(sb, itemId, monthId, depth = 0) {
  if (!itemId || !monthId || depth > 12) return [];
  const { data: rows } = await sb
    .from('ob_transaction_mappings')
    .select('id, ob_transactions(transaction_date, amount)')
    .eq('month_id', monthId).eq('item_id', itemId).eq('confirmed', true).eq('ignored', false);
  const debits = (rows || [])
    .filter((m) => (parseFloat(m.ob_transactions?.amount) || 0) < 0 && m.ob_transactions?.transaction_date)
    .sort((a, b) => (a.ob_transactions.transaction_date < b.ob_transactions.transaction_date ? -1 : 1));
  if (debits.length < 2) return [];
  const latest = debits[debits.length - 1];
  const date = latest.ob_transactions.transaction_date;
  const plus7 = new Date(new Date(date + 'T00:00:00Z').getTime() + 7 * 86400000).toISOString().slice(0, 10);
  const months = await ensureMonthsThrough(sb, plus7);
  const i = months.findIndex((m) => m.id === Number(monthId));
  const next = i >= 0 ? months[i + 1] : null;
  if (!next || plus7 < next.start_date) return []; // not within 7 days of the month end
  const { error } = await sb.from('ob_transaction_mappings').update({ month_id: next.id }).eq('id', latest.id);
  if (error) throw error;
  await Promise.all([recomputeActual(sb, monthId, itemId), recomputeActual(sb, next.id, itemId)]);
  return [monthId, next.id, ...(await settleFixedPeriods(sb, itemId, next.id, depth + 1))];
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

// Keys of the user's stored transactions from OTHER sources, so a line that came
// in by CSV is not stored again when the bank API delivers it (and the reverse).
// Key = date | absolute amount | description with digits and punctuation stripped.
// Supabase returns at most 1,000 rows a request. Reads that can grow past that (bank lines, their filings) go through
// here a page at a time; the query must have a stable order (end it with .order('id')).
export async function allRows(makeQuery, pageSize = 1000) {
  const out = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < pageSize) return out;
  }
}
// Long lists of ids go in pieces: an .in() filter travels in the address, which has a length limit.
export function chunks(list, size = 200) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; }

export function crossSourceKey(dateStr, amount, description) {
  const desc = String(description || '').toUpperCase().replace(/[^A-Z0-9&]+/g, ' ').split(' ').filter((t) => t && !/\d/.test(t)).join(' ').trim();
  return `${dateStr}|${Math.abs(parseFloat(amount) || 0).toFixed(2)}|${desc}`;
}
export async function crossSourceKeys(sb, userId, { excludePrefix, fromDate }) {
  const data = await allRows(() => { let q = sb.from('ob_transactions').select('provider_transaction_id, transaction_date, amount, description').eq('user_id', userId); if (fromDate) q = q.gte('transaction_date', fromDate); return q.order('id'); });
  const keys = new Set();
  for (const t of data || []) {
    if (excludePrefix && String(t.provider_transaction_id).startsWith(excludePrefix)) continue;
    keys.add(crossSourceKey(t.transaction_date, t.amount, t.description));
  }
  return keys;
}

// Drops rows the other source already holds: a bank-feed line that was imported from a CSV, or a CSV line the feed
// already delivered. Each held line is used once, so two genuine £5 payments still both count.
// otherSource 'csv' = held lines from CSV imports; 'api' = held feed lines.
// How two lines are judged to be the same payment (learned from the first real pull, 1 Dec 2026):
//   1. Same wording and same amount (to the penny, same sign), nearest date first, up to 3 days apart. The feed dates a
//      card payment on the day it was made and the statement on the day it posted, usually one day later. "Same
//      wording" also covers one being the start of the other (the feed adds a reference to a transfer).
//   2. Different wording: only on the same day with the same amount, and only when there is exactly one candidate on
//      each side. Amount and a near date alone are NOT enough: a new £7 payment was once taken for an older £7 one,
//      which lost the new payment and counted the old one twice.
// A CSV line paired with a feed line remembers that line's id (feed_twin_id): the pairing is made once, so when the
// same feed line comes round again it is recognised exactly.
export async function dropAlreadyHeld(sb, userId, rows, { fromDate, otherSource, dateOf = (r) => r.transaction_date, amountOf = (r) => r.amount, idOf = (r) => r.provider_transaction_id, descOf = (r) => r.description } = {}) {
  if (!rows.length) return rows;
  const earliest = rows.reduce((m, r) => (dateOf(r) < m ? dateOf(r) : m), dateOf(rows[0]));
  const from = new Date(new Date((fromDate && fromDate < earliest ? fromDate : earliest) + 'T00:00:00Z').getTime() - 5 * 864e5).toISOString().slice(0, 10);
  const data = await allRows(() => sb.from('ob_transactions').select('id, provider_transaction_id, transaction_date, amount, description, feed_twin_id, split_total, split_of').eq('user_id', userId).gte('transaction_date', from).order('id'));
  const isCsv = (id) => String(id).startsWith('csv:');
  const pairing = otherSource === 'csv'; // feed rows against held statement lines
  const wording = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const sameWording = (a, b) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))));
  const penceOf = (r) => Math.round(parseFloat(amountOf(r)) * 100);
  // A payment split into parts is still one payment: its first row carries the whole (split_total), the others are skipped.
  const pool = (data || []).filter((t) => t.split_of == null && (otherSource === 'csv' ? isCsv(t.provider_transaction_id) : !isCsv(t.provider_transaction_id)))
    .map((t) => ({ id: t.id, date: t.transaction_date, pence: Math.round(parseFloat(t.split_total ?? t.amount) * 100), words: wording(t.description), twin: t.feed_twin_id || null, used: false }));
  const days = (a, b) => Math.round(Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
  const free = (p) => !p.used && !(pairing && p.twin);
  const held = new Set();
  if (pairing) {
    rows.forEach((r, i) => {
      const id = idOf(r);
      const hit = id ? pool.find((p) => !p.used && p.twin === id) : null;
      if (hit) { hit.used = true; held.add(i); }
    });
  }
  const paired = [];
  const take = (hit, i, r) => { hit.used = true; held.add(i); if (pairing && idOf(r)) paired.push([hit.id, idOf(r)]); };
  for (const gap of [0, 1, 2, 3, 4]) { // 4: bought on a Thursday, on the statement on Monday
    rows.forEach((r, i) => {
      if (held.has(i)) return;
      const pence = penceOf(r);
      const words = wording(descOf(r));
      const hit = pool.find((p) => free(p) && p.pence === pence && days(p.date, dateOf(r)) === gap && sameWording(p.words, words));
      if (hit) take(hit, i, r);
    });
  }
  rows.forEach((r, i) => {
    if (held.has(i)) return;
    const pence = penceOf(r);
    const date = dateOf(r);
    const candidates = pool.filter((p) => free(p) && p.pence === pence && p.date === date);
    const rivals = rows.filter((x, j) => !held.has(j) && penceOf(x) === pence && dateOf(x) === date);
    if (candidates.length === 1 && rivals.length === 1) take(candidates[0], i, r);
  });
  for (const [id, twin] of paired) await sb.from('ob_transactions').update({ feed_twin_id: twin }).eq('id', id);
  return rows.filter((_, i) => !held.has(i));
}
