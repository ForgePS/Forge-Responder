// NERIS incident submission (RMS and FORGE FIELD share it), against the Firestore
// emulator with a fake NERIS: nothing leaves the machine. Synthetic data only.
// Run: npm run test:functions
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const { submitIncident, NERIS_REPORTS_LIST } = require("./lib/nerisSubmit.js");
const { clearTokenCache, nerisRequest } = require("./lib/nerisClient.js");
const { readListItems } = require("./lib/listStore.js");
const { itemDocId } = require("./lib/listItemsPlan.js");
const nerisStore = require("./lib/nerisStore.js");

const PROJECT_ID = "demo-forge-rms";
const A = "dept-a";
const B = "dept-b";
const NERIS_ID = "FD28033001";
const SANDBOX = { clientId: "00000000-0000-4000-8000-000000000001", clientSecret: "synthetic", environment: "test" };
const PRODUCTION = { ...SANDBOX, environment: "production" };
const EDITOR_A = { uid: "editor-a", token: { email: "editor-a@example.test" } };
const VIEWER_A = { uid: "viewer-a", token: { email: "viewer-a@example.test" } };
const EDITOR_B = { uid: "editor-b", token: { email: "editor-b@example.test" } };
const STAMP = "2026-12-01T12:00:00.000Z";
let db;

function json(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

/** Fake NERIS. `on.create/update/validate` override a step; every call is recorded. */
function fakeNeris(on = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const { host, pathname } = new URL(url);
    const method = options.method || "GET";
    calls.push({ host, method, path: pathname });
    if (pathname.endsWith("/token")) return json(200, { access_token: "tok", expires_in: 3600 });
    if (pathname.endsWith("/validate")) return on.validate ? on.validate() : json(200, {});
    if (method === "POST") return on.create ? on.create() : json(201, { neris_id: `${NERIS_ID}I0001`, incident_status: { status: "SUBMITTED" } });
    if (method === "PUT") return on.update ? on.update() : json(200, {});
    return json(404, {});
  };
  return {
    calls,
    request: (path, options) => nerisRequest(path, { ...options, fetchImpl }),
    creates: () => calls.filter((c) => c.method === "POST" && !c.path.endsWith("/validate") && !c.path.endsWith("/token")).length,
    updates: () => calls.filter((c) => c.method === "PUT").length,
    incidentCalls: () => calls.filter((c) => !c.path.endsWith("/token")).length,
  };
}

function syntheticReport(overrides = {}) {
  return {
    id: "NERIS-FTEST01",
    reportNumber: "NERIS-2026-F0001",
    status: "Ready for Submission",
    reviewStage: "submission",
    locked: false,
    updatedAt: STAMP,
    incidentDate: "2026-12-01",
    incidentAddress: "100 Synthetic Way, Testville, MS 38600",
    workspace: { cad: { receivedTime: "2026-12-01T10:00" }, units: [{ unitId: "E1" }], personnel: [] },
    modules: { core_mod_incident: { incident_final_type: ["PUBSERV: CITIZEN_ASSIST: LIFT_ASSIST"] } },
    ...overrides,
  };
}

const saveReports = (departmentId, reports) => db.doc(`departments/${departmentId}/lists/${NERIS_REPORTS_LIST}`).set({ items: reports });
const loadReport = async (departmentId = A, id = "NERIS-FTEST01") => (await readListItems(db, departmentId, NERIS_REPORTS_LIST)).find((r) => r.id === id);
const link = async (id = "NERIS-FTEST01") => (await nerisStore.loadConnection(db, A))?.incidentLinks?.[id];

function submit({ auth = EDITOR_A, neris, credentials = SANDBOX, ...data }) {
  return submitIncident({
    db,
    auth,
    credentials,
    request: neris.request,
    data: { departmentId: A, reportId: "NERIS-FTEST01", mode: "submit", updatedAt: STAMP, source: "field", expectedEnvironment: credentials.environment, ...data },
  });
}

async function seedDepartment(departmentId, editorUid, { checkedEnvironment = "test" } = {}) {
  await db.doc(`departments/${departmentId}/roles/nerisEditor`).set({ id: "nerisEditor", permissions: { editNerisReports: true } });
  await db.doc(`departments/${departmentId}/roles/viewer`).set({ id: "viewer", permissions: { viewNerisReports: true } });
  await db.doc(`departments/${departmentId}/users/${editorUid}`).set({ uid: editorUid, status: "active", roleIds: ["nerisEditor"] });
  await db.doc(`departments/${departmentId}/profile/main`).set({ timezone: "America/Chicago", stateId: "MS" });
  await db.doc(`departments/${departmentId}/integrations/neris`).set({ nerisId: NERIS_ID, status: "connected", checkedEnvironment });
}

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
  delete process.env.NERIS_API_BASE_URL;
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID });
  db = admin.firestore();
});

after(async () => {
  await Promise.all(admin.apps.map((app) => app.delete()));
});

beforeEach(async () => {
  clearTokenCache();
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
  await seedDepartment(A, EDITOR_A.uid);
  await seedDepartment(B, EDITOR_B.uid);
  await db.doc(`departments/${A}/users/${VIEWER_A.uid}`).set({ uid: VIEWER_A.uid, status: "active", roleIds: ["viewer"] });
  await saveReports(A, [syntheticReport()]);
  await saveReports(B, [syntheticReport({ id: "NERIS-BONLY", reportNumber: "NERIS-2026-B0001" })]);
});

describe("NERIS submission: who may send", () => {
  it("refuses a member of another department (tenant isolation) before touching NERIS", async () => {
    const neris = fakeNeris();
    await assert.rejects(submit({ auth: EDITOR_B, neris }), { code: "permission-denied" });
    assert.equal(neris.calls.length, 0);
  });

  it("can't reach another department's report through its own department", async () => {
    const neris = fakeNeris();
    await assert.rejects(submit({ reportId: "NERIS-BONLY", neris }), { code: "not-found" });
    assert.equal(neris.calls.length, 0);
    assert.equal((await loadReport(B, "NERIS-BONLY")).status, "Ready for Submission");
  });

  it("refuses members without the edit permission (no new grants)", async () => {
    const neris = fakeNeris();
    await assert.rejects(submit({ auth: VIEWER_A, neris }), { code: "permission-denied" });
    await assert.rejects(submit({ auth: null, neris }), { code: "unauthenticated" });
    assert.equal(neris.calls.length, 0);
  });

  it("refuses when NERIS isn't in the department's plan", async () => {
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    const neris = fakeNeris();
    await assert.rejects(submit({ neris }), { code: "permission-denied" });
    assert.equal(neris.calls.length, 0);
  });
});

describe("NERIS submission: what may be sent", () => {
  it("refuses a report that isn't approved", async () => {
    for (const status of ["Draft", "In Progress", "Needs Review", "Returned", "Submitted"]) {
      await saveReports(A, [syntheticReport({ status })]);
      const neris = fakeNeris();
      await assert.rejects(submit({ neris }), { code: "failed-precondition", message: /approved/ }, status);
      assert.equal(neris.calls.length, 0, status);
    }
  });

  it("never creates a second incident when an approved correction lost its canonical link", async () => {
    await saveReports(A, [syntheticReport({ nerisSubmission: { nerisIncidentId: "previous-incident" } })]);
    const neris = fakeNeris();
    await assert.rejects(submit({ neris }), { code: "failed-precondition", message: /no confirmed incident link/ });
    assert.equal(neris.calls.length, 0);
    await saveReports(A, [syntheticReport({ submissionMethod: "manual-neris-portal" })]);
    await assert.rejects(submit({ neris }), { code: "failed-precondition", message: /no confirmed incident link/ });
    assert.equal(neris.calls.length, 0);
  });

  it("an incomplete approved report stops at FORGE's checks, before NERIS", async () => {
    await saveReports(A, [syntheticReport({ modules: { core_mod_incident: {} } })]);
    const neris = fakeNeris();
    const result = await submit({ neris });
    assert.equal(result.ok, false);
    assert.equal(result.stage, "forge");
    assert.ok(result.problems.some((p) => /incident type/.test(p)));
    assert.equal(neris.calls.length, 0);
    assert.equal((await loadReport()).status, "Ready for Submission");
  });

  it("refuses a stale copy, and a send without the version stamp", async () => {
    const neris = fakeNeris();
    await assert.rejects(submit({ neris, updatedAt: "2026-11-30T00:00:00.000Z" }), { code: "failed-precondition" });
    await assert.rejects(submit({ neris, updatedAt: "" }), { code: "failed-precondition" });
    await saveReports(A, [syntheticReport({ updatedAt: "" })]);
    await assert.rejects(submit({ neris, updatedAt: "" }), { code: "failed-precondition" });
    assert.equal(neris.calls.length, 0);
  });

  it("'Check with NERIS' validates only: nothing created, report unchanged", async () => {
    const neris = fakeNeris();
    const result = await submit({ neris, mode: "validate" });
    assert.equal(result.ok, true);
    assert.equal(result.validated, true);
    assert.equal(neris.creates(), 0);
    assert.equal((await loadReport()).status, "Ready for Submission");
    assert.equal(await link(), undefined);
  });
});

describe("NERIS submission: sending", () => {
  it("sends to the sandbox, then the server marks the report submitted and audits it", async () => {
    const neris = fakeNeris();
    const result = await submit({ neris });
    assert.equal(result.ok, true);
    assert.equal(result.action, "create");
    assert.equal(result.reportRecorded, true);
    assert.equal(result.submission.environment, "test");
    assert.ok(neris.calls.every((c) => c.host === "api-test.neris.fsri.org"), "sandbox only");
    assert.equal(neris.creates(), 1);

    const report = await loadReport();
    assert.equal(report.status, "Submitted");
    assert.equal(report.locked, true);
    assert.equal(report.submissionMethod, "neris-api");
    assert.equal(report.nerisSubmission.nerisIncidentId, `${NERIS_ID}I0001`);
    assert.equal(report.nerisSubmission.environment, "test");
    assert.equal(report.modules.core_mod_incident.incident_neris_id, `${NERIS_ID}I0001`);
    assert.deepEqual(result.submission.reportPatch.status, "Submitted");

    const saved = await link();
    assert.equal(saved.nerisIncidentId, `${NERIS_ID}I0001`);
    assert.equal(saved.environment, "test");
    assert.equal(saved.lastSource, "field");
    assert.equal(saved.pending, undefined, "claim released");

    const logs = (await db.collection(`departments/${A}/auditLogs`).get()).docs.map((d) => d.data());
    const created = logs.find((l) => l.action === "neris.incident-created");
    assert.equal(created.recordId, "NERIS-FTEST01");
    assert.match(created.summary, /test sandbox/);
    assert.match(created.summary, /FORGE FIELD/);
  });

  it("sends to production only when FORGE is set to production and the connection was checked there", async () => {
    await db.doc(`departments/${A}/integrations/neris`).set({ checkedEnvironment: "production" }, { merge: true });
    const neris = fakeNeris();
    const result = await submit({ neris, credentials: PRODUCTION });
    assert.equal(result.ok, true);
    assert.ok(neris.calls.every((c) => c.host === "api.neris.fsri.org"));
    assert.equal((await loadReport()).nerisSubmission.environment, "production");
  });

  it("refuses when the connection was checked against the other environment", async () => {
    const neris = fakeNeris();
    await assert.rejects(submit({ neris, credentials: PRODUCTION }), { code: "failed-precondition", message: /test the connection again/ });
    assert.equal(neris.calls.length, 0);
  });

  it("refuses a Field submission when the displayed environment and server destination differ", async () => {
    await db.doc(`departments/${A}/integrations/neris`).set({ checkedEnvironment: "production" }, { merge: true });
    const neris = fakeNeris();
    await assert.rejects(submit({ neris, credentials: PRODUCTION, expectedEnvironment: "test" }), { code: "failed-precondition", message: /destination changed/ });
    assert.equal(neris.calls.length, 0);
  });

  it("refuses live submission without a successful production connection check", async () => {
    await db.doc(`departments/${A}/integrations/neris`).set({ checkedEnvironment: "", status: "connected" }, { merge: true });
    const neris = fakeNeris();
    await assert.rejects(submit({ neris, credentials: PRODUCTION }), { code: "failed-precondition" });
    assert.equal(neris.calls.length, 0);
  });

  it("refuses if the department's entity changes during validation", async () => {
    const neris = fakeNeris({ validate: async () => {
      await db.doc(`departments/${A}/integrations/neris`).set({ nerisId: "FD28033002" }, { merge: true });
      return json(200, {});
    } });
    await assert.rejects(submit({ neris }), { code: "failed-precondition", message: /connection changed/ });
    assert.equal(neris.creates(), 0);
  });

  it("never sends a sandbox incident's correction to production", async () => {
    await submit({ neris: fakeNeris() });
    await saveReports(A, [{ ...(await loadReport()), status: "Ready for Submission", locked: false, updatedAt: "2026-12-02T00:00:00.000Z" }]);
    await db.doc(`departments/${A}/integrations/neris`).set({ checkedEnvironment: "production" }, { merge: true });
    const neris = fakeNeris();
    await assert.rejects(submit({ neris, credentials: PRODUCTION, updatedAt: "2026-12-02T00:00:00.000Z" }), { code: "failed-precondition", message: /test sandbox/ });
    assert.equal(neris.creates() + neris.updates(), 0);
  });

  it("a repeat click after success doesn't send again", async () => {
    const neris = fakeNeris();
    await submit({ neris });
    await assert.rejects(submit({ neris }), { code: "failed-precondition" });
    assert.equal(neris.creates(), 1);
    assert.equal(neris.updates(), 0);
  });

  it("two sends at once (two taps, or phone and RMS) create one NERIS incident", async () => {
    const neris = fakeNeris();
    const results = await Promise.allSettled([submit({ neris }), submit({ neris, source: "rms" })]);
    assert.equal(results.filter((r) => r.status === "fulfilled" && r.value.ok).length, 1);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
    assert.equal(neris.creates(), 1);
    assert.equal(neris.updates(), 0);
  });

  it("a correction (unlocked, re-approved) updates the same incident", async () => {
    await submit({ neris: fakeNeris() });
    const NEXT = "2026-12-03T00:00:00.000Z";
    await saveReports(A, [{ ...(await loadReport()), status: "Approved", locked: true, updatedAt: NEXT }]);
    const neris = fakeNeris();
    const result = await submit({ neris, updatedAt: NEXT });
    assert.equal(result.action, "update");
    assert.equal(neris.creates(), 0);
    assert.equal(neris.updates(), 1);
    assert.equal((await link()).submissions, 2);
    assert.equal((await loadReport()).nerisSubmission.history.length, 2);
  });

  it("works for lists stored one record per item", async () => {
    await db.doc(`departments/${A}/lists/${NERIS_REPORTS_LIST}`).set({ storage: "items" });
    const report = syntheticReport();
    await db.doc(`departments/${A}/lists/${NERIS_REPORTS_LIST}/items/${itemDocId(report.id)}`).set({ ...report, _order: 1024 });
    const result = await submit({ neris: fakeNeris() });
    assert.equal(result.reportRecorded, true);
    const stored = (await db.doc(`departments/${A}/lists/${NERIS_REPORTS_LIST}/items/${itemDocId(report.id)}`).get()).data();
    assert.equal(stored.status, "Submitted");
    assert.equal(stored._order, 1024, "list order kept");
  });
});

describe("NERIS submission: failures never mark the report submitted", () => {
  it("NERIS refuses (422): problems shown, report unchanged, can be sent again after fixing", async () => {
    const refusing = fakeNeris({ create: () => json(422, { detail: [{ loc: ["body", "base"], msg: "bad value" }] }) });
    const result = await submit({ neris: refusing });
    assert.equal(result.ok, false);
    assert.equal(result.stage, "neris");
    assert.equal((await loadReport()).status, "Ready for Submission");
    assert.equal((await link())?.pending, undefined, "claim released");
    const retry = await submit({ neris: fakeNeris() });
    assert.equal(retry.ok, true);
  });

  it("NERIS validate refusal stops before anything is created", async () => {
    const neris = fakeNeris({ validate: () => json(422, { detail: "invalid" }) });
    const result = await submit({ neris });
    assert.equal(result.ok, false);
    assert.equal(neris.creates(), 0);
    assert.equal(await link(), undefined);
  });

  for (const [label, create] of [
    ["NERIS 503", () => json(503, {})],
    ["no incident ID back", () => json(201, {})],
    ["connection lost mid-send", () => { throw new TypeError("network down"); }],
  ]) {
    it(`unknown outcome (${label}): not marked, and blocked until support checks NERIS`, async () => {
      const neris = fakeNeris({ create });
      await assert.rejects(submit({ neris }), { code: "unavailable" });
      assert.equal((await loadReport()).status, "Ready for Submission");
      assert.ok((await link()).unconfirmed, "flagged for support");
      const again = fakeNeris();
      await assert.rejects(submit({ neris: again }), { code: "failed-precondition", message: /support/ });
      assert.equal(again.creates(), 0, "no second create");
      const logs = (await db.collection(`departments/${A}/auditLogs`).get()).docs.map((d) => d.data().action);
      assert.ok(logs.includes("neris.incident-unconfirmed"));
    });
  }

  it("a claim left by a crashed send is treated as unknown, not retried", async () => {
    await db.doc(`departments/${A}/integrations/neris`).set({
      incidentLinks: { "NERIS-FTEST01": { pending: { at: new Date(Date.now() - nerisStore.PENDING_LEASE_MS - 1000).toISOString() } } },
    }, { merge: true });
    const neris = fakeNeris();
    await assert.rejects(submit({ neris }), { code: "failed-precondition", message: /support/ });
    assert.equal(neris.creates(), 0);
  });

  it("report edited while NERIS was receiving it: link kept, report not marked", async () => {
    const neris = fakeNeris({
      create: async () => {
        await saveReports(A, [syntheticReport({ updatedAt: "2026-12-04T00:00:00.000Z" })]);
        return json(201, { neris_id: `${NERIS_ID}I0002` });
      },
    });
    const result = await submit({ neris });
    assert.equal(result.ok, true);
    assert.equal(result.reportRecorded, false);
    assert.match(result.notice, /correction/);
    assert.equal((await loadReport()).status, "Ready for Submission");
    assert.equal((await link()).nerisIncidentId, `${NERIS_ID}I0002`, "next send is a correction, not a duplicate");
  });

  it("the demo department can't be sent by its public sign-in", async () => {
    await seedDepartment("forge-demo", EDITOR_A.uid);
    const neris = fakeNeris();
    await assert.rejects(submit({ neris, departmentId: "forge-demo" }), { code: "permission-denied" });
    assert.equal(neris.calls.length, 0);
  });
});
