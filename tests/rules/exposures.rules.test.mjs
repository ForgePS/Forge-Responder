// Health & exposure records (docs/parity/exposures.md): Firestore and Storage rules,
// against the local emulators. Confidential medical records: only viewExposureRecords /
// manageExposureRecords read the collections (department admin roles alone don't); a
// member never reads exposure records directly, not even their own (the
// exposureMemberHistory callable serves those), and never another member's. Nobody
// writes from the browser. Documents: a member reads their own folder and uploads to
// their own open exposure; officers read all and managers upload; nobody replaces or
// deletes a file.
// Run: npm run test:rules
import { after, before, beforeEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from "firebase/firestore";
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
  ffa: { dept: "A", grant: { reportExposure: true } },
  ffb: { dept: "A", grant: { reportExposure: true } },
  viewer: { dept: "A", grant: { viewExposureRecords: true, reportExposure: true } },
  manager: { dept: "A", grant: { manageExposureRecords: true, reportExposure: true } },
  itAdmin: { dept: "A", grant: { reportExposure: true, manageSystemSettings: true }, roleIds: ["itAdmin"] },
  personnelEditor: { dept: "A", grant: { editPersonnel: true, viewPersonnel: true } },
  other: { dept: "B", grant: { viewExposureRecords: true, manageExposureRecords: true, reportExposure: true } },
};
const COLLECTIONS = ["exposureRecords", "healthRecordEntries", "exposureSettings", "exposureAuditEvents"];

const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const st = (uid) => as(uid).storage();
const path = (c, id = "x1") => `departments/${A}/${c}/${id}`;
const filePath = (owner, recordId, name = "abcdefgh0001.pdf") => `parity/${A}/exposures/${owner}/${recordId}/${name}`;
const pdf = (uid) => ({ contentType: "application/pdf", customMetadata: { uploadedBy: uid } });
const upload = (uid, p, meta = pdf(uid)) => uploadString(ref(st(uid), p), "%PDF-1.4", "raw", meta);

async function seedExposure(id, memberUid, status = "reported") {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path("exposureRecords", id)), { id, memberUid, personnelId: `P-${memberUid}`, status, type: "smoke" });
  });
}
async function seedFile(p, uid = "manager") {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await uploadString(ref(ctx.storage(), p), "%PDF-1.4", "raw", pdf(uid));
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
      const roleIds = u.roleIds || ["firefighter"];
      await setDoc(doc(d, `departments/${dept}/users/${uid}`), { uid, role: roleIds[0], roleIds, status: "active", departmentId: dept, personnelId: `P-${uid}` });
      await setDoc(doc(d, `departments/${dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    for (const c of COLLECTIONS) await setDoc(doc(d, path(c)), { id: "x1", memberUid: "ffa", personnelId: "P-ffa", status: "reported" });
    await setDoc(doc(d, path("exposureRecords", "mine-b")), { id: "mine-b", memberUid: "ffb", personnelId: "P-ffb", status: "reported" });
  });
});

describe("exposure and health record reads", () => {
  it("officers with view or manage read every collection and query them", async () => {
    for (const uid of ["viewer", "manager"]) {
      for (const c of COLLECTIONS) await assertSucceeds(getDoc(doc(fs(uid), path(c))));
      await assertSucceeds(getDocs(collection(fs(uid), `departments/${A}/exposureRecords`)));
    }
  });

  it("a member can't read another member's exposure", async () => {
    await assertFails(getDoc(doc(fs("ffb"), path("exposureRecords", "x1"))));
    await assertFails(getDoc(doc(fs("ffa"), path("exposureRecords", "mine-b"))));
    await assertFails(getDocs(query(collection(fs("ffb"), `departments/${A}/exposureRecords`), where("memberUid", "==", "ffa"))));
  });

  it("a member doesn't read even their own directly (the history callable serves it), nor list anything", async () => {
    await assertFails(getDoc(doc(fs("ffa"), path("exposureRecords", "x1"))));
    await assertFails(getDocs(query(collection(fs("ffa"), `departments/${A}/exposureRecords`), where("memberUid", "==", "ffa"))));
    for (const c of COLLECTIONS) await assertFails(getDoc(doc(fs("ffa"), path(c))));
  });

  it("IT admins, personnel editors and other departments read nothing", async () => {
    for (const uid of ["itAdmin", "personnelEditor", "other"]) {
      for (const c of COLLECTIONS) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
  });

  it("nothing is readable when the plan leaves out Personnel", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["schedule"] });
    });
    for (const c of COLLECTIONS) await assertFails(getDoc(doc(fs("manager"), path(c))));
  });
});

describe("exposure and health record writes", () => {
  it("no browser creates, edits or deletes a record, a member's own included", async () => {
    for (const uid of ["ffa", "manager", "other"]) {
      for (const c of COLLECTIONS) {
        await assertFails(setDoc(doc(fs(uid), path(c, "new1")), { id: "new1", memberUid: uid }));
        await assertFails(updateDoc(doc(fs(uid), path(c)), { status: "closed" }));
        await assertFails(deleteDoc(doc(fs(uid), path(c))));
      }
    }
  });
});

describe("exposure documents in Storage", () => {
  it("the member reads their own folder; officers read all; other members, IT admins and other departments don't", async () => {
    const p = filePath("ffa", "x1");
    await seedFile(p);
    await assertSucceeds(getBytes(ref(st("ffa"), p)));
    await assertSucceeds(getBytes(ref(st("viewer"), p)));
    await assertSucceeds(getBytes(ref(st("manager"), p)));
    for (const uid of ["ffb", "itAdmin", "personnelEditor", "other"]) await assertFails(getBytes(ref(st(uid), p)));
  });

  it("a member uploads to their own exposure only while it's open", async () => {
    await seedExposure("e-open", "ffa");
    await seedExposure("e-reviewed", "ffa", "reviewed");
    await seedExposure("e-b", "ffb");
    await assertSucceeds(upload("ffa", filePath("ffa", "e-open")));
    await assertFails(upload("ffa", filePath("ffa", "e-reviewed")));
    // Someone else's exposure, in their folder or in mine.
    await assertFails(upload("ffa", filePath("ffb", "e-b")));
    await assertFails(upload("ffa", filePath("ffa", "e-b")));
    // A health record (no exposure with that id).
    await assertFails(upload("ffa", filePath("ffa", "HR-1")));
  });

  it("refuses wrong types, names, sizes and uploader names", async () => {
    await seedExposure("e-open", "ffa");
    await assertFails(upload("ffa", filePath("ffa", "e-open", "abcdefgh0002.pdf"), { contentType: "text/html", customMetadata: { uploadedBy: "ffa" } }));
    await assertFails(upload("ffa", filePath("ffa", "e-open", "short.pdf")));
    await assertFails(upload("ffa", filePath("ffa", "e-open", "abcdefgh0003.exe")));
    await assertFails(upload("ffa", filePath("ffa", "e-open", "abcdefgh0004.pdf"), { contentType: "application/pdf", customMetadata: { uploadedBy: "manager" } }));
    await assertFails(upload("ffa", filePath("ffa", "e-open", "abcdefgh0005.pdf"), { contentType: "application/pdf" }));
  });

  it("officers who manage records upload to any record; viewers don't", async () => {
    await seedExposure("e-b", "ffb", "reviewed");
    await assertSucceeds(upload("manager", filePath("ffb", "e-b")));
    await assertSucceeds(upload("manager", filePath("unlinked", "HR-9")));
    await assertFails(upload("viewer", filePath("ffb", "e-b", "abcdefgh0009.pdf")));
    await assertFails(upload("other", filePath("ffb", "e-b", "abcdefgh0010.pdf")));
  });

  it("nobody replaces or deletes a file from the browser", async () => {
    await seedExposure("e-open", "ffa");
    const p = filePath("ffa", "e-open");
    await seedFile(p, "ffa");
    await assertFails(upload("ffa", p));
    await assertFails(upload("manager", p));
    await assertFails(deleteObject(ref(st("ffa"), p)));
    await assertFails(deleteObject(ref(st("manager"), p)));
  });
});
