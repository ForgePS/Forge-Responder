// Response performance, accreditation and EMS performance security rules (parity
// workstream "performance"), against the local Firestore and Storage emulators.
// Readers need the matching view permission and module; nobody writes from the browser
// (Cloud Functions do); audit events are for managers only.
// Run: firebase emulators:exec --only firestore,storage --project demo-forge-rms
//      "node --test --test-concurrency=1 tests/rules/performance.rules.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query, setDoc, updateDoc, where } from "firebase/firestore";
import { getBytes, ref, uploadString } from "firebase/storage";

const PROJECT_ID = "demo-forge-rms";
const FIRESTORE_RULES = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
const STORAGE_RULES = readFileSync(new URL("../../storage.rules", import.meta.url), "utf8");
function emulatorAddress(name, fallbackPort) {
  const [host, port] = (process.env[name] || `127.0.0.1:${fallbackPort}`).split(":");
  return { host, port: Number(port) };
}
const A = "dept-a";
const B = "dept-b";
let env;

const RESPONSE = ["responsePerfRows", "responsePerfAnomalies", "responsePerfMeta", "responsePerfSettings"];
const EMS = ["responsePerfEmsRows", "responsePerfEmsMeta"];
const ACCREDITATION = ["accreditationSettings", "accreditationIsoYears"];
const AUDIT = "responsePerfAuditEvents";
const ALL = [...RESPONSE, ...EMS, ...ACCREDITATION, AUDIT];

const USERS = {
  viewer: { dept: A, grant: { viewResponsePerformance: true } },
  accreditor: { dept: A, grant: { viewAccreditationReports: true } },
  emsViewer: { dept: A, grant: { viewEmsPerformance: true } },
  manager: { dept: A, grant: { manageResponsePerformance: true, viewResponsePerformance: true } },
  heatZoneManager: { dept: A, grant: { manageHeatZoneSettings: true } },
  member: { dept: A, grant: { viewSchedule: true } },
  other: { dept: B, grant: { viewResponsePerformance: true, viewAccreditationReports: true, viewEmsPerformance: true, manageResponsePerformance: true } },
};

const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const path = (c, id = "x1") => `departments/${A}/${c}/${id}`;
const canRead = (uid, c) => assertSucceeds(getDoc(doc(fs(uid), path(c))));
const cantRead = (uid, c) => assertFails(getDoc(doc(fs(uid), path(c))));

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: FIRESTORE_RULES, ...emulatorAddress("FIRESTORE_EMULATOR_HOST", 8080) },
    storage: { rules: STORAGE_RULES, ...emulatorAddress("FIREBASE_STORAGE_EMULATOR_HOST", 9199) },
  });
});
after(async () => { await env?.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) {
      await setDoc(doc(d, `departments/${u.dept}/users/${uid}`), { uid, role: "firefighter", roleIds: ["firefighter"], status: "active", departmentId: u.dept });
      await setDoc(doc(d, `departments/${u.dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    for (const c of ALL) await setDoc(doc(d, path(c)), { id: "x1", month: "2026-11", date: "2026-11-02", status: "open" });
  });
});

describe("reads", () => {
  it("response performance viewers read rows, flags, summary and settings, not EMS, ISO or audit", async () => {
    for (const c of RESPONSE) await canRead("viewer", c);
    for (const c of [...EMS, ...ACCREDITATION, AUDIT]) await cantRead("viewer", c);
    await assertSucceeds(getDocs(query(collection(fs("viewer"), `departments/${A}/responsePerfRows`), where("month", ">=", "2026-01"), where("month", "<=", "2026-12"))));
    await assertSucceeds(getDocs(query(collection(fs("viewer"), `departments/${A}/responsePerfAnomalies`), orderBy("date", "desc"), limit(1000))));
  });

  it("accreditation viewers read the incident rows (for CFAI tables) and ISO figures", async () => {
    for (const c of [...RESPONSE, ...ACCREDITATION]) await canRead("accreditor", c);
    for (const c of [...EMS, AUDIT]) await cantRead("accreditor", c);
  });

  it("EMS performance viewers read only the EMS rows", async () => {
    for (const c of EMS) await canRead("emsViewer", c);
    for (const c of [...RESPONSE, ...ACCREDITATION, AUDIT]) await cantRead("emsViewer", c);
  });

  it("managers read the audit trail", async () => {
    await canRead("manager", AUDIT);
    await canRead("heatZoneManager", AUDIT);
    await cantRead("viewer", AUDIT);
  });

  it("members without a permission, and other departments, read nothing", async () => {
    for (const uid of ["member", "other"]) for (const c of ALL) await cantRead(uid, c);
  });

  it("nothing is readable when the plan leaves the module out", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["schedule", "nerisFireReports"] });
    });
    for (const c of [...RESPONSE, AUDIT]) await cantRead("manager", c);
    for (const c of ACCREDITATION) await cantRead("accreditor", c);
    for (const c of EMS) await cantRead("emsViewer", c);
  });

  it("EMS rows follow the EMS module, not analytics", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["ems"] });
    });
    for (const c of EMS) await canRead("emsViewer", c);
  });
});

describe("writes", () => {
  it("no browser writes anything, managers included (a forged review or settings change included)", async () => {
    for (const uid of ["manager", "heatZoneManager", "viewer", "other"]) {
      for (const c of ALL) {
        await assertFails(setDoc(doc(fs(uid), path(c, "new1")), { id: "new1" }));
        await assertFails(updateDoc(doc(fs(uid), path(c)), { status: "dismissed" }));
        await assertFails(deleteDoc(doc(fs(uid), path(c))));
      }
    }
  });
});

describe("storage", () => {
  const file = (dept = A) => `parity/${dept}/performance/exhibits/x.xlsx`;
  it("accreditation viewers read exhibits; nobody uploads from the browser", async () => {
    await env.clearStorage();
    await env.withSecurityRulesDisabled(async (ctx) => {
      await uploadString(ref(ctx.storage(), file()), "data", "raw", { contentType: "application/octet-stream" });
    });
    await assertSucceeds(getBytes(ref(as("accreditor").storage(), file())));
    await assertFails(getBytes(ref(as("viewer").storage(), file())));
    await assertFails(getBytes(ref(as("other").storage(), file())));
    await assertFails(uploadString(ref(as("accreditor").storage(), file()), "data", "raw", { contentType: "application/octet-stream" }));
  });
});
