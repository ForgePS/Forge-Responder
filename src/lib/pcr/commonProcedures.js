/**
 * The department's common procedures (pure; unit tested): a short list of eProcedures.03 SNOMED codes, set by admins
 * in Form settings (settings/emsForm.commonProcedures, pcrForm.js) and offered as a drop-down on the Procedures step
 * in the RMS editor and FORGE FIELD. Picking one adds a procedure row timed now with eProcedures.03 filled in.
 *
 *   commonProcedures: [{ code, label? }]   // label: the department's own name; blank = the NEMSIS name
 *
 * A department that has never saved a list gets STARTER_PROCEDURES. A saved empty list means none (no drop-down).
 */
import { addGroupRow, getValue, groupRows, nemsisDateTime, setLeaf } from "../nemsis/pcrModel.js";
import { NEMSIS_PROCEDURES, PROCEDURE_EL, PROCEDURE_GROUP, nemsisProcedure, procedureLabel } from "../nemsis/procedureList.js";

export const PROCEDURE_TIME_EL = "eProcedures.01";
export const MAX_COMMON_PROCEDURES = 50;
const MAX_LABEL = 60;
/** NEMSIS "snomed" type: an integer from 100000 (SNOMED CT ids are 6 to 18 digits). */
const SNOMED = /^[1-9]\d{5,17}$/;

/** The starter list: everyday EMS procedures from the NEMSIS defined list, in plain words. */
export const STARTER_PROCEDURES = Object.freeze([
  { code: "392230005", label: "IV access" },
  { code: "430824005", label: "IO access" },
  { code: "268400002", label: "12-lead ECG" },
  { code: "23852006", label: "Cardiac monitoring" },
  { code: "425447009", label: "BVM ventilation" },
  { code: "7443007", label: "Oropharyngeal airway (OPA)" },
  { code: "182692007", label: "Nasopharyngeal airway (NPA)" },
  { code: "89666000", label: "CPR" },
  { code: "426220008", label: "Defibrillation (manual)" },
  { code: "450661000124102", label: "Defibrillation (AED)" },
  { code: "426498007", label: "Spinal motion restriction" },
  { code: "79321009", label: "Splinting" },
  { code: "447686008", label: "Bleeding control (direct pressure)" },
  { code: "20655006", label: "Tourniquet" },
  { code: "33747003", label: "Blood glucose check" },
  { code: "57485005", label: "Oxygen" },
  { code: "230040009", label: "Suction" },
  { code: "232674004", label: "Endotracheal intubation" },
].map(Object.freeze));

/** Is this a code NEMSIS accepts for eProcedures.03? */
export const isSnomedCode = (code) => SNOMED.test(String(code ?? "").trim());

/**
 * The stored list, cleaned: valid SNOMED codes only, no repeats, labels trimmed, at most MAX_COMMON_PROCEDURES.
 * Anything that isn't a list (never saved) gives the starter list.
 */
export function normalizeCommonProcedures(raw) {
  if (!Array.isArray(raw)) return STARTER_PROCEDURES.map((p) => ({ ...p }));
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const code = String((entry && typeof entry === "object" ? entry.code : entry) ?? "").trim();
    if (!isSnomedCode(code) || seen.has(code)) continue;
    seen.add(code);
    const label = entry && typeof entry === "object" ? String(entry.label ?? "").trim().slice(0, MAX_LABEL) : "";
    out.push(label ? { code, label } : { code });
    if (out.length >= MAX_COMMON_PROCEDURES) break;
  }
  return out;
}

/** The drop-down choices: [{ code, label, nemsisLabel }] (label: the department's name, else the NEMSIS name). */
export function commonProcedureOptions(list) {
  return (list || []).map((p) => {
    const nemsisLabel = procedureLabel(p.code);
    return { code: p.code, label: p.label || nemsisLabel, nemsisLabel };
  });
}

/**
 * Add a procedure to the report: eProcedures.03 = code, eProcedures.01 = now. An empty last row (no procedure
 * code yet, e.g. the one "Add procedure" just made) is filled in rather than leaving it blank behind a new row.
 * Returns { pcr, index }. Codes that aren't SNOMED ids are refused (the report comes back unchanged, index -1).
 */
export function addCommonProcedure(schema, pcr, code, { now = nemsisDateTime() } = {}) {
  const c = String(code ?? "").trim();
  if (!isSnomedCode(c)) return { pcr, index: -1 };
  const rows = groupRows(schema, pcr, PROCEDURE_GROUP);
  const last = rows.length - 1;
  const blank = (index) => {
    const leaf = rows[index]?.[PROCEDURE_EL];
    return leaf === undefined || leaf === null || leaf === "" || (typeof leaf === "object" && !Object.keys(leaf).length);
  };
  if (last >= 0 && blank(last)) {
    const at = { [PROCEDURE_GROUP]: last };
    let next = setLeaf(schema, pcr, PROCEDURE_EL, c, at);
    if (!getValue(schema, next, PROCEDURE_TIME_EL, at) && now) next = setLeaf(schema, next, PROCEDURE_TIME_EL, now, at);
    return { pcr: next, index: last };
  }
  return addGroupRow(schema, pcr, PROCEDURE_GROUP, { ...(now ? { [PROCEDURE_TIME_EL]: now } : {}), [PROCEDURE_EL]: c });
}

const nameKey = (text) => String(text ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Every procedure name crews can pick, one per code and every name unique: [{ code, label }], the department's
 * procedures first, then the rest of the NEMSIS list. A department name that another code also uses (another
 * department name, or a NEMSIS name) gets its NEMSIS name added, "Name (NEMSIS name)", so each name maps back to
 * exactly one code. A NEMSIS name a department procedure already uses is left out.
 */
export function procedureNameOptions(list) {
  const own = commonProcedureOptions(list);
  const codesByName = new Map();
  const note = (label, code) => {
    const k = nameKey(label);
    if (!codesByName.has(k)) codesByName.set(k, new Set());
    codesByName.get(k).add(code);
  };
  for (const o of own) note(o.label, o.code);
  for (const p of NEMSIS_PROCEDURES) note(p.label, p.code);
  const out = [];
  const used = new Set();
  const seenCodes = new Set();
  const push = (code, label) => {
    const k = nameKey(label);
    if (seenCodes.has(code) || used.has(k)) return;
    seenCodes.add(code);
    used.add(k);
    out.push({ code, label });
  };
  for (const o of own) {
    const shared = codesByName.get(nameKey(o.label)).size > 1;
    push(o.code, shared && o.label !== o.nemsisLabel ? `${o.label} (${o.nemsisLabel})` : o.label);
  }
  for (const p of NEMSIS_PROCEDURES) push(p.code, p.label);
  return out;
}

/**
 * The name crews see for a procedure code (its entry in procedureNameOptions). Never the code itself;
 * "" for no code or a code that isn't on either list.
 */
export function procedureDisplayName(code, list) {
  const c = String(code ?? "").trim();
  if (!c) return "";
  return procedureNameOptions(list).find((p) => p.code === c)?.label || nemsisProcedure(c)?.label || "";
}

/**
 * The code for a procedure name the crew typed or picked, matched against procedureNameOptions (case and extra
 * spaces ignored), so each name gives one code. A typed SNOMED id is still accepted. "" when nothing matches.
 */
export function procedureCodeForName(text, list) {
  const t = nameKey(text);
  if (!t) return "";
  const hit = procedureNameOptions(list).find((p) => nameKey(p.label) === t);
  if (hit) return hit.code;
  return SNOMED.test(t) ? t : "";
}

/** The name to show under an eProcedures.03 field ("" when there is no code). Names only, never the code. */
export function procedureCodeHint(code, list) {
  const c = String(code ?? "").trim();
  if (!c) return "";
  const own = (list || []).find((p) => p.code === c)?.label;
  const listed = nemsisProcedure(c)?.label;
  if (own && listed && own !== listed) return `${own} (${listed})`;
  return own || listed || "Not on the NEMSIS procedure list";
}
