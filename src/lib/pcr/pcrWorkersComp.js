/**
 * Workers' compensation and employee information for the Billing step of a patient care report (pure; unit tested).
 *
 * What NEMSIS has is kept in NEMSIS, so it is exported and billed like any other field:
 *   - work-related illness or injury (eSituation.14), occupation (eSituation.16) and industry (eSituation.15)
 *   - the employer (ePayment.EmployerGroup: name, phone, address)
 *   - the workers' comp carrier as an insurance row whose relationship to the insured is "Employee" (the patient
 *     works for the insured employer; ePayment.InsuranceGroup: name, phone, policy and group numbers, priority)
 *   - when workers' comp is billed first: primary method of payment "Workers Compensation" (ePayment.01) and payer
 *     type "WC" (ePayment.57, one per report)
 * What NEMSIS doesn't have (claim number, date of injury, employee ID, supervisor and adjuster contacts) is kept on the
 * report as report.workersComp, like the signature notes: in the RMS, FORGE FIELD and the printed report, not in the
 * NEMSIS export.
 */
import { addGroupRow, getValue, groupRows, setLeaf } from "../nemsis/pcrModel.js";

export const WORK_RELATED_EL = "eSituation.14";
export const WORK_RELATED_YES = "9922005";
export const PAYMENT_METHOD_EL = "ePayment.01";
export const WORKERS_COMP_PAYMENT = "2601013";
export const INSURANCE_GROUP = "ePayment.InsuranceGroup";
export const EMPLOYER_GROUP = "ePayment.EmployerGroup";
export const PAYER_TYPE_EL = "ePayment.57";
export const WORKERS_COMP_PAYER = "WC";
export const PRIORITY_EL = "ePayment.11";
export const PRIMARY = "2611003";
export const SECONDARY = "2611005";
export const RELATIONSHIP_EL = "ePayment.22";
export const EMPLOYEE = "2622011";

/** NEMSIS fields in the card, with the wording used there. */
export const EMPLOYEE_FIELDS = [
  { el: "eSituation.16", label: "Occupation" },
  { el: "eSituation.15", label: "Industry" },
];
export const EMPLOYER_FIELDS = [
  { el: "ePayment.33", label: "Employer" },
  { el: "ePayment.39", label: "Employer phone" },
  { el: "ePayment.34", label: "Employer address" },
  { el: "ePayment.35", label: "City" },
  { el: "ePayment.36", label: "State" },
  { el: "ePayment.37", label: "ZIP code" },
];
export const CARRIER_FIELDS = [
  { el: "ePayment.10", label: "Workers' comp carrier" },
  { el: "ePayment.59", label: "Carrier phone" },
  { el: "ePayment.18", label: "Policy number" },
  { el: "ePayment.17", label: "Group or employer number" },
  { el: "ePayment.11", label: "Billing priority" },
];

/** The fields kept on the report (report.workersComp), not in NEMSIS. */
export const WORKERS_COMP_NOTE_FIELDS = [
  { key: "employeeId", label: "Employee ID", part: "employee", max: 40 },
  { key: "injuryAt", label: "Date and time of injury", part: "employee", kind: "datetime", max: 16 },
  { key: "supervisorName", label: "Supervisor or employer contact", part: "contacts", max: 80 },
  { key: "supervisorPhone", label: "Supervisor phone", part: "contacts", kind: "tel", max: 30 },
  { key: "claimNumber", label: "Claim number", part: "carrier", max: 40 },
  { key: "adjusterName", label: "Adjuster", part: "contacts", max: 80 },
  { key: "adjusterPhone", label: "Adjuster phone", part: "contacts", kind: "tel", max: 30 },
  { key: "adjusterEmail", label: "Adjuster email", part: "contacts", kind: "email", max: 120 },
  { key: "notes", label: "Workers' comp notes", part: "notes", kind: "textarea", max: 1000 },
];
const NOTE_KEYS = new Map(WORKERS_COMP_NOTE_FIELDS.map((f) => [f.key, f]));

const text = (value) => String(value ?? "").trim();

/** The stored notes, cleaned: known keys only, trimmed and capped; empty ones dropped. */
export function cleanWorkersComp(notes) {
  const out = {};
  for (const [key, field] of NOTE_KEYS) {
    const value = text(notes?.[key]).slice(0, field.max);
    if (value) out[key] = value;
  }
  return out;
}

/**
 * report.workersComp with one field changed, as typed (capped, not trimmed, so a space between words survives);
 * a blank field is removed. Unknown keys are ignored.
 */
export function withWorkersCompNote(notes, key, value) {
  const next = { ...(notes || {}) };
  const field = NOTE_KEYS.get(key);
  if (!field) return next;
  const typed = String(value ?? "").slice(0, field.max);
  if (typed.trim()) next[key] = typed;
  else delete next[key];
  return next;
}

/** Index of the workers' comp insurance row (the patient is the insured's employee), or -1. */
export function workersCompRowIndex(schema, pcr) {
  return groupRows(schema, pcr, INSURANCE_GROUP).findIndex((_, i) => String(getValue(schema, pcr, RELATIONSHIP_EL, { [INSURANCE_GROUP]: i }) ?? "") === EMPLOYEE);
}

/** The workers' comp insurance row, added (relationship to the insured: Employee) when there isn't one. */
export function ensureWorkersCompRow(schema, pcr) {
  const existing = workersCompRowIndex(schema, pcr);
  if (existing >= 0) return { pcr, index: existing };
  return addGroupRow(schema, pcr, INSURANCE_GROUP, { [RELATIONSHIP_EL]: EMPLOYEE });
}

/** Set one field of the workers' comp insurance row (adding the row first if needed). */
export function setWorkersCompInsurance(schema, pcr, el, value) {
  const { pcr: withRow, index } = ensureWorkersCompRow(schema, pcr);
  return setLeaf(schema, withRow, el, value, { [INSURANCE_GROUP]: index });
}

/**
 * Bill workers' comp first: primary method of payment "Workers Compensation", payer type "WC", and the workers' comp
 * row's billing priority Primary. Any other insurance row marked Primary becomes Secondary, so there is one primary.
 */
export function billWorkersCompFirst(schema, pcr) {
  const { pcr: withRow, index } = ensureWorkersCompRow(schema, pcr);
  let next = setLeaf(schema, setLeaf(schema, withRow, PAYMENT_METHOD_EL, WORKERS_COMP_PAYMENT), PAYER_TYPE_EL, WORKERS_COMP_PAYER);
  groupRows(schema, next, INSURANCE_GROUP).forEach((_, i) => {
    const at = { [INSURANCE_GROUP]: i };
    if (i === index) next = setLeaf(schema, next, PRIORITY_EL, PRIMARY, at);
    else if (String(getValue(schema, next, PRIORITY_EL, at) ?? "") === PRIMARY) next = setLeaf(schema, next, PRIORITY_EL, SECONDARY, at);
  });
  return next;
}

/** Where the report stands on workers' comp. */
export function workersCompState(schema, pcr, notes) {
  const workRelated = String(getValue(schema, pcr, WORK_RELATED_EL) ?? "");
  const rowIndex = workersCompRowIndex(schema, pcr);
  const billedFirst = String(getValue(schema, pcr, PAYMENT_METHOD_EL) ?? "") === WORKERS_COMP_PAYMENT;
  const hasNotes = Object.keys(cleanWorkersComp(notes)).length > 0;
  return {
    workRelated,
    rowIndex,
    billedFirst,
    // The claim, carrier and contacts are shown for a work-related injury, or when any of them is already filled in.
    open: workRelated === WORK_RELATED_YES || billedFirst || rowIndex >= 0 || hasNotes,
  };
}

/**
 * What's missing for billing a work-related injury: [{ code, message, el, at }]. Empty unless it's work-related.
 */
export function workersCompGaps(schema, pcr) {
  if (String(getValue(schema, pcr, WORK_RELATED_EL) ?? "") !== WORK_RELATED_YES) return [];
  const gaps = [];
  if (!text(getValue(schema, pcr, "ePayment.33"))) {
    gaps.push({ code: "work-related-no-employer", el: "ePayment.33", at: {}, message: "The injury is work-related, but the employer isn't charted. Add it under Workers' compensation for billing." });
  }
  const row = workersCompRowIndex(schema, pcr);
  if (row < 0 || !text(getValue(schema, pcr, "ePayment.10", { [INSURANCE_GROUP]: row }))) {
    gaps.push({ code: "work-related-no-carrier", el: "ePayment.10", at: { [INSURANCE_GROUP]: Math.max(row, 0) }, message: "The injury is work-related, but no workers' comp carrier is charted. Add it under Workers' compensation for billing." });
  }
  return gaps;
}

/** Label/value pairs for printing (report.workersComp). */
export function workersCompNoteRows(notes) {
  const clean = cleanWorkersComp(notes);
  return WORKERS_COMP_NOTE_FIELDS.filter((f) => clean[f.key]).map((f) => ({
    label: f.label,
    value: f.kind === "datetime" ? clean[f.key].replace("T", " ") : clean[f.key],
  }));
}
