import {
  addDaysISO, applyExpense, billsToICS, catchMeUp, categoryActuals, computeSafe,
  debtOrder, defaultState, demoState, formatMoney, parseBackup, payBill,
  rolledLimit, serializeBackup, todayISO, toMajor, toMinor, uid, yearlyReview,
} from "./calc.js";

/* ---------- storage: IndexedDB, data never leaves this device ---------- */
const DB_NAME = "payclear-db";
function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function storeGet(key) {
  try {
    const db = await idb();
    return await new Promise((resolve, reject) => {
      const req = db.transaction("kv").objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    const raw = localStorage.getItem(`payclear:${key}`);
    return raw ? JSON.parse(raw) : undefined;
  }
}
async function storeSet(key, value) {
  try {
    const db = await idb();
    await new Promise((resolve, reject) => {
      const req = db.transaction("kv", "readwrite").objectStore("kv").put(value, key);
      req.onsuccess = resolve;
      req.onerror = () => reject(req.error);
    });
  } catch {
    localStorage.setItem(`payclear:${key}`, JSON.stringify(value));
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

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (minor) => formatMoney(minor, state.settings.currency);
const clone = (obj) => JSON.parse(JSON.stringify(obj));

function friendlyDate(iso) {
  const today = todayISO();
  if (iso === today) return "today";
  if (iso === addDaysISO(today, 1)) return "tomorrow";
  if (iso < today) return `overdue · was due ${iso}`;
  return new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

async function save() { await storeSet("state", state); }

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
  toast.innerHTML = `<span>${esc(msg)}</span>${withUndo ? '<button type="button" id="toast-undo">Undo</button>' : ""}`;
  toast.hidden = false;
  announce(msg);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 9000);
  const undoBtn = $("#toast-undo");
  if (undoBtn) undoBtn.addEventListener("click", async () => {
    const prev = undoStack.pop();
    if (prev) { state = prev; await save(); render(); }
    toast.hidden = true;
    announce("Undone.");
  });
}

// Every change goes through here, so Undo always works.
async function mutate(msg, fn, celebrationMsg = null) {
  undoStack.push(clone(state));
  if (undoStack.length > 30) undoStack.shift();
  fn(state);
  await save();
  render();
  showToast(msg);
  if (celebrationMsg) celebrate(celebrationMsg);
}

function download(filename, text, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- sheets (dialogs) ---------- */
function openSheet(title, html) {
  $("#sheet-title").textContent = title;
  $("#sheet-body").innerHTML = html;
  const sheet = $("#sheet");
  if (!sheet.open) sheet.showModal();
  const first = sheet.querySelector("input, select, button:not(.icon-btn)");
  if (first) first.focus();
}
function closeSheet() { const s = $("#sheet"); if (s.open) s.close(); }

function openSpent() {
  let selected = state.categories[0]?.id || "other";
  openSheet("What did you spend?", `
    <form id="spent-form">
      <label class="field" for="spent-amount">Amount</label>
      <input id="spent-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required autocomplete="off">
      <p class="field" id="chip-label">Category</p>
      <div class="chips" role="group" aria-labelledby="chip-label">
        ${state.categories.map((c) => `<button type="button" class="chip" data-chip="${c.id}" aria-pressed="${c.id === selected}">${esc(c.name)}</button>`).join("")}
      </div>
      <label class="field" for="spent-date">Date</label>
      <input id="spent-date" name="date" type="date" value="${todayISO()}" required>
      <label class="field" for="spent-note">Note (optional)</label>
      <input id="spent-note" name="note" type="text" autocomplete="off" placeholder="e.g. Groceries">
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">Save</button></p>
    </form>`);
  $("#sheet-body").querySelectorAll("[data-chip]").forEach((chip) => {
    chip.addEventListener("click", () => {
      selected = chip.dataset.chip;
      $("#sheet-body").querySelectorAll("[data-chip]").forEach((c) =>
        c.setAttribute("aria-pressed", String(c.dataset.chip === selected)));
    });
  });
  $("#spent-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const amountMinor = toMinor(fd.get("amount"));
    if (amountMinor <= 0) return;
    closeSheet();
    await mutate("Saved. Your number is up to date.", (s) =>
      applyExpense(s, { amountMinor, categoryId: selected, date: fd.get("date"), note: fd.get("note") }));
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
  openSheet("Let us find your number", `
    <p>Three quick things. Under a minute, and you can skip.</p>
    <form id="onboard-form">
      <label class="field" for="ob-balance">Current balance</label>
      <input id="ob-balance" name="balance" type="number" inputmode="decimal" step="0.01" placeholder="e.g. 1000">
      <div class="two-col">
        <div>
          <label class="field" for="ob-payday">Next payday</label>
          <input id="ob-payday" name="payday" type="date" value="${addDaysISO(todayISO(), 14)}">
        </div>
        <div>
          <label class="field" for="ob-pay">Pay amount (optional)</label>
          <input id="ob-pay" name="pay" type="number" inputmode="decimal" min="0" step="0.01" placeholder="e.g. 1800">
        </div>
      </div>
      <h3>One bill due before payday (optional)</h3>
      <div class="two-col">
        <div><label class="field" for="ob-bill-name">Bill name</label>
        <input id="ob-bill-name" name="billName" type="text" placeholder="e.g. Rent"></div>
        <div><label class="field" for="ob-bill-amount">Amount</label>
        <input id="ob-bill-amount" name="billAmount" type="number" inputmode="decimal" min="0" step="0.01"></div>
      </div>
      <label class="field" for="ob-bill-date">Bill due date</label>
      <input id="ob-bill-date" name="billDate" type="date" value="${addDaysISO(todayISO(), 5)}">
      <p style="margin-top:1rem"><button class="btn btn-big" type="submit">See my number</button></p>
    </form>
    <div class="stack">
      <button type="button" class="btn btn-soft btn-block" id="ob-demo">Try the demo first</button>
      <button type="button" class="btn btn-ghost btn-block" id="ob-skip">Skip for now</button>
    </div>
    <p class="hint">No account. No bank connection. Your data stays on this device.</p>`);
  $("#onboard-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeSheet();
    await mutate("Here is your number.", (s) => {
      s.onboarded = true;
      s.settings.demo = false;
      s.account.balanceMinor = toMinor(fd.get("balance") || 0);
      s.account.nextPayday = fd.get("payday") || addDaysISO(todayISO(), 14);
      s.account.payAmountMinor = toMinor(fd.get("pay") || 0);
      const billAmount = toMinor(fd.get("billAmount") || 0);
      if (billAmount > 0) {
        s.bills.push({
          id: uid(), name: fd.get("billName") || "Bill", amountMinor: billAmount,
          dueDate: fd.get("billDate") || todayISO(), paid: false, paidAt: null, repeat: "monthly",
        });
      }
    });
  });
  $("#ob-skip").addEventListener("click", async () => {
    closeSheet();
    await mutate("No problem. Add numbers whenever you are ready.", (s) => { s.onboarded = true; });
  });
  $("#ob-demo").addEventListener("click", async () => {
    closeSheet();
    await mutate("Demo loaded. Sample numbers only.", () => { state = demoState(); });
  });
}

/* ---------- Today ---------- */
function renderToday() {
  const r = computeSafe(state);
  const nextBills = state.bills.filter((b) => !b.paid)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 3);
  const pauseDue = state.pauseList.filter((p) => new Date(p.reviewAt) <= new Date());
  const biggestBill = [...r.dueBills].sort((a, b) => b.amountMinor - a.amountMinor)[0];

  $("#tab-today").innerHTML = `
    <section class="card safe-card" aria-label="Safe to spend">
      <p class="safe-label">${r.isNegative ? "Shortfall until payday" : "Safe to spend until payday"}</p>
      <p class="safe-number ${r.isNegative ? "is-negative" : ""}">${money(Math.abs(r.safeMinor))}</p>
      ${r.isNegative
        ? `<p class="per-day">That is <strong>${money(r.shortfallMinor)} more</strong> than is free right now, over ${r.days} day${r.days === 1 ? "" : "s"}.</p>
           <p class="muted">No panic. One small change can help. You could review
           ${biggestBill ? `the <strong>${esc(biggestBill.name)}</strong> bill (${money(biggestBill.amountMinor)})` : "a bill"},
           ${r.savingsMinor > 0 ? `planned savings (${money(r.savingsMinor)}), ` : ""}
           or your buffer (${money(r.bufferMinor)}).</p>`
        : `<p class="per-day">About <strong>${money(r.perDayMinor)} a day</strong> for ${r.days} day${r.days === 1 ? "" : "s"}</p>`}
      <p class="muted">Balance ${money(r.balanceMinor)} · payday ${friendlyDate(state.account.nextPayday)}${state.settings.irregularIncome ? " · irregular income mode: planning only with money already received" : ""}</p>
      <details>
        <summary>How was this calculated?</summary>
        <div class="row"><span class="grow">Balance</span><span class="amount">${money(r.balanceMinor)}</span></div>
        <div class="row"><span class="grow">Bills due before payday${r.overdueBills.length ? ` (including ${r.overdueBills.length} overdue)` : ""}</span><span class="amount">− ${money(r.billsMinor)}</span></div>
        <div class="row"><span class="grow">Planned savings not yet moved</span><span class="amount">− ${money(r.savingsMinor)}</span></div>
        <div class="row"><span class="grow">Minimum debt payments due</span><span class="amount">− ${money(r.debtMinor)}</span></div>
        <div class="row"><span class="grow">Buffer you keep aside</span><span class="amount">− ${money(r.bufferMinor)}</span></div>
        <div class="row"><span class="grow"><strong>Safe to spend</strong></span><span class="amount">${money(r.safeMinor)}</span></div>
      </details>
    </section>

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
      ${nextBills.length ? nextBills.map((b) => `
        <div class="row">
          <span class="grow"><strong>${esc(b.name)}</strong> · ${money(b.amountMinor)}<br>
          <span class="muted">Due ${friendlyDate(b.dueDate)}</span>
          ${b.dueDate < todayISO() ? '<span class="badge badge-overdue">Overdue</span>' : ""}</span>
          <button type="button" class="btn btn-small" data-action="pay-bill" data-id="${b.id}" aria-label="Mark ${esc(b.name)} as paid">Paid</button>
        </div>`).join("")
      : '<p class="empty">No unpaid bills. Nice and clear.</p>'}
    </section>

    <button type="button" class="btn btn-big" data-action="open-spent">+ Spent</button>
    <p style="text-align:center"><button type="button" class="link-btn" data-action="open-catchup">Missed a few days? Catch me up</button></p>`;
}

/* ---------- Plan ---------- */
function renderPlan() {
  const r = computeSafe(state);
  const month = todayISO().slice(0, 7);
  const actuals = categoryActuals(state, month);
  const maxActual = Math.max(1, ...state.categories.map((c) => actuals[c.id] || 0));
  const sortedBills = [...state.bills].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  $("#tab-plan").innerHTML = `
    <section class="card">
      <h2>Your plan until payday</h2>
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
          <input id="plan-balance" name="balance" type="number" inputmode="decimal" step="0.01" value="${toMajor(state.account.balanceMinor)}"></div>
          <div><label class="field" for="plan-buffer">Buffer</label>
          <input id="plan-buffer" name="buffer" type="number" inputmode="decimal" min="0" step="0.01" value="${toMajor(state.settings.bufferMinor)}"></div>
          <div><label class="field" for="plan-payday">Next payday</label>
          <input id="plan-payday" name="payday" type="date" value="${state.account.nextPayday}"></div>
          <div><label class="field" for="plan-pay">Pay amount</label>
          <input id="plan-pay" name="pay" type="number" inputmode="decimal" min="0" step="0.01" value="${toMajor(state.account.payAmountMinor)}"></div>
        </div>
        <p><button class="btn btn-block" type="submit">Update plan</button></p>
      </form>
    </section>

    <section class="card">
      <h2>Bills</h2>
      ${sortedBills.length ? sortedBills.map((b) => `
        <div class="row">
          <span class="grow"><strong>${esc(b.name)}</strong> · ${money(b.amountMinor)}<br>
          <span class="muted">${b.paid ? `Paid ${b.paidAt || ""}` : `Due ${friendlyDate(b.dueDate)}`}${b.repeat === "monthly" ? " · monthly" : ""}</span>
          ${!b.paid && b.dueDate < todayISO() ? '<span class="badge badge-overdue">Overdue</span>' : ""}
          ${b.paid ? '<span class="badge badge-done">Paid</span>' : ""}</span>
          ${b.paid ? "" : `<button type="button" class="btn btn-small" data-action="pay-bill" data-id="${b.id}" aria-label="Mark ${esc(b.name)} as paid">Paid</button>`}
          <button type="button" class="btn btn-small btn-ghost" data-action="delete-bill" data-id="${b.id}" aria-label="Delete ${esc(b.name)}">Delete</button>
        </div>`).join("") : '<p class="empty">No bills yet. Add one below.</p>'}
      <form id="bill-form">
        <h3>Add a bill</h3>
        <div class="two-col">
          <div><label class="field" for="bill-name">Name</label><input id="bill-name" name="name" required placeholder="e.g. Electricity"></div>
          <div><label class="field" for="bill-amount">Amount</label><input id="bill-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required></div>
          <div><label class="field" for="bill-date">Due date</label><input id="bill-date" name="date" type="date" value="${addDaysISO(todayISO(), 7)}" required></div>
          <div><label class="field" for="bill-repeat">Repeats</label>
            <select id="bill-repeat" name="repeat"><option value="monthly">Monthly</option><option value="none">Once</option></select></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Add bill</button></p>
      </form>
      <button type="button" class="btn btn-ghost btn-block" data-action="export-ics">Download bill reminders (.ics)</button>
    </section>

    <section class="card">
      <h2>Spending this month</h2>
      <p class="muted">Budget vs actual${state.settings.rollover ? ", with unspent limit rolled over from last month" : ""}.</p>
      ${state.categories.map((c) => {
        const actual = actuals[c.id] || 0;
        const limit = rolledLimit(state, c, month);
        const pct = limit > 0 ? Math.min(100, Math.round((actual / limit) * 100)) : 0;
        return `<div>
          <div class="row"><span class="grow"><strong>${esc(c.name)}</strong></span>
          <span>${money(actual)} of ${money(limit)}${actual > limit ? ' <span class="badge">Over limit</span>' : ""}</span></div>
          <div class="bar" role="img" aria-label="${esc(c.name)}: spent ${money(actual)} of ${money(limit)}"><i class="${actual > limit ? "over" : ""}" style="width:${pct}%"></i></div>
        </div>`;
      }).join("")}
      <h3>Simple chart</h3>
      <div class="chart">
        ${state.categories.map((c) => `
          <div class="chart-row"><span>${esc(c.name)}</span>
            <div class="bar" role="img" aria-label="${esc(c.name)} spent ${money(actuals[c.id] || 0)}"><i style="width:${Math.round(((actuals[c.id] || 0) / maxActual) * 100)}%"></i></div>
            <span>${money(actuals[c.id] || 0)}</span></div>`).join("")}
      </div>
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
      ${state.monthSnapshots.length ? `<p class="hint">Saved months: ${state.monthSnapshots.map((m) => esc(m.month)).join(", ")}</p>` : ""}
    </section>`;
}

/* ---------- Goals ---------- */
function renderGoals() {
  const ordered = debtOrder(state.debts, debtStrategy);
  $("#tab-goals").innerHTML = `
    <section class="card">
      <h2>Savings funds</h2>
      ${state.goals.length ? state.goals.map((g) => {
        const pct = g.targetMinor > 0 ? Math.min(100, Math.round((g.savedMinor / g.targetMinor) * 100)) : 0;
        const plannedLeft = Math.max(0, g.plannedMinor - g.plannedMovedMinor);
        return `<div>
          <div class="row"><span class="grow"><strong>${esc(g.name)}</strong><br>
            <span class="muted">${money(g.savedMinor)} saved of ${money(g.targetMinor)}${plannedLeft ? ` · ${money(plannedLeft)} planned this period` : ""}</span></span>
            ${plannedLeft ? `<button type="button" class="btn btn-small" data-action="move-goal" data-id="${g.id}">Move ${money(plannedLeft)}</button>` : '<span class="badge badge-done">Planned amount moved</span>'}
          </div>
          <div class="bar" role="img" aria-label="${esc(g.name)} progress ${pct} percent"><i style="width:${pct}%"></i></div>
        </div>`;
      }).join("") : '<p class="empty">No savings fund yet. A small one is a great start.</p>'}
      <form id="goal-form">
        <h3>Add a savings fund</h3>
        <div class="two-col">
          <div><label class="field" for="goal-name">Name</label><input id="goal-name" name="name" required placeholder="e.g. Calm cushion"></div>
          <div><label class="field" for="goal-target">Target</label><input id="goal-target" name="target" type="number" inputmode="decimal" min="0" step="0.01"></div>
          <div><label class="field" for="goal-planned">Plan to move before payday</label><input id="goal-planned" name="planned" type="number" inputmode="decimal" min="0" step="0.01"></div>
          <div><label class="field" for="goal-saved">Already saved</label><input id="goal-saved" name="saved" type="number" inputmode="decimal" min="0" step="0.01"></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Add fund</button></p>
      </form>
    </section>

    <section class="card">
      <h2>Debt payoff</h2>
      <p class="muted">Choose an order. Minimums are always counted in your safe number.</p>
      <div class="chips" role="group" aria-label="Debt payoff order">
        <button type="button" class="chip" data-action="debt-strategy" data-value="interest" aria-pressed="${debtStrategy === "interest"}">Highest interest first</button>
        <button type="button" class="chip" data-action="debt-strategy" data-value="smallest" aria-pressed="${debtStrategy === "smallest"}">Smallest balance first</button>
      </div>
      ${ordered.length ? ordered.map((d, i) => `
        <div class="row">
          <span class="grow"><strong>${i + 1}. ${esc(d.name)}</strong> · ${money(d.balanceMinor)} left<br>
          <span class="muted">Minimum ${money(d.minimumMinor)} · due ${friendlyDate(d.dueDate)}${d.apr ? ` · ${d.apr}% interest` : ""}</span>
          ${d.minimumPaid ? '<span class="badge badge-done">Minimum paid</span>' : ""}</span>
          ${d.minimumPaid ? "" : `<button type="button" class="btn btn-small" data-action="pay-debt-min" data-id="${d.id}">Pay minimum</button>`}
        </div>`).join("") : '<p class="empty">No debt listed. Lovely.</p>'}
      <form id="debt-form">
        <h3>Add a debt</h3>
        <div class="two-col">
          <div><label class="field" for="debt-name">Name</label><input id="debt-name" name="name" required placeholder="e.g. Card"></div>
          <div><label class="field" for="debt-balance">Balance</label><input id="debt-balance" name="balance" type="number" inputmode="decimal" min="0" step="0.01" required></div>
          <div><label class="field" for="debt-min">Minimum payment</label><input id="debt-min" name="minimum" type="number" inputmode="decimal" min="0" step="0.01"></div>
          <div><label class="field" for="debt-apr">Interest % (optional)</label><input id="debt-apr" name="apr" type="number" inputmode="decimal" min="0" step="0.1"></div>
          <div><label class="field" for="debt-date">Minimum due date</label><input id="debt-date" name="date" type="date" value="${addDaysISO(todayISO(), 7)}"></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Add debt</button></p>
      </form>
    </section>

    <section class="card">
      <h2>Pause list</h2>
      <p class="muted">Want something non-essential? Park it for 24 hours. Then decide with a clear head.</p>
      ${state.pauseList.length ? state.pauseList.map((p) => {
        const due = new Date(p.reviewAt) <= new Date();
        return `<div class="row"><span class="grow"><strong>${esc(p.name)}</strong> · ${money(p.amountMinor)}<br>
          <span class="muted">${due ? "Time to decide: still want it?" : `Check back ${new Date(p.reviewAt).toLocaleString()}`}</span></span>
          ${due ? `<button type="button" class="btn btn-small" data-action="pause-buy" data-id="${p.id}">Buy it</button>
                   <button type="button" class="btn btn-small btn-ghost" data-action="pause-drop" data-id="${p.id}">Let it go</button>` : ""}
        </div>`;
      }).join("") : '<p class="empty">Nothing paused right now.</p>'}
      <form id="pause-form">
        <div class="two-col">
          <div><label class="field" for="pause-name">Item</label><input id="pause-name" name="name" required placeholder="e.g. New shoes"></div>
          <div><label class="field" for="pause-amount">Price</label><input id="pause-amount" name="amount" type="number" inputmode="decimal" min="0" step="0.01"></div>
        </div>
        <p><button class="btn btn-soft btn-block" type="submit">Pause for 24 hours</button></p>
      </form>
    </section>`;
}

/* ---------- More ---------- */
function renderMore() {
  const year = new Date().getFullYear();
  const months = yearlyReview(state, year);
  const maxMonth = Math.max(1, ...months.map((m) => m.spentMinor + m.billsMinor));
  const monthNames = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const catName = (id) => state.categories.find((c) => c.id === id)?.name || "Other";
  const etsy = (state.settings.etsyLink || "").trim();

  $("#tab-more").innerHTML = `
    <section class="card">
      <h2>History</h2>
      ${state.transactions.length ? state.transactions.slice(0, 30).map((tx) => `
        <div class="row"><span class="grow"><strong>${esc(tx.note || catName(tx.categoryId))}</strong><br>
          <span class="muted">${tx.date} · ${tx.type === "untracked" ? "Untracked difference" : tx.type === "bill" ? "Bill paid" : esc(catName(tx.categoryId))}</span></span>
          <span class="amount">${tx.type === "untracked" && tx.signedMinor > 0 ? "+" : "−"} ${money(tx.amountMinor)}</span></div>`).join("")
      : '<p class="empty">Nothing here yet. Your first entry will appear here.</p>'}
    </section>

    <section class="card">
      <h2>Yearly view · ${year}</h2>
      <div class="chart">
        ${months.map((m, i) => `
          <div class="chart-row"><span>${monthNames[i]}</span>
            <div class="bar" role="img" aria-label="${monthNames[i]} spending plus bills ${money(m.spentMinor + m.billsMinor)}"><i style="width:${Math.round(((m.spentMinor + m.billsMinor) / maxMonth) * 100)}%"></i></div>
            <span>${money(m.spentMinor + m.billsMinor)}</span></div>`).join("")}
      </div>
      <details><summary>Yearly numbers</summary>
        <table><thead><tr><th>Month</th><th>Spent</th><th>Bills</th><th>Untracked</th></tr></thead>
        <tbody>${months.map((m, i) => `<tr><td>${monthNames[i]}</td><td>${money(m.spentMinor)}</td><td>${money(m.billsMinor)}</td><td>${money(m.untrackedMinor)}</td></tr>`).join("")}</tbody></table>
      </details>
    </section>

    <section class="card">
      <h2>Backup</h2>
      <p class="muted">Your data lives only on this device. A backup file keeps it safe if you change phones.
      ${state.settings.lastBackupAt ? `Last backup: ${new Date(state.settings.lastBackupAt).toLocaleDateString()}.` : "No backup yet."}</p>
      <div class="stack">
        <button type="button" class="btn btn-block" data-action="export-backup">Export backup (JSON)</button>
        <label class="field" for="import-file">Import a backup</label>
        <input id="import-file" type="file" accept="application/json,.json">
        <button type="button" class="btn btn-ghost btn-block" data-action="export-ics">Download bill reminders (.ics)</button>
      </div>
    </section>

    <section class="card">
      <h2>Settings</h2>
      <form id="settings-form">
        <div class="two-col">
          <div><label class="field" for="set-currency">Currency</label>
            <select id="set-currency" name="currency">
              ${["USD","PKR","GBP","EUR","INR","AED","CAD","AUD"].map((c) =>
                `<option value="${c}" ${state.settings.currency === c ? "selected" : ""}>${c}</option>`).join("")}
            </select></div>
          <div><label class="field" for="set-theme">Theme</label>
            <select id="set-theme" name="theme">
              ${[["system","Match device"],["light","Light"],["dark","Dark"]].map(([v, label]) =>
                `<option value="${v}" ${state.settings.theme === v ? "selected" : ""}>${label}</option>`).join("")}
            </select></div>
        </div>
        <label class="check-row"><input type="checkbox" name="irregular" ${state.settings.irregularIncome ? "checked" : ""}>
          Irregular income mode — plan only with money already received</label>
        <label class="check-row"><input type="checkbox" name="celebrations" ${state.settings.celebrations ? "checked" : ""}>
          Small celebration when a bill is paid or a goal moves</label>
        <label class="check-row"><input type="checkbox" name="rollover" ${state.settings.rollover ? "checked" : ""}>
          Monthly rollover — unspent category limit carries to next month</label>
        <label class="field" for="set-etsy">Etsy shop link (demo mode)</label>
        <input id="set-etsy" name="etsyLink" type="url" placeholder="Paste your Etsy link here" value="${esc(etsy)}">
        <p class="hint">Shown in demo mode only. Leave blank until you add your real link.</p>
        <p><button class="btn btn-block" type="submit">Save settings</button></p>
      </form>
      ${installPrompt ? '<button type="button" class="btn btn-soft btn-block" data-action="install">Install PayClear on this device</button>' : ""}
    </section>

    <section class="card">
      <h2>Demo</h2>
      <p class="muted">Sample numbers to explore safely. Clearly labelled, easy to reset.</p>
      <div class="stack">
        <button type="button" class="btn btn-soft btn-block" data-action="load-demo">${state.settings.demo ? "Reset demo data" : "Load demo data"}</button>
        ${etsy
          ? `<a class="btn btn-ghost btn-block" style="text-align:center;text-decoration:none" href="${esc(etsy)}" target="_blank" rel="noopener">Visit our Etsy shop</a>`
          : '<p class="hint">Etsy link placeholder: add your real shop link in Settings above and it will appear here.</p>'}
      </div>
    </section>

    <section class="card">
      <h2>About PayClear</h2>
      <p>PayClear shows one clear number: what is safe to spend until payday. No account, no bank connection, no analytics. It works offline after the first load.</p>
      <p class="muted">PayClear is a planning tool, not financial or medical advice. For big money decisions, a qualified adviser can help.</p>
      <button type="button" class="btn btn-ghost btn-block" data-action="reset-all">Erase everything and start again</button>
    </section>`;
}

/* ---------- render shell ---------- */
function render() {
  document.documentElement.dataset.theme = state.settings.theme;
  $("#demo-banner").hidden = !state.settings.demo;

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

  renderToday(); renderPlan(); renderGoals(); renderMore();
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.dataset.tab === currentTab;
    btn.classList.toggle("is-active", active);
    if (active) btn.setAttribute("aria-current", "page"); else btn.removeAttribute("aria-current");
  });
  ["today", "plan", "goals", "more"].forEach((t) => { $(`#tab-${t}`).hidden = t !== currentTab; });
  bindForms();
}

/* ---------- actions ---------- */
document.addEventListener("click", async (e) => {
  const tabBtn = e.target.closest(".tab-btn");
  if (tabBtn) { currentTab = tabBtn.dataset.tab; render(); $("#main").focus({ preventScroll: true }); window.scrollTo({ top: 0 }); return; }

  const el = e.target.closest("[data-action]");
  if (!el) return;
  const { action, id, value } = el.dataset;

  if (action === "open-spent") openSpent();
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
      const amount = Math.max(0, g.plannedMinor - g.plannedMovedMinor);
      g.plannedMovedMinor += amount;
      g.savedMinor += amount;
      s.account.balanceMinor -= amount;
      s.transactions.unshift({ id: uid(), type: "savings", amountMinor: amount, categoryId: "other", date: todayISO(), note: `Saved: ${g.name}` });
    }, "Goal moved. Well done.");
  }
  else if (action === "pay-debt-min") {
    const debt = state.debts.find((d) => d.id === id);
    await mutate(`Minimum paid: ${debt?.name || "debt"}.`, (s) => {
      const d = s.debts.find((x) => x.id === id);
      const amount = Math.min(d.minimumMinor, d.balanceMinor);
      d.balanceMinor -= amount;
      d.minimumPaid = true;
      s.account.balanceMinor -= amount;
      s.transactions.unshift({ id: uid(), type: "debt", amountMinor: amount, categoryId: "other", date: todayISO(), note: `Debt minimum: ${d.name}` });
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
  else if (action === "export-backup") {
    download(`payclear-backup-${todayISO()}.json`, serializeBackup(state));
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
    const etsyLink = state.settings.etsyLink;
    await mutate("Demo loaded. Sample numbers only.", () => { state = demoState(); state.settings.etsyLink = etsyLink; });
    currentTab = "today"; render();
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
    if (window.confirm("Erase all PayClear data on this device? Export a backup first if you want to keep it.")) {
      undoStack = [];
      state = defaultState();
      await save(); currentTab = "today"; render(); openOnboarding();
    }
  }
});

$("#demo-reset").addEventListener("click", async () => {
  const etsyLink = state.settings.etsyLink;
  await mutate("Demo reset to the sample numbers.", () => { state = demoState(); state.settings.etsyLink = etsyLink; });
});
$("#demo-exit").addEventListener("click", async () => {
  const etsyLink = state.settings.etsyLink;
  state = defaultState();
  state.settings.etsyLink = etsyLink;
  undoStack = [];
  await save(); currentTab = "today"; render(); openOnboarding();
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
    })); });

  on("debt-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Debt added. Minimums now count in your number.", (s) => s.debts.push({
      id: uid(), name: f.get("name"), balanceMinor: toMinor(f.get("balance")),
      minimumMinor: toMinor(f.get("minimum") || 0), apr: Number(f.get("apr") || 0),
      dueDate: f.get("date") || addDaysISO(todayISO(), 7), minimumPaid: false,
    })); });

  on("pause-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Paused for 24 hours. We will ask tomorrow.", (s) => s.pauseList.push({
      id: uid(), name: f.get("name"), amountMinor: toMinor(f.get("amount") || 0),
      parkedAt: new Date().toISOString(), reviewAt: new Date(Date.now() + 86400000).toISOString(),
    })); });

  on("settings-form", async (e) => { e.preventDefault(); const f = fd(e);
    await mutate("Settings saved.", (s) => {
      s.settings.currency = f.get("currency");
      s.settings.theme = f.get("theme");
      s.settings.irregularIncome = f.get("irregular") === "on";
      s.settings.celebrations = f.get("celebrations") === "on";
      s.settings.rollover = f.get("rollover") === "on";
      s.settings.etsyLink = String(f.get("etsyLink") || "").trim();
    }); });

  const importInput = document.getElementById("import-file");
  if (importInput) importInput.addEventListener("change", async () => {
    const file = importInput.files[0];
    if (!file) return;
    try {
      const restored = parseBackup(await file.text());
      await mutate("Backup restored. Welcome back.", () => { state = restored; });
      currentTab = "today"; render();
    } catch (err) {
      showToast(err.message || "That file could not be read.", false);
    }
  });
}

/* ---------- start ---------- */
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; render(); });

(async function init() {
  const saved = await storeGet("state");
  if (saved) {
    try { state = parseBackup(JSON.stringify({ state: saved })); } catch { state = defaultState(); }
  }
  if (state.account.lastSeenAt) {
    missedDays = Math.max(0, Math.round((new Date(todayISO()) - new Date(state.account.lastSeenAt)) / 86400000));
  }
  state.account.lastSeenAt = todayISO();
  await save();
  render();
  if (!state.onboarded) openOnboarding();
  if ("serviceWorker" in navigator) {
    try { await navigator.serviceWorker.register("sw.js"); } catch { /* offline still works after a normal load in most browsers */ }
  }
})();
