import { createSupabase, verifyUser } from './_enablebanking.js';

// Confirms the (possibly edited) plan for a budget month and carries it out:
// budget changes become that month's overrides, goal allocations are added to
// the goals, debt payments come off the balances. The plan is stored as
// confirmed and becomes read-only in the app.
// POST { monthId, plan }  Authorization: Bearer <supabase token>
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    const { monthId, plan } = req.body || {};
    if (!monthId || !plan || typeof plan !== 'object') return res.status(400).json({ error: 'monthId and plan required' });

    const { data: row } = await sb.from('month_plans').select('id, status').eq('month_id', monthId).maybeSingle();
    if (!row) return res.status(404).json({ error: 'No plan exists for this month. Generate one first.' });
    if (row.status === 'confirmed') return res.status(409).json({ error: 'This month\'s plan is already confirmed.' });

    const num = (v) => {
      const n = parseFloat(v);
      return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
    };
    const applied = { budget_changes: 0, goals: 0, debts: 0 };

    // Budget overrides for the plan month.
    const { data: items } = await sb.from('budget_items').select('id');
    const validItems = new Set((items || []).map((i) => i.id));
    for (const ch of plan.budget_changes || []) {
      const proposed = num(ch.proposed);
      if (!validItems.has(ch.item_id) || proposed < 0 || ch.skip) continue;
      const { error } = await sb
        .from('month_budgets')
        .upsert({ month_id: monthId, item_id: ch.item_id, budget_amount: proposed }, { onConflict: 'month_id,item_id' });
      if (error) throw error;
      applied.budget_changes++;
    }

    // Goal contributions.
    for (const g of plan.goals || []) {
      const amount = num(g.allocate);
      if (!g.goal_id || amount <= 0) continue;
      const { data: goal } = await sb.from('budget_goals').select('current_amount').eq('id', g.goal_id).maybeSingle();
      if (!goal) continue;
      const { error } = await sb
        .from('budget_goals')
        .update({ current_amount: num(goal.current_amount) + amount })
        .eq('id', g.goal_id);
      if (error) throw error;
      applied.goals++;
    }

    // Debt repayments.
    for (const d of plan.debt || []) {
      const amount = num(d.pay);
      if (!d.debt_id || amount <= 0) continue;
      const { data: debt } = await sb.from('budget_debts').select('balance').eq('id', d.debt_id).maybeSingle();
      if (!debt) continue;
      const { error } = await sb
        .from('budget_debts')
        .update({ balance: Math.max(0, num(debt.balance) - amount), updated_at: new Date().toISOString() })
        .eq('id', d.debt_id);
      if (error) throw error;
      applied.debts++;
    }

    const now = new Date().toISOString();
    const { error: planError } = await sb
      .from('month_plans')
      .update({ plan, status: 'confirmed', confirmed_at: now, updated_at: now })
      .eq('id', row.id);
    if (planError) throw planError;

    res.json({ success: true, applied, confirmed_at: now });
  } catch (err) {
    console.error('Plan confirm error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
