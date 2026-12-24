// Lunch Flow (lunchflow.app) personal API: the household's read-only bank feed.
// Files prefixed with "_" are not deployed as routes. Lunch Flow resells GoCardless bank data, so the banks are
// connected (and reconnected about every 90 days) on Lunch Flow's own site; this app only reads, with one API key
// kept in the Vercel variable LUNCHFLOW_API_KEY. Spec: https://www.lunchflow.app/api/v1/openapi.json
//
// What the API gives: GET /accounts, /accounts/{id}/transactions?from&to, /accounts/{id}/balance. It does not say
// whether an account is a card or a current account, so the household says which is which once ("role"), and it has
// no consent date, only a status per account. `include_raw` is never requested: the raw bank data can hold account
// numbers, which this app must not store.
import { monthIdFor, allRows } from './_enablebanking.js';
export const LF_BASE = (process.env.LUNCHFLOW_API_BASE || 'https://www.lunchflow.app/api/v1').replace(/\/+$/, '');

export const lfConfigured = () => !!process.env.LUNCHFLOW_API_KEY;

export async function lf(path) {
  const key = process.env.LUNCHFLOW_API_KEY;
  if (!key) return { ok: false, status: 0, body: { error: 'not_configured', message: 'LUNCHFLOW_API_KEY is not set in Vercel' } };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(`${LF_BASE}${path}`, { headers: { 'x-api-key': key, Accept: 'application/json' }, signal: ctl.signal });
    let body = null;
    try { body = await res.json(); } catch (_) { body = null; }
    return { ok: res.ok, status: res.status, body };
  } catch (err) {
    return { ok: false, status: 0, body: { error: 'network', message: err.name === 'AbortError' ? 'Lunch Flow did not answer in time' : err.message } };
  } finally {
    clearTimeout(timer);
  }
}

// A plain-English reason for a failed call.
export function lfProblem(r) {
  const said = r.body?.message || r.body?.error || '';
  if (r.status === 401 || r.status === 403) return 'Lunch Flow refused the key: the subscription or trial has ended, or the key in Vercel is wrong.';
  if (r.status === 400) return 'needs reconnecting at Lunch Flow' + (said ? ' (' + said + ')' : '');
  if (r.status === 404) return 'no longer exists at Lunch Flow';
  if (r.status === 503) return 'bank data temporarily unavailable';
  if (r.status === 0) return said || 'Lunch Flow could not be reached';
  return 'Lunch Flow error ' + r.status + (said ? ': ' + said : '');
}

// The accounts Lunch Flow holds, in this app's shape. uid is a string because it is stored beside text ids.
export async function lfAccounts() {
  const r = await lf('/accounts');
  if (!r.ok) return { ok: false, status: r.status, problem: lfProblem(r), accounts: [] };
  const accounts = (r.body?.accounts || []).filter((a) => a && a.id != null).map((a) => ({
    uid: String(a.id),
    name: a.name || null,
    institution: a.institution_name || null,
    provider: a.provider || null,
    currency: a.currency || null,
    status: a.status || 'ACTIVE',
  }));
  return { ok: true, status: r.status, accounts };
}

// A first guess at what an account is, shown to the household to confirm. Unknown stays blank on purpose: a card
// wrongly treated as a current account would bring every purchase in a second time.
export function guessRole(a) {
  const text = `${a.institution || ''} ${a.name || ''}`.toLowerCase();
  if (/american express|amex|barclaycard|credit card|creditcard|mastercard|clarity|\bvisa\b/.test(text)) return 'card';
  if (/saver|savings|\bisa\b|deposit|bond/.test(text)) return 'ignore';
  if (/current|classic|club lloyds|platinum account|silver account/.test(text)) return 'current';
  return '';
}

const iso = (d) => new Date(d).toISOString().slice(0, 10);
const minusDays = (dateStr, n) => iso(new Date(dateStr + 'T00:00:00Z').getTime() - n * 864e5);
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Bank amounts are passed through as the bank reports them, and Lunch Flow has a per-account "reverse amounts" switch,
// so the sign is checked against lines already held from statement imports rather than assumed: the same payments,
// same pence, within two days. Returns how many lines agree each way.
async function signEvidence(sb, userId, rows) {
  if (!rows.length) return { asIs: 0, flipped: 0 };
  const earliest = rows.reduce((m, r) => (r.transaction_date < m ? r.transaction_date : m), rows[0].transaction_date);
  const data = await allRows(() => sb.from('ob_transactions').select('provider_transaction_id, transaction_date, amount').eq('user_id', userId).gte('transaction_date', minusDays(earliest, 3)).order('id'));
  const held = (data || []).filter((t) => String(t.provider_transaction_id).startsWith('csv:')).map((t) => ({ date: t.transaction_date, pence: Math.round(parseFloat(t.amount) * 100) }));
  const near = (a, b) => Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5 <= 2;
  let asIs = 0;
  let flipped = 0;
  for (const r of rows) {
    const pence = Math.round(r.amount * 100);
    if (pence === 0) continue;
    if (held.some((h) => h.pence === pence && near(h.date, r.transaction_date))) asIs++;
    if (held.some((h) => h.pence === -pence && near(h.date, r.transaction_date))) flipped++;
  }
  return { asIs, flipped };
}

// The wording a card uses for money paid to it. Strict: safe to judge a whole account by.
export const CARD_PAYMENT = /\bpayment\b.{0,30}\b(received|thank\s*you)\b|\bthank\s*you\b.{0,30}\bpayment\b/i;
// Looser, and only ever applied to a credit on a card: a refund names the shop, a payment says "payment" or "direct debit".
const CARD_CREDIT_IS_PAYMENT = /\bpayment\b|\bdirect\s*debit\b/i;

// The feed accounts the household has marked as cards.
export async function cardUidsFor(sb, userId) {
  const { data } = await sb.from('ob_connections').select('accounts').eq('user_id', userId).maybeSingle();
  return new Set((Array.isArray(data?.accounts) ? data.accounts : []).filter((a) => a.role === 'card' || a.cash_account_type === 'CARD').map((a) => String(a.uid)));
}

// Money paid to a card shows on the card's own statement as a credit. It is the other half of a payment already filed
// from the current account (or made from another account and typed on the Plan tab), so it is skipped here and never
// offered for review; counting it would count the payment twice. A card credit that is not a payment is a refund and
// goes on to be matched like any other line. Recognised by its wording, or by matching the amount of a payment that
// left the current account for a card up to a day after or a week before.
// transactions: unmatched rows with { id, account_id, amount, description, transaction_date }. Returns the rows left.
export async function fileCardPayments(sb, { userId, transactions, months, cardUids }) {
  if (!cardUids || !cardUids.size || !transactions?.length) return transactions || [];
  const credits = transactions.filter((t) => cardUids.has(String(t.account_id)) && parseFloat(t.amount) > 0);
  if (!credits.length) return transactions;
  const earliest = credits.reduce((m, t) => (t.transaction_date < m ? t.transaction_date : m), credits[0].transaction_date);
  const [{ data: debts }, outs] = await Promise.all([
    sb.from('budget_debts').select('bank_match'),
    allRows(() => sb.from('ob_transactions').select('account_id, transaction_date, amount, description').eq('user_id', userId).gte('transaction_date', minusDays(earliest, 8)).order('id')),
  ]);
  const names = (debts || []).map((d) => String(d.bank_match || '').toUpperCase()).filter(Boolean);
  const paidOut = (outs || []).filter((o) => !cardUids.has(String(o.account_id)) && parseFloat(o.amount) < 0 && names.some((n) => String(o.description || '').toUpperCase().includes(n)))
    .map((o) => ({ date: o.transaction_date, pence: Math.round(Math.abs(parseFloat(o.amount)) * 100), used: false }));
  const daysAfter = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
  const skipped = new Set();
  for (const t of credits) {
    let payment = CARD_CREDIT_IS_PAYMENT.test(t.description || '');
    if (!payment) {
      const pence = Math.round(parseFloat(t.amount) * 100);
      const hit = paidOut.find((p) => !p.used && p.pence === pence && daysAfter(t.transaction_date, p.date) >= -1 && daysAfter(t.transaction_date, p.date) <= 7);
      if (hit) { hit.used = true; payment = true; }
    }
    if (!payment) continue;
    const monthId = monthIdFor(months, t.transaction_date);
    if (!monthId) continue;
    const { error } = await sb.from('ob_transaction_mappings').upsert({ transaction_id: t.id, user_id: userId, item_id: null, month_id: monthId, confidence: 1, source: 'card-payment', confirmed: false, ignored: true }, { onConflict: 'transaction_id' });
    if (error) console.error('Card payment line ' + t.id + ': ' + error.message);
    else skipped.add(t.id);
  }
  return transactions.filter((t) => !skipped.has(t.id));
}

// Reads everything for one connection: transactions for accounts marked "current" and for cards (a card's purchases
// are filed on budget lines like any other spending; the money it receives is skipped later by fileCardPayments),
// balances for both, and card balances onto their linked debts. Each account keeps its own "read up to" date, so a
// bank that is unavailable for a few days is caught up later without a gap. A card is read from `cardFrom` (the start
// of the budget month in progress) the first time. An account given `backfill_from` (a date, set on the stored account)
// is read once from that date, to bring in older history; the lines already held are skipped and the field is cleared.
// Returns { keyProblem, transactions, details, fromDate, problems[], balances, cardsUpdated, signCheck }.
// Booked lines reach the feed days after the date they carry (2 to 4 as a rule in December 2026). Each pull reads this far
// back again, so a late one is not lost; lines already held are recognised by their id.
const LATE_DAYS = 14;

export async function pullLunchFlow(sb, connection, { userId, fromDefault, cardFrom }) {
  const out = { keyProblem: null, transactions: [], details: [], fromDate: fromDefault, problems: [], balances: 0, cardsUpdated: 0, signCheck: null, unassigned: 0 };
  const list = await lfAccounts();
  if (!list.ok) { out.keyProblem = list.problem; out.details = Array.isArray(connection.accounts) ? connection.accounts : []; return out; }

  const saved = Array.isArray(connection.accounts) ? connection.accounts : [];
  const today = iso(Date.now());
  const nowIso = new Date().toISOString();
  // Saved accounts first (keeping their role), then anything new at Lunch Flow with no role yet.
  const details = saved.map((s) => {
    const live = list.accounts.find((a) => a.uid === s.uid);
    return live ? { ...s, name: live.name, institution: live.institution, provider: live.provider, status: live.status } : { ...s, status: 'MISSING' };
  });
  for (const a of list.accounts) if (!details.some((d) => d.uid === a.uid)) details.push({ ...a, role: '', cash_account_type: null });
  out.unassigned = details.filter((d) => !d.role && d.status !== 'MISSING').length;

  for (const acc of details) {
    if (acc.status === 'MISSING' || !acc.role || acc.role === 'ignore') continue;
    const label = acc.name || acc.institution || 'Account';
    acc.problem = null;

    const isCard = acc.role === 'card';
    if (acc.role === 'current' || isCard) {
      const backfill = /^\d{4}-\d{2}-\d{2}$/.test(acc.backfill_from || '') ? acc.backfill_from : null;
      // Never earlier than where this account was first read from: lines before that were left out on purpose.
      const start = acc.read_start || acc.backfilled_from || '';
      const again = acc.read_to ? minusDays(acc.read_to, LATE_DAYS) : null;
      const usual = again ? (again > start ? again : start) : isCard ? (cardFrom || fromDefault) : fromDefault;
      const from = backfill || usual;
      if (!isCard && from < out.fromDate) out.fromDate = from; // fromDate is where statement lines are compared from
      let r = await lf(`/accounts/${encodeURIComponent(acc.uid)}/transactions?from=${from}&to=${today}`);
      if (backfill && !r.ok && r.status !== 401 && r.status !== 403) {
        // Older history refused (too far back for this bank, say): read the usual window so today's lines still come in.
        console.error(`Lunch Flow history from ${backfill} refused for ${acc.uid}: ${r.status}`);
        acc.backfill_failed = backfill + ': ' + lfProblem(r); delete acc.backfill_from;
        r = await lf(`/accounts/${encodeURIComponent(acc.uid)}/transactions?from=${usual}&to=${today}`);
      }
      if (!r.ok) {
        acc.problem = lfProblem(r);
        out.problems.push(label + ': ' + acc.problem);
        console.error(`Lunch Flow transactions ${acc.uid}: ${r.status} ${JSON.stringify(r.body || {})}`);
        if (r.status === 401 || r.status === 403) { out.keyProblem = acc.problem; break; }
      } else {
        let rows = [];
        for (const tx of r.body?.transactions || []) {
          if (tx.isPending) continue; // booked lines only: pending ones change id and amount
          const amount = Number(tx.amount);
          const date = String(tx.date || '').slice(0, 10);
          if (!Number.isFinite(amount) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < from || date > today) continue;
          const description = clean(tx.description) || clean(tx.merchant) || 'Unknown';
          // The bank's own id when there is one (it survives a reconnection even if the account id changes).
          const provId = tx.id ? `lf:${tx.id}` : `lf:${acc.uid}:${date}:${amount}:${description}`;
          rows.push({ user_id: userId, provider_transaction_id: provId.slice(0, 255), account_id: acc.uid, transaction_date: date, description: description.slice(0, 500), amount: Math.round(amount * 100) / 100, currency: tx.currency || acc.currency || 'GBP' });
        }
        if (isCard && (acc.reverse_amounts === undefined || acc.reverse_amounts === null)) {
          // A card has no statement lines to check against. Money it receives must be a credit: if those lines come
          // as debits while most other lines come as credits, this account's amounts are the wrong way round.
          const pays = rows.filter((t) => CARD_PAYMENT.test(t.description));
          const rest = rows.filter((t) => !CARD_PAYMENT.test(t.description));
          if (pays.length && pays.every((t) => t.amount < 0) && rest.length && rest.filter((t) => t.amount > 0).length > rest.length / 2) acc.reverse_amounts = true;
          else if (pays.length && pays.every((t) => t.amount > 0)) acc.reverse_amounts = false;
        }
        if (!isCard && (acc.reverse_amounts === undefined || acc.reverse_amounts === null)) {
          const ev = await signEvidence(sb, userId, rows);
          out.signCheck = { account: label, ...ev };
          if (ev.flipped >= 3 && ev.flipped > ev.asIs * 2) acc.reverse_amounts = true;
          else if (ev.asIs >= 3 && ev.asIs > ev.flipped * 2) acc.reverse_amounts = false;
        }
        if (acc.reverse_amounts === true) rows = rows.map((t) => ({ ...t, amount: -t.amount }));
        out.transactions.push(...rows);
        if (!acc.read_to) acc.read_start = usual;
        acc.read_to = today;
        if (backfill && acc.backfill_from) { delete acc.backfill_from; acc.backfilled_from = backfill; acc.read_start = backfill; acc.backfill_earliest = rows.reduce((m, t) => (!m || t.transaction_date < m ? t.transaction_date : m), null); }
      }
    }

    const b = await lf(`/accounts/${encodeURIComponent(acc.uid)}/balance`);
    const amount = Number(b.body?.balance?.amount);
    if (b.ok && Number.isFinite(amount)) {
      out.balances++;
      acc.balance = amount;
      acc.balance_at = nowIso;
      if (acc.role === 'card') {
        // What is owed, whichever way round the bank signs it.
        const { data: updated } = await sb.from('budget_debts').update({ balance: Math.round(Math.abs(amount) * 100) / 100, updated_at: nowIso }).eq('ob_account_uid', acc.uid).select('id');
        out.cardsUpdated += (updated || []).length;
      }
    } else if (!b.ok) {
      const why = lfProblem(b);
      if (!acc.problem) { acc.problem = why; out.problems.push(label + ': ' + why); }
      console.error(`Lunch Flow balance ${acc.uid}: ${b.status} ${JSON.stringify(b.body || {})}`);
      if (b.status === 401 || b.status === 403) { out.keyProblem = why; break; }
    }
  }
  out.details = details;
  return out;
}
