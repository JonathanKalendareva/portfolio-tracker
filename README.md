# Portfolio Tracker

A personal finance app that runs on your own computer. It brings your bank, card, loan and
brokerage accounts in through [Plaid](https://plaid.com), keeps a hand-made list of subscriptions
and bills, and tracks physical precious metals (gold, silver, platinum, palladium) at today's spot
price. Everything is stored in a folder on your machine; nothing is sent to anyone but Plaid and
two free price sources.

Views: **Net worth** (with a history line, rebuilt back to two years from your records, and your
savings rates), **Spending** by category, with a budget for your card's current cycle, **Investments** (retirement and the rest), **Debts**, **Subscriptions**,
**Gold** and **Purchases** (your metals), and **Accounts** (connections and exports).

No install step and no dependencies: one Node.js server and plain web pages.

![Net worth: the total, a year of history and the split into cash, investments, gold and debts](docs/screenshots/networth.png)

<details>
<summary>More screenshots (Plaid's Sandbox test bank and made-up data)</summary>

![Spending: what is left to spend this card cycle, then the month by category with a searchable list](docs/screenshots/spending.png)
![Investments: holdings with cost basis and gain, split into retirement and the rest](docs/screenshots/investments.png)
![Subscriptions and bills on a five-week calendar](docs/screenshots/subscriptions.png)
![Gold: melt value, what was paid, and gain against the spot price on each purchase day](docs/screenshots/gold.png)

</details>

> **Built for macOS.** It is made and tested on a Mac: the Keychain keeps the key that encrypts
> your Plaid tokens, and there is an optional Dock app. It also runs on Linux and Windows with a
> key file in place of the Keychain and no Dock app, but those are untested.

> **You bring your own Plaid account.** This repository is software, not a service: each person
> who runs it signs up with Plaid, uses their own keys, and is Plaid's customer under Plaid's terms.
> The app talks only to the Plaid account whose keys you give it.

> **Let Claude install it.** If you use Claude Code, tell it: *"Install
> https://github.com/JonathanKalendareva/portfolio-tracker for me. Clone it, then follow
> INSTALL-WITH-CLAUDE.md step by step."* [The directions](INSTALL-WITH-CLAUDE.md) say what it does and what only you can do.

---

## Requirements

- **Node.js 22 or newer** (the Plaid side needs 21.7+ for `process.loadEnvFile`). Check with `node -v`.
- **macOS** is the main platform: Plaid's access tokens are encrypted with a key kept in your
  Keychain, and there is an optional Dock app. On Linux or Windows the key is kept in a file inside
  `data/` instead (readable by your user only) and you start the server by hand.
- A free **Plaid developer account**.

## 1. Get the code

```bash
git clone https://github.com/JonathanKalendareva/portfolio-tracker.git
cd portfolio-tracker
```

## 2. Set up Plaid (Sandbox first)

Sandbox is Plaid's free test environment with made-up banks. Start there: it shows every screen
of the app with test data before you connect anything real.

1. **Sign up** at <https://dashboard.plaid.com/signup>. A personal account is fine.
2. **Install the Plaid CLI and sign in** (macOS, with Homebrew):

   ```bash
   brew install plaid/plaid-cli/plaid
   plaid login
   ```

   `plaid login` opens your browser to sign in to the Dashboard.
3. **Write your Sandbox keys** into a `.env` file in this folder:

   ```bash
   plaid keys write --env sandbox --gitignore
   ```

   This creates `.env` with `PLAID_CLIENT_ID`, `PLAID_SECRET` and `PLAID_ENV=sandbox`, readable
   only by you, and makes sure git ignores it. **Never commit `.env`, paste it into a chat, or
   share it.** `plaid doctor` checks that everything is in place without showing the keys.
4. **Start the app** and open it:

   ```bash
   AUTO_STOP=1 node server.mjs
   ```

   Then go to <http://127.0.0.1:7979>. (Without `AUTO_STOP=1` the server keeps running until you
   stop it with Ctrl-C; with it, it stops a few seconds after the last tab is closed.)
5. **Connect a test bank:** Accounts → **Add a bank or brokerage**, pick any bank, and sign in with
   username `user_good`, password `pass_good`. The top bar shows **Sandbox** while it is on.

## 3. Connect your real accounts (Production)

When you are happy with Sandbox:

1. **Request the Trial plan** at <https://dashboard.plaid.com/trial-plan> (or run `plaid trial`). It is
   free, meant for hobby projects, offered to new accounts in the US and Canada, and usually approved within
   a minute. It gives **10 real connections** and includes Transactions, Investments and Liabilities.
   (Paid plans have no such limit, are billed by use, and ask for a company profile and a security
   questionnaire.)
2. **Choose a use case for Link** at <https://dashboard.plaid.com/link/data-transparency-v5> ("Track
   and manage your finances" fits) and press Publish. Without one, connecting a real bank can fail.
3. **Write the production keys** (this replaces `.env`, keeping the old one as `.env.bak`):

   ```bash
   plaid keys write --env production --force --gitignore
   ```

4. Restart the app and connect your institutions from **Accounts**. Allow pop-ups for 127.0.0.1: some
   banks open their own sign-in in one.

**Choose connections with care.** One sign-in at one bank is one *connection*, however many
accounts it holds. Disconnecting one does **not** give the slot back, and signing in to the same
login again uses another. A connection that stops working (a changed password) is fixed with
**Reconnect**, which keeps the same connection. Sandbox and production data are kept in separate
folders and never mix.

## Running it day to day

- **By hand:** `AUTO_STOP=1 node server.mjs`, then <http://127.0.0.1:7979>.
- **Double-click (macOS):** `Portfolio Tracker.command` starts the server and opens the browser.
- **Dock app (macOS, optional):** `tools/build-app.sh` builds `Portfolio Tracker.app` for this
  folder and copies it to Applications. It needs the Swift compiler (`xcode-select --install`) and
  [uv](https://docs.astral.sh/uv/) (for the icon). If you move the folder, run it again.

The app asks Plaid for fresh data when it opens (if the last refresh is over 15 minutes old) and
when you press Refresh. There are no webhooks and nothing runs in the background: the server listens
on 127.0.0.1 only and is not reachable from other machines.

## Where your data lives

Everything is in `data/` (git ignores it):

| Path | Holds |
|---|---|
| `data/plaid-sandbox/`, `data/plaid-production/` | What Plaid sent: accounts, transactions, holdings, debts, the net-worth history |
| `data/stack.json` | Your metals |
| `data/subscriptions.json` | Your subscriptions and bills |
| `data/income.json` | Your pre-tax income, 401(k) percent and where your pay goes, if you type them in |
| `data/settings.json` | Palette, theme and motion choices, the order of your accounts, and which accounts your budget uses |
| `data/backups/` | Copies by day (see below) |
| `data/spot-cache.json`, `data/spot-history.json` | Prices already looked up |

**Accounts → Export** downloads transactions, holdings, accounts, debts or net-worth history as CSV
or JSON. Disconnecting an institution deletes its data from the app, so export first if you want it.

### Daily copies, and putting one back

The first time you use the app each day, it copies your bank connections, net-worth history,
subscriptions and income into `data/backups/`, readable by your user only. It keeps the newest 30 of
each. An empty or damaged file never makes a copy. Your metals are copied before each day's first change.

To put one back, quit the app, then list the copies by name and day:

```bash
node tools/restore.mjs
```

and name the one you want:

```bash
node tools/restore.mjs subscriptions 2026-12-27
```

The file it replaces is kept beside it, renamed. The copies are on the same disk as the rest: they help
with a damaged file or a mistake, not with a lost or broken computer. A copied bank connection works only
with the key on this computer, and not once that bank was disconnected.

If a file is damaged, the app sets it aside as `<name>.damaged-<time>` and starts without it where it
can. For your bank connections, metals, subscriptions and income it says so and leaves the file alone,
so you can put a copy back.

## Using this responsibly

You are the Plaid developer for your own copy, so Plaid's
[Developer Policy](https://plaid.com/developer-policy/) applies to you:

- **Keep your keys to yourself.** Never commit, publish or share your Client ID, secret or `.env`.
- **Use it for your own accounts.** Don't host it for other people or let others use your Plaid
  account; anyone else who wants it should run their own copy with their own keys.
- **Encrypt your disk** (see below). Plaid requires stored financial data to be encrypted.

## Privacy and security

- The server binds to **127.0.0.1** only. Pages are served with a strict Content-Security-Policy
  that lets them talk to this server and nothing else.
- Plaid's script runs on **one page only** (`ui/connect/`), the page that opens Plaid's window.
  You sign in to your bank in Plaid's window; the app never sees your bank password.
- **Access tokens** are encrypted (AES-256-GCM). On macOS the key is in your Keychain under
  "Portfolio Tracker Plaid"; elsewhere it is a file in `data/` readable by your user only. No page
  or API answer ever carries a token.
- **Turn on full-disk encryption.** The app encrypts the access tokens, but what Plaid sends
  (accounts, transactions, holdings) is kept in `data/` as plain files readable only by your user.
  Full-disk encryption covers them: on macOS turn on **FileVault** (System Settings → Privacy &
  Security → FileVault); on Windows BitLocker or Device Encryption; on Linux LUKS.
- Nothing can move money: the app asks for no transfer, payment or account-number products.
- Outside Plaid, two requests leave your machine: the live metal spot price
  (`api.gold-api.com`) and past daily prices (the free
  [Currency API](https://github.com/fawazahmed0/exchange-api)). They name a metal and a date, nothing about you.

## How the numbers are made

- **Net worth** = cash + investments + metals at melt − cards and loans. The app saves one value a
  day while you use it; days before that are **rebuilt** (drawn dashed): cash and cards from your
  transactions, metals from past prices, investments and loans as estimates. Click a day on the
  chart to see what moved.
- **Spending** leaves out transfers between your own accounts, card payments, money borrowed and
  income (shown apart). Where a card issuer sends cardholder names, a **Whose** filter splits
  spending by cardholder.
  Groceries and Fitness are pulled out of Plaid's wider categories, and a charge of something on your
  Subscriptions page is labelled Subscription or Bill.
- **Budget** (Spending → Set it up): choose the account that pays your cards and your main card. What
  is left = that account's balance − what you owe on your cards − subscriptions still to come before the
  main card's next statement. The bar shows the part you can spend freely; subscriptions are set aside
  in a box of their own. The next statement is taken to close on the same day of the month as the last.
  A card you pay from another account can have a second budget.
- **Savings rates** (Net worth) come from where your pay goes, not from what you spend. You type in your
  pre-tax income (hidden until you press Show) and 401(k) percent, and under Edit say what percent of
  your take-home pay goes to each account and whether it is saved or pays your cards. The app finds your
  paychecks by itself. After a raise, type in the new income: the dollars are estimated from your last
  paychecks until the new ones come.
- **Your own order:** on Accounts, press and hold a bank or an account until it lifts, then drag it (by
  keyboard: Tab to it, then Alt and an arrow). Investments follows the same order.
- **Cash funds:** SGOV (0-3 month Treasury bills) is counted as cash, not as an investment. To treat
  another fund the same way, add its ticker to `CASH_TICKERS` in `shared/finance.js`.
- **Metals:** melt = fine ounces × spot now; gain = fine ounces × (spot now − spot on the day you
  bought); "over spot" = what you paid above the metal's worth that day. A purchase marked as a
  gift counts in the melt value but not in what you paid. Import accepts this app's export or a
  MyOunces backup.

## Settings

Environment variables the server reads (all optional):

| Variable | Default | Does |
|---|---|---|
| `PORT` | `7979` | The port on 127.0.0.1 |
| `DATA_DIR` | `./data` | Where data is kept |
| `AUTO_STOP` | off | `1`: stop a few seconds after the last tab closes |
| `PLAID_ENV_FILE` | `.env` | Another key file, e.g. a Sandbox one for testing |
| `PLAID_KEY_SOURCE` | Keychain on macOS | `file`: keep the token key in a file in `DATA_DIR` |

To try the app without touching your real data, run a second copy on another port with an empty
folder and Sandbox keys (after switching to production, rename the `.env.bak` the CLI kept to
`.env.sandbox`):

```bash
PORT=7981 PLAID_ENV_FILE=.env.sandbox PLAID_KEY_SOURCE=file DATA_DIR=/tmp/pt-test node server.mjs
```

**Settings** in the app's top bar picks one of eight colour palettes (from Sanzo Wada's
combinations), light or dark, and how much motion. `node tools/check-palettes.mjs` checks every
palette's contrast.

## Project layout

| Path | Holds |
|---|---|
| `server.mjs` | The server: static files, the metals API, spot prices |
| `plaid.mjs` | Everything that talks to Plaid, and the `/api/plaid/*` and `/api/finance*` routes |
| `subscriptions.mjs` | The subscriptions API |
| `income.mjs` | The pre-tax income and pay split API |
| `files.mjs` | How files in `data/` are written, read and copied each day |
| `shared/` | The maths, shared by server and pages (`core.js` metals, `finance.js` money, `budget.js` the budget, `paychecks.js` and `income.js` savings rates, `subscriptions.js`) |
| `ui/wada/` | The app's pages: they only draw |
| `ui/connect/` | The page that opens Plaid's window |
| `tools/` | The Dock app builder, the palette checker, a command-line backup importer, putting back a daily copy |
| `tests/` | The automatic tests |

## Tests

```bash
node --test
```

They use made-up data in temporary folders. They read neither `data/` nor your keys, and nothing
reaches Plaid. Run them after changing the code.

## Updating

Quit the app, then:

```bash
git pull
```

and start it again. `data/` and `.env` are not touched. If `tools/` changed and you use the Dock app, run
`tools/build-app.sh` again.

## License

MIT: see [LICENSE](LICENSE). Not financial advice; the figures are only as good as what your
institutions send.
