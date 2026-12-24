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
- **QA round 2 (`tests/qa2-tests.mjs`, backend emphasis): 4,106
  assertions, 4,106 pass, 0 fail** — see round-2 section at the end.
  **Grand total: 66 + 1,279 + 4,106 = 5,451 tests**, above the owner's
  2,500–3,000 ask after the overnight 02:53 PKT batch (+420), the
  04:53 PKT batch (+402), the 06:53 PKT batch (+401), the
  08:53 PKT batch (+729) and the 10:53 PKT batch (+567).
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

## QA round 2 — backend emphasis (same day, owner asked 2,500–3,000 total)

New suite `tests/qa2-tests.mjs`: **2,007 assertions, 2,007 pass, 0 fail**.
Run: `TZ=Asia/Karachi node tests/qa2-tests.mjs`. Grand total
**3,352** (66 original + 1,279 round 1 + 2,007 round 2/overnight).
All three suites re-run green after the round-2 fixes.

| Section | Tests | Pass | Fail |
|---|---:|---:|---:|
| Backend auth validation matrices (config/email/password/code/hash/cookie) | 134 | 134 | 0 |
| Backend auth handler (methods/malformed bodies/actions/register variants) | 139 | 139 | 0 |
| Backend auth sessions (expiry/version/corruption/legacy recovery) | 33 | 33 | 0 |
| Backend auth rate limits (boundaries, per-account, shared counters) | 44 | 44 | 0 |
| Backend KV failures (unconfigured/half-configured/network/500/401/bad JSON/mid-flow) | 51 | 51 | 0 |
| Backend share deep (id/payload matrices, size boundary, collisions, expiry) | 164 | 164 | 0 |
| Seeded fuzz/property (safe invariants, backup/share round-trips, corruption, money/dates/grid/projection) | 495 | 495 | 0 |
| Multi-month journeys A–F (paydays, recurring bills, debt to zero, rollover, pause/catch-up, calendar undo, track types, archive) | 231 | 231 | 0 |
| Security/privacy (sensitive-key stripping, real `esc()` XSS, CSV/ICS injection, space ids, auth gate, demo counter) | 278 | 278 | 0 |
| Regression tests for round-2 bug fixes | 18 | 18 | 0 |
| Overnight 02:53 PKT auth/share deep (cookie parsing, code rotation journey, payload/id boundaries, method matrix) | 125 | 125 | 0 |
| Overnight 02:53 PKT fuzz/journeys (36-month calendar grid, seeded date inverse, 12-month journey, debt monotonicity, unicode share/backup) | 295 | 295 | 0 |
| **Round-2 total** | **2,007** | **2,007** | **0** |

Backend coverage notes: fake KV now records commands/TTLs and injects
failures (network throw, HTTP 500/401, invalid JSON, null body, failure
mid-register). Verified: no user enumeration (wrong-password vs unknown
email and wrong-code vs unknown email return identical status+body;
unknown emails are rate-limited too), duplicate register never overwrites,
stored user record has exactly the credential-only keys, session cookie
flags (HttpOnly/Secure/SameSite=Lax/Path/30-day Max-Age), stale
sessionVersion and orphan sessions are deleted, reset rotates code and
bumps version every time, generate-code shares the login fail counter,
successful reset clears both counters, share id collision retries exactly
5 then 500, payload boundary at exactly 200,000 chars, expired share 404.

### Bugs found and fixed in round 2 (all in `calc.js`, regression-tested)

1. **CSV formula injection** — a transaction note like `=2+2`, `+cmd`,
   `-cmd` or `@SUM(...)` was exported as a quoted cell a spreadsheet could
   execute as a formula. Formula-leading text cells are now prefixed with
   an apostrophe.
2. **ICS injection** — a bill name containing a newline/`;`/`,`/backslash
   could break out of its `SUMMARY` line and inject fake calendar events.
   Bill name/id are now RFC 5545-escaped in `billsToICS`.
3. **Deleting a debt-minimum payment left `minimumPaid` set** — balance was
   restored but safe-to-spend stopped reserving the minimum. Delete now
   un-pays the minimum (same class as round-1 bill fix).
4. **Editing a debt payment below the minimum** likewise left
   `minimumPaid` set; now cleared when the edited amount no longer covers
   the minimum.
5. **Editing a savings transfer did not move `plannedMovedMinor`** — safe
   reserved the wrong planned-savings remainder. It now follows the delta,
   clamped to the plan.
6. **Calendar undo reversed the full event amount even when the applied
   payment was capped** (debt balance smaller than the event amount, or
   savings goal deleted): undo inflated debt/balance. The actually-applied
   amount is now recorded and exactly that is reversed.

My own wrong expectations corrected in the suite (not app bugs): trailing
newline in email is trimmed before validation; 4-emoji password is 8
UTF-16 units; recovery codes ignore spaces when normalized; non-object
JSON bodies return `invalid_body`; `makeId` alphabet wrap values;
rollover March limit after an overspent February.

Service-worker cache bumped `payclear-v20`; offline copy + zip rebuilt
(303,451 B / 76,947 B) with the round-2 fixes. Remaining risks unchanged
from round 1 (real-browser items, live KV vs fake KV, no reset email,
Etsy link missing, zip/PNG owner upload). Parent pushes and schedules
overnight re-runs of all three suites.


### Overnight run 2026-12-24 02:53 PKT

All suites re-run green before and after: run-tests 66/66, qa-tests
1,279/1,279, qa2-tests 1,587/1,587 → **2,007/2,007** after adding 420 new
distinct assertions (sections `overnight-auth-share-deep` 125 +
`overnight-fuzz-journeys` 295). Grand total **3,352**. No genuine bugs
found this run; three of my own wrong expectations were corrected in the
new tests (cookie segment trimming, `yearlyReview` returns a month array,
`decodeShare` returns `{state, sharedOn, checksum}`). Not pushed, per
overnight instructions.

### Overnight run 2026-12-24 04:53 PKT

All suites re-run green before and after: run-tests 66/66, qa-tests
1,279/1,279, qa2-tests 2,007/2,007 → **2,409/2,409** after adding 402 new
distinct assertions (`overnight2-backend-multiuser` 129 — eight-account
isolation, logout not disturbing other sessions, parallel duplicate-register
race, recovery-code hand-copy variants, 254-char email / 200-char password /
emoji-name boundaries, 20 parallel short-share creations, exact
MAX_DATA_CHARS payload boundary; `overnight2-planner-edges` 184 — setup
steps, life-goal/needed-per-month/pause/safe-percent/demo/space/link/auth-gate
boundary matrices, savings-pace window, calendar month totals for all 12 demo
months, share-summary sorting; `overnight2-journey-24mo` 89 — 24-month
income/spend/savings/debt journey with per-month balance checks, archive-year
and backup round-trip). Grand total **3,754**, 0 fail. No genuine bugs found
this run. Not pushed, per overnight instructions.

### Overnight run 2026-12-24 06:53 PKT

All suites re-run green before and after: run-tests 66/66, qa-tests
1,279/1,279, qa2-tests 2,409/2,409 → **2,810/2,810** after adding 401 new
distinct assertions (`overnight3-backend-adversarial` 101 — enumeration
resistance for login/reset, action case/type matrix, whole-body shapes,
corrupted KV session records, idempotent logout, exact 9-vs-10 rate-limit
boundary, per-account lock scope, generate-recovery shared fail counter,
reset clearing counters, unicode/whitespace names, duplicate-cookie order,
share GET id encoding tricks and POST payload-shape matrix, streamed/
oversized share bodies, JSON/no-store headers; `overnight3-calc-edges` 215 —
ICS escaping/CRLF/alarms, CSV formula-injection prefixes and quoting,
weekly spending across a year boundary, timeline horizon/overdue/caps,
insights tie/rounding/coverage edge, envelope percent sweep, rolled-limit
variants, previous-month all year, top-categories, debt-order ties,
goal-planner/required-per-period, what-if boundaries, payday frequencies,
all 36 currencies formatting, option catalogues; `overnight3-journey-36mo`
85 — 36-month income/spend/savings/debt journey with per-month balance and
savings checks, loan clearing at month 30, yearly review, backup and share
round-trips). Grand total **4,155**, 0 fail. No genuine bugs found this run;
all 401 new assertions passed as written. Not pushed, per overnight
instructions.

### Overnight run 2026-12-24 08:53 PKT

All suites re-run green before and after: run-tests 66/66, qa-tests
1,279/1,279, qa2-tests 2,810/2,810 → **3,539/3,539** after adding 729 new
distinct assertions (`overnight4-backend-lifecycle` 204 — 24 generated
recovery codes shape/alphabet/uniqueness, normalize/validate variants,
deterministic share-id byte mapping, id/payload validation tables,
multi-session lifecycle with recovery generation not killing sessions but
killing the old code, reset killing all old sessions/password, stored
user record exact credential-only key set with hash/salt shapes and no
plaintext password/code, unicode/space password significance, plus/dot
email variants as distinct accounts, name truncation incl. multibyte and
RTL, extra-field/prototype-pollution injection ignored, cookie tampering
at six positions plus truncated/extended/capital-header variants, method
case and body-shape matrices for both APIs, share same-payload distinct
ids with independent delete, case-sensitive ids, five balance payloads
round-tripping through the API, KV request shape; `overnight4-calc-properties`
401 — money conversion/format tables, todayISO/addDays/daysBetween leap
edges, calendar grids for all months 2029–2031 (in-month counts,
Monday-first), shiftMonth large deltas and inverses, nextOccurrence
month-end/leap table, validateMoneyInput shapes, all three budget
templates at three incomes with exact per-category limits, filter/recent/
stats dataset, debt-projection APR and extra-payment monotonicity plus
caps, computeSafe combination matrix, envelope level boundaries,
remaining-to-budget/month-summary/income-source exact figures, parseBackup
malformed-shape rejection and default filling, share sensitive-key
stripping for ten key names plus deep nesting, decodeShare tamper matrix,
uid uniqueness, six colour themes light/dark hex vars, demo-state
invariants; `overnight4-journey-48mo` 124 — 48-month 2027–2030 journey
with yearly raises, December bonus and annual bill, per-month balance and
savings checks, loan clearing at month 36, yearly review/highlights,
backup/share round-trips, archive-2027 isolation). Grand total **4,884**,
0 fail. No genuine bugs found this run; all 729 new assertions passed as
written. Not pushed, per overnight instructions.

Overnight 10:53 PKT batch (+567, qa2 3,539 → 4,106): `overnight5-backend-interleave`
68 — two-user interleaved register/login/logout/reset isolation, cross-password
and cross-recovery-code rejection, session-record credential-only keys + 30-day
TTL, string sessionVersion and deleted-user session rejection, 12 share
snapshots create/read exact with one expiry leaving neighbours intact, no
plaintext passwords in KV; `overnight5-calc-journeys` 357 — edit/delete
transaction reversal journey, catchMeUp up/down/no-op, calendar-event
done/undo/delete apply-once, calendar items/upcoming composition,
bills-due-before-payday ordering/exclusions, trackEntry all types + recurring
bill creation, filter/recent/stats, income-by-source month scoping, link/storage
names, demo-counter table, fresh/onboarding truth table, nextPaydays per
frequency, calendar grids 2032–2034, seeded date/money fuzz; `overnight5-journey-60mo`
142 — 60-month 2031–2035 journey, car loan clears month 40, yearly reviews,
backup/share round-trips. Grand total **5,451**, 0 fail. No genuine bugs found;
one wrong test expectation of mine corrected (session key prefix). Not pushed,
per overnight instructions.

Final overnight run 2026-12-24 12:53 PKT (after 11:30 PKT stop condition):
run-tests 66/66, qa-tests 1,279/1,279, qa2-tests 4,106/4,106 — grand total
**5,451**, 0 fail. No new batch added in the final run, no bugs found.
Overnight QA complete; job disabled/removed. Not pushed to GitHub.
