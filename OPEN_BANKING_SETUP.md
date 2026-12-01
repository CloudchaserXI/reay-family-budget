# Bank feed setup (Lunch Flow)

> What Jarryd does to switch on the automatic bank feed. Written 1 Dec 2026. The app side is built and tested with
> sample data; it has not yet run against the real accounts. State on 1 Dec: Lloyds (3 accounts, which Lunch Flow
> names only "Account 1", "Account 2", "Account 3") and American Express are connected at Lunch Flow. The Amazon
> Barclaycard would not connect, so that card stays manual. No API key yet. Statement (CSV) import keeps working throughout and
> is the permanent backup.

## What it is

Lunch Flow (lunchflow.app) is a paid service that reads your bank accounts through regulated open banking and
hands the data to this app. It is read-only: it cannot move money. Cost at the time of writing: a 7-day free
trial, then £4.99 a month for up to 4 bank connections (their pricing page, 1 Dec 2026; the yearly plan is
£29.99 for 2 connections, which is exactly Lloyds and American Express).

What you get in the app:

- The Lloyds current account's payments arrive by themselves. No statement export.
- The card balances on the Plan tab update from the banks, for cards that are connected and linked. The Amazon
  Barclaycard is not connected: type its balance on the Plan tab from the Barclaycard app at each plan sit-down.
  Payments to it still show, because they leave the Lloyds current account.
- Card purchases **are** itemised for connected cards (since 1 Dec 2026): each purchase is filed on a budget line
  like a purchase from the current account. The money a card receives is skipped, because the payment from the
  current account already counts it. The Barclaycard's purchases are not seen.

Two things to expect:

- Lunch Flow fetches from the banks about once a day, so a payment made today can take until tomorrow to appear.
- Each bank needs reconnecting at Lunch Flow about every 90 days (a UK rule). They email a reminder.

## Steps

Do this the evening before a plan sit-down, not in the same sitting, so the first pull can be checked calmly.

1. **Sign up** at lunchflow.app and start the trial.
2. **Connect the banks** there: Lloyds (the two Halifax cards sit under the Lloyds login and should come with
   it) and American Express. Approve each at the bank when asked. (Done 1 Dec. Barclaycard would not connect.)
3. **Set the balance type for each account** at Lunch Flow: Connections → the account → Settings → Balance.
   - A credit card: choose **interimBooked** (what you owe). The default, interimAvailable, is the credit you
     have left and must not be used. Done for both Halifax cards on 1 Dec.
   - The current account: **interimAvailable** is the balance after pending card payments, which is what the
     plan should start from. interimBooked leaves pending payments out.
   You can also rename "Account 1/2/3" there. If a balance still does not match your banking app, do not use
   it: see step 9. Lunch Flow reads the banks about once a day, so its figures can be up to a day behind.
4. **Create the API key**: Lunch Flow → Destinations → Add Destination → **REST API**. Copy the key it shows.
   On the same page, under **Account Access**, make sure every account you want is switched on; an account
   switched off there never reaches this app.
5. **Add it in Vercel**: project `reay-family-budget` → Environment Variables (type it into the Find box; do
   not use "Create Environment", which is something else) → Add Environment Variable → name
   `LUNCHFLOW_API_KEY`, value the key, Production. Type or paste it there yourself. Never paste it into a chat,
   a file in this repo, or an email.
6. **The automatic 6am pull** needs a variable called `CRON_SECRET`. It is already in Vercel (seen 1 Dec), so
   there is nothing to add. If it is ever deleted, the feed only updates when you press Pull now.
7. **Redeploy** so the site picks the variables up: Vercel → Deployments → the latest one → Redeploy.
8. **In the app**: Banking → Connect the bank feed (Lunch Flow) → Find my accounts.
9. **Say which account is which.** Under each account the app shows the balance Lunch Flow reports and its two
   latest payments, because the names may only say "Account 1". Go by the payments: the current account has
   your salary and direct debits, a card has shop purchases.
   - the Lloyds current account → "Current account: bring in its payments"
   - each card → "Credit card: purchases and balance", and pick which card on the Plan tab its balance goes to. The
     list shows the figure the Plan tab holds now, to compare.
   - savings or anything else → "Leave out"
   Getting this right matters: a card marked as a current account would bring every purchase in a second time.
   **If a balance is wrong:** for a card, choose "Not linked to a card on the Plan tab" and keep typing its
   balance by hand. For the current account, untick "Use this balance in the plan". The payments still come in
   either way. A wrong balance left in use is not harmless: a linked card's balance overwrites the figure on
   the Plan tab at every pull, and the plan treats the current account balance as the truth about your cash.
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
