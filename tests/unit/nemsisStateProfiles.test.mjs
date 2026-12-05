// State NEMSIS phases S2-S3 (pure parts): StateDataSet parsing, state profile checks, the secret store over REST,
// and the worker's queue rules. Uses the NEMSIS TAC pre-testing files (synthetic, no patients).
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { ROOT } from "./helpers/nemsisSchema.mjs";

const require = createRequire(import.meta.url);
const { parseStateDataSet, stateDataSetSummary } = require("../../functions/lib/nemsis/stateDataSet.js");
const profiles = require("../../functions/lib/nemsisStateProfiles.js");
const secretStore = require("../../functions/lib/secretStore.js");
const worker = require("../../functions/lib/nemsisStateWorker.js");
const store = require("../../functions/lib/nemsisStateStore.js");

const TAC = path.join(ROOT, "tests", "fixtures", "nemsis", "tac-2026-pretesting");
const read = (...p) => fs.readFileSync(path.join(TAC, ...p), "utf8");
const STATE_XML = read("xml", "full", "2026-STATE-1_v351.xml");
const EMS_SCH = read("schematron", "EMSDataSet.sch");
const DEM_SCH = read("schematron", "DEMDataSet.sch");

describe("StateDataSet (NEMSIS sample 2026-STATE-1)", () => {
  const parsed = parseStateDataSet(STATE_XML);

  it("reads the state, required elements and custom elements", () => {
    assert.equal(parsed.state, "10");
    assert.ok(parsed.requiredElements.length > 500);
    assert.ok(parsed.requiredElements.includes("dAgency.01"));
    const travel = parsed.emsCustomElements.find((c) => c.id === "eHistory.904");
    assert.equal(travel.title, "Recent International Travel");
    assert.deepEqual(travel.pn, ["8801019", "8801021", "8801023"]);
    assert.ok(parsed.demCustomElements.length >= 1);
  });

  it("reads agencies and facilities", () => {
    assert.equal(parsed.agencies.length, 5);
    assert.equal(parsed.agencies[0].name, "East Coast Ambulance Service");
    assert.equal(parsed.facilities[0].facilities[0].code, "HSPTL005");
    const summary = stateDataSetSummary(parsed);
    assert.equal(summary.agencyCount, 5);
    assert.equal(summary.facilityCount, 6);
    assert.equal(summary.agencies, undefined, "lists stay out of the summary");
  });

  it("refuses other documents, DOCTYPEs and bad XML", () => {
    assert.throws(() => parseStateDataSet(read("xml", "full", "2026-DEM-1_v351.xml")), /isn't a NEMSIS StateDataSet/);
    assert.throws(() => parseStateDataSet(`<!DOCTYPE x [<!ENTITY a "b">]>${STATE_XML}`), /DOCTYPE/);
    assert.throws(() => parseStateDataSet("<StateDataSet"), /well-formed/);
    assert.throws(() => parseStateDataSet(""), /empty/);
  });
});

describe("state profile versions", () => {
  const input = (extra = {}) => ({
    stateCode: "10",
    name: "Test State",
    label: "TAC pre-testing",
    deadlineDays: 14,
    endpoints: { onboarding: "https://onboarding.state.example.gov/nemsisWs", production: "" },
    schematron: [{ fileName: "EMSDataSet.sch", text: EMS_SCH }, { fileName: "DEMDataSet.sch", text: DEM_SCH }],
    stateDataSet: { fileName: "2026-STATE-1_v351.xml", text: STATE_XML },
    ...extra,
  });
  const now = new Date("2026-12-05T18:30:00Z");

  it("compiles the state Schematron and parses the StateDataSet before anything is stored", () => {
    const { stateCode, version, uploads } = profiles.prepareProfileVersion(input(), { now });
    assert.equal(stateCode, "10");
    assert.equal(version.versionId, "v20261205T183000Z");
    assert.deepEqual(version.schematron.map((s) => s.dataset), ["EMSDataSet", "DEMDataSet"]);
    assert.ok(version.schematron.every((s) => /^[0-9a-f]{64}$/.test(s.hash) && s.path.startsWith("nemsisStates/10/v20261205T183000Z/")));
    assert.equal(version.stateDataSet.summary.agencyCount, 5);
    assert.equal(uploads.length, 4, "two Schematron files, the StateDataSet and its parsed lists");
    assert.equal(version.endpoints.onboarding, "https://onboarding.state.example.gov/nemsisWs");
  });

  it("refuses a StateDataSet for another state", () => {
    assert.throws(() => profiles.prepareProfileVersion(input({ stateCode: "28" }), { now }), /for state 10, not 28/);
  });

  it("refuses unsafe or non-HTTPS addresses", () => {
    assert.throws(() => profiles.prepareProfileVersion(input({ endpoints: { onboarding: "http://state.example.gov/ws" } }), { now }), /https/);
    assert.throws(() => profiles.prepareProfileVersion(input({ endpoints: { onboarding: "https://10.0.0.5/ws" } }), { now }), /public/);
    assert.throws(() => profiles.prepareProfileVersion(input({ endpoints: { onboarding: "https://metadata.google.internal/ws" } }), { now }), /public/);
  });

  it("refuses files that aren't usable Schematron, and bad settings", () => {
    assert.throws(() => profiles.prepareProfileVersion(input({ schematron: [{ fileName: "x.sch", text: "<not-schematron/>" }] }), { now }), /EMSDataSet or DEMDataSet|compiled/);
    assert.throws(() => profiles.prepareProfileVersion(input({ schematron: [{ fileName: "x.sch", text: "<!DOCTYPE x>" + EMS_SCH }] }), { now }), /DOCTYPE/);
    assert.throws(() => profiles.prepareProfileVersion(input({ stateCode: "MS" }), { now }), /two-digit/);
    assert.throws(() => profiles.prepareProfileVersion(input({ deadlineDays: 0 }), { now }), /1 to 365/);
    assert.throws(() => profiles.prepareProfileVersion(input({ schemaVersion: "3.4.0" }), { now }), /3\.5\.1 only/);
    assert.throws(() => profiles.prepareProfileVersion(input({ schemaVersion: "3.5.0" }), { now }), /3\.5\.1 only/, "the sender only builds 3.5.1 files");
  });

  it("passes only the matching dataset's files to the check", () => {
    const profile = { schematron: [{ id: "a", text: "A", dataset: "EMSDataSet" }, { id: "b", text: "B", dataset: "DEMDataSet" }] };
    assert.deepEqual(profiles.extraSchematronFrom(profile), [{ id: "a", text: "A" }]);
    assert.deepEqual(profiles.extraSchematronFrom(profile, "DEMDataSet"), [{ id: "b", text: "B" }]);
    assert.deepEqual(profiles.extraSchematronFrom(null), []);
  });
});

describe("Secret Manager over REST", () => {
  it("creates the secret once, adds versions, reads them back; errors never carry the value", async () => {
    const calls = [];
    const vault = new Map();
    const request = async ({ url, method, data }) => {
      calls.push(`${method} ${url.replace(/^.*\/secrets/, "")}`);
      if (method === "POST" && url.includes("?secretId=")) {
        const id = url.split("secretId=")[1];
        if (vault.has(id)) throw Object.assign(new Error("exists"), { response: { status: 409 } });
        vault.set(id, []);
        return { data: {} };
      }
      if (url.endsWith(":addVersion")) {
        const id = url.split("/secrets/")[1].replace(":addVersion", "");
        vault.get(id).push(data.payload.data);
        return { data: { name: `projects/p/secrets/${id}/versions/${vault.get(id).length}` } };
      }
      if (url.endsWith(":access")) {
        const [, id, v] = /secrets\/([^/]+)\/versions\/([^:]+):access/.exec(url);
        const list = vault.get(id) || [];
        const value = v === "latest" ? list[list.length - 1] : list[Number(v) - 1];
        if (!value) throw Object.assign(new Error("missing"), { response: { status: 404 } });
        return { data: { payload: { data: value } } };
      }
      throw Object.assign(new Error("boom"), { response: { status: 500 } });
    };
    const s = secretStore.secretManagerStore({ projectId: "p", request });
    const id = secretStore.secretIdFor("nemsis-state", "dept a/1");
    assert.equal(id, "nemsis-state-dept_a_1");
    assert.deepEqual(await s.put(id, "{\"password\":\"one\"}"), { name: id, version: "1" });
    assert.deepEqual(await s.put(id, "{\"password\":\"two\"}"), { name: id, version: "2" });
    assert.equal(await s.get(id, "1"), "{\"password\":\"one\"}");
    assert.equal(await s.get(id), "{\"password\":\"two\"}");
    await assert.rejects(s.get("nemsis-state-none"), (e) => e.code === "not-found" && !/password/.test(e.message));
    assert.deepEqual(calls.slice(0, 2), ["POST ?secretId=nemsis-state-dept_a_1", "POST /nemsis-state-dept_a_1:addVersion"]);
  });

  it("the memory store (emulator) behaves the same", async () => {
    const s = secretStore.memorySecretStore();
    await s.put("x", "a");
    await s.put("x", "b");
    assert.equal(await s.get("x"), "b");
    assert.equal(await s.get("x", "1"), "a");
    await s.remove("x");
    await assert.rejects(s.get("x"), { code: "not-found" });
  });
});

describe("queueing and leases", () => {
  const on = { operational: true };
  const now = new Date("2026-12-05T12:00:00Z");
  const posted = (extra = {}) => ({ status: "posted", postedHash: "h1", nemsisCheck: { ok: true }, ...extra });

  it("queues checked reports on an operational, unpaused connection only", () => {
    assert.equal(worker.queuePatch(posted(), on, { now }).stateSubmission.status, "queued");
    assert.equal(worker.queuePatch(posted(), { operational: false }, { now }), null);
    assert.equal(worker.queuePatch(posted(), { operational: true, queuePaused: true }, { now }), null);
    assert.equal(worker.queuePatch(posted(), null, { now }), null);
    assert.equal(worker.queuePatch(posted({ nemsisCheck: { ok: false } }), on, { now }), null, "server errors stay in Needs review");
  });

  it("takes queued, due retries and expired leases; leaves the rest", () => {
    const sub = (stateSubmission) => posted({ stateSubmission });
    assert.equal(worker.claimable(sub({ status: "queued" }), now), true);
    assert.equal(worker.claimable(sub({ status: "status-lost" }), now), true);
    assert.equal(worker.claimable(sub({ status: "retrying", nextAttemptAt: "2026-12-05T11:59:00Z" }), now), true);
    assert.equal(worker.claimable(sub({ status: "retrying", nextAttemptAt: "2026-12-05T12:30:00Z" }), now), false);
    assert.equal(worker.claimable(sub({ status: "sending", leaseUntil: "2026-12-05T12:05:00Z" }), now), false, "another run holds it");
    assert.equal(worker.claimable(sub({ status: "sending", leaseUntil: "2026-12-05T11:00:00Z" }), now), true, "a crashed run's lease ran out");
    assert.equal(worker.claimable(sub({ status: "pending" }), now), false);
    assert.equal(worker.claimable({ ...sub({ status: "queued" }), status: "draft" }, now), false, "unlocked for amendment");
  });

  it("holds a sent version back when the connection now points somewhere else", () => {
    const to = { stateCode: "28", environment: "onboarding", key: "k28" };
    const here = { stateCode: "28", environment: "onboarding", key: "k28" };
    const sub = (stateSubmission) => posted({ stateSubmission: { submittedHash: "h1", submittedTo: to, ...stateSubmission } });
    assert.equal(worker.heldByTargetChange(sub({ status: "pending" }), here), false);
    assert.equal(worker.heldByTargetChange(sub({ status: "pending" }), { ...here, environment: "production" }), true);
    assert.equal(worker.heldByTargetChange(sub({ status: "status-lost" }), { ...here, stateCode: "10" }), true);
    assert.equal(worker.heldByTargetChange(sub({ status: "retrying" }), { ...here, stateCode: "10" }), true);
    assert.equal(worker.heldByTargetChange(sub({ status: "queued" }), { ...here, stateCode: "10" }), false, "a queued version goes to the current target");
    assert.equal(worker.heldByTargetChange(sub({ status: "retrying", submittedHash: "h0" }), { ...here, stateCode: "10" }), false, "an amendment was never sent anywhere");
    assert.equal(worker.heldByTargetChange(posted({ stateSubmission: { status: "pending", submittedHash: "h1" } }), here), true, "no recorded destination: unknown, so held");
    assert.equal(worker.heldByTargetChange(posted({ stateSubmission: { status: "pending", submittedHash: "h1", submittedTo: { stateCode: "28", environment: "onboarding" } } }), here), true, "no fingerprint: unknown, so held");
    const keyed = (key) => posted({ stateSubmission: { status: "pending", submittedHash: "h1", submittedTo: { ...to, key } } });
    assert.equal(worker.heldByTargetChange(keyed("aaaa"), { ...here, key: "aaaa" }), false);
    assert.equal(worker.heldByTargetChange(keyed("aaaa"), { ...here, key: "bbbb" }), true, "the address or organization changed");
  });
});

describe("connection status shown to the department", () => {
  it("never includes secrets, user names or endpoints", () => {
    const connection = {
      stateCode: "28", environment: "onboarding", organization: "ORG", secretName: "nemsis-state-d", secretVersion: "3",
      usernameHint: "ag••••", operational: true, status: "connected", limitKb: 2048,
    };
    const status = store.publicStatus(connection, { deadlineDays: 14, stateName: "Mississippi" });
    assert.equal(status.operational, true);
    assert.equal(status.deadlineDays, 14);
    assert.doesNotMatch(JSON.stringify(status), /nemsis-state-d|ag••|ORG|https?:/);
    assert.equal(store.publicStatus({ ...connection, queuePaused: true }).operational, false, "paused counts as not sending");
    assert.equal(store.maskUsername("agency-user"), "ag••••••");
  });
});
