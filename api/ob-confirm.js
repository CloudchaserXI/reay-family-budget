import { createSupabase, verifyUser, adjustActual, syncIncomeBudget } from './_enablebanking.js';
import { learnRule, normaliseDescription } from './_categorise.js';

// Confirms, re-assigns or ignores the mapping of one bank transaction to a
// budget line, and keeps month_actuals in step with that decision.
// POST { mappingId, itemId?, confirmed?, ignored? }  (Authorization: Bearer <supabase access token>)
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    // Accept both camelCase and snake_case (the page historically sent mapping_id).
    const body = req.body || {};
    const mappingId = body.mappingId ?? body.mapping_id;
    const itemId = body.itemId !== undefined ? body.itemId : body.item_id;
    const { confirmed, ignored } = body;
    if (!mappingId) return res.status(400).json({ error: 'mappingId required' });

    const { data: mapping } = await sb
      .from('ob_transaction_mappings')
      .select('*')
      .eq('id', mappingId)
      .eq('user_id', userId)
      .single();
    if (!mapping) return res.status(404).json({ error: 'Mapping not found' });

    const { data: tx } = await sb
      .from('ob_transactions')
      .select('amount, description')
      .eq('id', mapping.transaction_id)
      .single();
    const amount = Math.abs(parseFloat(tx?.amount) || 0);

    const next = {
      confirmed: confirmed !== undefined ? !!confirmed : !!mapping.confirmed,
      ignored: ignored !== undefined ? !!ignored : !!mapping.ignored,
      item_id: itemId !== undefined ? itemId : mapping.item_id,
      updated_at: new Date().toISOString(),
    };

    const { error: updateError } = await sb
      .from('ob_transaction_mappings')
      .update(next)
      .eq('id', mappingId);
    if (updateError) throw updateError;

    // A transaction counts towards a line's actual spend only while it is
    // confirmed, not ignored, and assigned to a line. Move the amount between
    // lines when that changes, so repeated calls never double count.
    const wasCounted = mapping.confirmed && !mapping.ignored && mapping.item_id;
    const nowCounted = next.confirmed && !next.ignored && next.item_id;
    const moved = mapping.item_id !== next.item_id;

    if (wasCounted && (!nowCounted || moved)) {
      await adjustActual(sb, mapping.month_id, mapping.item_id, -amount);
    }
    if (nowCounted && (!wasCounted || moved)) {
      await adjustActual(sb, mapping.month_id, next.item_id, amount);
    }
    // Income lines: the month's budget follows what actually arrived.
    if (wasCounted) await syncIncomeBudget(sb, mapping.month_id, mapping.item_id);
    if (nowCounted) await syncIncomeBudget(sb, mapping.month_id, next.item_id);

    // Learn from the decision so the same payee never needs review again.
    // (Undoing a confirmation does not create a rule.)
    if (body.learn !== false && tx?.description) {
      if (nowCounted) await learnRule(sb, { description: tx.description, itemId: next.item_id, action: 'map', source: 'confirm' });
      else if (next.ignored) await learnRule(sb, { description: tx.description, action: 'ignore', source: 'skip' });
      else if (wasCounted) await sb.from('ob_descriptor_rules').delete().eq('pattern', normaliseDescription(tx.description)); // undo
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Confirm error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
