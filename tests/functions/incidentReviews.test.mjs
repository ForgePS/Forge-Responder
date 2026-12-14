// Fire investigations and after action reviews (docs/parity/incidentReviews.md) against the
// Firestore and Storage emulators: permissions, plan and tenant checks, case numbers and the
// NERIS pre-fill, case locking, evidence chain of custody (append-only, hash-chained,
// corrections by voiding), lab submissions, the photo and interview logs, AAR participants'
// own input, the AI draft (with a fake Anthropic client), publishing and action items.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms \
//   "node --test --test-concurrency=1 tests/functions/incidentReviews.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const fi = require("./lib/parity/incidentReviews/investigations.js");
const aar = require("./lib/parity/incidentReviews/afterActions.js");
const { itemDocId } = require("./lib/listItemsPlan.js");

const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const A = "dept-a";
const B = "dept-b";
const LIST = "hlfd-rms-neris-fire-reports";

let db;
let bucket;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: uid } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data });
let seq = 0;
const rid = () => `req${Date.now().toString(36)}${(seq += 1)}xx`;
const call = (fn, uid, data, deps) => fn(db, req(uid, { departmentId: A, ...data }), deps);

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds, extra = {}) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test`, displayName: extra.displayName || uid, ...extra });

const REPORT = {
  id: "rpt-1",
  reportNumber: "NERIS-2026-014",
  status: "Approved",
  incidentDate: "2026-11-02",
  incidentAddress: "100 Main St",
  incidentTypeSummary: "Room and contents fire",
  modules: {
    core_mod_incident: { incident_final_type: ["FIRE: STRUCTURE_FIRE: ROOM_AND_CONTENTS_FIRE"] },
    mod_fire: { structure_fire_cause: "ELECTRICAL", structure_room_of_origin: "KITCHEN", structure_floor_of_origin: "1", fire_investigation_need: "YES", owner_name: "Mr Owner" },
  },
  workspace: {
    cad: { receivedTime: "2026-11-02T14:00:00Z", dispatchTime: "2026-11-02T14:01:00Z", arrivalTime: "2026-11-02T14:07:00Z", clearTime: "2026-11-02T15:30:00Z", initialComments: "Caller Jane Doe 662-555-0199 reports smoke" },
    units: [
      { unitId: "E1", dispatchTime: "2026-11-02T14:01:00Z", enrouteTime: "2026-11-02T14:02:00Z", arrivalTime: "2026-11-02T14:07:00Z", clearTime: "2026-11-02T15:30:00Z" },
      { unitId: "L1", dispatchTime: "2026-11-02T14:01:00Z", arrivalTime: "2026-11-02T14:10:00Z" },
    ],
    personnel: [{ name: "Capt. John Smith", rank: "Captain", role: "Officer", unitId: "E1" }],
    investigations: { cause: "Kitchen outlet" },
  },
};

async function seedReports(departmentId, reports) {
  await db.doc(`departments/${departmentId}/lists/${LIST}`).set({ storage: "items", itemCount: reports.length });
  await Promise.all(reports.map((r, i) => db.doc(`departments/${departmentId}/lists/${LIST}/items/${itemDocId(r.id)}`).set({ ...r, _order: i + 1 })));
}

const audits = async (name) => (await db.collection(`departments/${A}/${name}`).get()).docs.map((d) => d.data());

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
    member(A, "chief-a", ["fireChief"], { displayName: "Chief Alpha" }),
    member(A, "bc-a", ["battalionChief"]),
    member(A, "officer-a", ["companyOfficer"]),
    member(A, "ff-a", ["firefighter"], { displayName: "Firefighter Able" }),
    member(A, "ff-b", ["firefighter"], { displayName: "Firefighter Baker" }),
    member(A, "gone-a", ["firefighter"], { status: "inactive" }),
    member(B, "chief-b", ["fireChief"]),
    seedReports(A, [REPORT]),
  ]);
});

// ---------------------------------------------------------------- investigations

const openCase = (uid = "chief-a", extra = {}) =>
  call(fi.openCase, uid, { requestId: rid(), nerisReportId: REPORT.id, investigatorUids: ["chief-a", "bc-a"], ...extra });
const getCase = async (caseId) => (await db.doc(`departments/${A}/fireInvestigationCases/${caseId}`).get()).data();

describe("investigation cases", () => {
  it("opens a case from a NERIS report with its fire facts and a case number, and writes nothing to the report", async () => {
    const before = (await db.doc(`departments/${A}/lists/${LIST}/items/${itemDocId(REPORT.id)}`).get()).data();
    const { caseId, caseNumber } = await openCase();
    assert.equal(caseNumber, "FI-2026-0001");
    const c = await getCase(caseId);
    assert.equal(c.status, "open");
    assert.equal(c.nerisReportNumber, "NERIS-2026-014");
    assert.equal(c.nerisFire.causeCode, "ELECTRICAL");
    assert.equal(c.cause.heatSource, "Electrical");
    assert.equal(c.cause.classification, "", "classification is the investigator's call");
    assert.equal(c.suggestedClassification, "accidental");
    assert.equal(c.origin.room, "Kitchen");
    assert.deepEqual(c.investigators.map((m) => m.name), ["Chief Alpha", "bc-a"]);
    const after = (await db.doc(`departments/${A}/lists/${LIST}/items/${itemDocId(REPORT.id)}`).get()).data();
    assert.deepEqual(after, before);
    assert.equal((await audits("fireInvestigationAuditEvents"))[0].action, "investigation.case.opened");
    // Numbers keep counting; a second open case for the same report is refused.
    await expectCode(openCase(), "already-exists", /FI-2026-0001/);
    const second = await call(fi.openCase, "chief-a", { requestId: rid(), title: "Dumpster fire", incidentDate: "2026-11-05" });
    assert.equal(second.caseNumber, "FI-2026-0002");
  });

  it("retrying the same request returns the first case", async () => {
    const requestId = rid();
    const first = await call(fi.openCase, "chief-a", { requestId, title: "Shed fire" });
    const again = await call(fi.openCase, "chief-a", { requestId, title: "Shed fire" });
    assert.equal(again.caseId, first.caseId);
    assert.equal(again.replayed, true);
    assert.equal(again.caseNumber, first.caseNumber);
  });

  it("needs manageInvestigations, membership and the plan's Fire Investigations module", async () => {
    await expectCode(openCase("officer-a"), "permission-denied");
    await expectCode(openCase("ff-a"), "permission-denied");
    await expectCode(openCase("chief-b"), "permission-denied");
    await expectCode(call(fi.openCase, undefined, { requestId: rid(), title: "x" }), "unauthenticated");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["nerisFireReports"] });
    await expectCode(openCase(), "permission-denied", /Fire Investigations/);
  });

  it("refuses investigators who aren't active members", async () => {
    await expectCode(openCase("chief-a", { investigatorUids: ["gone-a"] }), "invalid-argument", /active member/);
    await expectCode(openCase("chief-a", { investigatorUids: ["chief-b"] }), "invalid-argument");
  });

  it("saves case details with a version check, and locks a closed case until it is reopened", async () => {
    const { caseId } = await openCase();
    const saved = await call(fi.saveCase, "bc-a", { caseId, expectedVersion: 1, case: {
      origin: { area: "Kitchen, east wall", point: "Duplex outlet behind the refrigerator", determinedBy: "Burn patterns, arc mapping" },
      cause: { classification: "accidental", certainty: "probable", heatSource: "Arcing", firstFuel: "Refrigerator cord insulation", ignitionSequence: "Arc through char" },
      hypotheses: [{ statement: "Unattended cooking", testing: "Range found off, no fire on cooktop", result: "refuted" }, { statement: "Outlet failure", result: "supported" }],
      narrative: "On arrival investigators found...",
    } });
    assert.equal(saved.version, 2);
    await expectCode(call(fi.saveCase, "bc-a", { caseId, expectedVersion: 1, case: { narrative: "stale" } }), "aborted");
    await expectCode(call(fi.saveCase, "bc-a", { caseId, case: { cause: { classification: "arson" } } }), "invalid-argument");
    const c = await getCase(caseId);
    assert.equal(c.hypotheses[0].result, "refuted");
    assert.equal(c.hypotheses[0].updatedBy, "bc-a");

    await expectCode(call(fi.setStatus, "bc-a", { caseId, status: "referred" }), "failed-precondition", /referral/);
    await call(fi.setStatus, "bc-a", { caseId, status: "closed", note: "Accidental electrical" });
    await expectCode(call(fi.saveCase, "bc-a", { caseId, case: { narrative: "late change" } }), "failed-precondition", /closed/);
    await expectCode(call(fi.setStatus, "bc-a", { caseId, status: "open" }), "invalid-argument", /reopened/);
    await call(fi.setStatus, "bc-a", { caseId, status: "open", note: "New lab result" });
    const after = await getCase(caseId);
    assert.deepEqual(after.statusHistory.map((h) => h.status), ["open", "closed", "open"]);
  });

  it("won't close without a cause classification and a narrative", async () => {
    const { caseId } = await openCase();
    await expectCode(call(fi.setStatus, "chief-a", { caseId, status: "closed" }), "failed-precondition", /classification/);
    await call(fi.saveCase, "chief-a", { caseId, case: { cause: { classification: "undetermined" } } });
    await expectCode(call(fi.setStatus, "chief-a", { caseId, status: "closed" }), "failed-precondition", /narrative/);
  });
});

describe("evidence and chain of custody", () => {
  const custody = async (evidenceId) => (await db.collection(`departments/${A}/fireInvestigationCustody`).where("evidenceId", "==", evidenceId).get())
    .docs.map((d) => d.data()).sort((a, b) => a.seq - b.seq);
  const addEvidence = (caseId, item = {}) => call(fi.addEvidence, "bc-a", { requestId: rid(), caseId, item: {
    description: "Duplex receptacle with beads", evidenceType: "electrical", collectedAt: "2026-11-03T10:15", collectedBy: "Inv. Baker", sealNumber: "S-1001", locationFound: "Kitchen east wall", ...item,
  } });
  const move = (evidenceId, data) => call(fi.recordCustody, "bc-a", { requestId: rid(), evidenceId, at: "2026-11-03T12:00", ...data });

  it("logs collection as custody entry 1 and chains every hand-off", async () => {
    const { caseId } = await openCase();
    const { id: evidenceId, itemNumber } = await addEvidence(caseId);
    assert.equal(itemNumber, "E-001");
    await move(evidenceId, { action: "transfer", to: "Evidence room", purpose: "Secure storage", sealNumber: "S-1001", sealIntact: true });
    await move(evidenceId, { action: "transfer", to: "Det. Cole, PD", purpose: "Review", at: "2026-11-04T09:00" });
    const log = await custody(evidenceId);
    assert.deepEqual(log.map((e) => [e.seq, e.action, e.from, e.to]), [
      [1, "collected", "", "Inv. Baker"],
      [2, "transfer", "Inv. Baker", "Evidence room"],
      [3, "transfer", "Evidence room", "Det. Cole, PD"],
    ]);
    assert.equal(log[1].prevHash, log[0].hash);
    assert.equal(log[1].sealIntact, "yes");
    const ev = (await db.doc(`departments/${A}/fireInvestigationEvidence/${evidenceId}`).get()).data();
    assert.equal(ev.custody.custodian, "Det. Cole, PD");
    assert.equal(ev.custody.seq, 3);
    const check = await call(fi.verifyCustody, "chief-a", { evidenceId });
    assert.equal(check.ok, true);
    await expectCode(call(fi.verifyCustody, "ff-a", { evidenceId }), "permission-denied");
    assert.equal(check.count, 3);
  });

  it("needs a receiver, a purpose and a past time; nothing follows release except a correction", async () => {
    const { caseId } = await openCase();
    const { id: evidenceId } = await addEvidence(caseId);
    await expectCode(move(evidenceId, { action: "transfer", to: "", purpose: "x" }), "invalid-argument", /received/);
    await expectCode(move(evidenceId, { action: "transfer", to: "Lab", purpose: "" }), "invalid-argument", /purpose/);
    await expectCode(move(evidenceId, { action: "transfer", to: "Lab", purpose: "x", at: "2099-01-01T00:00" }), "invalid-argument", /future/);
    await expectCode(move(evidenceId, { action: "labReturn", to: "Inv", purpose: "x" }), "failed-precondition", /isn't at a lab/);
    await move(evidenceId, { action: "released", to: "Owner's insurer", purpose: "Case closed" });
    await expectCode(move(evidenceId, { action: "transfer", to: "Inv", purpose: "x" }), "failed-precondition", /released/);
  });

  it("a mistaken entry is voided, never edited; custody is worked out again without it", async () => {
    const { caseId } = await openCase();
    const { id: evidenceId } = await addEvidence(caseId);
    const wrong = await move(evidenceId, { action: "transfer", to: "Wrong person", purpose: "Typo" });
    await expectCode(move(evidenceId, { action: "void", voidsEntryId: wrong.id, purpose: "" }), "invalid-argument");
    await move(evidenceId, { action: "void", voidsEntryId: wrong.id, purpose: "Entered on the wrong item" });
    const ev = (await db.doc(`departments/${A}/fireInvestigationEvidence/${evidenceId}`).get()).data();
    assert.equal(ev.custody.custodian, "Inv. Baker");
    const log = await custody(evidenceId);
    assert.equal(log.length, 3, "the wrong entry is still there");
    assert.equal(log.find((e) => e.id === wrong.id).to, "Wrong person");
    await expectCode(move(evidenceId, { action: "void", voidsEntryId: wrong.id, purpose: "again" }), "failed-precondition", /already voided/);
    await expectCode(move(evidenceId, { action: "void", voidsEntryId: log[0].id, purpose: "x" }), "failed-precondition", /collection entry/);
  });

  it("the chain check catches an entry changed behind the app's back", async () => {
    const { caseId } = await openCase();
    const { id: evidenceId } = await addEvidence(caseId);
    const { id } = await move(evidenceId, { action: "transfer", to: "Evidence room", purpose: "Storage" });
    await db.doc(`departments/${A}/fireInvestigationCustody/${id}`).update({ to: "Someone else" });
    const check = await call(fi.verifyCustody, "chief-a", { evidenceId });
    assert.equal(check.ok, false);
    assert.match(check.problems.join(" "), /fingerprint/);
  });

  it("records a hand-off sent through the fireInvestigations callable (custodyAction, as the page sends it)", async () => {
    const { caseId } = await openCase();
    const { id: evidenceId } = await addEvidence(caseId);
    await call(fi.dispatch, "bc-a", { action: "recordCustody", requestId: rid(), evidenceId, custodyAction: "transfer", to: "State lab", purpose: "Analysis", at: "2026-11-03T12:00" });
    const log = await custody(evidenceId);
    assert.deepEqual(log.map((e) => [e.seq, e.action, e.to]), [[1, "collected", "Inv. Baker"], [2, "transfer", "State lab"]]);
    await expectCode(call(fi.dispatch, "bc-a", { action: "recordCustody", requestId: rid(), evidenceId, to: "Lab", purpose: "x" }), "invalid-argument", /what happened/);
  });

  it("a retried hand-off is recorded once", async () => {
    const { caseId } = await openCase();
    const { id: evidenceId } = await addEvidence(caseId);
    const requestId = rid();
    const data = { requestId, evidenceId, action: "transfer", to: "Evidence room", purpose: "Storage", at: "2026-11-03T12:00" };
    await call(fi.recordCustody, "bc-a", data);
    const again = await call(fi.recordCustody, "bc-a", data);
    assert.equal(again.replayed, true);
    assert.equal((await custody(evidenceId)).length, 2);
  });

  it("lab submissions send each item to the lab in its custody log and set the case to Pending lab", async () => {
    const { caseId } = await openCase();
    const one = await addEvidence(caseId);
    const two = await addEvidence(caseId, { description: "Debris sample", evidenceType: "debris" });
    const { id: submissionId, submissionNumber } = await call(fi.addLabSubmission, "bc-a", { requestId: rid(), caseId, submission: {
      labName: "State Crime Lab", submittedAt: "2026-11-05T08:00", requestedAnalysis: "Ignitable liquid residue (ASTM E1618)", evidenceIds: [one.id, two.id], trackingNumber: "1Z999",
    } });
    assert.equal(submissionNumber, "L-001");
    for (const id of [one.id, two.id]) {
      const log = await custody(id);
      assert.equal(log.at(-1).action, "labSubmission");
      assert.equal(log.at(-1).to, "State Crime Lab");
      assert.equal(log.at(-1).prevHash, log.at(-2).hash);
      assert.equal((await call(fi.verifyCustody, "chief-a", { evidenceId: id })).ok, true);
    }
    const c = await getCase(caseId);
    assert.equal(c.status, "pendingLab");
    await expectCode(call(fi.addLabSubmission, "bc-a", { requestId: rid(), caseId, submission: {
      labName: "Other lab", submittedAt: "2026-11-05T09:00", requestedAnalysis: "x", evidenceIds: [one.id],
    } }), "failed-precondition", /already at a lab/);
    await call(fi.addLabResult, "bc-a", { requestId: rid(), submissionId, result: { receivedAt: "2026-11-20T10:00", findings: "No ignitable liquids detected", labReportNumber: "LAB-77" } });
    await move(one.id, { action: "labReturn", to: "Evidence room", purpose: "Back from lab", at: "2026-11-21T10:00" });
    const results = (await db.collection(`departments/${A}/fireInvestigationLabSubmissions`).where("kind", "==", "result").get()).docs.map((d) => d.data());
    assert.equal(results[0].submissionNumber, "L-001");
  });
});

describe("photo and interview logs", () => {
  it("lists an uploaded photo from the case folder; corrections are new entries pointing at the same file", async () => {
    const { caseId } = await openCase();
    const path = `parity/${A}/incidentReviews/investigations/${caseId}/abcdefgh1234.jpg`;
    await bucket.file(path).save(Buffer.from("jpg"), { contentType: "image/jpeg", metadata: { metadata: { uploadedBy: "bc-a" } } });
    const { id, photoNumber } = await call(fi.addPhoto, "bc-a", { requestId: rid(), caseId, path, caption: "Area of origin from the doorway", direction: "Facing east" }, { bucket });
    assert.equal(photoNumber, "P-001");
    await expectCode(call(fi.addPhoto, "bc-a", { requestId: rid(), caseId, path, caption: "again" }, { bucket }), "already-exists");
    const fix = await call(fi.addPhoto, "bc-a", { requestId: rid(), caseId, correctsId: id, correctionReason: "Wrong direction", caption: "Area of origin from the doorway", direction: "Facing west" }, { bucket });
    const corrected = (await db.doc(`departments/${A}/fireInvestigationPhotos/${fix.id}`).get()).data();
    assert.equal(corrected.path, path);
    assert.equal(corrected.photoNumber, "P-001");
    assert.equal(corrected.correctsId, id);
    assert.equal((await db.doc(`departments/${A}/fireInvestigationPhotos/${id}`).get()).data().direction, "Facing east");
    assert.equal((await getCase(caseId)).counts.photos, 1);
  });

  it("refuses files outside the case folder, missing files and the wrong type", async () => {
    const { caseId } = await openCase();
    const other = `parity/${A}/incidentReviews/investigations/other-case/abcdefgh1234.jpg`;
    await bucket.file(other).save(Buffer.from("jpg"), { contentType: "image/jpeg" });
    await expectCode(call(fi.addPhoto, "bc-a", { requestId: rid(), caseId, path: other, caption: "x" }, { bucket }), "invalid-argument");
    await expectCode(call(fi.addPhoto, "bc-a", { requestId: rid(), caseId, path: `parity/${A}/incidentReviews/investigations/${caseId}/missing1.jpg`, caption: "x" }, { bucket }), "not-found");
    const pdf = `parity/${A}/incidentReviews/investigations/${caseId}/report123.pdf`;
    await bucket.file(pdf).save(Buffer.from("%PDF"), { contentType: "application/pdf" });
    await expectCode(call(fi.addPhoto, "bc-a", { requestId: rid(), caseId, path: pdf, caption: "x" }, { bucket }), "invalid-argument");
    const doc = await call(fi.addPhoto, "bc-a", { requestId: rid(), caseId, kind: "document", path: pdf, caption: "Fire marshal diagram" }, { bucket });
    assert.equal(doc.photoNumber, "D-001");
  });

  it("logs interviews and corrections", async () => {
    const { caseId } = await openCase();
    const first = await call(fi.addInterview, "bc-a", { requestId: rid(), caseId, interview: { personName: "Occupant", role: "occupant", conductedAt: "2026-11-02T16:00", summary: "Smelled smoke from the kitchen" } });
    await expectCode(call(fi.addInterview, "bc-a", { requestId: rid(), caseId, correctsId: first.id, interview: { personName: "Occupant", conductedAt: "2026-11-02T16:00", summary: "x" } }), "invalid-argument", /wrong/);
    const fix = await call(fi.addInterview, "bc-a", { requestId: rid(), caseId, correctsId: first.id, correctionReason: "Time was 17:00", interview: { personName: "Occupant", role: "occupant", conductedAt: "2026-11-02T17:00", summary: "Smelled smoke from the kitchen" } });
    assert.equal(fix.interviewNumber, "I-001");
    assert.equal((await getCase(caseId)).counts.interviews, 1);
  });
});

// ---------------------------------------------------------------- after action reviews

function fakeClient(output, { fail } = {}) {
  const calls = [];
  return {
    calls,
    beta: {
      messages: {
        create: async (body) => {
          calls.push(body);
          if (fail) throw Object.assign(new Error("overloaded"), { status: 529 });
          return { stop_reason: "end_turn", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify(output) }] };
        },
      },
    },
  };
}

const DRAFT = {
  summary: "Room and contents fire, held to the kitchen.",
  planned: "E1 fire attack, L1 search.",
  happened: "E1 arrived 14:07...",
  why: "Hydrant out of service delayed supply.",
  themes: [{ title: "Water supply", detail: "Second hydrant needed", participants: ["P1", "P2"] }],
  timeline: [{ time: "14:07", event: "E1 on scene", source: "report" }],
  sustains: ["Fast primary search"],
  improves: ["Check hydrant status in preplan"],
  actionItems: [{ text: "Update preplan hydrant status", ownerRole: "Prevention", priority: "high" }],
  openQuestions: ["Who called for the second hydrant?"],
};

const startReview = (uid = "officer-a", extra = {}) =>
  call(aar.start, uid, { requestId: rid(), nerisReportId: REPORT.id, participantUids: ["ff-a", "ff-b"], participants: [{ uid: "ff-a", unit: "E1", role: "Nozzle" }], ...extra });
const getReview = async (id) => (await db.doc(`departments/${A}/afterActionReviews/${id}`).get()).data();

describe("after action reviews", () => {
  it("starts from a NERIS report with a timeline from unit times and invited participants", async () => {
    const { reviewId, reviewNumber } = await startReview();
    assert.equal(reviewNumber, "AAR-2026-001");
    const r = await getReview(reviewId);
    assert.equal(r.status, "gathering");
    assert.deepEqual(r.participantUids, ["ff-a", "ff-b"]);
    assert.equal(r.participants[0].unit, "E1");
    assert.equal(r.participants[1].name, "Firefighter Baker");
    assert.ok(r.timeline.length >= 8);
    assert.equal(r.timeline[0].label, "Incident: call received");
    assert.ok(r.timeline.some((t) => t.unit === "L1" && t.label === "On scene"));
    assert.ok(!JSON.stringify(r.reportFacts).includes("John Smith"), "report facts are the allowlisted ones");
    await expectCode(startReview("ff-a"), "permission-denied");
    await expectCode(startReview("officer-a", { participantUids: ["chief-b"] }), "invalid-argument");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["investigations"] });
    await expectCode(startReview(), "permission-denied", /NERIS/);
  });

  it("a listed participant without AAR permissions adds their own answers; others can't", async () => {
    const { reviewId } = await startReview();
    await call(aar.submitInput, "ff-a", { reviewId, answers: { planned: "Pull a 1¾ to the kitchen", improve: "Call me at 662-555-0100" } });
    let input = (await db.doc(`departments/${A}/afterActionInputs/${reviewId}__ff-a`).get()).data();
    assert.equal(input.submittedAt, "", "saved as a draft");
    await call(aar.submitInput, "ff-a", { reviewId, submit: true, dictated: true, answers: { planned: "Pull a 1¾ to the kitchen", happened: "Hydrant was dead", improve: "Check hydrants" } });
    input = (await db.doc(`departments/${A}/afterActionInputs/${reviewId}__ff-a`).get()).data();
    assert.ok(input.submittedAt);
    assert.equal(input.dictated, true);
    assert.deepEqual((await getReview(reviewId)).submittedUids, ["ff-a"]);
    await expectCode(call(aar.submitInput, "chief-a", { reviewId, submit: true, answers: { planned: "x" } }), "permission-denied", /listed/);
    await expectCode(call(aar.submitInput, "chief-b", { reviewId, answers: { planned: "x" } }), "permission-denied");
    await expectCode(call(aar.submitInput, "ff-b", { reviewId, submit: true, answers: {} }), "invalid-argument");
    const mine = await call(aar.mine, "ff-a", {});
    assert.equal(mine.reviews.length, 1);
    assert.equal(mine.reviews[0].input.answers.happened, "Hydrant was dead");
    assert.equal(mine.prompts.length, 5);
    assert.equal((await call(aar.mine, "chief-a", {})).reviews.length, 0);
  });

  it("Claude drafts from the facts and submitted answers, without names; the sections don't change until applied", async () => {
    const { reviewId } = await startReview();
    await call(aar.submitInput, "ff-a", { reviewId, submit: true, answers: { happened: "Patient Mary Jones was outside. Call 662-555-0100." } });
    await call(aar.submitInput, "ff-b", { reviewId, answers: { happened: "draft only, not sent" } });
    const client = fakeClient(DRAFT);
    const result = await call(aar.aiDraft, "officer-a", { reviewId }, { getClient: () => client });
    assert.equal(result.model, "claude-opus-5-5");
    assert.equal(result.inputCount, 1);
    const sent = JSON.stringify(client.calls[0]);
    for (const secret of ["Firefighter Able", "Firefighter Baker", "Mary Jones", "662-555-0100", "John Smith", "draft only"]) {
      assert.ok(!sent.includes(secret), `leaked ${secret}`);
    }
    assert.match(sent, /P1/);
    assert.equal(client.calls[0].output_config.format.type, "json_schema");
    const r = await getReview(reviewId);
    assert.equal(r.aiDraft.model, "claude-opus-5-5");
    assert.equal(r.aiDraft.data.improves[0], "Check hydrant status in preplan");
    assert.equal(r.summary, "", "nothing applied yet");
    assert.equal(r.status, "review");
    const usage = (await db.doc(`platformAiUsage/${A}_${new Date().toISOString().slice(0, 10)}`).get()).data();
    assert.equal(usage.afterActionDrafts, 1);
    await expectCode(call(aar.aiDraft, "ff-a", { reviewId }, { getClient: () => client }), "permission-denied");
  });

  it("gives back the day's allowance when the AI call fails", async () => {
    const { reviewId } = await startReview();
    await expectCode(call(aar.aiDraft, "officer-a", { reviewId }, { getClient: () => fakeClient(null, { fail: true }) }), "internal");
    const usage = (await db.doc(`platformAiUsage/${A}_${new Date().toISOString().slice(0, 10)}`).get()).data();
    assert.equal(usage.afterActionDrafts, 0);
  });

  it("publishes what the facilitator saved, with action items the owner updates; participants can't change answers after", async () => {
    const { reviewId } = await startReview();
    await call(aar.submitInput, "ff-a", { reviewId, submit: true, answers: { happened: "Hydrant was dead" } });
    await call(aar.aiDraft, "officer-a", { reviewId }, { getClient: () => fakeClient(DRAFT) });
    await expectCode(call(aar.publish, "officer-a", { reviewId }), "failed-precondition", /summary/);
    await call(aar.save, "officer-a", { reviewId, appliedAiDraft: true, review: {
      summary: DRAFT.summary, happened: "Edited by the facilitator", sustains: DRAFT.sustains, improves: DRAFT.improves,
      actionItems: [{ id: "a1", text: "Update preplan hydrant status", ownerUid: "ff-b", dueDate: "2026-12-01", priority: "high", source: "ai" }],
    } });
    await expectCode(call(aar.save, "officer-a", { reviewId, review: { actionItems: [{ text: "x", ownerUid: "chief-b" }] } }), "invalid-argument");
    const { publishedVersion } = await call(aar.publish, "officer-a", { reviewId });
    assert.equal(publishedVersion, 1);
    const pub = (await db.doc(`departments/${A}/afterActionPublished/${reviewId}`).get()).data();
    assert.equal(pub.happened, "Edited by the facilitator");
    assert.equal(pub.aiAssisted.model, "claude-opus-5-5");
    assert.ok(!JSON.stringify(pub).includes("Hydrant was dead"), "raw answers aren't published");
    const itemId = `${reviewId}__a1`;
    assert.equal((await db.doc(`departments/${A}/afterActionItems/${itemId}`).get()).data().status, "open");

    await expectCode(call(aar.updateItem, "ff-a", { itemDocId: itemId, status: "done" }), "permission-denied", /owner/);
    await expectCode(call(aar.updateItem, "ff-b", { itemDocId: itemId, status: "dropped" }), "permission-denied");
    await call(aar.updateItem, "ff-b", { itemDocId: itemId, status: "done", note: "Preplan updated" });
    assert.equal((await db.doc(`departments/${A}/afterActionPublished/${reviewId}`).get()).data().actionItems[0].status, "done");
    assert.equal((await getReview(reviewId)).actionItems[0].status, "done");
    assert.equal((await call(aar.mine, "ff-b", {})).actionItems[0].status, "done");

    await expectCode(call(aar.submitInput, "ff-a", { reviewId, submit: true, answers: { happened: "late" } }), "failed-precondition", /published/);
    // Republishing keeps the owner's status.
    await call(aar.save, "officer-a", { reviewId, review: { summary: "Revised summary" } });
    assert.equal((await getReview(reviewId)).changedSincePublish, true);
    assert.equal((await call(aar.publish, "officer-a", { reviewId })).publishedVersion, 2);
    assert.equal((await db.doc(`departments/${A}/afterActionItems/${itemId}`).get()).data().status, "done");
    const actions = (await audits("afterActionAuditEvents")).map((e) => e.action);
    for (const a of ["aar.started", "aar.input.submitted", "aar.aiDraft", "aar.saved", "aar.published", "aar.item.updated"]) assert.ok(actions.includes(a), a);
  });

  it("attaches files only from the review's folder", async () => {
    const { reviewId } = await startReview();
    const path = `parity/${A}/incidentReviews/afterActions/${reviewId}/diagram12.pdf`;
    await bucket.file(path).save(Buffer.from("%PDF"), { contentType: "application/pdf" });
    const { attachment } = await call(aar.addAttachment, "officer-a", { reviewId, path, name: "Fireground diagram.pdf" }, { bucket });
    assert.equal(attachment.name, "Fireground diagram.pdf");
    await expectCode(call(aar.addAttachment, "officer-a", { reviewId, path: `parity/${A}/incidentReviews/afterActions/other/diagram12.pdf` }, { bucket }), "invalid-argument");
    await expectCode(call(aar.addAttachment, "ff-a", { reviewId, path }, { bucket }), "permission-denied");
  });
});
