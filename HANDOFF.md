# Reay Family Budget — Status and Handoff

> The live status document for this repo. Read it at the start of every Claude Code session, and update the relevant section (and the date) when you change the state.
> Written 28 November 2026 after a full review and the first build session. Everything under "Verified state" was checked on that date, not assumed.
> Where the work happens: **Claude Code in the Claude desktop app (Code tab)**, on Windows with PowerShell, with the Supabase and Vercel MCP connectors attached. Nothing needs VS Code or any other editor. A session may switch model (review on Fable, implementation expected on Opus); the repo does not care.

---

## 0. Where we are, where we need to get to

**Where we are.** A working, deployed budget app that is about to get its first real data. Login, dashboard, budget entry, history, goals and the AI savings suggestion all work on the live site. On 28 Nov 2026 a **Lloyds statement (CSV) import** was built into the Banking tab: parse the export, skip known lines, match each transaction to a budget line with Claude, apply clear matches to actuals, queue the rest for Confirm/Skip. **November 2026 (23 Oct to 24 Nov) is the baseline month and December 2026 (from the 25 Nov payday) the first month lived in the app.** Everything is pushed and live; the import has not yet run against a real Lloyds export.

The stored budget plan has drifted from the April seed and, as stored, runs about £4,977 a month in deficit, so the lines need a tidy-up before the numbers mean anything.

**Open banking, honestly.** It failed twice on access (TrueLayer sandbox-only; GoCardless closed to new signups) and the third provider, Enable Banking, is coded but never activated. Decision on 28 Nov 2026: **park it**, prove the matching flow with CSV imports first, then try Enable Banking in a single time-boxed afternoon if daily automatic updates are still wanted. The downstream pipeline (mappings, categoriser, actuals) is shared, so switching source later is cheap.

**Timeline agreed 28 Nov 2026.** December 2026 is a deliberate stress test: salaries arrive early, Christmas spending is high, nothing is typical. Expect to tweak the matching, the plan brief and the budget lines through December in conversation with Jarryd; routine, full use starts with the January 2027 month, which begins on the 25 Dec 2026 payday (a Friday).

**Where we need to get to**, in order:
1. First real import: export a Lloyds CSV for the dates the Banking tab shows (23 Oct 2026 to today), import, review the matches, fix whatever the real data shows. Then make it a weekly habit and a monthly sit-down (section 7, Monthly workflow).
2. A budget that matches reality: lines agreed with Jarryd, test months removed, actuals flowing.
3. Budget lines editable in the app, so debit-order changes from the Home project land without SQL.
4. Descriptor → line rules so repeat payees never need review.
5. The AI monthly review at month close, once a few months of actuals exist.

---

## 0b. What each tab is for (settled 28 Nov 2026)

One job per tab; anything that duplicates another tab gets removed.

| Tab | Job | Inputs it owns | Status |
|---|---|---|---|
| **Banking** | The inbox: import statements, decide what each line is. | Confirm / Skip / new line; the decisions become rules. | Working. The duplicate "Monthly Budget Summary" table was removed on 28 Nov. |
| **Budget** | A clean read of the plan, line by line, against what the bank shows, with the bank lines behind each figure. Maintenance sits behind **Edit plan**: rename, change a budget for this month or for good, add / retire / reorder lines, cash amounts, ad-hoc income, add a month. | Rare: standing amounts when a price changes, line housekeeping. Everything else flows from Banking and Plan. | Read view + edit mode since 28 Nov. An ember dot marks a line whose figure this month differs from its standing amount. |
| **Plan** | The monthly decision and the mid-month check-in. | Debts, one-offs, the AI plan (edit, confirm). | Built 28 Nov, not yet run on real data. |
| **Goals** (section at the bottom of Plan since 28 Nov) | The destinations: targets, grades, balances, withdrawals. | Goals; balances move when a plan is confirmed or a withdrawal is recorded. | Folded into the Plan tab so the monthly decision and its destinations are one page. Old AI savings panel removed. |
| **History** | Closed months side by side. | None. | Works off actuals; will become useful from the second closed month. |
| **Dashboard** | "Today" strip on top (day N of M, income so far, spent so far, left to spend with a per-day figure, month progress, chips for bank lines to review / plan status / one-offs due, each a link to the right tab), then the plan charts Jarryd likes. | None. | Strip added 28 Nov. |

**Money model (settled 28 Nov, late):** three kinds of outgoing line, told apart by category name (`categoryKind()` in the page, `kindOf()` in `api/_plan.js`):
- **Fixed** = direct debits. The figure is *expected*, not a budget. Status per line: paid (within 5%), changed (shows the difference), not yet, missing (after day 12 or once the month has ended). The Budget page lists missing/changed lines at the top with one-click "set expected to £x" and "cancelled · retire"; the plan input carries them as `fixed_lines_to_check`.
- **Variable** = day-to-day. A figure is an optional *target*; 0 means none, shown as "—" with no red. The real limit is **available for day-to-day = income − fixed expected − max(planned, sent) for Savings & debt + money brought back from savings − one-offs from income**. Budget summary and Dashboard strip both use `computeMonth()`.
- **Savings & debt** (category renamed from Savings; Credit Card Payments moved in) = planned transfers the Plan decides. The Goals Funding line is **net**: debits (sent to savings) add, credits (brought back) subtract, so "sent £2,000, took £500 back" is £1,500 saved and the £500 spent does not read as overspend. Transfers between the family's own accounts (C REAY, CHARLIE REAY, JG REAY) map there in both directions by rule; they are never income and never skipped.
- **Actuals are signed**: on a spending line a credit (refund) reduces the figure; on Income lines credits add. `recomputeActual()` applies this; the database was rebuilt.
- **Goal spend**: a bank line can be tagged "from goal X" in the Banking review (debits only); confirming reduces that goal's saved figure once, undo gives it back (`ob_transaction_mappings.goal_id`, `goal_applied`). A one-off linked to a goal does the same when ticked paid (`month_oneoffs.goal_applied`). Something bought for a goal on a credit card: enter it as a one-off linked to the goal and tick it paid; the card payment itself stays a lump on Credit Card Payments.
- **Two kinds of goal** (`budget_goals.goal_type`, 28 Nov late): **saving up** (money stays in the one savings account; progress = saved; a plan allocation is added to the goal and travels inside Goals Funding) and **paying off** (instalments before a date; progress = paid; a plan allocation becomes an unpaid one-off linked to the goal, ticked paid when the money goes). A bank line or one-off tagged to a paying-off goal *advances* it; tagged to a saving-up goal it *reduces* it. Home Improvement and Family Holiday are paying off; Emergency Fund and Golf Sim are saving up. Savings reconciliation and the withdrawal recorder count saving-up goals only. The Pets category row was deleted.
- **Savings & debt lines are plan outputs (28 Nov, late):** their month figure is the override written when the plan is confirmed (`plan.js`: Credit Card Payments = sum of debt payments, Goals Funding = sum of saving-up allocations) and **nothing before that**; `computeMonth()` and the plan input treat them as 0 when unplanned, the UI says "set by this month's plan". Month creation (page and import) no longer carries their standing amounts forward. Mav Investment is a standing order and belongs in Fixed if it goes out every month regardless.
- **Essentials** now use what each Fixed line actually paid in the last full month (a line that did not go out counts 0); before any full month, the expected amount. Credit Card Payments is not essential by default.
- **Essentials tick list (28 Nov, later):** "essential" means "we would keep paying this if one of us lost a job". It applies to every non-income line, Fixed included (Fixed lines default on; new Fixed lines are created essential). The Emergency Fund's Edit form holds the tick list, grouped Fixed / Day-to-day / Savings & debt, each line at what it actually cost, with the 3 / 6 / 12 month totals under it; the Budget page's Edit plan tick is the same flag.  returns every line with its figure and sums the ticked ones;  applies the same rule. Cache v40.
- **One Fixed payment per payday month (28 Nov, later):** when payday moves to the Friday before a weekend, a direct debit dated near payday lands twice in one payday month and not at all in the next (EMAC on 26 Oct and 24 Nov were both inside 23 Oct to 24 Nov). `settleFixedPeriods()` in `api/_enablebanking.js` runs after every confirmed Fixed mapping (import rules, review confirms): when a month holds two payments on a Fixed line and the later one is in the last 7 days of the month, it moves to the next month (created if needed) and cascades. The EMAC pair was split by hand the same way (Nov 38.88, Dec 38.88) and the line's expected set to 38.88. A genuine mid-month double charge stays put.
- **Debts carry a promo and statement dates (28 Nov, later):** `budget_debts` gained `promo_balance`, `promo_apr`, `promo_end`, `statement_day`, `pay_by_day`. The Plan tab's debt form has the fields; the table shows the detail under the name. The plan input gives each debt `full_rate_balance`, a `promo` block (balance, rate, end, months left, monthly amount that clears it in time) and the days; the brief orders attack as minimums, then promo clear-in-time as a commitment, then highest-APR full-rate balance, never spend on a promo card, flag promos ending within 3 months. Confirming a plan takes payments off the full-rate part first. Open banking cannot supply rates or promo terms (account information carries balances and transactions only), so these stay typed. Both Halifax cards sit under the household's single Lloyds login, so one Lloyds consent should cover the current account and both cards.
- **Budget review 28 Nov (late):** Home Insurance folds into the car policy: Car Insurance renamed "Home and car insurance", Home Insurance retired, its descriptor rule repointed so a final payment still lands. Energy (to 55) and Sky Mobile (ending) are left for the Fixed checks to flag. Vauxhall: expected corrected to 388.99 (one Stellantis payment a month; the 651 was wrong). Cache v41.
- **Pre-plan review 28 Nov (night):** (1) A Fixed line is "missing" only once its usual date (the calendar day of its last bank payment, placed inside the budget month) plus 4 days has passed; with no history, after day 12. Same rule in the Budget page (`fixedDueDate()`, labels "due 2 Dec") and the plan input (`fixed_due_later` lists debits not yet due; before this, every unpaid debit read as missing early in the month). (2) Mav Investment (Wealthify £100 standing order) moved to Fixed, not essential. (3) Buy Now Pay Later stays Variable on purpose: the PayPal / Argos amounts change monthly. (4) The brief knows Jarryd is on commission (strong months are one-off money) and Charlie's bonus comes with the April payslip. (5) Jarryd's own edits: Home Improvement becomes £3,000 due end of January with the November £1,360 recorded; a South Africa trip paying-off goal for the same date; the Amazon Barclaycard moves to paying from Lloyds (any part paid from the other account is taken off its balance by hand). Card balances are not synced by the bank pull: confirming a plan subtracts payments but new card spending is not added, so balances are re-typed from statements at each sit-down until a balance sync is built. Cache v42.
- **Plan tab crash fixed 29 Nov:** the debt detail line called `fmtDate`, which only exists inside Banking, so the first debt saved with a promo end date threw and blanked the whole app. Plan now uses a top-level `longDate()`. Tabs are wrapped in `TabBoundary`, so a render error shows a message on that tab instead of a blank page. Variable lines over target read "£139 over", not "£-139 left" (line, category and Dashboard card). Promo months left are counted in calendar months (29 Nov to 29 Mar = 4 payments), page and planner. The demo debt carries a promo so the path renders in demo mode. Cache v43.
- **Plan generate crash fixed 29 Nov:** the due-date change had put `fixed_due_later` above the `kindOf` declaration in `gatherPlanInput`, so Generate failed with "Cannot access kindOf before initialization" (syntax checks pass on that; only running it shows it). Also: the savings reconciliation in the plan input counted paying-off goals' paid money as a claim on the savings balance (it has already left the account); it now counts saving-up goals only, as the page does. `tools/plan-input-harness.mjs` runs `gatherPlanInput` against a JSON snapshot of the tables through a mock Supabase client: run it before pushing any `_plan.js` change (snapshot: one `json_build_object` select per table via the Supabase MCP, saved to a file).
- **Card minimums, road ahead, Dashboard 29 Nov:** a debt with no minimum typed gets an estimate from its issuer's rule (`estimateMinimum()` in `_plan.js`, `estMinimum()` in the page; researched 29 Nov: Halifax/Lloyds 2.5% of the balance, at least £5; American Express interest + 2%, at least £25; Barclaycard interest + 1%, at least £5; others interest + 1%, at least £5). The plan input marks it `min_payment_basis` and adds `monthly_interest_now`; the Plan tab shows "~£48 estimate". The brief carries the recovery framing (cards and the January commitments first, savings held back, accelerating from about February and with Charlie's bonus) and asks for recommendations above the minimums; the plan schema gained `road_ahead` (one line per month for the next 4 to 6), shown as "Road ahead" in the Plan tab. Dashboard charts now follow the month in progress through `computeMonth()`: the pie is where the month's income goes (Fixed, Savings & debt, One-offs, Day-to-day available), the bar is plan vs so far per kind, the top 10 is the month's biggest lines by figure or actual; Savings & debt is 0 until the plan sets it (it used to show the standing £5,500). Cache v45.
- **First real Generate, 29 Nov:** at effort high with max_tokens 16,000 the plan ran ~165 s and hit the cap (thinking counts towards it), so it failed with "Plan was cut off". Now effort medium, max_tokens 32,000, to stay inside Vercel's 300 s limit. If medium proves too shallow, the next step is streaming the response rather than raising effort.
- **Plan settings, 29 Nov (later):** Jarryd chose quality over cost while it is a household tool (he has API credit; a few dollars a month is fine). The plan now runs at effort **high** in **fast mode** (`speed: "fast"`, $8 / $40 per MTok, about 2.5x faster output) with `max_tokens` 64,000, so it finishes in about two minutes; if fast mode is refused (its own rate limit) `askClaude()` retries once at standard speed, effort medium, 32,000. The check-in runs at standard speed, medium, 16,000. Every call logs a `Claude usage {...}` line to the Vercel function log (effort, speed, seconds, tokens, dollar cost), and the plan row keeps it in `input._run`. Estimate: about $1 per Generate, $3 to $6 a month. **If Jarryd ever moves towards selling it, review cost first:** prompt caching of the brief, trimming the input (null-heavy line lists), effort per route, fast mode only where waiting matters.
- **First real plan, 29 Nov:** generated in 87 s at high effort, fast mode, 15,021 input and 23,804 output tokens, $1.07. Budget changes UI: "drop" (which deleted the suggestion) is now "keep as it is" / "use the change" (reversible, sets `skip`); each row shows current, arrow, proposed and a tag: Fixed lines "from now on", others "this month only". Confirming a change to a Fixed line now also sets the line's standing expected amount (`budget_items.budget_amount`), so a price rise is not flagged again next month. Demo mode carries a sample draft plan. Cache v46.
- **Household notes, 29 Nov:** the household's own rules for the planner now live in `plan_household_notes` (one row, RLS `reay_family_only`), edited in the Plan tab under "What Claude should know" and passed to the planner as `household_notes`, which override the general brief. Seeded from Jarryd: the recovery framing; commission pay and Charlie's April bonus; cards before promo ends, but committed payments (SA trip, Home Improvement) are always paid, savings are not raided, and a short month (including a weak commission month) goes on the cards, planned openly; BNPL stays Variable, not debts; Sky Mobile ended; Energy dropping to about £55. The brief's household-specific bullets moved into the notes (a step towards section 9, point 1); the brief now says recommendations must be things the household can do this month, a shortfall is part of the plan rather than an error, and questions only when they change the plan (at most two). Sky Mobile retired. Cache v47.
- **Card strategy and interest, 29 Nov:** the brief now recommends the payday sweep (pay the highest-APR full-rate balances on payday once direct debits, commitments and a buffer are covered, then spend on the lowest-rate card with no promo; never spend on a promo card) and explains why; the plan schema gained `card_strategy`, shown in plain English at the top of Debt payments. The page computes interest itself (`cardInterest()`, `interestSummary()` in Plan): per card "interest £x → £y a month" and a total "£x a month now, £y after these payments, £z less, about £12z over a year", live as payments are edited. Watch list items must lead to something doable in the app; no look-it-up questions; Variable lines that move month to month (part-fixed: Health & Gym incl. Pilates, BNPL, Cleaner) are not flagged for changing. Household notes updated to match. Cache v48.
- **Card payments already made, 29 Nov:** `budget_debts.bank_match` (how a payment to the card appears on the Lloyds statement; set: Premier HALIFAX CREDIT CAR, Clarity HALIFAX CLARITY, Amex AMERICAN EXP, Barclaycard BARCLAYCARD, a guess until a payment shows up) attributes Credit Card Payments lines to cards; new table `debt_payments` holds payments made from other accounts (Plan tab, "+ paid from another account" under each card). The Debts table shows each card's payments this month and the date its balance was typed; the plan input gives `paid_this_month` and `balance_as_of`, the planner's `pay` is the card's total for the month and the Plan tab shows "paid so far · still to pay". **Confirming a plan no longer changes card balances** (it double-counted payments already in a typed balance); balances come only from the card apps. Credit Card Payments budget = card totals less other-account payments. Cache v49.
- **Plan from today, 29 Nov:** the plan month now carries `position_today` (bank data up to, days since payday, income received and still expected, gone out so far by kind, cash left from this month's money, direct debits still to go with dates, unpaid one-offs). The brief tells the planner to plan the rest of the month from there, count what is done as done, never recommend money already spent, and say what date its figures run to. On 29 Nov: £4,222 in, £2,588 out, £1,635 cash left, £5,050 still expected, £3,748 of direct debits and £550 of one-offs still to go. The harness prints `position_today`.
- **Open banking made ready, 29 Nov (Jarryd signing up at Enable Banking):** `ob-pull` on demand now requires the signed-in user's token (the old `{userId}` call is gone); cron unchanged. Consent starts with the token and a random `auth_state`; the callback finds the connection by it and stores the account details (`ob_connections.accounts`: uid, name, product, cash_account_type, no account numbers). Pull: transactions from non-card accounts only; balances for every account (cards prefer XPCD, ITBD, CLBD; current accounts ITAV first); a card balance is written to the debt whose `ob_account_uid` matches (Debt edit: "Balance from the bank feed"). First pull starts 3 days before the newest held line; `dropAlreadyHeld()` drops a line the other source already has (same pence, date same-day then within 2 days, each held line used once), used by both the pull and the CSV import (replaces the description-based key, which would not match across sources). Banking shows connected bank, last pull, consent days, accounts with balances, **Pull now**. The plan input carries `current_account_balance` from the feed. Unit test of the matcher passed; nothing exercised against Enable Banking yet. Cache v50.
- **Balance, not debt at all costs, 29 Nov:** paying-off goals carry `budget_months_that_can_fund_it` and `even_split_per_month` (`budgetMonthsUntil()` in _plan.js: a budget month starts on the payday before it, so a bill due 30 Jan 2027 can be funded by December, January and February; the first plan had crammed £1,720 a month into two months, the split is now about £1,147). Plan schema gained `spending_money` (+ basis), `expected_on_cards` (+ note); `left_after_plan` is now cash with no job, never negative. The brief: keep real spending money in cash (household guide, else recent months), accept some interest, show the card gap shrinking in road_ahead. Notes gained the £1,200 guide and "not debt at all costs". The Plan tab ends with three figures: keep for spending, expect on the cards, left with no job. Confirm wording no longer says it changes card balances. Cache v51.
- **Pay runs and bank holidays, 29 Nov:** each salary's pay day is learned from its confirmed credits (≥ £500): Jarryd = last working day of the month, Charlie = the 25th (`learnPayRule()` in _plan.js). Paying-off goals list, per funding month, the pay runs that land before the due date (`fundingMonths()`), and the plan input carries `pay_runs`. **Paydays now skip England & Wales bank holidays** as well as weekends (`ukBankHolidays()`, `workingDayOnOrBefore()` in _enablebanking.js, mirrored in the page's `closestWorkingDay25()`): 25 Dec 2026 is Christmas Day, so the January 2027 budget month starts Thursday 24 Dec (it had been going to start on the 25th); last working day of May 2027 is the 28th. The privacy page now matches reality (statement imports, Claude API, Enable Banking, no 2-year purge promise) and opens without login at `/?page=privacy` (given to Enable Banking as the privacy URL). Cache v52. A short Terms of Use page (private household tool, read-only bank access, not financial advice) is public at `/?page=terms`, linked in the footer; Enable Banking requires a terms URL for a production app. Cache v53.
- **Enable Banking may not cover the UK (29 Nov, late):** Jarryd registered the Production app; its "link own accounts" country list stops at Sweden with no United Kingdom, and Enable Banking's own site says "30 European countries", PSD2, Finnish licence. The setup doc's "2,500+ UK & EU banks including Lloyds" was never verified. Awaiting Jarryd's check of ASPSP status or an answer from support.api@enablebanking.com. Do not ask him to add the Vercel settings until UK / Lloyds is confirmed. The CSV import stays the live route; the feed code built today is mostly provider-neutral.
- **Provider research, 29 Nov (night), from providers' own pages:** Enable Banking refuted (its UK list is 6 banks: ABN AMRO, Barclays, Coutts, HSBC UK, NatWest, RBS; no Lloyds, Amex UK or Barclaycard). GoCardless Bank Account Data closed to new accounts (since July 2025 per Actual Budget docs). TrueLayer refuses personal projects in writing. Plaid UK, Yapily, Tink, Token.io, Finexer, Moneyhub API are business-only; Salt Edge is a 90-day test then a legal-entity contract. Halifax online banking closed 3 Nov 2026; Halifax consents now go through Lloyds. **No free personal UK route exists.** Best paid option: **Lunch Flow** Personal API (resells GoCardless; lists Lloyds Personal, American Express GB, Barclaycard UK; about £4.99/month for 4 connections or £29.99/year for 2 then £10 each; REST with an x-api-key: GET /accounts, /accounts/:id/transactions, /accounts/:id/balance; 90-day reconnect; 7-day trial). Fallback: Fintable Personal (€10/month, Google Sheets/Airtable + API). Risk for both: GoCardless is winding the product down. Not verified: Halifax cards appearing under a Lloyds consent; Lunch Flow connection counting. Decision with Jarryd.
- **Paying-off goal payments come out of income, 29 Nov (late):** the first confirmed plan created one-offs for Home Improvement (£546.67) and the SA trip (£600) linked to their goals, and `computeMonth()` treated every goal-linked one-off as paid from savings, so the Dashboard overstated day-to-day by £1,147 (left to spend £1,855 instead of £708). Now a one-off is from income unless it spends a saving-up goal (page `computeMonth`, Plan one-off summary, and `oneoffFromIncome()` in the plan input and brief). With it, left to spend equals the plan's spending money (£708), and the Dashboard strip adds the plan's card figure ("£492 of spending this month is planned on the cards"). Card payments are not one-offs: they have their own line (Credit Card Payments, set by the plan), so listing them as one-offs would double-count. December plan confirmed 29 Nov (as a test; Jarryd may ask to undo it). Cache v54.
- **Money in from Charlie is always reviewed, 29 Nov:** `ob_descriptor_rules.review_credits` (set on C REAY and CHARLIE REAY): a credit matching the rule is saved unconfirmed with the rule's line as a suggestion (source `rule-review`, Banking shows "Always checked: … savings coming back or income"); money out to her still files by the rule; confirming such a credit does not rewrite the rule. Her salary (SALARIES) is a different payee and is unaffected. The two Vinted credits of 25 Nov (£19) were moved by hand from Goals Funding to Other Income. Tested with a mock. Cache v55.
- **Budget that learns, 29 Nov:** the plan input carries `line_history` (every Fixed and Variable line with money through it over up to six closed months: figure vs actual per month, average). The brief tells the planner to challenge every target each month (wrong two of the last three months, or average off by more than 10% and £20 → a "from_now_on" change; targets for steady untargeted lines; drop unused ones; one-off months left out; provisional with little history). `budget_changes[].scope` is "from_now_on" or "this_month"; confirming a from_now_on change also sets the standing `budget_amount`. The Plan tab tag (from now on / this month only) is clickable to switch. Banking's Confirmed list now shows one budget month at a time (it summed every month: Travel read £1,003 = Nov £646 + Dec £342 + Oct fares in Nov). Cache v56.
- **Dashboard cards** are the money model (income expected, fixed expected, savings & debt, available day-to-day); the Goals header shows three facts: in the savings account, emergency cover in months, still to pay.
- **Emergency cover and phases (28 Nov, late):** a month of essentials = every Fixed expected amount + lines flagged `is_essential` (tick in Edit plan; defaults Food, Petrol, Travel, Leia Food, Lunches at work, Credit Card Payments), each at its target or, with none, its average recorded actual. `essentialsPerMonth()` in the page, the same arithmetic in `api/_plan.js`. The Emergency Fund target is derived in tiers (3 months, then 6, then 12) wherever it is shown (goal card, plan input); the stored target_amount is informational only and the goal form hides the field. The plan input carries `emergency_cover` with a computed **phase**: stabilise (high-rate debt and under 3 months: split between card and cushion), cushion (under 3 months), build (3 to 6, Should goals alongside), balanced (6+). Paying-off goals take no grade: they are scheduled commitments ahead of every saving-up goal.
- **Emergency Fund = the un-earmarked savings pot.** Entering a savings balance sets the Emergency Fund goal's saved figure to balance − other goals' saved.
- **Category restructure 28 Nov:** Pets dissolved (Vet Success, Pet Insurance → Fixed; Leia Food, Leia Groom, Doggy Day Care, Leia Misc → Variable); Cleaning Products, Buy Now Pay Later, Car Parking → Variable; Credit Card Payments → Savings & debt. Duplicates merged: Transfer to Savings → Goals Funding, Investments → Mav Investment, Service Plan → Car Service Plan (expected set to £77.76, two EMAC debits a month). Empty categories are hidden unless in Edit plan. Lines can be moved between categories in Edit plan.

**Actuals model (changed 28 Nov):** `month_actuals.actual_amount` = sum of confirmed, non-ignored bank lines for the month and line + `manual_amount`. It is recomputed from the mappings on every decision (`recomputeActual()`), never incremented, so undo, re-import and manual edits cannot drift. The Budget tab edits only `manual_amount`. All 28 existing actuals were rebuilt from the mappings on 28 Nov.

**Months are created automatically:** a statement import creates budget months forward as far as its newest line (`ensureMonthsThrough()`, same payday rule and budget carry-forward as "+ Add month"), so a January export no longer needs a button press first.

**Open design decisions (Jarryd):**
1. **Card spending.** The current account only shows the payments to the three cards (~£3,970 in the November month, about 40% of outgoings), not what was bought. Either accept "Credit Card Payments" as one lump, or import the card statements too: then card purchases get itemised into Food / Travel / etc., and the payment lines on both sides become transfers to skip (the "Credit Card Payments" line retires). The parser already copes with a date / description / amount layout; card exports need a sign flip and an account label, about an hour of work plus a change to the Credit Card Payments rule.
2. ~~Savings reconciliation~~ **Done 28 Nov 2026:** `savings_snapshots` (one row per entry, latest wins). The Plan tab shows the balance, what the goals claim between them, and the difference (buffer / spare, or goals over-claiming). The plan input carries the same three numbers and the brief tells Claude how to treat them.
3. ~~Dashboard rework~~ done as a strip on top of the existing charts (Jarryd likes the charts).
4. **Card spending via open banking only.** Decided 28 Nov: itemising cards by hand from card CSVs is not worth it; it only happens if the Enable Banking pull proves itself and brings the card accounts along. Until then "Credit Card Payments" stays one lump.

**Nav is five tabs (28 Nov):** Dashboard · Budget · Banking · Plan · History. Labels stay plain English on purpose (Charlie should not have to decode a metaphor); the Top Gun identity lives in the visuals.

**Visual identity (28 Nov):** naval-aviation instrument panel. Barlow / Barlow Condensed from Google Fonts (cached by the service worker), tabular numerals, deep navy with an ember-orange accent (`ember` scale in the Tailwind config), faint radar grid on the body, ember hairline under the nav, active tab underlined in ember. **Dark mode** uses Tailwind's class strategy: a tiny inline script sets `html.dark` before paint from `localStorage.theme` or the device setting, the ☾/☀ button in the nav toggles it, and a block in the `<style>` remaps every colour utility the app uses (`.dark .bg-white`, `.dark .text-slate-600`, …). When you add a new colour class, check it in dark mode; if it reads wrong, add a line to that block. New icon set (`icon.svg` → `icons/*.png` via `npx sharp-cli`): jet climbing through an ember bezel on navy.

## 0c. What is left, in order (28 Nov 2026, late evening)

**Jarryd, not Claude:**
1. ~~Finish the Banking review~~ done 28 Nov (277 confirmed). **Re-export the Lloyds CSV to 30 Nov**: the first export stopped at 27 Nov, so the 30 Nov salary transfer (£5,050) and anything else scheduled for Monday are not in yet. Import, confirm the salary as Jarryd.
2. Plan tab: enter the debts (both Halifax cards with any balance-transfer balance, rate and end date, the Amex, the Amazon Barclaycard; balances from the latest statements), fix the Home Improvement goal and add the South Africa trip. One-offs (Car Service, Sorby Bday, Christmas Shopping) and the savings balance (£2,000) are in. Press Generate after importing the statement that includes Monday 30 Nov; regenerate freely; Confirm locks it.
3. **Bank feed: trial Lunch Flow (decided 29 Nov, night; start 30 Nov).** Enable Banking is ruled out (no Lloyds). Jarryd signs up for the 7-day trial, connects Lloyds (Halifax cards should come with it), Amex and Barclaycard in Lunch Flow, creates a Personal API key and adds it to Vercel himself (`LUNCHFLOW_API_KEY`). Claude then puts the feed behind a small provider interface (Lunch Flow first, CSV always kept as the fallback), checks the Halifax cards appear, and keeps the duplicate matching, card balances and Pull now. Worth about £5 a month to him if it works; if not, CSV twice a month (midweek) stays the routine.
4. Tidy the budget lines in Edit plan on the Budget tab (reorder, retire what is dead, fix Doggy Day Care, decide Charlie Hair's category).

**Claude, once the above has run on real data:**
5. Read the first real plan and the Vercel function log; tune the brief and the matcher on what the real data shows.
6. If the Enable Banking pull brings the card accounts: switch Credit Card Payments to a transfer rule and let card purchases itemise.
7. December is the stress test; routine from the January 2027 month (starts 25 Dec).

## 1. Read this first (one minute)

- **What it is:** a family budget app. One `index.html` (React 18 via ESM CDN, no build step) + a handful of Vercel serverless functions in `api/` + a Supabase Postgres database. Live at **https://reay-family-budget.vercel.app**. Installable as a phone app ("Maverick").
- **Banks (28 Nov 2026):** current account at **Lloyds** (the statement exports come from there); two **Halifax credit cards** (Clarity and a standard card), tracked as debts in the Plan tab. Account numbers are deliberately not recorded anywhere in this repo.
- **Who uses it:** Jarryd (reay11@gmail.com) and Charlie (charliesbrown213@gmail.com). Row-level security allows only those two emails.
- **How it deploys:** push to `master` on GitHub (`CloudchaserXI/reay-family-budget`) and Vercel auto-deploys. There is no CI, no tests, no build.
- **Where the day-to-day data comes from:** Jarryd runs a Claude Desktop project called **Home** that reads `DESKTOP_CONTEXT.md` live from this folder. Debit orders and utility changes get worked out there and brought here to load into the database. Keep that file current (see `CLAUDE.md`).
- **Background docs:** `CONTEXT.md` (stack, schema, how to work on it), `FEATURES.md` (original feature spec), `OPEN_BANKING_SETUP.md` (what Jarryd would do at Enable Banking + Vercel, if that route is ever picked up).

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
| PWA: manifest, icons, service worker | Working. Service worker is cache-first for the app shell, so **every change to `index.html` needs a `CACHE_NAME` bump in `sw.js`** (now `reay-budget-v42`). |
| Database | 5 categories, 45 active budget lines, 4 goals, 2 months (**November 2026** `start_date 2026-10-23` = baseline; **December 2026** `start_date 2026-11-25` = first live month; the three empty test months and their 120 overrides were deleted on 28 Nov), **0 actuals entered**. Bank tables exist and are empty; `ob_transaction_mappings` gained `month_id` and a unique key on `transaction_id` by migration. |

### Built, awaiting first real run
| Area | Status |
|---|---|
| Statement import (`/api/ob-import`, Banking tab) | Parser unit-tested on a Lloyds-format sample (quoted fields, debit/credit columns, duplicate lines, bad rows, single-amount variant). Deployed 28 Nov 2026: live page serves the import card, the route answers 401 without a token. **Not yet exercised with a real export.** |
| Categoriser (`api/_categorise.js`) | Shared by import and the parked API pull. `claude-opus-5-5`, low effort, server-side fallbacks, auto-confirm at ≥ 0.9. Falls back to null mappings (source `pending`) when Claude is unavailable so rows still appear for manual review. Untested live. |
| Review flow (`/api/ob-confirm`) | Rewritten; the page now sends `mappingId` (it used to send `mapping_id`, which the route never read, so Confirm/Skip had never worked). Per-row budget-line picker added; "undo" on confirmed rows. Untested live. |

### First real import (28 Nov 2026, evening)
Jarryd imported the Lloyds export for 23 Oct to 27 Nov: **286 transactions**, all parsed, filed into November 2026 (248) and December 2026 (38). The matcher ran to completion server-side even though the tab was left (about 3 minutes). Result: 27 confirmed automatically (direct debits with obvious payees, card payments), ~130 given a suggestion for review, ~127 with no suggestion. Actuals for 19 lines were filled (£7,695). Findings from the real data:
- **"Credit Card Payments" is real, not double counting.** The current account statement only shows payments to the three cards (two Halifax, one Amex); the cards' own spending is not on it. So the itemised lines (Food, Petrol…) are debit-card and direct spend only, and the £3,500 line is the household's main variable spend. Section 6's note is superseded.
- Income needs a human the first time: "SALARIES" on the 25th is Charlie; "REAY J" at month end is Jarryd (an £11,950 credit on 30 Oct is probably his pay plus something else: Jarryd to confirm). Many small credits labelled C REAY / CHARLIE REAY are transfers between their own accounts, not income.
- Internal transfers (type TFR / FPO to REAY names) made up most of the "no suggestion" rows; they need Skip, once.
- Finance DDs with non-obvious names (ALPHERA = VW finance, STELLANTIS = Vauxhall) were missed or low confidence: exactly what the rules table fixes.

### Built 28 Nov 2026 (third build): learned rules and resumable matching
| Area | Status |
|---|---|
| **Descriptor rules** (`ob_descriptor_rules`, `normaliseDescription()` in `api/_categorise.js`) | Every Confirm writes a rule (normalised description → line), every Skip writes an ignore rule, an undo deletes the rule; Claude's own ≥ 0.9 matches also become rules (source `ai`) and the 27 existing ones were backfilled. Rules are applied before Claude is asked (confidence 1, confirmed or ignored straight away) and the known payees are shown to Claude as examples for similar descriptions. Normalisation drops any token containing a digit, so "AMAZON* BB6R95HY4" and "C REAY 14NOV26" collapse to stable keys. |
| **Resumable matching** | `ob-import` categorises at most 6 batches (120 rows) per request and returns `remaining`; the page keeps calling `{ continueMatching: true }` until 0, shows "stay on this tab", and offers "Finish matching (N not yet matched)" if the user did leave. |
| Income guard | Claude never auto-confirms an Income line and income never becomes an AI rule: on the first import it had confirmed REAY-to-REAY transfers as Charlie's salary and rewritten the income budgets. Those 18 confirmations were reverted, the income actuals and overrides cleared; Jarryd confirms income rows by hand (his own confirmations do create rules). |
| Categoriser brief | Now knows: Charlie's salary is the SALARIES credit near the 25th, Jarryd's arrives at month end, REAY-to-REAY transfers are neither spending nor income, card payments go to Credit Card Payments. |

### Review pass 28 Nov 2026 (late)
- **Budget tab reworked into the live budget-vs-actual view.** It previously showed only the plan (the actual column was computed but never rendered, and "delete" hard-deleted a line with all its history). Now: Budget / Actual / Left per line and per category; summary bar with plan income, income so far, plan outgoings, spent so far, left to spend, plan surplus. The actual cell shows a count chip when it comes from bank lines; clicking opens the list of confirmed transactions with an undo (sends the line back to Banking review via `ob-confirm`) and a "set figure manually" link; lines with no bank data can be typed directly (cash). Budget edits offer "month" (override) or "standing" (master amount + this month). Lines are **retired** (`is_active=false`), never deleted. `App` now passes active lines as `items` and everything as `allItems`; Banking resolves names through `allItems` so retired lines still label old matches. Month rollover copies standing amounts for Income lines rather than last month's synced actual.
- **Goals form focus jump fixed.** `GoalForm` was a component declared inside `Goals`, so every keystroke created a new component type, remounted the inputs and `autoFocus` pulled the cursor back to the name box. It is now a plain render helper. Rule for this codebase: never declare a component inside another component; use a helper function that returns elements (as `section()`, `numInput()`, `lineSelect()` do).
- **Review clicks.** The page now updates the row instantly and reloads in the background 2.5 s after the clicking pauses; suggestion groups have Confirm all. Server side, `ob-confirm` fetches the token and the mapping (with its transaction, via the FK embed) in parallel, does the income check in one query, and only syncs income budgets for Income lines. `vercel.json` pins functions to **lhr1** (London), next to the Supabase region, which cuts each database round trip from ~90 ms to ~10 ms for every route.
- Checked and clean: Budget page inline editors, Dashboard, Plan and Banking helpers (all plain functions). The Privacy page declares small components inline but has no inputs, so it is harmless.

### Built 28 Nov 2026 (second build), awaiting first real run
| Area | Status |
|---|---|
| **Plan tab** (`/api/plan` with action generate / confirm / checkin, `api/_plan.js`) | Debts table (balance, APR, minimum) editable in the tab. "Generate plan" sends Claude (`claude-opus-5-5`, effort high, structured JSON via `output_config.format`) the closed month's lines vs budget, the current month's income and lines, goals with priority grades, debts and the previous confirmed plan; it returns headline, last-month review with highlights, income to plan on, per-debt payments, per-goal allocations, budget changes for the month, watch list, left-after-plan. Every figure is editable; **Confirm** writes the budget overrides for the month, adds allocations to the goals, takes payments off debt balances, and locks the plan (one per month, `month_plans`). **One-offs** per month (`month_oneoffs`: description, amount, optional goal it is paid from, paid tick) feed the plan. **"How are we doing?"** (`/api/plan`, action checkin) gives a mid-month read: status, variable money left, lines at risk, suggestions; not stored. The brief encodes the household's rules: goal urgency rises as its date nears, spare money is split between the card and cash savings rather than all on the card, Must goals keep funding. Previewed in demo mode; **not yet generated against real data.** |

### Not working / parked
| Area | Status |
|---|---|
| Open banking (Enable Banking → Lloyds) | **Being switched on (28 Nov evening).** Code ready: the API pull and the CSV import now dedupe against each other (date + amount + normalised description), the pull creates months forward, the connect panel is live copy. Waiting on Jarryd: Enable Banking app + keys in Vercel (`OPEN_BANKING_SETUP.md`). |
| AI monthly review | Not built. |

### Environment
| Where | Value |
|---|---|
| Repo on disk | `D:\Vaab Coding\Budget Tool` (moved from `E:\` in Nov 2026; all docs and configs now say `D:`). |
| Supabase project | `Agentsee` · id `pajlrdnhldmixcxbfqis` · eu-west-2. Shared with an unrelated property app; budget tables are prefixed `budget_`, `month_`, `ob_`. |
| Vercel | team `team_t8LHg59LvFIQ8Tb4pAC3fJSe`, project `reay-family-budget` (prj_nicsl2NGkbCzohBpKX6pTjZHLCSk). The Vercel MCP can list deployments but is **forbidden from listing env vars**; `vercel env ls` from the CLI is logged into a different scope. Check env vars in the Vercel dashboard. |
| Vercel env vars known set | `ANTHROPIC_API_KEY` (proven). `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` presumed set (`ob-status` returns a clean 401 rather than a crash). `ENABLEBANKING_*` and `CRON_SECRET` **not set**. |
| Daily cron | `vercel.json` schedules `GET /api/ob-pull` at 06:00 UTC. Harmless until a bank connection exists. |
| Tables added 28 Nov | `budget_debts`, `month_plans` (migration `budget_debts_and_month_plans`), `month_oneoffs`, `ob_descriptor_rules`, `savings_snapshots`; all RLS `reay_family_only`. |
| Project skills | `.claude/skills/supabase` and `.claude/skills/supabase-postgres-best-practices` load automatically. `.claude/launch.json` defines a `static` preview server (`npx http-server` on port 3000) for the browser pane. |

---

## 3. Action needed from Jarryd (Claude cannot do these)

1. ~~Rotate the Supabase database password~~ **Done 28 Nov 2026.** (The old password had been committed in `api/migrate-lock-items.js`, since deleted; the repo is public, so the old value is burned and the reset was the fix.)
2. ~~Push `master`~~ **Done 28 Nov 2026**, deployed and verified live.
3. **Export a Lloyds CSV** from online banking for the dates the Banking tab lists (23 Oct 2026 to today), import it, and review the matches with Claude watching the result.
4. ~~Delete the three empty test months~~ **Done 28 Nov 2026** (Nov 2025, May 2026, June 2026 and 120 override rows; no actuals existed). History now starts at November 2026.
5. **Decide on the budget data** (section 6). That is a household decision, not a code fix.
6. `.claude/settings.local.json` still lists two stale `E:`-path PowerShell permissions. Harmless; Claude is not allowed to edit permission files, so delete those two lines yourself if they bother you.

---

## 4. What the 28 Nov 2026 session changed

All syntax-checked; the page module and every `api/*.js` file parse. Nothing that touches Vercel routes could be run live (not pushed).

| File | Change | Why |
|---|---|---|
| `api/migrate-lock-items.js` | **Deleted.** `pg` dependency dropped from `package.json`. | Hard-coded DB password in a public repo, on an unauthenticated POST route that ran DDL. The migration it performed (`budget_items.is_locked`) is already applied. |
| `index.html` → `toISO()` | Builds the date from local year/month/day instead of `toISOString()`. | `toISOString()` converts to UTC first; in British Summer Time a local midnight became the previous day. June 2026 had been stored with `month_date = 2026-05-31`. **The bad row was corrected in the database.** |
| `index.html` → `Banking` | Rewritten around statement import: import card (file picker + "ignore before" date, defaulting to the latest month's payday), results summary, review list with a per-row budget-line picker, Confirm/Skip/undo wired to `mappingId`, open-banking panel collapsed and marked parked, bank list fetched only when that panel opens. Summary table shows the effective budget (override or master) for lines with actuals. | Confirm/Skip had never worked (field-name mismatch); unmapped rows had no way to be assigned; the tab assumed a bank connection existed. |
| `sw.js` | `CACHE_NAME` v14 → v16. | Required for `index.html` changes to reach installed PWAs. |
| `api/_statement.js` | **New.** CSV tokenizer + Lloyds statement parser (column detection, UK dates, debit/credit or single amount, stable dedupe ids). Pure, no dependencies. | Importable from tests; keeps parsing out of the route. |
| `api/_categorise.js` | **New.** Shared categoriser (was inline in `ob-categorise.js`). Batches of 20, `claude-opus-5-5` at low effort with `fallbacks: "default"`, validates ids, picks the budget month per transaction date, writes mappings, adds auto-confirmed amounts to actuals once, degrades to `pending` null mappings if Claude fails. | One implementation for CSV import and API pull. |
| `api/ob-import.js` | **New.** Verified-user POST: parse → cut-off/month filter → insert new rows (`ignoreDuplicates`) → categorise every row from the file that still lacks a mapping → return counts and warnings. | The chosen route for actuals. |
| `api/_enablebanking.js` | Helpers `verifyUser` (real JWT verification), `adjustActual`, `monthIdFor` (returns null before the first month). `appUrl()` no longer uses `VERCEL_URL`. | Forged tokens could act as any user; `VERCEL_URL` is behind Vercel Authentication and never matches the registered redirect. |
| `api/ob-confirm.js` | Rewritten; accepts `mappingId` or `mapping_id`. | Wrong column (`amount` vs `actual_amount`), non-existent `updated_at`, an unfiltered `update` that would have overwritten every actual, and the field-name mismatch. |
| `api/ob-pull.js` | Drops pre-first-month rows, calls the shared categoriser directly, no more double counting, `last_pull_at` advanced right after the pull. | PostgREST sub-select was invalid; the old end loop re-added every confirmed transaction daily. |
| `api/ob-categorise.js` | Thin HTTP wrapper over `_categorise.js`. | Kept for compatibility. |
| `api/ob-status.js`, `api/ob-disconnect.js` | Use `verifyUser`. | Same forged-token problem. |
| Database | **November 2026** (`start_date 2026-10-23`) and **December 2026** (`start_date 2026-11-25`) inserted; the three empty test months deleted with their overrides. Migrations `ob_transaction_mappings_month_id` (adds the `month_id` column the categoriser and review flow write) and `ob_transaction_mappings_unique_transaction` (unique key on `transaction_id`, which the upserts rely on). Both were missing; the first import would have failed. | Baseline month and first live month; schema matches the code. |
| `index.html` → `closestWorkingDay25`, Banking import card | Weekend 25th now starts the month on the Friday before. Import card lists the date ranges to export per month and defaults the cut-off to the first month with nothing imported (older test months separated by a gap of more than 40 days are ignored). | Matches how the salaries are actually paid; removes the "change the date for the first import" chore. |
| `api/_enablebanking.js` → `syncIncomeBudget`, called from `_categorise.js` and `ob-confirm.js` | Confirmed credits on Income lines set that month's income budget to the actual total. | Jarryd's pay varies; the plan should use real income without typing it in. |
| Removed: `.vscode/`, `reay-budget.code-workspace`, `.continue/`, `.agents/`, `skills-lock.json`, `deploy.sh`, `temp_script.js`, `vercel-link.log`, `_to_delete/` | Editor configs, duplicate skill copies, superseded scripts, stale files. | Project is worked on in the Claude desktop app. |
| `CONTEXT.md`, `DESKTOP_CONTEXT.md`, `CLAUDE.md`, `.claude/launch.json`, this file | Refreshed and repositioned. | Old docs described an April bug that no longer exists, said `E:`, assumed VS Code. |

Still unverified by design: `api/ob-auth-url.js` and `api/ob-callback.js` (parked route) are unchanged and unexercised.

---

## 5. Prioritised backlog

Each item has a "done when" so the next session can pick one and finish it.

**P0 — first real data (this week)**
- [ ] **First real import.** Jarryd exports a Lloyds CSV; import in the Banking tab. Done when: the summary shows the expected counts, rows appear under review with sensible descriptions and dates, a second import of the same file adds 0 new rows, and confirming a row moves its amount into the Budget page for December. Check the Vercel function log for `ob-import` if anything looks off: the real Lloyds column names and date format are the most likely surprise.

**P1 — make the budget usable day to day**
- [ ] **Clean the budget lines** with Jarryd (section 6). Done when: category totals are agreed, the plan is not in deficit, and `DESKTOP_CONTEXT.md` matches the DB.
- [x] **Add/edit/retire budget lines in the UI** done 28 Nov 2026: add (Budget tab edit mode per category, or from the Banking review dropdown), rename, change this month or the standing amount, retire, reorder with ▲▼. Not done: moving a line between categories.
- [x] **Descriptor → line rules** built 28 Nov 2026 (see section 2). Still to prove: a second month's import of the same direct debits needs no review. Follow-up: a small "Rules" list in the Banking tab to see and delete rules.
- [x] **Plan tab** built 28 Nov 2026 (see section 2). Follow-ups once it has run on real data: show the confirmed plan's headline on the Dashboard; let a confirmed plan be reopened safely (would need to reverse the applied goal/debt changes); "mark transfer done" per allocation if confirming before the money moves turns out to be the wrong moment.
- [ ] Payday-month awareness in the import: show which budget month each pending row will land in, and warn when an export contains nothing after the cut-off.

**P2 — later / optional**
- [ ] Enable Banking, time-boxed to one afternoon, only if daily automatic updates are still wanted after a month of CSV imports. Steps in `OPEN_BANKING_SETUP.md`. Also protect `ob-pull` on-demand and `ob-auth-url` with the verified Supabase token if this route goes live.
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
- ~~`Credit Card Payments` £3,500 double counts~~ **Resolved by the first import:** the statement shows only the payments to the cards (about £3,970 in the November month across two Halifax cards and an Amex), not the card spending itself, so the line is genuine and the itemised lines are debit-card/direct spend. The deficit question is therefore about the card spending behind that line, which only the card statements (or the Plan tab's debt balances) can show.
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
- `index.html` — the whole front end. One `<script type="module">` with React.createElement (no JSX). Components in order: `Spinner`, `Badge`, `KpiCard`, `Card`, `Login`, `Nav`, `Dashboard`, `Budget`, `History`, `AISavingsPanel`, `Goals`, `Privacy`, `Banking`, `Plan`, `App`. Data loads once in `App` (eleven parallel Supabase selects) and is passed down as props; `refresh()` reloads everything. Lines are long and dense; search by function name.
- `api/_statement.js` — CSV parser. `api/_categorise.js` — Claude matcher. `api/_enablebanking.js` — shared helpers (Supabase client, token verification, actuals adjustment, month lookup, Enable Banking JWT). Underscore files are not routes.
- `api/ob-import.js` — statement import. `api/ob-confirm.js` — review decisions. `api/_plan.js` + `api/plan.js` (actions generate / checkin / confirm) — the monthly plan and the mid-month check-in. Vercel Hobby allows 12 functions per deployment, which is why actions share a route; the folder is at 10. `api/ob-status.js`, `ob-pull.js`, `ob-auth-url.js`, `ob-callback.js`, `ob-disconnect.js`, `ob-institutions.js`, `ob-categorise.js` — the parked Enable Banking route and HTTP wrapper. `api/ai-savings.js` — Anthropic proxy for the Goals page.
- `sw.js` — service worker. Bump `CACHE_NAME` whenever `index.html` changes. Caches esm.sh, Tailwind and Google Fonts after first load.
- `icon.svg` — source of the app icon; regenerate PNGs with `npx --yes sharp-cli --input icon.svg --output icons/icon-512.png resize 512 512` (and 192, 180, 32, 16).
- `vercel.json` — SPA rewrite + cron. `manifest.json`, `icons/`, `icon.svg` — PWA.
- `Budget - Cadet Meadow Project.xlsx` — the original Excel, kept for reference.

**Conventions**
- Files are CRLF. Git shows "LF will be replaced by CRLF" warnings; ignore them.
- Vercel Hobby allows **12 serverless functions** per deployment; `api/` is at 10. New endpoints should be actions on an existing route (see `api/plan.js`), not new files.
- Secrets live only in Vercel env vars. The Supabase anon key in `index.html` is public by design. Never put the service-role key, DB password or API keys in the repo (it is public).
- "+ Add month" on the Budget page and `ensureMonthsThrough()` on import both start a month on the payday of the *previous* calendar month (fixed 28 Nov; the page used to take the 25th of the month itself).
- Budget months run payday to payday: `start_date` is the 25th of the previous calendar month, or the Friday before when the 25th is a weekend (`closestWorkingDay25` in `index.html`). A transaction on the 24th belongs to the previous month. `monthIdFor()` implements this and returns null before the first month.
- Variance = budget − actual. Surplus = income − all outgoings. Effective budget for a month = `month_budgets` override if present, else `budget_items.budget_amount`.
- Debits are stored negative in `ob_transactions.amount`; actuals use the absolute value. A transaction counts towards actuals only while its mapping is confirmed, not ignored, and assigned to a line; `adjustActual()` is the only code that changes `month_actuals` from bank data.
- Commit messages: short imperative subject, body only when it adds something. Update `DESKTOP_CONTEXT.md` (and its date) in the same commit as any feature or data-structure change.

**Monthly workflow (agreed 28 Nov 2026)**

- **The budget month runs payday to payday.** Charlie is paid on the 25th; Jarryd gets his payslip on the 27th/28th and is paid on the last day of the month. The month called "December" therefore runs from the 25 Nov payday to 24 Dec, and most of the month's direct debits go out in its first week. When the 25th falls on a weekend the month starts on the Friday before (assumed: banks pay early; confirm on the first weekend payday).
- **Salaries are not typed in.** Both land in the first week of the budget month (25th and month-end) and arrive through the statement import as credits, where they match the `Charlie` and `Jarryd` income lines. The payslip is only for checking the amount. Bonuses and other one-offs go in as ad-hoc income.
- **The monthly sit-down is on or just after the 1st**, once Jarryd's pay has landed: export a Lloyds CSV from the previous cut-off to today, import it, confirm the pending matches, add the month's one-offs in the Plan tab, press Generate, edit, confirm. Weekly imports in between keep the picture current; "How are we doing?" on the Plan tab gives a read at any point.
- **Salary varies:** once a credit is confirmed against an Income line, `syncIncomeBudget()` sets that month's budget for the line to the actual total, so the month's plan uses real pay. It never lowers the figure to zero.
- **First import:** the Banking tab lists the date range to export for every month that still needs data and defaults the cut-off to the first of them (23 Oct 2026 the first time, covering November 2026 as a baseline month plus December so far).

**Previewing** — `preview_start` with the `static` configuration serves the folder on port 3000 for the browser pane; "Try Demo Account" then "Demo Mode" on the Banking tab renders the review UI without a login. API routes only run on Vercel; test them with `curl` against the live URL after a push.

**Database access** — the Supabase MCP (`execute_sql`, `list_tables`, `apply_migration`) works against project `pajlrdnhldmixcxbfqis`. Use `apply_migration` for DDL so it is recorded. Run `get_advisors` after schema changes.

**Row-level security** — budget tables have two policies: `reay_family_only` (authenticated, email in the two-address list) and, on five of them, a leftover `public_all` (anon, everything). The anon key can therefore still read and write `budget_categories`, `budget_items`, `budget_months`, `month_actuals`, `budget_goals`. `ob_*` tables are per-user by `auth.uid()`; the API routes write to them with the service-role key after verifying the caller's token.

---

## 8. Verification checklist before you say something works

- `node --check` every `api/*.js` you touched, and for `api/_plan.js` also run `tools/plan-input-harness.mjs` on a data snapshot (a syntax check misses ordering errors), and the page module (extract everything between `<script type="module">` and `</script>` to a `.mjs` and check it).
- Parser changes: run a Lloyds-shaped sample through `parseStatementCsv` and check row count, signs, dedupe ids and the error list.
- If `index.html` changed: bump `sw.js` `CACHE_NAME`.
- After push: `curl` the live URL for 200, then open it in the browser pane and read the console.
- For API routes: hit them with `curl` and check the JSON error shape, not just the status.
- For anything touching `month_actuals`: query the table before and after, and run the action twice to prove it is idempotent.
- Update this file's section 2 and `DESKTOP_CONTEXT.md` if the state changed.

---

## 9. If this becomes an app (noted 29 Nov 2026)

Jarryd may one day sell this or make it a proper app ("much later on"). Nothing is to be built for that now, but **when a request would make it harder, say so in one line before building it.** What already stands in the way, most significant first:

1. **One household is baked in.** Row-level security allows two email addresses; no budget table has a household or owner column; the planner and categoriser briefs name Jarryd, Charlie, the children, the dogs, the payday pattern and the REAY transfers. An app needs a households table, a household id on every table, security by membership, and briefs built from each household's settings.
2. **Open banking is personal-use only.** Enable Banking's free tier covers the household's own accounts. Offering bank connections to other people in the UK means FCA authorisation as an account information service, or a commercial agreement with a licensed provider, with costs and contracts attached.
3. **The front end is one hand-written file.** `index.html` with React from a CDN, no build step, no tests. Fine as an installable web app (it already is one); the App Store or Play Store needs a wrapper (such as Capacitor) at least, and a build step and tests should come first.
4. **Hosting is on personal tiers.** Vercel Hobby is for personal, non-commercial use, caps the project at 12 functions and 5-minute runs; the Supabase project is shared with an unrelated property app.
5. **AI cost per user.** About $1 per plan at today's settings (section 2, "Plan settings"); pricing would have to cover it, and the cost work listed there comes first.
6. **Real financial data.** UK GDPR, a proper privacy policy, a security review, and a private repository (this one is public).

Already app-friendly: installable PWA, Supabase login, the Claude key kept server-side, structured AI output, actuals recomputed from source data rather than edited by hand.
