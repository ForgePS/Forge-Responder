// Forge Admin staff user actions (functions/lib/staffMembers.js) against a small in-memory Firestore and Auth.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const staff = require("./lib/staffMembers.js");

function createDb() {
  const docs = new Map();
  let nextId = 1;
  const snapshot = (path) => {
    const data = docs.get(path);
    return { id: path.split("/").pop(), exists: data !== undefined, ref: docRef(path), data: () => (data === undefined ? undefined : structuredClone(data)) };
  };
  const write = (path, data, options = {}) => docs.set(path, options.merge ? { ...(docs.get(path) || {}), ...structuredClone(data) } : structuredClone(data));
  const update = (path, data) => {
    if (!docs.has(path)) throw new Error(`No document to update: ${path}`);
    docs.set(path, { ...docs.get(path), ...structuredClone(data) });
  };
  function docRef(path) {
    return {
      id: path.split("/").pop(),
      path,
      get: async () => snapshot(path),
      set: async (data, options) => write(path, data, options),
      update: async (data) => update(path, data),
      collection: (name) => collection(`${path}/${name}`),
    };
  }
  const depth = (path) => path.split("/").length;
  function query(name, filters = []) {
    return {
      where: (field, op, value) => query(name, [...filters, [field, value]]),
      get: async () => {
        const rows = [...docs.keys()].filter((path) => path.startsWith(`${name}/`) && depth(path) === depth(name) + 1)
          .filter((path) => filters.every(([field, value]) => docs.get(path)[field] === value));
        return { docs: rows.map(snapshot), size: rows.length, empty: !rows.length };
      },
    };
  }
  function collection(name) {
    return { ...query(name), doc: (id) => docRef(`${name}/${id || `auto${nextId++}`}`), add: async (data) => write(`${name}/auto${nextId++}`, data) };
  }
  return {
    docs,
    doc: docRef,
    collection,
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

function createAuth() {
  const users = new Map([
    ["chief", { uid: "chief", email: "chief@camden.example" }],
    ["ff1", { uid: "ff1", email: "ff1@camden.example", multiFactor: { enrolledFactors: [{ uid: "phone" }] } }],
    ["support1", { uid: "support1", email: "support@forge.example" }],
  ]);
  const calls = [];
  return {
    calls,
    getUser: async (uid) => {
      if (!users.has(uid)) throw Object.assign(new Error("nope"), { code: "auth/user-not-found" });
      return users.get(uid);
    },
    generatePasswordResetLink: async (email) => `https://example.test/reset?for=${encodeURIComponent(email)}`,
    updateUser: async (uid, patch) => {
      if (!users.has(uid)) throw Object.assign(new Error("nope"), { code: "auth/user-not-found" });
      calls.push(["updateUser", uid, patch]);
    },
    revokeRefreshTokens: async (uid) => calls.push(["revoke", uid]),
  };
}

const call = (uid, data) => ({ auth: uid ? { uid, token: { email: `${uid}@forge.example` } } : null, data });

let db;
let auth;
beforeEach(() => {
  db = createDb();
  auth = createAuth();
  db.docs.set("platformCreators/owner1", { status: "active", adminRole: "owner", displayName: "Jeremy" });
  db.docs.set("platformSupportStaff/support1", { status: "active", displayName: "Sam Support" });
  db.docs.set("platformSupportStaff/gone", { status: "inactive" });
  db.docs.set("platformDepartments/camden", { name: "Camden FD", status: "active" });
  db.docs.set("departments/camden/profile/main", { name: "Camden FD" });
  db.docs.set("departments/camden/roles/fireChief", { name: "Fire Chief" });
  db.docs.set("departments/camden/roles/firefighter", { name: "Firefighter" });
  db.docs.set("departments/camden/users/chief", { uid: "chief", email: "chief@camden.example", displayName: "Chief Reid", role: "department_admin", roleIds: ["fireChief"], status: "active" });
  db.docs.set("departments/camden/users/ff1", { uid: "ff1", email: "ff1@camden.example", displayName: "Pat Lee", role: "firefighter", roleIds: ["firefighter"], status: "active" });
  db.docs.set("departments/camden/users/support1", { uid: "support1", displayName: "Sam", roleIds: ["firefighter"], status: "active" });
  db.docs.set("helpDeskTickets/t1", { departmentId: "camden", status: "open", numberLabel: "HD-1001", subject: "Pat locked out", messageCount: 2, updatedAt: "2026-12-20" });
  db.docs.set("helpDeskTickets/t2", { departmentId: "camden", status: "closed", numberLabel: "HD-1002" });
  db.docs.set("helpDeskTickets/t3", { departmentId: "other", status: "open", numberLabel: "HD-1003" });
});

const notes = (ticketId) => [...db.docs.entries()].filter(([path]) => path.startsWith(`helpDeskTickets/${ticketId}/messages/`)).map(([, value]) => value);
const tenantLog = () => [...db.docs.entries()].filter(([path]) => path.startsWith("departments/camden/auditLogs/")).map(([, value]) => value);

describe("who and which help request", () => {
  it("needs active Forge staff", async () => {
    await assert.rejects(staff.setMemberStatus(db, call("chief", { departmentId: "camden", ticketId: "t1", uid: "ff1", active: false })), /Forge staff/);
    await assert.rejects(staff.setMemberStatus(db, call("gone", { departmentId: "camden", ticketId: "t1", uid: "ff1", active: false })), /Forge staff/);
  });

  it("needs an open help request from the same department", async () => {
    await assert.rejects(staff.setMemberStatus(db, call("support1", { departmentId: "camden", uid: "ff1", active: false })), /help request is not valid/);
    await assert.rejects(staff.setMemberStatus(db, call("support1", { departmentId: "camden", ticketId: "t2", uid: "ff1", active: false })), /closed/);
    await assert.rejects(staff.setMemberStatus(db, call("support1", { departmentId: "camden", ticketId: "t3", uid: "ff1", active: false })), /from this department/);
  });

  it("lists the department's open help requests", async () => {
    const list = await staff.openTickets(db, call("support1", { departmentId: "camden" }));
    assert.deepEqual(list.map((ticket) => ticket.number), ["HD-1001"]);
  });
});

describe("membership and roles", () => {
  it("deactivates and reactivates, noting it on the help request and in the department's log", async () => {
    await staff.setMemberStatus(db, call("support1", { departmentId: "camden", ticketId: "t1", uid: "ff1", active: false }));
    assert.equal(db.docs.get("departments/camden/users/ff1").status, "inactive");
    const [note] = notes("t1");
    assert.equal(note.kind, "note");
    assert.equal(note.visibility, "internal");
    assert.match(note.body, /Deactivated Pat Lee/);
    assert.equal(db.docs.get("helpDeskTickets/t1").messageCount, 3);
    assert.equal(tenantLog()[0].module, "Users");
    assert.match(tenantLog()[0].actorName, /\(Forge\)/);
    assert.ok([...db.docs.values()].some((value) => value.module === "Forge Admin" && value.ticketId === "t1"));

    await staff.setMemberStatus(db, call("support1", { departmentId: "camden", ticketId: "t1", uid: "ff1", active: true }));
    assert.equal(db.docs.get("departments/camden/users/ff1").status, "active");
    await assert.rejects(staff.setMemberStatus(db, call("support1", { departmentId: "camden", ticketId: "t1", uid: "ff1", active: true })), /already active/);
  });

  it("keeps at least one active administrator", async () => {
    await assert.rejects(staff.setMemberStatus(db, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "chief", active: false })), /only active administrator/);
    await assert.rejects(staff.setMemberRoles(db, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "chief", roleIds: ["firefighter"] })), /only active administrator/);
    await staff.setMemberRoles(db, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "ff1", roleIds: ["fireChief"] }));
    assert.equal(db.docs.get("departments/camden/users/ff1").role, "department_admin");
    await staff.setMemberRoles(db, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "chief", roleIds: ["firefighter"] }));
    assert.deepEqual(db.docs.get("departments/camden/users/chief").roleIds, ["firefighter"]);
    assert.equal(db.docs.get("departments/camden/users/chief").role, "firefighter");
  });

  it("never gives the creator role, unknown roles, or changes the staff member's own account", async () => {
    await assert.rejects(staff.setMemberRoles(db, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "ff1", roleIds: ["creator"] })), /creator role/);
    await assert.rejects(staff.setMemberRoles(db, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "ff1", roleIds: ["nope"] })), /Unknown role/);
    await assert.rejects(staff.setMemberRoles(db, call("support1", { departmentId: "camden", ticketId: "t1", uid: "support1", roleIds: ["fireChief"] })), /your own/);
  });
});

describe("sign-in help", () => {
  it("emails a password reset", async () => {
    const sent = [];
    const result = await staff.sendPasswordReset(db, auth, call("support1", { departmentId: "camden", ticketId: "t1", uid: "ff1" }), {
      send: async (message) => {
        sent.push(message);
        return "sent";
      },
    });
    assert.equal(result.emailStatus, "sent");
    assert.deepEqual(sent[0].to, ["ff1@camden.example"]);
    assert.match(sent[0].text, /reset\?for=/);
    assert.match(notes("t1")[0].body, /password reset/);
  });

  it("resets two-step sign-in and signs the person out, but not for Forge staff", async () => {
    await staff.resetTwoFactor(db, auth, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "ff1" }));
    assert.deepEqual(auth.calls, [["updateUser", "ff1", { multiFactor: { enrolledFactors: null } }], ["revoke", "ff1"]]);
    await assert.rejects(staff.resetTwoFactor(db, auth, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "support1" })), /Forge staff accounts/);
    await assert.rejects(staff.sendPasswordReset(db, auth, call("owner1", { departmentId: "camden", ticketId: "t1", uid: "nobody" })), /isn't in this department/);
  });
});

describe("invites", () => {
  it("invites through the normal invite code and notes it on the request", async () => {
    const result = await staff.inviteMember(
      db,
      call("support1", { departmentId: "camden", ticketId: "t1", email: "New.Person@Camden.example", roleIds: ["firefighter"], sendEmail: false }),
      { checkAddress: async () => true }
    );
    assert.equal(result.emailStatus, "skipped");
    assert.ok(result.inviteUrl, "the link comes back when no email went out");
    const invite = [...db.docs.entries()].find(([path]) => path.startsWith("invites/"))[1];
    assert.equal(invite.email, "new.person@camden.example");
    assert.equal(invite.createdBy, "support1");
    assert.match(notes("t1")[0].body, /Invited new\.person@camden\.example/);
  });
});
