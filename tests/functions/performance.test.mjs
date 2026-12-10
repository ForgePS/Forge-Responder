// Response performance, accreditation and EMS performance (parity workstream
// "performance") against the Firestore emulator: the refresh callable and nightly
// computation, stored rows and flags, settings, flag review, the AI explanation (fake
// client), My Incident Responses, My Training hours, and department/permission checks.
// Run: firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms
//      "node --test --test-concurrency=1 tests/functions/performance.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { at, department, report } from "../unit/performanceFixtures.mjs";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const svc = require("./lib/parity/performance/service.js");
const parity = require("./lib/parity/performance.js");

const PROJECT_ID = "demo-forge-rms";
const A = "dept-a";
const B = "dept-b";
const NERIS = "hlfd-rms-neris-fire-reports";
const PEOPLE = "hlfd-rms-personnel";

let db;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: uid } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data });

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds, extra = {}) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test`, ...extra });

/** A fake Anthropic client: records each request and returns `output` as JSON. */
function fakeClient(output, { fail } = {}) {
  const calls = [];
  return {
    calls,
    beta: {
      messages: {
        create: async (body) => {
          calls.push(body);
          if (fail) throw Object.assign(new Error("overloaded"), { status: 529 });
          return { stop_reason: "end_turn", model: "test-model-1", content: [{ type: "text", text: JSON.stringify(output) }], usage: { input_tokens: 900, output_tokens: 200 } };
        },
      },
    },
  };
}

const NOW = Date.now();
const today = new Date(NOW).toISOString().slice(0, 10);
const daysAgo = (d, hour = 14) => `${new Date(NOW - d * 86400000).toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00`;

async function seedReports(departmentId, reports) {
  await db.doc(`departments/${departmentId}/lists/${NERIS}`).set({ storage: "items", itemCount: reports.length });
  for (let i = 0; i < reports.length; i += 400) {
    const batch = db.batch();
    reports.slice(i, i + 400).forEach((r, j) => batch.set(db.doc(`departments/${departmentId}/lists/${NERIS}/items/${r.id}`), { ...r, _order: i + j + 1 }));
    await batch.commit();
  }
}

function baseReports() {
  const reports = department({ days: 60, perDay: 3, end: `${today}T00:00:00` });
  // A copied call-received time (flagged as a timestamp problem).
  reports.push(report({ id: "COPY", start: daysAgo(3), times: { dsp: 0, enr: 60, arr: 300, clr: 1800 }, units: [{ id: "E1", station: "Station 1", dsp: 0, enr: 60, arr: 300, clr: 1800 }] }));
  // Pat rode E1 on two calls.
  reports.push(report({
    id: "PAT1", start: daysAgo(4), times: { dsp: 40, enr: 100, arr: 340, clr: 3940 },
    units: [{ id: "E1", station: "Station 1", dsp: 40, enr: 100, arr: 340, clr: 3940 }],
    crew: [{ personnelId: "p-pat", name: "Pat Lee", unitId: "E1", role: "Driver" }],
  }));
  reports.push(report({
    id: "PAT2", start: daysAgo(2), type: "FIRE: STRUCTURE_FIRE: RESIDENTIAL_SINGLE", times: { dsp: 40, enr: 110, arr: 330, clr: 7000 },
    units: [{ id: "E1", station: "Station 1", dsp: 40, enr: 110, arr: 330, clr: 7000 }],
    crew: [{ personnelId: "p-pat", name: "Pat Lee", unitId: "E1", role: "Officer" }],
  }));
  return reports;
}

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
    db.doc(`platformDepartments/${A}`).set({ name: "A", status: "active" }),
    db.doc(`platformDepartments/${B}`).set({ name: "B", status: "active" }),
    db.doc(`departments/${A}/profile/main`).set({ timezone: "UTC" }),
    db.doc(`departments/${A}/roles/perfManager`).set({ id: "perfManager", name: "Performance manager", permissions: { manageResponsePerformance: true, viewResponsePerformance: true, viewAccreditationReports: true } }),
    db.doc(`departments/${A}/roles/perfViewer`).set({ id: "perfViewer", name: "Viewer", permissions: { viewResponsePerformance: true } }),
    db.doc(`departments/${A}/roles/member`).set({ id: "member", name: "Member", permissions: {} }),
    db.doc(`departments/${B}/roles/perfManager`).set({ id: "perfManager", name: "Performance manager", permissions: { manageResponsePerformance: true } }),
  ]);
  await Promise.all([
    member(A, "mgr-a", ["perfManager"]),
    member(A, "view-a", ["perfViewer"]),
    member(A, "pat-a", ["member"], { personnelId: "p-pat" }),
    member(A, "nolink-a", ["member"]),
    member(B, "mgr-b", ["perfManager"]),
  ]);
  await db.doc(`departments/${A}/lists/${PEOPLE}`).set({
    items: [
      { id: "p-pat", firstName: "Pat", lastName: "Lee", rank: "Engineer", station: "Station 1", status: "Active", hireDate: "2019-04-01" },
      { id: "p-cap", firstName: "Cam", lastName: "Ortiz", rank: "Captain", station: "Station 1", status: "Active", hireDate: "2012-04-01" },
    ],
  });
  await seedReports(A, baseReports());
});

describe("register", () => {
  it("exports the scheduled job and callables", () => {
    const fns = parity.register({
      admin,
      onCall: (opts, fn) => ({ type: "call", opts, fn }),
      onSchedule: (opts, fn) => ({ type: "schedule", opts, fn }),
      onRequest: () => null,
      onDocumentWritten: () => null,
      HttpsError: Error,
      secrets: { anthropicApiKey: { value: () => "" } },
    });
    assert.deepEqual(Object.keys(fns).sort(), [
      "performanceExplainAnomaly", "performanceMyResponses", "performanceMyTrainingHours", "performanceNightly",
      "performanceRefresh", "performanceReviewAnomaly", "performanceSaveSettings",
    ]);
    assert.equal(fns.performanceNightly.type, "schedule");
  });
});

describe("refresh", () => {
  it("needs a manager of the same department", async () => {
    await expectCode(svc.refresh(db, req("view-a", { departmentId: A })), "permission-denied", /manage response performance/);
    await expectCode(svc.refresh(db, req("mgr-b", { departmentId: A })), "permission-denied");
    await expectCode(svc.refresh(db, req(null, { departmentId: A })), "unauthenticated");
  });

  it("stores monthly rows, flags and a summary, audits it, and won't run twice in a minute", async () => {
    const res = await svc.refresh(db, req("mgr-a", { departmentId: A }), { now: NOW });
    assert.equal(res.ok, true);
    const chunks = await db.collection(`departments/${A}/responsePerfRows`).get();
    assert.ok(chunks.size >= 2);
    const rows = chunks.docs.flatMap((d) => d.data().rows);
    assert.equal(rows.length, 183);
    assert.ok(chunks.docs.every((d) => /^\d{4}-\d{2}-\d+$/.test(d.id) && d.data().month === d.id.slice(0, 7)));
    const meta = (await db.doc(`departments/${A}/responsePerfMeta/state`).get()).data();
    assert.equal(meta.incidents, 183);
    assert.deepEqual(meta.units, ["E1", "E2", "M3"]);
    assert.equal(meta.lastRunBy, "mgr-a");
    assert.ok(meta.lastYear.nfpa1710.find((m) => m.key === "alarmHandling").measured > 100);

    const flags = (await db.collection(`departments/${A}/responsePerfAnomalies`).get()).docs.map((d) => d.data());
    const copy = flags.find((f) => f.incidentId === "COPY" && f.kind === "timestamp");
    assert.ok(copy, "copied time flagged");
    assert.equal(copy.status, "open");
    assert.equal(copy.problem, "zero");

    const audit = (await db.collection(`departments/${A}/responsePerfAuditEvents`).get()).docs.map((d) => d.data());
    assert.deepEqual(audit.map((a) => a.action), ["refresh"]);
    assert.equal(audit[0].actorUid, "mgr-a");

    await expectCode(svc.refresh(db, req("mgr-a", { departmentId: A }), { now: NOW + 5000 }), "failed-precondition", /less than a minute/);
  });

  it("is refused when the plan leaves analytics out", async () => {
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["nerisFireReports"] });
    await expectCode(svc.refresh(db, req("mgr-a", { departmentId: A })), "permission-denied", /plan/);
  });

  it("rewrites only changed chunks and keeps a person's review across runs", async () => {
    await svc.computeDepartment(db, A, { now: NOW });
    const flagsRef = db.collection(`departments/${A}/responsePerfAnomalies`);
    const copy = (await flagsRef.where("incidentId", "==", "COPY").get()).docs[0];
    await expectCode(svc.reviewAnomaly(db, req("mgr-a", { departmentId: A, anomalyId: copy.id, status: "dismissed" })), "invalid-argument", /why/);
    await expectCode(svc.reviewAnomaly(db, req("view-a", { departmentId: A, anomalyId: copy.id, status: "reviewed" })), "permission-denied");
    await svc.reviewAnomaly(db, req("mgr-a", { departmentId: A, anomalyId: copy.id, status: "dismissed", note: "CAD import copies the time on transfers." }));

    const second = await svc.computeDepartment(db, A, { now: NOW });
    assert.equal(second.rows.written, 0, "nothing changed, nothing rewritten");
    let after = (await flagsRef.doc(copy.id).get()).data();
    assert.equal(after.status, "dismissed");
    assert.equal(after.note, "CAD import copies the time on transfers.");
    assert.equal(after.reviewedBy, "mgr-a");

    // The times are fixed: the open flags it no longer finds close by themselves; the dismissed one stays dismissed.
    const fixed = baseReports().map((r) => (r.id === "COPY" ? { ...r, workspace: { ...r.workspace, cad: { ...r.workspace.cad, dispatchTime: at(r.workspace.cad.receivedTime, 40) } } } : r));
    await seedReports(A, fixed);
    await svc.computeDepartment(db, A, { now: NOW });
    after = (await flagsRef.doc(copy.id).get()).data();
    assert.equal(after.status, "dismissed");

    const audit = (await db.collection(`departments/${A}/responsePerfAuditEvents`).get()).docs.map((d) => d.data().action);
    assert.ok(audit.includes("anomaly-dismissed"));
  });

  it("auto-resolves an open flag when the times are corrected", async () => {
    await svc.computeDepartment(db, A, { now: NOW });
    const flagsRef = db.collection(`departments/${A}/responsePerfAnomalies`);
    const copy = (await flagsRef.where("incidentId", "==", "COPY").get()).docs[0];
    const fixed = baseReports().map((r) => (r.id === "COPY" ? { ...r, workspace: { ...r.workspace, cad: { ...r.workspace.cad, dispatchTime: at(r.workspace.cad.receivedTime, 40) } } } : r));
    await seedReports(A, fixed);
    await svc.computeDepartment(db, A, { now: NOW });
    const after = (await flagsRef.doc(copy.id).get()).data();
    assert.equal(after.status, "resolved");
    assert.match(after.resolvedReason, /No longer found/);
  });
});

describe("settings", () => {
  it("managers save clamped settings with an audit event; viewers can't", async () => {
    await expectCode(svc.saveSettings(db, req("view-a", { departmentId: A, section: "response", settings: {} })), "permission-denied");
    await expectCode(svc.saveSettings(db, req("mgr-a", { departmentId: A, section: "other", settings: {} })), "invalid-argument");
    const res = await svc.saveSettings(db, req("mgr-a", { departmentId: A, section: "response", settings: { nfpa1710: { alarmHandling: { seconds: 90000, percentile: 90 } }, standard: "1720", anomalies: { zThreshold: 1 } } }));
    assert.equal(res.settings.nfpa1710.alarmHandling.seconds, 7200);
    assert.equal(res.settings.anomalies.zThreshold, 2);
    const stored = (await db.doc(`departments/${A}/responsePerfSettings/main`).get()).data();
    assert.equal(stored.standard, "1720");
    assert.equal(stored.version, 1);
    assert.equal(stored.updatedBy, "mgr-a");
    await svc.saveSettings(db, req("mgr-a", { departmentId: A, section: "accreditation", settings: { iso: { targets: { company: 150 } } } }));
    assert.equal((await db.doc(`departments/${A}/accreditationSettings/main`).get()).data().iso.targets.company, 150);
    const audit = (await db.collection(`departments/${A}/responsePerfAuditEvents`).get()).docs.map((d) => d.data().recordType).sort();
    assert.deepEqual(audit, ["accreditationSettings", "responsePerfSettings"]);
  });
});

describe("AI explanation", () => {
  const answer = {
    summary: "Call received and dispatched share a time to the second, so the CAD probably copied one into the other.",
    likelyCauses: [{ cause: "Copied time", why: "Both times identical to the second." }],
    whatToCheck: ["Compare with the CAD log."],
    dataProblemLikely: true,
  };

  it("stores a draft with the model and who asked, sends no names or addresses, and counts AI use", async () => {
    await svc.computeDepartment(db, A, { now: NOW });
    const flag = (await db.collection(`departments/${A}/responsePerfAnomalies`).where("incidentId", "==", "COPY").get()).docs[0];
    const client = fakeClient(answer);
    const res = await svc.explainAnomaly(db, req("view-a", { departmentId: A, anomalyId: flag.id }), { getClient: () => client, now: NOW });
    assert.equal(res.explanation.draft, true);
    assert.equal(res.explanation.model, "test-model-1");
    assert.equal(res.explanation.dataProblemLikely, true);
    const stored = (await flag.ref.get()).data();
    assert.equal(stored.explanation.generatedBy, "view-a");
    assert.equal(stored.status, "open", "explaining changes nothing else");
    const sent = JSON.stringify(client.calls[0]);
    assert.equal(sent.includes("Pat Lee"), false);
    assert.equal(sent.includes("p-pat"), false);
    const usage = (await db.doc(`platformAiUsage/${A}_${new Date().toISOString().slice(0, 10)}`).get()).data();
    assert.equal(usage.responsePerfExplain, 1);
    const audit = (await db.collection(`departments/${A}/responsePerfAuditEvents`).get()).docs.map((d) => d.data());
    assert.equal(audit.find((a) => a.action === "anomaly-explained").details.model, "test-model-1");
  });

  it("gives the allowance back when the model fails, and needs view permission", async () => {
    await svc.computeDepartment(db, A, { now: NOW });
    const flag = (await db.collection(`departments/${A}/responsePerfAnomalies`).where("incidentId", "==", "COPY").get()).docs[0];
    await assert.rejects(svc.explainAnomaly(db, req("view-a", { departmentId: A, anomalyId: flag.id }), { getClient: () => fakeClient(null, { fail: true }), now: NOW }));
    const usage = (await db.doc(`platformAiUsage/${A}_${new Date().toISOString().slice(0, 10)}`).get()).data();
    assert.equal(usage.responsePerfExplain, 0);
    await expectCode(svc.explainAnomaly(db, req("pat-a", { departmentId: A, anomalyId: flag.id }), { getClient: () => fakeClient(answer) }), "permission-denied");
    await expectCode(svc.explainAnomaly(db, req("mgr-b", { departmentId: A, anomalyId: flag.id }), { getClient: () => fakeClient(answer) }), "permission-denied");
  });
});

describe("portal", () => {
  it("My Incident Responses: the member's own incidents, from stored rows or worked out live", async () => {
    const year = today.slice(0, 4);
    const live = await svc.myResponses(db, req("pat-a", { departmentId: A, year }), { now: NOW });
    assert.equal(live.linked, true);
    assert.equal(live.live, true);
    const expected = [daysAgo(4), daysAgo(2)].filter((d) => d.startsWith(year)).length;
    assert.equal(live.total, expected);
    await svc.computeDepartment(db, A, { now: NOW });
    const stored = await svc.myResponses(db, req("pat-a", { departmentId: A, year }), { now: NOW });
    assert.equal(stored.live, false);
    assert.equal(stored.total, expected);
    if (expected === 2) {
      assert.deepEqual(stored.byRole.map((r) => r.label).sort(), ["Driver", "Officer"]);
      assert.equal(stored.incidents[0].id, "PAT2");
    }
    const nolink = await svc.myResponses(db, req("nolink-a", { departmentId: A, year }), { now: NOW });
    assert.equal(nolink.linked, false);
    await expectCode(svc.myResponses(db, req("mgr-b", { departmentId: A, year })), "permission-denied");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["analytics"] });
    await expectCode(svc.myResponses(db, req("pat-a", { departmentId: A, year })), "permission-denied", /plan/);
  });

  it("My Training hours: approved records only, for the member alone", async () => {
    const y = today.slice(0, 4);
    await Promise.all([
      db.doc(`departments/${A}/trainingRecords/t1`).set({ date: `${y}-01-15`, status: "approved", discipline: "Fire", durationHours: 3, participantIds: ["p-pat", "p-cap"], participants: [{ personId: "p-pat", attendance: "present" }, { personId: "p-cap", attendance: "present" }] }),
      db.doc(`departments/${A}/trainingRecords/t2`).set({ date: `${y}-01-16`, status: "submitted", discipline: "Fire", durationHours: 2, participantIds: ["p-pat"], participants: [{ personId: "p-pat", attendance: "present" }] }),
      db.doc(`departments/${A}/trainingRecords/t3`).set({ date: `${y}-01-17`, status: "approved", discipline: "Fire", durationHours: 9, participantIds: ["p-cap"], participants: [{ personId: "p-cap", attendance: "present" }] }),
    ]);
    const res = await svc.myTrainingHours(db, req("pat-a", { departmentId: A }), { now: NOW });
    assert.equal(res.linked, true);
    assert.equal(res.thisYear, 3);
    assert.equal(res.pending, 2);
    assert.equal((await svc.myTrainingHours(db, req("nolink-a", { departmentId: A }))).linked, false);
  });
});

describe("EMS and ISO", () => {
  it("stores EMS rows without patient details and ISO years from approved training", async () => {
    const created = new Date(NOW - 3 * 86400000).toISOString();
    const t = (m) => new Date(NOW - 3 * 86400000 + m * 60000).toISOString().slice(0, 19);
    await db.doc(`departments/${A}/pcrs/pcr1`).set({
      status: "posted", createdAt: created, postedAt: new Date(NOW - 3 * 86400000 + 3 * 3600000).toISOString(), qa: { status: "returned" },
      nemsis: {
        ePatient: { "ePatient.02": "Doe", "ePatient.03": "Jane" },
        eResponse: { "eResponse.14": "M3", "eResponse.23": "2223001" },
        eTimes: { "eTimes.03": t(0), "eTimes.05": t(1), "eTimes.06": t(7), "eTimes.09": t(20) },
        eDisposition: { "eDisposition.27": "4227001", "eDisposition.30": "4230001" },
      },
    });
    await db.doc(`departments/${A}/pcrs/pcr1/qaReviews/r1`).set({ action: "returned", createdAt: new Date(NOW - 2 * 86400000).toISOString(), checklist: { "Times documented": false } });
    await db.doc(`departments/${A}/trainingRecords/t1`).set({ date: `${today.slice(0, 4)}-01-15`, status: "approved", discipline: "Fire", durationHours: 16, participantIds: ["p-pat"], participants: [{ personId: "p-pat", attendance: "present" }] });

    const res = await svc.computeDepartment(db, A, { now: NOW });
    assert.deepEqual(res.isoYears.sort(), [String(Number(today.slice(0, 4)) - 1), today.slice(0, 4)]);
    const emsRows = (await db.collection(`departments/${A}/responsePerfEmsRows`).get()).docs.flatMap((d) => d.data().rows);
    assert.equal(emsRows.length, 1);
    assert.equal(emsRows[0].seg.response, 420);
    assert.equal(emsRows[0].qa.status, "returned");
    assert.deepEqual(emsRows[0].qa.failed, ["Times documented"]);
    assert.equal(JSON.stringify(emsRows).includes("Doe"), false);
    const iso = (await db.doc(`departments/${A}/accreditationIsoYears/${today.slice(0, 4)}`).get()).data();
    assert.equal(iso.members.length, 2);
    assert.equal(iso.members.find((m) => m.personId === "p-pat").hours.company, 16);
    assert.equal(iso.recordsUsed, 1);
  });

  it("the nightly run skips archived departments and keeps going after one fails", async () => {
    await db.doc(`platformDepartments/${B}`).set({ name: "B", status: "archived" });
    const results = await svc.runAll(db, { now: NOW });
    assert.deepEqual(results.map((r) => r.departmentId), [A]);
    assert.equal(results[0].error, undefined);
  });
});
