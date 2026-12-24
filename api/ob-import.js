import { createSupabase, verifyUser, monthIdFor, ensureMonthsThrough, dropAlreadyHeld, allRows, splitOlder } from './_enablebanking.js';
import { parseStatementCsv } from './_statement.js';
import { categoriseTransactions } from './_categorise.js';
import { fileCardPayments, cardUidsFor } from './_lunchflow.js';
import { fileGoalPayments } from './_decide.js';

// Imports a bank statement CSV (Lloyds Banking Group export: Lloyds, Halifax, Bank of Scotland) for the signed-in user:
// parse → drop lines before the chosen cut-off or before the first budget
// month → insert new transactions (known ones are skipped, so overlapping
// exports are safe) → categorise anything from this file that has no mapping yet.
// POST { csv, filename?, ignoreBefore? (YYYY-MM-DD) }  Authorization: Bearer <supabase token>
// POST { continueMatching: true } matches whatever still has no mapping in the months in use (no file needed); with
// historyMonth it matches that one older month instead.
// Each request categorises at most MAX_BATCHES × 20 rows and reports `remaining`;
// the page keeps calling until it is 0, so a long statement cannot hit the
// function time limit or be lost when the tab is left.
const MAX_BATCHES = 6;
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    const { csv, filename, ignoreBefore, continueMatching, historyMonth } = req.body || {};
    if (continueMatching) return res.json(await matchRemaining(sb, userId, historyMonth ? Number(historyMonth) : null));
    if (!csv || typeof csv !== 'string') return res.status(400).json({ error: 'csv text required' });
    if (csv.length > 3_000_000) return res.status(413).json({ error: 'File too large (3 MB limit)' });
    const cutoff = /^\d{4}-\d{2}-\d{2}$/.test(ignoreBefore || '') ? ignoreBefore : null;

    const parsed = parseStatementCsv(csv);
    if (parsed.rows.length === 0) {
      return res.status(400).json({ error: parsed.errors[0] || 'No transactions found in file', warnings: parsed.errors });
    }

    // Create budget months forward as far as the newest line in the file.
    const newest = parsed.rows.reduce((m, r) => (r.date > m ? r.date : m), '');
    const months = await ensureMonthsThrough(sb, newest);
    if (!months?.length) return res.status(400).json({ error: 'No budget months exist yet. Add a month first.' });

    let skipped = 0;
    const inRange = parsed.rows.filter((r) => {
      if ((cutoff && r.date < cutoff) || !monthIdFor(months, r.date)) {
        skipped++;
        return false;
      }
      return true;
    });
    // Lines the bank feed has already delivered must not be stored twice (matched on wording, amount and date, each once).
    const rows = await dropAlreadyHeld(sb, userId, inRange, { fromDate: cutoff || null, otherSource: 'api', dateOf: (r) => r.date, amountOf: (r) => r.amount });
    const heldByApi = inRange.length - rows.length;

    const summary = {
      filename: filename || null,
      parsed: parsed.rows.length,
      skipped,
      ignoreBefore: cutoff,
      imported: 0,
      duplicates: heldByApi,
      toCategorise: 0,
      mapped: 0,
      autoConfirmed: 0,
      byRule: 0,
      ignored: 0,
      pending: 0,
      remaining: 0,
      warnings: [...parsed.errors],
    };
    if (rows.length === 0) return res.json(summary);

    const records = rows.map((r) => ({
      user_id: userId,
      provider_transaction_id: r.id,
      account_id: r.account,
      transaction_date: r.date,
      description: r.description,
      amount: r.amount,
      currency: 'GBP',
      transaction_type: r.type || null,
    }));

    // ignoreDuplicates → ON CONFLICT DO NOTHING; only new rows come back.
    const { data: inserted, error: insertError } = await sb
      .from('ob_transactions')
      .upsert(records, { onConflict: 'user_id,provider_transaction_id', ignoreDuplicates: true })
      .select('id');
    if (insertError) throw insertError;
    summary.imported = inserted?.length || 0;
    summary.duplicates = heldByApi + (rows.length - summary.imported);

    // Everything from this file (new or previously imported) that has no
    // mapping yet, so a failed earlier categorisation gets another go.
    const ids = records.map((r) => r.provider_transaction_id);
    const fileTxs = [];
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await sb
        .from('ob_transactions')
        .select('id, description, amount, currency, transaction_date, account_id')
        .eq('user_id', userId)
        .in('provider_transaction_id', ids.slice(i, i + 200));
      if (error) throw error;
      fileTxs.push(...(data || []));
    }
    const mappedRows = await allRows(() => sb.from('ob_transaction_mappings').select('transaction_id').eq('user_id', userId).order('id'));
    const mappedIds = new Set((mappedRows || []).map((m) => m.transaction_id));
    const { live } = await splitOlder(sb, fileTxs.filter((t) => !mappedIds.has(t.id)), months);
    const unmapped = live
      .sort((a, b) => (a.transaction_date < b.transaction_date ? -1 : 1));
    summary.toCategorise = unmapped.length;

    if (unmapped.length) {
      const { data: items } = await sb.from('budget_items').select('id, name, category_id, is_holiday').eq('is_active', true);
      const result = await categoriseTransactions(sb, { transactions: unmapped, items: items || [], months, userId }, { maxBatches: MAX_BATCHES });
      summary.mapped = result.mapped;
      summary.autoConfirmed = result.autoConfirmed;
      summary.byRule = result.byRule;
      summary.ignored = result.ignored;
      summary.pending = result.mapped - result.autoConfirmed - result.ignored;
      summary.remaining = result.remaining;
      summary.warnings.push(...result.errors);
    }
    summary.goalPaymentsFiled = await fileGoalPayments(sb, userId);

    res.json(summary);
  } catch (err) {
    console.error('Import error:', err.message);
    res.status(500).json({ error: err.message });
  }
}

// Categorises every transaction of the user that still has no mapping, a
// capped slice at a time. Used after an import that reported `remaining`.
async function matchRemaining(sb, userId, historyMonth = null) {
  const { data: months } = await sb
    .from('budget_months')
    .select('id, month_label, month_date, start_date')
    .order('month_date', { ascending: true });
  const mappedRows = await allRows(() => sb.from('ob_transaction_mappings').select('transaction_id').eq('user_id', userId).order('id'));
  const mappedIds = new Set((mappedRows || []).map((m) => m.transaction_id));
  const txs = await allRows(() => sb.from('ob_transactions').select('id, description, amount, currency, transaction_date, account_id').eq('user_id', userId).order('transaction_date', { ascending: true }).order('id'));
  // Money a card received is skipped, exactly as the daily pull does it.
  const { live, history } = await splitOlder(sb, (txs || []).filter((t) => !mappedIds.has(t.id) && monthIdFor(months || [], t.transaction_date)), months || []);
  const waiting = historyMonth ? history.get(historyMonth) || [] : live;
  const unmapped = await fileCardPayments(sb, { userId, transactions: waiting, months: months || [], cardUids: await cardUidsFor(sb, userId) });
  const summary = { continued: true, toCategorise: unmapped.length, mapped: 0, autoConfirmed: 0, byRule: 0, ignored: 0, pending: 0, remaining: 0, warnings: [], goalPaymentsFiled: 0 };
  if (!unmapped.length) { summary.goalPaymentsFiled = await fileGoalPayments(sb, userId); return summary; }
  const { data: items } = await sb.from('budget_items').select('id, name, category_id, is_holiday').eq('is_active', true);
  const result = await categoriseTransactions(sb, { transactions: unmapped, items: items || [], months: months || [], userId }, { maxBatches: MAX_BATCHES });
  Object.assign(summary, {
    mapped: result.mapped,
    autoConfirmed: result.autoConfirmed,
    byRule: result.byRule,
    ignored: result.ignored,
    pending: result.mapped - result.autoConfirmed - result.ignored,
    remaining: result.remaining,
    warnings: result.errors,
  });
  summary.goalPaymentsFiled = await fileGoalPayments(sb, userId);
  return summary;
}
