"use strict";

/**
 * Statewide fire district maps bundled with the functions
 * (functions/data/fire-districts/<ST>.json.gz, built by
 * scripts/heat-zone/build-state-fire-districts.mjs).
 *
 * Used to give a department its Heat Zone district boundary without anyone
 * uploading a file. Geometry always comes from the bundled map, never from the
 * caller.
 *
 * Automatic matching is deliberately strict:
 *   * by FDID, when the department profile has one (all districts with that FDID), or
 *   * by name, when the department's name or short name equals a district name
 *     (ignoring words like "Fire Department", "VFD", "City", "Rural") and every
 *     matching district has the same FDID.
 * Anything looser (city name, partial names) is only offered as a suggestion that
 * a Heat Zone manager confirms.
 */

const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { gunzipSync } = require("node:zlib");

const DATA_DIR = join(__dirname, "..", "..", "data", "fire-districts");
const cache = new Map();

const text = (value) => (value == null ? "" : String(value).trim());

function normalizeState(value) {
  const state = text(value).toUpperCase();
  return /^[A-Z]{2}$/.test(state) ? state : "";
}

/** The bundled map for a state, or null when there is none. */
function loadState(stateId) {
  const state = normalizeState(stateId);
  if (!state) return null;
  if (cache.has(state)) return cache.get(state);
  const file = join(DATA_DIR, `${state}.json.gz`);
  const data = existsSync(file) ? JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) : null;
  if (data) data.byId = new Map(data.districts.map((d) => [d.id, d]));
  cache.set(state, data);
  return data;
}

function availableStates() {
  return ["AR"].filter((state) => existsSync(join(DATA_DIR, `${state}.json.gz`)));
}

const FILLER = new Set([
  "fire", "department", "dept", "dpt", "fd", "vfd", "rfd", "mfd", "fpd", "vfr", "volunteer", "volunteers", "vol",
  "rural", "city", "municipal", "district", "protection", "rescue", "ems", "and", "of", "the", "inc", "assn", "association",
]);

/** "Alexander Fire Department" → "alexander"; "Boston Mtn Rural" → "boston mtn". */
function normalizeName(value) {
  return text(value).toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").split(" ")
    .filter((word) => word && !FILLER.has(word)).join(" ");
}

function normalizeFdid(value) {
  const digits = text(value).replace(/\D/g, "");
  return digits.length >= 4 && digits.length <= 5 ? digits.padStart(5, "0") : "";
}

function summary(district) {
  const { id, name, fdid, type, counties, squareMiles, revised } = district;
  return { id, name, fdid, type, counties, squareMiles, revised };
}

/**
 * Districts that belong to this department.
 * @returns {{ method: "fdid"|"name", key: string, fdid: string, districts: object[] } | null}
 */
function matchDepartment(profile = {}, data = loadState(profile.stateId)) {
  if (!data) return null;
  const fdid = normalizeFdid(profile.fdid);
  if (fdid) {
    const districts = data.districts.filter((d) => d.fdid === fdid);
    return districts.length ? { method: "fdid", key: fdid, fdid, districts } : null;
  }
  const names = [...new Set([profile.name, profile.shortName].map(normalizeName).filter(Boolean))];
  for (const name of names) {
    const hits = data.districts.filter((d) => normalizeName(d.name) === name);
    if (!hits.length) continue;
    const fdids = new Set(hits.map((d) => d.fdid));
    if (fdids.size !== 1) return null; // Two departments share this name: a person has to choose.
    const [only] = fdids;
    const districts = only ? data.districts.filter((d) => d.fdid === only) : hits;
    return { method: "name", key: name, fdid: only, districts };
  }
  return null;
}

/** Up to `limit` likely districts for the Settings picker, best first. */
function suggestDistricts(profile = {}, data = loadState(profile.stateId), limit = 8) {
  if (!data) return [];
  const fdid = normalizeFdid(profile.fdid);
  const names = [profile.name, profile.shortName].map(normalizeName).filter(Boolean);
  const city = normalizeName(profile.city);
  const scored = [];
  for (const d of data.districts) {
    const n = normalizeName(d.name);
    let score = 0;
    if (fdid && d.fdid === fdid) score += 100;
    if (names.includes(n)) score += 50;
    if (city && n === city) score += 30;
    if (!score && n && (names.some((name) => name && (name.includes(n) || n.includes(name))) || (city && (n.includes(city) || city.includes(n))))) score += 10;
    if (score) scored.push({ score, d });
  }
  return scored.sort((a, b) => b.score - a.score || a.d.name.localeCompare(b.d.name)).slice(0, limit).map(({ d }) => d.id);
}

function zoneIdFor(state, district) {
  return `state-${state.toLowerCase()}-${district.id}`;
}

module.exports = {
  availableStates,
  loadState,
  matchDepartment,
  normalizeFdid,
  normalizeName,
  normalizeState,
  suggestDistricts,
  summary,
  zoneIdFor,
};
