# ADHD planner 2027

- App: https://adhdplanner-app.vercel.app
- Demo: https://adhdplanner-demo.vercel.app/?demo=1

**See what is safe to spend today, without doing the maths.**

ADHD planner 2027 is an original, mobile-first budgeting planner for adults who find
budgeting overwhelming, including people with ADHD. One calm number, plain
words, no guilt, no streaks. It is a proper deployable static web app: no
build step. Online there is a simple email/password account, but only
the credentials are stored on the server — the budget itself always
stays on the device. Two tiny serverless functions (`api/auth.js`,
`api/share.js`) are the whole backend; everything else runs locally.

## What it does

### Today
- One large **safe-to-spend** number until payday, with an animated ring
  showing what share of your balance is safe, a payday countdown with
  progress bar, and "today's gentle guide" per-day amount.
- Safe = balance − unpaid bills due before payday (overdue included) −
  planned savings not yet moved − minimum debt payments due − buffer.
- **What-if simulator**: slide a pretend spend and see the new safe number
  and per-day amount before you commit. Nothing is saved.
- Big **+ Spent** sheet with quick-amount keys, recent categories first, and
  friendly validation; **+ Income** for money actually received, with
  optional payday advance.
- Next 3 bills with a **Paid** button, an upcoming timeline (bills, debt
  minimums, payday, pause decisions), and **Undo** with a countdown toast
  after every action.

### Plan
- **Month at a glance**: month pills with a year stepper, KPI cards (income,
  spent, saved, debt paid, left to spend, current balance), planned-vs-actual
  paired bars with over/under labels, an allocation donut, and a notes box
  saved per month.
- **Envelopes**: Actual/Budgeted toggle that persists across months, income
  sources with expected vs received, category envelope cards (spent vs
  budget, remaining or over-by, near/over warnings, quick add-spend,
  expandable entries with edit/delete, inline budget editing), and new
  envelopes with icon and colour. Demo data seeds 19 categories.
- **Calendar**: full Monday-first month grid with prev/next/today, coloured
  dots for bills/income/savings/debt, an upcoming list, tap a day to add an
  entry, tap an entry to edit/delete, repeat options, and paid/done toggles
  that apply the money once.
- Pay frequency (weekly / every 2 weeks / monthly / irregular), buffer
  presets, balance and payday editing.
- Bills with weekly, biweekly, monthly, or yearly recurrence — paying one
  auto-creates the next occurrence. Edit or delete any bill.
- Category donut chart, budget vs actual with icons and colours, a 7-day
  spending chart, and a 14-day bill calendar strip.
- **Budget templates** (Gentle starter, Balanced, Focused saving) set
  category limits from monthly income in one tap.
- Monthly rollover and month snapshots. Bill reminders as `.ics`.

### Goals
- **Everyday goals** (not about money): title, optional target date, note,
  and a status pill cycling Not started → In progress → Done, with counts
  and confirmed delete.
- Savings funds with progress rings, icon/colour pickers, a contribution
  planner ("about N pay periods to go"), "needed per month" to hit a target
  date, planned moves, free-form transfers, and per-fund contribution
  history with delete. Header totals across all funds.
- Debt payoff in highest-interest or smallest-balance order with a
  **Focus first** marker, icon/colour pickers, payment history with delete,
  header totals, and a **projection simulator**: months to clear and interest saved as you slide
  an extra monthly amount.
- **Pause list**: park a non-essential purchase for 24 hours with a live
  countdown, then answer "Still want it?" — buy, wait another day, or let
  it go with a kind message.

### More
- **Setup**: currency picker (36 currencies with symbols), starting balance,
  envelope rollover toggle with a plain explanation, and an illustrated
  **How ADHD planner 2027 works** guide (also linked from onboarding).
- **Track anything in one dialog**: Spending, Debt payment, Savings, or
  Income, with the category list adapting to the type and remaining/target
  context shown inline, plus note, date, and a monthly-repeat flag.
- **Insights**: biggest category, average per day, bills covered, saved
  total, income this month.
- Searchable, filterable history with month pills, entry/total/average
  stats, and edit/delete on every entry (balance adjusts automatically).
- **Yearly review** with a year stepper, KPI cards, 12-month
  income-vs-spending bars, a month-by-month table with net, and top
  categories ranked with bars.
- JSON backup export/import with gentle reminders, **CSV history export**,
  a print-friendly summary, erase-everything with confirmation, and
  **yearly archive** (snapshot the year, reset monthly figures, keep
  savings/debt/goals).
- Settings: currency, six preset colour themes (incl. Soft pink) plus a custom accent and a
  night-mode toggle (all apply instantly), light/dark/system, pay
  frequency, irregular income mode, celebrations, rollover, Etsy link.
- Install help, offline indicator, update-available notice, and desktop
  keyboard shortcuts (`N` spend, `I` income, `1`–`4` tabs, `?` help).

### Calm by design
Soothing cozy theme, one main action per screen, four tabs only
(**Today, Plan, Goals, More**), 16px+ body text, large tap targets, good
contrast, meaning never by colour alone, screen-reader labels and live
announcements, reduced-motion support, and a clean 360px layout.
**Catch Me Up** lets you enter today's real balance after missed days; the
difference is labelled "untracked". No guilt.

## Demo link (15 free changes)

Add `?demo=1` to the site address — for example
`https://YOUR-SITE/?demo=1` — to open the demo: sample numbers in their own
separate space, clearly labelled, with **15 free changes on every fresh
page load** — first open, reload and each new tab all start again at 15,
whoever opens it. Only navbar/section
navigation and closing/dismissing a popup, sheet or section are free; every
other button/toggle click counts
once, including view switches, colour palette and
light/dark/system. Typing and scrolling are free. The banner shows how
many are left. At zero, all non-navbar controls are disabled, navbar/section
navigation still lets visitors view sections, and a popup says: "You have
reached the free limit. Kindly purchase from our store to access all
features and the whole app." (with a purchase button if `ETSY_LINK` is
set). Within one open page the counter only counts down; resetting the
sample numbers there does not refill it. Reloading or opening a new tab
starts again at 15. `?demo=1&reset=1` additionally reseeds the sample
numbers. The full version is unlimited.
More > Demo shows a copyable demo link.

## Accounts (online) — credentials only, budget stays local

Online, ADHD planner 2027 opens with a friendly login/register screen
(`api/auth.js`, same KV store as short links). **Only credentials are
stored in the database**: email, optional name, and a salted scrypt
password hash (never the plain password). Sessions are a random token
in an HttpOnly cookie, remembered for 180 days and renewed on every visit (log in once per device); failed logins are rate-limited
(10 tries / 15 minutes). A login only works for an account that was
registered; wrong email/password gets one generic message.

The budget is **never uploaded**. It stays in the user's private local
JSON/IndexedDB on their device, in a per-account space (`acct-…`
derived from the email), so two accounts on one browser never mix.
A newly-created account always starts completely zero/empty in its own
account space — balance, buffer, income, envelope limits and every list
are zero/empty, and demo or other local numbers are not copied in.
For an existing account logging in on a device that already has
non-demo numbers, those numbers are copied into its empty account
space once, so nothing is lost; existing account data is never wiped. Account email + Log out are in
the sidebar and **More > Share access & backup > Your account**.

Exceptions, plainly: the **demo** (`?demo=1`) is never gated; a
**shared-budget link** opens for the recipient without an account; the
**offline file copy has no login at all** — it just opens. If the login
service is unreachable or not set up (`501 storage_not_configured`),
the gate offers **"Continue without account on this device"** so nobody
is locked out of their own numbers. Forgotten password: every account gets
a **recovery code** (shown once at sign-up, only its hash stored);
"Forgot password?" on the login screen takes email + code + new
password, rotates the code, and kills old sessions. Logged-in users can
generate a new code in **More > Your account** (current password
required) — older accounts without a code get one that way. There is
still **no password-reset email**: lost password *and* lost
code means the account cannot be recovered, and the app says so.
Setup is the same KV
store as short links below; no extra step once that is connected.

Sign-up is direct (name/email/password -> account + recovery code);
no email verification code is sent and no email service is needed.
Strict email format is checked, likely spelling typos are flagged
before submitting, and disposable/temporary domains are refused.

## Personal links (per-customer isolation)

Each customer can have their own link: `https://YOUR-SITE/?space=pc-…`.
**More > Your personal link** generates one with a copy button. Every space
uses its own database and storage keys in that browser, so one customer's
entries can never appear in another customer's space — and since there is
no shared database for entries, entries never leave the customer's
device (except a short share link the customer creates on purpose). Data is per browser/device (the link separates spaces, it does not
sync them), so backups are how customers move devices. Seller guidance,
including honest limits, is in [docs/CUSTOMER-ACCESS.md](docs/CUSTOMER-ACCESS.md).

## Share access: short link + private long link

**More > Share access & backup > Share access** gives any person access to
see and analyse a budget snapshot, without bank details (there are none):

- **Short link** — `https://YOUR-SITE/?s=AbCd1234`. The snapshot is stored
  by the `api/share.js` serverless function in Vercel KV / Upstash Redis
  for **30 days**, then deleted. Anyone with the link can view it.
- **Private long link** — the snapshot rides in the URL fragment
  (`#share=…`, ~6,100 characters for a demo-sized budget). It never leaves
  the device and nothing is stored on a server. This is also the automatic
  fallback when the backend is not set up, the user is offline, or the
  offline file copy is used.

Either way the recipient opens the snapshot in its own separate space
(their numbers are never overwritten), or copies it in with a warning.
It is a snapshot, not live sync.

### One-time setup for short links (Vercel)

1. Open the **payclear** project in the Vercel dashboard.
2. **Storage > Create Database > KV** (Upstash Redis) — or create an
   Upstash Redis database at upstash.com and use its REST credentials.
3. **Connect** the store to the payclear project. Vercel adds the
   environment variables automatically: `KV_REST_API_URL` and
   `KV_REST_API_TOKEN` (for Upstash directly: `UPSTASH_REDIS_REST_URL`
   and `UPSTASH_REDIS_REST_TOKEN`).
4. **Redeploy** the project (Deployments > ⋯ > Redeploy, or push a commit).

Until that is done, `/api/share` returns `501 storage_not_configured` and
the app quietly offers the private long link instead — nothing breaks.

## Offline copy (zip)

```bash
node tools/build-offline.mjs
```

produces `dist-offline/ADHD-planner.html` (the whole app in one file —
double-click to open, no server, no install), `dist-offline/adhd-planner-offline.zip`
(that file plus `START-HERE.txt` setup instructions), and refreshes
`offline/ADHD-planner.html` in the repo for direct download. Rebuild after any
app change so the offline copy stays current.

## Privacy

No bank connection, no analytics. Online, only login details (email +
salted password hash) are stored on the server; budget data is stored
on the device in IndexedDB (integer minor units, so no rounding
drift), namespaced per account/personal space, and is never uploaded —
except a short share-link snapshot the user creates on purpose
(30 days, then deleted). Export a JSON backup from **More**; ADHD planner 2027
reminds you gently when one is due.

## Run locally

No build step. Any static file server works:

```bash
cd payclear
python3 -m http.server 8000
# open http://localhost:8000
```

A server (or HTTPS) is needed for the service worker and install prompt.
For a no-server copy, use the single-file offline build above instead of
opening `index.html` as a file. After the first load the app works fully offline and can be
installed as a PWA (home-screen shortcuts for Spent, Income, and Plan are
included in the manifest).

## Tests

```bash
TZ=Asia/Karachi node tests/run-tests.mjs
```

63 checks: the acceptance maths (1000 balance, 400 bills, 100 savings, 50
debt minimum, 50 buffer, 10 days → safe 400, 40/day; expense 25 → 375,
37.50/day; paying the 400 bill → balance 575, safe stays 375), overdue
bills, negative results, Catch Me Up, backup restore, debt order, `.ics`
export, plus v2 logic: what-if, income/payday advance, savings transfers,
edit/delete transactions, recurring bills, debt projection, goal planner,
timeline/weekly/insights, history filter and CSV, budget templates,
validation, pause countdown, the demo safe number, v3 month/envelope/
calendar/yearly/archive logic, v4 demo-change counter, space-id
sanitization, per-space storage isolation, personal/demo links, share
links (encode/decode, short-link API with a fake KV), and accounts
(validation, gate decision, per-account space, register/duplicate/
login/me/logout/rate-limit with a fake KV, password never stored plain).

## Deploy

Static site, no build command, output directory = this folder.

- **Vercel**: import the GitHub repo, framework preset "Other", no build
  command, output directory `.` (or the repo root if this folder is the
  root). `vercel.json` is included. Every push to the production branch
  redeploys automatically once the project is linked.
- **GitHub Pages / Netlify**: publish this folder as-is.

Nothing is published until the owner approves.

## Etsy link

Demo mode can show an Etsy shop link. It is intentionally blank: set
`ETSY_LINK` in `calc.js`, or paste the real link in **More → Settings**.
No placeholder URL is invented.

## Notes

ADHD planner 2027 is a planning tool, not financial or medical advice. Demo mode is
clearly labelled sample data with a reset button.
