# Reay Family Budget

- **Start every session by reading `HANDOFF.md`.** It holds the verified state, the prioritised backlog and the working conventions. Update it when you change the state.
- Matching Claude Desktop project: **Home**. Its chats read `DESKTOP_CONTEXT.md` live from this folder, so keep it current.
- When committing changes that affect how the app works, its features, or the budget structure, update `DESKTOP_CONTEXT.md` in the same commit, including its "last refreshed" date.
- Debit-order and utility data comes from the Home project's chats. When Jarryd brings that data here, load it into the budget (`budget_items` / `month_budgets`) and update `DESKTOP_CONTEXT.md`.
- Any change to `index.html` needs a `CACHE_NAME` bump in `sw.js`, or installed phone apps keep the old page.
- Secrets live only in Vercel environment variables. Never commit keys, passwords or connection strings; the repo on GitHub is public.
- Background detail: `CONTEXT.md` (app and schema), `FEATURES.md` (feature spec), `OPEN_BANKING_SETUP.md` (what Jarryd must do at Enable Banking and Vercel).
