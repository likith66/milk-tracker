# Milk tracker

Log the milk you take from the local farm, see what you owe, and get a 10 pm reminder. A Google Sheet holds the data, a page on GitHub Pages shows it, and GitHub Actions sends the reminder and fills in days you skipped.

```
Google Sheet <--> Apps Script (JSON API, passphrase) <--> GitHub Pages page
                       ^
                       +-- GitHub Actions: 10 pm reminder (browser push) and midnight auto-fill
```

No server and no LLM. The notification text is hardcoded in `apps-script/Code.gs`.

## How it behaves

- **One tap a day.** The page opens on today with three buttons: **Took my usual 1 L**, **No milk** and **More or less…** (a +/− stepper, quick amounts, or a typed number). No milk is a button, so you never type a 0.
- **Fast saves.** Tapping Save closes the pop-up at once and updates the day on screen. The sheet is updated in the background, in the order you made the changes. If a save fails, the day goes back to what it was and a message says so.
- **Views.** A month **Calendar** (tap any day to change it), a **Days** list, a **Months** summary and **Money** (price and payments). The first screen is always today, full height; scroll or tap a tab for the rest. While the sheet loads, the glass on the first screen fills and empties.
- **Auto-fill.** Any day you did not log is filled with your usual amount just after midnight. So you only act on days that differ. The page also fills missed days whenever it opens, in case a scheduled job runs late.
- **Price.** Asked once, on first run. Later, **Money > Change price** takes a new price that starts next month, this month, or on a date you pick. Each day is charged at the price in force that day, so a mid-month change is exact.
- **What you owe.** The top card shows the bill for last month, including anything left over or paid ahead from before. Record each payment against the month it is for; the difference carries into the next bill. From the 5th, the page nudges you to record last month's payment, and on the 5th and 6th the 10 pm reminder mentions it too if it is still missing.
- **Editing the past.** Every day can be edited. Changing a day from an earlier month, or more than 7 days ago, first asks "Change an older entry?".
- **Reminder.** At 10 pm IST a push notification asks you to log today. If you already logged today, it stays quiet.

## Sheet tabs (created for you)

| Tab | Columns |
|---|---|
| `Entries` | Date, Liters, Source (`manual` or `auto`), UpdatedAt |
| `Prices` | EffectiveFrom, PricePerLiter |
| `Payments` | ID, PaidOn, ForMonth, Amount, Note |
| `Settings` | Key, Value (`defaultLiters`, `startDate`) |
| `Subscriptions` | browsers that get the reminder |

You can fix anything by hand in the sheet. Dates are plain text like `2026-12-06`; months look like `2026-12`.

## Setup (about 20 minutes)

### 1. The sheet and the backend

1. Create a new Google Sheet. Open **Extensions > Apps Script**.
2. Replace the contents of `Code.gs` with `apps-script/Code.gs` from this repo.
3. In **Project Settings**, tick **Show "appsscript.json" manifest file** and paste in `apps-script/appsscript.json` (it sets the time zone to Asia/Kolkata).
4. In **Project Settings > Script properties**, add `APP_KEY` with a long passphrase of your own (20+ characters). The page asks for it once per browser.
5. Reload the sheet. A **Milk** menu appears. Choose **Milk > Set up tabs** and approve the permissions.
6. **Deploy > New deployment > Web app.** Execute as **Me**, access **Anyone**. Copy the web app URL.
7. Optional backup: **Milk > Install midnight auto-fill trigger**.

### 2. The page

1. Put the URL in `web/config.js` as `apiUrl` and push.
2. In the repo, **Settings > Pages > Source: GitHub Actions**. The workflow in `.github/workflows/pages.yml` runs the tests and publishes `web/`.
3. Open `https://likith66.github.io/milk-tracker/`, enter your passphrase, and fill in the first-run form (price per liter, usual amount, start date).

Without `apiUrl`, the page runs in demo mode and keeps data in your browser only, so you can try it first. Open `web/index.html` directly.

**Demo with sample data, on the live site.** On the passphrase screen, tap **Try the demo**, or add `?demo` to the address (for example `https://likith66.github.io/milk-tracker/?demo`). You get a month and a bit of sample entries, an upcoming price change and a payment, all kept in that browser tab. Nothing is sent to your sheet. **Exit demo** (top of the page) takes you back to the passphrase screen.

### 3. Reminders and auto-fill (GitHub Actions)

Add two secrets under **Settings > Secrets and variables > Actions**:

- `APP_KEY`: the same passphrase as the `APP_KEY` script property.
- `VAPID_PRIVATE_KEY`: the private half of the push key pair whose public half is already in `web/config.js`. It was generated for this repo and given to you separately; to make a new pair, run `npx web-push generate-vapid-keys`, put the public key in `config.js` and the private key in the secret.

Then:

1. Update `Code.gs` in Apps Script whenever it changes, with **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**, so the URL stays the same.
2. Open the page in each browser or phone that should be reminded and tap **Get 10 pm reminders**.
3. Check it: **Actions > Milk reminder > Run workflow**, tick **Send a test notification**.
4. Check auto-fill: **Actions > Midnight auto-fill > Run workflow**.

Schedules (IST): the reminder job starts at 21:50 and waits until 22:00, with a 22:20 backup that sends nothing if the first worked or you already logged. Auto-fill runs at 00:05 and 01:05; running twice is harmless.

**GitHub's schedule can run hours late.** It has started jobs 12 hours late on a quiet repository. The reminder job therefore only sends when it starts between 21:40 and midnight IST, and the sheet script refuses to send an automatic reminder before 21:00. A late run does nothing, and a missed evening is better than a 10 am "log today's milk". The auto-fill job is fine being late, because the page also fills missed days when it opens.

**Optional backup that starts the job right at 10 pm.** Apps Script's own timer is more punctual than GitHub's. Add two script properties (**Project Settings > Script properties**):

| Property | Value |
|---|---|
| `GH_REPO` | `likith66/milk-tracker` |
| `GH_TOKEN` | A fine-grained token for this repository only, with **Actions: Read and write** (create it at GitHub **Settings > Developer settings > Personal access tokens > Fine-grained tokens**) |

Then, in the sheet, choose **Milk > Install daily triggers**. A trigger at about 22:00 asks GitHub to run the reminder job. It does nothing if tonight's reminder already went out or you already logged. After updating `Code.gs` and `appsscript.json` (the manifest gained a permission), redeploy and approve the new permission once.

Where the reminder works with the browser closed: **Android** yes; **Windows and Mac** while Chrome is running in the background; **iPhone** only after adding the page to the Home Screen and turning reminders on from there.

The repository is public, so the jobs log only counts, never amounts or subscription details.

## Security notes

- The web app URL is not secret, so the passphrase is what protects your data. Every request needs it. After 20 wrong attempts the API pauses for 10 minutes.
- The passphrase is stored in your browser's local storage on that device. **Settings > Forget the passphrase** removes it.
- The page sets `noindex`, but a public GitHub Pages site is still reachable by anyone with the link. It shows nothing without the passphrase.
- Notes and other text are stored as plain text, so a value like `=HYPERLINK(...)` is never run as a formula.

## Tests

```
node --test "test/*.test.js"
```

`calc.test.js` covers prices by date, month totals, carry-over and the older-entry rule. `code.test.js` runs `Code.gs` against a fake sheet: passphrase, first-run setup, auto-fill, editing, prices, payments and the reminder.

## Layout

```
apps-script/  Code.gs, appsscript.json   (pasted into the sheet's Apps Script project)
web/          index.html, styles.css, app.js, calc.js, demo.js, config.js, sw.js, manifest, icons   (GitHub Pages)
scripts/      send-push.mjs, autofill.mjs, lib.mjs   (run by the workflows)
test/         node tests
.github/      Pages deploy, 10 pm reminder and midnight auto-fill workflows
```
