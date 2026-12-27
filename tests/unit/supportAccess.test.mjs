// Forge Support access callables (functions/lib/supportAccess.js) against a small
// in-memory Firestore stand-in, so they run without the emulator.
// The security rules are covered by tests/rules/supportAccess.rules.test.mjs.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const { Timestamp } = require("firebase-admin/firestore");
const support = require("./lib/supportAccess.js");

// ---- In-memory Firestore (just what supportAccess.js uses) ----
function createDb() {
  const docs = new Map();
  let nextId = 1;
  const parentCollection = (path) => path.split("/").slice(0, -1).join("/");
  const collectionName = (path) => path.split("/").slice(-2, -1)[0];

  function snapshot(path) {
    const data = docs.get(path);
    const ref = docRef(path);
    return { id: path.split("/").pop(), exists: data !== undefined, ref, data: () => (data === undefined ? undefined : { ...data }), get: (field) => data?.[field] };
  }
  function docRef(path) {
    return {
      id: path.split("/").pop(),
      path,
      collection: (name) => db.collection(`${path}/${name}`),
      get: async () => snapshot(path),
      set: async (data, options = {}) => { docs.set(path, options.merge ? { ...(docs.get(path) || {}), ...data } : { ...data }); },
      update: async (data) => {
        if (!docs.has(path)) throw new Error(`No document to update: ${path}`);
        docs.set(path, { ...docs.get(path), ...data });
      },
    };
  }
  function runQuery(match, filters, order, max) {
    let rows = [...docs.keys()].filter(match).filter((path) => filters.every(([field, , value]) => docs.get(path)[field] === value));
    if (order) {
      const [field, dir] = order;
      rows.sort((a, b) => String(docs.get(a)[field] ?? "").localeCompare(String(docs.get(b)[field] ?? "")) * (dir === "desc" ? -1 : 1));
    }
    if (max) rows = rows.slice(0, max);
    const snaps = rows.map(snapshot);
    return { docs: snaps, empty: !snaps.length, size: snaps.length };
  }
  function query(match, filters = [], order = null, max = 0) {
    return {
      where: (field, op, value) => {
        assert.equal(op, "==", "the stand-in only supports ==");
        return query(match, [...filters, [field, op, value]], order, max);
      },
      orderBy: (field, dir = "asc") => query(match, filters, [field, dir], max),
      limit: (count) => query(match, filters, order, count),
      get: async () => runQuery(match, filters, order, max),
    };
  }
  const db = {
    docs,
    doc: docRef,
    collection: (path) => ({
      ...query((docPath) => parentCollection(docPath) === path),
      doc: (id) => docRef(`${path}/${id || `auto-${nextId++}`}`),
      add: async (data) => {
        const ref = docRef(`${path}/auto-${nextId++}`);
        await ref.set(data);
        return ref;
      },
    }),
    collectionGroup: (name) => query((docPath) => collectionName(docPath) === name),
    batch: () => {
      const ops = [];
      return {
        set: (ref, data, options) => ops.push(() => ref.set(data, options)),
        update: (ref, data) => ops.push(() => ref.update(data)),
        commit: async () => { for (const op of ops) await op(); },
      };
    },
  };
  return db;
}

const req = (uid, data = {}, name = "") => ({ auth: { uid, token: { email: `${uid}@test`, name } }, data, rawRequest: { ip: "203.0.113.9", get: () => "test-agent" } });
const HOUR = 60 * 60 * 1000;
let db;

async function rejects(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    return true;
  });
}

beforeEach(async () => {
  db = createDb();
  await db.doc("platformCreators/creator-1").set({ status: "active" });
  await db.doc("platformSupportStaff/staff-1").set({ status: "active", displayName: "Pat Support" });
  await db.doc("platformSupportStaff/staff-gone").set({ status: "inactive" });
  await db.doc("platformDepartments/dept-a").set({ name: "Alpha Fire" });
  await db.doc("platformDepartments/dept-b").set({ name: "Bravo Fire" });
  await db.doc("departments/dept-a/users/admin-a").set({ uid: "admin-a", status: "active", role: "department_admin", roleIds: ["fireChief"], displayName: "Chief Alpha" });
  await db.doc("departments/dept-a/users/member-a").set({ uid: "member-a", status: "active", roleIds: ["firefighter"], displayName: "FF Able" });
  await db.doc("departments/dept-a/users/creator-1").set({ uid: "creator-1", status: "active", roleIds: ["creator"], isPlatformCreator: true });
  await db.doc("departments/dept-b/users/admin-b").set({ uid: "admin-b", status: "active", roleIds: ["itAdmin"] });
});

async function approvedGrant(hours = 24) {
  const { grantId } = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "HD-1042 time cards", hours }));
  const { grant } = await support.approveGrant(db, req("admin-a", { departmentId: "dept-a", grantId }));
  return grant;
}

const audit = (departmentId = "dept-a") => [...db.docs.entries()]
  .filter(([path]) => path.startsWith(`departments/${departmentId}/supportAudit/`))
  .map(([, data]) => data.action);

describe("requests and approval", () => {
  it("only active support staff can ask, and they must say why", async () => {
    await rejects(support.requestAccess(db, req("member-a", { departmentId: "dept-a", reason: "x" })), "permission-denied");
    await rejects(support.requestAccess(db, req("staff-gone", { departmentId: "dept-a", reason: "x" })), "permission-denied");
    await rejects(support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: " " })), "invalid-argument");
    await rejects(support.requestAccess(db, req("staff-1", { departmentId: "nope", reason: "x" })), "not-found");
  });

  it("a second request while one is pending returns the first", async () => {
    const first = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "x" }));
    const second = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "y" }));
    assert.equal(second.grantId, first.grantId);
    assert.equal(second.alreadyPending, true);
  });

  it("only that department's real admins approve: not members, other departments or creators", async () => {
    const { grantId } = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "x" }));
    await rejects(support.approveGrant(db, req("member-a", { departmentId: "dept-a", grantId })), "permission-denied");
    await rejects(support.approveGrant(db, req("admin-b", { departmentId: "dept-a", grantId })), "permission-denied");
    await rejects(support.approveGrant(db, req("creator-1", { departmentId: "dept-a", grantId })), "permission-denied");
    await rejects(support.approveGrant(db, req("staff-1", { departmentId: "dept-a", grantId })), "permission-denied");
    const { grant } = await support.approveGrant(db, req("admin-a", { departmentId: "dept-a", grantId, hours: 4 }));
    assert.equal(grant.status, "active");
    assert.equal(grant.scope, "read");
    assert.ok(Math.abs(grant.expiresAt - (Date.now() + 4 * HOUR)) < 5000);
    assert.deepEqual(audit(), ["support.requested", "support.granted"]);
  });

  it("windows are capped at 7 days", async () => {
    const { grant } = await support.grantAccess(db, req("admin-a", { departmentId: "dept-a", hours: 10000 }));
    assert.ok(grant.expiresAt - Date.now() <= 7 * 24 * HOUR + 5000);
  });

  it("a declined or approved request can't be approved again", async () => {
    const { grantId } = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "x" }));
    await support.declineGrant(db, req("admin-a", { departmentId: "dept-a", grantId }));
    await rejects(support.approveGrant(db, req("admin-a", { departmentId: "dept-a", grantId })), "failed-precondition");
  });
});

describe("sessions", () => {
  it("need an approved grant", async () => {
    await rejects(support.startSession(db, req("staff-1", { departmentId: "dept-a" })), "failed-precondition");
  });

  it("are read-only, at most 2 hours, and never longer than the grant", async () => {
    await approvedGrant(1);
    const { session } = await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));
    assert.equal(session.scope, "read");
    assert.ok(session.expiresAt <= Date.now() + HOUR + 1000);
    const stored = (await db.doc("departments/dept-a/supportSessions/staff-1").get()).data();
    assert.ok(stored.expiresAt instanceof Timestamp, "expiresAt must be a Timestamp for the rules");
    assert.equal(stored.endedAt, null);
    assert.equal(stored.ip, "203.0.113.9");

    await support.grantAccess(db, req("admin-a", { departmentId: "dept-a", hours: 72 }));
    const longer = await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));
    assert.ok(longer.session.expiresAt <= Date.now() + 2 * HOUR + 1000);
  });

  it("can view as an active member, never as a creator or a stranger", async () => {
    await approvedGrant();
    const { session } = await support.startSession(db, req("staff-1", { departmentId: "dept-a", viewAsUid: "member-a" }));
    assert.equal(session.viewAsName, "FF Able");
    await rejects(support.startSession(db, req("staff-1", { departmentId: "dept-a", viewAsUid: "creator-1" })), "invalid-argument");
    await rejects(support.startSession(db, req("staff-1", { departmentId: "dept-a", viewAsUid: "admin-b" })), "invalid-argument");
  });

  it("staff who aren't support staff can't open one, even with a grant", async () => {
    await approvedGrant();
    await rejects(support.startSession(db, req("member-a", { departmentId: "dept-a" })), "permission-denied");
    await rejects(support.startSession(db, req("staff-gone", { departmentId: "dept-a" })), "permission-denied");
  });

  it("a grant for one department opens nothing in another", async () => {
    await approvedGrant();
    await rejects(support.startSession(db, req("staff-1", { departmentId: "dept-b" })), "failed-precondition");
  });

  it("page views are logged only during a live session", async () => {
    await approvedGrant();
    await rejects(support.logView(db, req("staff-1", { departmentId: "dept-a", page: "Personnel" })), "failed-precondition");
    await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));
    await support.logView(db, req("staff-1", { departmentId: "dept-a", page: "Personnel" }));
    await support.endSession(db, req("staff-1", { departmentId: "dept-a" }));
    await rejects(support.logView(db, req("staff-1", { departmentId: "dept-a", page: "Personnel" })), "failed-precondition");
    assert.deepEqual(audit(), ["support.requested", "support.granted", "support.session.started", "support.view", "support.session.ended"]);
  });

  it("page views stay out of the department's Activity Log; everything else is copied there", async () => {
    await approvedGrant();
    await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));
    await support.logView(db, req("staff-1", { departmentId: "dept-a", page: "Personnel" }));
    const activity = [...db.docs.entries()]
      .filter(([path]) => path.startsWith("departments/dept-a/auditLogs/"))
      .map(([, data]) => data.action);
    assert.deepEqual(activity.sort(), ["support.granted", "support.requested", "support.session.started"]);
  });
});

describe("ending access", () => {
  it("revoking a grant ends its sessions; members can't revoke, creators can", async () => {
    const grant = await approvedGrant();
    await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));
    await rejects(support.revokeGrant(db, req("member-a", { departmentId: "dept-a", grantId: grant.id })), "permission-denied");
    await support.revokeGrant(db, req("creator-1", { departmentId: "dept-a", grantId: grant.id }));
    const session = (await db.doc("departments/dept-a/supportSessions/staff-1").get()).data();
    assert.ok(session.endedAt, "session ended");
    assert.equal(support.isSessionLive(session), false);
    await rejects(support.startSession(db, req("staff-1", { departmentId: "dept-a" })), "failed-precondition");
  });

  it("removing a staff member ends every session they have", async () => {
    await approvedGrant();
    await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));
    const authAdmin = { getUserByEmail: async () => ({ uid: "staff-1", displayName: "Pat Support" }) };
    await rejects(support.setStaff(db, authAdmin, req("admin-a", { email: "pat@forge.test", status: "inactive" })), "permission-denied");
    await support.setStaff(db, authAdmin, req("creator-1", { email: "pat@forge.test", status: "inactive" }));
    assert.ok((await db.doc("departments/dept-a/supportSessions/staff-1").get()).data().endedAt);
    await rejects(support.startSession(db, req("staff-1", { departmentId: "dept-a" })), "permission-denied");
  });

  it("the scheduled job marks only grants past their window expired", async () => {
    await approvedGrant();
    await db.doc("departments/dept-b/supportGrants/old").set({ status: "active", expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    const result = await support.expireGrants(db);
    assert.equal(result.expired, 1);
    assert.equal((await db.doc("departments/dept-b/supportGrants/old").get()).data().status, "expired");
  });
});

describe("overviews", () => {
  it("staff see open departments and their pending requests; admins see grants and live sessions", async () => {
    await approvedGrant();
    await support.requestAccess(db, req("staff-1", { departmentId: "dept-b", reason: "Bravo issue" }));
    await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));

    const mine = await support.staffOverview(db, req("staff-1"));
    assert.deepEqual(mine.open.map((grant) => grant.departmentName), ["Alpha Fire"]);
    assert.ok(mine.open[0].session, "shows the live session");
    assert.deepEqual(mine.pending.map((grant) => grant.departmentName), ["Bravo Fire"]);

    const theirs = await support.departmentOverview(db, req("admin-a", { departmentId: "dept-a" }));
    assert.equal(theirs.grants.length, 1);
    assert.equal(theirs.sessions.length, 1);
    await rejects(support.departmentOverview(db, req("member-a", { departmentId: "dept-a" })), "permission-denied");
    await rejects(support.departmentOverview(db, req("admin-b", { departmentId: "dept-a" })), "permission-denied");
  });

  it("the member list needs a live grant", async () => {
    await rejects(support.listMembers(db, req("staff-1", { departmentId: "dept-a" })), "failed-precondition");
    await approvedGrant();
    const { members } = await support.listMembers(db, req("staff-1", { departmentId: "dept-a" }));
    assert.deepEqual(members.map((member) => member.uid).sort(), ["admin-a", "member-a"]);
  });
});

describe("help request link", () => {
  const ticketMessages = () => [...db.docs.entries()]
    .filter(([path]) => path.startsWith("helpDeskTickets/t-1/messages/"))
    .map(([, data]) => data)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  beforeEach(async () => {
    await db.doc("helpDeskTickets/t-1").set({ departmentId: "dept-a", status: "in_progress", numberLabel: "HD-1042", requesterUid: "admin-a" });
    await db.doc("helpDeskTickets/t-other").set({ departmentId: "dept-b", status: "open", numberLabel: "HD-2000" });
    await db.doc("helpDeskTickets/t-closed").set({ departmentId: "dept-a", status: "closed", numberLabel: "HD-900" });
  });

  it("a request from a ticket links to it, posts into it and keeps its summary", async () => {
    const { grantId } = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "Time cards", hours: 4, ticketId: "t-1" }));
    let grant = (await db.doc(`departments/dept-a/supportGrants/${grantId}`).get()).data();
    assert.equal(grant.ticketId, "t-1");
    assert.equal(grant.ticketNumber, "HD-1042");
    let ticket = (await db.doc("helpDeskTickets/t-1").get()).data();
    assert.equal(ticket.supportAccess.status, "pending");
    assert.equal(ticket.supportAccess.grantId, grantId);

    await support.approveGrant(db, req("admin-a", { departmentId: "dept-a", grantId }));
    ticket = (await db.doc("helpDeskTickets/t-1").get()).data();
    assert.equal(ticket.supportAccess.status, "active");
    assert.ok(ticket.supportAccess.expiresAt);

    await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));
    assert.equal((await db.doc("helpDeskTickets/t-1").get()).data().supportAccess.sessionOpen, true);

    const events = ticketMessages().map((message) => [message.kind, message.visibility, message.access.event, message.authorRole]);
    assert.deepEqual(events, [
      ["access", "public", "requested", "staff"],
      ["access", "public", "approved", "requester"],
      ["access", "public", "session_started", "staff"],
    ]);
    grant = (await db.doc(`departments/dept-a/supportGrants/${grantId}`).get()).data();
    assert.equal(grant.status, "active");
  });

  it("a ticket from another department, or free text, is only a reference", async () => {
    const other = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "x", ticketId: "t-other" }));
    const grant = (await db.doc(`departments/dept-a/supportGrants/${other.grantId}`).get()).data();
    assert.equal(grant.ticketId, "");
    assert.equal(grant.ticketReference, "t-other");
    assert.equal((await db.doc("helpDeskTickets/t-other").get()).data().supportAccess, undefined, "nothing posted into another department's ticket");
  });

  it("a closed ticket can't be used to ask for access", async () => {
    await rejects(support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "x", ticketId: "t-closed" })), "failed-precondition");
  });

  it("closing the ticket ends its access and sessions; other grants stay", async () => {
    const { grantId } = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "x", ticketId: "t-1" }));
    await support.approveGrant(db, req("admin-a", { departmentId: "dept-a", grantId }));
    const unrelated = await support.grantAccess(db, req("admin-a", { departmentId: "dept-a", hours: 4 }));
    await support.startSession(db, req("staff-1", { departmentId: "dept-a" }));

    const result = await support.endTicketAccess(db, { id: "t-1", departmentId: "dept-a", numberLabel: "HD-1042" }, { uid: "admin-a", name: "Chief Alpha" });
    assert.equal(result.ended, 1);
    assert.equal((await db.doc(`departments/dept-a/supportGrants/${grantId}`).get()).data().status, "revoked");
    assert.equal((await db.doc(`departments/dept-a/supportGrants/${unrelated.grant.id}`).get()).data().status, "active");
    assert.ok((await db.doc("departments/dept-a/supportSessions/staff-1").get()).data().endedAt);
    const ticket = (await db.doc("helpDeskTickets/t-1").get()).data();
    assert.equal(ticket.supportAccess.status, "revoked");
    assert.equal(ticket.supportAccess.sessionOpen, false);
    assert.equal(ticketMessages().at(-1).access.event, "ended");
  });

  it("a declined request shows on the ticket", async () => {
    const { grantId } = await support.requestAccess(db, req("staff-1", { departmentId: "dept-a", reason: "x", ticketId: "t-1" }));
    await support.declineGrant(db, req("admin-a", { departmentId: "dept-a", grantId }));
    assert.equal((await db.doc("helpDeskTickets/t-1").get()).data().supportAccess.status, "declined");
  });
});
