// Report agents security rules (docs/parity/reportAgents.md), against the Firestore and
// Storage emulators: report assistant conversations are private to their member, the
// assistant's audit trail is for admins, dispatch recordings are read by members who may
// transcribe dispatch audio, the browser writes none of them, and the audio upload must
// match the recording reserved by the callable.
// Run: npx firebase emulators:exec --only firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/rules/reportAgents.rules.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";
import { deleteObject, getBytes, ref, uploadString } from "firebase/storage";

const PROJECT_ID = "demo-forge-rms";
const FIRESTORE_RULES = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
const STORAGE_RULES = readFileSync(new URL("../../storage.rules", import.meta.url), "utf8");
function emulatorAddress(name, fallbackPort) {
  const [host, port] = (process.env[name] || `127.0.0.1:${fallbackPort}`).split(":");
  return { host, port: Number(port) };
}
// The Storage emulator keeps files between tests, so every test gets its own departments.
let run = 0;
let A = "dept-a-0";
let B = "dept-b-0";
let env;

const USERS = {
  ff: { dept: "A", role: "firefighter", grant: { useAiAgents: true } },
  ff2: { dept: "A", role: "firefighter", grant: { useAiAgents: true } },
  officer: { dept: "A", role: "companyOfficer", grant: { useAiAgents: true, transcribeDispatchAudio: true } },
  officer2: { dept: "A", role: "companyOfficer", grant: { transcribeDispatchAudio: true } },
  admin: { dept: "A", role: "department_admin", grant: {} },
  none: { dept: "A", role: "firefighter", grant: { viewSchedule: true } },
  other: { dept: "B", role: "companyOfficer", grant: { useAiAgents: true, transcribeDispatchAudio: true } },
};
const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const st = (uid) => as(uid).storage();

const convPath = (uid = "ff") => `departments/${A}/aiAgentConversations/NERIS-1__${uid}`;
const recPath = (id = "rec1") => `departments/${A}/dispatchAudioRecordings/${id}`;
const audioPath = (id = "rec1", ext = "mp3") => `parity/${A}/reportAgents/dispatchAudio/${id}/audio.${ext}`;
const mp3 = (uid, contentType = "audio/mpeg") => ({ contentType, customMetadata: { uploadedBy: uid } });
const upload = (uid, path = audioPath(), meta = mp3(uid)) => uploadString(ref(st(uid), path), "ID3audio", "raw", meta);

async function seedRecording(createdBy = "officer", extra = {}, id = "rec1") {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), recPath(id)), {
      id, status: "awaiting_upload", contentType: "audio/mpeg", createdBy, uploadPath: audioPath(id), ...extra,
    });
  });
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: FIRESTORE_RULES, ...emulatorAddress("FIRESTORE_EMULATOR_HOST", 8080) },
    storage: { rules: STORAGE_RULES, ...emulatorAddress("FIREBASE_STORAGE_EMULATOR_HOST", 9199) },
  });
});
after(async () => { await env?.cleanup(); });

beforeEach(async () => {
  run += 1;
  A = `dept-a-${run}`;
  B = `dept-b-${run}`;
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) {
      const dept = u.dept === "A" ? A : B;
      await setDoc(doc(d, `departments/${dept}/users/${uid}`), { uid, role: u.role, roleIds: [u.role === "department_admin" ? "fireChief" : u.role], status: "active", departmentId: dept });
      await setDoc(doc(d, `departments/${dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    await setDoc(doc(d, convPath("ff")), { id: "NERIS-1__ff", ownerUid: "ff", messages: [], proposals: [] });
    await setDoc(doc(d, convPath("ff2")), { id: "NERIS-1__ff2", ownerUid: "ff2", messages: [], proposals: [] });
    await setDoc(doc(d, `departments/${A}/aiAgentAuditEvents/e1`), { action: "reportAgent.turn", actorUid: "ff" });
    await setDoc(doc(d, recPath("done")), { id: "done", status: "ready", createdBy: "officer", transcript: { text: "Engine 1 respond" } });
    await setDoc(doc(d, `departments/${A}/dispatchAudioAuditEvents/e1`), { action: "dispatchAudio.created" });
  });
});

describe("report assistant conversations", () => {
  it("are read only by the member who had them", async () => {
    await assertSucceeds(getDoc(doc(fs("ff"), convPath("ff"))));
    await assertFails(getDoc(doc(fs("ff"), convPath("ff2"))));
    await assertFails(getDoc(doc(fs("admin"), convPath("ff"))));
    await assertFails(getDoc(doc(fs("none"), convPath("none"))));
    await assertFails(getDoc(doc(fs("other"), convPath("ff"))));
  });

  it("can't be listed, and nobody writes them from the browser", async () => {
    await assertFails(getDocs(collection(fs("ff"), `departments/${A}/aiAgentConversations`)));
    await assertFails(setDoc(doc(fs("ff"), convPath("ff")), { ownerUid: "ff", proposals: [{ status: "accepted" }] }));
    await assertFails(updateDoc(doc(fs("ff"), convPath("ff")), { messages: [] }));
    await assertFails(deleteDoc(doc(fs("ff"), convPath("ff"))));
    await assertFails(setDoc(doc(fs("ff"), convPath("new")), { ownerUid: "ff" }));
  });

  it("are off when the plan doesn't include AI Agents", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["nerisFireReports"] });
    });
    await assertFails(getDoc(doc(fs("ff"), convPath("ff"))));
    await assertFails(getDoc(doc(fs("officer"), recPath("done"))));
  });

  it("their audit trail is for department admins", async () => {
    await assertSucceeds(getDoc(doc(fs("admin"), `departments/${A}/aiAgentAuditEvents/e1`)));
    await assertFails(getDoc(doc(fs("ff"), `departments/${A}/aiAgentAuditEvents/e1`)));
    await assertFails(setDoc(doc(fs("admin"), `departments/${A}/aiAgentAuditEvents/e2`), { action: "x" }));
  });
});

describe("dispatch recordings", () => {
  it("are read by members who may transcribe dispatch audio, in their own department", async () => {
    await assertSucceeds(getDoc(doc(fs("officer"), recPath("done"))));
    await assertSucceeds(getDocs(collection(fs("officer2"), `departments/${A}/dispatchAudioRecordings`)));
    await assertSucceeds(getDoc(doc(fs("officer"), `departments/${A}/dispatchAudioAuditEvents/e1`)));
    await assertFails(getDoc(doc(fs("ff"), recPath("done"))));
    await assertFails(getDoc(doc(fs("other"), recPath("done"))));
  });

  it("are never written from the browser", async () => {
    await assertFails(setDoc(doc(fs("officer"), recPath("x")), { status: "awaiting_upload", createdBy: "officer" }));
    await assertFails(updateDoc(doc(fs("officer"), recPath("done")), { status: "awaiting_upload" }));
    await assertFails(deleteDoc(doc(fs("officer"), recPath("done"))));
  });
});

describe("dispatch audio files", () => {
  it("the member who reserved the recording uploads one audio file of the reserved type", async () => {
    await seedRecording("officer");
    await assertFails(upload("officer2"));
    await assertFails(upload("officer", audioPath("rec1", "wav")), "wrong extension for the reservation");
    await assertFails(upload("officer", audioPath(), mp3("officer", "audio/wav")), "type differs from the reservation");
    await assertFails(upload("officer", audioPath(), mp3("someone-else")), "uploadedBy must be the uploader");
    await assertFails(upload("officer", audioPath(), { contentType: "application/pdf", customMetadata: { uploadedBy: "officer" } }));
    await assertSucceeds(upload("officer"));
    await assertFails(upload("officer"), "never replaced");
    await assertFails(deleteObject(ref(st("officer"), audioPath())));
  });

  it("needs a reservation that is still waiting for its upload", async () => {
    await assertFails(upload("officer", audioPath("nothing")));
    await seedRecording("officer", { status: "transcribing" });
    await assertFails(upload("officer"));
  });

  it("is refused for members without the permission and other departments", async () => {
    await seedRecording("ff");
    await assertFails(upload("ff"));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `departments/${A}/dispatchAudioRecordings/rec2`), { id: "rec2", status: "awaiting_upload", contentType: "audio/mpeg", createdBy: "other", uploadPath: audioPath("rec2") });
    });
    await assertFails(upload("other", audioPath("rec2")));
  });

  it("is played back by members who may transcribe dispatch audio", async () => {
    await seedRecording("officer");
    await assertSucceeds(upload("officer"));
    await assertSucceeds(getBytes(ref(st("officer2"), audioPath())));
    await assertFails(getBytes(ref(st("ff"), audioPath())));
    await assertFails(getBytes(ref(st("other"), audioPath())));
  });
});
