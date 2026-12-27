/**
 * Forge Admin: Forge staff fixing a department's users, always while working one of that department's open help
 * requests. Invite, deactivate or reactivate, change roles, send a password reset, reset two-step sign-in.
 *
 * Who: active platform creators (owners and creators) and active support staff (platformSupportStaff).
 * Every action needs `ticketId`: an open helpDeskTickets request from the same department. Each one is written
 *   - as an internal note on that request (so the help request shows what was done),
 *   - to the department's activity log (departments/{id}/auditLogs, module "Users"), and
 *   - to platformAuditLogs.
 * Guards: the creator role is never given here; a department always keeps at least one active administrator; staff
 * can't change their own account or another Forge staff account's sign-in.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const invites = require("./invites");
const { sendTextEmail } = require("./mailer");
const { isDemoDepartment, logDemoOutbound } = require("./demoGuard");

const CLOSED_TICKET_STATUSES = ["resolved", "closed"];
const nowIso = () => new Date().toISOString();
const clean = (value, max = 200) => String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
const idFrom = (value, label) => {
  const id = clean(value, 128);
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new HttpsError("invalid-argument", `${label} is not valid.`);
  return id;
};

/** { uid, name, role: "owner" | "creator" | "support" } or throws. */
async function requireStaff(db, auth) {
  if (!auth?.uid) throw new HttpsError("unauthenticated", "Sign in first.");
  const [creator, support] = await Promise.all([db.doc(`platformCreators/${auth.uid}`).get(), db.doc(`platformSupportStaff/${auth.uid}`).get()]);
  const creatorData = creator.data() || {};
  const supportData = support.data() || {};
  let role = null;
  if (creator.exists && creatorData.status === "active") role = creatorData.adminRole === "owner" ? "owner" : "creator";
  else if (support.exists && supportData.status === "active") role = "support";
  if (!role) throw new HttpsError("permission-denied", "Forge staff access is required.");
  const name = clean(creatorData.displayName || supportData.displayName || supportData.name || auth.token?.name || auth.token?.email || "Forge Support", 120);
  return { uid: auth.uid, name, role };
}

/** The open help request this work is for; it must belong to the department. */
async function requireTicket(db, departmentId, ticketIdValue) {
  const ticketId = idFrom(ticketIdValue, "The help request");
  const snap = await db.doc(`helpDeskTickets/${ticketId}`).get();
  const ticket = snap.data();
  if (!snap.exists || ticket.departmentId !== departmentId) throw new HttpsError("invalid-argument", "Pick an open help request from this department.");
  if (CLOSED_TICKET_STATUSES.includes(ticket.status)) throw new HttpsError("failed-precondition", "That help request is closed. Reopen it or pick an open one.");
  return { id: ticketId, ref: snap.ref, number: ticket.numberLabel || ticketId, messageCount: Number(ticket.messageCount) || 0 };
}

async function loadMember(db, departmentId, uidValue) {
  const uid = idFrom(uidValue, "The user");
  const ref = db.doc(`departments/${departmentId}/users/${uid}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "That person isn't in this department.");
  return { uid, ref, data: snap.data() || {} };
}

const memberName = (member) => clean(member.data.displayName || member.data.email || member.uid, 120);

/** Refuses a change that would leave the department with no active administrator. */
async function keepAnAdmin(db, departmentId, uid, nextMembership) {
  const before = (await db.doc(`departments/${departmentId}/users/${uid}`).get()).data() || {};
  if (!invites.isAdminMembership(before) || invites.isAdminMembership(nextMembership)) return;
  const members = await db.collection(`departments/${departmentId}/users`).where("status", "==", "active").get();
  const others = members.docs.filter((doc) => doc.id !== uid && invites.isAdminMembership(doc.data()));
  if (!others.length) throw new HttpsError("failed-precondition", "This is the department's only active administrator. Make someone else an administrator first.");
}

async function isForgeStaff(db, uid) {
  const [creator, support] = await Promise.all([db.doc(`platformCreators/${uid}`).get(), db.doc(`platformSupportStaff/${uid}`).get()]);
  return (creator.exists && creator.data()?.status === "active") || (support.exists && support.data()?.status === "active");
}

/** The internal note on the help request, plus both logs, in one batch with the change itself. */
function record(batch, db, departmentId, ticket, actor, { action, note, summary, target }) {
  const at = nowIso();
  const message = ticket.ref.collection("messages").doc();
  batch.set(message, {
    id: message.id,
    kind: "note",
    visibility: "internal",
    body: `${note}\n\n(Done from Forge Admin.)`,
    authorUid: actor.uid,
    authorName: actor.name,
    authorRole: "staff",
    staffScope: "platform",
    attachments: [],
    createdAt: at,
  });
  batch.update(ticket.ref, { updatedAt: at, messageCount: ticket.messageCount + 1 });
  batch.set(db.collection(`departments/${departmentId}/auditLogs`).doc(), {
    action,
    module: "Users",
    actorUid: actor.uid,
    actorName: `${actor.name} (Forge)`,
    summary,
    target: target || "",
    created_at: at,
    createdAt: at,
  });
  batch.set(db.collection("platformAuditLogs").doc(), {
    action,
    module: "Forge Admin",
    recordId: departmentId,
    summary: `${summary} (help request ${ticket.number})`,
    ticketId: ticket.id,
    actorUid: actor.uid,
    actorName: actor.name,
    created_at: at,
  });
}

async function start(db, request) {
  const actor = await requireStaff(db, request.auth);
  const departmentId = idFrom(request.data?.departmentId, "The department");
  const ticket = await requireTicket(db, departmentId, request.data?.ticketId);
  return { actor, departmentId, ticket };
}

/** Invite someone, through the same invite code department admins use. */
async function inviteMember(db, request, options = {}) {
  const { actor, departmentId, ticket } = await start(db, request);
  // createInvite does the rest of its own checks (email, roles, seats) and sends the email.
  const result = await invites.createInvite(db, request, { ...options, authorize: async () => {} });
  const email = invites.normalizeEmail(request.data?.email);
  const batch = db.batch();
  record(batch, db, departmentId, ticket, actor, {
    action: "user.invited",
    note: `Invited ${email} (${(request.data?.roleIds || []).join(", ")}). Email: ${result.emailStatus}.`,
    summary: `Forge Support invited ${email}`,
    target: email,
  });
  await batch.commit();
  // The link is a sign-in token: only hand it back when the email didn't go out.
  return { ...result, inviteUrl: ["sent", "logged"].includes(result.emailStatus) ? undefined : result.inviteUrl };
}

/** Deactivate or reactivate one person's membership. */
async function setMemberStatus(db, request) {
  const { actor, departmentId, ticket } = await start(db, request);
  const member = await loadMember(db, departmentId, request.data?.uid);
  const active = request.data?.active === true;
  if (member.uid === actor.uid) throw new HttpsError("failed-precondition", "You can't change your own membership here.");
  const next = active ? "active" : "inactive";
  if ((member.data.status || "active") === next) throw new HttpsError("failed-precondition", `${memberName(member)} is already ${next}.`);
  if (!active) await keepAnAdmin(db, departmentId, member.uid, { ...member.data, status: "inactive" });
  if (active) await invites.assertSeatAvailable(db, departmentId);

  const batch = db.batch();
  batch.set(member.ref, { status: next, statusChangedAt: nowIso(), updatedAt: nowIso() }, { merge: true });
  record(batch, db, departmentId, ticket, actor, {
    action: active ? "user.reactivated" : "user.deactivated",
    note: `${active ? "Reactivated" : "Deactivated"} ${memberName(member)}.`,
    summary: `Forge Support ${active ? "reactivated" : "deactivated"} ${memberName(member)}`,
    target: member.data.email || member.uid,
  });
  await batch.commit();
  return { uid: member.uid, status: next };
}

/** Set one person's roles (the same fields the Users screen writes). */
async function setMemberRoles(db, request) {
  const { actor, departmentId, ticket } = await start(db, request);
  const member = await loadMember(db, departmentId, request.data?.uid);
  const roleIds = await invites.validateRoleIds(db, departmentId, request.data?.roleIds);
  if (member.uid === actor.uid) throw new HttpsError("failed-precondition", "You can't change your own roles here.");
  const role = roleIds.includes("fireChief") ? "department_admin" : roleIds[0];
  await keepAnAdmin(db, departmentId, member.uid, { ...member.data, roleIds, role });
  const before = Array.isArray(member.data.roleIds) ? member.data.roleIds : [];

  const batch = db.batch();
  batch.set(member.ref, { roleIds, role, updatedAt: nowIso() }, { merge: true });
  record(batch, db, departmentId, ticket, actor, {
    action: "user.roles_changed",
    note: `Changed ${memberName(member)}'s roles from ${before.join(", ") || "none"} to ${roleIds.join(", ")}.`,
    summary: `Forge Support changed ${memberName(member)}'s roles`,
    target: member.data.email || member.uid,
  });
  await batch.commit();
  return { uid: member.uid, roleIds };
}

/** Email the person a password reset link (Firebase Auth). */
async function sendPasswordReset(db, auth, request, { send = sendTextEmail } = {}) {
  const { actor, departmentId, ticket } = await start(db, request);
  const member = await loadMember(db, departmentId, request.data?.uid);
  if (member.uid === actor.uid) throw new HttpsError("failed-precondition", "Reset your own password from the sign-in page.");
  if (await isForgeStaff(db, member.uid)) throw new HttpsError("failed-precondition", "Forge staff accounts can't be reset from here.");
  let email;
  try {
    email = (await auth.getUser(member.uid)).email;
  } catch {
    throw new HttpsError("not-found", "That person has no sign-in account yet.");
  }
  if (!email) throw new HttpsError("failed-precondition", "That account has no email address.");

  const link = await auth.generatePasswordResetLink(email);
  let emailStatus = "logged";
  if (isDemoDepartment(departmentId)) logDemoOutbound("password reset", { to: email, departmentId });
  else {
    emailStatus = await send({
      to: [email],
      fromName: "FORGE Responder",
      subject: "Reset your FORGE Responder password",
      text: `Forge Support sent you a link to set a new password for FORGE Responder:\n\n${link}\n\nIf you didn't ask for this, you can ignore this email; your password stays the same.`,
    });
  }

  const batch = db.batch();
  record(batch, db, departmentId, ticket, actor, {
    action: "user.password_reset_sent",
    note: `Sent ${memberName(member)} a password reset email (${emailStatus}).`,
    summary: `Forge Support sent ${memberName(member)} a password reset`,
    target: email,
  });
  await batch.commit();
  return { uid: member.uid, emailStatus };
}

/** Clear two-step sign-in (lost phone) and sign the person out everywhere. They set it up again next time. */
async function resetTwoFactor(db, auth, request) {
  const { actor, departmentId, ticket } = await start(db, request);
  const member = await loadMember(db, departmentId, request.data?.uid);
  if (member.uid === actor.uid) throw new HttpsError("failed-precondition", "Reset your own two-step sign-in with scripts/two-factor.mjs.");
  if (await isForgeStaff(db, member.uid)) throw new HttpsError("failed-precondition", "Forge staff accounts can't be reset from here.");
  try {
    await auth.updateUser(member.uid, { multiFactor: { enrolledFactors: null } });
    await auth.revokeRefreshTokens(member.uid);
  } catch (error) {
    if (error?.code === "auth/user-not-found") throw new HttpsError("not-found", "That person has no sign-in account yet.");
    throw error;
  }

  const batch = db.batch();
  record(batch, db, departmentId, ticket, actor, {
    action: "security.two-factor-reset",
    note: `Reset ${memberName(member)}'s two-step sign-in and signed them out. They set it up again at their next sign-in.`,
    summary: `Forge Support reset ${memberName(member)}'s two-step sign-in`,
    target: member.data.email || member.uid,
  });
  await batch.commit();
  return { uid: member.uid, cleared: true };
}

/** Open help requests for one department, newest first, for Forge Admin's picker. */
async function openTickets(db, request) {
  await requireStaff(db, request.auth);
  const departmentId = idFrom(request.data?.departmentId, "The department");
  const snap = await db.collection("helpDeskTickets").where("departmentId", "==", departmentId).get();
  return snap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((ticket) => !CLOSED_TICKET_STATUSES.includes(ticket.status))
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))
    .slice(0, 50)
    .map((ticket) => ({ id: ticket.id, number: ticket.numberLabel || ticket.id, subject: clean(ticket.subject, 200), status: ticket.status }));
}

module.exports = { inviteMember, openTickets, requireStaff, resetTwoFactor, sendPasswordReset, setMemberRoles, setMemberStatus };
