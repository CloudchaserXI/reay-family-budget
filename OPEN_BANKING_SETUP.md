# Bank feed setup (Lunch Flow)

> What Jarryd does to switch on the automatic bank feed. Written 1 Dec 2026. The app side is built and tested with
> sample data; it has not yet run against the real accounts. Statement (CSV) import keeps working throughout and
> is the permanent backup.

## What it is

Lunch Flow (lunchflow.app) is a paid service that reads your bank accounts through regulated open banking and
hands the data to this app. It is read-only: it cannot move money. Cost at the time of writing: a 7-day free
trial, then about £5 a month (check their pricing page for the plan that covers three banks).

What you get in the app:

- The Lloyds current account's payments arrive by themselves. No statement export.
- The card balances on the Plan tab update from the banks.
- Card purchases are **not** itemised. A card gives its balance only; the card payment from the current account
  is what counts as spending, exactly as now.

Two things to expect:

- Lunch Flow fetches from the banks about once a day, so a payment made today can take until tomorrow to appear.
- Each bank needs reconnecting at Lunch Flow about every 90 days (a UK rule). They email a reminder.

## Steps

Do this the evening before a plan sit-down, not in the same sitting, so the first pull can be checked calmly.

1. **Sign up** at lunchflow.app and start the trial.
2. **Connect the banks** there: Lloyds (the two Halifax cards sit under the Lloyds login and should come with
   it), American Express, and Barclaycard (the Amazon card). Approve each at the bank when asked.
3. **For each card account in Lunch Flow**, if it offers a choice of balance type, pick the current balance
   (what is owed now), not the available credit.
4. **Create an API key** in Lunch Flow (Personal API). Copy it.
5. **Add it in Vercel**: project `reay-family-budget` → Settings → Environment Variables → name
   `LUNCHFLOW_API_KEY`, value the key, Production. Type or paste it there yourself. Never paste it into a chat,
   a file in this repo, or an email.
6. **Optional, for the automatic 6am pull**: add a second variable `CRON_SECRET` with any long random string
   (40+ characters; a password generator is fine). Without it the feed only updates when you press Pull now.
7. **Redeploy** so the site picks the variables up: Vercel → Deployments → the latest one → Redeploy.
8. **In the app**: Banking → Connect the bank feed (Lunch Flow) → Find my accounts.
9. **Say which account is which.** The app suggests where it can:
   - the Lloyds current account → "Current account: bring in its payments"
   - each card → "Credit card: balance only", and pick which card on the Plan tab its balance goes to
   - savings or anything else → "Leave out"
   Getting this right matters: a card marked as a current account would bring every purchase in a second time.
10. **Save and pull.** The first pull starts three days before the newest statement line already imported, so
    it overlaps on purpose. Lines already here from a statement are recognised and not added again.

## Checking the first pull

The green panel shows one line after a pull, for example "3 new lines · 6 already here from a statement import
· 3 card balances updated". What to look for:

- "already here" should be roughly the number of statement lines from the last few days. If it is 0 and "new"
  is large, stop and tell Claude: the feed and the statement are not being paired.
- The card balances on the Plan tab should match the card apps (they say "from the bank" with the date).
- In the Banking review list, the new lines should be ones you recognise from after the last statement.

If anything looks wrong: Disconnect on the Banking tab (nothing imported is lost), and carry on with a
statement export. Then tell Claude what you saw.

## Later

- **A bank needs reconnecting:** the Banking tab names the account. Reconnect it at lunchflow.app, then Pull now.
  If the account comes back as "new: say what it is", press Change accounts and choose its role again.
- **Stopping:** Disconnect in the app, then cancel at Lunch Flow and delete the key in Vercel.
- **Enable Banking** was tried first (Nov 2026). It does not cover Lloyds, American Express UK or Barclaycard, so
  it is not used. Its application at enablebanking.com can be deleted.
