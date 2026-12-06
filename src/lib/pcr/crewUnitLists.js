/**
 * The department's crew members, units and medical devices (pure; unit tested): drop-downs for the report's crew,
 * unit and device fields, set by admins in Form settings or the department setup wizard (settings/emsForm.crewMembers,
 * .units and .devices; pcrForm.js). The RMS editor and FORGE FIELD offer them by name; picking one fills in the NEMSIS
 * fields, which crews can still change. "Other / not listed" leaves the field free to type. In FORGE FIELD a crew can
 * also set today's crew, unit and monitor once (the EMS card's "Crew and unit"); new reports start with them.
 *
 *   crewMembers: [{ id, name, memberId?, level? }]
 *     name      the person, as crews pick them (not NEMSIS; 2-100 characters)
 *     memberId  eCrew.01 Crew Member ID, e.g. the state license number (2-50). Blank: the name is used.
 *     level     eCrew.02 Crew Member Level (code)
 *   units: [{ id, number, callSign?, capability? }]
 *     number      eResponse.13 EMS Vehicle (Unit) Number (1-25)
 *     callSign    eResponse.14 EMS Unit Call Sign (1-50). Blank: the unit number is used.
 *     capability  eResponse.07 Unit Transport and Equipment Capability (code)
 *   devices: [{ id, name, serial, manufacturer? }]
 *     name          what crews pick, e.g. "Monitor 2 (LIFEPAK 15)" (not NEMSIS; 2-50)
 *     serial        eDevice.01 Medical Device Serial Number (2-50)
 *     manufacturer  shown with the name (dDevice.04 in the DEM; not on the report)
 *   reportDevices: [{ id, name, assetTag? }]
 *     The department's tablets and phones reports are written on (not NEMSIS; see reportDevice.js). name 2-50,
 *     assetTag up to 50.
 *
 * Never saved = no list (the fields stay free text). Values a NEMSIS export would reject are dropped when a list is
 * saved; the editors show the *Problems first so admins can fix them.
 */
import { getValue, setLeaf } from "../nemsis/pcrModel.js";
import { instancesOf, readLeaf } from "../nemsis/schema.js";

/** The value a drop-down uses for "Other / not listed". */
export const OTHER_CHOICE = "__other__";
export const MAX_CREW_MEMBERS = 300;
export const MAX_UNITS = 100;
export const MAX_DEVICES = 100;
export const MAX_REPORT_DEVICES = 200;

export const CREW_FIELDS = Object.freeze({ memberId: "eCrew.01", level: "eCrew.02", roles: "eCrew.03" });
export const CREW_GROUP = "eCrew.CrewGroup";
export const UNIT_FIELDS = Object.freeze({ number: "eResponse.13", callSign: "eResponse.14", capability: "eResponse.07" });
export const DEVICE_FIELDS = Object.freeze({ serial: "eDevice.01" });
export const DEVICE_GROUP = "eDevice.DeviceGroup";

/** eCrew.02 (NEMSIS 3.5.1 MemberLevel), most common first. */
export const CREW_LEVELS = Object.freeze({
  9925007: "Paramedic",
  9925033: "Critical Care Paramedic",
  9925001: "Advanced Emergency Medical Technician (AEMT)",
  9925002: "Emergency Medical Technician - Intermediate",
  9925005: "Emergency Medical Technician (EMT)",
  9925003: "Emergency Medical Responder (EMR)",
  9925035: "Community Paramedicine",
  9925043: "Registered Nurse",
  9925037: "Nurse Practitioner",
  9925039: "Physician Assistant",
  9925027: "Physician",
  9925041: "Licensed Practical Nurse (LPN)",
  9925029: "Respiratory Therapist",
  9925031: "Student",
  9925023: "Other Healthcare Professional",
  9925025: "Other Non-Healthcare Professional",
});
export const CREW_LEVEL_ORDER = Object.freeze([
  "9925007", "9925033", "9925001", "9925002", "9925005", "9925003", "9925035", "9925043", "9925037", "9925039",
  "9925027", "9925041", "9925029", "9925031", "9925023", "9925025",
]);

/** eResponse.07 (NEMSIS 3.5.1 UnitTransportEquipmentCapability). */
export const UNIT_CAPABILITIES = Object.freeze({
  2207015: "Ground Transport (ALS Equipped)",
  2207017: "Ground Transport (BLS Equipped)",
  2207019: "Ground Transport (Critical Care Equipped)",
  2207021: "Non-Transport-Medical Treatment (ALS Equipped)",
  2207023: "Non-Transport-Medical Treatment (BLS Equipped)",
  2207027: "Non-Transport-No Medical Equipment",
  2207025: "Wheel Chair Van/Ambulette",
  2207011: "Air Transport-Helicopter",
  2207013: "Air Transport-Fixed Wing",
});
export const UNIT_CAPABILITY_ORDER = Object.freeze(["2207015", "2207017", "2207019", "2207021", "2207023", "2207027", "2207025", "2207011", "2207013"]);

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const sameText = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const slug = (name, fallback) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || fallback;

/** A new id that isn't in `taken` (a Set of ids). */
export function newListId(name, taken = new Set(), fallback = "item") {
  const base = slug(name, fallback);
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

// ---------------------------------------------------------------------------------------------------------------
// One kind of list, described once: its cleaning, checks and the key crews pick it by
// ---------------------------------------------------------------------------------------------------------------

const KINDS = {
  crew: {
    max: MAX_CREW_MEMBERS,
    noun: "crew member",
    clean: (r) => ({ id: String(r.id ?? "").trim(), name: text(r.name, 100), memberId: text(r.memberId, 50), level: String(r.level ?? "").trim() }),
    errors: (e) => {
      const out = {};
      if (e.name.length < 2) out.name = "Enter the crew member's name (at least 2 characters).";
      if (e.memberId && e.memberId.length < 2) out.memberId = "A crew member ID is at least 2 characters.";
      if (e.level && !CREW_LEVELS[e.level]) out.level = "Choose a level.";
      return out;
    },
    keep: (e) => {
      const d = { name: e.name };
      if (e.memberId.length >= 2) d.memberId = e.memberId;
      if (CREW_LEVELS[e.level]) d.level = e.level;
      return d;
    },
    // Two crew members can't share a name (crews pick by name) or an ID (the report keeps only the ID).
    unique: [
      { key: (e) => e.name, field: "name", message: (e) => `"${e.name}" is listed twice. Add a middle initial or ID to tell them apart.` },
      { key: (e) => e.memberId, field: "memberId", message: (e) => `Crew member ID "${e.memberId}" is used twice.` },
    ],
  },
  units: {
    max: MAX_UNITS,
    noun: "unit",
    clean: (r) => ({ id: String(r.id ?? "").trim(), number: text(r.number, 25), callSign: text(r.callSign, 50), capability: String(r.capability ?? "").trim() }),
    errors: (e) => {
      const out = {};
      if (!e.number) out.number = "Enter the unit number.";
      if (e.capability && !UNIT_CAPABILITIES[e.capability]) out.capability = "Choose a transport and equipment capability.";
      return out;
    },
    keep: (e) => {
      const d = { number: e.number };
      if (e.callSign) d.callSign = e.callSign;
      if (UNIT_CAPABILITIES[e.capability]) d.capability = e.capability;
      return d;
    },
    unique: [{ key: (e) => e.number, field: "number", message: (e) => `Unit "${e.number}" is listed twice.` }],
  },
  devices: {
    max: MAX_DEVICES,
    noun: "device",
    clean: (r) => ({ id: String(r.id ?? "").trim(), name: text(r.name, 50), serial: text(r.serial, 50), manufacturer: text(r.manufacturer, 50) }),
    errors: (e) => {
      const out = {};
      if (e.name.length < 2) out.name = "Enter a name crews will recognize (at least 2 characters).";
      if (e.serial.length < 2) out.serial = "Enter the serial number (at least 2 characters).";
      if (e.manufacturer && e.manufacturer.length < 2) out.manufacturer = "A manufacturer is at least 2 characters.";
      return out;
    },
    keep: (e) => {
      const d = { name: e.name, serial: e.serial };
      if (e.manufacturer.length >= 2) d.manufacturer = e.manufacturer;
      return d;
    },
    unique: [
      { key: (e) => e.name, field: "name", message: (e) => `"${e.name}" is listed twice. Give each device its own name.` },
      { key: (e) => e.serial, field: "serial", message: (e) => `Serial number "${e.serial}" is listed twice.` },
    ],
  },
};

KINDS.reportDevices = {
  max: MAX_REPORT_DEVICES,
  noun: "tablet or phone",
  clean: (r) => ({ id: String(r.id ?? "").trim(), name: text(r.name, 50), assetTag: text(r.assetTag, 50) }),
  errors: (e) => (e.name.length < 2 ? { name: "Enter a name crews will recognize, e.g. \"Medic 1 tablet\" (at least 2 characters)." } : {}),
  keep: (e) => ({ name: e.name, ...(e.assetTag ? { assetTag: e.assetTag } : {}) }),
  unique: [
    { key: (e) => e.name, field: "name", message: (e) => `"${e.name}" is listed twice. Give each tablet or phone its own name.` },
    { key: (e) => e.assetTag, field: "assetTag", message: (e) => `Asset tag "${e.assetTag}" is used twice.` },
  ],
};

const kindOf = (kind) => {
  const k = KINDS[kind];
  if (!k) throw new Error(`crewUnitLists: unknown list "${kind}"`);
  return k;
};
const cleanOf = (k, raw) => k.clean(raw && typeof raw === "object" ? raw : {});

/** What's wrong with one entry, by key ({} when it's fine). kind: "crew" | "units" | "devices". */
export function entryErrors(kind, raw) {
  const k = kindOf(kind);
  return k.errors(cleanOf(k, raw));
}

/** Problems in a whole list, for blocking a save: [{ index, name, errors }], repeats included. */
export function listProblems(kind, list) {
  const k = kindOf(kind);
  const out = [];
  const seen = k.unique.map(() => new Set());
  (Array.isArray(list) ? list : []).forEach((raw, index) => {
    const e = cleanOf(k, raw);
    const errors = k.errors(e);
    k.unique.forEach((u, i) => {
      const key = String(u.key(e) || "").toLowerCase();
      if (!key) return;
      if (seen[i].has(key) && !errors[u.field]) errors[u.field] = u.message(e);
      seen[i].add(key);
    });
    if (Object.keys(errors).length) out.push({ index, name: entryLabel(kind, e), errors });
  });
  if (Array.isArray(list) && list.length > k.max) out.push({ index: k.max, name: "", errors: { list: `At most ${k.max} ${k.noun}s.` } });
  return out;
}

/**
 * The stored list, cleaned: entries that pass their checks only, no repeats (the first wins), ids unique, at most the
 * kind's limit. Anything that isn't a list (never saved) gives an empty list.
 */
export function normalizeList(kind, raw) {
  if (!Array.isArray(raw)) return [];
  const k = kindOf(kind);
  const seen = k.unique.map(() => new Set());
  const ids = new Set();
  const out = [];
  for (const entry of raw) {
    const e = cleanOf(k, entry);
    const kept = k.keep(e);
    const checked = k.clean(kept);
    if (Object.keys(k.errors(checked)).length) continue;
    const keys = k.unique.map((u) => String(u.key(checked) || "").toLowerCase());
    if (keys.some((key, i) => key && seen[i].has(key))) continue;
    keys.forEach((key, i) => key && seen[i].add(key));
    const id = ID.test(e.id) && !ids.has(e.id) ? e.id : newListId(entryLabel(kind, e), ids, k.noun.replace(/\s+/g, "-"));
    ids.add(id);
    out.push({ id, ...kept });
    if (out.length >= k.max) break;
  }
  return out;
}

/** The settings keys of the three lists and their kinds, as Form settings saves them. */
export const CREW_UNIT_LISTS = Object.freeze([
  { key: "crewMembers", kind: "crew", title: "crew members" },
  { key: "units", kind: "units", title: "units" },
  { key: "devices", kind: "devices", title: "devices" },
  { key: "reportDevices", kind: "reportDevices", title: "tablets and phones" },
]);

/** A save-blocking message for problems in any of the three lists ({ crewMembers, units, devices }), or "". */
export function crewUnitProblemMessage(lists) {
  const parts = CREW_UNIT_LISTS
    .map((l) => ({ title: l.title, names: listProblems(l.kind, lists?.[l.key]).map((p) => p.name || `number ${p.index + 1}`) }))
    .filter((p) => p.names.length)
    .map((p) => `${p.title} (${p.names.join(", ")})`);
  return parts.length ? `Fix the ${parts.join("; ")} marked below before saving.` : "";
}

export const normalizeCrewMembers = (raw) => normalizeList("crew", raw);
export const normalizeUnits = (raw) => normalizeList("units", raw);
export const normalizeDevices = (raw) => normalizeList("devices", raw);
export const normalizeReportDevices = (raw) => normalizeList("reportDevices", raw);

/**
 * Add entries to a list, skipping ones already on it (same name, unit number or serial). Returns
 * { list, added, skipped } (list normalized and capped; skipped counts repeats, entries that fail their checks and
 * what didn't fit).
 */
export function mergeList(kind, existing, incoming) {
  const current = normalizeList(kind, existing);
  const list = normalizeList(kind, [...current, ...(Array.isArray(incoming) ? incoming : [])]);
  const added = list.length - current.length;
  return { list, added, skipped: (Array.isArray(incoming) ? incoming.length : 0) - added };
}

// ---------------------------------------------------------------------------------------------------------------
// What crews see, and what goes on the report
// ---------------------------------------------------------------------------------------------------------------

/** eCrew.01 for a crew member: their ID, or their name when the department has no ID for them. */
export function crewMemberId(entry) {
  return text(entry?.memberId, 50) || text(entry?.name, 50);
}

/** eResponse.14 for a unit: its call sign, or its number. */
export function unitCallSign(entry) {
  return text(entry?.callSign, 50) || text(entry?.number, 25);
}

function entryLabel(kind, e) {
  if (kind === "units") return e?.number || "";
  return e?.name || "";
}

/** A one-line description under each choice. Crew IDs are shown so two people with similar names can be told apart. */
export function entryDetail(kind, entry) {
  if (kind === "crew") return [CREW_LEVELS[entry?.level], entry?.memberId && `ID ${entry.memberId}`].filter(Boolean).join(" · ");
  if (kind === "units") return [entry?.callSign && entry.callSign !== entry.number && `Call sign ${entry.callSign}`, UNIT_CAPABILITIES[entry?.capability]].filter(Boolean).join(" · ");
  if (kind === "reportDevices") return entry?.assetTag ? `Asset tag ${entry.assetTag}` : "";
  return [entry?.manufacturer, entry?.serial && `Serial ${entry.serial}`].filter(Boolean).join(" · ");
}

/** A drop-down's choices: [{ value, label, detail }]. */
export function listOptions(kind, list) {
  return (list || []).map((entry) => ({ value: entry.id, label: entryLabel(kind, entry), detail: entryDetail(kind, entry) }));
}

/** Call signs to choose from (each once), for the call sign drop-down: [{ value, label, detail }] valued by call sign. */
export function callSignOptions(units) {
  const seen = new Set();
  const out = [];
  for (const unit of units || []) {
    const sign = unitCallSign(unit);
    if (!sign || seen.has(sign.toLowerCase())) continue;
    seen.add(sign.toLowerCase());
    out.push({ value: sign, label: sign, detail: sign === unit.number ? "" : `Unit ${unit.number}` });
  }
  return out;
}

/** The listed unit whose number the report holds (eResponse.13, case ignored), or null. */
export function matchedUnit(schema, pcr, units) {
  const number = getValue(schema, pcr, UNIT_FIELDS.number);
  if (number === undefined || number === "") return null;
  return (units || []).find((u) => sameText(u.number, number)) || null;
}

/** The listed call sign the report holds (eResponse.14), as the list spells it, or "". */
/** The report's `unit` (shown in lists and remembered for next time) follows the call sign, else the unit number. */
export function reportUnitFrom(schema, nemsis, fallback = "") {
  const value = getValue(schema, nemsis || {}, UNIT_FIELDS.callSign) ?? getValue(schema, nemsis || {}, UNIT_FIELDS.number);
  return String(value ?? fallback ?? "");
}

/**
 * Report edits to a unit number or call sign, typed or picked: the NEMSIS change plus the report's `unit` following it.
 * update: the editor's report updater (report => partial report).
 */
export function unitFieldWriter(schema, update) {
  return (fn) => update((report) => {
    const nemsis = fn(report.nemsis || {});
    return { nemsis, unit: reportUnitFrom(schema, nemsis, report.unit) };
  });
}

export function matchedCallSign(schema, pcr, units) {
  const sign = getValue(schema, pcr, UNIT_FIELDS.callSign);
  if (sign === undefined || sign === "") return "";
  return callSignOptions(units).find((o) => sameText(o.value, sign))?.value || "";
}

/**
 * Fill the report's unit from a listed one: unit number, call sign and (when the unit has one) its transport and
 * equipment capability. Crews can change any of it afterwards.
 */
export function applyUnit(schema, pcr, unit) {
  if (!unit?.number) return pcr;
  let next = setLeaf(schema, pcr || {}, UNIT_FIELDS.number, String(unit.number));
  next = setLeaf(schema, next, UNIT_FIELDS.callSign, unitCallSign(unit));
  if (UNIT_CAPABILITIES[unit.capability]) next = setLeaf(schema, next, UNIT_FIELDS.capability, unit.capability);
  return next;
}

/** The listed crew member a crew row names (eCrew.01 at `at`, case ignored), or null. */
export function matchedCrewMember(schema, pcr, list, at = {}) {
  const id = getValue(schema, pcr, CREW_FIELDS.memberId, at);
  if (id === undefined || id === "") return null;
  return (list || []).find((m) => sameText(crewMemberId(m), id)) || null;
}

/** Fill a crew row (at = { "eCrew.CrewGroup": index }) from a listed crew member: ID, and level when listed. */
export function applyCrewMember(schema, pcr, entry, at = {}) {
  const id = crewMemberId(entry);
  if (id.length < 2) return pcr;
  let next = setLeaf(schema, pcr || {}, CREW_FIELDS.memberId, id, at);
  if (CREW_LEVELS[entry.level]) next = setLeaf(schema, next, CREW_FIELDS.level, entry.level, at);
  return next;
}

/** The listed device a device row names (eDevice.01 at `at`, case ignored), or null. */
export function matchedDevice(schema, pcr, list, at = {}) {
  const serial = getValue(schema, pcr, DEVICE_FIELDS.serial, at);
  if (serial === undefined || serial === "") return null;
  return (list || []).find((d) => sameText(d.serial, serial)) || null;
}

/** Fill a device row's serial number from a listed device. */
export function applyDevice(schema, pcr, entry, at = {}) {
  if (!entry?.serial) return pcr;
  return setLeaf(schema, pcr || {}, DEVICE_FIELDS.serial, entry.serial, at);
}

/** "Other / not listed": clear a field the pick filled, so the crew types their own. */
export function clearListedValue(schema, pcr, element, at = {}) {
  return setLeaf(schema, pcr || {}, element, undefined, at);
}

// ---------------------------------------------------------------------------------------------------------------
// Today's crew and unit (FORGE FIELD), filled into each new report
// ---------------------------------------------------------------------------------------------------------------

export const SHIFT_HOURS = 24;

/**
 * The shift's picks, cleaned against the department's current lists: { unit, crew: [entry], device } with entries
 * that are no longer listed dropped. Picks are kept by id.
 */
export function resolveShift(shift, lists = {}) {
  const byId = (list, id) => (list || []).find((e) => e.id === id) || null;
  const crew = [];
  for (const id of Array.isArray(shift?.crewIds) ? shift.crewIds : []) {
    const entry = byId(lists.crewMembers, id);
    if (entry && !crew.includes(entry)) crew.push(entry);
  }
  return { unit: byId(lists.units, shift?.unitId), crew, device: byId(lists.devices, shift?.deviceId) };
}

/** True while a saved shift hasn't run out. */
export function isShiftActive(shift, now = Date.now()) {
  return Boolean(shift?.expiresAt && new Date(shift.expiresAt).getTime() > now);
}

/** A shift to save: picks by id, running out SHIFT_HOURS from now. */
export function newShift({ unitId = "", crewIds = [], deviceId = "" } = {}, now = Date.now()) {
  return {
    unitId: String(unitId || ""),
    crewIds: [...new Set((crewIds || []).map(String).filter(Boolean))],
    deviceId: String(deviceId || ""),
    expiresAt: new Date(now + SHIFT_HOURS * 3_600_000).toISOString(),
  };
}

/** What newPcr needs from a resolved shift: { unit: { vehicleNumber, callSign }, crew: [{ id, level }] }. */
export function shiftReportInput(resolved) {
  const out = {};
  if (resolved?.unit) out.unit = { vehicleNumber: resolved.unit.number, callSign: unitCallSign(resolved.unit) };
  const crew = (resolved?.crew || []).map((m) => ({ id: crewMemberId(m), ...(CREW_LEVELS[m.level] ? { level: m.level } : {}) })).filter((m) => m.id.length >= 2);
  if (crew.length) out.crew = crew;
  return out;
}

/** Fill the rest of a new report from the shift: the unit's capability (newPcr fills the unit and crew). */
export function applyShiftExtras(schema, pcr, resolved) {
  const capability = resolved?.unit?.capability;
  return UNIT_CAPABILITIES[capability] ? setLeaf(schema, pcr, UNIT_FIELDS.capability, capability) : pcr;
}

/** A one-line summary of the shift for the EMS card: "Medic 1 · 2 crew · Monitor 2". */
export function shiftSummary(resolved) {
  const crew = resolved?.crew?.length || 0;
  return [resolved?.unit && unitCallSign(resolved.unit), crew && `${crew} crew`, resolved?.device?.name].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------------------------------------------------------
// Starting lists: the agency's DEM data and what the RMS already holds
// ---------------------------------------------------------------------------------------------------------------

const leafValue = (raw) => {
  const v = readLeaf(raw).value;
  return v === undefined ? "" : String(v);
};
const reportsOf = (dem) => (dem && typeof dem === "object" && dem.DemographicReport ? instancesOf(dem, "DemographicReport") : [dem]);

/**
 * Personnel, vehicles and devices in a NEMSIS DEM document, as list entries (not normalized). Takes the
 * DemographicReport (settings/emsDem.report) or a whole imported DEMDataSet.
 */
export function listsFromDem(dem) {
  const crewMembers = [];
  const units = [];
  const devices = [];
  for (const report of reportsOf(dem)) {
    for (const container of instancesOf(report, "dPersonnel")) {
      for (const p of instancesOf(container, "dPersonnel.PersonnelGroup")) {
        const nameGroup = instancesOf(p, "dPersonnel.NameGroup")[0] || {};
        const name = [leafValue(nameGroup["dPersonnel.02"]), leafValue(nameGroup["dPersonnel.03"]), leafValue(nameGroup["dPersonnel.01"])].filter(Boolean).join(" ");
        const licence = instancesOf(p, "dPersonnel.LicensureGroup")[0] || {};
        const practice = instancesOf(p, "dPersonnel.CertificationLevelGroup")[0] || {};
        crewMembers.push({
          name,
          memberId: leafValue(licence["dPersonnel.23"]),
          level: leafValue(practice["dPersonnel.38"]) || leafValue(licence["dPersonnel.24"]),
        });
      }
    }
    for (const container of instancesOf(report, "dVehicle")) {
      for (const v of instancesOf(container, "dVehicle.VehicleGroup")) {
        units.push({ number: leafValue(v["dVehicle.01"]), callSign: leafValue(v["dVehicle.03"]) });
      }
    }
    for (const container of instancesOf(report, "dDevice")) {
      for (const d of instancesOf(container, "dDevice.DeviceGroup")) {
        const serial = leafValue(d["dDevice.01"]);
        const manufacturer = leafValue(d["dDevice.04"]);
        const model = leafValue(d["dDevice.05"]);
        devices.push({ name: leafValue(d["dDevice.02"]) || [manufacturer, model].filter(Boolean).join(" ") || serial, serial, manufacturer });
      }
    }
  }
  return { crewMembers, units, devices };
}

/** A personnel EMS credential ("Paramedic", "AEMT", "EMT") as an eCrew.02 code, or "". */
export function crewLevelFromCredential(credential) {
  const t = String(credential ?? "").trim().toLowerCase();
  if (!t) return "";
  if (/critical\s*care/.test(t)) return "9925033";
  if (/paramedic|\bmedic\b|\bnrp\b/.test(t)) return "9925007";
  if (/aemt|advanced/.test(t)) return "9925001";
  if (/intermediate/.test(t)) return "9925002";
  if (/\bemr\b|first\s*responder|medical\s*responder/.test(t)) return "9925003";
  if (/\bemt\b|emergency medical tech/.test(t)) return "9925005";
  return "";
}

/**
 * RMS personnel as crew members: [{ name, level? }]. people: [{ name, emsLevel }] (active members only). Only
 * people with an EMS credential are offered when anyone has one; otherwise everyone.
 */
export function crewFromPersonnel(people) {
  const rows = (people || []).map((p) => ({ name: text(p?.name, 100), level: crewLevelFromCredential(p?.emsLevel) })).filter((p) => p.name.length >= 2);
  const credentialed = rows.filter((p) => p.level);
  return credentialed.length ? credentialed : rows.map(({ name }) => ({ name }));
}

const EMS_UNIT = /ambulance|medic|\bems\b|\bals\b|\bbls\b|rescue|squad|transport/i;

/**
 * RMS apparatus as units: [{ number, callSign? }]. apparatus: [{ label, unitDesignation?, fleetNumber?, name?, type? }].
 * Only EMS-looking apparatus (ambulance, medic, rescue…) are offered when there are any; otherwise all of it.
 */
export function unitsFromApparatus(apparatus) {
  const rows = (apparatus || []).map((a) => {
    const number = text(a?.fleetNumber || a?.unitDesignation || a?.label || a?.name, 25);
    const callSign = text(a?.unitDesignation || a?.label || a?.name, 50);
    return { number, ...(callSign && callSign !== number ? { callSign } : {}), ems: EMS_UNIT.test(`${a?.type ?? ""} ${a?.name ?? ""} ${a?.label ?? ""}`) };
  }).filter((u) => u.number);
  const ems = rows.filter((u) => u.ems);
  return (ems.length ? ems : rows).map(({ ems: _ems, ...u }) => u);
}

// ---------------------------------------------------------------------------------------------------------------
// The report fields that become drop-downs (RMS PcrFields and FORGE FIELD PcrFormScreen)
// ---------------------------------------------------------------------------------------------------------------

/** Element → which list it offers. lists: { crewMembers, units, devices } (normalized, from the form settings). */
export const LISTED_FIELDS = Object.freeze({
  [UNIT_FIELDS.number]: { list: "units", title: "Unit number", noun: "unit" },
  [UNIT_FIELDS.callSign]: { list: "units", title: "Call sign", noun: "call sign" },
  [CREW_FIELDS.memberId]: { list: "crewMembers", title: "Crew member", noun: "crew member" },
  [DEVICE_FIELDS.serial]: { list: "devices", title: "Device", noun: "device" },
});

/** The drop-down's choices for a listed field ([] when the department has no list for it). */
export function listedFieldOptions(element, lists) {
  const spec = LISTED_FIELDS[element];
  const list = spec ? lists?.[spec.list] || [] : [];
  if (!list.length) return [];
  if (element === UNIT_FIELDS.callSign) return callSignOptions(list);
  return listOptions(spec.list === "crewMembers" ? "crew" : spec.list, list);
}

/** The choice the report's value matches (an id, or the call sign), or "". */
export function listedFieldValue(schema, pcr, element, lists, at = {}) {
  switch (element) {
    case UNIT_FIELDS.number: return matchedUnit(schema, pcr, lists?.units)?.id || "";
    case UNIT_FIELDS.callSign: return matchedCallSign(schema, pcr, lists?.units);
    case CREW_FIELDS.memberId: return matchedCrewMember(schema, pcr, lists?.crewMembers, at)?.id || "";
    case DEVICE_FIELDS.serial: return matchedDevice(schema, pcr, lists?.devices, at)?.id || "";
    default: return "";
  }
}

/**
 * Apply a pick. A unit fills its number, call sign and capability; a call sign only the call sign; a crew member the
 * row's ID and level; a device the row's serial number. OTHER_CHOICE clears the field when it holds a listed value,
 * so the crew types their own.
 */
export function pickListedField(schema, pcr, element, lists, value, at = {}) {
  if (value === OTHER_CHOICE) {
    return listedFieldValue(schema, pcr, element, lists, at) ? clearListedValue(schema, pcr, element, at) : pcr;
  }
  const byId = (list) => (list || []).find((e) => e.id === value);
  switch (element) {
    case UNIT_FIELDS.number: return applyUnit(schema, pcr, byId(lists?.units));
    case UNIT_FIELDS.callSign: return value ? setLeaf(schema, pcr || {}, UNIT_FIELDS.callSign, value) : pcr;
    case CREW_FIELDS.memberId: return applyCrewMember(schema, pcr, byId(lists?.crewMembers) || {}, at);
    case DEVICE_FIELDS.serial: return applyDevice(schema, pcr, byId(lists?.devices), at);
    default: return pcr;
  }
}
