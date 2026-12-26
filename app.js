import {
  ACCENTS, BUFFER_PRESETS, BUDGET_TEMPLATES, CATEGORY_COLORS, CATEGORY_ICONS,
  COLOR_THEMES, CURRENCIES, DEMO_CHANGE_LIMIT, DEMO_LIMIT_MESSAGE, ETSY_LINK, SHARE_LINK_MAX,
  addDaysISO, applyBudgetTemplate, applyDebtPayment, applyExpense, applyIncome, archiveYear, billsToICS,
  actualEntriesForDate, calendarGrid, calendarItemsForDate, canDemoChange, catchMeUp, categoryActuals, computeSafe, cycleLifeGoalStatus,
  calendarMonthTotals, debtExtraSimulation, debtMinimumRemainingMinor, debtPayoffEstimate, debtSummary, demoChangesLeft, demoLink, DEMO_URL, APP_URL,
  debtOrder, defaultState, freshAccountState, deleteCalendarEvent, deleteTransaction, demoState,
  editTransaction, envelopeStatus, friendlyDateLabel, filterTransactions, formatMoney, goalPlanner, incomeReceivedForSource,
  demoControlDecision, demoUsedAtPageLoad, insights, isDemoCloseControl, isDialogBackdropClick, isDuplicateDemoClick, lifeGoalMoney, lifeGoalMonthlyTotal, makeSpaceId, monthSummary, nextDemoUsed, nextPaydays, parseBackup, pauseCountdown, payBill,
  accountSpaceId, authGateDecision, canonicalAppRedirect, emailTypoGate, emailTypoHint, emailTypoSuggestion, isFreshState, isValidEmail, isValidPassword, validateEmail, personalLink, shouldShowOnboarding,
  recentCategoryIds, remainingToBudget, sortTransactions, requiredPerPeriod, rolledLimit, safeSharePercent, savingsPace, setCalendarEventDone, setupProgress, shiftMonth,
  decodeShare, encodeShare, isDemoShareOrigin, isValidShortShareId, sanitizeSpaceId, serializeBackup, shareLink, sharePreviewUrl, shareSummaryText, sharedBackUrl, shortShareLink, storageNames, todayISO, toMajor, toMinor, topCategories, trackEntry, transactionStats, transactionsToCSV,
  transferToSavings, uid, upcomingCalendarItems, upcomingTimeline, validateMoneyInput, weeklySpending,
  whatIf, yearlyHighlights, yearlyReview,
} from "./calc.js";

/* ---------- storage: IndexedDB, budget data stays on this device ----------
   Per-customer isolation: ?space=<id> gives that customer their own database
   and storage keys on this device, so spaces can never see each other.
   ?demo=1 uses its own "demo" space, so trying the demo never touches real data.
   Online, an account login picks a per-account space (acct-…); only the
   credentials are stored on the server, never the budget. */
// Old/alternate links go to the one canonical domain first, so the
// remember-me login cookie is always on the same host (cookies do
// not carry between payclear-phi / app / demo domains).
try {
  const canonical = canonicalAppRedirect(window.location.href);
  if (canonical) window.location.replace(canonical);
} catch { /* offline file copy: stay */ }
const URL_PARAMS = new URLSearchParams(window.location.search);
// Demo always uses its own space, so a demo link can never overwrite a
// customer's personal space even if both parameters are present.
const REQUESTED_SPACE_ID = URL_PARAMS.get("demo") === "1"
  ? "demo"
  : sanitizeSpaceId(URL_PARAMS.get("space"));
let SPACE_ID = REQUESTED_SPACE_ID;
let STORAGE = storageNames(SPACE_ID);
let DB_NAME = STORAGE.dbName;
let KEY_PREFIX = STORAGE.keyPrefix;
let accountUser = null; // { email, name } when logged in online
let authFallback = false; // continued without account (backend unreachable)
// Remember-me (email only, never the password): prefill the login
// box on this device. The actual staying-logged-in is the HttpOnly
// session cookie (180 days, renewed on every visit).
const REMEMBERED_EMAIL_KEY = "payclear:remembered-email";
function rememberedEmail() {
  try { return localStorage.getItem(REMEMBERED_EMAIL_KEY) || ""; } catch { return ""; }
}
function rememberEmail(email) {
  try {
    if (email) localStorage.setItem(REMEMBERED_EMAIL_KEY, email);
    else localStorage.removeItem(REMEMBERED_EMAIL_KEY);
  } catch { /* private mode */ }
}
function setSpace(spaceId) {
  SPACE_ID = spaceId;
  STORAGE = storageNames(SPACE_ID);
  DB_NAME = STORAGE.dbName;
  KEY_PREFIX = STORAGE.keyPrefix;
}
// Demo changes are page-lifetime only: every fresh page load (first
// open, reload, or a new tab) starts at the full 15 again, whoever
// opens it. The counter is never read from or written to storage, so
// a lower value from an earlier visit cannot carry over. Remove the
// legacy persisted counter keys so stale values cannot confuse later
// builds; the sample demo data itself is untouched.
let demoUsed = demoUsedAtPageLoad();
function resetDemoChanges() { demoUsed = demoUsedAtPageLoad(); }
try {
  for (const key of [`${KEY_PREFIX}demo-changes-used`,
      "payclear:demo:demo-changes-used", "payclear:demo-changes-used"])
    localStorage.removeItem(key);
} catch { /* storage unavailable: in-memory counter still starts fresh */ }
let personalSpaceId = null;
try { personalSpaceId = sanitizeSpaceId(localStorage.getItem(`${KEY_PREFIX}personal-space-id`)); } catch { personalSpaceId = null; }
function idb(dbName = DB_NAME) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function storeGet(key, storage = STORAGE) {
  try {
    const db = await idb(storage.dbName);
    return await new Promise((resolve, reject) => {
      const req = db.transaction("kv").objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    const raw = localStorage.getItem(`${storage.keyPrefix}${key}`);
    return raw ? JSON.parse(raw) : undefined;
  }
}
async function storeSet(key, value, storage = STORAGE) {
  try {
    const db = await idb(storage.dbName);
    await new Promise((resolve, reject) => {
      const req = db.transaction("kv", "readwrite").objectStore("kv").put(value, key);
      req.onsuccess = resolve;
      req.onerror = () => reject(req.error);
    });
  } catch {
    localStorage.setItem(`${storage.keyPrefix}${key}`, JSON.stringify(value));
  }
}

/* ---------- app state ---------- */
let state = defaultState();
let currentTab = "today";
let debtStrategy = "interest";
let undoStack = [];
let toastTimer = null;
let installPrompt = null;
let backupDismissed = false;
let catchupDismissed = false;
let missedDays = 0;
let debtExtraMinor = 0;
let whatIfMinor = 0;
let historyFilter = { query: "", type: "all", categoryId: "all", sort: "newest" };
let updateReady = false;
let lastSafeAnnounced = null;
let viewMonth = todayISO().slice(0, 7);
let viewYear = new Date().getFullYear();
let calendarMonth = todayISO().slice(0, 7);
let selectedCalendarDate = todayISO(); // selecting a day is a counted demo click
let historyMonth = "all";
let expandedCategory = null;
let envelopeMode = "actual"; // Actual/Budgeted toggle counts in demo
let pendingShare = null; // decoded #share= snapshot waiting for the recipient's choice
let shareLinkValue = ""; // generated private long link (button counts in demo)
let shortShareLinkValue = ""; // generated short link via /api/share, if configured
let shareNote = ""; // plain note when short link fell back to the long link
const IS_SHARED_SPACE = Boolean(REQUESTED_SPACE_ID && REQUESTED_SPACE_ID.startsWith("shared-"));

/* Remember, for this browser session only and per shared snapshot, that
   the share was previewed/opened from the demo — so "Back" from the
   shared view returns to ?demo=1 instead of an empty personal space.
   Recipients opening the plain share link get the normal back target. */
const shareOriginKey = (checksum) => `payclear:share-origin:${checksum}`;
function rememberDemoShareOrigin(checksum) {
  if (!checksum) return;
  try { sessionStorage.setItem(shareOriginKey(checksum), "demo"); } catch { /* from=demo in the URL still works */ }
}
function currentShareFromDemo(checksum) {
  if (URL_PARAMS.get("demo") === "1") return true;
  if (isDemoShareOrigin({ fromParam: URL_PARAMS.get("from") || "",
      referrer: document.referrer || "", currentUrl: window.location.href })) return true;
  if (!checksum) return false;
  try { return sessionStorage.getItem(shareOriginKey(checksum)) === "demo"; } catch { return false; }
}
if (IS_SHARED_SPACE && currentShareFromDemo(REQUESTED_SPACE_ID.slice("shared-".length))) {
  rememberDemoShareOrigin(REQUESTED_SPACE_ID.slice("shared-".length));
}

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (minor) => formatMoney(minor, state.settings.currency);
const clone = (obj) => JSON.parse(JSON.stringify(obj));

function friendlyDate(iso, opts) { return friendlyDateLabel(iso, todayISO(), opts); }

async function save() { await storeSet("state", state); }

/* Onboarding shows once per space. The seen flag lives in this space's
   settings (IndexedDB state) and is mirrored in this space's localStorage
   the moment the dialog is shown, so closing it with ×, Esc, Skip, submit
   — or just leaving — never brings it back on the next login. Demo is
   untouched. "Add my balance" can still reopen it by hand any time. */
const onboardingSeenKey = () => `${KEY_PREFIX}onboarding-seen`;
function hasSeenOnboarding() {
  if (state.settings.onboardingSeen || state.onboarded) return true;
  try { return localStorage.getItem(onboardingSeenKey()) === "1"; } catch { return false; }
}
function markOnboardingSeen() {
  if (state.settings.demo || URL_PARAMS.get("demo") === "1") return;
  state.settings.onboardingSeen = true;
  try { localStorage.setItem(onboardingSeenKey(), "1"); } catch { /* settings flag still saves below */ }
}
function clearOnboardingSeen() {
  try { localStorage.removeItem(onboardingSeenKey()); } catch { /* nothing to clear */ }
}

function announce(msg) { $("#live-region").textContent = msg; }

function celebrate(msg) {
  announce(msg);
  if (!state.settings.celebrations) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const box = $("#celebration");
  box.innerHTML = Array.from({ length: 24 }, (_, i) =>
    `<i style="left:${(i * 41) % 100}%;animation-delay:${(i % 8) * 0.08}s"></i>`).join("");
  box.hidden = false;
  setTimeout(() => { box.hidden = true; box.innerHTML = ""; }, 2200);
}

function showToast(msg, withUndo = true) {
  const toast = $("#toast");
  toast.innerHTML = `<span>${esc(msg)}</span>${withUndo ? '<button type="button" id="toast-undo">Undo</button>' : ""}<i class="toast-countdown" aria-hidden="true"></i>`;
  toast.hidden = false;
  announce(msg);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 9000);
  applyDemoLimitState(toast);
  const undoBtn = $("#toast-undo");
  if (undoBtn) undoBtn.addEventListener("click", async () => {
    const prev = undoStack.pop();
    if (prev) { state = prev; await save(); render(); }
    toast.hidden = true;
    announce("Undone.");
  });
}

function etsyUrl() {
  // Seller sets ETSY_LINK in calc.js. Buyers never see an admin field.
  return (ETSY_LINK || "").trim();
}

/* ---------- demo click counting ----------
   Only main-navbar/section navigation and merely closing or
   dismissing a popup, sheet, banner or open section are free — ×,
   Close, Cancel, Dismiss, Back, Done, Okay, Got it, Later, Not now
   and Skip for now included, plus Escape/backdrop dismissal. Opening
   the popup/section counts; closing it never does. Every other
   trusted click on a button, link, summary, select or toggle/control
   counts once — including Appearance colour palette and
   light/dark/system, view switches, open/save, Undo and Reset.
   Typing in text fields, scrolling and plain background clicks are
   free. The counter lives only in this open page: reloading or
   opening the demo in a new tab starts again at 15. At zero, every
   non-navbar control is aria-disabled (still focusable so
   keyboard/screen-reader users can reach it and hear the limit popup);
   close/dismiss controls, the popup's purchase control and the skip
   link stay usable. */
const DEMO_CONTROL_SELECTOR =
  'button, a[href], summary, select, [role="button"], [role="switch"], ' +
  'input[type="checkbox"], input[type="radio"], input[type="button"], ' +
  'input[type="submit"], input[type="reset"], input[type="file"], ' +
  'input[type="color"], input[type="range"], input[type="image"]';
let demoActionCredit = false; // the counted click that may finish its action
let lastDemoClick = null;
let demoLimitPopupTimer = null;
const demoCountedControls = new WeakSet(); // click already counted; its change/submit is the same action
const demoControlValues = new WeakMap(); // last allowed value, to revert blocked keyboard changes

function demoControlKind(control) {
  if (!control) return "none";
  const tag = (control.tagName || "").toLowerCase();
  if (tag === "button" || control.getAttribute?.("role") === "button") return "button";
  if (tag === "a") return "link";
  if (tag === "summary") return "summary";
  if (tag === "select") return "select";
  if (tag === "input") {
    const type = (control.type || "").toLowerCase();
    if (type === "checkbox" || type === "radio") return "toggle";
    if (["button", "submit", "reset", "image"].includes(type)) return "button";
    if (["range", "color", "file"].includes(type)) return type;
  }
  if (control.getAttribute?.("role") === "switch") return "toggle";
  return "none";
}
function findDemoControl(target) {
  if (!target || typeof target.closest !== "function") return null;
  const direct = target.closest(DEMO_CONTROL_SELECTOR);
  if (direct) return direct;
  const label = target.closest("label");
  const labelled = label?.control ||
    (label?.htmlFor ? document.getElementById(label.htmlFor) : null);
  return demoControlKind(labelled) === "none" ? null : labelled;
}
function isMainNavControl(control) {
  // Main navbar (sidebar/bottom bar) plus the in-page section subnav/menu
  // cards: on phones those are the only way to reach each section, so they
  // stay free/enabled for viewing. Everything else counts.
  if (control?.dataset?.action === "goto-view" ||
      control?.dataset?.action === "goto-section") return true;
  return Boolean(control?.closest(".sidebar-nav, .tab-bar") &&
    (control.hasAttribute("data-view") ||
     control.dataset?.action === "toggle-side-group"));
}
function isDemoLimitControl(control) {
  const sheet = document.getElementById("sheet");
  return Boolean(sheet?.dataset.demoLimit === "1" && control?.closest("#sheet"));
}
function isCloseControl(control) {
  // Any control that merely closes/dismisses never spends a demo
  // change: the sheet ×, Cancel/Dismiss/Done/Okay/Got it in a dialog,
  // banner Later/Not now, onboarding Skip for now, Back links, and
  // closing an already-open fold. Dynamically generated controls are
  // recognised from their action/id/label, not a fixed element list.
  if (!control) return false;
  return isDemoCloseControl({
    action: control.dataset?.action || "",
    id: control.id || "",
    label: control.textContent || "",
    ariaLabel: control.getAttribute?.("aria-label") || "",
    demoFree: control.dataset?.demoFree || "",
    inDialog: Boolean(control.closest?.("dialog")),
    formMethod: control.form?.method || control.closest?.("form")?.method || "",
    className: typeof control.className === "string" ? control.className : "",
    isOpenSummary: (control.tagName || "").toLowerCase() === "summary" &&
      Boolean(control.closest?.("details")?.open),
  }) || Boolean(control.closest?.(".sheet-close-form"));
}
function demoDecisionFor(control, trusted = true) {
  return demoControlDecision({
    demo: Boolean(state.settings.demo), used: demoUsed, trusted,
    kind: demoControlKind(control),
    inMainNav: isMainNavControl(control),
    inLimitPopup: isDemoLimitControl(control),
    isSkipLink: Boolean(control?.classList?.contains("skip-link")),
    isCloseControl: isCloseControl(control),
  });
}
function renderDemoBanner() {
  const demoBanner = document.getElementById("demo-banner");
  if (!demoBanner) return;
  demoBanner.hidden = !state.settings.demo;
  if (!state.settings.demo) return;
  const left = demoChangesLeft(demoUsed);
  const url = etsyUrl();
  demoBanner.innerHTML = left > 0
    ? `<span class="demo-banner-text"><strong>ADHD planner 2027 demo</strong> · ${left}/${DEMO_CHANGE_LIMIT} free changes left · sample numbers. Navbar/section navigation and closing/dismissing a popup are free; other button/toggle clicks count. Every new page load starts again at 15; resetting sample numbers on this page does not refill changes.${url ? "" : " Get the full version on Etsy for unlimited use."}</span>
       <span class="demo-banner-actions">${url ? `<a class="btn btn-small" style="text-decoration:none" href="${esc(url)}" target="_blank" rel="noopener">Get the full version</a>` : ""}
       <button type="button" class="btn btn-small btn-soft" data-action="demo-reset">Reset</button>
       <button type="button" class="btn btn-small btn-ghost" data-action="demo-exit">My numbers</button></span>`
    : `<span class="demo-banner-text"><strong>ADHD planner 2027 demo</strong> · free changes used up. Navbar/section navigation is still free to view; other buttons are disabled on this page. Reload or open the demo in a new tab to start again at 15.</span>
       <span class="demo-banner-actions">${url ? `<a class="btn btn-small" style="text-decoration:none" href="${esc(url)}" target="_blank" rel="noopener">Get the full version</a>` : ""}
       <button type="button" class="btn btn-small btn-soft" data-action="demo-reset">Reset</button>
       <button type="button" class="btn btn-small btn-ghost" data-action="demo-exit">My numbers</button></span>`;
}
function applyDemoLimitState(root = document) {
  const limited = Boolean(state.settings.demo && !canDemoChange(demoUsed));
  root.querySelectorAll?.(DEMO_CONTROL_SELECTOR).forEach((control) => {
    const exempt = isMainNavControl(control) || isDemoLimitControl(control) ||
      isCloseControl(control) ||
      control.classList?.contains("skip-link");
    if (limited && !exempt) {
      control.setAttribute("aria-disabled", "true");
      control.dataset.demoDisabled = "1";
      control.classList.add("demo-disabled");
    } else if (control.dataset.demoDisabled === "1") {
      control.removeAttribute("aria-disabled");
      delete control.dataset.demoDisabled;
      control.classList.remove("demo-disabled");
    }
  });
}
function openDemoLimit() {
  const sheet = document.getElementById("sheet");
  if (sheet?.open && sheet.dataset.demoLimit === "1") return;
  const url = etsyUrl();
  openSheet("Free limit reached", `
    <p>${esc(DEMO_LIMIT_MESSAGE)}</p>
    <p class="muted">You can still use the navbar to view every section.</p>
    ${url
      ? `<p><a class="btn btn-big" style="text-align:center;text-decoration:none" href="${esc(url)}" target="_blank" rel="noopener">Purchase from our store</a></p>`
      : ""}
    <button type="button" class="btn btn-soft btn-block" data-action="close-sheet">Keep looking around</button>`);
  sheet.dataset.demoLimit = "1";
  applyDemoLimitState();
  announce(DEMO_LIMIT_MESSAGE);
  sheet.querySelector("a[href], [data-action='close-sheet']")?.focus();
}
function scheduleDemoLimitPopup() {
  clearTimeout(demoLimitPopupTimer);
  // Let the 15th click finish its own action first, then show the popup.
  demoLimitPopupTimer = setTimeout(() => {
    if (state.settings.demo && !canDemoChange(demoUsed)) openDemoLimit();
  }, 0);
}
// Spend one demo change for a counted interaction. Returns false at zero.
function consumeDemoChange() {
  if (!state.settings.demo) return true;
  if (!canDemoChange(demoUsed)) { openDemoLimit(); return false; }
  demoUsed = nextDemoUsed(demoUsed);
  demoActionCredit = true;
  renderDemoBanner();
  applyDemoLimitState();
  if (!canDemoChange(demoUsed)) scheduleDemoLimitPopup();
  return true;
}
// Back/forward-cache restore is a fresh opening of the page even
// though the script does not rerun: start the demo again at 15.
window.addEventListener("pageshow", (e) => {
  if (!e.persisted || !state.settings.demo) return;
  clearTimeout(demoLimitPopupTimer);
  resetDemoChanges();
  if (document.getElementById("sheet")?.dataset.demoLimit === "1") closeSheet();
  render();
});
function blockDemoEvent(e) {
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation?.();
  openDemoLimit();
}
// Capture phase, before every app handler: count or block the click.
document.addEventListener("click", (e) => {
  const control = findDemoControl(e.target);
  if (!control) return;
  const decision = demoDecisionFor(control, e.isTrusted);
  if (decision === "ignore" || decision === "free") return;
  const controlId = control.id || control.dataset?.action || control.textContent?.trim() || demoControlKind(control);
  if (isDuplicateDemoClick(lastDemoClick, controlId, e.timeStamp)) {
    // Label + its checkbox synthetic click: one user action, already counted.
    if (decision === "block") blockDemoEvent(e);
    return;
  }
  lastDemoClick = { controlId, at: e.timeStamp };
  if (decision === "block") { blockDemoEvent(e); return; }
  demoCountedControls.add(control);
  consumeDemoChange();
}, true);
// At zero, stop the press itself so selects/summaries/links never open.
document.addEventListener("pointerdown", (e) => {
  if (!e.isTrusted || !state.settings.demo || canDemoChange(demoUsed)) return;
  const control = findDemoControl(e.target);
  if (control && demoDecisionFor(control, true) === "block") blockDemoEvent(e);
}, true);
function rememberDemoControlValue(control) {
  if (!control) return;
  demoControlValues.set(control, control.type === "checkbox" || control.type === "radio"
    ? control.checked : control.value);
}
document.addEventListener("focusin", (e) => rememberDemoControlValue(findDemoControl(e.target)), true);
// Keyboard-driven select/range/colour/file/toggle changes have no counted
// click; count them here. A change following its counted click is free.
function guardDemoControlChange(e) {
  if (!e.isTrusted || !state.settings.demo) return;
  const control = findDemoControl(e.target);
  const kind = demoControlKind(control);
  if (!["select", "toggle", "range", "color", "file"].includes(kind)) return;
  if (demoDecisionFor(control, true) === "free") return;
  if (demoCountedControls.has(control)) {
    if (e.type === "change") demoCountedControls.delete(control);
    rememberDemoControlValue(control);
    return;
  }
  if (e.type === "input" && kind !== "range" && kind !== "color") return;
  if (!canDemoChange(demoUsed)) {
    const previous = demoControlValues.get(control);
    if (control.type === "checkbox" || control.type === "radio") control.checked = Boolean(previous);
    else if (control.type === "file") control.value = "";
    else if (previous !== undefined) control.value = previous;
    blockDemoEvent(e);
    return;
  }
  // Only an input stream (range/colour drag) needs the marker until its
  // closing change; a change counted here must not make the next one free.
  if (e.type === "input") demoCountedControls.add(control);
  consumeDemoChange();
  rememberDemoControlValue(control);
}
document.addEventListener("change", guardDemoControlChange, true);
document.addEventListener("input", guardDemoControlChange, true);
// Enter-key form submits have no counted submit-button click; count/block.
document.addEventListener("submit", (e) => {
  if (!e.isTrusted || !state.settings.demo) return;
  const submitter = e.submitter || null;
  // A close control may submit its method="dialog" form to dismiss
  // the popup; that dismissal is free, so its submit must not count.
  if (isCloseControl(submitter) ||
      (e.target?.method || "").toLowerCase() === "dialog") return;
  if (submitter && demoCountedControls.has(submitter)) {
    demoCountedControls.delete(submitter);
    return;
  }
  if (!canDemoChange(demoUsed)) { blockDemoEvent(e); return; }
  consumeDemoChange();
}, true);

// Mutations no longer spend a change themselves — the initiating click
// already did. The credit lets the 15th click finish; an uncounted
// mutation at zero is blocked instead of slipping past.
async function mutate(msg, fn, celebrationMsg = null, opts = {}) {
  if (state.settings.demo && !opts.free && !canDemoChange(demoUsed) && !demoActionCredit) {
    openDemoLimit();
    return false;
  }
  demoActionCredit = false;
  undoStack.push(clone(state));
  if (undoStack.length > 30) undoStack.shift();
  fn(state);
  await save();
  render();
  showToast(msg);
  if (celebrationMsg) celebrate(celebrationMsg);
  return true;
}

function download(filename, text, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- small visual helpers ---------- */
function ringSVG(percent, label, sub = "") {
  const r = 52, c = 2 * Math.PI * r;
  const filled = (Math.max(0, Math.min(100, percent)) / 100) * c;
  return `<div class="ring-wrap" role="img" aria-label="${esc(label)}">
    <svg class="ring" viewBox="0 0 128 128" aria-hidden="true">
      <circle class="ring-track" cx="64" cy="64" r="${r}"></circle>
      <circle class="ring-fill" cx="64" cy="64" r="${r}"
        stroke-dasharray="${filled.toFixed(1)} ${c.toFixed(1)}"></circle>
    </svg>
    <div class="ring-center"><strong>${Math.round(percent)}%</strong>${sub ? `<span>${esc(sub)}</span>` : ""}</div>
  </div>`;
}
function emptyState(text) {
  return `<div class="empty-state">
    <svg viewBox="0 0 96 64" aria-hidden="true" class="empty-art">
      <circle cx="48" cy="26" r="14" class="art-sun"></circle>
      <path d="M8 54 Q30 38 48 50 T88 50" class="art-hill"></path>
      <path d="M20 58 Q48 46 76 58" class="art-hill soft"></path>
    </svg>
    <p>${esc(text)}</p>
  </div>`;
}
const catLabel = (c) => `${c.icon || "●"} ${c.name}`;

/* ---------- declutter: collapsible sections ---------- */
// Secondary sections live in closed-by-default expanders so each page leads
// with what matters. Open state survives re-renders; sidebar shortcuts open
// the section they jump to. Opening/closing a fold counts in demo.
const openFolds = new Set();
const closedFolds = new Set();
function foldOpen(id, title, hint = "", defaultOpen = false, card = true) {
  const open = openFolds.has(id) || (defaultOpen && !closedFolds.has(id));
  return `<details class="${card ? "card fold-card" : "fold-inner"}" id="${id}" data-fold="${id}"${open ? " open" : ""}>
    <summary class="fold-summary"><span class="fold-head"><span class="fold-title">${title}</span>${hint ? `<span class="fold-hint">${hint}</span>` : ""}</span><span class="fold-chevron" aria-hidden="true">›</span></summary>
    <div class="fold-body">`;
}
const foldClose = () => `</div></details>`;
function viewHead(title, sub) {
  return `<div class="view-head"><h1>${title}</h1><p>${sub}</p></div>`;
}
document.addEventListener("toggle", (e) => {
  const d = e.target;
  if (d && d.dataset && d.dataset.fold) {
    if (d.open) { openFolds.add(d.dataset.fold); closedFolds.delete(d.dataset.fold); }
    else { closedFolds.add(d.dataset.fold); openFolds.delete(d.dataset.fold); }
  }
}, true);

/* ---------- pages: one section per page, grouped plainly ---------- */
// Sidebar/bottom-bar items are real pages. Each page shows one main section
// (plus a tucked-away extra where it belongs), so nothing dumps everything
// at once. Group "home" pages are simple menus, mainly for phones.
const GROUPS = {
  plan: { label: "Plan", home: "plan-home",
    help: "Your money for the month. Pick one page — each shows one thing.",
    pages: [
      ["month", "Month", "Income, spending and charts for the month"],
      ["envelopes", "Envelopes", "A budget envelope for each category"],
      ["calendar", "Calendar", "Bills and paydays on a calendar"],
      ["bills", "Bills", "All your bills and reminders"],
    ] },
  goals: { label: "Goals", home: "goals-home",
    help: "Saving up and paying down, one page at a time.",
    pages: [
      ["savings", "Savings", "Funds you are building up"],
      ["debt", "Debt", "Balances, minimums and payoff order"],
      ["everyday", "Everyday goals", "Small steady goals, money or not"],
      ["pause", "Pause list", "Park a buy for 24 hours, then decide"],
    ] },
  more: { label: "More", home: "more-home",
    help: "Setup, history, colours and settings.",
    pages: [
      ["setup", "Guided setup", "Eight small steps to get set up"],
      ["history", "History", "Search and fix any entry"],
      ["yearly", "Yearly review", "The year at a glance"],
      ["settings", "Appearance & settings", "Colour themes, dark mode and money settings"],
      ["space", "Backup & your link", "Share access, backups and your personal link"],
      ["about", "About & help", "Privacy, installing and shortcuts"],
    ] },
};
const VIEWS = {
  today: { tab: "today", sections: null },
  "plan-home": { tab: "plan", sections: [] },
  month: { tab: "plan", sections: ["dashboard-card", "spending-card"] },
  envelopes: { tab: "plan", sections: ["envelopes-card"] },
  calendar: { tab: "plan", sections: ["calendar-card"] },
  bills: { tab: "plan", sections: ["bills-card", "plan-card"] },
  "goals-home": { tab: "goals", sections: [] },
  savings: { tab: "goals", sections: ["savings-card"] },
  debt: { tab: "goals", sections: ["debt-card"] },
  everyday: { tab: "goals", sections: ["life-goals-card"] },
  pause: { tab: "goals", sections: ["pause-card"] },
  "more-home": { tab: "more", sections: [] },
  setup: { tab: "more", sections: ["setup-card", "insights-card"] },
  history: { tab: "more", sections: ["history-card"] },
  yearly: { tab: "more", sections: ["yearly-card"] },
  settings: { tab: "more", sections: ["appearance-card", "settings-card"] },
  space: { tab: "more", sections: ["account-card", "share-card", "backup-card", "personal-card", "demo-card"] },
  about: { tab: "more", sections: ["about-card"] },
};
const SECTION_VIEW = {
  "dashboard-card": "month", "spending-card": "month", "envelopes-card": "envelopes",
  "calendar-card": "calendar", "bills-card": "bills", "plan-card": "bills",
  "savings-card": "savings", "debt-card": "debt", "life-goals-card": "everyday",
  "pause-card": "pause", "setup-card": "setup", "insights-card": "setup",
  "history-card": "history", "yearly-card": "yearly", "appearance-card": "settings",
  "settings-card": "settings", "backup-card": "space", "personal-card": "space",
  "demo-card": "space", "share-card": "space", "account-card": "space", "about-card": "about",
};
let currentView = "today";
const collapsedSideGroups = new Set(); // sidebar groups the user folded away
function pageLabel(view) {
  for (const g of Object.values(GROUPS)) {
    const page = g.pages.find(([id]) => id === view);
    if (page) return page[1];
  }
  return "Today";
}
function setView(view) {
  if (!VIEWS[view]) view = "today";
  currentView = view;
  document.title = `${pageLabel(view) === "Today" && view !== "today" ? (GROUPS[VIEWS[view].tab]?.label || "Today") : pageLabel(view)} · ADHD planner 2027`;
  try {
    const url = new URL(window.location.href);
    if (view === "today") url.searchParams.delete("view"); else url.searchParams.set("view", view);
    window.history.replaceState(null, "", url);
  } catch { /* file:// offline copy: title still updates */ }
  // The group containing the current page always starts open.
  collapsedSideGroups.delete(VIEWS[view].tab);
  currentTab = VIEWS[view].tab;
  const lr = document.getElementById("live-region"); if (lr) lr.textContent = "";
  const first = (VIEWS[view].sections || [])[0];
  if (first) { openFolds.add(first); closedFolds.delete(first); }
}
function applyView() {
  const view = VIEWS[currentView] || VIEWS.today;
  currentTab = view.tab;
  ["today", "plan", "goals", "more"].forEach((t) => { $(`#tab-${t}`).hidden = t !== currentTab; });
  document.querySelectorAll(".subnav-slot").forEach((slot) => {
    const group = GROUPS[slot.dataset.group];
    if (!group) return;
    const isHome = currentView === group.home;
    slot.innerHTML = `
      <div class="view-head"><h1>${isHome ? group.label : pageLabel(currentView)}</h1>
      <p>${isHome ? group.help : (group.pages.find(([id]) => id === currentView)?.[2] || group.help)}</p></div>
      <div class="chips subnav" role="group" aria-label="${group.label} pages">
        <button type="button" class="chip" data-action="goto-view" data-value="${group.home}" aria-pressed="${isHome}">All</button>
        ${group.pages.map(([id, label]) =>
          `<button type="button" class="chip" data-action="goto-view" data-value="${id}" aria-pressed="${currentView === id}">${label}</button>`).join("")}
      </div>
      ${isHome ? `<div class="menu-grid">${group.pages.map(([id, label, desc]) =>
        `<button type="button" class="menu-card" data-action="goto-view" data-value="${id}">
          <span class="menu-text"><strong>${label}</strong><span>${desc}</span></span>
          <span class="menu-chevron" aria-hidden="true">›</span></button>`).join("")}</div>` : ""}`;
  });
  const panel = $(`#tab-${currentTab}`);
  if (panel) {
    [...panel.children].forEach((child) => {
      child.hidden = view.sections
        ? !(child.classList.contains("subnav-slot") || view.sections.includes(child.id))
        : false;
    });
  }
  document.querySelectorAll("[data-side-group]").forEach((box) => {
    box.hidden = collapsedSideGroups.has(box.dataset.sideGroup);
  });
  document.querySelectorAll('[data-action="toggle-side-group"]').forEach((btn) => {
    btn.setAttribute("aria-expanded", String(!collapsedSideGroups.has(btn.dataset.value)));
  });
  document.querySelectorAll("[data-view]").forEach((btn) => {
    const active = btn.dataset.view === currentView ||
      (btn.classList.contains("tab-btn") && VIEWS[btn.dataset.view]?.tab === currentTab);
    btn.classList.toggle("is-active", active);
    if (btn.dataset.view === currentView) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
}

/* ---------- sheets (dialogs) ---------- */
function openSheet(title, html) {
  $("#sheet-title").textContent = title;
  $("#sheet-body").innerHTML = html;
  const sheet = $("#sheet");
  delete sheet.dataset.demoLimit;
  if (!sheet.open) sheet.showModal();
  applyDemoLimitState(sheet);
  const first = sheet.querySelector("input, select, button:not(.icon-btn)");
  if (first) first.focus();
}
function closeSheet() {
  const s = $("#sheet");
  delete s.dataset.demoLimit;
  if (s.open) s.close();
}
// Dismissing the sheet is free in the demo, however it is done: any
// close/dismiss button (exempt above), Escape (native dialog cancel, never
// intercepted or counted here), or clicking the backdrop.
$("#sheet").addEventListener("click", (e) => {
  const sheet = e.currentTarget;
  if (isDialogBackdropClick({
    targetIsDialog: e.target === sheet,
    x: e.clientX, y: e.clientY, rect: sheet.getBoundingClientRect(),
  })) closeSheet();
});


function trackContext(type, targetId) {
  const month = todayISO().slice(0, 7);
  if (type === "spending") {
    const c = state.categories.find((x) => x.id === targetId);
    if (!c) return "";
    const st = envelopeStatus(state, c, month);
    return st.remainingMinor >= 0
      ? `${c.name}: ${money(st.remainingMinor)} left of ${money(st.budgetMinor)} this month.`
      : `${c.name}: ${money(-st.remainingMinor)} over the ${money(st.budgetMinor)} budget this month. That happens; the number still works.`;
  }
  if (type === "debt") {
    const d = state.debts.find((x) => x.id === targetId);
    return d ? `${d.name}: ${money(d.balanceMinor)} left, minimum ${money(d.minimumMinor)}.` : "Add a debt in Goals first.";
  }
  if (type === "savings") {
    const g = state.goals.find((x) => x.id === targetId);
    return g ? `${g.name}: ${money(g.savedMinor)} saved of ${money(g.targetMinor)} target.` : "Add a savings fund in Goals first.";
  }
  if (type === "bill") return "This adds a bill due on the date you pick. It counts in your safe number straight away, and you mark it paid when you pay it.";
  const src = state.incomeSources.find((x) => x.id === targetId);
  if (src) return `${src.name}: ${money(incomeReceivedForSource(state, src.id, month))} received of ${money(src.expectedMinor)} expected this month.`;
  return "Only add money that has actually arrived. That keeps your number honest and calm.";
}

function trackOptions(type) {
  if (type === "spending") return state.categories.map((c) => ({ id: c.id, label: catLabel(c) }));
  if (type === "debt") return state.debts.filter((d) => d.balanceMinor > 0).map((d) => ({ id: d.id, label: `${d.icon || "◆"} ${d.name}` }));
  if (type === "savings") return state.goals.map((g) => ({ id: g.id, label: `${g.icon || "♥"} ${g.name}` }));
  if (type === "bill") return state.categories.map((c) => ({ id: c.id, label: catLabel(c) }));
  return [...state.incomeSources.map((s) => ({ id: s.id, label: s.name })), { id: "", label: "Other income" }];
}

function openTrack(presetType = "spending", preset = {}) {
  let type = presetType;
  const titles = { spending: "Track spending", debt: "Track a debt payment", savings: "Track savings", income: "Track income", bill: "Add a bill" };
  openSheet(titles[type] || "Track", `
    <form id="track-form" novalidate>
      <p class="field" id="track-type-label">What are you adding?</p>
<div class="chips track-types" role="group" aria-labelledby="track-type-label">
        ${[["spending","Spending"],["income","Income"],["bill","Bill"],["savings","Savings"],["debt","Debt payment"]]
          .map(([v,l]) => `<button type="button" class="chip" data-track-type="${v}" aria-pressed="${v === type}">${l}</button>`).join("")}
      </div>
      <label class="field" for="track-amount">Amount</label>
      <input id="track-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required autocomplete="off" placeholder="0.00"
             value="${preset.amountMinor ? toMajor(preset.amountMinor) : ""}">
      <div class="keypad" role="group" aria-label="Quick amounts">
        ${[5, 10, 20, 50].map((n) => `<button type="button" class="key" data-quick="${n}">+${n}</button>`).join("")}
        <button type="button" class="key" data-quick="clear">Clear</button>
      </div>
      <label class="field" for="track-target" id="track-target-label">Category</label>
      <select id="track-target" name="target"></select>
      <p class="hint" id="track-context" aria-live="polite"></p>
      <label class="field" for="track-date">Date</label>
      <input id="track-date" name="date" type="date" value="${preset.date || todayISO()}" required>
      <label class="field" for="track-note">Note (optional)</label>
      <input id="track-note" name="note" type="text" autocomplete="off" placeholder="e.g. Groceries" value="${esc(preset.note || "")}">
      <label class="check-row"><input type="checkbox" name="recurring"> This repeats every month</label>
      <label class="check-row" id="track-advance-row" hidden><input type="checkbox" name="advance">
        This was payday — move to the next payday (${esc(state.settings.payFrequency)})</label>
      <p class="form-error" id="track-error" role="alert" hidden></p>
      <div class="sheet-footer">
        <button type="button" class="btn btn-ghost" data-action="close-sheet">Cancel</button>
        <button class="btn btn-big sheet-save" type="submit">Save</button>
      </div>
    </form>`);
  const targetSel = $("#track-target");
  const labels = { spending: "Category", debt: "Which debt?", savings: "Which fund?", income: "Income source", bill: "Category" };
  function refresh() {
    $("#sheet-title").textContent = titles[type];
    $("#track-target-label").textContent = labels[type];
    const options = trackOptions(type);
    targetSel.innerHTML = options.length
      ? options.map((o) => `<option value="${esc(o.id)}" ${preset.targetId === o.id ? "selected" : ""}>${esc(o.label)}</option>`).join("")
      : '<option value="">Nothing to choose yet</option>';
    if (type === "spending" && !preset.targetId) {
      const recent = recentCategoryIds(state, 1)[0];
      if (recent) targetSel.value = recent;
    }
    $("#track-context").textContent = trackContext(type, targetSel.value);
    $("#track-note").placeholder = type === "bill" ? "Bill name, e.g. Electricity" : "e.g. Groceries";
    $("#track-advance-row").hidden = type !== "income" || state.settings.payFrequency === "irregular";
    $("#sheet-body").querySelectorAll("[data-track-type]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.trackType === type)));
  }
  refresh();
  $("#sheet-body").querySelectorAll("[data-track-type]").forEach((b) =>
    b.addEventListener("click", () => { type = b.dataset.trackType; preset.targetId = null; refresh(); }));
  targetSel.addEventListener("change", () => { $("#track-context").textContent = trackContext(type, targetSel.value); });
  const amountInput = $("#track-amount");
  $("#sheet-body").querySelectorAll("[data-quick]").forEach((key) => {
    key.addEventListener("click", () => {
      if (key.dataset.quick === "clear") amountInput.value = "";
      else amountInput.value = String((Number(amountInput.value) || 0) + Number(key.dataset.quick));
      amountInput.focus();
    });
  });
  $("#track-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const problem = validateMoneyInput(fd.get("amount"));
    const err = $("#track-error");
    if (problem) { err.textContent = problem; err.hidden = false; amountInput.focus(); return; }
    if ((type === "debt" || type === "savings") && !targetSel.value) {
      err.textContent = type === "debt" ? "Add a debt in the Goals tab first." : "Add a savings fund in the Goals tab first.";
      err.hidden = false; return;
    }
    const messages = {
      spending: "Saved. Your number is up to date.",
      debt: "Debt payment saved. Steady progress.",
      savings: "Saved. Small steps count.",
      income: "Income added. Your number has room to breathe.",
      bill: "Bill added. It is in your safe number now.",
    };
    closeSheet();
    await mutate(messages[type], (s) => trackEntry(s, {
      type, amountMinor: toMinor(fd.get("amount")), targetId: targetSel.value,
      date: fd.get("date"), note: fd.get("note"),
      recurring: fd.get("recurring") === "on", advancePayday: fd.get("advance") === "on",
    }), type === "savings" || type === "income" ? "Nice. That counts." : null);
  });
}

function openSpent(preset = {}) { openTrack("spending", preset); }
function openIncome(preset = {}) { openTrack("income", preset); }

function openGuide() {
  openSheet("How ADHD planner 2027 works", `
    <p class="muted">One calm number, four simple tabs. Here is the whole idea.</p>
    <div class="guide-grid">
      <div class="guide-card">
        <svg viewBox="0 0 96 64" aria-hidden="true"><circle cx="48" cy="30" r="20" class="art-ring"></circle><path d="M38 30l7 7 13-14" class="art-tick"></path></svg>
        <h3>1. Your safe number</h3>
        <p>Balance, minus bills, planned savings, debt minimums and a buffer. What is left is safe to spend until payday, with a gentle per-day guide.</p>
      </div>
      <div class="guide-card">
        <svg viewBox="0 0 96 64" aria-hidden="true"><rect x="18" y="14" width="60" height="38" rx="8" class="art-box"></rect><path d="M18 26h60" class="art-line"></path><circle cx="66" cy="39" r="4" class="art-dot"></circle></svg>
        <h3>2. Envelopes for the month</h3>
        <p>Each category is an envelope with a budget. See what is left, what is near, and carry unspent money forward if you like.</p>
      </div>
      <div class="guide-card">
        <svg viewBox="0 0 96 64" aria-hidden="true"><rect x="16" y="12" width="64" height="42" rx="8" class="art-box"></rect><path d="M16 24h64M32 12v10M64 12v10" class="art-line"></path><circle cx="32" cy="38" r="4" class="art-dot"></circle><circle cx="56" cy="38" r="4" class="art-dot soft"></circle></svg>
        <h3>3. Calendar, no surprises</h3>
        <p>Bills, income, savings and debt days sit on one calendar. Tap a day to add something, tap an item to change it.</p>
      </div>
      <div class="guide-card">
        <svg viewBox="0 0 96 64" aria-hidden="true"><circle cx="48" cy="26" r="13" class="art-sun"></circle><path d="M10 54 Q32 40 48 50 T86 50" class="art-hill"></path></svg>
        <h3>4. Goals at your pace</h3>
        <p>Savings funds, debt payoff in the order you choose, everyday goals, and a 24-hour pause list for impulse buys.</p>
      </div>
    </div>
    <p class="hint">No bank connection, no analytics. Your budget stays on this device and works offline; online, only your login details are stored on the server. Export a backup now and then to keep it safe.</p>
    <p><button type="button" class="btn btn-big" id="guide-close">Got it</button></p>`);
  $("#guide-close").addEventListener("click", closeSheet);
}

function openCalendarAdd(date) {
  openSheet(`Add to ${friendlyDate(date)}`, `
    <form id="cal-add-form" novalidate>
      <label class="field" for="cal-type">Type</label>
      <select id="cal-type" name="type">
        <option value="bill">Bill due</option><option value="income">Income expected</option>
        <option value="savings">Savings move</option><option value="debt">Debt payment</option><option value="note">Note only (no money moves)</option>
      </select>
      <label class="field" for="cal-title">Title</label>
      <input id="cal-title" name="title" required placeholder="e.g. Electricity">
      <label class="field" for="cal-amount">Amount</label>
      <input id="cal-amount" name="amount" type="number" inputmode="decimal" min="0" step="0.01">
      <label class="field" for="cal-date">Date</label>
      <input id="cal-date" name="date" type="date" value="${date}" required>
      <label class="field" for="cal-repeat">Repeats</label>
      <select id="cal-repeat" name="repeat">
        <option value="none">Once</option><option value="weekly">Weekly</option>
        <option value="biweekly">Every 2 weeks</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option>
      </select>
      <label class="field" for="cal-note">Note (optional)</label>
      <input id="cal-note" name="note" type="text">
      <p class="form-error" id="cal-error" role="alert" hidden></p>
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Add to calendar</button></p>
    </form>`);
  $("#cal-add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (!String(fd.get("title") || "").trim()) {
      const err = $("#cal-error"); err.textContent = "Give it a short title."; err.hidden = false; return;
    }
    closeSheet();
    await mutate("Added to your calendar.", (s) => {
      if (fd.get("type") === "bill") {
        s.bills.push({ id: uid(), name: fd.get("title"), amountMinor: toMinor(fd.get("amount") || 0),
          dueDate: fd.get("date"), paid: false, paidAt: null, repeat: fd.get("repeat") });
      } else {
        s.calendarEvents.push({ id: uid(), title: fd.get("title"), type: fd.get("type"),
          amountMinor: toMinor(fd.get("amount") || 0), date: fd.get("date"),
          repeat: fd.get("repeat"), done: false, applied: false, note: fd.get("note") || "" });
      }
    });
  });
}

function openEditEvent(id) {
  const ev = state.calendarEvents.find((x) => x.id === id);
  if (!ev) return;
  openSheet("Edit calendar entry", `
    <form id="edit-event-form" novalidate>
      <label class="field" for="ee-title">Title</label>
      <input id="ee-title" name="title" required value="${esc(ev.title)}">
      <label class="field" for="ee-amount">Amount</label>
      <input id="ee-amount" name="amount" type="number" inputmode="decimal" min="0" step="0.01" value="${toMajor(ev.amountMinor)}">
      <label class="field" for="ee-date">Date</label>
      <input id="ee-date" name="date" type="date" required value="${ev.date}">
      <label class="field" for="ee-repeat">Repeats</label>
      <select id="ee-repeat" name="repeat">
        ${[["none","Once"],["weekly","Weekly"],["biweekly","Every 2 weeks"],["monthly","Monthly"],["yearly","Yearly"]]
          .map(([v,l]) => `<option value="${v}" ${ev.repeat === v ? "selected" : ""}>${l}</option>`).join("")}
      </select>
      <label class="field" for="ee-note">Note</label>
      <input id="ee-note" name="note" type="text" value="${esc(ev.note || "")}">
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Save changes</button></p>
    </form>
    <button type="button" class="btn btn-soft btn-block" id="ee-toggle">${ev.done ? "Mark as not done" : "Mark as done"}</button>
    <button type="button" class="btn btn-ghost btn-block" id="ee-delete">Delete this entry</button>`);
  $("#edit-event-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeSheet();
    await mutate("Calendar entry updated.", (s) => {
      const x = s.calendarEvents.find((y) => y.id === id);
      if (x) { x.title = fd.get("title"); x.amountMinor = toMinor(fd.get("amount") || 0);
        x.date = fd.get("date"); x.repeat = fd.get("repeat"); x.note = fd.get("note") || ""; }
    });
  });
  $("#ee-toggle").addEventListener("click", async () => {
    closeSheet();
    await mutate(ev.done ? "Marked as not done." : "Done. Nice and clear.",
      (s) => setCalendarEventDone(s, id, !ev.done));
  });
  $("#ee-delete").addEventListener("click", async () => {
    if (!window.confirm(`Delete “${ev.title}” from the calendar?`)) return;
    closeSheet();
    await mutate("Calendar entry deleted.", (s) => deleteCalendarEvent(s, id));
  });
}

function iconColorFields(prefix, item) {
  return `<div class="two-col">
    <div><label class="field" for="${prefix}-icon">Icon</label>
      <select id="${prefix}-icon" name="icon">
        ${CATEGORY_ICONS.map((i) => `<option value="${i}" ${item.icon === i ? "selected" : ""}>${i}</option>`).join("")}
      </select></div>
    <div><label class="field" for="${prefix}-color">Colour</label>
      <select id="${prefix}-color" name="color">
        ${CATEGORY_COLORS.map((c) => `<option value="${c}" ${item.color === c ? "selected" : ""}>${c}</option>`).join("")}
      </select></div>
  </div>`;
}

function openEditGoal(id) {
  const g = state.goals.find((x) => x.id === id);
  if (!g) return;
  openSheet("Edit savings fund", `
    <form id="edit-goal-form">
      <label class="field" for="eg-name">Name</label><input id="eg-name" name="name" required value="${esc(g.name)}">
      <div class="two-col">
        <div><label class="field" for="eg-target">Target</label><input id="eg-target" name="target" type="number" inputmode="decimal" min="0" step="0.01" value="${toMajor(g.targetMinor)}"></div>
        <div><label class="field" for="eg-planned">Plan before payday</label><input id="eg-planned" name="planned" type="number" inputmode="decimal" min="0" step="0.01" value="${toMajor(g.plannedMinor)}"></div>
      </div>
      <label class="field" for="eg-date">Target date (optional)</label>
      <input id="eg-date" name="targetDate" type="date" value="${g.targetDate || ""}">
      ${iconColorFields("eg", g)}
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Save fund</button></p>
    </form>
    <button type="button" class="btn btn-ghost btn-block" id="eg-delete">Delete fund</button>`);
  $("#edit-goal-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeSheet();
    await mutate("Fund updated.", (s) => {
      const x = s.goals.find((y) => y.id === id);
      if (x) { x.name = fd.get("name"); x.targetMinor = toMinor(fd.get("target") || 0);
        x.plannedMinor = toMinor(fd.get("planned") || 0); x.targetDate = fd.get("targetDate") || null;
        x.icon = fd.get("icon"); x.color = fd.get("color"); }
    });
  });
  $("#eg-delete").addEventListener("click", async () => {
    if (!window.confirm(`Delete the “${g.name}” fund? Money already saved stays in your balance history.`)) return;
    closeSheet();
    await mutate("Fund deleted.", (s) => { s.goals = s.goals.filter((x) => x.id !== id); });
  });
}

function openEditDebt(id) {
  const d = state.debts.find((x) => x.id === id);
  if (!d) return;
  openSheet("Edit debt", `
    <form id="edit-debt-form">
      <label class="field" for="ed-name">Name</label><input id="ed-name" name="name" required value="${esc(d.name)}">
      <div class="two-col">
        <div><label class="field" for="ed-balance">Balance left</label><input id="ed-balance" name="balance" type="number" inputmode="decimal" min="0" step="0.01" value="${toMajor(d.balanceMinor)}"></div>
        <div><label class="field" for="ed-min">Minimum</label><input id="ed-min" name="minimum" type="number" inputmode="decimal" min="0" step="0.01" value="${toMajor(d.minimumMinor)}"></div>
        <div><label class="field" for="ed-apr">Interest %</label><input id="ed-apr" name="apr" type="number" inputmode="decimal" min="0" step="0.1" value="${d.apr || 0}"></div>
        <div><label class="field" for="ed-date">Minimum due</label><input id="ed-date" name="date" type="date" value="${d.dueDate}"></div>
      </div>
      ${iconColorFields("ed", d)}
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Save debt</button></p>
    </form>
    <button type="button" class="btn btn-ghost btn-block" id="ed-delete">Delete debt</button>`);
  $("#edit-debt-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeSheet();
    await mutate("Debt updated.", (s) => {
      const x = s.debts.find((y) => y.id === id);
      if (x) { x.name = fd.get("name"); x.balanceMinor = toMinor(fd.get("balance") || 0);
        x.minimumMinor = toMinor(fd.get("minimum") || 0); x.apr = Number(fd.get("apr") || 0);
        x.dueDate = fd.get("date") || x.dueDate; x.icon = fd.get("icon"); x.color = fd.get("color");
        x.minimumPaid = x.balanceMinor <= 0 || debtMinimumRemainingMinor(x) <= 0; }
    });
  });
  $("#ed-delete").addEventListener("click", async () => {
    if (!window.confirm(`Delete the “${d.name}” debt?`)) return;
    closeSheet();
    await mutate("Debt deleted.", (s) => { s.debts = s.debts.filter((x) => x.id !== id); });
  });
}

function openEditLifeGoal(id) {
  const g = state.lifeGoals.find((x) => x.id === id);
  if (!g) return;
  openSheet("Edit goal", `
    <form id="edit-life-form">
      <label class="field" for="el-title">Goal</label><input id="el-title" name="title" required value="${esc(g.title)}">
      <label class="field" for="el-date">Target date (optional)</label><input id="el-date" name="targetDate" type="date" value="${g.targetDate || ""}">
      <label class="field" for="el-note">Note</label><input id="el-note" name="note" type="text" value="${esc(g.note || "")}">
      <div class="two-col">
        <div><label class="field" for="el-target">Money target (optional)</label><input id="el-target" name="target" type="number" inputmode="decimal" min="0" step="0.01" value="${g.targetMinor ? toMajor(g.targetMinor) : ""}"></div>
        <div><label class="field" for="el-saved">Saved so far</label><input id="el-saved" name="saved" type="number" inputmode="decimal" min="0" step="0.01" value="${g.savedMinor ? toMajor(g.savedMinor) : ""}"></div>
        <div><label class="field" for="el-monthly">Monthly contribution</label><input id="el-monthly" name="monthly" type="number" inputmode="decimal" min="0" step="0.01" value="${g.monthlyContributionMinor ? toMajor(g.monthlyContributionMinor) : ""}"></div>
      </div>
      <label class="field" for="el-status">Status</label>
      <select id="el-status" name="status">
        ${[["not-started","Not started"],["in-progress","In progress"],["done","Done"]]
          .map(([v,l]) => `<option value="${v}" ${g.status === v ? "selected" : ""}>${l}</option>`).join("")}
      </select>
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Save goal</button></p>
    </form>
    <button type="button" class="btn btn-ghost btn-block" id="el-delete">Delete goal</button>`);
  $("#edit-life-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeSheet();
    await mutate("Goal updated.", (s) => {
      const x = s.lifeGoals.find((y) => y.id === id);
      if (x) { x.title = fd.get("title"); x.targetDate = fd.get("targetDate") || null;
        x.note = fd.get("note") || ""; x.status = fd.get("status");
        x.targetMinor = toMinor(fd.get("target") || 0); x.savedMinor = toMinor(fd.get("saved") || 0);
        x.monthlyContributionMinor = toMinor(fd.get("monthly") || 0); }
    });
  });
  $("#el-delete").addEventListener("click", async () => {
    if (!window.confirm(`Delete the goal “${g.title}”?`)) return;
    closeSheet();
    await mutate("Goal deleted.", (s) => { s.lifeGoals = s.lifeGoals.filter((x) => x.id !== id); });
  });
}

function openEditTransaction(id) {
  const tx = state.transactions.find((t) => t.id === id);
  if (!tx) return;
  openSheet("Edit entry", `
    <form id="edit-tx-form" novalidate>
      <label class="field" for="etx-amount">Amount</label>
      <input id="etx-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required value="${toMajor(tx.amountMinor)}">
      <label class="field" for="etx-category">Category</label>
      <select id="etx-category" name="category">
        ${state.categories.map((c) => `<option value="${c.id}" ${c.id === tx.categoryId ? "selected" : ""}>${esc(catLabel(c))}</option>`).join("")}
      </select>
      <label class="field" for="etx-date">Date</label>
      <input id="etx-date" name="date" type="date" value="${tx.date}" required>
      <label class="field" for="etx-note">Note</label>
      <input id="etx-note" name="note" type="text" value="${esc(tx.note || "")}">
      <p class="form-error" id="etx-error" role="alert" hidden></p>
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Save changes</button></p>
    </form>
    <button type="button" class="btn btn-ghost btn-block" id="etx-delete">Delete this entry</button>`);
  $("#edit-tx-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const problem = validateMoneyInput(fd.get("amount"));
    if (problem) { const err = $("#etx-error"); err.textContent = problem; err.hidden = false; return; }
    closeSheet();
    await mutate("Entry updated.", (s) => editTransaction(s, id, {
      amountMinor: toMinor(fd.get("amount")), categoryId: fd.get("category"),
      date: fd.get("date"), note: fd.get("note"),
    }));
  });
  $("#etx-delete").addEventListener("click", async () => {
    closeSheet();
    await mutate("Entry deleted. Balance adjusted.", (s) => deleteTransaction(s, id));
  });
}

function openEditBill(id) {
  const bill = state.bills.find((b) => b.id === id);
  if (!bill) return;
  openSheet("Edit bill", `
    <form id="edit-bill-form" novalidate>
      <label class="field" for="eb-name">Name</label>
      <input id="eb-name" name="name" required value="${esc(bill.name)}">
      <label class="field" for="eb-amount">Amount</label>
      <input id="eb-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required value="${toMajor(bill.amountMinor)}">
      <label class="field" for="eb-date">Due date</label>
      <input id="eb-date" name="date" type="date" required value="${bill.dueDate}">
      <label class="field" for="eb-repeat">Repeats</label>
      <select id="eb-repeat" name="repeat">
        ${[["none", "Once"], ["weekly", "Weekly"], ["biweekly", "Every 2 weeks"], ["monthly", "Monthly"], ["yearly", "Yearly"]]
          .map(([v, l]) => `<option value="${v}" ${bill.repeat === v ? "selected" : ""}>${l}</option>`).join("")}
      </select>
      <p class="form-error" id="eb-error" role="alert" hidden></p>
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Save bill</button></p>
    </form>`);
  $("#edit-bill-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const problem = validateMoneyInput(fd.get("amount"));
    if (problem) { const err = $("#eb-error"); err.textContent = problem; err.hidden = false; return; }
    closeSheet();
    await mutate("Bill updated.", (s) => {
      const b = s.bills.find((x) => x.id === id);
      if (b) { b.name = fd.get("name"); b.amountMinor = toMinor(fd.get("amount")); b.dueDate = fd.get("date"); b.repeat = fd.get("repeat"); }
    });
  });
}

function openEditCategory(id) {
  const cat = state.categories.find((c) => c.id === id);
  if (!cat) return;
  openSheet("Edit category", `
    <form id="edit-cat-form" novalidate>
      <label class="field" for="ec-name">Name</label>
      <input id="ec-name" name="name" required value="${esc(cat.name)}">
      <label class="field" for="ec-limit">Monthly limit</label>
      <input id="ec-limit" name="limit" type="number" inputmode="decimal" min="0" step="0.01" value="${toMajor(cat.limitMinor)}">
      <label class="field" for="ec-icon">Icon</label>
      <select id="ec-icon" name="icon">
        ${CATEGORY_ICONS.map((i) => `<option value="${i}" ${cat.icon === i ? "selected" : ""}>${i}</option>`).join("")}
      </select>
      <label class="field" for="ec-color">Colour</label>
      <select id="ec-color" name="color">
        ${CATEGORY_COLORS.map((c) => `<option value="${c}" ${cat.color === c ? "selected" : ""}>${c}</option>`).join("")}
      </select>
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Save category</button></p>
    </form>
    ${state.categories.length > 1 ? '<button type="button" class="btn btn-ghost btn-block" id="ec-delete">Delete category</button>' : ""}`);
  $("#edit-cat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeSheet();
    await mutate("Category updated.", (s) => {
      const c = s.categories.find((x) => x.id === id);
      if (c) { c.name = fd.get("name"); c.limitMinor = toMinor(fd.get("limit") || 0); c.icon = fd.get("icon"); c.color = fd.get("color"); }
    });
  });
  const del = $("#ec-delete");
  if (del) del.addEventListener("click", async () => {
    closeSheet();
    await mutate("Category removed. Past entries stay in history.", (s) => {
      s.categories = s.categories.filter((c) => c.id !== id);
    });
  });
}

function openCatchMeUp() {
  openSheet("Catch me up", `
    <p>Welcome back. No need to remember every little spend.</p>
    <form id="catchup-form">
      <label class="field" for="real-balance">What is your balance right now?</label>
      <input id="real-balance" name="balance" type="number" inputmode="decimal" step="0.01" required
             value="${toMajor(state.account.balanceMinor)}">
      <p class="hint">Any difference will be labelled “untracked”. That is fine.</p>
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Continue from here</button></p>
    </form>`);
  $("#catchup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const real = toMinor(new FormData(e.target).get("balance"));
    closeSheet();
    catchupDismissed = true;
    await mutate("All caught up. Fresh start from today.", (s) => catchMeUp(s, real));
  });
}

function openOnboarding() {
  const knownName = String(state.settings.name || accountUser?.name || "").trim();
  openSheet("Let us find your number", `
    <p>${knownName ? `Hi ${esc(knownName.split(/\s+/)[0])}. ` : ""}Three quick things. Under a minute, and you can skip.</p>
    <form id="onboard-form">
      ${knownName ? "" : `<label class="field" for="ob-name">Your name (optional)</label>
      <input id="ob-name" name="name" type="text" autocomplete="name" placeholder="e.g. Alex" value="${esc(knownName)}">`}
      <label class="field" for="ob-balance">Current balance</label>
      <input id="ob-balance" name="balance" type="number" inputmode="decimal" step="0.01" placeholder="0.00">
      <div class="two-col">
        <div>
          <label class="field" for="ob-payday">Next payday</label>
          <input id="ob-payday" name="payday" type="date" required>
        </div>
        <div>
          <label class="field" for="ob-pay">Pay amount (optional)</label>
          <input id="ob-pay" name="pay" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00">
        </div>
      </div>
      <div class="two-col">
        <div><label class="field" for="ob-frequency">How often are you paid?</label>
          <select id="ob-frequency" name="frequency">
            <option value="weekly">Weekly</option>
            <option value="biweekly" selected>Every 2 weeks</option>
            <option value="monthly">Monthly</option>
            <option value="irregular">It varies</option>
          </select></div>
        <div><label class="field" for="ob-currency">Currency</label>
          <select id="ob-currency" name="currency">
            ${CURRENCIES.map((c) => `<option value="${c.code}">${c.symbol} ${c.code} · ${c.name}</option>`).join("")}
          </select></div>
      </div>
      <h3>One bill due before payday (optional)</h3>
      <div class="two-col">
        <div><label class="field" for="ob-bill-name">Bill name</label>
        <input id="ob-bill-name" name="billName" type="text" placeholder="e.g. Rent"></div>
        <div><label class="field" for="ob-bill-amount">Amount</label>
        <input id="ob-bill-amount" name="billAmount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00"></div>
      </div>
      <label class="field" for="ob-bill-date">Bill due date</label>
      <input id="ob-bill-date" name="billDate" type="date">
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">See my number</button></p>
    </form>
    <div class="stack">
      <button type="button" class="btn btn-soft btn-block" id="ob-demo">Try the demo first</button>
      <button type="button" class="btn btn-ghost btn-block" id="ob-guide">How ADHD planner 2027 works</button>
      <button type="button" class="btn btn-ghost btn-block" id="ob-skip">Skip for now</button>
    </div>
    <p class="hint">No bank connection. Your budget data stays on this device; only login details are stored online.</p>`);
  // Seen counts from the moment it shows: persist per space now (localStorage
  // mirror), and save the settings flag however the dialog is closed
  // (×, Esc, Skip, submit, or via the guide). It never auto-shows again.
  markOnboardingSeen();
  const sheetEl = $("#sheet");
  const persistSeenOnClose = () => {
    sheetEl.removeEventListener("close", persistSeenOnClose);
    if (!state.settings.demo) { markOnboardingSeen(); save(); }
  };
  sheetEl.addEventListener("close", persistSeenOnClose);
  $("#onboard-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeSheet();
    await mutate("Here is your number.", (s) => {
      s.onboarded = true;
      s.settings.onboardingSeen = true;
      s.settings.demo = false;
      s.settings.name = String(fd.get("name") || "").trim() || knownName;
      s.account.balanceMinor = toMinor(fd.get("balance") || 0);
      s.account.startingBalanceMinor = s.account.balanceMinor;
      s.account.nextPayday = fd.get("payday") || todayISO();
      s.account.payAmountMinor = toMinor(fd.get("pay") || 0);
      s.settings.payFrequency = fd.get("frequency") || "biweekly";
      s.settings.irregularIncome = s.settings.payFrequency === "irregular";
      s.settings.currency = fd.get("currency") || "USD";
      const billAmount = toMinor(fd.get("billAmount") || 0);
      if (billAmount > 0) {
        s.bills.push({
          id: uid(), name: fd.get("billName") || "Bill", amountMinor: billAmount,
          dueDate: fd.get("billDate") || todayISO(), paid: false, paidAt: null, repeat: "monthly",
        });
      }
    });
  });
  $("#ob-guide").addEventListener("click", openGuide);
  $("#ob-skip").addEventListener("click", async () => {
    closeSheet();
    await mutate("No problem. Add numbers whenever you are ready.", (s) => { s.onboarded = true; s.settings.onboardingSeen = true; if (knownName && !s.settings.name) s.settings.name = knownName; });
  });
  $("#ob-demo").addEventListener("click", async () => {
    closeSheet();
    resetDemoChanges();
    await mutate("Demo loaded. Sample numbers only.", () => { state = demoState(); }, null, { free: true });
  });
}

/* ---------- Today ---------- */
function renderToday() {
  const r = computeSafe(state);
  const needsSetup = isFreshState(state);
  const nextBills = state.bills.filter((b) => !b.paid)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 3);
  const pauseDue = state.pauseList.filter((p) => new Date(p.reviewAt) <= new Date());
  const biggestBill = [...r.dueBills].sort((a, b) => b.amountMinor - a.amountMinor)[0];
  const share = safeSharePercent(r);
  const wi = whatIf(state, whatIfMinor);
  const timelineAll = upcomingTimeline(state, todayISO(), 30);
  const timeline = timelineAll;
  // Payday progress: assume the period length from pay frequency.
  const periodDays = { weekly: 7, biweekly: 14, monthly: 30, irregular: Math.max(r.days, 1) }[state.settings.payFrequency] || 14;
  const progress = Math.max(0, Math.min(100, Math.round(((periodDays - r.days) / periodDays) * 100)));

  if (needsSetup) {
    if (lastSafeAnnounced !== "setup") {
      lastSafeAnnounced = "setup";
      announce("Welcome to ADHD planner 2027. Add your current balance to see what is safe to spend.");
    }
  } else if (lastSafeAnnounced !== r.safeMinor) {
    lastSafeAnnounced = r.safeMinor;
    announce(`Safe to spend until payday: ${money(r.safeMinor)}. About ${money(r.perDayMinor)} a day.`);
  }

  const firstName = String(state.settings.name || accountUser?.name || "").trim().split(/\s+/)[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  $("#tab-today").innerHTML = `
    <p class="greeting">${greeting}${firstName ? `, ${esc(firstName)}` : ""}. ${needsSetup ? "Let us set up your number." : "Here is your number."}</p>
    <section class="card safe-card" aria-label="Safe to spend">
      <div class="safe-top">
        ${ringSVG(needsSetup || r.isNegative ? 0 : share, needsSetup ? "Setup not finished yet" : `${share} percent of your balance is safe to spend`, needsSetup ? "to set up" : "of balance")}
        <div class="safe-main">
          <p class="safe-label">${needsSetup ? "Let us find your number" : r.isNegative ? "Shortfall until payday" : "Safe to spend until payday"}</p>
          <p class="safe-number ${!needsSetup && r.isNegative ? "is-negative" : ""}" aria-live="polite">${needsSetup ? "—" : money(Math.abs(r.safeMinor))}</p>
          ${needsSetup
            ? `<p class="per-day">Add your current balance and next payday, and ADHD planner 2027 will work out what is safe to spend. Nothing is wrong — it just needs your starting numbers.</p>`
            : r.isNegative
            ? `<p class="per-day">That is <strong>${money(r.shortfallMinor)} more</strong> than is free right now.</p>`
            : `<p class="per-day">Today's gentle guide: <strong>${money(r.perDayMinor)}</strong></p>`}
        </div>
      </div>
      ${needsSetup ? `<p><button type="button" class="btn btn-big" data-action="open-onboarding">Add my balance</button></p>` : ""}
      ${!needsSetup && r.isNegative ? `<p class="muted">No panic. One small change can help. You could review
           ${biggestBill ? `the <strong>${esc(biggestBill.name)}</strong> bill (${money(biggestBill.amountMinor)})` : "a bill"},
           ${r.savingsMinor > 0 ? `planned savings (${money(r.savingsMinor)}), ` : ""}
           or your buffer (${money(r.bufferMinor)}).</p>` : ""}
      ${needsSetup ? "" : `<div class="payday-progress">
        <div class="row"><span class="grow">Payday ${friendlyDate(state.account.nextPayday)}</span>
        <span>${r.days} day${r.days === 1 ? "" : "s"} to go</span></div>
        <div class="bar" role="img" aria-label="${progress} percent of the way to payday"><i style="width:${progress}%"></i></div>
      </div>
      <p class="muted">Balance ${money(r.balanceMinor)}${state.settings.irregularIncome ? " · irregular income mode: planning only with money already received" : ""}</p>
      <details>
        <summary>How was this calculated?</summary>
        <div class="row"><span class="grow">Balance</span><span class="amount">${money(r.balanceMinor)}</span></div>
        <div class="row"><span class="grow">Bills due before payday${r.overdueBills.length ? ` (including ${r.overdueBills.length} overdue)` : ""}</span><span class="amount">− ${money(r.billsMinor)}</span></div>
        <div class="row"><span class="grow">Planned savings not yet moved (this pay period)</span><span class="amount">− ${money(r.savingsMinor)}</span></div>
        <div class="row"><span class="grow">Minimum debt payments due before payday</span><span class="amount">− ${money(r.debtMinor)}</span></div>
        <div class="row"><span class="grow">Buffer you keep aside</span><span class="amount">− ${money(r.bufferMinor)}</span></div>
        <div class="row"><span class="grow"><strong>Safe to spend</strong></span><span class="amount">${money(r.safeMinor)}</span></div>
      </details>`}
    </section>

    <div class="action-pair">
      <button type="button" class="btn btn-big" data-action="open-spent">+ Spent</button>
      <button type="button" class="btn btn-big btn-soft" data-action="open-income">+ Income</button>
    </div>

    ${foldOpen("whatif-card", "What if…?", "Try a spend here first — nothing is saved")}
      <label class="field" for="whatif-range">If I spend <strong id="whatif-amount">${money(whatIfMinor)}</strong> today</label>
      <input id="whatif-range" type="range" min="0" max="${Math.max(10000, Math.abs(r.safeMinor))}" step="100" value="${whatIfMinor}"
             aria-describedby="whatif-result">
      <p id="whatif-result" class="whatif-result">
        Safe becomes <strong>${money(wi.safeAfterMinor)}</strong>, about
        <strong>${money(wi.perDayAfterMinor)} a day</strong> for ${wi.days} day${wi.days === 1 ? "" : "s"}.
        ${wi.staysPositive ? "That still fits your plan." : "That would dip into money set aside for bills, savings, or buffer."}
      </p>
      <div class="chips">
        ${[1000, 2500, 5000, 10000].map((v) => `<button type="button" class="chip" data-action="whatif-set" data-value="${v}" aria-pressed="${whatIfMinor === v}">${money(v)}</button>`).join("")}
      </div>
    ${foldClose()}

    ${pauseDue.length ? `<section class="card" aria-label="Pause list check-in">
      <h2>Still want it?</h2>
      ${pauseDue.map((p) => `
        <div class="row"><span class="grow"><strong>${esc(p.name)}</strong><br><span class="muted">You paused this for 24 hours · ${money(p.amountMinor)}</span></span></div>
        <div class="chips">
          <button type="button" class="btn btn-small" data-action="pause-buy" data-id="${p.id}">Yes, buy it</button>
          <button type="button" class="btn btn-small btn-soft" data-action="pause-wait" data-id="${p.id}">Wait another day</button>
          <button type="button" class="btn btn-small btn-ghost" data-action="pause-drop" data-id="${p.id}">Let it go</button>
        </div>`).join("")}
    </section>` : ""}

    <section class="card" aria-label="Next bills">
      <h2>Next bills</h2>
      <p class="muted">Bills due before payday are already taken out of your safe number.
      Bills after payday are shown for planning — they are not reserved yet.</p>
      ${nextBills.length ? nextBills.map((b) => `
        <div class="row">
          <span class="grow"><strong>${esc(b.name)}</strong> · ${money(b.amountMinor)}<br>
          <span class="muted">Due ${friendlyDate(b.dueDate, { overdue: true })}</span>
          ${b.dueDate < todayISO() ? '<span class="badge badge-overdue">Overdue</span>' : ""}
          ${b.dueDate >= state.account.nextPayday ? '<span class="badge">After payday — not reserved yet</span>' : '<span class="badge badge-done">Reserved in your safe number</span>'}</span>
          <button type="button" class="btn btn-small btn-mark-paid" data-action="pay-bill" data-id="${b.id}" aria-label="Mark ${esc(b.name)} as paid">Mark paid</button>
        </div>`).join("")
      : emptyState("No unpaid bills. Nice and clear.")}
    </section>

    ${foldOpen("coming-up-card", "Coming up", `All ${timeline.length} item${timeline.length === 1 ? "" : "s"} in the next 30 days`)}
      ${timeline.length ? `<ol class="timeline">${timeline.map((item) => `
        <li class="timeline-item kind-${item.kind}">
          <span class="timeline-dot" aria-hidden="true"></span>
          <span class="grow"><strong>${esc(item.name)}</strong><br>
          <span class="muted">${friendlyDate(item.date)}${item.overdue ? " · overdue" : ""}</span></span>
          <span class="amount">${item.kind === "payday" && item.amountMinor ? "+" : ""}${item.amountMinor ? money(item.amountMinor) : ""}</span>
        </li>`).join("")}</ol>`
      : emptyState("Nothing coming up in the next 30 days.")}
    ${foldClose()}

    ${(() => { const prog = setupProgress(state);
      return !state.settings.demo && prog.doneCount < prog.total ? `<section class="card" aria-label="Finish setting up">
        <h2>Finish setting up — ${prog.doneCount} of ${prog.total} done</h2>
        <div class="bar" role="img" aria-label="Setup ${prog.percent} percent complete"><i style="width:${prog.percent}%"></i></div>
        <p class="muted">Next small step: <strong>${esc(prog.steps.find((x) => !x.done)?.label || "")}</strong>. One step at a time, in any order — the planner already works with what you have added.</p>
        <button type="button" class="btn btn-soft btn-block" data-action="goto-view" data-value="setup">Open guided setup</button>
      </section>` : ""; })()}
    <p style="text-align:center"><button type="button" class="link-btn" data-action="open-catchup">Missed a few days? Catch me up</button></p>`;

  const range = document.getElementById("whatif-range");
  if (range) range.addEventListener("input", () => {
    whatIfMinor = Number(range.value);
    const w = whatIf(state, whatIfMinor);
    document.getElementById("whatif-amount").textContent = money(whatIfMinor);
    document.getElementById("whatif-result").innerHTML =
      `Safe becomes <strong>${money(w.safeAfterMinor)}</strong>, about <strong>${money(w.perDayAfterMinor)} a day</strong> for ${w.days} day${w.days === 1 ? "" : "s"}. ` +
      (w.staysPositive ? "That still fits your plan." : "That would dip into money set aside for bills, savings, or buffer.");
  });
}


/* ---------- v3 sections: dashboard, envelopes, calendar ---------- */
const MONTH_NAMES = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const monthLabel = (mp) => `${MONTH_NAMES[Number(mp.slice(5,7)) - 1]} ${mp.slice(0,4)}`;

function monthPills(selected, action, noneSelected = false) {
  const year = selected.slice(0, 4);
  return `<div class="month-nav">
    <button type="button" class="btn btn-small btn-ghost" data-action="${action}-year" data-value="-1" aria-label="Previous year">‹ ${Number(year) - 1}</button>
    <strong>${year}</strong>
    <button type="button" class="btn btn-small btn-ghost" data-action="${action}-year" data-value="1" aria-label="Next year">${Number(year) + 1} ›</button>
  </div>
  <div class="chips month-pills" role="group" aria-label="Choose month">
    ${MONTH_NAMES.map((name, i) => {
      const mp = `${year}-${String(i + 1).padStart(2, "0")}`;
      return `<button type="button" class="chip" data-action="${action}-month" data-value="${mp}" aria-pressed="${!noneSelected && mp === selected}">${name}</button>`;
    }).join("")}
  </div>`;
}

function monthNav() {
  return `<div class="month-nav month-stepper">
    <button type="button" class="btn btn-small btn-ghost" data-action="view-month-shift" data-value="-1" aria-label="Previous month">‹ Prev month</button>
    <strong>${monthLabel(viewMonth)}</strong>
    <button type="button" class="btn btn-small btn-ghost" data-action="view-month-shift" data-value="1" aria-label="Next month">Next month ›</button>
  </div>`;
}

function renderDashboard() {
  const sum = monthSummary(state, viewMonth);
  const actuals = categoryActuals(state, viewMonth);
  const rows = state.categories
    .map((c) => ({ c, planned: rolledLimit(state, c, viewMonth), actual: actuals[c.id] || 0 }))
    .filter((r) => r.planned > 0 || r.actual > 0)
    .sort((a, b) => b.actual - a.actual);
  const maxBar = Math.max(1, ...rows.flatMap((r) => [r.planned, r.actual]));
  const alloc = [
    ["Category spending", sum.spentMinor, "#2f6b4f"],
    ["Bills paid", sum.billsMinor, "#c97b4a"],
    ["Debt paid", sum.debtPaidMinor, "#9c3d2e"],
    ["Savings", sum.savedMinor, "#4a86c9"],
    ["Left", Math.max(0, sum.leftMinor), "#e0a83c"],
  ];
  const allocTotal = alloc.reduce((a, [, v]) => a + v, 0);
  let acc = 0;
  const stops = allocTotal > 0 ? alloc.map(([, v, color]) => {
    const start = (acc / allocTotal) * 360; acc += v;
    return `${color} ${start.toFixed(1)}deg ${((acc / allocTotal) * 360).toFixed(1)}deg`;
  }).join(", ") : "var(--bg-soft) 0deg 360deg";
  const kpi = (label, value, sub) => `<div class="insight"><span>${label}</span><strong>${money(value)}</strong><small>${sub}</small></div>`;
  return `<section class="card" id="dashboard-card" aria-label="Month at a glance">
    <h2>Month at a glance</h2>
    ${monthNav()}
    ${monthPills(viewMonth, "view")}
    <div class="insight-grid kpi-grid">
      ${kpi("Income", sum.incomeMinor, monthLabel(viewMonth))}
      ${kpi("Spent + bills", sum.spentMinor + sum.billsMinor, `${money(sum.spentMinor)} categories + ${money(sum.billsMinor)} bills`)}
      ${kpi("Saved", sum.savedMinor, "moved to funds")}
      ${kpi("Debt paid", sum.debtPaidMinor, "towards balances")}
      ${kpi("Left this month", sum.leftMinor, sum.untrackedMinor ? `income − outgoings ${sum.untrackedMinor > 0 ? "+" : "−"} ${money(Math.abs(sum.untrackedMinor))} catch-up` : "month income minus month outgoings")}
      ${kpi("Current balance", sum.balanceMinor, "right now")}
    </div>
    <p class="hint bridge-line">Why is this different from Today? <strong>Left this month</strong> is the whole
    month's income minus outgoings. <strong>Safe to spend</strong> on Today (${money(computeSafe(state).safeMinor)})
    starts from your current balance and reserves bills, planned savings, debt minimums and buffer due
    before payday (${friendlyDate(state.account.nextPayday)}). Same money, two time windows.</p>
    ${foldOpen("dashboard-detail", "Charts & month notes", "Planned vs actual, where it went, and your notes", false, false)}
    <h3>Planned vs actual</h3>
    <p class="hint">Every envelope, biggest actual spend first. Planned includes any rollover from last month.</p>
    ${rows.length ? rows.map(({ c, planned, actual }) => `
      <div class="paired">
        <div class="row"><span class="grow"><span class="cat-dot" style="background:${esc(c.color || "#2f6b4f")}" aria-hidden="true"></span><strong>${esc(c.name)}</strong></span>
        <span class="${actual > planned ? "over-label" : "under-label"}">${actual > planned ? `${money(actual - planned)} over` : `${money(planned - actual)} under`}</span></div>
        <div class="bar bar-planned" role="img" aria-label="${esc(c.name)} planned ${money(planned)}"><i style="width:${Math.round((planned / maxBar) * 100)}%"></i></div>
        <div class="bar" role="img" aria-label="${esc(c.name)} actual ${money(actual)}"><i class="${actual > planned ? "over" : ""}" style="width:${Math.round((actual / maxBar) * 100)}%;background:${esc(c.color || "var(--accent)")}"></i></div>
        <p class="hint">Planned ${money(planned)}${state.settings.rollover && planned !== c.limitMinor ? ` (${money(c.limitMinor)} + ${money(planned - c.limitMinor)} rolled over)` : ""} · Actual ${money(actual)}</p>
      </div>`).join("") : emptyState("No category activity this month yet.")}
    <h3>Where the month went</h3>
    <div class="donut-row">
      <div class="donut" role="img" aria-label="Allocation for ${monthLabel(viewMonth)}" style="background:conic-gradient(${stops})">
        <span>${money(sum.incomeMinor)}<small>income</small></span></div>
      <ul class="legend">${alloc.map(([label, v, color]) =>
        `<li><span class="cat-dot" style="background:${color}" aria-hidden="true"></span>${label} · ${money(v)}</li>`).join("")}</ul>
    </div>
    <form id="month-note-form">
      <label class="field" for="month-note">Notes for ${monthLabel(viewMonth)}</label>
      <textarea id="month-note" name="note" rows="3" placeholder="Anything to remember about this month?">${esc(state.monthNotes[viewMonth] || "")}</textarea>
      <p><button class="btn btn-soft btn-block" type="submit">Save note</button></p>
    </form>
    ${foldClose()}
  </section>`;
}

function renderEnvelopes() {
  const mode = envelopeMode;
  const month = viewMonth;
  return `<section class="card" id="envelopes-card" aria-label="Envelopes">
    <h2>Envelopes · ${monthLabel(month)}</h2>
    ${monthNav()}
    <p class="muted">Each category is an envelope. ${mode === "actual" ? "Showing what you actually spent." : "Showing the budgeted amounts."}
    ${state.settings.rollover ? "Unspent money rolls into next month." : "Rollover is off, so each month starts fresh."}</p>
    ${(() => { const rb = remainingToBudget(state, month);
      return `<div class="remaining-headline">
        <span>Remaining to budget</span>
        <strong class="${rb.remainingMinor < 0 ? "over-label" : ""}">${money(rb.remainingMinor)}</strong>
<small>${money(rb.expectedMinor)} expected monthly income − ${money(rb.budgetedMinor)} in envelope budgets = ${money(rb.remainingMinor)}${rb.remainingMinor < 0 ? " — envelopes add up to more than expected income, so one may need trimming." : " of this month's income still to give a job."}
        ${rb.rolloverMinor ? `Envelopes also hold ${money(rb.rolloverMinor)} rolled over unspent from last month, so total planned is ${money(rb.plannedMinor)} — that rollover was already assigned last month, which is why planned can be more than this month's income.` : ""}
        Bills, debt minimums and savings are planned separately and are not counted here.</small>
      </div>`; })()}
    <div class="chips" role="group" aria-label="Envelope view">
      <button type="button" class="chip" data-action="envelope-mode" data-value="actual" aria-pressed="${mode === "actual"}">Actual</button>
      <button type="button" class="chip" data-action="envelope-mode" data-value="budgeted" aria-pressed="${mode === "budgeted"}">Budgeted</button>
    </div>
    <h3>Income sources</h3>
    ${state.incomeSources.length ? state.incomeSources.map((src) => {
      const received = incomeReceivedForSource(state, src.id, month);
      const pct = src.expectedMinor > 0 ? Math.min(100, Math.round((received / src.expectedMinor) * 100)) : 0;
      return `<div>
        <div class="row"><span class="grow"><strong>${esc(src.name)}</strong><br>
<span class="muted">${money(received)} received so far · ${money(src.expectedMinor)} expected each month (template)${received < src.expectedMinor ? ` · ${money(src.expectedMinor - received)} still expected` : " · fully received"}</span></span>
          <button type="button" class="btn btn-small" data-action="source-income" data-id="${src.id}">Add income</button>
          <button type="button" class="btn btn-small btn-ghost" data-action="delete-source" data-id="${src.id}" aria-label="Delete ${esc(src.name)}">Delete</button></div>
        <div class="bar" role="img" aria-label="${esc(src.name)} ${pct} percent received"><i style="width:${pct}%"></i></div>
      </div>`;
    }).join("") : '<p class="empty">No income sources yet. Add one below.</p>'}
    ${foldOpen("add-source", "Add an income source", "", false, false)}
    <form id="income-source-form">
      <div class="two-col">
        <div><label class="field" for="src-name">New income source</label><input id="src-name" name="name" placeholder="e.g. Main pay"></div>
        <div><label class="field" for="src-expected">Expected each month</label><input id="src-expected" name="expected" type="number" inputmode="decimal" min="0" step="0.01"></div>
      </div>
      <p><button class="btn btn-ghost btn-block" type="submit">Add income source</button></p>
    </form>
    ${foldClose()}
    <h3>Category envelopes</h3>
    <div class="envelope-grid">
    ${state.categories.map((c) => {
      const st = envelopeStatus(state, c, month);
      const headline = mode === "actual" ? st.spentMinor : st.budgetMinor;
      const entries = state.transactions.filter((tx) => tx.type === "spent" && tx.categoryId === c.id && tx.date.startsWith(month));
      return `<article class="envelope level-${st.level}">
        <div class="row"><span class="grow"><span class="cat-dot" style="background:${esc(c.color || "#2f6b4f")}" aria-hidden="true"></span><strong>${esc(catLabel(c))}</strong></span>
<span class="amount">${money(headline)}<small class="amount-label">${mode === "actual" ? " spent" : " budgeted"}</small></span></div>
<p class="muted">${money(st.spentMinor)} spent of ${money(st.budgetMinor)} budget${st.rolloverMinor > 0 ? `<br><span class="rollover-line">${money(st.baseMinor)} envelope + ${money(st.rolloverMinor)} rolled over from last month = ${money(st.budgetMinor)}</span>` : state.settings.rollover ? `<br><span class="rollover-line">${money(st.baseMinor)} envelope · nothing rolled over this month</span>` : ""}</p>
        <div class="bar" role="img" aria-label="${esc(c.name)} ${st.percent} percent of budget used">
          <i class="${st.level === "over" ? "over" : st.level === "near" ? "near" : ""}" style="width:${Math.min(100, st.percent)}%;background:${esc(c.color || "var(--accent)")}"></i></div>
        <p>${st.remainingMinor >= 0
          ? `<span class="under-label">${money(st.remainingMinor)} left</span>${st.level === "near" ? ' <span class="badge">Nearly there</span>' : ""}`
          : `<span class="over-label">${money(-st.remainingMinor)} over</span> <span class="badge">Over budget</span>`}</p>
        <div class="chips">
          <button type="button" class="btn btn-small" data-action="envelope-spend" data-id="${c.id}">+ Spend</button>
          <button type="button" class="btn btn-small btn-soft" data-action="envelope-expand" data-id="${c.id}" aria-expanded="${expandedCategory === c.id}">${expandedCategory === c.id ? "Hide entries" : `Entries (${entries.length})`}</button>
          <button type="button" class="btn btn-small btn-ghost" data-action="edit-category" data-id="${c.id}">Edit</button>
        </div>
        ${expandedCategory === c.id ? (entries.length ? entries.map((tx) => `
          <div class="row"><span class="grow">${esc(tx.note || c.name)}<br><span class="muted">${friendlyDate(tx.date)}</span></span>
          <span class="amount">${money(tx.amountMinor)}</span>
          <button type="button" class="btn btn-small btn-ghost" data-action="edit-tx" data-id="${tx.id}">Edit</button>
          <button type="button" class="btn btn-small btn-ghost" data-action="delete-tx" data-id="${tx.id}">Delete</button></div>`).join("")
          : '<p class="empty">No entries this month.</p>') : ""}
        <form class="inline-form" data-envelope-budget="${c.id}">
          <label class="sr-only" for="env-budget-${c.id}">Monthly budget for ${esc(c.name)}</label>
          <input id="env-budget-${c.id}" name="limit" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" value="${c.limitMinor ? toMajor(c.limitMinor) : ""}">
          <button class="btn btn-small btn-soft" type="submit">Set budget</button>
        </form>
      </article>`;
    }).join("")}
    </div>
    ${foldOpen("new-envelope", "New envelope", "Add a category with its own budget", false, false)}
    <form id="new-envelope-form">
      <div class="two-col">
        <div><label class="field" for="env-name">Name</label><input id="env-name" name="name" placeholder="e.g. Kids"></div>
        <div><label class="field" for="env-limit">Monthly budget</label><input id="env-limit" name="limit" type="number" inputmode="decimal" min="0" step="0.01"></div>
        <div><label class="field" for="env-icon">Icon</label>
          <select id="env-icon" name="icon">${CATEGORY_ICONS.map((i) => `<option value="${i}">${i}</option>`).join("")}</select></div>
        <div><label class="field" for="env-color">Colour</label>
          <select id="env-color" name="color">${CATEGORY_COLORS.map((col) => `<option value="${col}">${col}</option>`).join("")}</select></div>
      </div>
      <p><button class="btn btn-soft btn-block" type="submit">Add envelope</button></p>
    </form>
    ${foldClose()}
  </section>`;
}

const CAL_KIND_LABEL = { bill: "Bill", income: "Income", savings: "Savings", debt: "Debt", note: "Note" };
function renderCalendar() {
  const [year, monthIdx] = [Number(calendarMonth.slice(0,4)), Number(calendarMonth.slice(5,7)) - 1];
  const weeks = calendarGrid(year, monthIdx);
  const upcoming = upcomingCalendarItems(state, todayISO(), 30);
  const selectedItems = calendarItemsForDate(state, selectedCalendarDate);
  const selectedLabel = new Date(`${selectedCalendarDate}T12:00:00`)
    .toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `<section class="card" id="calendar-card" aria-label="Calendar">
    <h2>Calendar</h2>
    <div class="month-nav">
      <button type="button" class="btn btn-small btn-ghost" data-action="cal-shift" data-value="-1" aria-label="Previous month">‹ Prev</button>
      <strong>${monthLabel(calendarMonth)}</strong>
      <button type="button" class="btn btn-small btn-ghost" data-action="cal-shift" data-value="1" aria-label="Next month">Next ›</button>
      <button type="button" class="btn btn-small btn-soft" data-action="cal-today">Today</button>
    </div>
    <div class="cal-head" aria-hidden="true">${["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map((d) => `<span>${d}</span>`).join("")}</div>
    <div class="cal-grid">
      ${weeks.flat().map((cell) => {
        const items = calendarItemsForDate(state, cell.date);
        const actuals = actualEntriesForDate(state, cell.date);
        const actualOut = actuals.filter((a) => a.signedMinor < 0).reduce((sum, a) => sum - a.signedMinor, 0);
        const actualIn = actuals.filter((a) => a.signedMinor > 0).reduce((sum, a) => sum + a.signedMinor, 0);
        return `<div class="cal-cell ${cell.inMonth ? "" : "is-outside"} ${cell.date === todayISO() ? "is-today" : ""} ${cell.date === selectedCalendarDate ? "is-selected" : ""}">
          <button type="button" class="cal-daynum" data-action="cal-select" data-value="${cell.date}"
            aria-pressed="${cell.date === selectedCalendarDate}"
aria-label="Select ${friendlyDate(cell.date)}${items.length ? `, ${items.length} scheduled` : ""}${actuals.length ? `, ${actuals.length} actual entr${actuals.length === 1 ? "y" : "ies"}` : ""}">${Number(cell.date.slice(8,10))}</button>
          <div class="cal-dots" aria-hidden="true">${[...new Set(items.map((i) => i.kind))]
            .map((k) => `<i class="dot-${k}"></i>`).join("")}</div>
          ${items.slice(0, 2).map((item) => item.source === "event"
            ? `<button type="button" class="cal-item kind-${item.kind} ${item.done ? "is-done" : ""}" data-action="edit-event" data-id="${item.id}">${esc(item.title)}</button>`
            : item.source === "bill"
            ? `<button type="button" class="cal-item kind-bill ${item.done ? "is-done" : ""}" data-action="edit-bill" data-id="${item.id}">${esc(item.title)}</button>`
            : `<span class="cal-item kind-${item.kind} ${item.done ? "is-done" : ""}">${esc(item.title)}</span>`).join("")}
${items.length > 2 || actuals.length > 1 ? `<span class="cal-more">+${Math.max(0, items.length - 2) + Math.max(0, actuals.length - 1)} more — tap day</span>` : ""}
          ${actuals.length ? `<span class="cal-actual" aria-hidden="true">${actualOut ? `−${money(actualOut)}` : ""}${actualOut && actualIn ? " · " : ""}${actualIn ? `+${money(actualIn)}` : ""}</span>
          ${actuals.slice(0, 1).map((a) => `<span class="cal-item kind-actual">${esc(a.title)} ${a.signedMinor >= 0 ? "+" : "−"}${money(a.amountMinor)}</span>`).join("")}` : ""}
        </div>`;
      }).join("")}
    </div>
    ${(() => { const ct = calendarMonthTotals(state, calendarMonth);
      return `<div class="remaining-headline cal-month-totals">
        <span>${monthLabel(calendarMonth)} so far (actual)</span>
        <strong>${money(ct.actualInMinor)} in · ${money(ct.actualOutMinor)} out · ${money(ct.actualLeftMinor)} left</strong>
        <small>Scheduled: ${money(ct.scheduledOutMinor)} out across ${ct.count} item${ct.count === 1 ? "" : "s"}${ct.scheduledIncomeMinor ? ` · ${money(ct.scheduledIncomeMinor)} income expected` : ""}. Actual is money that really moved; scheduled is the plan.</small>
      </div>
      ${foldOpen("cal-totals", "Weekly totals & legend", "", false, false)}
      <p class="hint">Weekly totals below are <strong>scheduled</strong> amounts (the plan), split by calendar week row. They add up to the scheduled total above, not the actual total.</p>
      <ul class="week-totals">${ct.weeks.map((w) =>
        `<li><span>Week ${w.week} scheduled</span><strong>${money(w.outMinor)} out</strong>${w.incomeMinor ? `<small>${money(w.incomeMinor)} income expected</small>` : ""}</li>`).join("")}</ul>`; })()}
    <ul class="legend cal-legend">
${Object.entries(CAL_KIND_LABEL).map(([k, label]) =>
        `<li><i class="cal-dot dot-${k}" aria-hidden="true"></i>${label} (scheduled)</li>`).join("")}
      <li><i class="cal-dot dot-actual" aria-hidden="true"></i>Actual entry (already happened)</li>
    </ul>
    ${foldClose()}
    <p class="hint">Tap any date to select it and see that day below. Tap an entry to edit, mark done, or delete it.</p>
    <div class="cal-selected-day" id="cal-selected-day" aria-live="polite">
      <h3>${selectedLabel}${selectedCalendarDate === todayISO() ? " · today" : ""}</h3>
      ${(() => { const actuals = actualEntriesForDate(state, selectedCalendarDate);
        return `<h4>Actual entries</h4>${actuals.length ? actuals.map((a) => `
          <div class="row"><span class="grow"><i class="cal-dot dot-actual" aria-hidden="true"></i><strong>${esc(a.title)}</strong>
            <span class="badge">Actual</span><br><span class="muted">${esc(a.type)}</span></span>
            <span class="amount">${a.signedMinor >= 0 ? "+" : "−"} ${money(a.amountMinor)}</span>
            <button type="button" class="btn btn-small btn-ghost" data-action="edit-tx" data-id="${a.id}">Edit</button></div>`).join("")
          : '<p class="muted">No actual entries on this day yet.</p>'}`; })()}
      <h4>Scheduled</h4>
      ${selectedItems.length ? selectedItems.map((item) => `
        <div class="row"><span class="grow"><i class="cal-dot dot-${item.kind}" aria-hidden="true"></i><strong>${esc(item.title)}</strong>
          <span class="badge">${CAL_KIND_LABEL[item.kind] || item.kind}</span><br>
          <span class="muted">${item.amountMinor ? money(item.amountMinor) : "No amount"}${item.done ? " · done" : ""}</span>${item.overdue ? ' <span class="badge badge-overdue">Overdue</span>' : ""}</span>
          ${item.source === "event" ? `<button type="button" class="btn btn-small ${item.done ? "btn-soft" : ""}" data-action="toggle-event" data-id="${item.id}">${item.done ? "Undo done" : "Done"}</button>
            <button type="button" class="btn btn-small btn-ghost" data-action="edit-event" data-id="${item.id}">Edit</button>`
          : item.source === "bill" ? `${item.done ? "" : `<button type="button" class="btn btn-small btn-mark-paid" data-action="pay-bill" data-id="${item.id}">Mark paid</button>`}
            <button type="button" class="btn btn-small btn-ghost" data-action="edit-bill" data-id="${item.id}">Edit</button>`
          : item.source === "debt" && !item.done ? `<button type="button" class="btn btn-small" data-action="pay-debt-min" data-id="${item.id}">Pay minimum</button>` : ""}
        </div>`).join("")
      : `<p class="muted">Nothing scheduled on this day.</p>`}
      <div class="action-pair cal-add-pair">
        <button type="button" class="btn btn-big" data-action="cal-add-date" data-value="${selectedCalendarDate}">+ Add on this date</button>
        <button type="button" class="btn btn-big btn-soft" data-action="cal-add" data-value="${selectedCalendarDate}">Add calendar entry</button>
      </div>
    </div>
    ${foldOpen("cal-coming-up", "Coming up", `All ${upcoming.length} scheduled items in the next 30 days`, false, false)}
    ${upcoming.length ? upcoming.map((item) => `
      <div class="row"><span class="grow"><i class="cal-dot dot-${item.kind}" aria-hidden="true"></i><strong>${esc(item.title)}</strong>
        <span class="badge">${CAL_KIND_LABEL[item.kind] || item.kind}</span><br>
        <span class="muted">${friendlyDate(item.date)}${item.amountMinor ? ` · ${money(item.amountMinor)}` : ""}${item.done ? " · done" : ""}</span></span>
        ${item.source === "event" ? `<button type="button" class="btn btn-small ${item.done ? "btn-soft" : ""}" data-action="toggle-event" data-id="${item.id}">${item.done ? "Undo done" : "Done"}</button>
          <button type="button" class="btn btn-small btn-ghost" data-action="edit-event" data-id="${item.id}">Edit</button>`
        : item.source === "bill" && !item.done ? `<button type="button" class="btn btn-small btn-mark-paid" data-action="pay-bill" data-id="${item.id}">Mark paid</button>`
        : item.source === "debt" && !item.done ? `<button type="button" class="btn btn-small" data-action="pay-debt-min" data-id="${item.id}">Pay minimum</button>` : ""}
      </div>`).join("") : emptyState("Nothing on the calendar in the next 30 days.")}
    ${foldClose()}
  </section>`;
}

function renderLifeGoals() {
  const counts = { "not-started": 0, "in-progress": 0, done: 0 };
  for (const g of state.lifeGoals) counts[g.status] = (counts[g.status] || 0) + 1;
  const label = { "not-started": "Not started", "in-progress": "In progress", done: "Done" };
  return `${foldOpen("life-goals-card", "Everyday goals", "Small steady things — money or not", true)}
    <p class="muted">Small things that make life feel steadier. Some may have a money side, most need none.
      Tap a status pill (↻) to move a goal from Not started to In progress to Done.
      ${counts["not-started"]} not started · ${counts["in-progress"]} in progress · ${counts.done} done.
      ${lifeGoalMonthlyTotal(state) ? `Monthly contributions across goals: <strong>${money(lifeGoalMonthlyTotal(state))}</strong>.` : ""}</p>
    ${state.lifeGoals.length ? state.lifeGoals.map((g) => `
      <div class="row"><span class="grow"><strong>${esc(g.title)}</strong><br>
        <span class="muted">${g.targetDate ? `By ${friendlyDate(g.targetDate)}` : "No date set"}${g.note ? ` · ${esc(g.note)}` : ""}</span>
        ${(() => { const m = lifeGoalMoney(g); return m.hasMoney
          ? `<br><span class="muted">${money(m.savedMinor)} of ${money(m.targetMinor)} (${m.percent}%)${m.monthlyMinor ? ` · ${money(m.monthlyMinor)} a month` : ""}${m.neededMonthlyMinor ? ` · about ${money(m.neededMonthlyMinor)} a month reaches it in time` : m.leftMinor === 0 ? " · target reached" : ""}</span>`
          : ""; })()}</span>
        <button type="button" class="status-pill status-${g.status}" data-action="cycle-life-goal" data-id="${g.id}"
          aria-label="Status ${label[g.status]}. Tap to change status.">${label[g.status]} <span aria-hidden="true">↻</span></button>
        <button type="button" class="btn btn-small btn-ghost" data-action="edit-life-goal" data-id="${g.id}">Edit</button>
        <button type="button" class="btn btn-small btn-ghost" data-action="delete-life-goal" data-id="${g.id}">Delete</button>
      </div>`).join("") : emptyState("No everyday goals yet. One small one is plenty.")}
    ${foldOpen("add-life-goal", "Add a goal", "", false, false)}
    <form id="life-goal-form">
      <label class="field" for="life-title">Goal</label>
      <input id="life-title" name="title" required placeholder="e.g. Walk after dinner">
      <div class="two-col">
        <div><label class="field" for="life-date">Target date (optional)</label><input id="life-date" name="targetDate" type="date"></div>
        <div><label class="field" for="life-note">Note (optional)</label><input id="life-note" name="note" type="text"></div>
        <div><label class="field" for="life-target">Money target (optional)</label><input id="life-target" name="target" type="number" inputmode="decimal" min="0" step="0.01"></div>
        <div><label class="field" for="life-monthly">Monthly contribution</label><input id="life-monthly" name="monthly" type="number" inputmode="decimal" min="0" step="0.01"></div>
      </div>
      <p><button class="btn btn-soft btn-block" type="submit">Add goal</button></p>
    </form>
    ${foldClose()}
  ${foldClose()}`;
}

/* ---------- Plan ---------- */
function renderPlan() {
  const r = computeSafe(state);
  const month = todayISO().slice(0, 7);
  const actuals = categoryActuals(state, month);
  const maxActual = Math.max(1, ...state.categories.map((c) => actuals[c.id] || 0));
  const sortedBills = [...state.bills].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  $("#tab-plan").innerHTML = `
    <div class="subnav-slot" data-group="plan"></div>
    ${renderDashboard()}
    ${renderEnvelopes()}
    ${renderCalendar()}
    ${foldOpen("plan-card", "Your plan until payday", "Balance, buffer and payday settings")}
      <div class="row"><span class="grow">Balance</span><span class="amount">${money(r.balanceMinor)}</span></div>
      <div class="row"><span class="grow">Bills before payday</span><span class="amount">− ${money(r.billsMinor)}</span></div>
      <div class="row"><span class="grow">Planned savings</span><span class="amount">− ${money(r.savingsMinor)}</span></div>
      <div class="row"><span class="grow">Debt minimums</span><span class="amount">− ${money(r.debtMinor)}</span></div>
      <div class="row"><span class="grow">Buffer</span><span class="amount">− ${money(r.bufferMinor)}</span></div>
      <div class="row"><span class="grow"><strong>Safe to spend</strong></span><span class="amount">${money(r.safeMinor)}</span></div>
      ${state.settings.irregularIncome
        ? '<p class="hint">Irregular income mode is on. This plan uses only money already received, never expected pay.</p>'
        : state.account.payAmountMinor > 0
          ? `<p class="hint">Expected pay ${money(state.account.payAmountMinor)} on ${friendlyDate(state.account.nextPayday)} is not counted until it arrives.</p>` : ""}
      <form id="plan-form">
        <div class="two-col">
          <div><label class="field" for="plan-balance">Balance</label>
          <input id="plan-balance" name="balance" type="number" inputmode="decimal" step="0.01" placeholder="0.00" value="${state.account.balanceMinor ? toMajor(state.account.balanceMinor) : ""}"></div>
          <div><label class="field" for="plan-buffer">Buffer</label>
          <input id="plan-buffer" name="buffer" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" value="${state.settings.bufferMinor ? toMajor(state.settings.bufferMinor) : ""}"></div>
          <div><label class="field" for="plan-payday">Next payday</label>
          <input id="plan-payday" name="payday" type="date" value="${state.account.nextPayday}"></div>
          <div><label class="field" for="plan-pay">Pay amount</label>
          <input id="plan-pay" name="pay" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" value="${state.account.payAmountMinor ? toMajor(state.account.payAmountMinor) : ""}"></div>
        </div>
        <label class="field" for="plan-frequency">Pay frequency</label>
        <select id="plan-frequency" name="frequency">
          ${[["weekly","Weekly"],["biweekly","Every 2 weeks"],["monthly","Monthly"],["irregular","It varies (irregular)"]]
            .map(([v,l]) => `<option value="${v}" ${state.settings.payFrequency === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
        <p class="field">Buffer presets</p>
        <div class="chips" role="group" aria-label="Buffer presets">
          ${BUFFER_PRESETS.map((v) => `<button type="button" class="chip" data-action="buffer-preset" data-value="${v}" aria-pressed="${state.settings.bufferMinor === v}">${money(v)}</button>`).join("")}
        </div>
        <p><button class="btn btn-block" type="submit">Update plan</button></p>
      </form>
    ${foldClose()}

    ${foldOpen("bills-card", "Bills", "All bills, repeats and reminders", true)}
      ${sortedBills.length ? sortedBills.map((b) => `
        <div class="row">
          <span class="grow"><strong>${esc(b.name)}</strong> · ${money(b.amountMinor)}<br>
          <span class="muted">${b.paid ? `Paid on ${friendlyDate(b.paidAt || b.dueDate)}` : `Due ${friendlyDate(b.dueDate, { overdue: true })}`}${b.repeat && b.repeat !== "none" ? ` · repeats ${esc(b.repeat)}` : ""}</span>
          ${!b.paid && b.dueDate < todayISO() ? '<span class="badge badge-overdue">Overdue</span>' : ""}
          ${b.paid ? '<span class="badge badge-done badge-paid-state">✓ Paid</span>' : ""}</span>
          ${b.paid ? "" : `<button type="button" class="btn btn-small btn-mark-paid" data-action="pay-bill" data-id="${b.id}" aria-label="Mark ${esc(b.name)} as paid">Mark paid</button>`}
          <button type="button" class="btn btn-small btn-soft" data-action="edit-bill" data-id="${b.id}" aria-label="Edit ${esc(b.name)}">Edit</button>
          <button type="button" class="btn btn-small btn-ghost" data-action="delete-bill" data-id="${b.id}" aria-label="Delete ${esc(b.name)}">Delete</button>
        </div>`).join("") : '<p class="empty">No bills yet. Add one below.</p>'}
      <form id="bill-form">
        <h3>Add a bill</h3>
        <div class="two-col">
          <div><label class="field" for="bill-name">Name</label><input id="bill-name" name="name" required placeholder="e.g. Electricity"></div>
          <div><label class="field" for="bill-amount">Amount</label><input id="bill-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required></div>
          <div><label class="field" for="bill-date">Due date</label><input id="bill-date" name="date" type="date" value="${addDaysISO(todayISO(), 7)}" required></div>
          <div><label class="field" for="bill-repeat">Repeats</label>
            <select id="bill-repeat" name="repeat"><option value="monthly">Monthly</option><option value="weekly">Weekly</option><option value="biweekly">Every 2 weeks</option><option value="yearly">Yearly</option><option value="none">Once</option></select></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Add bill</button></p>
      </form>
      <button type="button" class="btn btn-ghost btn-block" data-action="export-ics">Download bill reminders (.ics)</button>
    ${foldClose()}

    ${foldOpen("spending-card", "Spending this month", "Budget vs actual, charts and templates")}
      <p class="muted">Budget vs actual${state.settings.rollover ? ", with unspent limit rolled over from last month" : ""}.</p>
      ${state.categories.map((c) => {
        const actual = actuals[c.id] || 0;
        const limit = rolledLimit(state, c, month);
        const pct = limit > 0 ? Math.min(100, Math.round((actual / limit) * 100)) : 0;
        return `<div>
          <div class="row"><span class="grow"><span class="cat-dot" style="background:${esc(c.color || "#2f6b4f")}" aria-hidden="true"></span><strong>${esc(catLabel(c))}</strong></span>
          <span>${money(actual)} of ${money(limit)}${actual > limit ? ' <span class="badge">Over limit</span>' : ""}</span>
          <button type="button" class="btn btn-small btn-ghost" data-action="edit-category" data-id="${c.id}" aria-label="Edit ${esc(c.name)} category">Edit</button></div>
          <div class="bar" role="img" aria-label="${esc(c.name)}: spent ${money(actual)} of ${money(limit)}"><i class="${actual > limit ? "over" : ""}" style="width:${pct}%;background:${esc(c.color || "var(--accent)")}"></i></div>
        </div>`;
      }).join("")}
      <h3>Simple chart</h3>
      <div class="chart">
        ${state.categories.map((c) => `
          <div class="chart-row"><span>${esc(c.name)}</span>
            <div class="bar" role="img" aria-label="${esc(c.name)} spent ${money(actuals[c.id] || 0)}"><i style="width:${Math.round(((actuals[c.id] || 0) / maxActual) * 100)}%"></i></div>
            <span>${money(actuals[c.id] || 0)}</span></div>`).join("")}
      </div>
      ${(() => {
        const total = state.categories.reduce((a, c) => a + (actuals[c.id] || 0), 0);
        let acc = 0;
        const stops = total > 0 ? state.categories.map((c) => {
          const start = (acc / total) * 360; acc += actuals[c.id] || 0;
          const end = (acc / total) * 360;
          return `${c.color || "#2f6b4f"} ${start.toFixed(1)}deg ${end.toFixed(1)}deg`;
        }).join(", ") : "var(--bg-soft) 0deg 360deg";
        const week = weeklySpending(state);
        const maxWeek = Math.max(1, ...week.map((d) => d.spentMinor));
        const stripDays = Array.from({ length: 14 }, (_, i) => addDaysISO(todayISO(), i));
        return `
        <div class="donut-row">
          <div class="donut" role="img" aria-label="Spending share by category. Total ${money(total)} this month."
               style="background:conic-gradient(${stops})"><span>${money(total)}<small>this month</small></span></div>
          <ul class="legend">
            ${state.categories.map((c) => `<li><span class="cat-dot" style="background:${esc(c.color || "#2f6b4f")}" aria-hidden="true"></span>${esc(c.name)} · ${money(actuals[c.id] || 0)}</li>`).join("")}
          </ul>
        </div>
        <h3>Last 7 days</h3>
        <p class="hint">Category spending each day, oldest on the left, today on the right. Bills, savings and debt payments are not in this chart.</p>
        <div class="week-chart" role="img" aria-label="Daily category spending, last 7 days: ${week.map((d) => `${d.dayLabel} ${money(d.spentMinor)}`).join(", ")}">
          ${week.map((d) => `<div class="week-col ${d.date === todayISO() ? "is-today" : ""}">
            <span class="week-amount">${money(d.spentMinor)}</span>
            <div class="week-bar" style="height:${Math.max(4, Math.round((d.spentMinor / maxWeek) * 72))}px"></div>
            <span class="week-label">${esc(d.dayLabel)}${d.date === todayISO() ? "<br><small>today</small>" : ""}</span>
          </div>`).join("")}
        </div>
        <h3>Next 14 days</h3>
        <div class="calendar-strip" aria-label="Bill calendar for the next 14 days">
          ${stripDays.map((date) => {
            const due = state.bills.filter((b) => !b.paid && b.dueDate === date);
            const isPayday = state.account.nextPayday === date;
            return `<div class="cal-day ${date === todayISO() ? "is-today" : ""} ${due.length ? "has-bill" : ""} ${isPayday ? "is-payday" : ""}"
              title="${friendlyDate(date)}${due.length ? ": " + due.map((b) => esc(b.name)).join(", ") : ""}${isPayday ? " · Payday" : ""}">
              <span>${new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "narrow" })}</span>
              <strong>${Number(date.slice(8, 10))}</strong>
              <span class="cal-mark" aria-hidden="true">${due.length ? "●" : isPayday ? "★" : ""}</span>
              <span class="sr-only">${friendlyDate(date)}${due.length ? `, bills: ${due.map((b) => esc(b.name)).join(", ")}` : ""}${isPayday ? ", payday" : ""}</span>
            </div>`;
          }).join("")}
        </div>
        <p class="hint">● bill due · ★ payday</p>`;
      })()}
      <form id="template-form">
        <h3>Budget templates</h3>
        <p class="muted">Set category limits from your monthly income in one tap. Prefilled from your income sources (${money(state.incomeSources.reduce((a, x) => a + (x.expectedMinor || 0), 0))} a month) — change it if that is not right. Templates only set the five starter categories; your other envelopes stay as they are. You can adjust any limit after.</p>
        <label class="field" for="template-income">Monthly income</label>
        <input id="template-income" name="income" type="number" inputmode="decimal" min="0" step="0.01"
               value="${(() => { const srcTotal = state.incomeSources.reduce((a, x) => a + (x.expectedMinor || 0), 0);
               const monthly = srcTotal || (state.account.payAmountMinor ? state.account.payAmountMinor * (state.settings.payFrequency === "weekly" ? 4 : state.settings.payFrequency === "biweekly" ? 2 : 1) : 0);
               return monthly ? toMajor(monthly) : ""; })()}" placeholder="0.00">
        <div class="chips">
          ${Object.entries(BUDGET_TEMPLATES).map(([id, tpl]) =>
            `<button type="submit" class="chip" name="template" value="${id}">${esc(tpl.label)}</button>`).join("")}
        </div>
      </form>
      <form id="category-form">
        <h3>Category limit</h3>
        <div class="two-col">
          <div><label class="field" for="cat-select">Category</label>
            <select id="cat-select" name="category">${state.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></div>
          <div><label class="field" for="cat-limit">Monthly limit</label>
            <input id="cat-limit" name="limit" type="number" inputmode="decimal" min="0" step="0.01" required></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Set limit</button></p>
      </form>
      <form id="new-category-form">
        <div class="two-col">
          <div><label class="field" for="new-cat-name">New category</label><input id="new-cat-name" name="name" placeholder="e.g. Kids"></div>
          <div><label class="field" for="new-cat-limit">Limit</label><input id="new-cat-limit" name="limit" type="number" inputmode="decimal" min="0" step="0.01"></div>
        </div>
        <p><button class="btn btn-ghost btn-block" type="submit">Add category</button></p>
      </form>
      <button type="button" class="btn btn-ghost btn-block" data-action="close-month">Close this month (save snapshot)</button>
      ${state.monthSnapshots.length ? `<p class="hint">Saved months: ${state.monthSnapshots.map((m) => esc(monthLabel(m.month))).join(", ")}</p>` : ""}
    ${foldClose()}`;
}

/* ---------- Goals ---------- */
function renderGoals() {
  const ordered = debtOrder(state.debts, debtStrategy);
  const totalSaved = state.goals.reduce((a, g) => a + (g.savedMinor || 0), 0);
  const totalTarget = state.goals.reduce((a, g) => a + (g.targetMinor || 0), 0);
  const totalDebt = state.debts.reduce((a, d) => a + (d.balanceMinor || 0), 0);
  $("#tab-goals").innerHTML = `
    <div class="subnav-slot" data-group="goals"></div>
    <section class="card" id="savings-card">
      <h2>Savings funds</h2>
<p class="muted">${money(totalSaved)} saved${totalTarget ? ` of ${money(totalTarget)} across ${state.goals.length} fund${state.goals.length === 1 ? "" : "s"}` : ""}.
      "Planned this period" is the amount reserved in your safe number until payday; monthly pace below is a longer-term guide, so the two can differ.</p>
      ${state.goals.length ? state.goals.map((g) => {
        const pct = g.targetMinor > 0 ? Math.min(100, Math.round((g.savedMinor / g.targetMinor) * 100)) : 0;
        const plannedLeft = Math.max(0, g.plannedMinor - g.plannedMovedMinor);
        const plan = goalPlanner(g, g.plannedMinor);
        return `<div class="goal-row">
          ${ringSVG(pct, `${g.name} is ${pct} percent funded`, "saved")}
          <div class="grow">
            <div class="row"><span class="grow"><span class="cat-dot" style="background:${esc(g.color || "#2f6b4f")}" aria-hidden="true"></span><strong>${esc(g.icon || "♥")} ${esc(g.name)}</strong><br>
              <span class="muted">${money(g.savedMinor)} saved of ${money(g.targetMinor)}${plannedLeft ? ` · ${money(plannedLeft)} planned this period` : ""}</span></span>
              ${plannedLeft ? `<button type="button" class="btn btn-small" data-action="move-goal" data-id="${g.id}">Move ${money(plannedLeft)}</button>` : g.plannedMinor > 0 ? '<span class="badge badge-done">Planned amount moved</span>' : '<span class="badge">No planned amount this period</span>'}
            </div>
            ${(() => { const pace = savingsPace(state, g);
              if (pace.done) return '<p class="hint"><span class="badge badge-done">On track</span> Target reached.</p>';
              if (!pace.perMonthMinor) return '<p class="hint">Add a target date and ADHD planner 2027 will work out a monthly amount.</p>';
              return `<p class="hint">To reach this by ${friendlyDate(g.targetDate)}, about <strong>${money(pace.perMonthMinor)} a month</strong> for ${pace.months} month${pace.months === 1 ? "" : "s"}.
                ${pace.onTrack
                  ? '<span class="badge badge-done">On track</span>'
                  : `<span class="badge">A little behind pace</span> <span class="muted">${money(pace.contributedMinor)} moved in the last 30 days. No guilt, just information.</span>`}</p>`; })()}
            <p class="hint">${plan.leftMinor === 0 ? "Target reached. Lovely work."
              : plan.periods ? `At ${money(g.plannedMinor)} per pay period, about ${plan.periods} period${plan.periods === 1 ? "" : "s"} to go.`
              : `Set a planned amount to see a gentle timeline. To finish in 6 periods: ${money(requiredPerPeriod(g, 6))} each.`}</p>
            <form class="inline-form" data-transfer-form="${g.id}">
              <label class="sr-only" for="transfer-${g.id}">Move money to ${esc(g.name)}</label>
              <input id="transfer-${g.id}" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="Move amount">
              <button class="btn btn-small btn-soft" type="submit">Transfer</button>
            </form>
            <div class="chips">
              <button type="button" class="btn btn-small btn-ghost" data-action="edit-goal" data-id="${g.id}">Edit fund</button>
            </div>
            ${(() => { const hist = state.transactions.filter((tx) => tx.type === "savings" && tx.goalId === g.id);
              return hist.length ? `<details><summary>Contribution history (${hist.length})</summary>
                ${hist.map((tx) => `<div class="row"><span class="grow">${friendlyDate(tx.date)} · ${esc(tx.note || "Saved")}</span>
                  <span class="amount">+ ${money(tx.amountMinor)}</span>
                  <button type="button" class="btn btn-small btn-ghost" data-action="delete-tx" data-id="${tx.id}" aria-label="Delete this contribution">Delete</button></div>`).join("")}
              </details>` : ""; })()}
          </div>
        </div>`;
      }).join("") : emptyState("No savings fund yet. A small one is a great start.")}
      ${foldOpen("add-fund", "Add a savings fund", "", false, false)}
      <form id="goal-form">
        <div class="two-col">
          <div><label class="field" for="goal-name">Name</label><input id="goal-name" name="name" required placeholder="e.g. Calm cushion"></div>
          <div><label class="field" for="goal-target">Target</label><input id="goal-target" name="target" type="number" inputmode="decimal" min="0" step="0.01"></div>
          <div><label class="field" for="goal-planned">Plan to move before payday</label><input id="goal-planned" name="planned" type="number" inputmode="decimal" min="0" step="0.01"></div>
          <div><label class="field" for="goal-saved">Already saved</label><input id="goal-saved" name="saved" type="number" inputmode="decimal" min="0" step="0.01"></div>
          <div><label class="field" for="goal-date">Target date (optional)</label><input id="goal-date" name="targetDate" type="date"></div>
          <div><label class="field" for="goal-icon">Icon</label>
            <select id="goal-icon" name="icon">${CATEGORY_ICONS.map((i) => `<option value="${i}">${i}</option>`).join("")}</select></div>
          <div><label class="field" for="goal-color">Colour</label>
            <select id="goal-color" name="color">${CATEGORY_COLORS.map((c) => `<option value="${c}">${c}</option>`).join("")}</select></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Add fund</button></p>
      </form>
      ${foldClose()}
    </section>

    <section class="card" id="debt-card">
      <h2>Debt payoff</h2>
      ${(() => { const ds = debtSummary(state);
        return ds.activeCount || ds.paymentsCount ? `<div class="insight-grid kpi-grid">
          <div class="insight"><span>Total debt</span><strong>${money(ds.totalMinor)}</strong><small>across ${ds.activeCount} debt${ds.activeCount === 1 ? "" : "s"}</small></div>
          <div class="insight"><span>Average interest</span><strong>${ds.weightedApr}%</strong><small>weighted by balance</small></div>
          <div class="insight"><span>Monthly minimums</span><strong>${money(ds.minimumsMinor)}</strong><small>every active debt, before or after payday</small></div>
          <div class="insight"><span>Payments logged</span><strong>${ds.paymentsCount}</strong><small>${money(ds.paymentsTotalMinor)} paid so far${ds.lastPaymentDate ? ` · last ${friendlyDate(ds.lastPaymentDate)}` : ""}</small></div>
        </div>` : ""; })()}
<p class="muted">Choose an order. Minimums due <strong>before payday</strong> are counted in your safe number;
      a minimum due after payday joins the safe number once that payday passes. Monthly minimums below add up every debt, whichever side of payday they fall.</p>
      <div class="chips" role="group" aria-label="Debt payoff order">
        <button type="button" class="chip" data-action="debt-strategy" data-value="interest" aria-pressed="${debtStrategy === "interest"}">Highest interest first (avalanche)</button>
        <button type="button" class="chip" data-action="debt-strategy" data-value="smallest" aria-pressed="${debtStrategy === "smallest"}">Smallest balance first (snowball)</button>
      </div>
      ${ordered.length ? ordered.map((d, i) => `
        <div class="row">
          <span class="grow"><span class="cat-dot" style="background:${esc(d.color || "#9c3d2e")}" aria-hidden="true"></span><strong>${i + 1}. ${esc(d.icon || "◆")} ${esc(d.name)}</strong> · ${money(d.balanceMinor)} left
          ${i === 0 ? '<span class="badge badge-done">Focus first</span>' : ""}<br>
          <span class="muted">Minimum ${money(d.minimumMinor)} · due ${friendlyDate(d.dueDate, { overdue: !d.minimumPaid && d.balanceMinor > 0 })}${d.apr ? ` · ${d.apr}% interest` : ""}${(() => { const est = debtPayoffEstimate(d); return est.payoffDate ? ` · minimums only: clear around ${friendlyDate(est.payoffDate)}` : " · minimum alone does not clear this — extra payments help"; })()}</span>
          ${d.minimumPaid ? '<span class="badge badge-done">Minimum paid</span>' : d.minimumPaidMinor ? `<span class="badge">${money(debtMinimumRemainingMinor(d))} of minimum left</span>` : ""}</span>
          ${d.minimumPaid ? "" : `<button type="button" class="btn btn-small" data-action="pay-debt-min" data-id="${d.id}">Pay minimum</button>`}
          <button type="button" class="btn btn-small btn-soft" data-action="track-debt" data-id="${d.id}">Pay extra</button>
          <button type="button" class="btn btn-small btn-ghost" data-action="edit-debt" data-id="${d.id}">Edit</button>
        </div>
        ${(() => { const hist = state.transactions.filter((tx) => tx.type === "debt" && tx.debtId === d.id);
          return hist.length ? `<details><summary>Payment history for ${esc(d.name)} (${hist.length})</summary>
            ${hist.map((tx) => `<div class="row"><span class="grow">${friendlyDate(tx.date)} · ${esc(tx.note || "Payment")}</span>
              <span class="amount">${money(tx.amountMinor)}</span>
              <button type="button" class="btn btn-small btn-ghost" data-action="delete-tx" data-id="${tx.id}" aria-label="Delete this payment">Delete</button></div>`).join("")}
          </details>` : ""; })()}`).join("") : emptyState('No debt listed. Lovely.')}
      ${ordered.length ? (() => {
        const sim = debtExtraSimulation(state.debts, debtStrategy, debtExtraMinor);
        const base = sim.base;
        const boosted = sim.boosted;
        const fmtMonths = (m) => m === null ? "not clearing at this pace" : m === 0 ? "clear now" : `${m} month${m === 1 ? "" : "s"}`;
        return `${foldOpen("debt-projection", "Payoff projection", "See what extra payments could save", false, false)}<div class="projection">
          <p>Minimums only: <strong>${fmtMonths(base.months)}</strong>${base.months ? `, about ${money(base.totalInterestMinor)} interest` : ""}.</p>
          <label class="field" for="debt-extra">Extra each month: <strong id="debt-extra-label">${money(debtExtraMinor)}</strong></label>
          <input id="debt-extra" type="range" min="0" max="50000" step="1000" value="${debtExtraMinor}" aria-describedby="debt-projection-result">
          <label class="field" for="debt-extra-input">Or type an extra monthly amount</label>
          <input id="debt-extra-input" type="number" inputmode="decimal" min="0" step="1" value="${toMajor(debtExtraMinor)}">
          <p id="debt-projection-result">With ${money(debtExtraMinor)} extra to <strong>${esc(boosted.order[0] || "")}</strong> first:
            <strong>${fmtMonths(boosted.months)}</strong>${sim.payoffDate ? `, debt-free around <strong>${friendlyDate(sim.payoffDate)}</strong>` : ""}${boosted.months && base.months ? `, saving about ${money(sim.interestSavedMinor)} interest and ${sim.monthsSaved} month${sim.monthsSaved === 1 ? "" : "s"}` : ""}.</p>
          <p class="hint">A simple estimate using the interest rates you entered. It is a planning guide, not advice.</p>
        </div>${foldClose()}`;
      })() : ""}
      ${foldOpen("add-debt", "Add a debt", "", false, false)}
      <form id="debt-form">
        <div class="two-col">
          <div><label class="field" for="debt-name">Name</label><input id="debt-name" name="name" required placeholder="e.g. Card"></div>
          <div><label class="field" for="debt-balance">Balance</label><input id="debt-balance" name="balance" type="number" inputmode="decimal" min="0" step="0.01" required></div>
          <div><label class="field" for="debt-min">Minimum payment</label><input id="debt-min" name="minimum" type="number" inputmode="decimal" min="0" step="0.01"></div>
          <div><label class="field" for="debt-apr">Interest % (optional)</label><input id="debt-apr" name="apr" type="number" inputmode="decimal" min="0" step="0.1"></div>
          <div><label class="field" for="debt-date">Minimum due date</label><input id="debt-date" name="date" type="date" value="${addDaysISO(todayISO(), 7)}"></div>
          <div><label class="field" for="debt-icon">Icon</label>
            <select id="debt-icon" name="icon">${CATEGORY_ICONS.map((i) => `<option value="${i}">${i}</option>`).join("")}</select></div>
          <div><label class="field" for="debt-color">Colour</label>
            <select id="debt-color" name="color">${CATEGORY_COLORS.map((c) => `<option value="${c}">${c}</option>`).join("")}</select></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Add debt</button></p>
      </form>
      ${foldClose()}
    </section>

    ${renderLifeGoals()}

    ${foldOpen("pause-card", "Pause list", "Park a non-essential buy for 24 hours, then decide", true)}
      <p class="muted">Want something non-essential? Park it for 24 hours. Then decide with a clear head.</p>
      ${state.pauseList.length ? state.pauseList.map((p) => {
        const due = new Date(p.reviewAt) <= new Date();
        return `<div class="row"><span class="grow"><strong>${esc(p.name)}</strong> · ${money(p.amountMinor)}<br>
          <span class="muted" data-pause-countdown="${p.id}">${due ? "Time to decide: still want it?" : `${pauseCountdown(p).label} · check back ${new Date(p.reviewAt).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`}</span></span>
          ${due ? `<button type="button" class="btn btn-small" data-action="pause-buy" data-id="${p.id}">Buy it</button>
                   <button type="button" class="btn btn-small btn-soft" data-action="pause-wait" data-id="${p.id}">Wait another day</button>
                   <button type="button" class="btn btn-small btn-ghost" data-action="pause-drop" data-id="${p.id}">Let it go</button>`
                : `<button type="button" class="btn btn-small btn-ghost" data-action="pause-drop" data-id="${p.id}">Remove</button>`}
        </div>`;
      }).join("") : emptyState('Nothing paused right now.')}
      <form id="pause-form">
        <div class="two-col">
          <div><label class="field" for="pause-name">Item</label><input id="pause-name" name="name" required placeholder="e.g. New shoes"></div>
          <div><label class="field" for="pause-amount">Price</label><input id="pause-amount" name="amount" type="number" inputmode="decimal" min="0" step="0.01"></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Pause for 24 hours</button></p>
      </form>
    ${foldClose()}`;
}

/* ---------- Appearance (themes) ---------- */
function themeSwatches() {
  return `<div class="swatch-row" role="group" aria-label="Colour theme">
    ${Object.entries(COLOR_THEMES).map(([id, th]) =>
      `<button type="button" class="swatch" data-action="color-theme" data-value="${id}"
        aria-pressed="${(state.settings.colorTheme || "garden") === id}"
        aria-label="${esc(th.label)} theme" title="${esc(th.label)}"
        style="--swatch:${th.vars["--accent"]};--swatch-soft:${th.vars["--accent-soft"]}"></button>`).join("")}
  </div>`;
}
function themeModeChips() {
  return `<div class="chips mode-chips" role="group" aria-label="Light or dark">
    ${[["system", "Match device"], ["light", "Light"], ["dark", "Dark"]].map(([v, label]) =>
      `<button type="button" class="chip" data-action="theme-mode" data-value="${v}"
        aria-pressed="${state.settings.theme === v}">${label}</button>`).join("")}
  </div>`;
}
function renderAppearance() {
  const current = COLOR_THEMES[state.settings.colorTheme] || COLOR_THEMES.garden;
  return `<section class="card" id="appearance-card" aria-label="Appearance">
    <h2>Appearance</h2>
    <p class="muted">Pick a colour theme — it changes straight away, in light and dark.
    Current theme: <strong>${esc(current.label)}</strong>.${state.settings.demo ? " In the demo, each colour or light/dark click counts as one free change." : ""}</p>
    <div class="appearance-full">
    ${themeSwatches()}
    <p class="hint">${Object.values(COLOR_THEMES).map((th) => esc(th.label)).join(" · ")}</p>
    <p class="field">Light or dark</p>
    ${themeModeChips()}
    </div>
    <p class="hint appearance-desktop-note">Theme swatches and light/dark are in the sidebar (Appearance),
    so they are not repeated here. Custom accent below still applies everywhere.</p>
    <label class="field" for="set-custom-accent">Custom accent colour</label>
    <input id="set-custom-accent" name="customAccent" type="color" value="${esc(state.settings.customAccent || current.vars["--accent"])}">
    <p class="hint">The theme sets the whole palette. A custom accent recolours highlights like the ring and buttons.
    ${state.settings.customAccent ? `<button type="button" class="link-btn" data-action="clear-accent">Use the theme accent again</button>` : ""}</p>
  </section>`;
}

/* ---------- More ---------- */
function renderMore() {
  const year = new Date().getFullYear();
  const months = yearlyReview(state, year);
  const maxMonth = Math.max(1, ...months.map((m) => m.spentMinor + m.billsMinor));
  const monthNames = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const catName = (id) => state.categories.find((c) => c.id === id)?.name || "Other";
  const etsy = etsyUrl();
  const baseUrl = window.location.href;
  const myPersonalLink = personalSpaceId ? personalLink(baseUrl, personalSpaceId) : "";
  const currentPersonalLink = SPACE_ID && SPACE_ID !== "demo" && !SPACE_ID.startsWith("acct-") ? personalLink(baseUrl, SPACE_ID) : "";
  const shownPersonalLink = currentPersonalLink || myPersonalLink;

  const ins = insights(state);
  const filteredAll = filterTransactions(state, historyFilter);
  const filtered = sortTransactions(historyMonth === "all" ? filteredAll
    : filteredAll.filter((tx) => tx.date.startsWith(historyMonth)), historyFilter.sort || "newest");
  const histStats = transactionStats(filtered);
  $("#tab-more").innerHTML = `
    <div class="subnav-slot" data-group="more"></div>
    ${renderAppearance()}
    ${foldOpen("setup-card", "Guided setup", "Eight small steps, in any order", setupProgress(state).doneCount < setupProgress(state).total)}
      ${(() => { const prog = setupProgress(state);
        const links = { name: ["more","setup-card"], income: ["plan","plan-card"], balance: ["plan","plan-card"],
          bills: ["plan","bills-card"], categories: ["plan","envelopes-card"], savings: ["goals","savings-card"],
          debt: ["goals","debt-card"], goals: ["goals","life-goals-card"] };
        return `<p class="muted">${prog.doneCount} of ${prog.total} steps in place. Do them in any order, skip what does not apply.</p>
        <div class="bar" role="img" aria-label="Setup ${prog.percent} percent complete"><i style="width:${prog.percent}%"></i></div>
        <ol class="setup-steps">${prog.steps.map((step) => `
          <li class="${step.done ? "is-done" : ""}">
            <span class="setup-check" aria-hidden="true">${step.done ? "✓" : "○"}</span>
            <span class="grow">${esc(step.label)}${step.id === "income" && state.settings.payFrequency !== "irregular"
              ? `<br><span class="muted">Next paydays: ${nextPaydays(state, 3).map((d) => friendlyDate(d)).join(" · ")}</span>` : ""}</span>
            <button type="button" class="btn btn-small btn-ghost" data-action="goto-section"
              data-value="${links[step.id][0]}" data-id="${links[step.id][1]}">${step.done ? "Review" : "Set up"}</button>
          </li>`).join("")}</ol>`; })()}
      <form id="setup-form">
        <div class="two-col">
          <div><label class="field" for="setup-name">Your name (optional)</label>
            <input id="setup-name" name="name" type="text" autocomplete="name" placeholder="e.g. Alex"
                   value="${esc(state.settings.name || "")}"></div>
          <div><label class="field" for="setup-starting">Starting balance</label>
            <input id="setup-starting" name="starting" type="number" inputmode="decimal" step="0.01" placeholder="0.00"
                   value="${state.account.startingBalanceMinor ? toMajor(state.account.startingBalanceMinor) : ""}"></div>
        </div>
        <p class="hint">Your name is only used for the greeting on Today. Starting balance is what you began with;
        saving a new one also sets your current balance to that amount, so only change it when setting up or starting fresh.
        Currency and envelope rollover live in Settings below, in one place.</p>
        <p><button class="btn btn-block" type="submit">Save setup</button></p>
      </form>
      <button type="button" class="btn btn-soft btn-block" data-action="open-guide">How ADHD planner 2027 works</button>
    ${foldClose()}

    ${foldOpen("insights-card", "Insights", "A calm snapshot of this month")}
      <div class="insight-grid">
        <div class="insight"><span>Biggest category</span><strong>${ins.biggestCategory ? esc(ins.biggestCategory.name) : "—"}</strong>
          <small>${ins.biggestCategory ? money(ins.biggestCategory.spentMinor) + " this month" : "No spending yet"}</small></div>
        <div class="insight"><span>Average a day</span><strong>${money(ins.averagePerDayMinor)}</strong>
          <small>${money(ins.monthSpentMinor)} spent this month</small></div>
        <div class="insight"><span>Bills covered?</span><strong>${ins.billsCovered ? "Yes" : "Not quite"}</strong>
          <small>${money(ins.billsDueMinor)} in bills and minimums due</small></div>
        <div class="insight"><span>Saved in funds</span><strong>${money(ins.savedTotalMinor)}</strong>
          <small>${ins.incomeMonthMinor ? money(ins.incomeMonthMinor) + " income this month" : "No income logged this month"}</small></div>
      </div>
    ${foldClose()}

    ${foldOpen("history-card", "History", "Search and fix any entry", true)}
      <form id="history-filter-form">
        <label class="field" for="history-query">Search history</label>
        <input id="history-query" name="query" type="search" placeholder="Search notes, categories, dates" value="${esc(historyFilter.query)}">
        <div class="two-col">
          <div><label class="field" for="history-type">Type</label>
            <select id="history-type" name="type">
              ${[["all","All types"],["spent","Spent"],["income","Income"],["bill","Bills"],["savings","Savings"],["debt","Debt"],["untracked","Untracked"]]
                .map(([v,l]) => `<option value="${v}" ${historyFilter.type === v ? "selected" : ""}>${l}</option>`).join("")}
            </select></div>
          <div><label class="field" for="history-category">Category</label>
            <select id="history-category" name="category">
              <option value="all" ${historyFilter.categoryId === "all" ? "selected" : ""}>All categories</option>
              ${state.categories.map((c) => `<option value="${c.id}" ${historyFilter.categoryId === c.id ? "selected" : ""}>${esc(catLabel(c))}</option>`).join("")}
            </select></div>
        </div>
        <label class="field" for="history-sort">Sort by</label>
        <select id="history-sort" name="sort">
          ${[["newest","Newest first"],["oldest","Oldest first"],["largest","Largest amount"],["smallest","Smallest amount"]]
            .map(([v,l]) => `<option value="${v}" ${historyFilter.sort === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
        <p><button class="btn btn-soft btn-block" type="submit">Filter</button></p>
      </form>
      ${monthPills(historyMonth === "all" ? todayISO().slice(0,7) : historyMonth, "history", historyMonth === "all")}
      <div class="chips"><button type="button" class="chip" data-action="history-all" aria-pressed="${historyMonth === "all"}">All months</button></div>
      <div class="insight-grid kpi-grid">
        <div class="insight"><span>Entries</span><strong>${histStats.count}</strong><small>${historyMonth === "all" ? "all time" : monthLabel(historyMonth)}</small></div>
        <div class="insight"><span>Money in</span><strong>+ ${money(histStats.moneyInMinor)}</strong><small>${histStats.inCount} entr${histStats.inCount === 1 ? "y" : "ies"} in</small></div>
        <div class="insight"><span>Money out</span><strong>− ${money(histStats.moneyOutMinor)}</strong><small>${histStats.outCount} entr${histStats.outCount === 1 ? "y" : "ies"} out</small></div>
        <div class="insight"><span>Net</span><strong>${histStats.netMinor < 0 ? "− " : "+ "}${money(Math.abs(histStats.netMinor))}</strong><small>in minus out, shown entries</small></div>
        <div class="insight"><span>Average money out</span><strong>${money(histStats.averageOutMinor)}</strong><small>per out-entry shown</small></div>
      </div>
<p class="muted">${filtered.length} entr${filtered.length === 1 ? "y" : "ies"} shown${filtered.length > 50 ? " (first 50 listed below; totals cover all of them)" : ""}, sorted ${{newest:"newest first",oldest:"oldest first",largest:"largest amount first",smallest:"smallest amount first"}[historyFilter.sort] || "newest first"}.
      Showing ${historyMonth === "all" ? "all months" : monthLabel(historyMonth)} only — pick a month or All months to change. Tap Edit to fix any entry.</p>
      ${filtered.length ? filtered.slice(0, 50).map((tx) => `
        <div class="row history-row"><span class="grow"><strong>${esc(tx.note || catName(tx.categoryId))}</strong><br>
          <span class="muted">${friendlyDate(tx.date)} · ${tx.type === "untracked" ? "Untracked difference" : tx.type === "bill" ? "Bill paid" : tx.type === "income" ? "Income" : tx.type === "savings" ? "Savings transfer" : tx.type === "debt" ? "Debt payment" : esc(catName(tx.categoryId))}</span></span>
          <span class="amount">${tx.type === "income" || (tx.type === "untracked" && tx.signedMinor > 0) ? "+" : "−"} ${money(tx.amountMinor)}</span>
          <button type="button" class="btn btn-small btn-ghost" data-action="edit-tx" data-id="${tx.id}" aria-label="Edit ${esc(tx.note || "entry")}">Edit</button></div>`).join("")
      : emptyState("Nothing matches. Try a different search, or clear the filters.")}
    ${foldClose()}

    ${foldOpen("yearly-card", "Yearly review", "The year at a glance", true)}
      <div class="month-nav">
        <button type="button" class="btn btn-small btn-ghost" data-action="year-shift" data-value="-1" aria-label="Previous year">‹ ${viewYear - 1}</button>
        <strong>${viewYear}</strong>
        <button type="button" class="btn btn-small btn-ghost" data-action="year-shift" data-value="1" aria-label="Next year">${viewYear + 1} ›</button>
      </div>
      ${(() => {
        const ym = yearlyReview(state, viewYear);
        const tot = (k) => ym.reduce((a, m) => a + m[k], 0);
        const maxY = Math.max(1, ...ym.flatMap((m) => [m.incomeMinor, m.spentMinor + m.billsMinor]));
        const tops = topCategories(state, viewYear);
        const maxTop = Math.max(1, ...tops.map((c) => c.totalMinor));
        return `
        <div class="insight-grid kpi-grid">
          <div class="insight"><span>Income</span><strong>${money(tot("incomeMinor"))}</strong><small>${viewYear}</small></div>
          <div class="insight"><span>Spent + bills</span><strong>${money(tot("spentMinor") + tot("billsMinor"))}</strong><small>${viewYear}</small></div>
          <div class="insight"><span>Saved year to date</span><strong>${money(tot("savedMinor"))}</strong><small>moved to funds in ${viewYear}</small></div>
          <div class="insight"><span>Debt paid year to date</span><strong>${money(tot("debtMinor"))}</strong><small>towards balances in ${viewYear}</small></div>
          <div class="insight"><span>Net</span><strong>${money(tot("netMinor"))}</strong><small>income minus outgoings</small></div>
        </div>
        ${(() => { const hl = yearlyHighlights(state, viewYear);
          return hl.bestMonth ? `<p class="whatif-result">Best full month: <strong>${MONTH_NAMES[Number(hl.bestMonth.month.slice(5,7)) - 1]} ${viewYear}</strong>,
            net <strong>${money(hl.bestMonth.netMinor)}</strong> across ${hl.activeMonths} active month${hl.activeMonths === 1 ? "" : "s"}.</p>` : ""; })()}
        <h3>Income vs spending by month</h3>
        ${ym.map((m, i) => `
          <div class="paired">
            <div class="row"><span class="grow"><strong>${MONTH_NAMES[i]}</strong>${viewYear === new Date().getFullYear() && i === new Date().getMonth() ? ' <span class="badge">Current month — partial</span>' : ""}</span>
            <span class="${m.netMinor < 0 ? "over-label" : "under-label"}">Net ${money(m.netMinor)}</span></div>
            <div class="bar" role="img" aria-label="${MONTH_NAMES[i]} income ${money(m.incomeMinor)}"><i style="width:${Math.round((m.incomeMinor / maxY) * 100)}%"></i></div>
            <div class="bar" role="img" aria-label="${MONTH_NAMES[i]} spending ${money(m.spentMinor + m.billsMinor)}"><i class="over" style="width:${Math.round(((m.spentMinor + m.billsMinor) / maxY) * 100)}%"></i></div>
            <p class="hint">Income ${money(m.incomeMinor)} · Spending ${money(m.spentMinor + m.billsMinor)}</p>
          </div>`).join("")}
        <details><summary>Month-by-month numbers</summary>
          <div class="table-scroll"><table>
            <thead><tr><th>Month</th><th>Income</th><th>Spent</th><th>Bills</th><th>Saved</th><th>Debt</th><th>Net</th></tr></thead>
<tbody>${ym.map((m, i) => `<tr><td>${MONTH_NAMES[i]}${viewYear === new Date().getFullYear() && i === new Date().getMonth() ? " (partial)" : ""}</td><td>${money(m.incomeMinor)}</td><td>${money(m.spentMinor)}</td><td>${money(m.billsMinor)}</td><td>${money(m.savedMinor)}</td><td>${money(m.debtMinor)}</td><td>${money(m.netMinor)}</td></tr>`).join("")}</tbody>
          </table></div>
        </details>
        <h3>Top categories</h3>
        <p class="hint">Category spending only — bills, savings transfers and debt payments are counted in the totals above, not here. Net means income minus spending, bills, savings moved and debt paid.</p>
        ${tops.length ? tops.map((c, i) => `
          <div class="chart-row"><span>${i + 1}. ${esc(c.name)}</span>
            <div class="bar" role="img" aria-label="${esc(c.name)} total ${money(c.totalMinor)}"><i style="width:${Math.round((c.totalMinor / maxTop) * 100)}%;background:${esc(c.color)}"></i></div>
            <span>${money(c.totalMinor)}</span></div>`).join("")
          : emptyState("No category spending this year yet.")}`;
      })()}
      ${state.yearArchives.length ? `<p class="hint">Archived years: ${state.yearArchives.map((a) =>
        `${a.year} (income ${money(a.incomeMinor)}, saved ${money(a.savedMinor)})`).join(" · ")}</p>` : ""}
    ${foldClose()}


    ${foldOpen("account-card", "Your account", "Login details only — your budget stays on this device", true)}
      ${accountUser ? `
        <p class="muted">You are logged in as <strong>${esc(accountUser.email)}</strong>. This device remembers you for about 6 months, renewed each visit, so you will not be asked for your password every time.</p>
        <p class="hint">Only your email and a scrambled (hashed) password are stored on the server.
        Your budget numbers live only in this browser, on this device, in your own account space —
        they are never uploaded. The one exception is a short share link you create yourself:
        that snapshot sits on the server for 30 days so the other person can open it.</p>
        <p class="hint"><strong>Recovery code:</strong> if you forget your password, your
        recovery code is how you get back in (there is no reset email yet). You were shown it
        once when you created your account. Lost it, or never got one? Make a new one here —
        the old code stops working.</p>
        <label class="field" for="recovery-password">Your current password</label>
        <input id="recovery-password" type="password" autocomplete="current-password" placeholder="Needed to make a new code">
        <button type="button" class="btn btn-soft btn-block" data-action="generate-recovery-code">Generate new recovery code</button>
        <button type="button" class="btn btn-soft btn-block" data-action="logout">Log out</button>`
      : authFallback ? `
        <p class="muted">You continued without an account on this device because the login
        service could not be reached. Your numbers stay in this browser either way.</p>
        <p class="hint">Reload the page when you are back online to log in or create an account.</p>`
      : !/^https?:$/.test(window.location.protocol) ? `
        <p class="muted">This is the offline copy, so there is no login here — it just opens.
        Your numbers live only on this device.</p>`
      : state.settings.demo ? `
        <p class="muted">This is the demo, so there is no login. Sample numbers only.</p>`
      : `
        <p class="muted">You are not logged in. Reload the page to log in or create an account.
        Only your email and a scrambled (hashed) password would be stored on the server;
        your budget stays on this device.</p>`}
      ${state.settings.demo ? "" : `<p class="hint">Forgot your password? Use your recovery code on the login screen to set
      a new one. There is no reset email yet, so keep your recovery code somewhere safe —
      lost password <em>and</em> lost code means the account cannot be recovered.</p>`}
    ${foldClose()}

    ${foldOpen("share-card", "Share access", "Let someone you trust see this budget", true)}
      <p class="muted">Give access to any person — partner, family or friend — without sharing bank details.
      ADHD planner 2027 has no bank connection, so a share link only carries your budget numbers.</p>
      <p class="hint"><strong>How it works:</strong> the link holds a snapshot of your budget today.
      The other person opens it and can browse and analyse every page in their own separate space —
      your numbers and theirs never mix. It is <strong>not live</strong>: when your budget changes,
      send a fresh link. Anyone who has the link can view it, so only send it to someone you trust.</p>
      <p class="hint"><strong>Short link</strong> is easy to send: the snapshot is stored on this
      site's server for <strong>30 days</strong>, then deleted. Budget numbers only, no bank details.
      <strong>Private long link</strong> is very long, but it never leaves your device — nothing is
      stored on any server.</p>
      <div class="stack">
        <button type="button" class="btn btn-block" data-action="generate-short-share-link">Create short link</button>
        <button type="button" class="btn btn-soft btn-block" data-action="generate-share-link">Create private long link</button>
        ${shareNote ? `<p class="hint">${esc(shareNote)}</p>` : ""}
        ${shortShareLinkValue ? `
        <label class="field" for="short-share-link-input">Your short link (works for 30 days)</label>
        <input id="short-share-link-input" type="text" readonly value="${esc(shortShareLinkValue)}">
        <button type="button" class="btn btn-block" data-action="copy-link" data-id="short-share-link-input">Copy short link</button>
        <a class="btn btn-soft btn-block" href="${esc(sharePreviewUrl(shortShareLinkValue, state.settings.demo))}" target="_blank" rel="noopener">Open preview (see what they see)</a>
        ${navigator.share ? `<button type="button" class="btn btn-soft btn-block" data-action="native-share">Share…</button>` : ""}
        ` : ""}
        ${shareLinkValue ? `
        <label class="field" for="share-link-input">Your private long link</label>
        <textarea id="share-link-input" rows="3" readonly>${esc(shareLinkValue)}</textarea>
        ${shareLinkValue.length > SHARE_LINK_MAX
          ? `<p class="hint"><strong>This link is very long (${shareLinkValue.length} characters)</strong> because your history is large.
             Some messaging apps may cut it off. Safer: export a backup file below and send that file instead,
             or share the short summary.</p>`
          : `<p class="hint">Link length: ${shareLinkValue.length} characters. It contains your budget numbers
             (no bank details, no passwords). Treat it like a key.</p>`}
        <button type="button" class="btn btn-block" data-action="copy-link" data-id="share-link-input">Copy private long link</button>
        <a class="btn btn-soft btn-block" href="${esc(sharePreviewUrl(shareLinkValue, state.settings.demo))}" target="_blank" rel="noopener">Open preview (see what they see)</a>
        ${navigator.share ? `<button type="button" class="btn btn-soft btn-block" data-action="native-share">Share…</button>` : ""}
        ` : ""}
        ${window.location.protocol === "file:" ? `<p class="hint">You are using the offline file copy. A share link only opens where the
          ADHD planner 2027 page itself can be reached, so for someone else the backup file or the summary below works better.</p>` : ""}
        <label class="field" for="share-summary-input">Short summary (for messaging apps)</label>
        <textarea id="share-summary-input" rows="7" readonly>${esc(shareSummaryText(state))}</textarea>
        <button type="button" class="btn btn-ghost btn-block" data-action="copy-link" data-id="share-summary-input">Copy summary</button>
      </div>
    ${foldClose()}

    ${foldOpen("backup-card", "Backup", "Export, import and downloads", true)}
      <p class="muted">Your data lives only on this device. A backup file keeps it safe if you change phones.
      ${state.settings.lastBackupAt ? `Last backup: ${new Date(state.settings.lastBackupAt).toLocaleDateString()}.` : "No backup yet."}</p>
      <div class="stack">
        <button type="button" class="btn btn-block" data-action="export-backup">Export backup (JSON)</button>
        <label class="field" for="import-file">Import a backup</label>
        <input id="import-file" type="file" accept="application/json,.json">
        <button type="button" class="btn btn-ghost btn-block" data-action="export-ics">Download bill reminders (.ics)</button>
        <button type="button" class="btn btn-ghost btn-block" data-action="export-csv">Export history (CSV)</button>
        <button type="button" class="btn btn-ghost btn-block" data-action="print-summary">Print summary</button>
        <button type="button" class="btn btn-ghost btn-block" data-action="archive-year">Archive ${viewYear} and reset monthly figures</button>
        <p class="hint">Archiving saves a ${viewYear} summary, then clears that year's entries and notes. Savings funds, debts and everyday goals stay.</p>
      </div>
    ${foldClose()}

    ${foldOpen("settings-card", "Settings", "Money and feel — colours are just above", true)}
      <p class="muted">Each setting lives here once, and saves with the button. Colour themes and light/dark live in Appearance above.</p>
      <form id="settings-form">
        <h3>Money</h3>
        <div class="two-col">
          <div><label class="field" for="set-currency">Currency</label>
            <select id="set-currency" name="currency">
              ${CURRENCIES.map((c) =>
                `<option value="${c.code}" ${state.settings.currency === c.code ? "selected" : ""}>${c.symbol} ${c.code} · ${c.name}</option>`).join("")}
            </select></div>
          <div><label class="field" for="set-frequency">Pay frequency</label>
            <select id="set-frequency" name="frequency">
              ${[["weekly","Weekly"],["biweekly","Every 2 weeks"],["monthly","Monthly"],["irregular","It varies"]]
                .map(([v,l]) => `<option value="${v}" ${state.settings.payFrequency === v ? "selected" : ""}>${l}</option>`).join("")}
            </select></div>
        </div>
        <label class="check-row"><input type="checkbox" name="rollover" ${state.settings.rollover ? "checked" : ""}>
          Envelope rollover — unspent category money carries into next month</label>
        <p class="hint">${state.settings.rollover
          ? "On: if Food has money left at month end, next month's Food envelope starts with that extra room."
          : "Off: every month each envelope starts again at its normal budget. Simple and predictable."}</p>
        <label class="check-row"><input type="checkbox" name="irregular" ${state.settings.irregularIncome ? "checked" : ""}>
          Irregular income mode — plan only with money already received</label>
        <h3>Feel</h3>
        <label class="check-row"><input type="checkbox" name="celebrations" ${state.settings.celebrations ? "checked" : ""}>
          Small celebration when a bill is paid or a goal moves</label>
        <p><button class="btn btn-block" type="submit">Save settings</button></p>
      </form>
      ${installPrompt ? '<button type="button" class="btn btn-soft btn-block" data-action="install">Install ADHD planner 2027 on this device</button>' : ""}
    ${foldClose()}

    ${foldOpen("personal-card", "Your personal link", "Your own private space on this device")}
      <p class="muted">Your numbers live only in this browser, on this device, in your own space.
      No server holds your entries, so nobody else can see them; online, only your login details
      (email and a scrambled password) are stored. The only exception is a short share link you create yourself: that snapshot sits on the server for 30 days so the other person can open it.
      A personal link keeps your space separate, even on a shared computer.</p>
      ${SPACE_ID && SPACE_ID !== "demo"
        ? `<p class="hint">You are in your personal space now. Bookmark this page so you always come back to it.</p>`
        : `<p class="hint">You are in the standard space on this device. A personal link gives you a space of your own.</p>`}
      ${shownPersonalLink ? `
        <label class="field" for="personal-link-input">Your personal link</label>
        <input id="personal-link-input" type="text" readonly value="${esc(shownPersonalLink)}">
        <div class="stack" style="margin-top:.6rem">
          <button type="button" class="btn btn-block" data-action="copy-link" data-id="personal-link-input">Copy my personal link</button>
          ${currentPersonalLink ? "" : `<a class="btn btn-soft btn-block" style="text-align:center;text-decoration:none" href="${esc(shownPersonalLink)}">Open my personal space</a>
          <p class="hint">A new personal space starts empty. To bring your numbers with you, export a backup above, open the personal space, then import it there.</p>`}
        </div>`
      : `<button type="button" class="btn btn-block" data-action="generate-personal-link">Create my personal link</button>`}
      <h3>How your privacy works</h3>
      <ul class="shortcut-list">
        <li>Entries are stored in this browser only. Your budget is never uploaded; only login details (email + scrambled password) are stored online, plus a short share snapshot if you create one.</li>
        <li>Each personal link opens a separate space. Another person's link cannot show your entries.</li>
        <li>Clearing this browser's site data would erase your space, so export a backup now and then.</li>
        <li>To use ADHD planner 2027 on another device, export a backup here and import it there.</li>
      </ul>
    ${foldClose()}

    ${foldOpen("demo-card", "Demo", "Sample numbers and the shareable demo link")}
      <p class="muted">Sample numbers to explore safely, with ${DEMO_CHANGE_LIMIT} free changes${state.settings.demo ? ` (${demoChangesLeft(demoUsed)} left)` : ""}.
      Navbar/section navigation and closing/dismissing a popup are free; every other button/toggle click counts, including themes and light/dark. Every new page load starts again at 15; resetting the sample numbers on this page does not refill free changes.</p>
      <label class="field" for="demo-link-input">Demo link (for sharing)</label>
      <input id="demo-link-input" type="text" readonly value="${esc(DEMO_URL)}">
      <div class="stack" style="margin-top:.6rem">
        <button type="button" class="btn btn-ghost btn-block" data-action="copy-link" data-id="demo-link-input">Copy demo link</button>
        <button type="button" class="btn btn-soft btn-block" data-action="load-demo">${state.settings.demo ? "Reset demo data" : "Load demo data"}</button>
        ${etsy
          ? `<a class="btn btn-ghost btn-block" style="text-align:center;text-decoration:none" href="${esc(etsy)}" target="_blank" rel="noopener">Visit our Etsy shop</a>`
          : ''}
      </div>
    ${foldClose()}

    ${foldOpen("about-card", "About ADHD planner 2027", "Privacy, installing and shortcuts", true)}
      <p>ADHD planner 2027 shows one clear number: what is safe to spend until payday. No bank connection. Works offline after the first load.</p>
      <h3>Your data, in short</h3>
      <ul class="shortcut-list">
        <li>Your budget stays on this device. It is not uploaded.</li>
        <li>Online, only your email and a scrambled password are stored, so you can log in.</li>
        <li>Exception: a short share link you make yourself stores that snapshot for 30 days, then deletes it.</li>
        <li>The offline copy has no login. It just opens.</li>
        <li>Forgot your password? Use your recovery code. There is no reset email, so keep the code safe.</li>
      </ul>
      <h3>Common questions</h3>
      <details><summary>I bought it — where do I start?</summary>
        <p class="muted">Open the app link from your download, create your account, then follow Guided setup (More tab): balance, payday, bills, envelopes. Your safe number appears straight away; you can add the rest later.</p></details>
      <details><summary>Does it connect to my bank?</summary>
        <p class="muted">No. You type numbers in yourself, which is why nothing can be taken from your account and no bank details are ever asked for.</p></details>
      <details><summary>I missed a few days. Is my plan ruined?</summary>
        <p class="muted">Not at all. Tap “Missed a few days? Catch me up” on Today, enter your real balance, and continue. The difference is labelled untracked, with no guilt.</p></details>
      <details><summary>How do I move to a new phone?</summary>
        <p class="muted">Export a backup (More → Backup &amp; your link), open ADHD planner 2027 on the new phone, log in, and import the backup file there. Logging in alone does not move your budget, because it is never uploaded.</p></details>
      <details><summary>I forgot my password</summary>
        <p class="muted">Use the recovery code you were shown when you created your account, on the login screen. There is no reset email, so keep the code somewhere safe.</p></details>
      <details><summary>Can someone else see my budget?</summary>
        <p class="muted">Only if you send them a share link. That shows a snapshot from the moment you made it; it does not update live, and anyone with the link can view it, so send it only to someone you trust.</p></details>
      <details><summary>Does it work without internet?</summary>
        <p class="muted">Yes, after the first load the online app works offline, and the downloaded offline copy works with no internet and no login at all.</p></details>
      <p class="muted">ADHD planner 2027 is a planning tool, not financial or medical advice.</p>
      <h3>Install on your phone</h3>
      <p class="muted">${installPrompt
        ? "Tap the install button in Settings above, then ADHD planner 2027 lives on your home screen and works offline."
        : "In your browser menu choose “Add to Home Screen” or “Install app”. After the first load, ADHD planner 2027 works fully offline."}
        <span id="net-status">${navigator.onLine ? "You are online right now." : "You are offline. Everything still works."}</span></p>
      <h3>Keyboard shortcuts (desktop)</h3>
      <ul class="shortcut-list">
        <li><kbd>Ctrl</kbd>+<kbd>N</kbd> new spend</li>
        <li><kbd>Ctrl</kbd>+<kbd>I</kbd> add income</li>
        <li><kbd>Ctrl</kbd>+<kbd>1</kbd>–<kbd>4</kbd> switch tabs</li>
        <li><kbd>Ctrl</kbd>+<kbd>?</kbd> jump to this help</li>
      </ul>
      <button type="button" class="btn btn-ghost btn-block" data-action="reset-all">Erase everything and start again</button>
    ${foldClose()}`;
}

/* ---------- render shell ---------- */
function render() {
  document.documentElement.dataset.theme = state.settings.theme;
  const accent = ACCENTS[state.settings.accent] || ACCENTS.green;
  const themeDef = COLOR_THEMES[state.settings.colorTheme] || COLOR_THEMES.garden;
  const isDark = state.settings.theme === "dark" || (state.settings.theme === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  const themeVars = isDark && themeDef.darkVars ? themeDef.darkVars : themeDef.vars;
  for (const [k, v] of Object.entries(themeVars)) document.documentElement.style.setProperty(k, v);
  document.documentElement.style.setProperty("--accent-custom",
    state.settings.customAccent || themeVars["--accent"] || accent.value);
  const net = $("#net-banner");
  if (net) {
    net.hidden = navigator.onLine && !updateReady;
    net.innerHTML = updateReady
      ? `<span>A new version of ADHD planner 2027 is ready.</span>
         <button type="button" class="btn btn-small" data-action="apply-update">Refresh to update</button>`
      : `<span>You are offline. ADHD planner 2027 still works, and your data stays here.</span>`;
  }
  renderDemoBanner();

  const shareBanner = $("#share-banner");
  if (shareBanner) {
    shareBanner.hidden = !IS_SHARED_SPACE;
    if (IS_SHARED_SPACE) {
      const fromDemo = currentShareFromDemo(REQUESTED_SPACE_ID.slice("shared-".length));
      shareBanner.innerHTML =
      `<span><strong>Shared budget.</strong> You are viewing a budget someone shared with you.
       It lives in its own space on this device — your own numbers are separate and untouched.
       Changes here stay on this device only; they do not go back to the sender.</span>
       <a class="btn btn-small" style="text-decoration:none" href="${esc(sharedBackUrl(window.location.href, fromDemo))}">${fromDemo ? "Back to demo" : "Back to my ADHD planner 2027"}</a>`;
    }
  }

  const lastBackup = state.settings.lastBackupAt ? new Date(state.settings.lastBackupAt).getTime() : 0;
  const backupDue = state.onboarded && !state.settings.demo && !backupDismissed &&
    ((state.transactions.length >= 3 && !lastBackup) || (lastBackup && Date.now() - lastBackup > 14 * 86400000));
  const bb = $("#backup-banner");
  bb.hidden = !backupDue;
  if (backupDue) bb.innerHTML = `<span>A gentle reminder: export a backup when you have a moment. It takes ten seconds.</span>
    <button type="button" class="btn btn-small" data-action="export-backup">Export now</button>
    <button type="button" class="btn btn-small btn-ghost" data-action="dismiss-backup">Later</button>`;

  const cb = $("#catchup-banner");
  const showCatchup = state.onboarded && missedDays >= 2 && !catchupDismissed;
  cb.hidden = !showCatchup;
  if (showCatchup) cb.innerHTML = `<span>Welcome back. It has been ${missedDays} days. No need to track it all.</span>
    <button type="button" class="btn btn-small" data-action="open-catchup">Catch me up</button>
    <button type="button" class="btn btn-small btn-ghost" data-action="dismiss-catchup">Not now</button>`;

  const sideNote = document.querySelector(".sidebar-note");
  if (sideNote) {
    sideNote.innerHTML = accountUser
      ? `Logged in as ${esc(accountUser.email)}<br>Your numbers stay on this device.<br>
         <button type="button" class="link-btn" data-action="logout">Log out</button>`
      : !/^https?:$/.test(window.location.protocol)
        ? `Offline copy — no login needed.<br>Your numbers stay on this device.`
        : `Your numbers stay on this device.<br>Only login details are stored online, plus a short share snapshot if you create one.`;
  }
  const sideAppearance = document.getElementById("sidebar-appearance");
  if (sideAppearance) {
    sideAppearance.innerHTML = `<p class="sidebar-appearance-label">Appearance</p>
      ${themeSwatches()}${themeModeChips()}`;
  }
  renderToday(); renderPlan(); renderGoals(); renderMore();
  applyView();
  bindForms();
  applyDemoLimitState();
}

/* ---------- actions ---------- */
document.addEventListener("click", async (e) => {
  const viewBtn = e.target.closest("[data-view]");
  if (viewBtn) {
    setView(viewBtn.dataset.view); render();
    $("#main").focus({ preventScroll: true }); window.scrollTo({ top: 0 }); return;
  }
  const tabBtn = e.target.closest(".tab-btn[data-tab]");
  if (tabBtn) {
    setView(tabBtn.dataset.tab === "today" ? "today" : `${tabBtn.dataset.tab}-home`);
    render(); $("#main").focus({ preventScroll: true }); window.scrollTo({ top: 0 }); return;
  }

  const el = e.target.closest("[data-action]");
  if (!el) return;
  const { action, id, value } = el.dataset;

  if (action === "toggle-side-group") {
    if (collapsedSideGroups.has(value)) collapsedSideGroups.delete(value);
    else collapsedSideGroups.add(value);
    applyView();
  }
  else if (action === "open-onboarding") openOnboarding();
  else if (action === "generate-recovery-code") {
    const pw = document.getElementById("recovery-password")?.value || "";
    if (!isValidPassword(pw)) { showToast("Type your current password first, then tap again.", false); return; }
    el.disabled = true;
    try {
      const res = await fetch("/api/auth", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate-recovery-code", password: pw }) });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.recoveryCode) {
        openSheet("Your new recovery code", `
          <p>Write this down and keep it somewhere safe. It is shown <strong>once</strong> —
          we only store a scrambled copy, so nobody can show it to you again.
          Your old recovery code no longer works.</p>
          <label class="field" for="new-recovery-code">Recovery code</label>
          <input id="new-recovery-code" type="text" readonly value="${esc(body.recoveryCode)}">
          <div class="stack">
            <button type="button" class="btn btn-block" data-action="copy-link" data-id="new-recovery-code">Copy code</button>
            <label class="check-row"><input type="checkbox" id="recovery-ack"> I have written my recovery code down somewhere safe.</label>
            <button type="button" class="btn btn-soft btn-block" id="recovery-done" data-action="close-sheet" disabled>Done</button>
          </div>`);
        document.getElementById("recovery-ack")?.addEventListener("change", (ev) => {
          document.getElementById("recovery-done").disabled = !ev.target.checked;
        });
        render();
      } else {
        showToast(AUTH_ERRORS[body.error] || "That did not work. Check your password and try again.", false);
        el.disabled = false;
      }
    } catch {
      showToast("The login service could not be reached just now.", false);
      el.disabled = false;
    }
  }
  else if (action === "logout") {
    rememberEmail("");
    try { await fetch("/api/auth", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "logout" }) }); } catch { /* reload shows the gate anyway */ }
    window.location.href = window.location.href.split(/[?#]/)[0];
  }
  else if (action === "close-sheet") closeSheet();
  else if (action === "demo-reset") {
    const etsyLink = state.settings.etsyLink;
    await mutate("Demo reset to the sample numbers. Free changes stay as they are on this page.",
      () => { state = demoState(); state.settings.etsyLink = etsyLink; }, null, { free: true });
  }
  else if (action === "demo-exit") {
    // Leave the demo space untouched; go to the real app to log in / set up.
    if (/^https?:$/.test(window.location.protocol)) {
      if (window.confirm("Leave the demo and go to your own ADHD planner 2027? The demo sample stays here, and you can come back to it any time with the demo link."))
        window.location.href = APP_URL;
    } else if (window.confirm("Leave the demo and start with your own numbers in this offline copy? The sample numbers will be cleared.")) {
      state = defaultState(); undoStack = []; await save(); setView("today"); render(); openOnboarding();
    }
  }
  else if (action === "generate-personal-link") {
    const bytes = new Uint8Array(12);
    if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    personalSpaceId = makeSpaceId(bytes);
    try { localStorage.setItem(`${KEY_PREFIX}personal-space-id`, personalSpaceId); } catch { /* shown below anyway */ }
    render();
    showToast("Your personal link is ready. Bookmark it somewhere safe.", false);
  }
  else if (action === "copy-link") {
    const input = document.getElementById(id);
    if (input) {
      input.select();
      try { await navigator.clipboard.writeText(input.value); showToast("Link copied.", false); }
      catch { showToast("Link selected. Press copy to grab it.", false); }
    }
  }
  else if (action === "generate-share-link") {
    // Button click already counted in demo; nothing saved by generating.
    shareNote = "";
    shareLinkValue = shareLink(window.location.href, state);
    render();
    showToast(shareLinkValue.length > SHARE_LINK_MAX
      ? "Private link created, but it is very long — a backup file may work better."
      : "Private link ready. Only send it to someone you trust.", false);
  }
  else if (action === "generate-short-share-link") {
    // Button click already counted in demo. Stores the snapshot via /api/share for
    // 30 days; falls back to the private long link when the backend is
    // not configured, offline, or this is the offline file copy.
    shareNote = "";
    const fallback = (note) => {
      shareLinkValue = shareLink(window.location.href, state);
      shareNote = note;
      render();
      showToast("Private long link ready instead. Only send it to someone you trust.", false);
    };
    if (!/^https?:$/.test(window.location.protocol)) {
      fallback("Short links need the online ADHD planner 2027 site, so here is the private long link instead — it never leaves your device.");
    } else {
      showToast("Creating your short link…", false);
      try {
        const res = await fetch("/api/share", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data: encodeShare(state) }),
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok && isValidShortShareId(body.id)) {
          shortShareLinkValue = shortShareLink(window.location.href, body.id);
          render();
          showToast("Short link ready. It works for 30 days — only send it to someone you trust.", false);
        } else if (res.status === 501) {
          fallback("Short links are not set up on this site yet, so here is the private long link instead — it never leaves your device.");
        } else {
          fallback("The short link could not be created just now, so here is the private long link instead — it never leaves your device.");
        }
      } catch {
        fallback("You seem to be offline, so here is the private long link instead — it never leaves your device.");
      }
    }
  }
  else if (action === "native-share") {
    try {
      await navigator.share({ title: "My ADHD planner 2027 budget", text: "Here is my ADHD planner 2027 budget snapshot. Budget numbers only — no bank details.", url: shortShareLinkValue || shareLinkValue });
    } catch { /* user cancelled the share sheet */ }
  }
  else if (action === "share-view" && pendingShare) {
    // Load the snapshot into its own isolated space; recipient data untouched.
    const sharedId = `shared-${pendingShare.checksum}`;
    const fromDemo = currentShareFromDemo(pendingShare.checksum);
    if (fromDemo) rememberDemoShareOrigin(pendingShare.checksum);
    await storeSet("state", pendingShare.state, storageNames(sharedId));
    window.location.href = `${window.location.href.split(/[?#]/)[0]}?space=${sharedId}${fromDemo ? "&from=demo" : ""}`;
  }
  else if (action === "share-copy-mine" && pendingShare) {
    if (window.confirm("Copy this shared budget into your ADHD planner 2027? It will replace the numbers in this space. Export a backup first if you want to keep them.")) {
      const shared = pendingShare.state;
      pendingShare = null;
      clearShareHash();
      closeSheet();
      await mutate("Shared budget copied into your ADHD planner 2027.", () => { state = shared; }, null, { free: true });
      setView("today"); render();
    }
  }
  else if (action === "share-dismiss") {
    pendingShare = null;
    clearShareHash();
    closeSheet();
    showToast("Shared budget dismissed. Your numbers are unchanged.", false);
  }
  else if (action === "open-spent") openSpent();
  else if (action === "open-income") openIncome();
  else if (action === "edit-tx") openEditTransaction(id);
  else if (action === "edit-bill") openEditBill(id);
  else if (action === "edit-category") openEditCategory(id);
  else if (action === "whatif-set") { whatIfMinor = Number(value); render(); }
  else if (action === "buffer-preset") {
    await mutate("Buffer updated.", (s) => { s.settings.bufferMinor = Number(value); });
  }
  else if (action === "export-csv") {
    download(`payclear-history-${todayISO()}.csv`, transactionsToCSV(state), "text/csv");
    showToast("History exported as CSV.", false);
  }
  else if (action === "print-summary") window.print();
  else if (action === "apply-update") window.location.reload();
  else if (action === "open-catchup") openCatchMeUp();
  else if (action === "dismiss-backup") { backupDismissed = true; render(); }
  else if (action === "dismiss-catchup") { catchupDismissed = true; render(); }
  else if (action === "debt-strategy") { debtStrategy = value; render(); }
  else if (action === "pay-bill") {
    const bill = state.bills.find((b) => b.id === id);
    await mutate(`Paid: ${bill?.name || "bill"}. One less thing to carry.`, (s) => payBill(s, id), "Nice. Bill paid.");
  }
  else if (action === "delete-bill") {
    await mutate("Bill removed.", (s) => { s.bills = s.bills.filter((b) => b.id !== id); });
  }
  else if (action === "move-goal") {
    const goal = state.goals.find((g) => g.id === id);
    await mutate(`Moved to ${goal?.name || "savings"}. Small steps count.`, (s) => {
      const g = s.goals.find((x) => x.id === id);
      transferToSavings(s, id, Math.max(0, g.plannedMinor - g.plannedMovedMinor));
    }, "Goal moved. Well done.");
  }
  else if (action === "pay-debt-min") {
    const debt = state.debts.find((d) => d.id === id);
    await mutate(`Minimum paid: ${debt?.name || "debt"}.`, (s) => {
      const d = s.debts.find((x) => x.id === id);
      if (d) applyDebtPayment(s, id, debtMinimumRemainingMinor(d));
    }, "Minimum paid. Steady progress.");
  }
  else if (action === "pause-buy" || action === "pause-drop" || action === "pause-wait") {
    const item = state.pauseList.find((p) => p.id === id);
    if (action === "pause-buy") {
      await mutate(`Enjoy it: ${item?.name || "item"}. You waited, then chose.`, (s) => {
        const p = s.pauseList.find((x) => x.id === id);
        s.pauseList = s.pauseList.filter((x) => x.id !== id);
        if (p && p.amountMinor > 0) applyExpense(s, { amountMinor: p.amountMinor, categoryId: "fun", note: p.name });
      });
    } else if (action === "pause-drop") {
      await mutate("Let go. Your money stays yours.", (s) => { s.pauseList = s.pauseList.filter((x) => x.id !== id); });
    } else {
      await mutate("Paused for another day.", (s) => {
        const p = s.pauseList.find((x) => x.id === id);
        if (p) p.reviewAt = new Date(Date.now() + 86400000).toISOString();
      });
    }
  }
  else if (action === "open-guide") openGuide();
  else if (action === "goto-view") {
    setView(value); render();
    $("#main").focus({ preventScroll: true }); window.scrollTo({ top: 0 });
  }
  else if (action === "goto-section") {
    // Go to that section's page, open it, then scroll to it.
    openFolds.add(id); closedFolds.delete(id);
    setView(SECTION_VIEW[id] || (value === "today" ? "today" : `${value}-home`));
    render();
    requestAnimationFrame(() => {
      const target = document.getElementById(id);
      if (!target) return;
      if (target.tagName === "DETAILS") target.open = true;
      let parent = target.parentElement?.closest("details");
      while (parent) { parent.open = true; parent = parent.parentElement?.closest("details"); }
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
  else if (action === "open-track") openTrack();
  else if (action === "view-month") { viewMonth = value; render(); }
  else if (action === "view-month-shift") { viewMonth = shiftMonth(viewMonth, Number(value)); render(); }
  else if (action === "view-year") { viewMonth = shiftMonth(viewMonth, Number(value) * 12); render(); }
  else if (action === "history-month") { historyMonth = value; render(); }
  else if (action === "history-year") {
    const base = historyMonth === "all" ? todayISO().slice(0, 7) : historyMonth;
    historyMonth = shiftMonth(base, Number(value) * 12); render();
  }
  else if (action === "history-all") { historyMonth = "all"; render(); }
  else if (action === "year-shift") { viewYear += Number(value); render(); }
  else if (action === "cal-shift") { calendarMonth = shiftMonth(calendarMonth, Number(value)); render(); }
  else if (action === "cal-today") { calendarMonth = todayISO().slice(0, 7); selectedCalendarDate = todayISO(); render(); }
  else if (action === "cal-select") {
    // Counted demo click; no undo entry, nothing saved.
    selectedCalendarDate = value;
    calendarMonth = value.slice(0, 7);
    render();
    announce(`Selected ${friendlyDate(value)}.`);
    document.querySelector(`[data-action="cal-select"][data-value="${value}"]`)
      ?.focus({ preventScroll: true });
    // Bring the day detail into view, especially on phones.
    document.getElementById("cal-selected-day")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  else if (action === "cal-add-date") openTrack("spending", { date: value });
  else if (action === "cal-add") openCalendarAdd(value);
  else if (action === "edit-event") openEditEvent(id);
  else if (action === "toggle-event") {
    const ev = state.calendarEvents.find((x) => x.id === id);
    await mutate(ev?.done ? "Marked as not done." : "Done. Nice and clear.",
      (s) => setCalendarEventDone(s, id, !ev?.done));
  }
  else if (action === "envelope-mode") {
    // Counted demo toggle; no undo entry, nothing saved.
    envelopeMode = value === "budgeted" ? "budgeted" : "actual";
    render();
    announce(envelopeMode === "actual" ? "Showing actual spending." : "Showing budgeted amounts.");
  }
  else if (action === "envelope-spend") openTrack("spending", { targetId: id, date: viewMonth === todayISO().slice(0,7) ? todayISO() : `${viewMonth}-01` });
  else if (action === "envelope-expand") { expandedCategory = expandedCategory === id ? null : id; render(); }
  else if (action === "source-income") openTrack("income", { targetId: id });
  else if (action === "delete-source") {
    const src = state.incomeSources.find((x) => x.id === id);
    if (window.confirm(`Delete income source “${src?.name || ""}”? Past income entries stay.`)) {
      await mutate("Income source deleted.", (s) => { s.incomeSources = s.incomeSources.filter((x) => x.id !== id); });
    }
  }
  else if (action === "delete-tx") {
    if (window.confirm("Delete this entry? Your balance will be adjusted.")) {
      await mutate("Entry deleted. Balance adjusted.", (s) => deleteTransaction(s, id));
    }
  }
  else if (action === "cycle-life-goal") {
    await mutate("Goal status updated.", (s) => {
      const g = s.lifeGoals.find((x) => x.id === id);
      if (g) g.status = cycleLifeGoalStatus(g.status);
    });
  }
  else if (action === "edit-life-goal") openEditLifeGoal(id);
  else if (action === "delete-life-goal") {
    const g = state.lifeGoals.find((x) => x.id === id);
    if (window.confirm(`Delete the goal “${g?.title || ""}”?`)) {
      await mutate("Goal deleted.", (s) => { s.lifeGoals = s.lifeGoals.filter((x) => x.id !== id); });
    }
  }
  else if (action === "edit-goal") openEditGoal(id);
  else if (action === "edit-debt") openEditDebt(id);
  else if (action === "track-debt") openTrack("debt", { targetId: id });
  else if (action === "color-theme") {
    // Appearance click already counted in demo; no undo entry.
    state.settings.colorTheme = value;
    await save(); render();
    announce(`Theme: ${COLOR_THEMES[value]?.label || value}.`);
  }
  else if (action === "theme-mode") {
    state.settings.theme = value;
    await save(); render();
    announce(value === "dark" ? "Dark mode on." : value === "light" ? "Light mode on." : "Matching your device.");
  }
  else if (action === "clear-accent") {
    state.settings.customAccent = "";
    await save(); render();
    announce("Using the theme accent again.");
  }
  else if (action === "archive-year") {
    if (window.confirm(`Archive ${viewYear}? A summary is saved, then ${viewYear} entries and notes are cleared. Savings, debts and goals stay. Export a backup first if you are unsure.`)) {
      await mutate(`${viewYear} archived. Fresh page, same calm.`, (s) => archiveYear(s, viewYear));
    }
  }
  else if (action === "export-backup") {
    download(`adhd-planner-backup-${todayISO()}.json`, serializeBackup(state));
    state.settings.lastBackupAt = new Date().toISOString();
    backupDismissed = true;
    await save(); render();
    showToast("Backup exported. Keep it somewhere safe.", false);
  }
  else if (action === "export-ics") {
    download("payclear-bills.ics", billsToICS(state, state.settings.currency), "text/calendar");
    showToast("Bill reminders downloaded.", false);
  }
  else if (action === "load-demo") {
    if (state.settings.demo) {
      const etsyLink = state.settings.etsyLink;
      await mutate("Demo reset to the sample numbers.", () => { state = demoState(); state.settings.etsyLink = etsyLink; }, null, { free: true });
      setView("today"); render();
    } else if (/^https?:$/.test(window.location.protocol)) {
      // Demo lives in its own space: never overwrite real numbers.
      window.open(DEMO_URL, "_blank", "noopener");
      showToast("Demo opened in a new tab. Your numbers here are untouched.", false);
    } else if (window.confirm("Load sample demo numbers? This replaces what is in this offline copy. Export a backup first if you want to keep your numbers.")) {
      resetDemoChanges();
      state = demoState(); undoStack = []; await save(); setView("today"); render();
    }
  }
  else if (action === "close-month") {
    const month = todayISO().slice(0, 7);
    const actuals = categoryActuals(state, month);
    await mutate(`Month ${month} saved. Fresh page, same calm.`, (s) => {
      s.monthSnapshots = s.monthSnapshots.filter((m) => m.month !== month);
      s.monthSnapshots.push({ month, actuals, balanceMinor: s.account.balanceMinor, savedAt: new Date().toISOString() });
    });
  }
  else if (action === "install" && installPrompt) {
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null; render();
  }
  else if (action === "reset-all") {
    if (window.confirm("Erase all ADHD planner 2027 data on this device? Export a backup first if you want to keep it.")) {
      undoStack = [];
      clearOnboardingSeen();
      state = defaultState();
      await save(); setView("today"); render(); openOnboarding();
    }
  }
});


function bindForms() {
  const on = (id, handler) => { const f = document.getElementById(id); if (f) f.addEventListener("submit", handler); };
  const fd = (e) => new FormData(e.target);

  on("plan-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Plan updated.", (s) => {
      s.account.balanceMinor = toMinor(f.get("balance"));
      s.settings.bufferMinor = toMinor(f.get("buffer"));
      s.account.nextPayday = f.get("payday") || s.account.nextPayday;
      s.account.payAmountMinor = toMinor(f.get("pay"));
      if (f.get("frequency")) {
        s.settings.payFrequency = f.get("frequency");
        s.settings.irregularIncome = f.get("frequency") === "irregular";
      }
    }); });

  on("bill-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Bill added.", (s) => s.bills.push({
      id: uid(), name: f.get("name"), amountMinor: toMinor(f.get("amount")),
      dueDate: f.get("date"), paid: false, paidAt: null, repeat: f.get("repeat"),
    })); });

  on("category-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Limit set.", (s) => {
      const c = s.categories.find((x) => x.id === f.get("category"));
      if (c) c.limitMinor = toMinor(f.get("limit"));
    }); });

  on("new-category-form", async (e) => { e.preventDefault(); const f = fd(e);
    if (!String(f.get("name") || "").trim()) return;
    await mutate("Category added.", (s) => s.categories.push({
      id: uid(), name: String(f.get("name")).trim(), limitMinor: toMinor(f.get("limit") || 0),
    })); });

  on("goal-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Savings fund added.", (s) => s.goals.push({
      id: uid(), name: f.get("name"), targetMinor: toMinor(f.get("target") || 0),
      plannedMinor: toMinor(f.get("planned") || 0), plannedMovedMinor: 0, savedMinor: toMinor(f.get("saved") || 0),
      targetDate: f.get("targetDate") || null, icon: f.get("icon") || "♥", color: f.get("color") || "#2f6b4f",
    })); });

  on("debt-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Debt added. Minimums now count in your number.", (s) => s.debts.push({
      id: uid(), name: f.get("name"), balanceMinor: toMinor(f.get("balance")),
      minimumMinor: toMinor(f.get("minimum") || 0), apr: Number(f.get("apr") || 0),
      dueDate: f.get("date") || addDaysISO(todayISO(), 7), minimumPaid: false, minimumPaidMinor: 0,
      icon: f.get("icon") || "◆", color: f.get("color") || "#9c3d2e",
    })); });

  on("pause-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Paused for 24 hours. We will ask tomorrow.", (s) => s.pauseList.push({
      id: uid(), name: f.get("name"), amountMinor: toMinor(f.get("amount") || 0),
      parkedAt: new Date().toISOString(), reviewAt: new Date(Date.now() + 86400000).toISOString(),
    })); });

  on("settings-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Settings saved.", (s) => {
      s.settings.currency = f.get("currency");
      if (f.get("theme")) s.settings.theme = f.get("theme");
      s.settings.irregularIncome = f.get("irregular") === "on";
      s.settings.celebrations = f.get("celebrations") === "on";
      s.settings.rollover = f.get("rollover") === "on";
      if (f.get("customAccent") !== null) s.settings.customAccent = String(f.get("customAccent") || "");
      if (f.get("frequency")) {
        s.settings.payFrequency = f.get("frequency");
        s.settings.irregularIncome = f.get("frequency") === "irregular" || s.settings.irregularIncome;
      }
    }); });

  on("template-form", async (e) => { e.preventDefault(); const f = fd(e);
    const templateId = e.submitter?.value;
    const incomeMinor = toMinor(f.get("income") || 0);
    if (!templateId || incomeMinor <= 0) { showToast("Add your monthly income first, then pick a template.", false); return; }
    await mutate("Template applied. Limits are set, adjust any of them freely.", (s) =>
      applyBudgetTemplate(s, templateId, incomeMinor)); });

  on("history-filter-form", (e) => { e.preventDefault(); const f = fd(e);
    historyFilter = { query: String(f.get("query") || ""), type: f.get("type"), categoryId: f.get("category"), sort: f.get("sort") || "newest" };
    render(); });

  document.querySelectorAll("[data-transfer-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const goalId = form.dataset.transferForm;
      const amount = new FormData(form).get("amount");
      const problem = validateMoneyInput(amount, { label: "Transfer amount" });
      if (problem) { showToast(problem, false); return; }
      const goal = state.goals.find((g) => g.id === goalId);
      await mutate(`Moved to ${goal?.name || "savings"}.`, (s) =>
        transferToSavings(s, goalId, toMinor(amount)), "Goal moved. Well done.");
    });
  });

  const debtExtra = document.getElementById("debt-extra");
  const debtExtraInput = document.getElementById("debt-extra-input");
  const updateDebtSim = () => {
    const label = document.getElementById("debt-extra-label");
    if (label) label.textContent = money(debtExtraMinor);
    if (debtExtra) debtExtra.value = String(Math.min(50000, debtExtraMinor));
    const sim = debtExtraSimulation(state.debts, debtStrategy, debtExtraMinor);
    const out = document.getElementById("debt-projection-result");
    if (out) out.innerHTML = `With ${money(debtExtraMinor)} extra to <strong>${esc(sim.boosted.order[0] || "")}</strong> first: ` +
      `<strong>${sim.boosted.months === null ? "not clearing at this pace" : sim.boosted.months + " month" + (sim.boosted.months === 1 ? "" : "s")}</strong>` +
      (sim.payoffDate ? `, debt-free around <strong>${friendlyDate(sim.payoffDate)}</strong>` : "") +
      (sim.boosted.months && sim.base.months ? `, saving about ${money(sim.interestSavedMinor)} interest and ${sim.monthsSaved} months.` : ".");
  };
  if (debtExtra) debtExtra.addEventListener("input", () => {
    debtExtraMinor = Number(debtExtra.value);
    if (debtExtraInput) debtExtraInput.value = String(toMajor(debtExtraMinor));
    updateDebtSim();
  });
  if (debtExtraInput) debtExtraInput.addEventListener("input", () => {
    debtExtraMinor = Math.max(0, toMinor(debtExtraInput.value || 0));
    updateDebtSim();
  });

  on("month-note-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate(`Note saved for ${monthLabel(viewMonth)}.`, (s) => {
      s.monthNotes[viewMonth] = String(f.get("note") || "");
    }); });

  on("income-source-form", async (e) => { e.preventDefault(); const f = fd(e);
    if (!String(f.get("name") || "").trim()) { showToast("Give the income source a name.", false); return; }
    await mutate("Income source added.", (s) => s.incomeSources.push({
      id: uid(), name: String(f.get("name")).trim(), expectedMinor: toMinor(f.get("expected") || 0), repeat: "monthly",
    })); });

  on("new-envelope-form", async (e) => { e.preventDefault(); const f = fd(e);
    if (!String(f.get("name") || "").trim()) { showToast("Give the envelope a name.", false); return; }
    await mutate("Envelope added.", (s) => s.categories.push({
      id: uid(), name: String(f.get("name")).trim(), limitMinor: toMinor(f.get("limit") || 0),
      icon: f.get("icon") || "●", color: f.get("color") || "#2f6b4f",
    })); });

  document.querySelectorAll("[data-envelope-budget]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const catId = form.dataset.envelopeBudget;
      const limit = new FormData(form).get("limit");
      await mutate("Budget set.", (s) => {
        const c = s.categories.find((x) => x.id === catId);
        if (c) c.limitMinor = toMinor(limit || 0);
      });
    });
  });

  on("life-goal-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Goal added. One small step at a time.", (s) => s.lifeGoals.push({
      id: uid(), title: f.get("title"), targetDate: f.get("targetDate") || null,
      note: f.get("note") || "", status: "not-started",
      targetMinor: toMinor(f.get("target") || 0), savedMinor: 0,
      monthlyContributionMinor: toMinor(f.get("monthly") || 0),
    })); });

  on("setup-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Setup saved.", (s) => {
      s.settings.name = String(f.get("name") || "").trim();
      const starting = toMinor(f.get("starting") || 0);
      if (starting !== (s.account.startingBalanceMinor || 0)) {
        s.account.startingBalanceMinor = starting;
        s.account.balanceMinor = starting;
      }
    }); });

  // Instant accent preview; opening/changing the colour counts in demo.
  const customAccent = document.getElementById("set-custom-accent");
  if (customAccent) {
    customAccent.addEventListener("input", () => {
      document.documentElement.style.setProperty("--accent-custom", customAccent.value);
    });
    customAccent.addEventListener("change", async () => {
      state.settings.customAccent = customAccent.value;
      await save(); render();
    });
  }

  const importInput = document.getElementById("import-file");
  if (importInput) importInput.addEventListener("change", async () => {
    const file = importInput.files[0];
    if (!file) return;
    try {
      const restored = parseBackup(await file.text());
      if (!window.confirm("Restore this backup? It replaces the numbers currently in this space. Export a backup first if you want to keep them.")) { importInput.value = ""; return; }
      await mutate("Backup restored. Welcome back.", () => { state = restored; });
      setView("today"); render();
    } catch (err) {
      showToast(err.message || "That file could not be read.", false);
    }
  });
}

/* ---------- keyboard, connectivity, gentle tick ---------- */
document.addEventListener("keydown", (e) => {
  if (document.querySelector(".auth-gate")) return; // login screen is up
  const tag = (e.target.tagName || "").toLowerCase();
  if (tag === "input" || tag === "select" || tag === "textarea" || e.metaKey || e.altKey || !e.ctrlKey) return;
  // Shortcuts are Ctrl+key only (e.g. Ctrl+N); single keys do nothing.
  if ($("#sheet").open) return;
  const key = e.key.toLowerCase();
  if (key === "n") { e.preventDefault(); if (consumeDemoChange()) openSpent(); }
  else if (key === "i") { e.preventDefault(); if (consumeDemoChange()) openIncome(); }
  else if (["1", "2", "3", "4"].includes(key)) {
    e.preventDefault();
    setView(["today", "plan-home", "goals-home", "more-home"][Number(key) - 1]);
    render(); window.scrollTo({ top: 0 });
  } else if (key === "?") {
    e.preventDefault();
    openFolds.add("about-card"); closedFolds.delete("about-card");
    setView("about"); render();
    document.getElementById("about-card")?.scrollIntoView({ behavior: "smooth" });
  }
});
window.addEventListener("online", render);
window.addEventListener("offline", render);
setInterval(() => {
  document.querySelectorAll("[data-pause-countdown]").forEach((el) => {
    const item = state.pauseList.find((p) => p.id === el.dataset.pauseCountdown);
    if (item) el.textContent = pauseCountdown(item).due
      ? "Time to decide: still want it?"
      : `${pauseCountdown(item).label} · check back ${new Date(item.reviewAt).toLocaleString()}`;
  });
}, 60000);

/* ---------- share access: receiving a snapshot link ---------- */
function clearShareHash() {
  try {
    const url = new URL(window.location.href);
    url.hash = "";
    url.searchParams.delete("s");
    url.searchParams.delete("from");
    history.replaceState(null, "", url.toString());
  } catch { /* file copy */ }
}
function openShareSheet() {
  if (!pendingShare) return;
  const shared = pendingShare.state;
  const who = (shared.settings.name || "").trim();
  openSheet("Someone shared their ADHD planner 2027 budget with you", `
    <p>${who ? `<strong>${esc(who)}</strong> shared` : "Someone shared"} a snapshot of their budget
    ${pendingShare.sharedOn ? `from ${esc(pendingShare.sharedOn)}` : ""}. Budget numbers only — no bank details.</p>
    <p class="muted">Viewing it opens it in a separate space on this device, so your own numbers stay
    exactly as they are. It is a snapshot, not live: their later changes will not appear here.</p>
    <div class="stack">
      <button type="button" class="btn btn-block" data-action="share-view">View it (separate space)</button>
      <button type="button" class="btn btn-soft btn-block" data-action="share-copy-mine">Copy into my ADHD planner 2027</button>
      <button type="button" class="btn btn-ghost btn-block" data-action="share-dismiss">Dismiss</button>
    </div>`);
}


/* ---------- accounts: login gate (online only) ----------
   Only credentials are stored on the server. The budget stays in the
   user's private local data on this device, in a per-account space.
   Offline file copy: no login. Demo: never gated. Shared-budget links:
   recipient can view without an account. If the login service is
   unreachable or not set up, offer "Continue without account" so a
   buyer is never locked out of their own numbers. */
const AUTH_ERRORS = {
  invalid_email: "That email does not look right. Check it and try again.",
  disposable_email: "That looks like a temporary email address. Please use an email you will keep, so your account stays yours.",
  weak_password: "Please choose a password of at least 8 characters.",
  account_exists: "An account with that email already exists. Try logging in instead.",
  invalid_credentials: "That email and password do not match an account. Check them and try again, or create an account below.",
  invalid_recovery: "That email and recovery code do not match. Check them and try again — codes look like ABCD-EFGH-JKMN-PQRS.",
  too_many_attempts: "Too many tries just now. Wait a few minutes, then try again.",
  storage_not_configured: "Accounts are not set up on this site yet.",
  storage_unavailable: "The login service could not be reached just now.",
};
function showAuthGate({ note = "", allowFallback = false } = {}) {
  return new Promise((resolve) => {
    let mode = "login";
    let savedEmail = rememberedEmail();
    let savedName = "";
    // Typo submit gate: { pausedEmail, confirmReady }. Showing the
    // hint never sets this; only a paused submit does, and
    // confirmReady is armed on the next tick so a duplicate submit
    // in the same gesture cannot slip through as "confirmation".
    let typoGateState = { pausedEmail: "", confirmReady: false };
    const overlay = document.createElement("div");
    overlay.className = "auth-gate";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "auth-title");
    document.body.appendChild(overlay);
    // Recovery code is shown ONCE. Require acknowledgement before entering.
    const drawRecovery = (code, user, justRegistered = false) => {
      overlay.innerHTML = `
      <section class="card auth-card">
        <div class="brand" aria-label="ADHD planner 2027"><span class="brand-mark" aria-hidden="true">✓</span><span>ADHD planner 2027</span></div>
        <h1 id="auth-title">Your recovery code</h1>
        <p class="muted">Write this down and keep it somewhere safe. It is shown
        <strong>once</strong> — we only store a scrambled copy, so nobody can show it again.</p>
        <p class="hint">If you forget your password, this code is how you get back in
        (there is no reset email yet). Lost password <em>and</em> lost code means the
        account cannot be recovered.</p>
        <label class="field" for="auth-recovery-code">Recovery code</label>
        <input id="auth-recovery-code" type="text" readonly value="${esc(code)}">
        <div class="stack">
          <button type="button" class="btn btn-block" id="auth-recovery-copy">Copy code</button>
          <label class="check-row"><input type="checkbox" id="auth-recovery-ack"> I have written my recovery code down somewhere safe.</label>
          <button type="button" class="btn btn-big" id="auth-recovery-done" disabled>Continue to ADHD planner 2027</button>
        </div>
      </section>`;
      overlay.querySelector("#auth-recovery-copy").addEventListener("click", async () => {
        const input = overlay.querySelector("#auth-recovery-code");
        input.select();
        try { await navigator.clipboard.writeText(input.value); } catch { /* selected for manual copy */ }
      });
      overlay.querySelector("#auth-recovery-ack").addEventListener("change", (ev) => {
        overlay.querySelector("#auth-recovery-done").disabled = !ev.target.checked;
      });
      overlay.querySelector("#auth-recovery-done").addEventListener("click", () => {
        overlay.remove(); resolve(justRegistered ? { ...user, justRegistered: true } : user);
      });
      overlay.querySelector("#auth-recovery-copy")?.focus();
    };

    const draw = (error = "", emailError = "") => {
      overlay.innerHTML = `
      <section class="card auth-card">
        <div class="brand" aria-label="ADHD planner 2027"><span class="brand-mark" aria-hidden="true">✓</span><span>ADHD planner 2027</span></div>
        <h1 id="auth-title">${mode === "login" ? "Welcome back" : mode === "forgot" ? "Forgot your password?" : "Create your account"}</h1>
        <p class="muted">See what is safe to spend today, without doing the maths.</p>
        <p class="hint">Only your email and a scrambled (hashed) password are stored online.
        Your budget numbers stay private on this device — they are never uploaded.</p>
        <p class="hint"><strong>Log in once on this device</strong> and we will remember you
        for about 6 months — you will not be asked for your password every time you open
        the link. Only log out on a shared device.</p>
        ${note ? `<p class="hint"><strong>${esc(note)}</strong></p>` : ""}
        ${error ? `<p class="hint" role="alert"><strong>${esc(error)}</strong></p>` : ""}
        ${mode === "forgot" ? `<p class="hint">Type your email, the recovery code you were shown
        when you created your account, and a new password. Your old password and old recovery
        code will stop working, and you will get a fresh code.</p>` : ""}
        <form id="auth-form" novalidate>
          ${mode === "register" ? `<label class="field" for="auth-name">Your name (optional)</label>
          <input id="auth-name" name="name" type="text" autocomplete="name" placeholder="e.g. Alex" value="${esc(savedName)}">` : ""}
          <label class="field" for="auth-email">Email</label>
          <input id="auth-email" name="email" type="email" autocomplete="email" required placeholder="you@example.com" value="${esc(savedEmail)}"
            aria-describedby="auth-email-hint"${emailError ? ' aria-invalid="true"' : ""}>
          <p class="hint" id="auth-email-hint" aria-live="polite">${emailError ? `<strong>${esc(emailError)}</strong>` : ""}</p>
          ${mode === "forgot" ? `<label class="field" for="auth-recovery">Recovery code</label>
          <input id="auth-recovery" name="recoveryCode" type="text" autocomplete="off" required placeholder="ABCD-EFGH-JKMN-PQRS">` : ""}
          <label class="field" for="auth-password">${mode === "forgot" ? "New password" : "Password"}</label>
          <input id="auth-password" name="password" type="password" required
            autocomplete="${mode === "login" ? "current-password" : "new-password"}"
            placeholder="${mode === "login" ? "Your password" : "At least 8 characters"}">
          <p><button class="btn btn-big" type="submit">${mode === "login" ? "Log in" : mode === "forgot" ? "Set new password" : "Create account"}</button></p>
        </form>
        ${mode === "login" ? `<button type="button" class="btn btn-ghost btn-block" id="auth-forgot">Forgot password?</button>` : ""}
        <button type="button" class="btn btn-ghost btn-block" id="auth-switch">
          ${mode === "login" ? "New here? Create an account" : "Already have an account? Log in"}</button>
        ${allowFallback ? `<button type="button" class="btn btn-soft btn-block" id="auth-fallback">
          Continue without account on this device</button>
          <p class="hint">Your numbers stay in this browser either way. You can log in later by reloading.</p>` : ""}
        <p class="hint">There is no reset email yet. Your recovery code is how you get back in,
        so keep it somewhere safe — lost password and lost code means the account cannot be recovered.</p>
        <p class="hint">Just looking? <a href="${esc(demoLink(window.location.href))}">Try the demo</a> — no login needed.</p>
      </section>`;
      overlay.querySelector("#auth-switch").addEventListener("click", () => {
        savedEmail = overlay.querySelector("#auth-email")?.value.trim() || savedEmail;
        savedName = overlay.querySelector("#auth-name")?.value.trim() || savedName;
        mode = mode === "login" ? "register" : "login";
        typoGateState = { pausedEmail: "", confirmReady: false }; draw();
      });
      overlay.querySelector("#auth-forgot")?.addEventListener("click", () => {
        savedEmail = overlay.querySelector("#auth-email")?.value.trim() || savedEmail;
        mode = "forgot";
        typoGateState = { pausedEmail: "", confirmReady: false }; draw();
      });
      const fb = overlay.querySelector("#auth-fallback");
      if (fb) fb.addEventListener("click", () => { overlay.remove(); resolve(null); });
      // Gentle typo hint. It appears on input, blur AND submit, and
      // replaces any stale error from a previous try instead of
      // hiding behind it. Showing it is display only: it never
      // touches typoGateState, so seeing the hint while typing does
      // not count as confirming the address (live bug: hint showed
      // on input, first Create-account submit still went through).
      const emailInput = overlay.querySelector("#auth-email");
      const emailHint = overlay.querySelector("#auth-email-hint");
      const showTypoHint = () => {
        const { suggestion } = emailTypoHint(emailInput.value);
        if (!suggestion) return false;
        emailInput.removeAttribute("aria-invalid");
        emailHint.innerHTML =
          `Did you mean <button type="button" class="btn btn-ghost" id="auth-email-fix">${esc(suggestion)}</button>? ` +
          `Tap it to use that address, or press the button below again to keep yours as typed.`;
        emailHint.querySelector("#auth-email-fix")?.addEventListener("click", () => {
          emailInput.value = suggestion; savedEmail = suggestion;
          typoGateState = { pausedEmail: "", confirmReady: false };
          emailHint.innerHTML = "";
          const submitBtn = overlay.querySelector("#auth-form button[type=submit]");
          if (submitBtn) submitBtn.textContent =
            mode === "login" ? "Log in" : mode === "forgot" ? "Set new password" : "Create account";
          emailInput.focus();
        });
        return true;
      };
      emailInput.addEventListener("input", () => {
        // Editing away from the paused address cancels the pause:
        // the next submit of a typo address pauses again.
        if (emailInput.value.trim().toLowerCase() !== typoGateState.pausedEmail)
          typoGateState = { pausedEmail: "", confirmReady: false };
        if (!showTypoHint() && emailError) {
          // Typing again clears the stale error once the address is valid.
          if (validateEmail(emailInput.value, { blockDisposable: mode === "register" }).ok) {
            emailHint.innerHTML = ""; emailInput.removeAttribute("aria-invalid");
          }
        } else if (!emailTypoHint(emailInput.value).suggestion && !emailError) {
          emailHint.innerHTML = "";
        }
      });
      emailInput.addEventListener("blur", showTypoHint);
      overlay.querySelector("#auth-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = new FormData(e.target);
        const email = String(f.get("email") || "").trim();
        const password = String(f.get("password") || "");
        savedEmail = email; // keep the email on failure; only the password clears
        savedName = String(f.get("name") || "").trim() || savedName;
        const emailCheck = validateEmail(email, { blockDisposable: mode === "register" });
        if (!emailCheck.ok) return draw("", emailCheck.reason === "disposable"
          ? AUTH_ERRORS.disposable_email : AUTH_ERRORS.invalid_email);
        // Pause on the first submit of a likely typo — even if the
        // hint was already showing while typing — so no account is
        // created yet. The user taps the
        // suggestion to use the corrected address, or submits again
        // (button relabelled) to keep the address as typed.
        const typo = emailTypoGate(email, typoGateState);
        typoGateState = typo.state;
        if (typo.blockSubmit) {
          showTypoHint();
          const submitBtn = e.target.querySelector("button[type=submit]");
          if (submitBtn) {
            submitBtn.textContent = `Keep ${emailCheck.email} and continue`;
            submitBtn.focus();
          }
          // Arm confirmation only after this submit has finished, so
          // a duplicate submit in the same gesture still pauses.
          const pausedEmail = typoGateState.pausedEmail;
          setTimeout(() => {
            if (typoGateState.pausedEmail === pausedEmail)
              typoGateState = { pausedEmail, confirmReady: true };
          }, 0);
          return;
        }
        if (!isValidPassword(password)) return draw(AUTH_ERRORS.weak_password);
        const btn = e.target.querySelector("button[type=submit]");
        btn.disabled = true;
        btn.textContent = mode === "login" ? "Logging in…" : mode === "forgot" ? "Checking your code…" : "Creating your account…";
        try {
          const res = await fetch("/api/auth", {
            method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(mode === "forgot"
              ? { action: "reset-with-code", email, recoveryCode: String(f.get("recoveryCode") || "").trim(), newPassword: password }
              : { action: mode, email, password,
                  name: mode === "register" ? String(f.get("name") || "").trim() : undefined }),
          });
          const body = await res.json().catch(() => ({}));
          if (res.ok && body.user && body.recoveryCode) { rememberEmail(body.user.email); drawRecovery(body.recoveryCode, body.user, mode === "register"); return; }
          if (res.ok && body.user) { rememberEmail(body.user.email); overlay.remove(); resolve(body.user); return; }
          if (res.status === 501 || res.status === 502) {
            note = "The login service could not be reached just now, so you can continue without an account on this device.";
            allowFallback = true;
          }
          if (body.error === "invalid_email" || body.error === "disposable_email")
            draw("", AUTH_ERRORS[body.error]);
          else draw(AUTH_ERRORS[body.error] || "Something went wrong. Please try again.");
        } catch {
          note = "You seem to be offline, so you can continue without an account on this device.";
          allowFallback = true;
          draw("The login service could not be reached just now.");
        }
      });
      // After a failed try, put the cursor back in the (cleared) password box.
      overlay.querySelector(emailError || !error || !savedEmail ? "#auth-email" : "#auth-password")?.focus();
      showTypoHint();
    };
    draw();
  });
}

// Move into this account's own local space. First login on a device that
// already has numbers (standard space, or the personal link that was
// opened): copy them into the account space once, so nothing is lost.
async function enterAccountSpace(user) {
  accountUser = user;
  const acctId = accountSpaceId(user.email);
  if (!acctId) return;
  const existing = await storeGet("state", storageNames(acctId));
  if (user.justRegistered) {
    // A brand-new signup always starts at zero/empty in its own account
    // space, even if this device/browser previously held demo or other
    // local numbers. Those other spaces are left untouched.
    await storeSet("state", freshAccountState(user.name || ""), storageNames(acctId));
  } else if (!existing) {
    const sourceId = REQUESTED_SPACE_ID && REQUESTED_SPACE_ID !== "demo" &&
      !REQUESTED_SPACE_ID.startsWith("shared-") ? REQUESTED_SPACE_ID : null;
    const source = await storeGet("state", storageNames(sourceId));
    if (source && !source.settings?.demo && (source.onboarded || (source.transactions || []).length)) {
      await storeSet("state", source, storageNames(acctId));
    }
  }
  setSpace(acctId);
}

async function authGate() {
  const decision = authGateDecision({
    protocol: window.location.protocol,
    demo: URL_PARAMS.get("demo") === "1",
    sharedSpace: IS_SHARED_SPACE,
    shareLink: Boolean(URL_PARAMS.get("s")) || /#share=/.test(window.location.hash),
  });
  if (decision === "open") return;
  // Never flash the login form while the remembered session is being
  // checked: show a plain "checking" card, then go straight in.
  const checking = document.createElement("div");
  checking.className = "auth-gate";
  checking.setAttribute("role", "status");
  checking.innerHTML = `<section class="card auth-card">
    <div class="brand" aria-label="ADHD planner 2027"><span class="brand-mark" aria-hidden="true">✓</span><span>ADHD planner 2027</span></div>
    <h1>Checking your login…</h1>
    <p class="muted">If you logged in on this device before, you go straight in — no password needed.</p>
  </section>`;
  document.body.appendChild(checking);
  const checkSession = async () => {
    const res = await fetch("/api/auth", { credentials: "same-origin", headers: { Accept: "application/json" } });
    const body = await res.json().catch(() => ({}));
    return { res, body };
  };
  try {
    let { res, body } = await checkSession();
    // One retry on a network/server hiccup before showing any gate,
    // so a flaky connection never looks like "logged out again".
    if (res.status >= 500) {
      await new Promise((r) => setTimeout(r, 700));
      ({ res, body } = await checkSession());
    }
    checking.remove();
    if (res.ok && body.user) { rememberEmail(body.user.email); await enterAccountSpace(body.user); return; }
    if (res.status === 401) {
      const user = await showAuthGate();
      if (user) await enterAccountSpace(user);
      return;
    }
    const user = await showAuthGate({
      note: res.status === 501
        ? "Accounts are not set up on this site yet, so you can continue without an account on this device."
        : "The login service could not be reached just now, so you can continue without an account on this device.",
      allowFallback: true,
    });
    if (user) await enterAccountSpace(user); else authFallback = true;
  } catch {
    checking.remove();
    const user = await showAuthGate({
      note: "You seem to be offline, so you can continue without an account on this device.",
      allowFallback: true,
    });
    if (user) await enterAccountSpace(user); else authFallback = true;
  }
}

/* ---------- start ---------- */
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; render(); });

(async function init() {
  await authGate();
  const saved = await storeGet("state");
  if (saved) {
    try { state = parseBackup(JSON.stringify({ state: saved })); } catch { state = defaultState(); }
  }
  if (state.account.lastSeenAt) {
    missedDays = Math.max(0, Math.round((new Date(todayISO()) - new Date(state.account.lastSeenAt)) / 86400000));
  }
  if (URL_PARAMS.get("demo") === "1") {
    // Every demo page load already starts at 15 (in-memory counter).
    // ?demo=1&reset=1 additionally reseeds the sample numbers.
    if (!state.settings.demo || URL_PARAMS.get("reset") === "1") {
      const etsyLink = state.settings.etsyLink;
      state = demoState();
      state.settings.etsyLink = etsyLink;
      undoStack = [];
    }
  }
  if (accountUser && accountUser.name && !state.settings.name) state.settings.name = accountUser.name;
  // Anyone who already skipped/completed onboarding has seen it: record that
  // in this space so the dialog can never come back on a later login.
  if (state.onboarded) markOnboardingSeen();
  else if (hasSeenOnboarding()) state.settings.onboardingSeen = true;
  envelopeMode = state.settings.envelopeMode === "budgeted" ? "budgeted" : "actual";
  state.account.lastSeenAt = todayISO();
  await save();
  const params = URL_PARAMS;
  if (VIEWS[params.get("view")]) setView(params.get("view"));
  else if (["today", "plan", "goals", "more"].includes(params.get("tab"))) {
    setView(params.get("tab") === "today" ? "today" : `${params.get("tab")}-home`);
  }
  const shareMatch = window.location.hash.match(/#share=([^&\s]+)/);
  let shareError = null;
  if (shareMatch) {
    try { pendingShare = decodeShare(decodeURIComponent(shareMatch[1])); }
    catch (err) { shareError = err; clearShareHash(); }
  }
  const shortId = params.get("s");
  if (!pendingShare && !shareError && shortId) {
    if (!isValidShortShareId(shortId)) {
      shareError = new Error("This short link looks incomplete or damaged. Ask the person who sent it to create a fresh link — nothing on your device was changed.");
      clearShareHash();
    } else {
      try {
        const res = await fetch(`/api/share?id=${encodeURIComponent(shortId)}`);
        const body = await res.json().catch(() => ({}));
        if (res.ok && body.data) pendingShare = decodeShare(body.data);
        else if (res.status === 404) {
          shareError = new Error("This short link has expired or was not found. Short links work for 30 days — ask the person who sent it to create a fresh link. Nothing on your device was changed.");
          clearShareHash();
        } else {
          shareError = new Error("This short link could not be opened just now. Check your connection and try again — nothing on your device was changed.");
        }
      } catch {
        shareError = new Error("This short link could not be opened just now. Check your connection and try again — nothing on your device was changed.");
      }
    }
  }
  if (pendingShare && currentShareFromDemo(pendingShare.checksum)) {
    rememberDemoShareOrigin(pendingShare.checksum);
  }
  render();
  if (pendingShare) openShareSheet();
  else if (shareError) {
    openSheet("That share link could not be opened",
      `<p>${esc(shareError.message)}</p>
       <button type="button" class="btn btn-soft btn-block" data-action="close-sheet">Okay</button>`);
  }
  else if (shouldShowOnboarding(state, hasSeenOnboarding())) openOnboarding();
  else if (params.get("action") === "spent") openSpent();
  else if (params.get("action") === "income") openIncome();
  if ("serviceWorker" in navigator && /^https?:$/.test(window.location.protocol)) {
    try {
      // updateViaCache:"none" + an explicit update check on every load
      // (and when the tab becomes visible again) so a new deploy is
      // picked up promptly instead of old cached code running on.
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloadingForUpdate = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        // New worker claimed this page: reload once to run the fresh
        // code. First-ever install (no previous controller) needs none.
        if (!hadController || reloadingForUpdate) return;
        reloadingForUpdate = true;
        window.location.reload();
      });
      const reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
      const checkForUpdate = () => { reg.update().catch(() => {}); };
      checkForUpdate();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") checkForUpdate();
      });
      reg.addEventListener("updatefound", () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) {
            updateReady = true; render();
          }
        });
      });
    } catch { /* offline still works after a normal load in most browsers */ }
  }
})();
