import assert from "node:assert/strict";
import {
  addDaysISO, applyExpense, billsToICS, catchMeUp, computeSafe, debtOrder,
  defaultState, parseBackup, payBill, serializeBackup, todayISO, toMinor,
} from "../calc.js";

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.message}`); process.exitCode = 1; }
}

function acceptanceState() {
  const today = todayISO();
  const s = defaultState();
  s.onboarded = true;
  s.settings.bufferMinor = toMinor(50);
  s.account.balanceMinor = toMinor(1000);
  s.account.nextPayday = addDaysISO(today, 10);
  s.bills = [{ id: "b1", name: "Bill", amountMinor: toMinor(400), dueDate: addDaysISO(today, 3), paid: false, paidAt: null, repeat: "none" }];
  s.goals = [{ id: "g1", name: "Savings", targetMinor: toMinor(500), savedMinor: 0, plannedMinor: toMinor(100), plannedMovedMinor: 0 }];
  s.debts = [{ id: "d1", name: "Card", balanceMinor: toMinor(600), minimumMinor: toMinor(50), dueDate: addDaysISO(today, 5), minimumPaid: false, apr: 20 }];
  return s;
}

check("acceptance: safe = 400, per day = 40", () => {
  const r = computeSafe(acceptanceState());
  assert.equal(r.safeMinor, toMinor(400));
  assert.equal(r.perDayMinor, toMinor(40));
  assert.equal(r.days, 10);
});

check("acceptance: expense 25 -> safe 375, per day 37.50", () => {
  const s = acceptanceState();
  applyExpense(s, { amountMinor: toMinor(25), categoryId: "food" });
  const r = computeSafe(s);
  assert.equal(r.safeMinor, toMinor(375));
  assert.equal(r.perDayMinor, toMinor(37.5));
});

check("acceptance: pay 400 bill -> balance 575, safe stays 375", () => {
  const s = acceptanceState();
  applyExpense(s, { amountMinor: toMinor(25), categoryId: "food" });
  payBill(s, "b1");
  assert.equal(s.account.balanceMinor, toMinor(575));
  assert.equal(computeSafe(s).safeMinor, toMinor(375));
});

check("overdue unpaid bill still counts", () => {
  const s = acceptanceState();
  s.bills[0].dueDate = addDaysISO(todayISO(), -2);
  const r = computeSafe(s);
  assert.equal(r.safeMinor, toMinor(400));
  assert.equal(r.overdueBills.length, 1);
});

check("bill due after payday does not count", () => {
  const s = acceptanceState();
  s.bills[0].dueDate = addDaysISO(todayISO(), 12);
  assert.equal(computeSafe(s).safeMinor, toMinor(800));
});

check("negative result shows plain shortfall", () => {
  const s = acceptanceState();
  s.account.balanceMinor = toMinor(300);
  const r = computeSafe(s);
  assert.equal(r.isNegative, true);
  assert.equal(r.shortfallMinor, toMinor(300));
});

check("per-day uses minimum 1 day when payday is today/past", () => {
  const s = acceptanceState();
  s.account.nextPayday = todayISO();
  s.bills = []; s.goals = []; s.debts = []; s.settings.bufferMinor = 0;
  const r = computeSafe(s);
  assert.equal(r.days, 1);
  assert.equal(r.perDayMinor, r.safeMinor);
});

check("catch me up labels difference untracked, no guilt maths", () => {
  const s = acceptanceState();
  const diff = catchMeUp(s, toMinor(940));
  assert.equal(diff, toMinor(-60));
  assert.equal(s.account.balanceMinor, toMinor(940));
  assert.equal(s.transactions[0].type, "untracked");
  assert.equal(s.transactions[0].note, "Untracked difference");
});

check("backup serialize/restore round-trip", () => {
  const s = acceptanceState();
  applyExpense(s, { amountMinor: toMinor(12.34), categoryId: "fun", note: "Book" });
  const restored = parseBackup(serializeBackup(s));
  assert.equal(restored.account.balanceMinor, s.account.balanceMinor);
  assert.equal(restored.bills[0].amountMinor, toMinor(400));
  assert.equal(restored.transactions[0].note, "Book");
  assert.equal(computeSafe(restored).safeMinor, computeSafe(s).safeMinor);
});

check("backup restore rejects a non-PayClear file", () => {
  assert.throws(() => parseBackup('{"hello":1}'));
});

check("debt order: highest interest and smallest balance", () => {
  const debts = [
    { id: "a", name: "A", balanceMinor: 90000, apr: 5 },
    { id: "b", name: "B", balanceMinor: 20000, apr: 25 },
  ];
  assert.equal(debtOrder(debts, "interest")[0].id, "b");
  assert.equal(debtOrder(debts, "smallest")[0].id, "b");
  assert.equal(debtOrder(debts, "interest")[1].id, "a");
});

check("ICS export contains unpaid bills only", () => {
  const s = acceptanceState();
  const ics = billsToICS(s);
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /Bill due: Bill/);
  payBill(s, "b1");
  assert.doesNotMatch(billsToICS(s), /Bill due: Bill/);
});

check("integer minor units avoid float drift", () => {
  const s = acceptanceState();
  for (let i = 0; i < 10; i++) applyExpense(s, { amountMinor: toMinor(0.1) });
  assert.equal(s.account.balanceMinor, toMinor(999));
});

console.log(`\n${passed} checks passed${process.exitCode ? " (with failures above)" : ""}.`);
