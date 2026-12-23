// PayClear core logic. Pure functions, shared by the app and the tests.
// All money is integer minor units (e.g. 3750 = 37.50).

export const ETSY_LINK = ""; // Set the real Etsy shop link here, or in Settings. No placeholder URL is invented.

export function toMinor(major) {
  const n = Number(major);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

export function toMajor(minor) {
  return (Number(minor) || 0) / 100;
}

export function formatMoney(minor, currency = "USD") {
  const value = toMajor(minor);
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

export function todayISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDaysISO(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return todayISO(d);
}

export function daysBetween(fromISO, toISO) {
  const a = new Date(`${fromISO}T12:00:00`);
  const b = new Date(`${toISO}T12:00:00`);
  return Math.round((b - a) / 86400000);
}

export function uid() {
  return Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
}

export function defaultState() {
  return {
    version: 1,
    onboarded: false,
    settings: {
      currency: "USD",
      bufferMinor: 5000,
      theme: "system",
      irregularIncome: false,
      celebrations: true,
      lastBackupAt: null,
      demo: false,
      etsyLink: ETSY_LINK,
      rollover: true,
    },
    account: {
      balanceMinor: 0,
      nextPayday: addDaysISO(todayISO(), 14),
      payAmountMinor: 0,
      lastSeenAt: null,
    },
    bills: [],
    transactions: [],
    categories: [
      { id: "food", name: "Food", limitMinor: 30000 },
      { id: "travel", name: "Travel", limitMinor: 10000 },
      { id: "home", name: "Home", limitMinor: 15000 },
      { id: "fun", name: "Fun", limitMinor: 10000 },
      { id: "other", name: "Other", limitMinor: 10000 },
    ],
    goals: [],
    debts: [],
    pauseList: [],
    monthSnapshots: [],
  };
}

export function demoState(today = todayISO()) {
  const s = defaultState();
  s.onboarded = true;
  s.settings.demo = true;
  s.settings.bufferMinor = 5000;
  s.account = {
    balanceMinor: 100000,
    nextPayday: addDaysISO(today, 10),
    payAmountMinor: 180000,
    lastSeenAt: today,
  };
  s.bills = [
    { id: "demo-rent", name: "Rent share", amountMinor: 40000, dueDate: addDaysISO(today, 4), paid: false, paidAt: null, repeat: "monthly" },
    { id: "demo-phone", name: "Phone", amountMinor: 2500, dueDate: addDaysISO(today, 12), paid: false, paidAt: null, repeat: "monthly" },
    { id: "demo-internet", name: "Internet", amountMinor: 3000, dueDate: addDaysISO(today, 16), paid: false, paidAt: null, repeat: "monthly" },
  ];
  s.goals = [
    { id: "demo-goal", name: "Calm cushion", targetMinor: 50000, savedMinor: 12000, plannedMinor: 10000, plannedMovedMinor: 0 },
  ];
  s.debts = [
    { id: "demo-debt", name: "Card", balanceMinor: 60000, minimumMinor: 5000, dueDate: addDaysISO(today, 6), minimumPaid: false, apr: 19.9 },
  ];
  s.transactions = [
    { id: "demo-t1", type: "spent", amountMinor: 1850, categoryId: "food", date: addDaysISO(today, -1), note: "Groceries" },
    { id: "demo-t2", type: "spent", amountMinor: 900, categoryId: "travel", date: addDaysISO(today, -2), note: "Bus pass top-up" },
  ];
  s.pauseList = [
    { id: "demo-pause", name: "New headphones", amountMinor: 4500, parkedAt: new Date().toISOString(), reviewAt: new Date(Date.now() + 86400000).toISOString() },
  ];
  return s;
}

// Bills that count against safe-to-spend: unpaid, due before next payday.
// Overdue unpaid bills are included because their due date is in the past.
export function billsDueBeforePayday(state) {
  const payday = state.account.nextPayday;
  return state.bills
    .filter((b) => !b.paid && b.dueDate < payday)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

export function computeSafe(state, today = todayISO()) {
  const balanceMinor = state.account.balanceMinor || 0;
  const dueBills = billsDueBeforePayday(state);
  const billsMinor = dueBills.reduce((sum, b) => sum + b.amountMinor, 0);
  const overdueBills = dueBills.filter((b) => b.dueDate < today);

  const savingsMinor = state.goals.reduce(
    (sum, g) => sum + Math.max(0, (g.plannedMinor || 0) - (g.plannedMovedMinor || 0)),
    0
  );

  const dueDebts = state.debts.filter(
    (d) => !d.minimumPaid && d.balanceMinor > 0 && d.dueDate < state.account.nextPayday
  );
  const debtMinor = dueDebts.reduce((sum, d) => sum + Math.min(d.minimumMinor || 0, d.balanceMinor), 0);

  const bufferMinor = state.settings.bufferMinor || 0;
  const safeMinor = balanceMinor - billsMinor - savingsMinor - debtMinor - bufferMinor;
  const days = Math.max(1, daysBetween(today, state.account.nextPayday));
  const perDayMinor = Math.round(safeMinor / days);

  return {
    balanceMinor,
    billsMinor,
    dueBills,
    overdueBills,
    savingsMinor,
    debtMinor,
    dueDebts,
    bufferMinor,
    safeMinor,
    perDayMinor,
    days,
    isNegative: safeMinor < 0,
    shortfallMinor: safeMinor < 0 ? -safeMinor : 0,
  };
}

export function applyExpense(state, { amountMinor, categoryId = "other", date = todayISO(), note = "" }) {
  state.account.balanceMinor -= amountMinor;
  const tx = { id: uid(), type: "spent", amountMinor, categoryId, date, note };
  state.transactions.unshift(tx);
  return tx;
}

export function payBill(state, billId, today = todayISO()) {
  const bill = state.bills.find((b) => b.id === billId);
  if (!bill || bill.paid) return null;
  bill.paid = true;
  bill.paidAt = today;
  state.account.balanceMinor -= bill.amountMinor;
  state.transactions.unshift({
    id: uid(), type: "bill", amountMinor: bill.amountMinor, categoryId: "home", date: today, note: bill.name,
  });
  // Monthly bills roll forward to next month as a fresh unpaid copy.
  if (bill.repeat === "monthly") {
    const d = new Date(`${bill.dueDate}T12:00:00`);
    d.setMonth(d.getMonth() + 1);
    state.bills.push({ ...bill, id: uid(), dueDate: todayISO(d), paid: false, paidAt: null });
  }
  return bill;
}

export function catchMeUp(state, realBalanceMinor, today = todayISO()) {
  const differenceMinor = realBalanceMinor - state.account.balanceMinor;
  state.account.balanceMinor = realBalanceMinor;
  if (differenceMinor !== 0) {
    state.transactions.unshift({
      id: uid(),
      type: "untracked",
      amountMinor: Math.abs(differenceMinor),
      signedMinor: differenceMinor,
      categoryId: "other",
      date: today,
      note: "Untracked difference",
    });
  }
  return differenceMinor;
}

export function categoryActuals(state, monthPrefix) {
  const actuals = {};
  for (const tx of state.transactions) {
    if (tx.type === "spent" && tx.date.startsWith(monthPrefix)) {
      actuals[tx.categoryId] = (actuals[tx.categoryId] || 0) + tx.amountMinor;
    }
  }
  return actuals;
}

export function previousMonthPrefix(monthPrefix) {
  const [y, m] = monthPrefix.split("-").map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// Monthly rollover: unspent category limit from last month carries into this month.
export function rolledLimit(state, category, monthPrefix) {
  if (!state.settings.rollover) return category.limitMinor;
  const prev = categoryActuals(state, previousMonthPrefix(monthPrefix));
  const unspent = Math.max(0, category.limitMinor - (prev[category.id] || 0));
  const hasPrevData = state.transactions.some(
    (tx) => tx.type === "spent" && tx.date.startsWith(previousMonthPrefix(monthPrefix))
  );
  return category.limitMinor + (hasPrevData ? unspent : 0);
}

export function debtOrder(debts, strategy = "interest") {
  const active = debts.filter((d) => d.balanceMinor > 0);
  if (strategy === "smallest") return [...active].sort((a, b) => a.balanceMinor - b.balanceMinor);
  return [...active].sort((a, b) => (b.apr || 0) - (a.apr || 0));
}

export function yearlyReview(state, year) {
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: `${year}-${String(i + 1).padStart(2, "0")}`,
    spentMinor: 0,
    billsMinor: 0,
    untrackedMinor: 0,
  }));
  for (const tx of state.transactions) {
    const idx = Number(tx.date.slice(5, 7)) - 1;
    if (!tx.date.startsWith(String(year)) || idx < 0 || idx > 11) continue;
    if (tx.type === "spent") months[idx].spentMinor += tx.amountMinor;
    if (tx.type === "bill") months[idx].billsMinor += tx.amountMinor;
    if (tx.type === "untracked") months[idx].untrackedMinor += tx.signedMinor || 0;
  }
  return months;
}

export function serializeBackup(state) {
  return JSON.stringify({ app: "PayClear", exportedAt: new Date().toISOString(), state }, null, 2);
}

export function parseBackup(text) {
  const data = JSON.parse(text);
  const state = data && data.state ? data.state : data;
  if (!state || typeof state !== "object" || !state.account || !state.settings) {
    throw new Error("This file does not look like a PayClear backup.");
  }
  const base = defaultState();
  return {
    ...base,
    ...state,
    settings: { ...base.settings, ...state.settings },
    account: { ...base.account, ...state.account },
    bills: Array.isArray(state.bills) ? state.bills : [],
    transactions: Array.isArray(state.transactions) ? state.transactions : [],
    categories: Array.isArray(state.categories) && state.categories.length ? state.categories : base.categories,
    goals: Array.isArray(state.goals) ? state.goals : [],
    debts: Array.isArray(state.debts) ? state.debts : [],
    pauseList: Array.isArray(state.pauseList) ? state.pauseList : [],
    monthSnapshots: Array.isArray(state.monthSnapshots) ? state.monthSnapshots : [],
  };
}

export function billsToICS(state, currency = "USD") {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PayClear//Bills//EN"];
  for (const bill of state.bills.filter((b) => !b.paid)) {
    const day = bill.dueDate.replace(/-/g, "");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${bill.id}@payclear`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day}`,
      `SUMMARY:Bill due: ${bill.name} (${formatMoney(bill.amountMinor, currency)})`,
      "DESCRIPTION:Reminder from PayClear. Your data stays on your device.",
      "BEGIN:VALARM",
      "TRIGGER:-P1D",
      "ACTION:DISPLAY",
      `DESCRIPTION:Tomorrow: ${bill.name}`,
      "END:VALARM",
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}
