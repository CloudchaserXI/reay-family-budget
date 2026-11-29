# Open Banking Setup — Enable Banking

The open banking integration uses **Enable Banking** (https://enablebanking.com). We moved to it because GoCardless Bank Account Data (formerly Nordigen) **closed to new signups in 2025**, and the earlier TrueLayer attempt only ever gave sandbox access. Enable Banking has open, self-serve signup, a free tier for personal use, and covers 2,500+ UK & EU banks — including **Lloyds** (and the rest of Lloyds Banking Group).

This file is the part left for *you*: create a free Enable Banking application, add a few environment variables in Vercel, redeploy, and connect Lloyds.

---

## How it works (so the steps make sense)

Enable Banking doesn't use a simple API key. Your app authenticates by signing a short-lived **JWT** with an **RSA private key** you generate in their control panel. The app's identity is an **Application ID** (used as the JWT `kid`). So the two secrets you'll add to Vercel are the **Application ID** and the **private key** — the code mints the token itself on every request.

---

## What changed in the code

| File | Change |
|---|---|
| `api/_enablebanking.js` | **New** — shared helpers: signs the RS256 JWT, makes authed calls, Supabase client. Not a route. |
| `api/ob-institutions.js` | Lists Enable Banking ASPSPs for a country (`GET /aspsps?country=GB`) for the bank picker. |
| `api/ob-auth-url.js` | Starts authorization (`POST /auth`) and returns the bank-consent URL. |
| `api/ob-callback.js` | Handles the `?code=&state=` redirect, exchanges the code for a session (`POST /sessions`), stores the linked account IDs. |
| `api/ob-pull.js` | Pulls transactions (`GET /accounts/{uid}/transactions`, paginated); runs on the daily cron and on-demand. |
| `api/ob-disconnect.js` | Deletes the Enable Banking session (`DELETE /sessions/{id}`). |
| `api/ob-status.js`, `api/ob-categorise.js`, `api/ob-confirm.js` | Unchanged (provider-agnostic). |
| `index.html` | Unchanged — the existing bank picker already passes the chosen bank through. |
| Database | `ob_connections` gained `session_id` + `authorization_id`; `token_expiry` made nullable; `account_ids` defaults to `{}`. Migration already applied. |
| `api/_gocardless.js` | **Removed.** |

---

## Step 1 — Create a free Enable Banking application

1. Go to **https://enablebanking.com/** and sign up (free).
2. Open the **Control Panel** and **create an application**.
   - Give it a name (e.g. "Reay Family Budget").
   - Choose the live/own-account option — Enable Banking calls this **Restricted Production**: it lets an individual connect *their own* bank accounts for free, without a commercial licence. (There's also a pure sandbox if you want to dry-run first.)
   - When you create the app it generates an **RSA key pair**. **Download the private key** (a `.pem` file) — you only get it once.
   - Note the **Application ID** shown for the app.
3. In the app settings, add the **redirect URL** (must match exactly):
   ```
   https://reay-family-budget.vercel.app/api/ob-callback
   ```
4. If you picked Restricted Production, add **your Lloyds account** to the app's allowed/whitelisted accounts (the consent screen later confirms it).

> If anything in the control panel is labelled differently, the things you must walk away with are: the **Application ID**, the **private key file**, the **redirect URL registered**, and (for live data) your **own account whitelisted**.

---

## Step 2 — Add three settings in Vercel

Vercel → project **reay-family-budget** → **Settings → Environment Variables**, environment **Production**:

| Variable | Value |
|---|---|
| `ENABLEBANKING_APP_ID` | the Application ID from Step 1 |
| `ENABLEBANKING_PRIVATE_KEY` | the whole private-key `.pem` file, including the BEGIN / END lines (one line with literal `\n` also works) |
| `CRON_SECRET` | a long random string (PowerShell command below) |

```powershell
-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | ForEach-Object {[char]$_})
```

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `ANTHROPIC_API_KEY` are already set. Type the secrets in yourself; never paste them into a chat.

---

## Step 3 — Redeploy

Settings only reach new deployments: Vercel → **Deployments** → latest → **⋯ → Redeploy** (or Claude Code redeploys for you).

---

## Step 4 — Connect Lloyds

1. App → **Banking** → **Connect a bank directly** → pick **Lloyds** → **Connect Bank**.
2. Approve read-only access at Lloyds. One consent should cover the current account and both Halifax cards.
3. You land back on the app; Banking shows **Lloyds connected**, the linked accounts and their balances.
4. Press **Pull now** for the first pull (after that it runs every morning at 6). The first pull starts three days before the newest line already imported from a CSV, and lines the CSV already brought in are matched (same amount, date within 2 days, each once) rather than stored twice.
5. Plan tab → each card → **Edit** → **Balance from the bank feed**: pick the matching card account. From then on every pull writes that card's balance.

What comes in: **transactions from the current account only**. Card accounts give their **balance** only; their purchases are not itemised, because the card payments already sit on the Credit Card Payments line (itemising cards would need that line to become a transfer: a separate decision).

---

## Good to know

- **Consent lasts ~90 days.** UK open banking rules require re-approval; the app tracks `consent_expiry`, flips the status to `expired`, and you just reconnect when prompted. The actual granted window is read back from Enable Banking and stored.
- **Rate limits.** Many banks allow about 4 background fetches per account per day; Pull now says so if the bank refuses. The daily cron uses one.
- **Amounts.** Enable Banking returns a positive amount plus a `credit_debit_indicator` (`DBIT`/`CRDT`). The code stores debits as negative and the app treats the absolute value as spend — matching the previous behaviour.
- **Security.** The on-demand pull (Pull now) only runs for the signed-in user (Supabase token); the cron uses CRON_SECRET. Consent starts with the signed-in user and a random state; the user id never travels in the URL.
- **AI model.** `api/ob-categorise.js` references a Claude model string. If categorisation errors on an unknown model, update that string to a current model.
- **Pricing caveat.** Enable Banking's free/Restricted Production tier is intended exactly for personal/own-account use; confirm the current limits during signup.
