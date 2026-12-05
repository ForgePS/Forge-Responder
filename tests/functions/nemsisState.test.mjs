// State NEMSIS submission end to end, against the Firestore and Storage emulators and a local stand-in state
// server (tests/fixtures/nemsisWsStub.mjs). Nothing real is contacted; credentials use the in-memory secret store.
// Run: npm run test:functions
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startNemsisWsStub } from "../fixtures/nemsisWsStub.mjs";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const profiles = require("./lib/nemsisStateProfiles.js");
const store = require("./lib/nemsisStateStore.js");
const worker = require("./lib/nemsisStateWorker.js");
const callables = require("./lib/nemsisStateCallables.js");
const pcrCheck = require("./lib/nemsis/pcrCheck.js");
const { createNemsisWsClient } = require("./lib/nemsisWsClient.js");
const { memorySecretStore } = require("./lib/secretStore.js");
const subs = require("./lib/nemsisSubmissions.js");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TAC = path.join(ROOT, "tests", "fixtures", "nemsis", "tac-2026-pretesting");
const FIXTURE = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const D = "dept-a";
const ONBOARDING = "https://onboarding.state.example.gov/nemsisWs";

// A state rule every report breaks, so the test can see state Schematron running in the check.
const ALWAYS_FAILS_SCH = `<?xml version="1.0" encoding="UTF-8"?>
<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron" queryBinding="xslt2" id="EMSDataSet" schemaVersion="3.5.1.test">
  <sch:title>Test state rules</sch:title>
  <sch:ns prefix="nem" uri="http://www.nemsis.org"/>
  <sch:pattern id="test_state">
    <sch:rule context="nem:PatientCareReport">
      <sch:assert id="test_state_error" role="[ERROR]" test="false()">Test state rule: always reported.</sch:assert>
    </sch:rule>
  </sch:pattern>
</sch:schema>`;

let db;
let bucket;
let stub;
let secrets;

// The real client, pointed at the local stub (the profile's address is a public HTTPS placeholder).
const clientFactory = (options) => createNemsisWsClient({ ...options, endpoint: stub.url, allowedEndpoints: [stub.url], checkTarget: async () => {}, timeoutMs: 3000 });
const deps = () => ({ secrets, clientFactory });

async function useStub(options = {}) {
  if (stub) await stub.close();
  stub = await startNemsisWsStub(options);
}

async function loadProfile({ schematron = [{ fileName: "state.sch", text: ALWAYS_FAILS_SCH }] } = {}) {
  const version = await profiles.saveProfileVersion(db, bucket, {
    stateCode: "10",
    name: "Test State",
    deadlineDays: 14,
    endpoints: { onboarding: ONBOARDING },
    schematron,
    stateDataSet: { fileName: "state.xml", text: fs.readFileSync(path.join(TAC, "xml", "full", "2026-STATE-1_v351.xml"), "utf8") },
  }, { uid: "owner" });
  await profiles.activateProfileVersion(db, "10", version.versionId, { uid: "owner" });
  return version;
}

async function connect({ password = "good-password", operational = true } = {}) {
  await store.saveConnection(db, bucket, D, { stateCode: "10", environment: "onboarding", organization: "T0001", username: "agency-user", password }, { uid: "owner", ...deps() });
  if (operational) await store.setOperational(db, bucket, D, true, { uid: "owner" });
}

async function seedPcr(id = "pcr-1", extra = {}) {
  await db.doc(`departments/${D}/settings/ems`).set({ stateAgencyId: "351-T0001", agencyNumber: "T0001", agencyName: "Test EMS", state: "10" });
  await db.doc(`departments/${D}/pcrs/${id}`).set({
    id, uuid: FIXTURE.uuid, number: "2026-0001", status: "posted", postedAt: "2026-12-05T10:00:00Z", postedHash: "hash-1",
    crewUids: ["ff-a"], nemsis: FIXTURE.data, nemsisCheck: { ok: true }, ...extra,
  });
}

const pcr = async (id = "pcr-1") => (await db.doc(`departments/${D}/pcrs/${id}`).get()).data();
const attempts = async (id = "pcr-1") => (await db.collection(`departments/${D}/pcrs/${id}/submissions`).orderBy("at").get()).docs.map((d) => d.data());

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
  process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= "127.0.0.1:9199";
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID, storageBucket: BUCKET });
  db = admin.firestore();
  bucket = admin.storage().bucket();
});

after(async () => {
  if (stub) await stub.close();
  await Promise.all(admin.apps.map((app) => app.delete()));
});

beforeEach(async () => {
  profiles.clearProfileCache();
  secrets = memorySecretStore();
  await useStub();
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
});

describe("state profiles (S2)", () => {
  it("stores files in Storage, publishes the form configuration on activation, and feeds the state rules to the check", async () => {
    const version = await loadProfile();
    const config = (await db.doc("nemsisStateConfigs/10").get()).data();
    assert.equal(config.versionId, version.versionId);
    assert.ok(config.requiredElements.length > 500);
    assert.ok(config.emsCustomElements.some((c) => c.id === "eHistory.904"));
    const [exists] = await bucket.file(version.schematron[0].path).exists();
    assert.equal(exists, true);

    const profile = await profiles.loadActiveProfile(db, bucket, "10");
    const extra = profiles.extraSchematronFrom(profile);
    assert.equal(extra.length, 1);
    const result = await pcrCheck.runPcrCheck({ pcr: { uuid: FIXTURE.uuid, nemsis: FIXTURE.data }, settings: { stateAgencyId: "a", agencyNumber: "b", state: "10" }, extraSchematron: extra });
    assert.ok(result.findings.some((f) => f.id === "test_state_error" && f.source === extra[0].id && f.severity === "error"));
    assert.equal(result.ok, false, "a state [ERROR] blocks the report like a national one");
  });

  it("refuses to turn on a version with no web service address, and lists versions without file contents", async () => {
    const version = await profiles.saveProfileVersion(db, bucket, { stateCode: "10", schematron: [] }, { uid: "owner" });
    await assert.rejects(profiles.activateProfileVersion(db, "10", version.versionId), /web service address/);
    const list = await profiles.listProfiles(db);
    assert.equal(list[0].versions.length, 1);
    assert.doesNotMatch(JSON.stringify(list), /<sch:|StateDataSet>/);
  });

  it("a 3.5.0 version stored before the 3.5.1-only rule can't be turned on or used to send", async () => {
    const version = await loadProfile();
    await connect({ operational: false });
    const versionRef = db.doc(`platformNemsisStates/10/versions/${version.versionId}`);
    await versionRef.set({ schemaVersion: "3.5.0" }, { merge: true });
    await assert.rejects(profiles.activateProfileVersion(db, "10", version.versionId), /3\.5\.1 only/);
    profiles.clearProfileCache();
    await assert.rejects(store.connectionClient(db, bucket, D, deps()), { code: "unsupported-version" });
  });

  it("notices a Schematron file changed in Storage after it was loaded", async () => {
    const version = await loadProfile();
    await bucket.file(version.schematron[0].path).save("<changed/>");
    profiles.clearProfileCache();
    await assert.rejects(profiles.loadActiveProfile(db, bucket, "10"), /doesn't match/);
  });
});

describe("department connection (S3)", () => {
  it("stores credentials as a secret, tests them with QueryLimit, and shows the department only a status", async () => {
    await loadProfile();
    await useStub({ limitKb: 4096 });
    await connect({ operational: false });
    const connection = await store.loadConnection(db, D);
    assert.equal(connection.status, "connected");
    assert.equal(connection.limitKb, 4096);
    assert.equal(connection.operational, false, "sending stays off until it's turned on");
    assert.doesNotMatch(JSON.stringify(connection), /good-password|agency-user/);
    assert.match(await secrets.get(connection.secretName), /good-password/);
    const mirror = (await db.doc(`departments/${D}/integrationStatus/nemsisState`).get()).data();
    assert.equal(mirror.status, "connected");
    assert.doesNotMatch(JSON.stringify(mirror), /T0001|nemsis-state-|https:/);
  });

  it("bad credentials are reported and sending can't be turned on", async () => {
    await loadProfile();
    await connect({ password: "wrong", operational: false });
    assert.equal((await store.loadConnection(db, D)).status, "bad_credentials");
    await assert.rejects(store.setOperational(db, bucket, D, true), /Test the connection/);
  });

  it("turning sending on queues the agency DEMDataSet; removing deletes the secret", async () => {
    await loadProfile();
    await connect();
    const connection = await store.loadConnection(db, D);
    assert.equal(connection.operational, true);
    assert.equal(connection.demStatus.status, "queued");
    assert.equal((await db.doc(`platformNemsisConnections/${D}`).get()).data().operational, true);
    await store.removeConnection(db, D, { secrets });
    await assert.rejects(secrets.get(connection.secretName), { code: "not-found" });
    assert.equal((await db.doc(`platformNemsisConnections/${D}`).get()).exists, false);
    assert.equal((await db.doc(`departments/${D}/integrationStatus/nemsisState`).get()).data().configured, false);
  });
});

describe("worker (S3)", () => {
  it("sends a queued report, records the attempt, and polls until the state answers", async () => {
    await loadProfile();
    await useStub({ submitCodes: [0], retrieveCodes: [3], findings: [{ role: "[WARNING]", text: "state finding" }] });
    await connect();
    await seedPcr("pcr-1", { stateSubmission: { status: "queued" } });

    const t0 = new Date();
    const first = await worker.runWorker(db, bucket, { ...deps(), now: t0 });
    assert.equal(first[D].sent, 1);
    let report = await pcr();
    assert.equal(report.stateSubmission.status, "pending");
    assert.equal(report.stateSubmission.submittedHash, "hash-1");
    assert.equal(stub.requests.filter((r) => r.op === "SubmitData").length, 2, "the report and the agency DEM");
    assert.match(stub.requests.find((r) => /<EMSDataSet/.test(r.payload)).payload, new RegExp(FIXTURE.uuid));

    const later = new Date(t0.getTime() + 3 * 60_000);
    await worker.runWorker(db, bucket, { ...deps(), now: later });
    report = await pcr();
    assert.equal(report.stateSubmission.status, "accepted-with-warnings");
    assert.equal(report.stateSubmission.acceptedHash, "hash-1");
    const rows = await attempts();
    assert.deepEqual(rows.map((r) => [r.operation, r.statusCode]), [["SubmitData", 0], ["RetrieveStatus", 3]]);
    assert.equal(rows[1].counts.warning, 1);
    const audit = (await db.collection(`departments/${D}/auditLogs`).get()).docs.map((d) => d.data().summary).join("\n");
    assert.match(audit, /Sent to state: patient care report 2026-0001/);
    assert.doesNotMatch(audit, /state finding|Doe/);
  });

  it("two runs at once send a report only once", async () => {
    await loadProfile();
    await connect();
    await seedPcr("pcr-1", { stateSubmission: { status: "queued" } });
    const now = new Date();
    await Promise.all([worker.runWorker(db, bucket, { ...deps(), now }), worker.runWorker(db, bucket, { ...deps(), now })]);
    const sends = stub.requests.filter((r) => r.op === "SubmitData" && /<EMSDataSet/.test(r.payload));
    assert.equal(sends.length, 1);
    assert.equal((await pcr()).stateSubmission.status, "accepted");
  });

  it("server errors back off; bad credentials pause the department", async () => {
    await loadProfile();
    await connect();
    await seedPcr("pcr-1", { stateSubmission: { status: "queued" } });
    await seedPcr("pcr-2", { stateSubmission: { status: "queued" } });
    await useStub({ submitCodes: [-21] });
    const now = new Date();
    await worker.runDepartment(db, bucket, D, { ...deps(), now });
    const retried = (await pcr("pcr-1")).stateSubmission;
    assert.equal(retried.status, "retrying");
    assert.equal(Date.parse(retried.nextAttemptAt) - now.getTime(), 5 * 60_000);

    await useStub({ password: "changed-by-state" });
    await worker.runDepartment(db, bucket, D, { ...deps(), now: new Date(now.getTime() + 6 * 60_000) });
    const connection = await store.loadConnection(db, D);
    assert.equal(connection.queuePaused, true);
    assert.equal(connection.status, "bad_credentials");
    const sends = stub.requests.filter((r) => r.op === "SubmitData");
    assert.equal(sends.length, 1, "stopped after the first rejection; no retry storm");
    const skipped = await worker.runDepartment(db, bucket, D, { ...deps(), now: new Date(now.getTime() + 60 * 60_000) });
    assert.equal(skipped.skipped, "paused");
  });

  it("a rejected report waits for an amendment; reports with server errors are never sent", async () => {
    await loadProfile();
    await useStub({ submitCodes: [-14] });
    await connect();
    await seedPcr("pcr-1", { stateSubmission: { status: "queued" } });
    await seedPcr("pcr-2", { nemsisCheck: { ok: false }, stateSubmission: { status: "queued" } });
    await worker.runDepartment(db, bucket, D, { ...deps(), now: new Date() });
    assert.equal((await pcr("pcr-1")).stateSubmission.status, "rejected");
    assert.equal((await pcr("pcr-2")).stateSubmission.status, "queued");
    assert.equal(worker.queuePatch(await pcr("pcr-1"), await store.loadConnection(db, D)), null);
    assert.ok(worker.queuePatch({ ...(await pcr("pcr-1")), postedHash: "hash-2" }, await store.loadConnection(db, D)));
  });

  it("never asks a new target about, or resends, a report sent to the old one", async () => {
    await loadProfile();
    await connect();
    const oldTarget = { stateCode: "28", environment: "onboarding" };
    const earlier = "2026-12-05T09:00:00.000Z";
    await seedPcr("pcr-1", { stateSubmission: { status: "pending", requestHandle: "old-handle", submittedHash: "hash-1", submittedTo: oldTarget, lastAt: earlier } });
    await seedPcr("pcr-2", { stateSubmission: { status: "status-lost", submittedHash: "hash-1", submittedTo: oldTarget, lastAt: earlier } });
    await seedPcr("pcr-3", { stateSubmission: { status: "queued", submittedHash: "hash-0", submittedTo: oldTarget } });
    const counts = await worker.runDepartment(db, bucket, D, { ...deps(), now: new Date() });
    assert.equal(counts.held, 2);
    assert.equal(stub.requests.filter((r) => r.op === "RetrieveStatus").length, 0, "the old handle never goes to the new endpoint");
    const sent = stub.requests.filter((r) => r.op === "SubmitData" && /<EMSDataSet/.test(r.payload));
    assert.equal(sent.length, 1, "only the newly queued version is sent");
    for (const id of ["pcr-1", "pcr-2"]) {
      const s = (await pcr(id)).stateSubmission;
      assert.equal(s.status, "needs-attention");
      assert.equal(s.attentionReason, "target-changed");
      assert.deepEqual(s.submittedTo, oldTarget, "still says where it went");
    }
    const current = { stateCode: "10", environment: "onboarding", key: subs.targetKey({ stateCode: "10", environment: "onboarding", endpoint: ONBOARDING, organization: "T0001" }) };
    const resent = (await pcr("pcr-3")).stateSubmission;
    assert.deepEqual(resent.submittedTo, current, "the send records the state, environment and address fingerprint");
    assert.doesNotMatch(JSON.stringify(resent), /T0001|https:/, "but not the address or organization themselves");
    await assert.rejects(worker.checkNow(db, bucket, D, "pcr-1", deps()), { code: "not-pending" });

    // A person sends it again on purpose: it goes to the current connection and the hold clears.
    const summary = await worker.sendNow(db, bucket, D, "pcr-2", { ...deps(), byUid: "admin" });
    assert.equal(summary.status, "accepted");
    assert.equal(summary.attentionReason, "");
    assert.deepEqual(summary.submittedTo, current);
  });

  it("same state and environment, but a new address or organization: also held for review", async () => {
    await loadProfile();
    await connect();
    const earlier = "2026-12-05T09:00:00.000Z";
    const oldKey = subs.targetKey({ stateCode: "10", environment: "onboarding", endpoint: "https://old.state.example.gov/nemsisWs", organization: "T0001" });
    await seedPcr("pcr-1", { stateSubmission: { status: "pending", requestHandle: "old-handle", submittedHash: "hash-1", submittedTo: { stateCode: "10", environment: "onboarding", key: oldKey }, lastAt: earlier } });
    const counts = await worker.runDepartment(db, bucket, D, { ...deps(), now: new Date() });
    assert.equal(counts.held, 1);
    assert.equal(stub.requests.filter((r) => r.op === "RetrieveStatus").length, 0);
    const s = (await pcr("pcr-1")).stateSubmission;
    assert.equal(s.status, "needs-attention");
    assert.match(s.attentionDetail, /address or organization changed/);
  });

  it("a pending report with no request handle goes to review instead of waiting forever", async () => {
    await loadProfile();
    await connect();
    const earlier = "2026-12-05T09:00:00.000Z";
    const current = { stateCode: "10", environment: "onboarding", key: subs.targetKey({ stateCode: "10", environment: "onboarding", endpoint: ONBOARDING, organization: "T0001" }) };
    await seedPcr("pcr-1", { stateSubmission: { status: "pending", requestHandle: "", submittedHash: "hash-1", submittedTo: { stateCode: "10", environment: "onboarding" }, lastAt: earlier } });
    await seedPcr("pcr-2", { stateSubmission: { status: "pending", requestHandle: "", submittedHash: "hash-1", submittedTo: current, lastAt: earlier } });
    const counts = await worker.runDepartment(db, bucket, D, { ...deps(), now: new Date() });
    assert.equal(counts.held, 2);
    assert.equal(stub.requests.filter((r) => r.op === "RetrieveStatus").length, 0);
    assert.equal((await pcr("pcr-1")).stateSubmission.attentionReason, "target-changed", "unknown destination: held first");
    const s = (await pcr("pcr-2")).stateSubmission;
    assert.deepEqual([s.status, s.attentionReason], ["needs-attention", "no-handle"]);

    // The report is amended and re-posted while a poll is looking at the old send: the queued amendment wins.
    await seedPcr("pcr-3", { stateSubmission: { status: "pending", requestHandle: "", submittedHash: "hash-1", submittedTo: current, lastAt: earlier } });
    const ctx = await store.connectionClient(db, bucket, D, deps());
    const racing = Object.create(db);
    racing.runTransaction = async (fn) => {
      await db.doc(`departments/${D}/pcrs/pcr-3`).set({ postedHash: "hash-2", stateSubmission: { status: "queued" } }, { merge: true });
      return db.runTransaction(fn);
    };
    await worker.pollReport(racing, D, "pcr-3", ctx, { now: new Date() });
    assert.equal((await pcr("pcr-3")).stateSubmission.status, "queued", "the amendment stays queued");
  });

  it("does nothing for departments that aren't turned on", async () => {
    await loadProfile();
    await connect({ operational: false });
    await seedPcr("pcr-1", { stateSubmission: { status: "queued" } });
    const result = await worker.runWorker(db, bucket, deps());
    assert.equal(result[D], undefined);
    assert.equal(stub.requests.filter((r) => r.op === "SubmitData").length, 0);
  });
});

describe("callables", () => {
  const auth = (uid) => ({ uid, token: { email: `${uid}@example.com` } });

  it("only FORGE staff manage profiles and connections", async () => {
    await assert.rejects(callables.handleAdmin(db, bucket, { auth: auth("admin-a"), data: { action: "listProfiles" } }, deps()), { code: "permission-denied" });
    await db.doc("platformCreators/owner").set({ status: "active" });
    const result = await callables.handleAdmin(db, bucket, { auth: auth("owner"), data: { action: "listProfiles" } }, deps());
    assert.deepEqual(result.states, []);
    await assert.rejects(callables.handleAdmin(db, bucket, { auth: auth("owner"), data: { action: "saveProfile", profile: { stateCode: "MS" } } }, deps()), { code: "invalid-argument" });
  });

  it("Send now needs the export permission and a posted report", async () => {
    await loadProfile();
    await connect();
    await seedPcr("pcr-1");
    for (const [uid, permissions] of [["ff-a", { editPcrs: true }], ["exporter", { exportPcrs: true }]]) {
      await db.doc(`departments/${D}/users/${uid}`).set({ status: "active", roleIds: [], permissions });
      await db.doc(`departments/${D}/memberGrants/${uid}`).set({ permissions });
    }
    await assert.rejects(callables.handlePcrAction(db, bucket, { auth: auth("ff-a"), data: { departmentId: D, pcrId: "pcr-1", action: "send" } }, deps()), { code: "permission-denied" });
    const result = await callables.handlePcrAction(db, bucket, { auth: auth("exporter"), data: { departmentId: D, pcrId: "pcr-1", action: "send" } }, deps());
    assert.equal(result.status, "accepted");
    assert.deepEqual(Object.keys(result).sort(), ["lastAt", "lastStatusClass", "lastStatusCode", "status"]);
    await assert.rejects(callables.handlePcrAction(db, bucket, { auth: auth("exporter"), data: { departmentId: D, pcrId: "pcr-1", action: "check" } }, deps()), /nothing to check/);
  });
});
