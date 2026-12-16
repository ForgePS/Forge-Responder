// Security rules tests (Firestore + Storage) against the local emulators.
// Run: npm run test:rules
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import { collection, doc, getDoc, getDocs, limit, orderBy, query, setDoc, updateDoc, deleteDoc, where } from "firebase/firestore";
import { ref, uploadString, getBytes } from "firebase/storage";
import { DEMO_SETTINGS_CREATOR_ONLY_FIELDS, demoSettingsForWrite } from "../../src/lib/demoSettings.js";

const PROJECT_ID = "demo-forge-rms";
const FIRESTORE_RULES = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");

// emulators:exec sets the hosts it started; use them so a run never reaches
// another emulator on the default ports (these tests clear the database).
function emulatorAddress(name, fallbackPort) {
  const [host, port] = (process.env[name] || `127.0.0.1:${fallbackPort}`).split(":");
  return { host, port: Number(port) };
}
const STORAGE_RULES = readFileSync(new URL("../../storage.rules", import.meta.url), "utf8");


let env;

const A = "dept-a";
const B = "dept-b";

// Auth contexts
const as = (uid, token = {}) => env.authenticatedContext(uid, token);
const stranger = () => as("stranger", { email: "stranger@example.com", email_verified: true });
const adminA = () => as("admin-a", { email: "chief@a.gov", email_verified: true });
const memberA = () => as("member-a", { email: "ff@a.gov", email_verified: true });
// Officer-level member (custom role) and a firefighter linked to personnel record P-FF.
const editorA = () => as("editor-a", { email: "capt@a.gov", email_verified: true });
const ffA = () => as("ff-a", { email: "ff2@a.gov", email_verified: true });
const memberB = () => as("member-b", { email: "ff@b.gov", email_verified: true });
// Creators sign in with a two-factor code (creator powers need one).
const SECOND_FACTOR = { firebase: { sign_in_provider: "password", sign_in_second_factor: "totp" } };
const creator = () => as("creator-1", { email: "creator@forge.test", email_verified: true, ...SECOND_FACTOR });
const creatorNo2fa = () => as("creator-1", { email: "creator@forge.test", email_verified: true });
const adminA2fa = () => as("admin-a", { email: "chief@a.gov", email_verified: true, ...SECOND_FACTOR });
const disabledAdminA = () => as("disabled-admin-a", { email: "old@a.gov", email_verified: true });

function membership(uid, departmentId, extra = {}) {
  return {
    uid,
    email: `${uid}@example.com`,
    role: "firefighter",
    roleIds: ["firefighter"],
    status: "active",
    departmentId,
    personnelId: "",
    ...extra,
  };
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: FIRESTORE_RULES, ...emulatorAddress("FIRESTORE_EMULATOR_HOST", 8080) },
    storage: { rules: STORAGE_RULES, ...emulatorAddress("FIREBASE_STORAGE_EMULATOR_HOST", 9199) },
  });
  // The offline demo (npm run demo:offline) uses the same project id and ports. These tests clear the
  // database before each test, so never run them against a demo that is running.
  let demoRunning = false;
  await env.withSecurityRulesDisabled(async (ctx) => {
    demoRunning = (await getDoc(doc(ctx.firestore(), "rmsGateways/forge-demo"))).exists();
  });
  if (demoRunning) {
    await env.cleanup();
    env = null;
    throw new Error("The offline demo is running on these emulators. Stop it (Ctrl+C) before running the rules tests: they would erase its data.");
  }
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "platformCreators/creator-1"), { status: "active" });
    await setDoc(doc(db, `departments/${A}/users/admin-a`), membership("admin-a", A, { role: "department_admin", roleIds: ["fireChief"] }));
    await setDoc(doc(db, `departments/${A}/users/member-a`), membership("member-a", A));
    await setDoc(doc(db, `departments/${A}/users/disabled-admin-a`), membership("disabled-admin-a", A, { roleIds: ["fireChief"], status: "disabled" }));
    await setDoc(doc(db, `departments/${B}/users/member-b`), membership("member-b", B));
    await setDoc(doc(db, `departments/${A}/users/editor-a`), membership("editor-a", A, { role: "captain", roleIds: ["captain"] }));
    await setDoc(doc(db, `departments/${A}/users/ff-a`), membership("ff-a", A, { personnelId: "P-FF" }));
    // Grants as functions/lib/memberGrants.js writes them.
    const ffGrant = { viewCertifications: true, viewTraining: true, viewSchedule: true, viewDailyLog: true, editDailyLog: true,
      viewDocuments: true, accessEmployeePortal: true, submitLeaveRequests: true, submitShiftTrades: true,
      submitVacancyPickups: true, submitMaintenanceIssues: true, viewInternalEmail: true, sendInternalEmail: true,
      viewHydrants: true, createHydrantDamageReports: true };
    await setDoc(doc(db, `departments/${A}/memberGrants/member-a`), { permissions: ffGrant });
    await setDoc(doc(db, `departments/${A}/memberGrants/ff-a`), { permissions: ffGrant });
    await setDoc(doc(db, `departments/${A}/memberGrants/editor-a`), { permissions: {
      editPersonnel: true, editTraining: true, editSchedule: true, editPreplans: true, createPreplans: true,
      editInspections: true, conductInspections: true, editApparatus: true, editFleetDefects: true } });
    await setDoc(doc(db, `departments/${A}/lists/hlfd-rms-personnel`), { items: [{ id: "P1", name: "Secret Person" }] });
    await setDoc(doc(db, `departments/${A}/incidents/i1`), { summary: "fire" });
    await setDoc(doc(db, `departments/${A}/roles/firefighter`), { name: "Firefighter", permissions: {} });
    await setDoc(doc(db, `departments/${A}/integrations/twilio`), { authToken: "secret" });
    await setDoc(doc(db, `departments/${A}/auditLogs/log1`), { action: "login" });
    await setDoc(doc(db, `departments/horn-lake-fd/incidents/i1`), { summary: "fire" });
  });
});

describe("tenant membership cannot be self-granted", () => {
  it("stranger cannot create an active admin membership in another department", async () => {
    const db = stranger().firestore();
    await assertFails(setDoc(doc(db, `departments/${A}/users/stranger`), membership("stranger", A, { role: "department_admin", roleIds: ["fireChief"] })));
  });

  it("stranger cannot create even a read-only membership", async () => {
    const db = stranger().firestore();
    await assertFails(setDoc(doc(db, `departments/${A}/users/stranger`), membership("stranger", A, { role: "read_only", roleIds: ["readOnly"] })));
  });

  it("stranger cannot read tenant data", async () => {
    const db = stranger().firestore();
    await assertFails(getDoc(doc(db, `departments/${A}/lists/hlfd-rms-personnel`)));
    await assertFails(getDoc(doc(db, `departments/${A}/incidents/i1`)));
  });

  it("member of another department cannot read or write department A", async () => {
    const db = memberB().firestore();
    await assertFails(getDoc(doc(db, `departments/${A}/incidents/i1`)));
    await assertFails(setDoc(doc(db, `departments/${A}/incidents/i2`), { summary: "x" }));
  });

  it("member cannot promote themselves or change their status", async () => {
    const db = memberA().firestore();
    await assertFails(updateDoc(doc(db, `departments/${A}/users/member-a`), { roleIds: ["fireChief"] }));
    await assertFails(updateDoc(doc(db, `departments/${A}/users/member-a`), { role: "department_admin" }));
    await assertFails(updateDoc(doc(db, `departments/${A}/users/member-a`), { isPlatformCreator: true }));
  });

  it("disabled admin cannot reactivate themselves", async () => {
    const db = disabledAdminA().firestore();
    await assertFails(updateDoc(doc(db, `departments/${A}/users/disabled-admin-a`), { status: "active" }));
    await assertFails(getDoc(doc(db, `departments/${A}/incidents/i1`)));
  });
});

describe("members keep normal access", () => {
  it("member can read and write ordinary tenant data", async () => {
    const db = memberA().firestore();
    await assertSucceeds(getDoc(doc(db, `departments/${A}/incidents/i1`)));
    await assertSucceeds(setDoc(doc(db, `departments/${A}/incidents/i2`), { summary: "x" }));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/lists/hlfd-rms-personnel`)));
  });

  it("member can save their own preferences", async () => {
    const db = memberA().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${A}/users/member-a`), { uid: "member-a", preferences: { theme: "dark" }, updatedAt: "now" }, { merge: true }));
  });

  it("member can save their My Dashboard quick links, but not change their role alongside", async () => {
    const db = memberA().firestore();
    const ref = doc(db, `departments/${A}/users/member-a`);
    await assertSucceeds(setDoc(ref, { uid: "member-a", preferences: { dashboardQuickLinks: ["My Schedule", "Messages"] }, updatedAt: "now" }, { merge: true }));
    await assertFails(setDoc(ref, { preferences: { dashboardQuickLinks: [] }, role: "fireChief", updatedAt: "now" }, { merge: true }));
  });

  it("member can't link themselves to a personnel record (the server does it by verified email)", async () => {
    const db = memberA().firestore();
    await assertFails(setDoc(doc(db, `departments/${A}/users/member-a`), { personnelId: "P1", updatedAt: "now" }, { merge: true }));
  });

  it("member can read roles but not write them", async () => {
    const db = memberA().firestore();
    await assertSucceeds(getDoc(doc(db, `departments/${A}/roles/firefighter`)));
    await assertFails(setDoc(doc(db, `departments/${A}/roles/firefighter`), { name: "x", permissions: { manageUsers: true } }));
  });
});

describe("patient care report form settings (settings/emsForm)", () => {
  const path = `departments/${A}/settings/emsForm`;
  const form = (commonProcedures) => ({ sections: {}, fields: {}, aiNarrative: false, requiredSignatures: [], requireRefusalChecklist: false, commonProcedures, updatedAt: "now", updatedBy: "Chief" });

  it("admins save the common procedures list; members read it but can't change it", async () => {
    await assertSucceeds(setDoc(doc(adminA().firestore(), path), form([{ code: "392230005", label: "IV access" }, { code: "57485005" }])));
    await assertSucceeds(setDoc(doc(adminA().firestore(), path), form([{ code: "268400002" }])));
    const read = await assertSucceeds(getDoc(doc(memberA().firestore(), path)));
    assert.deepEqual(read.data().commonProcedures, [{ code: "268400002" }]);
    await assertFails(setDoc(doc(memberA().firestore(), path), form([{ code: "89666000" }])));
    await assertFails(updateDoc(doc(memberA().firestore(), path), { commonProcedures: [] }));
  });

  it("admins and the creator (setup wizard) save the destinations list; members read it but can't change it", async () => {
    const destinations = [{ id: "regional", name: "Regional Medical Center", state: "28", county: "28033", zip: "38671", type: "4221003" }];
    await assertSucceeds(setDoc(doc(adminA().firestore(), path), { ...form([]), destinations }));
    // The wizard saves only the list, merged into the form.
    await assertSucceeds(setDoc(doc(creator().firestore(), path), { destinations: [], updatedAt: "now", updatedBy: "Owner" }, { merge: true }));
    await assertSucceeds(setDoc(doc(adminA().firestore(), path), { destinations, updatedAt: "now", updatedBy: "Chief" }, { merge: true }));
    const read = await assertSucceeds(getDoc(doc(memberA().firestore(), path)));
    assert.deepEqual(read.data().destinations, destinations);
    assert.deepEqual(read.data().commonProcedures, []);
    await assertFails(updateDoc(doc(memberA().firestore(), path), { destinations: [] }));
    await assertFails(setDoc(doc(memberA().firestore(), path), { destinations: [] }, { merge: true }));
    await assertFails(getDoc(doc(memberB().firestore(), path)));
    await assertFails(setDoc(doc(memberB().firestore(), path), { destinations: [] }, { merge: true }));
  });

  it("other departments can't read or write it", async () => {
    await assertSucceeds(setDoc(doc(adminA().firestore(), path), form([{ code: "392230005" }])));
    await assertFails(getDoc(doc(memberB().firestore(), path)));
    await assertFails(setDoc(doc(memberB().firestore(), path), form([])));
  });
});

describe("per-item lists", () => {
  const header = `departments/${A}/lists/hlfd-rms-training`;
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, header), { storage: "items", departmentId: A });
      await setDoc(doc(db, `${header}/items/T1`), { id: "T1", title: "Live fire", _order: 1024 });
      await setDoc(doc(db, `departments/${A}/lists/hlfd-rms-active911-alerts`), { storage: "items" });
      await setDoc(doc(db, `departments/${A}/lists/hlfd-rms-active911-alerts/items/a1`), { id: "a1", _order: 1024 });
    });
  });

  it("members read items; people with the list's permission change them", async () => {
    await assertSucceeds(getDoc(doc(memberA().firestore(), `${header}/items/T1`)));
    await assertFails(setDoc(doc(memberA().firestore(), `${header}/items/T2`), { id: "T2", _order: 2048 }));
    await assertFails(deleteDoc(doc(memberA().firestore(), `${header}/items/T1`)));
    const db = editorA().firestore();
    await assertSucceeds(getDoc(doc(db, `${header}/items/T1`)));
    await assertSucceeds(setDoc(doc(db, `${header}/items/T2`), { id: "T2", _order: 2048 }));
    await assertSucceeds(deleteDoc(doc(db, `${header}/items/T1`)));
  });

  it("other departments can't read or write them", async () => {
    const db = memberB().firestore();
    await assertFails(getDoc(doc(db, `${header}/items/T1`)));
    await assertFails(setDoc(doc(db, `${header}/items/T9`), { id: "T9", _order: 1 }));
  });

  it("an items array can't be written onto a per-item list's header", async () => {
    const db = memberA().firestore();
    await assertFails(setDoc(doc(db, header), { items: [{ id: "X" }] }, { merge: true }));
    await assertSucceeds(setDoc(doc(db, header), { updatedAt: "now" }, { merge: true }));
  });

  it("an older array list can still be saved by people who manage it", async () => {
    await assertFails(setDoc(doc(memberA().firestore(), `departments/${A}/lists/hlfd-rms-personnel`), { items: [{ id: "P2" }] }, { merge: true }));
    const db = editorA().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${A}/lists/hlfd-rms-personnel`), { items: [{ id: "P2" }] }, { merge: true }));
  });

  it("dispatch alerts are not readable without signing in (TV screens use the keyed server call)", async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, `departments/${A}/lists/hlfd-rms-active911-alerts/items/a1`)));
    await assertFails(getDoc(doc(db, `departments/${A}/lists/hlfd-rms-active911-alerts`)));
    await assertFails(getDoc(doc(db, `${header}/items/T1`)));
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/lists/hlfd-rms-active911-alerts/items/a1`)));
  });
});

// Two-step sign-in codes are optional for everyone (2026-10-29).
describe("two-factor login (optional)", () => {
  const setDeadline = (date) => env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "platformConfig/main"), { mfaAdminDeadline: date }, { merge: true });
  });

  it("creators have their powers with or without a code", async () => {
    await assertSucceeds(getDoc(doc(creator().firestore(), `departments/${B}/incidents/i9`)));
    await assertSucceeds(getDoc(doc(creatorNo2fa().firestore(), `departments/${A}/incidents/i1`)));
    await assertSucceeds(setDoc(doc(creatorNo2fa().firestore(), `departments/${A}/users/new-user`), membership("new-user", A)));
  });

  it("a removed creator has no creator powers", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "platformCreators/ex-creator"), { status: "removed" });
    });
    const db = as("ex-creator", { email: "ex@forge.test", email_verified: true }).firestore();
    await assertFails(getDoc(doc(db, `departments/${A}/incidents/i1`)));
  });

  it("department admins keep admin powers until the deadline", async () => {
    await setDeadline(new Date(Date.now() + 14 * 24 * 3600 * 1000));
    await assertSucceeds(updateDoc(doc(adminA().firestore(), `departments/${A}/users/member-a`), { roleIds: ["captain"] }));
  });

  it("an old deadline no longer locks admins out", async () => {
    await setDeadline(new Date(Date.now() - 24 * 3600 * 1000));
    await assertSucceeds(updateDoc(doc(adminA().firestore(), `departments/${A}/users/member-a`), { roleIds: ["captain"] }));
    await assertSucceeds(setDoc(doc(adminA().firestore(), `departments/${A}/roles/firefighter`), { name: "FF", permissions: {} }));
    await assertSucceeds(getDoc(doc(adminA().firestore(), `departments/${A}/incidents/i1`)));
  });

  it("the shared demo is exempt", async () => {
    await setDeadline(new Date(Date.now() - 24 * 3600 * 1000));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "departments/forge-demo/users/demo-chief"), membership("demo-chief", "forge-demo", { role: "department_admin", roleIds: ["fireChief"] }));
    });
    const db = as("demo-chief", { email: "demo@forge.demo", email_verified: true }).firestore();
    await assertSucceeds(setDoc(doc(db, "departments/forge-demo/roles/firefighter"), { name: "FF", permissions: {} }));
  });

  it("the demo reseed's settings write passes after a module is added to the app", async () => {
    // Stored settings from before a module existed: the reseed must not try to change the module lists.
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, "departments/forge-demo/users/demo-chief"), membership("demo-chief", "forge-demo", { roleIds: ["fireChief"] }));
      await setDoc(doc(d, "departments/forge-demo/settings/main"), {
        departmentId: "forge-demo", enabledModules: ["dashboard", "personnel"], subscription: { status: "active" },
      });
    });
    const db = as("demo-chief", { email: "demo@forge.demo", email_verified: true }).firestore();
    // The app's settings now list a module the stored doc doesn't have yet.
    const full = { departmentId: "forge-demo", enabledModules: ["dashboard", "personnel", "emsManagement"], subscription: { status: "active", endsAt: "2027-01-01" }, platform: { name: "FORGE" } };
    const write = demoSettingsForWrite(full);
    for (const key of DEMO_SETTINGS_CREATOR_ONLY_FIELDS) assert.equal(key in write, false, key);
    await assertSucceeds(setDoc(doc(db, "departments/forge-demo/settings/main"), { ...write, updatedAt: "now" }, { merge: true }));
    // What the old reseed sent is still refused, which is why the demo login broke.
    await assertFails(setDoc(doc(db, "departments/forge-demo/settings/main"), { ...full, updatedAt: "now" }, { merge: true }));
  });
});

describe("plan entitlements", () => {
  const ent = (extra = {}) => ({
    departmentId: A,
    modules: ["dashboard", "personnel", "training", "administration"],
    limits: { maxPersonnel: 2, maxPortalUsers: 0, maxStations: 1 },
    usage: { personnel: 1, portalUsers: 2, stations: 1 },
    ...extra,
  });
  const people = `departments/${A}/lists/hlfd-rms-personnel`;
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `platformEntitlements/${A}`), ent());
      await setDoc(doc(db, people), { storage: "items" });
      await setDoc(doc(db, `${people}/items/P1`), { id: "P1", _order: 1 });
      await setDoc(doc(db, `departments/${A}/lists/hlfd-rms-apparatus`), { storage: "items" });
      await setDoc(doc(db, `departments/${A}/lists/hlfd-rms-apparatus/items/E1`), { id: "E1", _order: 1 });
      await setDoc(doc(db, `departments/${A}/hydrants/h1`), { id: "h1" });
      await setDoc(doc(db, `departments/${A}/profile/main`), { name: "A", stationDetails: [{ name: "Station 1" }] });
      await setDoc(doc(db, `departments/${A}/settings/main`), { enabledModules: ["personnel"] });
    });
  });

  it("switched-off modules can be read but not changed", async () => {
    const db = memberA().firestore();
    await assertSucceeds(getDoc(doc(db, `departments/${A}/lists/hlfd-rms-apparatus/items/E1`)));
    await assertFails(setDoc(doc(db, `departments/${A}/lists/hlfd-rms-apparatus/items/E2`), { id: "E2", _order: 2 }));
    await assertFails(deleteDoc(doc(db, `departments/${A}/lists/hlfd-rms-apparatus/items/E1`)));
    await assertSucceeds(getDoc(doc(db, `departments/${A}/hydrants/h1`)));
    await assertFails(setDoc(doc(db, `departments/${A}/hydrants/h2`), { id: "h2" }));
    await assertFails(setDoc(doc(db, `departments/${A}/fleetAssets/f1`), { id: "f1" }));
    await assertFails(setDoc(doc(db, `departments/${A}/inspections/i9`), { id: "i9" }));
  });

  it("switched-on modules work as normal", async () => {
    const db = memberA().firestore();
    await assertSucceeds(setDoc(doc(editorA().firestore(), `departments/${A}/lists/hlfd-rms-training/items/T1`), { id: "T1", _order: 1 }));
    // Collections that belong to no module are not gated.
    await assertSucceeds(setDoc(doc(db, `departments/${A}/auditLogs/l2`), { action: "x" }));
    // Incidents belong to NERIS Fire Reports, which is off here.
    await assertFails(setDoc(doc(db, `departments/${A}/incidents/i2`), { summary: "x" }));
  });

  it("platform creators are not limited", async () => {
    const db = creator().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${A}/hydrants/h3`), { id: "h3" }));
    await assertSucceeds(setDoc(doc(db, `${people}/items/P9`), { id: "P9", _order: 9 }));
  });

  it("personnel can be added up to the plan limit, never past it", async () => {
    const db = editorA().firestore();
    await assertSucceeds(setDoc(doc(db, `${people}/items/P2`), { id: "P2", _order: 2 }));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), ent({ usage: { personnel: 2 } }));
    });
    await assertFails(setDoc(doc(db, `${people}/items/P3`), { id: "P3", _order: 3 }));
    // Existing records stay editable and removable at the limit.
    await assertSucceeds(setDoc(doc(db, `${people}/items/P1`), { id: "P1", _order: 1, rank: "Captain" }));
    await assertSucceeds(deleteDoc(doc(db, `${people}/items/P1`)));
  });

  it("an older array personnel list cannot grow past the limit", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), people), { items: [{ id: "P1" }, { id: "P2" }] });
    });
    const db = editorA().firestore();
    await assertFails(setDoc(doc(db, people), { items: [{ id: "P1" }, { id: "P2" }, { id: "P3" }] }));
    await assertSucceeds(setDoc(doc(db, people), { items: [{ id: "P1" }, { id: "P2", rank: "FF" }] }));
  });

  it("stations cannot grow past the plan limit", async () => {
    const db = adminA().firestore();
    await assertFails(setDoc(doc(db, `departments/${A}/profile/main`), { stationDetails: [{ name: "1" }, { name: "2" }] }, { merge: true }));
    await assertSucceeds(setDoc(doc(db, `departments/${A}/profile/main`), { stationDetails: [{ name: "Station 1 (HQ)" }] }, { merge: true }));
    await assertSucceeds(setDoc(doc(db, `departments/${A}/profile/main`), { name: "Renamed" }, { merge: true }));
  });

  it("only platform creators change a department's module list", async () => {
    await assertFails(setDoc(doc(adminA().firestore(), `departments/${A}/settings/main`), { enabledModules: ["personnel", "hydrants"] }, { merge: true }));
    await assertSucceeds(setDoc(doc(adminA().firestore(), `departments/${A}/settings/main`), { timezone: "America/Chicago" }, { merge: true }));
    await assertSucceeds(setDoc(doc(creator().firestore(), `departments/${A}/settings/main`), { enabledModules: ["personnel", "hydrants"] }, { merge: true }));
  });

  it("nobody but the server writes entitlements; the department can read its own", async () => {
    await assertFails(setDoc(doc(adminA().firestore(), `platformEntitlements/${A}`), ent({ modules: ["hydrants"] })));
    await assertFails(setDoc(doc(creator().firestore(), `platformEntitlements/${A}`), ent()));
    await assertSucceeds(getDoc(doc(memberA().firestore(), `platformEntitlements/${A}`)));
    await assertFails(getDoc(doc(memberB().firestore(), `platformEntitlements/${A}`)));
  });

  it("departments without an entitlements record are not restricted yet", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => deleteDoc(doc(ctx.firestore(), `platformEntitlements/${A}`)));
    const db = memberA().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${A}/hydrants/h4`), { id: "h4" }));
    await assertSucceeds(setDoc(doc(editorA().firestore(), `${people}/items/P5`), { id: "P5", _order: 5 }));
  });
});

describe("department admins", () => {
  it("edit members, but add people only by invite", async () => {
    const db = adminA().firestore();
    // Invites check the plan's portal-user limit; direct creation would skip it.
    await assertFails(setDoc(doc(db, `departments/${A}/users/new-user`), membership("new-user", A)));
    await assertSucceeds(updateDoc(doc(db, `departments/${A}/users/member-a`), { roleIds: ["captain"] }));
    await assertSucceeds(setDoc(doc(db, `departments/${A}/roles/firefighter`), { name: "FF", permissions: {} }));
  });

  it("platform creators can still add members directly", async () => {
    const db = creator().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${A}/users/new-user`), membership("new-user", A)));
  });

  it("can change someone's role, including promoting to Fire Chief", async () => {
    const db = adminA().firestore();
    await assertSucceeds(updateDoc(doc(db, `departments/${A}/users/member-a`), { role: "department_admin", roleIds: ["fireChief"] }));
    await assertSucceeds(updateDoc(doc(db, `departments/${A}/users/member-a`), { role: "captain", roleIds: ["captain"] }));
  });

  it("cannot grant platform-creator flags", async () => {
    const db = adminA().firestore();
    await assertFails(setDoc(doc(db, `departments/${A}/users/new-user`), membership("new-user", A, { role: "creator", roleIds: ["creator"] })));
    await assertFails(updateDoc(doc(db, `departments/${A}/users/member-a`), { isPlatformCreator: true }));
    await assertFails(updateDoc(doc(db, `departments/${A}/users/member-a`), { roleIds: ["creator"] }));
    await assertFails(updateDoc(doc(db, `departments/${A}/users/member-a`), { role: "creator" }));
  });

  it("are the only ones who change department settings", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `departments/${A}/settings/main`), { payRules: { overtimeMultiplier: 1.5 } });
      await setDoc(doc(ctx.firestore(), `departments/${A}/settings/fieldApp`), { appName: "Field" });
    });
    const member = memberA().firestore();
    await assertSucceeds(getDoc(doc(member, `departments/${A}/settings/main`)));
    await assertFails(setDoc(doc(member, `departments/${A}/settings/main`), { payRules: { overtimeMultiplier: 3 } }, { merge: true }));
    await assertFails(setDoc(doc(member, `departments/${A}/settings/fieldApp`), { appName: "Hacked" }, { merge: true }));
    await assertFails(setDoc(doc(member, `departments/${A}/settings/other`), { anything: true }));
    // Distribution groups are the one thing members may save (the app checks the permission).
    await assertSucceeds(setDoc(doc(member, `departments/${A}/settings/main`), { internalEmailGroups: [], updatedAt: "now" }, { merge: true }));
    await assertSucceeds(setDoc(doc(adminA().firestore(), `departments/${A}/settings/main`), { payRules: { overtimeMultiplier: 2 } }, { merge: true }));
  });

  it("can delete notifications; members can't", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `departments/${A}/notifications/n1`), { title: "x" });
    });
    await assertFails(deleteDoc(doc(memberA().firestore(), `departments/${A}/notifications/n1`)));
    await assertSucceeds(deleteDoc(doc(adminA().firestore(), `departments/${A}/notifications/n1`)));
  });

  it("cannot manage another department's members", async () => {
    const db = adminA().firestore();
    await assertFails(setDoc(doc(db, `departments/${B}/users/x`), membership("x", B)));
    await assertFails(deleteDoc(doc(db, `departments/${B}/users/member-b`)));
  });
});

describe("explicit rules are no longer overridden by the catch-all", () => {
  it("members cannot read integration secrets", async () => {
    await assertFails(getDoc(doc(memberA().firestore(), `departments/${A}/integrations/twilio`)));
    await assertFails(getDoc(doc(adminA().firestore(), `departments/${A}/integrations/twilio`)));
  });

  it("audit logs cannot be edited or deleted", async () => {
    const db = memberA().firestore();
    await assertSucceeds(getDoc(doc(db, `departments/${A}/auditLogs/log1`)));
    await assertFails(updateDoc(doc(db, `departments/${A}/auditLogs/log1`), { action: "tampered" }));
    await assertFails(deleteDoc(doc(db, `departments/${A}/auditLogs/log1`)));
  });

  it("hasExplicitTenantRule lists every explicitly matched tenant collection", () => {
    const rules = FIRESTORE_RULES.replace(/\r\n/g, "\n");
    const block = rules.slice(rules.indexOf("match /departments/{departmentId} {"));
    const explicit = new Set([...block.matchAll(/^ {6}match \/([A-Za-z0-9_]+)\//gm)].map((m) => m[1]));
    const fnBody = rules.slice(rules.indexOf("function hasExplicitTenantRule"), rules.indexOf("match /departments/{departmentId} {"));
    const listed = new Set([...fnBody.matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]));
    const missing = [...explicit].filter((name) => !listed.has(name));
    assert.deepEqual(missing, [], `Add these to hasExplicitTenantRule(): ${missing.join(", ")}`);
  });
});

describe("no email-based access", () => {
  it("owner email without a platformCreators record gets no access, even verified", async () => {
    const db = as("imposter", { email: "admin@forgepublicsafety.com", email_verified: true }).firestore();
    await assertFails(getDoc(doc(db, `departments/${A}/incidents/i1`)));
    await assertFails(setDoc(doc(db, `departments/${A}/users/imposter`), membership("imposter", A)));
  });

  it("@hornlake.org email without a membership cannot read horn-lake-fd", async () => {
    const db = as("hl-user", { email: "ff@hornlake.org", email_verified: true }).firestore();
    await assertFails(getDoc(doc(db, "departments/horn-lake-fd/incidents/i1")));
  });
});

describe("subscription enforcement", () => {
  async function setSubscription(departmentId, status) {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformSubscriptions/${departmentId}`), { status, planId: "pilot" });
    });
  }

  it("members of an active or trial department keep access", async () => {
    await setSubscription(A, "trial");
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/incidents/i1`)));
    await setSubscription(A, "past_due");
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/incidents/i1`)));
  });

  it("members of a suspended department lose data access", async () => {
    await setSubscription(A, "suspended");
    await assertFails(getDoc(doc(memberA().firestore(), `departments/${A}/incidents/i1`)));
    await assertFails(setDoc(doc(memberA().firestore(), `departments/${A}/incidents/i2`), { summary: "x" }));
  });

  it("admins of a cancelled department cannot manage users", async () => {
    await setSubscription(A, "cancelled");
    await assertFails(setDoc(doc(adminA().firestore(), `departments/${A}/users/new-user`), membership("new-user", A)));
  });

  it("suspended members can still read the profile and their own membership", async () => {
    await setSubscription(A, "suspended");
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `departments/${A}/profile/main`), { name: "Dept A" });
    });
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/profile/main`)));
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/users/member-a`)));
  });

  it("disabled or archived departments lose access", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformDepartments/${A}`), { status: "archived" });
    });
    await assertFails(getDoc(doc(memberA().firestore(), `departments/${A}/incidents/i1`)));
  });

  it("platform creators keep access to suspended departments", async () => {
    await setSubscription(A, "suspended");
    await assertSucceeds(getDoc(doc(creator().firestore(), `departments/${A}/incidents/i1`)));
  });

  it("members cannot change their department's subscription", async () => {
    await assertFails(setDoc(doc(adminA().firestore(), `platformSubscriptions/${A}`), { status: "active" }));
  });
});

describe("legacy top-level collections", () => {
  const HL = "horn-lake-fd";
  const hornLakeMember = () => as("hl-member", { email: "ff@hornlake.org", email_verified: true });

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `departments/${HL}/users/hl-member`), membership("hl-member", HL));
      await setDoc(doc(db, "rmsData/hlfd-rms-personnel"), { items: [{ name: "Secret" }] });
      await setDoc(doc(db, "hydrants/h1"), { id: "h1" });
      await setDoc(doc(db, "preFirePlans/p1"), { id: "p1" });
      await setDoc(doc(db, "fireCodesFull/c1"), { text: "code" });
      await setDoc(doc(db, "fireSogsFull/s1"), { text: "sog" });
      await setDoc(doc(db, "appData/x"), { collection: "fireCodesFull" });
      await setDoc(doc(db, "integrationSettings/x"), { secret: "s" });
    });
  });

  it("rmsData is not readable by the public or other departments", async () => {
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "rmsData/hlfd-rms-personnel")));
    await assertFails(getDoc(doc(stranger().firestore(), "rmsData/hlfd-rms-personnel")));
    await assertFails(getDoc(doc(memberA().firestore(), "rmsData/hlfd-rms-personnel")));
  });

  it("rmsData is closed to every client, including Horn Lake and creators", async () => {
    await assertFails(getDoc(doc(hornLakeMember().firestore(), "rmsData/hlfd-rms-personnel")));
    await assertFails(getDoc(doc(creator().firestore(), "rmsData/hlfd-rms-personnel")));
    await assertFails(setDoc(doc(creator().firestore(), "rmsData/x"), { items: [] }));
  });

  it("Horn Lake members and creators can still read other Horn Lake legacy data", async () => {
    await assertSucceeds(getDoc(doc(hornLakeMember().firestore(), "hydrants/h1")));
    await assertSucceeds(getDoc(doc(hornLakeMember().firestore(), "fireSogsFull/s1")));
    await assertSucceeds(getDoc(doc(creator().firestore(), "preFirePlans/p1")));
  });

  it("legacy collections are not writable by members", async () => {
    await assertFails(setDoc(doc(hornLakeMember().firestore(), "rmsData/hlfd-rms-personnel"), { items: [] }));
    await assertFails(setDoc(doc(hornLakeMember().firestore(), "hydrants/h2"), { id: "h2" }));
    await assertFails(setDoc(doc(memberA().firestore(), "appData/y"), { x: 1 }));
    await assertFails(setDoc(doc(memberA().firestore(), "fireCodesFull/c2"), { text: "x" }));
  });

  it("shared reference libraries need sign-in, and other departments cannot read Horn Lake SOGs", async () => {
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "fireCodesFull/c1")));
    await assertSucceeds(getDoc(doc(memberA().firestore(), "fireCodesFull/c1")));
    await assertFails(getDoc(doc(memberA().firestore(), "fireSogsFull/s1")));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "preFirePlans/p1")));
  });

  it("unused collections are closed", async () => {
    await assertFails(getDoc(doc(creator().firestore(), "integrationSettings/x")));
    await assertFails(setDoc(doc(memberA().firestore(), "integrationSettings/y"), { a: 1 }));
  });
});

describe("billing events", () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "platformBillingEvents/e1"), { departmentId: A, kind: "remind" });
    });
  });

  it("only platform creators can read billing events; nobody writes from the client", async () => {
    await assertSucceeds(getDoc(doc(creator().firestore(), "platformBillingEvents/e1")));
    await assertFails(getDoc(doc(adminA().firestore(), "platformBillingEvents/e1")));
    await assertFails(setDoc(doc(creator().firestore(), "platformBillingEvents/e2"), { kind: "x" }));
  });

  it("platform audit log: creators append and read; nobody edits; others can't see it", async () => {
    await assertSucceeds(setDoc(doc(creator().firestore(), "platformAuditLogs/l1"), { action: "x" }));
    await assertSucceeds(getDoc(doc(creator().firestore(), "platformAuditLogs/l1")));
    await assertFails(updateDoc(doc(creator().firestore(), "platformAuditLogs/l1"), { action: "tampered" }));
    await assertFails(deleteDoc(doc(creator().firestore(), "platformAuditLogs/l1")));
    await assertFails(getDoc(doc(adminA().firestore(), "platformAuditLogs/l1")));
    await assertFails(setDoc(doc(adminA().firestore(), "platformAuditLogs/l2"), { action: "x" }));
  });

  it("department admins can save settings like the shift rotation, but not the subscription term", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `departments/${A}/settings/main`), { subscription: { saasStatus: "trial", expirationDate: "2027-01-19" } });
    });
    const db = adminA().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${A}/settings/main`), { shiftRotation: { preset: "24/48-abc" }, updatedAt: "now" }, { merge: true }));
    await assertFails(setDoc(doc(db, `departments/${A}/settings/main`), { subscription: { saasStatus: "active", expirationDate: "2099-01-01" } }, { merge: true }));
  });

  it("department admins cannot mark their own subscription paid", async () => {
    await assertFails(setDoc(doc(adminA().firestore(), `platformSubscriptions/${A}`), { status: "active", renewalDate: "2099-01-01" }));
  });
});

describe("invites", () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "invites/inv-a"), { departmentId: A, email: "new@a.gov", status: "pending" });
    });
  });

  it("department admins can read their own invites", async () => {
    await assertSucceeds(getDoc(doc(adminA().firestore(), "invites/inv-a")));
  });

  it("members, other departments and strangers cannot read invites", async () => {
    await assertFails(getDoc(doc(memberA().firestore(), "invites/inv-a")));
    await assertFails(getDoc(doc(memberB().firestore(), "invites/inv-a")));
    await assertFails(getDoc(doc(stranger().firestore(), "invites/inv-a")));
  });

  it("nobody can create or edit invites from the client", async () => {
    await assertFails(setDoc(doc(adminA().firestore(), "invites/forged"), { departmentId: A, email: "x@x.com", status: "pending" }));
    await assertFails(updateDoc(doc(adminA().firestore(), "invites/inv-a"), { status: "accepted" }));
  });
});

describe("platform creators and demo", () => {
  it("platform creator can create memberships anywhere", async () => {
    const db = creator().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${B}/users/creator-1`), membership("creator-1", B, { role: "creator", roleIds: ["creator"], isPlatformCreator: true })));
  });

  it("only the shared demo account can self-join the demo department, and never as a creator", async () => {
    const demo = as("demo-user", { email: "demo@forge.demo", email_verified: true }).firestore();
    await assertSucceeds(setDoc(doc(demo, "departments/forge-demo/users/demo-user"), membership("demo-user", "forge-demo", { roleIds: ["fireChief"] })));
    await assertFails(setDoc(doc(demo, "departments/forge-demo/users/demo-user"), { isPlatformCreator: true }, { merge: true }));
    const db = stranger().firestore();
    await assertFails(setDoc(doc(db, "departments/forge-demo/users/stranger"), membership("stranger", "forge-demo", { roleIds: ["fireChief"] })));
  });

  it("other signed-in users can't read or write the demo department", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "departments/forge-demo/incidents/d1"), { title: "x" });
    });
    const db = stranger().firestore();
    await assertFails(getDoc(doc(db, "departments/forge-demo/incidents/d1")));
    await assertFails(setDoc(doc(db, "platformDepartments/forge-demo"), { name: "Vandalised" }, { merge: true }));
  });
});

describe("storage", () => {
  beforeEach(async () => {
    await env.clearStorage();
    await env.withSecurityRulesDisabled(async (ctx) => {
      await uploadString(ref(ctx.storage(), `departments/${A}/personnel-photos/P1/photo.jpg`), "img");
      await uploadString(ref(ctx.storage(), `old-uploads/file.pdf`), "pdf");
    });
  });

  it("signed-out users cannot read or write department files", async () => {
    const storage = env.unauthenticatedContext().storage();
    await assertFails(getBytes(ref(storage, `departments/${A}/personnel-photos/P1/photo.jpg`)));
    await assertFails(uploadString(ref(storage, `departments/${A}/x.txt`), "x"));
  });

  it("non-members cannot read or upload department files", async () => {
    const storage = memberB().storage();
    await assertFails(getBytes(ref(storage, `departments/${A}/personnel-photos/P1/photo.jpg`)));
    await assertFails(uploadString(ref(storage, `departments/${A}/x.txt`), "x"));
  });

  it("members can read and upload their department's files", async () => {
    const storage = memberA().storage();
    await assertSucceeds(getBytes(ref(storage, `departments/${A}/personnel-photos/P1/photo.jpg`)));
    await assertSucceeds(uploadString(ref(storage, `departments/${A}/document-library/x.txt`), "x"));
  });

  it("only people with an editing permission delete files", async () => {
    const { deleteObject } = await import("firebase/storage");
    await assertFails(deleteObject(ref(memberA().storage(), `departments/${A}/personnel-photos/P1/photo.jpg`)));
    await assertSucceeds(deleteObject(ref(editorA().storage(), `departments/${A}/personnel-photos/P1/photo.jpg`)));
  });

  it("members can't replace someone else's file; uploaders and editors can", async () => {
    const path = `departments/${A}/document-library/mine.txt`;
    const mine = { customMetadata: { uploadedBy: "member-a" } };
    await assertSucceeds(uploadString(ref(memberA().storage(), path), "v1", "raw", mine));
    await assertSucceeds(uploadString(ref(memberA().storage(), path), "v2", "raw", mine));
    await assertFails(uploadString(ref(ffA().storage(), path), "hijack", "raw", { customMetadata: { uploadedBy: "ff-a" } }));
    await assertFails(uploadString(ref(ffA().storage(), `departments/${A}/personnel-photos/P1/photo.jpg`), "hijack"));
    await assertSucceeds(uploadString(ref(editorA().storage(), path), "fixed", "raw", { customMetadata: { uploadedBy: "editor-a" } }));
    // A new upload can't claim to be someone else's.
    await assertFails(uploadString(ref(ffA().storage(), `departments/${A}/document-library/fake.txt`), "x", "raw", mine));
  });

  it("legacy paths are closed to new reads and writes", async () => {
    const storage = memberA().storage();
    await assertFails(getBytes(ref(storage, "old-uploads/file.pdf")));
    await assertFails(uploadString(ref(storage, "old-uploads/new.pdf"), "x"));
  });

  it("only platform creators can upload platform branding", async () => {
    await assertFails(uploadString(ref(memberA().storage(), "platform/branding/logo.png"), "x"));
    await assertSucceeds(uploadString(ref(creator().storage(), "platform/branding/logo.png"), "x"));
  });
});

// Batch 5: writes need the member's permissions (departments/<id>/memberGrants/<uid>).
describe("role-aware rules", () => {
  const lists = `departments/${A}/lists`;
  const put = (ctx, path, data) => setDoc(doc(ctx.firestore(), path), data);
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const key of ["hlfd-rms-leave-requests", "hlfd-rms-shift-trades", "hlfd-rms-time-cards",
        "hlfd-rms-documents", "hlfd-rms-call-shifts", "hlfd-rms-personnel"]) {
        await setDoc(doc(db, `${lists}/${key}`), { storage: "items" });
      }
      await setDoc(doc(db, `${lists}/hlfd-rms-leave-requests/items/L-OTHER`), { id: "L-OTHER", personnelId: "P-X", status: "Pending Officer Approval", _order: 1 });
      await setDoc(doc(db, `${lists}/hlfd-rms-leave-requests/items/L-MINE`), { id: "L-MINE", personnelId: "P-FF", status: "Pending Officer Approval", _order: 2 });
      await setDoc(doc(db, `${lists}/hlfd-rms-leave-requests/items/L-TOAPPROVE`), { id: "L-TOAPPROVE", personnelId: "P-X", assignedOfficerId: "P-FF", assignedBattalionChiefId: "P-BC", approvalStage: "officer", status: "Pending Officer Approval", _order: 3 });
      await setDoc(doc(db, `${lists}/hlfd-rms-leave-requests/items/L-ATBC`), { id: "L-ATBC", personnelId: "P-X", assignedOfficerId: "P-OFF", assignedBattalionChiefId: "P-FF", approvalStage: "battalionChief", status: "Pending Battalion Chief", _order: 4 });
      await setDoc(doc(db, `${lists}/hlfd-rms-time-cards/items/P-FF-SIGNED`), { id: "P-FF-SIGNED", personnelId: "P-FF", employeeSignature: "Me", departmentHeadSignature: "Chief", _order: 3 });
      await setDoc(doc(db, `${lists}/hlfd-rms-shift-trades/items/TR-1`), { id: "TR-1", personnelId: "P-X", coveragePersonnelId: "P-Y", assignedBattalionChiefIds: ["P-FF"], status: "Pending Battalion Chief", _order: 1 });
      await setDoc(doc(db, `${lists}/hlfd-rms-time-cards/items/P-X-1`), { id: "P-X-1", personnelId: "P-X", employeeSignature: "", _order: 1 });
      await setDoc(doc(db, `${lists}/hlfd-rms-time-cards/items/P-FF-1`), { id: "P-FF-1", personnelId: "P-FF", employeeSignature: "", departmentHeadSignature: "", _order: 2 });
      await setDoc(doc(db, `${lists}/hlfd-rms-documents/items/D1`), { id: "D1", title: "SOG 1", acknowledgements: {}, _order: 1 });
      await setDoc(doc(db, `${lists}/hlfd-rms-call-shifts/items/C1`), { id: "C1", status: "active", responses: [], _order: 1 });
      await setDoc(doc(db, `${lists}/hlfd-rms-personnel/items/P-X`), { id: "P-X", name: "Pat", activityLog: [], _order: 1 });
      await setDoc(doc(db, `${lists}/hlfd-rms-certifications`), { storage: "items" });
      await setDoc(doc(db, `${lists}/hlfd-rms-certifications/items/C-FF`), { id: "C-FF", personnelId: "P-FF", type: "EMT", expires: "2027-01-01", _order: 1 });
      await setDoc(doc(db, `${lists}/hlfd-rms-certifications/items/C-X`), { id: "C-X", personnelId: "P-X", type: "EMT", expires: "2027-01-01", _order: 2 });
      await setDoc(doc(db, `${lists}/hlfd-rms-personnel/items/P-FF`), { id: "P-FF", name: "Fran", rank: "FF", phone: "1", _order: 2 });
      await setDoc(doc(db, `departments/${A}/personnelPrivate/P-FF`), { socialSecurityNumber: "x" });
      await setDoc(doc(db, `departments/${A}/personnelPrivate/P-X`), { socialSecurityNumber: "y" });
      await setDoc(doc(db, `departments/${A}/preplans/PP1`), { status: "ready_for_review" });
      await setDoc(doc(db, `departments/${A}/preplanRevisions/RV1`), { sectionAnswers: { address: "1 Main" } });
      await setDoc(doc(db, `departments/${A}/preplanRestricted/R1`), { answers: { gatesCodes: "1234" } });
      await setDoc(doc(db, `departments/${A}/inspections/I1`), { status: "awaiting_approval" });
      await setDoc(doc(db, `departments/${A}/deletedRecords/DR1`), { kind: "inspection", reason: "Duplicate record" });
      await setDoc(doc(db, `departments/${A}/deletedRecords/DR-H`), { kind: "hydrant", reason: "Equipment removed or replaced" });
      await setDoc(doc(db, `departments/${A}/hydrants/LOC-1-H-1`), { location_id: "LOC-1", hydrant_id: "H-1", status: "In Service" });
      await setDoc(doc(db, `departments/${A}/fleetDefects/FD1`), { status: "submitted" });
      await setDoc(doc(db, `departments/${A}/fleetClasses/FC1`), { name: "Engine" });
      await setDoc(doc(db, `departments/${A}/counters/preplan-2026`), { value: 5 });
      await setDoc(doc(db, `departments/${A}/internalEmails/M1`), { fromUid: "editor-a", recipients: ["all"], readBy: {}, subject: "Hi" });
      await setDoc(doc(db, `departments/${A}/notifications/N1`), { userId: "all", status: "unread", message: "x" });
      await setDoc(doc(db, `departments/${A}/profile/main`), { name: "A" });
      await setDoc(doc(db, `departments/${A}/dropdowns/ranks`), { options: ["FF"] });
    });
  });

  it("firefighters can't change personnel or read others' private records", async () => {
    await assertFails(put(ffA(), `${lists}/hlfd-rms-personnel/items/P-X`, { id: "P-X", name: "Changed", _order: 1 }));
    await assertFails(getDoc(doc(ffA().firestore(), `departments/${A}/personnelPrivate/P-X`)));
    await assertSucceeds(getDoc(doc(ffA().firestore(), `departments/${A}/personnelPrivate/P-FF`)));
    await assertFails(put(ffA(), `departments/${A}/personnelPrivate/P-FF`, { socialSecurityNumber: "z" }));
    await assertSucceeds(getDoc(doc(editorA().firestore(), `departments/${A}/personnelPrivate/P-X`)));
    await assertSucceeds(put(editorA(), `departments/${A}/personnelPrivate/P-X`, { socialSecurityNumber: "z" }));
  });

  it("private fields can't go back into the shared personnel list", async () => {
    await assertFails(put(editorA(), `${lists}/hlfd-rms-personnel/items/P-X`, { id: "P-X", name: "Pat", socialSecurityNumber: "1", _order: 1 }));
    await assertSucceeds(put(editorA(), `${lists}/hlfd-rms-personnel/items/P-X`, { id: "P-X", name: "Pat R", _order: 1 }));
  });

  it("members edit their own contact details on My Profile, nothing else", async () => {
    const mine = `${lists}/hlfd-rms-personnel/items/P-FF`;
    const base = { id: "P-FF", name: "Fran", rank: "FF", phone: "1", _order: 2 };
    await assertSucceeds(put(ffA(), mine, { ...base, phone: "2", phones: [{ number: "2", primary: true }], city: "Town", emergencyFirstName: "Sam", updatedAt: "now" }));
    await assertFails(put(ffA(), mine, { ...base, rank: "Captain" }));
    await assertFails(put(ffA(), mine, { ...base, issuedEquipment: [{ item: "Coat" }] }));
    await assertFails(put(ffA(), mine, { ...base, socialSecurityNumber: "1" }));
    await assertFails(put(ffA(), `${lists}/hlfd-rms-personnel/items/P-X`, { id: "P-X", name: "Pat", activityLog: [], city: "Town", _order: 1 }));
    await assertSucceeds(put(editorA(), mine, { ...base, rank: "Captain", issuedEquipment: [{ item: "Coat" }] }));
  });

  it("members attach copies of their own certificates only", async () => {
    const certs = `${lists}/hlfd-rms-certifications/items`;
    const copy = { document: "emt.pdf", documentUrl: "https://x", documentStoragePath: "departments/a/certifications/C-FF/1-emt.pdf", documentUploadedAt: "now" };
    await assertSucceeds(put(ffA(), `${certs}/C-FF`, { id: "C-FF", personnelId: "P-FF", type: "EMT", expires: "2027-01-01", _order: 1, ...copy }));
    await assertFails(put(ffA(), `${certs}/C-FF`, { id: "C-FF", personnelId: "P-FF", type: "EMT", expires: "2030-01-01", _order: 1, ...copy }));
    await assertFails(put(ffA(), `${certs}/C-X`, { id: "C-X", personnelId: "P-X", type: "EMT", expires: "2027-01-01", _order: 2, ...copy }));
    await assertSucceeds(put(ffA(), `${lists}/hlfd-rms-personnel/items/P-FF`, { id: "P-FF", name: "Fran", rank: "FF", phone: "1", _order: 2, nrCertificate: { name: "nr.pdf", url: "https://x" } }));
  });

  it("a battalion chief's trade approval may note it on the requester's record", async () => {
    await assertSucceeds(put(ffA(), `${lists}/hlfd-rms-personnel/items/P-X`, { id: "P-X", name: "Pat", activityLog: [{ id: "a" }], _order: 1 }));
  });

  it("leave: members file their own, approvers decide, nobody approves their own", async () => {
    const ff = ffA();
    await assertSucceeds(put(ff, `${lists}/hlfd-rms-leave-requests/items/L-NEW`, { id: "L-NEW", personnelId: "P-FF", status: "Pending Officer Approval", _order: 0 }));
    await assertFails(put(ff, `${lists}/hlfd-rms-leave-requests/items/L-NEW2`, { id: "L-NEW2", personnelId: "P-X", status: "Pending Officer Approval", _order: 0 }));
    await assertFails(put(ff, `${lists}/hlfd-rms-leave-requests/items/L-NEW3`, { id: "L-NEW3", personnelId: "P-FF", status: "Approved", _order: 0 }));
    await assertFails(put(ff, `${lists}/hlfd-rms-leave-requests/items/L-MINE`, { id: "L-MINE", personnelId: "P-FF", status: "Approved", _order: 2 }));
    await assertFails(put(ff, `${lists}/hlfd-rms-leave-requests/items/L-OTHER`, { id: "L-OTHER", personnelId: "P-X", status: "Approved", _order: 1 }));
    await assertSucceeds(put(ff, `${lists}/hlfd-rms-leave-requests/items/L-TOAPPROVE`, { id: "L-TOAPPROVE", personnelId: "P-X", assignedOfficerId: "P-FF", assignedBattalionChiefId: "P-BC", approvalStage: "battalionChief", status: "Pending Battalion Chief", _order: 3 }));
    await assertFails(deleteDoc(doc(ff.firestore(), `${lists}/hlfd-rms-leave-requests/items/L-OTHER`)));
    await assertSucceeds(deleteDoc(doc(ff.firestore(), `${lists}/hlfd-rms-leave-requests/items/L-MINE`)));
    // Schedulers decide any request.
    await assertSucceeds(put(editorA(), `${lists}/hlfd-rms-leave-requests/items/L-OTHER`, { id: "L-OTHER", personnelId: "P-X", status: "Denied", _order: 1 }));
  });

  it("leave: each approver acts only at their own step", async () => {
    const ff = ffA();
    const leave = (id) => `${lists}/hlfd-rms-leave-requests/items/${id}`;
    const atOfficer = { id: "L-TOAPPROVE", personnelId: "P-X", assignedOfficerId: "P-FF", assignedBattalionChiefId: "P-BC", _order: 3 };
    // The officer can't skip the Battalion Chief or reroute the request.
    await assertFails(put(ff, leave("L-TOAPPROVE"), { ...atOfficer, approvalStage: "complete", status: "Approved" }));
    await assertFails(put(ff, leave("L-TOAPPROVE"), { ...atOfficer, assignedBattalionChiefId: "P-FF", approvalStage: "battalionChief", status: "Pending Battalion Chief" }));
    await assertSucceeds(put(ff, leave("L-TOAPPROVE"), { ...atOfficer, approvalStage: "complete", status: "Denied" }));
    // The Battalion Chief decides at their step, but can't act at the officer's step.
    await assertSucceeds(put(ff, leave("L-ATBC"), { id: "L-ATBC", personnelId: "P-X", assignedOfficerId: "P-OFF", assignedBattalionChiefId: "P-FF", approvalStage: "complete", status: "Approved", _order: 4 }));
    await env.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), leave("L-EARLY")),
      { id: "L-EARLY", personnelId: "P-X", assignedOfficerId: "P-OFF", assignedBattalionChiefId: "P-FF", approvalStage: "officer", status: "Pending Officer Approval", _order: 5 }));
    await assertFails(put(ff, leave("L-EARLY"), { id: "L-EARLY", personnelId: "P-X", assignedOfficerId: "P-OFF", assignedBattalionChiefId: "P-FF", approvalStage: "complete", status: "Approved", _order: 5 }));
    // The requester can't move their own request along or pick their approver.
    const mine = { id: "L-MINE2", personnelId: "P-FF", assignedOfficerId: "P-OFF", assignedBattalionChiefId: "P-BC", approvalStage: "officer", status: "Pending Officer Approval", _order: 6 };
    await env.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), leave("L-MINE2")), mine));
    await assertFails(put(ff, leave("L-MINE2"), { ...mine, approvalStage: "battalionChief", status: "Pending Battalion Chief" }));
    await assertFails(put(ff, leave("L-MINE2"), { ...mine, assignedOfficerId: "P-FRIEND" }));
    await assertSucceeds(put(ff, leave("L-MINE2"), { ...mine, notes: "Family trip" }));
  });

  it("leave: a member not linked to a personnel record can't file as someone else", async () => {
    await assertFails(put(memberA(), `${lists}/hlfd-rms-leave-requests/items/L-UNLINKED`, { id: "L-UNLINKED", personnelId: "P-X", status: "Pending Officer Approval", _order: 0 }));
  });

  it("trades: the assigned battalion chief can act on someone else's trade", async () => {
    await assertSucceeds(put(ffA(), `${lists}/hlfd-rms-shift-trades/items/TR-1`, { id: "TR-1", personnelId: "P-X", coveragePersonnelId: "P-Y", assignedBattalionChiefIds: ["P-FF"], status: "Approved", _order: 1 }));
    await assertFails(put(memberA(), `${lists}/hlfd-rms-shift-trades/items/TR-1`, { id: "TR-1", personnelId: "P-X", status: "Denied", _order: 1 }));
  });

  it("time cards: your own card, never the department head's signature", async () => {
    const ff = ffA();
    await assertSucceeds(put(ff, `${lists}/hlfd-rms-time-cards/items/P-FF-1`, { id: "P-FF-1", personnelId: "P-FF", employeeSignature: "Me", departmentHeadSignature: "", _order: 2 }));
    await assertFails(put(ff, `${lists}/hlfd-rms-time-cards/items/P-FF-1`, { id: "P-FF-1", personnelId: "P-FF", employeeSignature: "Me", departmentHeadSignature: "Chief", _order: 2 }));
    await assertFails(put(ff, `${lists}/hlfd-rms-time-cards/items/P-X-1`, { id: "P-X-1", personnelId: "P-X", employeeSignature: "Forged", _order: 1 }));
    await assertSucceeds(put(editorA(), `${lists}/hlfd-rms-time-cards/items/P-X-1`, { id: "P-X-1", personnelId: "P-X", departmentHeadSignature: "Chief", _order: 1 }));
  });

  it("time cards: once the department head signs, only schedulers change it", async () => {
    await assertFails(put(ffA(), `${lists}/hlfd-rms-time-cards/items/P-FF-SIGNED`, { id: "P-FF-SIGNED", personnelId: "P-FF", employeeSignature: "Me", departmentHeadSignature: "Chief", hours: 99, _order: 3 }));
    await assertSucceeds(put(editorA(), `${lists}/hlfd-rms-time-cards/items/P-FF-SIGNED`, { id: "P-FF-SIGNED", personnelId: "P-FF", employeeSignature: "Me", departmentHeadSignature: "", _order: 3 }));
  });

  it("documents: members acknowledge but don't edit; call shifts: members reply", async () => {
    const ff = ffA();
    await assertSucceeds(put(ff, `${lists}/hlfd-rms-documents/items/D1`, { id: "D1", title: "SOG 1", acknowledgements: { "P-FF": { at: "now" } }, _order: 1 }));
    await assertFails(put(ff, `${lists}/hlfd-rms-documents/items/D1`, { id: "D1", title: "Changed", acknowledgements: {}, _order: 1 }));
    await assertSucceeds(put(ff, `${lists}/hlfd-rms-call-shifts/items/C1`, { id: "C1", status: "active", responses: [{ personnelId: "P-FF" }], _order: 1 }));
    await assertFails(put(ff, `${lists}/hlfd-rms-call-shifts/items/C1`, { id: "C1", status: "filled", responses: [], _order: 1 }));
  });

  it("preplans: approving needs approvePreplans; restricted answers need a preplan role", async () => {
    await assertFails(updateDoc(doc(ffA().firestore(), `departments/${A}/preplans/PP1`), { status: "draft" }));
    await assertSucceeds(updateDoc(doc(editorA().firestore(), `departments/${A}/preplans/PP1`), { status: "returned_for_revision" }));
    await assertFails(updateDoc(doc(editorA().firestore(), `departments/${A}/preplans/PP1`), { status: "approved" }));
    await assertSucceeds(updateDoc(doc(adminA().firestore(), `departments/${A}/preplans/PP1`), { status: "approved" }));
    await assertFails(getDoc(doc(ffA().firestore(), `departments/${A}/preplanRestricted/R1`)));
    await assertSucceeds(getDoc(doc(editorA().firestore(), `departments/${A}/preplanRestricted/R1`)));
    // Gate codes and shutoffs never go into the revision everyone can read.
    await assertFails(setDoc(doc(editorA().firestore(), `departments/${A}/preplanRevisions/RV1`), { sectionAnswers: { address: "1 Main", gatesCodes: "1234" } }));
    await assertSucceeds(setDoc(doc(editorA().firestore(), `departments/${A}/preplanRevisions/RV1`), { sectionAnswers: { address: "2 Main" } }));
  });

  it("inspections: signing off one awaiting approval needs approveInspections", async () => {
    await assertFails(updateDoc(doc(editorA().firestore(), `departments/${A}/inspections/I1`), { status: "completed" }));
    await assertSucceeds(updateDoc(doc(adminA().firestore(), `departments/${A}/inspections/I1`), { status: "completed" }));
    await assertFails(setDoc(doc(ffA().firestore(), `departments/${A}/inspections/I2`), { status: "draft" }));
  });

  it("inspections, preplans, occupancies, violations and systems are only deleted by the server (reason + audit), never from the app", async () => {
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/inspections/I1`)));
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/preplans/PP1`)));
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/preplanRevisions/RV1`)));
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/occupancies/O1`)));
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/violations/V1`)));
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/fireProtectionSystems/S1`)));
    // The copies of deleted records: administrators read them, nobody writes them.
    await assertSucceeds(getDoc(doc(adminA().firestore(), `departments/${A}/deletedRecords/DR1`)));
    await assertFails(getDoc(doc(ffA().firestore(), `departments/${A}/deletedRecords/DR1`)));
    await assertFails(getDoc(doc(memberB().firestore(), `departments/${A}/deletedRecords/DR1`)));
    await assertFails(setDoc(doc(adminA().firestore(), `departments/${A}/deletedRecords/DR2`), { kind: "inspection" }));
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/deletedRecords/DR1`)));
  });

  it("hydrants: deleting goes through the server, and the app can't set or clear the deleted marker", async () => {
    const db = adminA().firestore();
    const hydrant = `departments/${A}/hydrants/LOC-1-H-1`;
    await assertFails(deleteDoc(doc(db, hydrant)));
    await assertFails(updateDoc(doc(db, hydrant), { deleted: true }));
    await assertFails(setDoc(doc(db, `departments/${A}/hydrants/LOC-2-H-2`), { location_id: "LOC-2", deleted: true }));
    await assertSucceeds(updateDoc(doc(db, hydrant), { status: "Out of Service" }));
    // Deleted hydrants: hydrant administrators (here the chief) read them; crews don't.
    await assertSucceeds(getDoc(doc(db, `departments/${A}/deletedRecords/DR-H`)));
    await assertFails(getDoc(doc(ffA().firestore(), `departments/${A}/deletedRecords/DR-H`)));
  });

  it("fleet: anyone can run a check and report a defect; setup needs fleet permissions", async () => {
    const ff = ffA();
    await assertSucceeds(put(ff, `departments/${A}/fleetChecks/C1`, { status: "in_progress", operatorId: "ff-a" }));
    await assertSucceeds(put(ff, `departments/${A}/fleetDefects/FD2`, { status: "submitted" }));
    await assertFails(updateDoc(doc(ff.firestore(), `departments/${A}/fleetDefects/FD1`), { status: "closed" }));
    await assertSucceeds(updateDoc(doc(editorA().firestore(), `departments/${A}/fleetDefects/FD1`), { status: "closed" }));
    await assertSucceeds(put(ff, `departments/${A}/fleetClasses/FC2`, { name: "Default" }));
    await assertFails(updateDoc(doc(ff.firestore(), `departments/${A}/fleetClasses/FC1`), { name: "Changed" }));
    await assertFails(deleteDoc(doc(ff.firestore(), `departments/${A}/fleetAssets/anything`)));
  });

  it("record counters only count up", async () => {
    const db = ffA().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${A}/counters/preplan-2026`), { value: 6, updatedAt: "now" }));
    await assertFails(setDoc(doc(db, `departments/${A}/counters/preplan-2026`), { value: 3, updatedAt: "now" }));
    await assertFails(setDoc(doc(db, `departments/${A}/counters/preplan-2026`), { value: 9, other: true }));
    await assertFails(deleteDoc(doc(db, `departments/${A}/counters/preplan-2026`)));
  });

  it("messages: send as yourself, mark only your own read, don't edit others'", async () => {
    const db = ffA().firestore();
    await assertSucceeds(put(ffA(), `departments/${A}/internalEmails/M2`, { fromUid: "ff-a", recipients: ["all"], readBy: {} }));
    await assertFails(put(ffA(), `departments/${A}/internalEmails/M3`, { fromUid: "editor-a", recipients: ["all"], readBy: {} }));
    await assertSucceeds(setDoc(doc(db, `departments/${A}/internalEmails/M1`), { readBy: { "ff-a": "now" }, updatedAt: "now" }, { merge: true }));
    await assertFails(setDoc(doc(db, `departments/${A}/internalEmails/M1`), { readBy: { "someone-else": "now" } }, { merge: true }));
    await assertFails(setDoc(doc(db, `departments/${A}/internalEmails/M1`), { subject: "Edited" }, { merge: true }));
    await assertFails(deleteDoc(doc(db, `departments/${A}/internalEmails/M1`)));
    await assertSucceeds(deleteDoc(doc(editorA().firestore(), `departments/${A}/internalEmails/M1`)));
  });

  it("messages: each member reads only what they sent or were sent", async () => {
    const msgs = `departments/${A}/internalEmails`;
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `${msgs}/TO-ALL`), { fromUid: "editor-a", toAll: true, recipientUids: [], createdAt: "2026-01-03" });
      await setDoc(doc(db, `${msgs}/TO-FF`), { fromUid: "editor-a", toAll: false, recipientUids: ["ff-a"], createdAt: "2026-01-02" });
      await setDoc(doc(db, `${msgs}/TO-OTHER`), { fromUid: "editor-a", toAll: false, recipientUids: ["member-a"], createdAt: "2026-01-01" });
      await setDoc(doc(db, `${msgs}/FROM-FF`), { fromUid: "ff-a", toAll: false, recipientUids: ["editor-a"], createdAt: "2026-01-04" });
      await setDoc(doc(db, `${msgs}/UNRESOLVED`), { fromUid: "editor-a", recipients: ["person:P-X"], createdAt: "2026-01-05" });
    });
    const db = ffA().firestore();
    await assertSucceeds(getDoc(doc(db, `${msgs}/TO-ALL`)));
    await assertSucceeds(getDoc(doc(db, `${msgs}/TO-FF`)));
    await assertSucceeds(getDoc(doc(db, `${msgs}/FROM-FF`)));
    await assertFails(getDoc(doc(db, `${msgs}/TO-OTHER`)));
    await assertFails(getDoc(doc(db, `${msgs}/UNRESOLVED`)));
    // The inbox queries the app runs.
    const recent = (...clauses) => getDocs(query(collection(db, msgs), ...clauses, orderBy("createdAt", "desc"), limit(500)));
    const ids = async (promise) => (await assertSucceeds(promise)).docs.map((d) => d.id).sort();
    assert.deepEqual(await ids(recent(where("fromUid", "==", "ff-a"))), ["FROM-FF"]);
    assert.deepEqual(await ids(recent(where("toAll", "==", true))), ["TO-ALL"]);
    assert.deepEqual(await ids(recent(where("recipientUids", "array-contains", "ff-a"))), ["TO-FF"]);
    await assertFails(recent());
    // Message managers (department admins here) read the whole board.
    await assertSucceeds(getDocs(query(collection(adminA().firestore(), msgs), orderBy("createdAt", "desc"), limit(500))));
    await assertSucceeds(getDoc(doc(adminA().firestore(), `${msgs}/TO-OTHER`)));
  });

  it("notifications are only marked read; department settings need admin permissions", async () => {
    const db = ffA().firestore();
    await assertSucceeds(updateDoc(doc(db, `departments/${A}/notifications/N1`), { status: "read", updatedAt: "now" }));
    await assertFails(updateDoc(doc(db, `departments/${A}/notifications/N1`), { message: "changed" }));
    await assertFails(updateDoc(doc(db, `departments/${A}/profile/main`), { name: "Hijacked" }));
    await assertSucceeds(updateDoc(doc(adminA().firestore(), `departments/${A}/profile/main`), { name: "Renamed" }));
    await assertFails(updateDoc(doc(db, `departments/${A}/dropdowns/ranks`), { options: [] }));
    await assertFails(setDoc(doc(db, `departments/${A}/public/alert-dashboard`), { x: 1 }));
  });

  it("member grants: read your own, nobody writes them from the app", async () => {
    await assertSucceeds(getDoc(doc(ffA().firestore(), `departments/${A}/memberGrants/ff-a`)));
    await assertFails(getDoc(doc(ffA().firestore(), `departments/${A}/memberGrants/editor-a`)));
    await assertFails(setDoc(doc(ffA().firestore(), `departments/${A}/memberGrants/ff-a`), { permissions: { editPersonnel: true } }));
    await assertFails(setDoc(doc(adminA().firestore(), `departments/${A}/memberGrants/ff-a`), { permissions: {} }));
  });
});

describe("FORGE FIELD settings and records", () => {
  it("only department admins change FORGE FIELD settings; members can read them", async () => {
    await assertSucceeds(setDoc(doc(adminA().firestore(), `departments/${A}/settings/fieldApp`), { appName: "Field", workflows: {} }));
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/settings/fieldApp`)));
    await assertFails(setDoc(doc(memberA().firestore(), `departments/${A}/settings/fieldApp`), { appName: "Hacked" }));
    await assertFails(setDoc(doc(memberB().firestore(), `departments/${A}/settings/fieldApp`), { appName: "Other dept" }));
  });

  it("members keep editing other settings docs as before", async () => {
    await assertSucceeds(setDoc(doc(memberA().firestore(), `departments/${A}/settings/main`), { dailyLogSettings: { shiftChangeTime: "07:00" } }, { merge: true }));
  });

  it("check-off lists are admin-only to write, readable by members", async () => {
    await assertSucceeds(setDoc(doc(adminA().firestore(), `departments/${A}/fieldCheckoffLists/EMS-1`), { name: "Jump bag", items: [] }));
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/fieldCheckoffLists/EMS-1`)));
    await assertFails(setDoc(doc(memberA().firestore(), `departments/${A}/fieldCheckoffLists/EMS-2`), { name: "Mine", items: [] }));
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/fieldCheckoffLists/EMS-1`)));
  });

  it("members submit check-offs as themselves; admins mark them restocked", async () => {
    const member = memberA().firestore();
    await assertSucceeds(setDoc(doc(member, `departments/${A}/fieldCheckoffs/CO-1`), { performedByUid: "member-a", result: "Needs restock" }));
    await assertSucceeds(setDoc(doc(member, `departments/${A}/fieldCheckoffs/CO-1`), { performedByUid: "member-a", result: "Needs restock", notes: "retry" }, { merge: true }));
    await assertFails(setDoc(doc(member, `departments/${A}/fieldCheckoffs/CO-2`), { performedByUid: "someone-else" }));
    await assertFails(updateDoc(doc(member, `departments/${A}/fieldCheckoffs/CO-1`), { restockedAt: "now" }));
    await assertSucceeds(updateDoc(doc(adminA().firestore(), `departments/${A}/fieldCheckoffs/CO-1`), { restockedAt: "now", restockedBy: "Chief" }));
    await assertFails(updateDoc(doc(adminA().firestore(), `departments/${A}/fieldCheckoffs/CO-1`), { result: "All OK" }));
    await assertFails(getDoc(doc(memberB().firestore(), `departments/${A}/fieldCheckoffs/CO-1`)));
  });

  it("plan updates are submitted as pending by the sender and reviewed by plan editors", async () => {
    const member = memberA().firestore();
    await assertSucceeds(setDoc(doc(member, `departments/${A}/fieldPlanUpdates/PFU-1`), { submittedByUid: "member-a", status: "pending", note: "Knox box moved" }));
    await assertFails(setDoc(doc(member, `departments/${A}/fieldPlanUpdates/PFU-2`), { submittedByUid: "member-a", status: "applied" }));
    await assertFails(setDoc(doc(member, `departments/${A}/fieldPlanUpdates/PFU-3`), { submittedByUid: "someone-else", status: "pending" }));
    await assertSucceeds(updateDoc(doc(adminA().firestore(), `departments/${A}/fieldPlanUpdates/PFU-1`), { status: "applied", reviewedBy: "Chief", reviewedAt: "now" }));
    await assertFails(updateDoc(doc(adminA().firestore(), `departments/${A}/fieldPlanUpdates/PFU-1`), { note: "rewritten" }));
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/fieldPlanUpdates/PFU-1`)));
  });
});

describe("hydrant and fleet records follow permissions", () => {
  const readOnlyA = () => as("readonly-a", { email: "ro@a.gov", email_verified: true });
  const put = (ctx, path, data) => setDoc(doc(ctx.firestore(), path), data);

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `departments/${A}/users/readonly-a`), membership("readonly-a", A, { roleIds: ["readOnly"] }));
      await setDoc(doc(db, `departments/${A}/memberGrants/readonly-a`), { permissions: { viewDocuments: true } });
      await setDoc(doc(db, `departments/${A}/hydrants/h1`), { id: "h1" });
      await setDoc(doc(db, `departments/${A}/hydrantInspections/i1`), { id: "i1" });
      await setDoc(doc(db, `departments/${A}/hydrantDamageReports/r1`), { id: "r1", status: "draft" });
      await setDoc(doc(db, `departments/${A}/fleetChecks/c1`), { status: "done" });
    });
  });

  it("a member without hydrant access can read but not change hydrant records", async () => {
    const ro = readOnlyA();
    await assertSucceeds(getDoc(doc(ro.firestore(), `departments/${A}/hydrants/h1`)));
    await assertFails(put(ro, `departments/${A}/hydrants/h1`, { id: "h1", status: "Out of Service" }));
    await assertFails(put(ro, `departments/${A}/hydrantInspections/i2`, { id: "i2" }));
    await assertFails(deleteDoc(doc(ro.firestore(), `departments/${A}/hydrants/h1`)));
    await assertFails(put(ro, `departments/${A}/hydrantDamageReports/r2`, { id: "r2" }));
  });

  it("crews record hydrant tests and damage reports, but only admins delete", async () => {
    const ff = ffA();
    await assertSucceeds(put(ff, `departments/${A}/hydrants/h1`, { id: "h1", last_tested: "2026-11-03" }));
    await assertSucceeds(put(ff, `departments/${A}/hydrantInspections/i2`, { id: "i2" }));
    await assertSucceeds(put(ff, `departments/${A}/hydrantFlowTests/f1`, { id: "f1" }));
    await assertSucceeds(put(ff, `departments/${A}/dailyActivity/a1`, { id: "a1" }));
    await assertSucceeds(put(ff, `departments/${A}/hydrantDamageReports/r2`, { id: "r2", status: "draft" }));
    await assertFails(deleteDoc(doc(ff.firestore(), `departments/${A}/hydrants/h1`)));
    await assertFails(deleteDoc(doc(ff.firestore(), `departments/${A}/hydrantInspections/i1`)));
    await assertFails(deleteDoc(doc(ff.firestore(), `departments/${A}/hydrantDamageReports/r1`)));
    // Hydrants themselves are deleted through deleteRecordWithReason, never from the app.
    await assertFails(deleteDoc(doc(adminA().firestore(), `departments/${A}/hydrants/h1`)));
    await assertSucceeds(deleteDoc(doc(adminA().firestore(), `departments/${A}/hydrantDamageReports/r1`)));
  });

  it("anyone records fleet checks; only fleet staff delete them", async () => {
    await assertSucceeds(put(ffA(), `departments/${A}/fleetChecks/c2`, { status: "in_progress" }));
    await assertFails(deleteDoc(doc(ffA().firestore(), `departments/${A}/fleetChecks/c1`)));
    await assertSucceeds(deleteDoc(doc(adminA().firestore(), `departments/${A}/fleetChecks/c1`)));
  });
});

describe("public platform look", () => {
  it("anyone can read it (sign-in page); only platform creators change it", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "platformBranding/public"), { logoUrl: "https://example.com/logo.png", name: "FORGE Responder" });
      await setDoc(doc(ctx.firestore(), "platformConfig/main"), { name: "FORGE", integrationNotes: "private" });
    });
    await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), "platformBranding/public")));
    // The full platform settings stay private.
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), "platformConfig/main")));
    await assertFails(setDoc(doc(adminA().firestore(), "platformBranding/public"), { logoUrl: "https://evil.example/x.png" }));
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), "platformBranding/public"), { logoUrl: "x" }));
    await assertSucceeds(setDoc(doc(creator().firestore(), "platformBranding/public"), { logoUrl: "https://example.com/new.png", name: "FORGE Responder" }));
  });

  it("the browser tab title and favicon can only be changed by platform creators", async () => {
    const tab = { browserTitle: "FORGE Responder", faviconUrl: "https://example.com/favicon.png" };
    await assertFails(setDoc(doc(adminA().firestore(), "platformBranding/public"), tab, { merge: true }));
    await assertFails(setDoc(doc(memberA().firestore(), "platformBranding/public"), tab, { merge: true }));
    await assertSucceeds(setDoc(doc(creator().firestore(), "platformBranding/public"), tab, { merge: true }));
    await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), "platformBranding/public")));
  });
});

describe("heat zone analytics data", () => {
  const analystA = () => as("analyst-a", { email: "analyst@a.gov", email_verified: true });
  const analystB = () => as("analyst-b", { email: "analyst@b.gov", email_verified: true });
  const HZ = ["heatZoneCalls/c1", "heatZoneZones/z1", "heatZoneSettings/main", "heatZoneAccess/analyst-a", "heatZoneEvents/e1", "heatZoneGeocodes/g1", "heatZoneSettings/geocoding", "heatZoneCadCalls/cad-1"];

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `departments/${A}/users/analyst-a`), membership("analyst-a", A));
      await setDoc(doc(db, `departments/${B}/users/analyst-b`), membership("analyst-b", B));
      await setDoc(doc(db, `departments/${A}/memberGrants/analyst-a`), { permissions: { viewHeatZoneAnalytics: true } });
      await setDoc(doc(db, `departments/${B}/memberGrants/analyst-b`), { permissions: { viewHeatZoneAnalytics: true } });
      for (const dept of [A, B]) {
        await setDoc(doc(db, `departments/${dept}/heatZoneMeta/state`), { version: 3 });
        for (const path of HZ) await setDoc(doc(db, `departments/${dept}/${path}`), { departmentId: dept, lat: 32.3, lng: -89.4 });
      }
    });
  });

  it("members with Heat Zone access can listen to their own department's change counter", async () => {
    await assertSucceeds(getDoc(doc(analystA().firestore(), `departments/${A}/heatZoneMeta/state`)));
    await assertSucceeds(getDoc(doc(adminA().firestore(), `departments/${A}/heatZoneMeta/state`)));
  });

  it("the change counter is closed to other departments and to members without access", async () => {
    await assertFails(getDoc(doc(analystB().firestore(), `departments/${A}/heatZoneMeta/state`)));
    await assertFails(getDoc(doc(analystA().firestore(), `departments/${B}/heatZoneMeta/state`)));
    await assertFails(getDoc(doc(memberA().firestore(), `departments/${A}/heatZoneMeta/state`)));
    await assertFails(getDoc(doc(stranger().firestore(), `departments/${A}/heatZoneMeta/state`)));
  });

  it("call projections, boundaries, settings, access and events are never readable from the browser", async () => {
    for (const ctx of [analystA(), adminA(), analystB(), creator()]) {
      for (const path of HZ) await assertFails(getDoc(doc(ctx.firestore(), `departments/${A}/${path}`)));
    }
    await assertFails(getDocs(collection(analystA().firestore(), `departments/${A}/heatZoneCalls`)));
  });

  it("no browser can write Heat Zone data, in any department", async () => {
    for (const ctx of [analystA(), adminA(), creator(), analystB()]) {
      const db = ctx.firestore();
      await assertFails(setDoc(doc(db, `departments/${A}/heatZoneMeta/state`), { version: 99 }));
      for (const path of HZ) await assertFails(setDoc(doc(db, `departments/${A}/${path}`), { departmentId: B }));
      await assertFails(deleteDoc(doc(db, `departments/${A}/heatZoneCalls/c1`)));
    }
  });
});

describe("patient care reports (PHI)", () => {
  const pcrPath = (id = "pcr-1") => `departments/${A}/pcrs/${id}`;
  const draft = (crewUids, extra = {}) => ({ id: "pcr-1", uuid: "pcr-1", status: "draft", crewUids, nemsis: { ePatient: { "ePatient.02": "Doe" } }, ...extra });
  async function seed({ report, grants = {}, entitlements } = {}) {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const [uid, permissions] of Object.entries(grants)) {
        await setDoc(doc(db, `departments/${A}/memberGrants/${uid}`), { permissions });
      }
      if (report) await setDoc(doc(db, pcrPath(report.id)), report);
      if (entitlements) await setDoc(doc(db, `platformEntitlements/${A}`), entitlements);
    });
  }

  it("crew members who may chart create reports they're on, nobody else does", async () => {
    await seed({ grants: { "ff-a": { editPcrs: true } } });
    await assertSucceeds(setDoc(doc(ffA().firestore(), pcrPath()), draft(["ff-a"])));
    await assertFails(setDoc(doc(ffA().firestore(), pcrPath("pcr-2")), { ...draft(["member-a"]), id: "pcr-2" }));
    await assertFails(setDoc(doc(memberA().firestore(), pcrPath("pcr-3")), { ...draft(["member-a"]), id: "pcr-3" }));
    await assertFails(setDoc(doc(ffA().firestore(), pcrPath("pcr-4")), { ...draft(["ff-a"]), id: "not-the-doc-id" }));
  });

  it("only the crew and members allowed to read every report can read one", async () => {
    await seed({ report: draft(["ff-a"]), grants: { "ff-a": { editPcrs: true }, "editor-a": { viewAllPcrs: true } } });
    await assertSucceeds(getDoc(doc(ffA().firestore(), pcrPath())));
    await assertSucceeds(getDoc(doc(editorA().firestore(), pcrPath())));
    await assertSucceeds(getDoc(doc(adminA().firestore(), pcrPath())));
    await assertFails(getDoc(doc(memberA().firestore(), pcrPath())));
    await assertFails(getDoc(doc(memberB().firestore(), pcrPath())));
    // Listing: the crew's own reports only, unless allowed to read all.
    await assertSucceeds(getDocs(query(collection(ffA().firestore(), `departments/${A}/pcrs`), where("crewUids", "array-contains", "ff-a"))));
    await assertFails(getDocs(collection(memberA().firestore(), `departments/${A}/pcrs`)));
    await assertSucceeds(getDocs(collection(editorA().firestore(), `departments/${A}/pcrs`)));
    // Checking whether a report exists yet (the field app's first send) is allowed.
    await assertSucceeds(getDoc(doc(ffA().firestore(), pcrPath("not-there"))));
  });

  it("posted reports are locked except for members who may unlock them; nothing is deleted", async () => {
    await seed({ report: draft(["ff-a"], { status: "posted" }), grants: { "ff-a": { editPcrs: true }, "editor-a": { unlockPcrs: true } } });
    await assertFails(updateDoc(doc(ffA().firestore(), pcrPath()), { status: "draft" }));
    await assertSucceeds(updateDoc(doc(editorA().firestore(), pcrPath()), { status: "draft", unlockedBy: "editor-a" }));
    await assertSucceeds(updateDoc(doc(ffA().firestore(), pcrPath()), { "nemsis.eNarrative": { "eNarrative.01": "Addendum" } }));
    await assertFails(updateDoc(doc(ffA().firestore(), pcrPath()), { crewUids: ["member-a"] }));
    await assertFails(deleteDoc(doc(adminA().firestore(), pcrPath())));
    await assertFails(deleteDoc(doc(ffA().firestore(), pcrPath())));
  });

  it("QA reviewers read every report and change only its QA status, never the chart", async () => {
    await seed({ report: draft(["ff-a"], { status: "posted" }), grants: { "ff-a": { editPcrs: true }, "editor-a": { reviewPcrs: true } } });
    await assertSucceeds(getDoc(doc(editorA().firestore(), pcrPath())));
    await assertSucceeds(getDocs(collection(editorA().firestore(), `departments/${A}/pcrs`)));
    await assertSucceeds(updateDoc(doc(editorA().firestore(), pcrPath()), { qa: { status: "returned", note: "Add 2nd vitals" }, updatedAt: "t" }));
    await assertFails(updateDoc(doc(editorA().firestore(), pcrPath()), { "nemsis.eNarrative": { "eNarrative.01": "Changed" } }));
    await assertFails(updateDoc(doc(editorA().firestore(), pcrPath()), { status: "draft" }));
  });

  it("saved versions are kept: created by whoever unlocks, never changed or deleted", async () => {
    await seed({ report: draft(["ff-a"], { status: "posted" }), grants: { "ff-a": { editPcrs: true }, "editor-a": { unlockPcrs: true }, "member-a": { reviewPcrs: true } } });
    const rev = (uid) => ({ kind: "posted-version", version: 1, nemsis: {}, createdByUid: uid });
    const revPath = `${pcrPath()}/revisions/posted-1`;
    await assertSucceeds(setDoc(doc(editorA().firestore(), revPath), rev("editor-a")));
    await assertFails(setDoc(doc(editorA().firestore(), `${pcrPath()}/revisions/posted-2`), rev("ff-a")), "must be the writer's own uid");
    await assertFails(setDoc(doc(memberA().firestore(), `${pcrPath()}/revisions/posted-3`), rev("member-a")), "reviewers can't write versions");
    await assertFails(updateDoc(doc(editorA().firestore(), revPath), { nemsis: { changed: true } }));
    await assertFails(deleteDoc(doc(editorA().firestore(), revPath)));
    await assertSucceeds(getDoc(doc(ffA().firestore(), revPath)));
    await assertSucceeds(getDoc(doc(memberA().firestore(), revPath)));
    await assertFails(getDoc(doc(memberB().firestore(), revPath)));
  });

  it("QA notes are append-only; the crew can only reply", async () => {
    await seed({ report: draft(["ff-a"], { status: "posted" }), grants: { "ff-a": { editPcrs: true }, "editor-a": { reviewPcrs: true } } });
    const note = (uid, action) => ({ action, note: "x", createdByUid: uid, createdAt: "t" });
    const qa = (id) => `${pcrPath()}/qaReviews/${id}`;
    await assertSucceeds(setDoc(doc(editorA().firestore(), qa("1")), note("editor-a", "returned")));
    await assertSucceeds(setDoc(doc(ffA().firestore(), qa("2")), note("ff-a", "reply")));
    await assertFails(setDoc(doc(ffA().firestore(), qa("3")), note("ff-a", "reviewed")), "the crew can't review its own report");
    await assertFails(setDoc(doc(memberA().firestore(), qa("4")), note("member-a", "reply")), "not on the crew");
    await assertFails(updateDoc(doc(editorA().firestore(), qa("1")), { note: "changed" }));
    await assertFails(deleteDoc(doc(editorA().firestore(), qa("1"))));
    await assertSucceeds(getDoc(doc(ffA().firestore(), qa("1"))));
    await assertFails(getDoc(doc(memberA().firestore(), qa("1"))));
  });

  it("state submission status and attempts are written only by the server", async () => {
    const sent = { status: "accepted", acceptedHash: "h1", submittedHash: "h1", lastStatusCode: 1 };
    await seed({ report: draft(["ff-a"], { status: "posted", stateSubmission: sent }), grants: { "ff-a": { editPcrs: true }, "editor-a": { unlockPcrs: true } } });
    await assertFails(setDoc(doc(ffA().firestore(), pcrPath("pcr-2")), { ...draft(["ff-a"]), id: "pcr-2", stateSubmission: sent }), "can't create a report as already sent");
    await assertFails(updateDoc(doc(editorA().firestore(), pcrPath()), { "stateSubmission.status": "accepted-with-warnings" }));
    await assertFails(updateDoc(doc(editorA().firestore(), pcrPath()), { stateSubmission: null }));
    // Unlocking and amending keep the server's summary untouched, so they still work.
    await assertSucceeds(updateDoc(doc(editorA().firestore(), pcrPath()), { status: "draft", unlockedBy: "editor-a" }));
    await assertSucceeds(updateDoc(doc(ffA().firestore(), pcrPath()), { "nemsis.eNarrative": { "eNarrative.01": "Addendum" } }));

    const attempt = `${pcrPath()}/submissions/a1`;
    await env.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), attempt), { operation: "SubmitData", statusCode: 1 }));
    await assertSucceeds(getDoc(doc(ffA().firestore(), attempt)));
    await assertSucceeds(getDoc(doc(editorA().firestore(), attempt)));
    await assertFails(getDoc(doc(memberA().firestore(), attempt)), "not on the crew");
    await assertFails(setDoc(doc(adminA().firestore(), `${pcrPath()}/submissions/a2`), { operation: "SubmitData", statusCode: 1 }));
    await assertFails(updateDoc(doc(editorA().firestore(), attempt), { statusCode: 2 }));
    await assertFails(deleteDoc(doc(adminA().firestore(), attempt)));
  });

  it("state NEMSIS profiles, connections and secrets stay on the server; members see only the status", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, "platformNemsisStates/28"), { stateCode: "28", activeVersionId: "v1" });
      await setDoc(doc(db, "platformNemsisStates/28/versions/v1"), { endpoints: { onboarding: "https://x" } });
      await setDoc(doc(db, `platformNemsisConnections/${A}`), { operational: true });
      await setDoc(doc(db, "nemsisStateConfigs/28"), { requiredElements: ["eRecord.01"] });
      await setDoc(doc(db, `departments/${A}/integrations/nemsisState`), { secretName: "nemsis-state-a", organization: "ORG" });
      await setDoc(doc(db, `departments/${A}/integrationStatus/nemsisState`), { configured: true, operational: true });
    });
    for (const path of ["platformNemsisStates/28", "platformNemsisStates/28/versions/v1", `platformNemsisConnections/${A}`, `departments/${A}/integrations/nemsisState`]) {
      await assertFails(getDoc(doc(adminA().firestore(), path)), path);
      await assertFails(setDoc(doc(adminA().firestore(), path), { changed: true }), path);
    }
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/integrationStatus/nemsisState`)));
    await assertFails(getDoc(doc(memberB().firestore(), `departments/${A}/integrationStatus/nemsisState`)));
    await assertFails(setDoc(doc(adminA().firestore(), `departments/${A}/integrationStatus/nemsisState`), { operational: false }));
    await assertSucceeds(getDoc(doc(memberB().firestore(), "nemsisStateConfigs/28")));
    await assertFails(setDoc(doc(adminA().firestore(), "nemsisStateConfigs/28"), { requiredElements: [] }));
  });

  it("EMS agency settings (settings/ems) are changed by admins only", async () => {
    const settings = { stateAgencyId: "351-T0001", agencyNumber: "T0001", agencyName: "Test EMS", state: "37" };
    await seed({ grants: { "editor-a": { viewAllPcrs: true, unlockPcrs: true, exportPcrs: true } } });
    await assertSucceeds(setDoc(doc(adminA().firestore(), `departments/${A}/settings/ems`), settings));
    await assertFails(setDoc(doc(editorA().firestore(), `departments/${A}/settings/ems`), { ...settings, agencyNumber: "X" }));
    await assertFails(setDoc(doc(memberA().firestore(), `departments/${A}/settings/ems`), { ...settings, agencyNumber: "X" }));
    await assertSucceeds(getDoc(doc(memberA().firestore(), `departments/${A}/settings/ems`)));
  });

  it("nothing is readable or writable when the department's plan doesn't include ePCR", async () => {
    await seed({ report: draft(["ff-a"]), grants: { "ff-a": { editPcrs: true } }, entitlements: { modules: ["dashboard", "administration"] } });
    await assertFails(getDoc(doc(ffA().firestore(), pcrPath())));
    await assertFails(setDoc(doc(ffA().firestore(), pcrPath("pcr-2")), { ...draft(["ff-a"]), id: "pcr-2" }));
  });
});

describe("forge ai data", () => {
  const userA = () => as("ai-a", { email: "ai@a.gov", email_verified: true });
  const otherA = () => as("ai-a2", { email: "ai2@a.gov", email_verified: true });
  const userB = () => as("ai-b", { email: "ai@b.gov", email_verified: true });
  const OWNED = ["forgeAiConversations/c1", "forgeAiMessages/m1", "forgeAiMessageSources/s1"];
  const SERVER_ONLY = ["forgeAiSettings/main", "forgeAiUsage/2026-11-09", "forgeAiUsageLogs/l1", "forgeAiFeedback/f1"];

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const grant = { useForgeAi: true, useForgeAiBriefings: true };
      await setDoc(doc(db, `departments/${A}/users/ai-a`), membership("ai-a", A));
      await setDoc(doc(db, `departments/${A}/users/ai-a2`), membership("ai-a2", A));
      await setDoc(doc(db, `departments/${B}/users/ai-b`), membership("ai-b", B));
      await setDoc(doc(db, `departments/${A}/memberGrants/ai-a`), { permissions: grant });
      await setDoc(doc(db, `departments/${A}/memberGrants/ai-a2`), { permissions: grant });
      await setDoc(doc(db, `departments/${B}/memberGrants/ai-b`), { permissions: grant });
      for (const dept of [A, B]) {
        const owner = dept === A ? "ai-a" : "ai-b";
        for (const path of OWNED) await setDoc(doc(db, `departments/${dept}/${path}`), { departmentId: dept, ownerUid: owner, text: "Answer" });
        await setDoc(doc(db, `departments/${dept}/forgeAiBriefings/b1`), { departmentId: dept, createdBy: owner, summary: "Briefing" });
        for (const path of SERVER_ONLY) await setDoc(doc(db, `departments/${dept}/${path}`), { departmentId: dept, uid: owner });
      }
    });
  });

  it("a member reads their own conversations, messages and sources", async () => {
    for (const path of OWNED) await assertSucceeds(getDoc(doc(userA().firestore(), `departments/${A}/${path}`)));
    await assertSucceeds(getDocs(query(collection(userA().firestore(), `departments/${A}/forgeAiConversations`), where("ownerUid", "==", "ai-a"))));
    await assertSucceeds(getDoc(doc(userA().firestore(), `departments/${A}/forgeAiBriefings/b1`)));
  });

  it("another member of the same department can't read them, admins included", async () => {
    for (const ctx of [otherA(), adminA(), memberA()]) {
      for (const path of OWNED) await assertFails(getDoc(doc(ctx.firestore(), `departments/${A}/${path}`)));
      await assertFails(getDoc(doc(ctx.firestore(), `departments/${A}/forgeAiBriefings/b1`)));
    }
    await assertFails(getDocs(collection(otherA().firestore(), `departments/${A}/forgeAiConversations`)));
  });

  it("other departments and signed-out visitors can't read them", async () => {
    for (const path of OWNED) {
      await assertFails(getDoc(doc(userB().firestore(), `departments/${A}/${path}`)));
      await assertFails(getDoc(doc(userA().firestore(), `departments/${B}/${path}`)));
      await assertFails(getDoc(doc(stranger().firestore(), `departments/${A}/${path}`)));
      await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), `departments/${A}/${path}`)));
    }
    await assertFails(getDoc(doc(userB().firestore(), `departments/${A}/forgeAiBriefings/b1`)));
  });

  it("a member who lost Forge AI access can't read even their own history", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `departments/${A}/memberGrants/ai-a`), { permissions: { viewNerisReports: true } });
    });
    for (const path of OWNED) await assertFails(getDoc(doc(userA().firestore(), `departments/${A}/${path}`)));
  });

  it("settings, usage, usage logs and feedback are never readable from the browser", async () => {
    for (const ctx of [userA(), adminA(), creator(), userB()]) {
      for (const path of SERVER_ONLY) await assertFails(getDoc(doc(ctx.firestore(), `departments/${A}/${path}`)));
    }
  });

  it("no browser can write Forge AI data, including the owner", async () => {
    for (const ctx of [userA(), adminA(), creator(), userB()]) {
      const db = ctx.firestore();
      for (const path of [...OWNED, ...SERVER_ONLY, "forgeAiBriefings/b1"]) {
        await assertFails(setDoc(doc(db, `departments/${A}/${path}`), { departmentId: A, ownerUid: "ai-a", createdBy: "ai-a", enabled: true }));
      }
      await assertFails(updateDoc(doc(db, `departments/${A}/forgeAiConversations/c1`), { ownerUid: "admin-a" }));
      await assertFails(deleteDoc(doc(db, `departments/${A}/forgeAiMessages/m1`)));
      await assertFails(setDoc(doc(db, `departments/${A}/forgeAiConversations/new`), { departmentId: A, ownerUid: "ai-a" }));
    }
  });
});

describe("digital forms", () => {
  // clerk-a: may manage forms; filler-a: may fill them in; member-a: neither.
  const clerkA = () => as("clerk-a", { email: "clerk@a.gov", email_verified: true });
  const fillerA = () => as("filler-a", { email: "filler@a.gov", email_verified: true });
  const clerkB = () => as("clerk-b", { email: "clerk@b.gov", email_verified: true });
  const importDoc = (dept, uid, extra = {}) => ({
    id: "imp1", status: "awaiting_upload", contentType: "application/pdf", createdBy: uid,
    uploadPath: `formImports/${dept}/imp1/source.pdf`, ...extra,
  });
  const PDF_META = { contentType: "application/pdf" };

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `departments/${A}/users/clerk-a`), membership("clerk-a", A));
      await setDoc(doc(db, `departments/${A}/users/filler-a`), membership("filler-a", A));
      await setDoc(doc(db, `departments/${B}/users/clerk-b`), membership("clerk-b", B));
      await setDoc(doc(db, `departments/${A}/memberGrants/clerk-a`), { permissions: { manageDigitalForms: true, fillDigitalForms: true } });
      await setDoc(doc(db, `departments/${A}/memberGrants/filler-a`), { permissions: { fillDigitalForms: true } });
      await setDoc(doc(db, `departments/${B}/memberGrants/clerk-b`), { permissions: { manageDigitalForms: true, fillDigitalForms: true } });
      for (const [dept, clerk] of [[A, "clerk-a"], [B, "clerk-b"]]) {
        await setDoc(doc(db, `departments/${dept}/formImports/imp1`), importDoc(dept, clerk));
        await setDoc(doc(db, `departments/${dept}/formTemplates/t1`), { name: "Form", lifecycleStatus: "published" });
        await setDoc(doc(db, `departments/${dept}/formTemplateVersions/t1-v1`), { templateId: "t1", snapshot: {} });
      }
      await setDoc(doc(db, `departments/${A}/formSubmissions/s-filler`), { submittedBy: "filler-a", answers: { a: "1" } });
      await setDoc(doc(db, `departments/${A}/formSubmissions/s-clerk`), { submittedBy: "clerk-a", answers: { a: "2" } });
    });
  });

  it("uploads under review are visible to form managers of that department only", async () => {
    await assertSucceeds(getDoc(doc(clerkA().firestore(), `departments/${A}/formImports/imp1`)));
    await assertSucceeds(getDoc(doc(adminA().firestore(), `departments/${A}/formImports/imp1`)));
    await assertFails(getDoc(doc(fillerA().firestore(), `departments/${A}/formImports/imp1`)));
    await assertFails(getDoc(doc(clerkB().firestore(), `departments/${A}/formImports/imp1`)));
    await assertFails(getDocs(collection(clerkB().firestore(), `departments/${A}/formImports`)));
    await assertFails(getDoc(doc(stranger().firestore(), `departments/${A}/formImports/imp1`)));
  });

  it("published forms are readable by members who fill them in, not by other departments", async () => {
    await assertSucceeds(getDoc(doc(fillerA().firestore(), `departments/${A}/formTemplates/t1`)));
    await assertSucceeds(getDoc(doc(fillerA().firestore(), `departments/${A}/formTemplateVersions/t1-v1`)));
    await assertFails(getDoc(doc(memberA().firestore(), `departments/${A}/formTemplates/t1`)));
    await assertFails(getDoc(doc(clerkB().firestore(), `departments/${A}/formTemplates/t1`)));
    await assertFails(getDoc(doc(clerkB().firestore(), `departments/${A}/formTemplateVersions/t1-v1`)));
  });

  it("members see their own submissions; managers see all of their department's", async () => {
    const filler = fillerA().firestore();
    await assertSucceeds(getDoc(doc(filler, `departments/${A}/formSubmissions/s-filler`)));
    await assertFails(getDoc(doc(filler, `departments/${A}/formSubmissions/s-clerk`)));
    await assertSucceeds(getDocs(query(collection(filler, `departments/${A}/formSubmissions`), where("submittedBy", "==", "filler-a"))));
    await assertFails(getDocs(collection(filler, `departments/${A}/formSubmissions`)));
    await assertSucceeds(getDocs(collection(clerkA().firestore(), `departments/${A}/formSubmissions`)));
    await assertFails(getDocs(collection(clerkB().firestore(), `departments/${A}/formSubmissions`)));
  });

  it("no browser writes digital form data; it goes through the server", async () => {
    for (const ctx of [clerkA(), adminA(), fillerA(), clerkB(), creator()]) {
      const db = ctx.firestore();
      await assertFails(setDoc(doc(db, `departments/${A}/formImports/imp2`), importDoc(A, "clerk-a")));
      await assertFails(updateDoc(doc(db, `departments/${A}/formImports/imp1`), { status: "review" }));
      await assertFails(setDoc(doc(db, `departments/${A}/formTemplates/t2`), { name: "x", lifecycleStatus: "published" }));
      await assertFails(setDoc(doc(db, `departments/${A}/formTemplateVersions/t1-v2`), { templateId: "t1" }));
      await assertFails(setDoc(doc(db, `departments/${A}/formSubmissions/s-new`), { submittedBy: "filler-a" }));
      await assertFails(updateDoc(doc(db, `departments/${A}/formSubmissions/s-filler`), { answers: {} }));
      await assertFails(deleteDoc(doc(db, `departments/${A}/formSubmissions/s-filler`)));
    }
  });

  describe("upload storage", () => {
    const path = (dept, name = "source.pdf", id = "imp1") => `formImports/${dept}/${id}/${name}`;

    it("the manager who started an import uploads its file once, as the declared type", async () => {
      await assertSucceeds(uploadString(ref(clerkA().storage(), path(A)), "%PDF-1.7", "raw", PDF_META));
      // never replaced or deleted from the browser
      await assertFails(uploadString(ref(clerkA().storage(), path(A)), "%PDF-1.7 again", "raw", PDF_META));
      const { deleteObject } = await import("firebase/storage");
      await assertFails(deleteObject(ref(clerkA().storage(), path(A))));
    });

    it("refuses other departments, non-managers, other uploaders, wrong types and wrong names", async () => {
      await assertFails(uploadString(ref(clerkB().storage(), path(A)), "%PDF-", "raw", PDF_META));
      await assertFails(uploadString(ref(fillerA().storage(), path(A)), "%PDF-", "raw", PDF_META));
      await assertFails(uploadString(ref(memberA().storage(), path(A)), "%PDF-", "raw", PDF_META));
      await assertFails(uploadString(ref(adminA().storage(), path(A)), "%PDF-", "raw", PDF_META)); // not the one who started it
      await assertFails(uploadString(ref(clerkA().storage(), path(A)), "<html>", "raw", { contentType: "text/html" }));
      await assertFails(uploadString(ref(clerkA().storage(), path(A)), "x", "raw", { contentType: "image/png" }));
      await assertFails(uploadString(ref(clerkA().storage(), path(A, "evil.html")), "%PDF-", "raw", PDF_META));
      await assertFails(uploadString(ref(clerkA().storage(), path(A, "source.pdf", "no-such-import")), "%PDF-", "raw", PDF_META));
      await assertFails(uploadString(ref(stranger().storage(), path(A)), "%PDF-", "raw", PDF_META));
    });

    it("refuses uploads once the import has moved on", async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), `departments/${A}/formImports/imp1`), { status: "review" });
      });
      await assertFails(uploadString(ref(clerkA().storage(), path(A)), "%PDF-", "raw", PDF_META));
    });

    it("originals are readable by that department's form managers only", async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await uploadString(ref(ctx.storage(), path(A)), "%PDF-1.7", "raw", PDF_META);
      });
      await assertSucceeds(getBytes(ref(clerkA().storage(), path(A))));
      await assertSucceeds(getBytes(ref(adminA().storage(), path(A))));
      await assertFails(getBytes(ref(fillerA().storage(), path(A))));
      await assertFails(getBytes(ref(clerkB().storage(), path(A))));
      await assertFails(getBytes(ref(stranger().storage(), path(A))));
    });
  });

  describe("photos on a No/Fail answer", () => {
    const reviewerA = () => as("reviewer-a", { email: "reviewer@a.gov", email_verified: true });
    const photo = (dept, uid, name = "abcdef1234.jpg") => `formSubmissionPhotos/${dept}/${uid}/${name}`;
    const JPEG_META = { contentType: "image/jpeg" };

    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, `departments/${A}/users/reviewer-a`), membership("reviewer-a", A));
        await setDoc(doc(db, `departments/${A}/memberGrants/reviewer-a`), { permissions: { viewDigitalFormSubmissions: true } });
      });
    });

    it("a member who fills in forms uploads into their own folder, once per photo", async () => {
      await assertSucceeds(uploadString(ref(fillerA().storage(), photo(A, "filler-a")), "jpeg", "raw", JPEG_META));
      await assertFails(uploadString(ref(fillerA().storage(), photo(A, "filler-a")), "jpeg2", "raw", JPEG_META));
      const { deleteObject } = await import("firebase/storage");
      await assertFails(deleteObject(ref(fillerA().storage(), photo(A, "filler-a"))));
      await assertSucceeds(uploadString(ref(clerkA().storage(), photo(A, "clerk-a")), "png", "raw", { contentType: "image/png" }));
    });

    it("refuses other folders, other departments, non-fillers, non-images and odd names", async () => {
      await assertFails(uploadString(ref(fillerA().storage(), photo(A, "clerk-a")), "x", "raw", JPEG_META));
      await assertFails(uploadString(ref(clerkB().storage(), photo(A, "clerk-b")), "x", "raw", JPEG_META));
      await assertFails(uploadString(ref(fillerA().storage(), photo(B, "filler-a")), "x", "raw", JPEG_META));
      await assertFails(uploadString(ref(memberA().storage(), photo(A, "member-a")), "x", "raw", JPEG_META));
      await assertFails(uploadString(ref(reviewerA().storage(), photo(A, "reviewer-a")), "x", "raw", JPEG_META));
      await assertFails(uploadString(ref(stranger().storage(), photo(A, "stranger")), "x", "raw", JPEG_META));
      await assertFails(uploadString(ref(fillerA().storage(), photo(A, "filler-a", "page.html")), "x", "raw", { contentType: "text/html" }));
      await assertFails(uploadString(ref(fillerA().storage(), photo(A, "filler-a", "abcdef1234.svg")), "x", "raw", { contentType: "image/svg+xml" }));
      await assertFails(uploadString(ref(fillerA().storage(), photo(A, "filler-a", "short.jpg")), "x", "raw", JPEG_META));
    });

    it("photos are readable by the member who took them and by submission reviewers", async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await uploadString(ref(ctx.storage(), photo(A, "filler-a")), "jpeg", "raw", JPEG_META);
      });
      await assertSucceeds(getBytes(ref(fillerA().storage(), photo(A, "filler-a"))));
      await assertSucceeds(getBytes(ref(reviewerA().storage(), photo(A, "filler-a"))));
      await assertSucceeds(getBytes(ref(clerkA().storage(), photo(A, "filler-a"))));
      await assertSucceeds(getBytes(ref(adminA().storage(), photo(A, "filler-a"))));
      await assertFails(getBytes(ref(memberA().storage(), photo(A, "filler-a"))));
      await assertFails(getBytes(ref(clerkB().storage(), photo(A, "filler-a"))));
      await assertFails(getBytes(ref(stranger().storage(), photo(A, "filler-a"))));
    });
  });
});

// FORGE FIELD "New inspection": an inspector (conductInspections, no admin or
// edit rights) creates an inspection assigned to themselves when it syncs.
describe("inspectors starting their own inspection", () => {
  const inspectorA = () => as("insp-a", { email: "insp@a.gov", email_verified: true });
  const viewerA = () => as("viewer-a", { email: "view@a.gov", email_verified: true });
  const record = (departmentId, id) => ({
    id, departmentId, inspectionNumber: "2026-0042", status: "draft", occupancyId: "OCC-1", inspectionTypeId: "T1",
    assignedInspectorIds: ["P-INSP"], assignedInspectorNames: ["Ivy Inspector"], source: "field-app",
  });

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, `departments/${A}/users/insp-a`), membership("insp-a", A, { role: "inspector", roleIds: ["inspector"], personnelId: "P-INSP" }));
      await setDoc(doc(db, `departments/${A}/memberGrants/insp-a`), { permissions: { viewInspections: true, conductInspections: true, viewViolations: true } });
      await setDoc(doc(db, `departments/${A}/users/viewer-a`), membership("viewer-a", A, { roleIds: ["readOnly"] }));
      await setDoc(doc(db, `departments/${A}/memberGrants/viewer-a`), { permissions: { viewInspections: true, viewInspectionDashboard: true } });
      // What every real department has (written by the console and functions/lib/entitlements.js).
      await setDoc(doc(db, `platformSubscriptions/${A}`), { departmentId: A, planId: "enterprise", status: "active" });
      await setDoc(doc(db, `platformDepartments/${A}`), { id: A, status: "active", subscription: { planId: "enterprise", saasStatus: "active" } });
      await setDoc(doc(db, `platformEntitlements/${A}`), {
        departmentId: A, planId: "enterprise", status: "active",
        modules: ["dashboard", "personnel", "certifications", "training", "scheduling", "timeSheets", "dailyLog", "apparatus",
          "assets", "maintenance", "hoseTesting", "occupancies", "inspections", "preplans", "hydrants", "documents", "analytics",
          "nerisFireReports", "internalEmail", "digitalDashboard", "ems", "administration"],
        limits: { maxPersonnel: 0, maxPortalUsers: 0, maxStations: 0 }, usage: { personnel: 0, portalUsers: 1, stations: 1 },
      });
    });
  });

  it("an inspector can create, number, audit and then work the inspection in their department", async () => {
    const db = inspectorA().firestore();
    await assertSucceeds(setDoc(doc(db, `departments/${A}/counters/inspection-2026`), { value: 42, updatedAt: "now" }));
    await assertSucceeds(setDoc(doc(db, `departments/${A}/inspections/INS-FABC-123`), record(A, "INS-FABC-123")));
    await assertSucceeds(setDoc(doc(db, `departments/${A}/auditLogs/AL-1`), { action: "create", recordId: "INS-FABC-123", module: "Inspections" }));
    await assertSucceeds(updateDoc(doc(db, `departments/${A}/inspections/INS-FABC-123`), { status: "in_progress", answers: { exits: "Pass" } }));
    await assertSucceeds(updateDoc(doc(db, `departments/${A}/inspections/INS-FABC-123`), { status: "completed", result: "Passed" }));
  });

  it("a view-only member can't start one", async () => {
    await assertFails(setDoc(doc(viewerA().firestore(), `departments/${A}/inspections/INS-FV-1`), record(A, "INS-FV-1")));
  });

  it("an inspector can't create one in another department, whatever the record says", async () => {
    await assertFails(setDoc(doc(inspectorA().firestore(), `departments/${B}/inspections/INS-FX-1`), record(A, "INS-FX-1")));
    await assertFails(setDoc(doc(inspectorA().firestore(), `departments/${B}/inspections/INS-FX-2`), record(B, "INS-FX-2")));
  });

  it("can't start one while the department's Inspections module is off", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { departmentId: A, modules: ["dashboard", "hydrants"] });
    });
    await assertFails(setDoc(doc(inspectorA().firestore(), `departments/${A}/inspections/INS-FM-1`), record(A, "INS-FM-1")));
  });
});
