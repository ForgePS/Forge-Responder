/**
 * Everything a brand-new department is made of, as plain data: profile, settings, default
 * roles, the public registry record and the web address record. Pure (no Firestore), so the
 * Creator Console (registerPlatformDepartment) and the server (functions/lib/tenantLifecycle.js,
 * via the generated copy in functions/lib/generated/departmentShell.cjs) build the same thing.
 *
 * After changing this file or anything it imports, run `npm run build:functions-shared`.
 */
import { defaultRoles } from "../data/defaultRoles.js";
import { resolveDepartmentSettingsDefaults } from "../data/tenants/index.js";
import { buildDepartmentGatewayRecord, buildNewDepartmentProfile, slugifyDepartmentId } from "./departmentProvisioning.js";
import { applyPlatformToDepartmentSettings, normalizePlatformConfig } from "./platformInheritance.js";
import { defaultSubscriptionDates, normalizeSubscription } from "./subscriptionUtils.js";
import { normalizeDepartmentStateId } from "./departmentBranchUtils.js";
import { addDaysIso, SUBSCRIPTION_STATUSES } from "../data/platformSubscriptions.js";

/**
 * @returns {{ profile: object, subscription: object, term: object, writes: { path: string, data: object }[] }}
 * `term` is the start and end dates chosen (or the default term); `subscription` is what settings store.
 * Each write is a merge-set; apply them all in one batch.
 */
export function buildDepartmentShell(departmentId, profile = {}, platformConfigInput = {}, now = new Date().toISOString()) {
  const platformConfig = normalizePlatformConfig(platformConfigInput);
  const profileSubscription = normalizeSubscription(profile.subscription);
  const subscription = profileSubscription.startDate && profileSubscription.expirationDate
    ? profileSubscription
    : defaultSubscriptionDates(new Date(now));
  const departmentProfile = buildNewDepartmentProfile(departmentId, profile, platformConfig);
  const departmentSettings = applyPlatformToDepartmentSettings(
    { ...resolveDepartmentSettingsDefaults(departmentId), departmentId, subscription },
    platformConfig,
    departmentId
  );
  const gatewayRecord = buildDepartmentGatewayRecord(departmentId, departmentProfile);

  const writes = [
    { path: `departments/${departmentId}/profile/main`, data: { ...departmentProfile, createdAt: now, updatedAt: now } },
    // New departments get the setup wizard on their admin's first sign-in.
    { path: `departments/${departmentId}/settings/main`, data: { ...departmentSettings, onboardingRequired: true, createdAt: now, updatedAt: now } },
    ...defaultRoles.map((role) => ({ path: `departments/${departmentId}/roles/${role.id}`, data: { ...role, createdAt: now, updatedAt: now } })),
    {
      path: `platformDepartments/${departmentId}`,
      data: {
        id: departmentId,
        name: departmentProfile.name,
        shortName: departmentProfile.shortName,
        branchLabel: departmentProfile.branchLabel,
        status: departmentProfile.status || "active",
        stateId: normalizeDepartmentStateId(departmentProfile.stateId, departmentProfile.address),
        address: departmentProfile.address || "",
        city: departmentProfile.city || "",
        zip: departmentProfile.zip || "",
        subscription: departmentSettings.subscription,
        createdAt: now,
        updatedAt: now,
      },
    },
    { path: `rmsGateways/${departmentId}`, data: { ...gatewayRecord, createdAt: now, updatedAt: now } },
  ];

  return { profile: departmentProfile, subscription: departmentSettings.subscription, term: subscription, writes };
}

/**
 * The first platformSubscriptions record for a department. Departments are approved by hand,
 * so a new one is active; a trial only when asked for, complimentary only when asked for.
 */
export function buildInitialSubscription({
  departmentId,
  departmentName = "",
  legacy = {},
  billingContactEmail = "",
  trial = false,
  complimentary = false,
  planId,
  userId = "",
  now = new Date().toISOString(),
} = {}) {
  const today = now.slice(0, 10);
  const term = normalizeSubscription(legacy);
  const isTrial = !complimentary && trial === true;
  const periodStart = term.startDate || today;
  const periodEnd = term.expirationDate || addDaysIso(today, isTrial ? 30 : 365);

  return {
    departmentId,
    departmentName: departmentName || departmentId,
    planId: planId ?? (complimentary ? "enterprise" : "standard"),
    status: isTrial ? SUBSCRIPTION_STATUSES.TRIAL : SUBSCRIPTION_STATUSES.ACTIVE,
    billingCycle: complimentary ? "complimentary" : "monthly",
    currency: "USD",
    amountCents: 0,
    // The trial runs for the term chosen when the department was created (billing
    // reminders key off this date), not a fixed 30 days.
    trialEndsAt: isTrial ? periodEnd : "",
    currentPeriodStart: periodStart,
    currentPeriodEnd: periodEnd,
    renewalDate: periodEnd,
    billingContactEmail,
    paymentMethod: "manual",
    autoRenew: true,
    createdAt: now,
    updatedAt: now,
    updatedBy: userId,
  };
}

export { slugifyDepartmentId };
