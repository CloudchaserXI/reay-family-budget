import { adjustActual, syncIncomeBudget, settleFixedPeriods, earlyPayMonth, ensureMonthsThrough, monthIdFor, nextMonthStart } from './_enablebanking.js';
import { learnRule, normaliseDescription, ruleKey } from './_categorise.js';

// Deciding what one bank line is, shared by the review clicks (ob-confirm), splitting a line, and filing goal
// payments after a pull or an import.
// A decision confirms, re-assigns or ignores the mapping of one bank transaction to a budget line, keeps month_actuals
// in step, moves a goal where the line pays towards or spends from one, and learns a rule from the decision.
// oneoffId files the line against a planned one-off instead of a budget line: it is then not counted in any line's
// actual (the one-off already reserves the money), the one-off is ticked paid once its bank lines cover it, and a goal
// linked to the one-off moves by the line's amount.
// month says which budget month a pay credit counts for: 'own' (the one its date falls in) or 'next' (pay that came
// early). Left out, pay that lands just before the next payday goes to the next month by itself (earlyPayMonth).
// mapping: an ob_transaction_mappings row with ob_transactions(id, transaction_date, amount, description, split_total,
// split_of).
export async function decide(sb, mapping, body) {
  const itemId = body.itemId !== undefined ? body.itemId : body.item_id;
  const goalId = body.goalId !== undefined ? body.goalId : undefined;
  const oneoffId = body.oneoffId !== undefined ? body.oneoffId : undefined;
  const { confirmed, ignored } = body;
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
    if (!oneoff) throw Object.assign(new Error('That one-off no longer exists'), { statusCode: 400 });
    next.item_id = null; // the one-off, not a budget line, carries this money
    next.goal_id = oneoff.goal_id || null;
  } else if (mapping.oneoff_id && goalId === undefined) {
    next.goal_id = null; // the goal came from the one-off
  }

  // Which of the lines involved are Income (their month budget follows actuals)?
  const lineIds = [mapping.item_id, next.item_id].filter(Boolean);
  const { data: lineRows } = lineIds.length
    ? await sb.from('budget_items').select('id, budget_amount, is_holiday, budget_categories(name)').in('id', lineIds)
    : { data: [] };
  const isIncome = (id) => (lineRows || []).some((l) => l.id === id && l.budget_categories?.name === 'Income');
  const isFixed = (id) => (lineRows || []).some((l) => l.id === id && /^fixed/i.test(l.budget_categories?.name || ''));

  // A transaction counts towards a line's actual spend only while it is
  // confirmed, not ignored, and assigned to a line. Move the amount between
  // lines when that changes, so repeated calls never double count.
  const wasCounted = mapping.confirmed && !mapping.ignored && mapping.item_id;
  const nowCounted = next.confirmed && !next.ignored && next.item_id;

  // Which month a credit on an Income line counts for.
  let monthId = mapping.month_id;
  const credit = parseFloat(tx.amount) > 0 && !!tx.transaction_date;
  if (body.month === 'next' && !(credit && isIncome(next.item_id))) throw Object.assign(new Error('Only money in on an income line can count for the next month.'), { statusCode: 400 });
  if (credit && (isIncome(next.item_id) || isIncome(mapping.item_id))) {
    const { data: months } = await sb.from('budget_months').select('id, month_label, month_date, start_date').order('month_date', { ascending: true });
    const ownId = monthIdFor(months, tx.transaction_date) || mapping.month_id;
    if (!isIncome(next.item_id) || body.month === 'own') monthId = ownId;
    else if (body.month === 'next') {
      const start = nextMonthStart(months, months.find((m) => m.id === ownId));
      monthId = monthIdFor(await ensureMonthsThrough(sb, start), start);
    } else if (nowCounted && (!wasCounted || mapping.item_id !== next.item_id)) {
      monthId = (await earlyPayMonth(sb, { transactionId: mapping.transaction_id, itemId: next.item_id, amount: tx.amount, date: tx.transaction_date })) || ownId;
    }
  }
  next.month_id = monthId;
  const moved = mapping.item_id !== next.item_id || mapping.month_id !== monthId;
  const { error: updateError } = await sb.from('ob_transaction_mappings').update(next).eq('id', mapping.id);
  if (updateError) throw updateError;

  if (wasCounted && (!nowCounted || moved)) {
    const leftThere = await adjustActual(sb, mapping.month_id, mapping.item_id, -amount);
    if (isIncome(mapping.item_id)) await syncIncomeBudget(sb, mapping.month_id, mapping.item_id, { knownIncome: true });
    // Pay moved to another month and none left in this one: this month expects its usual amount again.
    if (isIncome(mapping.item_id) && mapping.month_id !== monthId && !(leftThere > 0)) {
      const usual = parseFloat((lineRows || []).find((l) => l.id === mapping.item_id)?.budget_amount) || 0;
      await sb.from('month_budgets').upsert({ month_id: mapping.month_id, item_id: mapping.item_id, budget_amount: usual }, { onConflict: 'month_id,item_id' });
    }
  }
  if (nowCounted && (!wasCounted || moved)) {
    await adjustActual(sb, monthId, next.item_id, amount);
    if (isIncome(next.item_id)) await syncIncomeBudget(sb, monthId, next.item_id, { knownIncome: true });
    if (isFixed(next.item_id)) await settleFixedPeriods(sb, next.item_id, monthId);
  }

  // Spent from a goal: a confirmed debit reduces that goal's saved figure once; undo or re-tag gives it back.
  const paysOneoff = next.confirmed && !next.ignored && !!next.oneoff_id;
  const shouldApply = (nowCounted || paysOneoff) && next.goal_id && (parseFloat(tx.amount) || 0) < 0;
  // Paying-off goals advance with a payment (+); saving-up goals shrink when spent from (−).
  const signFor = (g) => (g?.goal_type === 'spend' ? 1 : -1);
  if (mapping.goal_applied && (!shouldApply || mapping.goal_id !== next.goal_id)) {
    const { data: g } = await sb.from('budget_goals').select('current_amount, goal_type').eq('id', mapping.goal_id).maybeSingle();
    if (g) await sb.from('budget_goals').update({ current_amount: Math.max(0, (parseFloat(g.current_amount) || 0) - signFor(g) * amount) }).eq('id', mapping.goal_id);
    await sb.from('ob_transaction_mappings').update({ goal_applied: false }).eq('id', mapping.id);
    mapping.goal_applied = false;
  }
  if (shouldApply && !mapping.goal_applied) {
    const { data: g } = await sb.from('budget_goals').select('current_amount, goal_type').eq('id', next.goal_id).maybeSingle();
    if (g) await sb.from('budget_goals').update({ current_amount: Math.max(0, (parseFloat(g.current_amount) || 0) + signFor(g) * amount) }).eq('id', next.goal_id);
    await sb.from('ob_transaction_mappings').update({ goal_applied: true }).eq('id', mapping.id);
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
  // Paying for a one-off is a one-time decision: it teaches no rule and removes none. So is filing part of a split
  // line: the payee's other payments are not like this one.
  const isSplit = tx.split_total != null || tx.split_of != null;
  // Nor does a holiday purchase: the same shop at home belongs on its usual line.
  const onHoliday = (lineRows || []).some((l) => l.is_holiday && (l.id === next.item_id || l.id === mapping.item_id));
  if (body.learn !== false && tx.description && !keepRule && !isSplit && !onHoliday && !next.oneoff_id && !mapping.oneoff_id) {
    if (nowCounted) await learnRule(sb, { description: tx.description, amount: tx.amount, itemId: next.item_id, action: 'map', source: 'confirm' });
    else if (next.ignored) await learnRule(sb, { description: tx.description, amount: tx.amount, action: 'ignore', source: 'skip' });
    else if (wasCounted) await sb.from('ob_descriptor_rules').delete().eq('pattern', ruleKey(tx.description, tx.amount) || '');
  }
}

// A one-off with bank lines filed against it is paid once they cover its amount, and unpaid again if they are undone.
// Its goal (if any) moves with the bank lines, so anything the manual "paid" tick applied to the goal is taken back.
export async function settleOneoff(sb, id) {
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

const MAPPING_SELECT = '*, ob_transactions(id, provider_transaction_id, account_id, transaction_date, description, amount, currency, transaction_type, split_total, split_of)';
const pence = (v) => Math.round(Math.abs(parseFloat(v) || 0) * 100);

// Splits one bank line into parts (amounts in pounds, positive, adding up to the line). Whatever the line counted for
// is undone first (as if sent back to review, keeping the payee's rule); the first part keeps the line's own row, the
// others become new rows of the same date, wording and account; every part then waits in review, suggested for the
// line the whole was on. The first row remembers the whole amount (split_total) and the others point to it
// (split_of), so a statement import or the feed still recognises the payment as one and never brings it in again.
// Returns the parts' mapping ids in the order of the amounts given.
export async function splitLine(sb, userId, mappingId, parts) {
  const { data: mapping } = await sb.from('ob_transaction_mappings').select(MAPPING_SELECT).eq('id', mappingId).maybeSingle();
  if (!mapping || mapping.user_id !== userId) throw Object.assign(new Error('Bank line not found'), { statusCode: 404 });
  const tx = mapping.ob_transactions || {};
  const amounts = (Array.isArray(parts) ? parts : []).map((p) => Math.round((parseFloat(p) || 0) * 100));
  if (amounts.length < 2 || amounts.some((p) => p <= 0)) throw Object.assign(new Error('A split needs at least two amounts above £0.'), { statusCode: 400 });
  const whole = pence(tx.amount);
  const sum = amounts.reduce((s, p) => s + p, 0);
  if (sum !== whole) throw Object.assign(new Error('The parts add up to £' + (sum / 100).toFixed(2) + '; the payment is £' + (whole / 100).toFixed(2) + '.'), { statusCode: 400 });
  const sign = parseFloat(tx.amount) < 0 ? -1 : 1;

  if (mapping.confirmed || mapping.ignored || mapping.goal_applied || mapping.oneoff_id) {
    await decide(sb, mapping, { confirmed: false, ignored: false, learn: false });
  }
  const root = tx.split_of || tx.id;
  const firstSplit = tx.split_of == null && tx.split_total == null;
  const { error: upErr } = await sb.from('ob_transactions').update({ amount: sign * amounts[0] / 100, ...(firstSplit ? { split_total: parseFloat(tx.amount) } : {}) }).eq('id', tx.id);
  if (upErr) throw upErr;
  const stamp = Date.now().toString(36);
  const rows = amounts.slice(1).map((p, k) => ({
    user_id: userId,
    provider_transaction_id: (String(tx.provider_transaction_id) + '#split-' + stamp + '-' + (k + 2)).slice(0, 255),
    account_id: tx.account_id,
    transaction_date: tx.transaction_date,
    description: tx.description,
    amount: sign * p / 100,
    currency: tx.currency || 'GBP',
    transaction_type: tx.transaction_type || null,
    split_of: root,
  }));
  const { data: made, error: insErr } = await sb.from('ob_transactions').insert(rows).select('id');
  if (insErr) throw insErr;
  const { data: maps, error: mapErr } = await sb.from('ob_transaction_mappings').insert((made || []).map((t) => ({
    user_id: userId, transaction_id: t.id, month_id: mapping.month_id, item_id: mapping.item_id, confidence: 0, source: 'split', confirmed: false, ignored: false,
  }))).select('id');
  if (mapErr) throw mapErr;
  await sb.from('ob_transaction_mappings').update({ source: 'split', confirmed: false, ignored: false }).eq('id', mapping.id);
  return [mapping.id, ...(maps || []).map((m) => m.id)];
}

// Money sent for a month's paying-off goal payments (the one-offs a confirmed plan makes, "Payment towards …") often
// goes by transfer to the household's own other account, which the family-transfer rule files on Goals Funding as
// savings. Then the goal never moves and the month counts the money twice: once as savings, once as the unpaid
// payment. When such a transfer is exactly one unpaid goal payment of its month, or exactly all of them together, it
// is filed against them instead (split when it covers more than one). Only lines filed by a rule are touched; a line
// decided by hand is left alone. Returns how many goal payments were filed.
export async function fileGoalPayments(sb, userId) {
  const { data: spendGoals } = await sb.from('budget_goals').select('id').eq('goal_type', 'spend');
  const spendIds = new Set((spendGoals || []).map((g) => g.id));
  if (!spendIds.size) return 0;
  const { data: offs } = await sb.from('month_oneoffs').select('id, month_id, amount, goal_id, paid, goal_applied').eq('paid', false).not('goal_id', 'is', null);
  let open = (offs || []).filter((o) => spendIds.has(o.goal_id) && !o.goal_applied && parseFloat(o.amount) > 0);
  if (!open.length) return 0;
  const { data: linkedRows } = await sb.from('ob_transaction_mappings').select('oneoff_id').in('oneoff_id', open.map((o) => o.id));
  const linked = new Set((linkedRows || []).map((r) => r.oneoff_id));
  open = open.filter((o) => !linked.has(o.id));
  const { data: items } = await sb.from('budget_items').select('id, name, budget_categories(name)');
  const gfIds = (items || []).filter((i) => /goals funding/i.test(i.name || '') && /saving|debt/i.test(i.budget_categories?.name || '')).map((i) => i.id);
  if (!open.length || !gfIds.length) return 0;

  let filed = 0;
  for (const monthId of [...new Set(open.map((o) => o.month_id))]) {
    let left = open.filter((o) => o.month_id === monthId).sort((a, b) => a.id - b.id);
    const { data: cands } = await sb.from('ob_transaction_mappings').select(MAPPING_SELECT).eq('user_id', userId).eq('month_id', monthId).in('item_id', gfIds).eq('confirmed', true).eq('ignored', false);
    const lines = (cands || []).filter((m) => m.source === 'rule' && !m.oneoff_id && m.ob_transactions && parseFloat(m.ob_transactions.amount) < 0 && m.ob_transactions.split_of == null && m.ob_transactions.split_total == null)
      .sort((a, b) => String(a.ob_transactions.transaction_date).localeCompare(String(b.ob_transactions.transaction_date)) || a.id - b.id);
    for (const m of lines) {
      if (!left.length) break;
      const p = pence(m.ob_transactions.amount);
      const one = left.find((o) => pence(o.amount) === p);
      if (one) {
        await decide(sb, m, { oneoffId: one.id, confirmed: true, ignored: false, learn: false });
        left = left.filter((o) => o !== one);
        filed++;
        continue;
      }
      if (left.length >= 2 && left.reduce((s, o) => s + pence(o.amount), 0) === p) {
        const ids = await splitLine(sb, userId, m.id, left.map((o) => parseFloat(o.amount)));
        for (let k = 0; k < ids.length; k++) {
          const { data: part } = await sb.from('ob_transaction_mappings').select(MAPPING_SELECT).eq('id', ids[k]).maybeSingle();
          await decide(sb, part, { oneoffId: left[k].id, confirmed: true, ignored: false, learn: false });
          filed++;
        }
        left = [];
      }
    }
  }
  return filed;
}
