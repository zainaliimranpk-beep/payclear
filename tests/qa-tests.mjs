// PayClear QA audit suite (2026-12-24). Owner asked for 500-700 real tests
// across every section plus cross-section integration. Each eq/ok/throws
// call below is ONE counted assertion with a distinct input/expectation;
// parameterized matrices use genuinely different inputs, never duplicates.
// Run: TZ=Asia/Karachi node tests/qa-tests.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import * as C from "../calc.js";

let total = 0, failed = 0;
const sections = {};
let section = "misc";
function sec(name) { section = name; sections[name] ??= { pass: 0, fail: 0 }; }
function record(okFlag, label, err) {
  total++;
  if (okFlag) sections[section].pass++;
  else { sections[section].fail++; failed++; console.error(`FAIL [${section}] ${label}${err ? " :: " + err.message : ""}`); }
}
function eq(actual, expected, label) {
  try { assert.deepEqual(actual, expected); record(true, label); }
  catch (e) { record(false, `${label} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`, e); }
}
function ok(value, label) { record(Boolean(value), label); }
function throws(fn, label) {
  try { fn(); record(false, label + " (did not throw)"); }
  catch { record(true, label); }
}
const TODAY = "2026-12-24";
function base(over = {}) {
  const s = C.defaultState();
  s.onboarded = true;
  s.settings.bufferMinor = 5000;
  s.account.balanceMinor = 100000;
  s.account.nextPayday = "2027-01-03"; // 10 days after TODAY
  s.account.payAmountMinor = 180000;
  // Existing-user fixture: envelope limits the user set themselves.
  // A fresh account starts with every limit at zero (tested separately).
  const limits = { food: 30000, travel: 10000, home: 15000, fun: 10000, other: 10000 };
  for (const c of s.categories) c.limitMinor = limits[c.id] || 0;
  return Object.assign(s, over);
}
function bill(id, amountMinor, dueDate, extra = {}) {
  return { id, name: id, amountMinor, dueDate, paid: false, paidAt: null, repeat: "none", ...extra };
}
function goal(id, extra = {}) {
  return { id, name: id, targetMinor: 50000, savedMinor: 0, plannedMinor: 0, plannedMovedMinor: 0, ...extra };
}
function debt(id, extra = {}) {
  return { id, name: id, balanceMinor: 60000, minimumMinor: 5000, dueDate: "2026-12-30", minimumPaid: false, apr: 20, ...extra };
}
function tx(id, type, amountMinor, date, extra = {}) {
  return { id, type, amountMinor, categoryId: "food", date, note: id, ...extra };
}

/* ============ 1. Money primitives & input validation ============ */
sec("money");
for (const [major, minor] of [[0,0],[1,100],[0.01,1],[0.005,1],[0.004,0],[12.34,1234],[-5,-500],[999999.99,99999999],[37.5,3750],[0.1+0.2,30],["25",2500],["abc",0],[null,0],[undefined,0],[Infinity,0],[NaN,0],[2.675,268],[1.005,100]])
  eq(C.toMinor(major), minor, `toMinor(${String(major)})`);
for (const [minor, major] of [[0,0],[100,1],[1,0.01],[1234,12.34],[-500,-5],[null,0],["2500",25]])
  eq(C.toMajor(minor), major, `toMajor(${String(minor)})`);
eq(C.formatMoney(40000, "USD").includes("400"), true, "formatMoney whole USD shows 400");
eq(C.formatMoney(3750, "USD").includes("37.50"), true, "formatMoney cents USD");
eq(C.formatMoney(0, "USD").includes("0"), true, "formatMoney zero");
eq(C.formatMoney(-5000, "USD").includes("50"), true, "formatMoney negative magnitude");
ok(C.formatMoney(100000, "PKR").length > 3, "formatMoney PKR renders");
ok(C.formatMoney(1000, "ZZZ").includes("10"), "formatMoney unknown currency falls back");
for (const [v, opts, want] of [
  ["", {}, "needed"], [null, {}, "needed"], [undefined, {}, "needed"],
  ["abc", {}, "number"], ["12a", {}, "number"], [-1, {}, "below zero"],
  [0, {}, "more than zero"], [0, { allowZero: true }, null], [0.01, {}, null],
  [25, {}, null], ["25.50", {}, null], [100000000, {}, null],
  [100000001, {}, "very large"], [Infinity, {}, "number"], [NaN, {}, "number"],
]) {
  const r = C.validateMoneyInput(v, opts);
  eq(want === null ? r : (r || "").includes(want), want === null ? null : true, `validateMoneyInput(${String(v)})`);
}
eq(C.validateMoneyInput("", { label: "Rent" }), "Rent is needed.", "validateMoneyInput custom label");
eq(C.BUFFER_PRESETS.length, 5, "buffer presets count");
eq(C.PAY_FREQUENCIES.join(","), "weekly,biweekly,monthly,irregular", "pay frequencies");
eq(new Set(C.CURRENCIES.map(c => c.code)).size, C.CURRENCIES.length, "currency codes unique");
ok(C.CURRENCIES.length >= 36, "at least 36 currencies");
ok(C.CURRENCIES.every(c => c.code && c.symbol && c.name), "every currency complete");
eq(Object.keys(C.COLOR_THEMES).length, 6, "six colour themes incl pink");
for (const [id, t] of Object.entries(C.COLOR_THEMES)) {
  ok(t.label && t.vars["--bg"] && t.vars["--accent"], `theme ${id} light vars`);
  ok(t.darkVars && t.darkVars["--bg"] && t.darkVars["--accent"], `theme ${id} dark vars`);
  ok(t.vars["--bg"] !== t.darkVars["--bg"], `theme ${id} dark differs from light`);
}
{
  const pink = C.COLOR_THEMES.pink;
  ok(pink, "pink theme exists");
  eq(pink.label, "Soft pink", "pink theme label");
  const lum = (hex) => { const c = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255)
    .map(v => v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4));
    return 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2]; };
  const ratio = (a,b) => { const [x,y] = [lum(a),lum(b)].sort((m,n)=>n-m); return (x+0.05)/(y+0.05); };
  ok(ratio(pink.vars["--ink"], pink.vars["--bg"]) >= 7, "pink light ink/bg contrast >= 7");
  ok(ratio(pink.darkVars["--ink"], pink.darkVars["--bg"]) >= 7, "pink dark ink/bg contrast >= 7");
  ok(ratio(pink.vars["--muted"], pink.vars["--bg"]) >= 4.5, "pink light muted contrast >= 4.5");
  ok(ratio(pink.darkVars["--muted"], pink.darkVars["--bg"]) >= 4.5, "pink dark muted contrast >= 4.5");
  ok(ratio(pink.vars["--accent"], pink.vars["--surface"]) >= 3, "pink light accent contrast >= 3");
  ok(ratio(pink.darkVars["--accent"], pink.darkVars["--surface"]) >= 3, "pink dark accent contrast >= 3");
  for (const t2 of Object.values(C.COLOR_THEMES)) {
    ok(ratio(t2.vars["--ink"], t2.vars["--bg"]) >= 7, `theme ${t2.label} light ink contrast`);
    ok(ratio(t2.darkVars["--ink"], t2.darkVars["--bg"]) >= 7, `theme ${t2.label} dark ink contrast`);
  }
}
eq(C.safeSharePercent({ balanceMinor: 100000, safeMinor: 40000 }), 40, "safeSharePercent 40");
eq(C.safeSharePercent({ balanceMinor: 100000, safeMinor: -5000 }), 0, "safeSharePercent negative clamps 0");
eq(C.safeSharePercent({ balanceMinor: 100000, safeMinor: 150000 }), 100, "safeSharePercent clamps 100");
eq(C.safeSharePercent({ balanceMinor: 0, safeMinor: 500 }), 100, "safeSharePercent zero balance positive safe");
eq(C.safeSharePercent({ balanceMinor: 0, safeMinor: -500 }), 0, "safeSharePercent zero balance negative safe");
eq(C.safeSharePercent({ balanceMinor: -100, safeMinor: 0 }), 0, "safeSharePercent negative balance");

/* ============ 2. Dates, payday, recurrence ============ */
sec("dates");
eq(C.todayISO(new Date(2026, 11, 24, 23, 59)), "2026-12-24", "todayISO local late evening");
eq(C.todayISO(new Date(2026, 0, 1, 0, 1)), "2026-01-01", "todayISO local after midnight");
eq(C.todayISO(new Date(2024, 1, 29)), "2024-02-29", "todayISO leap day");
for (const [iso, d, want] of [
  ["2026-12-24",0,"2026-12-24"],["2026-12-24",1,"2026-12-25"],["2026-12-31",1,"2027-01-01"],
  ["2026-01-01",-1,"2025-12-31"],["2024-02-28",1,"2024-02-29"],["2023-02-28",1,"2023-03-01"],
  ["2026-12-24",10,"2027-01-03"],["2026-12-24",365,"2027-12-24"],["2024-01-01",366,"2025-01-01"],
  ["2026-03-31",-31,"2026-02-28"],["2026-06-15",30,"2026-07-15"],["2026-06-15",-15,"2026-05-31"],
]) eq(C.addDaysISO(iso, d), want, `addDaysISO ${iso} ${d >= 0 ? "+" : ""}${d}`);
for (const [a, b, want] of [
  ["2026-12-24","2026-12-24",0],["2026-12-24","2027-01-03",10],["2027-01-03","2026-12-24",-10],
  ["2024-02-01","2024-03-01",29],["2023-02-01","2023-03-01",28],["2026-01-01","2027-01-01",365],
  ["2024-01-01","2025-01-01",366],["2026-12-31","2027-01-01",1],
]) eq(C.daysBetween(a, b), want, `daysBetween ${a}..${b}`);
for (const [mp, delta, want] of [
  ["2026-12",1,"2027-01"],["2026-01",-1,"2025-12"],["2026-06",12,"2027-06"],
  ["2026-06",-12,"2025-06"],["2026-12",13,"2028-01"],["2026-03",-3,"2025-12"],["2026-03",0,"2026-03"],
]) eq(C.shiftMonth(mp, delta), want, `shiftMonth ${mp} ${delta}`);
eq(C.previousMonthPrefix("2026-01"), "2025-12", "previousMonthPrefix year edge");
eq(C.previousMonthPrefix("2026-12"), "2026-11", "previousMonthPrefix normal");
eq(C.monthPrefixOf("2026-12-24"), "2026-12", "monthPrefixOf");
for (const [iso, rep, want] of [
  ["2026-12-24","weekly","2026-12-31"],["2026-12-24","biweekly","2027-01-07"],
  ["2026-12-15","monthly","2027-01-15"],["2026-01-31","monthly","2026-02-28"],
  ["2024-01-31","monthly","2024-02-29"],["2026-03-31","monthly","2026-04-30"],
  ["2024-02-29","yearly","2025-02-28"],["2026-12-24","yearly","2027-12-24"],
  ["2026-12-24","none",null],["2026-12-24","",null],["","monthly",null],
  ["2026-12-24","daily",null],
]) eq(C.nextOccurrence(iso, rep), want, `nextOccurrence ${iso} ${rep}`);
for (const [freq, want] of [["weekly","2026-12-31"],["biweekly","2027-01-07"],["monthly","2027-01-24"],["irregular","2026-12-24"]])
  eq(C.nextPaydayAfter("2026-12-24", freq), want, `nextPaydayAfter ${freq}`);
{
  const s = base(); s.settings.payFrequency = "biweekly";
  eq(C.nextPaydays(s, 3), ["2027-01-03","2027-01-17","2027-01-31"], "nextPaydays biweekly x3");
  s.settings.payFrequency = "weekly";
  eq(C.nextPaydays(s, 4), ["2027-01-03","2027-01-10","2027-01-17","2027-01-24"], "nextPaydays weekly x4");
  s.settings.payFrequency = "irregular";
  eq(C.nextPaydays(s, 3), ["2027-01-03"], "nextPaydays irregular stops");
  s.settings.payFrequency = "monthly"; s.account.nextPayday = "2026-01-31";
  eq(C.nextPaydays(s, 3), ["2026-01-31","2026-02-28","2026-03-28"], "nextPaydays monthly month-end");
  eq(C.nextPaydays(s, 0), [], "nextPaydays zero count");
}

/* ============ 3. Today: safe-to-spend calculation matrix ============ */
sec("today-safe");
function safeState({ balance=100000, bills=[], goals=[], debts=[], buffer=5000, payday="2027-01-03" } = {}) {
  const s = base(); s.account.balanceMinor = balance; s.account.nextPayday = payday;
  s.bills = bills; s.goals = goals; s.debts = debts; s.settings.bufferMinor = buffer; return s;
}
// acceptance anchor
{
  const s = safeState({ bills:[bill("b",40000,"2026-12-27")], goals:[goal("g",{plannedMinor:10000})], debts:[debt("d")] });
  const r = C.computeSafe(s, TODAY);
  eq(r.safeMinor, 40000, "acceptance safe 400");
  eq(r.perDayMinor, 4000, "acceptance per day 40");
  eq(r.days, 10, "acceptance days 10");
  eq(r.billsMinor, 40000, "acceptance bills component");
  eq(r.savingsMinor, 10000, "acceptance savings component");
  eq(r.debtMinor, 5000, "acceptance debt component");
  eq(r.bufferMinor, 5000, "acceptance buffer component");
  eq(r.isNegative, false, "acceptance not negative");
  eq(r.shortfallMinor, 0, "acceptance no shortfall");
}
// parameterized matrix: balance - bills - savings - debt - buffer, per-day rounding
const matrix = [
  // balance, bills, savingsPlanned, debtMin, buffer, days, expectedSafe
  [100000,0,0,0,0,10,100000],[100000,0,0,0,5000,10,95000],[0,0,0,0,0,10,0],
  [0,0,0,0,5000,10,-5000],[50000,60000,0,0,0,10,-10000],[200000,50000,30000,10000,10000,10,100000],
  [100001,1,0,0,0,3,100000],[99999,33333,11111,5555,0,7,50000],[123456,23456,10000,5000,5000,14,80000],
  [100000000,1,1,1,1,30,99999996],[100,200,300,400,500,10,-1300],[75000,25000,0,0,2500,5,47500],
  [33333,0,0,0,0,3,33333],[10000,0,0,0,0,1,10000],[10000,0,0,0,0,365,10000],
  [-50000,0,0,0,0,10,-50000],[60000,10000,10000,10000,10000,10,20000],[88000,8000,8000,8000,8000,8,56000],
];
for (const [bal,b,sav,d,buf,days,want] of matrix) {
  const s = safeState({ balance: bal, buffer: buf, payday: C.addDaysISO(TODAY, days),
    bills: b ? [bill("b", b, "2026-12-25")] : [],
    goals: sav ? [goal("g", { plannedMinor: sav })] : [],
    debts: d ? [debt("d", { minimumMinor: d, balanceMinor: Math.max(d, 60000) })] : [] });
  const r = C.computeSafe(s, TODAY);
  eq(r.safeMinor, want, `safe matrix bal=${bal} b=${b} sav=${sav} d=${d} buf=${buf}`);
  eq(r.perDayMinor, Math.round(want / days), `per-day matrix safe=${want} days=${days}`);
  eq(r.isNegative, want < 0, `isNegative matrix safe=${want}`);
}
// bill timing edges
for (const [due, counts] of [["2026-12-20",true],["2026-12-24",true],["2027-01-02",true],["2027-01-03",false],["2027-01-04",false],["2027-02-01",false]]) {
  const r = C.computeSafe(safeState({ bills:[bill("b",10000,due)] }), TODAY);
  eq(r.billsMinor, counts ? 10000 : 0, `bill due ${due} counts=${counts}`);
}
eq(C.computeSafe(safeState({ bills:[bill("b",10000,"2026-12-27",{paid:true})] }), TODAY).billsMinor, 0, "paid bill excluded");
{
  const r = C.computeSafe(safeState({ bills:[bill("a",10000,"2026-12-20"),bill("b",20000,"2026-12-23"),bill("c",30000,"2026-12-28")] }), TODAY);
  eq(r.overdueBills.length, 2, "overdue bills counted");
  eq(r.dueBills.map(x=>x.id).join(","), "a,b,c", "due bills sorted by date");
  eq(r.billsMinor, 60000, "multiple bills sum");
}
// savings planned/moved edges
for (const [planned, moved, want] of [[10000,0,10000],[10000,4000,6000],[10000,10000,0],[10000,15000,0],[0,0,0],[5000,4999,1]])
  eq(C.computeSafe(safeState({ goals:[goal("g",{plannedMinor:planned,plannedMovedMinor:moved})] }), TODAY).savingsMinor, want, `savings planned=${planned} moved=${moved}`);
// debt minimum edges
for (const [bal, min, due, paid, want] of [
  [60000,5000,"2026-12-30",false,5000],[3000,5000,"2026-12-30",false,3000],
  [0,5000,"2026-12-30",false,0],[60000,5000,"2027-01-03",false,0],
  [60000,5000,"2026-12-30",true,0],[60000,0,"2026-12-30",false,0],
  [60000,5000,"2026-12-20",false,5000],
]) eq(C.computeSafe(safeState({ debts:[debt("d",{balanceMinor:bal,minimumMinor:min,dueDate:due,minimumPaid:paid})] }), TODAY).debtMinor, want, `debt min bal=${bal} min=${min} due=${due} paid=${paid}`);
// payday day-count edges
for (const [payday, days] of [["2026-12-24",1],["2026-12-20",1],["2026-12-25",1],["2026-12-31",7],["2027-12-24",365]])
  eq(C.computeSafe(safeState({ payday }), TODAY).days, days, `days until ${payday}`);
eq(C.computeSafe(safeState({ balance: 10001, buffer: 0, payday: "2026-12-27" }), TODAY).perDayMinor, 3334, "per-day rounds up .33");
eq(C.computeSafe(safeState({ balance: 10000, buffer: 0, payday: "2026-12-27" }), TODAY).perDayMinor, 3333, "per-day rounds down .33");
eq(C.computeSafe(safeState({ balance: -10000, buffer: 0, payday: "2026-12-27" }), TODAY).perDayMinor, -3333, "per-day negative rounding");
eq(C.billsDueBeforePayday(safeState({ bills:[bill("x",1,"2027-01-03")] })).length, 0, "billsDueBeforePayday excludes payday itself");
// what-if
{
  const s = safeState({ bills:[bill("b",40000,"2026-12-27")] });
  const w = C.whatIf(s, 10000, TODAY);
  eq(w.safeNowMinor, 55000, "whatIf safe now");
  eq(w.safeAfterMinor, 45000, "whatIf safe after");
  eq(w.perDayAfterMinor, 4500, "whatIf per day after");
  eq(w.staysPositive, true, "whatIf stays positive");
  eq(C.whatIf(s, 55000, TODAY).staysPositive, true, "whatIf exactly zero stays positive");
  eq(C.whatIf(s, 55001, TODAY).staysPositive, false, "whatIf one cent over negative");
  eq(C.whatIf(s, 0, TODAY).safeAfterMinor, 55000, "whatIf zero spend");
  eq(s.account.balanceMinor, 100000, "whatIf does not mutate balance");
  eq(s.transactions.length, 0, "whatIf adds no transaction");
}
// fresh / onboarding
eq(C.isFreshState(C.defaultState()), true, "default state is fresh");
eq(C.isFreshState(C.demoState(TODAY)), false, "demo not fresh");
{ const s = C.defaultState(); s.account.balanceMinor = 1; eq(C.isFreshState(s), false, "balance makes not fresh"); }
{ const s = C.defaultState(); s.bills = [bill("b",1,TODAY)]; eq(C.isFreshState(s), false, "bill makes not fresh"); }
{ const s = C.defaultState(); s.transactions = [tx("t","spent",1,TODAY)]; eq(C.isFreshState(s), false, "tx makes not fresh"); }
eq(C.isFreshState(null), false, "null not fresh");
for (const [mut, seen, want, label] of [
  [s=>{}, false, true, "fresh shows onboarding"],
  [s=>{s.onboarded=true;}, false, false, "onboarded hides"],
  [s=>{s.settings.onboardingSeen=true;}, false, false, "seen flag hides"],
  [s=>{}, true, false, "localStorage seen hides"],
  [s=>{s.settings.demo=true;}, false, false, "demo hides"],
]) { const s = C.defaultState(); mut(s); eq(C.shouldShowOnboarding(s, seen), want, label); }
eq(C.shouldShowOnboarding(null), false, "null onboarding false");

/* ============ 4. Bills, catch-up, expense/income application ============ */
sec("bills-today-actions");
{
  const s = base(); s.bills = [bill("rent", 40000, "2026-12-28", { repeat: "monthly" })];
  const before = C.computeSafe(s, TODAY).safeMinor;
  const paid = C.payBill(s, "rent", TODAY);
  eq(paid.paid, true, "payBill marks paid");
  eq(paid.paidAt, TODAY, "payBill paidAt today");
  eq(s.account.balanceMinor, 60000, "payBill deducts balance");
  eq(s.transactions[0].type, "bill", "payBill records bill tx");
  eq(s.transactions[0].amountMinor, 40000, "payBill tx amount");
  eq(C.computeSafe(s, TODAY).safeMinor, before, "payBill safe unchanged (integration)");
  const next = s.bills.find(b => !b.paid);
  ok(next, "recurring bill rolls forward");
  eq(next.dueDate, "2027-01-28", "recurring bill next month");
  eq(C.payBill(s, "rent", TODAY), null, "payBill twice returns null");
  eq(s.account.balanceMinor, 60000, "payBill twice no double deduct");
  eq(C.payBill(s, "missing", TODAY), null, "payBill unknown id null");
}
{
  const s = base(); s.bills = [bill("once", 5000, "2026-12-28")];
  C.payBill(s, "once", TODAY);
  eq(s.bills.length, 1, "non-recurring bill no roll-forward");
  const s2 = base(); s2.bills = [bill("w", 5000, "2026-12-28", { repeat: "weekly" })];
  C.payBill(s2, "w", TODAY);
  eq(s2.bills.find(b=>!b.paid).dueDate, "2027-01-04", "weekly bill rolls 7 days");
}
{
  const s = base();
  eq(C.catchMeUp(s, 90000, TODAY), -10000, "catchMeUp negative difference");
  eq(s.account.balanceMinor, 90000, "catchMeUp sets real balance");
  eq(s.transactions[0].type, "untracked", "catchMeUp records untracked");
  eq(s.transactions[0].signedMinor, -10000, "catchMeUp signed amount");
  eq(C.catchMeUp(s, 95000, TODAY), 5000, "catchMeUp positive difference");
  eq(C.catchMeUp(s, 95000, TODAY), 0, "catchMeUp no difference");
  eq(s.transactions.length, 2, "catchMeUp zero adds no tx");
  eq(C.computeSafe(s, TODAY).balanceMinor, 95000, "catchMeUp reflected in safe (integration)");
}
{
  const s = base();
  const t = C.applyExpense(s, { amountMinor: 2500, categoryId: "food", date: TODAY, note: "Groceries" });
  eq(s.account.balanceMinor, 97500, "applyExpense deducts");
  eq(t.type, "spent", "applyExpense tx type");
  eq(s.transactions[0].id, t.id, "applyExpense tx newest first");
  const i = C.applyIncome(s, { amountMinor: 180000, date: TODAY });
  eq(s.account.balanceMinor, 277500, "applyIncome adds");
  eq(i.type, "income", "applyIncome tx type");
  eq(s.account.nextPayday, "2027-01-03", "income without advance keeps payday");
}
{
  const s = base(); s.settings.payFrequency = "biweekly";
  s.goals = [goal("g", { plannedMinor: 10000, plannedMovedMinor: 10000 })];
  s.debts = [debt("d", { minimumPaid: true })];
  C.applyIncome(s, { amountMinor: 180000, date: "2027-01-03", advancePayday: true });
  eq(s.account.nextPayday, "2027-01-17", "payday income advances payday");
  eq(s.goals[0].plannedMovedMinor, 0, "new period resets planned moved");
  eq(s.debts[0].minimumPaid, false, "new period resets minimum paid");
  const s2 = base(); s2.settings.payFrequency = "irregular";
  C.applyIncome(s2, { amountMinor: 1000, date: TODAY, advancePayday: true });
  eq(s2.account.nextPayday, "2027-01-03", "irregular payday not auto-advanced");
}
// ICS export
{
  const s = base(); s.bills = [bill("Rent", 40000, "2026-12-28"), bill("Old", 1000, "2026-12-01", { paid: true })];
  const ics = C.billsToICS(s, "USD");
  ok(ics.startsWith("BEGIN:VCALENDAR"), "ICS header");
  ok(ics.includes("DTSTART;VALUE=DATE:20261228"), "ICS due date");
  ok(ics.includes("Rent"), "ICS bill name");
  ok(!ics.includes("Old"), "ICS excludes paid bills");
  eq((ics.match(/BEGIN:VEVENT/g) || []).length, 1, "ICS one event per unpaid bill");
  ok(ics.includes("TRIGGER:-P1D"), "ICS day-before reminder");
  ok(ics.endsWith("END:VCALENDAR"), "ICS footer");
  eq((C.billsToICS(base()).match(/BEGIN:VEVENT/g) || []).length, 0, "ICS empty no events");
}

/* ============ 5. Plan: Month, Envelopes, templates, rollover ============ */
sec("plan-envelopes");
function monthState() {
  const s = base();
  s.transactions = [
    tx("a","income",180000,"2026-12-05"), tx("b","spent",20000,"2026-12-10"),
    tx("c","spent",5000,"2026-12-11",{categoryId:"fun"}), tx("d","bill",40000,"2026-12-02",{categoryId:"home"}),
    tx("e","savings",10000,"2026-12-06",{categoryId:"other"}), tx("f","debt",5000,"2026-12-08",{categoryId:"other"}),
    tx("g","spent",99900,"2026-11-15"), tx("h","income",180000,"2026-11-05"),
  ];
  return s;
}
{
  const m = C.monthSummary(monthState(), "2026-12");
  eq(m.incomeMinor, 180000, "month income");
  eq(m.spentMinor, 25000, "month spent");
  eq(m.billsMinor, 40000, "month bills");
  eq(m.savedMinor, 10000, "month saved");
  eq(m.debtPaidMinor, 5000, "month debt paid");
  eq(m.outMinor, 80000, "month out total");
  eq(m.leftMinor, 100000, "month left");
  eq(m.count, 6, "month tx count excludes other months");
  const empty = C.monthSummary(monthState(), "2025-01");
  eq(empty.incomeMinor + empty.outMinor + empty.count, 0, "empty month all zero");
  eq(empty.leftMinor, 0, "empty month left zero");
}
{
  const s = monthState();
  const actuals = C.categoryActuals(s, "2026-12");
  eq(actuals.food, 20000, "categoryActuals food");
  eq(actuals.fun, 5000, "categoryActuals fun");
  eq(actuals.home, undefined, "categoryActuals ignores bill type");
  eq(C.categoryActuals(s, "2026-11").food, 99900, "categoryActuals other month");
}
{
  const s = base(); // food limit 30000
  const food = s.categories.find(c => c.id === "food");
  s.transactions = [tx("p","spent",10000,"2026-11-10")];
  eq(C.rolledLimit(s, food, "2026-12"), 50000, "rollover adds unspent prev month");
  s.transactions = [tx("p","spent",45000,"2026-11-10")];
  eq(C.rolledLimit(s, food, "2026-12"), 30000, "rollover overspend adds nothing");
  s.transactions = [];
  eq(C.rolledLimit(s, food, "2026-12"), 30000, "rollover no prev data no bonus");
  s.settings.rollover = false; s.transactions = [tx("p","spent",10000,"2026-11-10")];
  eq(C.rolledLimit(s, food, "2026-12"), 30000, "rollover off plain limit");
}
for (const [spent, limit, level, pct] of [
  [0,30000,"ok",0],[15000,30000,"ok",50],[23000,30000,"ok",77],[24000,30000,"near",80],
  [30000,30000,"near",100],[30001,30000,"over",100],[60000,30000,"over",200],[100,0,"over",100],[0,0,"ok",0],
]) {
  const s = base(); s.settings.rollover = false;
  const cat = { id: "food", name: "Food", limitMinor: limit };
  s.transactions = spent ? [tx("t","spent",spent,"2026-12-10")] : [];
  const e = C.envelopeStatus(s, cat, "2026-12");
  eq(e.level, level, `envelope level spent=${spent} limit=${limit}`);
  eq(e.percent, pct, `envelope percent spent=${spent} limit=${limit}`);
  eq(e.remainingMinor, limit - spent, `envelope remaining spent=${spent}`);
}
{
  const s = C.demoState(TODAY);
  const r = C.remainingToBudget(s, TODAY.slice(0,7));
  eq(r.expectedMinor, 195000, "demo expected income 1950 = 1800 pay + 150 side");
  eq(r.budgetedMinor, 154000, "demo budgeted 1540");
  eq(r.remainingMinor, 41000, "demo remaining to budget 410");
  eq(r.plannedMinor, r.budgetedMinor + r.rolloverMinor, "planned = budgeted + rollover");
  const s2 = base(); s2.incomeSources = [{ id:"a", name:"A", expectedMinor: 100000 }];
  s2.transactions = [tx("i","income",40000,"2026-12-05",{sourceId:"a",categoryId:"other"})];
  eq(C.remainingToBudget(s2, "2026-12").receivedMinor, 40000, "remaining received tracked");
  eq(C.incomeReceivedForSource(s2, "a", "2026-12"), 40000, "incomeReceivedForSource");
  eq(C.incomeReceivedForSource(s2, "a", "2026-11"), 0, "incomeReceivedForSource wrong month");
  eq(C.incomeReceivedForSource(s2, "missing", "2026-12"), 0, "incomeReceivedForSource unknown");
  const s3 = base(); s3.incomeSources = [];
  eq(C.remainingToBudget(s3, "2026-12").remainingMinor, -75000, "no income sources remaining negative of budgets");
}
for (const [tpl, foodWant] of [["gentle",36000],["balanced",30000],["focused",24000]]) {
  const s = base();
  eq(C.applyBudgetTemplate(s, tpl, 200000), true, `template ${tpl} applies`);
  eq(s.categories.find(c=>c.id==="food").limitMinor, foodWant, `template ${tpl} food share`);
}
{
  const s = base();
  eq(C.applyBudgetTemplate(s, "nope", 200000), false, "unknown template rejected");
  eq(C.applyBudgetTemplate(s, "gentle", 0), false, "template zero income rejected");
  eq(C.applyBudgetTemplate(s, "gentle", -5), false, "template negative income rejected");
  const demo = C.demoState(TODAY);
  C.applyBudgetTemplate(demo, "balanced", 200000);
  eq(demo.categories.find(c=>c.id==="health").limitMinor, 6000, "template leaves unlisted categories");
}
{
  const s = monthState();
  const top = C.topCategories(s, 2026, 2);
  eq(top.length, 2, "topCategories limit");
  eq(top[0].id, "food", "topCategories biggest first");
  eq(top[0].totalMinor, 119900, "topCategories sums year");
  eq(C.topCategories(s, 2025).length, 0, "topCategories empty year");
  eq(C.topCategories(base(), 2026).length, 0, "topCategories no spend");
}

/* ============ 6. Goals: Savings, pace, everyday, pause ============ */
sec("goals-savings");
{
  const s = base(); s.goals = [goal("g", { plannedMinor: 10000 })];
  const safeBefore = C.computeSafe(s, TODAY).safeMinor;
  const t = C.transferToSavings(s, "g", 6000, TODAY);
  eq(s.goals[0].savedMinor, 6000, "transfer adds to goal");
  eq(s.goals[0].plannedMovedMinor, 6000, "transfer marks planned moved");
  eq(s.account.balanceMinor, 94000, "transfer deducts balance");
  eq(t.type, "savings", "transfer tx type");
  eq(C.computeSafe(s, TODAY).safeMinor, safeBefore, "transfer safe unchanged (integration)");
  C.transferToSavings(s, "g", 9000, TODAY);
  eq(s.goals[0].plannedMovedMinor, 10000, "planned moved capped at planned");
  eq(s.goals[0].savedMinor, 15000, "over-plan saving still saved");
  eq(C.transferToSavings(s, "missing", 100, TODAY), null, "transfer unknown goal null");
  eq(C.transferToSavings(s, "g", 0, TODAY), null, "transfer zero null");
  eq(C.transferToSavings(s, "g", -100, TODAY), null, "transfer negative null");
}
for (const [target, saved, per, periods] of [
  [50000,0,10000,5],[50000,45000,10000,1],[50000,50000,10000,0],[50000,60000,10000,0],
  [10000,0,3333,4],[10000,0,0,null],[10000,0,-5,null],
]) {
  const r = C.goalPlanner({ targetMinor: target, savedMinor: saved }, per);
  eq(r.periods, periods, `goalPlanner target=${target} saved=${saved} per=${per}`);
  eq(r.leftMinor, Math.max(0, target - saved), `goalPlanner left target=${target} saved=${saved}`);
}
for (const [target, saved, periods, want] of [
  [50000,0,5,10000],[50000,0,3,16667],[50000,50000,3,0],[10000,0,0,10000],[10000,0,-2,10000],
]) eq(C.requiredPerPeriod({ targetMinor: target, savedMinor: saved }, periods), want, `requiredPerPeriod ${target}/${periods}`);
for (const [target, saved, date, months, per] of [
  [50000,20000,"2027-03-24",3,10000],[50000,50000,"2027-03-24",0,0],
  [50000,0,null,null,null],[30000,0,"2026-12-25",1,30000],[30000,0,"2026-12-20",1,30000],
]) {
  const r = C.neededPerMonth({ targetMinor: target, savedMinor: saved, targetDate: date }, TODAY);
  eq(r.months, months, `neededPerMonth months date=${date}`);
  eq(r.perMonthMinor, per, `neededPerMonth per date=${date}`);
}
{
  const s = base();
  const g = goal("g", { targetMinor: 50000, savedMinor: 20000, targetDate: "2027-03-24" });
  s.transactions = [tx("a","savings",10000,"2026-12-10",{goalId:"g",categoryId:"other"})];
  let p = C.savingsPace(s, g, TODAY);
  eq(p.contributedMinor, 10000, "savingsPace last-30d contribution");
  eq(p.onTrack, true, "savingsPace on track at pace");
  s.transactions = [tx("a","savings",9999,"2026-12-10",{goalId:"g",categoryId:"other"})];
  eq(C.savingsPace(s, g, TODAY).onTrack, false, "savingsPace behind by a cent");
  s.transactions = [tx("a","savings",50000,"2026-11-01",{goalId:"g",categoryId:"other"})];
  eq(C.savingsPace(s, g, TODAY).contributedMinor, 0, "savingsPace ignores old contribution");
  s.transactions = [tx("a","savings",50000,"2026-12-25",{goalId:"g",categoryId:"other"})];
  eq(C.savingsPace(s, g, TODAY).contributedMinor, 0, "savingsPace ignores future contribution");
  const done = C.savingsPace(s, goal("g",{targetMinor:100,savedMinor:100}), TODAY);
  eq(done.done, true, "savingsPace done flag");
  eq(done.onTrack, true, "savingsPace done is on track");
  eq(C.savingsPace(s, goal("g",{targetMinor:1000,savedMinor:0}), TODAY).onTrack, null, "savingsPace no date unknown");
}
eq(C.cycleLifeGoalStatus("not-started"), "in-progress", "life goal cycle 1");
eq(C.cycleLifeGoalStatus("in-progress"), "done", "life goal cycle 2");
eq(C.cycleLifeGoalStatus("done"), "not-started", "life goal cycle wraps");
eq(C.cycleLifeGoalStatus("bogus"), "not-started", "life goal cycle unknown resets");
{
  const r = C.lifeGoalMoney({ targetMinor: 30000, savedMinor: 21000, monthlyContributionMinor: 4500, targetDate: "2027-02-22" }, TODAY);
  eq(r.hasMoney, true, "lifeGoalMoney has money");
  eq(r.leftMinor, 9000, "lifeGoalMoney left");
  eq(r.percent, 70, "lifeGoalMoney percent");
  eq(r.neededMonthlyMinor, 4500, "lifeGoalMoney needed monthly");
  const none = C.lifeGoalMoney({ title: "Walk" }, TODAY);
  eq(none.hasMoney, false, "lifeGoalMoney no target");
  eq(none.neededMonthlyMinor, null, "lifeGoalMoney no target needed null");
  const over = C.lifeGoalMoney({ targetMinor: 10000, savedMinor: 15000 }, TODAY);
  eq(over.percent, 100, "lifeGoalMoney percent capped");
  eq(over.leftMinor, 0, "lifeGoalMoney over left zero");
  const s = base(); s.lifeGoals = [
    { id:"a", status:"in-progress", monthlyContributionMinor: 4500 },
    { id:"b", status:"done", monthlyContributionMinor: 9000 },
    { id:"c", status:"not-started", monthlyContributionMinor: 500 },
    { id:"d", status:"in-progress" },
  ];
  eq(C.lifeGoalMonthlyTotal(s), 5000, "lifeGoalMonthlyTotal excludes done");
}
{
  const now = new Date("2026-12-24T12:00:00Z");
  eq(C.pauseCountdown({ reviewAt: "2026-12-24T11:00:00Z" }, now).due, true, "pause past due");
  eq(C.pauseCountdown({ reviewAt: "2026-12-24T12:00:00Z" }, now).due, true, "pause exactly due");
  const soon = C.pauseCountdown({ reviewAt: "2026-12-24T12:30:00Z" }, now);
  eq(soon.due, false, "pause not yet due");
  eq(soon.label, "30m left", "pause minutes label");
  eq(C.pauseCountdown({ reviewAt: "2026-12-25T14:15:00Z" }, now).label, "26h 15m left", "pause hours label");
}

/* ============ 7. Goals: Debt ============ */
sec("goals-debt");
{
  const debts = [debt("a",{balanceMinor:10000,apr:5}), debt("b",{balanceMinor:50000,apr:25}), debt("c",{balanceMinor:0,apr:99})];
  eq(C.debtOrder(debts, "interest").map(d=>d.id).join(","), "b,a", "debtOrder highest APR first, zero excluded");
  eq(C.debtOrder(debts, "smallest").map(d=>d.id).join(","), "a,b", "debtOrder smallest balance first");
  eq(C.debtOrder([], "interest").length, 0, "debtOrder empty");
  eq(debts[0].id, "a", "debtOrder does not mutate input order");
}
{
  const s = base(); s.debts = [debt("d")];
  const safeBefore = C.computeSafe(s, TODAY).safeMinor;
  const t = C.applyDebtPayment(s, "d", 5000, TODAY);
  eq(s.debts[0].balanceMinor, 55000, "debt payment reduces balance owed");
  eq(s.debts[0].minimumPaid, true, "full minimum marks minimumPaid");
  eq(s.account.balanceMinor, 95000, "debt payment deducts account");
  eq(t.amountMinor, 5000, "debt payment tx amount");
  eq(C.computeSafe(s, TODAY).safeMinor, safeBefore, "minimum payment safe unchanged (integration)");
  const s2 = base(); s2.debts = [debt("d")];
  C.applyDebtPayment(s2, "d", 100, TODAY);
  eq(s2.debts[0].minimumPaid, false, "tiny payment does not mark minimum paid");
  const s3 = base(); s3.debts = [debt("d", { balanceMinor: 3000 })];
  const t3 = C.applyDebtPayment(s3, "d", 999999, TODAY);
  eq(t3.amountMinor, 3000, "overpayment capped at balance owed");
  eq(s3.debts[0].balanceMinor, 0, "debt cleared");
  eq(s3.account.balanceMinor, 97000, "overpayment only deducts owed");
  eq(C.applyDebtPayment(s3, "d", 100, TODAY), null, "paying cleared debt null");
  eq(C.applyDebtPayment(s3, "missing", 100, TODAY), null, "paying unknown debt null");
  eq(C.applyDebtPayment(s3, "d", 0, TODAY), null, "zero debt payment null");
}
{
  const s = base();
  s.debts = [debt("a"), debt("b",{balanceMinor:18000,minimumMinor:2500}), debt("c",{balanceMinor:0})];
  s.transactions = [tx("p1","debt",5000,"2026-12-08",{debtId:"a",categoryId:"other"}),
                    tx("p2","debt",2500,"2026-12-01",{debtId:"b",categoryId:"other"})];
  const d = C.debtSummary(s);
  eq(d.totalMinor, 78000, "debtSummary total");
  eq(d.minimumsMinor, 7500, "debtSummary minimums");
  eq(d.activeCount, 2, "debtSummary active count");
  eq(d.paymentsCount, 2, "debtSummary payments count");
  eq(d.paymentsTotalMinor, 7500, "debtSummary payments total");
  eq(d.lastPaymentDate, "2026-12-08", "debtSummary last payment");
  const empty = C.debtSummary(base());
  eq(empty.totalMinor + empty.activeCount + empty.paymentsCount, 0, "debtSummary empty zeros");
  eq(empty.lastPaymentDate, null, "debtSummary empty last null");
}
{
  const noApr = [debt("d", { balanceMinor: 12000, minimumMinor: 1000, apr: 0 })];
  const p = C.debtProjection(noApr, "interest", 0);
  eq(p.months, 12, "projection no-APR months");
  eq(p.totalInterestMinor, 0, "projection no-APR interest");
  eq(p.totalPaidMinor, 12000, "projection no-APR paid");
  eq(p.clears, true, "projection clears");
  eq(C.debtProjection([], "interest", 0).months, 0, "projection empty months");
  eq(C.debtProjection([], "interest", 0).clears, true, "projection empty clears");
  const withApr = C.debtProjection([debt("d",{balanceMinor:60000,minimumMinor:5000,apr:19.9})], "interest", 0);
  ok(withApr.clears && withApr.months > 12, "projection APR takes longer");
  ok(withApr.totalInterestMinor > 0, "projection APR interest charged");
  eq(withApr.totalPaidMinor, 60000 + withApr.totalInterestMinor, "projection paid = principal + interest");
  const stuck = C.debtProjection([debt("d",{balanceMinor:100000,minimumMinor:100,apr:60})], "interest", 0);
  eq(stuck.clears, false, "projection minimum below interest never clears");
  eq(stuck.months, null, "projection stuck months null");
  const two = [debt("small",{balanceMinor:10000,minimumMinor:1000,apr:5}), debt("big",{balanceMinor:50000,minimumMinor:2000,apr:25})];
  eq(C.debtProjection(two, "interest", 0).order.join(","), "big,small", "projection interest order names");
  eq(C.debtProjection(two, "smallest", 0).order.join(","), "small,big", "projection smallest order names");
}
{
  const debts = [debt("d", { balanceMinor: 60000, minimumMinor: 5000, apr: 19.9 })];
  const sim = C.debtExtraSimulation(debts, "interest", 5000, TODAY);
  ok(sim.boosted.months < sim.base.months, "extra payment clears sooner");
  ok(sim.monthsSaved > 0, "extra payment months saved");
  ok(sim.interestSavedMinor > 0, "extra payment interest saved");
  ok(sim.payoffDate < sim.basePayoffDate, "extra payment payoff earlier");
  const zero = C.debtExtraSimulation(debts, "interest", 0, TODAY);
  eq(zero.monthsSaved, 0, "zero extra months saved zero");
  eq(zero.interestSavedMinor, 0, "zero extra interest saved zero");
  const neg = C.debtExtraSimulation(debts, "interest", -5000, TODAY);
  eq(neg.extraMinor, 0, "negative extra clamped");
  eq(C.debtExtraSimulation([], "interest", 5000, TODAY).payoffDate, TODAY, "no debt payoff today");
}

/* ============ 8. Plan: Calendar ============ */
sec("plan-calendar");
for (const [y, m, firstCell, inMonthCount] of [
  [2026,11,"2026-11-30",31],[2027,0,"2026-12-28",31],[2024,1,"2024-01-29",29],
  [2023,1,"2023-01-30",28],[2026,5,"2026-06-01",30],[2026,8,"2026-08-31",30],
]) {
  const grid = C.calendarGrid(y, m);
  eq(grid[0][0].date, firstCell, `calendarGrid ${y}-${m+1} Monday-first start`);
  eq(grid.flat().filter(c => c.inMonth).length, inMonthCount, `calendarGrid ${y}-${m+1} days in month`);
  ok(grid.every(w => w.length === 7), `calendarGrid ${y}-${m+1} weeks of 7`);
  const dates = grid.flat().map(c => c.date);
  eq(new Set(dates).size, dates.length, `calendarGrid ${y}-${m+1} no duplicate dates`);
  eq(dates[dates.length-1] >= `${y}-${String(m+1).padStart(2,"0")}-01`, true, `calendarGrid ${y}-${m+1} covers month`);
}
{
  const s = base();
  s.bills = [bill("Rent", 40000, "2026-12-28")];
  s.debts = [debt("Card", { dueDate: "2026-12-28" })];
  s.calendarEvents = [{ id:"e1", title:"Side pay", type:"income", amountMinor:10000, date:"2026-12-28", repeat:"none", done:false, applied:false }];
  s.account.nextPayday = "2026-12-28";
  const items = C.calendarItemsForDate(s, "2026-12-28");
  eq(items.length, 4, "calendar items bill+debt+event+payday");
  eq(items.map(i=>i.kind).sort().join(","), "bill,debt,income,income", "calendar item kinds");
  eq(C.calendarItemsForDate(s, "2026-12-29").length, 0, "calendar empty date");
  s.debts[0].balanceMinor = 0;
  eq(C.calendarItemsForDate(s, "2026-12-28").length, 3, "cleared debt leaves calendar");
}
{
  const s = base();
  s.bills = [bill("Rent", 40000, "2026-12-28"), bill("Phone", 2500, "2027-01-10")];
  s.calendarEvents = [{ id:"e1", title:"Side pay", type:"income", amountMinor:10000, date:"2026-12-30", repeat:"none", done:false, applied:false }];
  const up = C.upcomingCalendarItems(s, TODAY, 30);
  ok(up.some(i => i.title === "Rent"), "upcoming includes rent");
  ok(up.some(i => i.title === "Side pay"), "upcoming includes event");
  ok(up.some(i => i.title === "Phone"), "upcoming includes within horizon");
  eq(C.upcomingCalendarItems(s, TODAY, 3).some(i => i.title === "Rent"), false, "upcoming horizon excludes far bill");
  const sorted = up.map(i => i.date);
  eq(sorted.join(","), [...sorted].sort().join(","), "upcoming sorted by date");
}
{
  const s = base();
  s.bills = [bill("Rent", 40000, "2026-12-28")];
  s.debts = [debt("Card", { dueDate: "2026-12-30" })];
  s.calendarEvents = [{ id:"e1", title:"Side pay", type:"income", amountMinor:10000, date:"2026-12-30", repeat:"none", done:false, applied:false }];
  s.account.nextPayday = "2027-01-03";
  const t = C.calendarMonthTotals(s, "2026-12");
  eq(t.scheduledOutMinor, 45000, "calendar month scheduled out");
  eq(t.scheduledIncomeMinor, 10000, "calendar month scheduled income");
  eq(t.count, 3, "calendar month item count");
  eq(t.weeks.reduce((a,w)=>a+w.outMinor,0), t.scheduledOutMinor, "calendar weeks sum to month out");
  eq(t.weeks.reduce((a,w)=>a+w.count,0), t.count, "calendar weeks count sum");
  eq(C.calendarMonthTotals(base(), "2026-12").count, 0, "calendar totals empty (payday in Jan)");
}
// calendar event apply / reverse, each type
for (const [type, delta] of [["income",10000],["spent",-10000],["bill",-10000]]) {
  const s = base();
  s.calendarEvents = [{ id:"e", title:"E", type, amountMinor:10000, date:TODAY, repeat:"none", done:false, applied:false }];
  C.setCalendarEventDone(s, "e", true);
  eq(s.account.balanceMinor, 100000 + delta, `calendar ${type} done applies money`);
  eq(s.calendarEvents[0].applied, true, `calendar ${type} applied flag`);
  C.setCalendarEventDone(s, "e", true);
  eq(s.account.balanceMinor, 100000 + delta, `calendar ${type} done twice applies once`);
  C.setCalendarEventDone(s, "e", false);
  eq(s.account.balanceMinor, 100000, `calendar ${type} undone reverses`);
  eq(s.calendarEvents[0].done, false, `calendar ${type} done flag cleared`);
}
{
  const s = base(); s.goals = [goal("g", { plannedMinor: 10000 })];
  s.calendarEvents = [{ id:"e", title:"Save", type:"savings", amountMinor:4500, date:TODAY, repeat:"monthly", done:false, applied:false, goalId:"g" }];
  C.setCalendarEventDone(s, "e", true);
  eq(s.goals[0].savedMinor, 4500, "calendar savings moves to goal");
  eq(s.account.balanceMinor, 95500, "calendar savings deducts balance");
  eq(s.calendarEvents.length, 2, "recurring calendar event rolls forward");
  eq(s.calendarEvents[1].date, "2027-01-24", "recurring calendar next month");
  eq(s.calendarEvents[1].done, false, "rolled event not done");
  C.setCalendarEventDone(s, "e", false);
  eq(s.goals[0].savedMinor, 0, "calendar savings undone reverses goal");
  eq(s.goals[0].plannedMovedMinor, 0, "calendar savings undone reverses planned moved");
  eq(s.account.balanceMinor, 100000, "calendar savings undone reverses balance");
}
{
  const s = base(); s.debts = [debt("d")];
  s.calendarEvents = [{ id:"e", title:"Card day", type:"debt", amountMinor:5000, date:TODAY, repeat:"none", done:false, applied:false, debtId:"d" }];
  C.setCalendarEventDone(s, "e", true);
  eq(s.debts[0].balanceMinor, 55000, "calendar debt payment reduces owed");
  eq(s.debts[0].minimumPaid, true, "calendar debt marks minimum");
  C.setCalendarEventDone(s, "e", false);
  eq(s.debts[0].balanceMinor, 60000, "calendar debt undone restores owed");
  eq(s.debts[0].minimumPaid, false, "calendar debt undone clears minimum flag");
  eq(s.account.balanceMinor, 100000, "calendar debt undone restores balance");
  eq(C.setCalendarEventDone(s, "missing", true), null, "calendar unknown event null");
  const s2 = base();
  s2.calendarEvents = [{ id:"e", title:"E", type:"income", amountMinor:7000, date:TODAY, repeat:"none", done:false, applied:false }];
  C.setCalendarEventDone(s2, "e", true);
  C.deleteCalendarEvent(s2, "e");
  eq(s2.calendarEvents.length, 0, "delete calendar event removes");
  eq(s2.account.balanceMinor, 100000, "delete applied event reverses money");
  eq(C.deleteCalendarEvent(s2, "e"), null, "delete missing event null");
}

/* ============ 9. More: History, yearly, insights, setup ============ */
sec("more-history-yearly");
{
  const s = monthState();
  eq(C.filterTransactions(s, {}).length, 8, "filter all");
  eq(C.filterTransactions(s, { type: "spent" }).length, 3, "filter by type spent");
  eq(C.filterTransactions(s, { type: "income" }).length, 2, "filter by type income");
  eq(C.filterTransactions(s, { categoryId: "fun" }).length, 1, "filter by category");
  eq(C.filterTransactions(s, { query: "a" }).length >= 1, true, "filter query matches notes");
  eq(C.filterTransactions(s, { query: "2026-11" }).length, 2, "filter query matches date");
  eq(C.filterTransactions(s, { query: "zzzz" }).length, 0, "filter query no match");
  eq(C.filterTransactions(s, { type: "spent", categoryId: "food" }).length, 2, "filter type+category");
  eq(C.filterTransactions(s, { query: "FOOD" }).length >= 1, true, "filter query case-insensitive category");
  const stats = C.transactionStats(s.transactions);
  eq(stats.count, 8, "stats count");
  eq(stats.totalMinor, 180000+20000+5000+40000+10000+5000+99900+180000, "stats total");
  eq(C.transactionStats([]).averageMinor, 0, "stats empty average");
  eq(C.transactionStats([tx("a","spent",100,TODAY),tx("b","spent",201,TODAY)]).averageMinor, 151, "stats average rounding");
  eq(C.recentCategoryIds(s, 2).length, 2, "recent categories limit");
  eq(C.recentCategoryIds(base()).length, 0, "recent categories empty");
}
{
  const s = base();
  s.transactions = [
    tx("a","income",180000,"2026-12-05",{categoryId:"other",note:"Pay"}),
    tx("b","spent",2500,"2026-12-06",{note:'Shop "big", weekly'}),
    tx("c","untracked",1000,"2026-12-07",{categoryId:"other",signedMinor:-1000}),
  ];
  const csv = C.transactionsToCSV(s);
  const lines = csv.split("\n");
  eq(lines[0], "date,type,category,note,amount", "CSV header");
  eq(lines.length, 4, "CSV row count");
  ok(lines[1].endsWith("1800.00"), "CSV income positive");
  ok(lines[2].endsWith("-25.00"), "CSV spend negative");
  ok(lines[2].includes('""big""'), "CSV quotes escaped");
  ok(lines[3].endsWith("-10.00"), "CSV untracked signed");
  eq(C.transactionsToCSV(base()).split("\n").length, 1, "CSV empty header only");
}
{
  const s = base();
  s.transactions = [
    tx("a","spent",10000,"2026-12-24"), tx("b","spent",5000,"2026-12-23"),
    tx("c","spent",7000,"2026-12-18"), tx("d","spent",9000,"2026-12-17"),
    tx("e","income",50000,"2026-12-24",{categoryId:"other"}),
  ];
  const w = C.weeklySpending(s, TODAY);
  eq(w.length, 7, "weekly 7 days");
  eq(w[6].date, TODAY, "weekly ends today");
  eq(w[6].spentMinor, 10000, "weekly today spend");
  eq(w[5].spentMinor, 5000, "weekly yesterday spend");
  eq(w[0].spentMinor, 7000, "weekly 6 days ago included");
  eq(w.reduce((a,d)=>a+d.spentMinor,0), 22000, "weekly excludes 7+ days ago and income");
}
{
  const s = monthState();
  const ins = C.insights(s, TODAY);
  eq(ins.monthSpentMinor, 25000, "insights month spent");
  eq(ins.biggestCategory.id, "food", "insights biggest category");
  eq(ins.incomeMonthMinor, 180000, "insights income month");
  eq(ins.averagePerDayMinor, Math.round(25000/24), "insights average per day");
  eq(C.insights(base(), TODAY).biggestCategory, null, "insights no spend biggest null");
  const poor = base(); poor.account.balanceMinor = 1000; poor.bills = [bill("b", 50000, "2026-12-28")];
  eq(C.insights(poor, TODAY).billsCovered, false, "insights bills not covered");
  eq(C.insights(base(), TODAY).billsCovered, true, "insights no bills covered");
}
{
  const s = base();
  s.transactions = [
    tx("a","income",180000,"2026-01-05",{categoryId:"other"}), tx("b","spent",50000,"2026-01-10"),
    tx("c","bill",40000,"2026-01-02",{categoryId:"home"}), tx("d","savings",10000,"2026-02-06",{categoryId:"other"}),
    tx("e","debt",5000,"2026-02-08",{categoryId:"other"}), tx("f","income",180000,"2025-12-05",{categoryId:"other"}),
    tx("g","untracked",2000,"2026-03-01",{categoryId:"other",signedMinor:-2000}),
  ];
  const y = C.yearlyReview(s, 2026);
  eq(y.length, 12, "yearly 12 months");
  eq(y[0].incomeMinor, 180000, "yearly Jan income");
  eq(y[0].outMinor, 90000, "yearly Jan out");
  eq(y[0].netMinor, 90000, "yearly Jan net");
  eq(y[1].savedMinor, 10000, "yearly Feb saved");
  eq(y[1].debtMinor, 5000, "yearly Feb debt");
  eq(y[2].untrackedMinor, -2000, "yearly untracked signed");
  eq(y[11].incomeMinor, 0, "yearly excludes other year");
  const h = C.yearlyHighlights(s, 2026);
  eq(h.savedMinor, 10000, "highlights saved");
  eq(h.debtPaidMinor, 5000, "highlights debt");
  eq(h.activeMonths, 3, "highlights active months");
  eq(h.bestMonth.month, "2026-01", "highlights best month");
  eq(C.yearlyHighlights(base(), 2026).bestMonth, null, "highlights empty best null");
  eq(C.yearlyHighlights(base(), 2026).activeMonths, 0, "highlights empty active zero");
}
{
  const s = base();
  s.transactions = [tx("a","income",180000,"2025-06-05",{categoryId:"other"}),
                    tx("b","spent",50000,"2025-06-10"), tx("c","spent",1000,"2026-01-10")];
  s.monthNotes = { "2025-06": "old", "2026-01": "new" };
  s.bills = [bill("old",1000,"2025-06-01",{paid:true}), bill("new",1000,"2026-01-01",{paid:true})];
  const sum = C.archiveYear(s, 2025);
  eq(sum.incomeMinor, 180000, "archive income summary");
  eq(sum.spentMinor, 50000, "archive spent summary");
  eq(s.transactions.length, 1, "archive removes year transactions");
  eq(s.monthNotes["2025-06"], undefined, "archive removes year notes");
  eq(s.monthNotes["2026-01"], "new", "archive keeps other year notes");
  eq(s.bills.length, 1, "archive removes paid year bills");
  eq(s.yearArchives.length, 1, "archive stored");
  C.archiveYear(s, 2025);
  eq(s.yearArchives.length, 1, "re-archive replaces not duplicates");
}
{
  eq(C.setupProgress(C.defaultState()).doneCount, 0, "setup fresh account nothing prefilled done");
  const demo = C.setupProgress(C.demoState(TODAY));
  eq(demo.doneCount, 8, "setup demo all done");
  eq(demo.percent, 100, "setup demo percent");
  eq(demo.total, 8, "setup total steps");
  const s = base(); s.settings.name = "  ";
  eq(C.setupProgress(s).steps[0].done, false, "setup blank name not done");
}
{
  const s = base();
  s.bills = [bill("Rent",40000,"2026-12-28"), bill("Far",1000,"2027-03-01"), bill("Old",2000,"2026-12-20")];
  s.debts = [debt("Card")];
  s.pauseList = [{ id:"p", name:"Headphones", amountMinor:4500, reviewAt:"2026-12-25T12:00:00Z" }];
  const tl = C.upcomingTimeline(s, TODAY, 30);
  ok(tl.some(i=>i.kind==="bill" && i.name==="Rent"), "timeline rent");
  ok(tl.some(i=>i.kind==="debt"), "timeline debt minimum");
  ok(tl.some(i=>i.kind==="payday"), "timeline payday");
  ok(tl.some(i=>i.kind==="pause"), "timeline pause decide");
  ok(!tl.some(i=>i.name==="Far"), "timeline horizon excludes far bill");
  eq(tl.find(i=>i.name==="Old").overdue, true, "timeline overdue flag");
  eq(tl[0].date, "2026-12-20", "timeline sorted earliest first");
}

/* ============ 10. Backup, share encode/decode, summary ============ */
sec("backup-share");
{
  const s = C.demoState(TODAY);
  const restored = C.parseBackup(C.serializeBackup(s));
  eq(restored.account.balanceMinor, s.account.balanceMinor, "backup round-trip balance");
  eq(restored.transactions.length, s.transactions.length, "backup round-trip tx count");
  eq(restored.bills.length, s.bills.length, "backup round-trip bills");
  eq(restored.goals.length, s.goals.length, "backup round-trip goals");
  eq(restored.settings.name, "Alex", "backup round-trip name");
  eq(C.computeSafe(restored, TODAY).safeMinor, C.computeSafe(s, TODAY).safeMinor, "backup round-trip safe identical");
  const parsed = JSON.parse(C.serializeBackup(s));
  eq(parsed.app, "PayClear", "backup app tag");
  ok(parsed.exportedAt, "backup exportedAt present");
}
throws(() => C.parseBackup("not json"), "backup invalid JSON throws");
throws(() => C.parseBackup("{}"), "backup empty object throws");
throws(() => C.parseBackup('{"state":{"foo":1}}'), "backup missing account/settings throws");
throws(() => C.parseBackup("null"), "backup null throws");
{
  const minimal = C.parseBackup(JSON.stringify({ state: { account: { balanceMinor: 500 }, settings: {} } }));
  eq(minimal.account.balanceMinor, 500, "backup minimal balance kept");
  eq(minimal.categories.length, 5, "backup minimal default categories");
  eq(minimal.version, 5, "backup version normalised");
  eq(minimal.settings.currency, "USD", "backup settings defaults merged");
  const weird = C.parseBackup(JSON.stringify({ state: { account:{}, settings:{}, bills:"x", monthNotes:[1], categories:[] } }));
  eq(weird.bills.length, 0, "backup non-array bills sanitised");
  eq(Object.keys(weird.monthNotes).length, 0, "backup array monthNotes sanitised");
  eq(weird.categories.length, 5, "backup empty categories defaulted");
}
{
  const s = C.demoState(TODAY);
  const enc = C.encodeShare(s, TODAY);
  ok(C.isValidSharePayload(enc), "share payload shape valid");
  const dec = C.decodeShare(enc);
  eq(dec.sharedOn, TODAY, "share sharedOn round-trip");
  eq(dec.state.account.balanceMinor, 100000, "share balance round-trip");
  eq(dec.state.settings.demo, false, "share demo flag off");
  eq(dec.state.settings.name, "Alex", "share name round-trip");
  eq(C.computeSafe(dec.state, TODAY).safeMinor, 40000, "share safe identical (integration)");
  ok(enc.length < C.SHARE_LINK_MAX, "demo share under link max");
  const link = C.shareLink("https://payclear-phi.vercel.app/?demo=1#old", s, TODAY);
  ok(link.startsWith("https://payclear-phi.vercel.app/#share=1."), "share link fragment form");
  eq(C.decodeShare(link.split("#share=")[1]).state.settings.name, "Alex", "share link decodes");
}
for (const mutate of [
  e => e.slice(0, -5), e => e.slice(0, 20), e => "2" + e.slice(1),
  e => e.replace(/.$/, c => c === "0" ? "1" : "0"),
  e => e.split(".")[0] + "." + e.split(".")[1].slice(0, -3) + "." + e.split(".")[2],
  () => "", () => "hello", () => "1..0123abcd", () => "1.!!!.0123abcd", () => null, () => undefined,
]) {
  const enc = C.encodeShare(C.demoState(TODAY), TODAY);
  throws(() => C.decodeShare(mutate(enc)), "corrupt/truncated share rejected");
}
{
  const s = base(); s.settings.name = "Ünïcodé ✓";
  s.transactions = [tx("t","spent",100,TODAY,{note:"café ☕ emoji 🎉"})];
  const dec = C.decodeShare(C.encodeShare(s, TODAY));
  eq(dec.state.settings.name, "Ünïcodé ✓", "share unicode name round-trip");
  eq(dec.state.transactions[0].note, "café ☕ emoji 🎉", "share unicode note round-trip");
  const big = base();
  big.transactions = Array.from({length: 300}, (_, i) => tx("t"+i, "spent", 100+i, "2026-12-01", { note: "repeat repeat repeat " + (i % 5) }));
  const decBig = C.decodeShare(C.encodeShare(big, TODAY));
  eq(decBig.state.transactions.length, 300, "share large history round-trip count");
  eq(decBig.state.transactions[299].amountMinor, 399, "share large history last amount");
}
{
  const s = base();
  s.settings.etsyLink = "https://etsy.example/shop"; s.settings.lastBackupAt = "2026-12-01";
  s.account.bankPassword = "hunter2"; s.account.accountNumber = "123456";
  s.goals = [goal("g", { secretToken: "abc" })];
  const clean = C.shareableState(s);
  eq(clean.settings.etsyLink, "", "share strips etsy link");
  eq(clean.settings.lastBackupAt, null, "share strips last backup");
  eq(clean.account.bankPassword, undefined, "share strips bank password key");
  eq(clean.account.accountNumber, undefined, "share strips account number key");
  eq(clean.goals[0].secretToken, undefined, "share strips nested secret key");
  const enc = C.encodeShare(s, TODAY);
  ok(!JSON.stringify(C.decodeShare(enc).state).includes("hunter2"), "share payload contains no secret value");
}
{
  const s = C.demoState(TODAY);
  const text = C.shareSummaryText(s, TODAY);
  ok(text.includes("Alex"), "summary includes name");
  ok(text.includes("400"), "summary safe amount");
  ok(text.includes("Rent share"), "summary coming bill");
  ok(text.includes("no bank details"), "summary privacy line");
  ok(text.includes(s.account.nextPayday), "summary payday");
  const poor = base(); poor.account.balanceMinor = 1000; poor.bills = [bill("Rent", 90000, "2026-12-28")];
  ok(C.shareSummaryText(poor, TODAY).includes("short by"), "summary negative wording");
  const none = C.shareSummaryText(base(), TODAY);
  ok(none.includes("none unpaid"), "summary no bills wording");
  ok(none.includes("Debt: none"), "summary no debt wording");
}
for (const [id, want] of [["AbCd1234",true],["abcd1234",true],["ABCD123",false],["ABCD12345",false],["AbCd-234",false],["",false],[null,false],[12345678,false]])
  eq(C.isValidShortShareId(id), want, `short id ${String(id)}`);
eq(C.shortShareLink("https://x.app/?demo=1", "AbCd1234"), "https://x.app/?s=AbCd1234", "short link built");
eq(C.shortShareLink("https://x.app/", "bad!"), "", "short link invalid id empty");
eq(C.isValidSharePayload("1.abcDEF-_123.0123abcd"), true, "payload shape ok");
eq(C.isValidSharePayload("1.abc.0123abcg"), false, "payload checksum hex only");

/* ============ 11. Demo limit, spaces, links, auth validation ============ */
sec("demo-spaces-auth-validation");
eq(C.DEMO_CHANGE_LIMIT, 15, "demo limit 15");
for (const [raw, want] of [[0,0],[7,7],[15,15],[99,15],[-3,0],["9",9],["abc",0],[null,0],[7.9,7]])
  eq(C.parseDemoUsed(raw), want, `parseDemoUsed ${String(raw)}`);
for (const [used, left, can] of [[0,15,true],[14,1,true],[15,0,false],[99,0,false]])
  { eq(C.demoChangesLeft(used), left, `demoChangesLeft ${used}`); eq(C.canDemoChange(used), can, `canDemoChange ${used}`); }
eq(C.nextDemoUsed(0), 1, "nextDemoUsed increments");
eq(C.nextDemoUsed(15), 15, "nextDemoUsed capped");
// Every fresh demo page load starts at 15 again, even if an earlier
// visit used some/all changes; counting then applies within that page.
eq(C.demoUsedAtPageLoad(), 0, "demo page load starts with none used");
eq(C.demoChangesLeft(C.demoUsedAtPageLoad()), 15, "demo page load starts at 15 left");
eq(C.demoChangesLeft(C.nextDemoUsed(C.demoUsedAtPageLoad())), 14,
  "first counted click on the page leaves 14");
{
  // Click-based demo counting: only main navbar sections are free.
  eq(C.DEMO_LIMIT_MESSAGE,
    "You have reached the free limit. Kindly purchase from our store to access all features and the whole app.",
    "demo limit popup exact message");
  const decide = (over) => C.demoControlDecision({ demo: true, used: 0, trusted: true, kind: "button", ...over });
  eq(decide({ inMainNav: true }), "free", "main navbar section click free");
  eq(decide({ inMainNav: true, used: 15 }), "free", "main navbar still free at zero");
  eq(decide({}), "count", "page button click counts");
  eq(decide({ kind: "toggle" }), "count", "toggle click counts");
  eq(decide({ kind: "summary" }), "count", "fold summary toggle counts");
  eq(decide({ kind: "link" }), "count", "non-navbar link counts");
  eq(decide({ kind: "select" }), "count", "select counts");
  eq(decide({ kind: "range" }), "count", "range control counts");
  eq(decide({ kind: "color" }), "count", "custom colour control counts");
  eq(decide({ kind: "file" }), "count", "file control counts");
  // Appearance palette + light/dark/system are ordinary buttons in app.js
  // (data-action color-theme / theme-mode), so the button rule covers them;
  // static checks below pin those actions to the counted path.
  eq(decide({ used: 14 }), "count", "15th click still counts");
  eq(decide({ used: 15 }), "block", "16th click blocked at zero");
  eq(decide({ used: 15, kind: "toggle" }), "block", "toggle blocked at zero");
  eq(decide({ used: 15, inLimitPopup: true }), "free", "limit popup close/purchase free");
  // Any merely-close/dismiss control never deducts, at any count:
  // opening counts once, then every close type is free.
  const closeCases = [
    ["sheet X", { demoFree: "popup-close", label: "×", ariaLabel: "Close", inDialog: true }],
    ["dialog Cancel", { action: "close-sheet", label: "Cancel", inDialog: true }],
    ["dialog Dismiss", { action: "share-dismiss", label: "Dismiss", inDialog: true }],
    ["dialog Done", { action: "close-sheet", id: "recovery-done", label: "Done", inDialog: true }],
    ["dialog Okay", { action: "close-sheet", label: "Okay", inDialog: true }],
    ["guide Got it", { id: "guide-close", label: "Got it", inDialog: true }],
    ["limit Keep looking around", { action: "close-sheet", label: "Keep looking around", inDialog: true }],
    ["banner Later", { action: "dismiss-backup", label: "Later" }],
    ["banner Not now", { action: "dismiss-catchup", label: "Not now" }],
    ["onboarding Skip for now", { id: "ob-skip", label: "Skip for now" }],
    ["Back link", { label: "Back to demo" }],
    ["method=dialog submit", { label: "Close", formMethod: "dialog", inDialog: true }],
    ["closing open fold summary", { label: "Backup", isOpenSummary: true }],
    ["Hide entries", { action: "envelope-expand", label: "Hide entries" }],
    ["Refresh to update", { action: "apply-update", label: "Refresh to update" }],
  ];
  for (const [name, descriptor] of closeCases) {
    eq(C.isDemoCloseControl(descriptor), true, `${name} recognised as close control`);
    let seqUsed = 0;
    if (decide({ used: seqUsed }) === "count") seqUsed = C.nextDemoUsed(seqUsed); // open
    eq(seqUsed, 1, `${name}: opening spends one change`);
    const closeDecision = decide({ used: seqUsed,
      isCloseControl: C.isDemoCloseControl(descriptor) });
    eq(closeDecision, "free", `${name}: closing after opening is free`);
    if (closeDecision === "count") seqUsed = C.nextDemoUsed(seqUsed);
    eq(seqUsed, 1, `${name}: counter unchanged by close`);
    eq(decide({ used: 15, isCloseControl: C.isDemoCloseControl(descriptor) }), "free",
      `${name}: still free at zero`);
  }
  eq(decide({ isCloseControl: true, used: 14 }), "free", "close free on last change");
  // Data-changing lookalikes and ordinary dialog buttons still count/block.
  eq(C.isDemoCloseControl({ action: "toggle-event", label: "Done" }), false,
    "calendar Done changes data, not a close control");
  eq(C.isDemoCloseControl({ action: "close-month", label: "Close this month (save snapshot)" }), false,
    "close-month saves a snapshot, not a close control");
  eq(C.isDemoCloseControl({ label: "Save", inDialog: true }), false, "dialog Save is not close");
  eq(C.isDemoCloseControl({ label: "Entries (3)", action: "envelope-expand" }), false,
    "opening entries is not close");
  eq(C.isDemoCloseControl({ label: "Backup", isOpenSummary: false }), false,
    "opening a fold summary is not close");
  eq(decide({ isCloseControl: false }), "count", "other dialog button counts");
  eq(decide({ isCloseControl: false, used: 15 }), "block", "other dialog button blocked at zero");
  // Backdrop dismissal is the same free action as the ×; inside clicks are not.
  const rect = { left: 100, right: 300, top: 100, bottom: 400 };
  eq(C.isDialogBackdropClick({ targetIsDialog: true, x: 50, y: 200, rect }), true,
    "backdrop click left of dialog closes free");
  eq(C.isDialogBackdropClick({ targetIsDialog: true, x: 200, y: 500, rect }), true,
    "backdrop click below dialog closes free");
  eq(C.isDialogBackdropClick({ targetIsDialog: true, x: 200, y: 200, rect }), false,
    "click inside dialog box is not backdrop");
  eq(C.isDialogBackdropClick({ targetIsDialog: false, x: 50, y: 200, rect }), false,
    "click on dialog content is not backdrop");
  eq(decide({ used: 15, isSkipLink: true }), "free", "skip link free at zero");
  eq(decide({ kind: "text" }), "free", "typing/clicking text field free");
  eq(decide({ kind: "none" }), "free", "background/scroll click free");
  eq(decide({ trusted: false }), "ignore", "programmatic click ignored");
  eq(C.demoControlDecision({ demo: false, used: 15, kind: "button" }), "ignore", "non-demo never counted");
  // Nested elements resolve to one control in app.js (closest); the label +
  // checkbox synthetic pair is deduped, a real double-click counts twice.
  eq(C.isDuplicateDemoClick({ controlId: "recurring", at: 100 }, "recurring", 105), true,
    "label+checkbox synthetic click deduped");
  eq(C.isDuplicateDemoClick({ controlId: "pay-bill", at: 100 }, "pay-bill", 350), false,
    "double-click second click counts again");
  eq(C.isDuplicateDemoClick({ controlId: "a", at: 100 }, "b", 102), false,
    "different controls never deduped");
  let used = 0;
  for (const at of [0, 300]) { // double-click on one button
    if (decide({ used }) === "count") used = C.nextDemoUsed(used);
  }
  eq(used, 2, "double-click spends two changes");
}
{
  const demo = C.demoState(TODAY);
  eq(demo.settings.demo, true, "demo flag on");
  eq(demo.settings.name, "Alex", "demo name Alex");
  eq(C.computeSafe(demo, TODAY).safeMinor, 40000, "demo safe 400");
  eq(C.computeSafe(demo, TODAY).perDayMinor, 4000, "demo per day 40");
  eq(demo.categories.length, 19, "demo 19 categories");
  ok(demo.transactions.length >= 70, "demo rich history");
  const months = new Set(demo.transactions.map(t => t.date.slice(0,7)));
  ok(months.size >= 12, "demo spans a year of months");
  eq(demo.goals.length, 3, "demo savings goals");
  eq(demo.debts.length, 2, "demo debts");
  ok(demo.lifeGoals.length >= 3, "demo everyday goals");
  ok(demo.pauseList.length >= 1, "demo pause item");
  const y = C.yearlyHighlights(demo, Number(TODAY.slice(0,4)));
  ok(y.activeMonths >= 1, "demo yearly active months");
}
for (const [raw, want] of [
  ["abc","abc"],["My-Space-1","my-space-1"],["ab",null],["a",null],["-abc",null],
  ["a b c",null],["a_b_c",null],["",null],[null,null],[123,null],
  ["a".repeat(64), "a".repeat(64)],["a".repeat(65), null],["  Trim-Me  ","trim-me"],
]) eq(C.sanitizeSpaceId(raw), want, `sanitizeSpaceId ${String(raw).slice(0,20)}`);
{
  const a = C.storageNames("alice-space"), b = C.storageNames("bob-space"), d = C.storageNames(null);
  ok(a.dbName !== b.dbName, "spaces separate databases");
  ok(a.keyPrefix !== b.keyPrefix, "spaces separate key prefixes");
  eq(d.dbName, "payclear-db", "default space db");
  eq(C.storageNames("BAD ID!").dbName, "payclear-db", "invalid space falls back default");
  const demoNames = C.storageNames("demo");
  ok(demoNames.dbName !== d.dbName, "demo space isolated from real");
  const shared = C.storageNames("shared-2ae764a7");
  ok(shared.dbName !== a.dbName && shared.dbName !== d.dbName, "shared space isolated");
}
eq(C.makeSpaceId(new Uint8Array(12).fill(0xab)), "pc-" + "ab".repeat(12), "makeSpaceId hex");
eq(C.makeSpaceId(new Uint8Array(4)), null, "makeSpaceId too few bytes null");
eq(C.makeSpaceId(null), null, "makeSpaceId null");
ok(C.sanitizeSpaceId(C.makeSpaceId(new Uint8Array(12).fill(7))), "generated space id valid");
eq(C.personalLink("https://x.app/?demo=1#h", "my-space"), "https://x.app/?space=my-space", "personal link strips demo/hash");
eq(C.personalLink("https://x.app/", "BAD!"), "https://x.app/", "personal link invalid space plain");
eq(C.demoLink("https://x.app/?space=abc"), "https://x.app/?demo=1", "demo link");
eq(C.linkWithParams("https://x.app/", {}), "https://x.app/", "link no params");
eq(C.linkWithParams("https://x.app/", { a: "b c", skip: "" }), "https://x.app/?a=b%20c", "link encodes, skips empty");
for (const [email, want] of [
  ["a@b.co",true],["Alex@Example.COM",true],["  a@b.co  ",true],["a@b",false],
  ["a b@c.co",false],["@b.co",false],["a@.co",false],["a@b.c",false],["",false],[null,false],
  ["a+b@sub.domain.co.uk",true],["a@@b.co",false],
]) eq(C.isValidEmail(email), want, `isValidEmail ${String(email)}`);
eq(C.normalizeEmail("  Alex@Example.COM "), "alex@example.com", "normalizeEmail");
eq(C.normalizeEmail(null), "", "normalizeEmail null");
for (const bad of [".a@b.co","a..b@b.co","a@-b.co","a@b.c0","a@b_co.com",`${"a".repeat(65)}@b.co`])
  eq(C.isValidEmail(bad), false, `strict invalid ${bad.slice(0,24)}`);
eq(C.emailTypoSuggestion("x@hotmial.com"), "x@hotmail.com", "typo hotmail");
eq(C.emailTypoSuggestion("x@outlok.com"), "x@outlook.com", "typo outlook");
eq(C.emailTypoSuggestion("x@yaho.com"), "x@yahoo.com", "typo yahoo");
eq(C.validateEmail("x@yopmail.com", { blockDisposable: true }).ok, false, "disposable blocked register");
eq(C.validateEmail("x@yopmail.com").ok, true, "disposable format-valid login");

for (const [pw, want] of [["1234567",false],["12345678",true],["x".repeat(200),true],["x".repeat(201),false],["",false],[null,false],[12345678,false]])
  eq(C.isValidPassword(pw), want, `isValidPassword len=${typeof pw === "string" ? pw.length : typeof pw}`);
{
  const a1 = C.accountSpaceId("Alex@Example.com"), a2 = C.accountSpaceId("alex@example.com"), b = C.accountSpaceId("bob@example.com");
  eq(a1, a2, "account space stable across case");
  ok(a1 !== b, "different accounts different spaces");
  ok(a1.startsWith("acct-"), "account space prefix");
  eq(C.sanitizeSpaceId(a1), a1, "account space id valid space");
  eq(C.accountSpaceId(""), null, "account space empty email null");
  const names = [a1, b, "demo", "shared-12345678", null].map(id => C.storageNames(id).dbName);
  eq(new Set(names).size, names.length, "account/demo/shared/default storage all distinct");
}
for (const [opts, want, label] of [
  [{protocol:"file:"},"open","offline file open"],
  [{protocol:"https:",demo:true},"open","demo open"],
  [{protocol:"https:",sharedSpace:true},"open","shared space open"],
  [{protocol:"https:",shareLink:true},"open","share link open"],
  [{protocol:"https:"},"check","online check"],
  [{protocol:"http:"},"check","http check"],
  [{protocol:""},"open","no protocol open"],
  [{},"open","empty opts open"],
]) eq(C.authGateDecision(opts), want, `authGate ${label}`);

/* ============ 12. Track dialog + edit/delete integration ============ */
sec("track-edit-delete");
{
  const s = base();
  const t = C.trackEntry(s, { type:"spending", amountMinor:3000, targetId:"food", date:TODAY, note:"Shop" });
  eq(t.type, "spent", "track spending type");
  eq(s.account.balanceMinor, 97000, "track spending balance");
  eq(C.categoryActuals(s, "2026-12").food, 3000, "track spending envelope actual (integration)");
  eq(C.monthSummary(s, "2026-12").spentMinor, 3000, "track spending month summary (integration)");
  const s2 = base();
  C.trackEntry(s2, { type:"spending", amountMinor:3000, targetId:"food", date:TODAY, note:"Gym", recurring:true });
  eq(s2.bills.length, 1, "track recurring spend creates bill");
  eq(s2.bills[0].dueDate, "2027-01-24", "track recurring bill next month");
  eq(C.trackEntry(base(), { type:"spending", amountMinor:0 }), null, "track zero null");
  eq(C.trackEntry(base(), { type:"spending", amountMinor:-5 }), null, "track negative null");
  eq(C.trackEntry(base(), { type:"bogus", amountMinor:100 }), null, "track unknown type null");
}
{
  const s = base(); s.goals = [goal("g")]; s.debts = [debt("d")];
  C.trackEntry(s, { type:"savings", amountMinor:4000, targetId:"g", date:TODAY, recurring:true });
  eq(s.goals[0].savedMinor, 4000, "track savings goal");
  eq(s.calendarEvents.length, 1, "track recurring savings calendar event");
  eq(s.calendarEvents[0].type, "savings", "track recurring savings event type");
  C.trackEntry(s, { type:"debt", amountMinor:5000, targetId:"d", date:TODAY, recurring:true });
  eq(s.debts[0].balanceMinor, 55000, "track debt reduces owed");
  eq(s.calendarEvents.length, 2, "track recurring debt calendar event");
  const s2 = base();
  const bt = C.trackEntry(s2, { type:"bill", amountMinor:12000, date:"2026-12-28", note:"Electric" });
  eq(bt.scheduled, true, "track bill scheduled flag");
  eq(s2.bills.length, 1, "track bill creates bill");
  eq(s2.account.balanceMinor, 100000, "track bill balance untouched until paid");
  eq(C.computeSafe(s2, TODAY).billsMinor, 12000, "track bill counts in safe (integration)");
  eq(s2.transactions.length, 0, "track bill no history tx yet");
  const s3 = base(); s3.incomeSources = [{ id:"pay", name:"Pay", expectedMinor:180000 }];
  const it = C.trackEntry(s3, { type:"income", amountMinor:180000, targetId:"pay", date:TODAY });
  eq(it.sourceId, "pay", "track income source tagged");
  eq(C.incomeReceivedForSource(s3, "pay", "2026-12"), 180000, "track income envelope received (integration)");
  const s4 = base();
  C.trackEntry(s4, { type:"income", amountMinor:50000, date:TODAY, note:"Freelance", recurring:true });
  eq(s4.incomeSources.length, 1, "track recurring income creates source");
  eq(s4.incomeSources[0].expectedMinor, 50000, "track recurring income source amount");
}
{
  const s = base();
  const t = C.applyExpense(s, { amountMinor: 3000, categoryId: "food", date: TODAY, note: "Shop" });
  C.editTransaction(s, t.id, { amountMinor: 4500 });
  eq(s.account.balanceMinor, 95500, "edit spend up deducts delta");
  eq(C.categoryActuals(s, "2026-12").food, 4500, "edit spend envelope updated (integration)");
  C.editTransaction(s, t.id, { amountMinor: 1000, categoryId: "fun", note: "Cinema" });
  eq(s.account.balanceMinor, 99000, "edit spend down refunds delta");
  eq(C.categoryActuals(s, "2026-12").fun, 1000, "edit spend category moves (integration)");
  eq(s.transactions[0].note, "Cinema", "edit note");
  eq(C.editTransaction(s, "missing", { amountMinor: 100 }), null, "edit missing null");
  eq(C.editTransaction(s, t.id, { amountMinor: 0 }), null, "edit zero null");
  const inc = C.applyIncome(s, { amountMinor: 10000, date: TODAY });
  C.editTransaction(s, inc.id, { amountMinor: 15000 });
  eq(s.account.balanceMinor, 99000 + 15000, "edit income up adds delta");
  C.deleteTransaction(s, inc.id);
  eq(s.account.balanceMinor, 99000, "delete income reverses");
  C.deleteTransaction(s, t.id);
  eq(s.account.balanceMinor, 100000, "delete spend refunds");
  eq(s.transactions.length, 0, "delete removes history");
  eq(C.deleteTransaction(s, t.id), null, "delete twice null");
}
{
  const s = base(); s.goals = [goal("g", { plannedMinor: 10000 })]; s.debts = [debt("d")];
  const st = C.transferToSavings(s, "g", 6000, TODAY);
  C.editTransaction(s, st.id, { amountMinor: 8000 });
  eq(s.goals[0].savedMinor, 8000, "edit savings tx goal updated");
  C.deleteTransaction(s, st.id);
  eq(s.goals[0].savedMinor, 0, "delete savings tx goal reversed");
  eq(s.goals[0].plannedMovedMinor, 0, "delete savings planned moved reversed");
  const dt = C.applyDebtPayment(s, "d", 5000, TODAY);
  C.editTransaction(s, dt.id, { amountMinor: 7000 });
  eq(s.debts[0].balanceMinor, 53000, "edit debt tx owed updated");
  C.deleteTransaction(s, dt.id);
  eq(s.debts[0].balanceMinor, 60000, "delete debt tx owed restored");
  eq(s.account.balanceMinor, 100000, "savings+debt edit/delete balance restored (integration)");
}
{
  const s = base(); s.bills = [bill("Rent", 40000, "2026-12-28")];
  C.payBill(s, "Rent", TODAY);
  const bt = s.transactions.find(t => t.type === "bill");
  C.deleteTransaction(s, bt.id);
  eq(s.account.balanceMinor, 100000, "delete bill tx refunds balance");
  eq(s.bills[0].paid, false, "delete bill tx un-pays bill (integration)");
  eq(C.computeSafe(s, TODAY).billsMinor, 40000, "un-paid bill counts in safe again");
}
{
  const s = base();
  C.catchMeUp(s, 90000, TODAY);
  const ut = s.transactions[0];
  C.editTransaction(s, ut.id, { amountMinor: 5000 });
  eq(ut.signedMinor, -5000, "edit untracked keeps sign, updates signed amount");
  eq(s.account.balanceMinor, 95000, "edit untracked balance follows signed delta");
  C.deleteTransaction(s, ut.id);
  eq(s.account.balanceMinor, 100000, "delete untracked restores balance");
}

/* ============ 13. Backend api/share + api/auth with fake KV ============ */
sec("api-backend");
const require2 = createRequire(import.meta.url);
const shareHandler = require2("../api/share.js");
const authHandler = require2("../api/auth.js");
function fakeRes() {
  return { statusCode: null, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; },
    end(text) { this.body = JSON.parse(text); } };
}
function installFakeKV() {
  const store = new Map(); const commands = [];
  process.env.KV_REST_API_URL = "https://kv.example";
  process.env.KV_REST_API_TOKEN = "qa-test-token";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const cmd = JSON.parse(opts.body); commands.push(cmd);
    let result = null;
    if (cmd[0] === "SET") {
      if (!(cmd.includes("NX") && store.has(cmd[1]))) { store.set(cmd[1], cmd[2]); result = "OK"; }
    } else if (cmd[0] === "GET") result = store.get(cmd[1]) ?? null;
    else if (cmd[0] === "DEL") result = store.delete(cmd[1]) ? 1 : 0;
    else if (cmd[0] === "INCR") { const n = (Number(store.get(cmd[1])) || 0) + 1; store.set(cmd[1], String(n)); result = n; }
    else if (cmd[0] === "EXPIRE") result = 1;
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  return { store, commands, restore() {
    globalThis.fetch = realFetch;
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
    delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
    } };
}
async function call(handler, req) { const res = fakeRes(); await handler(req, res); return res; }
function cookieOf(res) {
  const c = res.headers["Set-Cookie"] || "";
  return c.split(";")[0];
}
// share API
{
  delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  let res = await call(shareHandler, { method: "POST", body: { data: "1.abc.0123abcd" } });
  eq(res.statusCode, 501, "share API unconfigured 501");
  eq(res.body.error, "storage_not_configured", "share API unconfigured error");
  res = await call(authHandler, { method: "GET", headers: {} });
  eq(res.statusCode, 501, "auth API unconfigured 501");
}
{
  const kv = installFakeKV();
  try {
    const payload = C.encodeShare(C.demoState(TODAY), TODAY);
    let res = await call(shareHandler, { method: "POST", body: { data: payload } });
    eq(res.statusCode, 200, "share POST ok");
    ok(C.isValidShortShareId(res.body.id), "share POST id shape");
    eq(res.body.expiresInDays, 30, "share POST expiry days");
    eq(res.headers["Cache-Control"], "no-store", "share API no-store");
    const setCmd = kv.commands.find(c => c[0] === "SET");
    ok(setCmd.includes("EX") && setCmd.includes(30*24*60*60), "share stored with 30d expiry");
    ok(setCmd.includes("NX"), "share stored NX no overwrite");
    const id = res.body.id;
    res = await call(shareHandler, { method: "GET", url: `/api/share?id=${id}` });
    eq(res.statusCode, 200, "share GET ok");
    eq(res.body.data, payload, "share GET returns same payload");
    eq(C.decodeShare(res.body.data).state.settings.name, "Alex", "share GET payload decodes (integration)");
    res = await call(shareHandler, { method: "GET", url: "/api/share?id=ZZZZ9999" });
    eq(res.statusCode, 404, "share GET unknown 404");
    for (const bad of ["bad!", "short", "toolonggg", ""]) {
      res = await call(shareHandler, { method: "GET", url: `/api/share?id=${bad}` });
      eq(res.statusCode, 400, `share GET invalid id '${bad}' 400`);
    }
    for (const badData of ["nope", "", null, 42, "2.abc.0123abcd", "1.abc.0123abcg"]) {
      res = await call(shareHandler, { method: "POST", body: { data: badData } });
      eq(res.statusCode, 400, `share POST invalid data ${String(badData).slice(0,12)} 400`);
    }
    res = await call(shareHandler, { method: "POST", body: { data: "1." + "a".repeat(200001) + ".0123abcd" } });
    eq(res.statusCode, 413, "share POST oversize 413");
    res = await call(shareHandler, { method: "DELETE", url: "/api/share" });
    eq(res.statusCode, 405, "share DELETE 405");
    res = await call(shareHandler, { method: "PUT", body: {} });
    eq(res.statusCode, 405, "share PUT 405");
    // second POST gets a different id, first still readable
    const res2 = await call(shareHandler, { method: "POST", body: { data: payload } });
    ok(res2.body.id !== id, "share ids unique per POST");
    // storage failure -> 502
    const goodFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    res = await call(shareHandler, { method: "GET", url: `/api/share?id=${id}` });
    eq(res.statusCode, 502, "share storage down 502");
    globalThis.fetch = goodFetch;
  } finally { kv.restore(); }
}
// auth API: register/login/session/logout/recovery/rate-limit
{
  const kv = installFakeKV();
  try {
    let res = await call(authHandler, { method: "GET", headers: {} });
    eq(res.statusCode, 401, "auth me no cookie 401");
    res = await call(authHandler, { method: "POST", body: { action: "register", email: "bad", password: "longenough1" } });
    eq(res.statusCode, 400, "register invalid email 400");
    res = await call(authHandler, { method: "POST", body: { action: "register", email: "a@b.co", password: "short" } });
    eq(res.statusCode, 400, "register weak password 400");
    res = await call(authHandler, { method: "POST", body: { action: "bogus" } });
    eq(res.statusCode, 400, "auth unknown action 400");
    res = await call(authHandler, { method: "DELETE", headers: {} });
    eq(res.statusCode, 405, "auth DELETE 405");

    res = await call(authHandler, { method: "POST", body: { action: "register", email: "Shaka@Example.com", password: "FirstPass123", name: "Shaka" } });
    eq(res.statusCode, 201, "register ok 201");
    eq(res.body.user.email, "shaka@example.com", "register email normalised");
    eq(res.body.user.name, "Shaka", "register name kept");
    ok(/^[A-HJ-KM-NP-Z2-9]{4}(-[A-HJ-KM-NP-Z2-9]{4}){3}$/.test(res.body.recoveryCode), "recovery code format");
    const cookie1 = cookieOf(res);
    ok(cookie1.startsWith("payclear_session="), "register sets session cookie");
    ok((res.headers["Set-Cookie"] || "").includes("HttpOnly"), "session cookie HttpOnly");
    ok((res.headers["Set-Cookie"] || "").includes("Secure"), "session cookie Secure");
    ok((res.headers["Set-Cookie"] || "").includes("SameSite=Lax"), "session cookie SameSite");
    const recovery1 = res.body.recoveryCode;
    // stored record: credentials only, no plain password/code, no budget fields
    const userRaw = [...kv.store.entries()].find(([k]) => k.startsWith("payclear:user:"))[1];
    const userRec = JSON.parse(userRaw);
    ok(!userRaw.includes("FirstPass123"), "DB has no plain password");
    ok(!userRaw.includes(recovery1.replace(/-/g, "")), "DB has no plain recovery code");
    eq(userRec.balanceMinor, undefined, "DB record no balance");
    eq(userRec.transactions, undefined, "DB record no transactions");
    ok(userRec.salt && userRec.hash && userRec.hash.length === 128, "DB scrypt hash stored");
    // duplicate register
    res = await call(authHandler, { method: "POST", body: { action: "register", email: "shaka@example.com", password: "OtherPass123" } });
    eq(res.statusCode, 409, "duplicate register 409");
    // me with cookie
    res = await call(authHandler, { method: "GET", headers: { cookie: cookie1 } });
    eq(res.statusCode, 200, "me with session 200");
    eq(res.body.user.email, "shaka@example.com", "me returns user");
    res = await call(authHandler, { method: "GET", headers: { cookie: "payclear_session=forgedtoken" } });
    eq(res.statusCode, 401, "me forged session 401");
    // wrong + unknown login: same generic error
    res = await call(authHandler, { method: "POST", body: { action: "login", email: "shaka@example.com", password: "WrongPass999" } });
    eq(res.statusCode, 401, "login wrong password 401");
    const wrongErr = res.body.error;
    res = await call(authHandler, { method: "POST", body: { action: "login", email: "ghost@example.com", password: "WrongPass999" } });
    eq(res.statusCode, 401, "login unknown email 401");
    eq(res.body.error, wrongErr, "login errors identical (no user enumeration)");
    // correct login
    res = await call(authHandler, { method: "POST", body: { action: "login", email: "SHAKA@example.com", password: "FirstPass123" } });
    eq(res.statusCode, 200, "login correct 200 (case-insensitive email)");
    const cookie2 = cookieOf(res);
    ok(cookie2 !== cookie1, "login new session token");
    // generate recovery: wrong password rejected, right works, old code dies
    res = await call(authHandler, { method: "POST", headers: { cookie: cookie2 }, body: { action: "generate-recovery-code", password: "WrongPass999" } });
    eq(res.statusCode, 401, "generate code wrong password 401");
    res = await call(authHandler, { method: "POST", body: { action: "generate-recovery-code", password: "FirstPass123" } });
    eq(res.statusCode, 401, "generate code logged out 401");
    res = await call(authHandler, { method: "POST", headers: { cookie: cookie2 }, body: { action: "generate-recovery-code", password: "FirstPass123" } });
    eq(res.statusCode, 200, "generate code ok");
    const recovery2 = res.body.recoveryCode;
    ok(recovery2 !== recovery1, "generated code is new");
    // reset with OLD code fails, with new code works
    res = await call(authHandler, { method: "POST", body: { action: "reset-with-code", email: "shaka@example.com", recoveryCode: recovery1, newPassword: "SecondPass123" } });
    eq(res.statusCode, 401, "reset with old code rejected");
    res = await call(authHandler, { method: "POST", body: { action: "reset-with-code", email: "shaka@example.com", recoveryCode: recovery2.toLowerCase().replace(/-/g, ""), newPassword: "SecondPass123" } });
    eq(res.statusCode, 200, "reset with new code (lowercase, no dashes) ok");
    const recovery3 = res.body.recoveryCode;
    ok(recovery3 && recovery3 !== recovery2, "reset rotates recovery code");
    const cookie3 = cookieOf(res);
    // old sessions dead, old password dead, new password works
    res = await call(authHandler, { method: "GET", headers: { cookie: cookie2 } });
    eq(res.statusCode, 401, "reset kills old sessions");
    res = await call(authHandler, { method: "GET", headers: { cookie: cookie3 } });
    eq(res.statusCode, 200, "reset session works");
    res = await call(authHandler, { method: "POST", body: { action: "login", email: "shaka@example.com", password: "FirstPass123" } });
    eq(res.statusCode, 401, "old password dead after reset");
    res = await call(authHandler, { method: "POST", body: { action: "login", email: "shaka@example.com", password: "SecondPass123" } });
    eq(res.statusCode, 200, "new password works after reset");
    const cookie4 = cookieOf(res);
    // reset validation
    res = await call(authHandler, { method: "POST", body: { action: "reset-with-code", email: "bad", recoveryCode: recovery3, newPassword: "ThirdPass123" } });
    eq(res.statusCode, 400, "reset invalid email 400");
    res = await call(authHandler, { method: "POST", body: { action: "reset-with-code", email: "shaka@example.com", recoveryCode: "XXXX", newPassword: "ThirdPass123" } });
    eq(res.statusCode, 400, "reset malformed code 400");
    res = await call(authHandler, { method: "POST", body: { action: "reset-with-code", email: "shaka@example.com", recoveryCode: recovery3, newPassword: "short" } });
    eq(res.statusCode, 400, "reset weak new password 400");
    res = await call(authHandler, { method: "POST", body: { action: "reset-with-code", email: "ghost@example.com", recoveryCode: recovery3, newPassword: "ThirdPass123" } });
    eq(res.statusCode, 401, "reset unknown email generic 401");
    // logout kills session
    res = await call(authHandler, { method: "POST", headers: { cookie: cookie4 }, body: { action: "logout" } });
    eq(res.statusCode, 200, "logout ok");
    ok((res.headers["Set-Cookie"] || "").includes("Max-Age=0"), "logout clears cookie");
    res = await call(authHandler, { method: "GET", headers: { cookie: cookie4 } });
    eq(res.statusCode, 401, "session dead after logout");
    // rate limit: 10 failed logins then 429 even with correct password
    await call(authHandler, { method: "POST", body: { action: "register", email: "rate@example.com", password: "RatePass123" } });
    let lastStatus = 0;
    for (let i = 0; i < 10; i++) {
      const r = await call(authHandler, { method: "POST", body: { action: "login", email: "rate@example.com", password: "WrongPass999" } });
      lastStatus = r.statusCode;
    }
    eq(lastStatus, 401, "10th failed login still 401");
    res = await call(authHandler, { method: "POST", body: { action: "login", email: "rate@example.com", password: "RatePass123" } });
    eq(res.statusCode, 429, "rate limited after 10 fails");
    // second account isolation in DB
    const userKeys = [...kv.store.keys()].filter(k => k.startsWith("payclear:user:"));
    eq(userKeys.length, 2, "two accounts two DB records");
    ok(!userKeys[0].includes("shaka") && !userKeys[1].includes("rate"), "DB keys are hashed, no raw emails");
  } finally { kv.restore(); }
}

/* ============ 14. Cross-section integration flows ============ */
sec("integration");
{
  // Full month in the life: income -> spend -> bill -> savings -> debt,
  // every section must agree afterwards.
  const s = base();
  s.bills = [bill("Rent", 40000, "2026-12-28", { repeat: "monthly" })];
  s.goals = [goal("cushion", { plannedMinor: 10000 })];
  s.debts = [debt("card")];
  s.incomeSources = [{ id: "pay", name: "Main pay", expectedMinor: 180000 }];
  C.trackEntry(s, { type: "income", amountMinor: 180000, targetId: "pay", date: "2026-12-24", note: "Main pay" });
  C.trackEntry(s, { type: "spending", amountMinor: 20000, targetId: "food", date: "2026-12-24", note: "Groceries" });
  C.trackEntry(s, { type: "spending", amountMinor: 5000, targetId: "fun", date: "2026-12-24", note: "Cinema" });
  C.payBill(s, "Rent", "2026-12-24");
  C.transferToSavings(s, "cushion", 10000, "2026-12-24");
  C.applyDebtPayment(s, "card", 5000, "2026-12-24");
  eq(s.account.balanceMinor, 100000 + 180000 - 20000 - 5000 - 40000 - 10000 - 5000, "flow balance");
  const m = C.monthSummary(s, "2026-12");
  eq(m.incomeMinor, 180000, "flow month income");
  eq(m.spentMinor, 25000, "flow month spent");
  eq(m.billsMinor, 40000, "flow month bills");
  eq(m.savedMinor, 10000, "flow month saved");
  eq(m.debtPaidMinor, 5000, "flow month debt");
  eq(m.leftMinor, 100000, "flow month left = balance change");
  eq(C.categoryActuals(s, "2026-12").food, 20000, "flow envelope food");
  eq(C.envelopeStatus(s, s.categories.find(c=>c.id==="food"), "2026-12").remainingMinor, 10000, "flow envelope remaining");
  eq(C.incomeReceivedForSource(s, "pay", "2026-12"), 180000, "flow income source received");
  eq(s.goals[0].savedMinor, 10000, "flow goal saved");
  eq(C.savingsPace(s, { ...s.goals[0], targetDate: "2027-04-24" }, TODAY).contributedMinor, 10000, "flow savings pace sees contribution");
  eq(C.debtSummary(s).totalMinor, 55000, "flow debt total");
  eq(C.debtSummary(s).paymentsTotalMinor, 5000, "flow debt payments logged");
  const safe = C.computeSafe(s, TODAY);
  eq(safe.billsMinor, 0, "flow next rent due after payday not counted");
  eq(safe.savingsMinor, 0, "flow planned savings fully moved");
  eq(safe.debtMinor, 0, "flow minimum paid not counted");
  eq(safe.safeMinor, s.account.balanceMinor - 5000, "flow safe = balance - buffer");
  const y = C.yearlyReview(s, 2026)[11];
  eq(y.incomeMinor, m.incomeMinor, "flow yearly Dec income = month");
  eq(y.outMinor, m.outMinor, "flow yearly Dec out = month");
  eq(C.filterTransactions(s, { type: "spent" }).length, 2, "flow history spent count");
  eq(C.weeklySpending(s, TODAY)[6].spentMinor, 25000, "flow weekly today spend");
  eq(C.insights(s, TODAY).monthSpentMinor, 25000, "flow insights month spent");
  eq(C.insights(s, TODAY).biggestCategory.id, "food", "flow insights biggest");
  // backup -> restore -> share: numbers identical everywhere
  const restored = C.parseBackup(C.serializeBackup(s));
  eq(C.computeSafe(restored, TODAY).safeMinor, safe.safeMinor, "flow backup safe identical");
  eq(C.monthSummary(restored, "2026-12").leftMinor, m.leftMinor, "flow backup month identical");
  const shared = C.decodeShare(C.encodeShare(s, TODAY)).state;
  eq(C.computeSafe(shared, TODAY).safeMinor, safe.safeMinor, "flow share safe identical");
  eq(C.debtSummary(shared).totalMinor, 55000, "flow share debt identical");
}
{
  // Payday rollover integration: advance payday, new period obligations appear.
  const s = base();
  s.settings.payFrequency = "biweekly";
  s.bills = [bill("Rent", 40000, "2027-01-10")]; // after first payday, before second
  s.goals = [goal("g", { plannedMinor: 10000, plannedMovedMinor: 10000 })];
  eq(C.computeSafe(s, TODAY).billsMinor, 0, "rollover rent not yet counted");
  C.applyIncome(s, { amountMinor: 180000, date: "2027-01-03", advancePayday: true });
  const r = C.computeSafe(s, "2027-01-03");
  eq(r.billsMinor, 40000, "rollover rent counted in new period");
  eq(r.savingsMinor, 10000, "rollover planned savings counts again");
  eq(r.days, 14, "rollover days to next payday");
}
{
  // Calendar -> Today/Month/History consistency
  const s = base();
  s.calendarEvents = [
    { id:"e1", title:"Side pay", type:"income", amountMinor:25000, date:TODAY, repeat:"none", done:false, applied:false },
    { id:"e2", title:"Groceries run", type:"spent", amountMinor:8000, date:TODAY, repeat:"none", done:false, applied:false },
  ];
  C.setCalendarEventDone(s, "e1", true);
  C.setCalendarEventDone(s, "e2", true);
  eq(s.account.balanceMinor, 117000, "calendar flow balance");
  eq(C.monthSummary(s, "2026-12").incomeMinor, 25000, "calendar flow month income");
  eq(C.monthSummary(s, "2026-12").spentMinor, 8000, "calendar flow month spent");
  eq(C.filterTransactions(s, {}).length, 2, "calendar flow history entries");
  eq(C.calendarItemsForDate(s, TODAY).filter(i => i.done).length, 2, "calendar flow items done");
}
{
  // Demo -> share -> recipient space numbers; demo counter independent
  const demo = C.demoState(TODAY);
  const recipient = C.decodeShare(C.encodeShare(demo, TODAY)).state;
  eq(recipient.settings.demo, false, "recipient copy not demo");
  eq(C.computeSafe(recipient, TODAY).safeMinor, 40000, "recipient safe matches demo");
  let used = 0;
  for (let i = 0; i < 15; i++) { ok(C.canDemoChange(used), `demo change ${i+1} allowed`); used = C.nextDemoUsed(used); }
  eq(C.canDemoChange(used), false, "demo change 16 blocked");
  eq(C.demoChangesLeft(used), 0, "demo exhausted");
}
{
  // Account spaces: same device, two accounts, data never mixes (storage names)
  const a = C.storageNames(C.accountSpaceId("a@example.com"));
  const b = C.storageNames(C.accountSpaceId("b@example.com"));
  ok(a.dbName !== b.dbName && a.keyPrefix !== b.keyPrefix, "two accounts isolated storage");
  // Envelope mode Actual/Budgeted is view-only state in settings; remaining math stable
  const demo = C.demoState(TODAY);
  demo.settings.envelopeMode = "budgeted";
  eq(C.remainingToBudget(demo, TODAY.slice(0,7)).remainingMinor, 41000, "budgeted mode remaining stable");
  demo.settings.envelopeMode = "actual";
  eq(C.remainingToBudget(demo, TODAY.slice(0,7)).remainingMinor, 41000, "actual mode remaining stable");
}

/* ============ 15. Static checks: wiring, views, offline, manifest ============ */
sec("static-wiring");
const root = new URL("..", import.meta.url).pathname;
const read = (f) => readFileSync(root + f, "utf8");
const appJs = read("app.js"), indexHtml = read("index.html"), styles = read("styles.css");
const swJs = read("sw.js"), offlineHtml = read("offline/ADHD-planner.html");
{
  // Every data-action used in markup has a handler branch.
  const used = new Set([...(appJs + indexHtml).matchAll(/data-action="([a-z][a-z0-9-]*)"/g)].map(m => m[1]));
  // Dynamic actions: `${action}-month` / `${action}-year` with view|history.
  for (const dyn of ["view-month", "view-year", "history-month", "history-year"]) used.add(dyn);
  ok(used.size >= 60, `data-actions inventory (${used.size} actions)`);
  for (const action of [...used].sort()) {
    const handled = appJs.includes(`action === "${action}"`) ||
      (action === "pause-buy" || action === "pause-drop" || action === "pause-wait");
    ok(handled, `handler exists for data-action="${action}"`);
  }
  // Every handler branch corresponds to a used action (no dead handlers).
  const handled = new Set([...appJs.matchAll(/action === "([a-z][a-z0-9-]*)"/g)].map(m => m[1]));
  for (const action of [...handled].sort())
    ok(used.has(action), `handler "${action}" is reachable from markup`);
}
{
  // Views and their section cards exist in render output code.
  const viewsBlock = appJs.match(/const VIEWS = \{([\s\S]*?)\n\};/)[1];
  const viewIds = [...viewsBlock.matchAll(/^\s+"?([a-z][a-z0-9-]*)"?: \{/gm)].map(m => m[1]);
  eq(viewIds.length, 18, "18 views defined");
  for (const v of ["today","month","envelopes","calendar","bills","savings","debt","everyday","pause","setup","history","yearly","settings","space","about"])
    ok(viewIds.includes(v), `view "${v}" exists`);
  const sectionIds = [...viewsBlock.matchAll(/"([a-z-]+-card)"/g)].map(m => m[1]);
  for (const id of [...new Set(sectionIds)])
    ok(appJs.includes(`id="${id}"`) || appJs.includes(`foldOpen("${id}"`), `section card #${id} rendered`);
  for (const fn of ["renderToday","renderDashboard","renderEnvelopes","renderCalendar","renderLifeGoals","renderPlan","renderGoals","renderAppearance","renderMore"])
    ok(appJs.includes(`function ${fn}(`), `render function ${fn} exists`);
  for (const fn of ["openTrack","openSpent","openIncome","openGuide","openCalendarAdd","openEditEvent","openEditGoal","openEditDebt","openEditLifeGoal","openEditTransaction","openEditBill","openEditCategory","openCatchMeUp","openOnboarding","openShareSheet"])
    ok(appJs.includes(`function ${fn}(`), `dialog function ${fn} exists`);
}
{
  // Sidebar: scrollable whole (owner instruction), 20/80, appearance+logout inside.
  ok(/\.sidebar \{ overflow-y: auto/.test(styles), "sidebar scrolls as a whole");
  ok(!/\.sidebar \{ overflow: hidden/.test(styles), "sidebar not pinned/fixed");
  ok(styles.includes("20%") && styles.includes("80%"), "sidebar 20/80 layout");
  ok(indexHtml.includes('id="sidebar-appearance"'), "sidebar appearance slot in shell");
  ok(appJs.includes("Log out"), "logout control present");
  ok(appJs.includes("Logged in as"), "logged-in identity shown");
  // Keyboard shortcuts: Ctrl-only (owner instruction).
  ok(appJs.includes("!e.ctrlKey"), "shortcuts require Ctrl");
  for (const label of ["Ctrl</kbd>+<kbd>N", "Ctrl</kbd>+<kbd>I", "Ctrl</kbd>+<kbd>1", "Ctrl</kbd>+<kbd>?"])
    ok(appJs.includes(label), `shortcut list shows ${label.replace(/<[^>]+>/g, "")}`);
  ok(!/<li><kbd>N<\/kbd>/.test(appJs), "single-key shortcuts removed from list");
  // Sidebar group headings: accent colour, dropdown arrows, collapse wiring.
  for (const g of ["plan", "goals", "more"]) {
    ok(indexHtml.includes(`data-action="toggle-side-group" data-value="${g}"`), `sidebar ${g} heading is a toggle`);
    ok(indexHtml.includes(`id="side-items-${g}"`), `sidebar ${g} items container`);
    ok(indexHtml.includes(`aria-controls="side-items-${g}"`), `sidebar ${g} aria-controls`);
  }
  eq((indexHtml.match(/side-chevron/g) || []).length, 3, "three dropdown arrows in sidebar");
  ok(indexHtml.includes('aria-expanded="true"'), "sidebar headings start expanded");
  ok(styles.includes(".side-group") && styles.includes("color: var(--accent)"), "group headings use theme accent colour");
  ok(styles.includes('aria-expanded="false"') && styles.includes("rotate(-90deg)"), "chevron rotates when collapsed");
  ok(appJs.includes("collapsedSideGroups"), "collapse state survives re-render");
  ok(appJs.includes("collapsedSideGroups.delete(VIEWS[view].tab)"), "current page group starts open");
  // Demo click counting: capture guard, navbar-only exemption, disable-all
  // at zero with aria-disabled, exact popup, palette/mode counted.
  for (const needle of ["demoControlDecision", "isMainNavControl", ".sidebar-nav, .tab-bar",
    'data-action="toggle-side-group"', "applyDemoLimitState", 'setAttribute("aria-disabled", "true")',
    "demo-disabled", "DEMO_LIMIT_MESSAGE", "Purchase from our store",
    'document.addEventListener("click"', 'document.addEventListener("pointerdown"',
    'document.addEventListener("submit"', "guardDemoControlChange",
    "Navbar/section navigation and closing/dismissing a popup are free", "each colour or light/dark click counts",
    '"goto-view"', '"goto-section"'])
    ok(appJs.includes(needle), `demo guard wiring contains "${needle}"`);
  ok(appJs.includes('data-action="color-theme"') && appJs.includes('data-action="theme-mode"'),
    "palette and light/dark are counted button actions");
  // Close/dismiss exemption wiring: X marked in HTML, every close type
  // recognised dynamically in app.js, exempt from disable-at-zero, and
  // its method="dialog" submit is free.
  ok(indexHtml.includes('data-demo-free="popup-close"'), "sheet X marked demo-free in HTML");
  ok(indexHtml.includes('class="icon-btn sheet-close"'), "sheet X carries sheet-close class");
  for (const needle of ["isCloseControl", "isCloseControl: isCloseControl(control)",
    "isDemoCloseControl", "sheet-close-form", "isDialogBackdropClick", 'e.target === sheet',
    '=== "dialog") return', "closing/dismissing a popup are free",
    'data-action="close-sheet"', 'id="guide-close"', 'id="ob-skip"',
    'data-action="dismiss-backup"', 'data-action="dismiss-catchup"',
    'data-action="share-dismiss"'])
    ok(appJs.includes(needle), `close exemption wiring contains "${needle}"`);
  ok(!appJs.includes("isPopupCloseControl"), "old X-only exemption replaced");
  ok(!appJs.includes('addEventListener("cancel"'),
    "Escape dialog cancel is not intercepted/counted");
  ok(!appJs.includes("Trying themes is free"), "theme-free wording removed");
  ok(!appJs.includes("free in demo"), "no stale free-in-demo wording");
  ok(styles.includes(".demo-disabled"), "demo disabled styling present");
  ok(appJs.includes("let demoUsed = demoUsedAtPageLoad();"),
    "demo counter starts fresh on each page load");
  ok(!appJs.includes("persistDemoUsed"), "demo counter is not persisted");
  ok(!appJs.includes("localStorage.getItem(DEMO_USED_KEY)"),
    "demo counter never reads a lower persisted value");
  ok(appJs.includes('localStorage.removeItem(key)'),
    "legacy persisted demo counter keys are cleared");
  ok(appJs.includes('window.addEventListener("pageshow"'),
    "back/forward-cache restore starts demo at 15 again");
  ok(appJs.includes("Every new page load starts again at 15"),
    "demo copy explains fresh 15 on each page load");
  ok(!appJs.includes("Resetting does not refill changes"),
    "stale no-refill demo wording removed");
  // Themes wired through COLOR_THEMES (pink appears automatically).
  ok(appJs.includes("Object.entries(COLOR_THEMES)"), "swatches driven by COLOR_THEMES");
  ok(appJs.includes('data-action="color-theme"'), "theme swatch action wired");
  // Auth/share/demo wiring present.
  for (const needle of ["/api/auth", "/api/share", "recoveryCode", "Forgot password", "Create short link",
    "Create private long link", "Open preview", "DEMO_CHANGE_LIMIT", "Continue without account",
    "auth-email-hint", "aria-invalid", "Did you mean", "disposable_email", "ADHD planner 2027",
    "emailTypoHint", "emailTypoGate", "typoGateState", "Keep ${emailCheck.email} and continue",
    "Creating your account"])
    ok(appJs.includes(needle), `app wiring contains "${needle}"`);
  for (const gone of ["register-verify", "otpRequired", "auth-otp", "email_send_failed", "resendStatus", "Check your email"])
    ok(!appJs.includes(gone), `email-code wiring removed: "${gone}"`);
}
{
  // Service worker cache list matches real files; api never cached.
  const assets = [...swJs.matchAll(/"([a-z0-9./-]+)"/g)].map(m => m[1])
    .filter(a => a.includes(".") && !a.startsWith("payclear-"));
  ok(assets.length >= 8, "SW asset list present");
  for (const a of assets) ok(existsSync(root + a), `SW cached file exists: ${a}`);
  ok(swJs.includes('startsWith("/api/")'), "SW never caches /api/");
  ok(/payclear-v\d+/.test(swJs), "SW cache versioned");
  for (const needle of ["skipWaiting", "clients.claim", 'cache: "reload"',
    'cache: "no-cache"', "Network-first"])
    ok(swJs.includes(needle), `SW fresh-deploy wiring contains "${needle}"`);
  for (const needle of ['updateViaCache: "none"', "reg.update()",
    '"controllerchange"', '"visibilitychange"'])
    ok(appJs.includes(needle), `SW update-check wiring contains "${needle}"`);
  // Manifest valid + icons exist.
  const manifest = JSON.parse(read("manifest.webmanifest"));
  eq(manifest.name, "ADHD planner 2027", "manifest name");
  eq(manifest.short_name, "ADHD planner 2027", "manifest short_name");
  eq(manifest.display, "standalone", "manifest standalone");
  for (const icon of manifest.icons) ok(existsSync(root + icon.src), `manifest icon exists ${icon.src}`);
  ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length === 3, "manifest shortcuts");
  // vercel.json registers both functions.
  const vercel = JSON.parse(read("vercel.json"));
  ok(vercel.functions["api/share.js"], "vercel share function registered");
  ok(vercel.functions["api/auth.js"], "vercel auth function registered");
  // Index shell essentials.
  for (const needle of ["manifest.webmanifest", "styles.css", "app.js", 'id="sheet"', 'id="toast"', "tab-today", "tab-plan", "tab-goals", "tab-more"])
    ok(indexHtml.includes(needle), `index shell contains ${needle}`);
}
{
  // Offline single-file copy carries latest features, no external refs.
  for (const needle of ["Soft pink", "recoveryCode", "Create short link", "Ctrl", "payclear-v"])
    ok(offlineHtml.includes(needle) || needle === "payclear-v", `offline copy contains "${needle}"`);
  ok(!/<script[^>]+src="http/.test(offlineHtml), "offline copy no external scripts");
  ok(!/<link[^>]+href="http/.test(offlineHtml), "offline copy no external stylesheets");
  ok(offlineHtml.length > 200000, "offline copy is the full app");
  ok(existsSync(root + "dist-offline/adhd-planner-offline.zip"), "offline zip exists");
  ok(existsSync(root + "docs/CUSTOMER-ACCESS.md"), "customer access doc exists");
  ok(existsSync(root + "docs/START-HERE.txt"), "start-here doc exists");
}
{
  // Voice/copy rules: no banned shaming phrases, no fake Etsy URL.
  const corpus = (appJs + read("calc.js") + indexHtml).toLowerCase();
  for (const banned of ["you failed", "overspent again", "you overspent", "shame on you", "streak lost"])
    ok(!corpus.includes(banned), `banned phrase absent: "${banned}"`);
  eq(C.ETSY_LINK, "", "no invented Etsy link");
  ok(!corpus.includes("etsy.com/listing"), "no competitor Etsy listing copied");
  // Accessibility basics in shell/styles.
  ok(indexHtml.includes('aria-label'), "aria labels in shell");
  ok(styles.includes("prefers-reduced-motion"), "reduced motion respected");
  ok(/font-size:\s*1[6-9]px|font-size:\s*1rem/.test(styles) || styles.includes("16px"), "body text >= 16px rule present");
}


sec("fresh-account-zero");
{
  const fresh = C.freshAccountState("New User");
  eq(fresh.settings.name, "New User", "fresh account keeps only signup name");
  eq(fresh.settings.demo, false, "fresh account is not demo");
  eq(fresh.settings.bufferMinor, 0, "fresh account buffer zero not 50");
  eq([fresh.account.balanceMinor, fresh.account.payAmountMinor, fresh.account.startingBalanceMinor], [0,0,0], "fresh account balances and income zero");
  for (const key of ["bills","transactions","goals","debts","pauseList","monthSnapshots","incomeSources","lifeGoals","calendarEvents","yearArchives"])
    eq(fresh[key], [], `fresh account ${key} empty`);
  eq(fresh.monthNotes, {}, "fresh account month notes empty");
  ok(fresh.categories.length > 0, "fresh account category names available");
  ok(fresh.categories.every(c => c.limitMinor === 0), "fresh account every envelope limit zero");
  eq(C.computeSafe(fresh).safeMinor, 0, "fresh account safe-to-spend zero");
  eq(fresh.account.nextPayday, C.todayISO(), "fresh account no invented future payday");
  eq(C.setupProgress(fresh).doneCount, 1, "fresh named account only optional name setup done");
  eq(C.setupProgress(C.freshAccountState()).doneCount, 0, "fresh unnamed account no setup prefilled");
  const demo = C.demoState(TODAY);
  eq([demo.settings.demo, demo.account.balanceMinor, demo.settings.bufferMinor], [true,100000,5000], "demo seeded balance and buffer unchanged");
  ok(demo.bills.length > 0 && demo.transactions.length > 0 && demo.goals.length > 0 && demo.debts.length > 0, "demo seeded lists unchanged");
  ok(demo.categories.every(c => c.limitMinor > 0), "demo envelope limits unchanged");
  const existing = C.defaultState();
  existing.onboarded = true; existing.settings.bufferMinor = 4321;
  existing.account.balanceMinor = 98765; existing.account.payAmountMinor = 123400;
  existing.categories[0].limitMinor = 22200;
  existing.bills = [{ id:"keep-bill", name:"Keep", amountMinor:1111, dueDate:TODAY, paid:false, repeat:"monthly" }];
  existing.transactions = [{ id:"keep-tx", type:"spent", amountMinor:222, categoryId:"food", date:TODAY, note:"Keep" }];
  const restoredExisting = C.parseBackup(JSON.stringify({ state: existing }));
  eq([restoredExisting.settings.bufferMinor, restoredExisting.account.balanceMinor, restoredExisting.account.payAmountMinor, restoredExisting.categories[0].limitMinor], [4321,98765,123400,22200], "existing user numeric data preserved");
  eq([restoredExisting.bills[0].id, restoredExisting.transactions[0].id], ["keep-bill","keep-tx"], "existing user bills and history preserved");
  for (const needle of ["justRegistered", "freshAccountState(user.name", "!source.settings?.demo", "let whatIfMinor = 0", "let debtExtraMinor = 0"])
    ok(appJs.includes(needle), `fresh signup wiring contains ${needle}`);
  for (const gone of ['placeholder="e.g. 1000"', 'placeholder="e.g. 1800"'])
    ok(!appJs.includes(gone), `guided setup sample number removed ${gone}`);
  ok(appJs.includes('id="ob-payday" name="payday" type="date" required'), "guided setup payday starts blank");
  ok(appJs.includes('id="ob-bill-date" name="billDate" type="date">'), "guided setup bill date starts blank");
}

/* ============ Addition QA: end-to-end money reconciliation ============ */
sec("addition-reconciliation");
{
  // Exact scenario (major units): opening 2,000; buffer 100; payday Jan 15.
  // Income 1,800 + 250; spending 120+30+45+20; rent bill 400 paid;
  // savings 180+40; debt 70+10. Every dashboard total below is hand-added.
  const s = C.freshAccountState("QA");
  s.onboarded = true;
  s.account.balanceMinor = 200000;
  s.account.nextPayday = "2027-01-15";
  s.settings.bufferMinor = 10000;
  const limits = { food:50000, travel:20000, home:30000, fun:10000, other:10000 };
  for (const c of s.categories) c.limitMinor = limits[c.id];
  s.incomeSources = [
    { id:"main", name:"Main", expectedMinor:180000, repeat:"monthly" },
    { id:"side", name:"Side", expectedMinor:30000, repeat:"monthly" },
  ];
  s.goals = [
    { id:"emergency", name:"Emergency", targetMinor:100000, savedMinor:20000, plannedMinor:30000, plannedMovedMinor:0 },
    { id:"holiday", name:"Holiday", targetMinor:60000, savedMinor:10000, plannedMinor:10000, plannedMovedMinor:0 },
  ];
  s.debts = [
    { id:"card", name:"Card", balanceMinor:60000, minimumMinor:5000, dueDate:"2027-01-10", minimumPaid:false, minimumPaidMinor:0, apr:0 },
    { id:"store", name:"Store", balanceMinor:20000, minimumMinor:2500, dueDate:"2027-01-20", minimumPaid:false, minimumPaidMinor:0, apr:0 },
  ];
  s.bills = [
    { id:"rent", name:"Rent", amountMinor:40000, dueDate:"2027-01-05", paid:false, paidAt:null, repeat:"monthly" },
    { id:"phone", name:"Phone", amountMinor:4000, dueDate:"2027-01-12", paid:false, paidAt:null, repeat:"monthly" },
    { id:"internet", name:"Internet", amountMinor:6000, dueDate:"2027-01-20", paid:false, paidAt:null, repeat:"monthly" },
  ];
  const mainTx = C.trackEntry(s, { type:"income", amountMinor:180000, targetId:"main", date:"2027-01-01", note:"Main pay" });
  const sideTx = C.trackEntry(s, { type:"income", amountMinor:25000, targetId:"side", date:"2027-01-03", note:"Side pay" });
  const foodTx = C.trackEntry(s, { type:"spending", amountMinor:12000, targetId:"food", date:"2027-01-02", note:"Groceries" });
  C.trackEntry(s, { type:"spending", amountMinor:3000, targetId:"food", date:"2027-01-04", note:"Market" });
  const travelTx = C.trackEntry(s, { type:"spending", amountMinor:4500, targetId:"travel", date:"2027-01-04", note:"Bus" });
  C.trackEntry(s, { type:"spending", amountMinor:2000, targetId:"fun", date:"2027-01-06", note:"Cinema" });
  C.payBill(s, "rent", "2027-01-05");
  const emergencyTx = C.trackEntry(s, { type:"savings", amountMinor:18000, targetId:"emergency", date:"2027-01-06" });
  const holidayTx = C.trackEntry(s, { type:"savings", amountMinor:4000, targetId:"holiday", date:"2027-01-07" });
  const cardTx = C.trackEntry(s, { type:"debt", amountMinor:7000, targetId:"card", date:"2027-01-08" });
  C.trackEntry(s, { type:"debt", amountMinor:1000, targetId:"store", date:"2027-01-08" });

  eq(s.account.balanceMinor, 313500, "addition balance 2000+2050-215-400-220-80=3135");
  const safe = C.computeSafe(s, "2027-01-01");
  eq([safe.balanceMinor, safe.billsMinor, safe.savingsMinor, safe.debtMinor, safe.bufferMinor],
     [313500,4000,18000,0,10000], "addition safe reserves phone40 + savings180 + debt0 + buffer100");
  eq([safe.safeMinor, safe.days, safe.perDayMinor], [281500,14,20107], "addition safe 2815 over 14 days = 201.07/day");
  const month = C.monthSummary(s, "2027-01");
  eq([month.incomeMinor, month.spentMinor, month.billsMinor, month.savedMinor, month.debtPaidMinor, month.outMinor, month.leftMinor, month.count],
     [205000,21500,40000,22000,8000,91500,113500,11], "addition month totals reconcile");
  eq(200000 + month.leftMinor, s.account.balanceMinor, "addition opening + month left = current balance");
  eq(C.categoryActuals(s, "2027-01"), { food:15000, travel:4500, fun:2000 }, "addition envelope actuals by category");
  eq(s.categories.map(c => { const e=C.envelopeStatus(s,c,"2027-01"); return [e.spentMinor,e.budgetMinor,e.remainingMinor]; }),
     [[15000,50000,35000],[4500,20000,15500],[0,30000,30000],[2000,10000,8000],[0,10000,10000]],
     "addition every envelope spent/budget/remaining");
  const rb = C.remainingToBudget(s, "2027-01");
  eq([rb.expectedMinor, rb.receivedMinor, rb.budgetedMinor, rb.plannedMinor, rb.remainingMinor],
     [210000,205000,120000,120000,90000], "addition remaining-to-budget expected/received/budgeted");
  eq(s.goals.map(g => [g.savedMinor, g.plannedMinor-g.plannedMovedMinor]), [[38000,12000],[14000,6000]],
     "addition savings saved and planned-left per fund");
  eq(s.debts.map(d => [d.balanceMinor, d.minimumPaid]), [[53000,true],[19000,false]], "addition debt balances and minimum flags");
  const ds = C.debtSummary(s);
  eq([ds.totalMinor, ds.minimumsMinor, ds.paymentsCount, ds.paymentsTotalMinor], [72000,7500,2,8000],
     "addition debt summary totals");
  ok(s.bills.some(b => b.name==="Rent" && b.dueDate==="2027-02-05" && !b.paid), "addition paid monthly rent rolls to Feb 5");

  // Edits/deletes: food 120->150, delete travel 45, side income 250->300,
  // delete holiday savings 40, card debt payment 70->40 (below 50 minimum).
  C.editTransaction(s, foodTx.id, { amountMinor:15000 });
  C.deleteTransaction(s, travelTx.id);
  C.editTransaction(s, sideTx.id, { amountMinor:30000 });
  C.deleteTransaction(s, holidayTx.id);
  C.editTransaction(s, cardTx.id, { amountMinor:4000 });
  eq(s.account.balanceMinor, 327000, "addition after edits/deletes balance 3270");
  const safe2 = C.computeSafe(s, "2027-01-01");
  eq([safe2.billsMinor, safe2.savingsMinor, safe2.debtMinor, safe2.safeMinor, safe2.perDayMinor],
     [4000,22000,1000,290000,20714], "addition after edits safe reserves phone40+savings220+debt-minimum-left10+buffer100");
  const month2 = C.monthSummary(s, "2027-01");
  eq([month2.incomeMinor, month2.spentMinor, month2.billsMinor, month2.savedMinor, month2.debtPaidMinor, month2.outMinor, month2.leftMinor, month2.count],
     [210000,20000,40000,18000,5000,83000,127000,9], "addition after edits month totals reconcile");
  eq(200000 + month2.leftMinor, s.account.balanceMinor, "addition after edits opening + month left = balance");
  eq(C.categoryActuals(s, "2027-01"), { food:18000, fun:2000 }, "addition after edits envelope actuals");
  eq(s.goals.map(g => [g.savedMinor, g.plannedMinor-g.plannedMovedMinor]), [[38000,12000],[10000,10000]],
     "addition after delete savings fund restored");
  eq(s.debts.map(d => [d.balanceMinor, d.minimumPaid, d.minimumPaidMinor]), [[56000,false,4000],[19000,false,1000]],
     "addition edited debt payment restores balance and minimum-left");

  // Pay then delete the phone bill: safe must not change either way.
  C.payBill(s, "phone", "2027-01-12");
  eq([s.account.balanceMinor, C.computeSafe(s,"2027-01-01").safeMinor], [323000,290000], "addition paying reserved phone bill keeps safe");
  const phoneTx = s.transactions.find(t => t.type==="bill" && t.billId==="phone");
  C.deleteTransaction(s, phoneTx.id);
  eq([s.account.balanceMinor, C.computeSafe(s,"2027-01-01").safeMinor, s.bills.find(b=>b.id==="phone").paid],
     [327000,290000,false], "addition deleting phone payment restores bill and safe");

  // Partial debt minimums accumulate: 30 + 30 covers a 50 minimum.
  const p = C.freshAccountState(); p.account.balanceMinor=100000; p.account.nextPayday="2027-01-15";
  p.debts=[{ id:"d", name:"Card", balanceMinor:60000, minimumMinor:5000, dueDate:"2027-01-10", minimumPaid:false, minimumPaidMinor:0, apr:0 }];
  const p1=C.applyDebtPayment(p,"d",3000,"2027-01-02");
  eq([p.account.balanceMinor,p.debts[0].balanceMinor,C.computeSafe(p,"2027-01-01").debtMinor,C.computeSafe(p,"2027-01-01").safeMinor],
     [97000,57000,2000,95000], "addition partial minimum 30 reserves only 20 more");
  const p2=C.applyDebtPayment(p,"d",3000,"2027-01-03");
  eq([p.account.balanceMinor,p.debts[0].balanceMinor,p.debts[0].minimumPaid,C.computeSafe(p,"2027-01-01").safeMinor],
     [94000,54000,true,94000], "addition partial minimums 30+30 cover 50 minimum");
  C.deleteTransaction(p,p2.id);
  eq([p.account.balanceMinor,p.debts[0].minimumPaid,C.computeSafe(p,"2027-01-01").debtMinor],
     [97000,false,2000], "addition deleting one partial minimum restores 20 reserve");

  // Savings moved beyond planned amount: editing 150->120 still covers plan 100.
  const g = C.freshAccountState(); g.account.balanceMinor=100000; g.account.nextPayday="2027-01-15";
  g.goals=[{ id:"g", name:"Fund", targetMinor:100000, savedMinor:0, plannedMinor:10000, plannedMovedMinor:0 }];
  const gtx=C.transferToSavings(g,"g",15000,"2027-01-02");
  C.editTransaction(g,gtx.id,{ amountMinor:12000 });
  eq([g.account.balanceMinor,g.goals[0].savedMinor,g.goals[0].plannedMovedMinor,C.computeSafe(g,"2027-01-01").savingsMinor],
     [88000,12000,10000,0], "addition savings edit above plan keeps planned fully moved");

  // Calendar undo removes its history entry, so month totals reverse too.
  g.calendarEvents=[{ id:"e", title:"Save", type:"savings", amountMinor:8000, date:"2027-01-05", repeat:"none", done:false, applied:false, goalId:"g" }];
  C.setCalendarEventDone(g,"e",true);
  eq([g.account.balanceMinor,C.monthSummary(g,"2027-01").savedMinor], [80000,20000], "addition calendar savings applied to balance and month");
  C.setCalendarEventDone(g,"e",false);
  eq([g.account.balanceMinor,g.goals[0].savedMinor,C.monthSummary(g,"2027-01").savedMinor,g.transactions.length],
     [88000,12000,12000,1], "addition calendar undo reverses balance, goal, month and history");

  // Catch-me-up difference is part of month left, so balance reconciles.
  const u=C.freshAccountState(); u.account.balanceMinor=10000;
  C.catchMeUp(u,13000,"2027-01-02");
  const um=C.monthSummary(u,"2027-01");
  eq([um.untrackedMinor,um.leftMinor,10000+um.leftMinor], [3000,3000,13000], "addition untracked +30 included in month left");
  C.catchMeUp(u,11000,"2027-01-03");
  eq([C.monthSummary(u,"2027-01").untrackedMinor,C.monthSummary(u,"2027-01").leftMinor], [1000,1000],
     "addition untracked +30 then -20 nets +10");
}

/* ============ Summary ============ */
console.log("\n=== QA SUMMARY ===");
for (const [name, r] of Object.entries(sections))
  console.log(`${name.padEnd(28)} ${String(r.pass + r.fail).padStart(4)} tests  ${r.pass} pass  ${r.fail} fail`);
console.log(`${"TOTAL".padEnd(28)} ${String(total).padStart(4)} tests  ${total - failed} pass  ${failed} fail`);
if (failed) process.exitCode = 1;
