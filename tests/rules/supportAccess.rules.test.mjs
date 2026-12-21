// Forge Support access rules: read-only, session-gated, department-scoped.
// Run: npm run test:rules
import { after, before, beforeEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { Timestamp, collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";

const PROJECT_ID = "demo-forge-rms";
const FIRESTORE_RULES = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");

function emulatorAddress(name, fallbackPort) {
  const [host, port] = (process.env[name] || `127.0.0.1:${fallbackPort}`).split(":");
  return { host, port: Number(port) };
}

const A = "dept-a";
const B = "dept-b";
const HOUR = 60 * 60 * 1000;

let env;
const as = (uid, email) => env.authenticatedContext(uid, { email, email_verified: true });
const staff = () => as("staff-1", "staff@forge.test");
const adminA = () => as("admin-a", "chief@a.gov");
const memberA = () => as("member-a", "ff@a.gov");

const membership = (uid, departmentId, extra = {}) => ({
  uid, email: `${uid}@example.com`, role: "firefighter", roleIds: ["firefighter"], status: "active", departmentId, ...extra,
});
const session = (departmentId, extra = {}) => ({
  sessionId: "SES-1", departmentId, grantId: "g-1", scope: "read", staffUid: "staff-1", staffName: "Pat Support",
  viewAsUid: null, startedAt: Timestamp.fromMillis(Date.now() - 60 * 1000),
  expiresAt: Timestamp.fromMillis(Date.now() + HOUR), endedAt: null, ...extra,
});

async function seed(extra = async () => {}) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "platformSupportStaff/staff-1"), { status: "active", email: "staff@forge.test" });
    await setDoc(doc(db, `departments/${A}/users/admin-a`), membership("admin-a", A, { role: "department_admin", roleIds: ["fireChief"] }));
    await setDoc(doc(db, `departments/${A}/users/member-a`), membership("member-a", A));
    await setDoc(doc(db, `departments/${A}/settings/main`), { name: "Alpha" });
    await setDoc(doc(db, `departments/${A}/inspections/i-1`), { status: "draft" });
    await setDoc(doc(db, `departments/${A}/pcrs/p-1`), { id: "p-1", status: "posted", crewUids: ["member-a"] });
    await setDoc(doc(db, `departments/${A}/someNewCollection/x-1`), { value: 1 });
    await setDoc(doc(db, `departments/${B}/settings/main`), { name: "Bravo" });
    await setDoc(doc(db, `departments/${A}/supportGrants/g-1`), { status: "active", departmentId: A });
    await setDoc(doc(db, `departments/${A}/supportAudit/e-1`), { action: "support.granted" });
    await extra(db);
  });
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: FIRESTORE_RULES, ...emulatorAddress("FIRESTORE_EMULATOR_HOST", 8080) },
  });
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
});

describe("support staff without a session", () => {
  beforeEach(() => seed());

  it("can't read department data", async () => {
    await assertFails(getDoc(doc(staff().firestore(), `departments/${A}/settings/main`)));
    await assertFails(getDoc(doc(staff().firestore(), `departments/${A}/inspections/i-1`)));
  });

  it("can read their own staff record but not others'", async () => {
    await assertSucceeds(getDoc(doc(staff().firestore(), "platformSupportStaff/staff-1")));
    await assertFails(getDoc(doc(memberA().firestore(), "platformSupportStaff/staff-1")));
  });
});

describe("support staff with a live session", () => {
  beforeEach(() => seed((db) => setDoc(doc(db, `departments/${A}/supportSessions/staff-1`), session(A))));

  it("can read that department's data, including list queries and PHI readers see", async () => {
    const db = staff().firestore();
    await assertSucceeds(getDoc(doc(db, `departments/${A}/settings/main`)));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/inspections/i-1`)));
    await assertSucceeds(getDocs(collection(db, `departments/${A}/inspections`)));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/pcrs/p-1`)));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/users/member-a`)));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/someNewCollection/x-1`)));
  });

  it("can't write anything", async () => {
    const db = staff().firestore();
    await assertFails(setDoc(doc(db, `departments/${A}/inspections/i-2`), { status: "draft" }));
    await assertFails(updateDoc(doc(db, `departments/${A}/inspections/i-1`), { status: "completed" }));
    await assertFails(updateDoc(doc(db, `departments/${A}/settings/main`), { name: "Changed" }));
    await assertFails(setDoc(doc(db, `departments/${A}/someNewCollection/x-2`), { value: 2 }));
    await assertFails(deleteDoc(doc(db, `departments/${A}/someNewCollection/x-1`)));
    await assertFails(setDoc(doc(db, `departments/${A}/auditLogs/a-1`), { action: "fake" }));
  });

  it("gets nothing in another department", async () => {
    await assertFails(getDoc(doc(staff().firestore(), `departments/${B}/settings/main`)));
  });

  it("can't read grants or the support audit trail, but can read their own session", async () => {
    const db = staff().firestore();
    await assertFails(getDoc(doc(db, `departments/${A}/supportGrants/g-1`)));
    await assertFails(getDoc(doc(db, `departments/${A}/supportAudit/e-1`)));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/supportSessions/staff-1`)));
  });

  it("can't touch their own session", async () => {
    const db = staff().firestore();
    await assertFails(updateDoc(doc(db, `departments/${A}/supportSessions/staff-1`), {
      expiresAt: Timestamp.fromMillis(Date.now() + 100 * HOUR),
    }));
  });
});

describe("ended or expired sessions", () => {
  it("an expired session reads nothing", async () => {
    await seed((db) => setDoc(doc(db, `departments/${A}/supportSessions/staff-1`), session(A, {
      expiresAt: Timestamp.fromMillis(Date.now() - 1000),
    })));
    await assertFails(getDoc(doc(staff().firestore(), `departments/${A}/settings/main`)));
  });

  it("an ended session reads nothing", async () => {
    await seed((db) => setDoc(doc(db, `departments/${A}/supportSessions/staff-1`), session(A, {
      endedAt: Timestamp.now(),
    })));
    await assertFails(getDoc(doc(staff().firestore(), `departments/${A}/settings/main`)));
  });

  it("a session with a non-timestamp expiry reads nothing", async () => {
    await seed((db) => setDoc(doc(db, `departments/${A}/supportSessions/staff-1`), session(A, {
      expiresAt: "2999-01-01T00:00:00Z",
    })));
    await assertFails(getDoc(doc(staff().firestore(), `departments/${A}/settings/main`)));
  });
});

describe("department members and admins", () => {
  beforeEach(() => seed((db) => setDoc(doc(db, `departments/${A}/supportSessions/staff-1`), session(A))));

  it("admins read grants, sessions and the audit trail; nobody writes them", async () => {
    const db = adminA().firestore();
    await assertSucceeds(getDoc(doc(db, `departments/${A}/supportGrants/g-1`)));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/supportSessions/staff-1`)));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/supportAudit/e-1`)));
    await assertFails(setDoc(doc(db, `departments/${A}/supportGrants/g-2`), { status: "active" }));
    await assertFails(setDoc(doc(db, `departments/${A}/supportSessions/someone`), session(A)));
    await assertFails(setDoc(doc(db, `departments/${A}/supportAudit/e-2`), { action: "x" }));
  });

  it("ordinary members can't read or write support records (no fallback rule)", async () => {
    const db = memberA().firestore();
    await assertFails(getDoc(doc(db, `departments/${A}/supportGrants/g-1`)));
    await assertFails(getDoc(doc(db, `departments/${A}/supportAudit/e-1`)));
    await assertFails(setDoc(doc(db, `departments/${A}/supportGrants/g-2`), { status: "active" }));
    await assertFails(setDoc(doc(db, `departments/${A}/supportSessions/member-a`), session(A, { staffUid: "member-a" })));
  });

  it("members still read and write their own department as before", async () => {
    const db = memberA().firestore();
    await assertSucceeds(getDoc(doc(db, `departments/${A}/settings/main`)));
    await assertSucceeds(setDoc(doc(db, `departments/${A}/someNewCollection/x-3`), { value: 3 }));
  });
});
