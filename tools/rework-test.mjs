// Tests reworkPlan's handling of the answer: amounts stay as the household set them, words and the three bottom
// figures come from Claude, a confirmed plan is reworked from what is stored. Runs against a snapshot of the real
// tables (as plan-input-harness.mjs) with a pretend Claude that tries to put the old amounts back.
// Usage: node tools/rework-test.mjs <snapshot> <api/_plan.js>
import fs from 'fs';
import { pathToFileURL } from 'url';
const [, , dataFile, planFile] = process.argv;
let raw = fs.readFileSync(dataFile, 'utf8');
let text = raw.trim().startsWith('{') ? JSON.parse(raw).result : raw;
if (Array.isArray(text)) text = text.map((x) => x.text || '').join('');
const arr = text.slice(text.indexOf('[{'), text.lastIndexOf('}]') + 2);
const data = JSON.parse(JSON.parse(arr)[0].j);

let pass = 0, fail = 0;
const check = (ok, what) => { if (ok) { pass++; console.log('PASS ' + what); } else { fail++; console.log('FAIL ' + what); } };

const original = {
  headline: 'Pay £546.67 to Home Improvement and put £600 on Clarity.',
  last_month: { summary: 'November summary', highlights: [] },
  income: { expected: 9293.32, note: 'old note' },
  debt: [{ debt_id: 3, name: 'Amex', pay: 163.23, rationale: 'old' }, { debt_id: 4, name: 'Amazon Barclaycard', pay: 50, rationale: 'old' }],
  goals: [{ goal_id: 3, name: 'Home Improvement', allocate: 546.67, rationale: 'leaves £1,093.33' }, { goal_id: 6, name: 'SA Trip', allocate: 600, rationale: 'on Clarity' }],
  budget_changes: [{ item_id: 60, name: 'Health & Gym', current: 0, proposed: 350, scope: 'from_now_on', reason: 'old' }],
  card_strategy: 'old', road_ahead: [{ month: 'December 2026', what: 'old' }], watch_list: ['old'],
  spending_money: 658, spending_money_basis: 'old', expected_on_cards: 600, expected_on_cards_note: 'old', left_after_plan: 0, notes: 'old',
};

const mod = await import(pathToFileURL(planFile).href);
original._written_for = mod.writtenFor(original);
const edited = JSON.parse(JSON.stringify(original));
edited.goals[0].allocate = 300; edited.goals[1].allocate = 250; edited.budget_changes[0].skip = true;

const ch = mod.amountChanges(edited);
check(ch.length === 3, 'three changes found: ' + ch.map((c) => c.what + ' ' + c.was + '→' + c.now).join('; '));
check(mod.amountChanges(original).length === 0, 'no changes on the plan as written');
check(mod.amountChanges({ ...edited, _written_for: undefined }) === null, 'a plan with no record gives null');
{
  const p = JSON.parse(JSON.stringify(original));
  p._written_for = mod.writtenFor(p, [{ id: 1, description: 'Car Service', amount: 350 }, { id: 6, description: 'Payment towards SA Trip (from the plan)', amount: 250 }]);
  const oc = mod.amountChanges(p, [{ id: 1, description: '2 x tyres', amount: 145 }, { id: 6, description: 'Payment towards SA Trip (from the plan)', amount: 250 }]);
  check(oc.length === 1 && oc[0].was === 350 && oc[0].now === 145, 'an edited one-off is a change; the plan\'s own goal payments are not: ' + JSON.stringify(oc));
  check(mod.amountChanges(p).length === 0, 'one-offs not compared when not given');
}

// Pretend Claude: new words, but it tries to put the old amounts back and to drop a debt.
let sentBody = null;
globalThis.fetch = async (url, opts) => {
  sentBody = JSON.parse(opts.body);
  const answer = {
    headline: 'NEW headline', income: { expected: 1, note: 'NEW note' },
    debt: [{ debt_id: 3, name: 'Amex', pay: 999, rationale: 'NEW amex' }],
    goals: [{ goal_id: 3, name: 'Home Improvement', allocate: 546.67, rationale: 'NEW hi' }, { goal_id: 6, name: 'SA Trip', allocate: 600, rationale: 'NEW sa' }],
    budget_changes: [{ item_id: 60, name: 'Health & Gym', current: 0, proposed: 400, scope: 'this_month', reason: 'NEW reason' }],
    card_strategy: 'NEW cards', road_ahead: [{ month: 'January 2027', what: 'NEW jan' }], watch_list: ['NEW watch'],
    spending_money: 904.68, spending_money_basis: 'NEW basis', expected_on_cards: 250, expected_on_cards_note: 'NEW note', left_after_plan: -5, notes: 'NEW notes',
  };
  return { ok: true, status: 200, json: async () => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(answer) }] }) };
};
process.env.ANTHROPIC_API_KEY = 'test';

const makeSb = (row) => {
  const written = [];
  const q = (table) => {
    let rows = table === 'month_plans' ? (row ? [row] : []) : [...(data[table] || [])];
    const api = {
      select() { return api; },
      eq(c, v) { rows = rows.filter((r) => r[c] == v); return api; },
      in(c, vs) { rows = rows.filter((r) => vs.map(String).includes(String(r[c]))); return api; },
      not(c, op, v) { if (op === 'is' && v === null) rows = rows.filter((r) => r[c] !== null && r[c] !== undefined); return api; },
      order(c, o = {}) { rows.sort((a, b) => (a[c] > b[c] ? 1 : -1) * (o.ascending === false ? -1 : 1)); return api; },
      limit(n) { rows = rows.slice(0, n); return api; },
      range(a, b) { rows = rows.slice(a, b + 1); return api; },
      update(v) { written.push({ table, v }); return { eq: async () => ({ error: null }) }; },
      maybeSingle() { return Promise.resolve({ data: rows[0] || null }); },
      then(res, rej) { return Promise.resolve({ data: rows }).then(res, rej); },
    };
    return api;
  };
  return { sb: { from: q }, written };
};

// 1. A draft: reworked from the edited copy the page sends.
{
  const { sb, written } = makeSb({ id: 1, month_id: 5, status: 'draft', plan: original, input: { _run: { x: 1 } } });
  const r = await mod.reworkPlan(sb, 5, edited);
  const p = r.plan;
  check(p.goals[0].allocate === 300 && p.goals[1].allocate === 250, 'goal amounts stay 300 and 250');
  check(p.debt.length === 2 && p.debt[0].pay === 163.23 && p.debt[1].pay === 50, 'debt amounts and both debts kept');
  check(p.income.expected === 9293.32 && p.income.note === 'NEW note', 'income kept, note rewritten');
  check(p.budget_changes[0].proposed === 350 && p.budget_changes[0].skip === true && p.budget_changes[0].scope === 'from_now_on' && p.budget_changes[0].reason === 'NEW reason', 'budget change kept as set, reason rewritten');
  check(p.goals[0].rationale === 'NEW hi' && p.debt[0].rationale === 'NEW amex' && p.debt[1].rationale === 'old', 'rationales rewritten where given, kept where not');
  check(p.headline === 'NEW headline' && p.card_strategy === 'NEW cards' && p.road_ahead[0].month === 'January 2027' && p.watch_list[0] === 'NEW watch', 'words rewritten');
  check(p.spending_money === 904.68 && p.expected_on_cards === 250 && p.left_after_plan === 0, 'bottom figures from the rework, never negative');
  check(p.last_month.summary === 'November summary', 'last month left alone');
  check(mod.amountChanges(p).length === 0, 'after the rework nothing reads as changed');
  check(typeof p._reworked_at === 'string', 'rework time recorded');
  check(written.length === 1 && written[0].v.plan === p && written[0].v.input._run.x === 1 && written[0].v.input._rework_run, 'saved once, original run kept, rework run added');
  check(!('status' in written[0].v), 'status not changed');
  const userMsg = sentBody.messages[0].content;
  check(/towards Home Improvement: 546\.67 → 300/.test(userMsg) && /towards SA Trip: 600 → 250/.test(userMsg), 'Claude is told what changed');
  check(!/_written_for/.test(userMsg) && !/November summary/.test(userMsg), 'Claude is not sent the bookkeeping or last month');
  check(sentBody.output_config.format.schema.required.indexOf('last_month') === -1, 'rework schema has no last_month');
  check(/REWORKING A PLAN/.test(sentBody.system), 'rework instructions in the system prompt');
}

// 2. A confirmed plan: reworked from what is stored; what the page sends is ignored.
{
  const stored = JSON.parse(JSON.stringify(edited));
  const { sb } = makeSb({ id: 1, month_id: 5, status: 'confirmed', plan: stored, input: {} });
  const tampered = JSON.parse(JSON.stringify(edited)); tampered.goals[0].allocate = 5000;
  const r = await mod.reworkPlan(sb, 5, tampered);
  check(r.plan.goals[0].allocate === 300, 'confirmed plan: stored amounts used, page copy ignored');
  check(/already confirmed and carried out/.test(sentBody.messages[0].content), 'confirmed plan: Claude told it is carried out');
  check(r.status === 'confirmed', 'confirmed plan stays confirmed');
}

// 3. No plan, bad plan.
{
  const { sb } = makeSb(null);
  let e = null; try { await mod.reworkPlan(sb, 5, edited); } catch (x) { e = x; }
  check(e && e.statusCode === 404, 'no plan: 404');
  const { sb: sb2 } = makeSb({ id: 1, month_id: 5, status: 'draft', plan: original, input: {} });
  e = null; try { await mod.reworkPlan(sb2, 5, { headline: 'x' }); } catch (x) { e = x; }
  check(e && e.statusCode === 400, 'draft with no plan sent: 400');
}

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
