import { test } from "node:test";
import assert from "node:assert/strict";
import {
  breakdown, filterRows, incidentRow, mad, measure, median, memberResponses, nfpa1710, nfpa1720, normalizeAccreditationSettings,
  normalizeResponseSettings, overview, percentile, percentWithin, robustZ, secondsToStaff, shiftFor, standardsOfCover, trend, weekStart,
  classifyRisk, formatDuration,
} from "../../functions/lib/parity/performance/index.mjs";
import * as browser from "../../src/lib/performance/index.js";
import { ctx, department, report, rowsOf, settings } from "./performanceFixtures.mjs";

// ---------- stats

test("percentile is nearest-rank and ignores blanks", () => {
  assert.equal(percentile([], 90), null);
  assert.equal(percentile([5], 90), 5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(percentile([10, null, 9, undefined, NaN, 1, 2, 3, 4, 5, 6, 7, 8], 90), 9);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(percentWithin([10, 20, 30, 40], 25), 50);
  assert.equal(percentWithin([], 25), null);
});

test("robust z uses the median and MAD, with a floor when every value is the same", () => {
  const sample = [10, 10, 10, 10, 10];
  assert.equal(mad(sample), 0);
  assert.equal(robustZ(12, sample), Infinity, "no floor: any other value is infinitely unusual");
  assert.equal(robustZ(10, sample), 0);
  assert.equal(robustZ(10, []), null);
  const z = robustZ(12, sample, { minScale: 1 });
  assert.ok(Number.isFinite(z) && z > 0);
});

test("browser entry re-exports the shared math", () => {
  assert.equal(browser.percentile, percentile);
  assert.equal(browser.incidentRow, incidentRow);
});

// ---------- incident rows

const base = "2026-11-03T14:00:00";

test("segments are measured from CAD times, per unit too", () => {
  const row = incidentRow(report({
    id: "A", start: base,
    times: { dsp: 50, enr: 110, arr: 350, clr: 2000 },
    units: [
      { id: "E1", station: "Station 1", dsp: 50, enr: 110, arr: 350, clr: 2000 },
      { id: "L1", type: "Ladder", station: "Station 1", dsp: 55, enr: 140, arr: 420, clr: 2000 },
    ],
    crew: [
      { personnelId: "p1", name: "A One", unitId: "E1", role: "Officer" },
      { personnelId: "p2", name: "B Two", unitId: "E1", role: "Driver" },
    ],
  }), ctx);
  assert.deepEqual(row.seg, { alarm: 50, turnout: 60, travel: 240, response: 300, total: 350, scene: 1650 });
  assert.equal(row.first.u, "E1");
  assert.equal(row.engine.travel, 240);
  assert.equal(row.units[1].seg.turnout, 85);
  assert.equal(row.units[0].staff, 2, "crew listed counts");
  assert.equal(row.units[1].staff, 3, "ladder with no crew uses the staffing rule");
  assert.equal(row.erfTravel, 420 - 110);
  assert.deepEqual(row.arrivals, [{ s: 300, n: 2 }, { s: 370, n: 5 }]);
  assert.equal(secondsToStaff(row, 4), 370);
  assert.equal(secondsToStaff(row, 6), null);
  assert.equal(row.cat, "Medical");
  assert.equal(row.ems, true);
  assert.equal(row.priority, "high");
  assert.deepEqual(row.problems, []);
});

test("identical times to the second are a copy, not a 0-second segment", () => {
  const row = incidentRow(report({ id: "Z", start: base, times: { dsp: 0, enr: 60, arr: 300 } }), ctx);
  assert.equal(row.seg.alarm, null);
  assert.deepEqual(row.problems.map((p) => [p.code, p.segment]), [["zero", "alarm"]]);
  // Minute-precision times can't be told apart from a real short interval.
  const minute = report({ id: "M", start: base, times: { dsp: 60, enr: 120, arr: 300 } });
  minute.workspace.cad.receivedTime = "2026-11-03T14:01";
  minute.workspace.cad.dispatchTime = "2026-11-03T14:01";
  assert.equal(incidentRow(minute, ctx).seg.alarm, 0);
});

test("out-of-order, too-long and wrong-date times are problems and left out", () => {
  const order = incidentRow(report({ id: "O", start: base, times: { dsp: 60, enr: 30, arr: 300 } }), ctx);
  assert.equal(order.seg.turnout, null);
  assert.ok(order.problems.some((p) => p.code === "order" && p.segment === "turnout"));
  // response (dispatch to arrival) is still fine.
  assert.equal(order.seg.response, 240);

  const long = incidentRow(report({ id: "L", start: base, times: { dsp: 60, enr: 120, arr: 120 + 3 * 3600 } }), ctx);
  assert.equal(long.seg.travel, null);
  assert.ok(long.problems.some((p) => p.code === "too-long" && p.segment === "travel"));
  // The composite segments repeat the part's problem, so they aren't listed twice.
  assert.equal(long.problems.filter((p) => !p.unit).length, 1);

  const wrongDate = report({ id: "W", start: base, times: { dsp: 60, enr: 120, arr: 300 } });
  wrongDate.incidentDate = "2026-10-03";
  assert.ok(incidentRow(wrongDate, ctx).problems.some((p) => p.code === "date"));
});

test("missing times are listed; voided reports and reports with no times are skipped", () => {
  const row = incidentRow(report({ id: "N", start: base, times: { rcv: null, dsp: 0, arr: 300 } }), ctx);
  assert.deepEqual(row.missing.sort(), ["clr", "enr", "rcv"]);
  assert.equal(row.seg.response, 300);
  assert.equal(incidentRow({ ...report({ id: "V", start: base, times: { dsp: 30 } }), status: "voided" }, ctx), null);
  assert.equal(incidentRow({ id: "E", workspace: { cad: {} } }, ctx), null);
});

test("shift follows the rotation, and early-morning calls belong to the shift that started the day before", () => {
  const rot = { sequence: ["A", "B", "C"], anchorDate: "2026-06-07", anchorShift: "A" };
  assert.equal(shiftFor("2026-06-07", 12, rot, 7), "A");
  assert.equal(shiftFor("2026-06-08", 12, rot, 7), "B");
  assert.equal(shiftFor("2026-06-08", 6, rot, 7), "A");
  assert.equal(shiftFor("2026-06-06", 12, rot, 7), "C");
  assert.equal(shiftFor("2026-06-06", 12, { sequence: [] }, 7), "");
  assert.equal(weekStart("2026-12-10"), "2026-12-07");
});

test("measure() reports the problem", () => {
  assert.deepEqual(measure({ ms: 0, precise: true }, { ms: 0, precise: true }), { seconds: null, problem: "zero" });
  assert.deepEqual(measure({ ms: 0, precise: false }, { ms: 0, precise: true }), { seconds: 0, problem: null });
  assert.deepEqual(measure({ ms: 5000 }, { ms: 0 }), { seconds: null, problem: "order" });
  assert.deepEqual(measure(null, { ms: 0 }), { seconds: null, problem: null });
});

// ---------- compliance

test("NFPA 1710 uses the 90th percentile against each benchmark; nothing measured is null", () => {
  const rows = rowsOf(department({ days: 60 }));
  const result = nfpa1710(rows, settings);
  const alarm = result.find((m) => m.key === "alarmHandling");
  assert.equal(alarm.seconds, 64);
  assert.ok(alarm.measured > 100);
  assert.ok(alarm.valueAtPercentile >= 60 && alarm.valueAtPercentile <= 70, `alarm p90 ${alarm.valueAtPercentile}`);
  assert.equal(alarm.meets, alarm.valueAtPercentile <= 64);
  const full = result.find((m) => m.key === "fullAlarmTravel");
  assert.ok(full.measured > 0 && full.measured < alarm.measured, "full first alarm only on structure fires");
  const empty = nfpa1710([], settings);
  assert.ok(empty.every((m) => m.meets === null && m.valueAtPercentile === null && m.within === null));
});

test("low-priority calls are left out of alarm processing; benchmarks are configurable", () => {
  const slowLow = report({ id: "S", start: base, priority: "Routine", times: { dsp: 400, enr: 460, arr: 700 } });
  const fast = report({ id: "F", start: base, times: { dsp: 30, enr: 90, arr: 300 } });
  const rows = rowsOf([slowLow, fast]);
  assert.equal(nfpa1710(rows, settings).find((m) => m.key === "alarmHandling").measured, 1);
  const strict = normalizeResponseSettings({ nfpa1710: { alarmHandling: { seconds: 20 } } });
  assert.equal(nfpa1710(rows, strict).find((m) => m.key === "alarmHandling").meets, false);
  assert.equal(normalizeResponseSettings({ nfpa1710: { alarmHandling: { seconds: -5 } } }).nfpa1710.alarmHandling.seconds, 1);
});

test("NFPA 1720 counts structure fires where the zone's staff assembled in time", () => {
  const crew = (unit, n) => Array.from({ length: n }, (_, i) => ({ personnelId: `${unit}-${i}`, name: `${unit} ${i}`, unitId: unit }));
  const fire = (id, arrE, arrL) => report({
    id, start: base, type: "FIRE: STRUCTURE_FIRE: RESIDENTIAL_SINGLE",
    times: { dsp: 30, enr: 90, arr: arrE },
    units: [
      { id: "E1", dsp: 30, enr: 90, arr: arrE },
      { id: "L1", type: "Ladder", dsp: 30, enr: 100, arr: arrL },
    ],
    crew: [...crew("E1", 4), ...crew("L1", 6)],
  });
  const rows = rowsOf([fire("a", 300, 500), fire("b", 300, 620), fire("c", 400, 1200)]);
  const suburban = nfpa1720(rows, settings).find((z) => z.key === "suburban");
  // 10 staff within 10 minutes of dispatch: a (470 s) and b (590 s) yes, c (1170 s) no.
  assert.equal(suburban.measured, 3);
  assert.equal(suburban.met, 2);
  assert.equal(suburban.percent, 66.7);
  assert.equal(suburban.meets, false);
  assert.equal(nfpa1720(rows, settings).find((z) => z.key === "urban").measured, 0);
});

test("breakdowns, trends and filters", () => {
  const rows = rowsOf(department({ days: 90 }));
  const byUnit = breakdown(rows, "turnout", "unit", settings);
  assert.deepEqual(byUnit.map((g) => g.key).sort(), ["E1", "E2", "M3"]);
  assert.equal(byUnit[0].key, "E2", "slowest first");
  const byHour = breakdown(rows, "response", "hour", settings);
  assert.deepEqual(byHour.map((g) => g.key), [...byHour.map((g) => g.key)].sort((a, b) => a - b));
  const months = trend(rows, "response", "month", settings);
  assert.ok(months.length >= 3);
  assert.ok(months.every((m, i) => i === 0 || m.key > months[i - 1].key));
  const only2 = filterRows(rows, { station: "Station 2" });
  assert.ok(only2.length && only2.every((r) => r.station === "Station 2"));
  assert.equal(filterRows(rows, { from: "2099-01-01" }).length, 0);
  const o = overview(rows, settings);
  assert.equal(o.incidents, rows.length);
  assert.equal(o.measured.alarm, rows.length);
});

// ---------- CFAI

test("risk rules classify by NERIS type and alarm level; SOC tables show baseline against benchmark", () => {
  const acc = normalizeAccreditationSettings({});
  assert.deepEqual(classifyRisk({ type: "FIRE: STRUCTURE_FIRE: RESIDENTIAL_SINGLE", alarm: 2 }, acc), { program: "Fire suppression", risk: "High" });
  assert.deepEqual(classifyRisk({ type: "FIRE: STRUCTURE_FIRE: RESIDENTIAL_SINGLE", alarm: 1 }, acc), { program: "Fire suppression", risk: "Moderate" });
  assert.deepEqual(classifyRisk({ type: "MEDICAL: ILLNESS", alarm: 1 }, acc), { program: "EMS", risk: "Moderate" });
  assert.deepEqual(classifyRisk({ type: "", alarm: 1 }, acc), { program: "Other", risk: "Low" });

  const rows = rowsOf(department({ days: 400, perDay: 1 }));
  const soc = standardsOfCover(rows, acc);
  assert.deepEqual(soc.years, ["2025", "2026"]);
  const ems = soc.tables.find((t) => t.program === "EMS" && t.risk === "Moderate");
  assert.ok(ems.incidents > 300);
  const turnout = ems.metrics.find((m) => m.key === "turnout");
  assert.equal(turnout.benchmark, 60);
  assert.equal(turnout.meets, turnout.overall.value <= 60);
  assert.ok(turnout.years["2026"].n > 0);
  assert.equal(soc.distribution.length, 3);
  assert.equal(soc.concentration[0].district, "No district");
  assert.equal(soc.volume.reduce((s, v) => s + v.total, 0), soc.incidents);
});

// ---------- members

test("my incident responses match crew by personnel id, or by exact name when no id was saved", () => {
  const r1 = report({ id: "1", start: base, times: { dsp: 30, enr: 90, arr: 300, clr: 3900 }, units: [{ id: "E1", dsp: 30, enr: 90, arr: 300 }], crew: [{ personnelId: "p9", name: "Pat Lee", unitId: "E1", role: "Driver" }] });
  const r2 = report({ id: "2", start: "2026-11-04T09:00:00", type: "FIRE: STRUCTURE_FIRE: RESIDENTIAL_SINGLE", times: { dsp: 30, enr: 80, arr: 290 }, units: [{ id: "E1", dsp: 30, enr: 80, arr: 290 }], crew: [{ name: "pat  lee", unitId: "E1", role: "Nozzle" }] });
  const r3 = report({ id: "3", start: base, times: { dsp: 30 }, crew: [{ personnelId: "p1", name: "Someone Else" }] });
  const out = memberResponses(rowsOf([r1, r2, r3]), { personnelId: "p9", name: "Pat Lee" });
  assert.equal(out.total, 2);
  assert.equal(out.incidents[0].id, "2", "newest first");
  assert.equal(out.incidents[0].matchedByName, true);
  assert.equal(out.incidents[1].turnout, 60);
  assert.deepEqual(out.byCategory.map((c) => c.label).sort(), ["Fire", "Medical"]);
  assert.equal(out.sceneHours, 1);
  assert.equal(memberResponses(rowsOf([r1]), { personnelId: "nobody" }).total, 0);
});

test("durations read plainly", () => {
  assert.equal(formatDuration(null), "—");
  assert.equal(formatDuration(45), "45s");
  assert.equal(formatDuration(245), "4m 05s");
});
