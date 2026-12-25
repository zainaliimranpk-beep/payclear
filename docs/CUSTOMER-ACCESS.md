# ADHD planner customer access — accounts, demo, personal links, share access and offline copies

This note is for the seller. It explains, honestly, what each customer gets
and what the limits are, so the Etsy listing can promise exactly what the
app delivers.

## Accounts (online): credentials only, budget stays on the device

Online, the full version opens with a login/register screen. Accounts
are stored as people register; login only works for a stored account.

- **In the database: only credentials** — email, optional name, and a
  salted scrypt password hash (never the plain password), plus a
  30-day session token. Nothing else.
- **The budget is never in the database.** Each user's numbers stay in
  their private local JSON/IndexedDB on their own device, in a space
  tied to their account, so two accounts on one browser never mix.
  First login on a device that already has numbers copies them into
  the account space once.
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

## Sign-up email code (one-time OTP) — how to switch it on

When the email service is configured, creating an account works like
this: name/email/password -> a 6-digit code is emailed -> the buyer
types the code -> only then is the account created (recovery code +
login follow). The code is stored only as a salted hash, works for
10 minutes, allows 5 tries, can be resent after 60 seconds (max
5 codes per email per hour), and dies the moment it is used. If the
email is already registered, the reply is the same generic "a code is
on its way" and no email is sent, so sign-up never reveals who has an
account. This is an email code, not Google Authenticator.

Until the email service is configured, sign-up keeps working directly
with no code (nothing is faked). To switch codes on:

1. Create a free account at resend.com and make an API key
   (Resend dashboard -> API Keys -> Create API Key).
2. In Vercel -> project `payclear` -> Settings -> Environment
   Variables, add for Production (and Preview if you test there):
   - `RESEND_API_KEY` = the key from step 1. Setting this alone turns
     email codes on for every new sign-up.
   - `OTP_FROM_EMAIL` = who the code email comes from, e.g.
     `ADHD planner <hello@yourdomain.com>`. Optional: without it the
     code comes from `ADHD planner <onboarding@resend.dev>`, which
     Resend only delivers to your own account email until a domain is
     verified — fine for your own test, not for buyers.
   - `OTP_REQUIRED` = `1` (optional belt-and-braces: if the key is
     ever removed, sign-up then stops honestly with "not available
     yet" instead of silently going back to no-code).
3. Verify a sending domain in Resend (Resend -> Domains -> Add
   Domain, then add the DNS records it shows at your domain host).
   This is what lets code emails reach buyers' inboxes instead of
   spam, and lets you send from your own address.
4. Redeploy the Vercel project so the new variables take effect,
   then test: create an account with your own email, check the code
   arrives, and confirm a wrong code is refused.

Existing accounts, login and recovery codes are unchanged. The
offline copy still has no login and no code.

## The three ways in

1. **Demo link** — `https://YOUR-SITE/?demo=1`
   Put this link in the Etsy listing so shoppers can try before buying.
   It opens sample numbers in its own separate demo space (it never touches
   a visitor's real data), clearly labelled as a demo, with **15 free
   changes**. Every real edit counts: adding, editing or deleting entries, bills,
   goals and categories. View-only actions are free (switching pages,
   Actual/Budgeted, calendar dates, themes, creating/copying a share link). The banner always shows how
   many free changes are left. At zero, editing pauses with a kind message
   and a button to the Etsy shop (set the real link in Settings or
   `ETSY_LINK` in `calc.js`); looking around stays free. Resetting the demo
   sample numbers does **not** refill the 15 changes. For your own testing,
   `?demo=1&reset=1` refills them.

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
see and analyse their budget, **without sharing bank details** (ADHD planner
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
  are never overwritten — or **Copy into my ADHD planner** (with a warning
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
ADHD planner stores entries in the customer's own browser (IndexedDB,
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
- **The 15-change demo limit is a soft, client-side gate.** It is stored in
  the visitor's browser, like the sample planner it mirrors. A determined
  person could clear site data or edit storage to get more demo changes.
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
