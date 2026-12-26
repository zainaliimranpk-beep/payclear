App: https://adhdplanner-app.vercel.app
Demo: https://adhdplanner-demo.vercel.app/?demo=1

# ADHD planner 2027 customer access — accounts, demo, personal links, share access and offline copies

This note is for the seller. It explains, honestly, what each customer gets
and what the limits are, so the Etsy listing can promise exactly what the
app delivers.

## Accounts (online): credentials only, budget stays on the device

Online, the full version opens with a login/register screen. Accounts
are stored as people register; login only works for a stored account.

- **In the database: only credentials** — email, optional name, and a
  salted scrypt password hash (never the plain password), plus a
  180-day remembered session token (renewed on every visit; log in once per device). Nothing else.
- **The budget is never in the database.** Each user's numbers stay in
  their private local JSON/IndexedDB on their own device, in a space
  tied to their account, so two accounts on one browser never mix.
  A newly-created account starts completely zero/empty (balance,
  buffer, income, envelope limits and all lists); demo or other local
  numbers are not copied into it. An existing account logging in on a
  device with non-demo numbers copies them into its empty account
  space once, and existing account data is never wiped.
- **Demo link: no login.** `?demo=1` stays open for shoppers.
- **Shared-budget link: no login for the recipient** to view it.
- **Offline copy: no login scene at all** — the downloaded file just
  opens, as before.
- If the login service is down/not set up, the screen offers
  **"Continue without account on this device"** so a buyer is never
  locked out of their own numbers.
- **Forgotten password = recovery code.** At sign-up the buyer is shown
  a recovery code once (only its hash is stored) and must acknowledge
  writing it down. "Forgot password?" takes email + code + new
  password, issues a fresh code, and signs out other sessions.
  Logged-in buyers can generate a new code in More > Your account
  (current password required); accounts made before this feature get
  their first code that way. Still **no password-reset email**: lost password *and* lost code cannot be recovered by you
  either — the budget itself is still on their device and the offline
  copy/backup still work.
- Logging in on a new device does **not** bring the budget with it
  (it was never uploaded): move devices with Export/Import backup.

Setup: the same Vercel KV store as short links (below) powers
accounts (`api/auth.js`). Once KV is connected and redeployed, both
work; before that, the gate offers continue-without-account.

Sign-up is direct: name/email/password creates the account at once
(no email verification code is sent). The email address is checked
for a valid format, a likely spelling typo is flagged with a
suggestion before submitting, and disposable/temporary email
domains are refused at sign-up.

## The three ways in

1. **Demo link** — `https://YOUR-SITE/?demo=1`
   Put this link in the Etsy listing so shoppers can try before buying.
   It opens sample numbers in its own separate demo space (it never touches
   visitor's real data), clearly labelled as a demo, with **15 free
   changes on every fresh page load** — first open, reload and each new
   tab all start again at 15, whoever opens it. Only navbar/section
   navigation and closing/dismissing a popup, sheet or section are free. Every other
   button/toggle click counts once: Actual/Budgeted,
   calendar dates, colour palette, light/dark/system, share-link buttons,
   open/save, Undo and Reset included (close/cancel/dismiss are free). Typing and scrolling are
   free. The banner always shows how many free changes are left. At zero,
   all non-navbar controls are disabled (aria-disabled, so they stay
   focusable and trying one explains why), navbar/section navigation still lets
   visitors view sections, and a popup says: "You have reached the free
   limit. Kindly purchase from our store to access all features and the
   whole app." with a purchase button if `ETSY_LINK` is set in `calc.js`
   (otherwise the plain message and a close button). Resetting the demo
   sample numbers on that page does **not** refill the 15 changes;
   reloading or opening a new tab starts again at 15. `?demo=1&reset=1`
   additionally reseeds the sample numbers.

2. **Personal link (full version, online)** — `https://YOUR-SITE/?space=pc-…`
   Each buyer gets their own link with a unique space id. In the app,
   **More > Your personal link > Create my personal link** generates one;
   you can also invent ids yourself (lowercase letters, numbers, hyphens,
   3–64 characters), e.g. `?space=buyer-1042-x7k2`. Make ids hard to guess:
   the link is the key to that space on that device.

3. **Offline copy** — `adhd-planner-offline.zip`
   Contains `ADHD-planner.html` (the whole app in one file) and
   `START-HERE.txt`. The buyer unzips and double-clicks the file. No
   server, no install, no internet. The same file is also in the repo at
   `offline/ADHD-planner.html` for direct download, and can be regenerated any
   time with `node tools/build-offline.mjs`.


## Share access (give any person access to a budget)

Any user can give any other person — partner, family, friend — access to
see and analyse their budget, **without sharing bank details** (ADHD planner 2027
has no bank connection, so there are no bank details to share).
**More > Share access & backup > Share access.** Two link types:

- **Short link** — `https://YOUR-SITE/?s=AbCd1234`, easy to send in any
  messaging app. The snapshot is stored on the site's server (Vercel KV /
  Upstash Redis, via the `api/share.js` function) for **30 days**, then
  deleted automatically. Anyone with the link can view it until it
  expires; an expired link shows a kind "ask for a fresh link" message.
- **Private long link** — the snapshot rides in the part of the URL after
  `#` (about **6,100 characters** for a demo-sized budget). That part is
  never sent to a server, so nothing is stored anywhere. The app warns
  past 8,000 characters (very large history) because some messaging apps
  may cut it off; then sending the **backup file** instead is safer.

How it works, honestly:

- The recipient opens either link and chooses **View it** — the snapshot
  loads into its own separate space on their device, so their own numbers
  are never overwritten — or **Copy into my ADHD planner 2027** (with a warning
  that it replaces that space), or **Dismiss**. A damaged or truncated
  link shows a kind error and changes nothing (a checksum catches it).
- In the shared space they can browse every page. Edits there stay on
  their device only; they do not go back to the sender.
- **It is a snapshot, not live sync.** When the sender's budget changes,
  they send a fresh link. Accounts exist for login only; they do not
  sync budgets between people or devices — do not promise live shared
  access in a listing.
- **Anyone with the link can view the budget numbers in it.** Budget
  numbers only (no bank details, no passwords; sensitive-looking fields
  are stripped before encoding), but treat it like a key and only send
  it to someone trusted. With a short link, also say plainly: the
  snapshot sits on the server for 30 days.
- There is also a **short text summary** (safe to spend, per day, coming
  bills, savings/debt totals) to copy into messaging apps.
- Offline file copy: short links need the online site, so the offline
  copy offers the private long link / backup file / summary instead.
  The app says so.

### One-time setup for short links (seller, Vercel dashboard)

1. Open the **payclear** project in Vercel.
2. **Storage > Create Database > KV** (Upstash Redis), or create an
   Upstash Redis database at upstash.com.
3. **Connect** it to the payclear project. Vercel sets the environment
   variables automatically: `KV_REST_API_URL` + `KV_REST_API_TOKEN`
   (Upstash directly: `UPSTASH_REDIS_REST_URL` +
   `UPSTASH_REDIS_REST_TOKEN`).
4. **Redeploy** (Deployments > ⋯ > Redeploy, or push a commit).

Before this setup, "Create short link" falls back to the private long
link with a plain note — customers never see an error page. After setup,
short links work immediately; no code change needed.

## Why customers cannot see each other

There is **no shared database of customer entries**. The database
holds only account credentials (email + hashed password) and sessions.
ADHD planner 2027 stores entries in the customer's own browser (IndexedDB,
with a localStorage fallback) on their own device, in a per-account
space. Budget data is never uploaded — the single exception is a
short share link a customer creates on purpose, which stores that one
snapshot on the server for 30 days (see above). On top of that, each
personal link (`?space=…`) uses its own separate database and storage keys
on that device, so even two people sharing one computer, each with their
own link, have fully isolated spaces. One customer entering a bill can
never make it appear for another customer, because the entry never leaves
the first customer's browser.

## Honest limits (say these plainly in the listing)

- **Data is per browser and per device.** A personal link opened on a new
  phone starts empty there; the link separates spaces, it does not sync
  them. Moving devices = Export backup on the old device, Import on the
  new one. The app reminds customers to back up.
- **Clearing browser site data erases the space.** Backups matter; the app
  says so in More > Your personal link.
- **The 15-change demo limit is a soft, client-side gate.** By design it
  is page-lifetime only: every fresh load, reload or new tab starts again
  at 15, so it is a generous try-before-you-buy limit, not copy
  protection.
  Accounts now exist for the full version online, but the demo itself
  is deliberately open. Price and describe it as a generous
  try-before-you-buy demo, not as copy protection.
- The offline file works from `file://` in modern browsers; storage there
  is still per-browser. Some browsers restrict storage for local files, in
  which case the app falls back to localStorage, and the backup export
  remains the safety net.

## Simple seller steps for each Etsy order

1. Send the buyer the site link and tell them: "Create your account
   with your email and a password. Only your login details are stored
   online — your budget stays private on your device."
   (A personal link, More > Your personal link, still works as an
   extra separate space on a shared computer; never reuse one buyer's
   space id for another.)
2. Also send the offline zip (`adhd-planner-offline.zip`) as the digital
   download, for anyone who prefers no internet at all — it has no
   login and just opens.
3. Remind them once: write the recovery code down (no reset email yet), and
   export a backup now and then (More > Backup).
4. Never send the demo link as the paid product.
