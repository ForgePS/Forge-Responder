/**
 * Response time anomaly detection (pure).
 *
 * Four kinds of flag, each with a plain reason a captain can act on:
 *   - timestamp: a time that can't be right (out of order, a step over the limit, two
 *     steps with the same time to the second, times on another day than the incident);
 *   - missing:   a time the department normally records is blank on this incident
 *     (only when the department records it on most incidents, so a field nobody uses
 *     doesn't flood the list);
 *   - outlier:   a segment time far outside the department's own distribution, judged
 *     with a robust z-score on log seconds, per segment and station, seasonal by hour
 *     of day (falling back to the station, then the department, when a group is small);
 *   - drift:     a unit (or the dispatch center) whose 90th percentile over recent weeks
 *     is clearly worse than over the weeks before.
 *
 * Flags have stable ids, so the nightly job updates the same flag instead of adding a
 * new one, and a person's review (reviewed / dismissed) survives later runs.
 */
import { median, percentile, robustZ } from "./stats.mjs";
import { SEGMENTS, TIME_LABELS } from "./incidents.mjs";

const DAY = 86400000;
/** A time must also differ from the usual by at least this much (seconds) and this share to be flagged. */
const MIN_DIFF_SECONDS = 20;
const MIN_DIFF_SHARE = 0.25;
/** Smallest spread (MAD of log seconds) used, so a run of identical times doesn't make every other time "infinitely" unusual. */
const MIN_LOG_SCALE = 0.05;
const HOUR_BLOCKS = ["midnight to 6 am", "6 am to noon", "noon to 6 pm", "6 pm to midnight"];

/** Seconds as "4m 05s" / "45s" / "1h 02m". */
export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.round(Math.abs(seconds));
  const sign = seconds < 0 ? "-" : "";
  if (s < 60) return `${sign}${s}s`;
  if (s < 3600) return `${sign}${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${sign}${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

/** FNV-1a, for short stable ids. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** A Firestore-safe document id for a flag. */
export function flagId(...parts) {
  const raw = parts.map((p) => String(p ?? "")).join("_");
  const safe = raw.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 100);
  return `${safe}-${hash(raw)}`;
}

const blockOf = (hour) => (Number.isFinite(hour) ? Math.min(3, Math.max(0, Math.floor(hour / 6))) : -1);
const logOf = (seconds) => Math.log(Math.max(1, seconds));

function problemReason(problem) {
  const def = SEGMENTS[problem.segment];
  const who = problem.unit ? `${problem.unit}: ` : "";
  switch (problem.code) {
    case "order":
      return `${who}${def.toLabel} is before ${def.fromLabel.toLowerCase()}. One of the two times is wrong.`;
    case "zero":
      return `${who}${def.fromLabel} and ${def.toLabel.toLowerCase()} are the same time to the second, so one was probably copied from the other. ${def.label} can't be measured.`;
    case "too-long":
      return `${who}${def.label} is longer than the limit for a real response, so it isn't counted. Check the times.`;
    case "date":
      return `The times are on a different day from the incident date (${problem.detail}). Check the date.`;
    default:
      return `${who}Check the times.`;
  }
}

/** Fraction (0-100) of rows that record each time. Arrival leaves out cancelled calls. */
export function recordedShares(rows = []) {
  const out = {};
  for (const key of Object.keys(TIME_LABELS)) {
    const pool = key === "arr" ? rows.filter((r) => !r.cancelled) : rows;
    out[key] = pool.length ? Math.round((pool.filter((r) => r.t?.[key] !== null && r.t?.[key] !== undefined).length / pool.length) * 100) : 0;
  }
  return out;
}

/** Samples for outlier detection: alarm per incident; turnout and travel per unit (grouped by the unit's station). */
function outlierSamples(rows) {
  const out = [];
  for (const row of rows) {
    if (row.seg?.alarm !== null && row.seg?.alarm !== undefined) {
      out.push({ segment: "alarm", group: "Dispatch center", unit: "", station: "", value: row.seg.alarm, row });
    }
    for (const unit of row.units || []) {
      for (const segment of ["turnout", "travel"]) {
        const value = unit.seg?.[segment];
        if (value === null || value === undefined) continue;
        out.push({ segment, group: unit.st || row.station || "No station", unit: unit.u, station: unit.st || row.station || "", value, row });
      }
    }
  }
  return out;
}

/**
 * @param {object[]} rows response-performance rows
 * @param {object} settings normalizeResponseSettings()
 * @param {{ now?: number }} options
 * @returns {object[]} flags, most serious and most recent first
 */
export function detectAnomalies(rows = [], settings, { now = Date.now() } = {}) {
  const a = settings.anomalies;
  const baseline = rows.filter((r) => r.at >= now - a.baselineDays * DAY && r.at <= now + DAY);
  const recent = (r) => r.at >= now - a.flagDays * DAY && r.at <= now + DAY;
  const flags = [];
  const base = (row) => ({ incidentId: row.id, reportNumber: row.no || "", date: row.date, hour: row.hour, station: row.station || "", category: row.cat || "" });

  // 1. Timestamps that can't be right.
  for (const row of baseline.filter(recent)) {
    for (const problem of row.problems || []) {
      flags.push({
        id: flagId("ts", row.id, problem.code, problem.segment, problem.unit),
        kind: "timestamp",
        severity: problem.code === "zero" ? "medium" : "high",
        ...base(row),
        segment: problem.segment || "",
        unit: problem.unit || "",
        problem: problem.code,
        reason: problemReason(problem),
      });
    }
  }

  // 2. Times the department usually records but this incident is missing.
  const shares = recordedShares(baseline);
  for (const row of baseline.filter(recent)) {
    const missing = (row.missing || []).filter((key) => shares[key] >= a.missingFlagShare);
    if (!missing.length) continue;
    flags.push({
      id: flagId("missing", row.id),
      kind: "missing",
      severity: missing.includes("dsp") || missing.includes("arr") ? "medium" : "low",
      ...base(row),
      segment: "",
      unit: "",
      missing,
      reason: `Missing ${missing.map((k) => TIME_LABELS[k].toLowerCase()).join(", ")}. Your department records ${missing.length === 1 ? "this time" : "these times"} on ${missing.map((k) => `${shares[k]}%`).join(" / ")} of incidents.`,
    });
  }

  // 3. Segment times far outside the department's own distribution.
  const samples = outlierSamples(baseline);
  const pools = new Map();
  const add = (key, value) => {
    if (!pools.has(key)) pools.set(key, []);
    pools.get(key).push(value);
  };
  for (const s of samples) {
    const block = blockOf(s.row.hour);
    const lv = logOf(s.value);
    add(`${s.segment}|${s.group}|${block}`, lv);
    add(`${s.segment}|${s.group}`, lv);
    add(`${s.segment}|*|${block}`, lv);
    add(`${s.segment}|*`, lv);
  }
  for (const s of samples) {
    if (!recent(s.row)) continue;
    const block = blockOf(s.row.hour);
    const candidates = [
      [`${s.segment}|${s.group}|${block}`, `${s.group}, ${HOUR_BLOCKS[block] || "any time"}`],
      [`${s.segment}|${s.group}`, s.group],
      [`${s.segment}|*|${block}`, `the department, ${HOUR_BLOCKS[block] || "any time"}`],
      [`${s.segment}|*`, "the department"],
    ];
    const pick = candidates.find(([key]) => (pools.get(key) || []).length >= a.minSamples);
    if (!pick) continue;
    const pool = pools.get(pick[0]);
    const z = robustZ(logOf(s.value), pool, { minScale: MIN_LOG_SCALE });
    if (z === null || Math.abs(z) < a.zThreshold) continue;
    const usual = Math.round(Math.exp(median(pool)));
    const diff = s.value - usual;
    if (Math.abs(diff) < Math.max(MIN_DIFF_SECONDS, MIN_DIFF_SHARE * usual)) continue;
    const slower = diff > 0;
    const label = SEGMENTS[s.segment].label;
    const who = s.unit ? `${s.unit}${s.station ? ` (${s.station})` : ""}` : "Dispatch";
    flags.push({
      id: flagId("out", s.row.id, s.segment, s.unit),
      kind: "outlier",
      severity: Math.abs(z) >= 2 * a.zThreshold ? "high" : "medium",
      ...base(s.row),
      station: s.station || s.row.station || "",
      segment: s.segment,
      unit: s.unit,
      value: s.value,
      usual,
      z: Math.round(z * 10) / 10,
      direction: slower ? "slower" : "faster",
      comparedWith: pick[1],
      sampleSize: pool.length,
      reason: `${label} for ${who} was ${formatDuration(s.value)}. The usual ${label.toLowerCase()} for ${pick[1]} is about ${formatDuration(usual)} (${pool.length} times compared). ${slower ? "Much slower than usual." : "Much faster than usual; check the times were entered right."}`,
    });
  }

  // 4. Units (and the dispatch center) drifting worse over recent weeks.
  flags.push(...detectDrift(baseline, settings, { now }));

  const rank = { high: 0, medium: 1, low: 2 };
  return flags.sort((x, y) => rank[x.severity] - rank[y.severity] || String(y.date).localeCompare(String(x.date)));
}

function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Monday on or before the given epoch day (UTC). */
function mondayOf(ms) {
  const d = new Date(isoDay(ms) + "T00:00:00Z");
  return d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY;
}

/**
 * Drift: recent `driftWeeks` weeks against the `driftWeeks` before them, per unit for
 * turnout and travel, and department-wide for alarm processing.
 */
export function detectDrift(rows = [], settings, { now = Date.now() } = {}) {
  const a = settings.anomalies;
  const thisWeek = mondayOf(now);
  const recentStart = isoDay(thisWeek - (a.driftWeeks - 1) * 7 * DAY);
  const priorStart = isoDay(thisWeek - (2 * a.driftWeeks - 1) * 7 * DAY);
  const series = new Map();
  const push = (key, meta, week, value) => {
    if (!series.has(key)) series.set(key, { ...meta, weeks: new Map() });
    const s = series.get(key);
    if (!s.weeks.has(week)) s.weeks.set(week, []);
    s.weeks.get(week).push(value);
  };
  for (const row of rows) {
    if (!row.week || row.week < priorStart) continue;
    if (row.seg?.alarm !== null && row.seg?.alarm !== undefined) push("alarm|Dispatch center", { segment: "alarm", unit: "", station: "" }, row.week, row.seg.alarm);
    for (const unit of row.units || []) {
      for (const segment of ["turnout", "travel"]) {
        const v = unit.seg?.[segment];
        if (v === null || v === undefined) continue;
        push(`${segment}|${unit.u}`, { segment, unit: unit.u, station: unit.st || "" }, row.week, v);
      }
    }
  }
  const flags = [];
  const weekKeys = Array.from({ length: 2 * a.driftWeeks }, (_, i) => isoDay(thisWeek - (2 * a.driftWeeks - 1 - i) * 7 * DAY));
  for (const s of series.values()) {
    const recentValues = [];
    const priorValues = [];
    for (const [week, values] of s.weeks) (week >= recentStart ? recentValues : priorValues).push(...values);
    if (recentValues.length < a.driftMinSamples || priorValues.length < a.driftMinSamples) continue;
    const before = percentile(priorValues, 90);
    const after = percentile(recentValues, 90);
    const increase = after - before;
    if (increase < a.driftMinSeconds || (before > 0 && (increase / before) * 100 < a.driftMinPercent)) continue;
    // Rolling 90th percentile over the four weeks ending each week, for the chart.
    const points = weekKeys.map((week, i) => {
      const window = weekKeys.slice(Math.max(0, i - 3), i + 1).flatMap((w) => s.weeks.get(w) || []);
      return { week, count: (s.weeks.get(week) || []).length, p90: window.length ? percentile(window, 90) : null };
    });
    const label = SEGMENTS[s.segment].label;
    const who = s.unit ? `${s.unit}${s.station ? ` (${s.station})` : ""}` : "Dispatch";
    flags.push({
      id: flagId("drift", s.segment, s.unit || "dispatch"),
      kind: "drift",
      severity: increase >= 2 * Math.max(a.driftMinSeconds, (a.driftMinPercent / 100) * before) ? "high" : "medium",
      incidentId: "",
      reportNumber: "",
      date: isoDay(now),
      station: s.station,
      category: "",
      segment: s.segment,
      unit: s.unit,
      before,
      after,
      change: increase,
      recentCount: recentValues.length,
      priorCount: priorValues.length,
      series: points,
      reason: `${label} for ${who} has slipped: the 90th percentile over the last ${a.driftWeeks} weeks is ${formatDuration(after)}, up from ${formatDuration(before)} in the ${a.driftWeeks} weeks before (${recentValues.length} and ${priorValues.length} responses).`,
    });
  }
  return flags;
}
