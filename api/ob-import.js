import { createSupabase, verifyUser, monthIdFor } from './_enablebanking.js';
import { parseStatementCsv } from './_statement.js';
import { categoriseTransactions } from './_categorise.js';

// Imports a bank statement CSV (Lloyds Banking Group export: Lloyds, Halifax, Bank of Scotland) for the signed-in user:
// parse → drop lines before the chosen cut-off or before the first budget
// month → insert new transactions (known ones are skipped, so overlapping
// exports are safe) → categorise anything from this file that has no mapping yet.
// POST { csv, filename?, ignoreBefore? (YYYY-MM-DD) }  Authorization: Bearer <supabase token>
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    const { csv, filename, ignoreBefore } = req.body || {};
    if (!csv || typeof csv !== 'string') return res.status(400).json({ error: 'csv text required' });
    if (csv.length > 3_000_000) return res.status(413).json({ error: 'File too large (3 MB limit)' });
    const cutoff = /^\d{4}-\d{2}-\d{2}$/.test(ignoreBefore || '') ? ignoreBefore : null;

    const parsed = parseStatementCsv(csv);
    if (parsed.rows.length === 0) {
      return res.status(400).json({ error: parsed.errors[0] || 'No transactions found in file', warnings: parsed.errors });
    }

    const { data: months } = await sb
      .from('budget_months')
      .select('id, month_label, month_date, start_date')
      .order('month_date', { ascending: true });
    if (!months?.length) return res.status(400).json({ error: 'No budget months exist yet. Add a month first.' });

    let skipped = 0;
    const rows = parsed.rows.filter((r) => {
      if ((cutoff && r.date < cutoff) || !monthIdFor(months, r.date)) {
        skipped++;
        return false;
      }
      return true;
    });

    const summary = {
      filename: filename || null,
      parsed: parsed.rows.length,
      skipped,
      ignoreBefore: cutoff,
      imported: 0,
      duplicates: 0,
      toCategorise: 0,
      mapped: 0,
      autoConfirmed: 0,
      pending: 0,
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
    summary.duplicates = rows.length - summary.imported;

    // Everything from this file (new or previously imported) that has no
    // mapping yet, so a failed earlier categorisation gets another go.
    const ids = records.map((r) => r.provider_transaction_id);
    const fileTxs = [];
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await sb
        .from('ob_transactions')
        .select('id, description, amount, currency, transaction_date')
        .eq('user_id', userId)
        .in('provider_transaction_id', ids.slice(i, i + 200));
      if (error) throw error;
      fileTxs.push(...(data || []));
    }
    const { data: mappedRows } = await sb
      .from('ob_transaction_mappings')
      .select('transaction_id')
      .eq('user_id', userId);
    const mappedIds = new Set((mappedRows || []).map((m) => m.transaction_id));
    const unmapped = fileTxs
      .filter((t) => !mappedIds.has(t.id))
      .sort((a, b) => (a.transaction_date < b.transaction_date ? -1 : 1));
    summary.toCategorise = unmapped.length;

    if (unmapped.length) {
      const { data: items } = await sb.from('budget_items').select('id, name').eq('is_active', true);
      const result = await categoriseTransactions(sb, { transactions: unmapped, items: items || [], months, userId });
      summary.mapped = result.mapped;
      summary.autoConfirmed = result.autoConfirmed;
      summary.pending = result.mapped - result.autoConfirmed;
      summary.warnings.push(...result.errors);
    }

    res.json(summary);
  } catch (err) {
    console.error('Import error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
