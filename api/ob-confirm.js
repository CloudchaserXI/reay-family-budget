import { createSupabase, verifyUser, adjustActual, syncIncomeBudget, settleFixedPeriods } from './_enablebanking.js';
import { learnRule, normaliseDescription } from './_categorise.js';

// Confirms, re-assigns or ignores the mapping of one bank transaction to a
// budget line, keeps month_actuals in step, and learns a rule from the decision.
// Kept to as few database round trips as possible: this runs once per click.
// POST { mappingId, itemId?, oneoffId?, goalId?, confirmed?, ignored?, learn? }  (Authorization: Bearer <supabase access token>)
// oneoffId files the line against a planned one-off instead of a budget line: it is then not counted in any line's
// actual (the one-off already reserves the money), the one-off is ticked paid once its bank lines cover it, and a goal
// linked to the one-off moves by the line's amount.
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const sb = await createSupabase();
    const body = req.body || {};
    const mappingId = body.mappingId ?? body.mapping_id;
    const itemId = body.itemId !== undefined ? body.itemId : body.item_id;
    const goalId = body.goalId !== undefined ? body.goalId : undefined;
    const oneoffId = body.oneoffId !== undefined ? body.oneoffId : undefined;
    const { confirmed, ignored } = body;
    if (!mappingId) return res.status(400).json({ error: 'mappingId required' });

    // Token check and the mapping (with its transaction) in parallel.
    const [userId, { data: mapping }] = await Promise.all([
      verifyUser(sb, req),
      sb.from('ob_transaction_mappings').select('*, ob_transactions(amount, description)').eq('id', mappingId).maybeSingle(),
    ]);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });
    if (!mapping || mapping.user_id !== userId) return res.status(404).json({ error: 'Mapping not found' });

    const tx = mapping.ob_transactions || {};
    const amount = Math.abs(parseFloat(tx.amount) || 0);

    const next = {
      confirmed: confirmed !== undefined ? !!confirmed : !!mapping.confirmed,
      ignored: ignored !== undefined ? !!ignored : !!mapping.ignored,
      item_id: itemId !== undefined ? itemId : mapping.item_id,
      goal_id: goalId !== undefined ? goalId : mapping.goal_id,
      oneoff_id: oneoffId !== undefined ? oneoffId : mapping.oneoff_id,
      updated_at: new Date().toISOString(),
    };
    // A line sent back to review or skipped no longer pays for anything; a line filed to a budget line likewise.
    if (!next.confirmed || next.ignored || (itemId !== undefined && itemId && oneoffId === undefined)) next.oneoff_id = null;
    if (next.oneoff_id) {
      const { data: oneoff } = await sb.from('month_oneoffs').select('id, goal_id').eq('id', next.oneoff_id).maybeSingle();
      if (!oneoff) return res.status(400).json({ error: 'That one-off no longer exists' });
      next.item_id = null; // the one-off, not a budget line, carries this money
      next.goal_id = oneoff.goal_id || null;
    } else if (mapping.oneoff_id && goalId === undefined) {
      next.goal_id = null; // the goal came from the one-off
    }

    // Which of the lines involved are Income (their month budget follows actuals)?
    const lineIds = [mapping.item_id, next.item_id].filter(Boolean);
    const [{ error: updateError }, { data: lineRows }] = await Promise.all([
      sb.from('ob_transaction_mappings').update(next).eq('id', mappingId),
      lineIds.length
        ? sb.from('budget_items').select('id, budget_categories(name)').in('id', lineIds)
        : Promise.resolve({ data: [] }),
    ]);
    if (updateError) throw updateError;
    const isIncome = (id) => (lineRows || []).some((l) => l.id === id && l.budget_categories?.name === 'Income');
    const isFixed = (id) => (lineRows || []).some((l) => l.id === id && /^fixed/i.test(l.budget_categories?.name || ''));

    // A transaction counts towards a line's actual spend only while it is
    // confirmed, not ignored, and assigned to a line. Move the amount between
    // lines when that changes, so repeated calls never double count.
    const wasCounted = mapping.confirmed && !mapping.ignored && mapping.item_id;
    const nowCounted = next.confirmed && !next.ignored && next.item_id;
    const moved = mapping.item_id !== next.item_id;

    if (wasCounted && (!nowCounted || moved)) {
      await adjustActual(sb, mapping.month_id, mapping.item_id, -amount);
      if (isIncome(mapping.item_id)) await syncIncomeBudget(sb, mapping.month_id, mapping.item_id, { knownIncome: true });
    }
    if (nowCounted && (!wasCounted || moved)) {
      await adjustActual(sb, mapping.month_id, next.item_id, amount);
      if (isIncome(next.item_id)) await syncIncomeBudget(sb, mapping.month_id, next.item_id, { knownIncome: true });
      if (isFixed(next.item_id)) await settleFixedPeriods(sb, next.item_id, mapping.month_id);
    }

    // Spent from a goal: a confirmed debit reduces that goal's saved figure once; undo or re-tag gives it back.
    const paysOneoff = next.confirmed && !next.ignored && !!next.oneoff_id;
    const shouldApply = (nowCounted || paysOneoff) && next.goal_id && (parseFloat(tx.amount) || 0) < 0;
    // Paying-off goals advance with a payment (+); saving-up goals shrink when spent from (−).
    const signFor = (g) => (g?.goal_type === 'spend' ? 1 : -1);
    if (mapping.goal_applied && (!shouldApply || mapping.goal_id !== next.goal_id)) {
      const { data: g } = await sb.from('budget_goals').select('current_amount, goal_type').eq('id', mapping.goal_id).maybeSingle();
      if (g) await sb.from('budget_goals').update({ current_amount: Math.max(0, (parseFloat(g.current_amount) || 0) - signFor(g) * amount) }).eq('id', mapping.goal_id);
      await sb.from('ob_transaction_mappings').update({ goal_applied: false }).eq('id', mappingId);
      mapping.goal_applied = false;
    }
    if (shouldApply && !mapping.goal_applied) {
      const { data: g } = await sb.from('budget_goals').select('current_amount, goal_type').eq('id', next.goal_id).maybeSingle();
      if (g) await sb.from('budget_goals').update({ current_amount: Math.max(0, (parseFloat(g.current_amount) || 0) + signFor(g) * amount) }).eq('id', next.goal_id);
      await sb.from('ob_transaction_mappings').update({ goal_applied: true }).eq('id', mappingId);
    }

    // One-offs this line was or is now paying for: tick or untick them from their bank lines.
    for (const id of new Set([mapping.oneoff_id, next.oneoff_id].filter(Boolean))) await settleOneoff(sb, id);

    // Learn from the decision so the same payee never needs review again.
    // (Undoing a confirmation removes the rule instead.)
    // A payee whose money in is always reviewed keeps its rule as it is: deciding one credit (savings or a sale)
    // must not change how money out to that payee is filed.
    let keepRule = false;
    if (parseFloat(tx.amount) > 0 && tx.description) {
      const { data: r } = await sb.from('ob_descriptor_rules').select('review_credits').eq('pattern', normaliseDescription(tx.description)).maybeSingle();
      keepRule = !!r?.review_credits;
    }
    // Paying for a one-off is a one-time decision: it teaches no rule and removes none.
    if (body.learn !== false && tx.description && !keepRule && !next.oneoff_id && !mapping.oneoff_id) {
      if (nowCounted) await learnRule(sb, { description: tx.description, itemId: next.item_id, action: 'map', source: 'confirm' });
      else if (next.ignored) await learnRule(sb, { description: tx.description, action: 'ignore', source: 'skip' });
      else if (wasCounted) await sb.from('ob_descriptor_rules').delete().eq('pattern', normaliseDescription(tx.description));
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Confirm error:', err.message);
    res.status(500).json({ error: err.message });
  }
}

// A one-off with bank lines filed against it is paid once they cover its amount, and unpaid again if they are undone.
// Its goal (if any) moves with the bank lines, so anything the manual "paid" tick applied to the goal is taken back.
async function settleOneoff(sb, id) {
  const [{ data: o }, { data: rows }] = await Promise.all([
    sb.from('month_oneoffs').select('id, amount, goal_id, paid, goal_applied').eq('id', id).maybeSingle(),
    sb.from('ob_transaction_mappings').select('ob_transactions(amount)').eq('oneoff_id', id).eq('confirmed', true).eq('ignored', false),
  ]);
  if (!o) return;
  const linked = (rows || []).reduce((s, r) => s + Math.abs(parseFloat(r.ob_transactions?.amount) || 0), 0);
  const amount = parseFloat(o.amount) || 0;
  const patch = { paid: linked > 0 && linked >= amount - 0.5 };
  if (linked > 0 && o.goal_applied && o.goal_id) {
    const { data: g } = await sb.from('budget_goals').select('current_amount, goal_type').eq('id', o.goal_id).maybeSingle();
    if (g) await sb.from('budget_goals').update({ current_amount: Math.max(0, (parseFloat(g.current_amount) || 0) - (g.goal_type === 'spend' ? 1 : -1) * amount) }).eq('id', o.goal_id);
    patch.goal_applied = false;
  }
  await sb.from('month_oneoffs').update(patch).eq('id', id);
}
