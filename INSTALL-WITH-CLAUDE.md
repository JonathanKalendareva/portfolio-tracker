# Installing Portfolio Tracker with Claude Code

**If you are the person installing this:** open Claude Code in the folder where you want the app and say:

> Install https://github.com/JonathanKalendareva/portfolio-tracker for me. Clone it, then follow INSTALL-WITH-CLAUDE.md step by step.

Claude does the technical parts and stops when it needs you. These parts only you can do:

- create your own Plaid developer account and sign in to it
- ask Plaid for access to real banks (the free Trial plan)
- put your keys in place, by running one command in your own Terminal
- sign in to your banks, in Plaid's window
- turn on FileVault (disk encryption)

It takes no payment details. You start with made-up test banks, so nothing real is connected until
you have seen the app working.

---

# For Claude: instructions

You are installing a local personal finance app for the person you are talking to. Work through the
steps in order. Check each one before the next, and say in a sentence what you are about to do.
Steps marked **(person)** are theirs: tell them exactly what to do, then wait for them to say it is done.

## Rules

1. **Never ask for keys, secrets, tokens or passwords in the chat.** If one is pasted anyway, do not
   repeat it, and tell them to replace it in the Plaid Dashboard.
2. **Never read, print or search `.env`, `.env.*` or anything in `data/`.** They hold Plaid keys and
   bank data. To check the keys, use `plaid doctor`, which does not show them. To check that a file
   exists, use `ls`.
3. **Do not call the running app's `/api/` routes** once real banks are connected, or open its pages
   to read them. The figures are private.
4. **Do not sign in to Plaid or a bank for them,** accept terms, or fill in Plaid's forms.
5. **Do not run `plaid link`** with production keys. It makes a connection outside this app, and the
   Trial plan has only 10, which never come back.
6. Do not commit or push anything from this folder. `.env` and `data/` are ignored by git: leave it so.
7. Ask before installing anything (Homebrew, Node.js, the Plaid CLI, uv).

## Step 1. Check the computer

```bash
sw_vers -productVersion; node -v; git --version; brew --version; plaid --version
```

| Needed | For | If missing |
|---|---|---|
| macOS 12 or newer | The platform this is made for | Linux and Windows are untested. See "Not on a Mac" below |
| git | Getting the code | `xcode-select --install` **(person: a window opens)** |
| Homebrew | Installing the rest | **(person)** Follow <https://brew.sh>; it asks for their Mac password |
| Node.js 22 or newer | Running the app | `brew install node` |
| Plaid CLI | Writing the keys without showing them | `brew install plaid/plaid-cli/plaid` |

There is nothing to `npm install`: the app has no dependencies.

## Step 2. Get the code

Skip this if you are already inside the repository. Suggest a folder that is **not synced to a cloud**
(not iCloud Desktop or Documents, Dropbox or Google Drive), because bank data will be kept inside it.

```bash
git clone https://github.com/JonathanKalendareva/portfolio-tracker.git
cd portfolio-tracker
node --test                      # every test should pass
```

The tests use made-up data in temporary folders and need no keys.

## Step 3. Plaid account **(person)**

Plaid is the service that reads the banks. Everyone uses their own account and keys.

1. Sign up at <https://dashboard.plaid.com/signup> and confirm the email address. A personal project is fine.
2. In their own Terminal, run `plaid login` and sign in in the browser window that opens.

## Step 4. Start with test banks (Sandbox)

**(person)** In their own Terminal, in the `portfolio-tracker` folder:

```bash
plaid keys write --env sandbox --gitignore
```

This writes `.env` without showing the keys. If they would rather do it by hand: copy `.env.example`
to `.env`, open it in a text editor, and type in the Client ID and the Sandbox secret from
<https://dashboard.plaid.com/developers/keys>. They do that themselves, never through the chat.

Then you check and start it:

```bash
plaid doctor
git check-ignore .env data/      # must print both
node server.mjs                  # run this in the background
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:7979/ui/wada/   # 200
```

If port 7979 is taken, start it with `PORT=7980 node server.mjs`. The Dock app and
`Portfolio Tracker.command` always use 7979.

**(person)** Open <http://127.0.0.1:7979>, then **Accounts → Add a bank or brokerage**. Pick
**First Platypus Bank** and sign in with `user_good` / `pass_good` (code `1234` if asked). The top bar
says **Sandbox**. Have them look around and say whether every page opens.

## Step 5. Protect the disk **(person)**

Do this before any real bank. Plaid's data is kept as plain files that only their user can read, so
the disk must be encrypted: **System Settings → Privacy & Security → FileVault → Turn On**. They keep
the recovery key somewhere safe, not in the chat. You can check it with `fdesetup status`.

## Step 6. Ask for real banks **(person)**

1. Request the free **Trial plan** at <https://dashboard.plaid.com/trial-plan> (or with `plaid trial`).
   Plaid says approval usually takes under a minute. It is offered to new accounts in the US and Canada.
2. Before the first real bank, open
   <https://dashboard.plaid.com/link/data-transparency-v5>, choose a use case ("Track and manage your
   finances" fits), and press **Publish**. Without it, connecting can fail with "Something went wrong".

Tell them about the limit now: the Trial plan has **10 connections in total**. One sign-in at one bank
is one connection, however many accounts it has. **Removing one does not give it back.** If a
connection breaks later, use **Reconnect** on the Accounts page; do not add the bank again.

They do not need a paid plan. If they choose one later, Plaid bills by use, and asks for a company
profile and a security questionnaire.

## Step 7. Switch to the real keys

Stop the server you started. **(person)** In their own Terminal, in the same folder:

```bash
plaid keys write --env production --force --gitignore
```

The Sandbox keys are kept in `.env.bak`, which git also ignores. Start the server again as in step 4.
The **Sandbox** label should be gone from the top bar; ask them, do not look.

**(person)** Connect the banks from **Accounts → Add a bank or brokerage**, one at a time. Some banks
open their own sign-in in a pop-up, so pop-ups must be allowed for `127.0.0.1`. macOS may ask to let
`security` use the Keychain: that is the app storing the key that encrypts the bank connections.
The first import can take a few minutes.

## Step 8. The Dock app (optional, Mac only)

It needs the Swift compiler (`xcode-select --install`) and uv (`brew install uv`), which draws the icon.

```bash
tools/build-app.sh
```

This builds `Portfolio Tracker.app` and copies it to Applications, **replacing an app of that name**.
Stop the server you started, then have them open the app. It starts and stops the server by itself.
If the folder is moved later, run the script again. Without the Dock app, double-clicking
`Portfolio Tracker.command` does the same.

## Step 9. Finish

Tell them, in a few lines: how to open the app, that everything is in `data/` in this folder, that
**Accounts → Export** makes a copy, and that the keys and `data/` must never be shared. On **Net
worth** they can type in their income and say where their pay goes, to see savings rates, and on
**Spending → Set it up** they can choose the account and card for a budget; both stay in `data/` too. The
app also keeps daily copies in `data/backups/` (the last 30), on the same disk only. The rest is in [README.md](README.md).

## If something goes wrong

| What happens | What to do |
|---|---|
| "Plaid is not set up yet" | `.env` is missing or the server was not restarted. Run `plaid doctor`, then restart |
| `plaid keys write` says `.env` exists | Add `--force`; the old file is kept as `.env.bak` |
| A bank says "Something went wrong" | Check step 6, part 2. Then see <https://plaid.com/docs/link/troubleshooting/> |
| A bank is not in the list | Not every bank is on Plaid, and some need extra steps: <https://plaid.com/docs/link/oauth/> |
| "This connection's saved access cannot be opened" | The Keychain entry "Portfolio Tracker Plaid" is missing or locked. Unlock the Keychain and restart |
| The app says a file is damaged | Do not open or edit it. Quit the app, run `node tools/restore.mjs` to list the daily copies (it shows names and days only), and ask them which day to put back |
| Spending is empty after connecting | The first import is still running. Wait a few minutes and press refresh |

**Updating later:** stop the app, run `git pull`, run `node --test`, start it again. Rebuild the Dock app only if
`tools/` changed. `data/` and `.env` are not touched.

**Not on a Mac:** `node server.mjs` runs, but this is untested. The key that encrypts the bank
connections is kept in a file inside `data/` rather than the Keychain, there is no Dock app, and the
disk is encrypted with BitLocker (Windows) or LUKS (Linux). Plaid's documentation gives Homebrew as
the only way to install the CLI, so on Windows fill in `.env` by hand (step 4).

*The Plaid steps were checked against plaid.com's documentation on December 27, 2026. Plaid changes
its Dashboard: where it differs, follow Plaid.*
