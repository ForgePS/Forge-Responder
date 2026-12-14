// Members' own health records (docs/parity/exposures.md, "Members' own health records"):
// the server's pure rules for who may change a member-added record and how an officer
// verifies or rejects it, the browser's mirror of them, and the verification rule for
// due dates: only records on file (officer-entered or verified) count; pending ones are
// shown as pending and satisfy nothing.
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as client from "../../src/lib/exposures/exposureLogic.js";

const require = createRequire(import.meta.url);
const logic = require("../../functions/lib/parity/exposures/logic.js");

const TODAY = "2026-12-10";
const ruleError = (fn, pattern) => assert.throws(fn, (e) => e instanceof logic.ExposureRuleError && (!pattern || pattern.test(e.message)));
const me = { uid: "u1", personnelId: "P-1" };
const mine = (extra = {}) => ({ id: "HR-1", memberUid: "u1", personnelId: "P-1", source: "member", status: "pending", ...extra });

describe("which records count toward due dates", () => {
  it("counts officer-entered and verified records only, on both sides", () => {
    for (const fn of [logic.countsTowardDue, client.countsTowardDue]) {
      assert.equal(fn({ status: "active" }), true);
      assert.equal(fn({}), true, "records saved before statuses existed count");
      for (const status of ["pending", "rejected", "withdrawn", "voided"]) assert.equal(fn({ status }), false, status);
      assert.equal(fn(null), false);
    }
  });

  it("a pending physical doesn't satisfy the requirement; it shows as awaiting verification", () => {
    const pending = { id: "HR-1", personnelId: "P-1", type: "physical", date: "2026-11-01", nextDueDate: "2027-11-01", status: "pending", source: "member" };
    const rejected = { id: "HR-2", personnelId: "P-1", type: "respiratorClearance", date: "2026-11-01", nextDueDate: "2027-11-01", status: "rejected", source: "member" };
    const items = client.memberDueItems({ healthRecords: [pending, rejected], today: TODAY });
    assert.deepEqual(items.map((i) => `${i.label}:${i.status}`), [
      "Annual medical exam (NFPA 1582):missing",
      "Respirator medical clearance:missing",
      "Annual medical exam (NFPA 1582):pending",
    ]);
    const verified = client.memberDueItems({ healthRecords: [{ ...pending, status: "active" }, rejected], today: TODAY });
    assert.deepEqual(verified.map((i) => `${i.label}:${i.status}`), [
      "Respirator medical clearance:missing",
      "Annual medical exam (NFPA 1582):ok",
    ]);
  });

  it("a newer pending record doesn't replace the verified one's due date", () => {
    const old = { id: "a", type: "physical", date: "2025-01-05", nextDueDate: "2026-01-05", status: "active" };
    const newer = { id: "b", type: "physical", date: "2026-11-01", nextDueDate: "2027-11-01", status: "pending" };
    const items = client.memberDueItems({ healthRecords: [old, newer], settings: { requiredTypes: [] }, today: TODAY });
    assert.deepEqual(items.map((i) => [i.recordId, i.status]), [["a", "overdue"], ["b", "pending"]]);
  });

  it("department compliance counts pending as neither current nor overdue", () => {
    const rows = client.departmentCompliance({
      people: [{ id: "P-1", name: "Ann" }],
      healthRecords: [{ id: "h", personnelId: "P-1", type: "physical", date: "2026-11-01", nextDueDate: "2027-11-01", status: "pending" }],
      settings: { requiredTypes: ["physical"] },
      today: TODAY,
    });
    assert.deepEqual([rows[0].overdue, rows[0].dueSoon, rows[0].missing], [0, 0, 1]);
  });
});

describe("who may change a member-added record", () => {
  it("the member, while it's pending, on both sides", () => {
    assert.equal(logic.memberChangeBlock(mine(), me), "");
    assert.equal(client.memberMayChange(mine(), me), true);
    assert.equal(logic.memberChangeBlock(mine(), { uid: "u9", personnelId: "P-1" }), "", "matched by personnel record");
  });

  it("not once verified, rejected, withdrawn or voided", () => {
    for (const status of ["active", "rejected", "withdrawn", "voided"]) {
      assert.equal(logic.memberChangeBlock(mine({ status }), me), "notPending", status);
      assert.equal(client.memberMayChange(mine({ status }), me), false, status);
    }
  });

  it("never someone else's, nor one an officer entered for them", () => {
    assert.equal(logic.memberChangeBlock(mine(), { uid: "u2", personnelId: "P-2" }), "notOwn");
    assert.equal(logic.memberChangeBlock(mine({ source: "officer" }), me), "notOwn");
    assert.equal(logic.memberChangeBlock(mine({ source: undefined, status: "active" }), me), "notOwn");
    assert.equal(logic.memberChangeBlock(null, me), "notOwn");
    assert.equal(client.memberMayChange(mine({ source: "officer" }), me), false);
    assert.equal(client.memberMayChange(mine(), { uid: "u2", personnelId: "P-2" }), false);
  });
});

describe("verifying", () => {
  it("pending -> active (verify) or rejected (reject)", () => {
    assert.equal(logic.nextVerificationStatus(mine(), "verify"), "active");
    assert.equal(logic.nextVerificationStatus(mine(), "reject"), "rejected");
  });

  it("only a member's pending record, and only verify or reject", () => {
    ruleError(() => logic.nextVerificationStatus(mine({ source: "officer", status: "active" }), "verify"), /members added/);
    ruleError(() => logic.nextVerificationStatus(mine({ status: "active" }), "verify"), /on file/);
    ruleError(() => logic.nextVerificationStatus(mine({ status: "withdrawn" }), "reject"), /withdrawn/);
    ruleError(() => logic.nextVerificationStatus(mine(), "approve"), /verify or reject/);
  });
});

describe("settings and lists", () => {
  it("members may add their own records unless the department turns it off", () => {
    assert.equal(logic.withDefaults(null).memberHealthRecords, true);
    assert.equal(logic.withDefaults({ memberHealthRecords: false }).memberHealthRecords, false);
    assert.equal(client.withDefaults({}).memberHealthRecords, true);
    assert.equal(client.withDefaults({ memberHealthRecords: false }).memberHealthRecords, false);
    assert.equal(logic.cleanSettings({}).memberHealthRecords, true);
    assert.equal(logic.cleanSettings({ memberHealthRecords: false }).memberHealthRecords, false);
    assert.equal(logic.cleanSettings({ memberHealthRecords: "no" }).memberHealthRecords, false);
  });

  it("filters the officers' list by status; voided and withdrawn only when asked", () => {
    const list = [
      { id: "1", type: "physical", status: "active", memberName: "Ann" },
      { id: "2", type: "physical", status: "pending", memberName: "Bo", source: "member" },
      { id: "3", type: "vaccination", subtype: "hepB", status: "rejected", memberName: "Cy" },
      { id: "4", type: "physical", status: "withdrawn", memberName: "Di" },
      { id: "5", type: "physical", status: "voided", memberName: "Ed" },
      { id: "6", type: "physical", memberName: "Old" },
    ];
    assert.deepEqual(client.filterHealthRecords(list).map((r) => r.id), ["1", "2", "3", "6"]);
    assert.deepEqual(client.filterHealthRecords(list, { status: "pending" }).map((r) => r.id), ["2"]);
    assert.deepEqual(client.filterHealthRecords(list, { status: "active" }).map((r) => r.id), ["1", "6"]);
    assert.deepEqual(client.filterHealthRecords(list, { status: "withdrawn" }).map((r) => r.id), ["4"]);
    assert.deepEqual(client.filterHealthRecords(list, { query: "hepatitis" }).map((r) => r.id), ["3"]);
  });

  it("marks pending records in the history export", () => {
    const csv = client.historyCsv({ member: { name: "Ann" }, healthRecords: [{ type: "physical", date: "2026-11-01", status: "pending", result: "cleared" }] });
    assert.match(csv, /Awaiting verification,Cleared for duty/);
    const html = client.historyPrintHtml({ member: { name: "Ann" }, healthRecords: [{ type: "physical", date: "2026-11-01", status: "pending", result: "cleared" }] });
    assert.match(html, /\(Awaiting verification\)/);
  });
});
