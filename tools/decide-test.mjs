// Tests api/_decide.js against an in-memory copy of the tables it touches: filing a line against a one-off, splitting
// a line, and filing a transfer that pays a month's goal payments (the December case: £550 = £300 + £250).
// Usage: node tools/decide-test.mjs
import { decide, splitLine, fileGoalPayments } from '../api/_decide.js';
import { dropAlreadyHeld } from '../api/_enablebanking.js';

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
    let mode = 'select', sel = '*', patch = null, inserted = null;
    const match = (r) => filters.every((f) => f(r));
    const run = () => {
      if (mode === 'update') { db[table].filter(match).forEach((r) => Object.assign(r, patch)); return { data: null, error: null }; }
      if (mode === 'delete') { db[table] = db[table].filter((r) => !match(r)); return { data: null, error: null }; }
      if (mode === 'insert') return { data: inserted, error: null };
      return { data: db[table].filter(match).map((r) => join(table, sel, r)), error: null };
    };
    const api = {
      select(s = '*') { if (mode === 'select') sel = s; return api; },
      eq(c, v) { filters.push((r) => r[c] == v); return api; },
      in(c, vs) { filters.push((r) => vs.map(String).includes(String(r[c]))); return api; },
      not(c, op, v) { filters.push((r) => r[c] !== null && r[c] !== undefined); return api; },
      gte(c, v) { filters.push((r) => r[c] >= v); return api; },
      order() { return api; },
      limit() { return api; },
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
