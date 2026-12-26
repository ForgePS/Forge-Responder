/**
 * Forge Admin: a department's plan, billing status and term, module overrides and limit overrides.
 *
 * Who: Forge owners and creators (platformCreators) and billing staff (platformAdminStaff, role "billing").
 * Every change needs a reason and is written to platformAuditLogs and platformBillingEvents (billing changes), and
 * to the department's own activity log (what changed, by whom, when; not the reason).
 *
 * Where things live (the same places the Creator Console uses):
 *   - plan, status, term, limit overrides: platformSubscriptions/{id} (planId, status, currentPeriodEnd, renewalDate,
 *     limitOverrides { maxPersonnel, maxPortalUsers, maxStations }: a number replaces the plan's, 0 = unlimited)
 *   - module overrides: departments/{id}/settings/main disabledModules (off) and extraModules (on beyond the plan)
 * The entitlementsOn* triggers re-derive platformEntitlements/{id}, which the rules and the app enforce.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { ALWAYS_ON_MODULES, MODULE_KEYS } = require("./moduleCatalog");

const STATUSES = ["trial", "active", "past_due", "suspended", "cancelled"];
const LIMIT_KEYS = ["maxPersonnel", "maxPortalUsers", "maxStations"];
const PROTECTED_IDS = new Set(["forge-demo", "__forge-platform__", "platform"]);
const MIN_REASON = 8;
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

async function requirePlanStaff(db, auth) {
  if (!auth?.uid) throw new HttpsError("unauthenticated", "Sign in first.");
  const [creator, adminStaff] = await Promise.all([db.doc(`platformCreators/${auth.uid}`).get(), db.doc(`platformAdminStaff/${auth.uid}`).get()]);
  const c = creator.data() || {};
  const a = adminStaff.data() || {};
  const allowed = (creator.exists && c.status === "active") || (adminStaff.exists && a.status === "active" && a.role === "billing");
  if (!allowed) throw new HttpsError("permission-denied", "Forge owner, creator or billing access is required.");
  return { uid: auth.uid, name: clean(c.displayName || a.displayName || a.name || auth.token?.name || auth.token?.email || "Forge staff", 120) };
}

async function requireDepartment(db, departmentId) {
  const snap = await db.doc(`platformDepartments/${departmentId}`).get();
  if (!snap.exists) throw new HttpsError("not-found", "Department not found.");
  return snap.data() || {};
}

function logs(batch, db, departmentId, actor, { action, summary, reason, tenantSummary, billing }) {
  const at = nowIso();
  batch.set(db.collection("platformAuditLogs").doc(), {
    action, module: "Forge Admin", recordId: departmentId, summary, reason, actorUid: actor.uid, actorName: actor.name, created_at: at,
  });
  if (billing) {
    batch.set(db.collection("platformBillingEvents").doc(), {
      departmentId, action, summary, reason, actorUid: actor.uid, actorName: actor.name, createdAt: at,
    });
  }
  batch.set(db.collection(`departments/${departmentId}/auditLogs`).doc(), {
    action, module: "Subscription", actorUid: actor.uid, actorName: `${actor.name} (Forge)`, summary: tenantSummary || summary, created_at: at, createdAt: at,
  });
}

/** Move a department to another plan. */
async function setPlan(db, request) {
  const actor = await requirePlanStaff(db, request.auth);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const reason = reasonFrom(request.data?.reason);
  const planId = clean(request.data?.planId, 128);
  const registry = await requireDepartment(db, departmentId);
  const plan = planId ? await db.doc(`platformSubscriptionPlans/${planId}`).get() : null;
  if (!plan?.exists) throw new HttpsError("invalid-argument", "That plan doesn't exist.");
  if (plan.data()?.active === false || plan.data()?.status === "retired") throw new HttpsError("failed-precondition", "That plan is retired.");
  const subRef = db.doc(`platformSubscriptions/${departmentId}`);
  const before = (await subRef.get()).data() || {};
  if (before.planId === planId) throw new HttpsError("failed-precondition", "The department is already on that plan.");

  const planName = clean(plan.data()?.name || planId, 120);
  const batch = db.batch();
  batch.set(subRef, { departmentId, departmentName: registry.name || departmentId, planId, updatedAt: nowIso(), updatedBy: actor.uid }, { merge: true });
  logs(batch, db, departmentId, actor, {
    action: "subscription.plan_changed",
    summary: `Moved ${registry.name || departmentId} from ${before.planId || "no plan"} to ${planName}`,
    reason,
    tenantSummary: `Forge moved this department to the ${planName} plan.`,
    billing: true,
  });
  await batch.commit();
  return { departmentId, planId };
}

/** Billing status and the end of the current term. Keeps the registry's active/inactive in step, as the console does. */
async function setBilling(db, request) {
  const actor = await requirePlanStaff(db, request.auth);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const reason = reasonFrom(request.data?.reason);
  const status = clean(request.data?.status, 20);
  if (!STATUSES.includes(status)) throw new HttpsError("invalid-argument", "Unknown billing status.");
  const termEnd = clean(request.data?.currentPeriodEnd, 10);
  if (termEnd && !/^\d{4}-\d{2}-\d{2}$/.test(termEnd)) throw new HttpsError("invalid-argument", "Use a date like 2027-06-30 for the term end.");
  const registry = await requireDepartment(db, departmentId);
  const subRef = db.doc(`platformSubscriptions/${departmentId}`);
  const before = (await subRef.get()).data() || {};
  const now = nowIso();

  const update = { departmentId, status, updatedAt: now, updatedBy: actor.uid };
  if (status === "trial" && termEnd) update.trialEndsAt = termEnd;
  if (termEnd) Object.assign(update, { currentPeriodEnd: termEnd, renewalDate: termEnd });

  const batch = db.batch();
  batch.set(subRef, update, { merge: true });
  if (termEnd) {
    const term = { startDate: String(before.currentPeriodStart || now).slice(0, 10), expirationDate: termEnd };
    batch.set(db.doc(`departments/${departmentId}/settings/main`), { departmentId, subscription: term, updatedAt: now }, { merge: true });
    batch.set(db.doc(`platformDepartments/${departmentId}`), { subscription: term, updatedAt: now }, { merge: true });
  }
  // Billing only moves a department between active and inactive. It never touches an archived department or one
  // suspended from Forge Admin's Status tab (registry "suspended"): those are lifecycle decisions.
  const current = String(registry.status || "active");
  if (["active", "inactive", ""].includes(current)) {
    const next = status === "suspended" || status === "cancelled" ? "inactive" : "active";
    if (next !== current) {
      batch.set(db.doc(`platformDepartments/${departmentId}`), { status: next, updatedAt: now, updatedBy: actor.uid }, { merge: true });
      batch.set(db.doc(`departments/${departmentId}/profile/main`), { status: next, updatedAt: now }, { merge: true });
    }
  }
  logs(batch, db, departmentId, actor, {
    action: "subscription.billing_changed",
    summary: `Billing for ${registry.name || departmentId}: ${before.status || "none"} → ${status}${termEnd ? `, term ends ${termEnd}` : ""}`,
    reason,
    tenantSummary: `Forge updated this department's subscription (${status.replace("_", " ")}${termEnd ? `, through ${termEnd}` : ""}).`,
    billing: true,
  });
  await batch.commit();
  return { departmentId, status, currentPeriodEnd: termEnd || before.currentPeriodEnd || null };
}

/** One module: "on" (even beyond the plan), "off", or "inherit" (follow the plan). */
async function setModule(db, request) {
  const actor = await requirePlanStaff(db, request.auth);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const reason = reasonFrom(request.data?.reason);
  const moduleKey = clean(request.data?.moduleKey, 60);
  const mode = clean(request.data?.mode, 10);
  if (!MODULE_KEYS.includes(moduleKey)) throw new HttpsError("invalid-argument", "Unknown module.");
  if (ALWAYS_ON_MODULES.includes(moduleKey)) throw new HttpsError("failed-precondition", "That module is always on.");
  if (!["on", "off", "inherit"].includes(mode)) throw new HttpsError("invalid-argument", "Choose on, off or follow the plan.");
  const registry = await requireDepartment(db, departmentId);
  const settingsRef = db.doc(`departments/${departmentId}/settings/main`);
  const settings = (await settingsRef.get()).data() || {};
  const without = (list) => (Array.isArray(list) ? list.filter((key) => key !== moduleKey) : []);
  const disabledModules = mode === "off" ? [...without(settings.disabledModules), moduleKey] : without(settings.disabledModules);
  const extraModules = mode === "on" ? [...without(settings.extraModules), moduleKey] : without(settings.extraModules);

  const batch = db.batch();
  batch.set(settingsRef, { departmentId, disabledModules, extraModules, updatedAt: nowIso() }, { merge: true });
  logs(batch, db, departmentId, actor, {
    action: "entitlements.module_override",
    summary: `${registry.name || departmentId}: module ${moduleKey} ${mode === "inherit" ? "follows the plan" : `switched ${mode}`}`,
    reason,
    tenantSummary: mode === "inherit" ? `Forge set ${moduleKey} to follow the plan.` : `Forge switched ${moduleKey} ${mode}.`,
  });
  await batch.commit();
  return { departmentId, moduleKey, mode };
}

/** One limit: a number replaces the plan's (0 = unlimited); null goes back to the plan. */
async function setLimit(db, request) {
  const actor = await requirePlanStaff(db, request.auth);
  const departmentId = departmentIdFrom(request.data?.departmentId);
  const reason = reasonFrom(request.data?.reason);
  const limitKey = clean(request.data?.limitKey, 40);
  if (!LIMIT_KEYS.includes(limitKey)) throw new HttpsError("invalid-argument", "Unknown limit.");
  const raw = request.data?.value;
  const value = raw === null || raw === undefined || raw === "" ? null : Number(raw);
  if (value !== null && (!Number.isInteger(value) || value < 0 || value > 100000)) throw new HttpsError("invalid-argument", "A limit is a whole number from 0 (unlimited) to 100,000.");
  const registry = await requireDepartment(db, departmentId);
  const subRef = db.doc(`platformSubscriptions/${departmentId}`);
  const subSnap = await subRef.get();
  const before = subSnap.data() || {};
  const limitOverrides = { ...(before.limitOverrides || {}) };
  if (value === null) delete limitOverrides[limitKey];
  else limitOverrides[limitKey] = value;

  const batch = db.batch();
  // update() replaces the whole map; a merge-set would keep a removed key.
  if (subSnap.exists) batch.update(subRef, { limitOverrides, updatedAt: nowIso(), updatedBy: actor.uid });
  else batch.set(subRef, { departmentId, limitOverrides, updatedAt: nowIso(), updatedBy: actor.uid });
  logs(batch, db, departmentId, actor, {
    action: "entitlements.limit_override",
    summary: `${registry.name || departmentId}: ${limitKey} ${value === null ? "follows the plan" : `set to ${value === 0 ? "unlimited" : value}`}`,
    reason,
    tenantSummary: value === null ? `Forge set the ${limitKey} limit to follow the plan.` : `Forge set the ${limitKey} limit to ${value === 0 ? "unlimited" : value}.`,
    billing: true,
  });
  await batch.commit();
  return { departmentId, limitKey, value };
}

module.exports = { LIMIT_KEYS, STATUSES, requirePlanStaff, setBilling, setLimit, setModule, setPlan };
