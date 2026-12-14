/**
 * PPE & SCBA due-date reminders (scheduled daily, and "Send now" for a manager).
 *
 * For each department whose plan includes PPE & SCBA and whose PPE settings turn
 * reminders on (ppeSettings/config.reminders.enabled), it finds gear due within the lead
 * time or overdue (advanced inspection, advanced cleaning, flow test, hydrostatic test,
 * retirement) and members' fit tests coming due, then emails
 *   - each assigned member the list of their own gear (when they have an email), and
 *   - the department's PPE managers one digest (members with managePpe, or the
 *     recipients listed in the settings).
 *
 * Data (under departments/{departmentId}/, written here only):
 *   ppeReminderLog/{key}    one per item (or member), due kind, due date and state, with
 *                           what happened to the member's email and the digest. A reminder
 *                           whose send succeeded (or can't be sent: no email) is never sent
 *                           again, so reruns and retries don't repeat anything.
 *   ppeSettings/reminders   the last run (date, counts) shown on the Settings tab, and a
 *                           short lease so two runs never work on one department at once
 *   ppeAuditEvents          one event per run that sent anything (actor: the scheduler)
 *
 * Email goes through lib/mailer.js (Resend; EMAIL_DELIVERY=log writes it to the log on
 * staging and the emulators) and never to the public demo department (lib/demoGuard.js).
 * Queries are paged and capped so one department can't hold up the job.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const rl = require("./reminderLogic");
const { MANAGE, paths, resolveCaller } = require("./shared");
const { loadPersonnelItems } = require("../../personnel");
const { computeMemberPermissions } = require("../../memberGrants");
const { isDepartmentActive } = require("../../access");
const { isDemoDepartment, logDemoOutbound } = require("../../demoGuard");
const { safeAppOrigin } = require("../../invites");

const PAGE = 400;
const MAX_ITEMS = 5000;
const MAX_FIT_TESTS = 20000;
const MAX_MEMBER_EMAILS = 400;
const LEASE_MS = 9 * 60 * 1000;
const MANUAL_GAP_MS = 10 * 60 * 1000;
const SYSTEM_ACTOR = Object.freeze({ uid: "system:ppeReminders", name: "PPE reminders (scheduled)" });

const reminderPaths = {
  log: (d) => `departments/${d}/ppeReminderLog`,
  status: (d) => `departments/${d}/ppeSettings/reminders`,
};

function appLink(departmentId, page) {
  const origin = safeAppOrigin(process.env.RMS_APP_ORIGIN || "").replace(/\/$/, "");
  return `${origin}/${encodeURIComponent(departmentId)}?page=${encodeURIComponent(page)}`;
}

async function departmentName(db, departmentId) {
  const [registry, profile] = await Promise.all([
    db.doc(`platformDepartments/${departmentId}`).get(),
    db.doc(`departments/${departmentId}/profile/main`).get(),
  ]);
  const data = { ...(registry.data() || {}), ...(profile.data() || {}) };
  return common.text(data.shortName || data.name || departmentId, 120);
}

/** Gear with any due date on or before `horizon`, paged by nextDueDate (single-field index). */
async function dueItems(db, departmentId, horizon) {
  const out = [];
  let last = null;
  for (;;) {
    let q = db.collection(paths.items(departmentId))
      .where("nextDueDate", ">=", "0001-01-01").where("nextDueDate", "<=", horizon)
      .orderBy("nextDueDate").limit(PAGE);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const doc of snap.docs) out.push({ id: doc.id, ...doc.data() });
    if (snap.size < PAGE || out.length >= MAX_ITEMS) break;
    last = snap.docs[snap.docs.length - 1];
  }
  return { items: out.slice(0, MAX_ITEMS), truncated: out.length >= MAX_ITEMS };
}

/** Every fit test's few fields (members x years, so small), paged by document id. */
async function fitTests(db, departmentId) {
  const out = [];
  let last = null;
  for (;;) {
    let q = db.collection(paths.fitTests(departmentId))
      .select("personId", "personName", "testedOn", "createdAt", "result", "nextDue", "facepiece")
      .orderBy("__name__").limit(PAGE * 2);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const doc of snap.docs) out.push(doc.data());
    if (snap.size < PAGE * 2 || out.length >= MAX_FIT_TESTS) break;
    last = snap.docs[snap.docs.length - 1];
  }
  return out;
}

async function readLog(db, departmentId, keys) {
  const log = new Map();
  for (let i = 0; i < keys.length; i += 300) {
    const refs = keys.slice(i, i + 300).map((k) => db.doc(`${reminderPaths.log(departmentId)}/${k}`));
    if (!refs.length) continue;
    const snaps = await db.getAll(...refs);
    for (const snap of snaps) if (snap.exists) log.set(snap.id, snap.data());
  }
  return log;
}

const isCreatorMembership = (m = {}) => m.isPlatformCreator === true || m.role === "creator"
  || (Array.isArray(m.roleIds) && m.roleIds.includes("creator"));

/**
 * Active members, with who manages PPE. Platform staff (creator memberships) are left out
 * of the default digest list; a department can still list any address in the settings.
 */
async function loadMembers(db, departmentId) {
  const [usersSnap, rolesSnap, personnel] = await Promise.all([
    db.collection(paths.users(departmentId)).where("status", "==", "active").get(),
    db.collection(`departments/${departmentId}/roles`).get(),
    loadPersonnelItems(db, departmentId),
  ]);
  const roles = Object.fromEntries(rolesSnap.docs.map((doc) => [doc.id, doc.data() || {}]));
  const users = usersSnap.docs.map((doc) => ({ uid: doc.id, ...doc.data() }));
  const byPerson = new Map();
  const byUid = new Map();
  for (const u of users) {
    byUid.set(u.uid, u);
    if (u.personnelId) byPerson.set(String(u.personnelId), u);
  }
  const people = new Map((Array.isArray(personnel) ? personnel : []).map((p) => [String(p?.id || ""), p]));
  const managers = users
    .filter((u) => !isCreatorMembership(u) && computeMemberPermissions(u, roles).managePpe === true)
    .map((u) => String(u.email || "").trim().toLowerCase())
    .filter(Boolean);
  return { byPerson, byUid, people, managers: [...new Set(managers)] };
}

/** A member's email: their account's, else their Personnel record's. */
function memberContact(group, members) {
  const user = (group.personId && members.byPerson.get(group.personId)) || (group.uid && members.byUid.get(group.uid)) || null;
  const person = group.personId ? members.people.get(group.personId) : null;
  const email = String(user?.email || person?.email || "").trim().toLowerCase();
  const name = group.name || common.text(person?.name || [person?.firstName, person?.lastName].filter(Boolean).join(" "), 80)
    || common.text(user?.displayName || user?.name, 80);
  return { email, name };
}

/**
 * Hold the department's lease (two runs never overlap). Returns the status document's
 * data, or null when another run holds it, or (scheduled runs) today's run already finished.
 */
async function acquireLease(db, departmentId, { today, manual, now }) {
  const ref = db.doc(reminderPaths.status(departmentId));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() || {};
    if (Number(data.leaseUntil || 0) > now) return null;
    if (!manual && data.lastCompletedDate === today) return null;
    tx.set(ref, { id: "reminders", leaseUntil: now + LEASE_MS }, { merge: true });
    return data;
  });
}

/**
 * One department's run. `send(message)` is lib/mailer.sendTextEmail (or a test stub).
 * Returns the run summary written to ppeSettings/reminders.
 */
async function runDepartment(db, departmentId, { send, today = logic.isoDate(), manual = false, actor = SYSTEM_ACTOR, now = Date.now() } = {}) {
  const configSnap = await db.doc(paths.settings(departmentId)).get();
  const config = configSnap.data() || {};
  const reminders = rl.readReminderSettings(config.reminders);
  if (!reminders.enabled) return { departmentId, skipped: "off" };
  const lease = await acquireLease(db, departmentId, { today, manual, now });
  if (!lease) return { departmentId, skipped: "already_ran" };

  const statusRef = db.doc(reminderPaths.status(departmentId));
  try {
    const settings = { ...logic.DEFAULT_SETTINGS, ...(config.intervals || {}) };
    const horizon = logic.addDays(today, reminders.leadDays);
    const [{ items, truncated }, tests, members, name] = await Promise.all([
      dueItems(db, departmentId, horizon),
      fitTests(db, departmentId),
      loadMembers(db, departmentId),
      departmentName(db, departmentId),
    ]);
    const entries = [
      ...rl.itemReminderEntries(items, { today, leadDays: reminders.leadDays, settings }),
      ...rl.fitTestReminderEntries(tests, { today, leadDays: reminders.leadDays, settings }),
    ];
    const log = await readLog(db, departmentId, entries.map((e) => e.key));
    const pending = rl.pendingReminders(entries, log);
    const demo = isDemoDepartment(departmentId);
    const at = common.nowIso();
    const updates = new Map();
    const mark = (entry, part, value) => {
      if (!updates.has(entry.key)) {
        updates.set(entry.key, {
          key: entry.key, kind: entry.kind, subjectId: entry.subjectId, dueKind: entry.dueKind, date: entry.date, state: entry.state,
          itemId: entry.itemId, itemNumber: entry.itemNumber, personId: entry.personId, assigneeName: entry.assigneeName,
          firstSeenAt: log.get(entry.key)?.firstSeenAt || at,
        });
      }
      updates.get(entry.key)[part] = { ...value, at };
    };
    const counts = { memberEmails: 0, memberEntries: 0, noEmail: 0, failed: 0, digestEntries: 0, digestSent: false, digestRecipients: 0 };
    const deliver = async (message, label) => {
      if (demo) {
        logDemoOutbound(`PPE ${label}`, { departmentId, to: message.to, subject: message.subject });
        return "demo";
      }
      return send(message);
    };

    // Each member: their own entries, in one email.
    const memberLink = appLink(departmentId, "my-ppe");
    const unassigned = pending.member.filter((e) => !e.personId && !e.uid);
    for (const entry of unassigned) mark(entry, "member", { status: "no_member" });
    let emailsLeft = MAX_MEMBER_EMAILS;
    for (const group of rl.groupByMember(pending.member).values()) {
      const contact = memberContact(group, members);
      if (!contact.email) {
        for (const entry of group.entries) mark(entry, "member", { status: "no_email" });
        counts.noEmail += 1;
        continue;
      }
      if (emailsLeft <= 0) break; // the rest go out on the next run
      emailsLeft -= 1;
      const { subject, text } = rl.memberEmail({ departmentName: name, personName: contact.name, entries: group.entries, today, link: memberLink });
      const status = await deliver({ to: [contact.email], subject, text, fromName: name }, "reminder");
      for (const entry of group.entries) mark(entry, "member", { status, email: contact.email });
      if (["sent", "logged", "demo"].includes(status)) { counts.memberEmails += 1; counts.memberEntries += group.entries.length; } else counts.failed += 1;
    }

    // The managers' digest: everything newly due or newly overdue, in one email.
    const recipients = reminders.recipients.length ? reminders.recipients : members.managers;
    if (pending.managers.length) {
      let status = "no_recipient";
      if (recipients.length) {
        const totals = {
          overdue: entries.filter((e) => e.state === "overdue").length,
          soon: entries.filter((e) => e.state === "soon").length,
          leadDays: reminders.leadDays,
        };
        const { subject, text } = rl.managerDigest({ departmentName: name, entries: pending.managers, totals, today, link: appLink(departmentId, "ppe-and-gear") });
        status = await deliver({ to: recipients, subject, text, fromName: name }, "digest");
        if (["sent", "logged", "demo"].includes(status)) {
          counts.digestSent = true;
          counts.digestRecipients = recipients.length;
          counts.digestEntries = pending.managers.length;
        } else counts.failed += 1;
      }
      for (const entry of pending.managers) mark(entry, "managers", { status, recipients: recipients.length });
    }

    // Keep the log (merge: a member part or a digest part, whichever was done now).
    const writes = [...updates.values()];
    for (let i = 0; i < writes.length; i += 400) {
      const batch = db.batch();
      for (const w of writes.slice(i, i + 400)) batch.set(db.doc(`${reminderPaths.log(departmentId)}/${w.key}`), w, { merge: true });
      await batch.commit();
    }

    const summary = {
      date: today,
      at,
      manual,
      by: manual ? actor.name : "",
      leadDays: reminders.leadDays,
      dueCount: entries.length,
      overdueCount: entries.filter((e) => e.state === "overdue").length,
      newCount: Math.max(pending.member.length, pending.managers.length),
      ...counts,
      truncated,
      ...(demo ? { note: "Demo department: nothing was emailed." } : {}),
    };
    const statusUpdate = { lastRun: summary, leaseUntil: 0, ...(manual ? {} : { lastCompletedDate: today }) };
    if (counts.memberEmails || counts.digestSent) {
      const batch = db.batch();
      batch.set(statusRef, statusUpdate, { merge: true });
      common.auditEvent(db, batch, { departmentId, uid: actor.uid, name: actor.name }, "ppeAuditEvents", {
        action: "ppe.reminders.sent", recordType: "ppeSettings", recordId: "reminders",
        summary: `Reminders: ${counts.memberEmails} member email${counts.memberEmails === 1 ? "" : "s"}${counts.digestSent ? `, digest of ${counts.digestEntries} to ${counts.digestRecipients} recipient${counts.digestRecipients === 1 ? "" : "s"}` : ""}${counts.failed ? `, ${counts.failed} failed` : ""}`,
        details: { date: today, manual, memberEmails: counts.memberEmails, digestEntries: counts.digestEntries, failed: counts.failed },
      });
      await batch.commit();
    } else {
      await statusRef.set(statusUpdate, { merge: true });
    }
    return { departmentId, ...summary };
  } catch (error) {
    await statusRef.set({ leaseUntil: 0, lastError: { at: common.nowIso(), message: common.text(error?.message || error, 300) } }, { merge: true }).catch(() => null);
    throw error;
  }
}

/** Whether the plan includes PPE & SCBA (no entitlements document = everything on, as in common.assertModuleOn). */
async function moduleOn(db, departmentId) {
  const modules = (await db.doc(`platformEntitlements/${departmentId}`).get()).data()?.modules;
  return !Array.isArray(modules) || modules.includes("ppe");
}

/**
 * The scheduled run: every department (paged), stopping before `deadline` so the job
 * finishes inside its timeout; departments not reached run tomorrow.
 */
async function runAll(db, { send, today = logic.isoDate(), deadline = Date.now() + 8 * 60 * 1000 } = {}) {
  const results = [];
  let last = null;
  let stoppedEarly = false;
  for (;;) {
    let q = db.collection("platformDepartments").select("status").orderBy("__name__").limit(200);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const doc of snap.docs) {
      if (Date.now() > deadline) { stoppedEarly = true; break; }
      const departmentId = doc.id;
      if (["disabled", "archived"].includes(doc.data()?.status)) continue;
      try {
        const config = (await db.doc(paths.settings(departmentId)).get()).data();
        if (config?.reminders?.enabled !== true) continue;
        if (!(await moduleOn(db, departmentId)) || !(await isDepartmentActive(db, departmentId))) continue;
        const r = await runDepartment(db, departmentId, { send, today });
        results.push(r.skipped ? { departmentId, skipped: r.skipped } : {
          departmentId, due: r.dueCount, memberEmails: r.memberEmails, digest: r.digestSent, failed: r.failed,
        });
      } catch (error) {
        console.error("PPE reminders failed", departmentId, error?.message || error);
        results.push({ departmentId, error: common.text(error?.message || error, 200) });
      }
    }
    if (stoppedEarly || snap.size < 200) break;
    last = snap.docs[snap.docs.length - 1];
  }
  return { today, departments: results.length, stoppedEarly, results };
}

/** A manager runs reminders now (the same rules and log as the daily run). */
async function sendNow(db, request, { send }) {
  const caller = await resolveCaller(db, request, MANAGE);
  const d = caller.departmentId;
  const status = (await db.doc(reminderPaths.status(d)).get()).data() || {};
  const lastAt = Date.parse(status.lastRun?.at || "");
  if (status.lastRun?.manual && Number.isFinite(lastAt) && Date.now() - lastAt < MANUAL_GAP_MS) {
    throw new HttpsError("failed-precondition", "Reminders were sent by hand less than 10 minutes ago. Try again later.");
  }
  const config = (await db.doc(paths.settings(d)).get()).data() || {};
  if (config.reminders?.enabled !== true) throw new HttpsError("failed-precondition", "Turn reminders on and save the settings first.");
  const result = await runDepartment(db, d, { send, manual: true, actor: { uid: caller.uid, name: caller.name } });
  if (result.skipped === "already_ran") throw new HttpsError("failed-precondition", "Reminders are being sent right now. Try again in a few minutes.");
  return result;
}

module.exports = {
  SYSTEM_ACTOR,
  reminderPaths,
  appLink,
  runDepartment,
  runAll,
  sendNow,
};
