// Members' own health records (docs/parity/exposures.md): Firestore and Storage rules,
// against the local emulators. Member-added records live in healthRecordEntries with the
// other health records, so the same confidential read rule covers them: a member never
// reads them directly (not even their own pending one; exposureMemberHistory serves it),
// never another member's, and never writes from the browser (only the callables do). The
// department-admin role bypass stays absent. Documents: a member uploads only to their
// own health record while it is pending and was added by them.
// Run: npm run test:rules
import { after, before, beforeEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from "firebase/firestore";
import { getBytes, ref, uploadString } from "firebase/storage";

const PROJECT_ID = "demo-forge-rms";
const FIRESTORE_RULES = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
const STORAGE_RULES = readFileSync(new URL("../../storage.rules", import.meta.url), "utf8");
function emulatorAddress(name, fallbackPort) {
  const [host, port] = (process.env[name] || `127.0.0.1:${fallbackPort}`).split(":");
  return { host, port: Number(port) };
}
// The Storage emulator keeps files between tests, so every test gets its own department.
let run = 0;
let A = "mhr-dept-a-0";
let env;

const USERS = {
  ffa: { grant: { reportExposure: true } },
  ffb: { grant: { reportExposure: true } },
  viewer: { grant: { viewExposureRecords: true, reportExposure: true } },
  manager: { grant: { manageExposureRecords: true, reportExposure: true } },
  itAdmin: { grant: { reportExposure: true, manageSystemSettings: true }, roleIds: ["itAdmin"] },
  chief: { grant: { reportExposure: true }, roleIds: ["fireChief"] },
};
const HEALTH = "healthRecordEntries";

const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const st = (uid) => as(uid).storage();
const path = (id) => `departments/${A}/${HEALTH}/${id}`;
const filePath = (owner, recordId, name = "abcdefgh0001.pdf") => `parity/${A}/exposures/${owner}/${recordId}/${name}`;
const pdf = (uid) => ({ contentType: "application/pdf", customMetadata: { uploadedBy: uid } });
const upload = (uid, p) => uploadString(ref(st(uid), p), "%PDF-1.4", "raw", pdf(uid));

async function seedHealth(id, memberUid, { status = "pending", source = "member" } = {}) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path(id)), { id, memberUid, personnelId: `P-${memberUid}`, status, source, type: "physical", date: "2026-11-01" });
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
  A = `mhr-dept-a-${run}`;
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) {
      const roleIds = u.roleIds || ["firefighter"];
      await setDoc(doc(d, `departments/${A}/users/${uid}`), { uid, role: roleIds[0], roleIds, status: "active", departmentId: A, personnelId: `P-${uid}` });
      await setDoc(doc(d, `departments/${A}/memberGrants/${uid}`), { permissions: u.grant });
    }
  });
  await seedHealth("HR-a-pending", "ffa");
  await seedHealth("HR-a-verified", "ffa", { status: "active" });
  await seedHealth("HR-a-officer", "ffa", { status: "active", source: "officer" });
  await seedHealth("HR-b-pending", "ffb");
});

describe("member-added health records in Firestore", () => {
  it("a member can't read another member's record, nor query for them", async () => {
    await assertFails(getDoc(doc(fs("ffa"), path("HR-b-pending"))));
    await assertFails(getDocs(query(collection(fs("ffa"), `departments/${A}/${HEALTH}`), where("memberUid", "==", "ffb"))));
  });

  it("a member doesn't read even their own pending record directly", async () => {
    await assertFails(getDoc(doc(fs("ffa"), path("HR-a-pending"))));
    await assertFails(getDocs(query(collection(fs("ffa"), `departments/${A}/${HEALTH}`), where("memberUid", "==", "ffa"))));
    await assertFails(getDocs(query(collection(fs("ffa"), `departments/${A}/${HEALTH}`), where("status", "==", "pending"))));
  });

  it("officers with view or manage read them, pending ones included", async () => {
    for (const uid of ["viewer", "manager"]) {
      await assertSucceeds(getDoc(doc(fs(uid), path("HR-b-pending"))));
      await assertSucceeds(getDocs(query(collection(fs(uid), `departments/${A}/${HEALTH}`), where("status", "==", "pending"))));
    }
  });

  it("department admin roles still get no bypass", async () => {
    for (const uid of ["itAdmin", "chief"]) {
      await assertFails(getDoc(doc(fs(uid), path("HR-a-pending"))));
      await assertFails(getDocs(collection(fs(uid), `departments/${A}/${HEALTH}`)));
    }
  });

  it("nobody writes from the browser: no self-submitted, self-verified or withdrawn record", async () => {
    await assertFails(setDoc(doc(fs("ffa"), path("HR-new")), { id: "HR-new", memberUid: "ffa", personnelId: "P-ffa", status: "pending", source: "member", type: "physical" }));
    await assertFails(updateDoc(doc(fs("ffa"), path("HR-a-pending")), { status: "active" }));
    await assertFails(updateDoc(doc(fs("ffa"), path("HR-a-pending")), { status: "withdrawn" }));
    await assertFails(deleteDoc(doc(fs("ffa"), path("HR-a-pending"))));
    await assertFails(updateDoc(doc(fs("ffb"), path("HR-a-pending")), { notes: "x" }));
    await assertFails(updateDoc(doc(fs("manager"), path("HR-a-pending")), { status: "active" }));
    await assertFails(setDoc(doc(fs("itAdmin"), path("HR-x")), { id: "HR-x", memberUid: "ffa" }));
  });
});

describe("documents on a member's own health record", () => {
  it("the member uploads to their own pending record only", async () => {
    await assertSucceeds(upload("ffa", filePath("ffa", "HR-a-pending")));
    // Verified, or entered by an officer: only officers add documents now.
    await assertFails(upload("ffa", filePath("ffa", "HR-a-verified")));
    await assertFails(upload("ffa", filePath("ffa", "HR-a-officer")));
    // Someone else's record, in their folder or in mine.
    await assertFails(upload("ffa", filePath("ffb", "HR-b-pending")));
    await assertFails(upload("ffa", filePath("ffa", "HR-b-pending")));
    // No record with that id.
    await assertFails(upload("ffa", filePath("ffa", "HR-missing")));
    // Department admin roles get no bypass.
    await assertFails(upload("itAdmin", filePath("ffa", "HR-a-pending", "abcdefgh0002.pdf")));
  });

  it("the member reads their own folder, not another member's; officers who manage upload anywhere", async () => {
    const p = filePath("ffa", "HR-a-pending", "abcdefgh0003.pdf");
    await assertSucceeds(upload("ffa", p));
    await assertSucceeds(getBytes(ref(st("ffa"), p)));
    await assertFails(getBytes(ref(st("ffb"), p)));
    await assertFails(getBytes(ref(st("itAdmin"), p)));
    await assertSucceeds(getBytes(ref(st("viewer"), p)));
    await assertSucceeds(upload("manager", filePath("ffa", "HR-a-verified", "abcdefgh0004.pdf")));
    await assertFails(upload("viewer", filePath("ffa", "HR-a-pending", "abcdefgh0005.pdf")));
  });
});
