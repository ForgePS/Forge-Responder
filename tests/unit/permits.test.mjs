import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  COMMENT_SEVERITIES, CYCLE_OUTCOMES, FEE_MODES, PAYMENT_METHODS, PERMIT_CATEGORIES, PERMIT_OPEN_STATUSES, PERMIT_STATUSES, PLAN_REVIEW_TYPES,
  SUBMITTAL_OPEN_STATUSES, SUBMITTAL_STATUSES, citationLabel, cycleOnTime, daysBetween, expiringPermits, matchesSearch, permitDashboard,
  planReviewAging, turnaroundStats,
} from "../../src/lib/permits/permitConstants.js";
import { buildPermitHtml, buildPlanReviewLetterHtml, escapeHtml } from "../../src/lib/permits/permitPrint.js";

const require = createRequire(import.meta.url);
const logic = require("../../functions/lib/parity/permits/logic.js");

const ids = (list) => list.map((x) => (typeof x === "string" ? x : x.id));

test("browser lists match the server's", () => {
  assert.deepEqual(ids(PERMIT_CATEGORIES), logic.PERMIT_CATEGORIES);
  assert.deepEqual(PERMIT_STATUSES, logic.PERMIT_STATUSES);
  assert.deepEqual(PERMIT_OPEN_STATUSES, logic.PERMIT_OPEN_STATUSES);
  assert.deepEqual(ids(FEE_MODES), logic.FEE_MODES);
  assert.deepEqual(ids(PAYMENT_METHODS), logic.PAYMENT_METHODS);
  assert.deepEqual(ids(PLAN_REVIEW_TYPES), ids(logic.PLAN_REVIEW_TYPES));
  assert.deepEqual(ids(CYCLE_OUTCOMES), logic.CYCLE_OUTCOMES);
  assert.deepEqual(SUBMITTAL_STATUSES, logic.SUBMITTAL_STATUSES);
  assert.deepEqual(SUBMITTAL_OPEN_STATUSES, logic.SUBMITTAL_OPEN_STATUSES);
  assert.deepEqual(ids(COMMENT_SEVERITIES), logic.COMMENT_SEVERITIES);
});

test("permit status transitions", () => {
  assert.equal(logic.canTransition("issue", "approved"), true);
  assert.equal(logic.canTransition("issue", "submitted"), false);
  assert.equal(logic.canTransition("revoke", "issued"), true);
  assert.equal(logic.canTransition("revoke", "expired"), false);
  assert.equal(logic.canTransition("renew", "expired"), true);
  assert.equal(logic.canTransition("nonsense", "issued"), false);
  for (const final of logic.PERMIT_FINAL_STATUSES) {
    assert.equal(logic.canTransition("edit", final), false, final);
  }
});

test("numbers and counters", () => {
  assert.equal(logic.formatNumber("FP", 2026, 42), "FP-2026-0042");
  assert.equal(logic.formatNumber("PR", 2027, 7, 6), "PR-2027-000007");
  assert.equal(logic.counterId("permit", 2026), "permit-2026");
  assert.equal(logic.nextSequence(undefined), 1);
  assert.equal(logic.nextSequence(41), 42);
  assert.equal(logic.nextSequence(-3), 1);
  assert.equal(logic.cleanPrefix(" fp ", "X"), "FP");
  assert.equal(logic.cleanPrefix("F-P", "X"), "X");
  assert.equal(logic.cleanPrefix("", "PA"), "PA");
});

test("expiration and reminders", () => {
  assert.equal(logic.expirationFor("2026-01-01", 365), "2026-12-31");
  assert.equal(logic.expirationFor("2026-01-01", 365, "2026-03-31"), "2026-03-31");
  assert.equal(logic.expirationFor("2026-01-01", 30, "2026-12-31"), "2026-01-30");
  assert.equal(logic.expirationFor("2026-01-01", 0), "");
  assert.equal(logic.expirationFor("2026-01-01", 0, "2026-02-01"), "2026-02-01");

  const permit = { status: "issued", expiresOn: "2026-02-01", remindersSent: [] };
  assert.equal(logic.dueReminder(permit, "2025-12-01", [30, 7]), null);
  assert.equal(logic.dueReminder(permit, "2026-01-05", [30, 7]), 30);
  assert.equal(logic.dueReminder({ ...permit, remindersSent: [30] }, "2026-01-05", [30, 7]), null);
  assert.equal(logic.dueReminder({ ...permit, remindersSent: [30] }, "2026-01-28", [30, 7]), 7);
  assert.equal(logic.dueReminder(permit, "2026-02-02", [30, 7]), null);
  assert.equal(logic.dueReminder({ ...permit, status: "revoked" }, "2026-01-28", [30, 7]), null);
  assert.equal(logic.isPastExpiration(permit, "2026-02-02"), true);
  assert.equal(logic.isPastExpiration(permit, "2026-02-01"), false);
  assert.deepEqual(logic.cleanReminderDays([7, "30", 30, 0, 400, 60, 90, 14]), [90, 60, 30, 14]);
});

test("fees and payments", () => {
  assert.equal(logic.money("12.345"), 12.35);
  assert.equal(logic.money(-1), null);
  assert.equal(logic.money(""), null);
  const fee = { amount: 150 };
  assert.deepEqual(logic.feeSummary(fee, []), { amountPaid: 0, balanceDue: 150, feeStatus: "unpaid" });
  assert.deepEqual(logic.feeSummary(fee, [{ amount: 50.1 }, { amount: 20, voidedAt: "x" }]), { amountPaid: 50.1, balanceDue: 99.9, feeStatus: "partially_paid" });
  assert.deepEqual(logic.feeSummary(fee, [{ amount: 100 }, { amount: 50 }]), { amountPaid: 150, balanceDue: 0, feeStatus: "paid" });
  assert.equal(logic.feeSummary({ amount: 150, waivedAt: "t" }, []).feeStatus, "waived");
  assert.equal(logic.feeSummary({ amount: 0 }, []).feeStatus, "none");
  assert.equal(logic.feeSettled(logic.feeSummary(fee, [])), false);
  assert.equal(logic.feeSettled(logic.feeSummary(fee, [{ amount: 150 }])), true);
});

test("required inspections and comments", () => {
  assert.equal(logic.inspectionPassed({ status: "completed", result: "Pass" }), true);
  assert.equal(logic.inspectionPassed({ status: "completed", result: "Passed with notes" }), true);
  assert.equal(logic.inspectionPassed({ status: "completed", result: "Fail" }), false);
  assert.equal(logic.inspectionPassed({ status: "scheduled", result: "Pass" }), false);
  const missing = logic.missingInspections([{ id: "a" }, { id: "b" }], [{ inspectionTypeId: "a", status: "completed", result: "Pass" }, { inspectionTypeId: "b", status: "completed", result: "Fail" }]);
  assert.deepEqual(missing.map((t) => t.id), ["b"]);
  const comments = [
    { severity: "required", status: "open" }, { severity: "advisory", status: "open" }, { severity: "required", status: "resolved" },
  ];
  assert.equal(logic.blockingComments(comments).length, 1);
  assert.equal(logic.statusAfterOutcome("revise_resubmit"), "awaiting_resubmittal");
  assert.equal(logic.statusAfterOutcome("approved_conditions"), "approved_conditions");
  const ref = { publicationLabel: "IFC 2024", sectionNumber: "903.3.1.1", sectionTitle: "NFPA 13 sprinkler systems" };
  assert.equal(logic.citationLabel(ref), "IFC 2024 903.3.1.1 NFPA 13 sprinkler systems");
  assert.equal(citationLabel(ref), logic.citationLabel(ref));
  assert.equal(logic.turnaroundDays({ receivedAt: "2026-03-01", decidedAt: "2026-03-11" }), 10);
  assert.equal(logic.turnaroundDays({ receivedAt: "2026-03-01" }), null);
});

test("permit dashboard counts", () => {
  const today = "2026-06-01";
  const permits = [
    { id: "1", status: "submitted", submittedAt: "2026-05-01T10:00:00Z", balanceDue: 100 },
    { id: "2", status: "approved", submittedAt: "2026-05-20T10:00:00Z" },
    { id: "3", status: "issued", expiresOn: "2026-06-10", balanceDue: 25 },
    { id: "4", status: "issued", expiresOn: "2026-05-30" },
    { id: "5", status: "issued", expiresOn: "2026-09-01" },
    { id: "6", status: "denied", balanceDue: 999 },
  ];
  const stats = permitDashboard(permits, today);
  assert.equal(stats.open, 2);
  assert.equal(stats.awaitingIssue, 1);
  assert.equal(stats.issued, 3);
  assert.equal(stats.expiring30, 2);
  assert.equal(stats.balanceDue, 125);
  assert.equal(stats.oldestOpenDays, 31);
  assert.deepEqual(expiringPermits(permits, today).map((p) => p.id), ["4", "3"]);
  assert.equal(daysBetween("2026-06-01", "2026-06-10"), 9);
  assert.equal(daysBetween("", "2026-06-10"), null);
});

test("plan reviews by age and turnaround", () => {
  const today = "2026-06-30";
  const submittals = [
    { status: "received", currentCycle: 1, cycles: [{ number: 1, receivedOn: "2026-06-28" }], dueOn: "2026-07-12" },
    { status: "in_review", currentCycle: 2, cycles: [{ number: 1, receivedOn: "2026-04-01", turnaroundDays: 12 }, { number: 2, receivedOn: "2026-06-20" }], dueOn: "2026-07-04" },
    { status: "in_review", currentCycle: 1, cycles: [{ number: 1, receivedOn: "2026-05-01" }], dueOn: "2026-05-15" },
    { status: "awaiting_resubmittal", currentCycle: 1, cycles: [{ number: 1, receivedOn: "2026-05-01", turnaroundDays: 20 }] },
    { status: "approved", currentCycle: 1, cycles: [{ number: 1, receivedOn: "2026-01-01", turnaroundDays: 5 }] },
  ];
  const aging = planReviewAging(submittals, today);
  assert.deepEqual(aging.buckets, { "0-7": 1, "8-14": 1, "15-30": 0, "31+": 1 });
  assert.equal(aging.overdue, 1);
  assert.equal(aging.withApplicant, 1);
  const stats = turnaroundStats(submittals);
  assert.equal(stats.cycles, 3);
  assert.equal(stats.average, 12.3);
  assert.equal(stats.p90, 20);
  assert.deepEqual(turnaroundStats([]), { cycles: 0, average: null, p90: null });
  assert.equal(cycleOnTime({ decidedOn: "2026-03-10", dueOn: "2026-03-10" }), true);
  assert.equal(cycleOnTime({ decidedOn: "2026-03-11", dueOn: "2026-03-10" }), false);
  assert.equal(cycleOnTime({ dueOn: "2026-03-10" }), false);
});

test("search matches named fields and accessors", () => {
  const record = { permitNumber: "FP-2026-0001", applicant: { company: "Acme Fireworks" } };
  assert.equal(matchesSearch(record, "", ["permitNumber"]), true);
  assert.equal(matchesSearch(record, "0001", ["permitNumber"]), true);
  assert.equal(matchesSearch(record, "acme", ["permitNumber", (r) => r.applicant?.company]), true);
  assert.equal(matchesSearch(record, "zzz", ["permitNumber"]), false);
});

test("printable documents escape what people typed", () => {
  assert.equal(escapeHtml(`<b>"Tom's" & co</b>`), "&lt;b&gt;&quot;Tom&#39;s&quot; &amp; co&lt;/b&gt;");
  const evil = "<script>alert(1)</script>";
  const permitHtml = buildPermitHtml({
    status: "issued", permitNumber: "FP-2026-0001", typeSnapshot: { name: evil, category: "operational" },
    applicant: { name: evil }, address: evil, conditions: [evil],
  }, { departmentName: evil });
  assert.ok(!permitHtml.includes(evil));
  assert.ok(permitHtml.includes("FP-2026-0001"));
  const letter = buildPlanReviewLetterHtml(
    { submittalNumber: "PR-2026-0003", projectName: evil, applicant: { company: evil } },
    { number: 2, letter: { outcome: "revise_resubmit", summary: evil, comments: [{ status: "open", severity: "required", sheet: "FP-2", comment: evil, codeRef: { sectionNumber: "903.3" } }] } },
    {},
  );
  assert.ok(!letter.includes(evil));
  assert.ok(letter.includes("Comments to address"));
  assert.ok(letter.includes("903.3"));
  assert.ok(letter.includes("Revise and resubmit"));
});
