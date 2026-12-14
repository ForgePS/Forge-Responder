// PPE & SCBA spreadsheet import (functions/lib/parity/ppe/imports.js) against the Firestore
// emulator: preview writes nothing and reports every row's problems, apply writes the valid
// rows with an import record, history and audit events, a retried apply resumes or replays,
// limits and permissions, and rollback of items nobody has changed since.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/ppeImport.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const gear = require("./lib/parity/ppe/gear.js");
const imports = require("./lib/parity/ppe/imports.js");
const logic = require("./lib/parity/ppe/logic.js");

const PROJECT_ID = "demo-forge-rms";
const A = "dept-a";
const B = "dept-b";

let db;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: uid } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data });
let seq = 0;
const rid = () => `imp${Date.now().toString(36)}${(seq += 1)}xx`;

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (d, uid, roleIds, extra = {}) =>
  db.doc(`departments/${d}/users/${uid}`).set({ uid, status: "active", departmentId: d, roleIds, role: roleIds[0], email: `${uid}@example.test`, ...extra });

const HEADERS = ["ID number", "Kind", "Serial number", "Manufacturer", "Model", "Manufacture date", "In-service date", "Assigned to", "Employee ID", "Station pool", "Status", "Cylinder type", "Last advanced inspection"];
const line = (v = {}) => HEADERS.map((h) => v[h] ?? "");
const GOOD = [
  line({ "ID number": "C-1", "Kind": "Coat", "Serial number": "S1", "Manufacturer": "Globe", "Manufacture date": "2021-03-15", "In-service date": "06/01/2021", "Assigned to": "Pat Jones", "Last advanced inspection": "2026-02-01" }),
  line({ "ID number": "P-1", "Kind": "Pants", "Serial number": "S2", "Manufacture date": "2021-03-15", "Employee ID": "B-2" }),
  line({ "ID number": "H-1", "Kind": "Hood", "Station pool": "Station 1" }),
  line({ "ID number": "Y-1", "Kind": "SCBA cylinder", "Cylinder type": "composite", "Manufacture date": "2019-01-01" }),
];
const BAD = [
  line({ "ID number": "C-1", "Kind": "Coat" }), // duplicate of row 2
  line({ "ID number": "X-1", "Kind": "cape" }),
  line({ "ID number": "X-2", "Kind": "Coat", "Assigned to": "Nobody" }),
];
const preview = (uid, rows, extra = {}) => imports.previewImport(db, req(uid, { departmentId: A, fileName: "gear.xlsx", headers: HEADERS, rows, ...extra }));
const apply = (uid, rows, requestId = rid(), extra = {}) => imports.applyImport(db, req(uid, { departmentId: A, requestId, fileName: "gear.xlsx", headers: HEADERS, rows, ...extra }));
const items = async (d = A) => (await db.collection(`departments/${d}/ppeItems`).get()).docs.map((doc) => doc.data());
const count = async (c, d = A) => (await db.collection(`departments/${d}/${c}`).get()).size;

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
    member(A, "officer-a", ["companyOfficer"]),
    member(A, "ff-a", ["firefighter"], { personnelId: "P1" }),
    member(B, "chief-b", ["fireChief"]),
    db.doc(`departments/${A}/lists/hlfd-rms-personnel`).set({ items: [
      { id: "P1", firstName: "Pat", lastName: "Jones" },
      { id: "P2", name: "Sam Ruiz", badgeNumber: "B-2" },
    ] }),
  ]);
});

describe("preview", () => {
  it("checks every row and writes nothing", async () => {
    const r = await preview("chief-a", [...GOOD, ...BAD]);
    assert.equal(r.rowCount, 7);
    assert.equal(r.validCount, 4);
    assert.equal(r.errorCount, 3);
    assert.equal(r.assignedCount, 2);
    assert.deepEqual(r.rows.filter((x) => !x.ok).map((x) => x.rowNumber), [6, 7, 8]);
    assert.match(r.rows[4].errors[0], /also on row 2/);
    assert.match(r.rows[5].errors[0], /Kind "cape"/);
    assert.match(r.rows[6].errors[0], /No member in Personnel/);
    assert.equal(r.rows[0].item.assignee, "Pat Jones");
    assert.equal(r.rows[0].item.nextDueDate, "2022-06-01"); // no advanced cleaning on record
    assert.equal(r.rows[0].item.nextDueKind, "advancedCleaning");
    assert.equal(r.rows[2].item.assignee, "Station 1 pool");
    assert.equal(await count("ppeItems"), 0);
    assert.equal(await count("ppeAuditEvents"), 0);
    assert.equal(await count("ppeImports"), 0);
  });

  it("finds ID and serial numbers already registered", async () => {
    await gear.saveItem(db, req("chief-a", { departmentId: A, requestId: rid(), item: { category: "coat", itemNumber: "C-1", serialNumber: "OLD" } }));
    const r = await preview("chief-a", [GOOD[0], line({ "ID number": "N-1", "Kind": "Coat", "Serial number": "old" })]);
    assert.match(r.rows[0].errors[0], /already used by gear/);
    assert.match(r.rows[1].errors[0], /Serial number old is already used/);
  });

  it("refuses bad files, oversize files, non-managers, other departments and plans without PPE", async () => {
    await expectCode(preview("chief-a", [], { headers: ["Size"] }), "invalid-argument", /Kind/);
    await expectCode(preview("chief-a", Array.from({ length: 2001 }, () => GOOD[2])), "invalid-argument", /at most 2000/);
    await expectCode(preview("chief-a", [line({ "Kind": "x".repeat(3000) })]), "invalid-argument", /longer than/);
    await expectCode(preview("officer-a", GOOD), "permission-denied");
    await expectCode(preview("chief-b", GOOD), "permission-denied");
    await expectCode(preview(null, GOOD), "unauthenticated");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(preview("chief-a", GOOD), "permission-denied", /plan/);
  });
});

describe("apply", () => {
  it("writes the valid rows with an import record, history and audit, and skips the rest", async () => {
    const requestId = rid();
    const r = await apply("chief-a", [...GOOD, ...BAD], requestId);
    assert.deepEqual({ created: r.createdCount, errors: r.errorCount, status: r.status }, { created: 4, errors: 3, status: "applied" });
    const all = await items();
    assert.equal(all.length, 4);
    const coat = all.find((i) => i.itemNumber === "C-1");
    assert.equal(coat.id, `G-IMP-${requestId}-2`);
    assert.equal(coat.importId, `IMP-${requestId}`);
    assert.equal(coat.assigneePersonId, "P1");
    assert.equal(coat.assigneeUid, "ff-a");
    assert.equal(coat.inServiceDate, "2021-06-01");
    assert.equal(coat.last.advancedInspection, "2026-02-01");
    assert.equal(coat.due.advancedInspection, "2027-02-01");
    assert.equal(coat.version, 1);
    assert.equal(coat.itemNumberKey, "C1");
    const cyl = all.find((i) => i.itemNumber === "Y-1");
    assert.equal(cyl.due.hydroTest, "2024-01-01");
    assert.equal(cyl.due.retirement, "2034-01-01");
    const record = (await db.doc(`departments/${A}/ppeImports/IMP-${requestId}`).get()).data();
    assert.equal(record.status, "applied");
    assert.equal(record.createdCount, 4);
    assert.deepEqual(record.errors.map((e) => e.rowNumber), [6, 7, 8]);
    assert.equal(await count("ppeEvents"), 4);
    const audits = (await db.collection(`departments/${A}/ppeAuditEvents`).get()).docs.map((d) => d.data().action);
    assert.equal(audits.filter((a) => a === "ppe.item.imported").length, 4);
    assert.equal(audits.filter((a) => a === "ppe.import.applied").length, 1);
    // The imported gear works like any other: the member sees their coat.
    const mine = await gear.myGear(db, req("ff-a", { departmentId: A }));
    assert.deepEqual(mine.items.map((i) => i.itemNumber), ["C-1"]);
    // And its numbers are taken for the next import and for new gear.
    const again = await preview("chief-a", [GOOD[0]]);
    assert.match(again.rows[0].errors[0], /already used/);
    await expectCode(gear.saveItem(db, req("chief-a", { departmentId: A, requestId: rid(), item: { category: "coat", itemNumber: "c-1" } })), "already-exists");
  });

  it("imports out-for-service and retired gear as such", async () => {
    await apply("chief-a", [
      line({ "ID number": "O-1", "Kind": "Boots", "Status": "Out of service" }),
      line({ "ID number": "R-1", "Kind": "Helmet", "Status": "Retired", "Assigned to": "Pat Jones" }),
    ]);
    const all = await items();
    const oos = all.find((i) => i.itemNumber === "O-1");
    const retired = all.find((i) => i.itemNumber === "R-1");
    assert.equal(oos.status, "out_for_service");
    assert.equal(retired.status, "retired");
    assert.equal(retired.assignee.kind, "");
    assert.ok(retired.retiredAt);
    assert.equal(retired.nextDueDate, "");
  });

  it("a retried request returns the finished import; another member can't reuse its id", async () => {
    const requestId = rid();
    const first = await apply("chief-a", GOOD, requestId);
    const again = await apply("chief-a", GOOD, requestId);
    assert.equal(again.replayed, true);
    assert.equal(again.createdCount, first.createdCount);
    assert.equal(await count("ppeItems"), 4);
    await member(A, "chief-2", ["fireChief"]);
    await expectCode(apply("chief-2", GOOD, requestId), "already-exists");
  });

  it("resumes an import that stopped part way without creating anything twice", async () => {
    const requestId = rid();
    await apply("chief-a", GOOD.slice(0, 2), requestId);
    // Make it look like the run stopped after two rows.
    await db.doc(`departments/${A}/ppeImports/IMP-${requestId}`).update({ status: "applying", leaseUntil: 0 });
    const r = await apply("chief-a", GOOD, requestId);
    assert.equal(r.createdCount, 4);
    assert.equal(r.errorCount, 0); // its own items don't count as duplicates
    assert.equal(await count("ppeItems"), 4);
    await db.doc(`departments/${A}/ppeImports/IMP-${requestId}`).update({ status: "applying", leaseUntil: Date.now() + 60_000 });
    await expectCode(apply("chief-a", GOOD, requestId), "aborted", /still running/);
  });

  it("imports 2,000 rows in batches", async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => line({ "ID number": `H-${i}`, "Kind": "Hood", "Serial number": `SN${i}`, "Station pool": "Station 1" }));
    const r = await apply("chief-a", rows);
    assert.equal(r.createdCount, 2000);
    assert.equal(await count("ppeItems"), 2000);
  });
});

describe("rollback", () => {
  it("removes the items nobody has changed since, and keeps the rest", async () => {
    const { importId } = await apply("chief-a", GOOD);
    const coat = (await items()).find((i) => i.itemNumber === "C-1");
    await gear.recordService(db, req("chief-a", { departmentId: A, requestId: rid(), itemId: coat.id, type: "routine_cleaning", performedOn: logic.isoDate() }));
    await expectCode(imports.rollbackImport(db, req("officer-a", { departmentId: A, importId })), "permission-denied");
    const r = await imports.rollbackImport(db, req("chief-a", { departmentId: A, importId }));
    assert.equal(r.removedCount, 3);
    assert.equal(r.keptCount, 1);
    assert.equal(r.status, "partly_rolled_back");
    assert.deepEqual((await items()).map((i) => i.itemNumber), ["C-1"]);
    const events = (await db.collection(`departments/${A}/ppeEvents`).get()).docs.map((d) => d.data());
    assert.ok(events.every((e) => e.itemId === coat.id));
    const audits = (await db.collection(`departments/${A}/ppeAuditEvents`).get()).docs.map((d) => d.data().action);
    assert.equal(audits.filter((a) => a === "ppe.item.import_rolled_back").length, 3);
    assert.equal(audits.filter((a) => a === "ppe.import.rolled_back").length, 1);
    const record = (await db.doc(`departments/${A}/ppeImports/${importId}`).get()).data();
    assert.equal(record.removedCount, 3);
    assert.equal(record.keptCount, 1);
  });

  it("rolls back fully once, and not an import that hasn't finished", async () => {
    const { importId } = await apply("chief-a", GOOD);
    const r = await imports.rollbackImport(db, req("chief-a", { departmentId: A, importId }));
    assert.equal(r.status, "rolled_back");
    assert.equal(await count("ppeItems"), 0);
    await expectCode(imports.rollbackImport(db, req("chief-a", { departmentId: A, importId })), "failed-precondition", /already/);
    await expectCode(imports.rollbackImport(db, req("chief-a", { departmentId: A, importId: "IMP-nope" })), "not-found");
    await db.doc(`departments/${A}/ppeImports/IMP-x`).set({ id: "IMP-x", status: "applying" });
    await expectCode(imports.rollbackImport(db, req("chief-a", { departmentId: A, importId: "IMP-x" })), "failed-precondition", /hasn't finished/);
  });
});
