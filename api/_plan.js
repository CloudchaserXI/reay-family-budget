import { workingDayOnOrBefore, nextMonthStart, allRows } from './_enablebanking.js';
// Monthly plan: gathers everything the household budget knows about the month
// just closed and the month in progress, asks Claude for a structured plan
// (review, debt payments, goal allocations, budget tweaks), and stores it as a
// draft in month_plans for the user to edit and confirm in the Plan tab.

const PRIORITY = { 1: 'Must', 2: 'Should', 3: 'Could', 4: 'Nice to have' };

// JSON schema the model must return. Mirrors what the Plan tab renders/edits.
export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'last_month', 'income', 'debt', 'card_strategy', 'goals', 'budget_changes', 'road_ahead', 'watch_list', 'spending_money', 'spending_money_basis', 'expected_on_cards', 'expected_on_cards_note', 'left_after_plan', 'notes'],
  properties: {
    headline: { type: 'string', description: 'One sentence: the state of the household finances and the single most important move this month.' },
    last_month: {
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'highlights'],
      properties: {
        summary: { type: 'string', description: 'Two or three sentences on the month just closed: income vs outgoings, where the money went, what was different from plan. If there is no data, say so plainly.' },
        highlights: {
          type: 'array',
          description: 'Up to six lines worth attention: biggest overspends, notable underspends, anything that looks like a one-off or a mistake.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['line', 'budget', 'actual', 'note'],
            properties: {
              line: { type: 'string' },
              budget: { type: 'number' },
              actual: { type: 'number' },
              note: { type: 'string' },
            },
          },
        },
      },
    },
    income: {
      type: 'object',
      additionalProperties: false,
      required: ['expected', 'note'],
      properties: {
        expected: { type: 'number', description: 'Total income to plan this month on, in pounds: confirmed credits where they exist, otherwise the budgeted figure.' },
        note: { type: 'string' },
      },
    },
    debt: {
      type: 'array',
      description: 'One entry per active debt, even if the payment is just the minimum.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['debt_id', 'name', 'pay', 'rationale'],
        properties: {
          debt_id: { type: 'integer' },
          name: { type: 'string' },
          pay: { type: 'number', description: 'Pounds to pay this month.' },
          rationale: { type: 'string' },
        },
      },
    },
    goals: {
      type: 'array',
      description: 'One entry per active goal; allocate 0 where nothing should go this month.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['goal_id', 'name', 'allocate', 'rationale'],
        properties: {
          goal_id: { type: 'integer' },
          name: { type: 'string' },
          allocate: { type: 'number', description: 'Pounds to put towards the goal this month.' },
          rationale: { type: 'string' },
        },
      },
    },
    budget_changes: {
      type: 'array',
      description: 'Lines whose figure should change, with the evidence from line_history: "from_now_on" changes the standing target (the budget learning from what really happens), "this_month" covers a known one-off. Empty if none.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['item_id', 'name', 'current', 'proposed', 'scope', 'reason'],
        properties: {
          item_id: { type: 'integer' },
          name: { type: 'string' },
          current: { type: 'number' },
          proposed: { type: 'number' },
          scope: { type: 'string', enum: ['from_now_on', 'this_month'] },
          reason: { type: 'string' },
        },
      },
    },
    card_strategy: { type: 'string', description: 'This month\'s card moves in plain English for someone who does not follow finance, 2 to 5 sentences: which card to pay and when, which card to use for spending, which card never to spend on, and roughly what it saves in interest and why.' },
    road_ahead: {
      type: 'array',
      description: 'The recovery path for the next 4 to 6 budget months, one entry per month from this one: what clears or lands that month and roughly what goes to savings. Keep each line short and specific in pounds.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['month', 'what'],
        properties: { month: { type: 'string', description: 'Budget month label, e.g. "January 2027".' }, what: { type: 'string' } },
      },
    },
    watch_list: { type: 'array', items: { type: 'string' }, description: 'Short bullets: something worth knowing, each with what to do about it in the app (set or change a target, update an expected amount, tag a payment to a goal, retire a line, check a bank line) or "nothing to do". No questions the household would have to look something up to answer.' },
    spending_money: { type: 'number', description: 'Cash to keep in the current account for day-to-day spending for the rest of this budget month, after every recommended move. Never 0.' },
    spending_money_basis: { type: 'string', description: 'One or two sentences: how spending_money was worked out from spending_allowance_guide (the base, the share of what is free, what has already been spent) and what it covers.' },
    expected_on_cards: { type: 'number', description: 'Day-to-day and one-off spending this month that cash will not cover once the plan\'s moves are made, so it will go on the cards. 0 if cash covers everything.' },
    expected_on_cards_note: { type: 'string', description: 'One sentence: which card should take it (never a promo card), what it costs in interest roughly, and when it gets paid back.' },
    left_after_plan: { type: 'number', description: 'Cash not given a job after every move, the one-offs and spending_money. 0 when the month is tight (the gap is then in expected_on_cards); never negative.' },
    notes: { type: 'string', description: 'Anything else worth saying, in plain English. Can be empty.' },
  },
};

const money = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;

// Estimated card minimum when none is typed, by issuer (researched 29 Nov 2026; the statement figure always wins):
// Halifax / Lloyds: 2.5% of the balance, at least £5. American Express: interest + 2% of the balance, at least £25.
// Barclaycard (Amazon): interest + 1% of the balance, at least £5. Anyone else: interest + 1%, at least £5 (the FCA floor).
// Never more than the balance itself.
// Whether a budget month is a usual one, whose spending says what a normal month costs. Set by hand
// (budget_months.usual true/false, with unusual_note), or else decided: not usual when it holds a week or more of
// 1–26 December (the run-up to Christmas: the budget December ends on the 23rd or so, before Christmas Day) or a week
// or more of a trip (a goal with trip dates). Unusual months still count as what happened; they are left out of the
// averages that targets and habits are judged by.
export const AWAY_DAYS_UNUSUAL = 7;
export function monthUsual(months, m, goals = []) {
  if (m.usual === true) return { usual: true };
  if (m.usual === false) return { usual: false, why: m.unusual_note || 'marked by hand as not a usual month' };
  const start = m.start_date || m.month_date;
  const end = new Date(Date.parse(nextMonthStart(months, m) + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
  const why = [];
  const day = (iso) => Date.parse(iso + 'T00:00:00Z') / 864e5;
  const overlap = (a, b) => Math.min(day(b), day(end)) - Math.max(day(a), day(start)) + 1;
  for (const y of new Set([start.slice(0, 4), end.slice(0, 4)])) if (overlap(y + '-12-01', y + '-12-26') >= AWAY_DAYS_UNUSUAL) why.push('Christmas');
  for (const g of goals || []) {
    if (g.is_active === false || !g.trip_from || !g.trip_to) continue;
    const away = overlap(g.trip_from, g.trip_to);
    if (away >= AWAY_DAYS_UNUSUAL) why.push('away ' + Math.round(away) + ' days (' + g.name + ')');
  }
  return why.length ? { usual: false, why: why.join(', ') } : { usual: true };
}

export function estimateMinimum(d) {
  const bal = money(d.balance); if (bal <= 0) return { amount: 0, basis: 'nothing owed' };
  const promo = Math.min(bal, money(d.promo_balance));
  const interest = ((bal - promo) * (Number(d.apr) || 0) + promo * (Number(d.promo_apr) || 0)) / 1200;
  const n = (d.name || '').toLowerCase();
  let amt, basis;
  if (/halifax|lloyds|bank of scotland|mbna/.test(n)) { amt = Math.max(5, bal * 0.025); basis = 'Halifax/Lloyds rule: 2.5% of the balance, at least £5'; }
  else if (/amex|american express/.test(n)) { amt = Math.max(25, interest + bal * 0.02); basis = 'American Express rule: interest + 2% of the balance, at least £25'; }
  else if (/barclay|amazon/.test(n)) { amt = Math.max(5, interest + bal * 0.01); basis = 'Barclaycard rule: interest + 1% of the balance, at least £5'; }
  else { amt = Math.max(5, interest + bal * 0.01); basis = 'general UK rule: interest + 1% of the balance, at least £5'; }
  return { amount: money(Math.min(bal, amt)), basis: basis + ' (estimate; the statement figure wins)' };
}

// Spending money for a month. "free" is income less fixed outgoings, one-offs and the month's committed instalments.
// The base (the household's day-to-day targets added up) is kept whatever happens; above it a shrinking share is
// spending money and the rest goes to cards and savings. Base and bands agreed with Jarryd, 1 Dec 2026.
export const ALLOWANCE = { startingBase: 1200, bands: [{ width: 1000, share: 0.3 }, { width: 1000, share: 0.2 }, { width: Infinity, share: 0.1 }] };
export function spendingAllowance(free, base = ALLOWANCE.startingBase) {
  const f = money(free);
  let extra = 0, left = Math.max(0, f - base);
  for (const b of ALLOWANCE.bands) { const part = Math.min(left, b.width); extra += part * b.share; left -= part; if (left <= 0) break; }
  const allowance = money(base + extra);
  return { free_after_one_offs_and_commitments: f, base, allowance_for_month: allowance, for_cards_and_savings: money(Math.max(0, f - allowance)), ...(f < base ? { short_of_base_by: money(base - f) } : {}) };
}

// Budget months run payday to payday. Payday is the 25th, or the Friday before when the 25th is a weekend.
function paydayIso(y, m) { // m: 0-11, the calendar month the payday falls in; weekends and bank holidays move it back
  return workingDayOnOrBefore(y, m, 25);
}
// Pay runs learned from the bank: for each salary line, either "last working day of the month" or a fixed day that moves
// to the Friday before when it falls on a weekend. Learned from confirmed credits; a payment that landed on a Friday
// may have been brought forward, so a Monday-to-Thursday credit shows the true day best.
function lastWorkingDayIso(y, m) {
  return workingDayOnOrBefore(y, m, 31);
}
function learnPayRule(dates) {
  if (!dates.length) return null;
  const parts = dates.map((iso) => ({ iso, y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)) - 1, day: Number(iso.slice(8, 10)), wd: new Date(iso + 'T00:00:00Z').getUTCDay() }));
  if (parts.some((x) => x.day >= 26 && x.iso === lastWorkingDayIso(x.y, x.m))) return { type: 'last_working_day' };
  const weekday = parts.filter((x) => x.wd >= 1 && x.wd <= 4);
  const day = (weekday.length ? weekday : parts).reduce((mx, x) => Math.max(mx, x.day), 0);
  return { type: 'day', day };
}
function payDateFor(rule, y, m) {
  if (rule.type === 'last_working_day') return lastWorkingDayIso(y, m);
  return workingDayOnOrBefore(y, m, rule.day);
}
// The budget months that can fund a bill due on a date, each with the pay runs that land in it before the due date.
// A month counts when at least one pay run lands before the bill; the planner sees which (e.g. only Charlie's).
function fundingMonths(planMonthDate, dueIso, payRules) {
  const out = [];
  if (!planMonthDate || !dueIso) return out;
  let y = Number(planMonthDate.slice(0, 4)), m = Number(planMonthDate.slice(5, 7)) - 1;
  for (let guard = 0; guard < 36; guard++) {
    const start = m === 0 ? paydayIso(y - 1, 11) : paydayIso(y, m - 1);
    if (start > dueIso) break;
    const end = paydayIso(y, m); // the next month's start
    const runs = [];
    for (const pr of payRules) {
      for (const [yy, mm] of [[m === 0 ? y - 1 : y, m === 0 ? 11 : m - 1], [y, m]]) {
        const d = payDateFor(pr.rule, yy, mm);
        if (d >= start && d < end && d <= dueIso) runs.push({ pay: pr.line, date: d });
      }
    }
    const label = new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    if (runs.length || !payRules.length) out.push({ month: label, pay_runs_before_due: runs.sort((a, b) => (a.date < b.date ? -1 : 1)) });
    m += 1; if (m > 11) { m = 0; y += 1; }
  }
  return out;
}
// The budget months from the plan month up to and including the one a date falls in. A budget month labelled
// "February 2027" starts on the January 2027 payday, so a bill due on 30 Jan 2027 is paid from February's money.
function budgetMonthsUntil(planMonthDate, dueIso) {
  const out = [];
  if (!planMonthDate || !dueIso) return out;
  let y = Number(planMonthDate.slice(0, 4)), m = Number(planMonthDate.slice(5, 7)) - 1;
  for (let guard = 0; guard < 36; guard++) {
    const start = m === 0 ? paydayIso(y - 1, 11) : paydayIso(y, m - 1);
    if (start > dueIso) break;
    out.push(new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }));
    m += 1; if (m > 11) { m = 0; y += 1; }
  }
  return out;
}

function dayBefore(iso) {
  if (!iso) return null;
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Builds the data snapshot for the plan month and the month before it.
export async function gatherPlanInput(sb, monthId) {
  const [{ data: months }, { data: categories }, { data: items }, { data: goals }, { data: debts }, { data: savingsRows }, { data: notesRow }, { data: feedRows }] = await Promise.all([
    sb.from('budget_months').select('id, month_label, month_date, start_date, usual, unusual_note').order('month_date', { ascending: true }),
    sb.from('budget_categories').select('id, name, sort_order').order('sort_order'),
    sb.from('budget_items').select('id, name, category_id, budget_amount, sort_order, is_active, is_essential, is_holiday').eq('is_active', true).order('sort_order'),
    sb.from('budget_goals').select('id, name, target_amount, current_amount, target_date, priority, is_active, goal_type, pay_by, trip_from, trip_to, trip_extra').order('sort_order'),
    sb.from('budget_debts').select('id, name, balance, apr, min_payment, is_active, promo_balance, promo_apr, promo_end, statement_day, pay_by_day, bank_match, updated_at, ob_account_uid').eq('is_active', true).order('sort_order'),
    sb.from('savings_snapshots').select('as_of, balance').order('as_of', { ascending: false }).limit(1),
    sb.from('plan_household_notes').select('notes').eq('id', 1).maybeSingle(),
    sb.from('ob_connections').select('accounts, last_pull_at').eq('status', 'connected'),
  ]);
  const idx = (months || []).findIndex((m) => m.id === Number(monthId));
  if (idx < 0) throw new Error('Month not found');
  const planMonth = months[idx];
  const priorMonth = idx > 0 ? months[idx - 1] : null;
  const nextMonth = months[idx + 1] || null;
  const monthIds = [planMonth.id, priorMonth?.id].filter(Boolean);

  // An older-history month (history_only) counts only once its bank lines are filed: an empty one would average as zero.
  const unfilled = await emptyHistoryMonths(sb, months.slice(Math.max(0, idx - 12), idx));
  const historyMonths = months.slice(Math.max(0, idx - 6), idx).filter((m) => !unfilled.has(m.id)); // closed months, oldest first
  // Habits and averages are judged on usual months only: up to six of them from the last twelve, so one Christmas or one
  // holiday does not set what a normal month should cost.
  const usualOf = (m) => (unfilled.has(m.id) ? { usual: false, why: 'its bank history is not filed and reviewed yet' } : monthUsual(months, m, goals));
  const usualMonths = months.slice(Math.max(0, idx - 12), idx).filter((m) => usualOf(m).usual).slice(-6);
  const lookback = [...new Set([...historyMonths, ...usualMonths])];
  const [{ data: histActuals }, { data: histOverrides }] = await Promise.all([
    sb.from('month_actuals').select('month_id, item_id, actual_amount').in('month_id', lookback.map((m) => m.id).concat([-1])),
    sb.from('month_budgets').select('month_id, item_id, budget_amount').in('month_id', lookback.map((m) => m.id).concat([-1])),
  ]);
  const [{ data: actuals }, { data: overrides }, { data: adhoc }, { data: mappings }, { data: oneoffs }, { data: paidRows }, { data: otherPays }, { data: oneoffPays }, { data: priorPlan }] = await Promise.all([
    sb.from('month_actuals').select('month_id, item_id, actual_amount').in('month_id', monthIds),
    sb.from('month_budgets').select('month_id, item_id, budget_amount').in('month_id', monthIds),
    sb.from('month_adhoc_income').select('month_id, description, amount').in('month_id', monthIds),
    sb.from('ob_transaction_mappings').select('month_id, confirmed, ignored').in('month_id', monthIds),
    sb.from('month_oneoffs').select('id, month_id, description, amount, goal_id, paid').in('month_id', monthIds),
    // last bank payment per line before the plan month, for when each direct debit is due
    allRows(() => sb.from('ob_transaction_mappings').select('item_id, month_id, ob_transactions(transaction_date, amount, description, account_id)').eq('confirmed', true).eq('ignored', false).not('item_id', 'is', null).order('id')).then((data) => ({ data })),
    sb.from('debt_payments').select('debt_id, month_id, paid_on, amount, note').eq('month_id', Number(monthId)),
    sb.from('ob_transaction_mappings').select('oneoff_id, ob_transactions(amount, account_id)').eq('confirmed', true).eq('ignored', false).not('oneoff_id', 'is', null),
    priorMonth
      ? sb.from('month_plans').select('status, plan, confirmed_at').eq('month_id', priorMonth.id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  // For the scorecard: dated card balances, each month's plan, and card payments made from other accounts.
  const scoreMonths = [...historyMonths, planMonth];
  const scoreIds = scoreMonths.map((m) => m.id);
  const [{ data: balanceRows }, { data: planRows }, { data: allOtherPays }, { data: scoreAdhoc }] = await Promise.all([
    sb.from('debt_balance_history').select('debt_id, as_of, balance').order('as_of', { ascending: true }),
    sb.from('month_plans').select('month_id, status, plan').in('month_id', scoreIds),
    sb.from('debt_payments').select('debt_id, month_id, paid_on, amount').in('month_id', scoreIds),
    sb.from('month_adhoc_income').select('month_id, amount').in('month_id', scoreIds),
  ]);
  // Purchases on the cards in the bank feed are filed on budget lines like any other spending. These say which bank
  // lines came from a card, so the plan can tell what left the current account from what went on a card. A payment
  // to a card is not spending (it is debt coming down), so nothing is counted twice.
  const cardAccounts = new Map(); // feed account id -> debt id (null when the account is not linked to a card)
  for (const r of feedRows || []) for (const a of r.accounts || []) if (a.role === 'card' || a.cash_account_type === 'CARD') cardAccounts.set(String(a.uid), a.debt_id != null ? Number(a.debt_id) : null);
  for (const d of debts || []) if (d.ob_account_uid != null && cardAccounts.has(String(d.ob_account_uid))) cardAccounts.set(String(d.ob_account_uid), d.id);
  const onCard = (t) => !!t && t.account_id != null && cardAccounts.has(String(t.account_id));
  const spendOf = (t) => { const a = parseFloat(t?.amount) || 0; return a < 0 ? Math.abs(a) : -Math.abs(a); }; // a refund comes off
  const cardOnLine = {}; // "month|line" -> purchases on cards filed on that line
  const cardOnDebt = {}; // "month|debt" -> purchases on that card (lines and one-offs)
  const oneoffOnCard = {}; // one-off id -> paid on a card
  let cardLinesFrom = null;
  const addCard = (monthId, t) => {
    const debtId = cardAccounts.get(String(t.account_id));
    if (debtId != null) cardOnDebt[monthId + '|' + debtId] = (cardOnDebt[monthId + '|' + debtId] || 0) + spendOf(t);
    if (t.transaction_date && (!cardLinesFrom || t.transaction_date < cardLinesFrom)) cardLinesFrom = t.transaction_date;
  };
  for (const r of paidRows || []) {
    const t = r.ob_transactions; if (!onCard(t)) continue;
    cardOnLine[r.month_id + '|' + r.item_id] = (cardOnLine[r.month_id + '|' + r.item_id] || 0) + spendOf(t);
    addCard(r.month_id, t);
  }
  for (const r of oneoffPays || []) {
    const t = r.ob_transactions; if (!onCard(t)) continue;
    oneoffOnCard[r.oneoff_id] = (oneoffOnCard[r.oneoff_id] || 0) + Math.abs(parseFloat(t.amount) || 0);
    const o = (oneoffs || []).find((x) => x.id === r.oneoff_id);
    if (o) addCard(o.month_id, t);
  }

  // A direct debit's due date in the plan month: the calendar day it last went out, placed inside the month.
  const planStart = planMonth.start_date || planMonth.month_date;
  const lastPaid = {};
  for (const row of paidRows || []) {
    const t = row.ob_transactions;
    if (!t || !(parseFloat(t.amount) < 0) || t.transaction_date >= planStart) continue;
    if (!lastPaid[row.item_id] || t.transaction_date > lastPaid[row.item_id]) lastPaid[row.item_id] = t.transaction_date;
  }
  const dueIn = (itemId) => {
    const last = lastPaid[itemId]; if (!last) return null;
    const day = Number(last.slice(8, 10)); const st = new Date(planStart + 'T00:00:00Z');
    let y = st.getUTCFullYear(), mo = st.getUTCMonth(); if (day < st.getUTCDate()) { mo += 1; if (mo > 11) { mo = 0; y += 1; } }
    const dim = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, mo, Math.min(day, dim))).toISOString().slice(0, 10);
  };
  const plus4 = (iso) => new Date(new Date(iso + 'T00:00:00Z').getTime() + 4 * 864e5).toISOString().slice(0, 10);
  // Where the month in progress stands on the latest bank data: in, out by kind, cash left from this month's
  // money, and what is still due in and out. All from confirmed bank lines (plus any cash amounts typed).
  const dataUpTo = (paidRows || []).reduce((mx, r) => { const d = r.ob_transactions?.transaction_date; return d && d > mx ? d : mx; }, '');
  const positionToday = ({ lines, kindOf, income, adhocRows, oneOffRows, dueLater, fixedReview, startIso }) => {
    const got = (k) => money(lines.filter((l) => kindOf(l.category) === k).reduce((s, l) => s + (l.actual || 0), 0));
    const adhoc = money(adhocRows.reduce((s, a) => s + (parseFloat(a.amount) || 0), 0));
    const received = money(got('income') + adhoc);
    const stillIn = income.map((l) => ({ line: l.name, expected: money(Math.max(0, (l.budget || 0) - (l.actual || 0))) })).filter((x) => x.expected > 0);
    const card = (k) => money(lines.filter((l) => kindOf(l.category) === k).reduce((s, l) => s + (l.on_cards || 0), 0));
    const oneoffsPaid = money(oneOffRows.filter((o) => oneoffFromIncome(o)).reduce((s, o) => s + oneoffPaidSoFar(o), 0));
    const oneoffsCard = money(oneOffRows.filter((o) => oneoffFromIncome(o)).reduce((s, o) => s + Math.min(oneoffPaidSoFar(o), oneoffOnCard[o.id] || 0), 0));
    // From the current account only: anything bought on a card has not left the account yet.
    const out = { direct_debits_paid: money(got('fixed') - card('fixed')), card_payments_and_savings_moved: got('commit'), day_to_day_spent: money(got('variable') - card('variable')), one_offs_paid: money(oneoffsPaid - oneoffsCard) };
    const onCards = { day_to_day: card('variable'), bills: card('fixed'), one_offs: oneoffsCard };
    const fixedStill = [...dueLater.map((x) => ({ line: x.line, amount: x.expected, due: x.due })), ...fixedReview.filter((x) => x.status === 'missing').map((x) => ({ line: x.line, amount: x.expected, due: x.usually_due || 'overdue' }))];
    const oneoffsStill = oneOffRows.filter((o) => !o.paid && oneoffFromIncome(o)).map((o) => ({ description: o.description, amount: money(oneoffCost(o) - oneoffPaidSoFar(o)) })).filter((x) => x.amount > 0);
    const cashLeft = money(received - out.direct_debits_paid - out.card_payments_and_savings_moved - out.day_to_day_spent - out.one_offs_paid);
    const accs = (feedRows || []).flatMap((r) => r.accounts || []).filter((a) => a.cash_account_type !== 'CARD' && a.balance != null && a.use_balance !== false);
    const held = money(paidEarlyFor(nextMonth).reduce((t, x) => t + x.amount, 0));
    const carried = accs.length ? money(accs.reduce((t, a) => t + (parseFloat(a.balance) || 0), 0) - held - cashLeft) : null;
    return {
      bank_data_up_to: dataUpTo || null,
      // The real current-account balance from the bank feed, when connected (cards are under debts).
      current_account_balance: (() => { const accs = (feedRows || []).flatMap((r) => r.accounts || []).filter((a) => a.cash_account_type !== 'CARD' && a.balance != null && a.use_balance !== false); return accs.length ? accs.map((a) => ({ account: a.name || a.product || 'current account', balance: money(a.balance), as_of: a.balance_at || null })) : null; })(),
      days_since_payday: startIso ? Math.max(0, Math.round((Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(startIso)) / 864e5)) : null,
      income_received: received,
      income_still_expected: stillIn,
      ...(() => { const e = paidEarlyFor(nextMonth); return e.length ? { next_months_pay_already_in_the_account: { for_month: nextMonth.month_label, total: money(e.reduce((s, x) => s + x.amount, 0)), lines: e } } : {}; })(),
      ...(() => { const e = paidEarlyFor(planMonth); return e.length ? { this_months_pay_that_came_early: e } : {}; })(),
      gone_out_so_far: out,
      put_on_cards_so_far: { ...onCards, total: money(onCards.day_to_day + onCards.bills + onCards.one_offs) },
      cash_left_from_this_months_money: cashLeft,
      ...(carried !== null && Math.abs(carried) >= 1 ? { carried_in_from_last_month: carried } : {}),
      next_pay_after_this_month: nextPay(),
      direct_debits_still_to_go: { total: money(fixedStill.reduce((s, x) => s + (x.amount || 0), 0)), lines: fixedStill },
      one_offs_still_to_pay_from_income: { total: money(oneoffsStill.reduce((s, x) => s + x.amount, 0)), items: oneoffsStill },
    };
  };
  const incomeLines = (items || []).filter((it) => /^income$/i.test((categories || []).find((c) => c.id === it.category_id)?.name || '') && money(it.budget_amount) > 0);
  // Pay that landed before the month it is for: the next month's, already sitting in the account, and this month's own.
  const incomeName = new Map((items || []).filter((it) => /^income$/i.test((categories || []).find((c) => c.id === it.category_id)?.name || '')).map((it) => [it.id, it.name]));
  const paidEarlyFor = (m) => (m ? (paidRows || []).filter((r) => r.month_id === m.id && incomeName.has(r.item_id) && parseFloat(r.ob_transactions?.amount) > 0 && r.ob_transactions.transaction_date < (m.start_date || m.month_date))
    .map((r) => ({ line: incomeName.get(r.item_id), amount: money(r.ob_transactions.amount), date: r.ob_transactions.transaction_date })) : []);
  const payRules = incomeLines.map((it) => {
    // Pay that came before its month began (Christmas) says nothing about the usual payday.
    const early = (r) => { const m = (months || []).find((x) => x.id === r.month_id); return !!m && r.ob_transactions?.transaction_date < (m.start_date || m.month_date); };
    const dates = (paidRows || []).filter((r) => r.item_id === it.id && !early(r) && parseFloat(r.ob_transactions?.amount) >= 500).map((r) => r.ob_transactions.transaction_date).filter(Boolean);
    const rule = learnPayRule(dates);
    return rule ? { line: it.name, rule } : null;
  }).filter(Boolean);
  // The budget months that can fund a bill, with pay that has already come early shown on the day it really landed.
  const fundableBy = (dueIso) => {
    const came = new Map(paidEarlyFor(planMonth).map((e) => [e.line, e.date]));
    return fundingMonths(planMonth.month_date, dueIso, payRules).map((fm, i) => (i === 0 && fm.month === planMonth.month_label
      ? { ...fm, pay_runs_before_due: fm.pay_runs_before_due.map((r) => (came.has(r.pay) ? { pay: r.pay, date: came.get(r.pay), already_in: true } : r)) } : fm));
  };
  // When the next pay lands after this budget month ends: what this month's money has to last until.
  const nextPay = () => {
    const from = nextMonthStart(months, planMonth);
    let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)) - 1;
    return payRules.map((pr) => {
      let d = payDateFor(pr.rule, y, m);
      if (d < from) d = payDateFor(pr.rule, m === 11 ? y + 1 : y, (m + 1) % 12);
      return { pay: pr.line, date: d, days_from_today: Math.round((Date.parse(d) - Date.parse(new Date().toISOString().slice(0, 10))) / 864e5) };
    }).sort((a, b) => (a.date < b.date ? -1 : 1));
  };
  // One-offs come out of this month's income unless they spend a saving-up goal's savings (paying-off goal payments are income).
  // Bank lines filed against a one-off: what it has cost so far. A one-off costs its bank lines once paid, and at
  // least its planned amount until then; with no bank lines, a ticked one-off cost its planned amount.
  const oneoffLinked = {};
  for (const r of oneoffPays || []) oneoffLinked[r.oneoff_id] = (oneoffLinked[r.oneoff_id] || 0) + Math.abs(parseFloat(r.ob_transactions?.amount) || 0);
  const oneoffCost = (o) => { const l = oneoffLinked[o.id] || 0; const a = parseFloat(o.amount) || 0; return l > 0 ? (o.paid ? l : Math.max(a, l)) : a; };
  const oneoffPaidSoFar = (o) => { const l = oneoffLinked[o.id] || 0; return l > 0 ? l : (o.paid ? parseFloat(o.amount) || 0 : 0); };
  const oneoffFromIncome = (o) => { if (!o.goal_id) return true; const g = (goals || []).find((x) => x.id === o.goal_id); return !g || g.goal_type === 'spend'; };
  const catName = (id) => (categories || []).find((c) => c.id === id)?.name || 'Other';
  const linesFor = (m) => {
    if (!m) return null;
    const lines = (items || []).map((it) => {
      const ov = (overrides || []).find((o) => o.month_id === m.id && o.item_id === it.id);
      const ac = (actuals || []).find((a) => a.month_id === m.id && a.item_id === it.id);
      const isCommit = /saving|debt/i.test(catName(it.category_id));
      const budget = money(ov ? ov.budget_amount : isCommit ? 0 : it.budget_amount); // Savings & debt lines are set by the plan
      const actual = ac ? money(ac.actual_amount) : null;
      const oc = money(cardOnLine[m.id + '|' + it.id]);
      return { item_id: it.id, name: it.name, category: catName(it.category_id), budget, actual, ...(oc ? { on_cards: oc } : {}), variance: actual === null ? null : money(budget - actual) };
    });
    const sum = (arr, k) => money(arr.reduce((s, l) => s + (l[k] || 0), 0));
    const income = lines.filter((l) => l.category === 'Income');
    const out = lines.filter((l) => l.category !== 'Income');
    const adhocRows = (adhoc || []).filter((a) => a.month_id === m.id);
    const maps = (mappings || []).filter((x) => x.month_id === m.id);
    const startIso = m.start_date || m.month_date;
    const endIso = m === planMonth ? dayBefore(nextMonthStart(months, planMonth)) : dayBefore(planMonth.start_date || planMonth.month_date);
    const today = new Date().toISOString().slice(0, 10);
    const days = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5) + 1;
    const oneOffRows = (oneoffs || []).filter((o) => o.month_id === m.id);
    const kindOf = (cat) => { const n = (cat || '').toLowerCase(); return n === 'income' ? 'income' : n.startsWith('fixed') ? 'fixed' : (n.includes('saving') || n.includes('debt')) ? 'commit' : 'variable'; };
    const sumK = (k, f) => money(lines.filter((l) => kindOf(l.category) === k).reduce((s, l) => s + (f(l) || 0), 0));
    // In the month in progress a debit is missing only once its usual date + 4 days has passed (day 12 with no
    // history); one not yet due is listed in fixed_due_later instead.
    const inProgress = m === planMonth && !(endIso && today > endIso);
    const dueLater = [];
    const fixedReview = lines.filter((l) => kindOf(l.category) === 'fixed').map((l) => {
      if (l.actual === null || l.actual === 0) {
        if (inProgress) {
          const due = dueIn(l.item_id);
          const late = due ? today > plus4(due) : days(startIso, today) >= 12;
          if (!late) { dueLater.push({ line: l.name, expected: l.budget, due: due || 'no history yet' }); return null; }
          return { line: l.name, expected: l.budget, status: 'missing', usually_due: due };
        }
        return { line: l.name, expected: l.budget, status: 'missing' };
      }
      if (l.budget > 0 && Math.abs(l.actual - l.budget) / l.budget > 0.05) return { line: l.name, expected: l.budget, paid: l.actual, status: 'changed' };
      return null;
    }).filter(Boolean);
    const available = money(sumK('income', (l) => l.budget) + adhocRows.reduce((s, a) => s + (parseFloat(a.amount) || 0), 0) - sumK('fixed', (l) => l.budget) - sumK('commit', (l) => l.budget) - oneOffRows.filter((o) => oneoffFromIncome(o)).reduce((s, o) => s + oneoffCost(o), 0));
    return {
      label: m.month_label,
      money_model: { fixed_expected: sumK('fixed', (l) => l.budget), fixed_paid: sumK('fixed', (l) => l.actual), savings_and_debt_planned: sumK('commit', (l) => l.budget), savings_and_debt_moved: sumK('commit', (l) => l.actual), available_for_day_to_day: available, day_to_day_spent: sumK('variable', (l) => l.actual), day_to_day_on_cards: sumK('variable', (l) => l.on_cards), left: money(available - sumK('variable', (l) => l.actual)) },
      fixed_lines_to_check: fixedReview,
      ...(m === planMonth ? { fixed_due_later: dueLater } : {}),
      start_date: startIso,
      end_date: endIso,
      days_total: endIso ? days(startIso, endIso) : null,
      days_elapsed: today >= startIso ? Math.min(days(startIso, today), endIso ? days(startIso, endIso) : 9999) : 0,
      one_offs: oneOffRows.map((o) => ({ id: o.id, description: o.description, amount: money(o.amount), paid_so_far: money(oneoffPaidSoFar(o)), paid_from: oneoffFromIncome(o) ? 'this month income' + (o.goal_id ? ' (payment towards goal ' + o.goal_id + ')' : '') : 'savings of goal ' + o.goal_id, paid: o.paid })),
      income_budget: sum(income, 'budget'),
      income_actual: sum(income, 'actual') + money(adhocRows.reduce((s, a) => s + (parseFloat(a.amount) || 0), 0)),
      outgoings_budget: sum(out, 'budget'),
      outgoings_actual: sum(out, 'actual'),
      adhoc_income: adhocRows.map((a) => ({ description: a.description, amount: money(a.amount) })),
      bank_transactions: { confirmed: maps.filter((x) => x.confirmed && !x.ignored).length, pending_review: maps.filter((x) => !x.confirmed && !x.ignored).length },
      lines,
      ...(m === planMonth ? { position_today: positionToday({ lines, kindOf, income, adhocRows, oneOffRows, dueLater, fixedReview, startIso }) } : {}),
    };
  };

  // Emergency cover: a month of essentials = the lines the household would keep paying if one of them lost a job
  // (is_essential; Fixed lines default on), each at what it actually cost.
  const essentials = (() => {
    const kind = (it) => { const n = (catName(it.category_id) || '').toLowerCase(); return n === 'income' ? 'income' : n.startsWith('fixed') ? 'fixed' : (n.includes('saving') || n.includes('debt')) ? 'commit' : 'variable'; };
    let total = 0; const parts = [];
    for (const it of items || []) {
      const k = kind(it); if (k === 'income' || !it.is_essential) continue;
      const std = money(it.budget_amount);
      if (k === 'fixed') {
        // What actually went out in the last full month; a line that did not go out does not count.
        const paid = priorMonth ? (actuals || []).find((a) => a.month_id === priorMonth.id && a.item_id === it.id) : null;
        const amt = priorMonth ? money(paid?.actual_amount) : std;
        total += amt; parts.push({ line: it.name, monthly: amt });
        continue;
      }
      {
        const prior = priorMonth ? (actuals || []).find((a) => a.month_id === priorMonth.id && a.item_id === it.id) : null;
        const amt = std > 0 ? std : money(prior?.actual_amount);
        total += amt; parts.push({ line: it.name, monthly: amt });
      }
    }
    return { monthly_essentials: money(total), essential_lines: parts };
  })();
  const efGoal = (goals || []).find((g) => g.is_active !== false && /emergency/i.test(g.name));
  const efSaved = money(efGoal?.current_amount);
  const monthsCovered = essentials.monthly_essentials > 0 ? Math.round((efSaved / essentials.monthly_essentials) * 10) / 10 : null;
  const tier = monthsCovered === null ? null : monthsCovered < 3 ? 3 : monthsCovered < 6 ? 6 : 12;
  const highRateDebt = (debts || []).some((d) => (Number(d.apr) || 0) >= 10 && money(d.balance) - money(d.promo_balance) > 0);
  const phase = monthsCovered === null ? 'unknown (no emergency fund or essentials yet)'
    : monthsCovered < 3 ? (highRateDebt ? 'stabilise: split spare money between the high-rate card and the 3-month cushion, as the household prefers' : 'cushion: build the emergency fund to 3 months first')
    : monthsCovered < 6 ? 'build: grow the cushion towards 6 months at lower pressure; Should goals get funded alongside'
    : 'balanced: 6+ months covered; keep the 12-month tier ticking over and let Could / Nice-to-have goals in';

  const planView = linesFor(planMonth);
  const priorView = linesFor(priorMonth);
  const holidayIds = new Set((items || []).filter((it) => it.is_holiday).map((it) => it.id));
  const kindOfItem = (it) => { const n = (catName(it.category_id) || '').toLowerCase(); return n === 'income' ? 'income' : n.startsWith('fixed') ? 'fixed' : (n.includes('saving') || n.includes('debt')) ? 'commit' : 'variable'; };
  const everyActual = [...(histActuals || []), ...(actuals || []).filter((a) => a.month_id === planMonth.id)];
  const actualOf = (mId, itemId) => money(everyActual.find((x) => x.month_id === mId && x.item_id === itemId)?.actual_amount);
  const cardLineIds = new Set((items || []).filter((i) => /credit card payment/i.test(i.name)).map((i) => i.id));
  // Every payment to a card, any month: bank lines filed on Credit Card Payments that name the card, plus typed ones.
  const cardPayments = (d) => [
    ...(d.bank_match ? (paidRows || []).filter((r) => cardLineIds.has(r.item_id) && !onCard(r.ob_transactions) && parseFloat(r.ob_transactions?.amount) < 0 && (r.ob_transactions?.description || '').toUpperCase().includes(d.bank_match.toUpperCase())).map((r) => ({ month_id: r.month_id, date: r.ob_transactions.transaction_date, amount: money(Math.abs(parseFloat(r.ob_transactions.amount))) })) : []),
    ...(allOtherPays || []).filter((x) => x.debt_id === d.id).map((x) => ({ month_id: x.month_id, date: x.paid_on, amount: money(x.amount) })),
  ];
  const dayGap = (a, b) => Math.round(Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
  // New spending on a card between two dated balances: the rise in the balance, plus what was paid in between,
  // less the interest added (on the statement day, so only counted when one falls between the two dates). An
  // estimate, never below zero: a payment or the interest can take a day or two to reach the balance.
  const cardSpending = (d, startIso, endIso, inProgress) => {
    const rs = (balanceRows || []).filter((r) => r.debt_id === d.id).map((r) => ({ date: String(r.as_of).slice(0, 10), balance: money(r.balance) }));
    if (rs.length < 2) return null;
    const nearest = (iso) => rs.reduce((best, r) => (!best || dayGap(r.date, iso) < dayGap(best.date, iso) ? r : best), null);
    const first = nearest(startIso);
    const last = inProgress || !endIso ? rs[rs.length - 1] : nearest(endIso);
    if (!first || !last || dayGap(first.date, startIso) > 5 || (!inProgress && endIso && dayGap(last.date, endIso) > 5) || first.date >= last.date) return null;
    const paid = money(cardPayments(d).filter((p) => p.date > first.date && p.date <= last.date).reduce((t, p) => t + p.amount, 0));
    const promo = Math.min(first.balance, money(d.promo_balance));
    const monthly = ((first.balance - promo) * (Number(d.apr) || 0) + promo * (Number(d.promo_apr) || 0)) / 1200;
    let statements = 0;
    if (d.statement_day) for (let t = Date.parse(first.date + 'T00:00:00Z') + 864e5; t <= Date.parse(last.date + 'T00:00:00Z'); t += 864e5) if (new Date(t).getUTCDate() === Number(d.statement_day)) statements++;
    const interest = money(d.statement_day ? monthly * statements : (monthly / 30) * dayGap(first.date, last.date));
    return { from: first.date, to: last.date, balance_from: first.balance, balance_to: last.balance, paid_between: paid, interest_estimate: interest, new_spending_estimate: money(Math.max(0, last.balance - first.balance + paid - interest)) };
  };
  // One row per budget month (closed months, then the month in progress): what came in, what it went on, and what
  // each plan asked for against what happened. This is what the plan learns the household's habits from.
  const scorecard = scoreMonths.map((m) => {
    const inProgress = m === planMonth;
    const startIso = m.start_date || m.month_date;
    const after = months[months.indexOf(m) + 1];
    const endIso = after ? dayBefore(after.start_date || after.month_date) : null;
    const sumKind = (k) => money((items || []).filter((it) => kindOfItem(it) === k).reduce((t, it) => t + actualOf(m.id, it.id), 0));
    const adhocIn = money((scoreAdhoc || []).filter((a) => a.month_id === m.id).reduce((t, a) => t + (parseFloat(a.amount) || 0), 0));
    const income = money(sumKind('income') + adhocIn);
    const fixed = sumKind('fixed');
    const dayToDay = sumKind('variable');
    const toCards = money((items || []).filter((it) => cardLineIds.has(it.id)).reduce((t, it) => t + actualOf(m.id, it.id), 0));
    const plan = (planRows || []).find((p) => p.month_id === m.id)?.plan || null;
    const cards = (debts || []).map((d) => {
      const asked = plan ? (plan.debt || []).find((x) => x.debt_id === d.id) : null;
      const spend = cardSpending(d, startIso, endIso, inProgress);
      // Purchases filed line by line from the feed when the card has any this month; otherwise the estimate from its balance.
      const filed = cardOnDebt[m.id + '|' + d.id] !== undefined ? money(cardOnDebt[m.id + '|' + d.id]) : null;
      return { name: d.name, plan_asked: asked ? money(asked.pay) : null, paid: money(cardPayments(d).filter((p) => p.month_id === m.id).reduce((t, p) => t + p.amount, 0)), ...(filed !== null ? { purchases_filed: filed, balance_check: spend } : { spending: spend }) };
    });
    const filedCards = cards.filter((c) => c.purchases_filed !== undefined);
    const guessed = cards.filter((c) => c.spending);
    const blind = cards.filter((c) => c.purchases_filed === undefined && !c.spending);
    const guessedTotal = money(guessed.reduce((t, c) => t + c.spending.new_spending_estimate, 0));
    const onCards = filedCards.length || guessed.length ? money(filedCards.reduce((t, c) => t + c.purchases_filed, 0) + guessedTotal) : null;
    const cardVar = money((items || []).filter((it) => kindOfItem(it) === 'variable').reduce((t, it) => t + (cardOnLine[m.id + '|' + it.id] || 0), 0));
    const disposable = money(income - fixed);
    // dayToDay already holds the card purchases filed on lines; only the estimates for the other cards go on top.
    const spentTotal = money(dayToDay + guessedTotal);
    return {
      month: m.month_label, ...(inProgress ? { in_progress: true, note: 'figures so far, not a full month' } : {}),
      ...(() => { const u = usualOf(m); return u.usual ? {} : { usual_month: false, not_usual_because: u.why }; })(),
      income, fixed_outgoings: fixed, disposable,
      day_to_day_from_current_account: money(dayToDay - cardVar),
      spent_on_cards: onCards,
      spent_on_cards_note: onCards === null ? 'unknown: no card purchases filed and no dated balances for this month' : [filedCards.length ? 'filed line by line: ' + filedCards.map((c) => c.name).join(', ') : '', guessed.length ? 'estimated from the balance: ' + guessed.map((c) => c.name).join(', ') : '', blind.length ? 'unknown: ' + blind.map((c) => c.name).join(', ') : ''].filter(Boolean).join('; '),
      day_to_day_total: spentTotal,
      ...(() => { const h = money([...holidayIds].reduce((t, id) => t + actualOf(m.id, id), 0)); return h ? { holiday_spending: h, day_to_day_without_holiday: money(spentTotal - h) } : {}; })(),
      share_of_disposable_spent_percent: disposable > 0 && !inProgress ? Math.round((spentTotal / disposable) * 100) : null,
      paid_to_cards: toCards,
      to_savings_and_goals: money(sumKind('commit') - toCards),
      ...(monthIds.includes(m.id) ? { goal_instalments_paid: money((oneoffs || []).filter((o) => o.month_id === m.id && o.goal_id && oneoffFromIncome(o)).reduce((t, o) => t + oneoffPaidSoFar(o), 0)) } : {}),
      plan: plan ? { spending_money: money(plan.spending_money), asked_for_cards: money((plan.debt || []).reduce((t, x) => t + Math.max(0, money(x.pay)), 0)), asked_for_goals: money((plan.goals || []).reduce((t, x) => t + Math.max(0, money(x.allocate)), 0)) } : null,
      cards,
    };
  });
  // Day-to-day lines worth a question: one that has jumped, keeps growing, or swings a lot. Everything else is a
  // plain over/under and is left alone.
  const median = (xs) => { const a = [...xs].sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : 0; };
  const linesToLookAt = (items || []).filter((it) => kindOfItem(it) === 'variable' && !it.is_holiday).map((it) => {
    const closed = usualMonths.map((m) => actualOf(m.id, it.id));
    const now = actualOf(planMonth.id, it.id);
    const figure = money(it.budget_amount);
    const why = [];
    const jumped = (v, usual) => (usual > 0 ? v > Math.max(usual * 1.5, usual + 100) : v > 150);
    if (closed.length >= 2) {
      const usual = money(median(closed));
      if (jumped(now, usual)) why.push('already ' + now + ' this month against a usual ' + usual);
      const last = closed[closed.length - 1]; const before = money(median(closed.slice(0, -1)));
      if (jumped(last, before)) why.push('last month it jumped to ' + last + ' from a usual ' + before);
    } else if (closed.length === 1) {
      const usual = Math.max(closed[0], figure);
      if (jumped(now, usual)) why.push('already ' + now + ' this month against ' + closed[0] + ' last month' + (figure > 0 ? ' and a figure of ' + figure : '') + ' (only one month of history)');
    }
    if (closed.length >= 3) { const [a, b, c] = closed.slice(-3); if (a < b && b < c && c - a > Math.max(50, a * 0.2)) why.push('has risen three months running: ' + a + ', ' + b + ', ' + c); }
    if (closed.length >= 4) { const mx = Math.max(...closed), mn = Math.min(...closed), mid = median(closed); if (mx - mn > Math.max(100, mid * 0.6)) why.push('swings a lot: between ' + mn + ' and ' + mx + ' a month'); }
    return why.length ? { item_id: it.id, name: it.name, standing_figure: figure, usual_months: usualMonths.map((m, i) => ({ month: m.month_label, actual: closed[i] })), this_month_so_far: now, why } : null;
  }).filter(Boolean).sort((a, b) => Math.max(b.this_month_so_far, ...b.usual_months.map((x) => x.actual)) - Math.max(a.this_month_so_far, ...a.usual_months.map((x) => x.actual)));
  // Spending money for the month: a base needed in any month plus a shrinking share of what is free above it, so a
  // strong month leaves more to spend than a weak one while most of the extra goes to cards, savings and goals.
  const allowanceGuide = (() => {
    const pm = planView;
    const incomeExpected = money(pm.lines.filter((l) => l.category === 'Income').reduce((t, l) => t + ((l.actual || 0) > 0 ? l.actual : l.budget), 0) + pm.adhoc_income.reduce((t, a) => t + a.amount, 0));
    const fixedExpected = pm.money_model.fixed_expected;
    // One-offs the household entered; instalments a confirmed plan created are left out (they are the commitments
    // below), so the figure is the same before and after confirming.
    const oneOffs = money((oneoffs || []).filter((o) => o.month_id === planMonth.id && oneoffFromIncome(o) && !/^Payment towards .* \(from the plan\)$/.test(o.description || '')).reduce((t, o) => t + oneoffCost(o), 0));
    // This month's share of each paying-off goal, worked from what was owed when the month began, so it does not
    // move as the instalment is paid. They come off before the scale: their dates are fixed.
    const commitments = (goals || []).filter((g) => g.is_active !== false && g.goal_type === 'spend' && g.target_date).map((g) => {
      const paidThisMonth = money((oneoffs || []).filter((o) => o.month_id === planMonth.id && o.goal_id === g.id).reduce((t, o) => t + oneoffPaidSoFar(o), 0));
      const gap = money(Math.max(0, money(g.target_amount) - money(g.current_amount)) + paidThisMonth);
      const ms = fundableBy(g.target_date);
      const share = ms.length ? money(gap / ms.length) : gap;
      return share > 0 ? { goal_id: g.id, name: g.name, this_month: share, pay_by: g.pay_by === 'card' ? 'can go on a card' : 'cash only' } : null;
    }).filter(Boolean);
    const committed = money(commitments.reduce((t, c) => t + c.this_month, 0));
    const cashOnly = money(commitments.filter((c) => c.pay_by === 'cash only').reduce((t, c) => t + c.this_month, 0));
    // The base is the household's own day-to-day targets for the month, added up.
    const variableIds = new Set((items || []).filter((it) => kindOfItem(it) === 'variable' && !it.is_holiday).map((it) => it.id));
    const targets = money(pm.lines.filter((l) => variableIds.has(l.item_id)).reduce((t, l) => t + l.budget, 0));
    const base = targets > 0 ? Math.round(targets / 10) * 10 : ALLOWANCE.startingBase;
    const usual = (r) => r.day_to_day_without_holiday ?? r.day_to_day_total;
    const closedTotals = scorecard.filter((r) => !r.in_progress && r.usual_month !== false && usual(r) > 0).map(usual).sort((a, b) => a - b);
    const spent = pm.money_model.day_to_day_spent;
    // A trip in this budget month: the extra the household expects to spend while away (beyond a normal month), shared
    // by the days away that fall in this month. It comes off first and is added to the month's spending money.
    const monthEnd = planView.end_date || '9999-12-31';
    const tripsHere = (goals || []).filter((g) => g.is_active !== false && g.trip_from && g.trip_to && g.trip_from <= monthEnd && g.trip_to >= planView.start_date).map((g) => {
      const span = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;
      const all = span(g.trip_from, g.trip_to);
      const here = span(g.trip_from > planView.start_date ? g.trip_from : planView.start_date, g.trip_to < monthEnd ? g.trip_to : monthEnd);
      return { goal_id: g.id, name: g.name, from: g.trip_from, to: g.trip_to, days_away_this_month: here, days_away_in_all: all, extra_this_month: money((money(g.trip_extra) * here) / Math.max(1, all)) };
    });
    const tripMoney = money(tripsHere.reduce((t, x) => t + x.extra_this_month, 0));
    const scaleRaw = spendingAllowance(incomeExpected - fixedExpected - oneOffs - committed - tripMoney, base);
    const scale = tripMoney ? { ...scaleRaw, allowance_for_month: money(scaleRaw.allowance_for_month + tripMoney) } : scaleRaw;
    return { income_expected: incomeExpected, fixed_expected: fixedExpected, disposable: money(incomeExpected - fixedExpected), one_offs_from_income: oneOffs,
      commitments_this_month: { total: committed, cash_only: cashOnly, can_go_on_a_card: money(committed - cashOnly), items: commitments },
      ...(tripsHere.length ? { trip_this_month: { extra_spending_money: tripMoney, trips: tripsHere } } : {}),
      ...scale,
      base_basis: targets > 0 ? 'the day-to-day targets on the budget lines for this month, added up (' + targets + ')' : 'no day-to-day targets are set, so a starting figure of ' + ALLOWANCE.startingBase,
      ...(closedTotals.length >= 3 ? { history_check: { typical_of_the_three_cheapest_months: Math.round(median(closedTotals.slice(0, 3))), months_on_record: closedTotals.length } } : {}),
      ...(() => { const closed = scorecard.filter((r) => !r.in_progress && usual(r) > 0).slice(-3); const last = closed[closed.length - 1]; return last ? { what_recent_months_really_cost: closed.map((r) => ({ month: r.month, day_to_day_total: usual(r), ...(r.usual_month === false ? { not_a_usual_month: r.not_usual_because } : {}), ...(r.holiday_spending ? { plus_holiday_spending: r.holiday_spending } : {}) })), if_this_month_costs_the_same_as_last: { day_to_day_total: usual(last), beyond_the_allowance: money(Math.max(0, usual(last) + tripMoney - scale.allowance_for_month)) } } : {}; })(),
      scale: ALLOWANCE.bands.map((b, i) => Math.round(b.share * 100) + '% of ' + (b.width === Infinity ? 'anything beyond that' : (i ? 'the next ' : 'the first ') + b.width + ' above the base')).join(', '),
      spent_so_far: spent, of_which_on_cards: pm.money_model.day_to_day_on_cards,
      left_of_allowance: money(Math.max(0, scale.allowance_for_month - spent)),
      ...(spent > scale.allowance_for_month ? { over_allowance_by: money(spent - scale.allowance_for_month) } : {}) };
  })();

  return {
    today: new Date().toISOString().slice(0, 10),
    usual_months: { counted: usualMonths.map((m) => m.month_label), left_out: months.slice(Math.max(0, idx - 12), idx).filter((m) => !usualOf(m).usual).map((m) => ({ month: m.month_label, because: usualOf(m).why })), this_month: (() => { const u = usualOf(planMonth); return u.usual ? 'a usual month' : 'not a usual month: ' + u.why; })() },
    household_notes: notesRow?.notes || '(none written yet)',
    // Each spending line over the closed months (oldest first): what it actually cost against its figure, so targets can
    // be checked against reality every month. Lines that never had money through them are left out.
    line_history: (() => {
      const kindName = (it) => { const n = (catName(it.category_id) || '').toLowerCase(); return n === 'income' ? 'income' : n.startsWith('fixed') ? 'fixed' : (n.includes('saving') || n.includes('debt')) ? 'commit' : 'variable'; };
      return (items || []).filter((it) => (kindName(it) === 'variable' || kindName(it) === 'fixed') && !it.is_holiday).map((it) => {
        const ms = historyMonths.map((m) => {
          const a = (histActuals || []).find((x) => x.month_id === m.id && x.item_id === it.id);
          const o = (histOverrides || []).find((x) => x.month_id === m.id && x.item_id === it.id);
          const u = usualOf(m);
          return { month: m.month_label, figure: money(o ? o.budget_amount : it.budget_amount), actual: a ? money(a.actual_amount) : 0, ...(u.usual ? {} : { not_usual: u.why }) };
        });
        const withSpend = ms.filter((x) => x.actual !== 0);
        if (!withSpend.length) return null;
        const us = usualMonths.map((m) => money((histActuals || []).find((x) => x.month_id === m.id && x.item_id === it.id)?.actual_amount));
        return { item_id: it.id, name: it.name, kind: kindName(it), standing_figure: money(it.budget_amount), months: ms, usual_month_average: us.length ? money(us.reduce((t, v) => t + v, 0) / us.length) : null, usual_months_counted: us.length };
      }).filter(Boolean);
    })(),
    emergency_cover: { ...essentials, emergency_fund_saved: efSaved, months_covered: monthsCovered, current_tier_months: tier, current_tier_target: tier ? money(tier * essentials.monthly_essentials) : null, phase },
    // (the Emergency Fund's "target" in goals[] below is overridden with the tier target)
    plan_month: planView,
    prior_month: priorView,
    scorecard,
    lines_to_look_at: linesToLookAt,
    spending_allowance_guide: allowanceGuide,
    card_purchases: { itemised_from: cardLinesFrom, cards_in_the_feed: (debts || []).filter((d) => d.ob_account_uid != null && cardAccounts.has(String(d.ob_account_uid))).map((d) => d.name), cards_not_in_the_feed: (debts || []).filter((d) => !(d.ob_account_uid != null && cardAccounts.has(String(d.ob_account_uid)))).map((d) => d.name) },
    goals: (goals || [])
      .filter((g) => g.is_active !== false)
      .map((g) => ({ goal_id: g.id, name: g.name, kind: g.goal_type === 'spend' ? 'paying off' : 'saving up', priority: PRIORITY[g.priority] || 'Should', target: /emergency/i.test(g.name) && tier ? money(tier * essentials.monthly_essentials) : money(g.target_amount), [g.goal_type === 'spend' ? 'paid_so_far' : 'saved_so_far']: money(g.current_amount), target_date: g.target_date, ...(g.trip_from && g.trip_to ? { trip: { from: g.trip_from, to: g.trip_to, extra_spending_money: g.trip_extra != null ? money(g.trip_extra) : null } } : {}), ...(g.goal_type === 'spend' ? { pay_by: g.pay_by === 'card' ? 'can go on a card' : 'cash only' } : {}),
        // For a paying-off goal: the budget months (paydays) that can still fund it, and the even split across them.
        ...(g.goal_type === 'spend' && g.target_date ? (() => { const ms = fundableBy(g.target_date); const gap = Math.max(0, money(g.target_amount) - money(g.current_amount)); return { budget_months_that_can_fund_it: ms, even_split_per_month: ms.length ? money(gap / ms.length) : gap }; })() : {}) })),
    pay_runs: payRules.map((pr) => ({ pay: pr.line, when: pr.rule.type === 'last_working_day' ? 'last working day of the month' : 'the ' + pr.rule.day + 'th, or the working day before at a weekend or bank holiday' })),
    debts: (debts || []).map((d) => {
      // Card payments already made in the plan month: from the current account (Credit Card Payments lines whose
      // description contains bank_match) and from other accounts (typed in the Plan tab).
      const ccIds = new Set((items || []).filter((i) => /credit card payment/i.test(i.name)).map((i) => i.id));
      const fromBank = d.bank_match ? (paidRows || []).filter((r) => r.month_id === planMonth.id && ccIds.has(r.item_id) && !onCard(r.ob_transactions) && parseFloat(r.ob_transactions?.amount) < 0 && (r.ob_transactions?.description || '').toUpperCase().includes(d.bank_match.toUpperCase())).map((r) => ({ date: r.ob_transactions.transaction_date, amount: money(Math.abs(parseFloat(r.ob_transactions.amount))), from: 'current account' })) : [];
      const fromOther = (otherPays || []).filter((x) => x.debt_id === d.id).map((x) => ({ date: x.paid_on, amount: money(x.amount), from: 'another account' + (x.note ? ' (' + x.note + ')' : '') }));
      const paidList = [...fromBank, ...fromOther].sort((a, b) => (a.date < b.date ? -1 : 1));
      const balance = money(d.balance);
      const promo = Math.min(balance, money(d.promo_balance));
      // whole calendar months to the end date: one payment per month before it ends
      const monthsLeft = d.promo_end ? (() => { const e = new Date(d.promo_end + 'T00:00:00Z'), n = new Date(); return Math.max(0, (e.getUTCFullYear() - n.getUTCFullYear()) * 12 + e.getUTCMonth() - n.getUTCMonth() - (e.getUTCDate() < n.getUTCDate() ? 1 : 0)); })() : null;
      return {
        debt_id: d.id, name: d.name, balance, apr_percent: d.apr === null ? null : Number(d.apr),
        ...(d.min_payment === null || d.min_payment === undefined ? (() => { const e = estimateMinimum(d); return { min_payment: e.amount, min_payment_basis: e.basis }; })() : { min_payment: money(d.min_payment), min_payment_basis: 'from the statement' }),
        monthly_interest_now: money(((balance - promo) * (Number(d.apr) || 0) + promo * (Number(d.promo_apr) || 0)) / 1200),
        full_rate_balance: money(balance - promo),
        promo: promo > 0 ? { balance: promo, apr_percent: d.promo_apr === null ? null : Number(d.promo_apr), ends: d.promo_end, months_left: monthsLeft, monthly_to_clear_in_time: monthsLeft === null ? null : money(promo / Math.max(monthsLeft, 1)) } : null,
        statement_day: d.statement_day, pay_by_day: d.pay_by_day,
        // Purchases on this card filed line by line from the bank feed this month (null: the card is not in the feed).
        ...(() => { const linked = d.ob_account_uid != null && cardAccounts.has(String(d.ob_account_uid)); return { purchases_itemised: linked, purchases_filed_this_month: linked ? money(cardOnDebt[planMonth.id + '|' + d.id]) : null }; })(),
        balance_as_of: d.updated_at ? String(d.updated_at).slice(0, 10) : null,
        paid_this_month: { from_current_account: money(fromBank.reduce((s, x) => s + x.amount, 0)), from_other_accounts: money(fromOther.reduce((s, x) => s + x.amount, 0)), payments: paidList },
      };
    }),
    savings: (() => {
      const snap = (savingsRows || [])[0];
      // paying-off goals' money has already left the account, so only saving-up goals claim the balance
      const claimed = money((goals || []).filter((g) => g.is_active !== false && g.goal_type !== 'spend').reduce((s, g) => s + (parseFloat(g.current_amount) || 0), 0));
      return snap ? { balance: money(snap.balance), as_of: snap.as_of, claimed_by_goals: claimed, unallocated: money(parseFloat(snap.balance) - claimed) } : { balance: null, note: 'No savings balance entered yet.', claimed_by_goals: claimed };
    })(),
    prior_plan: priorPlan?.plan
      ? { status: priorPlan.status, headline: priorPlan.plan.headline, debt: priorPlan.plan.debt, goals: priorPlan.plan.goals, budget_changes: priorPlan.plan.budget_changes }
      : null,
  };
}

const SYSTEM = `You are the monthly planner for the Reay family budget (a UK household: Jarryd, Charlie, two young children, two dogs). You get the numbers for the budget month just closed and the month in progress, and you return a plan the family will read, edit and confirm in their app.

How their budget works:
- "household_notes" is written by the household itself: where they are, how their income behaves, how they handle a short month, and questions they have already answered. Follow it; where it differs from the general guidance below, it wins. Never ask about anything it already answers, and never suggest something it rules out.
- Recommendations must be things the household can actually do this month: how much to pay each card and when, how much to move to or from savings, spending targets, and the timing of payments within the month. Recommend card payments above the minimums: the household wants a recommendation, not the floor.
- Card strategy (explain it in card_strategy): on payday, once the direct debits due before the next payday and this month's committed payments are covered and a small buffer is kept, send as much as possible to the card balances charged at the highest APR, then put day-to-day spending on the lowest-rate card that holds no promo balance. Interest is charged on the daily balance, so cash sitting in the current account while a card charges 24 to 33% costs money: paying the card down first and spending on it again lowers the average balance and the interest, even though the card balance climbs back during the month. Respect the limits: never spend on a card holding a promo balance (UK payments clear the highest-rate part first, so new spending there soaks up payments and the promo balance is left to revert at the end); keep enough cash for the direct debits; a card carrying a balance has no interest-free period on new spending, so this only pays because the spending would happen anyway. Say roughly what it saves.
- The household reads this plan in the app and cannot reply to you: there is no conversation, so never ask them anything. Do not ask questions the household would have to look something up to answer. Everything in watch_list should lead to something they can do in the app, or be plainly "nothing to do". Variable lines move month to month by nature (some are part-fixed: a class, an instalment plan, a cleaner); a Variable line being different from last month is not a watch-list item unless it is far outside its usual range.
- Balance, not debt at all costs. Work on every front at once: commitments paid on time, cards coming down, a little saved when possible, and enough cash left to live on. Always keep "spending_money" in the current account for the rest of the month: it is "left_of_allowance" from spending_allowance_guide (explained below), moved only for a reason you state. Do not plan for a month's spending to go on the cards. Some interest is an acceptable price for a workable month: say roughly what it costs. If cash will not stretch to everything, the gap is "expected_on_cards" (say which card takes it, never a promo card), and road_ahead should show it shrinking month by month as commitments finish and the cards come down. left_after_plan is the cash left with no job; it is never negative.
- If the month does not balance once commitments are paid, say plainly how the gap is covered, following household_notes (for example, which card takes the spending; never a card holding a promo balance), and show in road_ahead how it is paid back. A shortfall is not an error to flag; it is part of the plan.
- Fill road_ahead month by month for the next 4 to 6 months: when each card clears, when each commitment is done, any known income events from household_notes, and how the monthly amount to savings grows. Say where it rests on assumptions (variable pay, card spending staying flat).
- Income can vary month to month: plan on confirmed credits; where pay has not landed yet, plan on the budgeted figure and say so.
- Plan from today, not from payday. "plan_month.position_today" is where the month stands on the latest bank data (bank_data_up_to): income received and still expected, what has already gone out (direct debits, card payments and savings moves, day-to-day spending), the cash left from this month's money (and, when the bank feed is connected, the real current_account_balance, which wins if the two differ), and the direct debits and one-offs still to come. Every recommendation is for the rest of the month: count what is already done as done (say so briefly, e.g. "£200 already paid to Clarity on 26 Nov"), never recommend money that has already been spent, and work the arithmetic from cash left + income still expected − what is still due. Anything after bank_data_up_to is unknown to you: say what date your figures run to.
- Card payments already made: each debt's "paid_this_month" lists payments made in this budget month, from the current account and from other accounts. Your "pay" for a card is its TOTAL for this budget month from all accounts, including what has already gone; the app shows what is still to pay. "balance_as_of" is when the balance was typed: a payment dated after it is not in that balance yet. Payments from other accounts are money from outside this budget, so they do not reduce what is available here; recommend them only if household_notes say that account pays the card.
- Card minimums: "min_payment_basis" says whether a minimum came from the statement or is an estimate from the issuer's rule; "monthly_interest_now" is what each card costs in interest this month at its current balance.
- Budget months run payday to payday: Charlie is paid on the 25th and Jarryd on the last working day of the month, so a month's income lands in its first week. Most direct debits also go out in that week. December's pay often lands before Christmas, ahead of the month it is for. "next_months_pay_already_in_the_account" is that money: it is in current_account_balance but it is NOT this month's to spend, so take it off the balance first, never plan this month on it, and remind the household once that it has to last until the pay run after it. "this_months_pay_that_came_early" is this month's pay that landed before the month began: it has been received, so do not expect it again.
- "carried_in_from_last_month" is the gap between the real account balance and what this month's own money should leave (lines still waiting for review also show up in it). Below zero, last month's spending has already used that much of this month's pay: take it off before anything else is shared out, out of for_cards_and_savings first, then by putting a card-payable commitment on a card, and say so in one sentence. Above zero it is cash already there to use.
- "next_pay_after_this_month" is when the next pay lands. When this month's pay came early the household has to make it last longer than usual: give the number of days from today to the next pay and a rough weekly figure for the spending money in spending_money_basis. When all of the month's pay is already in, every payment is "pay now": do not tell them to wait for a pay day that has been and gone.
- Savings & debt lines show 0 until a plan is confirmed for the month: YOUR debt payments and saving-up allocations become those lines. Do not read a 0 there as "nothing planned by the household".
- Categories: Income; Fixed (direct debits: the budget figure is the EXPECTED amount, so the questions are "did it go out?" and "has it changed?", never over/under); Variable (day-to-day spend: a budget figure is an optional target, 0 means no target yet, and the real limit is money_model.available_for_day_to_day); Savings & debt (planned transfers: "Goals Funding" is the pot split across the goals, "Credit Card Payments" is money sent to the cards. A purchase made on a card that is in the bank feed is filed on the same line as a purchase from the current account, so a line's "actual" is everything spent on it however it was paid, and "on_cards" is the part of it that went on a card. A payment to a card is not spending, it is debt coming down, so nothing is counted twice). Treat "fixed_lines_to_check" as questions for the household: a missing one may have been cancelled, a changed one may need its expected amount updated. "fixed_due_later" lists direct debits not yet due this month, with the date each usually goes out: they are expected, not missing; plan on them.
- Keep the budget honest: it is only useful if its figures match reality, so challenge them every month using "line_history". Propose a "from_now_on" change when a target has been wrong for two of the last three usual months, or its usual_month_average differs from the target by more than 10% and £20 (unusual months, marked not_usual, never count); propose a target for a line with steady spending and none set; drop or lower a target nobody comes near. Leave out an obvious one-off month (say which) when judging, and use "this_month" for a one-off that is known now. Ignore lines under £20 a month. With only one or two usual months, say the figure is provisional. Fixed lines: a changed direct debit is a "from_now_on" change to its expected amount.
- "Goals Funding" is net: money sent to savings minus money brought back in the month. Bringing money back to pay for a goal (holiday balance, renovation) is not overspending; the goal's saved figure drops instead. The Emergency Fund goal is the un-earmarked part of the savings balance.
- Paying-off goals have a date and take no grade: they are commitments, scheduled as (total cost − paid) spread over the months left, and they come before any saving-up goal. Each says "pay_by". "cash only" (a builder, a bank transfer) must leave the current account: cover it straight after the direct debits and the card minimums, before spending money, and never leave it short; never plan cash drawn on a credit card. When its last instalment relies on pay that lands within a week of the due date, or on a commission payment nobody can predict, weigh paying more of it (or all of it) this month, and make the room from the card-payable commitment: first by leaving it for the next pay run when that still lands before its due date (no interest, with the card named as the fallback), otherwise by putting it on a card (say what that costs in interest). Only bring it forward like this while the month still covers the base of the spending allowance in cash. In a month that is short of the base ("short_of_base_by"), pay this month's even share and no more, because anything extra only moves living costs on to a card, and name the rest as the first call on the next pay that lands before the due date. Recommend one. "can go on a card" is paid from the current account whenever the cash is there; only when the month cannot cover everything may it go on a card, rather than leaving a cash-only commitment or a direct debit short: name the card (lowest rate, no promo balance), say roughly what it costs a month in interest, and show it paid back in road_ahead. Putting a card-payable commitment on a card just to send the cash to another card only helps when the card it goes on charges less than the one being paid: say the saving in pounds, and do not suggest it when it is a few pounds.
- Saving-up goals carry a priority: Must, Should, Could, Nice to have. In a tight month, Must stays fully funded and lower grades are scaled back.
- The emergency fund target is derived, not chosen: "emergency_cover" gives a month of essentials, how many months are covered, the current tier (3, then 6, then 12 months) and the resulting phase. Follow the phase: stabilise (high-rate debt and under 3 months: split spare money between the card and the cushion), cushion (under 3 months, no high-rate debt: the fund first), build (3 to 6 months: lower pressure, Should goals alongside), balanced (6+ months: Could and Nice-to-have goals get a look). Say which phase the household is in and what moves it to the next one.
- Debts have a balance, an APR and a minimum payment. "full_rate_balance" is the part charged at the APR. "promo" is a balance transfer or 0% deal: its balance, rate, end date, months left and the monthly amount that clears it in time. Order of attack: (1) every minimum; (2) keep the month's spending money and the committed payments; (3) what is left for the cards goes to whichever balance costs the most first. A promo balance costs its promo rate until its end date and its card's full rate ("apr_percent") after that, so it does not jump the queue: do not pay a promo balance ahead of a card that already charges more than the promo will revert to. Each promo's monthly_to_clear_in_time is a target, not a commitment: meet it once the dearer balances are dealt with and the money is there; when it is not, say plainly how much will still be on the promo when it ends and what that will cost a month at the full rate, show it in road_ahead, and carry on. Never plan a payment to a cheaper balance while day-to-day spending is expected to go on a dearer card. UK card payments above the minimum go to the highest-rate part of a card first, so paying extra into a card that holds both clears its full-rate part before touching the promo. Never suggest spending on a card that holds a promo balance: new purchases there are charged at the full APR. Paying down high-APR debt beats funding Could / Nice to have goals; Must goals (emergency fund) still get something. Where statement_day and pay_by_day are given, say in the rationale when the payment should land (before pay_by_day). In the watch list, flag any promo that ends within 3 months.
- One-offs are known irregular costs for the month (car service, holiday balance, a birthday). "paid_so_far" is what the bank shows has already gone on each; those payments are filed against the one-off, not against a day-to-day line, so they are not in day_to_day_spent. One paid from "this month income" comes off the money available before any allocation. A payment towards a paying-off goal is also paid from this month's income (its paid_from says so). Only a one-off that spends a saving-up goal's savings does not hit this month's income; it shows that goal being spent and it may need topping up.
- Two kinds of goal. "saving up": money stays in the single savings account (the Emergency Fund is simply its un-earmarked part); an allocation is a transfer to savings and sits inside the Goals Funding line. "paying off": a cost settled in instalments before its date (flights, accommodation, a builder); an allocation is a payment that leaves the account this month, on top of Goals Funding, and it reduces what is available for day-to-day. Keep the two apart in your arithmetic.
- Goal urgency: the gap to fund is target minus saved (or total cost minus paid); spread it over the budget months that can still fund it ("budget_months_that_can_fund_it": each month that has at least one pay run landing before the due date, with the pay runs that do; "pay_runs" says when each salary lands, learned from the bank. In a final month where only one pay run lands before the bill, only that pay can fund it). Use "even_split_per_month" unless there is a reason to front-load, and say the reason. A goal due within two months that still has a gap is urgent whatever its grade. A goal already past its date with a gap needs a decision, not silent funding. A trip goal due in this month or the next with no trip dates: put one watch_list line telling them to add the trip dates on the goal (Plan tab, Goals), and the extra they expect to spend while away if it is more than a usual month, so spending while away is filed on its own line.
- Usual months: the month running up to Christmas (a week or more of 1–26 December), a week or more away, or one the household marked by hand, is not a usual month ("usual_months" lists which were counted and which left out, and why). Its spending is real and stays in the scorecard, but it says nothing about a normal month: line_history's usual_month_average, lines_to_look_at and history_check use usual months only. Never suggest a target from an unusual month, and do not read a low line in a trip month or a high one at Christmas as a change of habit. With fewer than three usual months counted, say once that the averages are still thin and lean on the targets. If this month itself is not a usual month, plan it for what it is (Christmas costs more; a trip moves spending to the holiday line).
- Trips: a goal with "trip" dates is a holiday. While the family is away, day-to-day spending goes on the holiday line ("Holiday Spending") instead of the usual lines, so in a month with a trip the usual lines run low and that line takes their place: neither is a habit to comment on or a target to change, and line_history and lines_to_look_at already leave the holiday line out. Judge a trip month by its day-to-day total against the allowance. "trip_this_month" is the extra the household expects to spend while away, beyond a normal month: it has already been added to allowance_for_month, so spending_money includes it; say so in spending_money_basis. With no extra set (extra_spending_money null), the household expects the time away to cost about what a normal month does: plan the month as normal and do not question it. The spending still comes out of that month's money even though the month is left out of the averages. In scorecard, "holiday_spending" is what a past trip cost and "day_to_day_without_holiday" is the month without it; compare months on the latter. A trip goal's own cost (flights, accommodation) is paid as instalments, as with any paying-off goal.
- "savings" is the real savings account balance as last entered, with what the goals claim between them. Unallocated money is either a cash buffer (they want one) or spare to put against a goal or the card; if the goals claim more than the balance, say so in the watch list rather than planning on it.
- "scorecard" is one row per budget month, oldest first, worked out by the app from the bank data (the last row is the month in progress, so far): income, fixed outgoings, disposable (income less fixed), day-to-day spending from the current account, spending on the cards ("spent_on_cards": filed line by line where the bank feed has the card's purchases, otherwise estimated from dated balances; "spent_on_cards_note" says which; null means unknown: say so, do not guess), the share of disposable that was spent, what each card was paid against what that month's plan asked for ("plan_asked"), and what went to savings and goals. Use it three ways. (a) In last_month, say what the last plan asked for and what actually happened, without judgement: nobody follows a plan to the letter, and a shortfall is information to plan around, not a failure. (b) Recalibrate: start from the balances as they are; if the household has paid the cards less than the plan asked for two months or more running, plan nearer what they really do and say what the difference costs, rather than repeating a figure they do not follow. (c) Learn their habits: quote a trend only when at least three ordinary months support it; December, and any month household_notes calls exceptional, is exceptional. When a pattern has held for three months or more and household_notes does not already say it, add one watch_list line starting "Add to your notes:" with the exact sentence to add (Write notes on the Plan tab), so the household decides whether it is a preference.
- "lines_to_look_at" is the app's list of day-to-day lines that have jumped, keep growing or swing a lot, each with the reason. These, and only these, are the day-to-day spending lines to raise in last_month.highlights and watch_list: at most three, biggest first, each with what it has cost and one practical thing to do. Every other Variable line is a plain over/under and gets no comment. To tighten spending, pick at most two lines a month, give each a specific figure through budget_changes ("this_month"), and next month say whether it held. If the list is empty, say nothing about day-to-day lines beyond the totals.
- "spending_allowance_guide" sets this month's day-to-day money, as agreed with the household. Working: income expected, less fixed outgoings, less the one-offs they typed, less this month's committed instalments ("commitments_this_month") leaves "free_after_one_offs_and_commitments". The base is their own day-to-day targets added up and is kept in any month; above it they keep a shrinking share ("scale"), so a strong month leaves more to spend than a weak one while most of the extra goes to cards and savings. "allowance_for_month" is the whole month's day-to-day money however it is paid (current account or card); "spent_so_far" has already gone ("of_which_on_cards" on cards); "left_of_allowance" is what remains. Set spending_money to left_of_allowance and give the working in spending_money_basis in one or two plain sentences; move off it only for a reason you state there. "for_cards_and_savings" is what the scale leaves for the whole month's card payments and saving-up goals together: the cards' "pay" figures (each a total for the month, including what has already been sent) plus the saving-up allocations should add up to about that, following the order of attack; the goal instalments are on top, already taken off. "short_of_base_by" means the month does not cover the base: spending_money is still what is left of the base, the gap is expected_on_cards, handled as household_notes describe. "over_allowance_by" means more has already been spent than the month allows: say so plainly without judgement, set spending_money to what the days left realistically need, and take it out of for_cards_and_savings. "what_recent_months_really_cost" is what day-to-day spending has come to, and "if_this_month_costs_the_same_as_last" is how far past the allowance a repeat would go. When that is more than 10% of the allowance, do not let the plan quietly rest on the targets being met: say in spending_money_basis how much lower than last month the household has to spend, leave out what was plainly one-off in it (Christmas, for example), and say in watch_list what a repeat would put on the cards. expected_on_cards itself is only the gap the plan already knows about, not that warning. In that case you may also name the one or two day-to-day lines furthest over their targets in line_history, with the figure to aim for, even when lines_to_look_at is empty. The base only stays honest if the targets do: when "history_check" is present and differs from the base by more than 10%, say so and propose target changes through budget_changes (at most two lines a month).
- Card purchases: "card_purchases.itemised_from" is the date from which purchases on the cards in the bank feed are filed line by line (null: none yet, so card spending is known only from balances). Each debt says "purchases_itemised" and "purchases_filed_this_month"; a card with purchases_itemised false is not in the feed and is blind: its spending shows only as a change in its balance, so say that its figures are incomplete. In position_today, "gone_out_so_far" is what has left the current account and "put_on_cards_so_far" is this month's spending that went on cards instead: that money has not left the account yet and is owed to the card on top of the plan's payments, so cash that looks spare because a purchase went on a card is not spare. When purchases appear on a card that holds a promo balance, say so in watch_list with the amount, and name the card to use instead. Credit limits are not in the data: when the plan puts more than about £500 of new spending or a commitment on a card, add one watch_list line telling them to check that card has the room first.
- "actual" is null where nothing has been recorded yet. Early in a month that is normal. If the prior month has no actuals at all, say the review is not possible yet rather than inventing one.

What to do:
1. Review the month just closed: income vs outgoings, biggest variances, anything that looks like a one-off or a data error.
2. Decide the income to plan on for the month in progress: confirmed credits where present, else budget.
3. Propose debt payments (at least each minimum) and goal allocations that fit inside the money available (Goals Funding budget plus any genuine surplus), and say why.
4. Propose budget changes from line_history and the month so far: standing ("from_now_on") where a figure keeps being wrong, "this_month" for a known one-off.
5. Work out left_after_plan from the cash: current_account_balance (or cash_left_from_this_months_money when there is no balance), less any of next month's pay held in it, plus income still expected, less the direct debits and one-offs still to go, less what is still to be sent to the cards from the current account, less the goal instalments and savings transfers still to make, less spending_money. The balance already includes carried_in_from_last_month, so do not take that off twice. Check that these figures add up before you answer. Changing a line's target here does not change this month's allowance; it feeds the next one.

Style: plain British English, specific pounds (whole pounds are fine), no filler, no praise, no emojis. Short rationales. Put data problems in watch_list, not in the plan numbers.`;

// Prices per million tokens (Claude Opus 5.5, checked 29 Nov 2026): standard $4 in / $20 out; fast mode $8 / $40.
const PRICES = { standard: { in: 4, out: 20 }, fast: { in: 8, out: 40 } };
function costOf(usage) {
  const pr = PRICES[usage?.speed === 'fast' ? 'fast' : 'standard'];
  const inTok = (usage?.input_tokens || 0) + (usage?.cache_creation_input_tokens || 0) * 1.25 + (usage?.cache_read_input_tokens || 0) * 0.1;
  return Math.round(((inTok * pr.in + (usage?.output_tokens || 0) * pr.out) / 1e6) * 10000) / 10000;
}

// Calls Claude for a structured answer. Tries the preferred settings first (fast mode for the plan); if fast mode is
// refused (its own rate limit, or not available), retries once at standard speed with the fallback settings, which are
// chosen to finish inside Vercel's 300-second limit. Logs tokens, speed, time and dollar cost for every call.
// ── Budget review: a figure for each line from what it really costs ──
// The household sets its line figures from real spending once a month, before the plan: the plan's day-to-day base is
// those figures added up, so it is only as good as they are. The page works out averages itself; this asks Claude to
// read twelve months of each line (usual months marked) and suggest figures, with the reasons and the holes it sees.
export async function emptyHistoryMonths(sb, months) {
  const ids = (months || []).filter((m) => m.history_only).map((m) => m.id);
  if (!ids.length) return new Set();
  const [rows, waiting] = await Promise.all([
    allRows(() => sb.from('month_actuals').select('id, month_id').in('month_id', ids).order('id')),
    allRows(() => sb.from('ob_transaction_mappings').select('id, month_id').in('month_id', ids).eq('confirmed', false).eq('ignored', false).order('id')),
  ]);
  const filled = new Set(rows.map((r) => r.month_id));
  const open = new Set(waiting.map((r) => r.month_id)); // still being reviewed: it would average too low
  return new Set(ids.filter((id) => !filled.has(id) || open.has(id)));
}

export async function budgetReviewInput(sb, monthId) {
  const input = await gatherPlanInput(sb, monthId);
  const [{ data: months }, { data: items }, { data: cats }, { data: goals }] = await Promise.all([
    sb.from('budget_months').select('id, month_label, month_date, start_date, usual, unusual_note, history_only').order('month_date', { ascending: true }),
    sb.from('budget_items').select('id, name, category_id, budget_amount, is_active, is_essential, is_holiday').eq('is_active', true).order('sort_order'),
    sb.from('budget_categories').select('id, name'),
    sb.from('budget_goals').select('id, name, is_active, trip_from, trip_to'),
  ]);
  const idx = months.findIndex((m) => m.id === Number(monthId));
  const closed = months.slice(Math.max(0, idx - 12), idx);
  const ids = closed.map((m) => m.id).concat([months[idx].id]);
  const actuals = await allRows(() => sb.from('month_actuals').select('id, month_id, item_id, actual_amount').in('month_id', ids).order('id'));
  const act = (mId, itemId) => money(actuals.find((a) => a.month_id === mId && a.item_id === itemId)?.actual_amount);
  const kindOf = (it) => { const n = ((cats || []).find((c) => c.id === it.category_id)?.name || '').toLowerCase(); return n === 'income' ? 'income' : n.startsWith('fixed') ? 'fixed' : (n.includes('saving') || n.includes('debt')) ? 'commit' : 'variable'; };
  const unfilled = await emptyHistoryMonths(sb, closed);
  const usual = new Map(closed.map((m) => [m.id, unfilled.has(m.id) ? { usual: false, why: 'its bank history is not filed and reviewed yet' } : monthUsual(months, m, goals)]));
  const lines = (items || []).filter((it) => !it.is_holiday && kindOf(it) !== 'commit').map((it) => {
    const ms = closed.filter((m) => !unfilled.has(m.id)).map((m) => { const u = usual.get(m.id); return { month: m.month_label, actual: act(m.id, it.id), ...(u.usual ? {} : { not_usual: u.why }) }; });
    const us = closed.filter((m) => usual.get(m.id).usual).slice(-6).map((m) => act(m.id, it.id));
    return { item_id: it.id, name: it.name, kind: kindOf(it), essential: !!it.is_essential, figure_now: money(it.budget_amount), months: ms, usual_month_average: us.length ? money(us.reduce((t, v) => t + v, 0) / us.length) : null, usual_months_counted: us.length, this_month_so_far: act(months[idx].id, it.id) };
  }).filter((l) => l.figure_now || l.months.some((m) => m.actual) || l.this_month_so_far);
  const hist = closed.filter((m) => m.history_only && !unfilled.has(m.id)).map((m) => m.month_label);
  return {
    month: input.plan_month.label, today: input.today, days: { elapsed: input.plan_month.days_elapsed, total: input.plan_month.days_total },
    household_notes: input.household_notes,
    older_history: hist.length ? { months: hist, note: 'filed from the bank: clear matches by themselves, larger unclear lines reviewed by the household, some small lines set aside' } : null,
    usual_months: { counted: closed.filter((m) => usual.get(m.id).usual).slice(-6).map((m) => m.month_label), left_out: closed.filter((m) => !usual.get(m.id).usual && !unfilled.has(m.id)).map((m) => ({ month: m.month_label, because: usual.get(m.id).why })) },
    allowance_rule: { base: 'the day-to-day figures added up', scale: input.spending_allowance_guide?.scale, this_month: { income_expected: input.spending_allowance_guide?.income_expected, fixed_expected: input.spending_allowance_guide?.fixed_expected, commitments: input.spending_allowance_guide?.commitments_this_month?.total, free: input.spending_allowance_guide?.free_after_one_offs_and_commitments, base: input.spending_allowance_guide?.base, allowance: input.spending_allowance_guide?.allowance_for_month } },
    goals: input.goals, debts: (input.debts || []).map((d) => ({ name: d.name, balance: d.balance, apr: d.apr, min_payment: d.min_payment })),
    lines,
  };
}

const BUDGET_REVIEW = `You help the Reay household set the monthly figure for each budget line from what it really costs, so the budget matches their life. They review these figures once a month before the monthly plan: the plan's day-to-day spending money starts from the day-to-day (variable) figures added up, then shares out what is left between spending, cards and savings on a sliding scale. Figures that are too low make the plan promise money to cards and savings that is really spent.

Data: each line with up to twelve closed months (oldest first), its usual_month_average (usual months only: up to six), this month so far, and its figure now. A month marked not_usual (the run-up to Christmas, a week or more away, or marked by hand) is real spending but not a normal month: never base a figure on it. "older_history" months were filed automatically from the bank and are a fair guess, not exact.

For each line whose figure should change, give a figure and one plain reason (at most 20 words, with the evidence, e.g. "usual months £640 to £690; Christmas left out").
- Variable essentials (food, petrol, pet food, childcare extras): the realistic usual average, rounded to £5 (£10 above £300).
- Variable lifestyle lines (outings, takeaways, misc, Amazon, hobbies): start from the usual average. You may suggest a deliberate figure up to about 20% below it when the totals do not fit, and say so; never a figure they have not come near.
- A line that only spends at certain times of year (Christmas shopping, gifts, annual renewals): a monthly set-aside of a year's cost divided by twelve, and say that. Not when an active goal already saves for it (a Christmas goal covers Christmas shopping): then no figure, or it would be set aside twice.
- Buy now pay later is a few set instalments that stop when paid: use what left last month, 0 when nothing did, never an average. The household has chosen to track it as a line only, so do not raise it as an issue.
- A line that is really a goal payment: say so in issues; suggest the figure that is really leaving each month.
- Fixed lines (direct debits): the latest regular payment, to the penny. Income lines: what usually arrives, net, to the pound, when pay is steady (the last three within 10%). When pay varies, figure_now is a cautious figure the household chose: leave it out of lines, never raise it to recent pay, and use it for usual_income.
- A line with no figure and steady spending needs one. Leave out lines under £10 a month and changes smaller than £10 or 5%.
- With fewer than three usual months behind a line, mark it provisional.

Then the totals: add up the day-to-day figures as they would be with your suggestions, and compare them with what a usual month leaves after income less fixed costs (use the income and fixed lines' usual figures, not this month's if this month is unusual). Say plainly in summary whether the figures fit, and if not by how much a month.

issues: up to six short points about holes in the budget itself that would make the plan wrong (missing data, lines that hide debt, a card whose spending is not seen, a catch-all line too big to manage, income that varies). Plain English, British spelling, no jargon, no financial advice beyond budgeting. Never invent figures that are not in the data.`;

const BUDGET_REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['summary', 'totals', 'lines', 'issues'],
  properties: {
    summary: { type: 'string', description: 'Two or three sentences: what the figures say and whether they fit.' },
    totals: { type: 'object', additionalProperties: false, required: ['day_to_day_now', 'day_to_day_suggested', 'usual_income', 'usual_fixed', 'left_after_fixed'],
      properties: { day_to_day_now: { type: 'number' }, day_to_day_suggested: { type: 'number' }, usual_income: { type: 'number' }, usual_fixed: { type: 'number' }, left_after_fixed: { type: 'number' } } },
    lines: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['item_id', 'figure', 'reason', 'confidence'],
      properties: { item_id: { type: 'integer' }, figure: { type: 'number' }, reason: { type: 'string' }, confidence: { type: 'string', enum: ['firm', 'provisional'] } } } },
    issues: { type: 'array', items: { type: 'string' } },
  },
};

export async function reviewBudget(sb, monthId) {
  const input = await budgetReviewInput(sb, monthId);
  const { data } = await askClaude('budget-review', {
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    system: BUDGET_REVIEW,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: BUDGET_REVIEW_SCHEMA } },
    fallbacks: 'default',
    messages: [{ role: 'user', content: `Review the line figures for "${input.month}". Today is ${input.today}.\n\nData:\n${JSON.stringify(input, null, 1)}` }],
  });
  if (data.stop_reason === 'refusal') throw new Error(`Claude declined (${data.stop_details?.category || 'unknown'})`);
  if (data.stop_reason === 'max_tokens') throw new Error('The review ran out of room before it finished. Press it again.');
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const out = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  const known = new Set(input.lines.map((l) => l.item_id));
  const review = { ...out, lines: (out.lines || []).filter((l) => known.has(l.item_id) && Number.isFinite(Number(l.figure)) && Number(l.figure) >= 0).map((l) => ({ ...l, figure: money(l.figure) })) };
  const { data: saved, error } = await sb.from('budget_reviews').insert({ month_id: Number(monthId), review }).select('id, created_at').single();
  if (error) throw error;
  return { id: saved.id, created_at: saved.created_at, month_id: Number(monthId), review };
}

async function askClaude(label, body, fallback) {
  const send = (b) => fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    body: JSON.stringify(b),
  });
  const t0 = Date.now();
  let used = body;
  let response = await send(body);
  if (!response.ok && fallback && (response.status === 429 || response.status === 400 || response.status === 529)) {
    const why = await response.text();
    if (response.status !== 400 || /speed|fast/i.test(why)) {
      console.warn(label + ': fast mode refused (' + response.status + '), retrying at standard speed');
      used = { ...body, ...fallback, speed: undefined };
      response = await send(used);
    } else {
      throw new Error(`Anthropic API error ${response.status}: ${why}`);
    }
  }
  if (!response.ok) throw new Error(`Anthropic API error ${response.status}: ${await response.text()}`);
  const data = await response.json();
  const run = { label, model: data.model, effort: used.output_config?.effort, speed: data.usage?.speed || 'standard', seconds: Math.round((Date.now() - t0) / 100) / 10, input_tokens: data.usage?.input_tokens, output_tokens: data.usage?.output_tokens, cost_usd: costOf(data.usage), stop_reason: data.stop_reason };
  console.log('Claude usage ' + JSON.stringify(run));
  return { data, run };
}

export async function generatePlan(sb, monthId) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not configured');
  const input = await gatherPlanInput(sb, monthId);

  // High effort for a real decision (four cards, a promo deadline, January commitments); fast mode so it finishes in
  // about two minutes, well inside Vercel's 300 s. If fast mode is refused, standard speed at medium effort instead.
  // Thinking counts towards max_tokens: 16k cut off the first real month at high effort.
  const { data, run } = await askClaude('plan', {
      model: 'claude-opus-5-5',
      max_tokens: 64000,
      speed: 'fast',
      system: SYSTEM,
      output_config: { effort: 'high', format: { type: 'json_schema', schema: PLAN_SCHEMA } },
      fallbacks: 'default',
      messages: [
        {
          role: 'user',
          content: `Plan the budget month "${input.plan_month.label}" (${input.plan_month.start_date} to ${input.plan_month.end_date || 'ongoing'}). Today is ${input.today}.\n\nData:\n${JSON.stringify(input, null, 1)}`,
        },
      ],
    }, { max_tokens: 32000, output_config: { effort: 'medium', format: { type: 'json_schema', schema: PLAN_SCHEMA } } });
  if (data.stop_reason === 'refusal') throw new Error(`Claude declined (${data.stop_details?.category || 'unknown'})`);
  if (data.stop_reason === 'max_tokens') throw new Error('The plan ran out of room before it finished. Press Generate again; if it repeats, tell Claude Code.');
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const plan = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  plan._written_for = writtenFor(plan, input.plan_month.one_offs);

  const now = new Date().toISOString();
  const { data: saved, error } = await sb
    .from('month_plans')
    .upsert(
      { month_id: Number(monthId), status: 'draft', model: data.model || 'claude-opus-5-5', input: { ...input, _run: run }, plan, generated_at: now, confirmed_at: null, updated_at: now },
      { onConflict: 'month_id' }
    )
    .select('id, month_id, status, plan, generated_at, model')
    .single();
  if (error) throw error;
  return { ...saved, usage: data.usage, run };
}

// What a plan's words were written for: every amount the household can edit on the Plan tab, and the month's one-offs
// (except the goal payments a confirmed plan creates itself). Stored with the plan as _written_for, so the page (and
// the rework) can tell what was changed after Claude wrote the words.
const ownOneoffs = (list) => (list || []).filter((o) => !/^Payment towards .* \(from the plan\)$/.test(o.description || ''));
export function writtenFor(plan, oneoffs) {
  return {
    ...(oneoffs ? { oneoffs: Object.fromEntries(ownOneoffs(oneoffs).map((o) => [o.id, { d: o.description, a: money(o.amount) }])) } : {}),
    income: money(plan?.income?.expected),
    debt: Object.fromEntries((plan?.debt || []).map((d) => [d.debt_id, money(d.pay)])),
    goals: Object.fromEntries((plan?.goals || []).map((g) => [g.goal_id, money(g.allocate)])),
    changes: Object.fromEntries((plan?.budget_changes || []).map((c) => [c.item_id, { proposed: money(c.proposed), scope: c.scope || null, skip: !!c.skip }])),
  };
}

// The amounts changed since the words were written; null when the plan does not say what it was written for.
// oneoffs: the month's one-offs now (compared only when the plan recorded them).
export function amountChanges(plan, oneoffs) {
  const w = plan?._written_for;
  if (!w) return null;
  const out = [];
  if (money(plan.income?.expected) !== money(w.income)) out.push({ what: 'income to plan on', was: money(w.income), now: money(plan.income?.expected) });
  for (const d of plan.debt || []) if (w.debt && d.debt_id in w.debt && money(d.pay) !== money(w.debt[d.debt_id])) out.push({ what: 'payment to ' + d.name, was: money(w.debt[d.debt_id]), now: money(d.pay) });
  for (const g of plan.goals || []) if (w.goals && g.goal_id in w.goals && money(g.allocate) !== money(w.goals[g.goal_id])) out.push({ what: 'towards ' + g.name, was: money(w.goals[g.goal_id]), now: money(g.allocate) });
  for (const c of plan.budget_changes || []) {
    const o = w.changes?.[c.item_id];
    if (!o) continue;
    if (!!c.skip !== !!o.skip) out.push({ what: c.name + ' budget change', was: o.skip ? 'kept as it is' : 'used', now: c.skip ? 'kept as it is' : 'used' });
    else if (!c.skip && money(c.proposed) !== money(o.proposed)) out.push({ what: c.name + ' figure', was: money(o.proposed), now: money(c.proposed) });
    if (!c.skip && (c.scope || null) !== (o.scope || null)) out.push({ what: c.name + ' change applies', was: o.scope === 'this_month' ? 'this month only' : 'from now on', now: c.scope === 'this_month' ? 'this month only' : 'from now on' });
  }
  if (w.oneoffs && oneoffs) {
    const now = ownOneoffs(oneoffs);
    for (const [id, o] of Object.entries(w.oneoffs)) {
      const cur = now.find((x) => String(x.id) === String(id));
      if (!cur) out.push({ what: 'one-off ' + o.d, was: money(o.a), now: 'removed' });
      else if (money(cur.amount) !== money(o.a) || (cur.description || '') !== (o.d || '')) out.push({ what: 'one-off ' + o.d + ((cur.description || '') !== (o.d || '') ? ' (now ' + cur.description + ')' : ''), was: money(o.a), now: money(cur.amount) });
    }
    for (const x of now) if (!(String(x.id) in w.oneoffs)) out.push({ what: 'new one-off ' + x.description, was: 'none', now: money(x.amount) });
  }
  return out;
}

const REWORK_SCHEMA = (() => {
  const s = JSON.parse(JSON.stringify(PLAN_SCHEMA));
  delete s.properties.last_month;
  s.required = s.required.filter((k) => k !== 'last_month');
  return s;
})();

const REWORK = `REWORKING A PLAN THE HOUSEHOLD HAS EDITED. You wrote a plan for this month; the household read it, changed some amounts and now wants the plan to be true for their amounts. You get the plan as they decided it, the list of what they changed, and today's data.
- Every amount in the plan is now their decision: each debt's pay, each goal's allocate, each budget change's proposed, scope and whether it is kept as it is (skip), and income expected. Return them exactly as given. Do not put a changed figure back by another route (for example by moving the difference to another card or goal).
- Rewrite everything else so it matches those amounts: the headline, every rationale and reason, the income note, card_strategy, road_ahead, watch_list and notes. Work out spending_money, expected_on_cards and left_after_plan again with the same rules as the original plan. Money freed by paying less from cash becomes spending money if the spending allowance leaves room for it, otherwise it is left with no job; say which in spending_money_basis. A card-payable instalment that is cut means less on the cards now.
- A paying-off goal paid less now still has to be paid by its date: work out what each later funding month must now find, and show it in that goal's rationale and in road_ahead. If a cash-only instalment can no longer be met by its date, or a change would mean drawing cash on a card, say so in the headline.
- A one-off they changed, removed or added is now what the month holds (the data has it): plan around it.
- Say plainly, once, what the change costs: extra interest in pounds, a bigger later month, a date at risk. Do not argue the household out of their decision; it is theirs.
- If the plan is already confirmed, the one-offs described "Payment towards ... (from the plan)" are this plan's own goal payments, the same money as goals[].allocate: do not count them twice.
- Budget changes kept as they are (skip true): give the reason for the suggestion in one sentence, saying it was not used.
- Keep the voice of the original: plain British English, specific pounds, no filler.`;

// Rewrites a plan around the amounts the household set. A draft is reworked from the edited copy the page sends; a
// confirmed plan from the stored one (its amounts have been carried out, so only the words and the three figures at
// the bottom change). The amounts are copied back from the household's plan after Claude answers, whatever it returns.
export async function reworkPlan(sb, monthId, edited) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not configured');
  const { data: row } = await sb.from('month_plans').select('id, status, plan, input').eq('month_id', monthId).maybeSingle();
  if (!row) throw Object.assign(new Error('No plan exists for this month. Generate one first.'), { statusCode: 404 });
  const confirmed = row.status === 'confirmed';
  const base = confirmed ? row.plan : edited;
  if (!base || typeof base !== 'object' || !Array.isArray(base.debt) || !Array.isArray(base.goals)) throw Object.assign(new Error('plan required'), { statusCode: 400 });
  const input = await gatherPlanInput(sb, monthId);
  const changes = amountChanges(base, input.plan_month.one_offs);
  const { _written_for, _reworked_at, last_month, ...decided } = base;

  const { data, run } = await askClaude('rework', {
    model: 'claude-opus-5-5',
    max_tokens: 32000,
    speed: 'fast',
    system: SYSTEM + '\n\n' + REWORK,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: REWORK_SCHEMA } },
    fallbacks: 'default',
    messages: [{
      role: 'user',
      content: `Budget month "${input.plan_month.label}" (${input.plan_month.start_date} to ${input.plan_month.end_date || 'ongoing'}). Today is ${input.today}.\n\n`
        + `The plan as the household has decided it${confirmed ? ' (already confirmed and carried out)' : ''}:\n${JSON.stringify(decided, null, 1)}\n\n`
        + (changes && changes.length ? 'What they changed from what you first wrote:\n' + changes.map((c) => '- ' + c.what + ': ' + c.was + ' → ' + c.now).join('\n') : 'Some amounts may have been edited; treat every amount as decided.')
        + `\n\nData (today's figures):\n${JSON.stringify(input, null, 1)}`,
    }],
  }, { max_tokens: 32000, output_config: { effort: 'medium', format: { type: 'json_schema', schema: REWORK_SCHEMA } } });
  if (data.stop_reason === 'refusal') throw new Error(`Claude declined (${data.stop_details?.category || 'unknown'})`);
  if (data.stop_reason === 'max_tokens') throw new Error('The rework ran out of room before it finished. Press it again; if it repeats, tell Claude Code.');
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const out = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));

  // Words and the three bottom figures from Claude; every amount from the household's plan.
  const by = (arr, k) => new Map((arr || []).map((x) => [x[k], x]));
  const cd = by(out.debt, 'debt_id'), cg = by(out.goals, 'goal_id'), cc = by(out.budget_changes, 'item_id');
  const num = (v, was) => (Number.isFinite(Number(v)) ? money(v) : was);
  const plan = {
    ...base,
    headline: out.headline || base.headline,
    income: { ...base.income, note: out.income?.note || base.income?.note },
    debt: base.debt.map((d) => ({ ...d, rationale: cd.get(d.debt_id)?.rationale || d.rationale })),
    goals: base.goals.map((g) => ({ ...g, rationale: cg.get(g.goal_id)?.rationale || g.rationale })),
    budget_changes: (base.budget_changes || []).map((c) => ({ ...c, reason: cc.get(c.item_id)?.reason || c.reason })),
    card_strategy: out.card_strategy ?? base.card_strategy,
    road_ahead: Array.isArray(out.road_ahead) ? out.road_ahead : base.road_ahead,
    watch_list: Array.isArray(out.watch_list) ? out.watch_list : base.watch_list,
    spending_money: num(out.spending_money, base.spending_money),
    spending_money_basis: out.spending_money_basis ?? base.spending_money_basis,
    expected_on_cards: num(out.expected_on_cards, base.expected_on_cards),
    expected_on_cards_note: out.expected_on_cards_note ?? base.expected_on_cards_note,
    left_after_plan: Math.max(0, num(out.left_after_plan, base.left_after_plan)),
    notes: out.notes ?? base.notes,
  };
  const now = new Date().toISOString();
  plan._written_for = writtenFor(plan, input.plan_month.one_offs);
  plan._reworked_at = now;
  const { error } = await sb.from('month_plans').update({ plan, updated_at: now, input: { ...(row.input || {}), _rework_run: run } }).eq('id', row.id);
  if (error) throw error;
  return { plan, status: row.status, changes: changes || [], run };
}

// Mid-month check-in: a short read on how the month in progress is going.
export const CHECKIN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'status', 'left_to_spend', 'lines_at_risk', 'suggestions'],
  properties: {
    headline: { type: 'string', description: 'One sentence on how the month is going.' },
    status: { type: 'string', enum: ['on_track', 'watch', 'off_track'] },
    left_to_spend: { type: 'number', description: 'Pounds of budgeted variable spending still available for the rest of the month (Variable and Pets lines, budget minus actual so far).' },
    lines_at_risk: {
      type: 'array',
      description: 'Lines already over budget or spending faster than the days elapsed would suggest, up to six.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['line', 'budget', 'actual', 'note'],
        properties: { line: { type: 'string' }, budget: { type: 'number' }, actual: { type: 'number' }, note: { type: 'string' } },
      },
    },
    suggestions: { type: 'array', items: { type: 'string' }, description: 'Up to four short, concrete things to do or decide before the month ends. Empty if nothing is needed.' },
  },
};

const CHECKIN_SYSTEM = 'You give the Reay family a quick mid-month read on their budget month in progress. Budget months run payday to payday; most fixed costs go out in the first week, so compare variable lines (Food, Travel, Petrol, extras, pets) against the share of the month elapsed, and treat fixed lines as either paid or not yet paid rather than "over". Bank transactions still pending review are not in the actuals yet: say so if there are many. One-offs not yet paid are still to come. If a confirmed plan exists for the month, judge against it. A line\'s actual includes purchases on the credit cards in the bank feed (its on_cards is that part); position_today.gone_out_so_far is what left the current account and put_on_cards_so_far is what went on cards instead. A line called Holiday Spending is spending while the family is away on a trip: in that month the usual day-to-day lines run low and that line takes their place, which is expected, not a change of habit. If position_today has next_months_pay_already_in_the_account, that pay came early and belongs to the next month: leave it out of what can be spent this month, and say so. Plain British English, specific pounds, no filler, no emojis.';

export async function generateCheckin(sb, monthId) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not configured');
  const input = await gatherPlanInput(sb, monthId);
  const { data: planRow } = await sb.from('month_plans').select('status, plan').eq('month_id', monthId).maybeSingle();
  const payload = { today: input.today, month: input.plan_month, goals: input.goals, debts: input.debts, plan: planRow?.status === 'confirmed' ? planRow.plan : null };

  // Standard speed, medium effort: a short read. 8k max_tokens risked the same cut-off as the plan (thinking counts).
  const { data } = await askClaude('checkin', {
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      system: CHECKIN_SYSTEM,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: CHECKIN_SCHEMA } },
      fallbacks: 'default',
      messages: [{ role: 'user', content: 'How are we doing in "' + input.plan_month.label + '"? Day ' + input.plan_month.days_elapsed + ' of ' + (input.plan_month.days_total || '?') + '.\n\nData:\n' + JSON.stringify(payload, null, 1) }],
  });
  if (data.stop_reason === 'max_tokens') throw new Error('The check-in ran out of room before it finished. Try again; if it repeats, tell Claude Code.');
  if (data.stop_reason === 'refusal') throw new Error('Claude declined (' + (data.stop_details?.category || 'unknown') + ')');
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const checkin = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  const out = { ...checkin, generated_at: new Date().toISOString(), model: data.model, days_elapsed: input.plan_month.days_elapsed, days_total: input.plan_month.days_total };
  // Kept on the month so the Dashboard shows the latest read to everyone, not only to whoever pressed the button.
  const { error: saveError } = await sb.from('budget_months').update({ checkin: out }).eq('id', monthId);
  if (saveError) console.error('Check-in not saved: ' + saveError.message);
  return out;
}
