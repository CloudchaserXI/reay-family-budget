# Reay Family Budget — Context for Debit Order / Utility Management

> Read live by the Home project in Claude Desktop from `D:\Vaab Coding\Budget Tool\DESKTOP_CONTEXT.md`. Updated by Claude Code alongside code changes.
> Source of truth for the app itself: the `Budget Tool` repo, worked on in Claude Code (the desktop app's Code tab). Last refreshed: 1 Dec 2026.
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

**Banks:** current account at Lloyds (statements export from there); two Halifax credit cards (Clarity and a standard card), accessible under the same Lloyds login. Their balances, rates, minimums, any balance-transfer deal (promo balance, rate, end date) and statement / pay-by days live in the app's Plan tab as debts; open banking can bring balances and transactions but never rates, so those are typed. An Amex and an Amazon Barclaycard are separate logins; their balances are typed at plan time. The Amazon card has so far been paid from another account; it is moving to Lloyds, and anything still paid from elsewhere is taken off its balance by hand. PayPal and Argos instalments sit on the Variable line "Buy Now Pay Later" (the amounts change month to month), not under debts.

## How the budget is structured

**Three kinds of outgoing (settled 28 Nov 2026):** **Fixed** lines are direct debits with an *expected* amount: the app checks each month whether it went out and whether the amount changed, and asks about cancellations. **Variable** lines are day-to-day spend with an optional target (most have none yet); what matters is the money *available* for day-to-day = income − fixed − savings & debt. **Savings & debt** lines are the planned transfers the monthly plan decides: Goals Funding (net of money sent to savings and brought back), Mav Investment, Credit Card Payments. Pets no longer exists as a category. The Emergency Fund is simply the part of the savings pot not earmarked for another goal.

Monthly, four categories. Variance = budget − actual. Surplus = income − all outgoings. Figures below are the standing amounts as stored on 28 Nov 2026; a month can override any of them.

**Income** (£8,550/mo standing): Jarryd £4,200 · Charlie £4,350 · Other Income £0, plus ad-hoc income entries. Income is never typed in: the salary credits are confirmed from the bank and become that month's figure. **Jarryd is on commission**, so his pay moves every month (November's £11,950 was a strong month, not an error). **Charlie gets a bonus once a year** with the first pay of the new tax year (the April payslip). The planner is told to treat a strong month as one-off money for debts and goals, not as the new normal.

**Fixed** (direct debits and standing orders, *expected* amounts, £4,641/mo): Mortgage £2,200 · Nursery £817.56 · Vauxhall £388.99 · Council Tax £290 · VW £175 · Water £112 · Energy £100 (dropping to £55) · Mav Investment £100 (Wealthify standing order) · Home and car insurance £93.35 · Happy Tiddlers £56.95 · Sky TV £52 · Life Insurance £43.75 · Pet Insurance £40.44 · Car Service Plan £38.88 · Internet £32 · EE £30.94 · Spotify £20 · Vet Success £17.50 · TV License £15 · Prime £12 · Sky Mobile £5 (ending). The app knows the day each one usually goes out (from the last payment) and only calls one missing once that day plus four days has passed, so late-month debits are not flagged early.

**Variable** (day-to-day, optional targets, £2,099/mo of targets): Food £600 · Travel £600 · Food Extras £150 · Charlie Hair £128.30 · Doggy Day Care £128.30 · Leia Food £100 · Lunches at work £100 · Petrol £100 · Car Parking £90 · Cleaner £70 · Leia Groom £32.50. No target yet (by design): Buy Now Pay Later, Cleaning Products, Golf, Health & Gym, House Renovations, Leia Misc, Lotto, Misc Spending, Outtings, Refunds, Subscriptions Misc, Takeaways, Vaping.

**Savings & debt** (set by each month's confirmed plan, nothing before that): Credit Card Payments (the sum of the plan's card payments) · Goals Funding (the sum of saving-up allocations; net of money brought back from savings).

**Debts (Plan tab):** Halifax Premier Credit (balance transfer at 5.5% until 29 Mar 2027, the rest at 24.4%), Halifax Clarity (24.7%), Amex (33.2%); the Amazon Barclaycard is still to add. Where no minimum is typed the app estimates it from the issuer's rule and the planner recommends payments above it. This budget is a recovery plan: December and January go to the cards and the January commitments (Home Improvement £3,000 total, South Africa trip), savings are held back, then accelerate from about February and with Charlie's April bonus. Each plan includes a month-by-month "road ahead". The planner also reads **"What Claude should know"** (Plan tab): the household's own rules and settled answers, e.g. committed payments are always paid, savings are not raided, a short or weak-commission month goes on the cards, PayPal/Argos stay as Variable spending. A Home chat that settles a question can suggest a line for it, and Jarryd pastes it there. Sky Mobile has ended (line retired).

**Goals** come in two kinds: *saving up* (money kept in the one savings account; the Emergency Fund is simply its un-earmarked part) and *paying off* (flights, accommodation, a builder: paid in chunks before the date, so the monthly plan recommends a payment rather than a transfer). Paying-off goals are scheduled by their date and come before saving-up goals, which are graded Must / Should / Could / Nice to have. The emergency fund target is a month of essentials (the lines ticked "we'd keep paying this if one of us lost a job") in tiers of 3, then 6, then 12 months.
Goals as of 28 Nov 2026: **Emergency Fund** (saving up, Must, £2,000 saved = the whole savings balance) · **Home Improvement** (paying off: Jarryd is changing it to £3,000 due by the end of January 2027, with the £1,360 paid in November recorded against it) · **South Africa trip** (paying off, also due by the end of January 2027; Jarryd adding it) · **Man Cave** (saving up, Nice to have, £6,500 by June 2028). Family Holiday was removed. Note: "end of January" money comes from the January budget month, which ends on 24 January.

## Things that look wrong in the stored budget (please help resolve)
- **Doggy Day Care £128.30** is identical to Charlie Hair's amount; the April figure was £100. Probably a copy-paste.
- **November 2026 (23 Oct to 24 Nov) is the baseline month, December 2026 (from 25 Nov) the first month lived in the app.** Both are filled from Lloyds statement exports.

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
- **Dashboard (rebuilt 29 Nov):** one picture of the month: what is left to spend, where the income goes (bills, cards & savings, one-offs & goals, day-to-day) and how far along each is, then what needs doing, the plan in brief, cards, goals and day-to-day spending. The Budget tab shows the same picture and a "Suggested budget" list: lines whose figure is out of date against what was actually spent, to accept at the monthly sit-down. In Banking review a payment can be filed as paying for one of the month's one-offs (a car service, a goal payment from the plan), so it is counted once and ticks the one-off off.
- **Built and live:** login (Jarryd and Charlie only), dashboard, Budget tab showing plan vs actual per line with the bank transactions behind each figure, add/rename/retire lines and change this month or the standing amount, history, goals with priority grades, month rollover, ad-hoc income, AI savings-allocation suggestions, installable as a phone app.
- **Built 28 Nov 2026, first real use pending:** **Lloyds statement import.** Jarryd exports a CSV from Lloyds online banking and drops it into the Banking tab. Each line is matched to a budget line by Claude; clear matches are applied to the month's actual spend automatically, uncertain ones wait for a Confirm/Skip. Re-importing an overlapping export is safe (known lines are skipped). **The app remembers every Confirm and Skip as a rule**, so a payee only ever needs deciding once; from the second month the regular direct debits match themselves. This is how actuals are filled from now on. First real import done 28 Nov 2026: 286 lines for 23 Oct to 27 Nov.
- **Bank feed (built 1 Dec 2026, not yet switched on):** a read-only feed through **Lunch Flow** (a paid service, about £5 a month, 7-day trial) replaces the statement export and has been live since 1 Dec 2026: the Lloyds current account brings its payments in and American Express gives its balance. The two Halifax cards are connected but report available credit rather than what is owed, so their balances, like the Amazon Barclaycard (which would not connect), are still typed by hand on the Plan tab. The bank balance from the feed leaves out pending card payments. The current account's payments then arrive by themselves (about a day behind the bank) and the card balances on the Plan tab update from the banks. Card purchases are not itemised: a card gives its balance only. If a balance from the feed does not match the banking app it can be switched off per account (card left unlinked, or the current account's balance kept out of the plan) and the payments still come in. Each bank needs reconnecting at Lunch Flow about every 90 days. The Lloyds statement import stays as the backup and the two never double up. Enable Banking, tried first, does not cover these UK banks.
- **Start this plan again (1 Dec 2026):** a confirmed monthly plan can be reopened from the Plan tab. Everything confirming it set is put back (budget changes, amounts added to saving-up goals, the one-offs it created unless already paid), and the plan can be regenerated from newer bank data. Payments really made stay in the bank data and the next plan counts them.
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
