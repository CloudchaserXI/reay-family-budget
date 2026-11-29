import { createSupabase, verifyUser } from './_enablebanking.js';
import { generatePlan, generateCheckin } from './_plan.js';

// One route for the monthly plan (Vercel's Hobby plan allows 12 functions, so
// the three actions share an entry point).
// POST { action: 'generate' | 'checkin' | 'confirm', monthId, plan? }
// Authorization: Bearer <supabase token>
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    const { action, monthId, plan } = req.body || {};
    if (!monthId) return res.status(400).json({ error: 'monthId required' });

    if (action === 'generate') {
      const { data: existing } = await sb.from('month_plans').select('status').eq('month_id', monthId).maybeSingle();
      if (existing?.status === 'confirmed') {
        return res.status(409).json({ error: 'This month\'s plan is already confirmed. It cannot be regenerated.' });
      }
      return res.json(await generatePlan(sb, monthId));
    }

    if (action === 'checkin') {
      return res.json(await generateCheckin(sb, monthId));
    }

    if (action === 'confirm') {
      return res.json(await confirmPlan(sb, monthId, plan));
    }

    return res.status(400).json({ error: 'action must be generate, checkin or confirm' });
  } catch (err) {
    console.error('Plan error:', err.message);
    const status = err.statusCode || 500;
    res.status(status).json({ error: err.message });
  }
}

// Confirms the (possibly edited) plan and carries it out: budget changes become
// the month's overrides, goal allocations are added to the goals, debt payments
// come off the balances. The plan is stored as confirmed and locked.
async function confirmPlan(sb, monthId, plan) {
  if (!plan || typeof plan !== 'object') throw httpError(400, 'plan required');
  const { data: row } = await sb.from('month_plans').select('id, status').eq('month_id', monthId).maybeSingle();
  if (!row) throw httpError(404, 'No plan exists for this month. Generate one first.');
  if (row.status === 'confirmed') throw httpError(409, 'This month\'s plan is already confirmed.');

  const num = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  };
  const applied = { budget_changes: 0, goals: 0, debts: 0 };

  const { data: items } = await sb.from('budget_items').select('id, budget_categories(name)');
  const validItems = new Set((items || []).map((i) => i.id));
  // A changed direct debit is a new expected amount from now on, not a one-month exception.
  const fixedItems = new Set((items || []).filter((i) => /^fixed/i.test(i.budget_categories?.name || '')).map((i) => i.id));
  for (const ch of plan.budget_changes || []) {
    const proposed = num(ch.proposed);
    if (!validItems.has(ch.item_id) || proposed < 0 || ch.skip) continue;
    const { error } = await sb
      .from('month_budgets')
      .upsert({ month_id: monthId, item_id: ch.item_id, budget_amount: proposed }, { onConflict: 'month_id,item_id' });
    if (error) throw error;
    if (fixedItems.has(ch.item_id)) {
      const { error: stdErr } = await sb.from('budget_items').update({ budget_amount: proposed }).eq('id', ch.item_id);
      if (stdErr) throw stdErr;
    }
    applied.budget_changes++;
  }

  for (const g of plan.goals || []) {
    const amount = num(g.allocate);
    if (!g.goal_id || amount <= 0) continue;
    const { data: goal } = await sb.from('budget_goals').select('name, current_amount, goal_type').eq('id', g.goal_id).maybeSingle();
    if (!goal) continue;
    if (goal.goal_type === 'spend') {
      // A payment that still has to be made: becomes a one-off linked to the goal; ticking it paid advances the goal.
      const { error } = await sb.from('month_oneoffs').insert({ month_id: monthId, description: 'Payment towards ' + goal.name + ' (from the plan)', amount, goal_id: g.goal_id, paid: false });
      if (error) throw error;
    } else {
      const { error } = await sb.from('budget_goals').update({ current_amount: num(goal.current_amount) + amount }).eq('id', g.goal_id);
      if (error) throw error;
    }
    applied.goals++;
  }

  for (const d of plan.debt || []) {
    const amount = num(d.pay);
    if (!d.debt_id || amount <= 0) continue;
    const { data: debt } = await sb.from('budget_debts').select('balance, promo_balance').eq('id', d.debt_id).maybeSingle();
    if (!debt) continue;
    // A payment clears the full-rate part first (UK allocation rules), then the promo part.
    const bal = num(debt.balance);
    const promo = Math.min(bal, num(debt.promo_balance));
    const toPromo = Math.max(0, amount - (bal - promo));
    const { error } = await sb
      .from('budget_debts')
      .update({ balance: Math.max(0, bal - amount), promo_balance: debt.promo_balance === null ? null : Math.max(0, promo - toPromo), updated_at: new Date().toISOString() })
      .eq('id', d.debt_id);
    if (error) throw error;
    applied.debts++;
  }

  // The plan sets this month's Savings & debt lines: card payments on "Credit Card Payments",
  // transfers for saving-up goals on "Goals Funding".
  const { data: commitItems } = await sb.from('budget_items').select('id, name, budget_categories(name)').eq('is_active', true);
  const commitLine = (re) => (commitItems || []).find((i) => /saving|debt/i.test(i.budget_categories?.name || '') && re.test(i.name));
  const ccLine = commitLine(/credit card/i);
  const gfLine = commitLine(/goals funding/i);
  const debtTotal = (plan.debt || []).reduce((s, d) => s + Math.max(0, num(d.pay)), 0);
  const { data: goalRows } = await sb.from('budget_goals').select('id, goal_type').in('id', (plan.goals || []).map((g) => g.goal_id).filter(Boolean));
  const saveTotal = (plan.goals || []).reduce((s, g) => s + ((goalRows || []).find((x) => x.id === g.goal_id)?.goal_type === 'spend' ? 0 : Math.max(0, num(g.allocate))), 0);
  if (ccLine) await sb.from('month_budgets').upsert({ month_id: monthId, item_id: ccLine.id, budget_amount: debtTotal }, { onConflict: 'month_id,item_id' });
  if (gfLine) await sb.from('month_budgets').upsert({ month_id: monthId, item_id: gfLine.id, budget_amount: saveTotal }, { onConflict: 'month_id,item_id' });

  const now = new Date().toISOString();
  const { error: planError } = await sb
    .from('month_plans')
    .update({ plan, status: 'confirmed', confirmed_at: now, updated_at: now })
    .eq('id', row.id);
  if (planError) throw planError;

  return { success: true, applied, confirmed_at: now };
}

function httpError(statusCode, message) {
  const e = new Error(message);
  e.statusCode = statusCode;
  return e;
}
