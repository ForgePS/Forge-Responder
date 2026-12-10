/**
 * Reads and callables for Response Performance, Accreditation & ISO, EMS Performance and
 * the portal's My Incident Responses (functions/lib/parity/performance). The browser only
 * reads; every change goes through a callable.
 */
import { doc, getDoc, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { callParity, newRequestId, tenantCollection, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";
import { getFirestoreDb } from "../firebaseClient.js";

export const COLLECTIONS = Object.freeze({
  settings: "responsePerfSettings",
  rows: "responsePerfRows",
  anomalies: "responsePerfAnomalies",
  meta: "responsePerfMeta",
  emsRows: "responsePerfEmsRows",
  emsMeta: "responsePerfEmsMeta",
  accreditation: "accreditationSettings",
  isoYears: "accreditationIsoYears",
});

/** Rows stored in monthly chunks, for months from..to ("YYYY-MM", inclusive). */
async function loadChunks(departmentId, name, fromMonth, toMonth) {
  const ref = tenantCollection(departmentId, name);
  if (!ref) return [];
  const clauses = [];
  if (fromMonth) clauses.push(where("month", ">=", fromMonth));
  if (toMonth) clauses.push(where("month", "<=", toMonth));
  const snap = await getDocs(query(ref, ...clauses));
  return snap.docs.flatMap((d) => d.data()?.rows || []).sort((a, b) => (a.at || 0) - (b.at || 0));
}

export const loadIncidentRows = (departmentId, fromMonth, toMonth) => loadChunks(departmentId, COLLECTIONS.rows, fromMonth, toMonth);
export const loadEmsRows = (departmentId, fromMonth, toMonth) => loadChunks(departmentId, COLLECTIONS.emsRows, fromMonth, toMonth);

export const watchMeta = (departmentId, onData, onError) => watchTenantDoc(departmentId, COLLECTIONS.meta, "state", onData, onError);
export const watchEmsMeta = (departmentId, onData, onError) => watchTenantDoc(departmentId, COLLECTIONS.emsMeta, "state", onData, onError);
export const watchResponseSettings = (departmentId, onData, onError) => watchTenantDoc(departmentId, COLLECTIONS.settings, "main", onData, onError);
export const watchAccreditationSettings = (departmentId, onData, onError) => watchTenantDoc(departmentId, COLLECTIONS.accreditation, "main", onData, onError);

/** The newest flags (any status), newest first. */
export function watchAnomalies(departmentId, onData, onError) {
  return watchTenantCollection(departmentId, COLLECTIONS.anomalies, [orderBy("date", "desc"), limit(1000)], onData, onError);
}

export async function loadIsoYear(departmentId, year) {
  const db = getFirestoreDb();
  if (!db || !departmentId) return null;
  const snap = await getDoc(doc(db, "departments", departmentId, COLLECTIONS.isoYears, String(year)));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

// ---- callables (functions/lib/parity/performance.js)

export const refreshPerformance = (departmentId) => callParity("performanceRefresh", { departmentId, requestId: newRequestId() }, 300000);
export const savePerformanceSettings = (departmentId, section, settings) => callParity("performanceSaveSettings", { departmentId, section, settings });
export const reviewAnomaly = (departmentId, anomalyId, status, note = "") => callParity("performanceReviewAnomaly", { departmentId, anomalyId, status, note });
export const explainAnomaly = (departmentId, anomalyId) => callParity("performanceExplainAnomaly", { departmentId, anomalyId }, 120000);
export const loadMyResponses = (departmentId, year) => callParity("performanceMyResponses", { departmentId, year: String(year) });
export const loadMyTrainingHours = (departmentId) => callParity("performanceMyTrainingHours", { departmentId });

// ---- date helpers

/** "YYYY-MM-DD" for a Date in local time. */
export function dayId(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Preset date ranges for the filters. */
export function presetRange(preset, today = new Date()) {
  const to = dayId(today);
  const back = (days) => dayId(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days));
  switch (preset) {
    case "30": return { from: back(29), to };
    case "90": return { from: back(89), to };
    case "ytd": return { from: `${today.getFullYear()}-01-01`, to };
    case "lastYear": return { from: `${today.getFullYear() - 1}-01-01`, to: `${today.getFullYear() - 1}-12-31` };
    case "3y": return { from: `${today.getFullYear() - 2}-01-01`, to };
    case "365":
    default: return { from: back(364), to };
  }
}

export const RANGE_PRESETS = [
  { id: "30", label: "Last 30 days" },
  { id: "90", label: "Last 90 days" },
  { id: "365", label: "Last 12 months" },
  { id: "ytd", label: "This year" },
  { id: "lastYear", label: "Last year" },
  { id: "3y", label: "Last 3 years" },
  { id: "custom", label: "Custom dates" },
];
