# Reay Family Budget — Project Context

> First written 27 April 2026 · Schema and workflow sections refreshed 28 November 2026  
> Live status and backlog live in `HANDOFF.md`. The project is worked on in Claude Code inside the Claude desktop app.

---

## What This Is

A family budget tracking web app for the Reay family. It started as an Excel workbook (`Budget - Cadet Meadow Project.xlsm`) and is being rebuilt as a proper web app — accessible from any device, phone included.

**Live stack:**
- **Frontend:** Static HTML + React 18 (via ESM CDN — no build step required)
- **Database:** Supabase (PostgreSQL)
- **Deployment:** Vercel (static site)

---

## Current State

**Read `HANDOFF.md` for the live status, what was verified when, and the prioritised backlog.** This file is the stable background: stack, schema, how to run it. It was first written on 27 April 2026 and the schema section below was brought up to date on 28 November 2026.

In short: the app is deployed and working at https://reay-family-budget.vercel.app (login, dashboard, budget entry, history, goals, AI savings panel). Open banking code is deployed but switched off until Enable Banking credentials exist. The earlier "blank page" bug described in old versions of this file is fixed and gone.

---

## Project Structure

```
Budget Tool/
├── index.html          ← The entire web app (React via CDN, no bundler)
├── sw.js               ← Service worker (bump CACHE_NAME on every index.html change)
├── manifest.json, icons/, icon.svg  ← PWA
├── api/                ← Vercel serverless functions: ob-import (CSV statements), ob-confirm,
│                          ob-* (parked Enable Banking pull), plan (AI monthly plan), ai-savings; _statement.js parser,
│                          _categorise.js Claude matcher, _enablebanking.js shared helpers
├── vercel.json         ← SPA rewrite + daily cron
├── package.json        ← supabase-js for the api/ functions only
├── HANDOFF.md          ← Live status, backlog, conventions (read first)
├── CONTEXT.md          ← This file: stack, schema, how it works
├── DESKTOP_CONTEXT.md  ← Read live by the Claude Desktop "Home" project
├── FEATURES.md, OPEN_BANKING_SETUP.md
└── Budget - Cadet Meadow Project.xlsx  ← Original Excel file (keep for reference)
```

---

## How the App Works

`index.html` is a single-file React SPA. It uses:

| Library | Version | How loaded |
|---|---|---|
| React + ReactDOM | 18.3.1 | `https://esm.sh/react@18.3.1` via `<script type="importmap">` |
| Supabase JS | 2.45.4 | `https://esm.sh/@supabase/supabase-js@2.45.4` |
| Recharts | 2.12.7 | `https://esm.sh/recharts@2.12.7` |
| Tailwind CSS | CDN | `https://cdn.tailwindcss.com` |

No `npm install`, no build step. Just open or deploy `index.html`.

**Pages:**
- **Dashboard** — KPI cards (income, outgoings, surplus, savings rate), spending donut chart, category bar chart, top items, summary table
- **Budget** — Full budget by category, collapsible sections, click any actual cell to enter spending for a month
- **History** — Month-by-month bar charts + month cards (income vs expenses vs surplus)
- **Goals** — Progress bars, add/update goals, estimated months to completion

---

## Supabase Database

**Project:** Agentsee  
**Project ID:** `pajlrdnhldmixcxbfqis`  
**Region:** eu-west-2  
**URL:** `https://pajlrdnhldmixcxbfqis.supabase.co`  
**Anon key (safe to use client-side):**
```
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBhamxyZG5obGRtaXhjeGJmcWlzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU4MzUwOTAsImV4cCI6MjA5MTQxMTA5MH0.1PhX8qrOHhWB426EeoXrXi-WQBvg9f5tjJUoJeO8DmQ
```

**Note:** This Supabase project (`Agentsee`) also has unrelated tables from another app (property/real estate). The budget tables are clearly namespaced with `budget_` prefix.

### Tables

#### `budget_categories`
Groups of budget items.
| Column | Type | Notes |
|---|---|---|
| id | serial PK | |
| name | text | Income, Fixed, Variable, Savings & debt (Pets exists but is empty and hidden) |
| sort_order | int | Display order |
| color | text | Hex colour for charts |

#### `budget_items`
Individual line items (e.g. Mortgage, Energy, Spotify).
| Column | Type | Notes |
|---|---|---|
| id | serial PK | |
| category_id | int FK → budget_categories | |
| name | text | Item name |
| budget_amount | numeric(10,2) | Monthly budget |
| sort_order | int | |
| is_active | bool | |
| is_locked | bool | Locked lines (salaries, Other Income, Goals Funding) cannot be edited in the UI |

**Items as seeded from Excel in April 2026 (the live list has since changed; see `DESKTOP_CONTEXT.md` for the current one):**
- **Income:** Salary 1 (£4,200), Salary 2 (£4,350), Other Income (£0) → Total: £8,550/mo
- **Fixed (21 items):** Mortgage £2,200, Energy £162, Nursery £1,122, Cars £651, Kitchen £426.42, Council Tax £334, EE £91, Car Parking £90, Water £66, Home Insurance £72.74, Life Insurance £43.75, Happy Tiddlers £53.72, Sport £55, Vet Success £16.50, TV License £15, Pet Insurance £35, Sky Mobile £5, Internet £34, Prime £12, Spotify £20, Tech Pack £15 → Total: ~£5,129/mo
- **Variable (5 items):** Food £600, Travel £600, Petrol £100, Doggy Day Care £100, Cleaner £70 → Total: £1,470/mo
- **Pets (3 items):** Charlie Hair £128.30, Leia Food £100, Leia Groom £32.50 → Total: £260.80/mo
- **Savings (3 items):** Savings Transfer £800, Goals Funding £400, Investments £0 → Total: £1,200/mo

**Grand outgoings budget: ~£8,060/mo | Surplus: ~£490/mo**

#### `budget_months`
One row per month tracked.
| Column | Type | Notes |
|---|---|---|
| id | serial PK | |
| month_label | text UNIQUE | e.g. "Nov 2025" |
| month_date | date | First day of that month |
| start_date | date | Closest working day to the 25th of prior month (payday proxy) |
| notes | text | Optional |

**Seeded months:** Nov 2025, May 2026

#### `month_actuals`
Actual spend per line item per month.
| Column | Type | Notes |
|---|---|---|
| id | serial PK | |
| month_id | int FK → budget_months | |
| item_id | int FK → budget_items | |
| actual_amount | numeric(10,2) | |
| UNIQUE | (month_id, item_id) | Upsert safe |

#### `month_budgets`
Per-month budget overrides — allows editing a line item's budget for a specific month without changing the master `budget_items` record.
| Column | Type | Notes |
|---|---|---|
| id | serial PK | |
| month_id | int FK → budget_months | |
| item_id | int FK → budget_items | |
| budget_amount | numeric(10,2) | Overrides item.budget_amount for that month |
| UNIQUE | (month_id, item_id) | Upsert safe |

#### `month_adhoc_income`
One-off income entries that don't belong to a standard budget line item (bonuses, overtime, etc.).
| Column | Type | Notes |
|---|---|---|
| id | serial PK | |
| month_id | int FK → budget_months | |
| description | text | e.g. "Quarterly bonus" |
| amount | numeric(10,2) | |
| created_at | timestamptz | |

#### Views

**`budget_monthly_summary`** — per-category totals per month (budget, actual, variance). Primary feed for AI analysis.  
**`budget_monthly_item_detail`** — per-item breakdown per month. Used for granular AI analysis and future auto-categorisation.

Both views use `COALESCE(month_budgets.budget_amount, budget_items.budget_amount)` so they always show the correct effective budget even if no override exists. On month rollover, the closing month's budgets are also frozen into `month_budgets` to prevent drift if master amounts change later.

---

#### Open banking tables (added April–June 2026)

- `ob_connections` — one row per user: `institution_id`, `status` (pending / connected / expired), `session_id`, `authorization_id`, `account_ids[]`, `consent_expiry`, `last_pull_at`. Legacy columns `access_token`, `refresh_token`, `requisition_id`, `token_expiry` are unused by Enable Banking.
- `ob_transactions` — bank transactions from either source: `provider_transaction_id` (unique with `user_id`; CSV imports use `csv:` + a hash of account, date, amount, description and balance so re-imports dedupe), `account_id` (for feed lines the Lunch Flow account id: a line whose `account_id` is a card account, per `ob_connections.accounts` role `card`, is a purchase or credit on that card), `transaction_date`, `description`, `amount` (debits negative), `currency`, `transaction_type` (Lloyds code such as DD, DEB, SO, BGC).
- `ob_transaction_mappings` — one per transaction (unique on `transaction_id`): `item_id`, `goal_id` + `goal_applied` (spent from a goal; applied once on confirm), `month_id` (payday-to-payday month the transaction date falls in), `confidence`, `source` (`ai`, or `pending` when Claude was unavailable), `confirmed`, `ignored`. Confirmed, non-ignored mappings are what feed `month_actuals`; `ob-confirm` moves amounts between lines idempotently.

#### `ob_descriptor_rules` (added 28 Nov 2026)
Learned matching rules: `pattern` (unique; the description normalised by dropping tokens that contain digits, upper-casing, stripping punctuation), `example`, `action` (map / ignore), `item_id`, `source` (confirm / skip / ai), `hits`. Written by `ob-confirm` on every decision and by the categoriser for its own high-confidence matches; applied before Claude is asked.

#### `budget_debts` (added 28 Nov 2026)
| Column | Type | Notes |
|---|---|---|
| id | bigserial PK | |
| name | text | e.g. "Halifax credit card" |
| balance | numeric(10,2) | Current balance owed |
| apr | numeric(5,2) | Annual interest rate, percent (nullable) |
| min_payment | numeric(10,2) | Contractual minimum per month (nullable) |
| is_active | bool | Removed debts are set inactive, not deleted |
| sort_order | int | |

#### `month_plans` (added 28 Nov 2026)
One AI-generated, user-edited plan per budget month. `month_id` unique FK → `budget_months`; `status` draft / confirmed; `input` jsonb (snapshot the plan was generated from); `plan` jsonb (headline, last_month, income, debt[], goals[], budget_changes[], watch_list[], left_after_plan, notes); `generated_at`, `confirmed_at`, `model`. Confirming applies the plan: `month_budgets` overrides, `budget_goals.current_amount` increases, `budget_debts.balance` decreases.

#### `month_oneoffs` (added 28 Nov 2026)
Known irregular costs for a budget month: `month_id` FK, `description`, `amount`, `goal_id` (nullable: set when the cost is paid from that goal's savings rather than from the month's income), `paid`. Entered in the Plan tab; included in the plan and check-in inputs. Not applied to actuals or goal balances automatically.

#### `debt_balance_history` (added 1 Dec 2026)
One dated balance per card per day: `debt_id` FK → `budget_debts`, `as_of` date, `balance`, `source` ('bank' or 'typed'), `recorded_at`; primary key (`debt_id`, `as_of`). Written only by the trigger `budget_debts_balance_history` (function `record_debt_balance`, security definer) on insert or update of `budget_debts.balance`; a second write on the same day replaces the first. Read by the plan to estimate spending on each card between two dates. Row-level security: readable by whoever can read the card.

#### `savings_snapshots` (added 28 Nov 2026)
The real savings account balance, entered once a month: `as_of`, `balance`, `note`. Latest row wins; compared with the sum of active goals' `current_amount` on the Plan tab and in the plan input.

#### `budget_goals`
Savings goals.
| Column | Type | Notes |
|---|---|---|
| id | serial PK | |
| name | text | e.g. "Family Holiday" |
| target_amount | numeric | |
| current_amount | numeric | |
| target_date | date | Optional |
| emoji | text | e.g. "✈️" |
| is_active | bool | |
| sort_order | int | |
| priority | int | 1 Must · 2 Should · 3 Could · 4 Nice to have |
| goal_type | text | `save` (saving up) or `spend` (paying off) |
| pay_by | text | Paying-off goals only: `cash` (bank transfer or cash; also what null means) or `card` (can go on a card). Added 1 Dec 2026 |

**Seeded goals:** Emergency Fund £10k, Family Holiday £5k (Aug 2026), Home Improvement £8k, New Car £15k

---

## Vercel Deployment

**Team ID:** `team_t8LHg59LvFIQ8Tb4pAC3fJSe` · **Project:** `reay-family-budget`

Vercel is connected to the GitHub repo `CloudchaserXI/reay-family-budget`. Every push to `master` deploys to production automatically; there is nothing to run by hand. Environment variables are managed in the Vercel dashboard (the Vercel MCP cannot list them for this project).

---

## Roadmap / What's Next

> Full feature spec in `FEATURES.md` — read that for detail on each item.

### Done ✅
- [x] Excel workbook with VBA archive macro
- [x] Supabase schema + seeded data
- [x] React web app (Dashboard, Budget, History, Goals)
- [x] **Authentication** — Supabase Auth email/password login; UI is gated behind login
- [x] **Month rollover workflow** — "Add month" button copies budgets from previous month automatically
- [x] **Per-month budget overrides** — Inline edit of budget amounts per month (stored in `month_budgets`)
- [x] **Adhoc income** — Add one-off income entries per month (stored in `month_adhoc_income`)

### Phase 1 — Foundation (no external dependencies) ✅
- [x] **Goal Priority Grading** — four-grade system (Must / Should / Could / Nice to have) on goals data model and UI
- [x] **Monthly snapshot storage** — budgets frozen on month rollover; `budget_monthly_summary` and `budget_monthly_item_detail` views created for AI queries
- [x] **PWA configuration** — manifest.json (short_name: Maverick), sw.js (cache-first, Supabase bypassed), badge icon set at 5 sizes, iOS/Android meta tags all wired into index.html
- [x] **Privacy and data retention policies** — UK GDPR in-app policy page, 9 sections, 2-year rolling retention for actuals, footer link

### Phase 2 — AI Savings Suggestion Panel
- [x] **AI Savings Suggestion panel** — Vercel Edge Function proxies Anthropic API (key server-side); `AISavingsPanel` component on Goals page; on-demand generation; structured JSON response with per-goal allocation, headline, and rationale; weighted by priority grade + urgency
- [ ] **Test across scenarios** — tight / average / strong month; validate grade-based prioritisation; requires `ANTHROPIC_API_KEY` env var in Vercel

### Phase 3 — Open Banking
- [ ] **Token storage and 90-day re-consent flow** — scoped and tested
- [ ] **Family access permissions model** — who can see which accounts (especially individual vs. joint)
- [ ] **Open Banking integration** — TrueLayer (recommended for UK); read-only transaction pull
- [ ] **Actual column auto-population** — transactions mapped to categories; user review + confirm before month locked
- [ ] **Tighten RLS** — per-user row-level security policies once Open Banking data is live

### Phase 4 — AI Categorisation and Monthly Review
- [ ] **AI transaction categorisation** — merchant names → budget categories via Anthropic API; high-confidence auto-applied, lower-confidence flagged; corrections stored
- [ ] **AI Monthly Review** — triggered at month-close; structured plain-English review covering month summary, goal progress, spending habits, trends, and next-month focus; dismissible but persistent

### Nice to Have
- [ ] Export month to PDF/Excel
- [ ] Dark mode
- [ ] Multi-currency support (for South Africa travel spend)
- [ ] Shared view link (read-only) for partner
- [ ] "Re-categorise this month" button for manual transaction corrections

---

## How to Work on It

Everything happens in Claude Code inside the Claude desktop app (Code tab), with the Supabase and Vercel MCP connectors attached. There is no build step and no local toolchain to install.

- **Front end:** edit `index.html`, bump `CACHE_NAME` in `sw.js`, commit, push. Vercel deploys in under a minute.
- **Preview before pushing:** Claude's built-in browser pane can open `index.html` directly, or serve the folder with `npx http-server . -p 3000` and open http://localhost:3000. The page talks to the live Supabase database either way.
- **API routes** (`api/*.js`) only run on Vercel. Test them against the live URL with `curl` after a push.
- **Database:** use the Supabase MCP (`execute_sql`, `apply_migration` for DDL, `get_advisors` after schema changes) against project `pajlrdnhldmixcxbfqis`.

There is no dev/prod split: the app always reads and writes the live database.

---

## Excel File Reference

The original `Budget - Cadet Meadow Project.xlsm` contains:
- **Dashboard sheet** — Charts, KPIs, month selector dropdown, quick navigation links
- **Budget sheet** — Monthly budget with conditional formatting
- **History sheet** — Month-by-month archive columns (one column pair per month)
- **Goals sheet** — Savings goals tracker
- **Investments sheet** — Investment portfolio tracker
- **MonthList sheet** (hidden) — Feeds month selector dropdown
- **VBA macro** — `ArchiveCurrentMonth` — copies current month actuals into a new History column

The Excel file lives at:  
`D:\Vaab Coding\Budget Tool\Budget - Cadet Meadow Project.xlsx`

---

## Key Decisions Made

1. **No build step** — CDN-only React means the app is a single HTML file. Easy to edit, deploy anywhere, no Node.js toolchain needed. When the app grows, migrate to Vite + npm.
2. **Supabase over local storage** — Data persists and syncs across devices (phone + desktop).
3. **RLS is open** — Row Level Security is enabled but policies allow public read/write. Once auth is added, tighten policies to `auth.uid() = user_id`.
4. **Budget amounts on items, actuals on months** — Clean separation: budget_items hold the "plan", month_actuals hold reality. Variance = budget − actual.
