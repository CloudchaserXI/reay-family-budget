# Reay Family Budget — Context for Debit Order / Utility Management

> Read live by the Home project in Claude Desktop from `D:\Vaab Coding\Budget Tool\DESKTOP_CONTEXT.md`. Updated by Claude Code alongside code changes.
> Source of truth for the app itself: the `Budget Tool` repo, worked on in Claude Code (the desktop app's Code tab). Last refreshed: 28 Nov 2026 (late).
> The budget lines below were read straight from the live database on 28 Nov 2026. They differ a lot from the April 2026 seed and contain some entries that look wrong (flagged at the end). Treat them as "what the app currently holds", not as an agreed plan.

---

## Why this exists

Jarryd is tracking utilities and debit orders (UK direct debits / standing orders) in this chat. In parallel there is a **family budget web app** at https://reay-family-budget.vercel.app. Work on the app resumed on 28 Nov 2026.

The goal of the budget app: **one place that shows what the Reay household plans to spend each month, what it actually spent, and how much is left over to put towards savings goals.** Over time it should fill in actual spending from the bank and use AI to suggest savings allocations and write a monthly review.

Anything you work out here about debit orders feeds straight into that. Please keep that end goal in mind:

- **Every recurring payment should map to one budget line item** (see the list below). If a debit order doesn't fit an existing line, say so and suggest which category it belongs in, or whether it needs a new line.
- **Record amount changes with dates.** Price rises (energy, broadband, insurance renewals, council tax in April) change that line's budget from a given month onwards. The app supports per-month budget overrides, so "from Dec 2026, Energy = £185" is the useful form.
- **Flag cancellations, duplicates and forgotten subscriptions.** Money freed up goes to the surplus, which pays for savings goals.
- **Record the payment day and the account** for each debit order. The budget month runs payday to payday (about the 25th, adjusted to the nearest working day), not 1st to 31st, so a payment on the 24th falls in the *previous* budget month.
- **Use the bank's description for each payment** (e.g. `DD OCTOPUS ENERGY`). These will be matched automatically from Lloyds transactions to budget lines once open banking is switched on, and a list of descriptor → line item mappings will save that work.

**Banks:** current account at Lloyds (statements export from there); two Halifax credit cards (Clarity and a standard card), accessible under the same Lloyds login. Their balances, rates, minimums, any balance-transfer deal (promo balance, rate, end date) and statement / pay-by days live in the app's Plan tab as debts; open banking can bring balances and transactions but never rates, so those are typed. An Amex and an Amazon Barclaycard are separate logins; their balances are typed at plan time. PayPal and Argos monthly instalments are Fixed lines, not debts.

## How the budget is structured

**Three kinds of outgoing (settled 28 Nov 2026):** **Fixed** lines are direct debits with an *expected* amount: the app checks each month whether it went out and whether the amount changed, and asks about cancellations. **Variable** lines are day-to-day spend with an optional target (most have none yet); what matters is the money *available* for day-to-day = income − fixed − savings & debt. **Savings & debt** lines are the planned transfers the monthly plan decides: Goals Funding (net of money sent to savings and brought back), Mav Investment, Credit Card Payments. Pets no longer exists as a category. The Emergency Fund is simply the part of the savings pot not earmarked for another goal.

Monthly, five categories. Variance = budget − actual. Surplus = income − all outgoings.

**Income** (£8,550/mo): Jarryd £4,200 · Charlie £4,350 · Other Income £0 · plus one-off ad-hoc income entries (bonuses etc.)

**Fixed** (£5,866.53/mo). Most debit orders belong here:
| Item | Budget | Item | Budget |
|---|---|---|---|
| Mortgage | £2,200 | Car Insurance | £85.23 |
| Nursery | £1,122 | Home Insurance | £72.74 |
| Vauxhall | £651 | Water | £66 |
| Kitchen | £426.42 | Sport | £55 |
| Council Tax | £334 | Happy Tiddlers | £53.72 |
| VW | £175 | Sky TV | £48 |
| Energy | £162 | Life Insurance | £43.75 |
| EE | £91 | Car Service Plan | £38.88 |
| Car Parking | £90 | Internet | £34 |
| Rugby Tots | £30 | Spotify | £20 |
| TV License | £15 | Tech Pack | £15 |
| Postcode Lottery | £12.50 | Prime | £12 |
| Graeme Netflix | £8.29 | Sky Mobile | £5 |

**Variable** (£5,248.30/mo): Credit Card Payments £3,500 · Food £600 · Travel £600 · Food Extras £150 · Charlie Hair £128.30 · Petrol £100 · Lunches at work £100 · Cleaner £70

**Savings & debt** (planned transfers): Goals Funding £2,000 · Mav Investment £100 · Credit Card Payments £3,500 (the card payments are what the current account shows; card spending itself is not itemised).

*(The pet lines now sit under Fixed (Vet Success, Pet Insurance) and Variable (Leia Food, Leia Groom, Doggy Day Care, Leia Misc). Many new Variable lines were added from the first import: Takeaways, Outings, Subscriptions Misc, Misc Spending, Golf, Health & Gym, House Renovations, Cleaning Products, Buy Now Pay Later, Vaping, Refunds, Lotto, Car Parking. Most have no target yet, by design.)*

**As stored: £13,527 outgoings against £8,550 income, a shortfall of about £4,977 a month.** That cannot be the real plan, which is why the lines need a review (see "Things that look wrong" below).

**Goals** come in two kinds: *saving up* (money kept in the one savings account; the Emergency Fund is simply its un-earmarked part) and *paying off* (flights, accommodation, a builder: paid in chunks before the date, so the monthly plan recommends a payment rather than a transfer). Paying-off goals are scheduled by their date and come first; saving-up goals are graded Must / Should / Could / Nice to have. The emergency fund target is worked out from a month of essentials (all direct debits plus food, fuel, travel and the card payments) in tiers of 3, then 6, then 12 months, and the monthly plan says which phase the household is in: stabilise, cushion, build or balanced. Goals: Emergency Fund £20k (Must, target Apr 2027) · Family Holiday £5k (Should, Jan 2027) · Home Improvement £5k (Could, Nov 2026) · Golf Sim £6.5k (Nice to have, Jun 2028). All currently at £0 saved. In a tight month "Must" goals stay fully funded and lower grades are scaled back, so utility cost changes affect goal progress directly.

## Things that look wrong in the stored budget (please help resolve)

- **Credit Card Payments £3,500 is genuine.** The first statement import (28 Nov 2026) showed the current account only carries the payments to the cards (two Halifax cards and an Amex, about £3,970 in the November month), not the card spending itself. So the itemised lines are debit-card and direct spend, and the card line is the household's main variable spend. The open question is what the card spending behind it consists of; that needs the card statements.
- **Doggy Day Care £128.30** is identical to Charlie Hair's amount; the April figure was £100. Probably a copy-paste.
- **Charlie Hair** sits under Variable (April had it under Pets); **Insurance** and **Vet Success** moved from Fixed to Pets. Fine if intended.
- **Savings Transfer £800** disappeared and **Goals Funding** went from £400 to £2,000. Confirm the intended savings flow.
- **November 2026 (23 Oct to 24 Nov) is the baseline month, December 2026 (from 25 Nov) the first month lived in the app.** Both are filled from Lloyds statement exports. The older test months were removed on 28 Nov 2026, so the app's history starts at November 2026.

## Monthly workflow (agreed 28 Nov 2026)

- **December 2026 is a stress test**, not the pattern: salaries early, Christmas spending, one-offs everywhere. Expect the budget lines and the plan to be tweaked through December; routine use from the January 2027 month (which starts on the 25 Dec payday) onward.

- **The budget month runs payday to payday.** Charlie is paid on the 25th; Jarryd gets his payslip on the 27th/28th and is paid on the last day of the month. The month called "December" therefore runs from the 25 Nov payday to 24 Dec, and most of the month's direct debits go out in its first week. When the 25th falls on a weekend the month starts on the Friday before (assumed: banks pay early; confirm on the first weekend payday).
- **Salaries are not typed in.** Both land in the first week of the budget month (25th and month-end; the Friday before when that falls on a weekend) and arrive through the statement import as credits, where they match the `Charlie` and `Jarryd` income lines. Jarryd's pay varies, so once a salary credit is confirmed the app sets that month's income budget to the amount that actually arrived; the plan for the month uses real income. The payslip is only for checking the amount. Bonuses and other one-offs go in as ad-hoc income.
- **The monthly sit-down is on or just after the 1st**, once Jarryd's pay has landed: export a Lloyds CSV from the previous cut-off to today, import it, confirm the pending matches, add the month's one-offs, press Generate on the Plan tab, edit, confirm. Weekly imports in between keep the picture current.
- **The Banking tab says which dates to export.** It lists every budget month that still needs data with the exact date range to ask Lloyds for (first time: 23 Oct 2026 to today, which covers November 2026 as a complete baseline month plus December so far), and defaults the import cut-off to match.
- **The Plan tab closes the loop.** Once the month's statement is in, one button asks Claude for a plan: a review of last month, how much to pay off the credit card, what to put towards each goal (respecting Must / Should / Could / Nice to have), and any budget lines to change this month. Jarryd edits the figures and confirms; confirming applies them. The tab also holds the month's **one-offs** (car service, holiday balance, anything irregular; optionally paid from a goal's savings) and a **"How are we doing?"** button for a mid-month read. Debts (balance, APR, minimum payment) live there too, so **credit card balance and rate, upcoming one-offs, and goal due dates are now data this chat can help keep current.** The planner's rules: a goal gets more urgent as its date nears (the South Africa trip at the end of January, for example), spare money is split between the card and cash savings rather than all on the card, and Must goals keep funding.
- **Once a month, enter the savings account balance** on the Plan tab. The app shows what the goals claim against it and what is spare; the AI plan sees the same numbers. This chat can help keep that figure current.
- **Each month after the first is just confirming the newest pay run.** The salaries that fund a month arrive at its start, so by the 1st they are already in the export; once confirmed, the Dashboard shows real income against the plan for the month in progress.

## What's built vs. pending in the app

- **The app has five tabs:** Dashboard (where the month stands today, then the plan charts), Budget (the plan line by line against what the bank shows; an Edit plan button for the rare housekeeping such as a price change), Banking (import and review), Plan (debts, one-offs, the AI plan, and the goals), History. Dark mode and a Top Gun-flavoured look arrived 28 Nov 2026.
- **Built and live:** login (Jarryd and Charlie only), dashboard, Budget tab showing plan vs actual per line with the bank transactions behind each figure, add/rename/retire lines and change this month or the standing amount, history, goals with priority grades, month rollover, ad-hoc income, AI savings-allocation suggestions, installable as a phone app.
- **Built 28 Nov 2026, first real use pending:** **Lloyds statement import.** Jarryd exports a CSV from Lloyds online banking and drops it into the Banking tab. Each line is matched to a budget line by Claude; clear matches are applied to the month's actual spend automatically, uncertain ones wait for a Confirm/Skip. Re-importing an overlapping export is safe (known lines are skipped). **The app remembers every Confirm and Skip as a rule**, so a payee only ever needs deciding once; from the second month the regular direct debits match themselves. This is how actuals are filled from now on. First real import done 28 Nov 2026: 286 lines for 23 Oct to 27 Nov.
- **Parked:** live open banking via **Enable Banking**. Two earlier providers failed on access; this one is coded but never activated. It can be revisited once the statement import has proven the matching flow.
- **Built 28 Nov 2026, first real use pending:** the **Plan tab** (AI monthly review and plan, see workflow above).
- **Open decisions (28 Nov 2026):** whether to import the credit card statements too so card spending is itemised (today the current account only shows the payments to the cards, about 40% of outgoings as one lump); (the savings-balance entry and the Dashboard today strip were both added the same day).

## Most useful output from this chat

A running table that can be dropped into the budget app:

| Payee / bank description | Budget line item | Category | Amount | Frequency | Payment day | Account | Effective from | Notes (contract end, renewal, price change) |
|---|---|---|---|---|---|---|---|---|

Also keep a short list of **changes to the budget**: new lines needed, lines to retire, and amounts to update, each with the month it takes effect. Answers to the "things that look wrong" questions above are the most valuable thing to send back first.

---

## Updates from Desktop

<!-- Desktop chats: add dated lines here, e.g. "- 2026-11-20: Energy DD rising to £185/mo from Dec 2026 (Octopus)". Claude Code folds these into the file above and clears this section. -->
