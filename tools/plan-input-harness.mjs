// Runs gatherPlanInput against a snapshot of the real tables, through a tiny mock of the Supabase query builder.
import fs from 'fs';
import { pathToFileURL } from 'url';
const [, , dataFile, planFile] = process.argv;
let raw = fs.readFileSync(dataFile, 'utf8');
let text = raw.trim().startsWith('{') ? JSON.parse(raw).result : raw;
if (Array.isArray(text)) text = text.map((x) => x.text || '').join('');
const arr = text.slice(text.indexOf('[{'), text.lastIndexOf('}]') + 2);
const data = JSON.parse(JSON.parse(arr)[0].j);
function q(table) {
  let rows = [...(data[table] || [])];
  const api = {
    select() { return api; },
    eq(c, v) { rows = rows.filter((r) => r[c] == v); return api; },
    in(c, vs) { rows = rows.filter((r) => vs.map(String).includes(String(r[c]))); return api; },
    not(c, op, v) { if (op === 'is' && v === null) rows = rows.filter((r) => r[c] !== null && r[c] !== undefined); return api; },
    order(c, o = {}) { rows.sort((a, b) => (a[c] > b[c] ? 1 : -1) * (o.ascending === false ? -1 : 1)); return api; },
    limit(n) { rows = rows.slice(0, n); return api; },
    maybeSingle() { return Promise.resolve({ data: rows[0] || null }); },
    then(res, rej) { return Promise.resolve({ data: rows }).then(res, rej); },
  };
  return api;
}
const sb = { from: q };
const { gatherPlanInput } = await import(pathToFileURL(planFile).href);
const input = await gatherPlanInput(sb, 5);
const pm = input.plan_month;
console.log(JSON.stringify({
  position_today: pm.position_today,
  money_model: pm.money_model,
  fixed_lines_to_check: pm.fixed_lines_to_check,
  fixed_due_later: pm.fixed_due_later,
  prior_fixed_to_check: input.prior_month.fixed_lines_to_check,
  emergency: { monthly: input.emergency_cover.monthly_essentials, months: input.emergency_cover.months_covered, phase: input.emergency_cover.phase },
  debts: input.debts,
  goals: input.goals,
  savings: input.savings,
  scorecard: input.scorecard,
  lines_to_look_at: input.lines_to_look_at,
  spending_allowance_guide: input.spending_allowance_guide,
}, null, 1));
