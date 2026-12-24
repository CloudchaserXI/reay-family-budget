import { eb, createSupabase, verifyUser, monthIdFor, ensureMonthsThrough, dropAlreadyHeld, splitOlder, allRows, chunks } from './_enablebanking.js';
import { pullLunchFlow, fileCardPayments } from './_lunchflow.js';
import { categoriseTransactions } from './_categorise.js';
import { fileGoalPayments } from './_decide.js';

// Pulls the bank feed for every connected user: transactions from the current account and from the cards (a purchase
// on a card is spending on a budget line like any other; the money a card receives is the other half of a Credit Card
// Payments line and is skipped), balances, card balances written onto the linked debts, then categorisation of the
// new lines.
// The feed is Lunch Flow (connection.institution_id 'lunchflow'); the older Enable Banking path is kept below for a
// connection made that way. Statement (CSV) import stays as the permanent fallback and the two never double up.
// Called by the daily Vercel cron (Authorization: Bearer CRON_SECRET) or by the signed-in user ("Pull now":
// Authorization: Bearer <supabase token>), which only ever pulls that user's own connection.
export default async function handler(req, res) {
  try {
    const sb = await createSupabase();
    const cronSecret = process.env.CRON_SECRET;
    const isCron = !!cronSecret && (req.headers.authorization === `Bearer ${cronSecret}` || req.headers['x-cron-secret'] === cronSecret);
    let userIds = [];
    if (isCron) {
      const { data: connections } = await sb.from('ob_connections').select('user_id').eq('status', 'connected');
      userIds = (connections || []).map((c) => c.user_id);
    } else {
      const userId = await verifyUser(sb, req);
      if (!userId) return res.status(401).json({ error: 'Unauthorized' });
      userIds = [userId];
    }

    const { data: months } = await sb.from('budget_months').select('id, month_label, month_date, start_date').order('month_date', { ascending: true });
    const report = { usersProcessed: userIds.length, totalPulled: 0, totalCategorized: 0, byRule: 0, heldAlready: 0, balances: 0, cardsUpdated: 0, cardLines: 0, cardPaymentsSkipped: 0, goalPaymentsFiled: 0, rateLimited: [], expired: false, problems: [], unassigned: 0, signCheck: null, feedError: null };

    for (const userId of userIds) {
      const { data: connection } = await sb.from('ob_connections').select('*').eq('user_id', userId).maybeSingle();
      if (!connection || connection.status !== 'connected') continue;

      // From where: three days before the last pull, or on the first pull from three days before the newest line already
      // held (from CSV imports) so the feed takes over without re-pulling 90 days; never more than 89 days back.
      let fromDate;
      if (connection.last_pull_at) {
        fromDate = new Date(new Date(connection.last_pull_at).getTime() - 3 * 864e5).toISOString().slice(0, 10);
      } else {
        const { data: newestRow } = await sb.from('ob_transactions').select('transaction_date').eq('user_id', userId).order('transaction_date', { ascending: false }).limit(1).maybeSingle();
        const floor = new Date(Date.now() - 89 * 864e5).toISOString().slice(0, 10);
        const fromHeld = newestRow?.transaction_date ? new Date(new Date(newestRow.transaction_date + 'T00:00:00Z').getTime() - 3 * 864e5).toISOString().slice(0, 10) : floor;
        fromDate = fromHeld > floor ? fromHeld : floor;
      }

      let allTransactions = [];
      let cardUids = new Set();
      let readDetails = null;
      if (connection.institution_id === 'lunchflow') {
        // A card is read from the start of the budget month in progress the first time, so that month is whole.
        const today = new Date().toISOString().slice(0, 10);
        const current = [...(months || [])].reverse().find((m) => (m.start_date || m.month_date) <= today);
        const feed = await pullLunchFlow(sb, connection, { userId, fromDefault: fromDate, cardFrom: current ? current.start_date || current.month_date : fromDate });
        cardUids = new Set((feed.details || []).filter((a) => a.role === 'card').map((a) => String(a.uid)));
        report.balances += feed.balances;
        report.cardsUpdated += feed.cardsUpdated;
        report.problems.push(...feed.problems);
        report.unassigned += feed.unassigned;
        if (feed.signCheck) report.signCheck = feed.signCheck;
        // How far each account has been read is recorded only once its lines are stored (below): if saving fails, the next
        // pull asks for them again.
        readDetails = feed.details;
        await sb.from('ob_connections').update({ accounts: withOldMarks(feed.details, connection.accounts), last_error: feed.keyProblem || (feed.problems.length ? feed.problems.join(' · ') : null), updated_at: new Date().toISOString() }).eq('user_id', userId);
        if (feed.keyProblem) { report.feedError = feed.keyProblem; continue; }
        allTransactions = feed.transactions;
        fromDate = feed.fromDate;
      } else {
        const feed = await pullEnableBanking(sb, connection, { userId, fromDate, report });
        await sb.from('ob_connections').update({ accounts: feed.details, ...(feed.accessExpired ? { status: 'expired' } : {}) }).eq('user_id', userId);
        if (feed.accessExpired) { report.expired = true; continue; }
        allTransactions = feed.transactions;
      }

      // Lines already held from a CSV import (same wording and amount within 4 days, used once each) are not stored again.
      // Card lines are never in a current-account statement, so they are not compared with one.
      const cardRows = allTransactions.filter((t) => cardUids.has(String(t.account_id)));
      const currentRows = allTransactions.filter((t) => !cardUids.has(String(t.account_id)));
      const kept = await dropAlreadyHeld(sb, userId, currentRows, { fromDate, otherSource: 'csv' });
      report.heldAlready += currentRows.length - kept.length;
      allTransactions = kept.concat(cardRows);
      const newest = allTransactions.reduce((m, t) => (t.transaction_date > m ? t.transaction_date : m), '');
      const monthsNow = newest ? await ensureMonthsThrough(sb, newest) : months;
      allTransactions = allTransactions.filter((t) => monthIdFor(monthsNow, t.transaction_date));

      if (allTransactions.length) {
        // Lines the feed delivered before come back in the 14 days read again: they are left exactly as stored.
        const knownIds = new Set();
        for (const ids of chunks(allTransactions.map((t) => t.provider_transaction_id))) {
          const { data: known } = await sb.from('ob_transactions').select('provider_transaction_id').eq('user_id', userId).in('provider_transaction_id', ids);
          for (const k of known || []) knownIds.add(k.provider_transaction_id);
        }
        // The feed can list a payment twice under one id (two identical payments have an id each), and the database
        // refuses a batch holding the same id twice: one is kept.
        const firstOf = new Map();
        let clashes = 0;
        for (const t of allTransactions) {
          if (knownIds.has(t.provider_transaction_id)) continue;
          const first = firstOf.get(t.provider_transaction_id);
          if (!first) firstOf.set(t.provider_transaction_id, t);
          else if (first.amount !== t.amount || first.transaction_date !== t.transaction_date) clashes++;
        }
        if (clashes) report.problems.push(clashes + ' line' + (clashes === 1 ? '' : 's') + ' came with an id another payment already has, and ' + (clashes === 1 ? 'was' : 'were') + ' left out');
        const fresh = [...firstOf.values()];
        if (fresh.length) {
          let upsertError = null;
          for (const part of chunks(fresh, 500)) {
            const { error, data: saved } = await sb.from('ob_transactions').upsert(part, { onConflict: 'user_id,provider_transaction_id' }).select('id');
            if (error) { upsertError = error; break; }
            report.totalPulled += saved?.length || 0;
          }
          if (upsertError) { console.error('Error saving transactions:', upsertError); report.problems.push('Could not save the new lines: ' + upsertError.message); continue; }
          report.cardLines += fresh.filter((t) => cardUids.has(String(t.account_id))).length;
        }
      }
      // Bank side done: move the pull window forward even if categorisation fails.
      await sb.from('ob_connections').update({ last_pull_at: new Date().toISOString(), ...(readDetails ? { accounts: readDetails } : {}) }).eq('user_id', userId);

      const mappedRows = await allRows(() => sb.from('ob_transaction_mappings').select('transaction_id').eq('user_id', userId).order('id'));
      const mappedIds = new Set((mappedRows || []).map((r) => r.transaction_id));
      const userTxs = await allRows(() => sb.from('ob_transactions').select('id, description, amount, currency, transaction_date, account_id').eq('user_id', userId).order('transaction_date', { ascending: true }).order('id'));
      // Older months are matched from the page, one at a time.
      const { live: waiting } = await splitOlder(sb, (userTxs || []).filter((t) => !mappedIds.has(t.id)), monthsNow);
      const unmapped = await fileCardPayments(sb, { userId, transactions: waiting, months: monthsNow, cardUids });
      report.cardPaymentsSkipped += waiting.length - unmapped.length;
      if (!unmapped.length) continue;
      const { data: items } = await sb.from('budget_items').select('id, name, category_id, is_holiday').eq('is_active', true);
      if (!items?.length || !monthsNow?.length) continue;
      // Capped per request so a long first pull cannot run out of time; the page's "Finish matching" does the rest.
      const result = await categoriseTransactions(sb, { transactions: unmapped, items, months: monthsNow, userId }, { maxBatches: 6 });
      report.totalCategorized += result.autoConfirmed;
      report.byRule += result.byRule || 0;
      for (const e of result.errors) console.error('Categorise:', e);
    }

    // Transfers that pay this month's goal instalments, filed by rule as savings, are filed against them instead.
    for (const userId of userIds) {
      try { report.goalPaymentsFiled += await fileGoalPayments(sb, userId); } catch (e) { console.error('Goal payments:', e.message); }
    }

    console.log('Pull ' + JSON.stringify(report));
    res.json({ success: true, ...report });
  } catch (err) {
    console.error('Pull error:', err.message);
    res.status(500).json({ error: err.message });
  }
}

// The accounts as just read, but with the old notes of how far each has been read.
function withOldMarks(details, saved) {
  const old = new Map((Array.isArray(saved) ? saved : []).map((a) => [a.uid, a]));
  return details.map((a) => {
    const out = { ...a };
    for (const k of ['read_to', 'read_start', 'backfill_from', 'backfilled_from', 'backfill_earliest', 'backfill_failed']) {
      const v = old.get(a.uid)?.[k];
      if (v === undefined) delete out[k]; else out[k] = v;
    }
    return out;
  });
}

// Enable Banking (not used for the UK accounts: it has no Lloyds, Amex or Barclaycard). Kept for a connection made
// through it. Which accounts are cards comes from the account details stored at connection time.
async function pullEnableBanking(sb, connection, { userId, fromDate, report }) {
  const details = Array.isArray(connection.accounts) ? connection.accounts : [];
  const typeOf = (uid) => details.find((a) => a.uid === uid)?.cash_account_type || null;
  const accountIds = connection.account_ids || [];
  const transactions = [];
  let accessExpired = false;
  const newDetails = details.map((a) => ({ ...a }));

  for (const accountId of accountIds) {
    const isCard = typeOf(accountId) === 'CARD';
    if (!isCard) {
      let continuationKey = null;
      let guard = 0;
      do {
        const qs = new URLSearchParams({ date_from: fromDate });
        if (continuationKey) qs.set('continuation_key', continuationKey);
        const r = await eb(`/accounts/${accountId}/transactions?${qs.toString()}`, { method: 'GET' });
        if (!r.ok) {
          const summary = JSON.stringify(r.body || {});
          if (r.status === 429 || /RATE_LIMIT/i.test(summary)) report.rateLimited.push(accountId);
          else if (r.status === 401 || r.status === 403 || /expired|consent|session/i.test(summary)) accessExpired = true;
          console.error(`Transactions ${accountId}: ${r.status} ${summary}`);
          break;
        }
        for (const tx of r.body?.transactions || []) {
          if (tx.status && tx.status !== 'BOOK') continue; // booked only; pending lines change
          const rawAmount = parseFloat(tx.transaction_amount?.amount);
          if (Number.isNaN(rawAmount)) continue;
          const signed = tx.credit_debit_indicator === 'DBIT' ? -Math.abs(rawAmount) : Math.abs(rawAmount);
          const description = (Array.isArray(tx.remittance_information) ? tx.remittance_information.join(' ').trim() : tx.remittance_information || '') || tx.creditor?.name || tx.debtor?.name || tx.additional_information || 'Unknown';
          const date = (tx.booking_date || tx.value_date || tx.transaction_date || '').split('T')[0];
          const provId = tx.entry_reference || tx.transaction_id || `${accountId}:${date}:${signed}:${description}`.slice(0, 255);
          transactions.push({ user_id: userId, provider_transaction_id: provId, account_id: accountId, transaction_date: date, description, amount: signed, currency: tx.transaction_amount?.currency || 'GBP' });
        }
        continuationKey = r.body?.continuation_key || null; // keep going while a key comes back, even on an empty page
        guard += 1;
      } while (continuationKey && guard < 20);
    }
    if (accessExpired) break;

    // Balance for every account. Cards: the amount owed, preferring balances that include pending spending.
    const b = await eb(`/accounts/${accountId}/balances`, { method: 'GET' });
    if (b.ok && Array.isArray(b.body?.balances) && b.body.balances.length) {
      const order = isCard ? ['XPCD', 'ITBD', 'CLBD', 'OPBD', 'OTHR'] : ['ITAV', 'XPCD', 'CLAV', 'ITBD', 'CLBD'];
      const pick = order.map((t) => b.body.balances.find((x) => x.balance_type === t)).find(Boolean) || b.body.balances[0];
      const amount = parseFloat(pick.balance_amount?.amount);
      if (Number.isFinite(amount)) {
        report.balances++;
        const entry = newDetails.find((a) => a.uid === accountId);
        const bal = { balance: amount, balance_type: pick.balance_type, balance_at: pick.last_change_date_time || pick.reference_date || new Date().toISOString() };
        if (entry) Object.assign(entry, bal); else newDetails.push({ uid: accountId, ...bal });
        if (isCard) {
          const { data: updated } = await sb.from('budget_debts').update({ balance: Math.round(Math.abs(amount) * 100) / 100, updated_at: new Date().toISOString() }).eq('ob_account_uid', accountId).select('id');
          report.cardsUpdated += (updated || []).length;
        }
      }
    } else if (!b.ok) {
      if (b.status === 429) report.rateLimited.push(accountId);
      console.error(`Balances ${accountId}: ${b.status} ${JSON.stringify(b.body || {})}`);
    }
  }
  return { transactions, details: newDetails, accessExpired };
}
