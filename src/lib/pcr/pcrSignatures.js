/**
 * The signatures a report can need, each a NEMSIS signature row (eOther.SignatureGroup) that charting screens show as
 * its own card:
 *   - Patient: the patient (or a representative) signs for treatment, privacy notice and billing.
 *   - Receiving facility: hospital staff sign for the transfer of care.
 *   - Crew: the primary care provider signs the report.
 *   - Driver: when the patient can't sign, a crew member signs for billing (release for billing).
 *   - Witness: someone who saw a refusal (or the patient's inability to sign).
 *   - Refusal: the patient (or a representative) signs a refusal of care or transport (pcrRefusal.js).
 * Any can be marked "unable to sign" with a NEMSIS signature status (eOther.15 "Not Signed - …") and written
 * documentation. NEMSIS has no free-text field for that explanation, so it is kept on the report itself
 * (report.signatureNotes[role]); the status code is what exports.
 *
 * Which roles a report needs depends on what is charted (signatureContext). A department can make any of them block
 * posting (settings/emsForm requiredSignatures, see pcrForm.js); otherwise missing ones are suggestions.
 *
 * Other signature rows (controlled substance waste, airway verification…) stay in the plain signature list.
 * Pure: no Firebase, no React.
 */
import {
  SIGNATURE_GROUP,
  addGroupRow,
  clearSignature,
  fieldPath,
  getValue,
  groupRows,
  setLeaf,
  setSignature,
} from "../nemsis/pcrModel.js";
import { REFUSAL_CARD_PATH, REFUSAL_REASONS, isRefusal, refusalSignatureReasons } from "./pcrRefusal.js";

// NEMSIS 3.5.1 codes, from the official enumerations.
const PATIENT = "4512015";
const REPRESENTATIVE = "4512017";
const HEALTHCARE_PROVIDER = "4512005";
const CREW_MEMBER = "4512001"; // EMS Crew Member (Other)
const PRIMARY_PROVIDER = "4512003"; // EMS Primary Care Provider (for this event)
const WITNESS = "4512019";
const HIPAA = "4513001";
const PERMISSION_TO_TREAT = "4513003";
const RELEASE_FOR_BILLING = "4513005";
const TRANSFER_OF_CARE = "4513007";
const PERMISSION_TO_TRANSPORT = "4513019";
const REFUSALS = new Set(REFUSAL_REASONS);
// Reasons that belong to a medication or airway record, not to a role card.
const RECORD_REASONS = new Set(["4513011", "4513013", "4513015"]);
const SIGNED_BY_PATIENT = "4515031";
const SIGNED_NOT_PATIENT = "4515033";
const SIGNED = new Set([SIGNED_BY_PATIENT, SIGNED_NOT_PATIENT]);
export const PAPER_COPY = "4515027";

/** Why a signature wasn't captured on the device (eOther.15), most common first. */
const PATIENT_UNABLE = [
  "4515023", // Unconscious
  "4515013", // Mental status/impaired
  "4515005", // Distress level
  "4515017", // Physical impairment of extremities
  "4515025", // Visually impaired
  "4515035", // Illiterate
  "4515011", // Language barrier
  "4515015", // Minor/child
  "4515037", // Restrained
  "4515039", // Combative or uncooperative
  "4515009", // In law enforcement custody
  "4515003", // Deceased
  "4515019", // Refused
  "4515021", // Transferred care/no access
  "4515001", // Crew called out to another call
  "4515007", // Equipment failure
  PAPER_COPY,
];
const FACILITY_UNABLE = ["4515021", "4515019", "4515001", "4515007", PAPER_COPY];
const CREW_UNABLE = ["4515001", "4515007", PAPER_COPY];
const WITNESS_UNABLE = ["4515019", "4515021", "4515001", "4515007", PAPER_COPY];
// Patient statuses that don't call for a crew member to sign for billing: signed on paper, or refused to sign.
const PATIENT_NOT_UNABLE = new Set([PAPER_COPY, "4515019"]);

// Transport and contact (eDisposition.27 / .30).
const CONTACT_MADE = "4227001";
const TRANSPORT_BY_THIS_UNIT = new Set(["4230001", "4230003"]);

/**
 * Each role: label, who may sign (signers), the reasons offered (reasonChoices), what a new row starts with
 * (defaults, or a function of the report), the unable-to-sign reasons, and `section`: where its card is (the
 * refusal card sits with the disposition).
 */
export const SIGNATURE_ROLES = Object.freeze({
  patient: Object.freeze({
    id: "patient",
    label: "Patient signature",
    signers: [PATIENT, REPRESENTATIVE],
    reasonChoices: [PERMISSION_TO_TREAT, PERMISSION_TO_TRANSPORT, HIPAA, RELEASE_FOR_BILLING],
    defaults: { "eOther.12": PATIENT, "eOther.13": [PERMISSION_TO_TREAT, HIPAA, RELEASE_FOR_BILLING] },
    unableStatuses: PATIENT_UNABLE,
    section: "other",
    hint: "Needed when the patient is transported.",
  }),
  facility: Object.freeze({
    id: "facility",
    label: "Receiving facility signature",
    signers: [HEALTHCARE_PROVIDER],
    reasonChoices: [],
    defaults: { "eOther.12": HEALTHCARE_PROVIDER, "eOther.13": [TRANSFER_OF_CARE] },
    unableStatuses: FACILITY_UNABLE,
    section: "other",
    hint: "Needed when the patient is transported.",
  }),
  crew: Object.freeze({
    id: "crew",
    label: "Crew signature",
    signers: [PRIMARY_PROVIDER],
    reasonChoices: [],
    defaults: { "eOther.12": PRIMARY_PROVIDER },
    unableStatuses: CREW_UNABLE,
    section: "other",
    hint: "The primary care provider signs the report when there was patient contact.",
  }),
  driver: Object.freeze({
    id: "driver",
    label: "Crew member signing for the patient",
    signers: [CREW_MEMBER],
    reasonChoices: [],
    defaults: { "eOther.12": CREW_MEMBER, "eOther.13": [RELEASE_FOR_BILLING] },
    unableStatuses: CREW_UNABLE,
    section: "other",
    hint: "The patient couldn't sign, so a crew member (usually the driver) signs for billing.",
  }),
  witness: Object.freeze({
    id: "witness",
    label: "Witness signature",
    signers: [WITNESS],
    reasonChoices: [],
    defaults: (schema, pcr) => ({ "eOther.12": WITNESS, ...(isRefusal(schema, pcr) ? { "eOther.13": refusalSignatureReasons(schema, pcr) } : {}) }),
    unableStatuses: WITNESS_UNABLE,
    section: "other",
    hint: "Someone who saw the refusal, or saw that the patient couldn't sign (family, police, facility staff).",
  }),
  refusal: Object.freeze({
    id: "refusal",
    label: "Patient refusal signature",
    signers: [PATIENT, REPRESENTATIVE],
    reasonChoices: [...REFUSAL_REASONS],
    defaults: (schema, pcr) => ({ "eOther.12": PATIENT, "eOther.13": refusalSignatureReasons(schema, pcr) }),
    unableStatuses: PATIENT_UNABLE,
    section: "disposition",
    hint: "The patient (or their representative) signs that they refuse against advice.",
  }),
});
export const SIGNATURE_ROLE_IDS = Object.freeze(Object.keys(SIGNATURE_ROLES));
export const PATIENT_SIGNERS = Object.freeze([PATIENT, REPRESENTATIVE]);
export const REPRESENTATIVE_SIGNER = REPRESENTATIVE;

const defaultsFor = (r, schema, pcr) => (typeof r.defaults === "function" ? r.defaults(schema, pcr ?? {}) : r.defaults);
const role = (id) => {
  const r = SIGNATURE_ROLES[id];
  if (!r) throw new Error(`pcrSignatures: unknown signature role ${id}`);
  return r;
};
const atRow = (index) => ({ [SIGNATURE_GROUP]: index });
const list = (v) => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);
const reasonsAt = (schema, pcr, index) => list(getValue(schema, pcr, "eOther.13", atRow(index))).map(String);

/** True when a signature status means it wasn't signed on the device (including "paper copy obtained"). */
export function isUnableStatus(status) {
  return Boolean(status) && !SIGNED.has(String(status));
}

function rowRole(schema, pcr, index) {
  const at = atRow(index);
  const signer = String(getValue(schema, pcr, "eOther.12", at) ?? "");
  const reasons = reasonsAt(schema, pcr, index);
  if (reasons.some((r) => RECORD_REASONS.has(r))) return "";
  if (signer === WITNESS) return "witness";
  if (signer === PRIMARY_PROVIDER && !reasons.includes(TRANSFER_OF_CARE)) return "crew";
  if (signer === CREW_MEMBER && reasons.includes(RELEASE_FOR_BILLING)) return "driver";
  if (reasons.includes(TRANSFER_OF_CARE) && !PATIENT_SIGNERS.includes(signer)) return "facility";
  if (PATIENT_SIGNERS.includes(signer) && reasons.some((r) => REFUSALS.has(r))) return "refusal";
  if (PATIENT_SIGNERS.includes(signer) && !reasons.includes(TRANSFER_OF_CARE)) return "patient";
  return "";
}

/** Index of the signature row that holds a role's signature, or -1. The first matching row wins. */
export function roleRowIndex(schema, pcr, roleId) {
  role(roleId);
  const rows = groupRows(schema, pcr, SIGNATURE_GROUP);
  return rows.findIndex((_, index) => rowRole(schema, pcr, index) === roleId);
}

/** Indexes of the signature rows the role cards show (to leave out of the plain signature list). */
export function roleRowIndexes(schema, pcr) {
  return SIGNATURE_ROLE_IDS.map((id) => roleRowIndex(schema, pcr, id)).filter((i) => i >= 0);
}

/** The role's row, made with its defaults when there isn't one yet. Returns { pcr, at }. */
export function ensureRoleRow(schema, pcr, roleId) {
  const r = role(roleId);
  const found = roleRowIndex(schema, pcr, roleId);
  if (found >= 0) return { pcr, at: atRow(found) };
  const added = addGroupRow(schema, pcr ?? {}, SIGNATURE_GROUP, {});
  const at = atRow(added.index);
  let next = added.pcr;
  for (const [el, value] of Object.entries(defaultsFor(r, schema, pcr))) next = setLeaf(schema, next, el, value, at);
  return { pcr: next, at };
}

/** What a role card shows. */
export function roleSignature(schema, pcr, roleId) {
  const r = role(roleId);
  const index = roleRowIndex(schema, pcr, roleId);
  if (index < 0) return { index, at: null, signer: "", reasons: [...(defaultsFor(r, schema, pcr)["eOther.13"] ?? [])], status: "", unable: false, signed: false, signedAt: "", firstName: "", lastName: "", relationship: "" };
  const at = atRow(index);
  const get = (el) => String(getValue(schema, pcr, el, at) ?? "");
  const status = get("eOther.15");
  return {
    index,
    at,
    signer: get("eOther.12"),
    reasons: reasonsAt(schema, pcr, index),
    status,
    unable: isUnableStatus(status),
    signed: Boolean(getValue(schema, pcr, "eOther.18", at)),
    signedAt: get("eOther.19"),
    firstName: get("eOther.21"),
    lastName: get("eOther.20"),
    relationship: get("eOther.14"),
  };
}

/** A "Signed" status that matches who signed: Signed for the patient, Signed-Not Patient for anyone else. */
function matchSignedStatus(schema, pcr, at) {
  const status = String(getValue(schema, pcr, "eOther.15", at) ?? "");
  if (!SIGNED.has(status)) return pcr;
  const expected = getValue(schema, pcr, "eOther.12", at) === PATIENT ? SIGNED_BY_PATIENT : SIGNED_NOT_PATIENT;
  return status === expected ? pcr : setLeaf(schema, pcr, "eOther.15", expected, at);
}

/**
 * Change one field of the role's row (made if needed). Changing who signed keeps a Signed status true to the new
 * signer, and a representative's relationship goes when the patient signs.
 */
export function setRoleField(schema, pcr, roleId, el, value) {
  const { pcr: withRow, at } = ensureRoleRow(schema, pcr, roleId);
  let next = setLeaf(schema, withRow, el, value === "" ? undefined : value, at);
  if (el === "eOther.12") {
    if (value !== REPRESENTATIVE) next = setLeaf(schema, next, "eOther.14", undefined, at);
    next = matchSignedStatus(schema, next, at);
  }
  return next;
}

/**
 * Store a drawn signature (PNG data: URL) for the role. Signing replaces any "unable to sign" status. firstName and
 * lastName, when given, are the signer's printed name (eOther.21/.20), typed on the signing screen.
 */
export function signRole(schema, pcr, roleId, { dataUrl, signedAt, firstName, lastName }) {
  let { pcr: withRow, at } = ensureRoleRow(schema, pcr, roleId);
  if (firstName !== undefined) withRow = setLeaf(schema, withRow, "eOther.21", String(firstName).trim() || undefined, at);
  if (lastName !== undefined) withRow = setLeaf(schema, withRow, "eOther.20", String(lastName).trim() || undefined, at);
  const status = getValue(schema, withRow, "eOther.15", at);
  const cleared = isUnableStatus(status) ? setLeaf(schema, withRow, "eOther.15", undefined, at) : withRow;
  return matchSignedStatus(schema, setSignature(schema, cleared, at, { dataUrl, signedAt }), at);
}

/** Whether a role's card asks for the signer's printed name: staff, crew and witnesses, and a representative. */
export function roleNamesSigner(roleId, signer) {
  return ["facility", "crew", "driver", "witness"].includes(roleId) || signer === REPRESENTATIVE;
}

/**
 * The signer's printed name for a role: the names on its row, or the patient's charted name when the patient signs
 * for themself. "" when nobody is named yet.
 */
export function roleSignerName(schema, pcr, roleId) {
  const sig = roleSignature(schema, pcr, roleId);
  const named = [sig.firstName, sig.lastName].map((part) => part.trim()).filter(Boolean).join(" ");
  if (named) return named;
  const signer = sig.signer || String(defaultsFor(role(roleId), schema, pcr)["eOther.12"] ?? "");
  if (signer !== PATIENT) return "";
  return [getValue(schema, pcr, "ePatient.03"), getValue(schema, pcr, "ePatient.02")].map((part) => String(part ?? "").trim()).filter(Boolean).join(" ");
}

/** Remove the role's drawn signature (who signed and the names stay). */
export function clearRoleSignature(schema, pcr, roleId) {
  const index = roleRowIndex(schema, pcr, roleId);
  return index < 0 ? pcr : clearSignature(schema, pcr, atRow(index));
}

/**
 * Mark the role as not signed on the device, with a NEMSIS reason (one of the role's unableStatuses), or pass ""
 * to go back to signing. Marking it removes a drawn signature, since the two can't both be true.
 */
export function setRoleUnable(schema, pcr, roleId, status) {
  const r = role(roleId);
  if (status && !r.unableStatuses.includes(String(status))) throw new Error(`pcrSignatures: ${status} is not an unable-to-sign reason for ${roleId}`);
  const { pcr: withRow, at } = ensureRoleRow(schema, pcr, roleId);
  if (!status) {
    return isUnableStatus(getValue(schema, withRow, "eOther.15", at)) ? setLeaf(schema, withRow, "eOther.15", undefined, at) : withRow;
  }
  const unsigned = clearSignature(schema, withRow, at);
  return setLeaf(schema, unsigned, "eOther.15", String(status), at);
}

/** The documentation kept for a role (report.signatureNotes). */
export function signatureNote(report, roleId) {
  return String(report?.signatureNotes?.[roleId] ?? "");
}

/** report.signatureNotes with one role's text changed (empty text removes it). */
export function withSignatureNote(notes, roleId, text) {
  role(roleId);
  const next = { ...(notes || {}) };
  const value = String(text ?? "").slice(0, 2000);
  if (value.trim()) next[roleId] = value;
  else delete next[roleId];
  return next;
}

/**
 * What the report charts that decides which signatures it needs: patient contact, transport by this unit, a refusal,
 * and a patient marked unable to sign (not on paper, not refused).
 */
export function signatureContext(schema, pcr) {
  const nemsis = pcr ?? {};
  const patient = roleSignature(schema, nemsis, "patient");
  return {
    contact: String(getValue(schema, nemsis, "eDisposition.27") ?? "") === CONTACT_MADE,
    transported: TRANSPORT_BY_THIS_UNIT.has(String(getValue(schema, nemsis, "eDisposition.30") ?? "")),
    refusal: isRefusal(schema, nemsis),
    patientUnable: patient.unable && !PATIENT_NOT_UNABLE.has(patient.status),
  };
}

/** Does this report need the role's signature? ctx: signatureContext(...) (the `transported` flag may be passed alone). */
export function roleExpected(roleId, ctx = {}) {
  switch (role(roleId).id) {
    case "patient": return Boolean(ctx.transported) && !ctx.refusal;
    case "facility": return Boolean(ctx.transported);
    case "crew": return Boolean(ctx.contact || ctx.transported || ctx.refusal);
    case "driver": return Boolean(ctx.transported && ctx.patientUnable);
    case "witness": return Boolean(ctx.refusal);
    case "refusal": return Boolean(ctx.refusal);
    default: return false;
  }
}

/**
 * Which role cards to show, and where. The refusal and its witness sit in the refusal card (with the disposition)
 * when the report is a refusal; the driver card shows once the patient is marked unable to sign.
 * @returns {{ signatures: string[], refusal: string[] }}
 */
export function roleCards(schema, pcr, ctx = signatureContext(schema, pcr)) {
  const has = (id) => roleRowIndex(schema, pcr, id) >= 0;
  const refusal = ctx.refusal ? ["refusal", "witness"] : [];
  const signatures = ["patient", "facility", "crew"];
  if (ctx.patientUnable || has("driver")) signatures.push("driver");
  if (!ctx.refusal) signatures.push("witness");
  if (!ctx.refusal && has("refusal")) signatures.push("refusal");
  return { signatures, refusal };
}

/** Signed on the device, or marked unable with a reason (and, unless signed on paper, written documentation). */
export function roleDone(schema, pcr, roleId, notes = {}) {
  const sig = roleSignature(schema, pcr, roleId);
  if (sig.signed) return true;
  if (!sig.unable) return false;
  return sig.status === PAPER_COPY || Boolean(String(notes?.[roleId] ?? "").trim());
}

const MISSING_MESSAGES = {
  patient: "The patient was transported, but there's no patient signature. Get it, or mark it unable to sign and document why.",
  facility: "The patient was transported, but there's no receiving facility signature. Get it, or mark it unable to sign and document why.",
  crew: "The crew signature is missing. The primary care provider should sign the report.",
  driver: "The patient couldn't sign, so a crew member should sign for them (release for billing).",
  witness: "A refusal is charted, but no witness has signed. Get a witness signature, or mark it not obtained and document why.",
  refusal: "A refusal is charted, but the patient hasn't signed the refusal. Get it, or mark it unable to sign and document why.",
};
const MISSING_CODES = {
  patient: "transport-no-patient-signature",
  facility: "transport-no-facility-signature",
  crew: "no-crew-signature",
  driver: "patient-unable-no-driver-signature",
  witness: "refusal-no-witness-signature",
  refusal: "refusal-no-patient-signature",
};

/**
 * Signature documentation suggestions: a signature the report needs (roleExpected) that is neither signed nor marked
 * unable to sign, and a role marked unable to sign with nothing written about why.
 * `context` defaults to what the report charts; `transported` alone is still accepted.
 * @returns {{code: string, role: string, message: string}[]}
 */
export function signatureGaps(schema, pcr, { notes = {}, transported, context } = {}) {
  const ctx = { ...(context ?? signatureContext(schema, pcr)), ...(transported === undefined ? {} : { transported }) };
  const out = [];
  for (const id of SIGNATURE_ROLE_IDS) {
    const sig = roleSignature(schema, pcr, id);
    const r = SIGNATURE_ROLES[id];
    if (roleExpected(id, ctx) && !sig.signed && !sig.unable) {
      out.push({ code: MISSING_CODES[id], role: id, message: MISSING_MESSAGES[id] });
    }
    if (sig.unable && sig.status !== PAPER_COPY && !String(notes?.[id] ?? "").trim()) {
      out.push({ code: `unable-to-sign-no-note`, role: id, message: `The ${r.label.toLowerCase()} is marked unable to sign, but nothing is written about why.` });
    }
  }
  return out;
}

/** Where a role's card is, as a NEMSIS field path (so "go to" opens the right section). */
export function rolePath(schema, pcr, roleId) {
  if (role(roleId).section === "disposition" || (roleId === "witness" && isRefusal(schema, pcr))) return `${REFUSAL_CARD_PATH}.${roleId}`;
  return fieldPath(schema, "eOther.15", atRow(Math.max(roleRowIndex(schema, pcr, roleId), 0)));
}

/**
 * The department's required signatures (settings/emsForm requiredSignatures) that this report needs and doesn't
 * have, as blocking issues (same shape as postCheck issues). A role marked unable to sign counts once its reason is
 * documented.
 */
export function requiredSignatureIssues(schema, pcr, required = [], notes = {}) {
  const wanted = new Set((required || []).filter((id) => SIGNATURE_ROLES[id]));
  if (!wanted.size) return [];
  const nemsis = pcr ?? {};
  const ctx = signatureContext(schema, nemsis);
  const issues = [];
  for (const id of SIGNATURE_ROLE_IDS) {
    if (!wanted.has(id) || !roleExpected(id, ctx) || roleDone(schema, nemsis, id, notes)) continue;
    const sig = roleSignature(schema, nemsis, id);
    const label = SIGNATURE_ROLES[id].label;
    issues.push({
      path: rolePath(schema, nemsis, id),
      element: "eOther.15",
      code: "department-required",
      severity: "error",
      blocking: true,
      message: sig.unable
        ? `${label}: write why it couldn't be obtained. Your department requires it before posting.`
        : `${label} is required by your department. Get it, or mark it unable to sign and document why.`,
    });
  }
  return issues;
}
