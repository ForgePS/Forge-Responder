// Permits and plan review security rules (docs/parity/PLAN.md workstream 4), against the
// Firestore and Storage emulators. Permit and plan review collections are readable with a
// view, process or inspections permission and the Inspections plan module; nobody writes
// them from the browser (Cloud Functions do). Staff who process upload permit documents
// and plan sets under their own name; nobody replaces or deletes them from the browser.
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
let A = "permits-a-0";
let B = "permits-b-0";
let env;

const PERMIT = ["permitTypes", "permitRecords", "permitSettings", "permitCounters", "permitAuditEvents"];
const PLAN = ["planReviewSubmittals", "planReviewCycles", "planReviewComments", "planReviewSettings", "planReviewCounters", "planReviewAuditEvents"];

const USERS = {
  permitViewer: { dept: "A", grant: { viewPermits: true } },
  permitManager: { dept: "A", grant: { managePermits: true } },
  planViewer: { dept: "A", grant: { viewPlanReviews: true } },
  planReviewer: { dept: "A", grant: { reviewPlans: true } },
  inspector: { dept: "A", grant: { editInspections: true } },
  inspectionsViewer: { dept: "A", grant: { viewInspections: true } },
  none: { dept: "A", grant: { viewSchedule: true } },
  other: { dept: "B", grant: { managePermits: true, reviewPlans: true, viewPermits: true, viewPlanReviews: true } },
};

const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const st = (uid) => as(uid).storage();
const path = (c, id = "x1") => `departments/${A}/${c}/${id}`;
const filePath = (area = "permits", name = "file00000001.pdf", record = "PA-1") => `parity/${A}/permits/${area}/${record}/${name}`;
const pdf = (uid) => ({ contentType: "application/pdf", customMetadata: { uploadedBy: uid } });
const upload = (uid, p = filePath(), meta = pdf(uid)) => uploadString(ref(st(uid), p), "%PDF-1.4", "raw", meta);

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
  A = `permits-a-${run}`;
  B = `permits-b-${run}`;
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) {
      const dept = u.dept === "A" ? A : B;
      await setDoc(doc(d, `departments/${dept}/users/${uid}`), { uid, role: "firefighter", roleIds: ["firefighter"], status: "active", departmentId: dept });
      await setDoc(doc(d, `departments/${dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    for (const c of [...PERMIT, ...PLAN]) await setDoc(doc(d, path(c)), { id: "x1", status: "issued", submittalId: "S1" });
  });
});

describe("permit and plan review reads", () => {
  it("permit permissions read permit collections only; plan review permissions read plan review only", async () => {
    for (const uid of ["permitViewer", "permitManager"]) {
      for (const c of PERMIT) await assertSucceeds(getDoc(doc(fs(uid), path(c))));
      for (const c of PLAN) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
    for (const uid of ["planViewer", "planReviewer"]) {
      for (const c of PLAN) await assertSucceeds(getDoc(doc(fs(uid), path(c))));
      for (const c of PERMIT) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
    await assertSucceeds(getDocs(query(collection(fs("planViewer"), `departments/${A}/planReviewComments`), where("submittalId", "==", "S1"))));
  });

  it("inspections staff read both", async () => {
    for (const uid of ["inspector", "inspectionsViewer"]) {
      for (const c of [...PERMIT, ...PLAN]) await assertSucceeds(getDoc(doc(fs(uid), path(c))));
    }
  });

  it("members without a permission, and other departments, read nothing", async () => {
    for (const uid of ["none", "other"]) {
      for (const c of [...PERMIT, ...PLAN]) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
  });

  it("nothing is readable when the plan leaves out Inspections", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["schedule"] });
    });
    for (const c of [...PERMIT, ...PLAN]) await assertFails(getDoc(doc(fs("permitManager"), path(c))));
  });
});

describe("permit and plan review writes", () => {
  it("no browser writes a permit, a counter, a comment or an audit event", async () => {
    for (const uid of ["permitManager", "planReviewer", "inspector", "other"]) {
      for (const c of [...PERMIT, ...PLAN]) {
        await assertFails(setDoc(doc(fs(uid), path(c, "new1")), { id: "new1" }));
        await assertFails(updateDoc(doc(fs(uid), path(c)), { status: "approved" }));
        await assertFails(deleteDoc(doc(fs(uid), path(c))));
      }
    }
  });
});

describe("permit documents and plan sets in Storage", () => {
  it("staff who process upload under their own name; viewers read; nobody overwrites or deletes", async () => {
    await assertSucceeds(upload("permitManager"));
    await assertSucceeds(upload("inspector", filePath("permits", "photo0000001.jpg"), { contentType: "image/jpeg", customMetadata: { uploadedBy: "inspector" } }));
    await assertSucceeds(upload("planReviewer", filePath("planReviews", "plans0000001.pdf", "PR-1")));
    for (const uid of ["permitViewer", "inspectionsViewer", "permitManager"]) await assertSucceeds(getBytes(ref(st(uid), filePath())));
    await assertSucceeds(getBytes(ref(st("planViewer"), filePath("planReviews", "plans0000001.pdf", "PR-1"))));
    await assertFails(getBytes(ref(st("planViewer"), filePath())));
    await assertFails(getBytes(ref(st("none"), filePath())));
    await assertFails(getBytes(ref(st("other"), filePath())));
    await assertFails(upload("permitManager"));
    await assertFails(deleteObject(ref(st("permitManager"), filePath())));
  });

  it("refuses viewers, other departments, someone else's name, wrong types and paths", async () => {
    await assertFails(upload("permitViewer"));
    await assertFails(upload("planViewer", filePath("planReviews", "plans0000001.pdf", "PR-1")));
    await assertFails(upload("permitManager", filePath("planReviews", "plans0000001.pdf", "PR-1")));
    await assertFails(upload("planReviewer", filePath()));
    await assertFails(upload("other"));
    await assertFails(upload("permitManager", filePath(), pdf("someoneElse")));
    await assertFails(upload("permitManager", filePath(), { contentType: "application/pdf" }));
    await assertFails(upload("permitManager", filePath("permits", "file00000002.exe"), { contentType: "application/octet-stream", customMetadata: { uploadedBy: "permitManager" } }));
    await assertFails(upload("planReviewer", filePath("planReviews", "plans0000002.png", "PR-1"), { contentType: "image/png", customMetadata: { uploadedBy: "planReviewer" } }));
    await assertFails(upload("permitManager", `parity/${A}/permits/other/PA-1/file00000001.pdf`));
    await assertFails(upload("permitManager", filePath("permits", "short.pdf")));
  });
});
