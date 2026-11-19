# Reay Family Budget — Context for Debit Order / Utility Management

> Read live by the Home project in Claude Desktop from `E:\Vaab Coding\Budget Tool\DESKTOP_CONTEXT.md`. Updated by Claude Code alongside code changes.
> Source of truth for the app itself: the `Budget Tool` repo (VS Code / Claude Code). Last refreshed: 19 Nov 2026.
> Budget figures below were seeded in April 2026 and may be out of date. Treat them as a baseline, not current fact.

---

## Why this exists

Jarryd is tracking utilities and debit orders (UK direct debits / standing orders) in this chat. In parallel there is a **family budget web app** (paused, but will resume) at https://reay-family-budget.vercel.app.

The goal of the budget app: **one place that shows what the Reay household plans to spend each month, what it actually spent, and how much is left over to put towards savings goals.** Over time it should fill in actual spending from the bank and use AI to suggest savings allocations and write a monthly review.

Anything you work out here about debit orders feeds straight into that. Please keep that end goal in mind:

- **Every recurring payment should map to one budget line item** (see the list below). If a debit order doesn't fit an existing line, say so and suggest which category it belongs in, or whether it needs a new line.
- **Record amount changes with dates.** Price rises (energy, broadband, insurance renewals, council tax in April) change that line's budget from a given month onwards. The app supports per-month budget overrides, so "from Dec 2026, Energy = £185" is the useful form.
- **Flag cancellations, duplicates and forgotten subscriptions.** Money freed up goes to the surplus, which pays for savings goals.
- **Record the payment day and the account** for each debit order. The budget month runs payday to payday (about the 25th, adjusted to the nearest working day), not 1st to 31st, so a payment on the 24th falls in the *previous* budget month.
- **Use the bank's description for each payment** (e.g. `DD OCTOPUS ENERGY`). Later these will be matched automatically from bank transactions to budget lines, and a list of descriptor → line item mappings will save that work.

## How the budget is structured

Monthly, five categories. Variance = budget − actual. Surplus = income − all outgoings.

**Income** (~£8,550/mo): Salary 1 £4,200 · Salary 2 £4,350 · Other Income · plus one-off ad-hoc income entries (bonuses etc.)

**Fixed** (~£5,129/mo). Most debit orders belong here:
| Item | Budget | Item | Budget |
|---|---|---|---|
| Mortgage | £2,200 | Home Insurance | £72.74 |
| Nursery | £1,122 | Water | £66 |
| Cars | £651 | Sport | £55 |
| Kitchen | £426.42 | Happy Tiddlers | £53.72 |
| Council Tax | £334 | Life Insurance | £43.75 |
| Energy | £162 | Pet Insurance | £35 |
| EE | £91 | Internet | £34 |
| Car Parking | £90 | Spotify | £20 |
| Vet Success | £16.50 | TV License | £15 |
| Tech Pack | £15 | Prime | £12 |
| Sky Mobile | £5 | | |

**Variable** (~£1,470/mo): Food £600 · Travel £600 · Petrol £100 · Doggy Day Care £100 · Cleaner £70

**Pets** (~£260.80/mo): Charlie Hair £128.30 · Leia Food £100 · Leia Groom £32.50

**Savings** (~£1,200/mo): Savings Transfer £800 · Goals Funding £400 · Investments £0

**Baseline: ~£8,060 outgoings, ~£490 surplus per month.**

**Savings goals** (graded Must / Should / Could / Nice to have): Emergency Fund £10k · Family Holiday £5k · Home Improvement £8k · New Car £15k. In a tight month (e.g. higher utility bills), "Must" goals stay fully funded and lower grades are scaled back. Utility cost changes therefore affect goal progress directly.

## What's built vs. pending in the app

- **Built:** login, dashboard, budget page (enter actuals per month), history, goals with priority grades, month rollover, per-month budget overrides, ad-hoc income, installable as a phone app.
- **Code done, not switched on:** open banking via **Enable Banking** to pull **Halifax** transactions automatically (read-only). Waiting on account signup and setup. AI savings suggestions are waiting on an API key.
- **Planned:** AI matching of bank transactions to budget lines, an AI monthly review at month close ("utility costs trending up, review direct debits" is exactly the kind of note it should produce), and adding/editing budget lines in the UI (currently they can only be changed directly in the database).

## Most useful output from this chat

A running table that can be dropped into the budget app when work resumes:

| Payee / bank description | Budget line item | Category | Amount | Frequency | Payment day | Account | Effective from | Notes (contract end, renewal, price change) |
|---|---|---|---|---|---|---|---|---|

Also keep a short list of **changes to the budget**: new lines needed, lines to retire, and amounts to update, each with the month it takes effect.

---

## Updates from Desktop

<!-- Desktop chats: add dated lines here, e.g. "- 2026-11-20: Energy DD rising to £185/mo from Dec 2026 (Octopus)". Claude Code folds these into the file above and clears this section. -->
