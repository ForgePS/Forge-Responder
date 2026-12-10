// Permits and plan review (docs/parity/PLAN.md workstream 4) against the Firestore and
// Storage emulators: permit types, application and permit numbers from counters,
// review, fees and payments, required inspections created in the Inspections module,
// issue/revoke/withdraw/renew, documents, the daily expiration job, and plan review
// submittals, plan sets, comments tied to code sections, cycles, letters and the
// acceptance inspection. Permissions, the plan module and other departments are refused.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/permits.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const permits = require("./lib/parity/permits/permitService.js");
const plans = require("./lib/parity/permits/planReviewService.js");
const logic = require("./lib/parity/permits/logic.js");
const { register } = require("./lib/parity/permits.js");

const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const A = "dept-a";
const B = "dept-b";
const TODAY = logic.dayIn(new Date(), "America/Chicago");
const YEAR = TODAY.slice(0, 4);

let db;
let bucket;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: uid } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data: { departmentId: A, ...data } });
let seq = 0;
const rid = () => `req${Date.now().toString(36)}${(seq += 1)}xx`;

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test` });
const get = async (path) => (await db.doc(path).get()).data();
const list = async (name, d = A) => (await db.collection(`departments/${d}/${name}`).get()).docs.map((doc) => doc.data());

const P = (action, uid, data) => permits[action](db, req(uid, data));
const R = (action, uid, data) => plans[action](db, req(uid, data));

async function saveType(extra = {}) {
  const { typeId } = await P("saveType", "chief-a", {
    type: { name: "Fireworks display", category: "operational", codeReference: "IFC 105.5.20", feeMode: "flat", feeAmount: 150, termDays: 30, defaultConditions: ["Fire watch on site"], ...extra },
  });
  return typeId;
}

const APPLICANT = { name: "Pat Shooter", company: "Sky Shows LLC", phone: "555-0100", email: "pat@skyshows.test" };
async function apply(typeId, extra = {}, uid = "chief-a") {
  return P("createApplication", uid, {
    requestId: rid(),
    application: { permitTypeId: typeId, applicant: APPLICANT, occupancyId: "OCC-1", description: "Fourth of July aerial display", ...extra },
  });
}
const pay = (permitId, amount, extra = {}) => P("recordPayment", "chief-a", { permitId, requestId: rid(), amount, method: "card", ...extra });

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
  const [files] = await bucket.getFiles({ prefix: "parity/" }).catch(() => [[]]);
  await Promise.all(files.map((f) => f.delete().catch(() => null)));
  const d = `departments/${A}`;
  await Promise.all([
    db.doc(`${d}/roles/inspector`).set({ id: "inspector", name: "Inspector", permissions: { viewInspections: true, editInspections: true } }),
    db.doc(`${d}/roles/permitClerk`).set({ id: "permitClerk", name: "Permit clerk", permissions: { viewPermits: true, managePermits: true } }),
    member(A, "chief-a", ["fireChief"]),
    member(A, "insp-a", ["inspector"]),
    member(A, "clerk-a", ["permitClerk"]),
    member(A, "ro-a", ["readOnly"]),
    member(A, "ff-a", ["firefighter"]),
    member(B, "chief-b", ["fireChief"]),
    db.doc(`${d}/memberGrants/clerk-a`).set({ permissions: { viewPermits: true, managePermits: true } }),
    db.doc(`${d}/occupancies/OCC-1`).set({ id: "OCC-1", name: "Riverside Park", address: "100 River Rd", city: "Horn Lake", state: "MS", zip: "38637", hazard: "moderate" }),
    db.doc(`${d}/inspectionTypes/TYPE-FW`).set({ id: "TYPE-FW", name: "Fireworks site inspection", category: "Special event", defaultTemplateId: "TPL-FW", feeAmount: 0 }),
    db.doc(`${d}/inspectionTemplates/TPL-FW`).set({ id: "TPL-FW", name: "Fireworks checklist", inspectionTypeId: "TYPE-FW", publishedVersionId: "TPLV-FW-1", sections: [] }),
    db.doc(`${d}/inspectionTemplateVersions/TPLV-FW-1`).set({ id: "TPLV-FW-1", templateId: "TPL-FW", version: 1, snapshot: { name: "Fireworks checklist", sections: [{ title: "Site", fields: [{ key: "separation", label: "Separation distances", type: "pass_fail" }] }] } }),
    db.doc(`${d}/inspectionTypes/TYPE-ACC`).set({ id: "TYPE-ACC", name: "Sprinkler acceptance test", category: "Acceptance", feeAmount: 75 }),
    db.doc(`${d}/inspectionTemplates/TPL-ACC`).set({ id: "TPL-ACC", name: "Acceptance", inspectionTypeId: "TYPE-ACC", sections: [{ title: "Test", fields: [{ key: "flow", label: "Flow test" }] }] }),
    db.doc(`${d}/inspectionFeeSchedules/fee-permit`).set({ id: "fee-permit", feeTypeId: "permit", name: "Operational permit", amount: 85, unit: "flat", active: true }),
    db.doc("codePublications/ifc-2024").set({ id: "ifc-2024", name: "International Fire Code 2024", shortName: "IFC 2024" }),
    db.doc("codeNodes/ifc-2024-903.3.1.1").set({ id: "ifc-2024-903.3.1.1", publicationId: "ifc-2024", number: "903.3.1.1", title: "NFPA 13 sprinkler systems", nodeType: "section", active: true }),
  ]);
});

describe("permit types and settings", () => {
  it("saves a type with a flat fee or a fee schedule and refuses duplicate names", async () => {
    const typeId = await saveType();
    const type = await get(`departments/${A}/permitTypes/${typeId}`);
    assert.equal(type.feeAmount, 150);
    assert.deepEqual(type.defaultConditions, ["Fire watch on site"]);
    const { typeId: scheduled } = await P("saveType", "chief-a", { type: { name: "Hot work", category: "operational", feeMode: "schedule", feeScheduleId: "fee-permit", termDays: 365 } });
    const s = await get(`departments/${A}/permitTypes/${scheduled}`);
    assert.equal(s.feeScheduleName, "Operational permit");
    assert.equal(s.feeAmount, 85);
    await expectCode(P("saveType", "chief-a", { type: { name: "fireworks DISPLAY", category: "operational" } }), "already-exists");
    await expectCode(P("saveType", "chief-a", { type: { name: "X", category: "operational", feeMode: "schedule", feeScheduleId: "nope" } }), "not-found");
    await expectCode(P("saveType", "chief-a", { type: { name: "Y", category: "neither" } }), "invalid-argument");
    const events = await list("permitAuditEvents");
    assert.equal(events.filter((e) => e.action === "permit.type.created").length, 2);
  });

  it("only permit managers and inspection administrators set up types; inspectors can't", async () => {
    await expectCode(P("saveType", "insp-a", { type: { name: "A", category: "operational" } }), "permission-denied");
    await expectCode(P("saveType", "ro-a", { type: { name: "A", category: "operational" } }), "permission-denied");
    await expectCode(P("saveType", "chief-b", { type: { name: "A", category: "operational" } }), "permission-denied");
    await P("saveType", "clerk-a", { type: { name: "A", category: "construction" } });
  });

  it("validates settings", async () => {
    await P("saveSettings", "chief-a", { settings: { permitPrefix: "OP", applicationPrefix: "APP", reminderDays: [60, 14, 0, 999] } });
    const s = await get(`departments/${A}/permitSettings/main`);
    assert.deepEqual(s.reminderDays, [60, 14]);
    await expectCode(P("saveSettings", "chief-a", { settings: { permitPrefix: "OP", applicationPrefix: "OP" } }), "invalid-argument");
    await expectCode(P("saveSettings", "chief-a", { settings: { permitPrefix: "bad prefix!" } }), "invalid-argument");
    await expectCode(P("saveSettings", "chief-a", { settings: { timeZone: "Mars/Olympus" } }), "invalid-argument");
  });
});

describe("applications and numbers", () => {
  it("numbers applications from a counter without collisions, and a retried request creates nothing new", async () => {
    const typeId = await saveType();
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => apply(typeId)));
    const numbers = results.map((r) => r.applicationNumber).sort();
    assert.deepEqual(numbers, [1, 2, 3, 4, 5].map((n) => `PA-${YEAR}-000${n}`));
    const requestId = rid();
    const first = await P("createApplication", "chief-a", { requestId, application: { permitTypeId: typeId, applicant: APPLICANT, occupancyId: "OCC-1", description: "x" } });
    const again = await P("createApplication", "chief-a", { requestId, application: { permitTypeId: typeId, applicant: APPLICANT, occupancyId: "OCC-1", description: "x" } });
    assert.equal(again.applicationNumber, first.applicationNumber);
    assert.equal(again.repeated, true);
    assert.equal((await list("permitRecords")).length, 6);
    assert.equal((await get(`departments/${A}/permitCounters/application-${YEAR}`)).value, 6);
  });

  it("snapshots the occupancy, the fee and the default conditions", async () => {
    const typeId = await saveType();
    const { permitId } = await apply(typeId);
    const p = await get(`departments/${A}/permitRecords/${permitId}`);
    assert.equal(p.status, "submitted");
    assert.equal(p.address, "100 River Rd, Horn Lake, MS 38637");
    assert.equal(p.fee.amount, 150);
    assert.equal(p.feeStatus, "unpaid");
    assert.equal(p.balanceDue, 150);
    assert.deepEqual(p.conditions, ["Fire watch on site"]);
  });

  it("needs a description and an occupancy or address; refuses inactive types and members without permission", async () => {
    const typeId = await saveType();
    await expectCode(apply(typeId, { description: "" }), "invalid-argument", /Describe/);
    await expectCode(apply(typeId, { occupancyId: "", siteAddress: "" }), "invalid-argument", /occupancy/);
    await expectCode(apply(typeId, { occupancyId: "missing" }), "not-found");
    await expectCode(apply(typeId, {}, "ro-a"), "permission-denied");
    await expectCode(apply(typeId, {}, "ff-a"), "permission-denied");
    await apply(typeId, {}, "insp-a"); // editInspections may process permits
    await P("saveType", "chief-a", { type: { id: typeId, name: "Fireworks display", category: "operational", active: false } });
    await expectCode(apply(typeId), "failed-precondition", /inactive/);
  });

  it("refuses everything when the plan leaves out Inspections", async () => {
    const typeId = await saveType();
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(apply(typeId), "permission-denied", /plan/);
  });
});

describe("review, fees and issue", () => {
  it("runs submitted -> in review -> approved -> issued with payments and a permit number", async () => {
    const typeId = await saveType();
    const { permitId } = await apply(typeId);
    await P("startReview", "clerk-a", { permitId });
    await P("decide", "clerk-a", { permitId, decision: "approve", conditions: ["Fire watch on site", "Shells no larger than 3 in"] });
    await expectCode(P("issue", "clerk-a", { permitId }), "failed-precondition", /fee isn't paid/);
    await pay(permitId, 100);
    await expectCode(pay(permitId, 60), "invalid-argument", /balance due is 50.00/);
    await expectCode(pay(permitId, 10, { method: "check" }), "invalid-argument", /check number/);
    const r = await pay(permitId, 50, { method: "check", reference: "1042" });
    assert.equal(r.feeStatus, "paid");
    const issued = await P("issue", "clerk-a", { permitId });
    assert.equal(issued.permitNumber, `FP-${YEAR}-0001`);
    const p = await get(`departments/${A}/permitRecords/${permitId}`);
    assert.equal(p.status, "issued");
    assert.equal(p.effectiveDate, TODAY);
    assert.equal(p.expiresOn, logic.addDays(TODAY, 29));
    assert.deepEqual(p.conditions, ["Fire watch on site", "Shells no larger than 3 in"]);
    assert.ok(p.history.some((h) => h.action.startsWith("issued")));
    // Can't issue twice, and the permit counter moved once.
    await expectCode(P("issue", "clerk-a", { permitId }), "failed-precondition");
    assert.equal((await get(`departments/${A}/permitCounters/permit-${YEAR}`)).value, 1);
    const actions = (await list("permitAuditEvents")).map((e) => e.action);
    for (const a of ["permit.application.created", "permit.review.started", "permit.approved", "permit.payment.recorded", "permit.issued"]) assert.ok(actions.includes(a), a);
  });

  it("voids payments, waives and changes fees with reasons", async () => {
    const typeId = await saveType();
    const { permitId } = await apply(typeId);
    const { paymentId } = await pay(permitId, 150);
    await expectCode(P("setFee", "chief-a", { permitId, amount: 100, reason: "Nonprofit rate" }), "failed-precondition", /already been paid/);
    await expectCode(P("voidPayment", "chief-a", { permitId, paymentId }), "invalid-argument");
    await P("voidPayment", "chief-a", { permitId, paymentId, reason: "Card declined" });
    await P("setFee", "chief-a", { permitId, amount: 100, reason: "Nonprofit rate" });
    let p = await get(`departments/${A}/permitRecords/${permitId}`);
    assert.equal(p.balanceDue, 100);
    assert.equal(p.amountPaid, 0);
    await P("waiveFee", "chief-a", { permitId, reason: "City event" });
    p = await get(`departments/${A}/permitRecords/${permitId}`);
    assert.equal(p.feeStatus, "waived");
    assert.equal(p.balanceDue, 0);
    await expectCode(pay(permitId, 10), "failed-precondition", /waived/);
  });

  it("denial needs a reason; denied, withdrawn and revoked permits are closed", async () => {
    const typeId = await saveType({ feeMode: "none" });
    const { permitId } = await apply(typeId);
    await expectCode(P("decide", "chief-a", { permitId, decision: "deny" }), "invalid-argument", /reason/);
    await P("decide", "chief-a", { permitId, decision: "deny", note: "Site too small for the shells requested" });
    await expectCode(P("issue", "chief-a", { permitId }), "failed-precondition");
    const { permitId: second } = await apply(typeId);
    await P("withdraw", "chief-a", { permitId: second, reason: "Event cancelled" });
    assert.equal((await get(`departments/${A}/permitRecords/${second}`)).status, "withdrawn");
    const { permitId: third } = await apply(typeId);
    await P("decide", "chief-a", { permitId: third, decision: "approve" });
    await P("issue", "chief-a", { permitId: third });
    await expectCode(P("revoke", "chief-a", { permitId: third }), "invalid-argument");
    await P("revoke", "chief-a", { permitId: third, reason: "Unsafe storage of display fireworks" });
    assert.equal((await get(`departments/${A}/permitRecords/${third}`)).status, "revoked");
  });

  it("amending conditions on an issued permit needs a note", async () => {
    const typeId = await saveType({ feeMode: "none" });
    const { permitId } = await apply(typeId);
    await P("decide", "chief-a", { permitId, decision: "approve" });
    await P("issue", "chief-a", { permitId });
    await expectCode(P("updateConditions", "chief-a", { permitId, conditions: ["New"] }), "invalid-argument");
    await P("updateConditions", "chief-a", { permitId, conditions: ["New"], note: "Wind limit added" });
    assert.deepEqual((await get(`departments/${A}/permitRecords/${permitId}`)).conditions, ["New"]);
  });
});

describe("required inspections", () => {
  it("creates inspections in the Inspections module and holds issue until they pass", async () => {
    const typeId = await saveType({ feeMode: "none", requiredInspectionTypeIds: ["TYPE-FW"], inspectionBeforeIssue: true });
    // An inspection numbered earlier this year: new numbers carry on after it.
    await db.doc(`departments/${A}/inspections/INS-OLD`).set({ id: "INS-OLD", inspectionNumber: `INS-${YEAR}-0005`, status: "completed" });
    const { permitId } = await apply(typeId);
    await P("decide", "chief-a", { permitId, decision: "approve" });
    await expectCode(P("issue", "chief-a", { permitId }), "failed-precondition", /Fireworks site inspection/);
    const requestId = rid();
    const { inspections } = await P("requestInspections", "insp-a", { permitId, requestId, scheduledOn: TODAY });
    assert.equal(inspections.length, 1);
    assert.equal(inspections[0].inspectionNumber, `INS-${YEAR}-0006`);
    const repeat = await P("requestInspections", "insp-a", { permitId, requestId });
    assert.equal(repeat.repeated, true);
    const inspection = await get(`departments/${A}/inspections/${inspections[0].inspectionId}`);
    assert.equal(inspection.source, "permit");
    assert.equal(inspection.permitId, permitId);
    assert.equal(inspection.status, "scheduled");
    assert.equal(inspection.occupancyId, "OCC-1");
    assert.equal(inspection.templateVersionId, "TPLV-FW-1");
    assert.deepEqual(inspection.answers, { separation: "" });
    assert.equal((await get(`departments/${A}/counters/inspection-${YEAR}`)).value, 6);
    assert.equal((await list("inspectionAuditEvents")).length, 1);
    // Everything required has been requested.
    await expectCode(P("requestInspections", "insp-a", { permitId, requestId: rid() }), "failed-precondition", /requested/);
    await expectCode(P("issue", "chief-a", { permitId }), "failed-precondition", /haven't passed/);
    await db.doc(`departments/${A}/inspections/${inspections[0].inspectionId}`).update({ status: "completed", result: "Failed" });
    await expectCode(P("issue", "chief-a", { permitId }), "failed-precondition");
    await db.doc(`departments/${A}/inspections/${inspections[0].inspectionId}`).update({ result: "Passed with conditions" });
    await P("issue", "chief-a", { permitId });
    const p = await get(`departments/${A}/permitRecords/${permitId}`);
    assert.equal(p.inspections[0].status, "completed");
  });

  it("needs an occupancy for an inspection", async () => {
    const typeId = await saveType({ feeMode: "none", requiredInspectionTypeIds: ["TYPE-FW"] });
    const { permitId } = await apply(typeId, { occupancyId: "", siteAddress: "Field behind the high school" });
    await P("decide", "chief-a", { permitId, decision: "approve" });
    await expectCode(P("requestInspections", "chief-a", { permitId, requestId: rid() }), "failed-precondition", /occupancy/);
  });
});

describe("renewal and the daily job", () => {
  it("renews an issued permit once at a time and links the two when the renewal is issued", async () => {
    const typeId = await saveType({ feeMode: "none" });
    const { permitId } = await apply(typeId);
    await P("decide", "chief-a", { permitId, decision: "approve" });
    await P("issue", "chief-a", { permitId });
    const renewal = await P("renew", "chief-a", { permitId, requestId: rid() });
    await expectCode(P("renew", "chief-a", { permitId, requestId: rid() }), "already-exists");
    const r = await get(`departments/${A}/permitRecords/${renewal.permitId}`);
    assert.equal(r.renewalOf, permitId);
    assert.equal(r.status, "submitted");
    await P("decide", "chief-a", { permitId: renewal.permitId, decision: "approve" });
    const issued = await P("issue", "chief-a", { permitId: renewal.permitId });
    const prior = await get(`departments/${A}/permitRecords/${permitId}`);
    assert.equal(prior.renewedById, renewal.permitId);
    assert.equal(prior.renewedByNumber, issued.permitNumber);
  });

  it("reminds permit staff before expiration, once per reminder, and expires permits after", async () => {
    const typeId = await saveType({ feeMode: "none" });
    const soon = await apply(typeId);
    const old = await apply(typeId);
    for (const { permitId } of [soon, old]) {
      await P("decide", "chief-a", { permitId, decision: "approve" });
      await P("issue", "chief-a", { permitId });
    }
    await db.doc(`departments/${A}/permitRecords/${soon.permitId}`).update({ expiresOn: logic.addDays(TODAY, 5) });
    await db.doc(`departments/${A}/permitRecords/${old.permitId}`).update({ expiresOn: logic.addDays(TODAY, -1) });
    const result = await permits.runDailyJob(db);
    assert.equal(result.expired, 1);
    assert.equal(result.reminded, 1);
    assert.equal((await get(`departments/${A}/permitRecords/${old.permitId}`)).status, "expired");
    const s = await get(`departments/${A}/permitRecords/${soon.permitId}`);
    assert.deepEqual(s.remindersSent.sort((a, b) => a - b), [7, 30]);
    const notes = await list("notifications");
    assert.equal(notes.length, 2);
    assert.ok(notes.every((n) => n.userId === "clerk-a" && n.openPage === "Permits"));
    const again = await permits.runDailyJob(db);
    assert.equal(again.reminded + again.expired, 0);
    assert.equal((await list("notifications")).length, 2);
  });
});

describe("documents", () => {
  async function upload(path, uid = "chief-a", contentType = "application/pdf") {
    await bucket.file(path).save(Buffer.from("%PDF-1.4 test"), { contentType, metadata: { metadata: { uploadedBy: uid } } });
  }

  it("attaches an uploaded file after checking it, and removes it from Storage", async () => {
    const typeId = await saveType();
    const { permitId } = await apply(typeId);
    const fileId = "file000000001";
    await expectCode(permits.attachDocument(db, bucket, req("chief-a", { permitId, file: { id: fileId, ext: "pdf", name: "site plan.pdf" } })), "not-found");
    await upload(`parity/${A}/permits/permits/${permitId}/${fileId}.pdf`);
    await permits.attachDocument(db, bucket, req("chief-a", { permitId, file: { id: fileId, ext: "pdf", name: "site plan.pdf" } }));
    let p = await get(`departments/${A}/permitRecords/${permitId}`);
    assert.equal(p.documents[0].name, "site plan.pdf");
    assert.equal(p.documents[0].contentType, "application/pdf");
    // Someone else's upload, or the wrong type, is refused.
    await upload(`parity/${A}/permits/permits/${permitId}/file000000002.pdf`, "clerk-a");
    await expectCode(permits.attachDocument(db, bucket, req("chief-a", { permitId, file: { id: "file000000002", ext: "pdf" } })), "permission-denied");
    await upload(`parity/${A}/permits/permits/${permitId}/file000000003.png`, "chief-a", "text/plain");
    await expectCode(permits.attachDocument(db, bucket, req("chief-a", { permitId, file: { id: "file000000003", ext: "png" } })), "invalid-argument");
    await permits.removeDocument(db, bucket, req("chief-a", { permitId, fileId }));
    p = await get(`departments/${A}/permitRecords/${permitId}`);
    assert.equal(p.documents.length, 0);
    const [exists] = await bucket.file(`parity/${A}/permits/permits/${permitId}/${fileId}.pdf`).exists();
    assert.equal(exists, false);
  });
});

describe("plan review", () => {
  const SUBMITTAL = { projectName: "Riverside Retail shell", projectType: "sprinkler", occupancyId: "OCC-1", applicant: { name: "Ann Architect", company: "AA Design" }, contractor: { company: "Wet Pipe Co" }, valuation: 125000 };
  const create = (uid = "chief-a", extra = {}) => R("createSubmittal", uid, { requestId: rid(), submittal: { ...SUBMITTAL, ...extra } });
  async function addPlans(submittalId, n = 1) {
    const id = `plans00000${n}x`;
    await bucket.file(`parity/${A}/permits/planReviews/${submittalId}/${id}.pdf`).save(Buffer.from("%PDF-1.4 plans"), { contentType: "application/pdf", metadata: { metadata: { uploadedBy: "chief-a" } } });
    return plans.attachPlanSet(db, bucket, req("chief-a", { submittalId, file: { id, ext: "pdf", name: `FP sheets cycle ${n}.pdf` } }));
  }
  const comment = (submittalId, extra = {}) => R("addComment", "chief-a", {
    submittalId, requestId: rid(),
    comment: { sheet: "FP-1", comment: "Show the hydraulic remote area.", severity: "required", codeRef: { codeNodeId: "ifc-2024-903.3.1.1" }, ...extra },
  });

  it("numbers submittals and needs reviewer permissions", async () => {
    const a = await create();
    const b = await create("insp-a");
    assert.deepEqual([a.submittalNumber, b.submittalNumber].sort(), [`PR-${YEAR}-0001`, `PR-${YEAR}-0002`]);
    await expectCode(create("ro-a"), "permission-denied");
    await expectCode(create("clerk-a"), "permission-denied");
    await expectCode(R("createSubmittal", "chief-b", { requestId: rid(), submittal: SUBMITTAL }), "permission-denied");
    const s = await get(`departments/${A}/planReviewSubmittals/${a.submittalId}`);
    assert.equal(s.status, "received");
    assert.equal(s.cycles[0].dueOn, logic.addDays(s.receivedOn, 14));
    assert.ok(await get(`departments/${A}/planReviewCycles/${a.submittalId}_C1`));
  });

  it("runs review cycles with code-linked comments, letters and turnaround, then the acceptance inspection", async () => {
    const { submittalId } = await create();
    await R("assignReviewer", "chief-a", { submittalId, reviewer: { self: true } });
    await expectCode(R("decideCycle", "chief-a", { submittalId, outcome: "approved" }), "failed-precondition", /plan set/);
    await addPlans(submittalId, 1);
    const { commentId } = await comment(submittalId);
    await comment(submittalId, { sheet: "FP-2", comment: "Label the FDC.", severity: "advisory", codeRef: { sectionNumber: "912.4", sectionTitle: "Signs" } });
    let s = await get(`departments/${A}/planReviewSubmittals/${submittalId}`);
    assert.equal(s.status, "in_review");
    assert.equal(s.openCommentCount, 2);
    const c = await get(`departments/${A}/planReviewComments/${commentId}`);
    assert.deepEqual(c.codeRef, { codeNodeId: "ifc-2024-903.3.1.1", publicationId: "ifc-2024", publicationLabel: "IFC 2024", sectionNumber: "903.3.1.1", sectionTitle: "NFPA 13 sprinkler systems" });
    await expectCode(comment(submittalId, { codeRef: { codeNodeId: "nope" } }), "not-found");

    await expectCode(R("decideCycle", "chief-a", { submittalId, outcome: "approved" }), "failed-precondition", /required comment/);
    await R("decideCycle", "chief-a", { submittalId, outcome: "revise_resubmit", summary: "Correct and resubmit." });
    s = await get(`departments/${A}/planReviewSubmittals/${submittalId}`);
    assert.equal(s.status, "awaiting_resubmittal");
    const c1 = await get(`departments/${A}/planReviewCycles/${submittalId}_C1`);
    assert.equal(c1.letter.comments.length, 2);
    assert.equal(c1.letter.comments[0].codeRef.sectionNumber, "903.3.1.1");
    assert.equal(c1.turnaroundDays, 0);
    await expectCode(comment(submittalId), "failed-precondition");

    await R("resubmit", "chief-a", { submittalId, note: "Revised hydraulic calcs" });
    s = await get(`departments/${A}/planReviewSubmittals/${submittalId}`);
    assert.equal(s.currentCycle, 2);
    assert.equal(s.status, "received");
    await addPlans(submittalId, 2);
    // A cycle 1 comment can be answered and resolved in cycle 2, not reworded.
    await expectCode(R("updateComment", "chief-a", { commentId, comment: { comment: "Reworded" } }), "failed-precondition", /earlier cycle/);
    await R("updateComment", "chief-a", { commentId, comment: { response: "Remote area on FP-1 now", status: "resolved", resolution: "Shown" } });
    s = await get(`departments/${A}/planReviewSubmittals/${submittalId}`);
    assert.equal(s.openCommentCount, 1); // the advisory one
    await expectCode(R("decideCycle", "chief-a", { submittalId, outcome: "approved_conditions" }), "invalid-argument", /conditions/);
    await R("decideCycle", "chief-a", { submittalId, outcome: "approved_conditions", conditions: ["Hydrostatic test witnessed by the fire marshal"] });
    s = await get(`departments/${A}/planReviewSubmittals/${submittalId}`);
    assert.equal(s.status, "approved_conditions");
    assert.equal(s.finalOutcome, "approved_conditions");
    assert.equal(s.cycles.length, 2);
    const c2 = await get(`departments/${A}/planReviewCycles/${submittalId}_C2`);
    assert.deepEqual(c2.letter.comments.map((x) => x.status).sort(), ["open", "resolved"]);
    assert.deepEqual(c2.letter.conditions, ["Hydrostatic test witnessed by the fire marshal"]);
    await expectCode(R("resubmit", "chief-a", { submittalId }), "failed-precondition");

    await expectCode(R("requestAcceptanceInspection", "chief-a", { submittalId, requestId: rid() }), "invalid-argument", /inspection type/);
    const { inspection } = await R("requestAcceptanceInspection", "insp-a", { submittalId, requestId: rid(), inspectionTypeId: "TYPE-ACC" });
    const ins = await get(`departments/${A}/inspections/${inspection.inspectionId}`);
    assert.equal(ins.source, "planReview");
    assert.equal(ins.planReviewId, submittalId);
    assert.equal(ins.feeTotal, 75);
    assert.deepEqual(ins.answers, { flow: "" });
    assert.match(ins.internalNotes, /Hydrostatic test/);
    const events = (await list("planReviewAuditEvents")).map((e) => e.action);
    for (const a of ["planReview.submittal.created", "planReview.comment.added", "planReview.cycle.revise_resubmit", "planReview.resubmitted", "planReview.cycle.approved_conditions", "planReview.inspection.requested"]) assert.ok(events.includes(a), a);
  });

  it("denial needs a reason; withdrawn submittals are closed; plan files are removed", async () => {
    const { submittalId } = await create();
    await addPlans(submittalId, 1);
    await plans.removePlanSet(db, bucket, req("chief-a", { submittalId, fileId: "plans000001x" }));
    const [exists] = await bucket.file(`parity/${A}/permits/planReviews/${submittalId}/plans000001x.pdf`).exists();
    assert.equal(exists, false);
    await expectCode(R("decideCycle", "chief-a", { submittalId, outcome: "denied" }), "invalid-argument", /reason/);
    await R("decideCycle", "chief-a", { submittalId, outcome: "denied", summary: "Wrong occupancy classification" });
    assert.equal((await get(`departments/${A}/planReviewSubmittals/${submittalId}`)).status, "denied");
    const second = await create();
    await R("withdraw", "chief-a", { submittalId: second.submittalId, reason: "Project cancelled" });
    await expectCode(R("withdraw", "chief-a", { submittalId: second.submittalId, reason: "again" }), "failed-precondition");
  });
});

describe("callable routing", () => {
  it("routes actions and refuses unknown ones", async () => {
    const calls = register({
      admin: { firestore: () => db, storage: () => ({ bucket: () => bucket }) },
      onCall: (options, handler) => handler,
      onSchedule: (options, handler) => handler,
      HttpsError: class extends Error { constructor(code, message) { super(message); this.code = code; } },
    });
    await assert.rejects(() => Promise.resolve().then(() => calls.permitsApi(req("chief-a", { action: "toString" }))), /Unknown action/);
    await assert.rejects(() => Promise.resolve().then(() => calls.planReviewApi(req("chief-a", { action: "nope" }))), /Unknown action/);
    const { typeId } = await calls.permitsApi(req("chief-a", { action: "saveType", type: { name: "Tents", category: "operational" } }));
    assert.ok(typeId);
  });
});
