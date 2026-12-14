/**
 * CAD call history for Heat Zone Analytics.
 *
 * Departments can import past calls for service from their CAD system (a CSV
 * export parsed in the browser, see src/lib/heatZone/cadHistoryCsv.js). Each
 * call is kept in departments/{id}/heatZoneCadCalls/{docId} (server-only) and
 * projected into heatZoneCalls next to the NERIS reports. These records are
 * never NERIS reports: they are not in the report list and are never submitted.
 *
 * A NERIS report that carries the same CAD call number replaces the imported
 * call in the analytics, so a call is never counted twice.
 */
const crypto = require("node:crypto");
const { validLatLng } = require("./geo");

const CAD_SOURCE = "cad-history";
const CAD_STATUS = "CAD history";
const MAX_ROWS_PER_REQUEST = 500;
const MAX_CALLS_PER_DEPARTMENT = 100_000;
const MAX_UNITS = 20;

const text = (value) => (value === null || value === undefined ? "" : String(value).trim());

/** Call numbers compare without case, spaces or punctuation ("24-0012" = "240012"). */
function callKey(value) {
  return text(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Firestore id for an imported call: readable when the number allows, hashed otherwise. */
function cadDocId(callNumber) {
  const key = callKey(callNumber);
  if (!key) return "";
  if (key.length <= 80) return `cad-${key}`;
  return `cad-h${crypto.createHash("sha256").update(key).digest("hex").slice(0, 40)}`;
}

// Wall-clock "YYYY-MM-DDTHH:mm[:ss]" (read in the department's zone) or an ISO
// time with a zone. The browser converts the CSV's date formats to one of these.
const TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?([zZ]|[+-]\d{2}:?\d{2})?$/;

function cleanTime(value) {
  const raw = text(value);
  if (!raw) return "";
  if (!TIME_PATTERN.test(raw)) return null;
  return Number.isNaN(Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw}Z`)) ? null : raw;
}

/**
 * Validate one row sent by the browser. Returns { record } or { error }.
 * Row: { callNumber, receivedAt, dispatchAt, enrouteAt, arrivalAt, clearAt,
 *        address, callType, priority, latitude, longitude, units[] }
 */
function normalizeCadRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return { error: "Not a call record." };
  const callNumber = text(row.callNumber).slice(0, 60);
  if (!callKey(callNumber)) return { error: "Missing CAD call number." };
  const times = {};
  for (const key of ["receivedAt", "dispatchAt", "enrouteAt", "arrivalAt", "clearAt"]) {
    const value = cleanTime(row[key]);
    if (value === null) return { error: `Unreadable ${key.replace(/At$/, "")} time.` };
    times[key] = value;
  }
  if (!times.receivedAt && !times.dispatchAt) return { error: "Missing call date and time." };
  const hasLat = text(row.latitude) !== "";
  const hasLng = text(row.longitude) !== "";
  const point = hasLat && hasLng ? validLatLng(Number(row.latitude), Number(row.longitude)) : null;
  const units = (Array.isArray(row.units) ? row.units : [])
    .map((u) => text(u).slice(0, 30))
    .filter(Boolean);
  return {
    record: {
      callNumber,
      ...times,
      address: text(row.address).slice(0, 200),
      callType: text(row.callType).slice(0, 120),
      priority: text(row.priority).slice(0, 40),
      latitude: point ? point.lat : null,
      longitude: point ? point.lng : null,
      units: [...new Set(units)].slice(0, MAX_UNITS),
    },
  };
}

/** Shape a stored call like a NERIS report, so projectReport can analyse it unchanged. */
function cadCallToReport(docId, call, departmentId) {
  return {
    id: docId,
    departmentId,
    status: CAD_STATUS,
    incidentAddress: text(call.address),
    incidentTypeSummary: text(call.callType),
    latitude: call.latitude ?? null,
    longitude: call.longitude ?? null,
    workspace: {
      cad: {
        incidentNumber: text(call.callNumber),
        receivedTime: text(call.receivedAt),
        dispatchTime: text(call.dispatchAt),
        enrouteTime: text(call.enrouteAt),
        arrivalTime: text(call.arrivalAt),
        clearTime: text(call.clearAt),
        priority: text(call.priority),
      },
      units: (Array.isArray(call.units) ? call.units : []).map((unitId) => ({ unitId: text(unitId) })),
    },
  };
}

/** CAD call keys a NERIS report covers (its CAD incident / call number and report number). */
function reportCallKeys(report) {
  const cad = report?.workspace?.cad || {};
  return [...new Set([cad.incidentNumber, cad.cadCallNumber, report?.reportNumber].map(callKey).filter(Boolean))];
}

module.exports = {
  CAD_SOURCE,
  CAD_STATUS,
  MAX_CALLS_PER_DEPARTMENT,
  MAX_ROWS_PER_REQUEST,
  cadCallToReport,
  cadDocId,
  callKey,
  normalizeCadRow,
  reportCallKeys,
};
