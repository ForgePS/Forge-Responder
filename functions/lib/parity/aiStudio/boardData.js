/**
 * Reads the department records behind a monthly board report and turns them into
 * figures (boardMetrics.js). Read-only: nothing here writes.
 *
 * Sources, all under departments/<id>/:
 *  - lists/hlfd-rms-neris-fire-reports   NERIS reports (both list storage formats), projected
 *                                        with heatZone/projection.js like Heat Zone does
 *  - pcrs                                patient care reports (counted by createdAt; totals only)
 *  - trainingRecords                     training records (by date; hours from verified records)
 *  - inspections, violations             completed inspections, violations found/corrected
 *  - fleetDowntimeEvents                 apparatus out-of-service time
 *  - hydrantInspections, hydrantFlowTests hydrant work
 *
 * Every query is a single-field range (no composite index needed).
 */
const { readList } = require("../../listStore");
const { SOURCE_LIST_KEY, projectReport } = require("../../heatZone/projection");
const { safeTimeZone } = require("../../heatZone/time");
const M = require("./boardMetrics");

const text = (v) => (v === null || v === undefined ? "" : String(v).trim());

async function departmentContext(db, departmentId) {
  const profile = (await db.doc(`departments/${departmentId}/profile/main`).get()).data() || {};
  return {
    departmentId,
    departmentName: text(profile.name) || departmentId,
    timeZone: safeTimeZone(profile.timezone),
  };
}

async function rangeQuery(db, departmentId, collection, field, from, to) {
  try {
    const snap = await db.collection(`departments/${departmentId}/${collection}`)
      .where(field, ">=", from).where(field, "<", to).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (error) {
    console.warn(`board report: ${collection} read failed`, error.message);
    return [];
  }
}

/** NERIS reports projected once: [{ projection, report }]. */
async function nerisPairs(db, ctx) {
  const list = await readList(db, ctx.departmentId, SOURCE_LIST_KEY);
  const pairs = [];
  for (const report of list.items || []) {
    const projection = projectReport(report, { departmentId: ctx.departmentId, timeZone: ctx.timeZone, zones: [] });
    if (projection) pairs.push({ projection, report });
  }
  return pairs;
}

async function periodSources(db, ctx, bounds, projections) {
  const d = ctx.departmentId;
  const [pcrs, training, inspections, violationsFound, violationsClosed, downtime, hydrantInspections, flowTests] = await Promise.all([
    rangeQuery(db, d, "pcrs", "createdAt", bounds.startIso, bounds.endIso),
    rangeQuery(db, d, "trainingRecords", "date", bounds.from, bounds.toExclusive),
    rangeQuery(db, d, "inspections", "completedAt", bounds.startIso, bounds.endIso),
    rangeQuery(db, d, "violations", "createdAt", bounds.startIso, bounds.endIso),
    rangeQuery(db, d, "violations", "closedAt", bounds.startIso, bounds.endIso),
    // Events that started before the month ends; the ones that ended before it starts drop out in summarizeFleet.
    rangeQuery(db, d, "fleetDowntimeEvents", "startedAt", "0000", bounds.endIso),
    rangeQuery(db, d, "hydrantInspections", "inspected_at", bounds.startIso, bounds.endIso),
    rangeQuery(db, d, "hydrantFlowTests", "tested_at", bounds.startIso, bounds.endIso),
  ]);
  return {
    projections,
    pcrs,
    training,
    inspections: { inspections, violationsFound, violationsClosed },
    downtime,
    hydrants: { inspections: hydrantInspections, flowTests },
  };
}

/**
 * Everything the report needs for `month`:
 * { month, label, department, periods: {current, previous, lastYear}, comparisons, trend,
 *   notable, emptySources, gatheredAt }
 */
async function gatherBoardMetrics(db, departmentId, month, { nowMs = Date.now() } = {}) {
  const ctx = await departmentContext(db, departmentId);
  const months = M.comparisonMonths(month);
  const pairs = await nerisPairs(db, ctx);
  const projections = pairs.map((p) => p.projection);
  const periods = {};
  for (const [key, m] of Object.entries(months)) {
    const bounds = M.monthBounds(m, ctx.timeZone);
    const sources = await periodSources(db, ctx, bounds, projections);
    periods[key] = M.summarizePeriod(sources, bounds, nowMs);
  }
  return {
    month,
    label: M.monthLabel(month),
    department: { id: departmentId, name: ctx.departmentName, timeZone: ctx.timeZone },
    periods,
    comparisons: M.buildComparisons(periods),
    trend: M.incidentTrend(projections, month, 13),
    notable: M.notableIncidents(pairs, month),
    emptySources: M.emptySources(periods),
    gatheredAt: new Date(nowMs).toISOString(),
  };
}

module.exports = { departmentContext, gatherBoardMetrics, nerisPairs };
