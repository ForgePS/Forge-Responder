/**
 * Permits and plan review (docs/parity/PLAN.md, workstream 4): the pure rules, with no
 * Firebase, so they can be unit tested. The browser keeps the same lists in
 * src/lib/permits/permitConstants.js (tests/unit/permits.test.mjs checks they match).
 */

// ---------------------------------------------------------------- permits

/** IFC 105.5 operational permits and 105.6 construction permits. */
const PERMIT_CATEGORIES = ["operational", "construction"];

/**
 * Where a permit record is in its life:
 *   submitted -> in_review -> approved -> issued -> expired | revoked
 *                          \-> denied
 *   submitted | in_review | approved -> withdrawn
 */
const PERMIT_STATUSES = ["submitted", "in_review", "approved", "denied", "issued", "expired", "revoked", "withdrawn"];
const PERMIT_OPEN_STATUSES = ["submitted", "in_review", "approved"];
const PERMIT_FINAL_STATUSES = ["denied", "expired", "revoked", "withdrawn"];

const FEE_MODES = ["none", "flat", "schedule"];
const PAYMENT_METHODS = ["cash", "check", "card", "ach", "online", "other"];
const FEE_STATUSES = ["none", "unpaid", "partially_paid", "paid", "waived"];

/** Which statuses each permit action may start from. */
const PERMIT_TRANSITIONS = {
  startReview: ["submitted"],
  approve: ["submitted", "in_review"],
  deny: ["submitted", "in_review"],
  issue: ["approved"],
  revoke: ["issued"],
  withdraw: ["submitted", "in_review", "approved"],
  renew: ["issued", "expired"],
  edit: ["submitted", "in_review", "approved"],
  conditions: ["submitted", "in_review", "approved", "issued"],
  fee: ["submitted", "in_review", "approved", "issued"],
  inspection: ["in_review", "approved", "issued"],
  documents: ["submitted", "in_review", "approved", "issued"],
};

function canTransition(action, status) {
  return (PERMIT_TRANSITIONS[action] || []).includes(status);
}

// ---------------------------------------------------------------- plan review

const PLAN_REVIEW_TYPES = [
  "new_construction",
  "tenant_finish",
  "sprinkler",
  "fire_alarm",
  "suppression",
  "hood",
  "site_access",
  "other",
];

/** Outcome of one review cycle. */
const CYCLE_OUTCOMES = ["approved", "approved_conditions", "revise_resubmit", "denied"];

/**
 * A submittal's status:
 *   received -> in_review -> awaiting_resubmittal -> (resubmitted) in_review -> ...
 *                         -> approved | approved_conditions | denied
 *   received | in_review | awaiting_resubmittal -> withdrawn
 */
const SUBMITTAL_STATUSES = ["received", "in_review", "awaiting_resubmittal", "approved", "approved_conditions", "denied", "withdrawn"];
const SUBMITTAL_OPEN_STATUSES = ["received", "in_review", "awaiting_resubmittal"];
const COMMENT_SEVERITIES = ["required", "advisory"];
const COMMENT_STATUSES = ["open", "resolved", "withdrawn"];

/** Submittal status after a cycle with this outcome. */
function statusAfterOutcome(outcome) {
  return outcome === "revise_resubmit" ? "awaiting_resubmittal" : outcome;
}

// ---------------------------------------------------------------- numbers

/** Counter document id per kind and year, e.g. "permit-2026". */
function counterId(kind, year) {
  return `${kind}-${year}`;
}

/** "FP-2026-0042". Prefix: letters, digits and dashes, 1 to 12 characters. */
function formatNumber(prefix, year, sequence, padding = 4) {
  const pad = Math.min(Math.max(Number(padding) || 4, 1), 8);
  return `${prefix}-${year}-${String(sequence).padStart(pad, "0")}`;
}

function cleanPrefix(value, fallback) {
  const v = String(value ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{1,12}$/.test(v) ? v : fallback;
}

/** The counter's next value: one past the stored value (never goes down). */
function nextSequence(stored) {
  const n = Number(stored);
  return (Number.isInteger(n) && n > 0 ? n : 0) + 1;
}

// ---------------------------------------------------------------- dates

const DAY_MS = 86_400_000;

function isDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** YYYY-MM-DD for a Date in a time zone (default America/Chicago, the app's billing zone). */
function dayIn(date = new Date(), timeZone = "America/Chicago") {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function addDays(day, days) {
  const ms = Date.parse(`${day}T00:00:00Z`) + Math.round(Number(days) || 0) * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (dates or ISO times); negative when `to` is earlier. */
function daysBetween(from, to) {
  const a = Date.parse(String(from).length === 10 ? `${from}T00:00:00Z` : from);
  const b = Date.parse(String(to).length === 10 ? `${to}T00:00:00Z` : to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.floor((b - a) / DAY_MS);
}

/**
 * When a permit issued on `effectiveDate` expires: the type's term in days (0 = no set
 * expiration), or the operational end date when the application gives one and it is
 * sooner. Returns "" for no expiration.
 */
function expirationFor(effectiveDate, termDays, endDate = "") {
  const term = Math.max(0, Math.round(Number(termDays) || 0));
  const byTerm = term ? addDays(effectiveDate, term - 1) : "";
  if (endDate && isDate(endDate) && endDate >= effectiveDate) {
    return byTerm && byTerm < endDate ? byTerm : endDate;
  }
  return byTerm;
}

/**
 * Which reminder (days before expiration) is due now for an issued permit, or null.
 * `reminderDays` is the department's list (e.g. [30, 7]); each is sent once.
 */
function dueReminder(permit, today, reminderDays = [30, 7]) {
  if (permit?.status !== "issued" || !isDate(permit.expiresOn)) return null;
  const left = daysBetween(today, permit.expiresOn);
  if (left === null || left < 0) return null;
  const sent = new Set((permit.remindersSent || []).map(Number));
  const due = [...new Set(reminderDays.map(Number).filter((d) => Number.isInteger(d) && d > 0))]
    .sort((a, b) => a - b)
    .find((d) => left <= d && !sent.has(d));
  return due === undefined ? null : due;
}

/** Whether an issued permit has passed its expiration date. */
function isPastExpiration(permit, today) {
  return permit?.status === "issued" && isDate(permit.expiresOn) && permit.expiresOn < today;
}

function cleanReminderDays(values) {
  const list = Array.isArray(values) ? values : [];
  const days = [...new Set(list.map((v) => Math.round(Number(v))).filter((d) => Number.isInteger(d) && d >= 1 && d <= 365))];
  return days.sort((a, b) => b - a).slice(0, 4);
}

// ---------------------------------------------------------------- money

/** Dollars rounded to cents; null when not a non-negative number. */
function money(value) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) return null;
  return Math.round(n * 100) / 100;
}

const cents = (dollars) => Math.round((Number(dollars) || 0) * 100);

/** Fee totals from the fee and the payments that aren't voided. */
function feeSummary(fee, payments = []) {
  const amount = cents(fee?.amount);
  const paid = payments.filter((p) => !p.voidedAt).reduce((sum, p) => sum + cents(p.amount), 0);
  const balance = Math.max(0, amount - paid);
  let status;
  if (fee?.waivedAt) status = "waived";
  else if (!amount) status = "none";
  else if (paid >= amount) status = "paid";
  else if (paid > 0) status = "partially_paid";
  else status = "unpaid";
  return { amountPaid: paid / 100, balanceDue: fee?.waivedAt ? 0 : balance / 100, feeStatus: status };
}

/** Whether the fee no longer stands in the way of issuing. */
function feeSettled(summary) {
  return ["none", "paid", "waived"].includes(summary.feeStatus);
}

// ---------------------------------------------------------------- inspections

/** An inspection counts as passed when it is completed with a result that starts with "Pass". */
function inspectionPassed(inspection) {
  if (!inspection) return false;
  const status = String(inspection.status || "").toLowerCase();
  const result = String(inspection.result || "").trim().toLowerCase();
  return status === "completed" && /^pass/.test(result);
}

/** Required inspection types that have no passed inspection among the linked ones. */
function missingInspections(requiredTypes, linkedInspections) {
  return (requiredTypes || []).filter((type) => !(linkedInspections || [])
    .some((i) => i.inspectionTypeId === type.id && inspectionPassed(i)));
}

// ---------------------------------------------------------------- comments

/** Comments that block approval: required ones still open. */
function blockingComments(comments) {
  return (comments || []).filter((c) => c.severity === "required" && c.status === "open");
}

/** Short citation like "IFC 903.3.1.1 NFPA 13 sprinkler systems". */
function citationLabel(codeRef) {
  if (!codeRef) return "";
  return [codeRef.publicationLabel, codeRef.sectionNumber, codeRef.sectionTitle].filter(Boolean).join(" ").trim();
}

/** Turnaround in calendar days from received to decided (null while undecided). */
function turnaroundDays(cycle) {
  if (!cycle?.receivedAt || !cycle?.decidedAt) return null;
  return Math.max(0, daysBetween(cycle.receivedAt, cycle.decidedAt));
}

module.exports = {
  PERMIT_CATEGORIES,
  PERMIT_STATUSES,
  PERMIT_OPEN_STATUSES,
  PERMIT_FINAL_STATUSES,
  PERMIT_TRANSITIONS,
  FEE_MODES,
  FEE_STATUSES,
  PAYMENT_METHODS,
  PLAN_REVIEW_TYPES,
  CYCLE_OUTCOMES,
  SUBMITTAL_STATUSES,
  SUBMITTAL_OPEN_STATUSES,
  COMMENT_SEVERITIES,
  COMMENT_STATUSES,
  canTransition,
  statusAfterOutcome,
  counterId,
  formatNumber,
  cleanPrefix,
  nextSequence,
  isDate,
  dayIn,
  addDays,
  daysBetween,
  expirationFor,
  dueReminder,
  isPastExpiration,
  cleanReminderDays,
  money,
  feeSummary,
  feeSettled,
  inspectionPassed,
  missingInspections,
  blockingComments,
  citationLabel,
  turnaroundDays,
};
