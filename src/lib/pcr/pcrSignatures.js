/**
 * The two signatures most reports need, each a NEMSIS signature row (eOther.SignatureGroup) that charting screens
 * show as its own card:
 *   - Patient: the patient (or a representative) signs for treatment, privacy notice and billing.
 *   - Receiving facility: hospital staff sign for the transfer of care.
 * Either can be marked "unable to sign" with a NEMSIS signature status (eOther.15 "Not Signed - …") and written
 * documentation. NEMSIS has no free-text field for that explanation, so it is kept on the report itself
 * (report.signatureNotes[role]); the status code is what exports.
 *
 * Other signature rows (witness, controlled substance waste, refusal forms…) stay in the plain signature list.
 * Pure: no Firebase, no React.
 */
import {
  SIGNATURE_GROUP,
  addGroupRow,
  clearSignature,
  getValue,
  groupRows,
  setLeaf,
  setSignature,
} from "../nemsis/pcrModel.js";

// NEMSIS 3.5.1 codes, from the official enumerations.
const PATIENT = "4512015";
const REPRESENTATIVE = "4512017";
const HEALTHCARE_PROVIDER = "4512005";
const HIPAA = "4513001";
const PERMISSION_TO_TREAT = "4513003";
const RELEASE_FOR_BILLING = "4513005";
const TRANSFER_OF_CARE = "4513007";
const PERMISSION_TO_TRANSPORT = "4513019";
const REFUSALS = new Set(["4513009", "4513021"]);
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

export const SIGNATURE_ROLES = Object.freeze({
  patient: Object.freeze({
    id: "patient",
    label: "Patient signature",
    signers: [PATIENT, REPRESENTATIVE],
    reasonChoices: [PERMISSION_TO_TREAT, PERMISSION_TO_TRANSPORT, HIPAA, RELEASE_FOR_BILLING],
    defaults: { "eOther.12": PATIENT, "eOther.13": [PERMISSION_TO_TREAT, HIPAA, RELEASE_FOR_BILLING] },
    unableStatuses: PATIENT_UNABLE,
  }),
  facility: Object.freeze({
    id: "facility",
    label: "Receiving facility signature",
    signers: [HEALTHCARE_PROVIDER],
    reasonChoices: [],
    defaults: { "eOther.12": HEALTHCARE_PROVIDER, "eOther.13": [TRANSFER_OF_CARE] },
    unableStatuses: FACILITY_UNABLE,
  }),
});
export const SIGNATURE_ROLE_IDS = Object.freeze(Object.keys(SIGNATURE_ROLES));
export const PATIENT_SIGNERS = Object.freeze([PATIENT, REPRESENTATIVE]);
export const REPRESENTATIVE_SIGNER = REPRESENTATIVE;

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
  if (reasons.includes(TRANSFER_OF_CARE) && !PATIENT_SIGNERS.includes(signer)) return "facility";
  if (PATIENT_SIGNERS.includes(signer) && !reasons.some((r) => REFUSALS.has(r)) && !reasons.includes(TRANSFER_OF_CARE)) return "patient";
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
  for (const [el, value] of Object.entries(r.defaults)) next = setLeaf(schema, next, el, value, at);
  return { pcr: next, at };
}

/** What a role card shows. */
export function roleSignature(schema, pcr, roleId) {
  role(roleId);
  const index = roleRowIndex(schema, pcr, roleId);
  if (index < 0) return { index, at: null, signer: "", reasons: [...role(roleId).defaults["eOther.13"]], status: "", unable: false, signedAt: "", firstName: "", lastName: "", relationship: "" };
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

/** Store a drawn signature (PNG data: URL) for the role. Signing replaces any "unable to sign" status. */
export function signRole(schema, pcr, roleId, { dataUrl, signedAt }) {
  const { pcr: withRow, at } = ensureRoleRow(schema, pcr, roleId);
  const status = getValue(schema, withRow, "eOther.15", at);
  const cleared = isUnableStatus(status) ? setLeaf(schema, withRow, "eOther.15", undefined, at) : withRow;
  return matchSignedStatus(schema, setSignature(schema, cleared, at, { dataUrl, signedAt }), at);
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
 * Signature documentation suggestions: a transported patient with no patient or receiving facility signature (nor a
 * reason it wasn't obtained), and a role marked unable to sign with nothing written about why.
 * @returns {{code: string, role: string, message: string}[]}
 */
export function signatureGaps(schema, pcr, { notes = {}, transported = false } = {}) {
  const out = [];
  for (const id of SIGNATURE_ROLE_IDS) {
    const sig = roleSignature(schema, pcr, id);
    const r = SIGNATURE_ROLES[id];
    const signed = sig.index >= 0 && Boolean(getValue(schema, pcr, "eOther.18", sig.at));
    if (transported && !signed && !sig.unable) {
      out.push({ code: `transport-no-${id}-signature`, role: id, message: `The patient was transported, but there's no ${r.label.toLowerCase()}. Get it, or mark it unable to sign and document why.` });
    }
    if (sig.unable && sig.status !== PAPER_COPY && !String(notes?.[id] ?? "").trim()) {
      out.push({ code: `unable-to-sign-no-note`, role: id, message: `The ${r.label.toLowerCase()} is marked unable to sign, but nothing is written about why.` });
    }
  }
  return out;
}
