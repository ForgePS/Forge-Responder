// Administrators delete inspections and preplans with a reason; a copy and the
// audit entries are kept. Run: npm run test:functions (Firestore emulator).
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const { deleteRecordWithReason, restoreDeletedRecord } = require("./lib/recordDeletion.js");

const PROJECT_ID = "demo-forge-rms";
const A = "dept-a";
const B = "dept-b";
const DEMO = "forge-demo";

let db;
const req = (uid, data) => ({ auth: uid ? { uid, token: { email: `${uid}@example.test`, name: uid } } : undefined, data });

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

const member = (departmentId, uid, roleIds) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0] });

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
    member(A, "chief-a", ["fireChief"]),
    member(A, "ff-a", ["firefighter"]),
    member(B, "chief-b", ["fireChief"]),
    member(DEMO, "demo-admin", ["fireChief"]),
    db.doc(`departments/${A}/inspections/INS-1`).set({ id: "INS-1", inspectionNumber: "INS-2026-0001", occupancyName: "Main Street Diner", status: "completed" }),
    db.doc(`departments/${A}/preplans/PP-1`).set({ id: "PP-1", preplanNumber: "PP-0001", facilityName: "Warehouse", status: "published" }),
    db.doc(`departments/${A}/preplanRevisions/RV-1`).set({ id: "RV-1", preplanId: "PP-1", sectionAnswers: { address: "1 Main" } }),
    db.doc(`departments/${A}/preplanRevisions/RV-2`).set({ id: "RV-2", preplanId: "PP-1", sectionAnswers: {} }),
    db.doc(`departments/${A}/preplanRevisions/RV-OTHER`).set({ id: "RV-OTHER", preplanId: "PP-2" }),
    db.doc(`departments/${A}/preplanRestricted/RV-1`).set({ preplanId: "PP-1", answers: { gatesCodes: "1234" } }),
    db.doc(`departments/${DEMO}/inspections/INS-D`).set({ id: "INS-D", status: "completed" }),
    db.doc(`departments/${A}/occupancies/OCC-1`).set({ id: "OCC-1", name: "Main Street Diner", address: "1 Main" }),
    db.doc(`departments/${A}/occupancies/OCC-2`).set({ id: "OCC-2", name: "Empty Lot", address: "9 Main" }),
    db.doc(`departments/${A}/violations/VIO-1`).set({ id: "VIO-1", occupancyId: "OCC-1", name: "Blocked exit", status: "open" }),
    db.doc(`departments/${A}/fireProtectionSystems/FPS-1`).set({ id: "FPS-1", occupancyId: "OCC-1", systemNumber: "FPS-0001", name: "Wet sprinkler" }),
    db.doc(`departments/${A}/fpsTestReports/T-1`).set({ id: "T-1", systemId: "FPS-1", result: "pass" }),
    db.doc(`departments/${A}/fpsDeficiencies/D-1`).set({ id: "D-1", systemId: "FPS-1" }),
    db.doc(`departments/${A}/fpsTestReports/T-OTHER`).set({ id: "T-OTHER", systemId: "FPS-2" }),
    db.doc(`departments/${A}/hydrants/LOC-1-H-1`).set({ location_id: "LOC-1", hydrant_id: "H-1", address: "1 Main", status: "In Service", district: "2" }),
    db.doc(`departments/${A}/hydrantInspections/HI-1`).set({ id: "HI-1", hydrant_id: "H-1" }),
  ]);
});

describe("deleteRecordWithReason", () => {
  it("deletes an inspection and keeps a copy, the reason and the audit entries", async () => {
    const result = await deleteRecordWithReason(db, req("chief-a", {
      departmentId: A, kind: "inspection", recordId: "INS-1", reason: "Duplicate record", notes: "Same as INS-2026-0002",
    }));
    assert.equal((await db.doc(`departments/${A}/inspections/INS-1`).get()).exists, false);
    const archive = (await db.doc(`departments/${A}/deletedRecords/${result.deletedRecordId}`).get()).data();
    assert.equal(archive.kind, "inspection");
    assert.equal(archive.reason, "Duplicate record");
    assert.equal(archive.notes, "Same as INS-2026-0002");
    assert.equal(archive.deletedByUid, "chief-a");
    assert.equal(archive.snapshot.inspectionNumber, "INS-2026-0001");
    assert.equal(archive.label, "INS-2026-0001 · Main Street Diner");
    const logs = (await db.collection(`departments/${A}/auditLogs`).get()).docs.map((d) => d.data());
    assert.equal(logs.length, 1);
    assert.equal(logs[0].action, "delete");
    assert.match(logs[0].summary, /Reason: Duplicate record \(Same as INS-2026-0002\)/);
    assert.equal((await db.collection(`departments/${A}/inspectionAuditEvents`).get()).size, 1);
  });

  it("deletes a preplan with its revisions and restricted answers, keeping copies", async () => {
    const result = await deleteRecordWithReason(db, req("chief-a", {
      departmentId: A, kind: "preplan", recordId: "PP-1", reason: "Business closed or building demolished",
    }));
    assert.equal(result.relatedCount, 3);
    for (const path of ["preplans/PP-1", "preplanRevisions/RV-1", "preplanRevisions/RV-2", "preplanRestricted/RV-1"]) {
      assert.equal((await db.doc(`departments/${A}/${path}`).get()).exists, false, path);
    }
    assert.equal((await db.doc(`departments/${A}/preplanRevisions/RV-OTHER`).get()).exists, true, "other preplans untouched");
    const copies = (await db.collection(`departments/${A}/deletedRecords/${result.deletedRecordId}/documents`).get()).docs.map((d) => d.data());
    assert.deepEqual(copies.map((c) => `${c.collection}/${c.id}`).sort(), ["preplanRestricted/RV-1", "preplanRevisions/RV-1", "preplanRevisions/RV-2"]);
  });

  it("needs a reason from the list, and notes for Other", async () => {
    await expectCode(deleteRecordWithReason(db, req("chief-a", { departmentId: A, kind: "inspection", recordId: "INS-1", reason: "" })), "invalid-argument");
    await expectCode(deleteRecordWithReason(db, req("chief-a", { departmentId: A, kind: "inspection", recordId: "INS-1", reason: "Other (explain in notes)" })), "invalid-argument");
    await expectCode(deleteRecordWithReason(db, req("chief-a", { departmentId: A, kind: "permit", recordId: "INS-1", reason: "Duplicate record" })), "invalid-argument");
    assert.equal((await db.doc(`departments/${A}/inspections/INS-1`).get()).exists, true);
  });

  it("only administrators of that department can delete", async () => {
    const data = { departmentId: A, kind: "inspection", recordId: "INS-1", reason: "Duplicate record" };
    await expectCode(deleteRecordWithReason(db, req("ff-a", data)), "permission-denied");
    await expectCode(deleteRecordWithReason(db, req("chief-b", data)), "permission-denied");
    await expectCode(deleteRecordWithReason(db, req(null, data)), "unauthenticated");
    assert.equal((await db.doc(`departments/${A}/inspections/INS-1`).get()).exists, true);
    assert.equal((await db.collection(`departments/${A}/deletedRecords`).get()).size, 0);
  });

  it("is turned off in the public demo department", async () => {
    await expectCode(deleteRecordWithReason(db, req("demo-admin", { departmentId: DEMO, kind: "inspection", recordId: "INS-D", reason: "Duplicate record" })), "permission-denied");
  });

  it("reports a record that's already gone", async () => {
    await expectCode(deleteRecordWithReason(db, req("chief-a", { departmentId: A, kind: "inspection", recordId: "INS-404", reason: "Duplicate record" })), "not-found");
  });
});

describe("restoreDeletedRecord", () => {
  const remove = (kind, recordId) => deleteRecordWithReason(db, req("chief-a", { departmentId: A, kind, recordId, reason: "Created by mistake" }));

  it("puts a deleted inspection back and records who restored it", async () => {
    const { deletedRecordId } = await remove("inspection", "INS-1");
    const result = await restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId }));
    assert.equal(result.recordId, "INS-1");
    const back = (await db.doc(`departments/${A}/inspections/INS-1`).get()).data();
    assert.equal(back.inspectionNumber, "INS-2026-0001");
    assert.equal(back.status, "completed");
    const archive = (await db.doc(`departments/${A}/deletedRecords/${deletedRecordId}`).get()).data();
    assert.equal(archive.restoredByUid, "chief-a");
    assert.ok(archive.restoredAt);
    const actions = (await db.collection(`departments/${A}/auditLogs`).get()).docs.map((d) => d.data().action).sort();
    assert.deepEqual(actions, ["delete", "restore"]);
    // Each copy restores once.
    await expectCode(restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId })), "failed-precondition");
  });

  it("puts a preplan back with its revisions and restricted answers", async () => {
    const { deletedRecordId } = await remove("preplan", "PP-1");
    const result = await restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId }));
    assert.equal(result.relatedCount, 3);
    for (const path of ["preplans/PP-1", "preplanRevisions/RV-1", "preplanRevisions/RV-2", "preplanRestricted/RV-1"]) {
      assert.equal((await db.doc(`departments/${A}/${path}`).get()).exists, true, path);
    }
    assert.equal((await db.doc(`departments/${A}/preplanRestricted/RV-1`).get()).data().answers.gatesCodes, "1234");
  });

  it("won't overwrite a record that exists again under the same id", async () => {
    const { deletedRecordId } = await remove("inspection", "INS-1");
    await db.doc(`departments/${A}/inspections/INS-1`).set({ id: "INS-1", status: "draft" });
    await expectCode(restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId })), "failed-precondition");
    assert.equal((await db.doc(`departments/${A}/inspections/INS-1`).get()).data().status, "draft");
  });

  it("only administrators of that department restore", async () => {
    const { deletedRecordId } = await remove("inspection", "INS-1");
    await expectCode(restoreDeletedRecord(db, req("ff-a", { departmentId: A, deletedRecordId })), "permission-denied");
    await expectCode(restoreDeletedRecord(db, req("chief-b", { departmentId: A, deletedRecordId })), "permission-denied");
    await expectCode(restoreDeletedRecord(db, req("chief-b", { departmentId: B, deletedRecordId })), "not-found");
    assert.equal((await db.doc(`departments/${A}/inspections/INS-1`).get()).exists, false);
  });
});

describe("occupancies, violations and fire protection systems", () => {
  const del = (kind, recordId) => deleteRecordWithReason(db, req("chief-a", { departmentId: A, kind, recordId, reason: "Duplicate record" }));

  it("won't delete an occupancy that still has records pointing at it", async () => {
    await db.doc(`departments/${A}/inspections/INS-1`).update({ occupancyId: "OCC-1" });
    const err = await del("occupancy", "OCC-1").then(() => null, (e) => e);
    assert.equal(err?.code, "failed-precondition");
    assert.match(err.message, /1 inspection, 1 fire protection system, 1 violation/);
    assert.equal((await db.doc(`departments/${A}/occupancies/OCC-1`).get()).exists, true);
  });

  it("deletes and restores an occupancy nothing points at", async () => {
    const { deletedRecordId, label } = await del("occupancy", "OCC-2");
    assert.equal(label, "Empty Lot · 9 Main");
    assert.equal((await db.doc(`departments/${A}/occupancies/OCC-2`).get()).exists, false);
    await restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId }));
    assert.equal((await db.doc(`departments/${A}/occupancies/OCC-2`).get()).data().name, "Empty Lot");
    const events = (await db.collection(`departments/${A}/inspectionAuditEvents`).get()).docs.map((d) => d.data());
    assert.deepEqual(events.map((e) => `${e.action}:${e.recordType}`).sort(), ["delete:occupancy", "restore:occupancy"]);
  });

  it("deletes a violation and puts it back", async () => {
    const { deletedRecordId } = await del("violation", "VIO-1");
    assert.equal((await db.doc(`departments/${A}/violations/VIO-1`).get()).exists, false);
    await restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId }));
    assert.equal((await db.doc(`departments/${A}/violations/VIO-1`).get()).data().name, "Blocked exit");
  });

  it("deletes a system with its tests and deficiencies, and restores them together", async () => {
    const { deletedRecordId, relatedCount } = await del("fireProtectionSystem", "FPS-1");
    assert.equal(relatedCount, 2);
    for (const path of ["fireProtectionSystems/FPS-1", "fpsTestReports/T-1", "fpsDeficiencies/D-1"]) {
      assert.equal((await db.doc(`departments/${A}/${path}`).get()).exists, false, path);
    }
    assert.equal((await db.doc(`departments/${A}/fpsTestReports/T-OTHER`).get()).exists, true);
    await restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId }));
    for (const path of ["fireProtectionSystems/FPS-1", "fpsTestReports/T-1", "fpsDeficiencies/D-1"]) {
      assert.equal((await db.doc(`departments/${A}/${path}`).get()).exists, true, path);
    }
  });

  it("only administrators delete them", async () => {
    await expectCode(deleteRecordWithReason(db, req("ff-a", { departmentId: A, kind: "violation", recordId: "VIO-1", reason: "Duplicate record" })), "permission-denied");
    await expectCode(deleteRecordWithReason(db, req("chief-b", { departmentId: A, kind: "fireProtectionSystem", recordId: "FPS-1", reason: "Duplicate record" })), "permission-denied");
  });
});

describe("hydrants", () => {
  const ref = () => db.doc(`departments/${A}/hydrants/LOC-1-H-1`);
  const del = (uid = "chief-a") => deleteRecordWithReason(db, req(uid, { departmentId: A, kind: "hydrant", recordId: "LOC-1-H-1", reason: "Equipment removed or replaced" }));

  it("leaves a deleted marker (so the shipped hydrant file can't bring it back) and keeps its history", async () => {
    const { deletedRecordId, label } = await del();
    assert.equal(label, "H-1 · 1 Main");
    const marker = (await ref().get()).data();
    assert.deepEqual(
      { ...marker, deletedAt: "x" },
      { location_id: "LOC-1", hydrant_id: "H-1", departmentId: A, deleted: true, deletedAt: "x", deletedRecordId },
    );
    assert.equal((await db.doc(`departments/${A}/hydrantInspections/HI-1`).get()).exists, true);
    // Already deleted.
    await expectCode(del(), "not-found");
  });

  it("restores over its marker", async () => {
    const { deletedRecordId } = await del();
    await restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId }));
    const back = (await ref().get()).data();
    assert.equal(back.deleted, undefined);
    assert.equal(back.district, "2");
  });

  it("won't restore over a hydrant saved again under the same id", async () => {
    const { deletedRecordId } = await del();
    await ref().set({ location_id: "LOC-1", hydrant_id: "H-1", status: "In Service" });
    await expectCode(restoreDeletedRecord(db, req("chief-a", { departmentId: A, deletedRecordId })), "failed-precondition");
  });

  it("only hydrant administrators delete one", async () => {
    await expectCode(del("ff-a"), "permission-denied");
    assert.equal((await ref().get()).data().deleted, undefined);
  });
});
