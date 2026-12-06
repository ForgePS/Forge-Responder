/**
 * The department's destinations (pure; unit tested): the hospitals and other facilities its crews transport to, set
 * by admins in Form settings or the department setup wizard (settings/emsForm.destinations, pcrForm.js). The
 * Destination section of the RMS editor and FORGE FIELD offers them as a drop-down by name; picking one fills in the
 * destination fields, which crews can still change. "Other / not listed" leaves the fields free to type.
 *
 *   destinations: [{
 *     id,          // stable key (the drop-down's value)
 *     name,        // eDisposition.01 (2-100 characters)
 *     code?,       // eDisposition.02, the state's or agency's facility code (2-50 characters)
 *     address?,    // eDisposition.03
 *     city?,       // eDisposition.04, GNIS code
 *     state?,      // eDisposition.05, ANSI (FIPS) state code, 2 digits
 *     county?,     // eDisposition.06, ANSI (FIPS) county code, 5 digits
 *     zip?,        // eDisposition.07
 *     type?,       // eDisposition.21, type of destination
 *     handoffEmail?, // where the hospital handoff is emailed (not NEMSIS)
 *   }]
 *
 * Never saved = no list (no drop-down). Values a NEMSIS export would reject are dropped when the list is saved; the
 * editors show destinationErrors first so admins can fix them.
 */
import { getLeaf, getValue, setLeaf } from "../nemsis/pcrModel.js";
import { instancesOf, readLeaf } from "../nemsis/schema.js";
import { ANSI_STATE_CODES } from "../../field/fieldDispatch.js";

export const DESTINATION_GROUP = "eDisposition.DestinationGroup";
export const DESTINATION_NAME_EL = "eDisposition.01";
export const DESTINATION_TYPE_EL = "eDisposition.21";
export const MAX_DESTINATIONS = 100;
/** The value the drop-down uses for "Other / not listed". */
export const OTHER_DESTINATION = "__other__";

/** Entry key → the NEMSIS element it fills. All but `type` sit in eDisposition.DestinationGroup. */
export const DESTINATION_FIELDS = Object.freeze({
  name: "eDisposition.01",
  code: "eDisposition.02",
  address: "eDisposition.03",
  city: "eDisposition.04",
  state: "eDisposition.05",
  county: "eDisposition.06",
  zip: "eDisposition.07",
  type: "eDisposition.21",
});
const GROUP_KEYS = ["name", "code", "address", "city", "state", "county", "zip"];

/** eDisposition.21 (NEMSIS 3.5.1 TypeOfDestination), in the data dictionary's words. */
export const DESTINATION_TYPES = Object.freeze({
  4221003: "Hospital-Emergency Department",
  4221005: "Hospital-Non-Emergency Department Bed",
  4221023: "Freestanding Emergency Department",
  4221021: "Urgent Care",
  4221007: "Clinic",
  4221025: "Dialysis Center",
  4221027: "Diagnostic Services",
  4221029: "Assisted Living Facility",
  4221033: "Nursing Home",
  4221041: "Skilled Nursing Facility",
  4221037: "Physical Rehabilitation Facility",
  4221031: "Mental Health Facility",
  4221039: "Drug and/or Alcohol Rehabilitation Facility",
  4221035: "Other Recurring Care Center",
  4221015: "Other EMS Responder (air)",
  4221017: "Other EMS Responder (ground)",
  4221019: "Police/Jail",
  4221009: "Morgue/Mortuary",
  4221001: "Home",
  4221013: "Other",
});
/** Destination types in the order the editors list them (hospitals first). */
export const DESTINATION_TYPE_ORDER = Object.freeze([
  "4221003", "4221005", "4221023", "4221021", "4221007", "4221025", "4221027", "4221029", "4221033", "4221041",
  "4221037", "4221031", "4221039", "4221035", "4221015", "4221017", "4221019", "4221009", "4221001", "4221013",
]);

/** dFacility.01 (DEM type of facility) → eDisposition.21. A hospital is taken to be its emergency department. */
export const FACILITY_TYPE_TO_DESTINATION = Object.freeze({
  1701001: "4221029", 1701003: "4221007", 1701005: "4221003", 1701007: "4221033", 1701009: "4221013",
  1701011: "4221021", 1701013: "4221037", 1701015: "4221031", 1701017: "4221025", 1701019: "4221027",
  1701021: "4221023", 1701023: "4221009", 1701025: "4221019", 1701027: "4221015", 1701029: "4221017",
  1701031: "4221035", 1701033: "4221039", 1701035: "4221041",
});

const STATE_CODES = new Set(Object.values(ANSI_STATE_CODES));
const PATTERNS = {
  city: /^[1-9]\d{0,9}$/, // CityGnisCode: a positive integer
  state: /^\d{2}$/,
  county: /^\d{5}$/,
  zip: /^(\d{5}|\d{5}-\d{4}|\d{5}-\d{5}|[A-Z]\d[A-Z] \d[A-Z]\d)$/,
};
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const ID = /^[A-Za-z0-9_-]{1,40}$/;

const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** "NC" or "37" → "37"; "" when it isn't a US state or territory. */
export function destinationStateCode(value) {
  const t = String(value ?? "").trim().toUpperCase();
  if (/^\d{2}$/.test(t)) return STATE_CODES.has(t) ? t : "";
  return ANSI_STATE_CODES[t] ?? "";
}

/** The values as stored, before checks (trimmed; state accepts "NC" as well as "37"). */
function cleanEntry(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const state = String(r.state ?? "").trim();
  return {
    id: String(r.id ?? "").trim(),
    name: text(r.name, 100),
    code: text(r.code, 50),
    address: text(r.address, 255),
    city: String(r.city ?? "").trim(),
    state: destinationStateCode(state) || state,
    county: String(r.county ?? "").trim(),
    zip: String(r.zip ?? "").trim().toUpperCase(),
    type: String(r.type ?? "").trim(),
    handoffEmail: String(r.handoffEmail ?? "").trim().toLowerCase(),
  };
}

/** What's wrong with one entry, by key ({} when it's fine). Shown in the editors before saving. */
export function destinationErrors(raw) {
  const e = cleanEntry(raw);
  const errors = {};
  if (e.name.length < 2) errors.name = "Enter the destination's name (at least 2 characters).";
  if (e.code && e.code.length < 2) errors.code = "A destination code is at least 2 characters.";
  if (e.city && !PATTERNS.city.test(e.city)) errors.city = "Use the city's GNIS code (numbers only).";
  if (e.state && !STATE_CODES.has(e.state)) errors.state = "Choose a state.";
  if (e.county && !PATTERNS.county.test(e.county)) errors.county = "Use the 5-digit county FIPS code (e.g. 28033).";
  if (e.zip && !PATTERNS.zip.test(e.zip)) errors.zip = "Use a 5-digit ZIP code (or ZIP+4).";
  if (e.type && !DESTINATION_TYPES[e.type]) errors.type = "Choose a destination type.";
  if (e.handoffEmail && !EMAIL.test(e.handoffEmail)) errors.handoffEmail = "Enter one email address.";
  return errors;
}

/**
 * Problems in a whole list, for blocking a save: [{ index, name, errors }], plus repeated names
 * (crews pick by name, so two destinations can't share one).
 */
export function destinationListProblems(list) {
  const out = [];
  const seen = new Map();
  (Array.isArray(list) ? list : []).forEach((raw, index) => {
    const errors = destinationErrors(raw);
    const name = cleanEntry(raw).name;
    const key = name.toLowerCase();
    if (key && seen.has(key)) errors.name = `"${name}" is listed twice. Give each destination its own name.`;
    else if (key) seen.set(key, index);
    if (Object.keys(errors).length) out.push({ index, name, errors });
  });
  if (Array.isArray(list) && list.length > MAX_DESTINATIONS) out.push({ index: MAX_DESTINATIONS, name: "", errors: { list: `At most ${MAX_DESTINATIONS} destinations.` } });
  return out;
}

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "destination";

/** A new id that isn't in `taken` (a Set of ids). */
export function newDestinationId(name, taken = new Set()) {
  const base = slug(String(name ?? ""));
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

/**
 * The stored list, cleaned: entries with a name only, names unique (case ignored), ids unique, values NEMSIS would
 * reject dropped, at most MAX_DESTINATIONS. Anything that isn't a list (never saved) gives an empty list.
 */
export function normalizeDestinations(raw) {
  if (!Array.isArray(raw)) return [];
  const names = new Set();
  const ids = new Set();
  const out = [];
  for (const entry of raw) {
    const e = cleanEntry(entry);
    if (e.name.length < 2 || names.has(e.name.toLowerCase())) continue;
    names.add(e.name.toLowerCase());
    const id = ID.test(e.id) && !ids.has(e.id) ? e.id : newDestinationId(e.name, ids);
    ids.add(id);
    const d = { id, name: e.name };
    if (e.code.length >= 2) d.code = e.code;
    if (e.address) d.address = e.address;
    for (const key of ["city", "county", "zip"]) if (e[key] && PATTERNS[key].test(e[key])) d[key] = e[key];
    if (STATE_CODES.has(e.state)) d.state = e.state;
    if (DESTINATION_TYPES[e.type]) d.type = e.type;
    if (EMAIL.test(e.handoffEmail)) d.handoffEmail = e.handoffEmail;
    out.push(d);
    if (out.length >= MAX_DESTINATIONS) break;
  }
  return out;
}

/** A one-line description for the drop-down and lists: address and type, never codes. */
export function destinationDetail(d) {
  return [d?.address, DESTINATION_TYPES[d?.type]].filter(Boolean).join(" · ");
}

/** The drop-down's choices: [{ value, label, detail }] by name. */
export function destinationOptions(list) {
  return (list || []).map((d) => ({ value: d.id, label: d.name, detail: destinationDetail(d) }));
}

const sameText = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/** The id of the listed destination the report names (eDisposition.01, and .02 when both have a code), or "". */
export function matchedDestinationId(schema, pcr, list) {
  const name = getValue(schema, pcr, DESTINATION_NAME_EL);
  if (name === undefined || name === "") return "";
  const code = getValue(schema, pcr, DESTINATION_FIELDS.code);
  const hit = (list || []).find((d) => sameText(d.name, name) && (!d.code || !code || sameText(d.code, code)));
  return hit ? hit.id : "";
}

/** The listed destination the report names, or null. */
export function matchedDestination(schema, pcr, list) {
  const id = matchedDestinationId(schema, pcr, list);
  return id ? (list || []).find((d) => d.id === id) || null : null;
}

/**
 * Fill the report's destination from a listed one. Every destination-address field is set to the entry's value,
 * or cleared when the entry has none (so nothing is left over from an earlier pick); the type of destination is set
 * when the entry has one and otherwise left as charted. Crews can change any of it afterwards.
 */
export function applyDestination(schema, pcr, entry) {
  if (!entry || !entry.name) return pcr;
  let next = pcr;
  for (const key of GROUP_KEYS) next = setLeaf(schema, next, DESTINATION_FIELDS[key], entry[key] ? String(entry[key]) : undefined);
  if (entry.type) next = setLeaf(schema, next, DESTINATION_FIELDS.type, String(entry.type));
  return next;
}

/**
 * "Other / not listed": when the report holds a listed destination, clear what that pick filled in so the crew types
 * their own. Anything they typed themselves is left alone.
 */
export function clearListedDestination(schema, pcr, list) {
  const entry = matchedDestination(schema, pcr, list);
  if (!entry) return pcr;
  let next = pcr;
  for (const key of GROUP_KEYS) {
    if (sameText(getValue(schema, next, DESTINATION_FIELDS[key]), entry[key])) next = setLeaf(schema, next, DESTINATION_FIELDS[key], undefined);
  }
  if (entry.type && getValue(schema, next, DESTINATION_FIELDS.type) === entry.type) next = setLeaf(schema, next, DESTINATION_FIELDS.type, undefined);
  return next;
}

/** True when any destination-address field holds a value or a not-value. */
export function hasDestination(schema, pcr) {
  return GROUP_KEYS.some((key) => {
    const v = readLeaf(getLeaf(schema, pcr, DESTINATION_FIELDS[key]));
    return v.value !== undefined || v.NV;
  });
}

/**
 * The department's handoff email for the report's destination, or "". The handoff carries PHI, so the address is
 * offered only when the report names a listed destination exactly: the same name and the same code (both blank
 * counts as the same). A changed or added code, or a renamed destination, gets no address.
 */
export function destinationHandoffEmail(schema, pcr, list) {
  const name = getValue(schema, pcr, DESTINATION_NAME_EL);
  if (name === undefined || name === "") return "";
  const code = String(getValue(schema, pcr, DESTINATION_FIELDS.code) ?? "").trim();
  const hit = (list || []).find((d) => sameText(d.name, name) && sameText(d.code ?? "", code));
  return hit?.handoffEmail || "";
}

// ---------------------------------------------------------------------------------------------------------------
// The agency's DEM facilities (dFacility) as a starting list
// ---------------------------------------------------------------------------------------------------------------

const leafValue = (raw) => {
  const v = readLeaf(raw).value;
  return v === undefined ? "" : String(v);
};

/**
 * Facilities in a NEMSIS DEM document as destinations (not normalized). Takes the DemographicReport (settings/emsDem
 * .report) or a whole imported DEMDataSet. Facilities without a name are skipped.
 */
export function destinationsFromDem(dem) {
  const reports = dem && typeof dem === "object" && dem.DemographicReport ? instancesOf(dem, "DemographicReport") : [dem];
  const out = [];
  for (const report of reports) {
    for (const container of instancesOf(report, "dFacility")) {
      for (const group of instancesOf(container, "dFacilityGroup")) {
        const type = FACILITY_TYPE_TO_DESTINATION[leafValue(group["dFacility.01"])] || "";
        for (const f of instancesOf(group, "dFacility.FacilityGroup")) {
          const name = text(leafValue(f["dFacility.02"]), 100);
          if (name.length < 2) continue;
          out.push({
            name,
            code: leafValue(f["dFacility.03"]),
            address: leafValue(f["dFacility.07"]),
            city: leafValue(f["dFacility.08"]),
            state: leafValue(f["dFacility.09"]),
            county: leafValue(f["dFacility.11"]),
            zip: leafValue(f["dFacility.10"]),
            type,
          });
        }
      }
    }
  }
  return out;
}

/**
 * Add destinations to a list, skipping names already on it. Returns { list, added, skipped } (list normalized and
 * capped at MAX_DESTINATIONS; skipped counts repeats and what didn't fit).
 */
export function mergeDestinations(existing, incoming) {
  const current = normalizeDestinations(existing);
  const names = new Set(current.map((d) => d.name.toLowerCase()));
  const fresh = [];
  let skipped = 0;
  for (const raw of incoming || []) {
    const name = cleanEntry(raw).name;
    if (name.length < 2 || names.has(name.toLowerCase())) { skipped += 1; continue; }
    names.add(name.toLowerCase());
    fresh.push(raw);
  }
  const list = normalizeDestinations([...current, ...fresh]);
  const added = list.length - current.length;
  return { list, added, skipped: skipped + (fresh.length - added) };
}
