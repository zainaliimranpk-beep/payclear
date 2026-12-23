# PayClear customer access — demo, personal links, share access and offline copies

This note is for the seller. It explains, honestly, what each customer gets
and what the limits are, so the Etsy listing can promise exactly what the
app delivers.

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

3. **Offline copy** — `payclear-offline.zip`
   Contains `PayClear.html` (the whole app in one file) and
   `START-HERE.txt`. The buyer unzips and double-clicks the file. No
   server, no install, no internet. The same file is also in the repo at
   `offline/PayClear.html` for direct download, and can be regenerated any
   time with `node tools/build-offline.mjs`.


## Share access (give any person access to a budget)

Any user can give any other person — partner, family, friend — access to
see and analyse their budget, **without sharing bank details** (PayClear
has no bank connection, so there are no bank details to share).
**More > Share access & backup > Share access > Create my share link.**

How it works, honestly:

- The link carries a **compressed snapshot** of the budget in the part of
  the URL after `#`. That part is never sent to a server; there is still
  no account and no shared database.
- The recipient opens the link and chooses **View it** — the snapshot
  loads into its own separate space on their device, so their own numbers
  are never overwritten — or **Copy into my PayClear** (with a warning
  that it replaces that space), or **Dismiss**.
- In the shared space they can browse every page. Edits there stay on
  their device only; they do not go back to the sender.
- **It is a snapshot, not live sync.** When the sender's budget changes,
  they send a fresh link. Truly live shared access (both people editing
  the same budget in real time) would need a server with accounts, which
  PayClear deliberately does not have — do not promise it in a listing.
- **Anyone with the link can view the budget numbers in it.** It contains
  budget numbers only (no bank details, no passwords; sensitive-looking
  fields are stripped before encoding), but treat it like a key and only
  send it to someone trusted.
- A demo-sized budget (80+ history entries) makes a link of about
  **6,100 characters**. The app warns when a link passes 8,000 characters
  (very large history) because some messaging apps may cut it off; then
  sending the **backup file** instead is safer. A damaged or truncated
  link shows a kind error and changes nothing on the recipient's device
  (a checksum catches it).
- There is also a **short text summary** (safe to spend, per day, coming
  bills, savings/debt totals) to copy into messaging apps.
- Offline file copy: a share link only opens where the PayClear page
  itself can be reached. From the offline file, send the backup file or
  the summary instead; the app says so.

## Why customers cannot see each other

There is **no shared server and no shared database at all**. PayClear stores
entries in the customer's own browser (IndexedDB, with a localStorage
fallback) on their own device. Nothing is uploaded. On top of that, each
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
  Real licence enforcement would need a server with accounts, which
  PayClear deliberately does not have (no accounts is a feature for this
  audience). Price and describe it as a generous try-before-you-buy demo,
  not as copy protection.
- The offline file works from `file://` in modern browsers; storage there
  is still per-browser. Some browsers restrict storage for local files, in
  which case the app falls back to localStorage, and the backup export
  remains the safety net.

## Simple seller steps for each Etsy order

1. Generate a fresh personal link (More > Your personal link), or make an
   unguessable id yourself: `https://YOUR-SITE/?space=pc-<random>`.
2. Send the buyer, in the Etsy delivery message:
   - their personal link, with one line: "Bookmark this link — it is your
     own private PayClear space. Your numbers stay in your browser."
   - the offline zip (`payclear-offline.zip`) as the digital download, for
     anyone who prefers no internet at all.
3. Remind them once: export a backup now and then (More > Backup).
4. Never reuse one buyer's space id for another buyer, and never send the
   demo link as the paid product.
