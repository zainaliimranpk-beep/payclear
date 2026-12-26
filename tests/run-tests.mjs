import assert from "node:assert/strict";
import {
  COLOR_THEMES, CURRENCIES, DEMO_CHANGE_LIMIT, SHARE_LINK_MAX,
  addDaysISO, applyBudgetTemplate, applyDebtPayment, applyExpense, applyIncome, archiveYear, billsToICS,
  actualEntriesForDate, calendarGrid, calendarItemsForDate, calendarMonthTotals, canDemoChange, catchMeUp, computeSafe, cycleLifeGoalStatus, debtExtraSimulation, debtOrder, debtProjection, debtSummary,
  defaultState, deleteCalendarEvent, deleteTransaction, demoChangesLeft, demoLink, demoState, editTransaction, envelopeStatus,
  filterTransactions, friendlyDateLabel, goalPlanner, incomeReceivedForSource, insights, lifeGoalMoney, lifeGoalMonthlyTotal, makeSpaceId, monthSummary, neededPerMonth, nextDemoUsed, nextPaydays,
  nextOccurrence, nextPaydayAfter, parseBackup, parseDemoUsed, pauseCountdown, personalLink, payBill, recentCategoryIds,
  accountSpaceId, authGateDecision, canonicalAppRedirect, decodeShare, emailTypoSuggestion, isDemoShareOrigin, isDisposableEmail, validateEmail, isFreshState, encodeShare, isValidEmail, isValidPassword, isValidSharePayload, isValidShortShareId, remainingToBudget, requiredPerPeriod, safeSharePercent, sanitizeSpaceId, savingsPace, serializeBackup, setCalendarEventDone, setupProgress, shareLink, sharePreviewUrl, shareSummaryText, sharedBackUrl, shareableState, shortShareLink, shouldShowOnboarding, storageNames, shiftMonth, todayISO,
  signedTxMinor, toMinor, topCategories, trackEntry, transactionStats, transactionsToCSV, transferToSavings,
  upcomingCalendarItems, upcomingTimeline, validateMoneyInput, weeklySpending, whatIf, yearlyHighlights, yearlyReview,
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

check("backup restore rejects a non-ADHD-planner file", () => {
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


/* ---------- v2 planner tests ---------- */

check("v2: what-if simulator maths", () => {
  const w = whatIf(acceptanceState(), toMinor(100));
  assert.equal(w.safeAfterMinor, toMinor(300));
  assert.equal(w.perDayAfterMinor, toMinor(30));
  assert.equal(w.staysPositive, true);
  assert.equal(whatIf(acceptanceState(), toMinor(500)).staysPositive, false);
});

check("v2: income adds balance and advances payday", () => {
  const s = acceptanceState();
  const before = s.account.nextPayday;
  applyIncome(s, { amountMinor: toMinor(1800), advancePayday: true });
  assert.equal(s.account.balanceMinor, toMinor(2800));
  assert.equal(s.account.nextPayday, addDaysISO(before, 14)); // biweekly default
  assert.equal(s.transactions[0].type, "income");
  assert.equal(nextPaydayAfter("2026-12-23", "weekly"), "2026-12-30");
  assert.equal(nextPaydayAfter("2026-12-23", "monthly"), "2027-01-23");
  assert.equal(nextPaydayAfter("2026-12-23", "irregular"), "2026-12-23");
});

check("v2: transfer to savings moves balance and planned", () => {
  const s = acceptanceState();
  transferToSavings(s, "g1", toMinor(60));
  assert.equal(s.account.balanceMinor, toMinor(940));
  assert.equal(s.goals[0].savedMinor, toMinor(60));
  // Planned left is 40, so safe = 940 - 400 - 40 - 50 - 50 = 400 (unchanged).
  assert.equal(computeSafe(s).safeMinor, toMinor(400));
});

check("v2: edit and delete transaction adjust balance", () => {
  const s = acceptanceState();
  const tx = applyExpense(s, { amountMinor: toMinor(25), categoryId: "food" });
  editTransaction(s, tx.id, { amountMinor: toMinor(40), categoryId: "fun", date: todayISO(), note: "Edited" });
  assert.equal(s.account.balanceMinor, toMinor(960));
  assert.equal(s.transactions[0].note, "Edited");
  deleteTransaction(s, tx.id);
  assert.equal(s.account.balanceMinor, toMinor(1000));
  assert.equal(s.transactions.length, 0);
});

check("v2: recurring bills roll weekly and yearly", () => {
  assert.equal(nextOccurrence("2026-12-23", "weekly"), "2026-12-30");
  assert.equal(nextOccurrence("2026-12-23", "yearly"), "2027-12-23");
  assert.equal(nextOccurrence("2026-12-23", "none"), null);
  const s = acceptanceState();
  s.bills[0].repeat = "weekly";
  payBill(s, "b1");
  const next = s.bills.find((b) => !b.paid);
  assert.equal(next.dueDate, addDaysISO(todayISO(), 10));
});

check("v2: debt projection clears and extra helps", () => {
  const debts = [
    { id: "a", name: "Card", balanceMinor: toMinor(600), minimumMinor: toMinor(50), apr: 19.9 },
    { id: "b", name: "Store", balanceMinor: toMinor(180), minimumMinor: toMinor(25), apr: 9.5 },
  ];
  const base = debtProjection(debts, "interest", 0);
  const boosted = debtProjection(debts, "interest", toMinor(50));
  assert.equal(base.clears, true);
  assert.ok(base.months > 0 && base.months < 36);
  assert.ok(boosted.months < base.months);
  assert.ok(boosted.totalInterestMinor < base.totalInterestMinor);
  assert.equal(debtProjection([], "interest", 0).months, 0);
});

check("v2: goal planner periods and required amount", () => {
  const goal = { targetMinor: toMinor(500), savedMinor: toMinor(120), plannedMinor: toMinor(100) };
  assert.equal(goalPlanner(goal, toMinor(100)).periods, 4);
  assert.equal(requiredPerPeriod(goal, 4), toMinor(95));
  assert.equal(goalPlanner({ targetMinor: 100, savedMinor: 100 }, 0).periods, 0);
});

check("v2: timeline, weekly spending, insights", () => {
  const s = demoState();
  const items = upcomingTimeline(s, todayISO(), 30);
  assert.ok(items.some((i) => i.kind === "payday"));
  assert.ok(items.some((i) => i.kind === "bill"));
  assert.deepEqual([...items].sort((a, b) => a.date.localeCompare(b.date)).map((i) => i.date),
    items.map((i) => i.date));
  const week = weeklySpending(s);
  assert.equal(week.length, 7);
  assert.ok(week.reduce((a, d) => a + d.spentMinor, 0) > 0);
  const ins = insights(s);
  assert.equal(ins.billsCovered, true);
  assert.ok(ins.biggestCategory);
  assert.ok(ins.savedTotalMinor > 0);
});

check("v2: history filter, recent categories, CSV export", () => {
  const s = demoState();
  assert.ok(filterTransactions(s, { query: "groceries" }).length >= 1);
  assert.ok(filterTransactions(s, { type: "income" }).every((t) => t.type === "income"));
  assert.equal(recentCategoryIds(s, 2)[0], "food");
  const csv = transactionsToCSV(s);
  assert.match(csv, /^date,type,category,note,amount/);
  assert.match(csv, /"Groceries",-18\.50/);
  assert.match(csv, /income/);
});

check("v2: budget template sets limits from income", () => {
  const s = defaultState();
  assert.equal(applyBudgetTemplate(s, "gentle", toMinor(2000)), true);
  assert.equal(s.categories.find((c) => c.id === "food").limitMinor, toMinor(360));
  assert.equal(applyBudgetTemplate(s, "nope", toMinor(2000)), false);
});

check("v2: validation, pause countdown, safe share", () => {
  assert.ok(validateMoneyInput(""));
  assert.ok(validateMoneyInput("-5"));
  assert.ok(validateMoneyInput("0"));
  assert.equal(validateMoneyInput("25.50"), null);
  const future = { reviewAt: new Date(Date.now() + 5 * 3600000).toISOString() };
  assert.equal(pauseCountdown(future).due, false);
  assert.match(pauseCountdown(future).label, /left/);
  assert.equal(pauseCountdown({ reviewAt: new Date(Date.now() - 1000).toISOString() }).due, true);
  assert.equal(safeSharePercent(computeSafe(acceptanceState())), 40);
});

check("v2: demo still matches acceptance safe number", () => {
  const r = computeSafe(demoState());
  assert.equal(r.safeMinor, toMinor(400));
  assert.equal(r.perDayMinor, toMinor(40));
});

/* ---------- v3 planner tests ---------- */

check("v3: currencies and themes are complete", () => {
  assert.ok(CURRENCIES.length >= 30);
  assert.ok(CURRENCIES.every((c) => c.code && c.symbol && c.name));
  assert.equal(Object.keys(COLOR_THEMES).length, 6); // incl. Soft pink
  for (const th of Object.values(COLOR_THEMES)) assert.ok(th.vars["--accent"] && th.vars["--bg"]);
});

check("v3: month summary KPIs", () => {
  const s = demoState();
  const month = todayISO().slice(0, 7);
  const sum = monthSummary(s, month);
  assert.equal(sum.incomeMinor, toMinor(1950));
  assert.equal(sum.savedMinor, toMinor(150));
  assert.equal(sum.debtPaidMinor, toMinor(50));
  assert.ok(sum.spentMinor > 0);
  assert.equal(sum.leftMinor, sum.incomeMinor - sum.outMinor);
  assert.equal(sum.balanceMinor, toMinor(1000));
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
});

check("v3: envelope status levels and income sources", () => {
  const s = demoState();
  const month = todayISO().slice(0, 7);
  const food = s.categories.find((c) => c.id === "food");
  const st = envelopeStatus(s, food, month);
  assert.equal(st.spentMinor, toMinor(40.5));
  assert.equal(st.level, "ok");
  food.limitMinor = toMinor(45);
  s.settings.rollover = false;
  assert.equal(envelopeStatus(s, food, month).level, "near");
  food.limitMinor = toMinor(30);
  assert.equal(envelopeStatus(s, food, month).level, "over");
  assert.equal(incomeReceivedForSource(s, "demo-pay", month), toMinor(1800));
  assert.equal(incomeReceivedForSource(s, "demo-side", month), toMinor(150));
});

check("v3: calendar grid is Monday-first and items resolve", () => {
  const weeks = calendarGrid(2026, 11); // December 2026, 1st is a Tuesday
  assert.equal(weeks[0][0].date, "2026-11-30"); // Monday
  assert.equal(weeks[0][1].date, "2026-12-01");
  assert.ok(weeks.flat().some((c) => c.date === "2026-12-31" && c.inMonth));
  const s = demoState();
  const rentDay = s.bills[0].dueDate;
  assert.ok(calendarItemsForDate(s, rentDay).some((i) => i.kind === "bill" && i.source === "bill"));
  assert.ok(calendarItemsForDate(s, s.account.nextPayday).some((i) => i.title === "Payday"));
  assert.ok(upcomingCalendarItems(s, todayISO(), 30).length >= 4);
});

check("v3: calendar event done applies money once and repeats", () => {
  const s = demoState();
  const ev = s.calendarEvents.find((e) => e.id === "demo-ev-1"); // income 150 (side work)
  setCalendarEventDone(s, ev.id, true);
  assert.equal(s.account.balanceMinor, toMinor(1150));
  assert.equal(ev.done, true);
  assert.ok(s.calendarEvents.some((e) => e.title === ev.title && !e.done && e.date > ev.date));
  setCalendarEventDone(s, ev.id, false);
  assert.equal(s.account.balanceMinor, toMinor(1000));
  deleteCalendarEvent(s, ev.id);
  assert.ok(!s.calendarEvents.some((e) => e.id === ev.id));
});

check("v3: life goals cycle and needed-per-month", () => {
  assert.equal(cycleLifeGoalStatus("not-started"), "in-progress");
  assert.equal(cycleLifeGoalStatus("in-progress"), "done");
  assert.equal(cycleLifeGoalStatus("done"), "not-started");
  const goal = { targetMinor: toMinor(600), savedMinor: toMinor(120), targetDate: addDaysISO(todayISO(), 90) };
  const need = neededPerMonth(goal);
  assert.equal(need.months, 3);
  assert.equal(need.perMonthMinor, toMinor(160));
  assert.equal(neededPerMonth({ targetMinor: 100, savedMinor: 100 }).perMonthMinor, 0);
});

check("v3: track dialog entry types all move money correctly", () => {
  const s = demoState();
  trackEntry(s, { type: "spending", amountMinor: toMinor(10), targetId: "food", note: "Bread" });
  assert.equal(s.account.balanceMinor, toMinor(990));
  trackEntry(s, { type: "debt", amountMinor: toMinor(70), targetId: "demo-debt" });
  assert.equal(s.debts[0].balanceMinor, toMinor(530));
  assert.equal(s.transactions[0].debtId, "demo-debt");
  trackEntry(s, { type: "savings", amountMinor: toMinor(20), targetId: "demo-goal" });
  assert.equal(s.goals[0].savedMinor, toMinor(140));
  trackEntry(s, { type: "income", amountMinor: toMinor(100), targetId: "demo-side" });
  assert.equal(s.transactions[0].sourceId, "demo-side");
  assert.equal(s.account.balanceMinor, toMinor(990 - 70 - 20 + 100));
  // Recurring spending creates a monthly bill for next month.
  const billsBefore = s.bills.length;
  trackEntry(s, { type: "spending", amountMinor: toMinor(15), targetId: "subs", note: "Music", recurring: true });
  assert.equal(s.bills.length, billsBefore + 1);
  assert.equal(s.bills[s.bills.length - 1].repeat, "monthly");
});

check("v3: debt payment history delete restores balance", () => {
  const s = demoState();
  const tx = applyDebtPayment(s, "demo-debt", toMinor(80));
  assert.equal(s.debts[0].balanceMinor, toMinor(520));
  deleteTransaction(s, tx.id);
  assert.equal(s.debts[0].balanceMinor, toMinor(600));
  assert.equal(s.account.balanceMinor, toMinor(1000));
});

check("v3: yearly review, top categories, stats", () => {
  const s = demoState();
  const year = Number(todayISO().slice(0, 4));
  const months = yearlyReview(s, year);
  assert.equal(months.length, 12);
  assert.ok(months.reduce((a, m) => a + m.incomeMinor, 0) >= toMinor(1950));
  assert.ok(months.every((m) => m.netMinor === m.incomeMinor - m.outMinor));
  const tops = topCategories(s, year);
  assert.ok(tops.length > 0 && tops[0].totalMinor >= tops[tops.length - 1].totalMinor);
  const stats = transactionStats(s.transactions);
  assert.equal(stats.count, s.transactions.length);
  assert.ok(stats.averageMinor > 0);
});

check("v3: archive year snapshots and clears, keeps goals and debts", () => {
  const s = demoState();
  const year = Number(todayISO().slice(0, 4));
  const summary = archiveYear(s, year);
  assert.equal(summary.year, year);
  assert.ok(summary.incomeMinor >= toMinor(1950));
  assert.equal(s.yearArchives.length, 1);
  assert.ok(s.transactions.every((tx) => !tx.date.startsWith(String(year))));
  assert.equal(s.goals.length, 3);
  assert.equal(s.debts.length, 2);
  assert.equal(s.lifeGoals.length, 3);
  assert.deepEqual(s.monthNotes, {});
});

check("v3: old v2 backup migrates with safe defaults", () => {
  const old = defaultState();
  delete old.incomeSources; delete old.lifeGoals; delete old.monthNotes;
  delete old.calendarEvents; delete old.yearArchives;
  delete old.settings.colorTheme; delete old.settings.envelopeMode;
  const restored = parseBackup(JSON.stringify({ state: old }));
  assert.deepEqual(restored.incomeSources, []);
  assert.deepEqual(restored.lifeGoals, []);
  assert.deepEqual(restored.monthNotes, {});
  assert.equal(restored.settings.colorTheme, "garden");
  assert.equal(restored.settings.envelopeMode, "actual");
  assert.equal(restored.version, 5);
});

check("v3: demo is rich and still matches acceptance safe number", () => {
  const s = demoState();
  assert.equal(s.categories.length, 19);
  assert.equal(s.incomeSources.length, 2);
  assert.equal(s.lifeGoals.length, 3);
  assert.ok(s.calendarEvents.length >= 3);
  assert.ok(Object.keys(s.monthNotes).length >= 1);
  const r = computeSafe(s);
  assert.equal(r.safeMinor, toMinor(400));
  assert.equal(r.perDayMinor, toMinor(40));
});

check("v4: demo counter gives 15 changes then locks", () => {
  assert.equal(DEMO_CHANGE_LIMIT, 15);
  let used = parseDemoUsed(null);
  assert.equal(demoChangesLeft(used), 15);
  for (let i = 0; i < 15; i++) { assert.ok(canDemoChange(used)); used = nextDemoUsed(used); }
  assert.equal(used, 15);
  assert.equal(demoChangesLeft(used), 0);
  assert.equal(canDemoChange(used), false);
  assert.equal(nextDemoUsed(used), 15); // never past the limit
  assert.equal(parseDemoUsed("12"), 12);
  assert.equal(parseDemoUsed("nonsense"), 0);
  assert.equal(parseDemoUsed(-4), 0);
  assert.equal(parseDemoUsed(99), 15);
});

check("v4: space ids are sanitized", () => {
  assert.equal(sanitizeSpaceId("pc-abc123"), "pc-abc123");
  assert.equal(sanitizeSpaceId("  Buyer-1042-X7K2 "), "buyer-1042-x7k2");
  assert.equal(sanitizeSpaceId("demo"), "demo");
  assert.equal(sanitizeSpaceId(""), null);
  assert.equal(sanitizeSpaceId("ab"), null);
  assert.equal(sanitizeSpaceId("../etc/passwd"), null);
  assert.equal(sanitizeSpaceId("has space"), null);
  assert.equal(sanitizeSpaceId("under_score"), null);
  assert.equal(sanitizeSpaceId(null), null);
  assert.equal(sanitizeSpaceId(42), null);
});

check("v4: each space has isolated storage names", () => {
  const a = storageNames("pc-aaaa1111");
  const b = storageNames("pc-bbbb2222");
  const demo = storageNames("demo");
  const plain = storageNames(null);
  assert.notEqual(a.dbName, b.dbName);
  assert.notEqual(a.keyPrefix, b.keyPrefix);
  assert.notEqual(a.dbName, demo.dbName);
  assert.notEqual(a.keyPrefix, plain.keyPrefix);
  assert.equal(plain.dbName, "payclear-db");
  assert.equal(plain.keyPrefix, "payclear:");
  assert.equal(storageNames("BAD ID!").dbName, "payclear-db"); // invalid falls back to default
});

check("v4: personal and demo links", () => {
  const base = "https://example.com/payclear/?tab=plan#top";
  assert.equal(personalLink(base, "pc-abc123"), "https://example.com/payclear/?space=pc-abc123");
  assert.equal(demoLink(base), "https://example.com/payclear/?demo=1");
  assert.equal(personalLink(base, "bad id"), "https://example.com/payclear/");
  const id = makeSpaceId(new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12]));
  assert.equal(id, "pc-0102030405060708090a0b0c");
  assert.equal(sanitizeSpaceId(id), id);
  assert.equal(makeSpaceId([1,2,3]), null);
});


/* ---------- v5 comparison-gap tests ---------- */

check("v5: remaining to budget = expected income minus budgeted", () => {
  const s = demoState();
  const rb = remainingToBudget(s);
  assert.equal(rb.expectedMinor, toMinor(1950));
  assert.equal(rb.budgetedMinor, toMinor(1540));
  assert.equal(rb.remainingMinor, toMinor(410));
  assert.equal(rb.receivedMinor, toMinor(1950));
  const plain = defaultState();
  plain.incomeSources = [{ id: "x", name: "Pay", expectedMinor: toMinor(1000) }];
  plain.categories = [{ id: "a", name: "A", limitMinor: toMinor(1300) }];
  assert.equal(remainingToBudget(plain).remainingMinor, toMinor(-300));
});

check("v5: savings monthly-needed and on-track pace", () => {
  const s = demoState();
  const goal = { id: "g", name: "Fund", targetMinor: toMinor(600), savedMinor: toMinor(120),
    targetDate: addDaysISO(todayISO(), 90) };
  s.transactions = [{ id: "t", type: "savings", amountMinor: toMinor(160), goalId: "g", date: todayISO(), categoryId: "other" }];
  const pace = savingsPace(s, goal);
  assert.equal(pace.perMonthMinor, toMinor(160)); // 480 left over 3 months
  assert.equal(pace.contributedMinor, toMinor(160));
  assert.equal(pace.onTrack, true);
  s.transactions[0].amountMinor = toMinor(50);
  assert.equal(savingsPace(s, goal).onTrack, false);
  assert.equal(savingsPace(s, { ...goal, savedMinor: toMinor(600) }).done, true);
  assert.equal(savingsPace(s, { ...goal, targetDate: null }).onTrack, null);
});

check("v5: debt summary and extra-payment interest saved", () => {
  const s = demoState();
  const ds = debtSummary(s);
  assert.equal(ds.totalMinor, toMinor(780));
  assert.equal(ds.minimumsMinor, toMinor(75));
  assert.ok(ds.paymentsCount >= 12); // current + previous + sample-year months
  assert.equal(ds.paymentsTotalMinor, toMinor(50) * ds.paymentsCount);
  const sim = debtExtraSimulation(s.debts, "interest", toMinor(50));
  assert.ok(sim.interestSavedMinor > 0);
  assert.ok(sim.monthsSaved > 0);
  assert.ok(sim.payoffDate > todayISO());
  assert.ok(sim.payoffDate < sim.basePayoffDate);
  const none = debtExtraSimulation(s.debts, "interest", 0);
  assert.equal(none.interestSavedMinor, 0);
  assert.equal(none.monthsSaved, 0);
});

check("v5: calendar month and weekly totals", () => {
  const s = demoState();
  const month = todayISO().slice(0, 7);
  const ct = calendarMonthTotals(s, month);
  assert.ok(ct.count >= 3);
  assert.ok(ct.scheduledOutMinor > 0);
  assert.equal(ct.weeks.reduce((a, w) => a + w.outMinor, 0), ct.scheduledOutMinor);
  assert.equal(ct.weeks.reduce((a, w) => a + w.count, 0), ct.count);
});

check("v5: yearly highlights and fuller demo year", () => {
  const s = demoState();
  const year = Number(todayISO().slice(0, 4));
  const hl = yearlyHighlights(s, year);
  assert.ok(hl.activeMonths >= 10, `active months ${hl.activeMonths}`);
  assert.ok(hl.savedMinor >= toMinor(200)); // contributions reconcile to fund balances (390 total)
  assert.ok(hl.debtPaidMinor >= toMinor(500));
  assert.ok(hl.bestMonth && hl.bestMonth.month.startsWith(String(year)));
  // Acceptance numbers unchanged by the fuller sample year.
  const r = computeSafe(s);
  assert.equal(r.safeMinor, toMinor(400));
  assert.equal(r.perDayMinor, toMinor(40));
});

check("v5: guided setup progress and next paydays", () => {
  const s = demoState();
  const prog = setupProgress(s);
  assert.equal(prog.total, 8);
  assert.equal(prog.doneCount, 8);
  assert.equal(prog.percent, 100);
  const fresh = setupProgress(defaultState());
  assert.ok(fresh.doneCount < 8);
  const paydays = nextPaydays(s, 3);
  assert.equal(paydays.length, 3);
  assert.equal(paydays[0], s.account.nextPayday);
  assert.ok(paydays[1] > paydays[0]); // monthly demo pay
  s.settings.payFrequency = "irregular";
  assert.equal(nextPaydays(s, 3).length, 1);
});

check("v5: everyday goal money target and monthly total", () => {
  const s = demoState();
  assert.equal(lifeGoalMonthlyTotal(s), toMinor(45));
  const g = s.lifeGoals.find((x) => x.targetMinor);
  const m = lifeGoalMoney(g);
  assert.equal(m.hasMoney, true);
  assert.equal(m.leftMinor, toMinor(90));
  assert.equal(m.neededMonthlyMinor, toMinor(45)); // 90 over ~2 months
  assert.equal(lifeGoalMoney({ title: "Walk" }).hasMoney, false);
});

check("v5: track dialog bill type schedules a bill, balance untouched", () => {
  const s = demoState();
  const before = s.account.balanceMinor;
  const billsBefore = s.bills.length;
  const tx = trackEntry(s, { type: "bill", amountMinor: toMinor(65), targetId: "home",
    date: addDaysISO(todayISO(), 5), note: "Electricity", recurring: true });
  assert.equal(s.bills.length, billsBefore + 1);
  assert.equal(s.account.balanceMinor, before);
  const bill = s.bills[s.bills.length - 1];
  assert.equal(bill.name, "Electricity");
  assert.equal(bill.repeat, "monthly");
  assert.equal(bill.paid, false);
  assert.equal(tx.scheduled, true);
  // It now counts against safe-to-spend (due before payday).
  assert.equal(computeSafe(s).safeMinor, toMinor(400 - 65));
});

check("v5: name personalization defaults and demo name", () => {
  assert.equal(defaultState().settings.name, "");
  assert.equal(demoState().settings.name, "Alex");
  const restored = parseBackup(JSON.stringify({ state: { ...defaultState(), settings: { name: "Sam" } } }));
  assert.equal(restored.settings.name, "Sam");
});


check("share: encode/decode round-trip with demo-sized state", () => {
  const s = demoState();
  const link = shareLink("https://example.test/app?space=pc-secret#old", s);
  assert.ok(link.startsWith("https://example.test/app#share=1."));
  assert.ok(!link.includes("pc-secret"), "sender space id must not leak");
  console.log(`      demo share link length: ${link.length} chars (warn over ${SHARE_LINK_MAX})`);
  assert.ok(link.length < SHARE_LINK_MAX);
  const back = decodeShare(link.split("#share=")[1]);
  assert.equal(back.state.transactions.length, s.transactions.length);
  assert.equal(computeSafe(back.state).safeMinor, toMinor(400));
  assert.equal(back.state.settings.demo, false);
});

check("share: sensitive fields stripped, no bank details in payload", () => {
  const s = demoState();
  s.settings.etsyLink = "https://etsy.example/shop";
  s.bankPassword = "hunter2";
  s.account.accountNumber = "12345678";
  const payload = encodeShare(s);
  assert.ok(!payload.includes("hunter2") && !payload.includes("12345678"));
  const back = decodeShare(payload);
  assert.equal(back.state.settings.etsyLink, "");
  assert.equal(back.state.bankPassword, undefined);
  assert.equal(back.state.account.accountNumber, undefined);
  assert.equal(shareableState(s).settings.demo, false);
});

check("share: corrupted or truncated link fails kindly", () => {
  const payload = encodeShare(demoState());
  assert.throws(() => decodeShare(payload.slice(0, -30)), /incomplete or damaged/);
  assert.throws(() => decodeShare(payload.slice(0, 20) + "AAAA" + payload.slice(24)), /incomplete or damaged/);
  assert.throws(() => decodeShare("not-a-link"), /incomplete or damaged/);
  assert.throws(() => decodeShare(""), /incomplete or damaged/);
});

check("share: shared space is isolated from recipient space", () => {
  const shared = storageNames("shared-abcd1234");
  const mine = storageNames(null);
  const personal = storageNames("pc-0123456789abcdef01234567");
  assert.notEqual(shared.dbName, mine.dbName);
  assert.notEqual(shared.keyPrefix, mine.keyPrefix);
  assert.notEqual(shared.dbName, personal.dbName);
});

check("share: summary text has safe/per-day/bills/totals, no bank details", () => {
  const text = shareSummaryText(demoState());
  assert.ok(text.includes("$400"));
  assert.ok(text.includes("$40 a day"));
  assert.ok(text.includes("Rent share"));
  assert.ok(text.includes("Savings:"));
  assert.ok(text.includes("Debt:"));
  assert.ok(text.includes("no bank details"));
});

check("short share: id validation and link building", () => {
  assert.equal(isValidShortShareId("AbCd1234"), true);
  assert.equal(isValidShortShareId("short"), false);
  assert.equal(isValidShortShareId("AbCd12345"), false);
  assert.equal(isValidShortShareId("AbCd-234"), false);
  assert.equal(isValidShortShareId(""), false);
  assert.equal(isValidShortShareId(null), false);
  assert.equal(shortShareLink("https://payclear-phi.vercel.app/?demo=1#x", "AbCd1234"),
    "https://payclear-phi.vercel.app/?s=AbCd1234");
  assert.equal(shortShareLink("https://example.com/", "bad"), "");
});

check("short share: payload validation matches encodeShare output", () => {
  assert.equal(isValidSharePayload(encodeShare(demoState())), true);
  assert.equal(isValidSharePayload("hello"), false);
  assert.equal(isValidSharePayload("1.abc.123"), false);
  assert.equal(isValidSharePayload("2.abc.0123abcd"), false);
  assert.equal(isValidSharePayload(""), false);
  assert.equal(isValidSharePayload(null), false);
  assert.equal(isValidSharePayload("1." + "a".repeat(200001) + ".0123abcd"), false);
});

// Backend function (api/share.js) with a fake KV REST endpoint.
import { createRequire } from "node:module";
const shareHandler = createRequire(import.meta.url)("../api/share.js");

function fakeRes() {
  return {
    statusCode: null, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; },
    end(text) { this.body = JSON.parse(text); },
  };
}
async function asyncCheck(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.message}`); process.exitCode = 1; }
}

await asyncCheck("api/share: 501 when storage not configured", async () => {
  delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  const res = fakeRes();
  await shareHandler({ method: "POST", body: { data: encodeShare(demoState()) } }, res);
  assert.equal(res.statusCode, 501);
  assert.equal(res.body.error, "storage_not_configured");
});

await asyncCheck("api/share: POST stores, GET returns, expiry set, bad input rejected", async () => {
  process.env.KV_REST_API_URL = "https://kv.example";
  process.env.KV_REST_API_TOKEN = "test-token";
  const store = new Map(); const commands = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    assert.equal(opts.headers.Authorization, "Bearer test-token");
    const cmd = JSON.parse(opts.body); commands.push(cmd);
    let result = null;
    if (cmd[0] === "SET") {
      if (!(cmd.includes("NX") && store.has(cmd[1]))) { store.set(cmd[1], cmd[2]); result = "OK"; }
    } else if (cmd[0] === "GET") result = store.get(cmd[1]) ?? null;
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  try {
    const payload = encodeShare(demoState());
    let res = fakeRes();
    await shareHandler({ method: "POST", body: { data: payload } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(isValidShortShareId(res.body.id), true);
    assert.equal(res.body.expiresInDays, 30);
    assert.ok(commands[0].includes("EX") && commands[0].includes(30 * 24 * 60 * 60));

    const id = [...store.keys()][0].replace("payclear:share:", "");
    res = fakeRes();
    await shareHandler({ method: "GET", url: `/api/share?id=${id}` }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(decodeShare(res.body.data).state.settings.name, "Alex");

    res = fakeRes();
    await shareHandler({ method: "GET", url: "/api/share?id=ZZZZ9999" }, res);
    assert.equal(res.statusCode, 404);
    res = fakeRes();
    await shareHandler({ method: "GET", url: "/api/share?id=bad!" }, res);
    assert.equal(res.statusCode, 400);
    res = fakeRes();
    await shareHandler({ method: "POST", body: { data: "not-a-payload" } }, res);
    assert.equal(res.statusCode, 400);
    res = fakeRes();
    await shareHandler({ method: "POST", body: { data: "1." + "a".repeat(200001) + ".0123abcd" } }, res);
    assert.equal(res.statusCode, 413);
    res = fakeRes();
    await shareHandler({ method: "DELETE", url: "/api/share" }, res);
    assert.equal(res.statusCode, 405);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  }
});


/* ---------- accounts: credentials in DB, budget stays local ---------- */
check("auth: email/password validation and gate decision", () => {
  assert.equal(isValidEmail("Alex@Example.com"), true);
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail("a@b"), false);
  // Strict format: dots, labels, TLD, length, spaces.
  for (const bad of [".a@b.co","a.@b.co","a..b@b.co","a@-b.co","a@b-.co","a@b..co","a@b.c0","a@b.1c",
    "a b@b.co","a@b_co.com",`${"a".repeat(65)}@b.co`,`a@${"b".repeat(64)}.co`,"a@[127.0.0.1]"])
    assert.equal(isValidEmail(bad), false, bad);
  for (const good of ["first.last+tag@sub.domain.co.uk","a_b-c@e-f.example","u@xn--nxasmq6b.example"])
    assert.equal(isValidEmail(good), true, good);
  // Typo suggestion is a hint only; the address itself stays valid/unchanged.
  assert.equal(emailTypoSuggestion("Alex@Gmial.com"), "alex@gmail.com");
  assert.equal(emailTypoSuggestion("alex@gmail.com"), null);
  assert.equal(validateEmail("alex@gmial.com").ok, true);
  // Disposable blocked only when asked (register), not format-invalid.
  assert.equal(isDisposableEmail("x@sub.mailinator.com"), true);
  assert.equal(isValidEmail("x@mailinator.com"), true);
  assert.equal(validateEmail("x@mailinator.com", { blockDisposable: true }).reason, "disposable");
  assert.equal(validateEmail("x@mailinator.com").ok, true);
  assert.equal(isValidPassword("1234567"), false);
  assert.equal(isValidPassword("12345678"), true);
  // Offline file copy: no login scene. Demo/share: open. Online app: check.
  assert.equal(authGateDecision({ protocol: "file:" }), "open");
  assert.equal(authGateDecision({ protocol: "https:", demo: true }), "open");
  assert.equal(authGateDecision({ protocol: "https:", sharedSpace: true }), "open");
  assert.equal(authGateDecision({ protocol: "https:", shareLink: true }), "open");
  assert.equal(authGateDecision({ protocol: "https:" }), "check");
  assert.equal(authGateDecision({ protocol: "http:" }), "check");
  // Remember-me canonical domain: cookies are host-only, so old/demo
  // links must land on the one domain that holds the login cookie.
  assert.equal(canonicalAppRedirect("https://payclear-phi.vercel.app/?view=today"),
    "https://adhdplanner-app.vercel.app/?view=today");
  assert.equal(canonicalAppRedirect("https://payclear-phi.vercel.app/?demo=1"),
    "https://adhdplanner-demo.vercel.app/?demo=1");
  assert.equal(canonicalAppRedirect("https://adhdplanner-demo.vercel.app/"),
    "https://adhdplanner-demo.vercel.app/?demo=1");
  assert.equal(canonicalAppRedirect("https://adhdplanner-app.vercel.app/?demo=1"),
    "https://adhdplanner-demo.vercel.app/?demo=1");
  assert.equal(canonicalAppRedirect("https://adhdplanner-app.vercel.app/"), null);
  assert.equal(canonicalAppRedirect("https://adhdplanner-demo.vercel.app/?demo=1"), null);
  assert.equal(canonicalAppRedirect("https://payclear-phi.vercel.app/?s=AbCd1234"), null);
  assert.equal(canonicalAppRedirect("file:///tmp/ADHD-planner.html"), null);
  assert.equal(canonicalAppRedirect("not a url"), null);
});

check("auth: per-account local space is stable and isolated", () => {
  const a = accountSpaceId("Alex@Example.com");
  assert.equal(a, accountSpaceId(" alex@example.com "));
  assert.ok(a.startsWith("acct-"));
  assert.equal(sanitizeSpaceId(a), a);
  const b = accountSpaceId("sam@example.com");
  assert.notEqual(a, b);
  assert.notEqual(storageNames(a).dbName, storageNames(b).dbName);
  assert.notEqual(storageNames(a).keyPrefix, storageNames(b).keyPrefix);
  assert.notEqual(storageNames(a).dbName, storageNames(null).dbName);
  assert.equal(accountSpaceId(""), null);
});

const authHandler = createRequire(import.meta.url)("../api/auth.js");

await asyncCheck("api/auth: 501 when storage not configured", async () => {
  delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  const res = fakeRes();
  await authHandler({ method: "GET", headers: {} }, res);
  assert.equal(res.statusCode, 501);
  assert.equal(res.body.error, "storage_not_configured");
});

await asyncCheck("api/auth: register, duplicate, login, me, logout, hash not plain", async () => {
  process.env.KV_REST_API_URL = "https://kv.example";
  process.env.KV_REST_API_TOKEN = "test-token";
  const store = new Map();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const cmd = JSON.parse(opts.body);
    let result = null;
    if (cmd[0] === "SET") {
      if (!(cmd.includes("NX") && store.has(cmd[1]))) { store.set(cmd[1], cmd[2]); result = "OK"; }
    } else if (cmd[0] === "GET") result = store.get(cmd[1]) ?? null;
    else if (cmd[0] === "DEL") { result = store.delete(cmd[1]) ? 1 : 0; }
    else if (cmd[0] === "INCR") { result = (Number(store.get(cmd[1])) || 0) + 1; store.set(cmd[1], String(result)); }
    else if (cmd[0] === "EXPIRE") result = 1;
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  const call = async (req) => { const res = fakeRes(); await authHandler(req, res); return res; };
  try {
    // validation
    let res = await call({ method: "POST", headers: {}, body: { action: "register", email: "bad", password: "longenough" } });
    assert.equal(res.statusCode, 400); assert.equal(res.body.error, "invalid_email");
    res = await call({ method: "POST", headers: {}, body: { action: "register", email: "a@example.com", password: "short" } });
    assert.equal(res.statusCode, 400); assert.equal(res.body.error, "weak_password");

    // register -> 201 + HttpOnly session cookie, only credentials stored
    res = await call({ method: "POST", headers: {}, body: { action: "register", email: "Alex@Example.com", password: "correct horse", name: "Alex" } });
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.user.email, "alex@example.com");
    const cookie = res.headers["Set-Cookie"];
    assert.ok(cookie.includes("payclear_session=") && cookie.includes("HttpOnly") && cookie.includes("Secure"));
    assert.ok(cookie.includes("SameSite=Lax") && cookie.includes("Path=/"));
    assert.ok(cookie.includes("Max-Age=15552000") && cookie.includes("Expires="), "remembered 180 days");
    const userKeys = [...store.keys()].filter((k) => k.startsWith("payclear:user:"));
    assert.equal(userKeys.length, 1);
    const record = JSON.parse(store.get(userKeys[0]));
    assert.equal(record.email, "alex@example.com");
    assert.ok(record.salt && record.hash && record.hash !== "correct horse");
    assert.ok(!JSON.stringify(record).includes("correct horse"), "password never stored plain");
    assert.ok(!("transactions" in record) && !("balanceMinor" in record), "no budget data in DB");
    const sessionCookie = cookie.split(";")[0];

    // duplicate -> 409, original password still works
    res = await call({ method: "POST", headers: {}, body: { action: "register", email: "alex@example.com", password: "another password" } });
    assert.equal(res.statusCode, 409);

    // me with/without cookie
    res = await call({ method: "GET", headers: { cookie: sessionCookie } });
    assert.equal(res.statusCode, 200); assert.equal(res.body.user.name, "Alex");
    assert.equal(res.body.rememberedDays, 180);
    assert.ok(res.headers["Set-Cookie"].includes("Max-Age=15552000"), "visit renews cookie");
    assert.equal(res.headers["Set-Cookie"].split(";")[0], sessionCookie, "same token renewed");
    res = await call({ method: "GET", headers: {} });
    assert.equal(res.statusCode, 401);

    // wrong password and unknown user -> same generic 401
    res = await call({ method: "POST", headers: {}, body: { action: "login", email: "alex@example.com", password: "wrong password" } });
    assert.equal(res.statusCode, 401); assert.equal(res.body.error, "invalid_credentials");
    res = await call({ method: "POST", headers: {}, body: { action: "login", email: "nobody@example.com", password: "whatever123" } });
    assert.equal(res.statusCode, 401); assert.equal(res.body.error, "invalid_credentials");

    // login ok
    res = await call({ method: "POST", headers: {}, body: { action: "login", email: "alex@example.com", password: "correct horse" } });
    assert.equal(res.statusCode, 200);
    const cookie2 = res.headers["Set-Cookie"].split(";")[0];

    // logout kills the session
    res = await call({ method: "POST", headers: { cookie: cookie2 }, body: { action: "logout" } });
    assert.equal(res.statusCode, 200);
    res = await call({ method: "GET", headers: { cookie: cookie2 } });
    assert.equal(res.statusCode, 401);

    // rate limit: 10 failures then 429
    for (let i = 0; i < 10; i++) {
      await call({ method: "POST", headers: {}, body: { action: "login", email: "alex@example.com", password: "wrong password" } });
    }
    res = await call({ method: "POST", headers: {}, body: { action: "login", email: "alex@example.com", password: "correct horse" } });
    assert.equal(res.statusCode, 429);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  }
});

await asyncCheck("api/auth: recovery code register, reset, rotation, rate limit", async () => {
  process.env.KV_REST_API_URL = "https://kv.example";
  process.env.KV_REST_API_TOKEN = "test-token";
  const store = new Map();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const cmd = JSON.parse(opts.body);
    let result = null;
    if (cmd[0] === "SET") {
      if (!(cmd.includes("NX") && store.has(cmd[1]))) { store.set(cmd[1], cmd[2]); result = "OK"; }
    } else if (cmd[0] === "GET") result = store.get(cmd[1]) ?? null;
    else if (cmd[0] === "DEL") { result = store.delete(cmd[1]) ? 1 : 0; }
    else if (cmd[0] === "INCR") { result = (Number(store.get(cmd[1])) || 0) + 1; store.set(cmd[1], String(result)); }
    else if (cmd[0] === "EXPIRE") result = 1;
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  const call = async (req) => { const res = fakeRes(); await authHandler(req, res); return res; };
  const post = (body, cookie) => call({ method: "POST", headers: cookie ? { cookie } : {}, body });
  try {
    // code format helpers
    const { generateRecoveryCode, normalizeRecoveryCode, isValidRecoveryCode } = authHandler._test;
    assert.match(generateRecoveryCode(), /^[A-HJ-KM-NP-Z2-9]{4}(-[A-HJ-KM-NP-Z2-9]{4}){3}$/);
    assert.equal(normalizeRecoveryCode("abcd-efgh"), "ABCDEFGH");
    assert.equal(isValidRecoveryCode("ABCD-EFGH-JKMN-PQRS"), true);
    assert.equal(isValidRecoveryCode("ABCD-EFGH"), false);
    assert.equal(isValidRecoveryCode("ABCO-EFGH-JKMN-PQRS"), false); // O not in alphabet

    // register returns code once; only its hash is stored
    let res = await post({ action: "register", email: "sam@example.com", password: "first password", name: "Sam" });
    assert.equal(res.statusCode, 201);
    const code1 = res.body.recoveryCode;
    assert.ok(isValidRecoveryCode(code1));
    const cookie1 = res.headers["Set-Cookie"].split(";")[0];
    const record = () => JSON.parse(store.get([...store.keys()].find((k) => k.startsWith("payclear:user:"))));
    assert.ok(record().recoveryHash && record().recoverySalt);
    assert.ok(!JSON.stringify(record()).includes(code1.replace(/-/g, "")), "code never stored plain");
    assert.ok(!JSON.stringify(record()).includes(code1), "code never stored plain (grouped)");

    // generate-new requires login + current password; old code dies
    res = await post({ action: "generate-recovery-code", password: "first password" });
    assert.equal(res.statusCode, 401);
    res = await post({ action: "generate-recovery-code", password: "wrong password" }, cookie1);
    assert.equal(res.statusCode, 401);
    res = await post({ action: "generate-recovery-code", password: "first password" }, cookie1);
    assert.equal(res.statusCode, 200);
    const code2 = res.body.recoveryCode;
    assert.ok(isValidRecoveryCode(code2) && code2 !== code1);
    res = await post({ action: "reset-with-code", email: "sam@example.com", recoveryCode: code1, newPassword: "second password" });
    assert.equal(res.statusCode, 401); assert.equal(res.body.error, "invalid_recovery");

    // unknown email: same generic error
    res = await post({ action: "reset-with-code", email: "ghost@example.com", recoveryCode: code2, newPassword: "second password" });
    assert.equal(res.statusCode, 401); assert.equal(res.body.error, "invalid_recovery");

    // reset works (lowercase, no dashes accepted), rotates code, kills old session+password
    res = await post({ action: "reset-with-code", email: "sam@example.com",
      recoveryCode: code2.replace(/-/g, "").toLowerCase(), newPassword: "second password" });
    assert.equal(res.statusCode, 200);
    const code3 = res.body.recoveryCode;
    assert.ok(isValidRecoveryCode(code3) && code3 !== code2);
    const cookie3 = res.headers["Set-Cookie"].split(";")[0];
    res = await call({ method: "GET", headers: { cookie: cookie1 } });
    assert.equal(res.statusCode, 401, "old session invalidated by reset");
    res = await call({ method: "GET", headers: { cookie: cookie3 } });
    assert.equal(res.statusCode, 200);
    res = await post({ action: "login", email: "sam@example.com", password: "first password" });
    assert.equal(res.statusCode, 401, "old password dead");
    res = await post({ action: "login", email: "sam@example.com", password: "second password" });
    assert.equal(res.statusCode, 200, "new password works");
    res = await post({ action: "reset-with-code", email: "sam@example.com", recoveryCode: code2, newPassword: "third password" });
    assert.equal(res.statusCode, 401, "used code dead after rotation");

    // wrong-code rate limit: 10 failures then 429 even with the right code
    for (let i = 0; i < 9; i++) {
      await post({ action: "reset-with-code", email: "sam@example.com", recoveryCode: "AAAA-AAAA-AAAA-AAAA", newPassword: "third password" });
    }
    res = await post({ action: "reset-with-code", email: "sam@example.com", recoveryCode: code3, newPassword: "third password" });
    assert.equal(res.statusCode, 429);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  }
});

check("fresh unset-up state is detected (no shortfall alarm)", () => {
  const s = defaultState();
  assert.equal(isFreshState(s), true);
  s.onboarded = true; // skipped setup: still fresh
  assert.equal(isFreshState(s), true);
  s.account.balanceMinor = toMinor(10);
  assert.equal(isFreshState(s), false);
  s.account.balanceMinor = 0;
  s.bills = [{ id: "b", name: "Rent", amountMinor: toMinor(5), dueDate: todayISO(), paid: false }];
  assert.equal(isFreshState(s), false);
  s.bills = [];
  s.transactions = [{ id: "t", type: "expense", amountMinor: toMinor(1), date: todayISO() }];
  assert.equal(isFreshState(s), false);
  assert.equal(isFreshState(demoState()), false);
});

check("onboarding auto-shows once: seen/skipped/completed never re-show", () => {
  const s = defaultState();
  assert.equal(s.settings.onboardingSeen, false);
  assert.equal(shouldShowOnboarding(s), true, "fresh account sees it once");
  assert.equal(shouldShowOnboarding(s, true), false, "per-space seen flag (closed with ×/Esc)");
  s.settings.onboardingSeen = true;
  assert.equal(shouldShowOnboarding(s), false, "settings seen flag");
  const skipped = defaultState(); skipped.onboarded = true;
  assert.equal(shouldShowOnboarding(skipped), false, "skipped");
  const done = defaultState(); done.onboarded = true; done.settings.onboardingSeen = true;
  assert.equal(shouldShowOnboarding(done), false, "completed");
  assert.equal(shouldShowOnboarding(demoState()), false, "demo unaffected");
  // Seen flag survives a save/reload round-trip (parseBackup on load).
  const reloaded = parseBackup(serializeBackup(s));
  assert.equal(reloaded.settings.onboardingSeen, true);
  assert.equal(shouldShowOnboarding(reloaded), false);
});

check("audit: envelope rollover reconciles base + rolled = budget", () => {
  const s = demoState("2026-12-24");
  s.settings.rollover = true;
  const food = s.categories.find((c) => c.id === "food");
  const st = envelopeStatus(s, food, "2026-12");
  assert.equal(st.baseMinor, food.limitMinor);
  assert.equal(st.baseMinor + st.rolloverMinor, st.budgetMinor);
  assert.ok(st.rolloverMinor > 0, "demo food has rollover to show");
  s.settings.rollover = false;
  assert.equal(envelopeStatus(s, food, "2026-12").rolloverMinor, 0);
});

check("audit: history signed totals split in/out/net", () => {
  const txs = [
    { id: "1", type: "income", amountMinor: 10000, date: "2026-12-01" },
    { id: "2", type: "spent", amountMinor: 3000, date: "2026-12-02" },
    { id: "3", type: "bill", amountMinor: 2000, date: "2026-12-03" },
    { id: "4", type: "untracked", amountMinor: 500, signedMinor: -500, date: "2026-12-04" },
    { id: "5", type: "untracked", amountMinor: 700, signedMinor: 700, date: "2026-12-05" },
  ];
  const st = transactionStats(txs);
  assert.equal(st.moneyInMinor, 10700);
  assert.equal(st.moneyOutMinor, 5500);
  assert.equal(st.netMinor, 5200);
  assert.equal(st.averageOutMinor, Math.round(5500 / 3));
  assert.equal(signedTxMinor(txs[3]), -500);
});

check("audit: calendar actual entries and month actual totals", () => {
  const s = demoState("2026-12-24");
  const todayEntries = actualEntriesForDate(s, "2026-12-24");
  assert.ok(todayEntries.some((a) => a.title === "Coffee and cake" && a.signedMinor === -800));
  const ct = calendarMonthTotals(s, "2026-12");
  assert.ok(ct.actualInMinor > 0 && ct.actualOutMinor > 0);
  assert.equal(ct.actualLeftMinor, ct.actualInMinor - ct.actualOutMinor);
  assert.ok(ct.actualCount > 0);
});

check("audit: friendly dates never show ISO; pause seed is a true 24h", () => {
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(friendlyDateLabel("2026-12-20", "2026-12-24")));
  // A plain past date (empty calendar day, past entry) is not overdue.
  assert.ok(!friendlyDateLabel("2026-12-20", "2026-12-24").includes("overdue"));
  assert.ok(friendlyDateLabel("2026-12-23", "2026-12-24").startsWith("yesterday"));
  // Only an actual unpaid scheduled item gets the overdue wording.
  assert.ok(friendlyDateLabel("2026-12-20", "2026-12-24", { overdue: true }).startsWith("overdue"));
  assert.ok(friendlyDateLabel("2026-12-25", "2026-12-24").startsWith("tomorrow"));
  const s = demoState("2026-12-24");
  const pause = s.pauseList[0];
  assert.equal(new Date(pause.reviewAt) - new Date(pause.parkedAt), 86400000);
});

check("live-QA: calendar overdue only on unpaid past-due items, never empty past days", () => {
  const s = demoState("2026-12-24");
  assert.equal(calendarItemsForDate(s, "2026-12-10", "2026-12-24").length, 0);
  s.bills.push({ id: "late", name: "Late bill", amountMinor: 1000, dueDate: "2026-12-20", paid: false, repeat: "none" });
  s.bills.push({ id: "paid-late", name: "Paid bill", amountMinor: 1000, dueDate: "2026-12-20", paid: true, repeat: "none" });
  const items = calendarItemsForDate(s, "2026-12-20", "2026-12-24");
  assert.equal(items.find((i) => i.id === "late").overdue, true);
  assert.equal(items.find((i) => i.id === "paid-late").overdue, false);
});

check("live-QA: shared-view back returns to demo only for demo-origin previews", () => {
  const base = "https://payclear-phi.vercel.app/";
  assert.equal(sharedBackUrl(`${base}?space=shared-abcd1234&from=demo`, true), `${base}?demo=1`);
  assert.equal(sharedBackUrl(`${base}?space=shared-abcd1234`, false), base);
  // Preview marker goes before the hash; copyable link shape is untouched otherwise.
  assert.equal(sharePreviewUrl(`${base}#share=1.abc.12345678`, true), `${base}?from=demo#share=1.abc.12345678`);
  assert.equal(sharePreviewUrl(`${base}?s=AbCd1234`, true), `${base}?s=AbCd1234&from=demo`);
  assert.equal(sharePreviewUrl(`${base}?s=AbCd1234`, false), `${base}?s=AbCd1234`);
  assert.equal(sharePreviewUrl(`${base}?from=demo#share=x`, true), `${base}?from=demo#share=x`);
  assert.equal(isDemoShareOrigin({ fromParam: "demo" }), true);
  assert.equal(isDemoShareOrigin({ fromParam: "" }), false);
  assert.equal(isDemoShareOrigin({ referrer: `${base}?demo=1`, currentUrl: base }), true);
  assert.equal(isDemoShareOrigin({ referrer: "https://evil.example/?demo=1", currentUrl: base }), false);
  assert.equal(isDemoShareOrigin({ referrer: base, currentUrl: base }), false);
});

console.log(`\n${passed} checks passed${process.exitCode ? " (with failures above)" : ""}.`);
