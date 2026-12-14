// PPE & SCBA due-date reminders (functions/lib/parity/ppe/reminderLogic.js): which gear and
// fit tests are due within the lead time or overdue, the dedupe key and what still needs
// sending, grouping per member, the settings, and the email text.
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rl = require("../../functions/lib/parity/ppe/reminderLogic.js");
const logic = require("../../functions/lib/parity/ppe/logic.js");

const TODAY = "2026-12-14";
const withDue = (item) => ({ ...item, due: logic.computeDue(item) });
const coat = (extra = {}) => withDue({
  id: "c1", itemNumber: "C-1", category: "coat", status: "in_service", manufactureDate: "2018-01-01", inServiceDate: "2018-02-01",
  last: { advancedInspection: "2026-01-01", advancedCleaning: "2026-06-01" }, assigneePersonId: "P1", assigneeUid: "u1",
  assignee: { kind: "member", personName: "Pat Jones" }, ...extra,
});

describe("reminder settings", () => {
  it("defaults to off, 14 days and the PPE managers", () => {
    assert.deepEqual(rl.cleanReminderSettings({}), { enabled: false, leadDays: 14, recipients: [] });
  });

  it("keeps lead time within 1 to 90 days and checks recipient addresses", () => {
    assert.deepEqual(rl.cleanReminderSettings({ enabled: true, leadDays: 30, recipients: "A@x.org, b@y.org;a@x.org" }),
      { enabled: true, leadDays: 30, recipients: ["a@x.org", "b@y.org"] });
    assert.throws(() => rl.cleanReminderSettings({ leadDays: 0 }), /1 to 90/);
    assert.throws(() => rl.cleanReminderSettings({ leadDays: 91 }), /1 to 90/);
    assert.throws(() => rl.cleanReminderSettings({ leadDays: 3.5 }), /1 to 90/);
    assert.throws(() => rl.cleanReminderSettings({ recipients: ["not-an-email"] }), /Not an email/);
    assert.throws(() => rl.cleanReminderSettings({ recipients: Array.from({ length: 21 }, (_, i) => `m${i}@x.org`) }), /at most 20/);
  });

  it("reads bad stored settings without throwing", () => {
    assert.deepEqual(rl.readReminderSettings({ enabled: true, leadDays: 500 }), { enabled: true, leadDays: 14, recipients: [] });
    assert.deepEqual(rl.readReminderSettings(undefined), { enabled: false, leadDays: 14, recipients: [] });
  });
});

describe("due-date selection", () => {
  it("states: overdue on or before today, soon within the lead time, nothing beyond it", () => {
    assert.equal(rl.reminderState("2026-12-14", TODAY, 14), "overdue");
    assert.equal(rl.reminderState("2026-01-01", TODAY, 14), "overdue");
    assert.equal(rl.reminderState("2026-12-28", TODAY, 14), "soon");
    assert.equal(rl.reminderState("2026-12-29", TODAY, 14), "");
    assert.equal(rl.reminderState("", TODAY, 14), "");
  });

  it("finds advanced inspections, cleanings and retirement due within the lead time", () => {
    // Inspection due 2027-01-01 (18 days): not within 14, within 30. Retirement 2028-01-01: never here.
    assert.deepEqual(rl.itemReminderEntries([coat()], { today: TODAY, leadDays: 14 }), []);
    const entries = rl.itemReminderEntries([coat()], { today: TODAY, leadDays: 30 });
    assert.deepEqual(entries.map((e) => [e.dueKind, e.date, e.state]), [["advancedInspection", "2027-01-01", "soon"]]);
    assert.equal(entries[0].personId, "P1");
    assert.equal(entries[0].assigneeName, "Pat Jones");
    const old = coat({ id: "c2", manufactureDate: "2016-12-20", last: {} });
    const kinds = rl.itemReminderEntries([old], { today: TODAY, leadDays: 14 }).map((e) => `${e.dueKind}:${e.state}`);
    assert.deepEqual(kinds.sort(), ["advancedCleaning:overdue", "advancedInspection:overdue", "retirement:soon"]);
  });

  it("covers SCBA flow and hydro tests, and leaves out retired gear", () => {
    const pack = withDue({ id: "p1", category: "scba_pack", status: "in_service", manufactureDate: "2020-01-01", last: { flowTest: "2025-12-20", advancedInspection: "2026-11-01" } });
    const cyl = withDue({ id: "y1", category: "scba_cylinder", cylinderType: "aluminum", status: "out_for_service", manufactureDate: "2021-12-01", last: { hydroTest: "2021-12-01", advancedInspection: "2026-11-01" } });
    const retired = coat({ id: "r1", status: "retired", manufactureDate: "2010-01-01", last: {} });
    const entries = rl.itemReminderEntries([pack, cyl, retired], { today: TODAY, leadDays: 14 });
    assert.deepEqual(entries.map((e) => `${e.itemId}:${e.dueKind}:${e.state}`), ["y1:hydroTest:overdue", "p1:flowTest:soon"]);
  });

  it("fit tests: each member's latest passing test only", () => {
    const tests = [
      { personId: "P1", personName: "Pat Jones", testedOn: "2025-12-20", result: "pass", nextDue: "2026-12-20" },
      { personId: "P2", personName: "Sam Ruiz", testedOn: "2025-11-01", result: "pass", nextDue: "2026-11-01" },
      { personId: "P2", personName: "Sam Ruiz", testedOn: "2026-11-05", result: "pass", nextDue: "2027-11-05" },
      { personId: "P3", personName: "Lee Park", testedOn: "2025-06-01", result: "pass", nextDue: "2026-06-01" },
      { personId: "P3", personName: "Lee Park", testedOn: "2026-06-02", result: "fail", nextDue: "" },
    ];
    const entries = rl.fitTestReminderEntries(tests, { today: TODAY, leadDays: 14 });
    assert.deepEqual(entries.map((e) => [e.personId, e.state, e.date]), [["P1", "soon", "2026-12-20"]]);
    assert.equal(entries[0].kind, "fit");
  });
});

describe("dedupe", () => {
  it("one key per item, due kind, due date and state", () => {
    const base = { kind: "item", subjectId: "G-1", dueKind: "advancedInspection", date: "2027-01-01" };
    assert.notEqual(rl.reminderKey({ ...base, state: "soon" }), rl.reminderKey({ ...base, state: "overdue" }));
    assert.notEqual(rl.reminderKey({ ...base, state: "soon" }), rl.reminderKey({ ...base, date: "2028-01-01", state: "soon" }));
    assert.equal(rl.reminderKey({ ...base, state: "soon" }), "I-G-1-advancedInspection-2027-01-01-soon");
    assert.match(rl.reminderKey({ ...base, subjectId: "a/b c", state: "soon" }), /^[A-Za-z0-9_-]+$/);
  });

  it("sends what hasn't been sent; retries failures; never repeats a sent or unsendable reminder", () => {
    const entries = rl.itemReminderEntries([coat({ manufactureDate: "2016-12-20", last: {} })], { today: TODAY, leadDays: 14 });
    const [a, b, c] = entries;
    const log = new Map([
      [a.key, { member: { status: "sent" }, managers: { status: "sent" } }],
      [b.key, { member: { status: "failed" }, managers: { status: "logged" } }],
      [c.key, { member: { status: "no_email" } }],
    ]);
    const pending = rl.pendingReminders(entries, log);
    assert.deepEqual(pending.member.map((e) => e.key), [b.key]);
    assert.deepEqual(pending.managers.map((e) => e.key), [c.key]);
    const none = rl.pendingReminders(entries, new Map());
    assert.equal(none.member.length, 3);
  });

  it("groups entries per member and leaves out pools and unassigned gear", () => {
    const entries = [
      { key: "1", personId: "P1", uid: "u1", assigneeName: "Pat" },
      { key: "2", personId: "P1", uid: "", assigneeName: "Pat" },
      { key: "3", personId: "", uid: "u9", assigneeName: "" },
      { key: "4", personId: "", uid: "", where: "Station 1 pool" },
    ];
    const groups = [...rl.groupByMember(entries).values()];
    assert.deepEqual(groups.map((g) => g.entries.map((e) => e.key)), [["1", "2"], ["3"]]);
  });
});

describe("email text", () => {
  it("member email lists their gear with when it's due and the link", () => {
    const entries = rl.itemReminderEntries([coat({ manufactureDate: "2016-12-20", last: {} })], { today: TODAY, leadDays: 14 });
    const { subject, text } = rl.memberEmail({ departmentName: "Station\nCity FD", personName: "Pat Jones", entries, today: TODAY, link: "https://app.example/x?page=my-ppe" });
    assert.equal(subject, "Station City FD: 2 PPE items are overdue");
    assert.match(text, /Hi Pat Jones,/);
    assert.match(text, /Coat C-1: advanced inspection overdue since 2019-02-01/);
    assert.match(text, /reaches its retirement date 2026-12-20 \(in 6 days\)/);
    assert.match(text, /My PPE: https:\/\/app\.example\/x\?page=my-ppe/);
  });

  it("manager digest splits overdue from coming due, names who has it, and caps the list", () => {
    const entries = rl.itemReminderEntries([coat({ manufactureDate: "2016-12-20", last: {} })], { today: TODAY, leadDays: 14 });
    const { subject, text } = rl.managerDigest({ departmentName: "City FD", entries, totals: { overdue: 2, soon: 1, leadDays: 14 }, today: TODAY });
    assert.equal(subject, "City FD: PPE reminders — 2 overdue, 1 coming due");
    assert.match(text, /Newly overdue \(2\):/);
    assert.match(text, /Coming due \(1\):/);
    assert.match(text, /— Pat Jones/);
    const many = Array.from({ length: rl.DIGEST_MAX_LINES + 5 }, (_, i) => ({ ...entries[0], key: String(i) }));
    assert.match(rl.managerDigest({ entries: many, today: TODAY }).text, /…and 5 more/);
  });
});
