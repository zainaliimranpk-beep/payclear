// ADHD planner 2027 core logic. Pure functions, shared by the app and the tests.
// All money is integer minor units (e.g. 3750 = 37.50).

export const ETSY_LINK = ""; // Seller: set the real Etsy shop link here. No placeholder URL is invented, and buyers never see an admin field for it.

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

// Friendly, plain-language date for the UI (never raw ISO in visible text).
// A past date is NOT automatically overdue: transactions, paid bills and
// empty calendar days in the past are just past. Only callers showing an
// actual unpaid scheduled item pass { overdue: true }.
export function friendlyDateLabel(iso, today = todayISO(), opts = {}) {
  if (!iso) return "";
  const nice = new Date(`${iso}T12:00:00`).toLocaleDateString(undefined,
    { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  if (iso === today) return `today (${nice})`;
  if (iso === addDaysISO(today, 1)) return `tomorrow (${nice})`;
  if (iso === addDaysISO(today, -1)) return `yesterday (${nice})`;
  if (iso < today && opts.overdue) return `overdue · was due ${nice}`;
  return nice;
}

export function uid() {
  return Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
}

export const CATEGORY_ICONS = ["●", "◆", "▲", "■", "★", "♥", "✿", "☀"];
export const CATEGORY_COLORS = ["#2f6b4f", "#c97b4a", "#7a6fc0", "#4a86c9", "#c04a7a", "#8a9a3b", "#3b9a8a", "#9a6a3b"];
export const ACCENTS = {
  green: { label: "Calm green", value: "#2f6b4f" },
  plum: { label: "Soft plum", value: "#7a4a6b" },
  ocean: { label: "Quiet ocean", value: "#33658a" },
  clay: { label: "Warm clay", value: "#a85b38" },
};
export const BUFFER_PRESETS = [0, 2500, 5000, 10000, 20000];
export const PAY_FREQUENCIES = ["weekly", "biweekly", "monthly", "irregular"];

export function defaultState() {
  return {
    version: 5,
    onboarded: false,
    settings: {
      currency: "USD",
      bufferMinor: 0,
      theme: "system",
      accent: "green",
      payFrequency: "biweekly",
      irregularIncome: false,
      celebrations: true,
      lastBackupAt: null,
      demo: false,
      etsyLink: ETSY_LINK,
      rollover: true,
      colorTheme: "garden",
      customAccent: "",
      envelopeMode: "actual",
      name: "",
      onboardingSeen: false,
    },
    account: {
      balanceMinor: 0,
      nextPayday: addDaysISO(todayISO(), 14),
      payAmountMinor: 0,
      startingBalanceMinor: 0,
      lastSeenAt: null,
    },
    bills: [],
    transactions: [],
    categories: [
      { id: "food", name: "Food", limitMinor: 0, icon: "✿", color: "#2f6b4f" },
      { id: "travel", name: "Travel", limitMinor: 0, icon: "☀", color: "#4a86c9" },
      { id: "home", name: "Home", limitMinor: 0, icon: "■", color: "#c97b4a" },
      { id: "fun", name: "Fun", limitMinor: 0, icon: "★", color: "#c04a7a" },
      { id: "other", name: "Other", limitMinor: 0, icon: "●", color: "#7a6fc0" },
    ],
    goals: [],
    debts: [],
    pauseList: [],
    monthSnapshots: [],
    incomeSources: [],
    lifeGoals: [],
    monthNotes: {},
    calendarEvents: [],
    yearArchives: [],
  };
}

// The exact state for a newly-created personal account: every money
// value is zero and every list is empty. Demo sample data is built
// separately by demoState() and never used here.
export function freshAccountState(name = "") {
  const s = defaultState();
  s.settings.name = String(name || "").trim();
  s.account.nextPayday = todayISO(); // no invented future payday
  return s;
}

// A brand-new, unset-up budget: no balance entered yet and nothing
// recorded. The UI shows a gentle setup prompt for this instead of a
// shortfall alarm before they have entered anything.
export function isFreshState(state) {
  return Boolean(state) && !state.settings?.demo &&
    !(state.account?.balanceMinor) &&
    !(state.bills?.length) &&
    !(state.transactions?.length);
}

// The onboarding dialog ("Let us find your number") auto-shows once for a
// fresh space. Seen (shown and closed any way), skipped and completed all
// count: `onboarded` covers skip/complete, `settings.onboardingSeen` plus
// the per-space localStorage flag cover simply closing it. Demo never
// auto-shows it. Manual reopening ("Add my balance") is not gated by this.
export function shouldShowOnboarding(state, seenFlag = false) {
  return Boolean(state) && !state.settings?.demo && !state.onboarded &&
    !state.settings?.onboardingSeen && !seenFlag;
}

export const DEMO_CATEGORIES = [
  ["food","Food & groceries",32000,"✿","#2f6b4f"],["home","Home & bills",22000,"■","#c97b4a"],
  ["travel","Travel & fuel",10000,"☀","#4a86c9"],["fun","Fun & days out",8000,"★","#c04a7a"],
  ["health","Health",6000,"♥","#3b9a8a"],["kids","Kids & family",12000,"☀","#e08a3c"],
  ["pets","Pets",4000,"●","#8a9a3b"],["clothes","Clothes",6000,"◆","#7a6fc0"],
  ["eating","Eating out",7000,"✿","#d1603d"],["phone","Phone & internet",6000,"▲","#33658a"],
  ["gifts","Gifts & giving",5000,"♥","#b04a8a"],["learning","Learning",4000,"★","#5b7a3b"],
  ["work","Work costs",4000,"■","#6b6f8a"],["car","Car & repairs",8000,"▲","#4a6b8a"],
  ["beauty","Care & beauty",4000,"✿","#c07a9a"],["subs","Subscriptions",3000,"●","#7a4a6b"],
  ["garden","Home & garden",4000,"✿","#4a8a5b"],["treats","Little treats",3000,"★","#e0a83c"],
  ["other","Other",6000,"●","#7a6fc0"],
];

export function demoState(today = todayISO()) {
  const s = defaultState();
  s.onboarded = true;
  s.settings.onboardingSeen = true;
  s.settings.demo = true;
  s.settings.name = "Alex";
  s.settings.payFrequency = "monthly";
  s.settings.bufferMinor = 5000;
  s.account = {
    balanceMinor: 100000,
    nextPayday: addDaysISO(today, 10),
    payAmountMinor: 180000,
    startingBalanceMinor: 85000,
    lastSeenAt: today,
  };
  s.categories = DEMO_CATEGORIES.map(([id, name, limitMinor, icon, color]) => ({ id, name, limitMinor, icon, color }));
  s.bills = [
    { id: "demo-rent", name: "Rent share", amountMinor: 40000, dueDate: addDaysISO(today, 4), paid: false, paidAt: null, repeat: "monthly" },
    { id: "demo-phone", name: "Phone", amountMinor: 2500, dueDate: addDaysISO(today, 12), paid: false, paidAt: null, repeat: "monthly" },
    { id: "demo-internet", name: "Internet", amountMinor: 3000, dueDate: addDaysISO(today, 16), paid: false, paidAt: null, repeat: "monthly" },
    { id: "demo-water", name: "Water", amountMinor: 1800, dueDate: addDaysISO(today, -6), paid: true, paidAt: addDaysISO(today, -6), repeat: "monthly" },
  ];
  s.goals = [
    { id: "demo-goal", name: "Calm cushion", targetMinor: 50000, savedMinor: 12000, plannedMinor: 10000, plannedMovedMinor: 0, icon: "♥", color: "#2f6b4f", targetDate: addDaysISO(today, 120) },
    { id: "demo-goal-2", name: "Weekend away", targetMinor: 30000, savedMinor: 21000, plannedMinor: 0, plannedMovedMinor: 0, icon: "☀", color: "#c97b4a", targetDate: addDaysISO(today, 60) },
    { id: "demo-goal-3", name: "New bike fund", targetMinor: 45000, savedMinor: 6000, plannedMinor: 0, plannedMovedMinor: 0, icon: "★", color: "#4a86c9", targetDate: addDaysISO(today, 210) },
  ];
  s.debts = [
    { id: "demo-debt", name: "Card", balanceMinor: 60000, minimumMinor: 5000, dueDate: addDaysISO(today, 6), minimumPaid: false, apr: 19.9, icon: "◆", color: "#9c3d2e" },
    { id: "demo-debt-2", name: "Store account", balanceMinor: 18000, minimumMinor: 2500, dueDate: addDaysISO(today, 15), minimumPaid: false, apr: 9.5, icon: "■", color: "#7a6fc0" },
  ];
  s.incomeSources = [
    { id: "demo-pay", name: "Main pay", expectedMinor: 180000, repeat: "monthly" },
    { id: "demo-side", name: "Side work", expectedMinor: 15000, repeat: "monthly" },
  ];
  const monthStart = `${today.slice(0, 7)}-01`;
  const prevMonth = previousMonthPrefix(today.slice(0, 7));
  const inMonth = (offset) => {
    const d = addDaysISO(today, offset);
    return d.slice(0, 7) === today.slice(0, 7) ? d : monthStart;
  };
  s.transactions = [
    { id: "demo-t1", type: "spent", amountMinor: 1850, categoryId: "food", date: inMonth(-1), note: "Groceries" },
    { id: "demo-t2", type: "spent", amountMinor: 900, categoryId: "travel", date: inMonth(-2), note: "Bus pass top-up" },
    { id: "demo-t3", type: "spent", amountMinor: 1400, categoryId: "fun", date: inMonth(-3), note: "Cinema with a friend" },
    { id: "demo-t4", type: "spent", amountMinor: 2200, categoryId: "food", date: inMonth(-5), note: "Market shop" },
    { id: "demo-t5", type: "income", amountMinor: 180000, categoryId: "other", date: inMonth(-4), note: "Main pay", sourceId: "demo-pay" },
    { id: "demo-t6", type: "income", amountMinor: 15000, categoryId: "other", date: inMonth(-2), note: "Side work", sourceId: "demo-side" },
    { id: "demo-t7", type: "spent", amountMinor: 3200, categoryId: "eating", date: inMonth(-1), note: "Lunch with family" },
    { id: "demo-t8", type: "spent", amountMinor: 2600, categoryId: "kids", date: inMonth(-4), note: "School bits" },
    { id: "demo-t9", type: "spent", amountMinor: 1500, categoryId: "health", date: inMonth(-3), note: "Pharmacy" },
    { id: "demo-t10", type: "spent", amountMinor: 1100, categoryId: "subs", date: inMonth(-2), note: "Music app" },
    { id: "demo-t11", type: "spent", amountMinor: 800, categoryId: "treats", date: today, note: "Coffee and cake" },
    { id: "demo-t12", type: "savings", amountMinor: 6000, categoryId: "other", date: inMonth(-4), note: "Saved: Calm cushion", goalId: "demo-goal" },
    { id: "demo-t13", type: "savings", amountMinor: 9000, categoryId: "other", date: inMonth(-3), note: "Saved: Weekend away", goalId: "demo-goal-2" },
    { id: "demo-t14", type: "debt", amountMinor: 5000, categoryId: "other", date: inMonth(-5), note: "Debt payment: Card", debtId: "demo-debt" },
    { id: "demo-t15", type: "bill", amountMinor: 1800, categoryId: "home", date: addDaysISO(today, -6), note: "Water" },
    { id: "demo-p1", type: "income", amountMinor: 180000, categoryId: "other", date: `${prevMonth}-05`, note: "Main pay", sourceId: "demo-pay" },
    { id: "demo-p2", type: "spent", amountMinor: 21000, categoryId: "food", date: `${prevMonth}-10`, note: "Monthly groceries" },
    { id: "demo-p3", type: "spent", amountMinor: 9000, categoryId: "travel", date: `${prevMonth}-12`, note: "Fuel and bus" },
    { id: "demo-p4", type: "savings", amountMinor: 6000, categoryId: "other", date: `${prevMonth}-06`, note: "Saved: Calm cushion", goalId: "demo-goal" },
    { id: "demo-p5", type: "debt", amountMinor: 5000, categoryId: "other", date: `${prevMonth}-08`, note: "Debt payment: Card", debtId: "demo-debt" },
    { id: "demo-p6", type: "income", amountMinor: 15000, categoryId: "other", date: `${prevMonth}-15`, note: "Side work", sourceId: "demo-side" },
    { id: "demo-p7", type: "bill", amountMinor: 40000, categoryId: "home", date: `${prevMonth}-02`, note: "Rent share" },
    // A realistic full month across envelopes, so rollover into this
    // month is the genuinely unspent part, not nearly every envelope.
    ...[["home",6000],["kids",8000],["eating",5500],["fun",5000],["phone",4500],["clothes",3000],
        ["subs",2500],["treats",2000],["other",4000],["beauty",2500],["car",5000],["gifts",3000],
        ["learning",2000],["work",2500],["pets",2500],["garden",2000],["health",3500]]
      .map(([categoryId, amountMinor], i) => ({ id: `demo-p-cat${i}`, type: "spent", amountMinor,
        categoryId, date: `${prevMonth}-${String(3 + i).padStart(2, "0")}`, note: "Monthly spending" })),
  ];
  // Fuller sample year: the ten months before last month, so the yearly
  // review shows a real pattern instead of mostly zeros. Amounts vary a
  // little month to month, like real life. Current-month figures (and the
  // safe number) are untouched.
  for (let back = 2; back <= 11; back++) {
    const mp = shiftMonth(today.slice(0, 7), -back);
    const wobble = (back % 4) * 1500;
    s.transactions.push(
      { id: `demo-y${back}-pay`, type: "income", amountMinor: 180000, categoryId: "other", date: `${mp}-05`, note: "Main pay", sourceId: "demo-pay" },
      { id: `demo-y${back}-side`, type: "income", amountMinor: 15000, categoryId: "other", date: `${mp}-15`, note: "Side work", sourceId: "demo-side" },
      { id: `demo-y${back}-food`, type: "spent", amountMinor: 19000 + wobble, categoryId: "food", date: `${mp}-10`, note: "Monthly groceries" },
      { id: `demo-y${back}-travel`, type: "spent", amountMinor: 8000 + (back % 3) * 1000, categoryId: "travel", date: `${mp}-14`, note: "Fuel and bus" },
      { id: `demo-y${back}-rent`, type: "bill", amountMinor: 40000, categoryId: "home", date: `${mp}-02`, note: "Rent share" },
      { id: `demo-y${back}-debt`, type: "debt", amountMinor: 5000, categoryId: "other", date: `${mp}-08`, note: "Debt payment: Card", debtId: "demo-debt" },
      { id: `demo-y${back}-home`, type: "spent", amountMinor: 24000, categoryId: "home", date: `${mp}-11`, note: "Home costs" },
      { id: `demo-y${back}-family`, type: "spent", amountMinor: 17000 + (back % 3) * 1000, categoryId: "kids", date: `${mp}-16`, note: "Family and days out" },
      { id: `demo-y${back}-life`, type: "spent", amountMinor: 21000, categoryId: "eating", date: `${mp}-20`, note: "Eating out and treats" },
    );
    // Savings contributions add up exactly to each fund's saved balance:
    // Calm 60+60=120, Weekend 90+60+60=210, Bike 60.
    if (back === 2 || back === 3) s.transactions.push(
      { id: `demo-y${back}-save`, type: "savings", amountMinor: 6000, categoryId: "other", date: `${mp}-06`, note: "Saved: Weekend away", goalId: "demo-goal-2" });
    if (back === 4) s.transactions.push(
      { id: `demo-y${back}-save`, type: "savings", amountMinor: 6000, categoryId: "other", date: `${mp}-06`, note: "Saved: New bike fund", goalId: "demo-goal-3" });
  }
  s.lifeGoals = [
    { id: "demo-life-1", title: "Walk after dinner three times a week", targetDate: addDaysISO(today, 30), note: "Short and easy counts.", status: "in-progress" },
    { id: "demo-life-2", title: "Sort the paperwork drawer", targetDate: addDaysISO(today, 14), note: "One folder at a time.", status: "not-started" },
    { id: "demo-life-3", title: "Book a weekend away", targetDate: addDaysISO(today, 60), note: "Weekend fund is nearly there.", status: "in-progress", targetMinor: 30000, savedMinor: 21000, monthlyContributionMinor: 4500 },
  ];
  s.monthNotes = { [today.slice(0, 7)]: "Demo note: rent is the big one this month. Small treats are planned, not a problem." };
  s.calendarEvents = [
    { id: "demo-ev-1", title: "Side work payment expected", type: "income", amountMinor: 15000, date: addDaysISO(today, 8), repeat: "monthly", done: false, applied: false, note: "" },
    { id: "demo-ev-2", title: "Move money to Weekend away", type: "savings", amountMinor: 4500, date: addDaysISO(today, 3), repeat: "none", done: false, applied: false, note: "", goalId: "demo-goal-2" },
    { id: "demo-ev-3", title: "Card payment day", type: "debt", amountMinor: 5000, date: addDaysISO(today, 6), repeat: "monthly", done: false, applied: false, note: "", debtId: "demo-debt" },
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

// Debt minimums can be paid in several smaller payments. Track how much
// of this period's minimum has actually been paid so safe-to-spend only
// reserves the part still owing, never the full minimum twice.
export function debtMinimumPaidMinor(debt) {
  if (Number.isFinite(debt?.minimumPaidMinor)) return Math.max(0, debt.minimumPaidMinor);
  return debt?.minimumPaid ? Math.max(0, debt.minimumMinor || 0) : 0;
}
export function debtMinimumRemainingMinor(debt) {
  if (!debt || debt.balanceMinor <= 0) return 0;
  return Math.max(0, Math.min(debt.minimumMinor || 0, debt.balanceMinor + debtMinimumPaidMinor(debt)) - debtMinimumPaidMinor(debt));
}
function refreshDebtMinimum(debt) {
  debt.minimumPaidMinor = Math.max(0, debt.minimumPaidMinor || 0);
  debt.minimumPaid = debt.balanceMinor <= 0 || debtMinimumRemainingMinor(debt) <= 0;
  return debt;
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
    (d) => debtMinimumRemainingMinor(d) > 0 && d.dueDate < state.account.nextPayday
  );
  const debtMinor = dueDebts.reduce((sum, d) => sum + debtMinimumRemainingMinor(d), 0);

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
    id: uid(), type: "bill", amountMinor: bill.amountMinor, categoryId: "home", date: today, note: bill.name, billId: bill.id,
  });
  // Recurring bills roll forward as a fresh unpaid copy.
  const next = nextOccurrence(bill.dueDate, bill.repeat);
  if (next) state.bills.push({ ...bill, id: uid(), dueDate: next, paid: false, paidAt: null });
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
    incomeMinor: 0,
    savedMinor: 0,
    debtMinor: 0,
  }));
  for (const tx of state.transactions) {
    const idx = Number(tx.date.slice(5, 7)) - 1;
    if (!tx.date.startsWith(String(year)) || idx < 0 || idx > 11) continue;
    if (tx.type === "spent") months[idx].spentMinor += tx.amountMinor;
    if (tx.type === "bill") months[idx].billsMinor += tx.amountMinor;
    if (tx.type === "untracked") months[idx].untrackedMinor += tx.signedMinor || 0;
    if (tx.type === "income") months[idx].incomeMinor += tx.amountMinor;
    if (tx.type === "savings") months[idx].savedMinor += tx.amountMinor;
    if (tx.type === "debt") months[idx].debtMinor += tx.amountMinor;
  }
  for (const m of months) {
    m.outMinor = m.spentMinor + m.billsMinor + m.savedMinor + m.debtMinor;
    m.netMinor = m.incomeMinor - m.outMinor;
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
    throw new Error("This file does not look like a ADHD planner 2027 backup.");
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
    debts: Array.isArray(state.debts) ? state.debts.map((d) => refreshDebtMinimum({
      ...d,
      minimumPaidMinor: Number.isFinite(d?.minimumPaidMinor) ? d.minimumPaidMinor
        : d?.minimumPaid ? Math.max(0, d.minimumMinor || 0) : 0,
    })) : [],
    pauseList: Array.isArray(state.pauseList) ? state.pauseList : [],
    monthSnapshots: Array.isArray(state.monthSnapshots) ? state.monthSnapshots : [],
    incomeSources: Array.isArray(state.incomeSources) ? state.incomeSources : [],
    lifeGoals: Array.isArray(state.lifeGoals) ? state.lifeGoals : [],
    monthNotes: state.monthNotes && typeof state.monthNotes === "object" && !Array.isArray(state.monthNotes) ? state.monthNotes : {},
    calendarEvents: Array.isArray(state.calendarEvents) ? state.calendarEvents : [],
    yearArchives: Array.isArray(state.yearArchives) ? state.yearArchives : [],
    version: 5,
  };
}

export function billsToICS(state, currency = "USD") {
  const icsText = (v) => String(v ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;")
    .replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ADHD planner 2027//Bills//EN"];
  for (const bill of state.bills.filter((b) => !b.paid)) {
    const day = bill.dueDate.replace(/-/g, "");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${icsText(bill.id)}@payclear`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day}`,
      `SUMMARY:Bill due: ${icsText(bill.name)} (${formatMoney(bill.amountMinor, currency)})`,
      "DESCRIPTION:Reminder from ADHD planner 2027. Your data stays on your device.",
      "BEGIN:VALARM",
      "TRIGGER:-P1D",
      "ACTION:DISPLAY",
      `DESCRIPTION:Tomorrow: ${icsText(bill.name)}`,
      "END:VALARM",
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}

/* ---------- v2 planner logic ---------- */

export function nextOccurrence(iso, repeat) {
  if (!iso || !repeat || repeat === "none") return null;
  if (repeat === "weekly") return addDaysISO(iso, 7);
  if (repeat === "biweekly") return addDaysISO(iso, 14);
  const d = new Date(`${iso}T12:00:00`);
  const day = d.getDate();
  if (repeat === "monthly") d.setMonth(d.getMonth() + 1, 1);
  else if (repeat === "yearly") d.setFullYear(d.getFullYear() + 1, d.getMonth(), 1);
  else return null;
  // Clamp to the target month's last day (Jan 31 -> Feb 28, not Mar 3).
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return todayISO(d);
}

export function nextPaydayAfter(iso, frequency) {
  if (frequency === "weekly") return addDaysISO(iso, 7);
  if (frequency === "biweekly") return addDaysISO(iso, 14);
  if (frequency === "monthly") return nextOccurrence(iso, "monthly");
  return iso; // irregular: user sets each payday by hand
}

export function validateMoneyInput(value, { allowZero = false, label = "Amount" } = {}) {
  if (value === "" || value === null || value === undefined) return `${label} is needed.`;
  const n = Number(value);
  if (!Number.isFinite(n)) return `${label} needs to be a number, like 25 or 25.50.`;
  if (n < 0) return `${label} cannot be below zero.`;
  if (!allowZero && n === 0) return `${label} needs to be more than zero.`;
  if (n > 100000000) return `${label} looks very large. Please check it.`;
  return null;
}

export function applyIncome(state, { amountMinor, date = todayISO(), note = "Income", advancePayday = false }) {
  state.account.balanceMinor += amountMinor;
  const tx = { id: uid(), type: "income", amountMinor, categoryId: "other", date, note };
  state.transactions.unshift(tx);
  if (advancePayday && state.settings.payFrequency !== "irregular") {
    state.account.nextPayday = nextPaydayAfter(state.account.nextPayday, state.settings.payFrequency);
    // Planned savings for the new period start fresh.
    for (const g of state.goals) g.plannedMovedMinor = 0;
    for (const d of state.debts) if (d.balanceMinor > 0) { d.minimumPaid = false; d.minimumPaidMinor = 0; }
  }
  return tx;
}

export function transferToSavings(state, goalId, amountMinor, date = todayISO()) {
  const goal = state.goals.find((g) => g.id === goalId);
  if (!goal || amountMinor <= 0) return null;
  goal.savedMinor += amountMinor;
  const plannedAppliedMinor = Math.min(amountMinor,
    Math.max(0, (goal.plannedMinor || 0) - (goal.plannedMovedMinor || 0)));
  goal.plannedMovedMinor = (goal.plannedMovedMinor || 0) + plannedAppliedMinor;
  state.account.balanceMinor -= amountMinor;
  const tx = { id: uid(), type: "savings", amountMinor, plannedAppliedMinor, categoryId: "other", date, note: `Saved: ${goal.name}`, goalId };
  state.transactions.unshift(tx);
  return tx;
}

// Reverse a transaction's effect on balance (and goal, for savings).
export function deleteTransaction(state, txId) {
  const idx = state.transactions.findIndex((t) => t.id === txId);
  if (idx < 0) return null;
  const [tx] = state.transactions.splice(idx, 1);
  if (tx.type === "income") state.account.balanceMinor -= tx.amountMinor;
  else if (tx.type === "untracked") state.account.balanceMinor -= tx.signedMinor || 0;
  else state.account.balanceMinor += tx.amountMinor;
  if (tx.type === "savings" && tx.goalId) {
    const goal = state.goals.find((g) => g.id === tx.goalId);
    if (goal) {
      goal.savedMinor = Math.max(0, goal.savedMinor - tx.amountMinor);
      const plannedApplied = Number.isFinite(tx.plannedAppliedMinor) ? tx.plannedAppliedMinor
        : Math.min(tx.amountMinor, goal.plannedMovedMinor || 0);
      goal.plannedMovedMinor = Math.max(0, (goal.plannedMovedMinor || 0) - plannedApplied);
    }
  }
  if (tx.type === "debt" && tx.debtId) {
    const debt = state.debts.find((d) => d.id === tx.debtId);
    if (debt) {
      debt.balanceMinor += tx.amountMinor;
      debt.minimumPaidMinor = Math.max(0, debtMinimumPaidMinor(debt) - tx.amountMinor);
      refreshDebtMinimum(debt);
    }
  }
  if (tx.type === "bill") {
    // Deleting a bill payment un-pays the bill, so it counts again.
    const bill = (tx.billId && state.bills.find((b) => b.id === tx.billId)) ||
      state.bills.find((b) => b.paid && b.name === tx.note && b.amountMinor === tx.amountMinor);
    if (bill && bill.paid) {
      bill.paid = false; bill.paidAt = null;
      const next = nextOccurrence(bill.dueDate, bill.repeat);
      if (next) {
        const rolled = state.bills.findIndex((b) => !b.paid && b.name === bill.name &&
          b.amountMinor === bill.amountMinor && b.dueDate === next && b.id !== bill.id);
        if (rolled >= 0) state.bills.splice(rolled, 1);
      }
    }
  }
  return tx;
}

export function editTransaction(state, txId, { amountMinor, categoryId, date, note }) {
  const tx = state.transactions.find((t) => t.id === txId);
  if (!tx || amountMinor <= 0) return null;
  const delta = amountMinor - tx.amountMinor;
  if (tx.type === "income") state.account.balanceMinor += delta;
  else if (tx.type === "untracked") {
    const sign = (tx.signedMinor || 0) < 0 ? -1 : 1;
    state.account.balanceMinor += sign * delta;
    tx.signedMinor = sign * amountMinor;
  }
  else state.account.balanceMinor -= delta;
  if (tx.type === "savings" && tx.goalId) {
    const goal = state.goals.find((g) => g.id === tx.goalId);
    if (goal) {
      goal.savedMinor = Math.max(0, goal.savedMinor + delta);
      const oldPlanned = Number.isFinite(tx.plannedAppliedMinor) ? tx.plannedAppliedMinor
        : Math.min(tx.amountMinor, goal.plannedMovedMinor || 0);
      const otherPlanned = Math.max(0, (goal.plannedMovedMinor || 0) - oldPlanned);
      tx.plannedAppliedMinor = Math.min(amountMinor,
        Math.max(0, (goal.plannedMinor || 0) - otherPlanned));
      goal.plannedMovedMinor = otherPlanned + tx.plannedAppliedMinor;
    }
  }
  if (tx.type === "debt" && tx.debtId) {
    const debt = state.debts.find((d) => d.id === tx.debtId);
    if (debt) {
      debt.balanceMinor = Math.max(0, debt.balanceMinor - delta);
      debt.minimumPaidMinor = Math.max(0, debtMinimumPaidMinor(debt) + delta);
      refreshDebtMinimum(debt);
    }
  }
  if (tx.type === "bill" && tx.billId) {
    const bill = state.bills.find((b) => b.id === tx.billId);
    if (bill?.paid) { bill.amountMinor = amountMinor; bill.paidAt = date || bill.paidAt; if (note) bill.name = note; }
  }
  tx.amountMinor = amountMinor;
  if (categoryId) tx.categoryId = categoryId;
  if (date) tx.date = date;
  if (note !== undefined) tx.note = note;
  return tx;
}

export function whatIf(state, spendMinor, today = todayISO()) {
  const now = computeSafe(state, today);
  const safeAfterMinor = now.safeMinor - spendMinor;
  return {
    spendMinor,
    safeNowMinor: now.safeMinor,
    perDayNowMinor: now.perDayMinor,
    safeAfterMinor,
    perDayAfterMinor: Math.round(safeAfterMinor / now.days),
    days: now.days,
    staysPositive: safeAfterMinor >= 0,
  };
}

// Simulate paying minimums on every debt plus `extraMinor` on the first
// debt in the chosen order, with monthly interest at apr/12.
export function debtProjection(debts, strategy = "interest", extraMinor = 0, maxMonths = 600) {
  const sim = debtOrder(debts, strategy).map((d) => ({
    id: d.id, name: d.name, balanceMinor: d.balanceMinor,
    minimumMinor: Math.max(0, d.minimumMinor || 0), apr: d.apr || 0,
  }));
  if (!sim.length) return { months: 0, totalInterestMinor: 0, totalPaidMinor: 0, clears: true, order: [] };
  let months = 0, totalInterestMinor = 0, totalPaidMinor = 0;
  while (sim.some((d) => d.balanceMinor > 0) && months < maxMonths) {
    months++;
    for (const d of sim) {
      if (d.balanceMinor <= 0) continue;
      const interest = Math.round(d.balanceMinor * (d.apr / 100 / 12));
      d.balanceMinor += interest;
      totalInterestMinor += interest;
    }
    let extraLeft = extraMinor;
    for (const d of sim) {
      if (d.balanceMinor <= 0) continue;
      let pay = Math.min(d.balanceMinor, d.minimumMinor);
      if (extraLeft > 0) { const add = Math.min(extraLeft, d.balanceMinor - pay); pay += add; extraLeft -= add; }
      d.balanceMinor -= pay;
      totalPaidMinor += pay;
    }
    // If payments cannot cover interest, it will never clear.
    if (months > 12 && sim.every((d) => d.balanceMinor <= 0 || d.minimumMinor + extraMinor <= Math.round(d.balanceMinor * (d.apr / 100 / 12)))) break;
  }
  const clears = sim.every((d) => d.balanceMinor <= 0);
  return { months: clears ? months : null, totalInterestMinor, totalPaidMinor, clears, order: sim.map((d) => d.name) };
}

export function goalPlanner(goal, perPeriodMinor) {
  const leftMinor = Math.max(0, (goal.targetMinor || 0) - (goal.savedMinor || 0));
  if (leftMinor === 0) return { leftMinor, periods: 0, perPeriodMinor };
  if (!perPeriodMinor || perPeriodMinor <= 0) return { leftMinor, periods: null, perPeriodMinor: 0 };
  return { leftMinor, periods: Math.ceil(leftMinor / perPeriodMinor), perPeriodMinor };
}

export function requiredPerPeriod(goal, periods) {
  const leftMinor = Math.max(0, (goal.targetMinor || 0) - (goal.savedMinor || 0));
  if (!periods || periods <= 0) return leftMinor;
  return Math.ceil(leftMinor / periods);
}

export function upcomingTimeline(state, today = todayISO(), horizonDays = 30) {
  const end = addDaysISO(today, horizonDays);
  const items = [];
  for (const b of state.bills) {
    if (!b.paid && b.dueDate <= end) items.push({ kind: "bill", id: b.id, name: b.name, amountMinor: b.amountMinor, date: b.dueDate, overdue: b.dueDate < today });
  }
  for (const d of state.debts) {
    if (debtMinimumRemainingMinor(d) > 0 && d.dueDate <= end) items.push({ kind: "debt", id: d.id, name: `${d.name} minimum`, amountMinor: debtMinimumRemainingMinor(d), date: d.dueDate, overdue: d.dueDate < today });
  }
  if (state.account.nextPayday <= end) {
    items.push({ kind: "payday", id: "payday", name: "Payday", amountMinor: state.account.payAmountMinor || 0, date: state.account.nextPayday, overdue: state.account.nextPayday < today });
  }
  for (const p of state.pauseList) {
    const date = todayISO(new Date(p.reviewAt));
    if (date <= end) items.push({ kind: "pause", id: p.id, name: `Decide: ${p.name}`, amountMinor: p.amountMinor, date, overdue: false });
  }
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
}

export function weeklySpending(state, today = todayISO()) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDaysISO(today, i - 6);
    const d = new Date(`${date}T12:00:00`);
    return { date, label: d.toLocaleDateString(undefined, { weekday: "short" }), dayLabel: `${d.toLocaleDateString(undefined, { weekday: "short" })} ${d.getDate()}`, spentMinor: 0 };
  });
  for (const tx of state.transactions) {
    if (tx.type !== "spent") continue;
    const day = days.find((d) => d.date === tx.date);
    if (day) day.spentMinor += tx.amountMinor;
  }
  return days;
}

export function insights(state, today = todayISO()) {
  const month = today.slice(0, 7);
  const actuals = categoryActuals(state, month);
  let biggest = null;
  for (const c of state.categories) {
    const spent = actuals[c.id] || 0;
    if (spent > 0 && (!biggest || spent > biggest.spentMinor)) biggest = { id: c.id, name: c.name, spentMinor: spent };
  }
  const monthSpentMinor = Object.values(actuals).reduce((a, b) => a + b, 0);
  const dayOfMonth = Math.max(1, Number(today.slice(8, 10)));
  const r = computeSafe(state, today);
  const billsCovered = r.balanceMinor >= r.billsMinor + r.debtMinor;
  const incomeMonthMinor = state.transactions
    .filter((t) => t.type === "income" && t.date.startsWith(month))
    .reduce((a, t) => a + t.amountMinor, 0);
  return {
    biggestCategory: biggest,
    monthSpentMinor,
    averagePerDayMinor: Math.round(monthSpentMinor / dayOfMonth),
    billsCovered,
    billsDueMinor: r.billsMinor + r.debtMinor,
    incomeMonthMinor,
    savedTotalMinor: state.goals.reduce((a, g) => a + (g.savedMinor || 0), 0),
  };
}

export function filterTransactions(state, { query = "", type = "all", categoryId = "all" } = {}) {
  const q = query.trim().toLowerCase();
  const catName = (id) => state.categories.find((c) => c.id === id)?.name || "";
  return state.transactions.filter((tx) => {
    if (type !== "all" && tx.type !== type) return false;
    if (categoryId !== "all" && tx.categoryId !== categoryId) return false;
    if (!q) return true;
    return [tx.note || "", catName(tx.categoryId), tx.date, tx.type].join(" ").toLowerCase().includes(q);
  });
}

export function sortTransactions(transactions, sort = "newest") {
  const list = [...transactions];
  if (sort === "oldest") return list.sort((a, b) => a.date.localeCompare(b.date));
  if (sort === "largest") return list.sort((a, b) => Math.abs(signedTxMinor(b)) - Math.abs(signedTxMinor(a)) || b.date.localeCompare(a.date));
  if (sort === "smallest") return list.sort((a, b) => Math.abs(signedTxMinor(a)) - Math.abs(signedTxMinor(b)) || b.date.localeCompare(a.date));
  return list.sort((a, b) => b.date.localeCompare(a.date));
}

export function recentCategoryIds(state, limit = 3) {
  const seen = [];
  for (const tx of state.transactions) {
    if (tx.type === "spent" && tx.categoryId && !seen.includes(tx.categoryId)) seen.push(tx.categoryId);
    if (seen.length >= limit) break;
  }
  return seen;
}

export function transactionsToCSV(state) {
  const catName = (id) => state.categories.find((c) => c.id === id)?.name || "Other";
  // Quote every text cell; prefix formula-leading cells (= + - @ tab CR)
  // with an apostrophe so spreadsheets never execute them as formulas.
  const cell = (v) => {
    const text = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const rows = [["date", "type", "category", "note", "amount"].join(",")];
  for (const tx of [...state.transactions].sort((a, b) => a.date.localeCompare(b.date))) {
    const signed = tx.type === "income" ? tx.amountMinor
      : tx.type === "untracked" ? (tx.signedMinor || 0) : -tx.amountMinor;
    rows.push([tx.date, tx.type, cell(catName(tx.categoryId)), cell(tx.note || ""), (signed / 100).toFixed(2)].join(","));
  }
  return rows.join("\n");
}

// Monthly budget templates: shares of expected monthly income per category id.
export const BUDGET_TEMPLATES = {
  gentle: { label: "Gentle starter", shares: { food: 0.18, travel: 0.06, home: 0.12, fun: 0.06, other: 0.08 } },
  balanced: { label: "Balanced", shares: { food: 0.15, travel: 0.05, home: 0.15, fun: 0.05, other: 0.10 } },
  focused: { label: "Focused saving", shares: { food: 0.12, travel: 0.04, home: 0.12, fun: 0.03, other: 0.05 } },
};

export function applyBudgetTemplate(state, templateId, monthlyIncomeMinor) {
  const template = BUDGET_TEMPLATES[templateId];
  if (!template || monthlyIncomeMinor <= 0) return false;
  for (const c of state.categories) {
    const share = template.shares[c.id];
    if (share !== undefined) c.limitMinor = Math.round(monthlyIncomeMinor * share);
  }
  return true;
}

export function pauseCountdown(pause, now = new Date()) {
  const ms = new Date(pause.reviewAt).getTime() - now.getTime();
  if (ms <= 0) return { due: true, label: "Time to decide" };
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  return { due: false, label: hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left` };
}

export function safeSharePercent(result) {
  if (!result.balanceMinor || result.balanceMinor <= 0) return result.safeMinor > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, Math.round((result.safeMinor / result.balanceMinor) * 100)));
}

/* ---------- v3 planner logic ---------- */

export const CURRENCIES = [
  ["USD","$","US dollar"],["EUR","€","Euro"],["GBP","£","British pound"],["PKR","Rs","Pakistani rupee"],
  ["INR","₹","Indian rupee"],["AED","د.إ","UAE dirham"],["SAR","ر.س","Saudi riyal"],["CAD","$","Canadian dollar"],
  ["AUD","$","Australian dollar"],["NZD","$","New Zealand dollar"],["CHF","CHF","Swiss franc"],["JPY","¥","Japanese yen"],
  ["CNY","¥","Chinese yuan"],["SGD","$","Singapore dollar"],["HKD","$","Hong Kong dollar"],["ZAR","R","South African rand"],
  ["NGN","₦","Nigerian naira"],["KES","KSh","Kenyan shilling"],["GHS","GH₵","Ghanaian cedi"],["BDT","৳","Bangladeshi taka"],
  ["LKR","Rs","Sri Lankan rupee"],["NPR","Rs","Nepalese rupee"],["MYR","RM","Malaysian ringgit"],["IDR","Rp","Indonesian rupiah"],
  ["PHP","₱","Philippine peso"],["THB","฿","Thai baht"],["VND","₫","Vietnamese dong"],["KRW","₩","South Korean won"],
  ["SEK","kr","Swedish krona"],["NOK","kr","Norwegian krone"],["DKK","kr","Danish krone"],["PLN","zł","Polish złoty"],
  ["TRY","₺","Turkish lira"],["BRL","R$","Brazilian real"],["MXN","$","Mexican peso"],["EGP","E£","Egyptian pound"],
].map(([code, symbol, name]) => ({ code, symbol, name }));

// Six original cozy palettes. Each sets the CSS custom properties the UI uses,
// in light (vars) and dark (darkVars), so switching shows in both modes.
export const COLOR_THEMES = {
  garden: { label: "Garden cream", vars: { "--bg":"#f7f0e3","--bg-soft":"#f1e6d2","--surface":"#fffaf1","--surface-2":"#fdf3e0","--ink":"#22362b","--muted":"#52665a","--accent":"#2f6b4f","--accent-soft":"#dcecdf","--peach":"#f4cf9f","--border":"#ddcfb4" } , darkVars: { "--bg":"#16211b","--bg-soft":"#1b2a21","--surface":"#213129","--surface-2":"#273a30","--ink":"#f4ecd9","--muted":"#c3cdbd","--accent":"#8fd0ae","--accent-ink":"#10231a","--accent-soft":"#2c4638","--peach":"#e8b87d","--border":"#3a4f42" } },
  peach: { label: "Peach morning", vars: { "--bg":"#fdf1e7","--bg-soft":"#f9e2d0","--surface":"#fffaf4","--surface-2":"#fdeede","--ink":"#3d2a1e","--muted":"#7a5f4d","--accent":"#b05c2e","--accent-soft":"#f6ddc8","--peach":"#f2b98a","--border":"#eccdb2" } , darkVars: { "--bg":"#241812","--bg-soft":"#2e2016","--surface":"#33241a","--surface-2":"#3d2b1f","--ink":"#f7e8d8","--muted":"#d8bda6","--accent":"#f0a56e","--accent-ink":"#331d0c","--accent-soft":"#4a3220","--peach":"#e8a87d","--border":"#543d2c" } },
  lilac: { label: "Soft lilac", vars: { "--bg":"#f3eff8","--bg-soft":"#e6ddf2","--surface":"#fcfaff","--surface-2":"#efe8f8","--ink":"#2e2742","--muted":"#5f5675","--accent":"#6b4f9e","--accent-soft":"#e2d7f2","--peach":"#e8c8e0","--border":"#d5c8e8" } , darkVars: { "--bg":"#1d1929","--bg-soft":"#262038","--surface":"#2a2438","--surface-2":"#332b47","--ink":"#efe9fa","--muted":"#c6bce0","--accent":"#c4aef0","--accent-ink":"#241a3d","--accent-soft":"#3b3157","--peach":"#e0b8dd","--border":"#463c63" } },
  seaside: { label: "Quiet seaside", vars: { "--bg":"#edf4f4","--bg-soft":"#d9e9e9","--surface":"#f8fcfc","--surface-2":"#e6f1f1","--ink":"#1e3336","--muted":"#4d666a","--accent":"#2e6b7a","--accent-soft":"#d2e6e6","--peach":"#f0d3a3","--border":"#bfd9d9" } , darkVars: { "--bg":"#122226","--bg-soft":"#183035","--surface":"#1c3034","--surface-2":"#234046","--ink":"#e4f2f2","--muted":"#b3cccc","--accent":"#8fd0d8","--accent-ink":"#0e2a2e","--accent-soft":"#27484e","--peach":"#e8c48d","--border":"#33555c" } },
  rose: { label: "Rose paper", vars: { "--bg":"#faf0f1","--bg-soft":"#f3dde0","--surface":"#fffafa","--surface-2":"#f9e8ea","--ink":"#3d2429","--muted":"#77555e","--accent":"#9e4a5c","--accent-soft":"#f2d7dc","--peach":"#f2c9a3","--border":"#e8c8ce" } , darkVars: { "--bg":"#26181c","--bg-soft":"#302024","--surface":"#352127","--surface-2":"#402931","--ink":"#f9e8ea","--muted":"#dcbcc2","--accent":"#f0a8b8","--accent-ink":"#38161f","--accent-soft":"#4d2f38","--peach":"#eec39a","--border":"#563a42" } },
  pink: { label: "Soft pink", vars: { "--bg":"#fdf0f6","--bg-soft":"#f9dce9","--surface":"#fffafd","--surface-2":"#fde8f1","--ink":"#3d1f2e","--muted":"#7d5266","--accent":"#b83a72","--accent-soft":"#f7cfe0","--peach":"#f6c6a5","--border":"#efc3d6" } , darkVars: { "--bg":"#28141f","--bg-soft":"#331b29","--surface":"#38202e","--surface-2":"#422637","--ink":"#fdeaf2","--muted":"#e3b7cb","--accent":"#f49ac1","--accent-ink":"#3d1024","--accent-soft":"#522c40","--peach":"#f0bd96","--border":"#5c3749" } },
};

export function monthPrefixOf(iso) { return String(iso).slice(0, 7); }

export function shiftMonth(monthPrefix, delta) {
  const [y, m] = monthPrefix.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function monthSummary(state, monthPrefix) {
  let incomeMinor = 0, spentMinor = 0, billsMinor = 0, savedMinor = 0, debtPaidMinor = 0, untrackedMinor = 0, count = 0;
  for (const tx of state.transactions) {
    if (!tx.date.startsWith(monthPrefix)) continue;
    count++;
    if (tx.type === "income") incomeMinor += tx.amountMinor;
    else if (tx.type === "spent") spentMinor += tx.amountMinor;
    else if (tx.type === "bill") billsMinor += tx.amountMinor;
    else if (tx.type === "savings") savedMinor += tx.amountMinor;
    else if (tx.type === "debt") debtPaidMinor += tx.amountMinor;
    else if (tx.type === "untracked") untrackedMinor += tx.signedMinor || 0;
  }
  const outMinor = spentMinor + billsMinor + savedMinor + debtPaidMinor;
  return {
    month: monthPrefix, incomeMinor, spentMinor, billsMinor, savedMinor, debtPaidMinor, untrackedMinor,
    outMinor, leftMinor: incomeMinor - outMinor + untrackedMinor, balanceMinor: state.account.balanceMinor, count,
  };
}

export function topCategories(state, year, limit = 6) {
  const totals = {};
  for (const tx of state.transactions) {
    if (tx.type === "spent" && tx.date.startsWith(String(year))) {
      totals[tx.categoryId] = (totals[tx.categoryId] || 0) + tx.amountMinor;
    }
  }
  return Object.entries(totals)
    .map(([id, totalMinor]) => ({ id, name: state.categories.find((c) => c.id === id)?.name || "Other",
      color: state.categories.find((c) => c.id === id)?.color || "#2f6b4f", totalMinor }))
    .sort((a, b) => b.totalMinor - a.totalMinor).slice(0, limit);
}

export function incomeReceivedForSource(state, sourceId, monthPrefix) {
  return state.transactions
    .filter((t) => t.type === "income" && t.sourceId === sourceId && t.date.startsWith(monthPrefix))
    .reduce((a, t) => a + t.amountMinor, 0);
}

export function envelopeStatus(state, category, monthPrefix) {
  const spentMinor = categoryActuals(state, monthPrefix)[category.id] || 0;
  const baseMinor = category.limitMinor || 0;
  const budgetMinor = rolledLimit(state, category, monthPrefix);
  // Rollover is shown explicitly in the UI ("$320 + $110 rolled over = $430")
  // so the budget number always reconciles with the envelope's own limit.
  const rolloverMinor = state.settings.rollover ? Math.max(0, budgetMinor - baseMinor) : 0;
  const remainingMinor = budgetMinor - spentMinor;
  const percent = budgetMinor > 0 ? Math.round((spentMinor / budgetMinor) * 100) : (spentMinor > 0 ? 100 : 0);
  return { spentMinor, budgetMinor, baseMinor, rolloverMinor, remainingMinor, percent,
    level: remainingMinor < 0 ? "over" : percent >= 80 ? "near" : "ok" };
}

// Monday-first month grid: array of weeks, each 7 cells {date, inMonth}.
export function calendarGrid(year, monthIndex) {
  const first = new Date(year, monthIndex, 1);
  const lead = (first.getDay() + 6) % 7; // Monday = 0
  const start = new Date(year, monthIndex, 1 - lead);
  const weeks = [];
  for (let w = 0; w < 6; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d);
      week.push({ date: todayISO(date), inMonth: date.getMonth() === monthIndex });
    }
    weeks.push(week);
    if (week[6].date >= todayISO(new Date(year, monthIndex + 1, 0))) break;
  }
  return weeks;
}

export const LIFE_GOAL_STATUSES = ["not-started", "in-progress", "done"];
export function cycleLifeGoalStatus(status) {
  const i = LIFE_GOAL_STATUSES.indexOf(status);
  return LIFE_GOAL_STATUSES[(i + 1) % LIFE_GOAL_STATUSES.length];
}

export function neededPerMonth(goal, today = todayISO()) {
  const leftMinor = Math.max(0, (goal.targetMinor || 0) - (goal.savedMinor || 0));
  if (leftMinor === 0) return { leftMinor, months: 0, perMonthMinor: 0 };
  if (!goal.targetDate) return { leftMinor, months: null, perMonthMinor: null };
  const days = daysBetween(today, goal.targetDate);
  const months = Math.max(1, Math.ceil(days / 30));
  return { leftMinor, months, perMonthMinor: Math.ceil(leftMinor / months) };
}

export function applyDebtPayment(state, debtId, amountMinor, date = todayISO(), note = "") {
  const debt = state.debts.find((d) => d.id === debtId);
  if (!debt || amountMinor <= 0) return null;
  const paid = Math.min(amountMinor, debt.balanceMinor);
  if (paid <= 0) return null;
  debt.balanceMinor -= paid;
  debt.minimumPaidMinor = debtMinimumPaidMinor(debt) + paid;
  refreshDebtMinimum(debt);
  state.account.balanceMinor -= paid;
  const tx = { id: uid(), type: "debt", amountMinor: paid, categoryId: "other", date,
    note: note || `Debt payment: ${debt.name}`, debtId };
  state.transactions.unshift(tx);
  return tx;
}

// One entry point for the Track dialog: spending / debt / savings / income.
export function trackEntry(state, { type, amountMinor, targetId = "", date = todayISO(), note = "", recurring = false, advancePayday = false }) {
  if (!amountMinor || amountMinor <= 0) return null;
  let tx = null;
  if (type === "spending") {
    tx = applyExpense(state, { amountMinor, categoryId: targetId || "other", date, note });
    if (recurring) {
      const cat = state.categories.find((c) => c.id === targetId);
      state.bills.push({ id: uid(), name: note || cat?.name || "Recurring spend", amountMinor,
        dueDate: nextOccurrence(date, "monthly"), paid: false, paidAt: null, repeat: "monthly" });
    }
  } else if (type === "debt") {
    tx = applyDebtPayment(state, targetId, amountMinor, date, note);
  } else if (type === "savings") {
    tx = transferToSavings(state, targetId, amountMinor, date);
    if (tx && note) tx.note = note;
  } else if (type === "bill") {
    const bill = { id: uid(), name: note || "Bill", amountMinor, dueDate: date,
      paid: false, paidAt: null, repeat: recurring ? "monthly" : "none" };
    state.bills.push(bill);
    tx = { id: bill.id, type: "bill", amountMinor, categoryId: targetId || "home", date, note: bill.name, scheduled: true };
  } else if (type === "income") {
    tx = applyIncome(state, { amountMinor, date, note: note || "Income", advancePayday });
    if (tx && targetId) tx.sourceId = targetId;
    if (recurring && !targetId) {
      state.incomeSources.push({ id: uid(), name: note || "Income", expectedMinor: amountMinor, repeat: "monthly" });
    }
  }
  if (tx && recurring && (type === "debt" || type === "savings")) {
    state.calendarEvents.push({ id: uid(),
      title: type === "debt" ? "Debt payment day" : "Savings move day", type, amountMinor,
      date: nextOccurrence(date, "monthly"), repeat: "monthly", done: false, applied: false, note: "",
      ...(type === "debt" ? { debtId: targetId } : { goalId: targetId }) });
  }
  return tx;
}

// Calendar planning entries. Marking done applies the money once and
// records the exact history entry it created; unmarking deletes that
// entry through deleteTransaction(), so balance, goal/debt state and
// every month/history total reverse together and always reconcile.
export function setCalendarEventDone(state, eventId, done) {
  const ev = state.calendarEvents.find((e) => e.id === eventId);
  if (!ev) return null;
  if (done && !ev.applied && ev.amountMinor > 0 && ev.type !== "note") {
    let tx = null;
    if (ev.type === "income") {
      state.account.balanceMinor += ev.amountMinor;
      tx = { id: uid(), type: "income", amountMinor: ev.amountMinor, categoryId: "other", date: ev.date, note: ev.title, calendarEventId: ev.id };
      state.transactions.unshift(tx);
    } else if (ev.type === "savings" && ev.goalId) {
      tx = transferToSavings(state, ev.goalId, ev.amountMinor, ev.date);
      if (tx) { tx.note = ev.title; tx.calendarEventId = ev.id; }
    } else if (ev.type === "debt" && ev.debtId) {
      tx = applyDebtPayment(state, ev.debtId, ev.amountMinor, ev.date, ev.title);
      if (tx) tx.calendarEventId = ev.id;
    } else if (ev.type === "savings" || ev.type === "debt") {
      tx = null; // missing target: no phantom money movement
    } else {
      state.account.balanceMinor -= ev.amountMinor;
      tx = { id: uid(), type: ev.type === "bill" ? "bill" : "spent",
        amountMinor: ev.amountMinor, categoryId: "other", date: ev.date, note: ev.title, calendarEventId: ev.id };
      state.transactions.unshift(tx);
    }
    ev.appliedAmountMinor = tx ? tx.amountMinor : 0;
    ev.appliedTxId = tx ? tx.id : null;
    ev.applied = true;
    const next = nextOccurrence(ev.date, ev.repeat);
    if (next) {
      const copy = { ...ev, id: uid(), date: next, done: false, applied: false };
      delete copy.appliedAmountMinor;
      delete copy.appliedTxId;
      state.calendarEvents.push(copy);
    }
  }
  if (!done && ev.applied) {
    const applied = ev.appliedAmountMinor ?? ev.amountMinor;
    let tx = ev.appliedTxId ? state.transactions.find((t) => t.id === ev.appliedTxId) : null;
    if (!tx && applied > 0) {
      // Events applied by older versions have no recorded tx id. Find
      // the matching history entry so undo still reconciles totals.
      const type = ev.type === "spent" ? "spent" : ev.type;
      tx = state.transactions.find((t) => t.type === type && t.date === ev.date &&
        t.amountMinor === applied &&
        (!ev.goalId || t.goalId === ev.goalId) &&
        (!ev.debtId || t.debtId === ev.debtId));
    }
    if (tx) deleteTransaction(state, tx.id);
    else if (applied > 0 && !ev.appliedTxId) {
      // No history entry exists (very old/corrupt state): reverse the
      // balance and linked goal/debt directly, as before.
      if (ev.type === "income") state.account.balanceMinor -= applied;
      else state.account.balanceMinor += applied;
      if (ev.type === "savings" && ev.goalId) {
        const g = state.goals.find((x) => x.id === ev.goalId);
        if (g) {
          g.savedMinor = Math.max(0, g.savedMinor - applied);
          g.plannedMovedMinor = Math.max(0, (g.plannedMovedMinor || 0) - applied);
        }
      }
      if (ev.type === "debt" && ev.debtId) {
        const d = state.debts.find((x) => x.id === ev.debtId);
        if (d) {
          d.balanceMinor += applied;
          d.minimumPaidMinor = Math.max(0, debtMinimumPaidMinor(d) - applied);
          refreshDebtMinimum(d);
        }
      }
    }
    ev.applied = false;
    delete ev.appliedAmountMinor;
    delete ev.appliedTxId;
  }
  ev.done = done;
  return ev;
}

export function deleteCalendarEvent(state, eventId) {
  const ev = state.calendarEvents.find((e) => e.id === eventId);
  if (!ev) return null;
  if (ev.applied) setCalendarEventDone(state, eventId, false);
  state.calendarEvents = state.calendarEvents.filter((e) => e.id !== eventId);
  return ev;
}

// Signed value of a transaction: money in is positive, money out negative.
export function signedTxMinor(tx) {
  if (tx.type === "income") return tx.amountMinor;
  if (tx.type === "untracked") return tx.signedMinor || 0;
  return -tx.amountMinor;
}

// Actual money that really moved on a date (from history), as opposed to
// scheduled calendar items. The calendar shows both, clearly labelled.
export function actualEntriesForDate(state, date) {
  return state.transactions
    .filter((tx) => tx.date === date)
    .map((tx) => ({ id: tx.id, type: tx.type, title: tx.note || tx.type,
      amountMinor: tx.amountMinor, signedMinor: signedTxMinor(tx), date: tx.date,
      categoryId: tx.categoryId }))
    .sort((a, b) => Math.abs(b.signedMinor) - Math.abs(a.signedMinor));
}

export function calendarItemsForDate(state, date, today = todayISO()) {
  const items = [];
  // Overdue only for a real unpaid scheduled bill/debt minimum past its
  // due date — never for an empty past day, a paid item, or payday.
  for (const b of state.bills) if (b.dueDate === date)
    items.push({ kind: "bill", id: b.id, title: b.name, amountMinor: b.amountMinor, date, done: b.paid, source: "bill", overdue: !b.paid && date < today });
  for (const d of state.debts) if (d.dueDate === date && d.balanceMinor > 0)
    items.push({ kind: "debt", id: d.id, title: `${d.name} minimum`, amountMinor: debtMinimumRemainingMinor(d) || Math.min(d.minimumMinor || 0, d.balanceMinor + debtMinimumPaidMinor(d)), date, done: d.minimumPaid, source: "debt", overdue: !d.minimumPaid && date < today });
  for (const ev of state.calendarEvents) if (ev.date === date)
    items.push({ kind: ev.type, id: ev.id, title: ev.title, amountMinor: ev.amountMinor, date, done: ev.done, source: "event", overdue: false });
  if (state.account.nextPayday === date)
    items.push({ kind: "income", id: "payday", title: "Payday", amountMinor: state.account.payAmountMinor || 0, date, done: false, source: "payday", overdue: false });
  return items;
}

export function upcomingCalendarItems(state, today = todayISO(), horizonDays = 30) {
  const end = addDaysISO(today, horizonDays);
  const items = [];
  const seen = new Set();
  for (let i = 0; i <= horizonDays; i++) {
    const date = addDaysISO(today, i);
    for (const item of calendarItemsForDate(state, date)) {
      const key = `${item.source}:${item.id}:${item.date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (item.date <= end) items.push(item);
    }
  }
  return items.sort((a, b) => a.date.localeCompare(b.date));
}

// Snapshot a year, then clear that year's monthly figures.
// Savings funds, debts and life goals are kept.
export function archiveYear(state, year) {
  const months = yearlyReview(state, year);
  const summary = {
    year: Number(year), archivedAt: new Date().toISOString(),
    incomeMinor: months.reduce((a, m) => a + m.incomeMinor, 0),
    spentMinor: months.reduce((a, m) => a + m.spentMinor + m.billsMinor, 0),
    savedMinor: months.reduce((a, m) => a + m.savedMinor, 0),
    debtPaidMinor: months.reduce((a, m) => a + m.debtMinor, 0),
    months: months.map((m) => ({ month: m.month, incomeMinor: m.incomeMinor, outMinor: m.outMinor, netMinor: m.netMinor })),
  };
  state.yearArchives = (state.yearArchives || []).filter((a) => a.year !== summary.year);
  state.yearArchives.push(summary);
  state.transactions = state.transactions.filter((t) => !t.date.startsWith(String(year)));
  state.monthSnapshots = state.monthSnapshots.filter((m) => !m.month.startsWith(String(year)));
  for (const key of Object.keys(state.monthNotes || {})) {
    if (key.startsWith(String(year))) delete state.monthNotes[key];
  }
  state.bills = state.bills.filter((b) => !(b.paid && b.dueDate.startsWith(String(year))));
  return summary;
}

export function transactionStats(transactions) {
  const count = transactions.length;
  const totalMinor = transactions.reduce((a, t) => a + t.amountMinor, 0);
  // Signed split so history totals reconcile: in, out, and the net.
  let moneyInMinor = 0, moneyOutMinor = 0, inCount = 0, outCount = 0;
  for (const t of transactions) {
    const signed = signedTxMinor(t);
    if (signed > 0) { moneyInMinor += signed; inCount++; }
    else if (signed < 0) { moneyOutMinor += -signed; outCount++; }
  }
  return { count, totalMinor, averageMinor: count ? Math.round(totalMinor / count) : 0,
    moneyInMinor, moneyOutMinor, netMinor: moneyInMinor - moneyOutMinor,
    inCount, outCount,
    averageOutMinor: outCount ? Math.round(moneyOutMinor / outCount) : 0,
    averageInMinor: inCount ? Math.round(moneyInMinor / inCount) : 0 };
}

/* ---------- v4: demo change limit + per-customer spaces ---------- */
// Demo mode gives this many free changes on every fresh page load:
// opening, reloading or opening a new tab always starts again at 15.
// Within that open page, only main-navbar section navigation and
// merely closing/dismissing a popup, sheet or section are free; every other
// trusted button/toggle/control click counts once (including colour
// palette and light/dark/system).
export const DEMO_CHANGE_LIMIT = 15;
export const DEMO_LIMIT_MESSAGE =
  "You have reached the free limit. Kindly purchase from our store to access all features and the whole app.";
export const DEMO_COUNTED_CONTROL_KINDS = [
  "button", "link", "summary", "select", "toggle", "range", "color", "file",
];

const DEMO_CLOSE_ACTIONS = new Set([
  "close-sheet", "close-popup", "close-dialog", "cancel", "dismiss",
  "share-dismiss", "dismiss-backup", "dismiss-catchup", "back", "apply-update",
]);
const DEMO_CLOSE_IDS = new Set(["guide-close", "ob-skip", "recovery-done"]);
const DEMO_DIALOG_CLOSE_LABELS = new Set([
  "×", "x", "close", "cancel", "dismiss", "back", "done", "okay", "ok",
  "got it", "keep looking around",
]);
const DEMO_DISMISS_LABELS = new Set([
  "×", "x", "close", "cancel", "dismiss", "later", "not now",
  "skip for now", "hide entries",
]);
// Actions whose labels can look like dismissal but which change data.
const DEMO_NOT_CLOSE_ACTIONS = new Set(["toggle-event", "close-month"]);

function normalizeDemoLabel(label) {
  return String(label || "").toLowerCase().replace(/[‹›←→]/g, " ")
    .replace(/[^a-z0-9×]+/g, " ").trim().replace(/\s+/g, " ");
}

// True only for a control that merely closes/dismisses a popup, sheet,
// banner, onboarding or open section: ×, Close, Cancel, Dismiss, Back,
// Done, Okay, Got it, Keep looking around, Later, Not now, Skip for now,
// Hide entries, or closing an already-open fold summary. Opening the
// popup/section counts; closing it never does. Data-changing lookalikes
// (calendar "Done", "Close this month") are not close controls.
export function isDemoCloseControl({
  action = "", id = "", label = "", ariaLabel = "", demoFree = "",
  inDialog = false, formMethod = "", className = "",
  isOpenSummary = false,
} = {}) {
  if (["popup-close", "close", "dismiss"].includes(demoFree)) return true;
  if (String(formMethod).toLowerCase() === "dialog") return true;
  if (String(className).split(/\s+/).includes("sheet-close")) return true;
  if (DEMO_NOT_CLOSE_ACTIONS.has(action)) return false;
  if (DEMO_CLOSE_ACTIONS.has(action) || DEMO_CLOSE_IDS.has(id)) return true;
  if (isOpenSummary) return true;
  const labels = [normalizeDemoLabel(label), normalizeDemoLabel(ariaLabel)];
  if (labels.some((l) => l === "back" || l.startsWith("back to "))) return true;
  if (inDialog && labels.some((l) => DEMO_DIALOG_CLOSE_LABELS.has(l))) return true;
  if (labels.some((l) => DEMO_DISMISS_LABELS.has(l))) return true;
  // Done/Okay/Got it outside a dialog only when they are not a data action.
  if (!action && labels.some((l) => ["done", "okay", "ok", "got it"].includes(l))) return true;
  return false;
}

// Pure click decision used by app.js and tests. Typing, scrolling and
// plain text/background clicks are free; programmatic clicks are ignored.
export function demoControlDecision({
  demo = false, used = 0, trusted = true, kind = "none",
  inMainNav = false, inLimitPopup = false, isSkipLink = false,
  isPopupClose = false, isCloseControl = false,
} = {}) {
  if (!demo || !trusted) return "ignore";
  // Merely closing/dismissing never spends a change, even at zero —
  // the visitor must always be able to dismiss a popup.
  if (inMainNav || inLimitPopup || isSkipLink || isPopupClose || isCloseControl) return "free";
  if (!DEMO_COUNTED_CONTROL_KINDS.includes(kind)) return "free";
  return canDemoChange(used) ? "count" : "block";
}

// A click on a modal dialog's backdrop (the dialog element itself,
// outside its box) is the same dismissal as its close button, so it is
// free in the demo too. Clicks inside the box are not backdrop clicks.
export function isDialogBackdropClick({ targetIsDialog = false, x = 0, y = 0, rect = null } = {}) {
  if (!targetIsDialog || !rect) return false;
  return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
}

// A label click and the synthetic click it sends to its checkbox are one
// user action. Separate clicks (including a real double-click) count each.
export function isDuplicateDemoClick(last, controlId, at) {
  return Boolean(last && controlId && last.controlId === controlId &&
    Number.isFinite(at) && Math.abs(at - last.at) <= 10);
}

// The counter is deliberately page-lifetime only (kept in memory by
// app.js, never persisted), so a lower value from an earlier visit can
// never carry into a new page load.
export function demoUsedAtPageLoad() {
  return 0;
}
export function parseDemoUsed(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(DEMO_CHANGE_LIMIT, Math.floor(n));
}
export function demoChangesLeft(used) {
  return Math.max(0, DEMO_CHANGE_LIMIT - parseDemoUsed(used));
}
export function canDemoChange(used) {
  return demoChangesLeft(used) > 0;
}
export function nextDemoUsed(used) {
  return Math.min(DEMO_CHANGE_LIMIT, parseDemoUsed(used) + 1);
}

// A space id names one customer's isolated storage on a device.
// Lowercase letters, numbers and hyphens only, 3-64 characters.
export function sanitizeSpaceId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{2,63}$/.test(id) ? id : null;
}

// Storage names for a space. Different spaces never share a database or keys,
// so one customer's entries can never appear in another customer's space.
export function storageNames(spaceId) {
  const id = sanitizeSpaceId(spaceId);
  if (!id) return { spaceId: null, dbName: "payclear-db", keyPrefix: "payclear:" };
  return { spaceId: id, dbName: `payclear-db-${id}`, keyPrefix: `payclear:${id}:` };
}

// Build a space id from random bytes (the app passes crypto.getRandomValues output).
export function makeSpaceId(bytes) {
  const list = Array.from(bytes || []).slice(0, 12);
  if (list.length < 8) return null;
  return "pc-" + list.map((b) => (b & 0xff).toString(16).padStart(2, "0")).join("");
}

// Personal / demo links, built from the current page address.
export function linkWithParams(baseUrl, params) {
  const base = String(baseUrl || "").split(/[?#]/)[0];
  const query = Object.entries(params || {})
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return query ? `${base}?${query}` : base;
}
export function personalLink(baseUrl, spaceId) {
  const id = sanitizeSpaceId(spaceId);
  return id ? linkWithParams(baseUrl, { space: id }) : linkWithParams(baseUrl, {});
}
export const DEMO_URL = "https://adhdplanner-demo.vercel.app/?demo=1";
export const APP_URL = "https://adhdplanner-app.vercel.app";
export function demoLink(baseUrl) {
  return linkWithParams(baseUrl, { demo: "1" });
}

/* Share-preview origin: when someone previews their own share link from
   the demo, "Back" from the shared view should return to the demo, not
   land on an empty personal space. The copyable share link itself is
   unchanged (recipients are unaffected); only the preview link carries
   a from=demo marker, and the app remembers it for that shared space. */
export function sharePreviewUrl(link, fromDemo) {
  const text = String(link || "");
  if (!fromDemo || !text) return text;
  const hashAt = text.indexOf("#");
  const before = hashAt >= 0 ? text.slice(0, hashAt) : text;
  const hash = hashAt >= 0 ? text.slice(hashAt) : "";
  if (/[?&]from=demo(?:&|$)/.test(before)) return text;
  return `${before}${before.includes("?") ? "&" : "?"}from=demo${hash}`;
}
export function isDemoShareOrigin({ fromParam = "", referrer = "", currentUrl = "" } = {}) {
  if (fromParam === "demo") return true;
  try {
    const ref = new URL(referrer);
    if (ref.searchParams.get("demo") !== "1") return false;
    if (currentUrl && ref.origin !== new URL(currentUrl).origin) return false;
    return true;
  } catch { return false; }
}
export function sharedBackUrl(baseUrl, fromDemo) {
  return fromDemo ? demoLink(baseUrl) : String(baseUrl || "").split(/[?#]/)[0];
}

/* ---------- accounts: credentials in DB, budget data stays local ----------
   Online, ADHD planner 2027 asks for an account (email + password). Only those
   credentials are stored on the server (password hashed). The budget
   itself stays in the user's private local JSON/IndexedDB on their
   device, in a space derived from their account so two accounts on one
   browser never mix. The offline file copy has no login at all, and the
   demo is never gated. */
export function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}
// Strict email validation (format only — this cannot prove a mailbox
// exists; no verification email is sent, recovery code is the way back).
// Shared rules, mirrored in api/auth.js where the server is authority.
const EMAIL_LOCAL_CHARS = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+$/;
const EMAIL_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
// Small, well-known disposable/temporary inbox domains, blocked at
// register only (login/reset stay format-only so nobody is locked out).
const DISPOSABLE_EMAIL_DOMAINS = [
  "mailinator.com", "tempmail.com", "temp-mail.org", "10minutemail.com",
  "guerrillamail.com", "guerrillamailblock.com", "yopmail.com",
  "throwawaymail.com", "getnada.com", "sharklasers.com", "grr.la",
  "dispostable.com", "fakeinbox.com", "maildrop.cc", "trashmail.com",
  "mintemail.com", "mohmal.com", "emailondeck.com", "tempinbox.com",
  "burnermail.io",
];
const EMAIL_DOMAIN_TYPOS = {
  "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gmai.com": "gmail.com",
  "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gmaill.com": "gmail.com",
  "gnail.com": "gmail.com", "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com",
  "hotmail.co": "hotmail.com", "hotmail.con": "hotmail.com", "outlok.com": "outlook.com",
  "outlook.co": "outlook.com", "outlook.con": "outlook.com", "yaho.com": "yahoo.com",
  "yahoo.co": "yahoo.com", "yahoo.con": "yahoo.com", "yhaoo.com": "yahoo.com",
  "iclod.com": "icloud.com", "icloud.co": "icloud.com", "icloud.con": "icloud.com",
  "protonmal.com": "protonmail.com", "live.co": "live.com", "live.con": "live.com",
};
export function emailDomain(email) {
  const e = normalizeEmail(email);
  const at = e.lastIndexOf("@");
  return at > 0 ? e.slice(at + 1) : "";
}
export function isDisposableEmail(email) {
  const d = emailDomain(email);
  return DISPOSABLE_EMAIL_DOMAINS.some((x) => d === x || d.endsWith("." + x));
}
export function emailTypoSuggestion(email) {
  const e = normalizeEmail(email);
  const fixed = EMAIL_DOMAIN_TYPOS[emailDomain(e)];
  return fixed ? e.slice(0, e.lastIndexOf("@") + 1) + fixed : null;
}
// -> { ok, email, reason?, suggestion? } reason: empty|too_long|spaces|
//    format|local|domain|tld|disposable. Disposable only fails when
//    blockDisposable is set (register); typo suggestion never blocks.
export function validateEmail(email, { blockDisposable = false } = {}) {
  const e = normalizeEmail(email);
  const fail = (reason) => ({ ok: false, email: e, reason, suggestion: emailTypoSuggestion(e) });
  if (!e) return fail("empty");
  if (e.length > 254) return fail("too_long");
  if (/\s/.test(e)) return fail("spaces");
  const parts = e.split("@");
  if (parts.length !== 2) return fail("format");
  const [local, domain] = parts;
  if (!local || local.length > 64 || !EMAIL_LOCAL_CHARS.test(local) ||
      local.startsWith(".") || local.endsWith(".") || local.includes("..")) return fail("local");
  if (!domain || domain.length > 253 || domain.includes("..")) return fail("domain");
  const labels = domain.split(".");
  if (labels.length < 2 || labels.some((l) => !l || l.length > 63 || !EMAIL_LABEL.test(l))) return fail("domain");
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return fail("tld");
  if (blockDisposable && isDisposableEmail(e)) return fail("disposable");
  return { ok: true, email: e, suggestion: emailTypoSuggestion(e) };
}
export function isValidEmail(email) {
  return validateEmail(email).ok;
}
// Typo hint for the auth form: display only. Showing the hint (on
// input, on blur, or when the form is redrawn) must NEVER count as
// the user confirming the address — that was the live bug where the
// hint appeared while typing and the first Create-account submit
// still went through.
export function emailTypoHint(email) {
  const e = normalizeEmail(email);
  const suggestion = validateEmail(e).ok ? emailTypoSuggestion(e) : null;
  return { suggestion, show: Boolean(suggestion) };
}
// Submit gate for a likely typo. State: { pausedEmail, confirmReady }.
// First submit of a typo address pauses on the form (no account
// created yet) and records pausedEmail with confirmReady=false; the
// caller arms confirmReady only after that submit has finished
// (next tick), so a duplicate/double submit in the same gesture
// still pauses. A later, separate submit of the same address is the
// user choosing to keep it as typed and is allowed through. Editing
// the address (pausedEmail no longer matches) pauses again.
export function emailTypoGate(email, state = {}) {
  const e = normalizeEmail(email);
  const { suggestion } = emailTypoHint(e);
  const cleared = { pausedEmail: "", confirmReady: false };
  if (!suggestion) return { suggestion: null, show: false, blockSubmit: false, state: cleared };
  const paused = normalizeEmail(state.pausedEmail || "") === e;
  if (paused && state.confirmReady)
    return { suggestion, show: true, blockSubmit: false, state: { pausedEmail: e, confirmReady: true } };
  return { suggestion, show: true, blockSubmit: true,
    state: { pausedEmail: e, confirmReady: false } };
}
export function isValidPassword(password) {
  return typeof password === "string" && password.length >= 8 && password.length <= 200;
}

// Deterministic local space for an account (cyrb53, two seeds -> 16 hex).
// Not a secret: it only separates storage on this device; the login
// session is what proves who you are.
export function accountSpaceId(email) {
  const e = normalizeEmail(email);
  if (!e) return null;
  const hash = (seed) => {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < e.length; i++) {
      const ch = e.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
  };
  return `acct-${hash(0).slice(0, 16)}`;
}

// Decide whether the login gate applies before the app opens.
// "open" = go straight in (offline file, demo, shared-budget link/space).
// "check" = online: ask the server who is logged in, gate if nobody.
// One canonical home for the login cookie. Cookies are host-only, so
// logging in on payclear-phi.vercel.app does NOT carry to
// adhdplanner-app.vercel.app (and vice versa) — tapping a different
// link looked like "it asks for my password every time". Send old
// links to the canonical app domain, and a bare demo-domain link
// (no ?demo=1) into the demo instead of the login gate. Returns the
// URL to go to, or null to stay. Share links are left alone.
export function canonicalAppRedirect(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (url.searchParams.get("s") || /#share=/.test(url.hash)) return null;
  const demo = url.searchParams.get("demo") === "1";
  if (url.hostname === "payclear-phi.vercel.app") {
    url.hostname = demo ? "adhdplanner-demo.vercel.app" : "adhdplanner-app.vercel.app";
    url.protocol = "https:";
    return url.toString();
  }
  if (url.hostname === "adhdplanner-demo.vercel.app" && !demo) {
    url.searchParams.set("demo", "1");
    return url.toString();
  }
  if (url.hostname === "adhdplanner-app.vercel.app" && demo) {
    url.hostname = "adhdplanner-demo.vercel.app";
    return url.toString();
  }
  return null;
}

export function authGateDecision({ protocol = "", demo = false, sharedSpace = false, shareLink = false } = {}) {
  if (!/^https?:$/.test(protocol)) return "open"; // offline file copy: no login scene
  if (demo) return "open"; // Etsy demo stays open, clearly labelled
  if (sharedSpace || shareLink) return "open"; // recipient viewing a shared snapshot
  return "check";
}

/* ---------- v5: comparison-gap fixes ---------- */

// Envelopes headline: expected income minus everything budgeted.
export function remainingToBudget(state, monthPrefix = todayISO().slice(0, 7)) {
  const expectedMinor = (state.incomeSources || []).reduce((a, s) => a + (s.expectedMinor || 0), 0);
  const receivedMinor = (state.incomeSources || []).reduce(
    (a, s) => a + incomeReceivedForSource(state, s.id, monthPrefix), 0);
  const budgetedMinor = state.categories.reduce((a, c) => a + (c.limitMinor || 0), 0);
  const plannedMinor = state.categories.reduce((a, c) => a + rolledLimit(state, c, monthPrefix), 0);
  return { expectedMinor, receivedMinor, budgetedMinor, plannedMinor,
    rolloverMinor: Math.max(0, plannedMinor - budgetedMinor),
    remainingMinor: expectedMinor - budgetedMinor };
}

// Savings pace: monthly amount needed for the target date, plus whether
// contributions in the last 30 days are keeping up with that pace.
export function savingsPace(state, goal, today = todayISO()) {
  const need = neededPerMonth(goal, today);
  const since = addDaysISO(today, -30);
  const contributedMinor = state.transactions
    .filter((t) => t.type === "savings" && t.goalId === goal.id && t.date > since && t.date <= today)
    .reduce((a, t) => a + t.amountMinor, 0);
  const done = need.leftMinor === 0;
  return {
    ...need,
    contributedMinor,
    done,
    onTrack: done ? true : need.perMonthMinor === null ? null : contributedMinor >= need.perMonthMinor,
  };
}

// Debt totals + payments already logged.
export function debtSummary(state) {
  const active = state.debts.filter((d) => d.balanceMinor > 0);
  const payments = state.transactions.filter((t) => t.type === "debt");
  return {
    totalMinor: active.reduce((a, d) => a + d.balanceMinor, 0),
    minimumsMinor: active.reduce((a, d) => a + Math.min(d.minimumMinor || 0, d.balanceMinor), 0),
    activeCount: active.length,
    paymentsCount: payments.length,
    paymentsTotalMinor: payments.reduce((a, t) => a + t.amountMinor, 0),
    lastPaymentDate: payments.length ? payments.map((t) => t.date).sort().at(-1) : null,
    weightedApr: (() => { const tot = active.reduce((a, d) => a + d.balanceMinor, 0);
      return tot > 0 ? Math.round(active.reduce((a, d) => a + d.balanceMinor * (d.apr || 0), 0) / tot * 10) / 10 : 0; })(),
  };
}

function addMonthsISO(iso, months) {
  const d = new Date(`${iso}T12:00:00`);
  const day = d.getDate();
  d.setMonth(d.getMonth() + months, 1);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return todayISO(d);
}

// Extra-monthly-payment simulator: interest and time saved vs minimums only.
export function debtExtraSimulation(debts, strategy = "interest", extraMinor = 0, today = todayISO()) {
  const base = debtProjection(debts, strategy, 0);
  const boosted = debtProjection(debts, strategy, Math.max(0, extraMinor || 0));
  return {
    base, boosted, extraMinor: Math.max(0, extraMinor || 0),
    interestSavedMinor: Math.max(0, base.totalInterestMinor - boosted.totalInterestMinor),
    monthsSaved: base.months !== null && boosted.months !== null ? Math.max(0, base.months - boosted.months) : null,
    payoffDate: boosted.months === null ? null : addMonthsISO(today, boosted.months),
    basePayoffDate: base.months === null ? null : addMonthsISO(today, base.months),
  };
}

// Rough payoff date for one debt paying only its minimum each month.
export function debtPayoffEstimate(debt, today = todayISO()) {
  let balance = debt.balanceMinor || 0;
  const min = debt.minimumMinor || 0;
  if (balance <= 0) return { months: 0, payoffDate: today };
  if (min <= 0) return { months: null, payoffDate: null };
  let months = 0;
  while (balance > 0 && months < 600) {
    balance += Math.round(balance * ((debt.apr || 0) / 100 / 12));
    balance -= Math.min(min, balance);
    months++;
    if (months > 12 && min <= Math.round(balance * ((debt.apr || 0) / 100 / 12))) return { months: null, payoffDate: null };
  }
  return balance <= 0 ? { months, payoffDate: addMonthsISO(today, months) } : { months: null, payoffDate: null };
}

// Calendar month totals: scheduled outgoings/income, split by week row.
export function calendarMonthTotals(state, monthPrefix) {
  const [year, monthIdx] = [Number(monthPrefix.slice(0, 4)), Number(monthPrefix.slice(5, 7)) - 1];
  const weeks = calendarGrid(year, monthIdx).map((week, i) => {
    let outMinor = 0, incomeMinor = 0, count = 0;
    for (const cell of week) {
      if (!cell.inMonth) continue;
      for (const item of calendarItemsForDate(state, cell.date)) {
        count++;
        if (item.kind === "note") count--;
        else if (item.kind === "income") incomeMinor += item.amountMinor || 0;
        else outMinor += item.amountMinor || 0;
      }
    }
    return { week: i + 1, outMinor, incomeMinor, count };
  });
  // Actual money that moved this month (history), beside the scheduled plan.
  let actualInMinor = 0, actualOutMinor = 0, actualCount = 0;
  for (const tx of state.transactions) {
    if (!tx.date.startsWith(monthPrefix)) continue;
    actualCount++;
    const signed = signedTxMinor(tx);
    if (signed > 0) actualInMinor += signed; else actualOutMinor += -signed;
  }
  return {
    month: monthPrefix,
    scheduledOutMinor: weeks.reduce((a, w) => a + w.outMinor, 0),
    scheduledIncomeMinor: weeks.reduce((a, w) => a + w.incomeMinor, 0),
    count: weeks.reduce((a, w) => a + w.count, 0),
    actualInMinor, actualOutMinor,
    actualLeftMinor: actualInMinor - actualOutMinor, actualCount,
    weeks,
  };
}

// Yearly highlights: year-to-date saved/debt and the best month by net.
export function yearlyHighlights(state, year, today = todayISO()) {
  const months = yearlyReview(state, year);
  const active = months.filter((m) => m.incomeMinor || m.outMinor || m.untrackedMinor);
  // A partial current month always looks artificially good (income in,
  // most spending not yet), so "best month" only considers full months.
  const full = active.filter((m) => m.month !== today.slice(0, 7));
  const pool = full.length ? full : active;
  const best = pool.length ? pool.reduce((a, m) => (m.netMinor > a.netMinor ? m : a)) : null;
  return {
    savedMinor: months.reduce((a, m) => a + m.savedMinor, 0),
    debtPaidMinor: months.reduce((a, m) => a + m.debtMinor, 0),
    incomeMinor: months.reduce((a, m) => a + m.incomeMinor, 0),
    netMinor: months.reduce((a, m) => a + m.netMinor, 0),
    activeMonths: active.length,
    bestMonth: best ? { month: best.month, netMinor: best.netMinor } : null,
  };
}

// Next few paydays from the current one, for setup preview.
export function nextPaydays(state, count = 3) {
  const out = [];
  let date = state.account.nextPayday;
  for (let i = 0; i < count && date; i++) {
    out.push(date);
    const next = nextPaydayAfter(date, state.settings.payFrequency);
    if (!next || next === date) break;
    date = next;
  }
  return out;
}

// Guided-setup checklist state. Each step is done when the user has put
// something real there; nothing here blocks using the app.
export function setupProgress(state) {
  const steps = [
    { id: "name", label: "Your name (optional)", done: Boolean(String(state.settings.name || "").trim()) },
    { id: "income", label: "Income and pay schedule", done: (state.account.payAmountMinor || 0) > 0 || state.incomeSources.length > 0 },
    { id: "balance", label: "Current balance", done: (state.account.balanceMinor || 0) !== 0 || (state.account.startingBalanceMinor || 0) !== 0 },
    { id: "bills", label: "Bills due before payday", done: state.bills.length > 0 },
    { id: "categories", label: "Category envelopes", done: state.categories.some((c) => (c.limitMinor || 0) > 0) },
    { id: "savings", label: "A savings fund", done: state.goals.length > 0 },
    { id: "debt", label: "Debts and minimums", done: state.debts.length > 0 },
    { id: "goals", label: "An everyday goal", done: state.lifeGoals.length > 0 },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return { steps, doneCount, total: steps.length, percent: Math.round((doneCount / steps.length) * 100) };
}

// Everyday goals with an optional money side.
export function lifeGoalMoney(goal, today = todayISO()) {
  const targetMinor = goal.targetMinor || 0;
  const savedMinor = goal.savedMinor || 0;
  const monthlyMinor = goal.monthlyContributionMinor || 0;
  if (!targetMinor) return { hasMoney: false, targetMinor, savedMinor, monthlyMinor, leftMinor: 0, neededMonthlyMinor: null };
  const leftMinor = Math.max(0, targetMinor - savedMinor);
  let neededMonthlyMinor = null;
  if (leftMinor === 0) neededMonthlyMinor = 0;
  else if (goal.targetDate) {
    const months = Math.max(1, Math.ceil(daysBetween(today, goal.targetDate) / 30));
    neededMonthlyMinor = Math.ceil(leftMinor / months);
  }
  return { hasMoney: true, targetMinor, savedMinor, monthlyMinor, leftMinor, neededMonthlyMinor,
    percent: Math.min(100, Math.round((savedMinor / targetMinor) * 100)) };
}

export function lifeGoalMonthlyTotal(state) {
  return state.lifeGoals
    .filter((g) => g.status !== "done")
    .reduce((a, g) => a + (g.monthlyContributionMinor || 0), 0);
}

/* ---------- share access: snapshot link, no server ----------
   A share link carries a compressed snapshot of the budget in the URL
   fragment (#share=...). Fragments are never sent to a server. It is a
   snapshot, not live sync: new changes need a new link. A checksum makes
   truncated/corrupted links fail kindly instead of loading half a budget. */
export const SHARE_LINK_MAX = 8000; // beyond this, messaging apps may cut the link

const SENSITIVE_KEY = /bank|password|passwd|pin|iban|swift|routing|cardnumber|card_number|accountnumber|account_number|secret|token/i;
function stripSensitive(value) {
  if (Array.isArray(value)) return value.map(stripSensitive);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(k)) continue;
      out[k] = stripSensitive(v);
    }
    return out;
  }
  return value;
}

// The state that goes into a share link: normalized, demo flag off, and
// anything sensitive-looking removed. ADHD planner 2027 never holds bank details,
// but strip defensively so a share can never carry them.
export function shareableState(state) {
  const clean = parseBackup(JSON.stringify({ state: stripSensitive(state) }));
  clean.onboarded = true;
  clean.settings.demo = false;
  clean.settings.etsyLink = "";
  clean.settings.lastBackupAt = null;
  return clean;
}

function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (const b of bytes) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

// Small LZ77 compressor (pure JS, same in browser and Node tests).
// Token stream: control <128 = literal run of control+1 bytes;
// control >=128 = match of control-128+3 bytes, then 2-byte offset-1.
function lzCompress(input) {
  const out = [];
  const table = new Map(); // 3-byte key -> last position
  let literals = [];
  const flush = () => {
    while (literals.length) {
      const run = literals.splice(0, 128);
      out.push(run.length - 1, ...run);
    }
  };
  let i = 0;
  while (i < input.length) {
    let bestLen = 0, bestOff = 0;
    if (i + 2 < input.length) {
      const key = (input[i] << 16) | (input[i + 1] << 8) | input[i + 2];
      const cand = table.get(key);
      table.set(key, i);
      if (cand !== undefined && i - cand <= 65535) {
        let len = 0;
        while (i + len < input.length && len < 130 && input[cand + len] === input[i + len]) len++;
        if (len >= 4) { bestLen = len; bestOff = i - cand; }
      }
    }
    if (bestLen) {
      flush();
      out.push(128 + bestLen - 3, (bestOff - 1) >> 8, (bestOff - 1) & 0xff);
      // Index positions inside the match so later matches stay good.
      for (let j = i + 1; j < Math.min(i + bestLen, input.length - 2); j++) {
        table.set((input[j] << 16) | (input[j + 1] << 8) | input[j + 2], j);
      }
      i += bestLen;
    } else {
      literals.push(input[i]);
      i++;
      if (literals.length === 128) flush();
    }
  }
  flush();
  return Uint8Array.from(out);
}
function lzDecompress(input) {
  const out = [];
  let i = 0;
  while (i < input.length) {
    const control = input[i++];
    if (control < 128) {
      const len = control + 1;
      if (i + len > input.length) throw new Error("bad share data");
      for (let j = 0; j < len; j++) out.push(input[i++]);
    } else {
      const len = control - 128 + 3;
      if (i + 2 > input.length) throw new Error("bad share data");
      const off = ((input[i] << 8) | input[i + 1]) + 1;
      i += 2;
      if (off > out.length) throw new Error("bad share data");
      for (let j = 0; j < len; j++) out.push(out[out.length - off]);
    }
    if (out.length > 2000000) throw new Error("bad share data");
  }
  return Uint8Array.from(out);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
function bytesToB64url(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    s += B64[a >> 2] + B64[((a & 3) << 4) | ((b || 0) >> 4)];
    if (b !== undefined) s += B64[((b & 15) << 2) | ((c || 0) >> 6)];
    if (c !== undefined) s += B64[c & 63];
  }
  return s;
}
function b64urlToBytes(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error("bad share data");
  const out = [];
  let acc = 0, bits = 0;
  for (const ch of text) {
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
  }
  return Uint8Array.from(out);
}

export function encodeShare(state, sharedOn = todayISO()) {
  const payload = { app: "PayClear", kind: "share", v: 1, sharedOn, state: shareableState(state) };
  const raw = new TextEncoder().encode(JSON.stringify(payload));
  const body = bytesToB64url(lzCompress(raw));
  return `1.${body}.${fnv1a(raw)}`;
}

export function decodeShare(text) {
  try {
    const parts = String(text || "").trim().split(".");
    if (parts.length !== 3 || parts[0] !== "1" || !/^[0-9a-f]{8}$/.test(parts[2])) {
      throw new Error("bad share data");
    }
    const raw = lzDecompress(b64urlToBytes(parts[1]));
    if (fnv1a(raw) !== parts[2]) throw new Error("bad share data");
    const payload = JSON.parse(new TextDecoder().decode(raw));
    if (!payload || payload.app !== "PayClear" || payload.kind !== "share" || !payload.state) {
      throw new Error("bad share data");
    }
    return { state: shareableState(payload.state), sharedOn: payload.sharedOn || null, checksum: parts[2] };
  } catch {
    throw new Error("This share link looks incomplete or damaged. Ask the person who sent it to create a fresh link — nothing on your device was changed.");
  }
}

export function shareLink(baseUrl, state, sharedOn = todayISO()) {
  const base = String(baseUrl || "").split(/[?#]/)[0];
  return `${base}#share=${encodeShare(state, sharedOn)}`;
}

/* ---------- short share links (optional backend) ----------
   With the Vercel function in api/share.js + a KV store connected, the
   snapshot is stored server-side for 30 days under a short random id and
   the link is just ?s=<id>. Without that setup the app falls back to the
   private long link above, which never leaves the device. */
export const SHORT_SHARE_ID_PATTERN = /^[A-Za-z0-9]{8}$/;
export function isValidShortShareId(id) {
  return typeof id === "string" && SHORT_SHARE_ID_PATTERN.test(id);
}
export function isValidSharePayload(data) {
  return typeof data === "string" && data.length <= 200000
    && /^1\.[A-Za-z0-9_-]+\.[0-9a-f]{8}$/.test(data);
}
export function shortShareLink(baseUrl, id) {
  if (!isValidShortShareId(id)) return "";
  const base = String(baseUrl || "").split(/[?#]/)[0];
  return `${base}?s=${id}`;
}

// Plain-text summary for messaging apps. Read-only; no link, no bank details.
export function shareSummaryText(state, today = todayISO()) {
  const cur = state.settings.currency;
  const fmt = (m) => formatMoney(m, cur);
  const r = computeSafe(state, today);
  const bills = state.bills.filter((b) => !b.paid)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 3);
  const saved = state.goals.reduce((a, g) => a + (g.savedMinor || 0), 0);
  const savedTarget = state.goals.reduce((a, g) => a + (g.targetMinor || 0), 0);
  const debt = debtSummary(state);
  const name = (state.settings.name || "").trim();
  const lines = [
    `My ADHD planner 2027 budget${name ? ` (${name})` : ""} — ${today}`,
    r.isNegative
      ? `Safe to spend until payday: short by ${fmt(r.shortfallMinor)} (needs a look together)`
      : `Safe to spend until payday: ${fmt(r.safeMinor)} (about ${fmt(r.perDayMinor)} a day, ${r.days} days)`,
    `Next payday: ${state.account.nextPayday}`,
    bills.length
      ? `Coming bills: ${bills.map((b) => `${b.name} ${fmt(b.amountMinor)} on ${b.dueDate}`).join("; ")}`
      : "Coming bills: none unpaid",
    `Savings: ${fmt(saved)}${savedTarget ? ` of ${fmt(savedTarget)} target` : ""}`,
    debt.totalMinor > 0
      ? `Debt: ${fmt(debt.totalMinor)} left, minimums ${fmt(debt.minimumsMinor)} a month`
      : "Debt: none",
    "Shared from ADHD planner 2027. Budget numbers only — no bank details.",
  ];
  return lines.join("\n");
}
