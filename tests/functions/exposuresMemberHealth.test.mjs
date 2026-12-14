// Members' own health records (docs/parity/exposures.md) against the Firestore and Storage
// emulators: a member adds a physical, screening, vaccination or clearance from the portal,
// always for their own linked personnel record; it is pending until an officer with
// manageExposureRecords verifies or rejects it; the member edits, withdraws and attaches a
// document only while it is pending; every change writes an audit event; request ids make
// retries safe; the department can turn the feature off; permission and plan checks.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/exposuresMemberHealth.test.mjs"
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
const rid = () => `mhr${Date.now().toString(36)}${(seq += 1)}xx`;

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds, extra = {}) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test`, ...extra });

const PHYSICAL = { type: "physical", date: "2026-11-02", result: "cleared", provider: "Outside Clinic" };
const addMine = (uid, record = {}, extra = {}) =>
  svc.saveMyHealthRecord(db, req(uid, { requestId: rid(), record: { ...PHYSICAL, ...record }, ...extra }));
const getRecord = async (id) => (await db.doc(`departments/${A}/healthRecordEntries/${id}`).get()).data();
const audit = async () => (await db.collection(`departments/${A}/exposureAuditEvents`).get()).docs.map((d) => d.data());
const actions = async () => (await audit()).map((a) => a.action).sort();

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
      { id: "P-HO", name: "Hal Officer" },
      { id: "P-HO2", name: "Ida Officer" },
    ],
  });
  await Promise.all([
    member(A, "ff-a", ["firefighter"], { personnelId: "P-1" }),
    member(A, "ff-b", ["firefighter"], { personnelId: "P-2" }),
    member(A, "ff-unlinked", ["firefighter"]),
    member(A, "bc-a", ["battalionChief"]),
    member(A, "ho-a", ["healthOfficer"], { personnelId: "P-HO" }),
    member(A, "ho-b", ["healthOfficer"], { personnelId: "P-HO2" }),
    member(A, "none-a", ["nothing"]),
    member(B, "chief-b", ["fireChief"]),
  ]);
});

describe("a member adds their own health record", () => {
  it("files it under the caller's own personnel record as pending, source member, with an audit event; a retry replays", async () => {
    const requestId = rid();
    const call = () => svc.saveMyHealthRecord(db, req("ff-a", { requestId, record: PHYSICAL }));
    const first = await call();
    assert.equal(first.status, "pending");
    assert.equal(first.nextDueDate, "2027-11-02");
    const again = await call();
    assert.equal(again.recordId, first.recordId);
    assert.equal(again.replayed, true);
    const r = await getRecord(first.recordId);
    assert.equal(r.memberUid, "ff-a");
    assert.equal(r.personnelId, "P-1");
    assert.equal(r.memberName, "Ann Lee");
    assert.equal(r.status, "pending");
    assert.equal(r.source, "member");
    assert.equal(r.createdBy, "ff-a");
    const events = await audit();
    assert.equal(events.length, 1);
    assert.equal(events[0].action, "healthRecord.member.submitted");
    assert.doesNotMatch(events[0].summary, /Outside Clinic|cleared/i, "audit summaries carry no medical details");
    // Someone else can't take over the request id.
    await expectCode(svc.saveMyHealthRecord(db, req("ff-b", { requestId, record: PHYSICAL })), "already-exists");
  });

  it("ignores a personnelId or memberUid sent by the browser", async () => {
    const { recordId } = await addMine("ff-a", { personnelId: "P-2", memberUid: "ff-b", memberName: "Bo Diaz", status: "active", source: "officer" });
    const r = await getRecord(recordId);
    assert.equal(r.personnelId, "P-1");
    assert.equal(r.memberUid, "ff-a");
    assert.equal(r.memberName, "Ann Lee");
    assert.equal(r.status, "pending");
    assert.equal(r.source, "member");
  });

  it("refuses a sign-in with no personnel record, members without the permission, other departments, signed-out callers and a plan without Personnel", async () => {
    await expectCode(addMine("ff-unlinked"), "failed-precondition", /personnel record/);
    await expectCode(addMine("none-a"), "permission-denied");
    await expectCode(addMine("chief-b"), "permission-denied");
    await expectCode(svc.saveMyHealthRecord(db, { data: { departmentId: A, requestId: rid(), record: PHYSICAL } }), "unauthenticated");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(addMine("ff-a"), "permission-denied", /plan/);
  });

  it("validates the record like the officers' form", async () => {
    await expectCode(addMine("ff-a", { type: "vaccination" }), "invalid-argument", /vaccine/);
    await expectCode(addMine("ff-a", { date: "2099-01-01" }), "invalid-argument", /future/);
    await expectCode(addMine("ff-a", { type: "nope" }), "invalid-argument");
    const { recordId } = await addMine("ff-a", { type: "vaccination", subtype: "tdap", date: "2026-01-10", doseNumber: 1 });
    assert.equal((await getRecord(recordId)).nextDueDate, "2036-01-10");
  });

  it("is refused when the department turns it off (withdrawing still works)", async () => {
    const { recordId } = await addMine("ff-a");
    await svc.saveSettings(db, req("ho-a", { settings: { memberHealthRecords: false } }));
    await expectCode(addMine("ff-a"), "failed-precondition", /doesn't take/);
    await expectCode(svc.saveMyHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId, notes: "x" } })), "failed-precondition", /doesn't take/);
    await svc.withdrawMyHealthRecord(db, req("ff-a", { recordId }));
    assert.equal((await getRecord(recordId)).status, "withdrawn");
    const history = await svc.memberHistory(db, req("ff-a", {}));
    assert.equal(history.settings.memberHealthRecords, false);
  });
});

describe("editing and withdrawing", () => {
  it("the member edits while pending (with a stale check), never someone else's", async () => {
    const { recordId } = await addMine("ff-a");
    const r = await getRecord(recordId);
    await svc.saveMyHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId, result: "restricted", restrictions: "No ladders", expectedUpdatedAt: r.updatedAt } }));
    assert.equal((await getRecord(recordId)).restrictions, "No ladders");
    await expectCode(svc.saveMyHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId, expectedUpdatedAt: r.updatedAt } })), "aborted");
    await expectCode(svc.saveMyHealthRecord(db, req("ff-b", { record: { ...PHYSICAL, id: recordId } })), "permission-denied");
    await expectCode(svc.withdrawMyHealthRecord(db, req("ff-b", { recordId })), "permission-denied");
    const unchanged = await svc.saveMyHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId, result: "restricted", restrictions: "No ladders" } }));
    assert.equal(unchanged.unchanged, true);
    assert.deepEqual(await actions(), ["healthRecord.member.submitted", "healthRecord.member.updated"]);
  });

  it("members can't edit, withdraw or use the member callable on a record an officer entered", async () => {
    const { recordId } = await svc.saveHealthRecord(db, req("ho-a", { requestId: rid(), record: { personnelId: "P-1", ...PHYSICAL } }));
    assert.equal((await getRecord(recordId)).source, "officer");
    await expectCode(svc.saveMyHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId, notes: "mine now" } })), "permission-denied");
    await expectCode(svc.withdrawMyHealthRecord(db, req("ff-a", { recordId })), "permission-denied");
    await expectCode(svc.saveHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId, personnelId: "P-1" } })), "permission-denied");
  });

  it("withdrawing keeps the record (withdrawn), is retry-safe, and hides it from the member's history", async () => {
    const { recordId } = await addMine("ff-a");
    await svc.withdrawMyHealthRecord(db, req("ff-a", { recordId, reason: "Wrong date" }));
    const again = await svc.withdrawMyHealthRecord(db, req("ff-a", { recordId }));
    assert.equal(again.replayed, true);
    const r = await getRecord(recordId);
    assert.equal(r.status, "withdrawn");
    assert.equal(r.withdrawReason, "Wrong date");
    await expectCode(svc.saveMyHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId } })), "failed-precondition");
    await expectCode(svc.verifyHealthRecord(db, req("ho-a", { recordId, action: "verify" })), "failed-precondition");
    assert.equal((await svc.memberHistory(db, req("ff-a", {}))).healthRecords.length, 0);
    assert.equal((await svc.memberHistory(db, req("ho-a", { personnelId: "P-1", includeVoided: true }))).healthRecords.length, 1);
    assert.deepEqual(await actions(), ["healthRecord.member.submitted", "healthRecord.member.withdrawn"]);
  });
});

describe("verification", () => {
  it("an officer verifies; then only officers change it, with audit", async () => {
    const { recordId } = await addMine("ff-a");
    await expectCode(svc.verifyHealthRecord(db, req("ff-a", { recordId, action: "verify" })), "permission-denied");
    await expectCode(svc.verifyHealthRecord(db, req("bc-a", { recordId, action: "verify" })), "permission-denied");
    // Officers verify or reject a pending record rather than edit or void it.
    await expectCode(svc.saveHealthRecord(db, req("ho-a", { record: { ...PHYSICAL, id: recordId, personnelId: "P-1" } })), "failed-precondition", /Verify or reject/);
    await expectCode(svc.voidHealthRecord(db, req("ho-a", { recordId, reason: "x" })), "failed-precondition", /Verify or reject/);
    const done = await svc.verifyHealthRecord(db, req("ho-a", { recordId, action: "verify" }));
    assert.equal(done.status, "active");
    const replay = await svc.verifyHealthRecord(db, req("ho-a", { recordId, action: "verify" }));
    assert.equal(replay.replayed, true);
    const r = await getRecord(recordId);
    assert.equal(r.status, "active");
    assert.equal(r.source, "member");
    assert.equal(r.verification.status, "verified");
    assert.equal(r.verification.byUid, "ho-a");
    await expectCode(svc.saveMyHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId, notes: "x" } })), "failed-precondition", /verified/);
    await expectCode(svc.withdrawMyHealthRecord(db, req("ff-a", { recordId })), "failed-precondition");
    await svc.saveHealthRecord(db, req("ho-a", { record: { ...PHYSICAL, id: recordId, personnelId: "P-1", notes: "Checked with clinic" } }));
    assert.equal((await getRecord(recordId)).notes, "Checked with clinic");
    await expectCode(svc.verifyHealthRecord(db, req("ho-b", { recordId, action: "reject", reason: "x" })), "failed-precondition");
    assert.deepEqual(await actions(), ["healthRecord.member.submitted", "healthRecord.updated", "healthRecord.verified"]);
  });

  it("an officer rejects with a reason the member sees; the member can't change it after", async () => {
    const { recordId } = await addMine("ff-a");
    await expectCode(svc.verifyHealthRecord(db, req("ho-a", { recordId, action: "reject" })), "invalid-argument", /why/i);
    await expectCode(svc.verifyHealthRecord(db, req("ho-a", { recordId, action: "approve" })), "failed-precondition", /verify or reject/);
    await svc.verifyHealthRecord(db, req("ho-a", { recordId, action: "reject", reason: "The card is unreadable. Attach a clearer copy." }));
    const mine = await svc.memberHistory(db, req("ff-a", {}));
    assert.equal(mine.healthRecords.length, 1);
    assert.equal(mine.healthRecords[0].status, "rejected");
    assert.equal(mine.healthRecords[0].verification.reason, "The card is unreadable. Attach a clearer copy.");
    await expectCode(svc.saveMyHealthRecord(db, req("ff-a", { record: { ...PHYSICAL, id: recordId } })), "failed-precondition");
    await expectCode(svc.saveHealthRecord(db, req("ho-a", { record: { ...PHYSICAL, id: recordId, personnelId: "P-1" } })), "failed-precondition", /rejected/);
    const rejected = (await audit()).find((a) => a.action === "healthRecord.rejected");
    assert.match(rejected.summary, /Ann Lee/);
  });

  it("an officer can't verify their own record; another officer can", async () => {
    const { recordId } = await addMine("ho-a");
    await expectCode(svc.verifyHealthRecord(db, req("ho-a", { recordId, action: "verify" })), "permission-denied", /Another officer/);
    await svc.verifyHealthRecord(db, req("ho-b", { recordId, action: "verify" }));
    assert.equal((await getRecord(recordId)).status, "active");
  });

  it("only member-added records are verified", async () => {
    const { recordId } = await svc.saveHealthRecord(db, req("ho-a", { requestId: rid(), record: { personnelId: "P-1", ...PHYSICAL } }));
    await expectCode(svc.verifyHealthRecord(db, req("ho-b", { recordId, action: "verify" })), "failed-precondition", /members added/);
  });
});

describe("visibility", () => {
  it("a member's history has only their own records, pending ones included and marked", async () => {
    const own = await addMine("ff-a");
    await addMine("ff-b");
    const mine = await svc.memberHistory(db, req("ff-a", {}));
    assert.deepEqual(mine.healthRecords.map((r) => [r.id, r.status]), [[own.recordId, "pending"]]);
    await expectCode(svc.memberHistory(db, req("ff-a", { personnelId: "P-2" })), "permission-denied");
  });
});

describe("documents on a member's own record", () => {
  const upload = (path, uid) =>
    bucket.file(path).save(Buffer.from("%PDF-1.4 test"), { contentType: "application/pdf", metadata: { metadata: { uploadedBy: uid } } });
  const attach = (uid, recordId, path) => svc.attachDocument(db, bucket, req(uid, { recordKind: "health", recordId, path, name: "card.pdf" }));

  it("the member attaches while pending, in their own folder; not someone else's; not after verification", async () => {
    const { recordId } = await addMine("ff-a");
    const good = `parity/${A}/exposures/ff-a/${recordId}/abcdefgh0101.pdf`;
    await upload(good, "ff-a");
    const { documentId } = await attach("ff-a", recordId, good);
    assert.ok(documentId);
    assert.equal((await getRecord(recordId)).documents[0].path, good);
    assert.ok((await audit()).some((a) => a.action === "exposure.document.added" && a.recordType === "healthRecord"));

    const wrongFolder = `parity/${A}/exposures/ff-b/${recordId}/abcdefgh0102.pdf`;
    await upload(wrongFolder, "ff-a");
    await expectCode(attach("ff-a", recordId, wrongFolder), "invalid-argument", /folder/);
    const theirs = await addMine("ff-b");
    const intoTheirs = `parity/${A}/exposures/ff-b/${theirs.recordId}/abcdefgh0103.pdf`;
    await upload(intoTheirs, "ff-a");
    await expectCode(attach("ff-a", theirs.recordId, intoTheirs), "permission-denied");

    await svc.verifyHealthRecord(db, req("ho-a", { recordId, action: "verify" }));
    const late = `parity/${A}/exposures/ff-a/${recordId}/abcdefgh0104.pdf`;
    await upload(late, "ff-a");
    await expectCode(attach("ff-a", recordId, late), "failed-precondition", /awaiting verification/);
    // Officers still can.
    const officer = `parity/${A}/exposures/ff-a/${recordId}/abcdefgh0105.pdf`;
    await upload(officer, "ho-a");
    await attach("ho-a", recordId, officer);
    assert.equal((await getRecord(recordId)).documents.length, 2);
  });
});
