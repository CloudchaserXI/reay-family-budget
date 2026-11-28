# Reay Family Budget — Status and Handoff

> The live status document for this repo. Read it at the start of every Claude Code session, and update the relevant section (and the date) when you change the state.
> Written 28 November 2026 after a full review. Everything under "Verified state" was checked on that date, not assumed.
> Where the work happens: **Claude Code in the Claude desktop app (Code tab)**, on Windows with PowerShell, with the Supabase and Vercel MCP connectors attached. Nothing needs VS Code or any other editor. A session may switch model (this review was done on Fable, implementation is expected on Opus); the repo does not care.

---

## 0. Where we are, where we need to get to

**Where we are.** A working, deployed budget app that nobody has entered data into yet. Login, dashboard, budget entry, history, goals and the AI savings suggestion all work on the live site. The database holds a budget plan (45 lines) that has drifted from the April seed and, as stored, runs about £4,977 a month in deficit, which means the lines need a tidy-up before the numbers mean anything. Months in the app stop at June 2026. No actual spending has ever been recorded.

**Open banking, honestly.** It has failed twice and is unproven a third time. TrueLayer only ever gave sandbox access; GoCardless Bank Account Data was built and deployed and then turned out to be closed to new signups; Enable Banking is coded and deployed but has never been activated (no account, no keys), and the review on 28 Nov found enough bugs in the untested path to show it had never run. The code is now in a plausible state, but nothing about it is verified against Halifax. Treat it as parked, not nearly done.

**Where we need to get to**, in order:
1. A budget that matches reality: lines agreed with Jarryd, months rolled forward to the current payday month, and a habit of entering actuals (or importing them).
2. Budget lines editable in the app, so debit-order changes from the Home project land without SQL.
3. Actuals filled from the bank. Two routes: (a) activate Enable Banking, or (b) import Halifax CSV statement exports and map them with the same rules and categoriser. Route (b) has no third-party gate, reuses the `ob_*` tables and the matching code, and gets to "actuals from the bank" in one session. Recommendation: do (b) first and keep (a) parked until (b) proves the mapping flow. Jarryd decides.
4. The AI monthly review at month close, once a few months of actuals exist to review.

---

## 1. Read this first (one minute)

- **What it is:** a family budget app. One `index.html` (React 18 via ESM CDN, no build step) + a handful of Vercel serverless functions in `api/` + a Supabase Postgres database. Live at **https://reay-family-budget.vercel.app**. Installable as a phone app ("Maverick").
- **Who uses it:** Jarryd (reay11@gmail.com) and Charlie (charliesbrown213@gmail.com). Row-level security allows only those two emails.
- **How it deploys:** push to `master` on GitHub (`CloudchaserXI/reay-family-budget`) and Vercel auto-deploys. There is no CI, no tests, no build.
- **Where the day-to-day data comes from:** Jarryd runs a Claude Desktop project called **Home** that reads `DESKTOP_CONTEXT.md` live from this folder. Debit orders and utility changes get worked out there and brought here to load into the database. Keep that file current (see `CLAUDE.md`).
- **Background docs:** `CONTEXT.md` (stack, schema, how to work on it), `FEATURES.md` (original feature spec), `OPEN_BANKING_SETUP.md` (what Jarryd must do at Enable Banking + Vercel, if that route is chosen).

Fast health check for any session:

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" https://reay-family-budget.vercel.app/
```

Expect `200`. Open it in the browser pane and you should see the Reay Family login card with a "Try Demo Account" button.

---

## 2. Verified state (28 Nov 2026)

### Working
| Area | Status |
|---|---|
| Login (Supabase Auth email/password) | Working. Demo mode button also present. |
| Dashboard, Budget (enter actuals per month), History, Goals, Privacy page | Deployed; page renders with no console errors; module script parses cleanly. Not clicked through while logged in during the review (Claude has no password). |
| AI Savings Suggestion panel (`/api/ai-savings`) | **Working live.** `ANTHROPIC_API_KEY` is set in Vercel (confirmed by a real round-trip). Uses `claude-haiku-4-5-20251001`. |
| PWA: manifest, icons, service worker | Working. Service worker is cache-first for the app shell, so **every change to `index.html` needs a `CACHE_NAME` bump in `sw.js`** (now `reay-budget-v15`). |
| Database | 5 categories, 45 active budget lines, 4 goals, 3 months (Nov 2025, May 2026, June 2026), 120 per-month budget overrides, **0 actuals entered**. Open-banking tables exist and are empty. |

### Not working / not switched on
| Area | Status |
|---|---|
| Open banking (Enable Banking → Halifax) | Code deployed, **env vars not set** (`/api/ob-institutions` returns "Missing Enable Banking config"). Parked; see section 0 for the recommendation. If pursued: `OPEN_BANKING_SETUP.md`. |
| AI transaction categorisation (`/api/ob-categorise`) | Written to take transactions from either source (API pull or a future CSV import). Model string updated to `claude-opus-5-5`; untested. |
| AI monthly review | Not built. |
| Add/edit budget lines in the UI | Not built. Lines are changed directly in the database (Supabase MCP). |

### Environment
| Where | Value |
|---|---|
| Repo on disk | `D:\Vaab Coding\Budget Tool` (moved from `E:\` in Nov 2026; all docs and configs now say `D:`). |
| Supabase project | `Agentsee` · id `pajlrdnhldmixcxbfqis` · eu-west-2. Shared with an unrelated property app; budget tables are prefixed `budget_`, `month_`, `ob_`. |
| Vercel | team `team_t8LHg59LvFIQ8Tb4pAC3fJSe`, project `reay-family-budget` (prj_nicsl2NGkbCzohBpKX6pTjZHLCSk). The Vercel MCP can list deployments but is **forbidden from listing env vars**; `vercel env ls` from the CLI is logged into a different scope. Check env vars in the Vercel dashboard. |
| Vercel env vars known set | `ANTHROPIC_API_KEY` (proven). `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` presumed set (`ob-status` returns a clean 401 rather than a crash). `ENABLEBANKING_*` and `CRON_SECRET` **not set**. |
| Daily cron | `vercel.json` schedules `GET /api/ob-pull` at 06:00 UTC. Harmless until a connection exists. |
| Project skills | `.claude/skills/supabase` and `.claude/skills/supabase-postgres-best-practices` (Supabase's agent skills) load automatically in Claude Code. |

---

## 3. Action needed from Jarryd (Claude cannot do these)

1. **Rotate the Supabase database password now.** Until 28 Nov 2026 the repo contained `api/migrate-lock-items.js` with the Postgres password hard-coded in a connection string, and the GitHub repo is **public**. The file is deleted on `master`, but the password is still in git history (commit `aab9aa5`) and must be treated as compromised. Supabase dashboard → Project Settings → Database → Reset database password. Nothing in the app uses that password directly (the app uses the anon key client-side and the service-role key in `api/`), so rotating breaks nothing.
2. **Push `master`.** Five commits (three older doc commits plus the 28 Nov fixes) are local only until pushed; Vercel deploys on push.
3. **Decide the bank-data route** (section 0, point 3): CSV import first, or activate Enable Banking.
4. **Decide on the budget data** (section 6). That is a household decision, not a code fix.
5. `.claude/settings.local.json` still lists two stale `E:`-path PowerShell permissions. Harmless; Claude is not allowed to edit permission files, so delete those two lines yourself if they bother you.

---

## 4. What the 28 Nov 2026 session changed

All syntax-checked; the page module and every `api/*.js` file parse. Nothing in the open-banking path could be run for real.

| File | Change | Why |
|---|---|---|
| `api/migrate-lock-items.js` | **Deleted.** `pg` dependency dropped from `package.json`. | Hard-coded DB password in a public repo, on an unauthenticated POST route that ran DDL. The migration it performed (`budget_items.is_locked`) is already applied. |
| `index.html` → `toISO()` | Builds the date from local year/month/day instead of `toISOString()`. | `toISOString()` converts to UTC first; in British Summer Time a local midnight became the previous day. June 2026 had been stored with `month_date = 2026-05-31`. **The bad row was corrected in the database** (`budget_months.id = 3` → `2026-06-01`). |
| `sw.js` | `CACHE_NAME` v14 → v15. | Required for the `index.html` change to reach installed PWAs. |
| `api/_enablebanking.js` | New helpers `verifyUser` (verifies the Supabase JWT via `auth.getUser` instead of base64-decoding it), `adjustActual` (single place that adds/subtracts from `month_actuals.actual_amount`), `monthIdFor` (payday-to-payday month lookup). `appUrl()` no longer uses `VERCEL_URL`. | Forged tokens could previously act as any user. `VERCEL_URL` is the per-deployment URL: it sits behind Vercel Authentication and never matches the redirect URL registered at Enable Banking, so both the OAuth redirect and the server-to-server call to `ob-categorise` would have failed on a real run. |
| `api/ob-confirm.js` | Rewritten. | Used a non-existent `month_actuals.amount` column (real name `actual_amount`) and a non-existent `updated_at`; one branch ran an `update` with **no row filter**, which would have overwritten every actual in the table. Now moves the amount between lines idempotently. |
| `api/ob-pull.js` | Unmapped-transaction lookup rewritten; the end-of-run loop that re-added every confirmed mapping to actuals is removed; `last_pull_at` updated right after the bank pull. | The old lookup passed a SQL sub-select to a PostgREST `in` filter, which is not supported. The old loop **double-counted every confirmed transaction on every daily run**. |
| `api/ob-categorise.js` | Model `claude-opus-4-1-20250805` → `claude-opus-5-5` with `effort: low` and server-side fallbacks; strips code fences; validates item ids; picks the budget month per transaction date; rolls auto-confirmed matches into actuals itself (once). | Old model id is retired; month was always "latest month" regardless of transaction date. |
| `api/ob-status.js`, `api/ob-disconnect.js` | Use `verifyUser`. | Same forged-token problem. |
| Removed: `.vscode/`, `reay-budget.code-workspace`, `.continue/`, `.agents/`, `skills-lock.json`, `deploy.sh`, `temp_script.js`, `vercel-link.log`, untracked `_to_delete/` | Editor configs for VS Code and the Continue extension, duplicate skill copies, a manual deploy script superseded by GitHub auto-deploy, an old extracted copy of the page script, a failed-link log, and an unrelated stale document. | The project is worked on in the Claude desktop app; none of these were used by anything. |
| `CONTEXT.md`, `DESKTOP_CONTEXT.md`, `CLAUDE.md`, this file | Refreshed and repositioned for the desktop-app workflow. | Old "current state" described an April blank-page bug that no longer exists; paths said `E:`; docs assumed VS Code; budget lines were the April seed. |

Still unverified by design: `api/ob-auth-url.js` and `api/ob-callback.js` are unchanged and look right against the Enable Banking docs, but have never been exercised. They trust a `userId` query/state parameter without verification; acceptable for a 2-person app but noted.

---

## 5. Prioritised backlog

Each item has a "done when" so the next session can pick one and finish it.

**P0 — hygiene (each under an hour)**
- [ ] Rotate DB password (Jarryd, section 3). Done when: Supabase shows a new password set date and the app still loads data.
- [ ] Push `master`, then log in and click through Dashboard → Budget → History → Goals → Banking on the live site. Done when: no console errors and entering one actual on the Budget page persists after reload. (Claude drives the browser pane; Jarryd types the password.)
- [ ] Add real current months. The latest month in the DB is June 2026. "Add month" rolls forward one month at a time, freezing the previous month's budgets into `month_budgets`. Done when: months up to the current payday month exist with correct `month_date` (1st of month) and `start_date` (nearest working day to the 25th).

**P1 — make the budget usable day to day**
- [ ] **Clean the budget lines** with Jarryd (section 6). Done when: category totals are agreed, the plan is not in deficit, and `DESKTOP_CONTEXT.md` matches the DB.
- [ ] **Add/edit/retire budget lines in the UI.** Needs: add line to a category, rename, change master amount, deactivate (`is_active = false`, keep history), reorder. Respect `is_locked`. Done when: Jarryd can load a Home-project debit-order table without Claude touching the DB.
- [ ] **Descriptor → line mapping table** (`ob_descriptor_rules`: bank description pattern → `item_id`). Lets the Home project's output ("DD OCTOPUS ENERGY → Energy") be loaded now and used by matching later. Done when: a rule table exists, the Banking tab shows it, and the categoriser consults it before asking Claude.

**P2 — actuals from the bank (pick a route, section 0)**
- Route (b), CSV import (recommended first):
  - [ ] Upload a Halifax CSV export in the Banking tab; parse into `ob_transactions` (reuse `provider_transaction_id` as a hash of date+amount+description for dedupe). Done when: a second upload of the same file adds no rows.
  - [ ] Run the existing categoriser over imported rows (`ob-categorise` already accepts any transaction list) and review pending mappings in the Banking tab. Done when: one month's actuals can be built entirely from an export, and confirming twice never double counts.
- Route (a), Enable Banking (only if chosen):
  - [ ] Set env vars, redeploy, connect Halifax (`OPEN_BANKING_SETUP.md`). Done when: `ob_connections.status = 'connected'` and `account_ids` is non-empty.
  - [ ] First real pull via `POST /api/ob-pull` with `{"userId": "<uuid>"}`; read the Vercel function logs and check the raw transaction shape against the mapping in `ob-pull.js`. Done when: rows appear with sensible descriptions and dates and a second pull adds no duplicates.
  - [ ] Protect `ob-pull` on-demand and `ob-auth-url` with the verified Supabase token like the other routes. Done when: calling them without a valid token returns 401.

**P3 — AI monthly review and polish**
- [ ] Monthly review at month close: feed `budget_monthly_summary` + `budget_monthly_item_detail` for the closing month and the previous two to Claude; store the result (new table `month_reviews`) and show it on the Dashboard, dismissible. Spec is in `FEATURES.md`.
- [ ] Test the AI savings panel across a tight / average / strong month and tune the prompt. Consider moving it from Haiku 4.5 to the current generation (`claude-haiku-5-5` or `claude-opus-5-5`).
- [ ] Drop the leftover `public_all` RLS policies (section 7) once the logged-in app is confirmed never to query before the session is set.
- [ ] Tailwind via CDN prints a "not for production" console warning. Fine for a private app.
- [ ] Nice-to-haves from `CONTEXT.md`: export, dark mode, read-only share link.

---

## 6. Budget data as it stands (28 Nov 2026)

Totals from `budget_items` (master amounts, before any per-month override):

| Category | Monthly budget |
|---|---|
| Income | £8,550.00 |
| Fixed | £5,866.53 |
| Variable | £5,248.30 |
| Pets | £312.30 |
| Savings | £2,100.00 |
| **Outgoings** | **£13,527.13** |
| **Surplus** | **−£4,977.13** |

Things in the data that look like mistakes or need a decision (raise with Jarryd, do not "fix" silently):
- `Credit Card Payments` £3,500 under Variable almost certainly double counts card spending that is also itemised (Food, Travel, Petrol…). Either it is the only spend line, or it should go.
- `Doggy Day Care` (Pets) is £128.30, identical to `Charlie Hair`, which looks like a copy-paste. The April seed had Doggy Day Care at £100.
- `Charlie Hair` sits under Variable; the April docs had it under Pets. `Insurance` (Pets, £35) and `Vet Success` were under Fixed in April.
- `Goals Funding` is now £2,000 (was £400) and `Savings Transfer` £800 is gone; `Mav Investment` £100 is new.
- Income lines were renamed `Jarryd` and `Charlie` (were Salary 1 / Salary 2).
- New Fixed lines since April: VW £175, Car Service Plan £38.88, Car Insurance £85.23, Rugby Tots £30, Graeme Netflix £8.29, Sky TV £48, Postcode Lottery £12.50. `Cars` £651 was renamed `Vauxhall`.
- Thirteen lines have `sort_order = 0`, so they sort above the seeded ones; give them real positions when the line editor exists.
- Goals: Emergency Fund £20k (was £10k), Family Holiday £5k (Jan 2027), Home Improvement £5k (Nov 2026, already due), Golf Sim £6.5k (Jun 2028). `New Car` was removed. All `current_amount` are 0.
- No actuals have ever been entered. Nov 2025 and May 2026 have no `start_date`.

---

## 7. How to work in this repo

**Layout**
- `index.html` — the whole front end. One `<script type="module">` with React.createElement (no JSX). Components in order: `Spinner`, `Badge`, `KpiCard`, `Card`, `Login`, `Nav`, `Dashboard`, `Budget`, `History`, `AISavingsPanel`, `Goals`, `Privacy`, `Banking`, `App`. Data loads once in `App` (nine parallel Supabase selects) and is passed down as props. Lines are long and dense; search by function name.
- `api/_enablebanking.js` — shared helpers (underscore files are not routes). `api/ob-*.js` — bank transactions, mapping, categorisation. `api/ai-savings.js` — Anthropic proxy.
- `sw.js` — service worker. Bump `CACHE_NAME` whenever `index.html` changes.
- `vercel.json` — SPA rewrite + cron. `manifest.json`, `icons/`, `icon.svg` — PWA.
- `Budget - Cadet Meadow Project.xlsx` — the original Excel, kept for reference.

**Conventions**
- Files are CRLF. Git shows "LF will be replaced by CRLF" warnings; ignore them.
- Secrets live only in Vercel env vars. The Supabase anon key in `index.html` is public by design. Never put the service-role key, DB password or API keys in the repo (it is public).
- Budget months run payday to payday: `start_date` is the nearest working day to the 25th of the previous calendar month. A transaction on the 24th belongs to the previous month. `monthIdFor()` in `_enablebanking.js` implements this.
- Variance = budget − actual. Surplus = income − all outgoings. Effective budget for a month = `month_budgets` override if present, else `budget_items.budget_amount`.
- Debits are stored negative in `ob_transactions.amount`; actuals use the absolute value.
- Commit messages: short imperative subject, body only when it adds something. Update `DESKTOP_CONTEXT.md` (and its date) in the same commit as any feature or data-structure change.

**Previewing** — open `index.html` in Claude's browser pane, or serve the folder (`npx http-server . -p 3000`). Either way the page talks to the live database. API routes only run on Vercel; test them with `curl` against the live URL after a push.

**Database access** — the Supabase MCP (`execute_sql`, `list_tables`, `apply_migration`) works against project `pajlrdnhldmixcxbfqis`. Use `apply_migration` for DDL so it is recorded. Run `get_advisors` after schema changes.

**Row-level security** — budget tables have two policies: `reay_family_only` (authenticated, email in the two-address list) and, on five of them, a leftover `public_all` (anon, everything). The anon key can therefore still read and write `budget_categories`, `budget_items`, `budget_months`, `month_actuals`, `budget_goals`. `ob_*` tables are per-user by `auth.uid()`.

---

## 8. Verification checklist before you say something works

- `node --check` every `api/*.js` you touched, and the page module (extract everything between `<script type="module">` and `</script>` to a `.mjs` and check it).
- If `index.html` changed: bump `sw.js` `CACHE_NAME`.
- After push: `curl` the live URL for 200, then open it in the browser pane and read the console.
- For API routes: hit them with `curl` and check the JSON error shape, not just the status.
- For anything touching `month_actuals`: query the table before and after, and run the action twice to prove it is idempotent.
- Update this file's section 2 and `DESKTOP_CONTEXT.md` if the state changed.
