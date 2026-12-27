/**
 * Department lifecycle for Forge Admin: create, suspend, reactivate, archive, restore, and the
 * delete safeguard. Platform staff only; every change needs a reason and is written to the
 * platform audit log (platformAuditLogs) and to the department's own activity log
 * (departments/{id}/auditLogs, which shows only what happened, by whom, and when).
 *
 * Status lives on the public registry (platformDepartments/{id}.status). The rules
 * (isDepartmentActive) refuse members of a "suspended", "archived" or "disabled" department;
 * nothing is deleted by suspending or archiving.
 *
 * Deleting is the only step that removes data, so it is guarded:
 *   1. the department must be archived;
 *   2. an export (exportDepartmentData) must have been made in the last 30 days;
 *   3. an owner asks (platformDeletionRequests/{departmentId}); a 30-day cooling-off starts;
 *   4. a different owner approves;
 *   5. after the cooling-off, an owner runs the deletion.
 * Restoring the department, or cancelling, stops it at any point before step 5.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { departmentFilePrefixes } = require("./departmentFiles");
const { buildDepartmentShell, buildInitialSubscription, slugifyDepartmentId } = require("./generated/departmentShell.cjs");

const DAY_MS = 24 * 60 * 60 * 1000;
const COOLING_OFF_DAYS = 30;
const EXPORT_MAX_AGE_DAYS = 30;
const MIN_REASON = 8;
const PROTECTED_IDS = new Set(["forge-demo", "__forge-platform__", "platform"]);
const BLOCKED_STATUSES = ["suspended", "archived", "disabled"];

const nowIso = () => new Date().toISOString();
const clean = (value, max = 200) => String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);

const departmentIdFrom = (value) => {
  const id = clean(value, 128);
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new HttpsError("invalid-argument", "That department ID is not valid.");
  if (PROTECTED_IDS.has(id)) throw new HttpsError("failed-precondition", "That department can't be changed here.");
  return id;
};

const reasonFrom = (value) => {
  const reason = clean(value, 500);
  if (reason.length < MIN_REASON) throw new HttpsError("invalid-argument", `Give a reason (at least ${MIN_REASON} characters).`);
  return reason;
};

/** "owner" | "creator" | null, from platformCreators (the same records Forge Admin reads). */
async function staffRole(db, auth) {
  if (!auth?.uid) return null;
  const snap = await db.doc(`platformCreators/${auth.uid}`).get();
  const data = snap.data() || {};
  if (!snap.exists || data.status !== "active") return null;
  return data.adminRole === "owner" ? "owner" : "creator";
}

async function requireStaff(db, request, roles) {
  if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in first.");
  const role = await staffRole(db, request.auth);
  if (!role || !roles.includes(role)) {
    throw new HttpsError("permission-denied", roles.length === 1 ? "Only a Forge owner can do that." : "Forge owner or creator access is required.");
  }
  const snap = await db.doc(`platformCreators/${request.auth.uid}`).get();
  const data = snap.data() || {};
  return { uid: request.auth.uid, role, name: clean(data.displayName || data.name || request.auth.token?.name || request.auth.token?.email || "Forge staff", 120) };
}

/** Both logs in one batch, so a change and its record are written together. */
function addLogs(batch, db, departmentId, actor, { action, summary, reason, tenantSummary }) {
  const at = nowIso();
  batch.set(db.collection("platformAuditLogs").doc(), {
    action,
    module: "Forge Admin",
    recordId: departmentId,
    summary,
    reason,
    actorUid: actor.uid,
    actorName: actor.name,
    created_at: at,
  });
  const id = `AUD-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  batch.set(db.doc(`departments/${departmentId}/auditLogs/${id}`), {
    id,
    action,
    module: "Forge Support",
    recordId: departmentId,
    summary: tenantSummary || summary,
    actorUid: actor.uid,
    actorName: `${actor.name} (Forge)`,
    before: null,
    after: null,
    created_at: at,
  });
}

const STATUS_CHANGES = {
  suspend: {
    from: (status) => !BLOCKED_STATUSES.includes(status),
    to: () => "suspended",
    verb: "Suspended",
    tenant: "Forge suspended this department. Members can't sign in until it is reactivated.",
  },
  reactivate: { from: (status) => status === "suspended", to: () => "active", verb: "Reactivated", tenant: "Forge reactivated this department." },
  archive: {
    from: (status) => status !== "archived" && status !== "disabled",
    to: () => "archived",
    verb: "Archived",
    tenant: "Forge archived this department. Its records are kept; nobody can sign in.",
  },
  restore: {
    from: (status) => status === "archived" || status === "disabled",
    to: (registry) => (registry.previousStatus && !BLOCKED_STATUSES.includes(registry.previousStatus) ? registry.previousStatus : "active"),
    verb: "Restored",
    tenant: "Forge restored this department from the archive.",
  },
};

/** Suspend, reactivate, archive or restore a department, with a reason. */
async function setDepartmentStatus(db, request) {
  const actor = await requireStaff(db, request, ["owner", "creator"]);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const action = clean(request.data?.action, 20);
  const change = STATUS_CHANGES[action];
  if (!change) throw new HttpsError("invalid-argument", "Unknown change.");
  const reason = reasonFrom(request.data?.reason);

  return db.runTransaction(async (tx) => {
    const registryRef = db.doc(`platformDepartments/${departmentId}`);
    const gatewayRef = db.doc(`rmsGateways/${departmentId}`);
    const deletionRef = db.doc(`platformDeletionRequests/${departmentId}`);
    const [registrySnap, gatewaySnap, deletionSnap] = await Promise.all([tx.get(registryRef), tx.get(gatewayRef), tx.get(deletionRef)]);
    if (!registrySnap.exists) throw new HttpsError("not-found", "Department not found.");
    const registry = registrySnap.data() || {};
    const status = String(registry.status || "active").toLowerCase();
    if (!change.from(status)) throw new HttpsError("failed-precondition", `This department is ${status}, so it can't be ${change.verb.toLowerCase()}.`);

    const now = nowIso();
    const next = change.to(registry);
    const registryUpdate = { status: next, statusReason: reason, statusChangedAt: now, statusChangedBy: actor.uid, updatedAt: now };
    if (action === "suspend") Object.assign(registryUpdate, { previousStatus: status, suspendedAt: now });
    if (action === "archive") Object.assign(registryUpdate, { previousStatus: status === "suspended" ? registry.previousStatus || "active" : status, archivedAt: now });
    if (action === "restore") Object.assign(registryUpdate, { restoredAt: now });
    tx.set(registryRef, registryUpdate, { merge: true });

    // The web address goes dark while archived, as scripts/archive-department.mjs does.
    if (gatewaySnap.exists && action === "archive") {
      tx.set(gatewayRef, { status: "disabled", previousStatus: gatewaySnap.data()?.status || "active", updatedAt: now }, { merge: true });
    }
    if (gatewaySnap.exists && action === "restore") {
      tx.set(gatewayRef, { status: gatewaySnap.data()?.previousStatus || "active", updatedAt: now }, { merge: true });
    }

    // Bringing a department back ends any deletion that was on its way.
    const deletion = deletionSnap.data();
    if (action === "restore" && deletion && ["pending", "approved"].includes(deletion.status)) {
      tx.set(deletionRef, { status: "cancelled", cancelledAt: now, cancelledBy: actor.uid, cancelReason: "Department restored", updatedAt: now }, { merge: true });
    }

    const batch = { set: (ref, data) => tx.set(ref, data) };
    addLogs(batch, db, departmentId, actor, {
      action: `department.${action === "suspend" ? "suspended" : action === "archive" ? "archived" : action === "restore" ? "restored" : "reactivated"}`,
      summary: `${change.verb} ${registry.name || departmentId}`,
      reason,
      tenantSummary: change.tenant,
    });
    return { departmentId, status: next };
  });
}

/** Guided setup: make a new department from the same builder the Creator Console uses. */
async function createDepartment(db, request) {
  const actor = await requireStaff(db, request, ["owner", "creator"]);
  const input = request.data || {};
  const name = clean(input.name, 120);
  if (name.length < 3) throw new HttpsError("invalid-argument", "Give the department's name.");
  const departmentId = departmentIdFrom(slugifyDepartmentId(input.departmentId || name));
  const reason = reasonFrom(input.reason);
  const contactEmail = clean(input.contactEmail, 200).toLowerCase();
  if (contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail)) throw new HttpsError("invalid-argument", "That contact email is not valid.");
  const trial = input.trial === true;
  const termDays = trial ? Math.min(Math.max(Number(input.trialDays) || 30, 7), 90) : 365;

  const profile = {
    name,
    shortName: clean(input.shortName, 40) || undefined,
    address: clean(input.address, 300) || undefined,
    city: clean(input.city, 80) || undefined,
    stateId: clean(input.stateId, 2).toUpperCase() || undefined,
    zip: clean(input.zip, 10) || undefined,
    contactName: clean(input.contactName, 120) || undefined,
    contactEmail: contactEmail || undefined,
    contactPhone: clean(input.contactPhone, 40) || undefined,
  };
  Object.keys(profile).forEach((key) => profile[key] === undefined && delete profile[key]);

  const now = nowIso();
  const start = now.slice(0, 10);
  const end = new Date(Date.parse(`${start}T12:00:00Z`) + termDays * DAY_MS).toISOString().slice(0, 10);
  profile.subscription = { startDate: start, expirationDate: end };

  const configSnap = await db.doc("platformConfig/main").get();
  const shell = buildDepartmentShell(departmentId, profile, configSnap.data() || {}, now);
  const subscription = buildInitialSubscription({
    departmentId,
    departmentName: shell.profile.name,
    legacy: shell.term,
    billingContactEmail: shell.profile.contactEmail || "",
    trial,
    userId: actor.uid,
    now,
  });

  await db.runTransaction(async (tx) => {
    // Never build over an existing department, archived ones included.
    const [registry, profileDoc, gateway] = await Promise.all([
      tx.get(db.doc(`platformDepartments/${departmentId}`)),
      tx.get(db.doc(`departments/${departmentId}/profile/main`)),
      tx.get(db.doc(`rmsGateways/${departmentId}`)),
    ]);
    if (registry.exists || profileDoc.exists || gateway.exists) {
      throw new HttpsError("already-exists", `The ID "${departmentId}" is already in use. Choose a different ID.`);
    }
    for (const write of shell.writes) tx.set(db.doc(write.path), write.data, { merge: true });
    tx.set(db.doc(`platformSubscriptions/${departmentId}`), subscription, { merge: true });
    addLogs({ set: (ref, data) => tx.set(ref, data) }, db, departmentId, actor, {
      action: "department.created",
      summary: `Created ${shell.profile.name}${trial ? ` (${termDays}-day trial)` : ""}`,
      reason,
      tenantSummary: "Forge set up this department.",
    });
  });

  return { departmentId, name: shell.profile.name, status: "active", subscriptionStatus: subscription.status };
}

// ---------------------------------------------------------------- deletion

const millis = (value) => (value ? Date.parse(value) || 0 : 0);

/** The newest export of this department in the last EXPORT_MAX_AGE_DAYS, or null. */
async function recentExport(db, departmentId, now = Date.now()) {
  const snap = await db.collection("platformAuditLogs").where("recordId", "==", departmentId).where("action", "==", "department.exported").get();
  const newest = snap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => millis(b.created_at) - millis(a.created_at))[0];
  if (!newest || now - millis(newest.created_at) > EXPORT_MAX_AGE_DAYS * DAY_MS) return null;
  return { at: newest.created_at, by: newest.actorUid || "", summary: newest.summary || "" };
}

function deletionView(id, data = {}) {
  return {
    departmentId: id,
    status: data.status || "none",
    reason: data.reason || "",
    requestedBy: data.requestedBy || "",
    requestedByName: data.requestedByName || "",
    requestedAt: data.requestedAt || null,
    approvedBy: data.approvedBy || "",
    approvedByName: data.approvedByName || "",
    approvedAt: data.approvedAt || null,
    deleteAfter: data.deleteAfter || null,
    exportAt: data.exportAt || null,
    cancelledAt: data.cancelledAt || null,
    deletedAt: data.deletedAt || null,
  };
}

/** Step 3: an owner asks for deletion of an archived, recently exported department. */
async function requestDepartmentDeletion(db, request) {
  const actor = await requireStaff(db, request, ["owner"]);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const reason = reasonFrom(request.data?.reason);
  const exported = await recentExport(db, departmentId);
  if (!exported) throw new HttpsError("failed-precondition", `Export this department first (an export from the last ${EXPORT_MAX_AGE_DAYS} days is needed).`);

  return db.runTransaction(async (tx) => {
    const registryRef = db.doc(`platformDepartments/${departmentId}`);
    const deletionRef = db.doc(`platformDeletionRequests/${departmentId}`);
    const [registry, existing] = await Promise.all([tx.get(registryRef), tx.get(deletionRef)]);
    if (!registry.exists) throw new HttpsError("not-found", "Department not found.");
    if (registry.data()?.status !== "archived") throw new HttpsError("failed-precondition", "Archive the department before asking to delete it.");
    if (["pending", "approved"].includes(existing.data()?.status)) throw new HttpsError("already-exists", "A deletion is already waiting for this department.");

    const now = nowIso();
    const data = {
      departmentId,
      departmentName: registry.data()?.name || departmentId,
      status: "pending",
      reason,
      requestedBy: actor.uid,
      requestedByName: actor.name,
      requestedAt: now,
      deleteAfter: new Date(Date.now() + COOLING_OFF_DAYS * DAY_MS).toISOString(),
      exportAt: exported.at,
      approvedBy: "",
      approvedByName: "",
      approvedAt: null,
      updatedAt: now,
    };
    tx.set(deletionRef, data);
    addLogs({ set: (ref, value) => tx.set(ref, value) }, db, departmentId, actor, {
      action: "department.deletion_requested",
      summary: `Asked to delete ${data.departmentName} (no sooner than ${data.deleteAfter.slice(0, 10)})`,
      reason,
      tenantSummary: "Forge asked to delete this department.",
    });
    return deletionView(departmentId, data);
  });
}

/** Step 4: a different owner approves. */
async function approveDepartmentDeletion(db, request) {
  const actor = await requireStaff(db, request, ["owner"]);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  return db.runTransaction(async (tx) => {
    const ref = db.doc(`platformDeletionRequests/${departmentId}`);
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!data || data.status !== "pending") throw new HttpsError("failed-precondition", "There is no deletion waiting for approval.");
    if (data.requestedBy === actor.uid) throw new HttpsError("permission-denied", "A different owner has to approve a deletion you asked for.");
    const now = nowIso();
    const update = { status: "approved", approvedBy: actor.uid, approvedByName: actor.name, approvedAt: now, updatedAt: now };
    tx.set(ref, update, { merge: true });
    addLogs({ set: (r, value) => tx.set(r, value) }, db, departmentId, actor, {
      action: "department.deletion_approved",
      summary: `Approved deleting ${data.departmentName || departmentId}`,
      reason: data.reason,
      tenantSummary: "Forge approved deleting this department.",
    });
    return deletionView(departmentId, { ...data, ...update });
  });
}

/** Any owner or creator can stop a deletion before it runs. */
async function cancelDepartmentDeletion(db, request) {
  const actor = await requireStaff(db, request, ["owner", "creator"]);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const reason = reasonFrom(request.data?.reason);
  return db.runTransaction(async (tx) => {
    const ref = db.doc(`platformDeletionRequests/${departmentId}`);
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!data || !["pending", "approved"].includes(data.status)) throw new HttpsError("failed-precondition", "There is no deletion to cancel.");
    const now = nowIso();
    const update = { status: "cancelled", cancelledAt: now, cancelledBy: actor.uid, cancelReason: reason, updatedAt: now };
    tx.set(ref, update, { merge: true });
    addLogs({ set: (r, value) => tx.set(r, value) }, db, departmentId, actor, {
      action: "department.deletion_cancelled",
      summary: `Cancelled deleting ${data.departmentName || departmentId}`,
      reason,
      tenantSummary: "Forge cancelled the deletion of this department.",
    });
    return deletionView(departmentId, { ...data, ...update });
  });
}

/** Where a department's data lives outside departments/{id}. Platform logs and billing events are kept. */
const DEPARTMENT_DOCS = ["platformDepartments", "rmsGateways", "platformSubscriptions", "platformEntitlements", "platformNemsisConnections", "helpDeskSettings"];
const DEPARTMENT_QUERIES = ["helpDeskTickets", "invites", "rmsGateways"];

/** Step 5: after approval and the cooling-off, remove the department's data. */
async function executeDepartmentDeletion(db, bucket, request, { now = Date.now() } = {}) {
  const actor = await requireStaff(db, request, ["owner"]);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const confirm = clean(request.data?.confirm, 128);
  if (confirm !== departmentId) throw new HttpsError("invalid-argument", "Type the department ID to confirm.");

  const ref = db.doc(`platformDeletionRequests/${departmentId}`);
  // Claim the request first so two owners can't run it at once.
  const claimed = await db.runTransaction(async (tx) => {
    const [snap, registry] = await Promise.all([tx.get(ref), tx.get(db.doc(`platformDepartments/${departmentId}`))]);
    const data = snap.data();
    if (!data || data.status !== "approved") throw new HttpsError("failed-precondition", "This deletion has not been approved by a second owner.");
    if (now < millis(data.deleteAfter)) throw new HttpsError("failed-precondition", `The cooling-off period ends ${data.deleteAfter.slice(0, 10)}.`);
    if (registry.exists && registry.data()?.status !== "archived") throw new HttpsError("failed-precondition", "The department is no longer archived, so it won't be deleted.");
    tx.set(ref, { status: "deleting", deletingAt: nowIso(), deletingBy: actor.uid, updatedAt: nowIso() }, { merge: true });
    return data;
  });

  try {
    await db.recursiveDelete(db.doc(`departments/${departmentId}`));
    for (const name of DEPARTMENT_QUERIES) {
      const snap = await db.collection(name).where("departmentId", "==", departmentId).get();
      for (const doc of snap.docs) await db.recursiveDelete(doc.ref);
    }
    for (const name of DEPARTMENT_DOCS) await db.recursiveDelete(db.doc(`${name}/${departmentId}`));
    // Uploaded files (exports/ is kept: that is the department's copy of its data).
    for (const prefix of departmentFilePrefixes(departmentId)) {
      await bucket.deleteFiles({ prefix, force: true }).catch((error) => console.warn(`delete ${prefix}`, error.message));
    }
  } catch (error) {
    await ref.set({ status: "approved", lastError: clean(error.message, 300), updatedAt: nowIso() }, { merge: true });
    console.error("department deletion failed", departmentId, error);
    throw new HttpsError("internal", "The deletion stopped part way. It can be run again.");
  }

  const at = nowIso();
  await ref.set({ status: "deleted", deletedAt: at, deletedBy: actor.uid, deletedByName: actor.name, updatedAt: at }, { merge: true });
  await db.collection("platformAuditLogs").add({
    action: "department.deleted",
    module: "Forge Admin",
    recordId: departmentId,
    summary: `Deleted ${claimed.departmentName || departmentId} (asked by ${claimed.requestedByName}, approved by ${claimed.approvedByName})`,
    reason: claimed.reason,
    actorUid: actor.uid,
    actorName: actor.name,
    created_at: at,
  });
  return deletionView(departmentId, { ...claimed, status: "deleted", deletedAt: at });
}

/** For Forge Admin's tenant page: the deletion state and whether a usable export exists. */
async function departmentDeletionStatus(db, request) {
  await requireStaff(db, request, ["owner", "creator"]);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const [snap, exported] = await Promise.all([db.doc(`platformDeletionRequests/${departmentId}`).get(), recentExport(db, departmentId)]);
  return { ...deletionView(departmentId, snap.data() || {}), recentExportAt: exported?.at || null, coolingOffDays: COOLING_OFF_DAYS, exportMaxAgeDays: EXPORT_MAX_AGE_DAYS };
}

module.exports = {
  COOLING_OFF_DAYS,
  EXPORT_MAX_AGE_DAYS,
  approveDepartmentDeletion,
  cancelDepartmentDeletion,
  createDepartment,
  departmentDeletionStatus,
  executeDepartmentDeletion,
  recentExport,
  requestDepartmentDeletion,
  setDepartmentStatus,
  staffRole,
};
