/**
 * Treatment flowchart for a patient care report (pure; unit tested): one timeline that merges the key times (eTimes),
 * every vital set (eVitals), medication (eMedications) and procedure (eProcedures), sorted by their charted times.
 * Rows charted without a time are listed after the timeline, labelled, so nothing charted is hidden.
 *
 * Read-only: it reads the NEMSIS document with the pcrModel helpers and changes nothing. copyLastVitalSet is the one
 * writer here, and it returns a new document.
 */
import { addGroupRow, getLeaf, groupRows, nemsisDateTime } from "../nemsis/pcrModel.js";
import { CODE_NAMES, clockTime } from "../nemsis/pcrNarrativeFacts.js";
import { readLeaf } from "../nemsis/schema.js";

export const VITALS = "eVitals.VitalGroup";
export const MEDS = "eMedications.MedicationGroup";
export const PROCS = "eProcedures.ProcedureGroup";

/** Charting section and step each kind of entry lives in (pcrModel PCR_SECTIONS ids). */
export const FLOW_KINDS = Object.freeze({
  time: { label: "Time", section: "times" },
  vitals: { label: "Vital signs", section: "vitals", group: VITALS },
  medication: { label: "Medication", section: "medications", group: MEDS },
  procedure: { label: "Procedure", section: "procedures", group: PROCS },
});

/** Key call times, in the order they usually happen (used to break ties). */
const KEY_TIMES = [
  ["eTimes.01", "Call received"], ["eTimes.03", "Unit notified"], ["eTimes.05", "En route"], ["eTimes.06", "On scene"],
  ["eTimes.07", "At patient"], ["eTimes.09", "Left scene"], ["eTimes.11", "At destination"], ["eTimes.12", "Transfer of care"],
  ["eTimes.13", "Back in service"],
];
const KIND_ORDER = { time: 0, vitals: 1, medication: 2, procedure: 3 };
const YES = "9923003";
const NO = "9923001";

/** A plain value, or "" for an empty field, a not-value or a pertinent negative. */
const value = (schema, pcr, el, at) => {
  const leaf = readLeaf(getLeaf(schema, pcr, el, at));
  return leaf.NV || leaf.PN || leaf.value === undefined || leaf.value === null ? "" : String(leaf.value);
};
const values = (schema, pcr, el, at) => {
  const raw = getLeaf(schema, pcr, el, at);
  return (Array.isArray(raw) ? raw : [raw]).map((v) => readLeaf(v)).filter((l) => !l.NV && !l.PN && l.value !== undefined && l.value !== "").map((l) => String(l.value));
};
const code = (schema, el, c) => (c ? String(schema.codeLabel(el, c, "EMSDataSet") ?? c) : "");

/** Element id of a row's anchor in the charting screens, so an entry can jump to its row. */
export function flowchartRowId(group, index) {
  return `pcr-row-${String(group).replace(/[^A-Za-z0-9]+/g, "-")}-${index}`;
}

function vitalsDetail(schema, pcr, at) {
  const v = (el) => value(schema, pcr, el, at);
  const parts = [];
  const rhythm = values(schema, pcr, "eVitals.03", at).map((c) => code(schema, "eVitals.03", c));
  if (rhythm.length) parts.push(rhythm.join(", "));
  if (v("eVitals.06") || v("eVitals.07")) parts.push(`BP ${v("eVitals.06") || "?"}/${v("eVitals.07") || "?"}`);
  if (v("eVitals.10")) parts.push(`HR ${v("eVitals.10")}`);
  if (v("eVitals.14")) parts.push(`RR ${v("eVitals.14")}`);
  if (v("eVitals.12")) parts.push(`SpO2 ${v("eVitals.12")}%`);
  if (v("eVitals.16")) parts.push(`ETCO2 ${v("eVitals.16")}`);
  if (v("eVitals.18")) parts.push(`BGL ${v("eVitals.18")}`);
  if (v("eVitals.24")) parts.push(`Temp ${v("eVitals.24")} °C`);
  if (v("eVitals.23")) parts.push(`GCS ${v("eVitals.23")}`);
  if (v("eVitals.27")) parts.push(`Pain ${v("eVitals.27")}/10`);
  return parts;
}

function medication(schema, pcr, at) {
  const v = (el) => value(schema, pcr, el, at);
  const drug = v("eMedications.03");
  const name = CODE_NAMES["eMedications.03"]?.[drug] || (drug ? `Medication ${drug}` : "Medication");
  const dose = v("eMedications.05") ? `${v("eMedications.05")}${v("eMedications.06") ? ` ${code(schema, "eMedications.06", v("eMedications.06"))}` : ""}` : "";
  const detail = [dose, code(schema, "eMedications.04", v("eMedications.04"))].filter(Boolean);
  const response = v("eMedications.07") ? `Response: ${code(schema, "eMedications.07", v("eMedications.07"))}` : "";
  return { title: name.charAt(0).toUpperCase() + name.slice(1), detail: response ? [...detail, response] : detail };
}

function procedure(schema, pcr, at) {
  const v = (el) => value(schema, pcr, el, at);
  const proc = v("eProcedures.03");
  const name = CODE_NAMES["eProcedures.03"]?.[proc] || (proc ? `Procedure ${proc}` : "Procedure");
  const detail = [];
  if (v("eProcedures.05")) detail.push(`${v("eProcedures.05")} attempt${v("eProcedures.05") === "1" ? "" : "s"}`);
  if (v("eProcedures.06") === YES) detail.push("successful");
  else if (v("eProcedures.06") === NO) detail.push("not successful");
  if (v("eProcedures.08")) detail.push(`Response: ${code(schema, "eProcedures.08", v("eProcedures.08"))}`);
  return { title: name, detail };
}

/** Milliseconds for sorting; NaN when the value isn't a date/time. */
const instant = (iso) => Date.parse(iso);

/**
 * The flowchart: { entries, untimed }.
 * Each entry: { key, kind, time (NEMSIS date/time or ""), clock ("14:32" or ""), title, detail: string[], prior,
 * section, group?, row? }. `entries` are sorted by time; `untimed` keeps the charting order.
 * @param {object} schema
 * @param {object} pcr the NEMSIS PatientCareReport document
 */
export function pcrFlowchart(schema, pcr) {
  const nemsis = pcr || {};
  const all = [];
  for (const [el, title] of KEY_TIMES) {
    const time = value(schema, nemsis, el);
    if (time) all.push({ key: el, kind: "time", time, title, detail: [], prior: false, section: "times" });
  }
  const rowsOf = (kind, timeEl, priorEl, describe) => {
    const group = FLOW_KINDS[kind].group;
    groupRows(schema, nemsis, group).forEach((_, row) => {
      const at = { [group]: row };
      const { title, detail } = describe(at);
      all.push({
        key: `${group}:${row}`, kind, time: value(schema, nemsis, timeEl, at), title, detail,
        prior: value(schema, nemsis, priorEl, at) === YES, section: FLOW_KINDS[kind].section, group, row,
      });
    });
  };
  rowsOf("vitals", "eVitals.01", "eVitals.02", (at) => ({ title: "Vital signs", detail: vitalsDetail(schema, nemsis, at) }));
  rowsOf("medication", "eMedications.01", "eMedications.02", (at) => medication(schema, nemsis, at));
  rowsOf("procedure", "eProcedures.01", "eProcedures.02", (at) => procedure(schema, nemsis, at));

  const withClock = all.map((e) => ({ ...e, clock: clockTime(e.time) }));
  const timed = withClock.filter((e) => e.time && !Number.isNaN(instant(e.time)));
  const untimed = withClock.filter((e) => !timed.includes(e));
  const position = new Map(withClock.map((e, i) => [e, i]));
  timed.sort((a, b) => instant(a.time) - instant(b.time) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || position.get(a) - position.get(b));
  return { entries: timed, untimed };
}

/** Whether the report has anything for the flowchart to show. */
export const flowchartEmpty = (flow) => !flow.entries.length && !flow.untimed.length;

/**
 * "Copy last vital set": a new vital set with the values of the latest charted set (by time; the last row when none
 * has a time), timed now, and marked as taken by this unit. Returns { pcr, index } or null when there is no set.
 * The copy is a starting point for the crew to update, never a reading on its own; it's added at the end.
 */
export function copyLastVitalSet(schema, pcr, now = new Date()) {
  const rows = groupRows(schema, pcr, VITALS);
  if (!rows.length) return null;
  let last = rows.length - 1;
  let best = -Infinity;
  rows.forEach((_, row) => {
    const t = instant(value(schema, pcr, "eVitals.01", { [VITALS]: row }));
    if (!Number.isNaN(t) && t >= best) {
      best = t;
      last = row;
    }
  });
  const copy = structuredClone(rows[last]);
  copy["eVitals.01"] = nemsisDateTime(now);
  copy["eVitals.02"] = NO;
  return addGroupRow(schema, pcr, VITALS, copy);
}
