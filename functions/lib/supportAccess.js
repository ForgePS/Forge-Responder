/**
 * Forge Support access: FORGE support staff may look inside a department only
 * while that department's admin has approved a time-limited grant, and only
 * during a short session they open under that grant. Every step is logged.
 *
 *   platformSupportStaff/{uid}                     who is support staff (creators manage it)
 *   departments/{d}/supportGrants/{grantId}        a request or an approved access window
 *   departments/{d}/supportSessions/{staffUid}     the staff member's live session (one per department)
 *   departments/{d}/supportAudit/{eventId}         append-only log the department's admins can read
 *
 * firestore.rules lets a staff member read department data while their session
 * document is open (endedAt null, expiresAt in the future). Sessions are
 * read-only: the rules give support staff no create, update or delete, and the
 * department's Cloud Functions still require membership, so signing, submitting
 * and posting stay the department's own acts.
 *
 * Every write here is server-side; the rules refuse client writes to all of
 * these collections.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldValue, Timestamp } = require("firebase-admin/firestore");
const { isPlatformCreator } = require("./access");
const { isAdminMembership } = require("./invites");

const HOUR_MS = 60 * 60 * 1000;
const LIMITS = {
  defaultGrantHours: 24,
  maxGrantHours: 7 * 24,
  sessionHours: 2,
  reason: 500,
  page: 200,
};
const SCOPES = ["read"];

const nowIso = () => new Date().toISOString();
const clean = (value, max = 200) => String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
const cleanId = (value) => clean(value, 128).replace(/[^A-Za-z0-9_-]/g, "");

function requireAuth(request) {
  if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in first.");
  return request.auth;
}

function requireDepartmentId(data = {}) {
  const departmentId = cleanId(data.departmentId);
  if (!departmentId) throw new HttpsError("invalid-argument", "departmentId is required.");
  return departmentId;
}

function grantHours(value, fallback = LIMITS.defaultGrantHours) {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours <= 0) return fallback;
  return Math.min(Math.max(Math.round(hours), 1), LIMITS.maxGrantHours);
}

function toMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function isGrantLive(grant = {}, now = Date.now()) {
  return grant.status === "active" && toMillis(grant.expiresAt) > now;
}

function isSessionLive(session = {}, now = Date.now()) {
  return !session.endedAt && toMillis(session.expiresAt) > now;
}

async function loadSupportStaff(db, uid) {
  if (!uid) return null;
  const snap = await db.doc(`platformSupportStaff/${uid}`).get();
  return snap.exists ? { uid, ...snap.data() } : null;
}

async function isSupportStaff(db, auth) {
  const staff = await loadSupportStaff(db, auth?.uid);
  return staff?.status === "active";
}

async function assertSupportStaff(db, auth) {
  const staff = await loadSupportStaff(db, auth?.uid);
  if (staff?.status !== "active") {
    throw new HttpsError("permission-denied", "Only FORGE support staff can do that.");
  }
  return staff;
}

async function assertCreator(db, auth) {
  if (!(await isPlatformCreator(db, auth))) {
    throw new HttpsError("permission-denied", "Only FORGE platform creators can do that.");
  }
}

async function loadMembership(db, departmentId, uid) {
  const snap = await db.doc(`departments/${departmentId}/users/${uid}`).get();
  return snap.exists ? snap.data() : null;
}

/**
 * A real admin of this department. Platform creators deliberately don't count:
 * the point of a grant is that the department itself said yes.
 */
async function assertTenantAdmin(db, departmentId, auth) {
  const membership = await loadMembership(db, departmentId, auth.uid);
  if (!membership || !isAdminMembership(membership)) {
    throw new HttpsError("permission-denied", "Only this department's administrators can approve support access.");
  }
  return membership;
}

async function departmentName(db, departmentId) {
  const [registry, profile] = await Promise.all([
    db.doc(`platformDepartments/${departmentId}`).get(),
    db.doc(`departments/${departmentId}/profile/main`).get(),
  ]);
  const data = { ...(registry.data() || {}), ...(profile.data() || {}) };
  return clean(data.name || data.shortName || departmentId, 160);
}

function actorName(auth, record = {}) {
  return clean(record.displayName || auth?.token?.name || auth?.token?.email || "User", 120);
}

const AUDIT_SUMMARIES = {
  "support.requested": "Forge Support asked for access",
  "support.granted": "Forge Support access approved",
  "support.declined": "Forge Support request declined",
  "support.revoked": "Forge Support access revoked",
  "support.session.started": "Forge Support session started",
  "support.session.ended": "Forge Support session ended",
  "support.view": "Forge Support viewed a page",
};

/**
 * Writes the authoritative entry (supportAudit, server-only) and, except for
 * page views, a copy in the department's Activity Log (auditLogs).
 */
async function writeAudit(db, departmentId, entry) {
  const stamp = nowIso();
  const id = `SUP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const record = {
    id,
    departmentId,
    action: entry.action,
    summary: entry.summary || AUDIT_SUMMARIES[entry.action] || entry.action,
    actorUid: entry.actorUid || "",
    actorName: entry.actorName || "",
    actorKind: entry.actorKind || "",
    grantId: entry.grantId || "",
    sessionId: entry.sessionId || "",
    viewAsUid: entry.viewAsUid || "",
    target: entry.target || "",
    detail: entry.detail || null,
    createdAt: stamp,
  };
  const writes = [db.doc(`departments/${departmentId}/supportAudit/${id}`).set(record)];
  if (entry.action !== "support.view") {
    writes.push(db.doc(`departments/${departmentId}/auditLogs/${id}`).set({
      id,
      module: "Forge Support",
      action: entry.action,
      recordId: entry.grantId || entry.sessionId || "",
      summary: record.summary,
      actorUid: record.actorUid,
      actorName: record.actorName,
      before: null,
      after: null,
      created_at: stamp,
      createdAt: stamp,
    }));
  }
  await Promise.all(writes);
  return record;
}

function grantView(id, data = {}) {
  return {
    id,
    departmentId: data.departmentId || "",
    status: isGrantLive(data) ? "active" : (data.status === "active" ? "expired" : data.status || ""),
    scope: data.scope || "read",
    reason: data.reason || "",
    ticketId: data.ticketId || "",
    ticketNumber: data.ticketNumber || "",
    ticketReference: data.ticketReference || "",
    requestedBy: data.requestedBy || "",
    requestedByName: data.requestedByName || "",
    requestedHours: data.requestedHours || null,
    approvedBy: data.approvedBy || "",
    approvedByName: data.approvedByName || "",
    createdAt: data.createdAt || "",
    startsAt: toMillis(data.startsAt) || null,
    expiresAt: toMillis(data.expiresAt) || null,
    endedAt: data.revokedAt || data.declinedAt || "",
  };
}

async function liveGrant(db, departmentId, now = Date.now()) {
  const snap = await db.collection(`departments/${departmentId}/supportGrants`)
    .where("status", "==", "active")
    .get();
  const live = snap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((grant) => isGrantLive(grant, now))
    .sort((a, b) => toMillis(b.expiresAt) - toMillis(a.expiresAt));
  return live[0] || null;
}

async function endSessions(db, sessionDocs, reason) {
  const stamp = Timestamp.now();
  await Promise.all(sessionDocs
    .filter((doc) => !doc.data()?.endedAt)
    .map(async (doc) => {
      const session = doc.data() || {};
      await doc.ref.update({ endedAt: stamp, endReason: reason });
      await writeAudit(db, session.departmentId, {
        action: "support.session.ended",
        summary: `Forge Support session ended (${reason})`,
        actorUid: session.staffUid,
        actorName: session.staffName,
        actorKind: "support",
        grantId: session.grantId,
        sessionId: session.sessionId,
      });
    }));
}

// ---------------------------------------------------------------------------
// Help desk link: a grant asked for from a help request lives on that request
// ---------------------------------------------------------------------------

const CLOSED_TICKET_STATUSES = ["resolved", "closed"];

/**
 * A real, open help request in this department, or a free-text reference (an older
 * "HD-1042" typed by hand). Only a real request gets the ticket link.
 */
async function resolveTicket(db, departmentId, raw) {
  const id = cleanId(raw);
  if (!id) return {};
  const snap = await db.doc(`helpDeskTickets/${id}`).get();
  const ticket = snap.exists ? snap.data() || {} : null;
  if (!ticket || ticket.departmentId !== departmentId) return { ticketReference: id };
  if (CLOSED_TICKET_STATUSES.includes(ticket.status)) {
    throw new HttpsError("failed-precondition", "That help request is closed. Reopen it before asking for access.");
  }
  return { ticketId: id, ticketNumber: clean(ticket.numberLabel, 40) };
}

const TICKET_ACCESS_STATUS = {
  requested: "pending",
  approved: "active",
  declined: "declined",
  revoked: "revoked",
  ended: "revoked",
  expired: "expired",
};

/**
 * Posts an access event into the grant's help request (both sides see it) and keeps
 * the request's supportAccess summary current, so the requester can act on it
 * without reading the grants collection. No-op for grants without a request.
 * actor.role: "staff" (FORGE), "admin" (the department), "system".
 */
async function ticketEvent(db, grant, event, actor = {}, extra = {}) {
  if (!grant?.ticketId) return;
  const ref = db.doc(`helpDeskTickets/${grant.ticketId}`);
  const snap = await ref.get();
  if (!snap.exists) return;
  const stamp = nowIso();
  const messageRef = ref.collection("messages").doc();
  const expiresAt = toMillis(grant.expiresAt) ? new Date(toMillis(grant.expiresAt)).toISOString() : "";
  const previous = snap.data()?.supportAccess || {};
  const status = TICKET_ACCESS_STATUS[event] || previous.status || "";
  const summary = {
    grantId: grant.id || previous.grantId || "",
    status,
    requestedHours: grant.requestedHours || previous.requestedHours || null,
    requestedByName: grant.requestedByName || previous.requestedByName || "",
    expiresAt: status === "active" ? expiresAt : "",
    sessionOpen: event === "session_started" ? true : event === "session_ended" || status !== "active" ? false : Boolean(previous.sessionOpen),
    updatedAt: stamp,
  };
  const batch = db.batch();
  batch.set(messageRef, {
    id: messageRef.id,
    kind: "access",
    visibility: "public",
    body: "",
    attachments: [],
    authorUid: actor.uid || "",
    authorName: clean(actor.name || (actor.role === "system" ? "FORGE" : "User"), 120),
    authorRole: actor.role === "staff" || actor.role === "system" ? "staff" : "requester",
    staffScope: actor.role === "staff" ? "platform" : "",
    createdAt: stamp,
    access: { event, grantId: summary.grantId, hours: extra.hours || grant.requestedHours || null, expiresAt, reason: clean(extra.reason, 200) },
  });
  batch.update(ref, { supportAccess: summary, updatedAt: stamp, messageCount: FieldValue.increment(1) });
  await batch.commit();
}

/**
 * The help request was resolved or closed: its pending or open access ends now, with
 * its sessions. Called by functions/lib/helpDesk.js.
 */
async function endTicketAccess(db, ticket, actor = {}) {
  if (!ticket?.id || !ticket.departmentId) return { ended: 0 };
  const snap = await db.collection(`departments/${ticket.departmentId}/supportGrants`)
    .where("ticketId", "==", ticket.id).get();
  const live = snap.docs.filter((doc) => ["active", "pending"].includes(doc.data()?.status));
  const stamp = nowIso();
  for (const doc of live) {
    const grant = { id: doc.id, ...doc.data() };
    await doc.ref.update({ status: "revoked", revokedBy: actor.uid || "", revokedAt: stamp, endReason: "help request closed", updatedAt: stamp });
    await writeAudit(db, ticket.departmentId, {
      action: "support.revoked",
      summary: `Forge Support access ended because ${clean(ticket.numberLabel, 40) || "the help request"} was closed`,
      actorUid: actor.uid || "",
      actorName: clean(actor.name, 120),
      actorKind: "system",
      grantId: doc.id,
    });
    const sessions = await db.collection(`departments/${ticket.departmentId}/supportSessions`).where("grantId", "==", doc.id).get();
    await endSessions(db, sessions.docs, "help request closed");
    await ticketEvent(db, grant, "ended", { role: "system", name: "FORGE" }, { reason: "The request was closed." });
  }
  return { ended: live.length };
}

// ---------------------------------------------------------------------------
// Support staff roster (platform creators)
// ---------------------------------------------------------------------------

async function listStaff(db, request) {
  requireAuth(request);
  await assertCreator(db, request.auth);
  const snap = await db.collection("platformSupportStaff").get();
  return {
    staff: snap.docs
      .map((doc) => ({ uid: doc.id, ...doc.data() }))
      .sort((a, b) => String(a.email || "").localeCompare(String(b.email || ""))),
  };
}

/** { email, status: "active" | "inactive" } — adds, reactivates or removes a staff member. */
async function setStaff(db, authAdmin, request) {
  const auth = requireAuth(request);
  await assertCreator(db, auth);
  const email = clean(request.data?.email, 254).toLowerCase();
  const status = request.data?.status === "inactive" ? "inactive" : "active";
  if (!email) throw new HttpsError("invalid-argument", "Enter the staff member's email address.");

  let userRecord;
  try {
    userRecord = await authAdmin.getUserByEmail(email);
  } catch (error) {
    if (error?.code === "auth/user-not-found") {
      throw new HttpsError("not-found", "No FORGE account uses that email yet. Have them sign up first.");
    }
    throw error;
  }

  const ref = db.doc(`platformSupportStaff/${userRecord.uid}`);
  const existing = await ref.get();
  const stamp = nowIso();
  await ref.set({
    uid: userRecord.uid,
    email,
    displayName: clean(userRecord.displayName || email, 120),
    status,
    updatedAt: stamp,
    updatedBy: auth.uid,
    ...(existing.exists ? {} : { createdAt: stamp, createdBy: auth.uid }),
  }, { merge: true });

  if (status === "inactive") {
    const sessions = await db.collectionGroup("supportSessions").where("staffUid", "==", userRecord.uid).get();
    await endSessions(db, sessions.docs, "staff access removed");
  }

  await db.collection("platformAuditLogs").add({
    module: "Forge Support",
    action: status === "active" ? "support.staff.added" : "support.staff.removed",
    summary: `${status === "active" ? "Added" : "Removed"} support staff ${email}`,
    actorUid: auth.uid,
    actorName: actorName(auth),
    createdAt: stamp,
    created_at: stamp,
  });
  return { uid: userRecord.uid, email, status };
}

// ---------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------

/** Staff ask a department for access: { departmentId, reason, hours?, ticketId? }. */
async function requestAccess(db, request) {
  const auth = requireAuth(request);
  const staff = await assertSupportStaff(db, auth);
  const departmentId = requireDepartmentId(request.data);
  const reason = clean(request.data?.reason, LIMITS.reason);
  if (!reason) throw new HttpsError("invalid-argument", "Say why you need access (a help request number is fine).");
  const registry = await db.doc(`platformDepartments/${departmentId}`).get();
  if (!registry.exists) throw new HttpsError("not-found", "That department doesn't exist.");

  const link = await resolveTicket(db, departmentId, request.data?.ticketId);
  const pending = await db.collection(`departments/${departmentId}/supportGrants`)
    .where("status", "==", "pending").get();
  const mine = pending.docs.find((doc) => doc.data()?.requestedBy === auth.uid);
  if (mine) return { grantId: mine.id, alreadyPending: true };

  const stamp = nowIso();
  const ref = db.collection(`departments/${departmentId}/supportGrants`).doc();
  const grant = {
    id: ref.id,
    departmentId,
    status: "pending",
    scope: "read",
    reason,
    ticketId: link.ticketId || "",
    ticketNumber: link.ticketNumber || "",
    ticketReference: link.ticketReference || "",
    requestedBy: auth.uid,
    requestedByName: actorName(auth, staff),
    requestedHours: grantHours(request.data?.hours),
    createdAt: stamp,
    updatedAt: stamp,
  };
  await ref.set(grant);
  await writeAudit(db, departmentId, {
    action: "support.requested",
    summary: `${grant.requestedByName} (Forge Support) asked for ${grant.requestedHours} hours of read-only access: ${reason}`,
    actorUid: auth.uid,
    actorName: grant.requestedByName,
    actorKind: "support",
    grantId: ref.id,
  });
  await ticketEvent(db, grant, "requested", { uid: auth.uid, name: grant.requestedByName, role: "staff" }, { hours: grant.requestedHours, reason });
  return { grantId: ref.id, alreadyPending: false };
}

async function activate(db, auth, admin, departmentId, ref, base, hours, existing = {}) {
  const now = Date.now();
  const stamp = nowIso();
  const update = {
    ...base,
    status: "active",
    scope: "read",
    approvedBy: auth.uid,
    approvedByName: actorName(auth, admin),
    startsAt: Timestamp.fromMillis(now),
    expiresAt: Timestamp.fromMillis(now + hours * HOUR_MS),
    updatedAt: stamp,
  };
  await ref.set(update, { merge: true });
  await writeAudit(db, departmentId, {
    action: "support.granted",
    summary: `${update.approvedByName} approved read-only Forge Support access for ${hours} hours`,
    actorUid: auth.uid,
    actorName: update.approvedByName,
    actorKind: "admin",
    grantId: ref.id,
  });
  await ticketEvent(db, { ...existing, ...update, id: ref.id }, "approved", { uid: auth.uid, name: update.approvedByName, role: "admin" }, { hours });
  return grantView(ref.id, { ...existing, ...update });
}

/** A department admin approves a pending request: { departmentId, grantId, hours? }. */
async function approveGrant(db, request) {
  const auth = requireAuth(request);
  const departmentId = requireDepartmentId(request.data);
  const admin = await assertTenantAdmin(db, departmentId, auth);
  const ref = db.doc(`departments/${departmentId}/supportGrants/${cleanId(request.data?.grantId)}`);
  const snap = await ref.get();
  if (!snap.exists || snap.data()?.status !== "pending") {
    throw new HttpsError("failed-precondition", "That request is no longer waiting for approval.");
  }
  const hours = grantHours(request.data?.hours, grantHours(snap.data()?.requestedHours));
  return { grant: await activate(db, auth, admin, departmentId, ref, {}, hours, snap.data()) };
}

/** A department admin opens access without a request: { departmentId, hours?, reason? }. */
async function grantAccess(db, request) {
  const auth = requireAuth(request);
  const departmentId = requireDepartmentId(request.data);
  const admin = await assertTenantAdmin(db, departmentId, auth);
  const ref = db.collection(`departments/${departmentId}/supportGrants`).doc();
  const base = {
    id: ref.id,
    departmentId,
    reason: clean(request.data?.reason, LIMITS.reason) || "Opened by the department",
    ...(await resolveTicket(db, departmentId, request.data?.ticketId)),
    requestedBy: auth.uid,
    requestedByName: actorName(auth, admin),
    createdAt: nowIso(),
  };
  return { grant: await activate(db, auth, admin, departmentId, ref, base, grantHours(request.data?.hours)) };
}

async function declineGrant(db, request) {
  const auth = requireAuth(request);
  const departmentId = requireDepartmentId(request.data);
  const admin = await assertTenantAdmin(db, departmentId, auth);
  const ref = db.doc(`departments/${departmentId}/supportGrants/${cleanId(request.data?.grantId)}`);
  const snap = await ref.get();
  if (!snap.exists || snap.data()?.status !== "pending") {
    throw new HttpsError("failed-precondition", "That request is no longer waiting for approval.");
  }
  const stamp = nowIso();
  await ref.update({ status: "declined", declinedBy: auth.uid, declinedAt: stamp, updatedAt: stamp });
  await writeAudit(db, departmentId, {
    action: "support.declined",
    actorUid: auth.uid,
    actorName: actorName(auth, admin),
    actorKind: "admin",
    grantId: ref.id,
  });
  await ticketEvent(db, { id: ref.id, ...snap.data() }, "declined", { uid: auth.uid, name: actorName(auth, admin), role: "admin" });
  return { ok: true };
}

/** A department admin or a platform creator ends a grant now; its sessions end with it. */
async function revokeGrant(db, request) {
  const auth = requireAuth(request);
  const departmentId = requireDepartmentId(request.data);
  let actor = null;
  if (await isPlatformCreator(db, auth)) {
    actor = { displayName: actorName(auth), kind: "creator" };
  } else {
    actor = { ...(await assertTenantAdmin(db, departmentId, auth)), kind: "admin" };
  }
  const ref = db.doc(`departments/${departmentId}/supportGrants/${cleanId(request.data?.grantId)}`);
  const snap = await ref.get();
  if (!snap.exists || !["active", "pending"].includes(snap.data()?.status)) {
    throw new HttpsError("failed-precondition", "That access has already ended.");
  }
  const stamp = nowIso();
  await ref.update({ status: "revoked", revokedBy: auth.uid, revokedAt: stamp, updatedAt: stamp });
  await writeAudit(db, departmentId, {
    action: "support.revoked",
    actorUid: auth.uid,
    actorName: actorName(auth, actor),
    actorKind: actor.kind,
    grantId: ref.id,
  });
  const sessions = await db.collection(`departments/${departmentId}/supportSessions`)
    .where("grantId", "==", ref.id).get();
  await endSessions(db, sessions.docs, "access revoked");
  await ticketEvent(db, { id: ref.id, ...snap.data() }, "revoked", {
    uid: auth.uid,
    name: actorName(auth, actor),
    role: actor.kind === "creator" ? "staff" : "admin",
  });
  return { ok: true };
}

/** The department admin's view: every grant (newest first) plus the live sessions. */
async function departmentOverview(db, request) {
  const auth = requireAuth(request);
  const departmentId = requireDepartmentId(request.data);
  if (!(await isPlatformCreator(db, auth))) await assertTenantAdmin(db, departmentId, auth);
  const [grants, sessions] = await Promise.all([
    db.collection(`departments/${departmentId}/supportGrants`).orderBy("createdAt", "desc").limit(50).get(),
    db.collection(`departments/${departmentId}/supportSessions`).get(),
  ]);
  const now = Date.now();
  return {
    grants: grants.docs.map((doc) => grantView(doc.id, doc.data())),
    sessions: sessions.docs
      .map((doc) => doc.data() || {})
      .filter((session) => isSessionLive(session, now))
      .map((session) => ({
        sessionId: session.sessionId,
        staffName: session.staffName || "",
        viewAsName: session.viewAsName || "",
        startedAt: toMillis(session.startedAt),
        expiresAt: toMillis(session.expiresAt),
      })),
  };
}

// ---------------------------------------------------------------------------
// Sessions (support staff)
// ---------------------------------------------------------------------------

/** Departments this staff member can open now, plus their own pending requests. */
async function staffOverview(db, request) {
  const auth = requireAuth(request);
  await assertSupportStaff(db, auth);
  const now = Date.now();
  const [active, pending, sessions] = await Promise.all([
    db.collectionGroup("supportGrants").where("status", "==", "active").get(),
    db.collectionGroup("supportGrants").where("requestedBy", "==", auth.uid).get(),
    db.collectionGroup("supportSessions").where("staffUid", "==", auth.uid).get(),
  ]);
  const liveSessions = Object.fromEntries(sessions.docs
    .map((doc) => doc.data() || {})
    .filter((session) => isSessionLive(session, now))
    .map((session) => [session.departmentId, session]));
  const grants = active.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((grant) => isGrantLive(grant, now));
  const requests = pending.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((grant) => grant.status === "pending");
  const ids = Array.from(new Set([...grants, ...requests].map((grant) => grant.departmentId)));
  const names = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await departmentName(db, id)])));
  return {
    open: grants.map((grant) => ({
      ...grantView(grant.id, grant),
      departmentName: names[grant.departmentId] || grant.departmentId,
      session: liveSessions[grant.departmentId]
        ? {
          sessionId: liveSessions[grant.departmentId].sessionId,
          viewAsUid: liveSessions[grant.departmentId].viewAsUid || "",
          expiresAt: toMillis(liveSessions[grant.departmentId].expiresAt),
        }
        : null,
    })),
    pending: requests.map((grant) => ({
      ...grantView(grant.id, grant),
      departmentName: names[grant.departmentId] || grant.departmentId,
    })),
  };
}

/** Members a staff member may view the app as (active ones only). */
async function listMembers(db, request) {
  const auth = requireAuth(request);
  await assertSupportStaff(db, auth);
  const departmentId = requireDepartmentId(request.data);
  if (!(await liveGrant(db, departmentId))) {
    throw new HttpsError("failed-precondition", "This department hasn't approved support access.");
  }
  const snap = await db.collection(`departments/${departmentId}/users`).where("status", "==", "active").get();
  return {
    members: snap.docs
      .map((doc) => doc.data() || {})
      .filter((member) => !member.isPlatformCreator)
      .map((member) => ({
        uid: member.uid,
        displayName: clean(member.displayName || member.email || member.uid, 120),
        roleIds: Array.isArray(member.roleIds) ? member.roleIds : [],
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName)),
  };
}

/** { departmentId, viewAsUid? } — opens (or replaces) this staff member's session. */
async function startSession(db, request) {
  const auth = requireAuth(request);
  const staff = await assertSupportStaff(db, auth);
  const departmentId = requireDepartmentId(request.data);
  const grant = await liveGrant(db, departmentId);
  if (!grant) throw new HttpsError("failed-precondition", "This department hasn't approved support access, or it has ended.");

  const viewAsUid = cleanId(request.data?.viewAsUid);
  let viewAsName = "";
  if (viewAsUid) {
    const member = await loadMembership(db, departmentId, viewAsUid);
    if (member?.status !== "active" || member.isPlatformCreator) {
      throw new HttpsError("invalid-argument", "That person isn't an active member of this department.");
    }
    viewAsName = clean(member.displayName || member.email || viewAsUid, 120);
  }

  const ref = db.doc(`departments/${departmentId}/supportSessions/${auth.uid}`);
  const previous = await ref.get();
  if (previous.exists && isSessionLive(previous.data())) {
    await endSessions(db, [previous], "replaced by a new session");
  }

  const now = Date.now();
  const expiresAt = Math.min(toMillis(grant.expiresAt), now + LIMITS.sessionHours * HOUR_MS);
  const sessionId = `SES-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const staffName = actorName(auth, staff);
  const session = {
    sessionId,
    departmentId,
    grantId: grant.id,
    scope: "read",
    staffUid: auth.uid,
    staffName,
    viewAsUid: viewAsUid || null,
    viewAsName,
    startedAt: Timestamp.fromMillis(now),
    expiresAt: Timestamp.fromMillis(expiresAt),
    endedAt: null,
    ip: clean(request.rawRequest?.ip, 64),
    userAgent: clean(request.rawRequest?.get?.("user-agent"), 300),
  };
  await ref.set(session);
  await writeAudit(db, departmentId, {
    action: "support.session.started",
    summary: viewAsName
      ? `${staffName} (Forge Support) started a read-only session viewing as ${viewAsName}`
      : `${staffName} (Forge Support) started a read-only session`,
    actorUid: auth.uid,
    actorName: staffName,
    actorKind: "support",
    grantId: grant.id,
    sessionId,
    viewAsUid: viewAsUid || "",
  });
  await ticketEvent(db, grant, "session_started", { uid: auth.uid, name: staffName, role: "staff" });
  return {
    session: {
      sessionId,
      departmentId,
      departmentName: await departmentName(db, departmentId),
      scope: "read",
      viewAsUid: viewAsUid || "",
      viewAsName,
      expiresAt,
    },
  };
}

async function endSession(db, request) {
  const auth = requireAuth(request);
  const departmentId = requireDepartmentId(request.data);
  const snap = await db.doc(`departments/${departmentId}/supportSessions/${auth.uid}`).get();
  if (snap.exists && !snap.data()?.endedAt) {
    await endSessions(db, [snap], "ended by staff");
    const grantSnap = await db.doc(`departments/${departmentId}/supportGrants/${snap.data().grantId}`).get();
    if (grantSnap.exists) {
      await ticketEvent(db, { id: grantSnap.id, ...grantSnap.data() }, "session_ended", { uid: auth.uid, name: snap.data().staffName, role: "staff" });
    }
  }
  return { ok: true };
}

/** The app reports each page a support session opens: { departmentId, page }. */
async function logView(db, request) {
  const auth = requireAuth(request);
  const departmentId = requireDepartmentId(request.data);
  const snap = await db.doc(`departments/${departmentId}/supportSessions/${auth.uid}`).get();
  const session = snap.data();
  if (!snap.exists || !isSessionLive(session)) {
    throw new HttpsError("failed-precondition", "Your support session has ended.");
  }
  await writeAudit(db, departmentId, {
    action: "support.view",
    summary: `Viewed ${clean(request.data?.page, LIMITS.page) || "a page"}`,
    actorUid: auth.uid,
    actorName: session.staffName,
    actorKind: "support",
    grantId: session.grantId,
    sessionId: session.sessionId,
    viewAsUid: session.viewAsUid || "",
    target: clean(request.data?.page, LIMITS.page),
  });
  return { ok: true };
}

/** Scheduled: mark grants past their window "expired" (the rules already refuse them). */
async function expireGrants(db, now = Date.now()) {
  const snap = await db.collectionGroup("supportGrants").where("status", "==", "active").get();
  const stale = snap.docs.filter((doc) => toMillis(doc.data()?.expiresAt) <= now);
  await Promise.all(stale.map(async (doc) => {
    await doc.ref.update({ status: "expired", updatedAt: nowIso() });
    await ticketEvent(db, { id: doc.id, ...doc.data() }, "expired", { role: "system", name: "FORGE" });
  }));
  return { expired: stale.length };
}

module.exports = {
  LIMITS,
  SCOPES,
  approveGrant,
  declineGrant,
  departmentOverview,
  endTicketAccess,
  endSession,
  expireGrants,
  grantAccess,
  isGrantLive,
  isSessionLive,
  isSupportStaff,
  listMembers,
  listStaff,
  logView,
  requestAccess,
  revokeGrant,
  setStaff,
  staffOverview,
  startSession,
};
