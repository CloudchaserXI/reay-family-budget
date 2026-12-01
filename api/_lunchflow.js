// Lunch Flow (lunchflow.app) personal API: the household's read-only bank feed.
// Files prefixed with "_" are not deployed as routes. Lunch Flow resells GoCardless bank data, so the banks are
// connected (and reconnected about every 90 days) on Lunch Flow's own site; this app only reads, with one API key
// kept in the Vercel variable LUNCHFLOW_API_KEY. Spec: https://www.lunchflow.app/api/v1/openapi.json
//
// What the API gives: GET /accounts, /accounts/{id}/transactions?from&to, /accounts/{id}/balance. It does not say
// whether an account is a card or a current account, so the household says which is which once ("role"), and it has
// no consent date, only a status per account. `include_raw` is never requested: the raw bank data can hold account
// numbers, which this app must not store.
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
  const { data } = await sb.from('ob_transactions').select('provider_transaction_id, transaction_date, amount').eq('user_id', userId).gte('transaction_date', minusDays(earliest, 3));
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

// Reads everything for one connection: transactions for accounts marked "current", balances for current accounts and
// cards, card balances onto their linked debts. Each account keeps its own "read up to" date, so a bank that is
// unavailable for a few days is caught up later without a gap.
// Returns { keyProblem, transactions, details, fromDate, problems[], balances, cardsUpdated, signCheck }.
export async function pullLunchFlow(sb, connection, { userId, fromDefault }) {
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

    if (acc.role === 'current') {
      const from = acc.read_to ? minusDays(acc.read_to, 3) : fromDefault;
      if (from < out.fromDate) out.fromDate = from;
      const r = await lf(`/accounts/${encodeURIComponent(acc.uid)}/transactions?from=${from}&to=${today}`);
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
        if (acc.reverse_amounts === undefined || acc.reverse_amounts === null) {
          const ev = await signEvidence(sb, userId, rows);
          out.signCheck = { account: label, ...ev };
          if (ev.flipped >= 3 && ev.flipped > ev.asIs * 2) acc.reverse_amounts = true;
          else if (ev.asIs >= 3 && ev.asIs > ev.flipped * 2) acc.reverse_amounts = false;
        }
        if (acc.reverse_amounts === true) rows = rows.map((t) => ({ ...t, amount: -t.amount }));
        out.transactions.push(...rows);
        acc.read_to = today;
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
