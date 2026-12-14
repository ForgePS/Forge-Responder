// PPE & SCBA due-date reminders (functions/lib/parity/ppe/reminders.js) against the
// Firestore emulator: reminder settings through ppeSaveSettings, who gets the member email
// and the managers' digest, the log that keeps reruns from repeating anything, failed sends
// retried, the demo department, the daily run across departments, paging, and Send now.
// Email goes to a stub (the job is given its sender), so nothing is sent.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/ppeReminders.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const gear = require("./lib/parity/ppe/gear.js");
const reminders = require("./lib/parity/ppe/reminders.js");
const logic = require("./lib/parity/ppe/logic.js");

const PROJECT_ID = "demo-forge-rms";
const A = "dept-a";
const B = "dept-b";
const DEMO = "forge-demo";
const TODAY = logic.isoDate();

let db;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: uid } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data });
let seq = 0;
const rid = () => `rem${Date.now().toString(36)}${(seq += 1)}xx`;

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

/** A sender that records what it was asked to send and answers `result`. */
function outbox(result = "sent") {
  const sent = [];
  const send = async (message) => { sent.push(message); return typeof result === "function" ? result(message) : result; };
  return { sent, send };
}

const member = (d, uid, roleIds, extra = {}) =>
  db.doc(`departments/${d}/users/${uid}`).set({ uid, status: "active", departmentId: d, roleIds, role: roleIds[0], email: `${uid}@example.test`, ...extra });

// A coat made long enough ago that its advanced inspection and cleaning are overdue.
const OLD_COAT = { category: "coat", manufacturer: "Globe", model: "G-Xtreme", manufactureDate: "2020-03-15", inServiceDate: "2020-06-01" };
const register = (d, number, extra = {}) => gear.saveItem(db, req(d === A ? "chief-a" : d === DEMO ? "chief-demo" : "chief-b", {
  departmentId: d, requestId: rid(), item: { ...OLD_COAT, itemNumber: number, ...extra },
}));
const enable = (d, reminderSettings = {}) => gear.saveSettings(db, req(d === A ? "chief-a" : d === DEMO ? "chief-demo" : "chief-b", {
  departmentId: d, reminders: { enabled: true, leadDays: 14, ...reminderSettings },
}));
const logDocs = async (d = A) => (await db.collection(`departments/${d}/ppeReminderLog`).get()).docs.map((doc) => doc.data());
const status = async (d = A) => (await db.doc(`departments/${d}/ppeSettings/reminders`).get()).data();

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID });
  db = admin.firestore();
});

after(async () => {
  await admin.app().delete();
});

beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
  await Promise.all([
    db.doc(`platformDepartments/${A}`).set({ status: "active", name: "Alpha Fire" }),
    db.doc(`platformDepartments/${B}`).set({ status: "active", name: "Bravo Fire" }),
    db.doc(`platformDepartments/${DEMO}`).set({ status: "active", name: "Demo Fire" }),
    member(A, "chief-a", ["fireChief"]),
    member(A, "officer-a", ["companyOfficer"]),
    member(A, "ff-a", ["firefighter"], { personnelId: "P1" }),
    member(A, "creator-a", ["creator"]),
    member(A, "gone-a", ["fireChief"], { status: "disabled" }),
    member(B, "chief-b", ["fireChief"]),
    member(DEMO, "chief-demo", ["fireChief"], { personnelId: "D1" }),
    db.doc(`departments/${A}/lists/hlfd-rms-personnel`).set({ items: [
      { id: "P1", name: "Pat Jones", email: "pat.personal@example.test" },
      { id: "P2", name: "Sam Ruiz" },
    ] }),
    db.doc(`departments/${DEMO}/lists/hlfd-rms-personnel`).set({ items: [{ id: "D1", name: "Demo Chief" }] }),
  ]);
});

describe("reminder settings", () => {
  it("saves reminders without touching the intervals, and checks them", async () => {
    await gear.saveSettings(db, req("chief-a", { departmentId: A, intervals: { advancedInspectionDays: 200 } }));
    const result = await enable(A, { leadDays: 21, recipients: "PPE@Example.test" });
    assert.equal(result.itemsUpdated, 0);
    const config = (await db.doc(`departments/${A}/ppeSettings/config`).get()).data();
    assert.equal(config.intervals.advancedInspectionDays, 200);
    assert.deepEqual(config.reminders, { enabled: true, leadDays: 21, recipients: ["ppe@example.test"] });
    // Saving intervals later keeps the reminders.
    await gear.saveSettings(db, req("chief-a", { departmentId: A, intervals: { advancedInspectionDays: 300 } }));
    assert.equal((await db.doc(`departments/${A}/ppeSettings/config`).get()).data().reminders.leadDays, 21);
    await expectCode(enable(A, { leadDays: 0 }), "invalid-argument", /1 to 90/);
    await expectCode(enable(A, { recipients: ["nope"] }), "invalid-argument", /Not an email/);
    await expectCode(gear.saveSettings(db, req("officer-a", { departmentId: A, reminders: { enabled: true } })), "permission-denied");
    await expectCode(gear.saveSettings(db, req("chief-a", { departmentId: A })), "invalid-argument", /Nothing/);
    const audits = (await db.collection(`departments/${A}/ppeAuditEvents`).get()).docs.map((d) => d.data().summary);
    assert.ok(audits.some((s) => /reminders on/.test(s) && /21 days/.test(s)));
  });
});

describe("a department's run", () => {
  it("emails each member their own gear and the managers one digest", async () => {
    await register(A, "C-1", { assignee: { kind: "member", personId: "P1" } });
    await register(A, "C-2", { assignee: { kind: "pool", stationName: "Station 1" } });
    await register(A, "C-3", { manufactureDate: "", inServiceDate: TODAY, assignee: { kind: "member", personId: "P2" } }); // nothing due
    await enable(A);
    const box = outbox();
    const r = await reminders.runDepartment(db, A, { send: box.send });
    assert.equal(r.dueCount, 4); // two coats x inspection + cleaning
    assert.equal(r.memberEmails, 1);
    assert.equal(r.digestSent, true);
    assert.equal(box.sent.length, 2);
    const [memberMail, digest] = box.sent;
    assert.deepEqual(memberMail.to, ["ff-a@example.test"]);
    assert.match(memberMail.subject, /Alpha Fire: 2 PPE items are overdue/);
    assert.match(memberMail.text, /Coat C-1/);
    assert.doesNotMatch(memberMail.text, /C-2/);
    assert.match(memberMail.text, /\?page=my-ppe/);
    // Managers: fireChief members, not companyOfficer (no managePpe), not platform staff or disabled members.
    assert.deepEqual(digest.to, ["chief-a@example.test"]);
    assert.match(digest.text, /Coat C-2 .*Station 1 pool/);
    assert.match(digest.text, /\?page=ppe-and-gear/);
    const log = await logDocs();
    assert.equal(log.length, 4);
    assert.ok(log.every((l) => l.managers.status === "sent"));
    assert.equal(log.filter((l) => l.member.status === "no_member").length, 2);
    const s = await status();
    assert.equal(s.lastRun.memberEmails, 1);
    assert.equal(s.lastCompletedDate, TODAY);
    assert.equal(s.leaseUntil, 0);
    const audit = (await db.collection(`departments/${A}/ppeAuditEvents`).where("action", "==", "ppe.reminders.sent").get()).docs;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].data().actorUid, reminders.SYSTEM_ACTOR.uid);
  });

  it("never sends the same reminder twice; the daily run skips a department already done today", async () => {
    await register(A, "C-1", { assignee: { kind: "member", personId: "P1" } });
    await enable(A);
    const box = outbox();
    await reminders.runDepartment(db, A, { send: box.send });
    assert.equal(box.sent.length, 2);
    const again = await reminders.runDepartment(db, A, { send: box.send, manual: true });
    assert.equal(again.newCount, 0);
    assert.equal(box.sent.length, 2);
    const scheduled = await reminders.runDepartment(db, A, { send: box.send });
    assert.equal(scheduled.skipped, "already_ran");
    // A new item that comes due is sent on its own.
    await register(A, "C-9", { assignee: { kind: "member", personId: "P1" } });
    await reminders.runDepartment(db, A, { send: box.send, manual: true });
    assert.equal(box.sent.length, 4);
    assert.match(box.sent[2].text, /C-9/);
    assert.doesNotMatch(box.sent[2].text, /C-1\b/);
  });

  it("an item moving from coming due to overdue is reminded once more", async () => {
    await register(A, "C-1", { manufactureDate: "", inServiceDate: logic.addDays(TODAY, -360), assignee: { kind: "member", personId: "P1" } });
    await enable(A);
    const box = outbox();
    await reminders.runDepartment(db, A, { send: box.send, today: TODAY });
    assert.match(box.sent[0].subject, /coming due/);
    await reminders.runDepartment(db, A, { send: box.send, today: logic.addDays(TODAY, 1), manual: true });
    assert.equal(box.sent.length, 2); // still "soon": nothing new
    await reminders.runDepartment(db, A, { send: box.send, today: logic.addDays(TODAY, 6), manual: true });
    assert.equal(box.sent.length, 4);
    assert.match(box.sent[2].subject, /overdue/);
  });

  it("retries a failed send on the next run, and records members with no email without retrying", async () => {
    await member(A, "ff-b", ["firefighter"], { personnelId: "P2", email: "" });
    await register(A, "C-1", { assignee: { kind: "member", personId: "P1" } });
    await register(A, "C-2", { assignee: { kind: "member", personId: "P2" } });
    await enable(A);
    const failing = outbox("failed");
    const r = await reminders.runDepartment(db, A, { send: failing.send });
    assert.equal(r.failed, 2);
    assert.equal(r.noEmail, 1);
    assert.equal(r.memberEmails, 0);
    const ok = outbox();
    const second = await reminders.runDepartment(db, A, { send: ok.send, manual: true });
    assert.equal(second.memberEmails, 1);
    assert.equal(second.digestSent, true);
    assert.deepEqual(ok.sent.map((m) => m.to[0]), ["ff-a@example.test", "chief-a@example.test"]);
    const third = outbox();
    await reminders.runDepartment(db, A, { send: third.send, manual: true });
    assert.equal(third.sent.length, 0);
  });

  it("uses the Personnel email when the member has no account, and the listed digest recipients", async () => {
    await db.doc(`departments/${A}/users/ff-a`).delete();
    await register(A, "C-1", { assignee: { kind: "member", personId: "P1" } });
    await enable(A, { recipients: ["ppe-officer@example.test", "chief2@example.test"] });
    const box = outbox();
    await reminders.runDepartment(db, A, { send: box.send });
    assert.deepEqual(box.sent[0].to, ["pat.personal@example.test"]);
    assert.deepEqual(box.sent[1].to, ["ppe-officer@example.test", "chief2@example.test"]);
  });

  it("includes members' fit tests coming due", async () => {
    await db.doc(`departments/${A}/scbaFitTests/FIT-1`).set({
      id: "FIT-1", personId: "P1", personName: "Pat Jones", testedOn: logic.addDays(TODAY, -360), result: "pass",
      nextDue: logic.addDays(TODAY, 5), facepiece: { make: "MSA", model: "G1", size: "M" }, createdAt: new Date().toISOString(),
    });
    await enable(A);
    const box = outbox();
    const r = await reminders.runDepartment(db, A, { send: box.send });
    assert.equal(r.dueCount, 1);
    assert.match(box.sent[0].text, /SCBA fit test due/);
  });

  it("sends nothing from the demo department", async () => {
    await register(DEMO, "C-1", { assignee: { kind: "member", personId: "D1" } });
    await enable(DEMO);
    const box = outbox();
    const r = await reminders.runDepartment(db, DEMO, { send: box.send });
    assert.equal(box.sent.length, 0);
    assert.equal(r.memberEmails, 1);
    assert.match(r.note, /Demo/);
    assert.ok((await logDocs(DEMO)).every((l) => l.member.status === "demo"));
  });

  it("pages through hundreds of due items", async () => {
    await enable(A);
    const at = new Date().toISOString();
    for (let start = 0; start < 450; start += 150) {
      const batch = db.batch();
      for (let i = start; i < start + 150; i += 1) {
        const item = { id: `G-${i}`, itemNumber: `N-${i}`, category: "hood", status: "in_service", manufactureDate: "2020-01-01", inServiceDate: "2020-01-01", last: { advancedCleaning: TODAY }, assignee: { kind: "pool", stationName: "Station 1" }, createdAt: at };
        const due = logic.computeDue(item);
        batch.set(db.doc(`departments/${A}/ppeItems/G-${i}`), { ...item, due, nextDueDate: due.next });
      }
      await batch.commit();
    }
    const box = outbox();
    const r = await reminders.runDepartment(db, A, { send: box.send });
    assert.equal(r.dueCount, 450);
    assert.equal(box.sent.length, 1);
    assert.match(box.sent[0].text, /…and 250 more/);
    assert.equal((await logDocs()).length, 450);
  });
});

describe("the daily run", () => {
  it("runs departments that turned reminders on and whose plan includes PPE, once a day", async () => {
    await register(A, "C-1", { assignee: { kind: "member", personId: "P1" } });
    await register(B, "C-1");
    await enable(A);
    // B: reminders off. Demo: on but its plan leaves PPE out.
    await register(DEMO, "C-1");
    await enable(DEMO);
    await db.doc(`platformEntitlements/${DEMO}`).set({ modules: ["schedule"] });
    const box = outbox();
    const result = await reminders.runAll(db, { send: box.send });
    assert.deepEqual(result.results.map((r) => r.departmentId), [A]);
    assert.equal(box.sent.length, 2);
    const again = await reminders.runAll(db, { send: box.send });
    assert.deepEqual(again.results, [{ departmentId: A, skipped: "already_ran" }]);
    assert.equal(box.sent.length, 2);
  });

  it("skips suspended departments and stops at the deadline", async () => {
    await register(A, "C-1");
    await enable(A);
    await db.doc(`platformSubscriptions/${A}`).set({ status: "suspended" });
    const box = outbox();
    assert.equal((await reminders.runAll(db, { send: box.send })).results.length, 0);
    await db.doc(`platformSubscriptions/${A}`).delete();
    const late = await reminders.runAll(db, { send: box.send, deadline: Date.now() - 1 });
    assert.equal(late.stoppedEarly, true);
    assert.equal(box.sent.length, 0);
  });

  it("a run that is in progress holds the department", async () => {
    await register(A, "C-1");
    await enable(A);
    await db.doc(`departments/${A}/ppeSettings/reminders`).set({ leaseUntil: Date.now() + 60_000 });
    const r = await reminders.runDepartment(db, A, { send: outbox().send, manual: true });
    assert.equal(r.skipped, "already_ran");
  });
});

describe("send now", () => {
  it("managers only, once reminders are on, and not twice in ten minutes", async () => {
    await register(A, "C-1", { assignee: { kind: "member", personId: "P1" } });
    const box = outbox();
    await expectCode(reminders.sendNow(db, req("chief-a", { departmentId: A }), { send: box.send }), "failed-precondition", /Turn reminders on/);
    await enable(A);
    await expectCode(reminders.sendNow(db, req("officer-a", { departmentId: A }), { send: box.send }), "permission-denied");
    await expectCode(reminders.sendNow(db, req("chief-b", { departmentId: A }), { send: box.send }), "permission-denied");
    const r = await reminders.sendNow(db, req("chief-a", { departmentId: A }), { send: box.send });
    assert.equal(r.memberEmails, 1);
    assert.equal((await status()).lastRun.by, "chief-a");
    assert.equal((await status()).lastCompletedDate, undefined); // the daily run still runs
    await expectCode(reminders.sendNow(db, req("chief-a", { departmentId: A }), { send: box.send }), "failed-precondition", /10 minutes/);
  });

  it("refuses when the plan leaves out PPE & SCBA", async () => {
    await enable(A);
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(reminders.sendNow(db, req("chief-a", { departmentId: A }), { send: outbox().send }), "permission-denied", /plan/);
  });
});
