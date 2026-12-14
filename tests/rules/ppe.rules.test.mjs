// PPE & SCBA security rules (docs/parity/PLAN.md workstream "ppe"), against the local
// Firestore and Storage emulators. Members with a PPE permission read gear, history,
// providers, work orders, SCBA tests, imports and settings; only managers read the audit
// trail and the reminder log;
// nobody writes them (Cloud Functions do). Storage: item files, members' own report
// photos and work order documents under parity/{d}/ppe/.
// Run: npx firebase emulators:exec --only firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/rules/ppe.rules.test.mjs"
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

const READABLE = ["ppeItems", "ppeEvents", "ppeSettings", "ppeProviders", "ppeWorkOrders", "scbaTests", "scbaFitTests", "ppeImports"];
const MANAGERS_ONLY = ["ppeAuditEvents", "ppeReminderLog"];
const ALL = [...READABLE, ...MANAGERS_ONLY];

const USERS = {
  viewer: { dept: "A", grant: { viewPpe: true } },
  servicer: { dept: "A", grant: { servicePpe: true } },
  manager: { dept: "A", grant: { managePpe: true } },
  member: { dept: "A", grant: { viewSchedule: true } },
  other: { dept: "B", grant: { viewPpe: true, servicePpe: true, managePpe: true } },
};
const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const st = (uid) => as(uid).storage();
const path = (c, id = "x1") => `departments/${A}/${c}/${id}`;
const meta = (uid, contentType = "image/jpeg") => ({ contentType, customMetadata: { uploadedBy: uid } });
const itemFile = (name = "photo12345.jpg") => `parity/${A}/ppe/items/G-1/${name}`;
const reportFile = (uid, name = "tear123456.jpg") => `parity/${A}/ppe/reports/${uid}/${name}`;
const woFile = (name = "invoice123.pdf") => `parity/${A}/ppe/workOrders/WO-1/${name}`;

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
      await setDoc(doc(d, `departments/${dept}/users/${uid}`), { uid, role: "firefighter", roleIds: ["firefighter"], status: "active", departmentId: dept });
      await setDoc(doc(d, `departments/${dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    for (const c of ALL) await setDoc(doc(d, path(c)), { id: "x1", status: "in_service", assigneeUid: "member" });
  });
});

describe("PPE reads", () => {
  it("anyone with a PPE permission reads gear, history, providers, work orders, tests and settings", async () => {
    for (const uid of ["viewer", "servicer", "manager"]) {
      for (const c of READABLE) await assertSucceeds(getDoc(doc(fs(uid), path(c))));
    }
    await assertSucceeds(getDocs(query(collection(fs("viewer"), `departments/${A}/ppeItems`), where("status", "==", "in_service"))));
  });

  it("only managers read the audit trail and the reminder log", async () => {
    for (const c of MANAGERS_ONLY) {
      await assertSucceeds(getDoc(doc(fs("manager"), path(c))));
      for (const uid of ["viewer", "servicer"]) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
    await assertFails(getDocs(collection(fs("viewer"), `departments/${A}/ppeReminderLog`)));
    await assertSucceeds(getDocs(collection(fs("manager"), `departments/${A}/ppeReminderLog`)));
  });

  it("members without one (even for their own gear) and other departments read nothing", async () => {
    for (const uid of ["member", "other"]) {
      for (const c of ALL) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
  });

  it("nothing is readable when the plan leaves out PPE & SCBA", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["schedule"] });
    });
    for (const c of ALL) await assertFails(getDoc(doc(fs("manager"), path(c))));
  });
});

describe("PPE writes", () => {
  it("no browser writes any PPE or SCBA record", async () => {
    for (const uid of ["manager", "other"]) {
      for (const c of ALL) {
        await assertFails(setDoc(doc(fs(uid), path(c, "new1")), { id: "new1" }));
        await assertFails(updateDoc(doc(fs(uid), path(c)), { status: "retired" }));
        await assertFails(deleteDoc(doc(fs(uid), path(c))));
      }
    }
  });
});

describe("PPE files", () => {
  it("servicers and managers add item photos and PDFs once; viewers read them; others can't", async () => {
    await assertSucceeds(uploadString(ref(st("servicer"), itemFile()), "img", "raw", meta("servicer")));
    await assertSucceeds(uploadString(ref(st("manager"), itemFile("manual1234.pdf")), "pdf", "raw", meta("manager", "application/pdf")));
    await assertFails(uploadString(ref(st("servicer"), itemFile()), "img2", "raw", meta("servicer")));
    await assertFails(uploadString(ref(st("viewer"), itemFile("viewer1234.jpg")), "img", "raw", meta("viewer")));
    await assertFails(uploadString(ref(st("member"), itemFile("member1234.jpg")), "img", "raw", meta("member")));
    await assertFails(uploadString(ref(st("other"), itemFile("other12345.jpg")), "img", "raw", meta("other")));
    await assertFails(uploadString(ref(st("servicer"), itemFile("script1234.html")), "x", "raw", meta("servicer", "text/html")));
    await assertFails(uploadString(ref(st("servicer"), itemFile("noowner123.jpg")), "img", "raw", { contentType: "image/jpeg" }));
    for (const uid of ["viewer", "servicer", "manager"]) await assertSucceeds(getBytes(ref(st(uid), itemFile())));
    for (const uid of ["member", "other"]) await assertFails(getBytes(ref(st(uid), itemFile())));
    await assertFails(deleteObject(ref(st("manager"), itemFile())));
  });

  it("members add photos to their own report folder only; PPE staff read them", async () => {
    await assertSucceeds(uploadString(ref(st("member"), reportFile("member")), "img", "raw", meta("member")));
    await assertFails(uploadString(ref(st("member"), reportFile("viewer")), "img", "raw", meta("member")));
    await assertFails(uploadString(ref(st("member"), reportFile("member", "report1234.pdf")), "pdf", "raw", meta("member", "application/pdf")));
    await assertFails(uploadString(ref(st("other"), `parity/${A}/ppe/reports/other/x123456789.jpg`), "img", "raw", meta("other")));
    await assertSucceeds(getBytes(ref(st("member"), reportFile("member"))));
    await assertSucceeds(getBytes(ref(st("viewer"), reportFile("member"))));
    await assertFails(getBytes(ref(st("other"), reportFile("member"))));
  });

  it("only managers add work order documents", async () => {
    await assertSucceeds(uploadString(ref(st("manager"), woFile()), "pdf", "raw", meta("manager", "application/pdf")));
    await assertFails(uploadString(ref(st("servicer"), woFile("svc1234567.pdf")), "pdf", "raw", meta("servicer", "application/pdf")));
    await assertSucceeds(getBytes(ref(st("viewer"), woFile())));
    await assertFails(getBytes(ref(st("member"), woFile())));
  });

  it("other parity folders stay closed to PPE permissions", async () => {
    await assertFails(uploadString(ref(st("manager"), `parity/${A}/exposures/x/photo12345.jpg`), "img", "raw", meta("manager")));
    await assertFails(uploadString(ref(st("manager"), `parity/${A}/ppe/other/photo12345.jpg`), "img", "raw", meta("manager")));
  });
});
