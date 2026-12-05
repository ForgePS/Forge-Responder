import test from "node:test";
import assert from "node:assert/strict";
import { DEMO_PARAMEDIC_ROLE, DEMO_PERSONAS, applyDemoPersona, setDemoPersona } from "../../src/lib/demoPersona.js";
import { mergeMembershipPermissions } from "../../src/lib/userPermissions.js";

// Minimal sessionStorage for node.
const store = new Map();
globalThis.window = { sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) } };

const demo = { isDemoUser: true, role: "fireChief", roleIds: ["fireChief"], personnelId: "DEMO-001", displayName: "Chief A. Sample" };

test("Fire Chief view and non-demo members are unchanged", () => {
  setDemoPersona("chief");
  assert.equal(applyDemoPersona(demo), demo);
  setDemoPersona("firefighter");
  const real = { role: "fireChief", roleIds: ["fireChief"] };
  assert.equal(applyDemoPersona(real), real);
});

test("each persona maps to its role, member and permissions", () => {
  for (const persona of DEMO_PERSONAS.filter((p) => p.id !== "chief")) {
    setDemoPersona(persona.id);
    const m = applyDemoPersona(demo);
    assert.deepEqual(m.roleIds, [persona.roleId]);
    assert.equal(m.personnelId, persona.personnelId);
    const perms = mergeMembershipPermissions(m, { paramedic: DEMO_PARAMEDIC_ROLE });
    assert.equal(Boolean(perms.accessEmployeePortal), true, persona.id);
  }
  setDemoPersona("firefighter");
  assert.equal(Boolean(mergeMembershipPermissions(applyDemoPersona(demo), {}).accessAdminRms), false);
  setDemoPersona("captain");
  const captain = mergeMembershipPermissions(applyDemoPersona(demo), {});
  assert.equal(Boolean(captain.accessAdminRms), true);
  assert.equal(Boolean(captain.manageUsers), false);
  setDemoPersona("battalion");
  assert.equal(Boolean(mergeMembershipPermissions(applyDemoPersona(demo), {}).editSchedule), true);
});

test("the Paramedic view uses the department's paramedic role, not the demo account's", () => {
  setDemoPersona("paramedic");
  const m = applyDemoPersona(demo);
  assert.deepEqual(m.roleIds, ["paramedic"]);
  assert.deepEqual(m.permissions, {});
  const perms = mergeMembershipPermissions(m, { paramedic: DEMO_PARAMEDIC_ROLE });
  for (const key of ["editPcrs", "viewAllPcrs", "runEmsCheckoffs", "useEmsMedications", "viewSchedule"]) {
    assert.equal(perms[key], true, key);
  }
  assert.equal(perms.accessAdminRms, true, "EMS & ePCR pages are on the admin side");
  for (const key of ["manageUsers", "viewPersonnel", "editSchedule", "managePermissions"]) {
    assert.equal(Boolean(perms[key]), false, key);
  }
  // Edits made to the role in the demo department win over the built-in copy.
  const edited = { paramedic: { ...DEMO_PARAMEDIC_ROLE, permissions: { ...DEMO_PARAMEDIC_ROLE.permissions, unlockPcrs: false } } };
  assert.equal(Boolean(mergeMembershipPermissions(m, edited).unlockPcrs), false);
});

test("the loaded demo membership (without isDemoUser) is recognised; creators are not switched", () => {
  setDemoPersona("firefighter");
  const loaded = { departmentId: "forge-demo", email: "demo@forge.demo", role: "department_admin", roleIds: ["fireChief"] };
  assert.deepEqual(applyDemoPersona(loaded).roleIds, ["firefighter"]);
  const creator = { ...loaded, isPlatformCreator: true };
  assert.equal(applyDemoPersona(creator), creator);
  const other = { departmentId: "forge-demo", email: "someone@dept.org", roleIds: ["fireChief"] };
  assert.equal(applyDemoPersona(other), other);
});
