import { createSupabase, verifyUser } from './_enablebanking.js';
import { generatePlan, generateCheckin, reworkPlan, reviewBudget } from './_plan.js';

// One route for the monthly plan (Vercel's Hobby plan allows 12 functions, so
// the three actions share an entry point).
// POST { action: 'generate' | 'checkin' | 'rework' | 'budget-review' | 'confirm' | 'reopen', monthId, plan? }
// budget-review: Claude suggests a figure for each budget line from twelve months of real spending (stored in budget_reviews).
// rework: rewrites the plan's words around the amounts the household set (plan = the edited draft; a confirmed plan
// is reworked from what is stored, its amounts unchanged).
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

    if (action === 'rework') {
      return res.json(await reworkPlan(sb, monthId, plan));
    }

    if (action === 'budget-review') {
      return res.json(await reviewBudget(sb, monthId));
    }

    if (action === 'confirm') {
      return res.json(await confirmPlan(sb, monthId, plan));
    }

    if (action === 'reopen') {
      return res.json(await reopenPlan(sb, monthId));
    }

    return res.status(400).json({ error: 'action must be generate, checkin, rework, budget-review, confirm or reopen' });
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
  // What this confirm changes and what was there before, so "start this plan again" can put it back exactly.
  const log = { budgets: [], commit: [], goals: [], oneoffs: [] };
  const monthFigure = async (itemId) => {
    const { data } = await sb.from('month_budgets').select('budget_amount').eq('month_id', monthId).eq('item_id', itemId).maybeSingle();
    return data ? num(data.budget_amount) : null;
  };

  const { data: items } = await sb.from('budget_items').select('id, budget_categories(name)');
  const validItems = new Set((items || []).map((i) => i.id));
  // A changed direct debit, or any change marked "from_now_on", becomes the line's standing figure too.
  const fixedItems = new Set((items || []).filter((i) => /^fixed/i.test(i.budget_categories?.name || '')).map((i) => i.id));
  for (const ch of plan.budget_changes || []) {
    const proposed = num(ch.proposed);
    if (!validItems.has(ch.item_id) || proposed < 0 || ch.skip) continue;
    const entry = { item_id: ch.item_id, prev_month: await monthFigure(ch.item_id) };
    const { error } = await sb
      .from('month_budgets')
      .upsert({ month_id: monthId, item_id: ch.item_id, budget_amount: proposed }, { onConflict: 'month_id,item_id' });
    if (error) throw error;
    if (fixedItems.has(ch.item_id) || ch.scope === 'from_now_on') {
      const { data: before } = await sb.from('budget_items').select('budget_amount').eq('id', ch.item_id).maybeSingle();
      entry.prev_standing = num(before?.budget_amount);
      const { error: stdErr } = await sb.from('budget_items').update({ budget_amount: proposed }).eq('id', ch.item_id);
      if (stdErr) throw stdErr;
    }
    log.budgets.push(entry);
    applied.budget_changes++;
  }

  for (const g of plan.goals || []) {
    const amount = num(g.allocate);
    if (!g.goal_id || amount <= 0) continue;
    const { data: goal } = await sb.from('budget_goals').select('name, current_amount, goal_type').eq('id', g.goal_id).maybeSingle();
    if (!goal) continue;
    if (goal.goal_type === 'spend') {
      // A payment that still has to be made: becomes a one-off linked to the goal; ticking it paid advances the goal.
      const { data: made, error } = await sb.from('month_oneoffs').insert({ month_id: monthId, description: 'Payment towards ' + goal.name + ' (from the plan)', amount, goal_id: g.goal_id, paid: false }).select('id').single();
      if (error) throw error;
      log.oneoffs.push(made.id);
    } else {
      const { error } = await sb.from('budget_goals').update({ current_amount: num(goal.current_amount) + amount }).eq('id', g.goal_id);
      if (error) throw error;
      log.goals.push({ goal_id: g.goal_id, added: amount });
    }
    applied.goals++;
  }

  // Card balances are not changed here: they are typed from the card apps (the statement cannot see card spending),
  // and subtracting the plan's payments double-counted any payment already in a typed balance.
  applied.debts = (plan.debt || []).filter((d) => d.debt_id && num(d.pay) > 0).length;

  // The plan sets this month's Savings & debt lines: card payments on "Credit Card Payments",
  // transfers for saving-up goals on "Goals Funding".
  const { data: commitItems } = await sb.from('budget_items').select('id, name, budget_categories(name)').eq('is_active', true);
  const commitLine = (re) => (commitItems || []).find((i) => /saving|debt/i.test(i.budget_categories?.name || '') && re.test(i.name));
  const ccLine = commitLine(/credit card/i);
  const gfLine = commitLine(/goals funding/i);
  // Credit Card Payments is what leaves the current account: the plan's card totals less anything paid from other accounts.
  const { data: otherPays } = await sb.from('debt_payments').select('amount').eq('month_id', monthId);
  const otherTotal = (otherPays || []).reduce((s, x) => s + num(x.amount), 0);
  const debtTotal = Math.max(0, (plan.debt || []).reduce((s, d) => s + Math.max(0, num(d.pay)), 0) - otherTotal);
  const { data: goalRows } = await sb.from('budget_goals').select('id, goal_type').in('id', (plan.goals || []).map((g) => g.goal_id).filter(Boolean));
  const saveTotal = (plan.goals || []).reduce((s, g) => s + ((goalRows || []).find((x) => x.id === g.goal_id)?.goal_type === 'spend' ? 0 : Math.max(0, num(g.allocate))), 0);
  for (const line of [ccLine, gfLine]) if (line) log.commit.push({ item_id: line.id, prev_month: await monthFigure(line.id) });
  if (ccLine) await sb.from('month_budgets').upsert({ month_id: monthId, item_id: ccLine.id, budget_amount: debtTotal }, { onConflict: 'month_id,item_id' });
  if (gfLine) await sb.from('month_budgets').upsert({ month_id: monthId, item_id: gfLine.id, budget_amount: saveTotal }, { onConflict: 'month_id,item_id' });

  const now = new Date().toISOString();
  const { error: planError } = await sb
    .from('month_plans')
    .update({ plan, status: 'confirmed', confirmed_at: now, updated_at: now, applied: log })
    .eq('id', row.id);
  if (planError) throw planError;

  return { success: true, applied, confirmed_at: now };
}

// "Start this plan again": puts back everything confirming changed and returns the plan to a draft, so it can be
// regenerated from newer bank data. Money that has really moved is untouched: bank lines stay as they are, and a
// one-off the plan created is kept if it has been paid or has bank payments filed against it (its goal stays moved).
async function reopenPlan(sb, monthId) {
  const { data: row } = await sb.from('month_plans').select('id, status, plan, applied').eq('month_id', monthId).maybeSingle();
  if (!row) throw httpError(404, 'No plan exists for this month.');
  if (row.status !== 'confirmed') throw httpError(409, 'This plan is not confirmed, so there is nothing to undo. It can be regenerated as it is.');
  const num = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  };
  let log = row.applied;
  if (!log) {
    // A plan confirmed before the undo log existed: rebuild it from the plan itself. "current" is the figure the plan
    // was changing from; the plan's lines for card payments and goal transfers were empty before it.
    const plan = row.plan || {};
    const { data: items } = await sb.from('budget_items').select('id, name, is_active, budget_categories(name)');
    const isFixed = (id) => /^fixed/i.test((items || []).find((i) => i.id === id)?.budget_categories?.name || '');
    const commit = (items || []).filter((i) => i.is_active && /saving|debt/i.test(i.budget_categories?.name || '') && (/credit card/i.test(i.name) || /goals funding/i.test(i.name)));
    const { data: goalRows } = await sb.from('budget_goals').select('id, goal_type');
    const { data: made } = await sb.from('month_oneoffs').select('id').eq('month_id', monthId).like('description', 'Payment towards % (from the plan)');
    log = {
      budgets: (plan.budget_changes || []).filter((c) => !c.skip && c.item_id).map((c) => ({ item_id: c.item_id, prev_month: num(c.current), ...(isFixed(c.item_id) || c.scope === 'from_now_on' ? { prev_standing: num(c.current) } : {}) })),
      commit: commit.map((i) => ({ item_id: i.id, prev_month: 0 })),
      goals: (plan.goals || []).filter((g) => g.goal_id && num(g.allocate) > 0 && (goalRows || []).find((x) => x.id === g.goal_id)?.goal_type !== 'spend').map((g) => ({ goal_id: g.goal_id, added: num(g.allocate) })),
      oneoffs: (made || []).map((o) => o.id),
    };
  }

  const undone = { budget_changes: 0, goals: 0, oneoffs_removed: 0, oneoffs_kept: [] };
  for (const b of [...(log.budgets || []), ...(log.commit || [])]) {
    if (b.prev_month === null || b.prev_month === undefined) {
      const { error } = await sb.from('month_budgets').delete().eq('month_id', monthId).eq('item_id', b.item_id);
      if (error) throw error;
    } else {
      const { error } = await sb.from('month_budgets').upsert({ month_id: monthId, item_id: b.item_id, budget_amount: num(b.prev_month) }, { onConflict: 'month_id,item_id' });
      if (error) throw error;
    }
    if (b.prev_standing !== undefined) {
      const { error } = await sb.from('budget_items').update({ budget_amount: num(b.prev_standing) }).eq('id', b.item_id);
      if (error) throw error;
    }
  }
  undone.budget_changes = (log.budgets || []).length;
  for (const g of log.goals || []) {
    const { data: goal } = await sb.from('budget_goals').select('current_amount').eq('id', g.goal_id).maybeSingle();
    if (!goal) continue;
    const { error } = await sb.from('budget_goals').update({ current_amount: Math.max(0, num(num(goal.current_amount) - num(g.added))) }).eq('id', g.goal_id);
    if (error) throw error;
    undone.goals++;
  }
  for (const id of log.oneoffs || []) {
    const { data: o } = await sb.from('month_oneoffs').select('id, description, paid').eq('id', id).maybeSingle();
    if (!o) continue;
    const { data: linked } = await sb.from('ob_transaction_mappings').select('id').eq('oneoff_id', id).limit(1);
    if (o.paid || (linked || []).length) { undone.oneoffs_kept.push(o.description); continue; }
    const { error } = await sb.from('month_oneoffs').delete().eq('id', id);
    if (error) throw error;
    undone.oneoffs_removed++;
  }
  const { error: planError } = await sb.from('month_plans').update({ status: 'draft', confirmed_at: null, applied: null, updated_at: new Date().toISOString() }).eq('id', row.id);
  if (planError) throw planError;
  return { success: true, undone };
}

function httpError(statusCode, message) {
  const e = new Error(message);
  e.statusCode = statusCode;
  return e;
}
