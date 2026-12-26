// Forge Admin plan, billing, module and limit changes (functions/lib/tenantPlans.js) against an in-memory Firestore.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const plans = require("./lib/tenantPlans.js");
const entitlements = require("./lib/entitlements.js");

function createDb() {
  const docs = new Map();
  let nextId = 1;
  const snapshot = (path) => ({ id: path.split("/").pop(), exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) });
  const write = (path, data, options = {}) => docs.set(path, options.merge ? { ...(docs.get(path) || {}), ...structuredClone(data) } : structuredClone(data));
  const update = (path, data) => {
    if (!docs.has(path)) throw new Error(`No document to update: ${path}`);
    docs.set(path, { ...docs.get(path), ...structuredClone(data) });
  };
  const docRef = (path) => ({ id: path.split("/").pop(), path, get: async () => snapshot(path) });
  return {
    docs,
    doc: docRef,
    collection: (name) => ({ doc: (id) => docRef(`${name}/${id || `auto${nextId++}`}`) }),
    batch: () => {
      const ops = [];
      return {
        set: (ref, data, options) => ops.push(() => write(ref.path, data, options)),
        update: (ref, data) => ops.push(() => update(ref.path, data)),
        commit: async () => ops.forEach((op) => op()),
      };
    },
  };
}

const call = (uid, data) => ({ auth: uid ? { uid, token: {} } : null, data });
const reason = "Signed the renewal on the phone";
let db;

beforeEach(() => {
  db = createDb();
  db.docs.set("platformCreators/creator1", { status: "active", displayName: "Jeremy" });
  db.docs.set("platformAdminStaff/billing1", { status: "active", role: "billing", displayName: "Bea Billing" });
  db.docs.set("platformAdminStaff/viewer", { status: "active", role: "read_only" });
  db.docs.set("platformSupportStaff/support1", { status: "active" });
  db.docs.set("platformDepartments/camden", { name: "Camden FD", status: "active" });
  db.docs.set("platformSubscriptions/camden", { planId: "pilot", status: "trial", currentPeriodStart: "2026-12-01", limitOverrides: { maxStations: 5 } });
  db.docs.set("platformSubscriptionPlans/pilot", { name: "Pilot" });
  db.docs.set("platformSubscriptionPlans/standard", { name: "Standard" });
  db.docs.set("platformSubscriptionPlans/old", { name: "Old", isActive: false });
});

const logged = (prefix) => [...db.docs.entries()].filter(([path]) => path.startsWith(prefix)).map(([, value]) => value);

describe("who", () => {
  it("allows owners, creators and billing staff; not support or read-only", async () => {
    await plans.setPlan(db, call("billing1", { departmentId: "camden", planId: "standard", reason }));
    for (const uid of ["support1", "viewer", "nobody"]) {
      await assert.rejects(plans.setBilling(db, call(uid, { departmentId: "camden", status: "active", reason })), /billing access/);
    }
    await assert.rejects(plans.setBilling(db, call("creator1", { departmentId: "camden", status: "active", reason: "x" })), /reason/);
    await assert.rejects(plans.setBilling(db, call("creator1", { departmentId: "forge-demo", status: "active", reason })), /can't be changed/);
  });
});

describe("plan and billing", () => {
  it("moves plans, logging to the platform, billing events and the department", async () => {
    await plans.setPlan(db, call("creator1", { departmentId: "camden", planId: "standard", reason }));
    assert.equal(db.docs.get("platformSubscriptions/camden").planId, "standard");
    assert.equal(logged("platformBillingEvents/").length, 1);
    assert.equal(logged("platformAuditLogs/")[0].reason, reason);
    const tenant = logged("departments/camden/auditLogs/")[0];
    assert.match(tenant.summary, /Standard plan/);
    assert.ok(!("reason" in tenant));
    await assert.rejects(plans.setPlan(db, call("creator1", { departmentId: "camden", planId: "standard", reason })), /already on that plan/);
    await assert.rejects(plans.setPlan(db, call("creator1", { departmentId: "camden", planId: "old", reason })), /retired/);
    await assert.rejects(plans.setPlan(db, call("creator1", { departmentId: "camden", planId: "ghost", reason })), /doesn't exist/);
  });

  it("sets status and term, keeping the registry and settings in step", async () => {
    await plans.setBilling(db, call("billing1", { departmentId: "camden", status: "suspended", currentPeriodEnd: "2027-12-31", reason }));
    const sub = db.docs.get("platformSubscriptions/camden");
    assert.equal(sub.status, "suspended");
    assert.equal(sub.renewalDate, "2027-12-31");
    assert.equal(db.docs.get("platformDepartments/camden").status, "inactive");
    assert.deepEqual(db.docs.get("departments/camden/settings/main").subscription, { startDate: "2026-12-01", expirationDate: "2027-12-31" });
    await plans.setBilling(db, call("billing1", { departmentId: "camden", status: "active", reason }));
    assert.equal(db.docs.get("platformDepartments/camden").status, "active");
    await assert.rejects(plans.setBilling(db, call("billing1", { departmentId: "camden", status: "active", currentPeriodEnd: "soon", reason })), /date like/);
  });

  it("never changes an archived or lifecycle-suspended department's status", async () => {
    for (const status of ["archived", "suspended"]) {
      db.docs.set("platformDepartments/camden", { name: "Camden FD", status });
      await plans.setBilling(db, call("creator1", { departmentId: "camden", status: "active", reason }));
      assert.equal(db.docs.get("platformDepartments/camden").status, status);
    }
  });
});

describe("overrides", () => {
  it("switches a module on beyond the plan, off, and back to the plan", async () => {
    await plans.setModule(db, call("creator1", { departmentId: "camden", moduleKey: "ems", mode: "on", reason }));
    assert.deepEqual(db.docs.get("departments/camden/settings/main").extraModules, ["ems"]);
    await plans.setModule(db, call("creator1", { departmentId: "camden", moduleKey: "ems", mode: "off", reason }));
    let settings = db.docs.get("departments/camden/settings/main");
    assert.deepEqual([settings.extraModules, settings.disabledModules], [[], ["ems"]]);
    await plans.setModule(db, call("creator1", { departmentId: "camden", moduleKey: "ems", mode: "inherit", reason }));
    settings = db.docs.get("departments/camden/settings/main");
    assert.deepEqual([settings.extraModules, settings.disabledModules], [[], []]);
    await assert.rejects(plans.setModule(db, call("creator1", { departmentId: "camden", moduleKey: "dashboard", mode: "off", reason })), /always on/);
    await assert.rejects(plans.setModule(db, call("creator1", { departmentId: "camden", moduleKey: "nope", mode: "off", reason })), /Unknown module/);
  });

  it("sets and clears limit overrides (the cleared key really goes)", async () => {
    await plans.setLimit(db, call("billing1", { departmentId: "camden", limitKey: "maxPortalUsers", value: 40, reason }));
    assert.deepEqual(db.docs.get("platformSubscriptions/camden").limitOverrides, { maxStations: 5, maxPortalUsers: 40 });
    await plans.setLimit(db, call("billing1", { departmentId: "camden", limitKey: "maxStations", value: null, reason }));
    assert.deepEqual(db.docs.get("platformSubscriptions/camden").limitOverrides, { maxPortalUsers: 40 });
    await assert.rejects(plans.setLimit(db, call("billing1", { departmentId: "camden", limitKey: "maxPortalUsers", value: -1, reason })), /whole number/);
    await assert.rejects(plans.setLimit(db, call("billing1", { departmentId: "camden", limitKey: "seats", value: 1, reason })), /Unknown limit/);
  });

  it("entitlements use the overrides", () => {
    assert.equal(entitlements.limitWithOverride(25, { maxPortalUsers: 40 }, "maxPortalUsers"), 40);
    assert.equal(entitlements.limitWithOverride(25, { maxPortalUsers: 0 }, "maxPortalUsers"), 0);
    assert.equal(entitlements.limitWithOverride(25, {}, "maxPortalUsers"), 25);
    assert.equal(entitlements.limitWithOverride(25, { maxPortalUsers: null }, "maxPortalUsers"), 25);
    assert.deepEqual(entitlements.effectiveModules({ planModules: ["personnel"], extraModules: ["ems"], disabledModules: [] }), ["dashboard", "personnel", "ems", "administration"]);
  });
});
