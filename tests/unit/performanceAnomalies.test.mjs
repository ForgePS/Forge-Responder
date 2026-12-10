import { test } from "node:test";
import assert from "node:assert/strict";
import { detectAnomalies, detectDrift, flagId, normalizeResponseSettings, recordedShares } from "../../functions/lib/parity/performance/index.mjs";
import { at, department, report, rowsOf, settings } from "./performanceFixtures.mjs";

const END = "2026-12-01T00:00:00";
const NOW = Date.parse(`${END}Z`);
const recentStart = (daysAgo, hour = 14) => at(`${new Date(NOW - daysAgo * 86400000).toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00`);

test("a normal department raises few or no outlier flags", () => {
  const rows = rowsOf(department({ end: END }));
  const flags = detectAnomalies(rows, settings, { now: NOW });
  const outliers = flags.filter((f) => f.kind === "outlier");
  // Uniform spreads with no injected problems: nothing should look far out.
  assert.ok(outliers.length <= 2, `unexpected outliers: ${outliers.map((f) => f.reason).join(" | ")}`);
  assert.equal(flags.filter((f) => f.kind === "timestamp").length, 0);
});

test("a very slow turnout is flagged against the unit's station and time of day", () => {
  const reports = department({ end: END });
  reports.push(report({
    id: "SLOW", start: recentStart(5),
    times: { dsp: 45, enr: 45 + 420, arr: 45 + 420 + 200 },
    units: [{ id: "E1", station: "Station 1", dsp: 45, enr: 465, arr: 665 }],
  }));
  const flags = detectAnomalies(rowsOf(reports), settings, { now: NOW });
  const flag = flags.find((f) => f.kind === "outlier" && f.incidentId === "SLOW" && f.segment === "turnout");
  assert.ok(flag, "slow turnout flagged");
  assert.equal(flag.unit, "E1");
  assert.equal(flag.direction, "slower");
  assert.ok(flag.z >= 3.5);
  assert.ok(flag.usual >= 40 && flag.usual <= 80);
  assert.match(flag.reason, /Turnout for E1 \(Station 1\) was 7m 00s/);
  assert.equal(flag.id, flagId("out", "SLOW", "turnout", "E1"), "stable id");
});

test("old incidents are used as the baseline but not flagged", () => {
  const reports = department({ end: END });
  reports.push(report({ id: "OLD", start: recentStart(150), times: { dsp: 45, enr: 465, arr: 665 }, units: [{ id: "E1", dsp: 45, enr: 465, arr: 665 }] }));
  const flags = detectAnomalies(rowsOf(reports), settings, { now: NOW });
  assert.equal(flags.filter((f) => f.incidentId === "OLD").length, 0);
});

test("too few comparable times: nothing is judged", () => {
  const reports = department({ end: END, days: 4 });
  reports.push(report({ id: "SLOW", start: recentStart(1), times: { dsp: 45, enr: 465, arr: 665 }, units: [{ id: "E1", dsp: 45, enr: 465, arr: 665 }] }));
  const flags = detectAnomalies(rowsOf(reports), settings, { now: NOW });
  assert.equal(flags.filter((f) => f.kind === "outlier").length, 0);
});

test("identical usual times (MAD of 0) don't make a slightly different time unusual", () => {
  const reports = [];
  for (let d = 1; d <= 60; d += 1) {
    reports.push(report({ id: `C${d}`, start: recentStart(d), times: { dsp: 45, enr: 105, arr: 345 } }));
  }
  reports.push(report({ id: "NEAR", start: recentStart(2, 15), times: { dsp: 52, enr: 112, arr: 352 } }));
  reports.push(report({ id: "FAR", start: recentStart(3, 15), times: { dsp: 200, enr: 260, arr: 500 } }));
  const flags = detectAnomalies(rowsOf(reports), settings, { now: NOW }).filter((f) => f.kind === "outlier");
  assert.equal(flags.some((f) => f.incidentId === "NEAR"), false, "7 s off a constant 45 s isn't worth a flag");
  assert.ok(flags.some((f) => f.incidentId === "FAR" && f.segment === "alarm"), "200 s against a constant 45 s is");
});

test("impossible timestamps are flagged with plain reasons", () => {
  const reports = department({ end: END, days: 30 });
  reports.push(report({ id: "COPY", start: recentStart(2), times: { dsp: 0, enr: 60, arr: 300 } }));
  reports.push(report({ id: "BACK", start: recentStart(3), times: { dsp: 60, enr: 30, arr: 300 } }));
  reports.push(report({ id: "LONG", start: recentStart(4), times: { dsp: 60, enr: 120, arr: 120 + 3 * 3600 } }));
  const flags = detectAnomalies(rowsOf(reports), settings, { now: NOW }).filter((f) => f.kind === "timestamp");
  const by = (id) => flags.find((f) => f.incidentId === id);
  assert.equal(by("COPY").problem, "zero");
  assert.equal(by("COPY").severity, "medium");
  assert.match(by("COPY").reason, /same time to the second/);
  assert.equal(by("BACK").problem, "order");
  assert.equal(by("BACK").severity, "high");
  assert.match(by("BACK").reason, /En route is before dispatched/);
  assert.equal(by("LONG").problem, "too-long");
});

test("a missing time is flagged only when the department usually records it", () => {
  const reports = department({ end: END, days: 30 });
  const gap = report({ id: "GAP", start: recentStart(2), times: { dsp: 50, enr: 110, arr: 350, clr: 2000 } });
  gap.workspace.cad.enrouteTime = "";
  reports.push(gap);
  const rows = rowsOf(reports);
  assert.equal(recordedShares(rows).enr, 99);
  const flags = detectAnomalies(rows, settings, { now: NOW }).filter((f) => f.kind === "missing");
  assert.deepEqual(flags.map((f) => [f.incidentId, f.missing]), [["GAP", ["enr"]]]);

  // When nobody records en route, leaving it blank is normal.
  const none = department({ end: END, days: 30 }).map((r) => {
    r.workspace.cad.enrouteTime = "";
    r.workspace.units.forEach((u) => { u.enrouteTime = ""; });
    return r;
  });
  assert.equal(detectAnomalies(rowsOf(none), settings, { now: NOW }).filter((f) => f.kind === "missing").length, 0);
});

test("a unit whose turnout slips over recent weeks is flagged as drift with a weekly series", () => {
  const reports = department({ end: END, days: 120, perDay: 3 });
  // Engine 2's turnout gets about 45 s slower in the last 8 weeks.
  for (const r of reports) {
    const unit = r.workspace.units[0];
    if (unit.unitId !== "E2" || Date.parse(`${r.workspace.cad.receivedTime}Z`) < NOW - 7 * 7 * 86400000 - 3 * 86400000) continue;
    const shift = (v) => at(v, 45);
    unit.enrouteTime = shift(unit.enrouteTime);
    unit.arrivalTime = shift(unit.arrivalTime);
    r.workspace.cad.enrouteTime = shift(r.workspace.cad.enrouteTime);
    r.workspace.cad.arrivalTime = shift(r.workspace.cad.arrivalTime);
  }
  const drift = detectDrift(rowsOf(reports), settings, { now: NOW });
  const e2 = drift.find((f) => f.unit === "E2" && f.segment === "turnout");
  assert.ok(e2, `drift flags: ${drift.map((f) => f.reason).join(" | ")}`);
  assert.ok(e2.after - e2.before >= 30);
  assert.equal(e2.series.length, 16);
  assert.match(e2.reason, /has slipped/);
  assert.equal(drift.some((f) => f.unit === "E1"), false, "steady units aren't flagged");
});

test("thresholds come from settings", () => {
  const reports = department({ end: END });
  reports.push(report({ id: "SLOW", start: recentStart(5), times: { dsp: 45, enr: 465, arr: 665 }, units: [{ id: "E1", station: "Station 1", dsp: 45, enr: 465, arr: 665 }] }));
  const lenient = normalizeResponseSettings({ anomalies: { zThreshold: 10 } });
  const flags = detectAnomalies(rowsOf(reports), lenient, { now: NOW });
  assert.equal(flags.some((f) => f.incidentId === "SLOW" && f.kind === "outlier"), false);
});
