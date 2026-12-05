/**
 * Patient refusal (against medical advice) documentation. Pure: no Firebase, no React.
 *
 * What is stored where:
 *   - That it is a refusal: NEMSIS eDisposition.28 (Patient Evaluated and Refused Care / Patient Refused
 *     Evaluation/Care) or eDisposition.30 (Patient Refused Transport), charted on the Disposition section.
 *   - Why: NEMSIS eDisposition.31 (Reason for Refusal/Release, e.g. Against Medical Advice).
 *   - The patient's refusal signature and the witness signature: NEMSIS signature rows (eOther.SignatureGroup) with
 *     the signature reason Refusal of Care / Refusal of Transport. See pcrSignatures.js (roles "refusal", "witness").
 *   - The decision-making capacity checklist and the risks-explained attestation: NEMSIS has no elements for them,
 *     so they are kept on the report itself (report.refusal), like report.signatureNotes:
 *       { capacity: { [itemId]: true | false }, risks: { [itemId]: true }, note: string }
 *
 * The checklist records what the crew assessed and told the patient. It never decides capacity for them.
 */
import { getLeaf, getValue } from "../nemsis/pcrModel.js";
import { readLeaf } from "../nemsis/schema.js";

// NEMSIS 3.5.1 codes, from the official enumerations.
const REFUSED_CARE = new Set(["4228003", "4228007"]); // eDisposition.28
const REFUSED_TRANSPORT = "4230009"; // eDisposition.30
export const REFUSAL_OF_CARE = "4513009"; // eOther.13
export const REFUSAL_OF_TRANSPORT = "4513021"; // eOther.13
export const REFUSAL_REASONS = Object.freeze([REFUSAL_OF_CARE, REFUSAL_OF_TRANSPORT]);
export const AGAINST_MEDICAL_ADVICE = "4231001"; // eDisposition.31
export const REFUSAL_REASON_EL = "eDisposition.31";
/**
 * Where the refusal card is, for issues about it: in the Disposition section (sectionForPath) but matching no field,
 * so the message shows in the issue lists and not under an unrelated field.
 */
export const REFUSAL_CARD_PATH = "PatientCareReport.eDisposition.refusal";

/** Decision-making capacity: each item is answered yes (true) or no (false). */
export const CAPACITY_ITEMS = Object.freeze([
  { id: "oriented", label: "Alert and oriented to person, place, time and event" },
  { id: "understands", label: "Understands their condition and the care or transport offered" },
  { id: "explainsBack", label: "Can explain the risks of refusing in their own words" },
  { id: "unimpaired", label: "No sign of impairment that affects judgment (alcohol, drugs, head injury, low oxygen or blood sugar)" },
  { id: "ofAge", label: "An adult or emancipated minor, or a parent or guardian is refusing for them" },
  { id: "noDanger", label: "Not suicidal and not a danger to themselves or others" },
]);

/** The risks-explained attestation: every item has to be checked. */
export const RISK_ITEMS = Object.freeze([
  { id: "explained", label: "The risks of refusing were explained, up to and including disability or death" },
  { id: "understood", label: "The patient said they understood those risks" },
  { id: "alternatives", label: "Alternatives were offered (another way to the hospital, seeing their own doctor)" },
  { id: "callBack", label: "The patient was told to call 911 again at any time if they change their mind or get worse" },
]);

const CAPACITY_IDS = new Set(CAPACITY_ITEMS.map((i) => i.id));
const RISK_IDS = new Set(RISK_ITEMS.map((i) => i.id));
const NOTE_MAX = 2000;

const plain = (schema, pcr, el) => {
  const leaf = readLeaf(getLeaf(schema, pcr, el));
  return leaf.NV || leaf.PN ? "" : String(leaf.value ?? "");
};

/** Which refusal the disposition charts: { care, transport }. */
export function refusalKinds(schema, pcr) {
  return {
    care: REFUSED_CARE.has(plain(schema, pcr, "eDisposition.28")),
    transport: plain(schema, pcr, "eDisposition.30") === REFUSED_TRANSPORT,
  };
}

/** Is this report a refusal (of care or of transport)? */
export function isRefusal(schema, pcr) {
  const kinds = refusalKinds(schema, pcr);
  return kinds.care || kinds.transport;
}

/** The NEMSIS signature reasons (eOther.13) for this refusal. Refusal of care when the disposition says nothing. */
export function refusalSignatureReasons(schema, pcr) {
  const kinds = refusalKinds(schema, pcr);
  const out = [];
  if (kinds.care) out.push(REFUSAL_OF_CARE);
  if (kinds.transport) out.push(REFUSAL_OF_TRANSPORT);
  return out.length ? out : [REFUSAL_OF_CARE];
}

/** The reasons for refusal/release charted in eDisposition.31. */
export function refusalReasonCodes(schema, pcr) {
  const raw = getValue(schema, pcr, REFUSAL_REASON_EL);
  return (raw === undefined || raw === null || raw === "" ? [] : Array.isArray(raw) ? raw : [raw]).map(String);
}

/** report.refusal cleaned: only known items, booleans, and a bounded note. */
export function normalizeRefusal(raw) {
  const data = raw && typeof raw === "object" ? raw : {};
  const capacity = {};
  for (const [id, v] of Object.entries(data.capacity || {})) if (CAPACITY_IDS.has(id) && typeof v === "boolean") capacity[id] = v;
  const risks = {};
  for (const [id, v] of Object.entries(data.risks || {})) if (RISK_IDS.has(id) && v === true) risks[id] = true;
  const note = String(data.note ?? "").slice(0, NOTE_MAX);
  return { capacity, risks, ...(note.trim() ? { note } : {}) };
}

/** Answer a capacity item: true (yes), false (no) or undefined (unanswered). */
export function withCapacityAnswer(refusal, id, answer) {
  if (!CAPACITY_IDS.has(id)) throw new Error(`pcrRefusal: unknown capacity item ${id}`);
  const current = normalizeRefusal(refusal);
  const capacity = { ...current.capacity };
  if (typeof answer === "boolean") capacity[id] = answer;
  else delete capacity[id];
  return { ...current, capacity };
}

/** Check or uncheck a risks-explained item. */
export function withRiskChecked(refusal, id, checked) {
  if (!RISK_IDS.has(id)) throw new Error(`pcrRefusal: unknown risk item ${id}`);
  const current = normalizeRefusal(refusal);
  const risks = { ...current.risks };
  if (checked) risks[id] = true;
  else delete risks[id];
  return { ...current, risks };
}

/** Change the refusal note (what was discussed, medical control, who else was there). Empty removes it. */
export function withRefusalNote(refusal, text) {
  const current = normalizeRefusal(refusal);
  const value = String(text ?? "").slice(0, NOTE_MAX);
  const next = { capacity: current.capacity, risks: current.risks };
  if (value.trim()) next.note = value;
  return next;
}

/**
 * Where the checklist stands.
 * @returns {{ capacityAnswered: boolean, capacityConcerns: string[], risksAttested: boolean, missingRisks: string[],
 *   complete: boolean }}
 */
export function refusalChecklist(refusal) {
  const r = normalizeRefusal(refusal);
  const capacityAnswered = CAPACITY_ITEMS.every((i) => typeof r.capacity[i.id] === "boolean");
  const capacityConcerns = CAPACITY_ITEMS.filter((i) => r.capacity[i.id] === false).map((i) => i.id);
  const missingRisks = RISK_ITEMS.filter((i) => !r.risks[i.id]).map((i) => i.id);
  return { capacityAnswered, capacityConcerns, risksAttested: !missingRisks.length, missingRisks, complete: capacityAnswered && !missingRisks.length };
}

/**
 * Refusal documentation suggestions (never blocking by themselves): no reason for refusal, the capacity checklist
 * not answered, a "no" on it, and risks not attested. Nothing when the report isn't a refusal.
 * @returns {{code: string, el: string, message: string}[]}
 */
export function refusalGaps(schema, pcr, refusal) {
  if (!isRefusal(schema, pcr)) return [];
  const out = [];
  const state = refusalChecklist(refusal);
  if (!refusalReasonCodes(schema, pcr).length) {
    out.push({ code: "refusal-no-reason", el: REFUSAL_REASON_EL, message: "A refusal is charted, but the reason for refusal (for example Against Medical Advice) is blank." });
  }
  if (!state.capacityAnswered) {
    out.push({ code: "refusal-capacity-unanswered", el: REFUSAL_REASON_EL, message: "The decision-making capacity checklist for this refusal isn't finished." });
  }
  if (state.capacityConcerns.length) {
    out.push({ code: "refusal-capacity-concern", el: REFUSAL_REASON_EL, message: "The capacity checklist has a \"No\" answer. A patient who may lack decision-making capacity may not be able to refuse. Follow your protocol (for example, contact medical control) and document what was done." });
  }
  if (!state.risksAttested) {
    out.push({ code: "refusal-risks-not-attested", el: REFUSAL_REASON_EL, message: "The refusal doesn't yet confirm that the risks were explained and understood." });
  }
  return out;
}

/** Lines for printing report.refusal: [{ label, value }]. */
export function refusalNoteRows(refusal) {
  const r = normalizeRefusal(refusal);
  const rows = [];
  for (const item of CAPACITY_ITEMS) {
    if (typeof r.capacity[item.id] === "boolean") rows.push({ label: item.label, value: r.capacity[item.id] ? "Yes" : "No" });
  }
  for (const item of RISK_ITEMS) if (r.risks[item.id]) rows.push({ label: item.label, value: "Yes" });
  if (r.note) rows.push({ label: "Refusal notes", value: r.note });
  return rows;
}
