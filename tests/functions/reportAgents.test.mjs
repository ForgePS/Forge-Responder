// Report agents (docs/parity/reportAgents.md) against the Firestore and Storage emulators:
// the NERIS report agent's turns, proposals (only valid NERIS codes), decisions, retries and
// limits; dispatch audio upload checks, transcription start and finish, the stored
// transcript, the extraction, and starting a NERIS draft from a recording. The AI model and
// Speech-to-Text are replaced by test doubles, so nothing leaves the machine.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/reportAgents.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const svc = require("./lib/parity/reportAgents/service.js");
const { register } = require("./lib/parity/reportAgents.js");

const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const A = "dept-a";
const B = "dept-b";
const STRUCTURE = "FIRE: STRUCTURE_FIRE: ROOM_AND_CONTENTS_FIRE";
const MP3 = Buffer.concat([Buffer.from("ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000"), Buffer.alloc(200, 1)]);

let db;
let bucket;
let seq = 0;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: uid } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data });
const rid = () => `req${Date.now().toString(36)}${(seq += 1)}xxxx`;

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test` });

// ---------------------------------------------------------------- stand-ins

const toolUse = (name, input, id = `tu_${name}_${Math.random().toString(36).slice(2, 7)}`) => ({ model: "claude-opus-5-5", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });
const final = (text) => ({ model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text }] });
const change = (field, { value = "", values = [], op = "set" } = {}) => ({ field, op, value, values, reason: "From the member" });

/** A scripted Anthropic client: each create() returns the next response; records every request. */
function fakeClient(responses, { fail } = {}) {
  const calls = [];
  const client = { beta: { messages: { async create(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    if (fail) throw fail;
    const next = responses[calls.length - 1];
    if (!next) throw new Error("no scripted response left");
    return typeof next === "function" ? next(params) : next;
  } } } };
  return { calls, getClient: () => client };
}

const EXTRACTION = {
  summary: "Engine 1 and Medic 4 to a structure fire.",
  nature: "Structure fire",
  callKind: "fire",
  address: "412 Oak Street",
  crossStreet: "Maple",
  units: [{ unitId: "Engine 1", firstHeardSeconds: 0 }, { unitId: "Medic 4", firstHeardSeconds: 1 }],
  times: [
    { event: "dispatched", unitId: "", offsetSeconds: 0, spokenTime: "", quote: "respond" },
    { event: "on_scene", unitId: "Engine 1", offsetSeconds: 95, spokenTime: "", quote: "on scene" },
  ],
  events: [{ offsetSeconds: 95, description: "Arrival: smoke showing" }],
  uncertain: [],
};
const extractionClient = () => fakeClient([{ model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(EXTRACTION) }] }]);

/** Speech-to-Text stand-in: start() records the request; check() is "running" until finished. */
function fakeSpeech({ startError, result } = {}) {
  const state = { started: [], checks: 0, done: false };
  return {
    state,
    finish() { state.done = true; },
    async start(input) {
      if (startError) throw startError;
      state.started.push(input);
      return { operationName: `projects/p/locations/global/operations/op${state.started.length}`, model: "long", location: "global" };
    },
    async check(name) {
      state.checks += 1;
      assert.match(name, /operations\/op/);
      if (!state.done) return { done: false, progress: 40 };
      const uri = state.started.at(-1).gcsUri;
      return result || {
        done: true,
        response: { results: { [uri]: { inlineResult: { transcript: { results: [
          { alternatives: [{ transcript: "Engine 1, Medic 4, respond to 412 Oak Street, structure fire. Call 662-555-0101.", confidence: 0.9, words: [
            { word: "Engine", startOffset: { seconds: "0" }, endOffset: { seconds: "0", nanos: 400000000 }, confidence: 0.9 },
            { word: "1,", startOffset: { seconds: "0", nanos: 400000000 }, endOffset: { seconds: "0", nanos: 700000000 }, confidence: 0.8 },
          ] }], resultEndOffset: { seconds: "9" }, languageCode: "en-us" },
          { alternatives: [{ transcript: "Engine 1 on scene.", confidence: 0.95, words: [{ word: "Engine", startOffset: { seconds: "95" }, endOffset: { seconds: "96" } }] }], resultEndOffset: { seconds: "97" } },
        ] } } } } },
      };
    },
  };
}

const draft = (extra = {}) => ({
  id: "NERIS-1",
  reportNumber: "NERIS-2026-001",
  status: "Draft",
  incidentDate: "2026-12-01",
  incidentAddress: "",
  modules: { core_mod_incident: { incident_internal_id: "NERIS-2026-001" } },
  workspace: { units: [], personnel: [{ name: "Jane Firefighter", rank: "FF" }], narrative: {} },
  ...extra,
});

const send = (uid, fake, data = {}, departmentId = A) =>
  svc.reportAgentSend(db, req(uid, { departmentId, requestId: rid(), reportId: "NERIS-1", report: draft(), message: "Room and contents fire at 412 Oak St, hydrant", ...data }), { getClient: fake.getClient });

const conversation = async (uid = "ff-a", departmentId = A) =>
  (await db.doc(`departments/${departmentId}/aiAgentConversations/NERIS-1__${uid}`).get()).data();
const audits = async (name, departmentId = A) => (await db.collection(`departments/${departmentId}/${name}`).get()).docs.map((d) => d.data());
const usage = async (departmentId = A) => (await db.doc(`platformAiUsage/${departmentId}_${new Date().toISOString().slice(0, 10)}`).get()).data() || {};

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
    member(A, "officer-a", ["companyOfficer"]),
    member(A, "ff-a", ["firefighter"]),
    member(A, "ro-a", ["readOnly"]),
    member(B, "chief-b", ["fireChief"]),
  ]);
});

// ---------------------------------------------------------------- registration

describe("registration", () => {
  it("registers the callables with the Anthropic secret where the AI model is used", () => {
    const seen = {};
    const onCall = (opts, handler) => ({ opts, handler });
    const fns = register({ admin, onCall, secrets: { anthropicApiKey: { name: "ANTHROPIC_API_KEY", value: () => "" } } });
    for (const [name, fn] of Object.entries(fns)) seen[name] = fn.opts;
    assert.deepEqual(Object.keys(seen).sort(), [
      "dispatchAudioCheck", "dispatchAudioCreateUpload", "dispatchAudioDelete", "dispatchAudioExtract", "dispatchAudioRecentAlerts",
      "dispatchAudioTranscribe", "dispatchAudioUpdate", "reportAgentDecide", "reportAgentReset", "reportAgentSend",
    ]);
    assert.equal(seen.reportAgentSend.secrets.length, 1);
    assert.equal(seen.dispatchAudioExtract.secrets.length, 1);
    assert.equal(seen.reportAgentDecide.secrets, undefined);
  });
});

// ---------------------------------------------------------------- report agent

describe("report agent", () => {
  it("returns checked proposals and a question, stores the conversation and audits it", async () => {
    const fake = fakeClient([
      toolUse("propose_changes", { changes: [
        change("core.incident_final_type", { values: [STRUCTURE] }),
        change("incidentAddress", { value: "412 Oak St" }),
        change("mod_fire.fire_water_supply", { value: "FIRE_HYDRANT" }),
      ] }),
      toolUse("propose_unit", { unitId: "E1", dispatchTime: "2026-12-01T14:30", enrouteTime: "", arrivalTime: "2026-12-01T14:36", clearTime: "", reason: "You said" }),
      final("I proposed the type, address and Engine 1. What was the water supply?"),
    ]);
    const result = await send("ff-a", fake);
    assert.equal(result.conversationId, "NERIS-1__ff-a");
    assert.equal(result.kind, "proposals");
    assert.deepEqual(result.proposals.map((p) => p.field), ["core.incident_final_type", "incidentAddress", "unit"]);
    assert.ok(result.proposals.every((p) => p.status === "pending" && p.model === "claude-opus-5-5" && p.display));
    const conv = await conversation();
    assert.equal(conv.ownerUid, "ff-a");
    assert.equal(conv.messages.length, 2);
    assert.equal(conv.messages[1].proposalIds.length, 3);
    assert.equal(conv.proposals.length, 3);
    assert.equal(conv.pendingRequestId, "");
    // Crew names on the draft never reach the model.
    assert.ok(!JSON.stringify(fake.calls[0].messages).includes("Jane Firefighter"));
    assert.equal((await usage()).reportAgent, 1);
    const events = await audits("aiAgentAuditEvents");
    assert.equal(events.length, 1);
    assert.equal(events[0].action, "reportAgent.turn");
    assert.equal(events[0].details.model, "claude-opus-5-5");
  });

  it("scrubs phone numbers and names after role words from the member's message", async () => {
    const fake = fakeClient([final("Noted. When were you dispatched?")]);
    const result = await send("ff-a", fake, { message: "Caller John Smith at 662-555-0101 reported smoke" });
    assert.equal(result.kind, "question");
    const sent = JSON.stringify(fake.calls[0].messages);
    assert.ok(!sent.includes("John Smith") && !sent.includes("555-0101"));
    assert.match((await conversation()).messages[0].text, /\[name removed\]/);
  });

  it("returns the saved answer for a retried request without calling the model again", async () => {
    const fake = fakeClient([final("First answer.")]);
    const data = { departmentId: A, requestId: rid(), reportId: "NERIS-1", report: draft(), message: "hello" };
    const first = await svc.reportAgentSend(db, req("ff-a", data), { getClient: fake.getClient });
    const again = await svc.reportAgentSend(db, req("ff-a", data), { getClient: fake.getClient });
    assert.deepEqual(again, first);
    assert.equal(fake.calls.length, 1);
    assert.equal((await conversation()).messages.length, 2);
  });

  it("sends earlier turns and proposals awaiting a decision with the next message", async () => {
    await send("ff-a", fakeClient([toolUse("propose_changes", { changes: [change("core.incident_final_type", { values: [STRUCTURE] })] }), final("Proposed the type.")]));
    const fake = fakeClient([toolUse("propose_changes", { changes: [change("mod_fire.fire_water_supply", { value: "HYDRANT_LESS_500" })] }), final("Proposed the water supply.")]);
    const result = await send("ff-a", fake, { message: "Hydrant, small one" });
    // Valid because the pending incident type counts when checking.
    assert.deepEqual(result.proposals.map((p) => p.field), ["mod_fire.fire_water_supply"]);
    const msgs = fake.calls[0].messages;
    assert.equal(msgs.length, 3);
    assert.match(msgs[1].content, /\[Proposed: NERIS incident type .* \(pending\)\]/);
    assert.match(msgs[2].content, /awaitingMemberDecision/);
  });

  it("supersedes an older pending proposal for the same field", async () => {
    await send("ff-a", fakeClient([toolUse("propose_changes", { changes: [change("incidentAddress", { value: "412 Oak St" })] }), final("ok")]));
    await send("ff-a", fakeClient([toolUse("propose_changes", { changes: [change("incidentAddress", { value: "414 Oak St" })] }), final("ok")]), { message: "Sorry, 414" });
    const conv = await conversation();
    assert.deepEqual(conv.proposals.map((p) => [p.value, p.status]), [["412 Oak St", "superseded"], ["414 Oak St", "pending"]]);
  });

  it("records accept and reject decisions once, and audits them", async () => {
    const result = await send("ff-a", fakeClient([toolUse("propose_changes", { changes: [change("incidentAddress", { value: "412 Oak St" }), change("core.incident_people_present", { value: "True" })] }), final("ok")]));
    const [address, people] = result.proposals.map((p) => p.id);
    const decided = await svc.reportAgentDecide(db, req("ff-a", { departmentId: A, reportId: "NERIS-1", proposalIds: [address], decision: "accepted" }));
    assert.deepEqual(decided.decided, [address]);
    await svc.reportAgentDecide(db, req("ff-a", { departmentId: A, reportId: "NERIS-1", proposalIds: [people], decision: "rejected" }));
    await expectCode(svc.reportAgentDecide(db, req("ff-a", { departmentId: A, reportId: "NERIS-1", proposalIds: [address], decision: "rejected" })), "failed-precondition", /already decided/);
    await expectCode(svc.reportAgentDecide(db, req("ff-a", { departmentId: A, reportId: "NERIS-1", proposalIds: [address], decision: "maybe" })), "invalid-argument");
    // Someone else has no conversation of their own on this report.
    await expectCode(svc.reportAgentDecide(db, req("officer-a", { departmentId: A, reportId: "NERIS-1", proposalIds: [address], decision: "accepted" })), "not-found");
    const conv = await conversation();
    assert.deepEqual(conv.proposals.map((p) => p.status), ["accepted", "rejected"]);
    assert.deepEqual((await audits("aiAgentAuditEvents")).map((e) => e.action).sort(), ["reportAgent.accepted", "reportAgent.rejected", "reportAgent.turn"]);
  });

  it("clears the conversation on reset", async () => {
    await send("ff-a", fakeClient([final("ok")]));
    await svc.reportAgentReset(db, req("ff-a", { departmentId: A, reportId: "NERIS-1" }));
    const conv = await conversation();
    assert.deepEqual(conv.messages, []);
    assert.deepEqual(conv.proposals, []);
  });

  it("needs useAiAgents, the department, and the AI Agents module", async () => {
    const fake = fakeClient([final("ok")]);
    await expectCode(send("ro-a", fake), "permission-denied");
    await expectCode(send("chief-b", fake), "permission-denied");
    await expectCode(send(null, fake), "unauthenticated");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["nerisFireReports"] });
    await expectCode(send("ff-a", fake), "permission-denied", /AI Agents/);
    assert.equal(fake.calls.length, 0);
  });

  it("refuses bad input before calling the model", async () => {
    const fake = fakeClient([final("ok")]);
    await expectCode(send("ff-a", fake, { message: "" }), "invalid-argument", /message/);
    await expectCode(send("ff-a", fake, { report: null }), "invalid-argument");
    await expectCode(send("ff-a", fake, { reportId: "../x" }), "invalid-argument");
    await expectCode(send("ff-a", fake, { report: draft({ big: "x".repeat(400_000) }) }), "invalid-argument", /too large/);
    assert.equal(fake.calls.length, 0);
  });

  it("gives the day's use back and unlocks the conversation when the model fails", async () => {
    const fake = fakeClient([], { fail: Object.assign(new Error("boom"), { status: 500 }) });
    await expectCode(send("ff-a", fake), "internal");
    assert.equal((await usage()).reportAgent || 0, 0);
    assert.equal((await conversation()).pendingRequestId, "");
    // The next message goes through.
    await send("ff-a", fakeClient([final("ok")]));
  });

  it("stops at the department's daily limit", async () => {
    const day = new Date().toISOString().slice(0, 10);
    await db.doc(`platformAiUsage/${A}_${day}`).set({ reportAgent: svc.LIMITS.reportAgent });
    const fake = fakeClient([final("ok")]);
    await expectCode(send("ff-a", fake), "resource-exhausted");
    assert.equal(fake.calls.length, 0);
  });

  it("won't take a second message while the first is being answered", async () => {
    await db.doc(`departments/${A}/aiAgentConversations/NERIS-1__ff-a`).set({ id: "NERIS-1__ff-a", ownerUid: "ff-a", messages: [], proposals: [], pendingRequestId: "otherrequest1", pendingSince: new Date().toISOString() });
    await expectCode(send("ff-a", fakeClient([final("ok")])), "failed-precondition", /still answering/);
  });
});

// ---------------------------------------------------------------- dispatch audio

async function uploaded(uid = "officer-a", { body = MP3, contentType = "audio/mpeg", recordedAt = "2026-12-01T14:30" } = {}) {
  const started = await svc.dispatchAudioCreateUpload(db, req(uid, { departmentId: A, fileName: "tone.mp3", contentType, size: body.length, title: "Oak St fire", recordedAt }));
  await bucket.file(started.uploadPath).save(body, { contentType, resumable: false, metadata: { metadata: { uploadedBy: uid } } });
  return started;
}

async function transcribed(uid = "officer-a") {
  const speech = fakeSpeech();
  const { recordingId } = await uploaded(uid);
  await svc.dispatchAudioTranscribe(db, req(uid, { departmentId: A, recordingId }), { bucket, speech });
  speech.finish();
  const result = await svc.dispatchAudioCheck(db, req(uid, { departmentId: A, recordingId }), { speech, getClient: extractionClient().getClient });
  assert.equal(result.status, "ready");
  return { recordingId, speech };
}

const recording = async (id) => (await db.doc(`departments/${A}/dispatchAudioRecordings/${id}`).get()).data();

describe("dispatch audio", () => {
  it("reserves an upload for audio types under 50 MB only, for members who may transcribe", async () => {
    const started = await svc.dispatchAudioCreateUpload(db, req("officer-a", { departmentId: A, fileName: "tone.mp3", contentType: "audio/mpeg", size: 1000 }));
    assert.equal(started.uploadPath, `parity/${A}/reportAgents/dispatchAudio/${started.recordingId}/audio.mp3`);
    const rec = await recording(started.recordingId);
    assert.equal(rec.status, "awaiting_upload");
    assert.equal(rec.createdBy, "officer-a");
    await expectCode(svc.dispatchAudioCreateUpload(db, req("officer-a", { departmentId: A, fileName: "x.pdf", contentType: "application/pdf", size: 1000 })), "invalid-argument", /MP3/);
    await expectCode(svc.dispatchAudioCreateUpload(db, req("officer-a", { departmentId: A, fileName: "x.mp3", contentType: "audio/mpeg", size: 51 * 1024 * 1024 })), "invalid-argument", /50 MB/);
    await expectCode(svc.dispatchAudioCreateUpload(db, req("officer-a", { departmentId: A, fileName: "x.mp3", contentType: "audio/mpeg", size: 10, recordedAt: "yesterday" })), "invalid-argument");
    // Firefighters use the report agent but don't transcribe dispatch audio by default.
    await expectCode(svc.dispatchAudioCreateUpload(db, req("ff-a", { departmentId: A, fileName: "x.mp3", contentType: "audio/mpeg", size: 10 })), "permission-denied");
    await expectCode(svc.dispatchAudioCreateUpload(db, req("chief-b", { departmentId: A, fileName: "x.mp3", contentType: "audio/mpeg", size: 10 })), "permission-denied");
    assert.equal((await audits("dispatchAudioAuditEvents")).length, 1);
  });

  it("refuses an upload in the demo department (storage.rules would refuse the file)", async () => {
    await member("forge-demo", "chief-demo", ["fireChief"]);
    await expectCode(svc.dispatchAudioCreateUpload(db, req("chief-demo", { departmentId: "forge-demo", fileName: "tone.mp3", contentType: "audio/mpeg", size: 1000 })), "failed-precondition", /demo department/);
    assert.equal((await db.collection("departments/forge-demo/dispatchAudioRecordings").get()).size, 0);
  });

  it("checks the uploaded file before starting Speech-to-Text", async () => {
    const speech = fakeSpeech();
    const missing = await svc.dispatchAudioCreateUpload(db, req("officer-a", { departmentId: A, fileName: "t.mp3", contentType: "audio/mpeg", size: 100 }));
    await expectCode(svc.dispatchAudioTranscribe(db, req("officer-a", { departmentId: A, recordingId: missing.recordingId }), { bucket, speech }), "failed-precondition", /finished uploading/);
    assert.equal((await recording(missing.recordingId)).status, "failed");
    const fakeAudio = await uploaded("officer-a", { body: Buffer.from("%PDF-1.7 not audio") });
    await expectCode(svc.dispatchAudioTranscribe(db, req("officer-a", { departmentId: A, recordingId: fakeAudio.recordingId }), { bucket, speech }), "invalid-argument", /valid audio/);
    assert.equal(speech.state.started.length, 0);
    assert.equal((await usage()).dispatchAudioTranscribe || 0, 0);
  });

  it("starts batch recognition on the stored file, once", async () => {
    const speech = fakeSpeech();
    const { recordingId, uploadPath } = await uploaded();
    const out = await svc.dispatchAudioTranscribe(db, req("officer-a", { departmentId: A, recordingId }), { bucket, speech });
    assert.equal(out.status, "transcribing");
    assert.deepEqual(speech.state.started, [{ gcsUri: `gs://${BUCKET}/${uploadPath}`, languageCode: "en-US" }]);
    const rec = await recording(recordingId);
    assert.equal(rec.status, "transcribing");
    assert.match(rec.operationName, /op1$/);
    await expectCode(svc.dispatchAudioTranscribe(db, req("officer-a", { departmentId: A, recordingId }), { bucket, speech }), "failed-precondition", /already being transcribed/);
    assert.equal((await usage()).dispatchAudioTranscribe, 1);
  });

  it("maps Speech-to-Text errors and marks the recording failed", async () => {
    const speech = fakeSpeech({ startError: Object.assign(new Error("PERMISSION_DENIED: speech.recognizers.recognize"), { code: 7 }) });
    const { recordingId } = await uploaded();
    await expectCode(svc.dispatchAudioTranscribe(db, req("officer-a", { departmentId: A, recordingId }), { bucket, speech }), "failed-precondition", /isn't set up/);
    const rec = await recording(recordingId);
    assert.equal(rec.status, "failed");
    assert.equal((await usage()).dispatchAudioTranscribe || 0, 0);
  });

  it("finishes: stores the transcript with word timings, then the extraction with clock times", async () => {
    const speech = fakeSpeech();
    const { recordingId } = await uploaded();
    await svc.dispatchAudioTranscribe(db, req("officer-a", { departmentId: A, recordingId }), { bucket, speech });
    const running = await svc.dispatchAudioCheck(db, req("officer-a", { departmentId: A, recordingId }), { speech, getClient: extractionClient().getClient });
    assert.deepEqual(running, { status: "transcribing", progress: 40 });
    speech.finish();
    const claude = extractionClient();
    const done = await svc.dispatchAudioCheck(db, req("officer-a", { departmentId: A, recordingId }), { speech, getClient: claude.getClient });
    assert.equal(done.status, "ready");
    const rec = await recording(recordingId);
    assert.equal(rec.transcript.segments.length, 2);
    assert.equal(rec.transcript.segments[1].start, 95);
    assert.deepEqual(rec.transcript.words[1], { w: "1,", s: 0.4, e: 0.7, c: 0.8 });
    assert.equal(rec.transcript.durationSeconds, 97);
    assert.equal(rec.extraction.address, "412 Oak Street");
    assert.equal(rec.extraction.times[1].clockTime, "2026-12-01T14:31:35");
    assert.equal(rec.extractionModel, "claude-opus-5-5");
    // The phone number in the transcript was removed before it was sent.
    const sent = JSON.stringify(claude.calls[0].messages);
    assert.ok(sent.includes("412 Oak Street") && !sent.includes("555-0101"));
    assert.equal(claude.calls[0].output_config.format.type, "json_schema");
    // Checking again does nothing more.
    assert.deepEqual(await svc.dispatchAudioCheck(db, req("officer-a", { departmentId: A, recordingId }), { speech, getClient: claude.getClient }), { status: "ready" });
    assert.equal(claude.calls.length, 1);
    const actions = (await audits("dispatchAudioAuditEvents")).map((e) => e.action).sort();
    assert.deepEqual(actions, ["dispatchAudio.created", "dispatchAudio.extracted", "dispatchAudio.transcribeStarted", "dispatchAudio.transcribed"]);
  });

  it("keeps the transcript when the extraction fails, and can read it again", async () => {
    const speech = fakeSpeech();
    const { recordingId } = await uploaded();
    await svc.dispatchAudioTranscribe(db, req("officer-a", { departmentId: A, recordingId }), { bucket, speech });
    speech.finish();
    const failing = fakeClient([], { fail: Object.assign(new Error("overloaded"), { status: 500 }) });
    const out = await svc.dispatchAudioCheck(db, req("officer-a", { departmentId: A, recordingId }), { speech, getClient: failing.getClient });
    assert.equal(out.status, "transcribed");
    assert.ok(out.extractionError);
    assert.equal((await recording(recordingId)).transcript.segments.length, 2);
    assert.equal((await usage()).dispatchAudioExtract || 0, 0);
    const again = await svc.dispatchAudioExtract(db, req("officer-a", { departmentId: A, recordingId }), { getClient: extractionClient().getClient });
    assert.equal(again.status, "ready");
  });

  it("records a failed transcription", async () => {
    const speech = fakeSpeech({ result: { done: true, error: "Audio can't be decoded" } });
    const { recordingId } = await uploaded();
    await svc.dispatchAudioTranscribe(db, req("officer-a", { departmentId: A, recordingId }), { bucket, speech });
    speech.finish();
    await expectCode(svc.dispatchAudioCheck(db, req("officer-a", { departmentId: A, recordingId }), { speech, getClient: extractionClient().getClient }), "failed-precondition", /decoded/);
    assert.equal((await recording(recordingId)).status, "failed");
  });

  it("re-times the extraction when the start time changes", async () => {
    const { recordingId } = await transcribed();
    await svc.dispatchAudioUpdate(db, req("officer-a", { departmentId: A, recordingId, recordedAt: "2026-12-01T15:00", title: "Renamed" }));
    const rec = await recording(recordingId);
    assert.equal(rec.title, "Renamed");
    assert.equal(rec.extraction.times[1].clockTime, "2026-12-01T15:01:35");
  });

  it("links an Active911 alert from the department's synced list", async () => {
    await db.doc(`departments/${A}/lists/hlfd-rms-active911-alerts`).set({ items: [{ id: "a1", description: "STRUCTURE FIRE", address: "412 OAK ST", city: "Hernando", units: "E1 M4", sentAt: "2026-12-01 14:30:00" }] });
    const { alerts } = await svc.dispatchAudioRecentAlerts(db, req("officer-a", { departmentId: A }));
    assert.deepEqual(alerts.map((a) => a.id), ["a1"]);
    const { recordingId } = await svc.dispatchAudioCreateUpload(db, req("officer-a", { departmentId: A, fileName: "t.mp3", contentType: "audio/mpeg", size: 10, active911AlertId: "a1" }));
    assert.equal((await recording(recordingId)).active911Alert.address, "412 OAK ST, Hernando");
    await expectCode(svc.dispatchAudioCreateUpload(db, req("officer-a", { departmentId: A, fileName: "t.mp3", contentType: "audio/mpeg", size: 10, active911AlertId: "nope" })), "not-found");
  });

  it("starts a NERIS draft from a recording as the agent's proposals", async () => {
    const { recordingId } = await transcribed();
    const fake = fakeClient([
      toolUse("propose_changes", { changes: [change("incidentAddress", { value: "412 Oak Street" }), change("core.incident_final_type", { values: [STRUCTURE] })] }),
      toolUse("propose_unit", { unitId: "E1", dispatchTime: "2026-12-01T14:30", enrouteTime: "", arrivalTime: "2026-12-01T14:31:35", clearTime: "", reason: "Dispatch recording" }),
      final("From the recording I proposed the address, type and Engine 1's times. Were people present?"),
    ]);
    const result = await svc.reportAgentSend(db, req("officer-a", { departmentId: A, requestId: rid(), reportId: "NERIS-1", report: draft(), message: "", dispatchAudioId: recordingId }), { getClient: fake.getClient });
    assert.deepEqual(result.proposals.map((p) => p.field), ["incidentAddress", "core.incident_final_type", "unit"]);
    const sent = fake.calls[0].messages.at(-1).content;
    assert.match(sent, /<dispatch_recording>/);
    assert.match(sent, /412 Oak Street/);
    assert.ok(!sent.includes("555-0101"));
    const rec = await recording(recordingId);
    assert.deepEqual(rec.nerisDrafts.map((d) => [d.reportId, d.uid]), [["NERIS-1", "officer-a"]]);
    assert.equal((await conversation("officer-a")).dispatchAudioId, recordingId);
    // A member without the dispatch audio permission can't pull a recording into a conversation.
    await expectCode(svc.reportAgentSend(db, req("ff-a", { departmentId: A, requestId: rid(), reportId: "NERIS-1", report: draft(), message: "", dispatchAudioId: recordingId }), { getClient: fake.getClient }), "permission-denied");
  });

  it("needs a finished recording to start a draft", async () => {
    const { recordingId } = await uploaded();
    await expectCode(svc.reportAgentSend(db, req("officer-a", { departmentId: A, requestId: rid(), reportId: "NERIS-1", report: draft(), message: "", dispatchAudioId: recordingId }), { getClient: fakeClient([]).getClient }), "failed-precondition", /transcribed/);
  });

  it("lets only the uploader delete a recording, and removes the audio", async () => {
    const { recordingId, uploadPath } = await uploaded("officer-a");
    await expectCode(svc.dispatchAudioDelete(db, req("chief-a", { departmentId: A, recordingId }), { bucket }), "permission-denied");
    await svc.dispatchAudioDelete(db, req("officer-a", { departmentId: A, recordingId }), { bucket });
    assert.equal((await db.doc(`departments/${A}/dispatchAudioRecordings/${recordingId}`).get()).exists, false);
    assert.equal((await bucket.file(uploadPath).exists())[0], false);
    await expectCode(svc.dispatchAudioDelete(db, req("officer-a", { departmentId: A, recordingId }), { bucket }), "not-found");
  });

  it("keeps departments apart", async () => {
    const { recordingId } = await uploaded();
    const speech = fakeSpeech();
    await expectCode(svc.dispatchAudioTranscribe(db, req("chief-b", { departmentId: B, recordingId }), { bucket, speech }), "not-found");
    await expectCode(svc.dispatchAudioCheck(db, req("chief-b", { departmentId: B, recordingId }), { speech, getClient: extractionClient().getClient }), "not-found");
    await expectCode(svc.dispatchAudioTranscribe(db, req("chief-b", { departmentId: A, recordingId }), { bucket, speech }), "permission-denied");
  });
});
