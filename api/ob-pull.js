import { eb, createSupabase, monthIdFor, ensureMonthsThrough, crossSourceKeys, crossSourceKey } from './_enablebanking.js';
import { categoriseTransactions } from './_categorise.js';

// Pulls transactions from Enable Banking for every connected user, stores them,
// triggers AI categorisation, and rolls confirmed amounts into month_actuals.
// Called by the daily Vercel cron (Bearer CRON_SECRET) or on-demand with { userId }.
export default async function handler(req, res) {
  try {
    // Vercel Cron calls this with GET + "Authorization: Bearer <CRON_SECRET>".
    // On-demand calls pass { userId } (POST) or ?userId= (GET).
    const cronSecret = process.env.CRON_SECRET;
    const isCron =
      (cronSecret && req.headers.authorization === `Bearer ${cronSecret}`) ||
      (cronSecret && req.headers['x-cron-secret'] === cronSecret);
    const onDemandUserId = req.body?.userId || req.query?.userId;
    if (!isCron && !onDemandUserId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const sb = await createSupabase();
    const { data: months } = await sb
      .from('budget_months')
      .select('id, month_label, month_date, start_date')
      .order('month_date', { ascending: true });

    let userIds = [];
    if (onDemandUserId) {
      userIds = [onDemandUserId];
    } else {
      const { data: connections } = await sb
        .from('ob_connections')
        .select('user_id')
        .eq('status', 'connected');
      userIds = connections?.map((c) => c.user_id) || [];
    }

    let totalPulled = 0;
    let totalCategorized = 0;

    for (const userId of userIds) {
      const { data: connection } = await sb
        .from('ob_connections')
        .select('*')
        .eq('user_id', userId)
        .single();

      if (!connection) continue;

      const accountIds = connection.account_ids || [];
      // Enable Banking date_from expects a plain YYYY-MM-DD date.
      const fromDate = (connection.last_pull_at
        ? new Date(connection.last_pull_at)
        : new Date(Date.now() - 89 * 24 * 60 * 60 * 1000)
      )
        .toISOString()
        .split('T')[0];

      let allTransactions = [];
      let accessExpired = false;

      for (const accountId of accountIds) {
        // Transactions are paginated via continuation_key; loop until exhausted.
        let continuationKey = null;
        let guard = 0;
        do {
          const qs = new URLSearchParams({ date_from: fromDate });
          if (continuationKey) qs.set('continuation_key', continuationKey);
          const r = await eb(`/accounts/${accountId}/transactions?${qs.toString()}`, { method: 'GET' });

          if (!r.ok) {
            const summary = JSON.stringify(r.body || {});
            // Consent/session expired -> flag the connection for re-consent.
            if (r.status === 401 || r.status === 403 || /expired|invalid|consent|session/i.test(summary)) {
              accessExpired = true;
              console.log(`Access expired for user ${userId} account ${accountId}`);
            } else {
              // 429 = rate limited (free tier allows a few pulls/account/day). Skip.
              console.error(`Failed to fetch transactions for ${accountId}: ${r.status} ${summary}`);
            }
            break;
          }

          for (const tx of r.body?.transactions || []) {
            // Booked only, to match the previous behaviour (skip pending entries).
            if (tx.status && tx.status !== 'BOOK') continue;
            const rawAmount = parseFloat(tx.transaction_amount?.amount);
            if (Number.isNaN(rawAmount)) continue;
            // Enable Banking returns a positive amount + a direction indicator;
            // store debits as negative so Math.abs() spend logic stays correct.
            const signed = tx.credit_debit_indicator === 'DBIT' ? -Math.abs(rawAmount) : Math.abs(rawAmount);
            const description =
              (Array.isArray(tx.remittance_information)
                ? tx.remittance_information.join(' ').trim()
                : tx.remittance_information || '') ||
              tx.creditor?.name ||
              tx.debtor?.name ||
              tx.additional_information ||
              'Unknown';
            const date = (tx.booking_date || tx.value_date || tx.transaction_date || '').split('T')[0];
            // Prefer a bank-stable id; fall back to a deterministic composite so
            // re-pulls dedupe via the (user_id, provider_transaction_id) unique key.
            const provId =
              tx.entry_reference ||
              tx.transaction_id ||
              `${accountId}:${date}:${signed}:${description}`.slice(0, 255);

            allTransactions.push({
              user_id: userId,
              provider_transaction_id: provId,
              account_id: accountId,
              transaction_date: date,
              description,
              amount: signed,
              currency: tx.transaction_amount?.currency || 'GBP',
            });
          }

          continuationKey = r.body?.continuation_key || null;
          guard += 1;
        } while (continuationKey && guard < 20);

        if (accessExpired) break;
      }

      if (accessExpired) {
        await sb.from('ob_connections').update({ status: 'expired' }).eq('user_id', userId);
      }

      // Lines already imported from a statement CSV must not be stored twice.
      const csvKeys = await crossSourceKeys(sb, userId, { excludePrefix: null, fromDate });
      const before = allTransactions.length;
      allTransactions = allTransactions.filter((t) => !csvKeys.has(crossSourceKey(t.transaction_date, t.amount, t.description)));
      if (before !== allTransactions.length) console.log(`Skipped ${before - allTransactions.length} lines already held from a CSV import`);
      // Create months forward as far as the newest line, then drop pre-history.
      const newest = allTransactions.reduce((m, t) => (t.transaction_date > m ? t.transaction_date : m), '');
      const monthsNow = newest ? await ensureMonthsThrough(sb, newest) : months;
      allTransactions = allTransactions.filter((t) => monthIdFor(monthsNow, t.transaction_date));
      if (allTransactions.length === 0) continue;

      const { error: upsertError, data: savedTransactions } = await sb
        .from('ob_transactions')
        .upsert(allTransactions, { onConflict: 'user_id,provider_transaction_id' })
        .select('id');

      if (upsertError) {
        console.error('Error saving transactions:', upsertError);
        continue;
      }
      totalPulled += savedTransactions?.length || 0;

      // Bank side is done: move the pull window forward even if categorisation fails.
      await sb
        .from('ob_connections')
        .update({ last_pull_at: new Date().toISOString() })
        .eq('user_id', userId);

      // Find transactions that have no mapping yet, ready for AI categorisation.
      // (PostgREST filters cannot take a sub-select, so diff the two id sets here.)
      const { data: mappedRows } = await sb
        .from('ob_transaction_mappings')
        .select('transaction_id')
        .eq('user_id', userId);
      const mappedIds = new Set((mappedRows || []).map((r) => r.transaction_id));
      const { data: userTxs } = await sb
        .from('ob_transactions')
        .select('id, description, amount, currency, transaction_date')
        .eq('user_id', userId)
        .order('transaction_date', { ascending: true });
      const unmappedTxs = (userTxs || []).filter((t) => !mappedIds.has(t.id));
      if (unmappedTxs.length === 0) continue;

      const { data: items } = await sb.from('budget_items').select('id, name, category_id').eq('is_active', true);
      if (!items?.length || !months?.length) continue;

      // Stores the mappings and rolls auto-confirmed ones into month_actuals once.
      const result = await categoriseTransactions(sb, { transactions: unmappedTxs, items, months, userId });
      totalCategorized += result.autoConfirmed;
      for (const e of result.errors) console.error('Categorise:', e);
    }

    res.json({ success: true, usersProcessed: userIds.length, totalPulled, totalCategorized });
  } catch (err) {
    console.error('Pull error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
