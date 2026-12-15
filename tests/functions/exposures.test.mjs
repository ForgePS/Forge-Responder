// Health & exposure records (docs/parity/exposures.md) against the Firestore and Storage
// emulators: members report and read only their own exposures, officers record, review,
// follow up, close and void; incident links to NERIS reports; health records with due
// dates; documents in the member's folder; the history export's audit trail; permission
// and plan checks.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/exposures.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const svc = require("./lib/parity/exposures/service.js");

const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const A = "dept-a";
const B = "dept-b";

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

const member = (departmentId, uid, roleIds, extra = {}) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test`, ...extra });

const SMOKE = { type: "smoke", occurredDate: "2026-11-20", occurredTime: "02:15", durationMinutes: 40, routes: ["inhalation", "skin"], ppeWorn: ["scba", "hood"], scbaUse: "partial", scbaNote: "Off in overhaul", decon: { grossOnScene: true } };

const report = (uid, exposure = {}, extra = {}) =>
  svc.saveExposure(db, req(uid, { requestId: rid(), exposure: { ...SMOKE, ...exposure }, ...extra }));
const getExposure = async (id) => (await db.doc(`departments/${A}/exposureRecords/${id}`).get()).data();
const audit = async () => (await db.collection(`departments/${A}/exposureAuditEvents`).get()).docs.map((d) => d.data());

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
  await db.doc(`departments/${A}/roles/healthOfficer`).set({ id: "healthOfficer", name: "Health & safety officer", permissions: { manageExposureRecords: true, reportExposure: true } });
  await db.doc(`departments/${A}/roles/nothing`).set({ id: "nothing", name: "No exposure access", permissions: { reportExposure: false, viewSchedule: true } });
  await db.doc(`departments/${A}/lists/hlfd-rms-personnel`).set({
    items: [
      { id: "P-1", firstName: "Ann", lastName: "Lee" },
      { id: "P-2", firstName: "Bo", lastName: "Diaz" },
      { id: "P-3", name: "Cy Unlinked" },
      { id: "P-HO", name: "Hal Officer" },
      { id: "P-RO", name: "Rae Readonly" },
    ],
  });
  await db.doc(`departments/${A}/lists/hlfd-rms-neris-fire-reports`).set({
    items: [
      { id: "NERIS-1", reportNumber: "NERIS-2026-014", incidentDate: "2026-11-20", incidentAddress: "12 Oak St", incidentTypeSummary: "Structure fire" },
    ],
  });
  await Promise.all([
    member(A, "ff-a", ["firefighter"], { personnelId: "P-1" }),
    member(A, "ff-b", ["firefighter"], { personnelId: "P-2" }),
    member(A, "bc-a", ["battalionChief"]),
    member(A, "ho-a", ["healthOfficer"], { personnelId: "P-HO" }),
    member(A, "none-a", ["nothing"]),
    member(A, "ro-a", ["readOnly"], { personnelId: "P-RO" }),
    member(A, "gone-a", ["readOnly"], { status: "inactive" }),
    member(B, "chief-b", ["fireChief"]),
  ]);
});

describe("reporting an exposure", () => {
  it("a member reports their own, linked to their personnel record, with an audit event; a retry replays", async () => {
    const requestId = rid();
    const call = () => svc.saveExposure(db, req("ff-a", { requestId, exposure: SMOKE }));
    const { exposureId } = await call();
    const again = await call();
    assert.equal(again.exposureId, exposureId);
    assert.equal(again.replayed, true);
    const e = await getExposure(exposureId);
    assert.equal(e.memberUid, "ff-a");
    assert.equal(e.personnelId, "P-1");
    assert.equal(e.memberName, "Ann Lee");
    assert.equal(e.status, "reported");
    assert.equal(e.reportedBySelf, true);
    assert.equal(e.scbaUse, "partial");
    const events = await audit();
    assert.equal(events.length, 1);
    assert.equal(events[0].action, "exposure.created");
    assert.doesNotMatch(events[0].summary, /overhaul|hood/, "audit summaries carry no details");
  });

  it("a member can't report for someone else", async () => {
    await expectCode(report("ff-a", { personnelId: "P-2" }), "permission-denied", /own exposures/);
  });

  it("refuses members without the permission, other departments, signed-out callers and a plan without Personnel", async () => {
    await expectCode(report("none-a"), "permission-denied");
    await expectCode(report("chief-b"), "permission-denied");
    await expectCode(svc.saveExposure(db, { data: { departmentId: A, requestId: rid(), exposure: SMOKE } }), "unauthenticated");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(report("ff-a"), "permission-denied", /plan/);
  });

  it("validates input (CAS check digit, hazmat needs a chemical)", async () => {
    await expectCode(report("ff-a", { type: "hazmat", substances: [{ name: "Formaldehyde", casNumber: "50-00-1" }] }), "invalid-argument", /CAS/);
    await expectCode(report("ff-a", { type: "hazmat" }), "invalid-argument", /chemical/);
    const { exposureId } = await report("ff-a", { type: "hazmat", substances: [{ name: "Formaldehyde", casNumber: "50000" }] });
    assert.deepEqual((await getExposure(exposureId)).substances, [{ name: "Formaldehyde", casNumber: "50-00-0", unNumber: "" }]);
  });

  it("links the NERIS report by id or incident number, and keeps an unknown number as typed", async () => {
    const byId = await report("ff-a", { nerisReportId: "NERIS-1" });
    assert.deepEqual((await getExposure(byId.exposureId)).incident, {
      nerisReportId: "NERIS-1", incidentNumber: "NERIS-2026-014", incidentDate: "2026-11-20", incidentAddress: "12 Oak St", incidentType: "Structure fire",
    });
    const byNumber = await report("ff-a", { incidentNumber: "NERIS-2026-014" });
    assert.equal((await getExposure(byNumber.exposureId)).incident.nerisReportId, "NERIS-1");
    const typed = await report("ff-a", { incidentNumber: "CAD-99" });
    assert.deepEqual((await getExposure(typed.exposureId)).incident, { nerisReportId: "", incidentNumber: "CAD-99", incidentDate: "", incidentAddress: "", incidentType: "" });
    await expectCode(report("ff-a", { nerisReportId: "NERIS-404" }), "not-found");
  });

  it("finds NERIS reports kept in per-item storage too", async () => {
    const list = db.doc(`departments/${A}/lists/hlfd-rms-neris-fire-reports`);
    await list.set({ storage: "items" });
    await list.collection("items").doc("NERIS-2").set({ id: "NERIS-2", reportNumber: "NERIS-2026-020", incidentDate: "2026-11-25", incidentAddress: "4 Pine", _order: 1024 });
    const byId = await report("ff-a", { nerisReportId: "NERIS-2" });
    assert.equal((await getExposure(byId.exposureId)).incident.incidentAddress, "4 Pine");
    const byNumber = await report("ff-a", { incidentNumber: "NERIS-2026-020" });
    assert.equal((await getExposure(byNumber.exposureId)).incident.nerisReportId, "NERIS-2");
  });

  it("a member edits their own until it's reviewed, never someone else's", async () => {
    const { exposureId } = await report("ff-a");
    const e = await getExposure(exposureId);
    await svc.saveExposure(db, req("ff-a", { exposure: { ...SMOKE, id: exposureId, symptoms: "Cough", expectedUpdatedAt: e.updatedAt } }));
    assert.equal((await getExposure(exposureId)).symptoms, "Cough");
    await expectCode(svc.saveExposure(db, req("ff-a", { exposure: { ...SMOKE, id: exposureId, expectedUpdatedAt: e.updatedAt } })), "aborted");
    await expectCode(svc.saveExposure(db, req("ff-b", { exposure: { ...SMOKE, id: exposureId } })), "permission-denied");
    await svc.setExposureStatus(db, req("ho-a", { exposureId, action: "review", note: "Seen" }));
    await expectCode(svc.saveExposure(db, req("ff-a", { exposure: { ...SMOKE, id: exposureId, symptoms: "x" } })), "failed-precondition", /reviewed/);
    const events = (await audit()).map((a) => a.action).sort();
    assert.deepEqual(events, ["exposure.created", "exposure.reviewed", "exposure.updated"]);
  });
});

describe("officer workflow", () => {
  it("an officer records for a member, linking their sign-in from Personnel", async () => {
    const { exposureId } = await report("ho-a", { personnelId: "P-2" });
    const e = await getExposure(exposureId);
    assert.equal(e.memberUid, "ff-b");
    assert.equal(e.memberName, "Bo Diaz");
    assert.equal(e.reportedBySelf, false);
    const unlinked = await report("ho-a", { personnelId: "P-3" });
    assert.equal((await getExposure(unlinked.exposureId)).memberUid, "");
    await expectCode(report("ho-a", { personnelId: "P-404" }), "not-found");
    // Viewing isn't managing.
    await expectCode(report("bc-a", { personnelId: "P-2" }), "permission-denied");
  });

  it("review, follow-ups, close, reopen and void", async () => {
    const { exposureId } = await report("ff-a");
    await expectCode(svc.setExposureStatus(db, req("ff-a", { exposureId, action: "review" })), "permission-denied");
    await expectCode(svc.setExposureStatus(db, req("ho-a", { exposureId, action: "close" })), "failed-precondition", /Review/);
    await svc.setExposureStatus(db, req("ho-a", { exposureId, action: "review", note: "PPE bagged" }));
    const { followUpId } = await svc.saveFollowUp(db, req("ho-a", { exposureId, followUp: { action: "Blood draw at 6 weeks", dueDate: "2027-01-05" } }));
    await expectCode(svc.setExposureStatus(db, req("ho-a", { exposureId, action: "close" })), "failed-precondition", /follow-up/);
    await svc.saveFollowUp(db, req("ho-a", { exposureId, followUp: { id: followUpId, action: "Blood draw at 6 weeks", dueDate: "2027-01-05", status: "done" } }));
    let e = await getExposure(exposureId);
    assert.equal(e.followUps[0].status, "done");
    assert.equal(e.followUps[0].completedByName, "ho-a");
    assert.equal(e.review.reviewerName, "ho-a");
    await svc.setExposureStatus(db, req("ho-a", { exposureId, action: "close" }));
    await expectCode(svc.saveFollowUp(db, req("ho-a", { exposureId, followUp: { action: "More" } })), "failed-precondition");
    await expectCode(svc.setExposureStatus(db, req("ho-a", { exposureId, action: "reopen" })), "invalid-argument", /why/i);
    await svc.setExposureStatus(db, req("ho-a", { exposureId, action: "reopen", note: "New lab result" }));
    await expectCode(svc.setExposureStatus(db, req("ho-a", { exposureId, action: "void" })), "invalid-argument");
    await svc.setExposureStatus(db, req("ho-a", { exposureId, action: "void", note: "Duplicate" }));
    e = await getExposure(exposureId);
    assert.equal(e.status, "voided");
    assert.deepEqual(e.statusHistory.map((h) => h.status), ["reported", "reviewed", "closed", "reported", "voided"]);
    await expectCode(svc.setExposureStatus(db, req("ho-a", { exposureId, action: "reopen", note: "x" })), "failed-precondition", /voided/);
  });

  it("an officer can't review their own exposure", async () => {
    const { exposureId } = await report("ho-a");
    await expectCode(svc.setExposureStatus(db, req("ho-a", { exposureId, action: "review" })), "permission-denied", /Another officer/);
  });
});

describe("a member's history", () => {
  it("members get only their own records, including ones an officer entered", async () => {
    const own = await report("ff-a");
    const enteredForMe = await report("ho-a", { personnelId: "P-1", type: "noise" });
    const other = await report("ff-b");
    await svc.saveHealthRecord(db, req("ho-a", { requestId: rid(), record: { personnelId: "P-1", type: "physical", date: "2026-03-01", result: "cleared" } }));
    await svc.saveHealthRecord(db, req("ho-a", { requestId: rid(), record: { personnelId: "P-2", type: "physical", date: "2026-03-01" } }));
    const mine = await svc.memberHistory(db, req("ff-a", {}));
    assert.deepEqual(mine.exposures.map((e) => e.id).sort(), [own.exposureId, enteredForMe.exposureId].sort());
    assert.ok(!mine.exposures.some((e) => e.id === other.exposureId));
    assert.equal(mine.healthRecords.length, 1);
    assert.equal(mine.healthRecords[0].nextDueDate, "2027-03-01");
    assert.equal(mine.member.name, "Ann Lee");
    assert.equal(mine.settings.dueSoonDays, 30);
  });

  it("a member can't ask for another member's history; viewers can", async () => {
    await report("ff-b");
    await expectCode(svc.memberHistory(db, req("ff-a", { personnelId: "P-2" })), "permission-denied", /own/);
    await expectCode(svc.memberHistory(db, req("ff-a", { memberUid: "ff-b" })), "permission-denied");
    await expectCode(svc.memberHistory(db, req("chief-b", { personnelId: "P-2" })), "permission-denied");
    const theirs = await svc.memberHistory(db, req("bc-a", { personnelId: "P-2" }));
    assert.equal(theirs.exposures.length, 1);
    assert.equal(theirs.member.memberUid, "ff-b");
  });

  it("any active member reads their own history, even without reportExposure (read-only role); writes stay gated", async () => {
    const enteredForMe = await report("ho-a", { personnelId: "P-RO", type: "noise" });
    await report("ff-a");
    const hr = await svc.saveHealthRecord(db, req("ho-a", { requestId: rid(), record: { personnelId: "P-RO", type: "physical", date: "2026-03-01", result: "cleared" } }));
    const mine = await svc.memberHistory(db, req("ro-a", {}));
    assert.deepEqual(mine.exposures.map((e) => e.id), [enteredForMe.exposureId]);
    assert.deepEqual(mine.healthRecords.map((r) => r.id), [hr.recordId]);
    assert.equal(mine.member.name, "Rae Readonly");
    // Export of their own history works too (and is audited).
    await svc.memberHistory(db, req("ro-a", { exportFormat: "csv" }));
    assert.ok((await audit()).some((a) => a.action === "exposure.history.exported" && /their own/.test(a.summary)));
    // A member with no exposure permission at all gets their own (empty) history.
    const none = await svc.memberHistory(db, req("none-a", {}));
    assert.deepEqual([none.exposures.length, none.healthRecords.length], [0, 0]);
    // Only their own: not anyone else's, and no voided/withdrawn records.
    await expectCode(svc.memberHistory(db, req("ro-a", { personnelId: "P-1" })), "permission-denied", /own/);
    await expectCode(svc.memberHistory(db, req("ro-a", { memberUid: "ff-a" })), "permission-denied", /own/);
    const noVoided = await svc.memberHistory(db, req("ro-a", { includeVoided: true }));
    assert.equal(noVoided.exposures.length, 1);
    // Writes still need reportExposure / manageExposureRecords.
    await expectCode(report("ro-a"), "permission-denied");
    await expectCode(svc.saveMyHealthRecord(db, req("ro-a", { requestId: rid(), record: { type: "physical", date: "2026-03-01" } })), "permission-denied");
    await expectCode(svc.withdrawMyHealthRecord(db, req("ro-a", { recordId: hr.recordId })), "permission-denied");
    // Inactive members, other departments, signed-out callers and a plan without Personnel are refused.
    await expectCode(svc.memberHistory(db, req("gone-a", {})), "permission-denied");
    await expectCode(svc.memberHistory(db, { data: { departmentId: B } , auth: auth("ro-a") }), "permission-denied");
    await expectCode(svc.memberHistory(db, { data: { departmentId: A } }), "unauthenticated");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(svc.memberHistory(db, req("ro-a", {})), "permission-denied", /plan/);
  });

  it("records each export in the audit log and leaves voided records out", async () => {
    const { exposureId } = await report("ff-a");
    await report("ff-a", { type: "noise" });
    await svc.setExposureStatus(db, req("ho-a", { exposureId, action: "void", note: "Wrong member" }));
    const csv = await svc.memberHistory(db, req("ff-a", { exportFormat: "csv" }));
    assert.equal(csv.exposures.length, 1);
    await svc.memberHistory(db, req("bc-a", { personnelId: "P-1", exportFormat: "print" }));
    const withVoided = await svc.memberHistory(db, req("ho-a", { personnelId: "P-1", includeVoided: true }));
    assert.equal(withVoided.exposures.length, 2);
    const exports = (await audit()).filter((a) => a.action === "exposure.history.exported").map((a) => a.summary).sort();
    assert.deepEqual(exports, ["Exported Ann Lee's health and exposure history (printable)", "Exported their own health and exposure history (CSV)"]);
    await expectCode(svc.memberHistory(db, req("ff-a", { exportFormat: "xlsx" })), "invalid-argument");
  });
});

describe("health records", () => {
  it("only officers who manage records add them; next due follows the settings", async () => {
    await expectCode(svc.saveHealthRecord(db, req("ff-a", { requestId: rid(), record: { type: "physical", date: "2026-01-01" } })), "permission-denied");
    await expectCode(svc.saveHealthRecord(db, req("bc-a", { requestId: rid(), record: { personnelId: "P-1", type: "physical", date: "2026-01-01" } })), "permission-denied");
    await expectCode(svc.saveSettings(db, req("bc-a", { settings: {} })), "permission-denied");
    await svc.saveSettings(db, req("ho-a", { settings: { dueSoonDays: 60, intervals: { physical: 24 }, requiredTypes: ["physical"] } }));
    const { recordId, nextDueDate } = await svc.saveHealthRecord(db, req("ho-a", { requestId: rid(), record: { personnelId: "P-1", type: "physical", date: "2026-01-10", result: "restricted", restrictions: "No interior ops" } }));
    assert.equal(nextDueDate, "2028-01-10");
    const r = (await db.doc(`departments/${A}/healthRecordEntries/${recordId}`).get()).data();
    assert.equal(r.memberUid, "ff-a");
    assert.equal(r.restrictions, "No interior ops");
    const vax = await svc.saveHealthRecord(db, req("ho-a", { requestId: rid(), record: { personnelId: "P-1", type: "vaccination", subtype: "tdap", date: "2026-01-10" } }));
    assert.equal(vax.nextDueDate, "2036-01-10");
    await svc.saveHealthRecord(db, req("ho-a", { record: { id: recordId, personnelId: "P-1", type: "physical", date: "2026-01-12", result: "cleared" } }));
    assert.equal((await db.doc(`departments/${A}/healthRecordEntries/${recordId}`).get()).data().nextDueDate, "2028-01-12");
    await expectCode(svc.voidHealthRecord(db, req("ho-a", { recordId })), "invalid-argument");
    await svc.voidHealthRecord(db, req("ho-a", { recordId, reason: "Entered for the wrong date" }));
    await expectCode(svc.saveHealthRecord(db, req("ho-a", { record: { id: recordId, personnelId: "P-1", type: "physical", date: "2026-01-12" } })), "failed-precondition");
    const history = await svc.memberHistory(db, req("ff-a", {}));
    assert.deepEqual(history.healthRecords.map((h) => h.type), ["vaccination"]);
  });
});

describe("documents", () => {
  const upload = (path, uid, contentType = "application/pdf") =>
    bucket.file(path).save(Buffer.from("%PDF-1.4 test"), { contentType, metadata: { metadata: { uploadedBy: uid } } });
  const attach = (uid, recordId, path, recordKind = "exposure") => svc.attachDocument(db, bucket, req(uid, { recordKind, recordId, path, name: "er-note.pdf" }));

  it("a member attaches to their own open exposure; the server checks folder, uploader and type", async () => {
    const { exposureId } = await report("ff-a");
    const good = `parity/${A}/exposures/ff-a/${exposureId}/abcdefgh1234.pdf`;
    await upload(good, "ff-a");
    const { documentId } = await attach("ff-a", exposureId, good);
    assert.ok(documentId);
    assert.equal((await getExposure(exposureId)).documents[0].path, good);
    const replay = await attach("ff-a", exposureId, good);
    assert.equal(replay.replayed, true);

    const wrongFolder = `parity/${A}/exposures/ff-b/${exposureId}/abcdefgh5678.pdf`;
    await upload(wrongFolder, "ff-a");
    await expectCode(attach("ff-a", exposureId, wrongFolder), "invalid-argument", /folder/);
    const someoneElses = `parity/${A}/exposures/ff-a/${exposureId}/zzzzzzzz0001.pdf`;
    await upload(someoneElses, "ho-a");
    await expectCode(attach("ff-a", exposureId, someoneElses), "permission-denied", /uploaded yourself/);
    const text = `parity/${A}/exposures/ff-a/${exposureId}/zzzzzzzz0002.pdf`;
    await upload(text, "ff-a", "text/plain");
    await expectCode(attach("ff-a", exposureId, text), "invalid-argument", /PDF or a photo/);
    await expectCode(attach("ff-a", exposureId, `parity/${A}/exposures/ff-a/${exposureId}/missing00001.pdf`), "not-found");
    // Someone else's exposure.
    await expectCode(attach("ff-b", exposureId, good), "permission-denied");
  });

  it("members can't attach once reviewed, or to health records; officers can, and remove with a reason", async () => {
    const { exposureId } = await report("ff-a");
    await svc.setExposureStatus(db, req("ho-a", { exposureId, action: "review" }));
    const late = `parity/${A}/exposures/ff-a/${exposureId}/abcdefgh0003.pdf`;
    await upload(late, "ff-a");
    await expectCode(attach("ff-a", exposureId, late), "failed-precondition", /reviewed/);
    const officer = `parity/${A}/exposures/ff-a/${exposureId}/abcdefgh0004.pdf`;
    await upload(officer, "ho-a");
    const { documentId } = await attach("ho-a", exposureId, officer);

    const { recordId } = await svc.saveHealthRecord(db, req("ho-a", { requestId: rid(), record: { personnelId: "P-1", type: "physical", date: "2026-02-01" } }));
    const hr = `parity/${A}/exposures/ff-a/${recordId}/abcdefgh0005.pdf`;
    await upload(hr, "ff-a");
    await expectCode(attach("ff-a", recordId, hr, "health"), "permission-denied");

    await expectCode(svc.removeDocument(db, bucket, req("ff-a", { recordKind: "exposure", recordId: exposureId, documentId, reason: "x" })), "permission-denied");
    await expectCode(svc.removeDocument(db, bucket, req("ho-a", { recordKind: "exposure", recordId: exposureId, documentId })), "invalid-argument");
    await svc.removeDocument(db, bucket, req("ho-a", { recordKind: "exposure", recordId: exposureId, documentId, reason: "Wrong member" }));
    assert.equal((await getExposure(exposureId)).documents.length, 0);
    const [exists] = await bucket.file(officer).exists();
    assert.equal(exists, false);
  });
});
