// Forge Admin department lifecycle (functions/lib/tenantLifecycle.js) against a small
// in-memory Firestore stand-in, so it runs without the emulator.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const lifecycle = require("./lib/tenantLifecycle.js");

function createDb() {
  const docs = new Map();
  let nextId = 1;
  const snapshot = (path) => {
    const data = docs.get(path);
    return { id: path.split("/").pop(), exists: data !== undefined, ref: docRef(path), data: () => (data === undefined ? undefined : structuredClone(data)) };
  };
  const write = (path, data, options = {}) => docs.set(path, options.merge ? { ...(docs.get(path) || {}), ...structuredClone(data) } : structuredClone(data));
  function docRef(path) {
    return {
      id: path.split("/").pop(),
      path,
      get: async () => snapshot(path),
      set: async (data, options) => write(path, data, options),
    };
  }
  const depth = (path) => path.split("/").length;
  function query(name, filters = []) {
    return {
      where: (field, op, value) => query(name, [...filters, [field, value]]),
      get: async () => {
        const rows = [...docs.keys()].filter((path) => path.startsWith(`${name}/`) && depth(path) === depth(name) + 1)
          .filter((path) => filters.every(([field, value]) => docs.get(path)[field] === value));
        return { docs: rows.map(snapshot), size: rows.length };
      },
    };
  }
  return {
    docs,
    doc: docRef,
    collection: (name) => ({ ...query(name), doc: (id) => docRef(`${name}/${id || `auto${nextId++}`}`), add: async (data) => write(`${name}/auto${nextId++}`, data) }),
    runTransaction: async (fn) => {
      const pending = [];
      const result = await fn({ get: (ref) => ref.get(), set: (ref, data, options) => pending.push([ref.path, data, options]) });
      for (const [path, data, options] of pending) write(path, data, options);
      return result;
    },
    recursiveDelete: async (ref) => {
      for (const path of [...docs.keys()]) if (path === ref.path || path.startsWith(`${ref.path}/`)) docs.delete(path);
    },
  };
}

const bucket = () => {
  const deleted = [];
  return { deleted, deleteFiles: async ({ prefix }) => { deleted.push(prefix); } };
};

const call = (uid, data) => ({ auth: uid ? { uid, token: {} } : null, data });
const DAY = 24 * 60 * 60 * 1000;

let db;
beforeEach(() => {
  db = createDb();
  db.docs.set("platformCreators/owner1", { status: "active", adminRole: "owner", displayName: "Jeremy" });
  db.docs.set("platformCreators/owner2", { status: "active", adminRole: "owner", displayName: "Second Owner" });
  db.docs.set("platformCreators/creator1", { status: "active", displayName: "Creator" });
  db.docs.set("platformCreators/gone", { status: "inactive", adminRole: "owner" });
  db.docs.set("platformDepartments/camden", { name: "Camden FD", status: "active" });
  db.docs.set("rmsGateways/camden", { status: "active", departmentId: "camden" });
  db.docs.set("departments/camden/users/u1", { status: "active" });
});

const reason = "Requested by the chief in ticket HD-1001";
const logs = (departmentId) => [...db.docs.entries()].filter(([path, value]) =>
  (path.startsWith("platformAuditLogs/") && value.recordId === departmentId) || path.startsWith(`departments/${departmentId}/auditLogs/`));

describe("status changes", () => {
  it("suspends and reactivates with a reason, logging to both logs", async () => {
    await lifecycle.setDepartmentStatus(db, call("creator1", { departmentId: "camden", action: "suspend", reason }));
    assert.equal(db.docs.get("platformDepartments/camden").status, "suspended");
    assert.equal(db.docs.get("platformDepartments/camden").statusReason, reason);
    const entries = logs("camden");
    assert.equal(entries.length, 2);
    const tenantEntry = entries.find(([path]) => path.startsWith("departments/"))[1];
    assert.equal(tenantEntry.module, "Forge Support");
    assert.ok(!("reason" in tenantEntry), "the tenant's log doesn't carry Forge's internal reason");

    await lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "camden", action: "reactivate", reason }));
    assert.equal(db.docs.get("platformDepartments/camden").status, "active");
  });

  it("archives (address goes dark) and restores to the earlier status", async () => {
    await lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "camden", action: "suspend", reason }));
    await lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "camden", action: "archive", reason }));
    assert.equal(db.docs.get("platformDepartments/camden").status, "archived");
    assert.equal(db.docs.get("rmsGateways/camden").status, "disabled");
    assert.equal(db.docs.get("departments/camden/users/u1").status, "active", "archiving deletes nothing");
    await lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "camden", action: "restore", reason }));
    assert.equal(db.docs.get("platformDepartments/camden").status, "active");
    assert.equal(db.docs.get("rmsGateways/camden").status, "active");
  });

  it("refuses non-staff, short reasons, the demo and impossible changes", async () => {
    await assert.rejects(lifecycle.setDepartmentStatus(db, call("someone", { departmentId: "camden", action: "suspend", reason })), /owner or creator/);
    await assert.rejects(lifecycle.setDepartmentStatus(db, call("gone", { departmentId: "camden", action: "suspend", reason })), /owner or creator/);
    await assert.rejects(lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "camden", action: "suspend", reason: "x" })), /reason/);
    await assert.rejects(lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "forge-demo", action: "suspend", reason })), /can't be changed/);
    await assert.rejects(lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "camden", action: "reactivate", reason })), /is active/);
    await assert.rejects(lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "../x", action: "suspend", reason })), /not valid/);
    assert.equal(db.docs.get("platformDepartments/camden").status, "active");
  });
});

describe("guided setup", () => {
  it("creates a full department shell and an active subscription", async () => {
    const result = await lifecycle.createDepartment(db, call("creator1", { name: "DeWitt Fire Department", contactEmail: "Chief@Example.com", reason }));
    assert.equal(result.departmentId, "dewitt-fire-department");
    assert.equal(db.docs.get("platformDepartments/dewitt-fire-department").status, "active");
    assert.ok(db.docs.get("departments/dewitt-fire-department/profile/main"));
    assert.equal(db.docs.get("departments/dewitt-fire-department/settings/main").onboardingRequired, true);
    assert.ok([...db.docs.keys()].some((path) => path.startsWith("departments/dewitt-fire-department/roles/")));
    assert.ok(db.docs.get("rmsGateways/dewitt-fire-department"));
    const sub = db.docs.get("platformSubscriptions/dewitt-fire-department");
    assert.equal(sub.status, "active");
    assert.equal(sub.billingContactEmail, "chief@example.com");
    assert.ok(!db.docs.has("departments/dewitt-fire-department/users/creator1"), "staff don't become members");
  });

  it("makes a trial when asked, and never builds over an existing department", async () => {
    const trial = await lifecycle.createDepartment(db, call("owner1", { name: "Lake Village FD", departmentId: "lake-village", trial: true, trialDays: 14, reason }));
    assert.equal(trial.subscriptionStatus, "trial");
    await assert.rejects(lifecycle.createDepartment(db, call("owner1", { name: "Camden FD", departmentId: "camden", reason })), /already in use/);
  });
});

describe("delete safeguard", () => {
  const exportNow = (at = new Date().toISOString()) =>
    db.docs.set(`platformAuditLogs/exp${at}`, { action: "department.exported", recordId: "camden", created_at: at, actorUid: "owner1" });
  const archive = () => lifecycle.setDepartmentStatus(db, call("owner1", { departmentId: "camden", action: "archive", reason }));

  it("needs archiving, a recent export, an owner, and a different owner to approve", async () => {
    await assert.rejects(lifecycle.requestDepartmentDeletion(db, call("owner1", { departmentId: "camden", reason })), /Export this department first/);
    exportNow(new Date(Date.now() - 40 * DAY).toISOString());
    await assert.rejects(lifecycle.requestDepartmentDeletion(db, call("owner1", { departmentId: "camden", reason })), /Export this department first/);
    exportNow();
    await assert.rejects(lifecycle.requestDepartmentDeletion(db, call("owner1", { departmentId: "camden", reason })), /Archive the department/);
    await archive();
    await assert.rejects(lifecycle.requestDepartmentDeletion(db, call("creator1", { departmentId: "camden", reason })), /Only a Forge owner/);

    const asked = await lifecycle.requestDepartmentDeletion(db, call("owner1", { departmentId: "camden", reason }));
    assert.equal(asked.status, "pending");
    assert.ok(Date.parse(asked.deleteAfter) - Date.now() > 29 * DAY);
    await assert.rejects(lifecycle.approveDepartmentDeletion(db, call("owner1", { departmentId: "camden" })), /different owner/);
    await assert.rejects(lifecycle.executeDepartmentDeletion(db, bucket(), call("owner1", { departmentId: "camden", confirm: "camden" })), /not been approved/);
    const approved = await lifecycle.approveDepartmentDeletion(db, call("owner2", { departmentId: "camden" }));
    assert.equal(approved.status, "approved");
    await assert.rejects(lifecycle.executeDepartmentDeletion(db, bucket(), call("owner1", { departmentId: "camden", confirm: "camden" })), /cooling-off/);
  });

  it("deletes the department's data after the cooling-off, keeping Forge's records", async () => {
    exportNow();
    await archive();
    db.docs.set("helpDeskTickets/t1", { departmentId: "camden" });
    db.docs.set("helpDeskTickets/t1/messages/m1", { body: "hi" });
    db.docs.set("helpDeskTickets/t2", { departmentId: "other" });
    db.docs.set("platformSubscriptions/camden", { status: "active" });
    await lifecycle.requestDepartmentDeletion(db, call("owner1", { departmentId: "camden", reason }));
    await lifecycle.approveDepartmentDeletion(db, call("owner2", { departmentId: "camden" }));
    const later = Date.now() + 31 * DAY;
    await assert.rejects(lifecycle.executeDepartmentDeletion(db, bucket(), call("owner1", { departmentId: "camden", confirm: "nope" }), { now: later }), /Type the department ID/);

    const files = bucket();
    const done = await lifecycle.executeDepartmentDeletion(db, files, call("owner1", { departmentId: "camden", confirm: "camden" }), { now: later });
    assert.equal(done.status, "deleted");
    const left = [...db.docs.keys()];
    assert.ok(!left.some((path) => path.startsWith("departments/camden")), "department data gone");
    assert.ok(!left.includes("platformDepartments/camden") && !left.includes("rmsGateways/camden") && !left.includes("platformSubscriptions/camden"));
    assert.ok(!left.includes("helpDeskTickets/t1") && !left.includes("helpDeskTickets/t1/messages/m1"));
    assert.ok(left.includes("helpDeskTickets/t2"), "other departments untouched");
    assert.equal(db.docs.get("platformDeletionRequests/camden").status, "deleted");
    assert.ok([...db.docs.values()].some((value) => value.action === "department.deleted"), "Forge keeps a record");
    assert.ok(files.deleted.includes("departments/camden/") && !files.deleted.some((prefix) => prefix.startsWith("exports/")));
  });

  it("restoring or cancelling stops a deletion", async () => {
    exportNow();
    await archive();
    await lifecycle.requestDepartmentDeletion(db, call("owner1", { departmentId: "camden", reason }));
    await lifecycle.setDepartmentStatus(db, call("creator1", { departmentId: "camden", action: "restore", reason }));
    assert.equal(db.docs.get("platformDeletionRequests/camden").status, "cancelled");

    await archive();
    await lifecycle.requestDepartmentDeletion(db, call("owner1", { departmentId: "camden", reason }));
    await lifecycle.cancelDepartmentDeletion(db, call("creator1", { departmentId: "camden", reason }));
    assert.equal(db.docs.get("platformDeletionRequests/camden").status, "cancelled");
    await assert.rejects(lifecycle.approveDepartmentDeletion(db, call("owner2", { departmentId: "camden" })), /no deletion waiting/);
  });

  it("reports the deletion state and whether an export is recent", async () => {
    const before = await lifecycle.departmentDeletionStatus(db, call("creator1", { departmentId: "camden" }));
    assert.equal(before.status, "none");
    assert.equal(before.recentExportAt, null);
    exportNow();
    const after = await lifecycle.departmentDeletionStatus(db, call("creator1", { departmentId: "camden" }));
    assert.ok(after.recentExportAt);
    assert.equal(after.coolingOffDays, 30);
  });
});
