# Reay Family Budget — Handoff

> For the next Claude Code session on this repo (written for a hand-over from Fable to Opus, but model-agnostic).
> Written 28 November 2026 after a full review. Everything under "Verified state" was checked on that date, not assumed.
> Keep this file current: when you finish a piece of work, update the relevant section and the date above.

---

## 1. Read this first (one minute)

- **What it is:** a family budget app. One `index.html` (React 18 via ESM CDN, no build step) + a handful of Vercel serverless functions in `api/` + a Supabase Postgres database. Live at **https://reay-family-budget.vercel.app**. Installable as a phone app ("Maverick").
- **Who uses it:** Jarryd (reay11@gmail.com) and Charlie (charliesbrown213@gmail.com). Row-level security allows only those two emails.
- **How it deploys:** push to `master` on GitHub (`CloudchaserXI/reay-family-budget`) and Vercel auto-deploys. There is no CI, no tests, no build.
- **Where the day-to-day data comes from:** Jarryd runs a Claude Desktop project called **Home** that reads `DESKTOP_CONTEXT.md` live from this folder. Debit orders and utility changes get worked out there and brought here to load into the database. Keep that file current (see `CLAUDE.md`).
- **Background docs:** `CONTEXT.md` (stack, schema, local dev), `FEATURES.md` (original feature spec), `OPEN_BANKING_SETUP.md` (what Jarryd must do at Enable Banking + Vercel).

Fast health check for any session:

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" https://reay-family-budget.vercel.app/
```

Expect `200`. Open it in a browser and you should see the Reay Family login card with a "Try Demo Account" button.

---

## 2. Verified state (28 Nov 2026)

### Working
| Area | Status |
|---|---|
| Login (Supabase Auth email/password) | Working. Demo mode button also present. |
| Dashboard, Budget (enter actuals per month), History, Goals, Privacy page | Deployed; page renders with no console errors; module script parses cleanly. Not clicked through while logged in during the review (no password available to Claude). |
| AI Savings Suggestion panel (`/api/ai-savings`) | **Working live.** `ANTHROPIC_API_KEY` is set in Vercel (confirmed by a real round-trip). Uses `claude-haiku-4-5-20251001`. |
| PWA: manifest, icons, service worker | Working. Service worker is cache-first for the app shell, so **every change to `index.html` needs a `CACHE_NAME` bump in `sw.js`** (now `reay-budget-v15`). |
| Database | 5 categories, 45 active budget lines, 4 goals, 3 months (Nov 2025, May 2026, June 2026), 120 per-month budget overrides, **0 actuals entered**. Open-banking tables exist and are empty. |

### Not working / not switched on
| Area | Status |
|---|---|
| Open banking (Enable Banking → Halifax) | Code deployed, **env vars not set** (`/api/ob-institutions` returns "Missing Enable Banking config"). Blocked on Jarryd: signup, app creation, private key, redirect URL, Vercel env vars. Steps in `OPEN_BANKING_SETUP.md`. The whole pipeline is untested end to end; see section 4 for what was fixed blind and what still needs a real run. |
| AI transaction categorisation (`/api/ob-categorise`) | Depends on open banking. Model string updated to `claude-opus-5-5`; untested. |
| AI monthly review | Not built. |
| Add/edit budget lines in the UI | Not built. Lines are changed directly in the database (Supabase MCP or dashboard). |

### Environment
| Where | Value |
|---|---|
| Repo on disk | `D:\Vaab Coding\Budget Tool` (moved from `E:\` in Nov 2026; some old docs and symlinks still say `E:`) |
| Supabase project | `Agentsee` · id `pajlrdnhldmixcxbfqis` · eu-west-2. Shared with an unrelated property app; budget tables are prefixed `budget_`, `month_`, `ob_`. |
| Vercel | team `team_t8LHg59LvFIQ8Tb4pAC3fJSe`, project `reay-family-budget` (prj_nicsl2NGkbCzohBpKX6pTjZHLCSk). The Vercel MCP in Claude could list deployments but was **forbidden from listing env vars**; `vercel env ls` from the CLI also fails with "no access to the specified account" (CLI is logged into a different scope). Check env vars in the Vercel dashboard. |
| Vercel env vars known set | `ANTHROPIC_API_KEY` (proven). `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` presumed set (needed by `ob-status`, which returns a clean 401 rather than a crash). `ENABLEBANKING_*` and `CRON_SECRET` **not set**. |
| Daily cron | `vercel.json` schedules `GET /api/ob-pull` at 06:00 UTC. Harmless until a connection exists. |

---

## 3. Action needed from Jarryd (Claude cannot do these)

1. **Rotate the Supabase database password now.** Until 28 Nov 2026 the repo contained `api/migrate-lock-items.js` with the Postgres password hard-coded in a connection string, and the GitHub repo is **public**. The file is deleted on `master`, but the password is still in git history (commit `aab9aa5`) and must be treated as compromised. Supabase dashboard → Project Settings → Database → Reset database password. Nothing in the app uses that password directly (the app uses the anon key client-side and the service-role key in `api/`), so rotating it breaks nothing.
2. **Enable Banking setup** when ready: follow `OPEN_BANKING_SETUP.md` steps 1 to 3 (signup, create app, download private key, register redirect `https://reay-family-budget.vercel.app/api/ob-callback`, add env vars, redeploy).
3. **Decide on the budget data.** The live budget lines no longer match the April seed and, as stored, the plan is in deficit (see section 6). That is a household decision, not a code fix.
4. **Delete `_to_delete/`** in the repo folder if nothing in it is wanted. It is untracked and holds an unrelated PC-setup document plus dead symlinks from the old `E:` path.

---

## 4. What the 28 Nov 2026 session changed

Commit on `master` (see `git log`). All syntax-checked; the page module and every `api/*.js` file parse. Nothing in the open-banking path could be run for real.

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
| `CONTEXT.md`, `DESKTOP_CONTEXT.md`, `CLAUDE.md`, this file | Refreshed. | Old "current state" described an April blank-page bug that no longer exists; paths said `E:`; budget lines were the April seed. |

Still unverified by design: `api/ob-auth-url.js` and `api/ob-callback.js` are unchanged and look right against the Enable Banking docs, but have never been exercised. They trust a `userId` query/state parameter without verification; acceptable for a 2-person app but noted.

---

## 5. Prioritised backlog

Each item has a "done when" so the next session can pick one and finish it.

**P0 — hygiene (do these first, each is under an hour)**
- [ ] Rotate DB password (Jarryd, section 3). Done when: Supabase shows a new password set date and the app still loads data.
- [ ] Log in and click through Dashboard → Budget → History → Goals → Banking on the live site after the v15 deploy. Done when: no console errors and entering one actual on the Budget page persists after reload. (Claude can drive the built-in browser; Jarryd types the password.)
- [ ] Add a real current month. The latest month in the DB is June 2026. "Add month" in the Budget page rolls forward one month at a time, freezing the previous month's budgets into `month_budgets`. Done when: months up to the current payday month exist with correct `month_date` (1st of month) and `start_date` (nearest working day to the 25th).

**P1 — make the budget usable day to day**
- [ ] **Add/edit/retire budget lines in the UI** (currently only via SQL). Needs: add line to a category, rename, change master amount, deactivate (`is_active = false`, keep history), reorder. Respect `is_locked`. Done when: Jarryd can load a Home-project debit-order table without Claude touching the DB.
- [ ] **Clean the budget lines** with Jarryd (section 6 lists the oddities). Done when: category totals are agreed and `DESKTOP_CONTEXT.md` matches the DB.
- [ ] **Descriptor → line mapping table** (`ob_descriptor_rules` or similar: bank description pattern → `item_id`). Lets the Home project's output ("DD OCTOPUS ENERGY → Energy") be loaded now and used by categorisation later. Done when: a rule table exists, the Banking tab shows it, and `ob-categorise` consults it before asking Claude.

**P2 — open banking, once credentials exist**
- [ ] Set env vars, redeploy, connect Halifax (`OPEN_BANKING_SETUP.md` step 4). Done when: `ob_connections.status = 'connected'` and `account_ids` is non-empty.
- [ ] First real pull: trigger `POST /api/ob-pull` with `{"userId": "<uuid>"}`, then read the Vercel function logs. Check the raw transaction shape against the mapping in `ob-pull.js` (description, booking date, `entry_reference`). Done when: rows appear in `ob_transactions` with sensible descriptions and dates and a second pull adds no duplicates.
- [ ] Categorisation review flow in the Banking tab: confirm/skip/re-assign pending mappings and check `month_actuals` moves correctly (watch for double counting). Done when: one month's actuals can be built entirely from bank data.
- [ ] Protect `ob-pull` on-demand and `ob-auth-url` with the verified Supabase token like the other routes (pass `Authorization: Bearer` from `index.html`). Done when: calling them without a valid token returns 401.

**P3 — AI monthly review and polish**
- [ ] Monthly review at month close: feed `budget_monthly_summary` + `budget_monthly_item_detail` views for the closing month and the previous two to Claude; store the result (new table `month_reviews`) and show it on the Dashboard, dismissible. Spec is in `FEATURES.md`.
- [ ] Test the AI savings panel across a tight / average / strong month and tune the prompt. Consider moving it from Haiku 4.5 to the current generation (`claude-haiku-5-5` or `claude-opus-5-5`).
- [ ] Tailwind via CDN prints a "not for production" console warning. Fine for a private app; swap for a built CSS file only if the project ever gets a build step.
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
- `api/_enablebanking.js` — shared helpers (underscore files are not routes). `api/ob-*.js` — open banking. `api/ai-savings.js` — Anthropic proxy.
- `sw.js` — service worker. Bump `CACHE_NAME` whenever `index.html` changes.
- `vercel.json` — SPA rewrite + cron. `manifest.json`, `icons/` — PWA.
- `temp_script.js` — an old extracted copy of the module script; not loaded by anything. Safe to delete.
- `Budget - Cadet Meadow Project.xlsx` — the original Excel, kept for reference.

**Conventions**
- Files are CRLF. Git shows "LF will be replaced by CRLF" warnings; ignore them.
- Secrets live only in Vercel env vars. The Supabase anon key in `index.html` is public by design. Never put the service-role key, DB password or API keys in the repo.
- Budget months run payday to payday: `start_date` is the nearest working day to the 25th of the previous calendar month. A transaction on the 24th belongs to the previous month. `monthIdFor()` in `_enablebanking.js` implements this.
- Variance = budget − actual. Surplus = income − all outgoings. Effective budget for a month = `month_budgets` override if present, else `budget_items.budget_amount`.
- Debits are stored negative in `ob_transactions.amount`; actuals use the absolute value.
- Commit messages: short imperative subject, body only when it adds something. Update `DESKTOP_CONTEXT.md` (and its date) in the same commit as any feature or data-structure change.

**Local run** — any static server from the repo root, e.g. `npx http-server . -p 3000`. API routes only run on Vercel (or `vercel dev` with env vars pulled).

**Database access from Claude** — the Supabase MCP (`execute_sql`, `list_tables`, `apply_migration`) works against project `pajlrdnhldmixcxbfqis`. Use `apply_migration` for DDL so it is recorded. Run `get_advisors` after schema changes.

**Row-level security** — budget tables have two policies: `reay_family_only` (authenticated, email in the two-address list) and, on five of them, a leftover `public_all` (anon, everything). The anon key can therefore still read and write `budget_categories`, `budget_items`, `budget_months`, `month_actuals`, `budget_goals`. Dropping `public_all` is the right move once you have confirmed the logged-in app never queries before the session is set. `ob_*` tables are per-user by `auth.uid()`.

---

## 8. Verification checklist before you say something works

- `node --check` every `api/*.js` you touched, and the page module (extract everything between `<script type="module">` and `</script>` to a `.mjs` and check it).
- If `index.html` changed: bump `sw.js` `CACHE_NAME`.
- After push: `curl` the live URL for 200, then open it in the browser pane and read the console.
- For API routes: hit them with `curl` and check the JSON error shape, not just the status.
- For anything touching `month_actuals`: query the table before and after, and run the action twice to prove it is idempotent.
- Update `HANDOFF.md` section 2 and `DESKTOP_CONTEXT.md` if the state changed.
