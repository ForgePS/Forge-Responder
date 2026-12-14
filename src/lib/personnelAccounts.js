/**
 * Sign-in accounts for personnel records.
 *
 * Saving a person who has an email address and no sign-in yet creates their
 * FORGE account and department membership (createDepartmentUser), with the role
 * picked on the form, and emails them a link to choose a password. Only people
 * who can manage users do this; for everyone else the record saves as before.
 */

export const NO_ACCOUNT = "none";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function personnelEmail(person = {}) {
  return String(person.email || "").trim().toLowerCase();
}

/** Whether saving this record should make (or ask about) a sign-in account. */
export function needsAccountDecision(person = {}, { canManageUsers = false, memberEmails = new Map() } = {}) {
  const email = personnelEmail(person);
  return Boolean(canManageUsers && EMAIL_PATTERN.test(email) && !person.accountUid && !memberEmails.has(email));
}

/** Roles the account can be given, in a stable order, without the platform creator role. */
export function accountRoleOptions(rolesById = {}) {
  return Object.entries(rolesById || {})
    .filter(([id]) => id && id !== "creator")
    .map(([id, role]) => ({ id, name: String(role?.name || id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Message for the account step after the profile itself saved. */
export function accountResultMessage(result = {}, email = "") {
  if (result.status === "already_member") return `${email} already has a sign-in for this department; it's now linked to this profile.`;
  const verb = result.status === "linked" ? `Added the existing FORGE account ${email} to the department` : `Created a sign-in for ${email}`;
  if (result.emailStatus === "sent") {
    return result.status === "linked" ? `${verb} and emailed them.` : `${verb} and emailed them a link to choose a password.`;
  }
  if (result.setupLink) return `${verb}, but the email didn't go out. Send them this link to choose a password: ${result.setupLink}`;
  return `${verb}.`;
}
