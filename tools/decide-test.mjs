// Tests api/_decide.js against an in-memory copy of the tables it touches: filing a line against a one-off, splitting
// a line, and filing a transfer that pays a month's goal payments (the December case: £550 = £300 + £250).
// Usage: node tools/decide-test.mjs
import { decide, splitLine, fileGoalPayments } from '../api/_decide.js';
import { dropAlreadyHeld } from '../api/_enablebanking.js';
import { categoriseTransactions, learnRule } from '../api/_categorise.js';
import { gatherPlanInput, spendingAllowance, monthUsual } from '../api/_plan.js';

let pass = 0, fail = 0;
const check = (ok, what) => { if (ok) { pass++; console.log('PASS ' + what); } else { fail++; console.log('FAIL ' + what); } };

function makeDb(seed) {
  const db = JSON.parse(JSON.stringify(seed));
  const nextId = {};
  const idFor = (t) => { nextId[t] = nextId[t] || Math.max(0, ...(db[t] || []).map((r) => r.id || 0)) + 1; return nextId[t]++; };
  const join = (table, sel, r) => {
    const out = { ...r };
    if (/ob_transactions\(/.test(sel) && table === 'ob_transaction_mappings') out.ob_transactions = (db.ob_transactions || []).find((t) => t.id === r.transaction_id) || null;
    if (/budget_categories\(/.test(sel) && table === 'budget_items') out.budget_categories = (db.budget_categories || []).find((c) => c.id === r.category_id) || null;
    return out;
  };
  const from = (table) => {
    db[table] = db[table] || [];
    let filters = [];
    let mode = 'select', sel = '*', patch = null, inserted = null, rng = null;
    const match = (r) => filters.every((f) => f(r));
    const run = () => {
      if (mode === 'update') { db[table].filter(match).forEach((r) => Object.assign(r, patch)); return { data: null, error: null }; }
      if (mode === 'delete') { db[table] = db[table].filter((r) => !match(r)); return { data: null, error: null }; }
      if (mode === 'insert') return { data: inserted, error: null };
      const rows = db[table].filter(match).map((r) => join(table, sel, r));
      return { data: rng ? rows.slice(rng[0], rng[1] + 1) : rows.slice(0, 1000), error: null }; // Supabase: 1,000 rows a request
    };
    const api = {
      select(s = '*') { if (mode === 'select') sel = s; return api; },
      eq(c, v) { filters.push((r) => r[c] == v); return api; },
      in(c, vs) { filters.push((r) => vs.map(String).includes(String(r[c]))); return api; },
      not(c, op, v) { filters.push((r) => r[c] !== null && r[c] !== undefined); return api; },
      gte(c, v) { filters.push((r) => r[c] >= v); return api; },
      ilike(c, v) { const re = new RegExp('^' + v.replace(/%/g, '.*') + '$', 'i'); filters.push((r) => re.test(r[c] || '')); return api; },
      order() { return api; },
      limit() { return api; },
      range(a, b) { rng = [a, b]; return api; },
      update(p) { mode = 'update'; patch = p; return api; },
      delete() { mode = 'delete'; return api; },
      insert(rows) { mode = 'insert'; inserted = (Array.isArray(rows) ? rows : [rows]).map((r) => { const row = { id: idFor(table), ...r }; db[table].push(row); return row; }); return api; },
      upsert(row, { onConflict } = {}) {
        const keys = String(onConflict || 'id').split(',');
        const hit = db[table].find((r) => keys.every((k) => r[k] == row[k]));
        if (hit) Object.assign(hit, row); else db[table].push({ id: idFor(table), ...row });
        return Promise.resolve({ error: null });
      },
      maybeSingle() { const r = run(); return Promise.resolve({ data: Array.isArray(r.data) ? r.data[0] || null : r.data, error: null }); },
      single() { return api.maybeSingle(); },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return api;
  };
  return { sb: { from }, db };
}

const U = 'user-1';
const seed = {
  budget_categories: [{ id: 1, name: 'Income' }, { id: 3, name: 'Variable' }, { id: 5, name: 'Savings & debt' }],
  budget_items: [{ id: 37, name: 'Goals Funding', category_id: 5 }, { id: 57, name: 'Misc Spending', category_id: 3 }],
  budget_goals: [{ id: 3, name: 'Home Improvement', goal_type: 'spend', current_amount: 1360 }, { id: 6, name: 'SA Trip', goal_type: 'spend', current_amount: 3200 }, { id: 1, name: 'Emergency Fund', goal_type: 'save', current_amount: 2000 }],
  month_oneoffs: [
    { id: 6, month_id: 5, description: 'Payment towards Home Improvement (from the plan)', amount: 300, goal_id: 3, paid: false, goal_applied: false },
    { id: 7, month_id: 5, description: 'Payment towards SA Trip (from the plan)', amount: 250, goal_id: 6, paid: false, goal_applied: false },
    { id: 1, month_id: 5, description: 'Car Service', amount: 350, goal_id: null, paid: false, goal_applied: false },
  ],
  ob_transactions: [
    { id: 382, user_id: U, provider_transaction_id: 'lf:abc', account_id: 'cur', transaction_date: '2026-12-06', description: 'CHARLIE REAY', amount: -550, currency: 'GBP', split_total: null, split_of: null },
    { id: 400, user_id: U, provider_transaction_id: 'lf:shop', account_id: 'card', transaction_date: '2026-12-07', description: 'AMAZON.CO.UK', amount: -40, currency: 'GBP', split_total: null, split_of: null },
  ],
  ob_transaction_mappings: [
    { id: 386, user_id: U, transaction_id: 382, month_id: 5, item_id: 37, source: 'rule', confirmed: true, ignored: false, goal_id: null, goal_applied: false, oneoff_id: null },
    { id: 500, user_id: U, transaction_id: 400, month_id: 5, item_id: 57, source: 'rule', confirmed: true, ignored: false, goal_id: null, goal_applied: false, oneoff_id: null },
  ],
  month_actuals: [{ id: 1, month_id: 5, item_id: 37, actual_amount: 550, manual_amount: 0 }, { id: 2, month_id: 5, item_id: 57, actual_amount: 40, manual_amount: 0 }],
  ob_descriptor_rules: [{ id: 1, pattern: 'CHARLIE REAY', item_id: 37, action: 'map', review_credits: true }],
};

// 1. The December case: the £550 transfer pays both goal payments.
{
  const { sb, db } = makeDb(seed);
  const n = await fileGoalPayments(sb, U);
  const g = (id) => db.budget_goals.find((x) => x.id === id).current_amount;
  const o = (id) => db.month_oneoffs.find((x) => x.id === id);
  const gf = db.month_actuals.find((a) => a.item_id === 37);
  const parts = db.ob_transactions.filter((t) => t.id === 382 || t.split_of === 382);
  check(n === 2, 'two goal payments filed (' + n + ')');
  check(g(3) === 1660 && g(6) === 3450, 'Home Improvement 1360→1660, SA Trip 3200→3450 (' + g(3) + ', ' + g(6) + ')');
  check(o(6).paid && o(7).paid, 'both plan one-offs ticked paid');
  check(!o(1).paid, 'car service untouched');
  check(gf.actual_amount === 0, 'Goals Funding no longer counts the £550 (' + gf.actual_amount + ')');
  check(parts.length === 2 && parts.map((t) => -t.amount).sort((a, b) => a - b).join() === '250,300', 'the line is now two parts, £300 and £250');
  check(db.ob_transactions.find((t) => t.id === 382).split_total === -550, 'first part remembers the whole £550');
  check(db.ob_descriptor_rules.length === 1 && db.ob_descriptor_rules[0].item_id === 37, 'the family-transfer rule is unchanged');
  const n2 = await fileGoalPayments(sb, U);
  check(n2 === 0 && g(3) === 1660 && g(6) === 3450, 'running again changes nothing');

  // The statement import or the feed meets the £550 again: still recognised as held.
  const again = await dropAlreadyHeld(sb, U, [{ provider_transaction_id: 'csv:x', transaction_date: '2026-12-06', description: 'CHARLIE REAY', amount: -550 }], { otherSource: 'feed' });
  check(again.length === 0, 'a statement line of £550 is recognised as the split payment');
  const part = await dropAlreadyHeld(sb, U, [{ provider_transaction_id: 'csv:y', transaction_date: '2026-12-06', description: 'CHARLIE REAY', amount: -250 }], { otherSource: 'feed' });
  check(part.length === 1, 'a genuine new £250 is not swallowed by a part');

  // Sending a part back to review undoes its goal and unticks its one-off.
  const m = db.ob_transaction_mappings.find((x) => x.oneoff_id === 7);
  await decide(sb, { ...m, ob_transactions: db.ob_transactions.find((t) => t.id === m.transaction_id) }, { confirmed: false });
  check(g(6) === 3200 && !o(7).paid && o(6).paid, 'undoing the £250 part gives SA Trip back and unticks it only');
}

// 2. A transfer of one payment's amount files against that one alone.
{
  const s = JSON.parse(JSON.stringify(seed));
  s.ob_transactions[0].amount = -300;
  const { sb, db } = makeDb(s);
  const n = await fileGoalPayments(sb, U);
  check(n === 1 && db.month_oneoffs.find((x) => x.id === 6).paid && !db.month_oneoffs.find((x) => x.id === 7).paid, '£300 alone pays Home Improvement only');
  check(db.ob_transactions.length === 2, 'no split for a single match');
}

// 3. Amounts that match nothing, or a line decided by hand, are left alone.
{
  const s = JSON.parse(JSON.stringify(seed));
  s.ob_transactions[0].amount = -500;
  const { sb, db } = makeDb(s);
  check((await fileGoalPayments(sb, U)) === 0 && db.month_actuals.find((a) => a.item_id === 37).actual_amount === 550, '£500 matches nothing: stays on Goals Funding');
  const s2 = JSON.parse(JSON.stringify(seed));
  s2.ob_transaction_mappings[0].source = 'confirm';
  const b = makeDb(s2);
  check((await fileGoalPayments(b.sb, U)) === 0, 'a line filed by hand is not moved');
}

// 4. Splitting by hand: parts must add up; each part waits in review, suggested for the old line.
{
  const { sb, db } = makeDb(seed);
  let err = null;
  try { await splitLine(sb, U, 500, [30, 5]); } catch (e) { err = e; }
  check(err && err.statusCode === 400, 'parts that do not add up are refused: ' + (err && err.message));
  const ids = await splitLine(sb, U, 500, [25, 15]);
  const maps = ids.map((id) => db.ob_transaction_mappings.find((m) => m.id === id));
  check(ids.length === 2 && maps.every((m) => !m.confirmed && m.item_id === 57), 'two parts waiting in review on Misc');
  check(db.month_actuals.find((a) => a.item_id === 57).actual_amount === 0, 'Misc no longer counts the £40 until the parts are filed');
  const p2 = db.ob_transactions.find((t) => t.id === maps[1].transaction_id);
  check(p2.amount === -15 && p2.split_of === 400 && p2.description === 'AMAZON.CO.UK' && p2.account_id === 'card', 'second part: £15, same wording and card, points to the first');
  await decide(sb, { ...maps[1], ob_transactions: p2 }, { oneoffId: 1, confirmed: true, ignored: false });
  check(!db.month_oneoffs.find((x) => x.id === 1).paid, '£15 against the £350 car service: not yet paid');
  check(db.ob_descriptor_rules.length === 1, 'filing a part teaches no rule');
}

// 5. Pay that comes early before Christmas counts for January, whichever way it is filed.
{
  const pay = {
    budget_categories: seed.budget_categories,
    budget_items: [
      { id: 1, name: 'Jarryd', category_id: 1, budget_amount: 4200, is_active: true }, { id: 2, name: 'Charlie', category_id: 1, budget_amount: 4350, is_active: true },
      { id: 3, name: 'Other Income', category_id: 1, budget_amount: 0, is_active: true }, { id: 57, name: 'Misc Spending', category_id: 3, budget_amount: 0, is_active: true },
    ],
    budget_months: [{ id: 6, month_label: 'November 2026', month_date: '2026-11-01', start_date: '2026-10-23' }, { id: 5, month_label: 'December 2026', month_date: '2026-12-01', start_date: '2026-11-25' }],
    ob_transactions: [
      { id: 1, user_id: U, transaction_date: '2026-11-25', description: 'SALARIES', amount: 4222.48 }, { id: 2, user_id: U, transaction_date: '2026-11-28', description: 'REAY J TRANSFER 28NOV26', amount: 5050 },
      { id: 10, user_id: U, transaction_date: '2026-12-19', description: 'REAY J TRANSFER 19DEC26 RP1', amount: 5100 }, { id: 11, user_id: U, transaction_date: '2026-12-22', description: 'SALARIES', amount: 4230 },
      { id: 12, user_id: U, transaction_date: '2026-12-20', description: 'REAY J TRANSFER 20DEC26 RP2', amount: 150 }, { id: 13, user_id: U, transaction_date: '2026-12-02', description: 'REAY J TRANSFER 02DEC26 RP3', amount: 3000 },
      { id: 14, user_id: U, transaction_date: '2026-12-21', description: 'VINTED', amount: 60 }, { id: 15, user_id: U, transaction_date: '2027-01-29', description: 'REAY J TRANSFER 29JAN27 RP4', amount: 5000 },
      { id: 16, user_id: U, transaction_date: '2026-12-24', description: 'SALARIES', amount: 4230 },
    ],
    ob_transaction_mappings: [
      { id: 1, user_id: U, transaction_id: 1, month_id: 5, item_id: 2, source: 'rule', confirmed: true, ignored: false }, { id: 2, user_id: U, transaction_id: 2, month_id: 5, item_id: 1, source: 'rule', confirmed: true, ignored: false },
    ],
    month_actuals: [{ id: 1, month_id: 5, item_id: 2, actual_amount: 4222.48, manual_amount: 0 }, { id: 2, month_id: 5, item_id: 1, actual_amount: 5050, manual_amount: 0 }],
    month_budgets: [{ id: 1, month_id: 5, item_id: 2, budget_amount: 4222.48 }, { id: 2, month_id: 5, item_id: 1, budget_amount: 5050 }],
    ob_descriptor_rules: [{ id: 1, pattern: 'SALARIES', item_id: 2, action: 'map' }, { id: 2, pattern: 'REAY J TRANSFER', item_id: 1, action: 'map' }, { id: 3, pattern: 'VINTED', item_id: 3, action: 'map' }],
    budget_debts: [],
  };
  const file = async (b, ids) => categoriseTransactions(b.sb, { transactions: b.db.ob_transactions.filter((t) => ids.includes(t.id)), items: b.db.budget_items, months: b.db.budget_months.slice(), userId: U });
  const mapOf = (b, id) => b.db.ob_transaction_mappings.find((m) => m.transaction_id === id);
  const labelOf = (b, id) => b.db.budget_months.find((m) => m.id === mapOf(b, id).month_id).month_label;
  const fig = (b, t, label, item) => { const mo = b.db.budget_months.find((m) => m.month_label === label); const r = b.db[t].find((x) => x.month_id === mo.id && x.item_id === item); return r ? Number(t === 'month_actuals' ? r.actual_amount : r.budget_amount) : null; };
  const full = (b, id) => ({ ...mapOf(b, id), ob_transactions: b.db.ob_transactions.find((t) => t.id === id) });

  const b = makeDb(pay);
  await file(b, [10, 11, 12, 13, 14]);
  const jan = b.db.budget_months.find((m) => m.month_label === 'January 2027');
  check(jan && jan.start_date === '2026-12-24', 'January is created, starting Thu 24 Dec');
  check(labelOf(b, 10) === 'January 2027' && labelOf(b, 11) === 'January 2027', 'both early pays count for January when filed by rule');
  check(labelOf(b, 12) === 'December 2026', 'a £150 top-up stays in December');
  check(labelOf(b, 13) === 'December 2026', 'a large credit on 2 Dec stays in December');
  check(labelOf(b, 14) === 'December 2026', 'a Vinted sale stays in December');
  check(fig(b, 'month_budgets', 'December 2026', 2) === 4222.48 && fig(b, 'month_actuals', 'December 2026', 2) === 4222.48, 'December still holds one pay for Charlie');
  check(fig(b, 'month_budgets', 'January 2027', 1) === 5100 && fig(b, 'month_budgets', 'January 2027', 2) === 4230, 'January is planned on the pay that arrived');

  // Wrong guess: moved back by hand, then forward again.
  await decide(b.sb, full(b, 11), { month: 'own', learn: false });
  check(labelOf(b, 11) === 'December 2026' && fig(b, 'month_actuals', 'December 2026', 2) === 8452.48 && fig(b, 'month_actuals', 'January 2027', 2) === 0 && fig(b, 'month_budgets', 'January 2027', 2) === 4350, 'moved back to December by hand; January expects the usual pay again');
  await decide(b.sb, full(b, 11), { month: 'next', learn: false });
  check(labelOf(b, 11) === 'January 2027' && fig(b, 'month_budgets', 'December 2026', 2) === 4222.48 && fig(b, 'month_budgets', 'January 2027', 2) === 4230, 'and forward again: both months right');

  // The end-of-January pay is February's by date and is not pushed further.
  b.db.budget_months.push({ id: 99, month_label: 'February 2027', month_date: '2027-02-01', start_date: '2027-01-25' });
  await file(b, [15]);
  check(labelOf(b, 15) === 'February 2027', 'the normal pay on 29 Jan counts for February');

  // Waiting in review with no line: the same rule applies when it is confirmed by hand.
  const c = makeDb(pay);
  c.db.ob_transaction_mappings.push({ id: 30, user_id: U, transaction_id: 10, month_id: 5, item_id: null, source: 'ai', confirmed: false, ignored: false });
  await decide(c.sb, full(c, 10), { itemId: 1, confirmed: true, ignored: false });
  check(labelOf(c, 10) === 'January 2027' && fig(c, 'month_actuals', 'December 2026', 1) === 5050, 'confirmed by hand: January too');
  let err = null;
  c.db.ob_transaction_mappings.push({ id: 31, user_id: U, transaction_id: 14, month_id: 5, item_id: 57, source: 'ai', confirmed: false, ignored: false });
  try { await decide(c.sb, full(c, 14), { itemId: 57, confirmed: true, month: 'next' }); } catch (e) { err = e; }
  check(err && err.statusCode === 400 && mapOf(c, 14).confirmed === false, 'only an income line can count for the next month');

  // Paid on the 24th, when January begins: January by date, nothing to move.
  const e = makeDb(pay);
  e.db.budget_months.push({ id: 7, month_label: 'January 2027', month_date: '2027-01-01', start_date: '2026-12-24' });
  await file(e, [16]);
  check(labelOf(e, 16) === 'January 2027' && e.db.budget_months.length === 3, 'pay on 24 Dec is January by date, and no extra month is made');
}

// 6. What January's plan is told when both pays came early and December ran £200 into them.
{
  const RealDate = Date; const now = RealDate.parse('2026-12-24T12:00:00Z');
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } };
  const tx = (id, d, desc, amount) => ({ id, user_id: U, account_id: 'cur', transaction_date: d, description: desc, amount });
  const map = (id, month_id, item_id) => ({ id, user_id: U, transaction_id: id, month_id, item_id, confirmed: true, ignored: false, oneoff_id: null });
  const p = makeDb({
    budget_months: [{ id: 5, month_label: 'December 2026', month_date: '2026-12-01', start_date: '2026-11-25' }, { id: 7, month_label: 'January 2027', month_date: '2027-01-01', start_date: '2026-12-24' }],
    budget_categories: [{ id: 1, name: 'Income' }, { id: 2, name: 'Fixed' }, { id: 3, name: 'Variable' }, { id: 5, name: 'Savings & debt' }],
    budget_items: [{ id: 1, name: 'Jarryd', category_id: 1, budget_amount: 4000, is_active: true }, { id: 2, name: 'Charlie', category_id: 1, budget_amount: 4000, is_active: true }, { id: 10, name: 'Mortgage', category_id: 2, budget_amount: 3000, is_active: true }, { id: 20, name: 'Food', category_id: 3, budget_amount: 2000, is_active: true }],
    budget_goals: [{ id: 3, name: 'Builder', target_amount: 2000, current_amount: 1000, target_date: '2027-01-30', is_active: true, goal_type: 'spend', pay_by: 'cash', priority: 1 }],
    ob_connections: [{ id: 1, status: 'connected', accounts: [{ uid: 'cur', cash_account_type: 'CACC', role: 'current', balance: 7800, balance_at: '2026-12-24' }] }],
    ob_transactions: [tx(1, '2026-11-25', 'SALARIES', 4000), tx(2, '2026-11-30', 'REAY J', 4000), tx(3, '2026-12-10', 'FOOD', -5000), tx(4, '2026-12-19', 'REAY J', 4000), tx(5, '2026-12-22', 'SALARIES', 4000)],
    ob_transaction_mappings: [map(1, 5, 2), map(2, 5, 1), map(3, 5, 20), map(4, 7, 1), map(5, 7, 2)],
    month_actuals: [{ month_id: 5, item_id: 1, actual_amount: 4000 }, { month_id: 5, item_id: 2, actual_amount: 4000 }, { month_id: 5, item_id: 20, actual_amount: 5000 }, { month_id: 7, item_id: 1, actual_amount: 4000 }, { month_id: 7, item_id: 2, actual_amount: 4000 }],
  });
  const i = await gatherPlanInput(p.sb, 7);
  globalThis.Date = RealDate;
  const pos = i.plan_month.position_today, guide = i.spending_allowance_guide;
  check(i.plan_month.end_date === '2027-01-24' && i.plan_month.days_total === 32, 'January ends on 24 Jan (32 days), though February does not exist yet');
  check(JSON.stringify(pos.next_pay_after_this_month.map((x) => [x.pay, x.date, x.days_from_today])) === JSON.stringify([['Charlie', '2027-01-25', 32], ['Jarryd', '2027-01-29', 36]]), 'the next pay: Charlie 25 Jan, Jarryd 29 Jan');
  check(pos.carried_in_from_last_month === -200, 'December used £200 of January\'s pay');
  check(pos.income_still_expected.length === 0 && i.goals[0].budget_months_that_can_fund_it[0].pay_runs_before_due.every((r) => r.already_in), 'both pays are shown as already in, not due on 31 Dec');
  check(guide.if_this_month_costs_the_same_as_last.day_to_day_total === 5000 && guide.if_this_month_costs_the_same_as_last.beyond_the_allowance === 5000 - guide.allowance_for_month, 'what a repeat of December would cost past the allowance');
}

// 7. A trip: spending while away goes on Holiday Spending, regular payments stay, and the plan counts the extra.
{
  const cats = [{ id: 1, name: 'Income' }, { id: 2, name: 'Fixed' }, { id: 3, name: 'Variable' }, { id: 5, name: 'Savings & debt' }];
  const items = [{ id: 1, name: 'Jarryd', category_id: 1, budget_amount: 4000, is_active: true }, { id: 10, name: 'Mortgage', category_id: 2, budget_amount: 2000, is_active: true },
    { id: 20, name: 'Food', category_id: 3, budget_amount: 1500, is_active: true }, { id: 21, name: 'Health & Gym', category_id: 3, budget_amount: 50, is_active: true },
    { id: 70, name: 'Holiday Spending', category_id: 3, budget_amount: 0, is_active: true, is_holiday: true }];
  const months = [{ id: 5, month_label: 'December 2026', month_date: '2026-12-01', start_date: '2026-11-25' }, { id: 7, month_label: 'January 2027', month_date: '2027-01-01', start_date: '2026-12-24' }, { id: 8, month_label: 'February 2027', month_date: '2027-02-01', start_date: '2027-01-25' }];
  const tx = (id, d, desc, amount) => ({ id, user_id: U, account_id: 'card', transaction_date: d, description: desc, amount });
  const t = makeDb({
    budget_categories: cats, budget_items: items, budget_months: months,
    budget_goals: [{ id: 6, name: 'SA Trip', goal_type: 'spend', target_amount: 5000, current_amount: 5000, target_date: '2027-01-30', is_active: true, trip_from: '2027-01-28', trip_to: '2027-02-10', trip_extra: 700 }],
    ob_descriptor_rules: [{ id: 1, pattern: 'TESCO', item_id: 20, action: 'map' }, { id: 2, pattern: 'PUREGYM', item_id: 21, action: 'map' }, { id: 3, pattern: 'MORTGAGE CO', item_id: 10, action: 'map' }],
    ob_transactions: [tx(1, '2026-12-01', 'PUREGYM', -40), tx(2, '2027-01-01', 'PUREGYM', -40), tx(3, '2027-01-02', 'TESCO', -30),
      tx(10, '2027-01-30', 'TESCO', -55), tx(11, '2027-02-01', 'PUREGYM', -40), tx(12, '2027-02-01', 'MORTGAGE CO', -2000), tx(13, '2027-02-02', 'TESCO', 12), tx(14, '2027-01-27', 'TESCO', -20), tx(15, '2027-02-10', 'TESCO', -8)],
    ob_transaction_mappings: [1, 2, 3].map((id) => ({ id, user_id: U, transaction_id: id, month_id: id === 1 ? 5 : 7, item_id: id === 3 ? 20 : 21, confirmed: true, ignored: false })),
    month_actuals: [], month_budgets: [], budget_debts: [],
  });
  await categoriseTransactions(t.sb, { transactions: t.db.ob_transactions.filter((x) => x.id >= 10), items, months, userId: U });
  const lineOf = (id) => t.db.ob_transaction_mappings.find((m) => m.transaction_id === id)?.item_id;
  check(lineOf(10) === 70 && lineOf(15) === 70, 'shop spending while away (first and last day) goes on Holiday Spending, confirmed');
  check(t.db.ob_transaction_mappings.find((m) => m.transaction_id === 10).confirmed === true, 'and it is confirmed like any rule match');
  check(lineOf(11) === 21, 'the gym, paid in each of the two months before, stays on Health & Gym');
  check(lineOf(12) === 10, 'a direct debit stays on its Fixed line');
  check(lineOf(13) === 20, 'a refund while away stays on its usual line');
  check(lineOf(14) === 20, 'the day before the trip is a normal day');
  check(Number(t.db.month_actuals.find((x) => x.month_id === 8 && x.item_id === 70)?.actual_amount) === 63, "February's holiday line holds £63");
  // Re-filing a holiday purchase by hand teaches no rule.
  t.db.ob_transactions.push(tx(16, '2027-02-03', 'BILTONG SHOP', -25));
  t.db.ob_transaction_mappings.push({ id: 40, user_id: U, transaction_id: 16, month_id: 8, item_id: null, confirmed: false, ignored: false });
  await decide(t.sb, { ...t.db.ob_transaction_mappings.find((m) => m.id === 40), ob_transactions: t.db.ob_transactions.find((x) => x.id === 16) }, { itemId: 70, confirmed: true, ignored: false });
  check(!t.db.ob_descriptor_rules.some((r) => r.pattern === 'BILTONG SHOP') && t.db.ob_descriptor_rules.length === 3, 'confirming a holiday purchase teaches no rule');

  // The plan for February: the trip is told, the extra is added to the spending money, and the holiday line is left out of habits.
  const RealDate = Date; const now = RealDate.parse('2027-01-26T12:00:00Z');
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } };
  const base = { budget_categories: cats, budget_items: items, budget_months: months,
    budget_goals: [{ id: 6, name: 'SA Trip', goal_type: 'spend', pay_by: 'card', target_amount: 5000, current_amount: 5000, target_date: '2027-01-30', is_active: true, priority: 1, trip_from: '2027-01-28', trip_to: '2027-02-10', trip_extra: 700 }],
    month_actuals: [{ month_id: 7, item_id: 20, actual_amount: 1200 }, { month_id: 7, item_id: 70, actual_amount: 400 }, { month_id: 8, item_id: 1, actual_amount: 4000 }], ob_transactions: [], ob_transaction_mappings: [] };
  const withTrip = await gatherPlanInput(makeDb(base).sb, 8);
  const noTrip = await gatherPlanInput(makeDb({ ...base, budget_goals: [{ ...base.budget_goals[0], trip_from: null, trip_to: null, trip_extra: null }] }).sb, 8);
  globalThis.Date = RealDate;
  const g1 = withTrip.spending_allowance_guide, g0 = noTrip.spending_allowance_guide;
  check(g1.trip_this_month && g1.trip_this_month.extra_spending_money === 700 && g1.trip_this_month.trips[0].days_away_this_month === 14, 'the trip is in February: 14 days away, £700 extra');
  check(Math.abs(g1.allowance_for_month - (g0.allowance_for_month + 700) + (spendingAllowance(g0.free_after_one_offs_and_commitments, g0.base).allowance_for_month - spendingAllowance(g0.free_after_one_offs_and_commitments - 700, g0.base).allowance_for_month)) < 0.01, 'the £700 comes off first and is added to the spending money');
  const jan = withTrip.scorecard.find((r) => r.month === 'January 2027');
  check(jan.holiday_spending === 400 && jan.day_to_day_without_holiday === 1200, "January's scorecard keeps holiday spending apart");
  check(g1.what_recent_months_really_cost.find((r) => r.month === 'January 2027').day_to_day_total === 1200, 'a usual month is judged without the holiday');
  check(!withTrip.line_history.some((l) => l.item_id === 70) && withTrip.goals[0].trip.from === '2027-01-28', 'the holiday line has no history to judge; the goal carries the dates');
}

// 8. Usual months: Christmas and a week or more away are left out of averages and habits; a hand setting wins.
{
  const ms = [{ id: 1, month_label: 'September 2026', month_date: '2026-09-01', start_date: '2026-08-25' }, { id: 2, month_label: 'October 2026', month_date: '2026-10-01', start_date: '2026-09-25' },
    { id: 3, month_label: 'November 2026', month_date: '2026-11-01', start_date: '2026-10-23' }, { id: 4, month_label: 'December 2026', month_date: '2026-12-01', start_date: '2026-11-25' },
    { id: 5, month_label: 'January 2027', month_date: '2027-01-01', start_date: '2026-12-24' }, { id: 6, month_label: 'February 2027', month_date: '2027-02-01', start_date: '2027-01-25' }];
  const trip = [{ id: 6, name: 'SA Trip', is_active: true, trip_from: '2027-01-28', trip_to: '2027-02-10' }];
  check(monthUsual(ms, ms[3], trip).why === 'Christmas', 'December (25 Nov to 23 Dec) is the run-up to Christmas');
  check(monthUsual(ms, ms[4], trip).usual === true, 'January 2027 (from 24 Dec: three days of Christmas) is usual');
  check(monthUsual(ms, ms[5], trip).why === 'away 14 days (SA Trip)', 'February: 14 days away, not usual');
  check(monthUsual(ms, ms[5], [{ ...trip[0], trip_from: '2027-01-20', trip_to: '2027-01-30' }]).usual === true, 'six days of a trip in a month is still usual');
  check(monthUsual(ms, { ...ms[3], usual: true }, trip).usual === true && monthUsual(ms, { ...ms[2], usual: false }, trip).why === 'marked by hand as not a usual month', 'a hand setting wins either way');
  check(monthUsual(ms, ms[2], trip).usual === true, 'November is usual');

  const cats = [{ id: 1, name: 'Income' }, { id: 3, name: 'Variable' }];
  const items = [{ id: 1, name: 'Jarryd', category_id: 1, budget_amount: 4000, is_active: true }, { id: 20, name: 'Food', category_id: 3, budget_amount: 700, is_active: true }];
  const RealDate = Date; const now = RealDate.parse('2027-01-05T12:00:00Z');
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } };
  const inp = await gatherPlanInput(makeDb({ budget_categories: cats, budget_items: items, budget_months: ms.slice(0, 5), budget_goals: trip,
    month_actuals: [[1, 600], [2, 620], [3, 650], [4, 1500], [5, 100]].map(([month_id, v]) => ({ month_id, item_id: 20, actual_amount: v })).concat([{ month_id: 5, item_id: 1, actual_amount: 4000 }]),
    ob_transactions: [], ob_transaction_mappings: [] }).sb, 5);
  globalThis.Date = RealDate;
  const food = inp.line_history.find((l) => l.item_id === 20);
  check(food.usual_month_average === 623.33 && food.usual_months_counted === 3, 'Food averages £623 over three usual months, not £843 with Christmas');
  check(food.months.find((m) => m.month === 'December 2026').not_usual === 'Christmas', 'line history marks December as Christmas');
  check(!inp.lines_to_look_at.some((l) => l.item_id === 20), "December's £1,500 is not read as Food jumping");
  check(inp.usual_months.left_out[0].month === 'December 2026' && inp.usual_months.this_month === 'a usual month', 'the plan is told which months were left out, and that January is usual');
  check(inp.scorecard.find((r) => r.month === 'December 2026').usual_month === false, "December's scorecard row still shows what happened, marked not usual");
}

// 9. Older history: clear matches and small lines file themselves, larger unclear lines wait for review.
{
  const items = [{ id: 1, name: 'Jarryd', category_id: 1, is_active: true }, { id: 20, name: 'Food', category_id: 3, is_active: true }];
  const months = [{ id: 1, month_label: 'October 2026', month_date: '2026-10-01', start_date: '2026-09-25', history_only: true }, { id: 2, month_label: 'November 2026', month_date: '2026-11-01', start_date: '2026-10-23' }];
  const tx = (id, d, desc, amount = -8) => ({ id, user_id: U, transaction_date: d, description: desc, amount });
  const t = makeDb({ budget_categories: [{ id: 1, name: 'Income' }, { id: 3, name: 'Variable' }], budget_items: items, budget_months: months, budget_goals: [], budget_debts: [], ob_descriptor_rules: [],
    ob_transactions: [tx(1, '2026-10-01', 'CAFE NERO'), tx(2, '2026-10-02', 'MYSTERY LTD'), tx(3, '2026-11-01', 'CAFE NERO TWO'), tx(5, '2026-10-04', 'UNCLEAR SHOP', -40), tx(6, '2026-10-05', 'NO IDEA', -40), tx(7, '2026-10-06', 'BIG GROCER', -40), tx(8, '2026-10-07', 'SALARY', 2000)], ob_transaction_mappings: [], month_actuals: [] });
  const realFetch = globalThis.fetch; process.env.ANTHROPIC_API_KEY = 'test';
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: JSON.stringify([{ index: 0, itemId: 20, confidence: 0.6 }, { index: 1, itemId: null, confidence: 0.1 }, { index: 2, itemId: 20, confidence: 0.6 }, { index: 3, itemId: 20, confidence: 0.6 }, { index: 4, itemId: null, confidence: 0 }, { index: 5, itemId: 20, confidence: 0.95 }, { index: 6, itemId: 1, confidence: 0.99 }]) }] }) });
  await categoriseTransactions(t.sb, { transactions: t.db.ob_transactions, items, months, userId: U });
  const m = (id) => t.db.ob_transaction_mappings.find((x) => x.transaction_id === id);
  check(m(1).confirmed === true && m(1).source === 'history' && Number(t.db.month_actuals.find((x) => x.month_id === 1 && x.item_id === 20)?.actual_amount) === 48, 'in an older month a small fair match and a larger clear one count');
  check(m(2).ignored === true && m(2).confirmed === false && m(2).source === 'history-skip', 'a small line with no match in an older month is set aside');
  const waits = (id) => m(id).confirmed === false && m(id).ignored === false;
  check(waits(5) && waits(6), 'a larger unclear line in an older month waits for review');
  check(m(7).confirmed === true && waits(8), 'a larger clear match confirms itself; pay never does');
  check(m(3).confirmed === false && m(3).ignored === false, 'the same fair match in a month in use still waits for review');
  check(t.db.ob_descriptor_rules.map((x) => x.pattern).join() === 'BIG GROCER', 'only the clear match teaches a rule', t.db.ob_descriptor_rules.map((x) => x.pattern).join());
  t.db.ob_transactions.push(tx(4, '2026-10-03', 'LATER LINE'));
  globalThis.fetch = async () => { throw new Error('down'); };
  await categoriseTransactions(t.sb, { transactions: [t.db.ob_transactions[3]], items, months, userId: U });
  check(!m(4), 'with Claude unavailable an older line is left unfiled, to try again');
  globalThis.fetch = realFetch;
}

// 10. Descriptions that do not say what was bought: cash teaches nothing, unnamed PayPal only by exact amount.
{
  const learned = [];
  const sb = { from: () => ({ upsert: async (r) => { learned.push(r.pattern); return { error: null }; } }) };
  const learn = (description, amount) => learnRule(sb, { description, amount, itemId: 1 });
  await learn('LNK TESCO SHEFFORD', -50); await learn('PAYPAL PAYMENT', -100);
  await learnRule(sb, { description: 'LNK TESCO SHEFFORD', amount: -50, action: 'ignore' });
  check(!learned.length, 'cash and a round unnamed PayPal payment teach no rule');
  await learn('PAYPAL PAYMENT', '-41.37'); await learn('PAYPAL *SPOTIFY*P4', -21.99);
  check(learned.join('|') === 'PAYPAL PAYMENT £41.37|PAYPAL SPOTIFY', 'an instalment is learned by its amount, a named shop by its name', learned.join('|'));

  const items = [{ id: 20, name: 'Buy Now Pay Later', category_id: 3, is_active: true }];
  const months = [{ id: 1, month_label: 'November 2026', month_date: '2026-11-01', start_date: '2026-10-23' }];
  const tx = (id, amount) => ({ id, user_id: U, transaction_date: '2026-11-02', description: 'PAYPAL PAYMENT', amount });
  const t = makeDb({ budget_categories: [{ id: 1, name: 'Income' }, { id: 3, name: 'Variable' }], budget_items: items, budget_months: months, budget_goals: [], budget_debts: [], ob_descriptor_rules: [{ id: 1, pattern: 'PAYPAL PAYMENT £41.37', action: 'map', item_id: 20 }], ob_transactions: [tx(1, -41.37), tx(2, -27.5)], ob_transaction_mappings: [], month_actuals: [] });
  const realFetch = globalThis.fetch; process.env.ANTHROPIC_API_KEY = 'test';
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: '[{"index":0,"itemId":null,"confidence":0}]' }] }) });
  await categoriseTransactions(t.sb, { transactions: t.db.ob_transactions, items, months, userId: U });
  globalThis.fetch = realFetch;
  const m = (id) => t.db.ob_transaction_mappings.find((x) => x.transaction_id === id);
  check(m(1)?.confirmed === true && m(1).item_id === 20, 'next month the same amount files itself');
  check(m(2)?.confirmed === false && !m(2).item_id, 'a different amount waits for review');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
