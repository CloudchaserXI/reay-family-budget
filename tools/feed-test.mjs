// Runs the real api files against an in-memory database and a pretend Lunch Flow: access, feed setup, pulls,
// de-duplication against statement lines, and confirming / restarting a plan. No network, no real data.
//   node tools/feed-test.mjs
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
// The sample data is dated around 1 Dec 2026, so the clock is held there: the test gives the same answer on any day.
const RealDate = Date;
const FROZEN = RealDate.parse('2026-12-01T12:00:00Z');
globalThis.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(FROZEN); }
  static now() { return FROZEN; }
};
const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api');
const here = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-test-'));
const dst = path.join(here, 'api');
fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
fs.writeFileSync(path.join(here, 'package.json'), '{"type":"module"}');
for (const f of fs.readdirSync(src)) {
  let s = fs.readFileSync(path.join(src, f), 'utf8');
  if (f === '_enablebanking.js') {
    const a = s.indexOf('export function createSupabase() {');
    const b = s.indexOf('}', s.indexOf(');', a)) + 1;
    if (a < 0) throw new Error('createSupabase not found');
    s = s.slice(0, a) + 'export function createSupabase() { return Promise.resolve(globalThis.__sb); }' + s.slice(b);
  }
  if (f === '_categorise.js') s = `export const AUTO_CONFIRM = 0.9; export const normaliseDescription = (d) => String(d||'').toUpperCase(); export const ruleKey = (d) => normaliseDescription(d); export async function learnRule() {} export async function categoriseTransactions(sb, { transactions }) { globalThis.__categorised = transactions.length; return { mapped: transactions.length, autoConfirmed: 0, byRule: 0, ignored: 0, remaining: 0, errors: [] }; }`;
  if (f === '_plan.js') s = `export async function generatePlan() { return {}; } export async function generateCheckin() { return {}; } export async function reworkPlan() { return { plan: {} }; } export async function reviewBudget() { return {}; }`;
  fs.writeFileSync(path.join(dst, f), s);
}

// ── in-memory Supabase ──
const clone = (x) => JSON.parse(JSON.stringify(x));
function makeDb(tables) {
  const db = clone(tables);
  const seq = {};
  const nextId = (t) => { seq[t] = Math.max(seq[t] || 0, ...db[t].map((r) => Number(r.id) || 0)) + 1; return seq[t]; };
  const from = (t) => {
    if (!db[t]) db[t] = [];
    let filters = [];
    let op = 'select';
    let payload = null;
    let conflict = null;
    let wantRows = false;
    let orderBy = [];
    let lim = null;
    let rng = null;
    const match = (r) => filters.every((f) => f(r));
    const run = () => {
      if (op === 'select') {
        let rows = db[t].filter(match);
        if (orderBy.length) rows = [...rows].sort((a, b) => { for (const o of orderBy) { const d = (a[o.c] > b[o.c] ? 1 : a[o.c] < b[o.c] ? -1 : 0) * (o.asc ? 1 : -1); if (d) return d; } return 0; });
        if (lim != null) rows = rows.slice(0, lim);
        rows = rng ? rows.slice(rng[0], rng[1] + 1) : rows.slice(0, 1000); // Supabase: 1,000 rows a request
        return { data: clone(rows), error: null };
      }
      if (op === 'update') { const rows = db[t].filter(match); rows.forEach((r) => Object.assign(r, clone(payload))); return { data: wantRows ? clone(rows) : null, error: null }; }
      if (op === 'delete') { const gone = db[t].filter(match); db[t] = db[t].filter((r) => !match(r)); return { data: clone(gone), error: null }; }
      if (op === 'insert' || op === 'upsert') {
        const list = Array.isArray(payload) ? payload : [payload];
        const out = [];
        if (op === 'upsert' && conflict) { // as Postgres does: one batch may not hold the same key twice, and nothing of it is stored
          const ks = list.map((p) => conflict.split(',').map((k) => String(p[k])).join('|'));
          if (globalThis.__refuseSave === t || new Set(ks).size !== ks.length) return { data: null, error: { code: '21000', message: 'ON CONFLICT DO UPDATE command cannot affect row a second time' } };
        }
        for (const p of list) {
          let row = null;
          if (op === 'upsert' && conflict) { const keys = conflict.split(','); row = db[t].find((r) => keys.every((k) => String(r[k]) === String(p[k]))); }
          if (row) Object.assign(row, clone(p)); else { row = { id: nextId(t), ...clone(p) }; db[t].push(row); }
          out.push(row);
        }
        return { data: clone(out), error: null };
      }
    };
    const api = {
      select() { if (op !== 'select') wantRows = true; return api; },
      eq(c, v) { filters.push((r) => String(r[c]) === String(v)); return api; },
      in(c, vs) { const set = vs.map(String); filters.push((r) => r[c] != null && set.includes(String(r[c]))); return api; },
      gte(c, v) { filters.push((r) => r[c] >= v); return api; },
      like(c, pat) { const re = new RegExp('^' + pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$'); filters.push((r) => re.test(r[c] || '')); return api; },
      ilike(c, pat) { return api.like(c, pat); },
      order(c, o = {}) { orderBy.push({ c, asc: o.ascending !== false }); return api; },
      range(a, b) { rng = [a, b]; return api; },
      limit(n) { lim = n; return api; },
      update(p) { op = 'update'; payload = p; return api; },
      delete() { op = 'delete'; return api; },
      insert(p) { op = 'insert'; payload = p; return api; },
      upsert(p, o = {}) { op = 'upsert'; payload = p; conflict = o.onConflict || null; return api; },
      maybeSingle() { const r = run(); return Promise.resolve({ data: (r.data || [])[0] || null, error: null }); },
      single() { const r = run(); return Promise.resolve({ data: (r.data || [])[0] || null, error: (r.data || []).length ? null : { message: 'no rows' } }); },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return api;
  };
  return {
    db,
    from,
    auth: { getUser: async (tok) => (tok ? { data: { user: { id: tok } }, error: null } : { data: null, error: { message: 'no' } }) },
    rpc: async (fn, args) => ({ data: fn === 'is_family_user' ? ['one', 'two'].includes(args.p_user) : null, error: null }),
  };
}

// ── pretend Lunch Flow ──
let LF = null;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  if (!u.hostname.includes('lunchflow')) throw new Error('unexpected fetch ' + url);
  if (opts.headers?.['x-api-key'] !== 'test-key' || LF.keyBad) return reply(403, { error: 'Forbidden', message: 'Invalid credentials or subscription required' });
  const p = u.pathname.replace('/api/v1', '');
  LF.calls.push(p + u.search);
  if (p === '/accounts') return reply(200, { accounts: LF.accounts, total: LF.accounts.length });
  const m = p.match(/^\/accounts\/(\d+)\/(transactions|balance)$/);
  if (!m) return reply(404, { error: 'Not found', message: 'no' });
  const id = Number(m[1]);
  if (m[2] === 'transactions' && LF.refuseFrom && u.searchParams.get('from') <= LF.refuseFrom) return reply(400, { error: 'Bad Request', message: 'Date range not available' });
  if (LF.expired?.includes(id)) return reply(400, { error: 'Bad Request', message: 'Bank connection expired — user must reconnect' });
  if (m[2] === 'balance') return reply(200, { balance: { amount: LF.balances[id] ?? 0, currency: 'GBP' } });
  return reply(200, { transactions: LF.tx[id] || [], total: (LF.tx[id] || []).length }); // ignores from/to on purpose
};

process.env.LUNCHFLOW_API_KEY = 'test-key';
const mod = (f) => import(pathToFileURL(path.join(dst, f)).href);
const status = (await mod('ob-status.js')).default;
const pull = (await mod('ob-pull.js')).default;
const plan = (await mod('plan.js')).default;
const disconnect = (await mod('ob-disconnect.js')).default;
const call = async (handler, { method = 'POST', body, user = 'one', headers } = {}) => {
  let code = 200; let out;
  const res = { status: (c) => { code = c; return res; }, json: (j) => { out = j; return res; }, setHeader() {}, end() {} };
  await handler({ method, body, query: {}, headers: headers || (user ? { authorization: 'Bearer ' + user } : {}) }, res);
  return { code, ...out };
};
let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };

const baseTables = () => ({
  ob_connections: [],
  ob_transactions: [
    { id: 1, user_id: 'one', provider_transaction_id: 'csv:a', account_id: 'csv', transaction_date: '2026-11-24', description: 'EMAC', amount: -45 },
    { id: 2, user_id: 'one', provider_transaction_id: 'csv:b', account_id: 'csv', transaction_date: '2026-11-25', description: 'A SAMPLE SALARY', amount: 3100 },
    { id: 3, user_id: 'one', provider_transaction_id: 'csv:c', account_id: 'csv', transaction_date: '2026-11-26', description: 'HALIFAX CREDIT CAR', amount: -100 },
    { id: 4, user_id: 'one', provider_transaction_id: 'csv:d', account_id: 'csv', transaction_date: '2026-11-26', description: 'TESCO STORES 3297', amount: -52.13 },
    { id: 5, user_id: 'one', provider_transaction_id: 'csv:e', account_id: 'csv', transaction_date: '2026-11-27', description: 'COSTA', amount: -3.2 },
    { id: 6, user_id: 'one', provider_transaction_id: 'csv:f', account_id: 'csv', transaction_date: '2026-11-27', description: 'AMERICAN EXP', amount: -163.23 },
  ],
  ob_transaction_mappings: [1, 2, 3, 4, 5, 6].map((i) => ({ id: i, user_id: 'one', transaction_id: i, oneoff_id: null })),
  budget_months: [
    { id: 1, month_label: 'November 2026', month_date: '2026-11-01', start_date: '2026-10-23' },
    { id: 2, month_label: 'December 2026', month_date: '2026-12-01', start_date: '2026-11-25' },
  ],
  budget_items: [
    { id: 23, name: 'Spotify', is_active: true, budget_amount: 20, category_id: 2, budget_categories: { name: 'Fixed Expenses' } },
    { id: 30, name: 'Groceries', is_active: true, budget_amount: 600, category_id: 3, budget_categories: { name: 'Variable Expenses' } },
    { id: 40, name: 'Credit Card Payments', is_active: true, budget_amount: 0, category_id: 4, budget_categories: { name: 'Savings & Debt' } },
    { id: 41, name: 'Goals Funding', is_active: true, budget_amount: 0, category_id: 4, budget_categories: { name: 'Savings & Debt' } },
  ],
  budget_debts: [
    { id: 1, name: 'Halifax Premier Credit', balance: 1935.02, is_active: true, sort_order: 1, ob_account_uid: null },
    { id: 2, name: 'Halifax Clarity', balance: 460.48, is_active: true, sort_order: 2, ob_account_uid: null },
    { id: 3, name: 'Amex', balance: 190.34, is_active: true, sort_order: 3, ob_account_uid: null },
    { id: 4, name: 'Amazon Barclaycard', balance: 754.81, is_active: true, sort_order: 4, ob_account_uid: null },
  ],
});
const feedAccounts = () => [
  { id: 101, connection_id: 1, name: 'Classic Account', institution_name: 'Lloyds Bank', institution_logo: null, provider: 'gocardless', currency: 'GBP', status: 'ACTIVE' },
  { id: 102, connection_id: 1, name: 'Halifax Clarity Credit Card', institution_name: 'Lloyds Bank', institution_logo: null, provider: 'gocardless', currency: 'GBP', status: 'ACTIVE' },
  { id: 103, connection_id: 1, name: 'Easy Saver', institution_name: 'Lloyds Bank', institution_logo: null, provider: 'gocardless', currency: 'GBP', status: 'ACTIVE' },
  { id: 104, connection_id: 2, name: 'A Sample', institution_name: 'American Express', institution_logo: null, provider: 'gocardless', currency: 'GBP', status: 'ACTIVE' },
  { id: 105, connection_id: 3, name: 'Amazon', institution_name: 'Barclaycard', institution_logo: null, provider: 'gocardless', currency: 'GBP', status: 'ACTIVE' },
  { id: 106, connection_id: 1, name: 'Mr A Sample 1234', institution_name: 'Lloyds Bank', institution_logo: null, provider: 'gocardless', currency: 'GBP', status: 'ACTIVE' },
];
// The bank's wording differs from the statement's, one date is a day out, one line is pending.
const feedTx = (sign = 1) => [
  { id: 't1', accountId: 101, amount: -45 * sign, currency: 'GBP', date: '2026-11-24', merchant: 'EMAC LTD', description: 'EMAC LTD DD' },
  { id: 't2', accountId: 101, amount: 3100 * sign, currency: 'GBP', date: '2026-11-25', description: 'A SAMPLE' },
  { id: 't3', accountId: 101, amount: -100 * sign, currency: 'GBP', date: '2026-11-26', description: 'HALIFAX CREDIT CARD 5434' },
  { id: 't4', accountId: 101, amount: -52.13 * sign, currency: 'GBP', date: '2026-11-27', merchant: 'Tesco', description: 'TESCO STORES 3297' },
  { id: 't5', accountId: 101, amount: -3.2 * sign, currency: 'GBP', date: '2026-11-27', merchant: 'Costa' },
  { id: 't6', accountId: 101, amount: -163.23 * sign, currency: 'GBP', date: '2026-11-27', description: 'AMERICAN EXPRESS' },
  { id: 't7', accountId: 101, amount: -3.2 * sign, currency: 'GBP', date: '2026-11-28', merchant: 'Costa', description: 'COSTA COFFEE' },
  { id: 't8', accountId: 101, amount: 4200 * sign, currency: 'GBP', date: '2026-11-30', description: 'EMPLOYER LTD SALARY' },
  { id: 't9', accountId: 101, amount: -300 * sign, currency: 'GBP', date: '2026-12-01', description: 'HALIFAX CREDIT CARD 5434' },
  { id: null, accountId: 101, amount: -9.99 * sign, currency: 'GBP', date: '2026-12-01', description: 'PENDING THING', isPending: true },
  { id: 't0', accountId: 101, amount: -20 * sign, currency: 'GBP', date: '2026-10-01', description: 'TOO OLD' },
];
const fresh = (sign = 1) => {
  globalThis.__sb = makeDb(baseTables());
  LF = { accounts: feedAccounts(), tx: { 101: feedTx(sign), 106: [] }, balances: { 101: 2450.11, 102: -512.4, 104: 190.34, 105: 754.81, 106: 80 }, calls: [], keyBad: false, expired: [] };
  return globalThis.__sb.db;
};
const roles = [
  { uid: '101', role: 'current' }, { uid: '102', role: 'card', debtId: 2 }, { uid: '103', role: 'ignore' },
  { uid: '104', role: 'card', debtId: 3 }, { uid: '105', role: 'card', debtId: 4 }, { uid: '106', role: 'ignore' },
];

// 1. access
let db = fresh();
let r = await call(status, { method: 'GET', user: 'stranger' });
check('a signed-in user who is not family is refused', r.code === 401);
r = await call(status, { method: 'GET', user: null });
check('no sign-in is refused', r.code === 401);
r = await call(pull, { user: 'stranger' });
check('a stranger cannot pull', r.code === 401);
r = await call(plan, { user: 'stranger', body: { action: 'reopen', monthId: 2 } });
check('a stranger cannot touch the plan', r.code === 401);
r = await call(status, { method: 'GET' });
check('not connected yet, feed available', r.code === 200 && r.connected === false && r.feedAvailable === true);

// 2. setup
r = await call(status, { body: { action: 'lf-accounts' } });
const g = Object.fromEntries(r.accounts.map((a) => [a.uid, [a.role, a.debtId]]));
check('roles are suggested, unknown left blank', g['101'][0] === 'current' && g['102'][0] === 'card' && g['103'][0] === 'ignore' && g['104'][0] === 'card' && g['105'][0] === 'card' && g['106'][0] === '', JSON.stringify(g));
check('cards are matched to the Plan tab by name where it is plain', g['102'][1] === 2 && g['105'][1] === 4 && g['104'][1] === 3, JSON.stringify(g));
check('each account comes with its balance, and each card with the Plan tab figure', r.accounts.find((a) => a.uid === '102').balance === -512.4 && r.accounts.find((a) => a.uid === '101').balance === 2450.11 && r.debts.find((d) => d.id === 2).balance === 460.48, JSON.stringify(r.accounts.map((a) => a.balance)));
check('each account shows its two latest booked lines, newest first, never a pending one', r.accounts.find((a) => a.uid === '101').recent.map((x) => x.description).join('|') === 'HALIFAX CREDIT CARD 5434|EMPLOYER LTD SALARY' && r.accounts.find((a) => a.uid === '102').recent.length === 0 && r.accounts.find((a) => a.uid === '101').useBalance === true, JSON.stringify(r.accounts.find((a) => a.uid === '101').recent));
LF.expired = [104];
r = await call(status, { body: { action: 'lf-accounts' } });
check('a balance that cannot be read is left blank, the list still comes back', r.code === 200 && r.accounts.length === 6 && r.accounts.find((a) => a.uid === '104').balance === null && r.accounts.find((a) => a.uid === '101').balance === 2450.11, JSON.stringify(r.accounts && r.accounts.map((a) => a.balance)));
LF.expired = [];
r = await call(status, { body: { action: 'lf-save', accounts: roles.filter((x) => x.uid !== '106') } });
check('saving with an account left unchosen is refused', r.code === 400, r.error);
r = await call(status, { body: { action: 'lf-save', accounts: roles.map((x) => (x.uid === '104' ? { ...x, debtId: 2 } : x)) } });
check('two accounts on one card is refused', r.code === 400, r.error);
r = await call(status, { body: { action: 'lf-save', accounts: roles } });
check('saved and connected', r.code === 200 && db.ob_connections.length === 1 && db.ob_connections[0].status === 'connected' && db.ob_connections[0].institution_id === 'lunchflow');
check('card links written to the debts', db.budget_debts.map((d) => d.ob_account_uid).join() === ',102,104,105', db.budget_debts.map((d) => d.ob_account_uid).join());
r = await call(status, { body: { action: 'lf-accounts' }, user: 'two' });
check('the other login cannot connect a second feed', r.code === 409, r.error);

// 3. first pull
LF.calls = []; // setup read every balance; from here only the pull's own calls are counted
r = await call(pull);
const feedRows = () => db.ob_transactions.filter((t) => String(t.provider_transaction_id).startsWith('lf:'));
check('first pull: only the three lines not already here are added', r.totalPulled === 3 && feedRows().map((t) => t.provider_transaction_id).sort().join() === 'lf:t7,lf:t8,lf:t9', JSON.stringify({ pulled: r.totalPulled, held: r.heldAlready, ids: feedRows().map((t) => t.provider_transaction_id) }));
check('six lines recognised as already imported from statements', r.heldAlready === 6, String(r.heldAlready));
check('sign checked against the statement lines', r.signCheck && r.signCheck.asIs >= 3 && r.signCheck.flipped === 0, JSON.stringify(r.signCheck));
check('pending and out-of-range lines left out', !db.ob_transactions.some((t) => /PENDING|TOO OLD/.test(t.description)));
check('card balances written as amounts owed', db.budget_debts.find((d) => d.id === 2).balance === 512.4 && db.budget_debts.find((d) => d.id === 3).balance === 190.34 && r.cardsUpdated === 3, JSON.stringify(db.budget_debts.map((d) => d.balance)));
check('premier card (not in the feed) untouched', db.budget_debts.find((d) => d.id === 1).balance === 1935.02);
const conn = () => db.ob_connections[0];
check('current account balance stored, ignored accounts not read', conn().accounts.find((a) => a.uid === '101').balance === 2450.11 && conn().accounts.find((a) => a.uid === '103').balance == null && !LF.calls.some((c) => c.startsWith('/accounts/103') || c.startsWith('/accounts/106')));
check('each card is read from the start of the budget month in progress', ['102', '104', '105'].every((id) => LF.calls.some((c) => c.startsWith('/accounts/' + id + '/transactions?from=2026-11-25'))), JSON.stringify(LF.calls.filter((c) => /transactions/.test(c))));
check('new lines sent for matching', globalThis.__categorised === 3, String(globalThis.__categorised));
check('descriptions come from the bank text, merchant as fallback', feedRows().find((t) => t.provider_transaction_id === 'lf:t7').description === 'COSTA COFFEE');

// 4. second pull: one new line, nothing doubled
check('statement lines remember their feed twin', db.ob_transactions.filter((t) => t.feed_twin_id).length === 6 && db.ob_transactions.find((t) => t.id === 5).feed_twin_id === 'lf:t5');
LF.tx[101].push({ id: 't10', accountId: 101, amount: -40, currency: 'GBP', date: '2026-12-01', description: 'BARCLAYCARD' });
// another coffee, same price, two days after the statement's coffee: a new payment, not a duplicate
LF.tx[101].push({ id: 't11', accountId: 101, amount: -3.2, currency: 'GBP', date: '2026-11-29', description: 'COSTA COFFEE' });
const before = db.ob_transactions.length;
r = await call(pull);
check('second pull adds the two new lines, including the repeat coffee', r.totalPulled === 2 && r.heldAlready === 6 /* the last 14 days are re-read: the six statement lines again */ && db.ob_transactions.some((t) => t.provider_transaction_id === 'lf:t11') && db.ob_transactions.length === before + 2, JSON.stringify({ pulled: r.totalPulled, n: db.ob_transactions.length - before }));
r = await call(pull);
check('third pull adds nothing', r.totalPulled === 0 && db.ob_transactions.length === before + 2);

// 4b. The real case from 1 Dec 2026: a new payment must not be taken for an older one of the same amount.
// The statement holds a rail fare posted on 30 Nov. The feed has that same fare dated the day before (the day it was
// made) and, listed first, a different shop for the same £7 a day later. The fare is the statement's line; the shop is new.
db.ob_transactions.push({ id: 900, user_id: 'one', provider_transaction_id: 'csv:x', account_id: 'csv', transaction_date: '2026-11-30', description: 'GTRAILWAY', amount: -7 });
LF.tx[101].unshift({ id: 't13', accountId: 101, amount: -7, currency: 'GBP', date: '2026-12-01', description: 'JP-3D PRINT SHACK' });
LF.tx[101].push({ id: 't12', accountId: 101, amount: -7, currency: 'GBP', date: '2026-11-29', description: 'GTRAILWAY' });
r = await call(pull);
check('same amount, different shop: the new payment is kept and the old one is not doubled', r.totalPulled === 1 && r.heldAlready === 7 && db.ob_transactions.some((t) => t.provider_transaction_id === 'lf:t13') && !db.ob_transactions.some((t) => t.provider_transaction_id === 'lf:t12') && db.ob_transactions.find((t) => t.id === 900).feed_twin_id === 'lf:t12', JSON.stringify({ pulled: r.totalPulled, held: r.heldAlready, twin: db.ob_transactions.find((t) => t.id === 900).feed_twin_id }));
r = await call(pull);
check('and pulling again changes nothing', r.totalPulled === 0 && r.heldAlready === 7, JSON.stringify({ pulled: r.totalPulled, held: r.heldAlready }));

// 5. one bank needs reconnecting: the rest still work
LF.expired = [104];
r = await call(pull);
check('an expired bank is reported, the feed stays connected', r.problems.length === 1 && /American Express|A Sample/.test(r.problems[0]) && conn().status === 'connected' && /reconnect/.test(conn().last_error || ''), JSON.stringify(r.problems));
LF.expired = [];

// 6. a new account appears (after a reconnection)
LF.accounts.push({ id: 107, connection_id: 4, name: 'New One', institution_name: 'Lloyds Bank', institution_logo: null, provider: 'gocardless', status: 'ACTIVE' });
r = await call(pull);
check('a new account is flagged and not read', r.unassigned === 1 && !LF.calls.some((c) => c.startsWith('/accounts/107/')));
r = await call(status, { method: 'GET' });
check('status lists it with no role', r.accounts.some((a) => a.uid === '107' && !a.role) && r.provider === 'lunchflow');

// 7. key refused
LF.keyBad = true;
const lastPull = conn().last_pull_at;
r = await call(pull);
check('a refused key is reported and nothing moves', /refused the key/.test(r.feedError || '') && conn().last_pull_at === lastPull && conn().status === 'connected', r.feedError);
LF.keyBad = false;

// 7b. a current-account balance the household does not trust is kept out of the plan
r = await call(status, { body: { action: 'lf-save', accounts: roles.concat([{ uid: '107', role: 'ignore' }]).map((x) => (x.uid === '101' ? { ...x, useBalance: false } : x)) } });
const untrusted = conn().accounts.find((a) => a.uid === '101');
check('an untrusted balance is flagged; the account keeps its place in the feed', r.code === 200 && untrusted.use_balance === false && untrusted.read_to != null && conn().accounts.find((a) => a.uid === '102').use_balance === true, JSON.stringify(untrusted));
r = await call(status, { method: 'GET' });
check('the Banking tab is told the balance is not used', r.accounts.find((a) => a.uid === '101').useBalance === false && r.accounts.find((a) => a.uid === '102').useBalance === true);

// 8. disconnect
r = await call(disconnect);
check('disconnect removes the feed and unlinks the cards, keeps the lines', db.ob_connections.length === 0 && db.budget_debts.every((d) => !d.ob_account_uid) && db.ob_transactions.length === before + 4); // + the statement line and the new shop from 4b

// 9. a feed whose amounts are the other way round
db = fresh(-1);
await call(status, { body: { action: 'lf-save', accounts: roles } });
r = await call(pull);
const added = db.ob_transactions.filter((t) => String(t.provider_transaction_id).startsWith('lf:'));
check('reversed amounts are spotted and turned round', r.signCheck.flipped >= 3 && r.totalPulled === 3 && added.find((t) => t.provider_transaction_id === 'lf:t9').amount === -300 && added.find((t) => t.provider_transaction_id === 'lf:t8').amount === 4200 && db.ob_connections[0].accounts.find((a) => a.uid === '101').reverse_amounts === true, JSON.stringify({ s: r.signCheck, pulled: r.totalPulled, a: added.map((t) => [t.provider_transaction_id, t.amount]) }));

// 9b. card purchases come in as lines; the money a card receives is skipped, never counted twice
db = fresh();
db.budget_debts.find((d) => d.id === 3).bank_match = 'AMERICAN EXP';
await call(status, { body: { action: 'lf-save', accounts: roles } });
LF.tx[102] = [
  { id: 'c1', amount: -13.26, currency: 'GBP', date: '2026-11-27', description: 'SUNRISE LONDON' },
  { id: 'c2', amount: 200, currency: 'GBP', date: '2026-11-27', description: 'PAYMENT RECEIVED - THANK YOU' },
  { id: 'c3', amount: -9.99, currency: 'GBP', date: '2026-11-20', description: 'BEFORE THIS MONTH' },
  { id: 'c4', amount: 12.5, currency: 'GBP', date: '2026-11-29', description: 'ASOS' }, // a refund
  { id: 'c5', amount: -3.2, currency: 'GBP', date: '2026-11-27', description: 'COSTA' }, // same shop, price and day as a statement line: still a different payment
  { id: null, amount: -5, currency: 'GBP', date: '2026-12-01', description: 'PENDING ON CARD', isPending: true },
];
// The Amex words its payment oddly; it is recognised by the £163.23 that left the current account the day before.
LF.tx[104] = [{ id: 'a1', amount: 163.23, currency: 'GBP', date: '2026-11-28', description: 'CREDIT' }, { id: 'a2', amount: -38, currency: 'GBP', date: '2026-11-26', description: 'GOVIA THAMESLINK' }];
r = await call(pull);
const cardLine = (id) => db.ob_transactions.find((t) => t.provider_transaction_id === 'lf:' + id);
const skippedIds = db.ob_transaction_mappings.filter((m) => m.source === 'card-payment').map((m) => db.ob_transactions.find((t) => t.id === m.transaction_id).provider_transaction_id).sort().join();
check('card purchases are stored with the card they were made on', r.totalPulled === 9 && r.cardLines === 6 && cardLine('c1').account_id === '102' && cardLine('c1').amount === -13.26 && cardLine('a2').account_id === '104', JSON.stringify({ pulled: r.totalPulled, cards: r.cardLines }));
check('a card line before the month, or still pending, is left out', !cardLine('c3') && !db.ob_transactions.some((t) => /PENDING ON CARD/.test(t.description)));
check('a card purchase is never taken for a statement line of the same shop and price', !!cardLine('c5') && r.heldAlready === 6, String(r.heldAlready));
check('money a card received is skipped, by wording or by matching the payment that left the account', r.cardPaymentsSkipped === 2 && skippedIds === 'lf:a1,lf:c2' && db.ob_transaction_mappings.filter((m) => m.source === 'card-payment').every((m) => m.ignored === true && m.confirmed === false && m.item_id === null), JSON.stringify({ n: r.cardPaymentsSkipped, skippedIds }));
check('purchases and the refund go on to be matched', globalThis.__categorised === 7, String(globalThis.__categorised));
check('each card remembers how far it has been read', db.ob_connections[0].accounts.find((a) => a.uid === '102').read_to === '2026-12-01' && db.ob_connections[0].accounts.find((a) => a.uid === '102').reverse_amounts === false);
r = await call(pull);
check('pulling again brings no card line in twice', r.totalPulled === 0 && r.cardLines === 0 && r.cardPaymentsSkipped === 0, JSON.stringify({ pulled: r.totalPulled, skipped: r.cardPaymentsSkipped }));
// a one-time read further back for one card: from the date given, once, with nothing held already brought in twice
db.ob_connections[0].accounts.find((a) => a.uid === '102').backfill_from = '2026-11-15';
LF.calls = [];
r = await call(pull);
const acc102 = db.ob_connections[0].accounts.find((a) => a.uid === '102');
const pids = db.ob_transactions.map((t) => t.provider_transaction_id);
check('a card given backfill_from is read once from that date, then the field is cleared', LF.calls.some((c) => c.startsWith('/accounts/102/transactions?from=2026-11-15')) && !LF.calls.some((c) => c.startsWith('/accounts/104/transactions?from=2026-11-15')) && acc102.backfill_from === undefined && acc102.backfilled_from === '2026-11-15', JSON.stringify(LF.calls));
check('the older line comes in; nothing held comes in twice', !!cardLine('c3') && r.totalPulled === 1 && new Set(pids).size === pids.length, JSON.stringify({ pulled: r.totalPulled }));
LF.calls = [];
r = await call(pull);
check('the next pull re-reads the last 14 days again', LF.calls.some((c) => c.startsWith('/accounts/102/transactions?from=2026-11-17')) && r.totalPulled === 0, JSON.stringify(LF.calls.filter((c) => c.includes('/102/'))));
// a card whose amounts arrive the other way round: its payment shows as a debit and its purchases as credits
db = fresh();
await call(status, { body: { action: 'lf-save', accounts: roles } });
LF.tx[102] = [{ id: 'r1', amount: 13.26, currency: 'GBP', date: '2026-11-27', description: 'SUNRISE LONDON' }, { id: 'r2', amount: -200, currency: 'GBP', date: '2026-11-27', description: 'PAYMENT RECEIVED - THANK YOU' }, { id: 'r3', amount: 8, currency: 'GBP', date: '2026-11-28', description: 'BAKERY' }];
r = await call(pull);
check('a card whose amounts are the other way round is turned round', db.ob_connections[0].accounts.find((a) => a.uid === '102').reverse_amounts === true && db.ob_transactions.find((t) => t.provider_transaction_id === 'lf:r1').amount === -13.26 && r.cardPaymentsSkipped === 1, JSON.stringify(db.ob_transactions.filter((t) => String(t.provider_transaction_id).startsWith('lf:r')).map((t) => [t.provider_transaction_id, t.amount])));

// 10. plan: confirm then start again puts everything back
db = fresh();
db.month_plans = [{ id: 1, month_id: 2, status: 'draft', plan: {}, applied: null }];
db.month_budgets = [{ id: 1, month_id: 2, item_id: 23, budget_amount: 20 }, { id: 2, month_id: 2, item_id: 30, budget_amount: 650 }];
db.budget_goals = [{ id: 1, name: 'Emergency Fund', current_amount: 2000, goal_type: 'save' }, { id: 6, name: 'SA Trip', current_amount: 3200, goal_type: 'spend' }, { id: 3, name: 'Home Improvement', current_amount: 1360, goal_type: 'spend' }];
db.month_oneoffs = [{ id: 1, month_id: 2, description: 'Car Service', amount: 350, goal_id: null, paid: false }];
db.debt_payments = [];
const snap = () => JSON.stringify({ items: db.budget_items.map((i) => [i.id, i.budget_amount]), mb: db.month_budgets.map((b) => [b.item_id, Number(b.budget_amount)]).sort(), goals: db.budget_goals.map((x) => [x.id, x.current_amount]), oneoffs: db.month_oneoffs.map((o) => o.description) });
const start = snap();
const thePlan = {
  budget_changes: [{ item_id: 23, name: 'Spotify', current: 20, proposed: 21.99, scope: 'from_now_on' }, { item_id: 30, name: 'Groceries', current: 650, proposed: 700, scope: 'this_month' }],
  goals: [{ goal_id: 1, allocate: 150 }, { goal_id: 6, allocate: 600 }, { goal_id: 3, allocate: 546.67 }],
  debt: [{ debt_id: 1, pay: 400 }, { debt_id: 3, pay: 353.57 }],
};
r = await call(plan, { body: { action: 'confirm', monthId: 2, plan: thePlan } });
check('confirm applies and records what it changed', r.success && db.month_plans[0].status === 'confirmed' && db.month_plans[0].applied && db.month_plans[0].applied.oneoffs.length === 2 && db.budget_items.find((i) => i.id === 23).budget_amount === 21.99 && db.budget_goals[0].current_amount === 2150, JSON.stringify(db.month_plans[0].applied));
const soFar = snap();
// a real payment is filed against the SA Trip one-off before starting again
const sa = db.month_oneoffs.find((o) => /SA Trip/.test(o.description));
db.ob_transaction_mappings.push({ id: 99, user_id: 'one', transaction_id: 4, oneoff_id: sa.id });
r = await call(plan, { body: { action: 'generate', monthId: 2 } });
check('a confirmed plan cannot be regenerated', r.code === 409);
r = await call(plan, { body: { action: 'reopen', monthId: 2 } });
const afterReopen = JSON.parse(snap());
check('start again: budgets, standing figure and saving goal back as they were', JSON.stringify([afterReopen.items, afterReopen.goals]) === JSON.stringify([JSON.parse(start).items, JSON.parse(start).goals]) && db.month_budgets.find((b) => b.item_id === 23).budget_amount === 20 && db.month_budgets.find((b) => b.item_id === 30).budget_amount === 650 && !db.month_budgets.some((b) => b.item_id === 40 || b.item_id === 41), JSON.stringify(afterReopen));
check('unpaid plan one-off removed, the one with a bank payment kept, own one-off untouched', afterReopen.oneoffs.join('|') === 'Car Service|Payment towards SA Trip (from the plan)' && r.undone.oneoffs_kept.length === 1, afterReopen.oneoffs.join('|'));
check('plan is a draft again and can be regenerated', db.month_plans[0].status === 'draft' && db.month_plans[0].applied === null && (await call(plan, { body: { action: 'generate', monthId: 2 } })).code === 200);
r = await call(plan, { body: { action: 'reopen', monthId: 2 } });
check('starting again twice is refused', r.code === 409);

// 11. the December test plan was confirmed before the log existed: rebuilt from the plan itself
db = fresh();
db.month_plans = [{ id: 1, month_id: 2, status: 'confirmed', applied: null, plan: { budget_changes: [{ item_id: 23, name: 'Spotify', current: 20, proposed: 21.99 }], goals: [{ goal_id: 1, allocate: 0 }, { goal_id: 3, allocate: 546.67 }, { goal_id: 6, allocate: 600 }], debt: [] } }];
db.budget_items.find((i) => i.id === 23).budget_amount = 21.99;
db.month_budgets = [{ id: 1, month_id: 2, item_id: 23, budget_amount: 21.99 }, { id: 2, month_id: 2, item_id: 40, budget_amount: 993.57 }, { id: 3, month_id: 2, item_id: 41, budget_amount: 0 }];
db.budget_goals = [{ id: 1, name: 'Emergency Fund', current_amount: 2000, goal_type: 'save' }, { id: 6, name: 'SA Trip', current_amount: 3200, goal_type: 'spend' }, { id: 3, name: 'Home Improvement', current_amount: 1360, goal_type: 'spend' }];
db.month_oneoffs = [{ id: 1, month_id: 2, description: 'Car Service', amount: 350, paid: false }, { id: 2, month_id: 2, description: 'Payment towards Home Improvement (from the plan)', amount: 546.67, goal_id: 3, paid: false }, { id: 3, month_id: 2, description: 'Payment towards SA Trip (from the plan)', amount: 600, goal_id: 6, paid: false }];
r = await call(plan, { body: { action: 'reopen', monthId: 2 } });
check('older confirmed plan: put back from the plan itself', r.success && db.budget_items.find((i) => i.id === 23).budget_amount === 20 && db.month_budgets.find((b) => b.item_id === 23).budget_amount === 20 && db.month_budgets.find((b) => b.item_id === 40).budget_amount === 0 && db.month_oneoffs.map((o) => o.description).join() === 'Car Service' && db.budget_goals[0].current_amount === 2000, JSON.stringify({ u: r.undone, o: db.month_oneoffs.map((o) => o.description), mb: db.month_budgets }));

// 12. past 1,000 lines nothing already filed is filed again; older history the bank refuses does not stop today's lines
db = fresh();
await call(status, { body: { action: 'lf-save', accounts: roles } });
r = await call(pull);
const filedBefore = db.ob_transaction_mappings.length;
for (let i = 0; i < 1200; i++) {
  db.ob_transactions.push({ id: 5000 + i, user_id: 'one', provider_transaction_id: 'csv:old' + i, account_id: 'csv', transaction_date: '2026-11-0' + (1 + (i % 9)), description: 'OLD ' + i, amount: -1 });
  db.ob_transaction_mappings.push({ id: 9000 + i, user_id: 'one', transaction_id: 5000 + i, oneoff_id: null });
}
r = await call(pull);
check('with 1,200 more lines already filed, only the three still unfiled go to be matched', globalThis.__categorised === 3 && db.ob_transaction_mappings.length === filedBefore + 1200, String(globalThis.__categorised));
db.ob_connections[0].accounts.find((a) => a.uid === '101').backfill_from = '2025-11-25';
LF.refuseFrom = '2025-12-31';
LF.tx[101].push({ id: 'tnew', accountId: 101, amount: -7.5, currency: 'GBP', date: '2026-12-01', description: 'NEW TODAY' });
r = await call(pull);
const acc101 = db.ob_connections[0].accounts.find((a) => a.uid === '101');
check('history refused: noted once, not asked again, and today\'s lines still come in', !acc101.backfill_from && /^2025-11-25: /.test(acc101.backfill_failed || '') && db.ob_transactions.some((t) => t.provider_transaction_id === 'lf:tnew'), JSON.stringify({ failed: acc101.backfill_failed, from: acc101.backfill_from }));
LF.refuseFrom = null;

// 13. a line the bank releases ten days late is still picked up, once
db = fresh();
await call(status, { body: { action: 'lf-save', accounts: roles } });
await call(pull);
const heldNow = db.ob_transactions.length;
db.ob_connections[0].accounts.find((a) => a.uid === '101').read_to = '2026-12-08';
LF.tx[101].push({ id: 'tlate', accountId: 101, amount: -41.37, currency: 'GBP', date: '2026-11-28', description: 'PAYPAL PAYMENT' });
await call(pull); await call(pull);
check('a line released ten days late comes in, and only once', db.ob_transactions.filter((t) => t.provider_transaction_id === 'lf:tlate').length === 1 && db.ob_transactions.length === heldNow + 1, String(db.ob_transactions.length - heldNow));

// 14. the real case from 24 Dec 2026: the older history lists a payment twice under one id
db = fresh();
await call(status, { body: { action: 'lf-save', accounts: roles } });
await call(pull);
const held14 = db.ob_transactions.length;
const acc14 = (uid) => db.ob_connections[0].accounts.find((a) => a.uid === uid);
acc14('101').backfill_from = '2026-11-01';
acc14('102').backfill_from = '2026-11-01';
const twice = { id: 'trep', accountId: 101, amount: -12.34, currency: 'GBP', date: '2026-11-05', description: 'REPEATED LINE' };
LF.tx[101].push(twice, { ...twice }, { id: 's1', accountId: 101, amount: -2.5, currency: 'GBP', date: '2026-11-06', description: 'SLUSH HUT' }, { id: 's2', accountId: 101, amount: -2.5, currency: 'GBP', date: '2026-11-06', description: 'SLUSH HUT' });
// a save that fails: the history stays asked for, on every account
globalThis.__refuseSave = 'ob_transactions';
r = await call(pull);
check('a failed save is reported and the history stays asked for', r.problems.some((p) => /Could not save/.test(p)) && db.ob_transactions.length === held14 && acc14('101').backfill_from === '2026-11-01' && acc14('102').backfill_from === '2026-11-01', JSON.stringify({ p: r.problems, a: acc14('101').backfill_from, c: acc14('102').backfill_from }));
globalThis.__refuseSave = null;
r = await call(pull);
check('the next pull brings it in: a repeated id once, two identical payments both', !r.problems.length && db.ob_transactions.filter((t) => t.provider_transaction_id === 'lf:trep').length === 1 && db.ob_transactions.filter((t) => t.description === 'SLUSH HUT').length === 2 && !acc14('101').backfill_from && !acc14('102').backfill_from && acc14('101').backfilled_from === '2026-11-01', JSON.stringify({ p: r.problems, n: db.ob_transactions.length - held14 }));
const settled = db.ob_transactions.length;
LF.tx[101].push({ id: 'tclash', accountId: 101, amount: -1, currency: 'GBP', date: '2026-12-01', description: 'ONE' }, { id: 'tclash', accountId: 101, amount: -9, currency: 'GBP', date: '2026-12-01', description: 'OTHER' });
r = await call(pull);
check('one id on two different payments is said out loud, not hidden', r.problems.some((p) => /id another payment already has/.test(p)) && db.ob_transactions.length === settled + 1, JSON.stringify(r.problems));
// bought on a Thursday, on the statement on the Monday: one payment. Five days apart: two.
db.ob_transactions.push({ id: 950, user_id: 'one', provider_transaction_id: 'csv:mon', account_id: 'csv', transaction_date: '2026-11-30', description: 'BEIRUT KITCHEN', amount: -5.5 }, { id: 951, user_id: 'one', provider_transaction_id: 'csv:far', account_id: 'csv', transaction_date: '2026-11-30', description: 'FAR APART', amount: -6.6 });
LF.tx[101].push({ id: 'tthu', accountId: 101, amount: -5.5, currency: 'GBP', date: '2026-11-26', description: 'BEIRUT KITCHEN' }, { id: 'tfar', accountId: 101, amount: -6.6, currency: 'GBP', date: '2026-11-25', description: 'FAR APART' });
r = await call(pull);
check('a statement line four days later is the same payment; five days later is not', !db.ob_transactions.some((t) => t.provider_transaction_id === 'lf:tthu') && db.ob_transactions.find((t) => t.id === 950).feed_twin_id === 'lf:tthu' && db.ob_transactions.some((t) => t.provider_transaction_id === 'lf:tfar'));

// 15. older months are matched one at a time, only when asked; a pull leaves them alone
const imp = (await import(pathToFileURL(path.join(dst, 'ob-import.js')).href)).default;
db = fresh();
db.budget_months.unshift({ id: 11, month_label: 'September 2026', month_date: '2026-09-01', start_date: '2026-08-25', history_only: true }, { id: 12, month_label: 'October 2026', month_date: '2026-10-01', start_date: '2026-09-25', history_only: true });
[['2026-09-02', 11], ['2026-09-03', 11], ['2026-10-01', 12], ['2026-11-20', 1]].forEach(([d], i) => db.ob_transactions.push({ id: 700 + i, user_id: 'one', provider_transaction_id: 'lf:h' + i, account_id: '101', transaction_date: d, description: 'OLD SHOP ' + i, amount: -30 }));
r = await call(imp, { body: { continueMatching: true } });
check('Finish matching takes only the months in use', r.toCategorise === 1, JSON.stringify(r));
r = await call(imp, { body: { continueMatching: true, historyMonth: 11 } });
check('an older month is matched on its own', r.toCategorise === 2, JSON.stringify(r));
await call(status, { body: { action: 'lf-save', accounts: roles } });
globalThis.__categorised = 0;
await call(pull);
check('a pull does not match older months', globalThis.__categorised === 4, String(globalThis.__categorised));

console.log(fails ? '\n' + fails + ' FAILED' : '\nall passed');
process.exit(fails ? 1 : 0);
