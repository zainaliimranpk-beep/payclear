# PayClear QA Report — 24 Dec 2026

Owner asked for 500–700 QA tests over the whole website, every section and
feature identified and tested, cross-section integration checked, all issues
found, and a final summary. No QA skill exists in the catalog (checked), so
this used standard QA practice: inventory → parameterized unit/matrix tests →
API tests with a fake KV → cross-section integration flows → static wiring
checks → fix genuine bugs → re-run everything.

## Headline result

- **New QA suite (`tests/qa-tests.mjs`): 1,279 assertions, 1,279 pass, 0 fail.**
  Each counted assertion is a distinct input/expectation (parameterized
  matrices use genuinely different inputs; static checks verify every
  `data-action` individually). That is above the 500–700 asked for because
  every section, action and matrix case was checked individually rather
  than sampled — the count is reported exactly as run, not padded.
- **Existing suite (`tests/run-tests.mjs`): 66 checks, 66 pass** (one check
  updated from 5 → 6 themes for the new pink palette).
- **6 genuine bugs found and fixed** (below), plus 2 owner UI requests
  implemented in the same pass (pink palette, sidebar group dropdowns).
- Run: `TZ=Asia/Karachi node tests/qa-tests.mjs` and
  `TZ=Asia/Karachi node tests/run-tests.mjs`.

## Feature inventory tested

Auth/accounts/recovery code · Today safe-to-spend + what-if + catch-me-up ·
Plan: Month, Envelopes (actual/budgeted, rollover, templates,
remaining-to-budget), Calendar (grid, clickable dates logic, event
apply/reverse, month totals), Bills (pay, recurrence, ICS) · Goals: Savings
(transfer, pace, planner), Debt (order strategies, minimums, projection,
extra-payment simulator, summary), Everyday goals (status cycle, money
side), Pause list countdown · More: guided setup progress, History
(filter/search/CSV/stats/edit/delete), Yearly review/highlights/archive,
Appearance (6 themes incl. new Soft pink, light/dark vars, contrast),
Backup export/import, Share access (long private link encode/decode/
corruption, short link API, summary text), personal link/spaces isolation,
demo limit (15), About copy rules · Ctrl-only keyboard shortcuts · sidebar
whole-scroll + group dropdowns · offline single-file copy + zip · service
worker cache list · manifest · `api/share.js` + `api/auth.js` with fake KV.

## Coverage by section (QA suite)

| Section | Tests | Pass | Fail |
|---|---:|---:|---:|
| Money primitives & validation | 97 | 97 | 0 |
| Dates / payday / recurrence | 54 | 54 | 0 |
| Today safe calculation matrix | 116 | 116 | 0 |
| Bills / catch-up / expense / income | 39 | 39 | 0 |
| Plan: Month & Envelopes | 68 | 68 | 0 |
| Goals: Savings & everyday & pause | 65 | 65 | 0 |
| Goals: Debt | 45 | 45 | 0 |
| Plan: Calendar | 77 | 77 | 0 |
| More: History & yearly & insights | 69 | 69 | 0 |
| Backup & share links | 69 | 69 | 0 |
| Demo / spaces / auth validation | 95 | 95 | 0 |
| Track dialog / edit / delete | 47 | 47 | 0 |
| Backend API (share + auth, fake KV) | 77 | 77 | 0 |
| Cross-section integration | 59 | 59 | 0 |
| Static wiring (actions/views/offline/manifest) | 302 | 302 | 0 |
| **Total** | **1,279** | **1,279** | **0** |

## Cross-section integration results

All verified consistent after updates in one place:

- Full month flow (income → spend ×2 → pay rent → savings transfer → debt
  minimum): balance, Month summary, envelope actual/remaining, income-source
  received, goal saved, savings pace, debt summary, safe number, Yearly
  December, History counts, weekly spending and insights all agree.
- Paying a bill / transferring planned savings / paying a debt minimum each
  leave the safe number unchanged (money was already reserved).
- Payday rollover: advancing payday makes next period's rent and planned
  savings count again; days-to-payday resets correctly.
- Calendar events marked done appear in Month totals and History; unmarking
  reverses balance, goal and debt.
- Backup export → import and share-link encode → decode reproduce identical
  safe number, month totals and debt totals.
- Demo (15 free changes, 16th blocked) → share → recipient copy has identical
  numbers and is not flagged demo.
- Two account spaces, demo space, shared space and default space all use
  distinct IndexedDB names and key prefixes (no mixing).
- Short-link API payload decodes back to the same budget; auth register →
  login → recovery-code reset kills old password, old code and old sessions.

## Issues found and fixed

1. **Monthly recurrence skipped a month at month-end** — a bill due Jan 31
   rolled to Mar 3 instead of Feb 28 (same for Mar 31 → May 1, Feb 29 yearly
   → Mar 1, monthly paydays, debt payoff dates). Fixed with month-end
   clamping in `nextOccurrence`/`addMonthsISO` (`calc.js`).
2. **Any tiny debt payment marked the minimum as paid** — paying 1.00 toward
   a 50.00 minimum set `minimumPaid`, so safe-to-spend stopped reserving the
   minimum. Fixed: only a payment covering the minimum (or clearing the
   debt) marks it paid.
3. **Calendar undo was incomplete** — unmarking a savings event did not
   reverse `plannedMovedMinor`; unmarking a debt event did not clear
   `minimumPaid`. Both now reverse fully.
4. **Deleting a bill payment left the bill marked paid** — balance was
   refunded but the bill never counted in safe-to-spend again. `payBill` now
   tags the transaction with `billId`; deleting it un-pays the bill and
   removes the rolled-forward recurring copy.
5. **Editing an "untracked" (Catch Me Up) entry did nothing to the balance**
   and left `signedMinor` stale. Edit now updates the signed amount and the
   balance by the signed delta.
6. **Yearly highlights ignored untracked-only months** when counting active
   months. Now counted.

Two QA expectations of my own were wrong and corrected in the suite (not app
bugs): envelope "near" level triggers at rounded 80%, and a debt minimum due
exactly on payday is excluded by design ("due before payday").

## Owner UI requests implemented in this pass

- **Soft pink palette (6th theme)** in `calc.js` `COLOR_THEMES` with light +
  dark vars. Sidebar Appearance swatches and the Appearance page are driven
  by `COLOR_THEMES`, so pink appears in both automatically; theme switching
  stays free in demo like the others. Contrast checked in QA: pink ink/bg
  ≥ 7:1 light and dark, muted ≥ 4.5:1, accent ≥ 3:1 (all six themes' ink
  contrast also checked). README updated to six themes.
- **Sidebar group headings (Plan / Goals / More)** now use the theme accent
  colour on an accent-soft background so they stand out from items in every
  palette, light and dark, pink included. Each heading has a dropdown
  chevron and is a real toggle button: click collapses/expands that group's
  items, `aria-expanded` updates, chevron rotates, state survives re-renders,
  and the group containing the current page always starts open. Sidebar
  still scrolls as a whole (nothing pinned). Covered by QA static checks.

Service-worker cache bumped to `payclear-v19`; offline copy + zip rebuilt
(302,473 B / 76,584 B) so pink, dropdowns and fixes are in the offline file.

## Remaining risks / not verified here

- Real-browser behaviour was not re-run in this pass (parent live-tests after
  push): sidebar collapse clicking, pink theme visually, Ctrl+shortcuts
  (some browsers reserve Ctrl+N / Ctrl+1–4), 360px layout, install prompt,
  true offline reload, `file://` storage behaviour, clipboard in insecure
  contexts.
- Auth/share APIs were tested against a fake KV, not the live Upstash store;
  live round-trip was verified earlier for share/accounts/recovery.
- Known product limits (already documented in app): no reset email yet
  (recovery code only; lost password + lost code = unrecoverable), login on
  a new device does not bring the budget (backup import moves it), short
  share snapshots live on the server for 30 days, demo limit is a soft
  client-side gate.
- Etsy demo link still not supplied (`ETSY_LINK` empty, nothing invented);
  offline zip + PNG icons still need the owner's own upload (binary files).

## Files changed in this pass

- `tests/qa-tests.mjs` (new QA suite), `tests/run-tests.mjs` (theme count 6)
- `calc.js` (pink theme + 6 bug fixes), `app.js` (sidebar group collapse),
  `index.html` (group toggle buttons), `styles.css` (heading colour/chevron)
- `sw.js` (cache v19), `offline/PayClear.html`, `dist-offline/*` (rebuilt),
  `README.md` (six themes), this report.
- Not pushed — parent pushes everything together and live-tests.
