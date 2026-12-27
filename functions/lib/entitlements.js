/**
 * Per-department entitlements: what a department may use, kept by the server
 * at platformEntitlements/<departmentId> (only Cloud Functions write it; the
 * Firestore rules read it to block writes to switched-off modules and adds
 * past a plan limit).
 *
 *   { departmentId, planId, status,
 *     modules: [...module keys],
 *     limits: { maxPersonnel, maxPortalUsers, maxStations },   // 0 = unlimited
 *     usage:  { personnel, portalUsers, stations },
 *     updatedAt }
 *
 * modules = the plan's `modules` (all modules when the plan lists none), plus
 * the department's `extraModules` (switched on beyond the plan), minus its
 * `disabledModules` (both in settings/main, set by platform staff). Storing what
 * is switched OFF means new modules appear for everyone automatically.
 * Dashboard and System Admin are always on.
 *
 * limits = the plan's limits, unless the subscription has `limitOverrides`
 * (Forge Admin): a number there replaces the plan's (0 = unlimited).
 */
const { countListItems } = require("./listStore");
const { ALWAYS_ON_MODULES, MODULE_KEYS } = require("./moduleCatalog");

const PERSONNEL_LIST = "hlfd-rms-personnel";

function knownModules(list) {
  return Array.isArray(list) ? list.filter((key) => MODULE_KEYS.includes(key)) : [];
}

/** Effective module list (pure, for tests and the app). */
function effectiveModules({ planModules, disabledModules, extraModules } = {}) {
  const planned = knownModules(planModules);
  const off = knownModules(disabledModules);
  const extra = knownModules(extraModules);
  return MODULE_KEYS.filter((key) => ALWAYS_ON_MODULES.includes(key)
    || ((!planned.length || planned.includes(key) || extra.includes(key)) && !off.includes(key)));
}

/** A subscription's override for one limit wins over the plan's (pure). */
function limitWithOverride(planValue, overrides = {}, key) {
  return overrides && Object.prototype.hasOwnProperty.call(overrides, key) && overrides[key] !== null
    ? limitValue(overrides[key])
    : limitValue(planValue);
}

function limitValue(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Stations a department has configured (station details, else station names). */
function stationCount(profile = {}) {
  if (Array.isArray(profile.stationDetails) && profile.stationDetails.length) return profile.stationDetails.length;
  return Array.isArray(profile.stations) ? profile.stations.length : 0;
}

async function computeEntitlements(db, departmentId) {
  const [subSnap, settingsSnap, profileSnap, membersSnap] = await Promise.all([
    db.doc(`platformSubscriptions/${departmentId}`).get(),
    db.doc(`departments/${departmentId}/settings/main`).get(),
    db.doc(`departments/${departmentId}/profile/main`).get(),
    db.collection(`departments/${departmentId}/users`).where("status", "==", "active").get(),
  ]);
  const sub = subSnap.exists ? subSnap.data() || {} : {};
  const planId = String(sub.planId || "");
  const plan = planId ? (await db.doc(`platformSubscriptionPlans/${planId}`).get()).data() || {} : {};
  const settings = settingsSnap.exists ? settingsSnap.data() || {} : {};

  return {
    departmentId,
    planId,
    status: String(sub.status || ""),
    modules: effectiveModules({ planModules: plan.modules, disabledModules: settings.disabledModules, extraModules: settings.extraModules }),
    limits: {
      maxPersonnel: limitWithOverride(plan.maxPersonnel ?? plan.maxStudents, sub.limitOverrides, "maxPersonnel"),
      maxPortalUsers: limitWithOverride(plan.maxPortalUsers, sub.limitOverrides, "maxPortalUsers"),
      maxStations: limitWithOverride(plan.maxStations ?? plan.maxAcademyTenants, sub.limitOverrides, "maxStations"),
    },
    usage: {
      personnel: await countListItems(db, departmentId, PERSONNEL_LIST),
      portalUsers: membersSnap.docs.filter((d) => !d.data().isPlatformCreator).length,
      stations: stationCount(profileSnap.exists ? profileSnap.data() : {}),
    },
  };
}

async function refreshDepartment(db, departmentId) {
  if (!departmentId) return null;
  const entitlements = await computeEntitlements(db, departmentId);
  await db.doc(`platformEntitlements/${departmentId}`).set({ ...entitlements, updatedAt: new Date().toISOString() });
  return entitlements;
}

async function departmentIds(db) {
  return (await db.collection("platformDepartments").get()).docs.map((d) => d.id);
}

async function refreshAll(db) {
  const results = [];
  for (const id of await departmentIds(db)) {
    results.push(await refreshDepartment(db, id));
  }
  return results;
}

async function refreshForPlan(db, planId) {
  const subs = await db.collection("platformSubscriptions").where("planId", "==", planId).get();
  for (const doc of subs.docs) await refreshDepartment(db, doc.id);
  return subs.size;
}

/** True when a settings write changed the switched-off or extra modules (other edits don't matter). */
function modulesChanged(before = {}, after = {}) {
  return ["disabledModules", "extraModules"].some((field) =>
    JSON.stringify(before?.[field] ?? null) !== JSON.stringify(after?.[field] ?? null));
}

function stationsChanged(before = {}, after = {}) {
  return stationCount(before || {}) !== stationCount(after || {});
}

module.exports = {
  PERSONNEL_LIST,
  effectiveModules,
  limitWithOverride,
  stationCount,
  computeEntitlements,
  refreshDepartment,
  refreshAll,
  refreshForPlan,
  modulesChanged,
  stationsChanged,
};
