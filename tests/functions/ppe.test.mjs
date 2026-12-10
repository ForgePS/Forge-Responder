// PPE & SCBA (docs/parity/PLAN.md workstream "ppe") against the Firestore and Storage
// emulators: registering gear and its due dates, permissions and the plan, assignment
// history, inspections and cleanings, contamination, retirement, files, the member's own
// gear and reports, service providers and work orders with billing, SCBA flow, hydro and
// fit tests, pack seats, settings, and request ids making retries safe.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/ppe.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const gear = require("./lib/parity/ppe/gear.js");
const providers = require("./lib/parity/ppe/providers.js");
const scba = require("./lib/parity/ppe/scba.js");
const logic = require("./lib/parity/ppe/logic.js");

const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const A = "dept-a";
const B = "dept-b";

let db;
let bucket;
const auth = (uid, extra = {}) => ({ uid, token: { email: `${uid}@example.test`, name: uid, ...extra } });
const req = (uid, data, extra) => ({ auth: uid ? auth(uid, extra) : undefined, data });
let seq = 0;
const rid = () => `req${Date.now().toString(36)}${(seq += 1)}xx`;
const today = logic.isoDate();

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds, extra = {}) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test`, ...extra });

const item = async (id, d = A) => (await db.doc(`departments/${d}/ppeItems/${id}`).get()).data();
const events = async (itemId, d = A) => (await db.collection(`departments/${d}/ppeEvents`).where("itemId", "==", itemId).get()).docs.map((doc) => doc.data());
const auditCount = async (d = A) => (await db.collection(`departments/${d}/ppeAuditEvents`).get()).size;

const COAT = { category: "coat", itemNumber: "C-101", manufacturer: "Globe", model: "G-Xtreme", serialNumber: "GX123", size: "44R", manufactureDate: "2020-03-15", inServiceDate: "2020-06-01" };

const register = (uid, data = {}, d = A) => gear.saveItem(db, req(uid, { departmentId: d, requestId: rid(), item: { ...COAT, ...data } }));
const service = (uid, itemId, data) => gear.recordService(db, req(uid, { departmentId: A, requestId: rid(), itemId, ...data }), bucket);

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
  process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= "127.0.0.1:9199";
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID, storageBucket: BUCKET });
  db = admin.firestore();
  bucket = admin.storage().bucket(BUCKET);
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
    member(A, "ff-b", ["firefighter"], { personnelId: "P2" }),
    member(B, "chief-b", ["fireChief"]),
    db.doc(`departments/${A}/lists/hlfd-rms-personnel`).set({ items: [
      { id: "P1", name: "Pat Jones", email: "ff-a@example.test" },
      { id: "P2", name: "Sam Ruiz", email: "ff-b@example.test" },
      { id: "P3", name: "Lee Park", email: "lee@example.test" },
    ] }),
    db.doc(`departments/${A}/fleetAssets/E1`).set({ id: "E1", unitDesignation: "Engine 1" }),
  ]);
});

describe("gear items", () => {
  it("registers gear with due dates worked out from the NFPA intervals", async () => {
    const { itemId } = await register("chief-a", { assignee: { kind: "member", personId: "P1" } });
    const g = await item(itemId);
    assert.equal(g.status, "in_service");
    assert.equal(g.assignee.personName, "Pat Jones");
    assert.equal(g.assigneePersonId, "P1");
    assert.equal(g.assigneeUid, "ff-a");
    assert.equal(g.due.retirement, "2030-03-15");
    assert.equal(g.due.advancedInspection, "2021-06-01");
    assert.equal(g.nextDueDate, "2021-06-01");
    const history = await events(itemId);
    assert.deepEqual(history.map((e) => e.type), ["registered"]);
    assert.equal(await auditCount(), 1);
  });

  it("refuses duplicate ID numbers, bad dates and a cylinder without a type", async () => {
    await register("chief-a");
    await expectCode(register("chief-a", { serialNumber: "other" }), "already-exists", /ID number/);
    await expectCode(register("chief-a", { itemNumber: "C-2", manufactureDate: "2099-01-01" }), "invalid-argument", /future/);
    await expectCode(register("chief-a", { itemNumber: "C-3", manufactureDate: "2021-01-01", inServiceDate: "2020-01-01" }), "invalid-argument", /before/);
    await expectCode(register("chief-a", { itemNumber: "CYL", category: "scba_cylinder" }), "invalid-argument", /cylinder type/);
    await expectCode(register("chief-a", { itemNumber: "X", category: "cape" }), "invalid-argument", /kind of gear/);
  });

  it("needs managePpe to register; officers service; firefighters and other departments can't", async () => {
    await expectCode(register("officer-a"), "permission-denied");
    await expectCode(register("ff-a"), "permission-denied");
    await expectCode(register("chief-b"), "permission-denied");
    await expectCode(gear.saveItem(db, req(null, { departmentId: A, requestId: rid(), item: COAT })), "unauthenticated");
  });

  it("refuses everything when the plan leaves out PPE & SCBA", async () => {
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(register("chief-a"), "permission-denied", /plan/);
    await expectCode(gear.myGear(db, req("ff-a", { departmentId: A })), "permission-denied", /plan/);
  });

  it("a retried request registers once", async () => {
    const requestId = rid();
    const first = await gear.saveItem(db, req("chief-a", { departmentId: A, requestId, item: COAT }));
    const again = await gear.saveItem(db, req("chief-a", { departmentId: A, requestId, item: COAT }));
    assert.equal(again.itemId, first.itemId);
    assert.equal(again.replayed, true);
    assert.equal((await db.collection(`departments/${A}/ppeItems`).get()).size, 1);
  });

  it("edits details and records what changed", async () => {
    const { itemId } = await register("chief-a");
    await gear.saveItem(db, req("chief-a", { departmentId: A, requestId: rid(), item: { ...COAT, id: itemId, size: "46R", manufactureDate: "2019-01-10" } }));
    const g = await item(itemId);
    assert.equal(g.size, "46R");
    assert.equal(g.due.retirement, "2029-01-10");
    const updated = (await events(itemId)).find((e) => e.type === "updated");
    assert.deepEqual(updated.changedFields.sort(), ["manufactureDate", "size"]);
  });
});

describe("assignment", () => {
  it("assigns and reassigns with history, and checks the member is in Personnel", async () => {
    const { itemId } = await register("chief-a");
    await gear.assignItem(db, req("chief-a", { departmentId: A, requestId: rid(), itemId, to: { kind: "member", personId: "P1" } }));
    await gear.assignItem(db, req("chief-a", { departmentId: A, requestId: rid(), itemId, to: { kind: "pool", stationName: "Station 2" } }));
    const g = await item(itemId);
    assert.equal(g.assignee.kind, "pool");
    assert.equal(g.assigneePersonId, "");
    const moves = (await events(itemId)).filter((e) => e.type === "assigned").sort((a, b) => a.at.localeCompare(b.at));
    assert.equal(moves.length, 2);
    assert.equal(moves[1].from.personName, "Pat Jones");
    await expectCode(gear.assignItem(db, req("chief-a", { departmentId: A, requestId: rid(), itemId, to: { kind: "member", personId: "NOPE" } })), "not-found", /Personnel/);
    await expectCode(gear.assignItem(db, req("chief-a", { departmentId: A, requestId: rid(), itemId, to: { kind: "pool", stationName: "Station 2" } })), "failed-precondition", /already/);
    await expectCode(gear.assignItem(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, to: { kind: "" } })), "permission-denied");
  });
});

describe("care and maintenance", () => {
  it("an advanced inspection moves the next due date a year from the work", async () => {
    const { itemId } = await register("chief-a");
    await service("officer-a", itemId, { type: "advanced_inspection", result: "pass", performedOn: today });
    const g = await item(itemId);
    assert.equal(g.last.advancedInspection, today);
    assert.equal(g.due.advancedInspection, logic.addDays(today, 365));
  });

  it("a failed inspection takes the gear out; a repair puts it back", async () => {
    const { itemId } = await register("chief-a");
    await expectCode(service("officer-a", itemId, { type: "advanced_inspection", result: "fail" }), "invalid-argument", /what failed/);
    await service("officer-a", itemId, { type: "advanced_inspection", result: "fail", findings: "Thermal liner delaminated" });
    let g = await item(itemId);
    assert.equal(g.status, "out_for_service");
    assert.match(g.openProblem.description, /delaminated/);
    // A failed inspection doesn't count as done.
    assert.equal(g.last.advancedInspection, undefined);
    await service("officer-a", itemId, { type: "repair", findings: "Liner replaced" });
    g = await item(itemId);
    assert.equal(g.status, "in_service");
    assert.equal(g.openProblem, null);
  });

  it("refuses future dates, unknown types and firefighters", async () => {
    const { itemId } = await register("chief-a");
    await expectCode(service("officer-a", itemId, { type: "routine_cleaning", performedOn: "2099-01-01" }), "invalid-argument", /future/);
    await expectCode(service("officer-a", itemId, { type: "polish" }), "invalid-argument");
    await expectCode(service("ff-a", itemId, { type: "routine_cleaning" }), "permission-denied");
  });

  it("records the provider who did the work, with its verified ISP flag", async () => {
    const { itemId } = await register("chief-a");
    const { providerId } = await providers.saveProvider(db, req("chief-a", { departmentId: A, provider: { name: "Gear Care Co", verifiedIsp: true, verifiedBy: "UL", services: ["advanced_cleaning"] } }));
    await service("officer-a", itemId, { type: "advanced_cleaning", performedBy: { kind: "provider", providerId } });
    const e = (await events(itemId)).find((x) => x.type === "advanced_cleaning");
    assert.equal(e.performedBy.providerName, "Gear Care Co");
    assert.equal(e.performedBy.verifiedIsp, true);
  });

  it("contamination needs an incident, makes advanced cleaning due at once, and cleaning ends it", async () => {
    const { itemId } = await register("chief-a");
    await service("officer-a", itemId, { type: "advanced_cleaning", performedOn: today });
    await expectCode(gear.reportContamination(db, req("officer-a", { departmentId: A, requestId: rid(), itemId }), bucket), "invalid-argument", /incident/);
    await gear.reportContamination(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, incidentNumber: "26-1234", exposureId: "EXP-1", occurredOn: today }), bucket);
    let g = await item(itemId);
    assert.equal(g.status, "contaminated");
    assert.equal(g.contamination.exposureId, "EXP-1");
    assert.equal(g.due.advancedCleaning, today);
    // A manager can't just put it back in service.
    await expectCode(gear.setStatus(db, req("chief-a", { departmentId: A, requestId: rid(), itemId, status: "in_service" })), "failed-precondition", /cleaning/);
    await service("officer-a", itemId, { type: "advanced_cleaning", performedOn: today });
    g = await item(itemId);
    assert.equal(g.status, "in_service");
    assert.equal(g.contaminatedAt, "");
    assert.equal(g.due.advancedCleaning, logic.addDays(today, 365));
  });

  it("retires with a reason and nothing is due after", async () => {
    const { itemId } = await register("chief-a", { assignee: { kind: "member", personId: "P1" } });
    await expectCode(gear.setStatus(db, req("chief-a", { departmentId: A, requestId: rid(), itemId, status: "retired" })), "invalid-argument", /reason/);
    await gear.setStatus(db, req("chief-a", { departmentId: A, requestId: rid(), itemId, status: "retired", reason: "Reached 10 years" }));
    const g = await item(itemId);
    assert.equal(g.status, "retired");
    assert.equal(g.retirementReason, "Reached 10 years");
    assert.equal(g.assignee.kind, "");
    assert.equal(g.nextDueDate, "");
    await expectCode(service("officer-a", itemId, { type: "routine_cleaning" }), "failed-precondition", /Retired/);
    await expectCode(gear.setStatus(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, status: "in_service" })), "permission-denied");
  });

  it("a retried action acts once and a reused request id is refused", async () => {
    const { itemId } = await register("chief-a");
    const { itemId: other } = await register("chief-a", { itemNumber: "C-102", serialNumber: "GX124" });
    const requestId = rid();
    const data = { departmentId: A, requestId, itemId, type: "routine_inspection", result: "pass" };
    await gear.recordService(db, req("officer-a", data), bucket);
    const again = await gear.recordService(db, req("officer-a", data), bucket);
    assert.equal(again.replayed, true);
    assert.equal((await events(itemId)).filter((e) => e.type === "routine_inspection").length, 1);
    await expectCode(gear.recordService(db, req("officer-a", { ...data, itemId: other }), bucket), "already-exists");
  });
});

describe("files", () => {
  it("lists photos uploaded to the item's folder and refuses other paths", async () => {
    const { itemId } = await register("chief-a");
    const path = `parity/${A}/ppe/items/${itemId}/photo12345.jpg`;
    await bucket.file(path).save(Buffer.from("jpg"), { contentType: "image/jpeg" });
    await gear.addFile(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, kind: "photo", path, name: "front.jpg" }), bucket);
    assert.equal((await item(itemId)).photos[0].name, "front.jpg");
    const pdf = `parity/${A}/ppe/items/${itemId}/manual1234.pdf`;
    await bucket.file(pdf).save(Buffer.from("%PDF"), { contentType: "application/pdf" });
    await expectCode(gear.addFile(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, kind: "photo", path: pdf }), bucket), "invalid-argument", /images/);
    await expectCode(gear.addFile(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, kind: "document", path: `parity/${B}/ppe/items/${itemId}/x12345678.pdf` }), bucket), "invalid-argument");
    await expectCode(gear.addFile(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, kind: "document", path: `parity/${A}/ppe/items/${itemId}/missing1.pdf` }), bucket), "not-found");
    // Photos on a service record are checked the same way.
    await service("officer-a", itemId, { type: "routine_inspection", result: "pass", photos: [{ path, name: "front.jpg" }] });
    await expectCode(service("officer-a", itemId, { type: "routine_inspection", result: "pass", photos: [{ path: pdf }] }), "invalid-argument", /images/);
    await gear.removeFile(db, req("chief-a", { departmentId: A, requestId: rid(), itemId, path }), bucket);
    assert.equal((await item(itemId)).photos.length, 0);
    assert.equal((await bucket.file(path).exists())[0], false);
  });
});

describe("My PPE (portal)", () => {
  it("shows a member only their own gear and fit tests", async () => {
    const { itemId } = await register("chief-a", { assignee: { kind: "member", personId: "P1" } });
    await register("chief-a", { itemNumber: "C-200", serialNumber: "S200", assignee: { kind: "member", personId: "P2" } });
    await scba.recordFitTest(db, req("officer-a", { departmentId: A, requestId: rid(), test: { personId: "P1", result: "pass", method: "quantitative", fitFactor: 2500, testedOn: today } }));
    const mine = await gear.myGear(db, req("ff-a", { departmentId: A }));
    assert.equal(mine.linked, true);
    assert.deepEqual(mine.items.map((i) => i.id), [itemId]);
    assert.equal(mine.fitTests.length, 1);
    assert.equal(mine.fitTests[0].nextDue, logic.addDays(today, 365));
    assert.equal(mine.items[0].assignee, undefined);
  });

  it("a member reports damage or contamination on their own gear only", async () => {
    const { itemId } = await register("chief-a", { assignee: { kind: "member", personId: "P1" } });
    await expectCode(gear.reportMyGear(db, req("ff-b", { departmentId: A, requestId: rid(), itemId, kind: "damage", description: "Torn" }), bucket), "permission-denied", /assigned to you/);
    const photo = `parity/${A}/ppe/reports/ff-a/tear12345.jpg`;
    await bucket.file(photo).save(Buffer.from("jpg"), { contentType: "image/jpeg" });
    await gear.reportMyGear(db, req("ff-a", { departmentId: A, requestId: rid(), itemId, kind: "damage", description: "Torn knee", unsafe: true, photos: [{ path: photo }] }), bucket);
    let g = await item(itemId);
    assert.equal(g.status, "out_for_service");
    assert.equal(g.openProblem.reportedBy.self, true);
    // Someone else's report folder isn't accepted.
    await expectCode(gear.reportMyGear(db, req("ff-a", { departmentId: A, requestId: rid(), itemId, kind: "damage", description: "x", photos: [{ path: `parity/${A}/ppe/reports/ff-b/tear12345.jpg` }] }), bucket), "invalid-argument");
    await gear.reportMyGear(db, req("ff-a", { departmentId: A, requestId: rid(), itemId, kind: "contamination", incidentNumber: "26-9" }), bucket);
    g = await item(itemId);
    assert.equal(g.status, "contaminated");
  });

  it("finds an unlinked member by verified email", async () => {
    await member(A, "lee", ["firefighter"]);
    const { itemId } = await register("chief-a", { assignee: { kind: "member", personId: "P3" } });
    const unverified = await gear.myGear(db, { auth: { uid: "lee", token: { email: "lee@example.test" } }, data: { departmentId: A } });
    assert.equal(unverified.items.length, 0);
    const verified = await gear.myGear(db, { auth: { uid: "lee", token: { email: "lee@example.test", email_verified: true } }, data: { departmentId: A } });
    assert.deepEqual(verified.items.map((i) => i.id), [itemId]);
  });
});

describe("service providers and work orders", () => {
  async function setupWorkOrder() {
    const { providerId } = await providers.saveProvider(db, req("chief-a", { departmentId: A, provider: { name: "Gear Care Co", verifiedIsp: true, verifiedBy: "UL", verifiedThrough: "2027-12-31" } }));
    const { itemId: a } = await register("chief-a");
    const { itemId: b } = await register("chief-a", { itemNumber: "C-102", serialNumber: "GX124", category: "pants" });
    const requestId = rid();
    const { workOrderId } = await providers.createWorkOrder(db, req("chief-a", { departmentId: A, requestId, providerId, itemIds: [a, b], requestedServices: ["advanced_inspection", "advanced_cleaning"], sentOn: today }));
    return { providerId, a, b, workOrderId, requestId };
  }

  it("needs a name, and a verifier for a verified ISP", async () => {
    await expectCode(providers.saveProvider(db, req("chief-a", { departmentId: A, provider: {} })), "invalid-argument", /name/);
    await expectCode(providers.saveProvider(db, req("chief-a", { departmentId: A, provider: { name: "X", verifiedIsp: true } })), "invalid-argument", /verified/);
    await expectCode(providers.saveProvider(db, req("officer-a", { departmentId: A, provider: { name: "X" } })), "permission-denied");
  });

  it("sends a batch out, returns it with findings and charges, and records the invoice", async () => {
    const { a, b, workOrderId, requestId, providerId } = await setupWorkOrder();
    assert.equal((await item(a)).status, "out_for_service");
    assert.equal((await item(a)).workOrderId, workOrderId);
    // Retried: same work order.
    const again = await providers.createWorkOrder(db, req("chief-a", { departmentId: A, requestId, providerId, itemIds: [a], requestedServices: ["advanced_inspection"] }));
    assert.equal(again.replayed, true);
    // An item can't go out twice or be serviced in-house while out.
    await expectCode(providers.createWorkOrder(db, req("chief-a", { departmentId: A, requestId: rid(), providerId, itemIds: [a], requestedServices: ["repair"] })), "failed-precondition", /already out/);
    await expectCode(service("officer-a", a, { type: "routine_cleaning" }), "failed-precondition", /work order/);

    const ret = (returns, r = rid()) => providers.returnWorkOrderItems(db, req("officer-a", { departmentId: A, requestId: r, workOrderId, returnedOn: today, returns }));
    await expectCode(ret([{ itemId: a, services: ["advanced_inspection"], result: "fail", disposition: "in_service", findings: "x" }]), "invalid-argument", /straight back/);
    const r1 = rid();
    const first = await ret([{ itemId: a, services: ["advanced_inspection", "advanced_cleaning"], result: "pass", charge: 85 }], r1);
    assert.equal(first.status, "partly_returned");
    assert.equal((await ret([{ itemId: a, services: ["advanced_inspection", "advanced_cleaning"], result: "pass", charge: 85 }], r1)).replayed, true);
    let ga = await item(a);
    assert.equal(ga.status, "in_service");
    assert.equal(ga.workOrderId, "");
    assert.equal(ga.last.advancedInspection, today);
    assert.equal(ga.last.advancedCleaning, today);
    await ret([{ itemId: b, services: ["advanced_inspection"], result: "fail", findings: "Outer shell burn through", disposition: "retire", charge: 40 }]);
    const gb = await item(b);
    assert.equal(gb.status, "retired");
    assert.match(gb.retirementReason, /burn/);
    let wo = (await db.doc(`departments/${A}/ppeWorkOrders/${workOrderId}`).get()).data();
    assert.equal(wo.status, "returned");
    assert.equal(wo.total, 125);
    assert.equal(wo.billingStatus, "unbilled");
    await providers.recordInvoice(db, req("chief-a", { departmentId: A, workOrderId, invoice: { number: "INV-77", status: "paid", charges: { [a]: 90 } } }), bucket);
    wo = (await db.doc(`departments/${A}/ppeWorkOrders/${workOrderId}`).get()).data();
    assert.equal(wo.billingStatus, "paid");
    assert.equal(wo.total, 130);
    assert.equal(wo.invoice.amount, 130);
    const sent = (await events(a)).map((e) => e.type).sort();
    assert.deepEqual(sent, ["registered", "returned_from_service", "sent_for_service"]);
    ga = await item(a);
    assert.equal(ga.version, 3);
  });

  it("cancels a work order nothing has come back on", async () => {
    const { a, workOrderId } = await setupWorkOrder();
    await expectCode(providers.cancelWorkOrder(db, req("chief-a", { departmentId: A, workOrderId })), "invalid-argument", /why/);
    await providers.cancelWorkOrder(db, req("chief-a", { departmentId: A, workOrderId, reason: "Provider closed" }));
    const g = await item(a);
    assert.equal(g.status, "in_service");
    assert.equal(g.workOrderId, "");
  });
});

describe("SCBA", () => {
  it("flow tests packs; a failure takes the pack out of service", async () => {
    const { itemId } = await register("chief-a", { itemNumber: "PK-1", serialNumber: "PK1", category: "scba_pack", manufactureDate: "2018-05-01" });
    assert.equal((await item(itemId)).due.retirement, "2033-05-01");
    await scba.recordFlowTest(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, result: "pass", testedOn: today, testEquipment: "Posi3 #44" }));
    let g = await item(itemId);
    assert.equal(g.last.flowTest, today);
    assert.equal(g.due.flowTest, logic.addDays(today, 365));
    await scba.recordFlowTest(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, result: "fail", notes: "Regulator leak" }));
    g = await item(itemId);
    assert.equal(g.status, "out_for_service");
    const tests = await db.collection(`departments/${A}/scbaTests`).where("itemId", "==", itemId).get();
    assert.equal(tests.size, 2);
    const { itemId: coat } = await register("chief-a", { itemNumber: "C-9", serialNumber: "C9" });
    await expectCode(scba.recordFlowTest(db, req("officer-a", { departmentId: A, requestId: rid(), itemId: coat, result: "pass" })), "failed-precondition", /packs/);
  });

  it("hydro tests cylinders; composite service life; a failed cylinder is retired", async () => {
    const { itemId } = await register("chief-a", { itemNumber: "CY-1", serialNumber: "CY1", category: "scba_cylinder", cylinderType: "composite", manufactureDate: "2016-02-01" });
    let g = await item(itemId);
    assert.equal(g.due.retirement, "2031-02-01");
    assert.equal(g.due.hydroTest, "2021-02-01");
    await scba.recordHydroTest(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, result: "pass", testedOn: "2021-01-15", retesterId: "A123" }));
    g = await item(itemId);
    assert.equal(g.due.hydroTest, "2026-01-15");
    await scba.recordHydroTest(db, req("officer-a", { departmentId: A, requestId: rid(), itemId, result: "fail", notes: "Permanent expansion over limit" }));
    g = await item(itemId);
    assert.equal(g.status, "retired");
    assert.match(g.retirementReason, /hydrostatic/);
  });

  it("records fit tests per member, needing the fit factor for quantitative tests", async () => {
    await expectCode(scba.recordFitTest(db, req("officer-a", { departmentId: A, requestId: rid(), test: { personId: "P1", result: "pass", method: "quantitative" } })), "invalid-argument", /fit factor/);
    await expectCode(scba.recordFitTest(db, req("officer-a", { departmentId: A, requestId: rid(), test: { personId: "ZZ", result: "pass", method: "qualitative" } })), "not-found");
    const failed = await scba.recordFitTest(db, req("officer-a", { departmentId: A, requestId: rid(), test: { personId: "P2", result: "fail", method: "qualitative" } }));
    assert.equal(failed.nextDue, "");
    await expectCode(scba.recordFitTest(db, req("ff-a", { departmentId: A, requestId: rid(), test: { personId: "P1", result: "pass", method: "qualitative" } })), "permission-denied");
  });

  it("puts one pack per apparatus seat", async () => {
    const { itemId: p1 } = await register("chief-a", { itemNumber: "PK-1", serialNumber: "PK1", category: "scba_pack" });
    const { itemId: p2 } = await register("chief-a", { itemNumber: "PK-2", serialNumber: "PK2", category: "scba_pack" });
    await scba.assignSeat(db, req("chief-a", { departmentId: A, requestId: rid(), itemId: p1, fleetAssetId: "E1", seat: "Officer" }));
    assert.equal((await item(p1)).seat.unitDesignation, "Engine 1");
    await expectCode(scba.assignSeat(db, req("chief-a", { departmentId: A, requestId: rid(), itemId: p2, fleetAssetId: "E1", seat: "officer" })), "already-exists", /PK-1/);
    await expectCode(scba.assignSeat(db, req("chief-a", { departmentId: A, requestId: rid(), itemId: p2, fleetAssetId: "NOPE", seat: "Driver" })), "not-found");
    await scba.assignSeat(db, req("chief-a", { departmentId: A, requestId: rid(), itemId: p1 }));
    await scba.assignSeat(db, req("chief-a", { departmentId: A, requestId: rid(), itemId: p2, fleetAssetId: "E1", seat: "Officer" }));
    assert.equal((await item(p1)).seat, null);
    assert.equal((await item(p2)).seatKey, "E1__OFFICER");
  });
});

describe("settings", () => {
  it("only allows intervals as strict as NFPA or stricter, and moves every item's due dates", async () => {
    const { itemId } = await register("chief-a");
    await expectCode(gear.saveSettings(db, req("chief-a", { departmentId: A, intervals: { advancedInspectionDays: 400 } })), "failed-precondition", /365/);
    await expectCode(gear.saveSettings(db, req("officer-a", { departmentId: A, intervals: {} })), "permission-denied");
    const result = await gear.saveSettings(db, req("chief-a", { departmentId: A, intervals: { advancedInspectionDays: 180, ensembleRetirementYears: 8 } }));
    assert.equal(result.itemsUpdated, 1);
    const g = await item(itemId);
    assert.equal(g.due.advancedInspection, "2020-11-28");
    assert.equal(g.due.retirement, "2028-03-15");
  });
});
