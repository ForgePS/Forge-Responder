/**
 * The NERIS report agent's field catalog: every report field the agent may propose a
 * value for, where it lives on the report, which codes are allowed, and how an accepted
 * change is applied to the draft.
 *
 * Shared by the browser (showing and applying proposals) and Cloud Functions (checking
 * every proposal before a member sees it). The server copy is a bundle of this file:
 * functions/lib/parity/reportAgents/generated/fieldCatalog.cjs, built by
 * scripts/build-report-agents-catalog.mjs; tests/unit/reportAgentsCatalog.test.mjs fails
 * if the bundle drifts from src/.
 *
 * A change is { field, op, value }:
 *   field  one of AGENT_FIELDS[].id
 *   op     "set" (replace) or, for lists, "add" (keep what's there and add these)
 *   value  a code, a list of codes, "True"/"False", a number, text, a date or date-time,
 *          or for the "unit" field { unitId, dispatchTime, enrouteTime, arrivalTime, clearTime }.
 */
import {
  INCIDENT_KINDS, MODULE_FIELDS, applicability, asList, codeLabel, core, isBlank, options, reportChecklist,
} from "../neris/reportModel.js";
import { EMS_CHIEF_COMPLAINTS, EMS_DISPOSITIONS, EMS_TREATMENTS } from "../neris/picklists.js";

const YES_NO = [{ value: "True", label: "Yes" }, { value: "False", label: "No" }];
const DISCIPLINES = INCIDENT_KINDS.filter((k) => k.discipline).map((k) => ({ value: k.discipline, label: k.label }));
const LEVELS = [{ value: "ALS", label: "ALS" }, { value: "BLS", label: "BLS" }];

const always = () => true;
const fireOnly = (r) => applicability(r).fire;
const emsOnly = (r) => applicability(r).ems;
const rescueOnly = (r) => applicability(r).rescue;
const casualtiesOnly = (r) => applicability(r).casualties;
const aidSet = (r) => !isBlank(core(r).incident_aid_direction);
const MODULE_APPLIES = {
  mod_fire: [fireOnly, "fire incidents"],
  mod_alarms: [(r) => applicability(r).alarms, "structure fires"],
  mod_hazard: [(r) => applicability(r).hazmat, "hazardous condition incidents"],
  mod_medical: [emsOnly, "medical incidents"],
};

/**
 * @typedef {{ id: string, label: string, kind: 'select'|'multi'|'yesno'|'number'|'integer'|'text'|'textarea'|'date'|'datetime'|'unit',
 *   step: string, path: string[], valueSet?: string, options?: Array<{value:string,label:string}>, when: (r:object)=>boolean,
 *   appliesTo?: string, required?: boolean, min?: number, max?: number, maxLength?: number }} AgentField
 */

/** @type {AgentField[]} */
const BASE_FIELDS = [
  { id: "incidentDate", label: "Incident date", kind: "date", step: "basics", path: ["incidentDate"], required: true },
  { id: "incidentAddress", label: "Address or location", kind: "text", step: "basics", path: ["incidentAddress"], required: true, maxLength: 200 },
  { id: "disciplines", label: "Kind of incident (decides which questions apply)", kind: "multi", step: "basics", path: ["disciplines"], options: DISCIPLINES },
  { id: "core.incident_final_type", label: "NERIS incident type (first is the primary type)", kind: "multi", step: "basics", path: ["modules", "core_mod_incident", "incident_final_type"], valueSet: "type_incident", required: true },
  { id: "core.incident_people_present", label: "Were people present at the incident?", kind: "yesno", step: "basics", path: ["modules", "core_mod_incident", "incident_people_present"], required: true },

  { id: "cad.receivedTime", label: "Call received", kind: "datetime", step: "response", path: ["workspace", "cad", "receivedTime"] },
  { id: "cad.dispatchTime", label: "Dispatched", kind: "datetime", step: "response", path: ["workspace", "cad", "dispatchTime"], required: true },
  { id: "cad.enrouteTime", label: "En route (first unit)", kind: "datetime", step: "response", path: ["workspace", "cad", "enrouteTime"] },
  { id: "cad.arrivalTime", label: "Arrived on scene (first unit)", kind: "datetime", step: "response", path: ["workspace", "cad", "arrivalTime"], required: true },
  { id: "cad.clearTime", label: "Cleared", kind: "datetime", step: "response", path: ["workspace", "cad", "clearTime"], required: true },
  { id: "cad.cadCallNumber", label: "CAD incident number", kind: "text", step: "response", path: ["workspace", "cad", "cadCallNumber"], maxLength: 60 },
  { id: "cad.initialComments", label: "Dispatch notes", kind: "textarea", step: "response", path: ["workspace", "cad", "initialComments"], maxLength: 2000 },
  { id: "unit", label: "Responding unit and its times", kind: "unit", step: "response", path: ["workspace", "units"], required: true },
  { id: "core.incident_aid_direction", label: "Mutual aid given or received", kind: "select", step: "response", path: ["modules", "core_mod_incident", "incident_aid_direction"], valueSet: "type_aid_direction" },
  { id: "core.incident_aid_type", label: "Type of mutual aid", kind: "select", step: "response", path: ["modules", "core_mod_incident", "incident_aid_type"], valueSet: "type_aid", when: aidSet, appliesTo: "reports with mutual aid" },
  { id: "core.incident_aid_nonfd", label: "Other agencies that helped", kind: "multi", step: "response", path: ["modules", "core_mod_incident", "incident_aid_nonfd"], valueSet: "type_aid_nonfd", when: aidSet, appliesTo: "reports with mutual aid" },

  { id: "location.occupancyName", label: "Business or property name", kind: "text", step: "scene", path: ["workspace", "location", "occupancyName"], maxLength: 120 },
  { id: "location.propertyUse", label: "Property use (plain words)", kind: "text", step: "scene", path: ["workspace", "location", "propertyUse"], maxLength: 120 },
  { id: "core.incident_rescue_animal", label: "Animals rescued", kind: "integer", step: "scene", path: ["modules", "core_mod_incident", "incident_rescue_animal"], min: 0, max: 1000 },

  { id: "core.incident_actions_taken", label: "Actions taken", kind: "multi", step: "details", path: ["modules", "core_mod_incident", "incident_actions_taken"], valueSet: "type_action_tactic" },
  { id: "core.incident_noaction", label: "Why no action was taken (only if crews took no action)", kind: "select", step: "details", path: ["modules", "core_mod_incident", "incident_noaction"], valueSet: "type_noaction" },
  { id: "ems.chiefComplaint", label: "Medical: chief complaint", kind: "select", step: "details", path: ["workspace", "ems", "chiefComplaint"], options: EMS_CHIEF_COMPLAINTS, when: emsOnly, appliesTo: "medical incidents", required: true },
  { id: "ems.patientCount", label: "Medical: number of patients", kind: "integer", step: "details", path: ["workspace", "ems", "patientCount"], when: emsOnly, appliesTo: "medical incidents", min: 0, max: 500 },
  { id: "ems.responseLevel", label: "Medical: level of care", kind: "select", step: "details", path: ["workspace", "ems", "responseLevel"], options: LEVELS, when: emsOnly, appliesTo: "medical incidents" },
  { id: "ems.treatment", label: "Medical: main treatment", kind: "select", step: "details", path: ["workspace", "ems", "treatment"], options: EMS_TREATMENTS, when: emsOnly, appliesTo: "medical incidents" },
  { id: "ems.disposition", label: "Medical: disposition", kind: "select", step: "details", path: ["workspace", "ems", "disposition"], options: EMS_DISPOSITIONS, when: emsOnly, appliesTo: "medical incidents" },
  { id: "rescue.type", label: "Rescue: type of rescue", kind: "text", step: "details", path: ["workspace", "rescue", "type"], when: rescueOnly, appliesTo: "rescue incidents", maxLength: 120 },
  { id: "rescue.extricated", label: "Rescue: people extricated", kind: "integer", step: "details", path: ["workspace", "rescue", "extricated"], when: rescueOnly, appliesTo: "rescue incidents", min: 0, max: 500 },
  { id: "casualties.injuries", label: "Civilian injuries", kind: "integer", step: "details", path: ["workspace", "casualties", "injuries"], when: casualtiesOnly, appliesTo: "fire, medical and rescue incidents, or when people were present", min: 0, max: 1000 },
  { id: "casualties.fatalities", label: "Civilian deaths", kind: "integer", step: "details", path: ["workspace", "casualties", "fatalities"], when: casualtiesOnly, appliesTo: "fire, medical and rescue incidents, or when people were present", min: 0, max: 1000 },
  { id: "casualties.ffInjuries", label: "Firefighter injuries", kind: "integer", step: "details", path: ["workspace", "casualties", "ffInjuries"], when: casualtiesOnly, appliesTo: "fire, medical and rescue incidents, or when people were present", min: 0, max: 500 },
  { id: "propertyLoss.property", label: "Property loss ($)", kind: "number", step: "details", path: ["workspace", "propertyLoss", "property"], when: fireOnly, appliesTo: "fire incidents", min: 0, max: 1e9 },
  { id: "propertyLoss.contents", label: "Contents loss ($)", kind: "number", step: "details", path: ["workspace", "propertyLoss", "contents"], when: fireOnly, appliesTo: "fire incidents", min: 0, max: 1e9 },

  { id: "narrative", label: "Narrative", kind: "textarea", step: "narrative", path: ["workspace", "narrative", "body"], required: true, maxLength: 8000 },
];

const INTEGER_MODULE_FIELDS = new Set(["hazsit_evacuated", "sprinklers_activated", "structure_floor_of_origin"]);

const MODULE_AGENT_FIELDS = Object.entries(MODULE_FIELDS).flatMap(([moduleId, fields]) => {
  const [applies, appliesTo] = MODULE_APPLIES[moduleId] || [always, ""];
  return fields.map((f) => {
    let kind = f.kind;
    if (kind === "number" && INTEGER_MODULE_FIELDS.has(f.name)) kind = "integer";
    return {
      id: `${moduleId}.${f.name}`,
      label: `${{ mod_fire: "Fire", mod_alarms: "Alarms", mod_hazard: "Hazard", mod_medical: "Medical" }[moduleId] || moduleId}: ${f.label}`,
      kind,
      step: "details",
      path: ["modules", moduleId, f.name],
      valueSet: f.valueSet,
      options: f.options,
      required: Boolean(f.required),
      // The module must apply to the report and the field's own condition must hold.
      when: (r) => applies(r) && (!f.when || f.when(r)),
      appliesTo: f.when ? `${appliesTo}, when the earlier answers call for it` : appliesTo,
      ...(f.name === "structure_floor_of_origin" ? { min: -10, max: 200 } : { min: 0, max: 1e7 }),
      maxLength: 200,
    };
  });
});

/** Every field the agent may propose a value for. */
export const AGENT_FIELDS = [...BASE_FIELDS, ...MODULE_AGENT_FIELDS].map((f) => ({ when: always, ...f }));

const FIELD_BY_ID = new Map(AGENT_FIELDS.map((f) => [f.id, f]));

export function agentField(id) {
  return FIELD_BY_ID.get(String(id || "")) || null;
}

/** The allowed codes for a select or multi field (value + label). */
export function fieldChoices(field) {
  if (!field) return [];
  if (field.options) return field.options;
  if (field.valueSet) return options(field.valueSet);
  return [];
}

// ---------------------------------------------------------------- reading the report

function getPath(object, path) {
  return path.reduce((value, key) => (value && typeof value === "object" ? value[key] : undefined), object);
}

function setPath(object, path, value) {
  const [key, ...rest] = path;
  const base = object && typeof object === "object" && !Array.isArray(object) ? object : {};
  if (!rest.length) return { ...base, [key]: value };
  return { ...base, [key]: setPath(base[key], rest, value) };
}

/** The field's current value on the report. */
export function currentValue(report, field) {
  if (!field) return undefined;
  if (field.id === "narrative") return String(report?.workspace?.narrative?.body || core(report).incident_narrative_outcome || "");
  if (field.id === "disciplines") return report?.disciplines || report?.workspace?.disciplines || [];
  return getPath(report || {}, field.path);
}

function unitKey(id) {
  return String(id || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// ---------------------------------------------------------------- checking values

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

function validDate(y, m, d) {
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return dt.getUTCFullYear() === Number(y) && dt.getUTCMonth() === Number(m) - 1 && dt.getUTCDate() === Number(d)
    && Number(y) >= 1990 && Number(y) <= 2100;
}

/** "YYYY-MM-DDTHH:mm" (or with seconds), or "" when the value isn't a local date and time. */
export function normalizeDateTime(value) {
  const match = String(value ?? "").trim().match(DATETIME);
  if (!match) return "";
  const [, y, mo, d, h, mi, s] = match;
  if (!validDate(y, mo, d) || Number(h) > 23 || Number(mi) > 59 || (s !== undefined && Number(s) > 59)) return "";
  return `${y}-${mo}-${d}T${h}:${mi}${s !== undefined ? `:${s}` : ""}`;
}

export function normalizeDate(value) {
  const match = String(value ?? "").trim().match(DATE);
  if (!match || !validDate(match[1], match[2], match[3])) return "";
  return match[0];
}

function cleanText(value, max) {
  return String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
}

/** Codes close to a wrong one, to help the agent fix it. */
export function similarCodes(field, value, limit = 6) {
  const words = String(value || "").toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length > 2);
  if (!words.length) return [];
  return fieldChoices(field)
    .map((o) => ({ o, score: words.filter((w) => `${o.value} ${o.label}`.toUpperCase().includes(w)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.o.value);
}

function fail(error, hint = []) {
  return { ok: false, error, hint };
}

function checkCode(field, code) {
  const value = String(code ?? "").trim();
  return fieldChoices(field).some((o) => o.value === value) ? value : null;
}

/**
 * Check one proposed change against the catalog and the NERIS value sets.
 * `report` is the draft as it would be with the earlier accepted-for-review changes.
 * @returns {{ ok: true, change: { field: string, op: string, value: any } } | { ok: false, error: string, hint: string[] }}
 */
export function validateChange(change, report = {}) {
  const field = agentField(change?.field);
  if (!field) return fail(`"${String(change?.field || "").slice(0, 80)}" isn't a field you can fill in.`);
  if (!field.when(report)) {
    return fail(`${field.label} only applies to ${field.appliesTo || "some reports"}; it doesn't apply to this report as it stands. Set the incident type or the earlier answer first.`);
  }
  const op = change.op === "add" && field.kind === "multi" ? "add" : "set";
  const raw = change.value;

  switch (field.kind) {
    case "select": {
      const value = checkCode(field, raw);
      if (!value) return fail(`"${String(raw ?? "").slice(0, 80)}" isn't an allowed code for ${field.label}.`, similarCodes(field, raw));
      return { ok: true, change: { field: field.id, op, value } };
    }
    case "multi": {
      const list = [...new Set(asList(raw).map((v) => String(v).trim()).filter(Boolean))];
      if (!list.length) return fail(`Give at least one code for ${field.label}.`);
      if (list.length > 40) return fail(`Too many codes for ${field.label}.`);
      const bad = list.filter((v) => !checkCode(field, v));
      if (bad.length) return fail(`These aren't allowed codes for ${field.label}: ${bad.slice(0, 5).join(", ")}.`, similarCodes(field, bad[0]));
      return { ok: true, change: { field: field.id, op, value: list } };
    }
    case "yesno": {
      const v = raw === true || /^(true|yes)$/i.test(String(raw ?? "").trim()) ? "True"
        : raw === false || /^(false|no)$/i.test(String(raw ?? "").trim()) ? "False" : "";
      if (!v) return fail(`${field.label} takes "True" or "False".`);
      return { ok: true, change: { field: field.id, op, value: v } };
    }
    case "number":
    case "integer": {
      const text = String(raw ?? "").trim().replace(/[$,]/g, "");
      const n = Number(text);
      if (!text || !Number.isFinite(n)) return fail(`${field.label} takes a number.`);
      if (field.kind === "integer" && !Number.isInteger(n)) return fail(`${field.label} takes a whole number.`);
      if ((field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max)) {
        return fail(`${field.label} must be between ${field.min} and ${field.max}.`);
      }
      return { ok: true, change: { field: field.id, op, value: String(n) } };
    }
    case "date": {
      const v = normalizeDate(raw);
      if (!v) return fail(`${field.label} takes a date as YYYY-MM-DD.`);
      return { ok: true, change: { field: field.id, op, value: v } };
    }
    case "datetime": {
      const v = normalizeDateTime(raw);
      if (!v) return fail(`${field.label} takes a local date and time as YYYY-MM-DDTHH:mm (seconds optional).`);
      return { ok: true, change: { field: field.id, op, value: v } };
    }
    case "text":
    case "textarea": {
      const v = cleanText(raw, field.maxLength || 200);
      if (!v) return fail(`${field.label} can't be empty.`);
      return { ok: true, change: { field: field.id, op, value: v } };
    }
    case "unit": {
      const u = raw && typeof raw === "object" ? raw : {};
      const unitId = cleanText(u.unitId, 40);
      if (!unitId) return fail("Give the unit's ID (for example E1 or Medic 2).");
      const value = { unitId };
      for (const key of ["dispatchTime", "enrouteTime", "arrivalTime", "clearTime"]) {
        if (u[key] === undefined || u[key] === null || u[key] === "") continue;
        const t = normalizeDateTime(u[key]);
        if (!t) return fail(`${unitId}: ${key} takes a local date and time as YYYY-MM-DDTHH:mm.`);
        value[key] = t;
      }
      const order = ["dispatchTime", "enrouteTime", "arrivalTime", "clearTime"].filter((k) => value[k]);
      for (let i = 1; i < order.length; i += 1) {
        if (value[order[i]] < value[order[i - 1]]) return fail(`${unitId}: ${order[i]} is before ${order[i - 1]}. Check the times.`);
      }
      return { ok: true, change: { field: field.id, op: "set", value } };
    }
    default:
      return fail(`${field.label} can't be filled in by the assistant.`);
  }
}

// ---------------------------------------------------------------- applying changes

/**
 * The report with one checked change applied. Keeps the editor's side effects: the
 * primary incident type and type summary, the actions list, the narrative's AI flags.
 * `meta.model` is recorded on an AI-written narrative.
 */
export function applyChange(report = {}, change, meta = {}) {
  const field = agentField(change?.field);
  if (!field) return report;
  let next = { ...report };

  if (field.kind === "unit") {
    const units = Array.isArray(report.workspace?.units) ? report.workspace.units : [];
    const key = unitKey(change.value.unitId);
    const index = units.findIndex((u) => unitKey(u.unitId) === key);
    const times = Object.fromEntries(["dispatchTime", "enrouteTime", "arrivalTime", "clearTime"].filter((k) => change.value[k]).map((k) => [k, change.value[k]]));
    const list = index >= 0
      ? units.map((u, i) => (i === index ? { ...u, ...times } : u))
      : [...units, { unitId: change.value.unitId, apparatusType: "", station: "", dispatchTime: "", enrouteTime: "", arrivalTime: "", clearTime: "", ...times, source: "ai-agent" }];
    return setPath(next, ["workspace", "units"], list);
  }

  let value = change.value;
  if (field.kind === "multi" && change.op === "add") {
    value = [...new Set([...asList(currentValue(report, field)).map(String), ...value])];
  }

  if (field.id === "narrative") {
    next = setPath(next, ["workspace", "narrative"], {
      ...(report.workspace?.narrative || {}),
      body: value,
      aiGenerated: true,
      reviewedAt: "",
      model: String(meta.model || ""),
      generatedAt: meta.at || new Date().toISOString(),
    });
    return setPath(next, ["modules", "core_mod_incident", "incident_narrative_outcome"], value);
  }

  if (field.id === "disciplines") {
    next = setPath(next, ["disciplines"], value);
    return setPath(next, ["workspace", "disciplines"], value);
  }

  next = setPath(next, field.path, value);

  if (field.id === "core.incident_final_type") {
    next = setPath(next, ["modules", "core_mod_incident", "incident_final_type_primary"], value.map((_, i) => (i === 0 ? "True" : "False")));
    next = setPath(next, ["modules", "core_mod_incident", "incident_internal_id"], report.reportNumber || core(report).incident_internal_id || "");
    next.incidentTypeSummary = value.map((t) => codeLabel(t)).join(", ");
  }
  if (field.id === "core.incident_actions_taken") next = setPath(next, ["workspace", "actions"], value);
  if (field.id === "core.incident_aid_direction") next = setPath(next, ["workspace", "mutualAid"], "given-or-received");
  return next;
}

/** Apply several checked changes in order. */
export function applyChanges(report, changes = [], meta = {}) {
  return changes.reduce((r, c) => applyChange(r, c, meta), report);
}

/** What applying the changes alters, as an editor patch: only the top-level keys that change. */
export function changesPatch(report, changes = [], meta = {}) {
  const next = applyChanges(report, changes, meta);
  const patch = {};
  for (const key of Object.keys(next)) {
    if (next[key] !== report[key]) patch[key] = next[key];
  }
  return patch;
}

// ---------------------------------------------------------------- describing values

/** A value in plain words ("Hydrant (less than 500 gpm)", "E1: on scene 14:32"). */
export function describeValue(field, value) {
  if (!field) return String(value ?? "");
  if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) return "";
  if (field.kind === "unit") {
    const parts = [["dispatchTime", "dispatched"], ["enrouteTime", "en route"], ["arrivalTime", "on scene"], ["clearTime", "cleared"]]
      .filter(([k]) => value[k]).map(([k, label]) => `${label} ${String(value[k]).replace("T", " ")}`);
    return parts.length ? `${value.unitId}: ${parts.join(", ")}` : String(value.unitId || "");
  }
  if (field.kind === "yesno") return value === "True" ? "Yes" : value === "False" ? "No" : String(value);
  if (field.kind === "select" || field.kind === "multi") {
    const choices = fieldChoices(field);
    return asList(value).map((v) => choices.find((o) => o.value === v)?.label || String(v)).join("; ");
  }
  if (field.kind === "datetime") return String(value).replace("T", " ");
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/** The field's current value in plain words, for showing "now: … → proposed: …". */
export function describeCurrent(report, field, change) {
  if (!field) return "";
  if (field.kind === "unit") {
    const unit = (report?.workspace?.units || []).find((u) => unitKey(u.unitId) === unitKey(change?.value?.unitId));
    return unit ? describeValue(field, unit) : "";
  }
  return describeValue(field, currentValue(report, field));
}

// ---------------------------------------------------------------- what the agent sees

/** Values already on the report, keyed by field id (only fields that have one). */
export function filledValues(report = {}) {
  const out = {};
  for (const field of AGENT_FIELDS) {
    if (field.kind === "unit") continue;
    const value = currentValue(report, field);
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && !asList(value).length)) continue;
    out[field.id] = field.id === "narrative" ? String(value).slice(0, 3000) : value;
  }
  const units = (report.workspace?.units || []).slice(0, 30).map((u) => Object.fromEntries(
    ["unitId", "dispatchTime", "enrouteTime", "arrivalTime", "clearTime"].filter((k) => u[k]).map((k) => [k, String(u[k]).slice(0, 40)]),
  ));
  if (units.length) out.units = units;
  return out;
}

/** Fields that apply to the report as it stands and are still empty. */
export function openFields(report = {}) {
  return AGENT_FIELDS
    .filter((f) => f.kind !== "unit" && f.when(report))
    .filter((f) => {
      const v = currentValue(report, f);
      return v === undefined || v === null || v === "" || (Array.isArray(v) && !asList(v).length);
    })
    .map((f) => f.id);
}

/** What's still missing for NERIS (the same checklist the editor shows), as plain lines. */
export function missingItems(report = {}) {
  return reportChecklist(report)
    .filter((i) => i.required && !i.done)
    .map((i) => (i.problem ? i.label : `${i.label} is missing`));
}

/**
 * The catalog as text for the agent's instructions: one line per field with its id, kind
 * and when it applies, and for coded fields every allowed code with its meaning.
 */
export function catalogText() {
  const lines = [];
  for (const f of AGENT_FIELDS) {
    const flags = [f.required ? "required" : "", f.appliesTo ? `only for ${f.appliesTo}` : ""].filter(Boolean).join("; ");
    lines.push(`- ${f.id} | ${f.label} | ${f.kind}${flags ? ` | ${flags}` : ""}`);
    if (f.kind === "select" || f.kind === "multi") {
      for (const o of fieldChoices(f)) lines.push(`    ${o.value} = ${o.label}`);
    }
  }
  return lines.join("\n");
}
