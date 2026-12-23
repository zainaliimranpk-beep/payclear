# PayClear

**See what is safe to spend today, without doing the maths.**

PayClear is an original, mobile-first budgeting web app for adults who find
budgeting overwhelming, including people with ADHD. One calm number, plain
words, no guilt.

## What it does

- One large **safe-to-spend** number until payday, with a per-day amount and a
  "How was this calculated?" breakdown.
- Safe = balance − unpaid bills due before payday (overdue included) −
  planned savings not yet moved − minimum debt payments due − buffer.
- Four tabs only: **Today, Plan, Goals, More**.
- Big **+ Spent** button, next 3 bills with a **Paid** button, and **Undo**
  after every action.
- **Pause list**: park a non-essential purchase for 24 hours, then get asked
  "Still want it?"
- **Catch Me Up**: enter today's real balance; the difference is labelled
  "untracked". No guilt, no streaks.
- Categories with limits, budget vs actual, a simple spending chart, monthly
  rollover, savings funds, debt payoff (highest interest or smallest balance
  first), history, and a yearly view.
- Bill reminders as a calendar file (`.ics`).
- Irregular income mode: plan only with money already received.
- Demo mode with clearly labelled sample data and a reset button.

## Privacy

No account, no bank connection, no analytics. Data is stored on the device in
IndexedDB. Export and import a JSON backup from the **More** tab; PayClear
reminds you gently when a backup is due.

## Run locally

No build step. Any static file server works:

```bash
cd payclear
python3 -m http.server 8000
# open http://localhost:8000
```

A server (or HTTPS) is needed for the service worker and install prompt;
opening `index.html` as a file still shows the app but offline install needs
http(s).

## Tests

```bash
node tests/run-tests.mjs
```

Covers the acceptance maths (1000 balance, 400 bills, 100 savings, 50 debt
minimum, 50 buffer, 10 days → safe 400, 40/day; expense 25 → 375, 37.50/day;
paying the 400 bill → balance 575, safe stays 375), overdue bills, negative
results, Catch Me Up, backup restore, debt order, and `.ics` export.

## Deploy (when approved)

Static site, no build command, output directory = this folder.

- **Vercel**: import the GitHub repo, framework preset "Other", no build
  command, output directory `.` (or the repo root if this folder is the root).
- **GitHub Pages / Netlify**: publish this folder as-is.

Nothing is published until the owner approves.

## Etsy link

Demo mode can show an Etsy shop link. It is intentionally blank: set
`ETSY_LINK` in `calc.js`, or paste the real link in **More → Settings**.
No placeholder URL is invented.

## Notes

PayClear is a planning tool, not financial or medical advice. All money is
stored as integer minor units to avoid rounding errors. Currency is
selectable in Settings. Light and dark themes, 16px+ body text, large tap
targets, screen-reader labels, and reduced-motion support are built in.
