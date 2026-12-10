// Controlled substances ledger (EMS E5) security rules, against the local emulators.
// Members with a controlled substance permission read the ledger, containers, balances,
// pending witness actions and discrepancies; the audit trail needs view or manage.
// Nobody writes any of it from a browser (Cloud Functions do). Receipts and DEA forms in
// Storage are uploaded once by crews or managers, read by the same members, never replaced.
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

const COLLECTIONS = [
  "emsControlledEntries", "emsControlledBalances", "emsControlledContainers", "emsControlledPending",
  "emsControlledDiscrepancies", "emsControlledChain", "emsControlledSettings", "emsControlledAttachments",
];
const AUDIT = "emsControlledAuditEvents";

const USERS = {
  viewer: { dept: "A", grant: { viewControlledSubstances: true } },
  crew: { dept: "A", grant: { useControlledSubstances: true } },
  manager: { dept: "A", grant: { manageControlledSubstances: true } },
  medsOnly: { dept: "A", grant: { viewEmsMedications: true, manageEmsMedications: true } },
  none: { dept: "A", grant: { viewSchedule: true } },
  other: { dept: "B", grant: { viewControlledSubstances: true, useControlledSubstances: true, manageControlledSubstances: true } },
};
const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const st = (uid) => as(uid).storage();
const path = (c, id = "x1") => `departments/${A}/${c}/${id}`;
const filePath = (name = "receipt0001.pdf", entryId = "R-entry1") => `parity/${A}/controlledSubstances/${entryId}/${name}`;
const pdf = { contentType: "application/pdf" };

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
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) {
      const dept = u.dept === "A" ? A : B;
      await setDoc(doc(d, `departments/${dept}/users/${uid}`), { uid, role: "firefighter", roleIds: ["firefighter"], status: "active", departmentId: dept });
      await setDoc(doc(d, `departments/${dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    for (const c of [...COLLECTIONS, AUDIT]) await setDoc(doc(d, path(c)), { id: "x1", status: "pending", seq: 1 });
  });
});

describe("controlled substance reads", () => {
  it("view, use and manage read the ledger and everything around it", async () => {
    for (const uid of ["viewer", "crew", "manager"]) {
      for (const c of COLLECTIONS) await assertSucceeds(getDoc(doc(fs(uid), path(c))));
    }
    await assertSucceeds(getDocs(query(collection(fs("crew"), `departments/${A}/emsControlledPending`), where("status", "==", "pending"))));
  });

  it("the audit trail needs view or manage; crews can't read it", async () => {
    await assertSucceeds(getDoc(doc(fs("viewer"), path(AUDIT))));
    await assertSucceeds(getDoc(doc(fs("manager"), path(AUDIT))));
    await assertFails(getDoc(doc(fs("crew"), path(AUDIT))));
  });

  it("medication permissions, other permissions and other departments read nothing", async () => {
    for (const uid of ["medsOnly", "none", "other"]) {
      for (const c of [...COLLECTIONS, AUDIT]) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
  });

  it("nothing is readable when the plan leaves out EMS Management", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["schedule"] });
    });
    for (const c of COLLECTIONS) await assertFails(getDoc(doc(fs("manager"), path(c))));
  });
});

describe("controlled substance writes", () => {
  it("no browser writes the ledger, balances, the chain, pending actions or discrepancies (a forged witness included)", async () => {
    for (const uid of ["manager", "crew", "other"]) {
      for (const c of [...COLLECTIONS, AUDIT]) {
        await assertFails(setDoc(doc(fs(uid), path(c, "new1")), { id: "new1" }));
        await assertFails(updateDoc(doc(fs(uid), path(c)), { status: "witnessed", witness: { uid: "someone-else" } }));
        await assertFails(deleteDoc(doc(fs(uid), path(c))));
      }
    }
  });
});

describe("receipts and DEA forms in Storage", () => {
  it("crews and managers upload a PDF or image once; it can't be replaced or deleted", async () => {
    await assertSucceeds(uploadString(ref(st("manager"), filePath()), "pdf", "raw", pdf));
    await assertSucceeds(uploadString(ref(st("crew"), filePath("photo00001.jpg")), "img", "raw", { contentType: "image/jpeg" }));
    await assertFails(uploadString(ref(st("manager"), filePath()), "pdf2", "raw", pdf));
    await assertFails(deleteObject(ref(st("manager"), filePath())));
    await assertFails(uploadString(ref(st("manager"), filePath("script0001.html")), "x", "raw", { contentType: "text/html" }));
    await assertFails(uploadString(ref(st("manager"), filePath("short.pdf")), "x", "raw", pdf));
  });

  it("viewers read but can't upload; others can do neither", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await uploadString(ref(ctx.storage(), filePath()), "pdf", "raw", pdf);
    });
    for (const uid of ["viewer", "crew", "manager"]) await assertSucceeds(getBytes(ref(st(uid), filePath())));
    for (const uid of ["medsOnly", "none", "other"]) await assertFails(getBytes(ref(st(uid), filePath())));
    await assertFails(uploadString(ref(st("viewer"), filePath("other00001.pdf")), "pdf", "raw", pdf));
    await assertFails(uploadString(ref(st("other"), filePath("other00002.pdf")), "pdf", "raw", pdf));
  });
});
