/**
 * Monthly board report figures (pure; unit tested in tests/unit/aiStudioBoardMetrics.test.mjs).
 *
 * Everything here works on records already read from Firestore (boardData.js does the
 * reading) and never invents a figure: a metric with no source records is 0 or null, and
 * the report says which sources had no data. Months are "YYYY-MM" in the department's
 * time zone.
 */
const { addDays, localDayStartMs, localParts, parseToUtcMs, safeTimeZone } = require("../../heatZone/time");

const DAY_MS = 86_400_000;
const text = (v) => (v === null || v === undefined ? "" : String(v).trim());
const round = (n, places = 1) => {
  const f = 10 ** places;
  return Math.round(Number(n) * f) / f;
};

function isMonth(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(text(value));
}

/** "2026-11" shifted by `delta` months ("2026-11", -1 -> "2026-10"; -12 -> "2025-11"). */
function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  const year = Math.floor(index / 12);
  return `${year}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function monthLabel(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** The month itself, the month before, and the same month a year earlier. */
function comparisonMonths(month) {
  return { current: month, previous: shiftMonth(month, -1), lastYear: shiftMonth(month, -12) };
}

/**
 * Local month boundaries: { month, from: "YYYY-MM-01", toExclusive: next month's first day,
 * startMs, endMs (exclusive), startIso, endIso, days }.
 */
function monthBounds(month, timeZone) {
  const zone = safeTimeZone(timeZone);
  const from = `${month}-01`;
  const toExclusive = `${shiftMonth(month, 1)}-01`;
  const startMs = localDayStartMs(from, zone);
  const endMs = localDayStartMs(toExclusive, zone);
  return {
    month,
    from,
    toExclusive,
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    days: Math.round((Date.parse(`${toExclusive}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS),
  };
}

/** Nearest-rank percentile of numbers (p in 0..100); null for an empty list. */
function percentile(values, p) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
}

function median(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function tally(values) {
  const map = new Map();
  for (const v of values) if (v) map.set(v, (map.get(v) || 0) + 1);
  return [...map.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function inMonth(ms, bounds) {
  return Number.isFinite(ms) && ms >= bounds.startMs && ms < bounds.endMs;
}

// ---------------------------------------------------------------- incidents (NERIS projections)

/**
 * Incident counts and response times from NERIS report projections (heatZone/projection.js
 * projectReport output: { occurredAt, localMonth, classification, responseSeconds, voided }).
 */
function summarizeIncidents(projections, month) {
  const rows = projections.filter((p) => p && !p.voided && p.localMonth === month);
  const response = rows.map((p) => p.responseSeconds).filter((s) => Number.isFinite(s) && s > 0);
  const byHourBlock = [0, 0, 0, 0, 0, 0];
  for (const p of rows) if (Number.isFinite(p.localHour)) byHourBlock[Math.floor(p.localHour / 4)] += 1;
  return {
    total: rows.length,
    byType: tally(rows.map((p) => p.classification || "Unclassified")),
    medicalIncidents: rows.filter((p) => p.classification === "Medical").length,
    fireIncidents: rows.filter((p) => p.classification === "Fire").length,
    responseSamples: response.length,
    medianResponseSeconds: median(response),
    p90ResponseSeconds: percentile(response, 90),
    byHourBlock: byHourBlock.map((count, i) => ({ label: `${String(i * 4).padStart(2, "0")}:00–${String(i * 4 + 3).padStart(2, "0")}:59`, count })),
  };
}

/** Incident totals for the `count` months ending with `month` (oldest first). */
function incidentTrend(projections, month, count = 13) {
  const months = Array.from({ length: count }, (_, i) => shiftMonth(month, i - count + 1));
  const totals = new Map(months.map((m) => [m, 0]));
  for (const p of projections) {
    if (!p || p.voided || !totals.has(p.localMonth)) continue;
    totals.set(p.localMonth, totals.get(p.localMonth) + 1);
  }
  return months.map((m) => ({ month: m, count: totals.get(m) }));
}

// ---------------------------------------------------------------- EMS

/** PCR documents: counted by the time they were opened, posted ones separately. Totals only. */
function summarizeEms(pcrs, bounds, incidents) {
  const rows = pcrs.filter((r) => r && !r.deletedAt && !["void", "voided", "deleted"].includes(text(r.status).toLowerCase())
    && inMonth(Date.parse(r.createdAt || ""), bounds));
  return {
    patientCareReports: rows.length,
    postedReports: rows.filter((r) => text(r.status).toLowerCase() === "posted").length,
    medicalIncidents: incidents.medicalIncidents,
  };
}

// ---------------------------------------------------------------- training

const VERIFIED_TRAINING = new Set(["approved", "locked"]);

/** Training records dated in the month. Hours count verified (approved/locked) records only. */
function summarizeTraining(records, bounds) {
  const rows = records.filter((r) => {
    const d = text(r.date).slice(0, 10);
    return d >= bounds.from && d < bounds.toExclusive && !r.deletedAt;
  });
  const verified = rows.filter((r) => VERIFIED_TRAINING.has(r.status));
  const attendees = new Set();
  for (const r of verified) for (const id of Array.isArray(r.participantIds) ? r.participantIds : []) attendees.add(String(id));
  const byDiscipline = new Map();
  for (const r of verified) {
    const key = text(r.discipline) || "Other";
    byDiscipline.set(key, round((byDiscipline.get(key) || 0) + (Number(r.personHours) || 0), 2));
  }
  return {
    sessions: verified.length,
    pendingSessions: rows.length - verified.length,
    personHours: round(verified.reduce((s, r) => s + (Number(r.personHours) || 0), 0), 2),
    instructionalHours: round(verified.reduce((s, r) => s + (Number(r.instructionalHours) || 0), 0), 2),
    uniqueAttendees: attendees.size,
    byDiscipline: [...byDiscipline.entries()].map(([label, hours]) => ({ label, hours })).sort((a, b) => b.hours - a.hours),
  };
}

// ---------------------------------------------------------------- inspections

/** Inspections completed in the month, and violations found and corrected in it. */
function summarizeInspections({ inspections = [], violationsFound = [], violationsClosed = [] }, bounds) {
  const done = inspections.filter((i) => text(i.status).toLowerCase() === "completed" || text(i.completedAt))
    .filter((i) => inMonth(Date.parse(i.completedAt || ""), bounds) && !i.deletedAt);
  const result = (i) => text(i.result).toLowerCase();
  return {
    completed: done.length,
    passed: done.filter((i) => /pass|compliant|approved/.test(result(i)) && !/fail|non/.test(result(i))).length,
    failed: done.filter((i) => /fail|non.?compliant|violation/.test(result(i))).length,
    reinspectionsRequired: done.filter((i) => i.reinspectionRequired === true).length,
    violationsFound: violationsFound.filter((v) => inMonth(Date.parse(v.createdAt || ""), bounds) && !v.deletedAt).length,
    violationsCorrected: violationsClosed.filter((v) => inMonth(Date.parse(v.closedAt || ""), bounds) && !v.deletedAt).length,
  };
}

// ---------------------------------------------------------------- fleet

/**
 * Out-of-service time from fleet downtime events, clipped to the month (an event still
 * open counts up to `nowMs` or the month's end). Days = hours / 24, per unit and in total.
 */
function summarizeFleet(events, bounds, nowMs = Date.now()) {
  const byUnit = new Map();
  let hours = 0;
  let count = 0;
  for (const e of events) {
    if (!e || e.deletedAt) continue;
    const start = Date.parse(e.startedAt || "");
    if (!Number.isFinite(start)) continue;
    const endRaw = Date.parse(e.endedAt || "");
    const end = Number.isFinite(endRaw) ? endRaw : Math.min(nowMs, bounds.endMs);
    const from = Math.max(start, bounds.startMs);
    const to = Math.min(end, bounds.endMs);
    if (to <= from) continue;
    const h = (to - from) / 3_600_000;
    hours += h;
    count += 1;
    const unit = text(e.fleetNumber) || text(e.fleetAssetId) || "Unknown unit";
    byUnit.set(unit, (byUnit.get(unit) || 0) + h);
  }
  return {
    outOfServiceDays: round(hours / 24, 1),
    downtimeEvents: count,
    unitsAffected: byUnit.size,
    byUnit: [...byUnit.entries()].map(([label, h]) => ({ label, days: round(h / 24, 1) })).sort((a, b) => b.days - a.days).slice(0, 10),
  };
}

// ---------------------------------------------------------------- hydrants

function hydrantRepairNeeded(record) {
  if (/^yes$/i.test(text(record.repair_needed))) return true;
  return (Array.isArray(record.checklist) ? record.checklist : []).some((c) => /^yes$/i.test(text(c?.repair_needed)));
}

/** Hydrant inspections (inspected_at) and flow tests (tested_at) in the month. */
function summarizeHydrants({ inspections = [], flowTests = [] }, bounds) {
  const insp = inspections.filter((r) => inMonth(Date.parse(r.inspected_at || r.tested_at || ""), bounds));
  const flow = flowTests.filter((r) => inMonth(Date.parse(r.tested_at || ""), bounds));
  const hydrants = new Set([...insp, ...flow].map((r) => text(r.location_id) || text(r.hydrant_id)).filter(Boolean));
  return {
    inspections: insp.length,
    flowTests: flow.length,
    hydrantsServiced: hydrants.size,
    repairsNeeded: insp.filter(hydrantRepairNeeded).length,
  };
}

// ---------------------------------------------------------------- comparisons

/** Change from `before` to `now`: { delta, percent } (percent null when before is 0 or missing). */
function change(now, before) {
  if (!Number.isFinite(now) || !Number.isFinite(before)) return { delta: null, percent: null };
  return { delta: round(now - before, 2), percent: before === 0 ? null : round(((now - before) / before) * 100, 1) };
}

/** The figures compared month over month and year over year, in report order. */
const COMPARED = [
  { key: "incidents", label: "Incidents", section: "incidents", get: (p) => p.incidents.total },
  { key: "fireIncidents", label: "Fire incidents", section: "incidents", get: (p) => p.incidents.fireIncidents },
  { key: "medianResponse", label: "Median response (dispatch to arrival, min)", section: "response", get: (p) => (p.incidents.medianResponseSeconds === null ? null : round(p.incidents.medianResponseSeconds / 60, 1)), lowerIsBetter: true },
  { key: "p90Response", label: "90th percentile response (min)", section: "response", get: (p) => (p.incidents.p90ResponseSeconds === null ? null : round(p.incidents.p90ResponseSeconds / 60, 1)), lowerIsBetter: true },
  { key: "pcrs", label: "Patient care reports", section: "ems", get: (p) => p.ems.patientCareReports },
  { key: "medical", label: "Medical incidents", section: "ems", get: (p) => p.ems.medicalIncidents },
  { key: "trainingSessions", label: "Training sessions (approved)", section: "training", get: (p) => p.training.sessions },
  { key: "personHours", label: "Training person-hours", section: "training", get: (p) => p.training.personHours },
  { key: "inspections", label: "Inspections completed", section: "inspections", get: (p) => p.inspections.completed },
  { key: "violationsFound", label: "Violations found", section: "inspections", get: (p) => p.inspections.violationsFound },
  { key: "violationsCorrected", label: "Violations corrected", section: "inspections", get: (p) => p.inspections.violationsCorrected },
  { key: "oosDays", label: "Apparatus out-of-service days", section: "fleet", get: (p) => p.fleet.outOfServiceDays, lowerIsBetter: true },
  { key: "hydrantInspections", label: "Hydrant inspections", section: "hydrants", get: (p) => p.hydrants.inspections },
  { key: "flowTests", label: "Hydrant flow tests", section: "hydrants", get: (p) => p.hydrants.flowTests },
];

/** Rows: { key, label, section, current, previous, lastYear, monthOverMonth, yearOverYear, lowerIsBetter } */
function buildComparisons(periods) {
  return COMPARED.map((c) => {
    const current = c.get(periods.current);
    const previous = c.get(periods.previous);
    const lastYear = c.get(periods.lastYear);
    return {
      key: c.key,
      label: c.label,
      section: c.section,
      current,
      previous,
      lastYear,
      monthOverMonth: change(current, previous),
      yearOverYear: change(current, lastYear),
      lowerIsBetter: Boolean(c.lowerIsBetter),
    };
  });
}

/** One period's figures from its source records. */
function summarizePeriod(sources, bounds, nowMs) {
  const incidents = summarizeIncidents(sources.projections || [], bounds.month);
  return {
    month: bounds.month,
    label: monthLabel(bounds.month),
    incidents,
    ems: summarizeEms(sources.pcrs || [], bounds, incidents),
    training: summarizeTraining(sources.training || [], bounds),
    inspections: summarizeInspections(sources.inspections || {}, bounds),
    fleet: summarizeFleet(sources.downtime || [], bounds, nowMs),
    hydrants: summarizeHydrants(sources.hydrants || {}, bounds),
  };
}

// ---------------------------------------------------------------- notable incidents

/** Street name without the house number, e.g. "1234 Main St" -> "1200 block of Main St". */
function blockAddress(address) {
  const a = text(address).split(",")[0].trim();
  const m = /^(\d+)\s+(.+)$/.exec(a);
  if (!m) return a.slice(0, 120);
  const n = Number(m[1]);
  return `${Math.floor(n / 100) * 100} block of ${m[2]}`.slice(0, 120);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Up to `limit` incidents worth a line in the chief's report: fires first, then incidents
 * with casualties, loss or the most units. Only general facts: no names, no exact address.
 * `pairs`: [{ projection, report }].
 */
function notableIncidents(pairs, month, limit = 6) {
  const rows = pairs.filter(({ projection: p }) => p && !p.voided && p.localMonth === month).map(({ projection: p, report: r }) => {
    const ws = r?.workspace || {};
    const cas = ws.casualties || {};
    const civilianInjuries = num(cas.injuries);
    const civilianFatalities = num(cas.fatalities);
    const firefighterInjuries = num(cas.ffInjuries);
    const loss = num(ws.propertyLoss?.property) + num(ws.propertyLoss?.contents);
    const units = Array.isArray(p.units) ? p.units.length : 0;
    const score = (p.classification === "Fire" ? 50 : 0) + (civilianFatalities * 100) + ((civilianInjuries + firefighterInjuries) * 30)
      + Math.min(loss / 10000, 40) + units * 2;
    return {
      reportNumber: text(p.reportNumber),
      date: p.localDate,
      type: [p.classification, p.classificationDetail].filter(Boolean).join(": "),
      location: blockAddress(p.address),
      units,
      responseMinutes: Number.isFinite(p.responseSeconds) ? round(p.responseSeconds / 60, 1) : null,
      civilianInjuries,
      civilianFatalities,
      firefighterInjuries,
      estimatedLoss: loss || null,
      score,
    };
  });
  return rows.filter((r) => r.score >= 50 || r.civilianInjuries || r.firefighterInjuries || r.estimatedLoss)
    .sort((a, b) => b.score - a.score || a.date.localeCompare(b.date))
    .slice(0, limit)
    .map(({ score, ...rest }) => rest); // eslint-disable-line no-unused-vars
}

/** Which sources had no records at all in any of the three periods (so the report can say so). */
function emptySources(periods) {
  const list = [periods.current, periods.previous, periods.lastYear];
  const empty = [];
  if (list.every((p) => p.incidents.total === 0)) empty.push("NERIS incident reports");
  if (list.every((p) => p.ems.patientCareReports === 0)) empty.push("patient care reports");
  if (list.every((p) => p.training.sessions === 0 && p.training.pendingSessions === 0)) empty.push("training records");
  if (list.every((p) => p.inspections.completed === 0 && p.inspections.violationsFound === 0)) empty.push("inspections");
  if (list.every((p) => p.fleet.downtimeEvents === 0)) empty.push("fleet downtime");
  if (list.every((p) => p.hydrants.inspections === 0 && p.hydrants.flowTests === 0)) empty.push("hydrant inspections and flow tests");
  return empty;
}

/** Local "YYYY-MM" for a UTC ISO/ms value (used by boardData for PCRs). */
function localMonthOf(value, timeZone) {
  const ms = parseToUtcMs(value, timeZone);
  return ms === null ? "" : localParts(ms, timeZone).month;
}

module.exports = {
  COMPARED,
  addDays,
  blockAddress,
  buildComparisons,
  change,
  comparisonMonths,
  emptySources,
  incidentTrend,
  isMonth,
  localMonthOf,
  median,
  monthBounds,
  monthLabel,
  notableIncidents,
  percentile,
  shiftMonth,
  summarizeEms,
  summarizeFleet,
  summarizeHydrants,
  summarizeIncidents,
  summarizeInspections,
  summarizePeriod,
  summarizeTraining,
};
