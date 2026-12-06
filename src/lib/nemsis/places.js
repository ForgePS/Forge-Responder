/**
 * Places by name. NEMSIS stores a state as its 2-digit ANSI (FIPS) code, a county as its 5-digit ANSI code, a city as
 * its GNIS feature id and a country as its 2-letter ISO code. Crews see and pick names; the code is what's saved.
 *
 * States and countries are listed here. Counties and cities come one state at a time from src/data/places/<FIPS>.json
 * (US Census Gazetteer, scripts/build-place-lists.mjs), loaded when needed (usePlaces.js); the functions below take
 * that state's data as `stateData` ({ counties: [[name, fips]], cities: [[name, gnis]] }).
 */
import COUNTRY_LIST from "../../data/countries.js";

/** NEMSIS data type → the kind of place it holds. */
export const PLACE_TYPES = Object.freeze({
  ANSIStateCode: "state",
  ANSICountyCode: "county",
  CityGnisCode: "city",
  ANSICountryCode: "country",
});

/** For a city or county field, the state field of the same address (its county and city lists follow that state). */
export const STATE_FIELD_FOR = Object.freeze({
  "ePatient.06": "ePatient.08",
  "ePatient.07": "ePatient.08",
  "eScene.17": "eScene.18",
  "eScene.21": "eScene.18",
  "eDisposition.04": "eDisposition.05",
  "eDisposition.06": "eDisposition.05",
});

/** [name, FIPS code], by name: the states, DC and the territories NEMSIS allows. */
export const STATES = Object.freeze([
  ["Alabama", "01"], ["Alaska", "02"], ["American Samoa", "60"], ["Arizona", "04"], ["Arkansas", "05"],
  ["California", "06"], ["Colorado", "08"], ["Connecticut", "09"], ["Delaware", "10"], ["District of Columbia", "11"],
  ["Florida", "12"], ["Georgia", "13"], ["Guam", "66"], ["Hawaii", "15"], ["Idaho", "16"], ["Illinois", "17"],
  ["Indiana", "18"], ["Iowa", "19"], ["Kansas", "20"], ["Kentucky", "21"], ["Louisiana", "22"], ["Maine", "23"],
  ["Maryland", "24"], ["Massachusetts", "25"], ["Michigan", "26"], ["Minnesota", "27"], ["Mississippi", "28"],
  ["Missouri", "29"], ["Montana", "30"], ["Nebraska", "31"], ["Nevada", "32"], ["New Hampshire", "33"],
  ["New Jersey", "34"], ["New Mexico", "35"], ["New York", "36"], ["North Carolina", "37"], ["North Dakota", "38"],
  ["Northern Mariana Islands", "69"], ["Ohio", "39"], ["Oklahoma", "40"], ["Oregon", "41"], ["Pennsylvania", "42"],
  ["Puerto Rico", "72"], ["Rhode Island", "44"], ["South Carolina", "45"], ["South Dakota", "46"], ["Tennessee", "47"],
  ["Texas", "48"], ["U.S. Virgin Islands", "78"], ["Utah", "49"], ["Vermont", "50"], ["Virginia", "51"],
  ["Washington", "53"], ["West Virginia", "54"], ["Wisconsin", "55"], ["Wyoming", "56"],
]);

/** Two-letter postal abbreviations, so "MS" can be typed for Mississippi. */
const STATE_ABBREVIATIONS = Object.freeze({
  AL: "01", AK: "02", AZ: "04", AR: "05", CA: "06", CO: "08", CT: "09", DE: "10", DC: "11", FL: "12", GA: "13",
  HI: "15", ID: "16", IL: "17", IN: "18", IA: "19", KS: "20", KY: "21", LA: "22", ME: "23", MD: "24", MA: "25",
  MI: "26", MN: "27", MS: "28", MO: "29", MT: "30", NE: "31", NV: "32", NH: "33", NJ: "34", NM: "35", NY: "36",
  NC: "37", ND: "38", OH: "39", OK: "40", OR: "41", PA: "42", RI: "44", SC: "45", SD: "46", TN: "47", TX: "48",
  UT: "49", VT: "50", VA: "51", WA: "53", WV: "54", WI: "55", WY: "56", AS: "60", GU: "66", MP: "69", PR: "72", VI: "78",
});

/** [name, ISO code], by name. */
export const COUNTRIES = Object.freeze(COUNTRY_LIST.map(([name, code]) => Object.freeze([name, code])));

/** The kind of place a field holds ("state" | "county" | "city" | "country"), or "" for any other field. */
export function placeKind(dataType) {
  return PLACE_TYPES[dataType] ?? "";
}

const norm = (text) => String(text ?? "").trim().toLowerCase().replace(/\s+/g, " ");
/** "DeSoto County" → "desoto"; also Parish, Borough, Census Area, Municipality and the like. */
const countyBase = (name) => norm(name).replace(/\s+(county|parish|borough|census area|city and borough|municipality|municipio|island|district)$/, "");

/** The list a picker shows: [{ value: code, label: name }]. Counties and cities need the state's data. */
export function placeOptions(kind, stateData) {
  const list = kind === "state" ? STATES : kind === "country" ? COUNTRIES
    : kind === "county" ? stateData?.counties ?? [] : kind === "city" ? stateData?.cities ?? [] : [];
  return list.map(([label, value]) => ({ value, label }));
}

/** The name for a stored code, or "" when it isn't on the list (or the state's data isn't loaded yet). */
export function placeName(kind, code, stateData) {
  const c = String(code ?? "").trim();
  if (!c) return "";
  const list = kind === "state" ? STATES : kind === "country" ? COUNTRIES
    : kind === "county" ? stateData?.counties ?? [] : kind === "city" ? stateData?.cities ?? [] : [];
  return list.find(([, value]) => value === c)?.[0] ?? "";
}

/**
 * The code for typed text: a name on the list (any case; "MS" for a state; a county with or without "County"),
 * or "" when it doesn't match. A code already in NEMSIS form is kept as it is.
 */
export function placeCode(kind, text, stateData) {
  const t = norm(text);
  if (!t) return "";
  if (kind === "state") {
    if (/^\d{2}$/.test(t)) return t;
    return STATE_ABBREVIATIONS[t.toUpperCase()] ?? STATES.find(([name]) => norm(name) === t)?.[1] ?? "";
  }
  if (kind === "country") {
    if (/^[a-z]{2}$/.test(t) && COUNTRIES.some(([, code]) => code === t.toUpperCase())) return t.toUpperCase();
    if (["usa", "u.s.", "u.s.a.", "america", "united states of america"].includes(t)) return "US";
    return COUNTRIES.find(([name]) => norm(name) === t)?.[1] ?? "";
  }
  if (kind === "county") {
    if (/^\d{5}$/.test(t)) return t;
    const counties = stateData?.counties ?? [];
    return (counties.find(([name]) => norm(name) === t) ?? counties.find(([name]) => countyBase(name) === countyBase(t)))?.[1] ?? "";
  }
  if (kind === "city") {
    if (/^[1-9]\d{0,9}$/.test(t)) return t;
    const cities = stateData?.cities ?? [];
    const exact = cities.filter(([name]) => norm(name) === t);
    if (exact.length === 1) return exact[0][1];
    // "Springfield" when the list says "Springfield (town)": only if just one place has that name.
    const loose = cities.filter(([name]) => norm(name).replace(/\s*\(.*\)$/, "") === t);
    return loose.length === 1 ? loose[0][1] : "";
  }
  return "";
}

/** The state (FIPS) a county code belongs to: its first two digits. */
export function countyState(code) {
  const c = String(code ?? "");
  return /^\d{5}$/.test(c) ? c.slice(0, 2) : "";
}

/** The state code for the county and city lists of a field, or "" (pcr read through `readValue(el)`). */
export function placeStateFor(el, readValue) {
  const stateEl = STATE_FIELD_FOR[el];
  if (!stateEl) return "";
  const own = String(readValue(stateEl) ?? "");
  if (/^\d{2}$/.test(own)) return own;
  // No state in this address yet: the incident's state (CAD fills it in), so a local patient needs no extra step.
  const scene = String(readValue("eScene.18") ?? "");
  return /^\d{2}$/.test(scene) ? scene : "";
}

/* County and city lists already loaded in this session, by state FIPS (usePlaces.js adds to it), so read-only views
 * (print, handoff) can show names without loading anything themselves. */
const loadedStates = new Map();

/** Keep a state's loaded county and city list for placeText. */
export function rememberStatePlaces(stateFips, stateData) {
  if (stateFips && stateData) loadedStates.set(String(stateFips), stateData);
}

/** Display text for a stored place code: its name when known (a county or city once its state is loaded), else the code. */
export function placeText(kind, code) {
  const c = String(code ?? "").trim();
  if (!c) return "";
  if (kind === "state" || kind === "country") return placeName(kind, c) || c;
  if (kind === "county") return placeName(kind, c, loadedStates.get(countyState(c))) || c;
  if (kind === "city") {
    for (const data of loadedStates.values()) {
      const name = placeName(kind, c, data);
      if (name) return name;
    }
  }
  return c;
}

/** The states whose county and city lists a report needs for names: its address states and its counties' states. */
export function placeStatesIn(readValue) {
  const states = new Set();
  for (const el of new Set(Object.values(STATE_FIELD_FOR))) {
    const v = String(readValue(el) ?? "");
    if (/^\d{2}$/.test(v)) states.add(v);
  }
  for (const el of Object.keys(STATE_FIELD_FOR)) {
    const s = countyState(readValue(el));
    if (s) states.add(s);
  }
  return [...states];
}

/**
 * When an address's state changes, its county and city from the old state no longer apply: the fields to clear.
 * A county or city stays if it was picked from the same state's list (e.g. the incident's state, before one was chosen).
 */
export function placesToClear(stateEl, newState, readValue) {
  return Object.entries(STATE_FIELD_FOR)
    .filter(([el, ownState]) => ownState === stateEl && String(readValue(el) ?? "") !== "")
    .filter(([el]) => placeStateFor(el, readValue) !== String(newState ?? ""))
    .map(([el]) => el);
}
