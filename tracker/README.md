# 💸 Payment tracker

**Open it:** https://tangbryan.github.io/btang-ryu-smay-winter-trip/tracker/

[← back to README](../README.md) · [budget](../budget.md)

A shared "who owes who" page for btang, ryu and smay. It works on a phone, so you can log a
bill at the table.

## Using it

1. **First time only:** tap **Connect** and paste a GitHub token (the dialog walks you
   through it: a classic token with the `public_repo` scope, set to expire after the trip).
   The token stays in your browser. Anyone with the link can *view* the page without one.
2. **Someone paid for something shared?** Tap **＋ Add**. Enter what it was, the amount and
   currency (THB / VND / USD), who paid, and who it's split between:
   - **Evenly** among whoever you tick. Untick people who weren't there, like smay for
     the Jan 1–2 Bangkok nights.
   - **Custom amounts** when people had different things. They must add up to the total.
3. **Settle up** shows the fewest transfers that make everyone square. After you pay
   someone back, tap **Record payment** so the balances update.

## How it works

- The data is [`expenses.json`](expenses.json) in this folder. Every add, edit or delete is
  a commit made with *your* token, so the
  [commit history](https://github.com/tangbryan/btang-ryu-smay-winter-trip/commits/main/tracker/expenses.json)
  shows who changed what and when. To undo a mistake, revert the commit.
- If two people save at the same moment, the page re-reads the latest file and applies
  your change on top. Nothing gets overwritten.
- Everything is converted to **USD** for balances. Each entry stores its own exchange rate,
  so changing the default rates (footer → *Default exchange rates*) never changes past
  entries. For card charges, use the rate from your statement if you want it exact.
- Balances: **paid for group** is what you've fronted, **trip cost so far** is your share
  of everything, and the difference (after settle-up payments) is what you're owed or owe.

## Development

Plain HTML, CSS and ES modules. No build step.

```
tracker/
├── index.html
├── styles.css
├── expenses.json     the ledger: the only source of truth
├── js/
│   ├── ledger.js     pure money logic (splits, balances, settle-up, validation)
│   ├── github.js     read/write expenses.json through the GitHub Contents API
│   └── app.js        UI
└── test/ledger.test.mjs
```

Run the tests from the repo root with `npm test` (Node 20+, no dependencies).
GitHub Pages serves the `main` branch from the repo root.
