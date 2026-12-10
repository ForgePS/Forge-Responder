/**
 * NFPA 1710 / 1720 compliance and 90th-percentile breakdowns from response-performance
 * rows (pure). Rows come from incidents.mjs (stored by the nightly job in
 * responsePerfRows); settings from settings.mjs.
 *
 * Every figure carries the number of incidents it was measured on. Nothing measured
 * means null, never 0% or 100%.
 */
import { groupBy, median, percentile, percentWithin } from "./stats.mjs";
import { SEGMENTS, secondsToStaff } from "./incidents.mjs";

export const DIMENSIONS = Object.freeze({
  station: "Station",
  unit: "Unit",
  shift: "Shift",
  hour: "Hour of day",
  dow: "Day of week",
  cat: "Call type",
  district: "District",
  zone: "Demand zone",
  priority: "Priority",
  month: "Month",
  week: "Week",
});
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const UNIT_SEGMENTS = new Set(["turnout", "travel", "response"]);

/** Keep rows matching the filters ({ from, to, station, unit, shift, hour, cat, district, priority, zone }). */
export function filterRows(rows = [], f = {}) {
  return rows.filter((r) => {
    if (f.from && r.date < f.from) return false;
    if (f.to && r.date > f.to) return false;
    if (f.station && r.station !== f.station && !(r.stations || []).includes(f.station)) return false;
    if (f.unit && !(r.units || []).some((u) => u.u === f.unit)) return false;
    if (f.shift && r.shift !== f.shift) return false;
    if (f.hour !== undefined && f.hour !== "" && f.hour !== null && Number(r.hour) !== Number(f.hour)) return false;
    if (f.cat && r.cat !== f.cat) return false;
    if (f.district && (r.district || "") !== f.district) return false;
    if (f.zone && r.zone !== f.zone) return false;
    if (f.priority && r.priority !== f.priority) return false;
    return true;
  });
}

/** The NFPA 1710 benchmark a segment is judged against for one row (turnout depends on EMS vs fire). */
export function limitFor(segment, row, settings) {
  const b = settings.nfpa1710;
  if (segment === "alarm") return b.alarmHandling.seconds;
  if (segment === "turnout") return row?.ems ? b.turnoutEms.seconds : b.turnoutFire.seconds;
  if (segment === "travel") return b.firstEngineTravel.seconds;
  return null;
}

/**
 * One value per incident (or per unit, for unit-level views) for a segment, with the
 * grouping key and the limit it's judged against. dimension "unit" uses each unit's own times.
 */
export function segmentSamples(rows = [], segment, dimension = "", settings = null) {
  const out = [];
  const perUnit = dimension === "unit" && UNIT_SEGMENTS.has(segment);
  for (const row of rows) {
    if (perUnit) {
      for (const unit of row.units || []) {
        const value = unit.seg?.[segment];
        if (value === null || value === undefined) continue;
        out.push({ key: unit.u, value, limit: settings ? limitFor(segment, row, settings) : null, row, unit: unit.u });
      }
      continue;
    }
    const value = row.seg?.[segment];
    if (value === null || value === undefined) continue;
    out.push({ key: dimension ? keyOf(row, dimension) : "", value, limit: settings ? limitFor(segment, row, settings) : null, row });
  }
  return out;
}

function keyOf(row, dimension) {
  if (dimension === "district") return row.district || "";
  if (dimension === "hour") return Number.isFinite(row.hour) ? row.hour : "";
  if (dimension === "dow") return Number.isFinite(row.dow) ? row.dow : "";
  return row[dimension] ?? "";
}

export function dimensionLabel(dimension, key, rows = []) {
  if (key === "" || key === null || key === undefined || key === "Not recorded") return "Not recorded";
  if (dimension === "hour") return `${String(key).padStart(2, "0")}:00`;
  if (dimension === "dow") return DOW[key] || String(key);
  if (dimension === "district") return rows.find((r) => r.district === key)?.districtName || String(key);
  if (dimension === "priority") return { high: "High priority", normal: "Normal", low: "Low priority" }[key] || String(key);
  return String(key);
}

/** Summary of a list of samples: count, 90th percentile (or p), median, share within each sample's limit. */
export function summarizeSamples(samples = [], p = 90) {
  const values = samples.map((s) => s.value);
  const judged = samples.filter((s) => Number.isFinite(s.limit));
  return {
    count: values.length,
    p90: percentile(values, p),
    median: median(values),
    within: judged.length ? Math.round((judged.filter((s) => s.value <= s.limit).length / judged.length) * 1000) / 10 : null,
  };
}

/** 90th percentile of a segment grouped by a dimension, largest first (hour, dow, month and week in order). */
export function breakdown(rows = [], segment, dimension, settings, { p = 90 } = {}) {
  const samples = segmentSamples(rows, segment, dimension, settings);
  const groups = groupBy(samples, (s) => s.key, "Not recorded");
  const out = [...groups.entries()].map(([key, list]) => ({ key, label: dimensionLabel(dimension, key, rows), ...summarizeSamples(list, p) }));
  if (["hour", "dow", "month", "week"].includes(dimension)) {
    return out.sort((a, b) => (a.key === "Not recorded") - (b.key === "Not recorded") || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  return out.sort((a, b) => (b.p90 ?? -1) - (a.p90 ?? -1) || b.count - a.count);
}

/** Trend of a segment's percentile by month or week (in date order), for the line chart. */
export function trend(rows = [], segment, bucket = "month", settings = null, { p = 90 } = {}) {
  return breakdown(rows, segment, bucket, settings, { p }).filter((r) => r.key !== "Not recorded");
}

function benchmarkResult(key, bench, values, eligible) {
  const valueAt = percentile(values, bench.percentile);
  return {
    key,
    label: bench.label,
    detail: bench.detail,
    seconds: bench.seconds,
    percentile: bench.percentile,
    measured: values.length,
    eligible,
    valueAtPercentile: valueAt,
    within: percentWithin(values, bench.seconds),
    meets: valueAt === null ? null : valueAt <= bench.seconds,
  };
}

/**
 * NFPA 1710 measures for a set of rows. Alarm processing leaves out calls the department
 * marked low priority; full first alarm is measured on structure fires only.
 */
export function nfpa1710(rows = [], settings) {
  const b = settings.nfpa1710;
  const live = rows.filter((r) => !r.cancelled);
  const alarmRows = rows.filter((r) => r.priority !== "low");
  const alarm = alarmRows.map((r) => r.seg?.alarm).filter((v) => v !== null && v !== undefined);
  const ems = rows.filter((r) => r.ems);
  const fire = rows.filter((r) => !r.ems);
  const vals = (list, get) => list.map(get).filter((v) => v !== null && v !== undefined);
  const structures = live.filter((r) => r.structure);
  return [
    benchmarkResult("alarmHandling", b.alarmHandling, alarm, alarmRows.length),
    benchmarkResult("alarmHandlingExtended", b.alarmHandlingExtended, alarm, alarmRows.length),
    benchmarkResult("turnoutEms", b.turnoutEms, vals(ems, (r) => r.seg?.turnout), ems.length),
    benchmarkResult("turnoutFire", b.turnoutFire, vals(fire, (r) => r.seg?.turnout), fire.length),
    benchmarkResult("firstEngineTravel", b.firstEngineTravel, vals(live, (r) => r.engine?.travel), live.length),
    benchmarkResult("fullAlarmTravel", b.fullAlarmTravel, vals(structures, (r) => r.erfTravel), structures.length),
  ];
}

/**
 * NFPA 1720: for structure fires in each demand zone, the share where the zone's staff
 * were on scene within its time (remote: the staff were assembled at all).
 */
export function nfpa1720(rows = [], settings) {
  const zones = settings.nfpa1720.zones;
  const structures = rows.filter((r) => r.structure && !r.cancelled);
  return Object.entries(zones).map(([key, zone]) => {
    const list = structures.filter((r) => r.zone === key);
    const measurable = list.filter((r) => r.t?.dsp !== null && r.t?.dsp !== undefined && (r.arrivals || []).length);
    const reachedAt = measurable.map((r) => secondsToStaff(r, zone.staff));
    const met = reachedAt.filter((s) => s !== null && (zone.minutes === null || s <= zone.minutes * 60)).length;
    const percent = measurable.length ? Math.round((met / measurable.length) * 1000) / 10 : null;
    return {
      key,
      label: zone.label,
      staff: zone.staff,
      minutes: zone.minutes,
      percentile: zone.percentile,
      incidents: list.length,
      measured: measurable.length,
      met,
      neverAssembled: reachedAt.filter((s) => s === null).length,
      percent,
      medianSeconds: median(reachedAt.filter((s) => s !== null)),
      meets: percent === null ? null : percent >= zone.percentile,
    };
  });
}

/** Headline figures for the page and the stored summary. */
export function overview(rows = [], settings) {
  const seg = (key) => rows.map((r) => r.seg?.[key]).filter((v) => v !== null && v !== undefined);
  return {
    incidents: rows.length,
    withTimes: rows.filter((r) => Object.keys(SEGMENTS).some((k) => r.seg?.[k] !== null && r.seg?.[k] !== undefined)).length,
    withProblems: rows.filter((r) => (r.problems || []).length).length,
    p90: Object.fromEntries(Object.keys(SEGMENTS).map((k) => [k, percentile(seg(k), 90)])),
    measured: Object.fromEntries(Object.keys(SEGMENTS).map((k) => [k, seg(k).length])),
    nfpa1710: nfpa1710(rows, settings),
    nfpa1720: nfpa1720(rows, settings),
  };
}
