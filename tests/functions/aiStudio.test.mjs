// aiStudio (board reports, document capture, incident videos) against the Firestore and
// Storage emulators: drafts, edits, versions and publishing; upload -> read -> review ->
// file; NERIS report -> scrubbed facts -> script -> scene plan; permissions, demo guard and
// tenant isolation. Claude is replaced by a test double, so nothing is sent to Anthropic.
// Run: npm run test:functions (Firestore + Storage emulators).
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const ai = require("./lib/parity/aiStudio/service.js");
const { replaceListItems, readList } = require("./lib/listStore.js");

const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const A = "dept-a";
const B = "dept-b";
const DEMO = "forge-demo";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const MONTH = "2026-11";

let db;
let bucket;
let seq = 0;
const rid = () => `req${Date.now().toString(36)}${(seq += 1)}abcd`;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: uid } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data });

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

/** Stand-in for the Anthropic client: answers from a queue (or a function of the request); records every call. */
function fakeClient(outputs, { fail } = {}) {
  const calls = [];
  const queue = Array.isArray(outputs) ? [...outputs] : null;
  const client = {
    beta: { messages: { async create(params) {
      calls.push(params);
      if (fail) throw fail;
      const output = queue ? queue.shift() : typeof outputs === "function" ? outputs(params) : outputs;
      return { model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(output) }], usage: { input_tokens: 100, output_tokens: 50 } };
    } } },
  };
  return { calls, getClient: () => client, bucket };
}

const member = (departmentId, uid, roleIds) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test` });

const audits = async (name, d = A) => (await db.collection(`departments/${d}/${name}`).get()).docs.map((doc) => doc.data());

// ------------------------------------------------------------------ fixtures

const BOARD_OUTPUT = {
  title: "Fire Chief's Report – November 2026",
  executiveSummary: "Calls were up slightly from October.",
  sections: [
    { key: "incidents", title: "Incident activity", body: "Two incidents this month." },
    { key: "notable", title: "Notable incidents", body: "A house fire on the 1200 block of Main St." },
  ],
  highlights: ["Training hours up"],
  concerns: [],
};

const fireReport = {
  id: "neris-1",
  reportNumber: "26-0042",
  status: "approved",
  incidentAddress: "1234 Main St",
  modules: { core_mod_incident: { incident_final_type: ["FIRE||STRUCTURE_FIRE||RESIDENTIAL_SINGLE"] } },
  workspace: {
    location: { latitude: 39.78172, longitude: -89.65015 },
    cad: { dispatchTime: "2026-11-04T14:30", arrivalTime: "2026-11-04T14:36", clearTime: "2026-11-04T15:30" },
    units: [
      { unitId: "E1", apparatusType: "Engine", dispatchTime: "2026-11-04T14:30", enrouteTime: "2026-11-04T14:31", arrivalTime: "2026-11-04T14:36", clearTime: "2026-11-04T15:30" },
      { unitId: "T2", apparatusType: "Truck", dispatchTime: "2026-11-04T14:30", arrivalTime: "2026-11-04T14:39", clearTime: "2026-11-04T15:10" },
    ],
    casualties: { injuries: 1, notes: "Resident John Smith burned his hands" },
    ems: { patientCount: "1", disposition: "Transported", chiefComplaint: "burns" },
    staffing: [{ name: "FF Jane Roe" }],
    propertyLoss: { property: 80000, contents: 10000 },
    narrative: { body: "Owner Mary Major (555-123-4567) met E1. Crews made an interior attack." },
  },
};
const medicalReport = {
  id: "neris-2",
  reportNumber: "26-0043",
  incidentAddress: "9 Elm St",
  modules: { core_mod_incident: { incident_final_type: ["MEDICAL||ILLNESS||CHEST_PAIN"] } },
  workspace: { cad: { dispatchTime: "2026-11-10T03:00", arrivalTime: "2026-11-10T03:05" }, units: [{ unitId: "M1", dispatchTime: "2026-11-10T03:00", arrivalTime: "2026-11-10T03:05" }] },
};

const VIDEO_OUTPUT = {
  title: "Residential fire, 1200 block of Main St",
  scenes: ["dispatch", "arrival", "actions", "outcome", "lessons"].map((key) => ({
    key, title: key, narration: `The ${key} scene, told plainly.`, caption: `${key} caption`, keyFacts: ["E1", "T2"], durationSeconds: 10,
  })),
  missing: ["Cause"],
};

// ------------------------------------------------------------------ setup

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
  await Promise.all(files.map((f) => f.delete().catch(() => undefined)));
  await Promise.all([
    member(A, "chief-a", ["fireChief"]),
    member(A, "bc-a", ["battalionChief"]),
    member(A, "ff-a", ["firefighter"]),
    member(A, "ff2-a", ["firefighter"]),
    member(A, "ro-a", ["readOnly"]),
    member(B, "chief-b", ["fireChief"]),
    member(DEMO, "demo-chief", ["fireChief"]),
    db.doc(`departments/${A}/profile/main`).set({ name: "Dept A", timezone: "America/Chicago" }),
  ]);
});

async function seedBoardData() {
  await replaceListItems(db, A, "hlfd-rms-neris-fire-reports", [fireReport, medicalReport]);
  await Promise.all([
    db.doc(`departments/${A}/trainingRecords/t1`).set({ date: "2026-11-05", status: "approved", personHours: 12, instructionalHours: 2, participantIds: ["p1", "p2"], discipline: "Fire" }),
    db.doc(`departments/${A}/trainingRecords/t2`).set({ date: "2026-10-05", status: "approved", personHours: 6, participantIds: ["p1"] }),
    db.doc(`departments/${A}/fleetDowntimeEvents/f1`).set({ fleetNumber: "E1", startedAt: "2026-11-10T12:00:00Z", endedAt: "2026-11-12T12:00:00Z" }),
    db.doc(`departments/${B}/trainingRecords/tb`).set({ date: "2026-11-05", status: "approved", personHours: 999 }),
  ]);
}

// ------------------------------------------------------------------ board reports

describe("board reports", () => {
  it("figures compare the month with last month and last year, from this department only", async () => {
    await seedBoardData();
    const m = await ai.boardMetrics(db, req("ro-a", { departmentId: A, month: MONTH }));
    assert.equal(m.label, "November 2026");
    assert.equal(m.department.timeZone, "America/Chicago");
    assert.equal(m.periods.current.incidents.total, 2);
    assert.equal(m.periods.current.training.personHours, 12);
    assert.equal(m.periods.previous.training.personHours, 6);
    assert.equal(m.periods.current.fleet.outOfServiceDays, 2);
    const hours = m.comparisons.find((c) => c.key === "personHours");
    assert.deepEqual(hours.monthOverMonth, { delta: 6, percent: 100 });
    assert.equal(m.notable[0].location, "1200 block of Main St");
    assert.ok(m.emptySources.includes("patient care reports"));
    await expectCode(ai.boardMetrics(db, req("ff-a", { departmentId: A, month: MONTH })), "permission-denied");
    await expectCode(ai.boardMetrics(db, req("chief-a", { departmentId: A, month: "2099-01" })), "invalid-argument");
  });

  it("draft -> edit -> publish keeps every version, records the model and audits each step", async () => {
    await seedBoardData();
    const fake = fakeClient(BOARD_OUTPUT);
    const requestId = rid();
    const drafted = await ai.boardDraft(db, req("chief-a", { departmentId: A, month: MONTH, requestId }), fake);
    assert.deepEqual(drafted, { reportId: "BR-2026-11", version: 1 });
    assert.equal(fake.calls.length, 1);
    const sent = fake.calls[0].messages[0].content;
    const sentText = typeof sent === "string" ? sent : JSON.stringify(sent);
    assert.doesNotMatch(sentText, /John Smith|Mary Major|Jane Roe|1234 Main|555-123/, "no names, phones or house numbers go to the AI");
    assert.match(sentText, /1200 block of Main St/);

    // Same request again: no second AI call, no second version.
    const again = await ai.boardDraft(db, req("chief-a", { departmentId: A, month: MONTH, requestId }), fake);
    assert.equal(again.repeated, true);
    assert.equal(fake.calls.length, 1);

    const ref = db.doc(`departments/${A}/boardReportDrafts/BR-2026-11`);
    let report = (await ref.get()).data();
    assert.equal(report.status, "draft");
    assert.equal(report.ai.model, "claude-opus-5-5");
    assert.equal(report.sections.length, 8);
    assert.equal(report.metrics.periods.current.incidents.total, 2);

    // Nothing is visible to viewers until it is published.
    assert.equal((await db.collection(`departments/${A}/boardReportPublished`).get()).size, 0);
    await expectCode(ai.boardPublish(db, req("chief-a", { departmentId: A, reportId: "BR-2026-11", baseVersion: 0 })), "aborted");

    const draft = { ...report, executiveSummary: "Chief's corrected summary." };
    await expectCode(ai.boardSave(db, req("chief-a", { departmentId: A, reportId: "BR-2026-11", baseVersion: 0, draft, requestId: rid() })), "aborted");
    const saved = await ai.boardSave(db, req("bc-a", { departmentId: A, reportId: "BR-2026-11", baseVersion: 1, draft, requestId: rid() }));
    assert.equal(saved.version, 2);
    const refreshed = await ai.boardRefreshMetrics(db, req("chief-a", { departmentId: A, reportId: "BR-2026-11", requestId: rid() }));
    assert.equal(refreshed.version, 3);
    report = (await ref.get()).data();
    assert.equal(report.executiveSummary, "Chief's corrected summary.");

    const published = await ai.boardPublish(db, req("chief-a", { departmentId: A, reportId: "BR-2026-11", baseVersion: 3 }));
    assert.equal(published.version, 3);
    report = (await ref.get()).data();
    assert.equal(report.status, "published");
    assert.equal(report.publishedVersion, 3);
    const pub = (await db.doc(`departments/${A}/boardReportPublished/BR-2026-11`).get()).data();
    assert.equal(pub.executiveSummary, "Chief's corrected summary.");
    assert.equal(pub.model, "claude-opus-5-5");

    const versions = (await db.collection(`departments/${A}/boardReportVersions`).get()).docs.map((d) => d.data()).sort((a, b) => a.version - b.version);
    assert.deepEqual(versions.map((v) => v.kind), ["ai-draft", "edit", "metrics"]);
    assert.equal(versions[0].executiveSummary, BOARD_OUTPUT.executiveSummary, "the AI's original draft is kept");
    assert.equal(versions[2].published, true);
    assert.deepEqual((await audits("boardReportAuditEvents")).map((e) => e.action).sort(), ["draft", "edit", "publish", "refresh"]);

    // A new AI draft of a published month starts a new draft version; the published copy stays.
    await ai.boardDraft(db, req("chief-a", { departmentId: A, month: MONTH, requestId: rid() }), fakeClient(BOARD_OUTPUT));
    report = (await ref.get()).data();
    assert.equal(report.version, 4);
    assert.equal(report.status, "draft");
    assert.equal(report.publishedVersion, 3);
    assert.equal((await db.doc(`departments/${A}/boardReportPublished/BR-2026-11`).get()).data().version, 3);
  });

  it("publishing needs a summary and a section; only managers write; viewers can't draft", async () => {
    await ai.boardDraft(db, req("chief-a", { departmentId: A, month: MONTH, requestId: rid() }), fakeClient({ ...BOARD_OUTPUT, executiveSummary: "", sections: [] }));
    await expectCode(ai.boardPublish(db, req("chief-a", { departmentId: A, reportId: "BR-2026-11", baseVersion: 1 })), "failed-precondition");
    await expectCode(ai.boardDraft(db, req("ro-a", { departmentId: A, month: MONTH, requestId: rid() }), fakeClient(BOARD_OUTPUT)), "permission-denied");
    await expectCode(ai.boardSave(db, req("ff-a", { departmentId: A, reportId: "BR-2026-11", baseVersion: 1, draft: BOARD_OUTPUT, requestId: rid() })), "permission-denied");
    await expectCode(ai.boardDraft(db, req(null, { departmentId: A, month: MONTH, requestId: rid() }), fakeClient(BOARD_OUTPUT)), "unauthenticated");
  });

  it("other departments, the demo department and plans without AI agents are refused", async () => {
    await ai.boardDraft(db, req("chief-a", { departmentId: A, month: MONTH, requestId: rid() }), fakeClient(BOARD_OUTPUT));
    await expectCode(ai.boardMetrics(db, req("chief-b", { departmentId: A, month: MONTH })), "permission-denied");
    await expectCode(ai.boardSave(db, req("chief-b", { departmentId: B, reportId: "BR-2026-11", baseVersion: 1, draft: BOARD_OUTPUT, requestId: rid() })), "not-found");
    const demoFake = fakeClient(BOARD_OUTPUT);
    await expectCode(ai.boardDraft(db, req("demo-chief", { departmentId: DEMO, month: MONTH, requestId: rid() }), demoFake), "permission-denied", /demo/);
    assert.equal(demoFake.calls.length, 0);
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["certifications"] });
    await expectCode(ai.boardMetrics(db, req("chief-a", { departmentId: A, month: MONTH })), "permission-denied", /plan/);
  });

  it("a failed AI call gives the daily allowance back and writes nothing", async () => {
    const fake = fakeClient(BOARD_OUTPUT, { fail: Object.assign(new Error("overloaded"), { status: 529 }) });
    await assert.rejects(ai.boardDraft(db, req("chief-a", { departmentId: A, month: MONTH, requestId: rid() }), fake));
    assert.equal((await db.doc(`departments/${A}/boardReportDrafts/BR-2026-11`).get()).exists, false);
    const usage = (await db.collection("platformAiUsage").get()).docs.map((d) => d.data());
    assert.ok(usage.every((u) => !u.aiStudioBoardReports), "reservation released");
  });
});

// ------------------------------------------------------------------ document capture

const CERT_FIELDS = { holderName: "Pat Doe", certificationType: "EMT", category: "EMS", issuingAgency: "State EMS Office", certificationNumber: "E-123", issueDate: "11/01/2026", expirationDate: "11/01/2028" };
const SIGNIN_FIELDS = { topic: "Ladder drills", date: "2026-11-04", startTime: "18:30", endTime: "20:30", durationHours: "2", location: "Station 1", discipline: "Fire", instructors: ["Capt Lee"], attendees: [{ name: "J. Smith", idNumber: "", signed: true }], notes: "" };

async function uploaded(uid = "ff-a", departmentId = A, { hint = "", contentType = "image/png", body = PNG } = {}) {
  const started = await ai.captureCreate(db, req(uid, { departmentId, requestId: rid(), fileName: "scan.png", contentType, size: body.length, docTypeHint: hint }));
  await bucket.file(started.uploadPath).save(body, { contentType, metadata: { metadata: { uploadedBy: uid } } });
  return started;
}

describe("document capture", () => {
  it("classifies, extracts, saves corrections and files a certification card to the Certifications list", async () => {
    const started = await uploaded("chief-a");
    assert.match(started.uploadPath, new RegExp(`^parity/${A}/aiStudio/captures/DC-[^/]+/source\\.png$`));
    const fake = fakeClient([{ docType: "certification_card", confidence: "high", reason: "State card" }, { fields: CERT_FIELDS, warnings: ["Glare over the number"] }]);
    const read = await ai.captureExtract(db, req("chief-a", { departmentId: A, captureId: started.captureId }), fake);
    assert.equal(fake.calls.length, 2, "one call to classify, one to extract");
    assert.equal(fake.calls[0].messages[0].content[0].source.data, PNG.toString("base64"), "the uploaded file is what is sent");
    assert.equal(read.docType, "certification_card");
    assert.equal(read.fields.issueDate, "2026-11-01");
    assert.deepEqual(read.warnings, ["Glare over the number"]);
    const stored = (await db.doc(`departments/${A}/docCaptureRecords/${started.captureId}`).get()).data();
    assert.equal(stored.status, "review");
    assert.equal(stored.model, "claude-opus-5-5");

    // Can't read twice while filed etc.; corrections are cleaned.
    await ai.captureSave(db, req("chief-a", { departmentId: A, captureId: started.captureId, docType: "certification_card", fields: { ...read.fields, certificationNumber: "E-124", junk: "x" } }));
    const corrected = (await db.doc(`departments/${A}/docCaptureRecords/${started.captureId}`).get()).data();
    assert.equal(corrected.fields.certificationNumber, "E-124");
    assert.equal(corrected.aiFields.certificationNumber, "E-123", "the AI's reading is kept beside the corrections");
    assert.equal("junk" in corrected.fields, false);

    // A firefighter can read documents but can't file certifications.
    await expectCode(ai.captureFile(db, req("ff-a", { departmentId: A, captureId: started.captureId, docType: "certification_card", fields: corrected.fields })), "permission-denied");
    await expectCode(ai.captureFile(db, req("chief-a", { departmentId: A, captureId: started.captureId, docType: "certification_card", fields: { ...corrected.fields, expirationDate: "" } })), "invalid-argument");

    const filed = await ai.captureFile(db, req("chief-a", { departmentId: A, captureId: started.captureId, docType: "certification_card", fields: corrected.fields, target: { personName: "Doe, Pat", personnelId: "p9" } }));
    assert.equal(filed.filed.kind, "certification");
    const again = await ai.captureFile(db, req("chief-a", { departmentId: A, captureId: started.captureId, docType: "certification_card", fields: corrected.fields }));
    assert.equal(again.repeated, true);
    const certs = (await readList(db, A, "hlfd-rms-certifications")).items;
    assert.equal(certs.length, 1, "filed once");
    assert.equal(certs[0].person, "Doe, Pat");
    assert.equal(certs[0].certificationNumber, "E-124");
    assert.equal(certs[0].documentStoragePath, stored.storagePath);
    assert.deepEqual((await audits("docCaptureAuditEvents")).map((e) => e.action).sort(), ["extract", "file", "upload"]);
    await expectCode(ai.captureExtract(db, req("chief-a", { departmentId: A, captureId: started.captureId }), fakeClient({})), "failed-precondition");
    await expectCode(ai.captureDiscard(db, req("chief-a", { departmentId: A, captureId: started.captureId }), { bucket }), "failed-precondition");
  });

  it("a type chosen at upload skips classification; sign-in sheets file only once the training record exists", async () => {
    const started = await uploaded("ff-a", A, { hint: "training_signin" });
    const fake = fakeClient([{ fields: SIGNIN_FIELDS, warnings: [] }]);
    await ai.captureExtract(db, req("ff-a", { departmentId: A, captureId: started.captureId }), fake);
    assert.equal(fake.calls.length, 1);
    const fields = (await db.doc(`departments/${A}/docCaptureRecords/${started.captureId}`).get()).data().fields;
    const recordId = `TR-${started.captureId}`;
    await expectCode(ai.captureFile(db, req("ff-a", { departmentId: A, captureId: started.captureId, docType: "training_signin", fields, target: { recordId } })), "failed-precondition");
    // Someone else's record with that id doesn't count.
    await db.doc(`departments/${A}/trainingRecords/${recordId}`).set({ id: recordId, createdBy: "ff2-a" });
    await expectCode(ai.captureFile(db, req("ff-a", { departmentId: A, captureId: started.captureId, docType: "training_signin", fields, target: { recordId } })), "failed-precondition");
    await db.doc(`departments/${A}/trainingRecords/${recordId}`).set({ id: recordId, createdBy: "ff-a", status: "draft" });
    await expectCode(ai.captureFile(db, req("ff-a", { departmentId: A, captureId: started.captureId, docType: "training_signin", fields, target: { recordId: "../x" } })), "invalid-argument");
    const filed = await ai.captureFile(db, req("ff-a", { departmentId: A, captureId: started.captureId, docType: "training_signin", fields, target: { recordId } }));
    assert.deepEqual([filed.filed.kind, filed.filed.collection, filed.filed.recordId], ["training", "trainingRecords", recordId]);
  });

  it("hydrant forms file against the hydrant record the browser wrote; other kinds are kept as filed captures", async () => {
    const h = await uploaded("ff-a", A, { hint: "hydrant_test" });
    await ai.captureExtract(db, req("ff-a", { departmentId: A, captureId: h.captureId }), fakeClient([{ fields: { recordType: "flow", hydrantId: "H-12", date: "2026-11-02", time: "09:15", testedBy: "", status: "", dischargeSize: "2.5", staticPsi: "72", residualPsi: "60", pitotPsi: "30", flowGpm: "", repairNeeded: "no", notes: "" }, warnings: [] }]));
    const hFields = (await db.doc(`departments/${A}/docCaptureRecords/${h.captureId}`).get()).data().fields;
    const hydrantId = "flow-H-12-2026-11-02T15:15:00.000Z";
    await db.doc(`departments/${A}/hydrantFlowTests/${hydrantId}`).set({ hydrant_id: "H-12" });
    const filedH = await ai.captureFile(db, req("ff-a", { departmentId: A, captureId: h.captureId, docType: "hydrant_test", fields: hFields, target: { recordId: hydrantId } }));
    assert.equal(filedH.filed.collection, "hydrantFlowTests");

    const r = await uploaded("ff-a", A, { hint: "receipt" });
    await ai.captureExtract(db, req("ff-a", { departmentId: A, captureId: r.captureId }), fakeClient([{ fields: { vendor: "Hardware", date: "2026-11-03", total: "$42.10", tax: "", paymentMethod: "", purpose: "", lineItems: [] }, warnings: [] }]));
    const rFields = (await db.doc(`departments/${A}/docCaptureRecords/${r.captureId}`).get()).data().fields;
    assert.equal(rFields.total, "42.1");
    const filedR = await ai.captureFile(db, req("ff-a", { departmentId: A, captureId: r.captureId, docType: "receipt", fields: rFields }));
    assert.deepEqual([filedR.filed.kind, filedR.filed.recordId], ["note", r.captureId]);
  });

  it("refuses bad files, missing uploads and mismatched uploads; failures are marked and can be retried", async () => {
    await expectCode(ai.captureCreate(db, req("ff-a", { departmentId: A, requestId: rid(), contentType: "image/gif", size: 10 })), "invalid-argument");
    await expectCode(ai.captureCreate(db, req("ff-a", { departmentId: A, requestId: rid(), contentType: "image/png", size: 6 * 1024 * 1024 })), "invalid-argument");
    await expectCode(ai.captureCreate(db, req("ff-a", { departmentId: A, requestId: rid(), contentType: "application/pdf", size: 21 * 1024 * 1024 })), "invalid-argument");

    const missing = await ai.captureCreate(db, req("ff-a", { departmentId: A, requestId: rid(), contentType: "image/png", size: PNG.length }));
    const fake = fakeClient([]);
    await expectCode(ai.captureExtract(db, req("ff-a", { departmentId: A, captureId: missing.captureId }), fake), "failed-precondition");
    assert.equal(fake.calls.length, 0);
    assert.equal((await db.doc(`departments/${A}/docCaptureRecords/${missing.captureId}`).get()).data().status, "failed");

    await bucket.file(missing.uploadPath).save(PNG, { contentType: "application/pdf" });
    await expectCode(ai.captureExtract(db, req("ff-a", { departmentId: A, captureId: missing.captureId }), fake), "invalid-argument");
    await bucket.file(missing.uploadPath).save(PNG, { contentType: "image/png" });
    const ok = await ai.captureExtract(db, req("ff-a", { departmentId: A, captureId: missing.captureId, docType: "other" }), fakeClient([{ fields: { title: "Memo", summary: "x" }, warnings: [] }]));
    assert.equal(ok.docType, "other");
  });

  it("discard deletes the file; only the uploader or an administrator can discard", async () => {
    const started = await uploaded("ff-a");
    await expectCode(ai.captureDiscard(db, req("ff2-a", { departmentId: A, captureId: started.captureId }), { bucket }), "permission-denied");
    await ai.captureDiscard(db, req("ff-a", { departmentId: A, captureId: started.captureId }), { bucket });
    assert.equal((await bucket.file(started.uploadPath).exists())[0], false);
    const data = (await db.doc(`departments/${A}/docCaptureRecords/${started.captureId}`).get()).data();
    assert.equal(data.status, "discarded");
    assert.equal(data.fields, null);
    const other = await uploaded("ff-a");
    await ai.captureDiscard(db, req("chief-a", { departmentId: A, captureId: other.captureId }), { bucket });
  });

  it("other departments, read-only members and the demo department are refused", async () => {
    const started = await uploaded("ff-a");
    await expectCode(ai.captureExtract(db, req("chief-b", { departmentId: A, captureId: started.captureId }), fakeClient([])), "permission-denied");
    await expectCode(ai.captureExtract(db, req("chief-b", { departmentId: B, captureId: started.captureId }), fakeClient([])), "not-found");
    await expectCode(ai.captureCreate(db, req("ro-a", { departmentId: A, requestId: rid(), contentType: "image/png", size: 10 })), "permission-denied");
    await expectCode(ai.captureCreate(db, req("demo-chief", { departmentId: DEMO, requestId: rid(), contentType: "image/png", size: 10 })), "permission-denied", /demo/);
  });
});

// ------------------------------------------------------------------ incident videos

describe("incident videos", () => {
  it("lists reports, writes a script from scrubbed facts and stores the scene plan", async () => {
    await replaceListItems(db, A, "hlfd-rms-neris-fire-reports", [fireReport, medicalReport, { ...medicalReport, id: "neris-void", status: "voided" }]);
    const { reports } = await ai.videoReports(db, req("ff-a", { departmentId: A }));
    assert.deepEqual(reports.map((r) => r.id), ["neris-2", "neris-1"], "newest first, voided left out");
    assert.equal(reports[1].location, "1200 block of Main St");
    assert.deepEqual((await ai.videoReports(db, req("ff-a", { departmentId: A, search: "main" }))).reports.map((r) => r.id), ["neris-1"]);

    const fake = fakeClient(VIDEO_OUTPUT);
    const requestId = rid();
    const { videoId } = await ai.videoScript(db, req("ff-a", { departmentId: A, reportId: "neris-1", requestId }), fake);
    const sent = JSON.stringify(fake.calls[0].messages);
    for (const secret of ["John Smith", "Mary Major", "Jane Roe", "555-123-4567", "1234 Main", "burns", "39.78"]) {
      assert.ok(!sent.includes(secret), `"${secret}" must not be sent to the AI`);
    }
    assert.match(sent, /interior attack/);

    const again = await ai.videoScript(db, req("ff-a", { departmentId: A, reportId: "neris-1", requestId }), fake);
    assert.equal(again.repeated, true);
    assert.equal(fake.calls.length, 1);

    const v = (await db.doc(`departments/${A}/incidentVideoScripts/${videoId}`).get()).data();
    assert.equal(v.status, "draft");
    assert.equal(v.model, "claude-opus-5-5");
    assert.equal(v.reportNumber, "26-0042");
    assert.equal(v.script.scenes.length, 5);
    assert.deepEqual(v.scenePlan.location, { lat: 39.78172, lng: -89.65015 });
    assert.equal(v.scenePlan.units[0].arrived, 360);
    assert.equal(v.scenePlan.scenes[1].timelineSeconds, 360);
    assert.ok(!JSON.stringify(v.factsSent).includes("John Smith"));

    // Edit and approve: re-timed, reviewed, audited.
    const script = structuredClone(v.script);
    script.scenes[0].narration = Array(50).fill("word").join(" ");
    await ai.videoSave(db, req("ff2-a", { departmentId: A, videoId, script }));
    let saved = (await db.doc(`departments/${A}/incidentVideoScripts/${videoId}`).get()).data();
    assert.equal(saved.status, "draft");
    assert.equal(saved.scenePlan.scenes[0].durationSeconds, 22);
    assert.equal(saved.scenePlan.scenes[1].startSeconds, 22);
    assert.equal(saved.scenePlan.scenes[1].timelineSeconds, 360);
    await ai.videoSave(db, req("chief-a", { departmentId: A, videoId, script, approve: true }));
    saved = (await db.doc(`departments/${A}/incidentVideoScripts/${videoId}`).get()).data();
    assert.equal(saved.status, "reviewed");
    assert.equal(saved.reviewedBy, "chief-a");
    assert.deepEqual((await audits("incidentVideoAuditEvents")).map((e) => e.action).sort(), ["edit", "review", "script"]);
  });

  it("missing reports, other departments, read-only members and the demo department are refused", async () => {
    await replaceListItems(db, A, "hlfd-rms-neris-fire-reports", [fireReport]);
    await expectCode(ai.videoScript(db, req("ff-a", { departmentId: A, reportId: "nope", requestId: rid() }), fakeClient(VIDEO_OUTPUT)), "not-found");
    await expectCode(ai.videoScript(db, req("chief-b", { departmentId: B, reportId: "neris-1", requestId: rid() }), fakeClient(VIDEO_OUTPUT)), "not-found");
    await expectCode(ai.videoReports(db, req("chief-b", { departmentId: A })), "permission-denied");
    await expectCode(ai.videoReports(db, req("ro-a", { departmentId: A })), "permission-denied");
    await expectCode(ai.videoScript(db, req("demo-chief", { departmentId: DEMO, reportId: "neris-1", requestId: rid() }), fakeClient(VIDEO_OUTPUT)), "permission-denied", /demo/);
  });
});
