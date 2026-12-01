import { createSupabase, verifyUser } from './_enablebanking.js';
import { lf, lfConfigured, lfAccounts, guessRole } from './_lunchflow.js';

// The bank feed's state, and setting it up (one route: Vercel's Hobby plan allows 12 functions).
//   GET                                   → whether a feed is connected, its accounts, balances and any problem
//   POST { action: 'lf-accounts' }        → the accounts Lunch Flow holds, with a suggested role and the balance of each
//   POST { action: 'lf-save', accounts }  → saves which account is which and connects the feed
// accounts: [{ uid, role: 'current' | 'card' | 'ignore', debtId?, useBalance? }]. A current account brings its
// transactions in; a card brings its purchases in and gives its balance to the linked debt; ignore is left alone
// (savings and anything else).
// useBalance false on a current account keeps its balance out of the plan (for when the feed's figure is wrong): the
// plan then works from the transactions alone. A card whose balance is wrong is simply left unlinked.
// Authorization: Bearer <supabase access token>
export default async function handler(req, res) {
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    if (req.method === 'POST') {
      const { action, accounts } = req.body || {};
      if (action === 'lf-accounts') return res.json(await listForSetup(sb, userId));
      if (action === 'lf-save') return res.json(await saveSetup(sb, userId, accounts));
      return res.status(400).json({ error: 'action must be lf-accounts or lf-save' });
    }

    const { data: connection, error: queryError } = await sb
      .from('ob_connections')
      .select('status, consent_expiry, last_pull_at, institution_id, accounts, last_error')
      .eq('user_id', userId)
      .maybeSingle();
    if (queryError) throw queryError;

    if (!connection) return res.json({ connected: false, feedAvailable: lfConfigured(), autoPull: !!process.env.CRON_SECRET });

    const daysUntilExpiry = connection.consent_expiry
      ? Math.ceil((new Date(connection.consent_expiry) - new Date()) / (1000 * 60 * 60 * 24))
      : null;
    const isLunchFlow = connection.institution_id === 'lunchflow';

    return res.json({
      connected: connection.status === 'connected',
      status: connection.status,
      provider: isLunchFlow ? 'lunchflow' : 'enablebanking',
      feedAvailable: lfConfigured(),
      autoPull: !!process.env.CRON_SECRET, // the daily cron only runs with CRON_SECRET set in Vercel
      institution: isLunchFlow ? 'Bank feed (Lunch Flow)' : connection.institution_id,
      daysUntilExpiry,
      lastPullAt: connection.last_pull_at,
      lastError: connection.last_error || null,
      consentExpiry: connection.consent_expiry,
      // Linked accounts with the last balance read (no account numbers are stored).
      accounts: (connection.accounts || []).map((a) => ({
        uid: a.uid, name: a.name, institution: a.institution || null, product: a.product, type: a.cash_account_type, role: a.role ?? null, useBalance: a.use_balance !== false, linked: !!a.debt_id,
        status: a.status || null, problem: a.problem || null, balance: a.balance ?? null, balanceAt: a.balance_at || null,
      })),
    });
  } catch (err) {
    console.error('Status error:', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
}

// Diagnostic: how the feed's lines were paired with the statement lines already held. Logs how many pairs carry the
// same wording, how many days the feed's date sits from the statement's, and every pair whose wording differs (a
// different payment of the same amount that took the statement line's place).
async function logPairing(sb, userId, list) {
  const txs = Array.isArray(list) ? list : [];
  const { data: held } = await sb.from('ob_transactions').select('transaction_date, description, amount, feed_twin_id').eq('user_id', userId).not('feed_twin_id', 'is', null);
  const norm = (v) => String(v || '').toLowerCase().replace(/s+/g, ' ').trim();
  const offsets = {};
  const crossed = [];
  let same = 0;
  let missing = 0;
  for (const h of held || []) {
    const x = txs.find((t) => 'lf:' + t.id === h.feed_twin_id);
    if (!x) { missing++; continue; }
    const off = Math.round((Date.parse(String(x.date).slice(0, 10)) - Date.parse(h.transaction_date)) / 864e5);
    if (norm(x.description) === norm(h.description)) { same++; offsets[off] = (offsets[off] || 0) + 1; }
    else crossed.push({ statement: [h.transaction_date, h.description, Number(h.amount)], feed: [String(x.date).slice(0, 10), x.description, x.amount] });
  }
  console.log('LF pairing ' + JSON.stringify({ same, offsets, missing, crossed }));
}

function httpError(statusCode, message) {
  const e = new Error(message);
  e.statusCode = statusCode;
  return e;
}

// One feed for the household: bank lines are stored under the login that connected it, and a second connection under
// the other login would bring every payment in twice.
async function ownConnection(sb, userId) {
  const { data: all } = await sb.from('ob_connections').select('user_id, institution_id, status, accounts');
  if ((all || []).some((c) => c.user_id !== userId)) throw httpError(409, 'The bank feed is already connected under the other login. It only needs connecting once for the household.');
  return (all || []).find((c) => c.user_id === userId) || null;
}

async function listForSetup(sb, userId) {
  if (!lfConfigured()) throw httpError(400, 'The Lunch Flow key is not in Vercel yet (LUNCHFLOW_API_KEY), or the site has not been redeployed since it was added.');
  const existing = await ownConnection(sb, userId);
  const list = await lfAccounts();
  if (!list.ok) throw httpError(502, list.problem);
  const saved = existing?.institution_id === 'lunchflow' && Array.isArray(existing.accounts) ? existing.accounts : [];
  const { data: debts } = await sb.from('budget_debts').select('id, name, balance, ob_account_uid').eq('is_active', true).order('sort_order');
  // Each account's balance and its two latest booked lines, read now and only shown: banks can name accounts
  // "Account 1", "Account 2", and these are then what tells the household which is which. Anything that cannot be
  // read is left blank; nothing here is stored.
  const today = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 21 * 864e5).toISOString().slice(0, 10);
  const seen = await Promise.all(list.accounts.map(async (a) => {
    const id = encodeURIComponent(a.uid);
    const [b, t] = await Promise.all([lf(`/accounts/${id}/balance`), lf(`/accounts/${id}/transactions?from=${from}&to=${today}`)]);
    const amount = Number(b.body?.balance?.amount);
    if (t.ok && saved.find((x) => x.uid === a.uid)?.role === 'current') await logPairing(sb, userId, t.body?.transactions);
    const recent = (t.ok && Array.isArray(t.body?.transactions) ? t.body.transactions : [])
      .filter((x) => x && !x.isPending && /^\d{4}-\d{2}-\d{2}/.test(String(x.date || '')) && Number.isFinite(Number(x.amount)))
      .sort((x, y) => String(y.date).localeCompare(String(x.date)))
      .slice(0, 2)
      .map((x) => ({ date: String(x.date).slice(0, 10), description: (String(x.description || x.merchant || '').replace(/\s+/g, ' ').trim() || 'Unknown').slice(0, 60), amount: Number(x.amount) }));
    return { balance: b.ok && Number.isFinite(amount) ? amount : null, recent };
  }));
  const accounts = list.accounts.map((a, i) => {
    const was = saved.find((s) => s.uid === a.uid);
    const linked = (debts || []).find((d) => d.ob_account_uid === a.uid);
    const guess = guessRole(a);
    // A card is only suggested for a debt when one debt's name plainly fits best; otherwise the household picks.
    const words = (s) => String(s || '').toLowerCase().replace(/\bamex\b/g, 'american express').split(/[^a-z]+/).filter((w) => w.length > 3 && !['card', 'credit', 'account', 'bank'].includes(w));
    const text = `${a.institution || ''} ${a.name || ''}`.toLowerCase();
    const scored = (debts || []).map((d) => ({ d, n: words(d.name).filter((w) => text.includes(w)).length })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n);
    const byName = scored.length && (scored.length === 1 || scored[0].n > scored[1].n) ? [scored[0].d] : [];
    return {
      ...a,
      balance: seen[i].balance,
      recent: seen[i].recent,
      useBalance: was ? was.use_balance !== false : true,
      role: was?.role || (linked ? 'card' : guess),
      guessed: !was?.role && !linked && !!guess,
      debtId: linked?.id || (!was?.role && guess === 'card' && byName.length === 1 ? byName[0].id : null),
    };
  });
  return { accounts, debts: (debts || []).map((d) => ({ id: d.id, name: d.name, balance: d.balance == null ? null : Number(d.balance) })) };
}

async function saveSetup(sb, userId, chosen) {
  if (!lfConfigured()) throw httpError(400, 'The Lunch Flow key is not in Vercel yet (LUNCHFLOW_API_KEY).');
  if (!Array.isArray(chosen) || !chosen.length) throw httpError(400, 'accounts required');
  const existing = await ownConnection(sb, userId);
  if (existing && existing.institution_id !== 'lunchflow' && existing.status === 'connected') throw httpError(409, 'Another bank connection is active. Disconnect it first.');
  const list = await lfAccounts(); // names and ids come from Lunch Flow, never from the page
  if (!list.ok) throw httpError(502, list.problem);

  const saved = existing?.institution_id === 'lunchflow' && Array.isArray(existing.accounts) ? existing.accounts : [];
  const { data: debts } = await sb.from('budget_debts').select('id').eq('is_active', true);
  const debtIds = new Set((debts || []).map((d) => d.id));
  const usedDebts = new Set();
  const details = [];
  for (const a of list.accounts) {
    const pick = chosen.find((c) => String(c.uid) === a.uid);
    const role = ['current', 'card', 'ignore'].includes(pick?.role) ? pick.role : '';
    if (!role) throw httpError(400, 'Choose what "' + (a.name || a.institution || a.uid) + '" is before saving.');
    const debtId = role === 'card' && pick.debtId != null && pick.debtId !== '' ? Number(pick.debtId) : null;
    if (debtId != null) {
      if (!debtIds.has(debtId)) throw httpError(400, 'Unknown card on the Plan tab for "' + (a.name || a.uid) + '".');
      if (usedDebts.has(debtId)) throw httpError(400, 'Two accounts are linked to the same card. Each card on the Plan tab takes one account.');
      usedDebts.add(debtId);
    }
    const was = saved.find((s) => s.uid === a.uid) || {};
    details.push({
      ...a,
      role,
      debt_id: debtId,
      cash_account_type: role === 'card' ? 'CARD' : role === 'current' ? 'CACC' : 'OTHR',
      use_balance: !(role === 'current' && pick.useBalance === false),
      // Kept from before: last balance, how far it has been read, and the checked sign of its amounts.
      ...(was.role === role ? { balance: was.balance ?? null, balance_at: was.balance_at || null, read_to: was.read_to || null, reverse_amounts: was.reverse_amounts ?? null } : {}),
    });
  }
  if (!details.some((d) => d.role === 'current' || d.role === 'card')) throw httpError(400, 'Mark at least one account as the current account or a card.');

  // Card links: clear the old ones for these accounts, then set the chosen ones.
  const uids = details.map((d) => d.uid);
  const { error: clearErr } = await sb.from('budget_debts').update({ ob_account_uid: null }).in('ob_account_uid', uids.concat(saved.map((s) => s.uid)));
  if (clearErr) throw clearErr;
  for (const d of details) {
    if (d.debt_id == null) continue;
    const { error } = await sb.from('budget_debts').update({ ob_account_uid: d.uid }).eq('id', d.debt_id);
    if (error) throw error;
  }

  const now = new Date().toISOString();
  const { error: upErr } = await sb.from('ob_connections').upsert({
    user_id: userId,
    institution_id: 'lunchflow',
    status: 'connected',
    account_ids: details.filter((d) => d.role !== 'ignore').map((d) => d.uid),
    accounts: details,
    consent_expiry: null,
    session_id: null,
    auth_state: null,
    last_error: null,
    updated_at: now,
  }, { onConflict: 'user_id' });
  if (upErr) throw upErr;
  return { success: true, connected: true, accounts: details.length };
}
