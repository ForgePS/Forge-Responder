import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const m = require("../../functions/lib/parity/aiStudio/boardMetrics.js");
const ai = require("../../functions/lib/parity/aiStudio/boardAi.js");

const TZ = "America/Chicago";

test("months shift across years and compare with last month and last year", () => {
  assert.equal(m.shiftMonth("2026-01", -1), "2025-12");
  assert.equal(m.shiftMonth("2026-11", -12), "2025-11");
  assert.equal(m.shiftMonth("2026-12", 1), "2027-01");
  assert.deepEqual(m.comparisonMonths("2026-03"), { current: "2026-03", previous: "2026-02", lastYear: "2025-03" });
  assert.equal(m.isMonth("2026-13"), false);
  assert.equal(m.isMonth("2026-07"), true);
  assert.equal(m.monthLabel("2026-11"), "November 2026");
});

test("month bounds use the department's local midnight", () => {
  const b = m.monthBounds("2026-11", TZ);
  assert.equal(b.from, "2026-11-01");
  assert.equal(b.toExclusive, "2026-12-01");
  assert.equal(b.days, 30);
  // Chicago is UTC-5 on Nov 1 (CDT ends Nov 1 at 02:00 local), so midnight is 05:00Z.
  assert.equal(b.startIso, "2026-11-01T05:00:00.000Z");
  assert.equal(b.endIso, "2026-12-01T06:00:00.000Z");
});

test("median and nearest-rank percentile", () => {
  assert.equal(m.median([]), null);
  assert.equal(m.median([3, 1, 2]), 2);
  assert.equal(m.median([4, 1, 2, 3]), 2.5);
  assert.equal(m.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(m.percentile([5], 90), 5);
  assert.equal(m.percentile([], 90), null);
});

test("incident summary skips voided reports and other months", () => {
  const rows = [
    { localMonth: "2026-11", classification: "Fire", responseSeconds: 300, localHour: 2 },
    { localMonth: "2026-11", classification: "Medical", responseSeconds: 420, localHour: 13 },
    { localMonth: "2026-11", classification: "Medical", responseSeconds: null, localHour: 23 },
    { localMonth: "2026-11", classification: "Fire", voided: true, responseSeconds: 10 },
    { localMonth: "2026-10", classification: "Fire", responseSeconds: 100 },
  ];
  const s = m.summarizeIncidents(rows, "2026-11");
  assert.equal(s.total, 3);
  assert.equal(s.fireIncidents, 1);
  assert.equal(s.medicalIncidents, 2);
  assert.equal(s.responseSamples, 2);
  assert.equal(s.medianResponseSeconds, 360);
  assert.equal(s.p90ResponseSeconds, 420);
  assert.deepEqual(s.byType[0], { label: "Medical", count: 2 });
  assert.equal(s.byHourBlock[0].count, 1);
  assert.equal(s.byHourBlock[3].count, 1);
  assert.equal(s.byHourBlock[5].count, 1);
  const trend = m.incidentTrend(rows, "2026-11", 3);
  assert.deepEqual(trend, [{ month: "2026-09", count: 0 }, { month: "2026-10", count: 1 }, { month: "2026-11", count: 3 }]);
});

test("training hours count approved and locked records only", () => {
  const b = m.monthBounds("2026-11", TZ);
  const t = m.summarizeTraining([
    { date: "2026-11-03", status: "approved", personHours: 12, instructionalHours: 3, participantIds: ["a", "b"], discipline: "Fire" },
    { date: "2026-11-20", status: "locked", personHours: 4.5, instructionalHours: 1.5, participantIds: ["b", "c"], discipline: "EMS" },
    { date: "2026-11-21", status: "draft", personHours: 99 },
    { date: "2026-12-01", status: "approved", personHours: 50 },
    { date: "2026-11-04", status: "approved", personHours: 50, deletedAt: "x" },
  ], b);
  assert.equal(t.sessions, 2);
  assert.equal(t.pendingSessions, 1);
  assert.equal(t.personHours, 16.5);
  assert.equal(t.instructionalHours, 4.5);
  assert.equal(t.uniqueAttendees, 3);
  assert.deepEqual(t.byDiscipline.map((d) => d.label), ["Fire", "EMS"]);
});

test("fleet downtime is clipped to the month and open events count to now", () => {
  const b = m.monthBounds("2026-11", "UTC");
  const f = m.summarizeFleet([
    { fleetNumber: "E1", startedAt: "2026-10-31T00:00:00Z", endedAt: "2026-11-02T00:00:00Z" }, // 1 day in Nov
    { fleetNumber: "E1", startedAt: "2026-11-10T00:00:00Z", endedAt: "2026-11-10T12:00:00Z" }, // 0.5 day
    { fleetNumber: "T2", startedAt: "2026-11-28T00:00:00Z" }, // open: to "now" (Nov 30 00:00) = 2 days
    { fleetNumber: "M3", startedAt: "2026-12-02T00:00:00Z" }, // outside
  ], b, Date.parse("2026-11-30T00:00:00Z"));
  assert.equal(f.outOfServiceDays, 3.5);
  assert.equal(f.downtimeEvents, 3);
  assert.equal(f.unitsAffected, 2);
  assert.deepEqual(f.byUnit, [{ label: "T2", days: 2 }, { label: "E1", days: 1.5 }]);
});

test("inspections, violations and hydrants by month", () => {
  const b = m.monthBounds("2026-11", "UTC");
  const i = m.summarizeInspections({
    inspections: [
      { status: "completed", completedAt: "2026-11-05T10:00:00Z", result: "Passed" },
      { status: "completed", completedAt: "2026-11-06T10:00:00Z", result: "Failed", reinspectionRequired: true },
      { status: "scheduled", completedAt: "" },
    ],
    violationsFound: [{ createdAt: "2026-11-06T10:00:00Z" }, { createdAt: "2026-10-06T10:00:00Z" }],
    violationsClosed: [{ closedAt: "2026-11-20T10:00:00Z" }],
  }, b);
  assert.deepEqual(i, { completed: 2, passed: 1, failed: 1, reinspectionsRequired: 1, violationsFound: 1, violationsCorrected: 1 });
  const h = m.summarizeHydrants({
    inspections: [
      { inspected_at: "2026-11-02T15:00:00Z", location_id: "H-1", repair_needed: "Yes" },
      { inspected_at: "2026-11-03T15:00:00Z", location_id: "H-2", checklist: [{ repair_needed: "no" }] },
    ],
    flowTests: [{ tested_at: "2026-11-04T15:00:00Z", location_id: "H-1" }, { tested_at: "2026-12-04T15:00:00Z", location_id: "H-9" }],
  }, b);
  assert.deepEqual(h, { inspections: 2, flowTests: 1, hydrantsServiced: 2, repairsNeeded: 1 });
});

test("comparisons give month-over-month and year-over-year change", () => {
  assert.deepEqual(m.change(12, 10), { delta: 2, percent: 20 });
  assert.deepEqual(m.change(5, 0), { delta: 5, percent: null });
  assert.deepEqual(m.change(null, 3), { delta: null, percent: null });

  const period = (month, incidents, response) => m.summarizePeriod({
    projections: Array.from({ length: incidents }, () => ({ localMonth: month, classification: "Medical", responseSeconds: response })),
  }, m.monthBounds(month, "UTC"), Date.parse("2026-12-01T00:00:00Z"));
  const periods = { current: period("2026-11", 12, 360), previous: period("2026-10", 10, 300), lastYear: period("2025-11", 0, 0) };
  const rows = m.buildComparisons(periods);
  const incidents = rows.find((r) => r.key === "incidents");
  assert.equal(incidents.current, 12);
  assert.deepEqual(incidents.monthOverMonth, { delta: 2, percent: 20 });
  assert.deepEqual(incidents.yearOverYear, { delta: 12, percent: null });
  const median = rows.find((r) => r.key === "medianResponse");
  assert.equal(median.current, 6);
  assert.equal(median.lowerIsBetter, true);
  assert.equal(median.lastYear, null);
  assert.deepEqual(median.yearOverYear, { delta: null, percent: null });
  assert.equal(rows.length, m.COMPARED.length);
  const empty = m.emptySources(periods);
  assert.ok(!empty.includes("NERIS incident reports"));
  assert.ok(empty.includes("training records"));
  assert.ok(empty.includes("fleet downtime"));
});

test("notable incidents use the block, not the house number, and skip routine calls", () => {
  assert.equal(m.blockAddress("1234 Main St, Springfield, IL"), "1200 block of Main St");
  assert.equal(m.blockAddress("Main St & 5th Ave"), "Main St & 5th Ave");
  assert.equal(m.blockAddress(""), "");
  const pairs = [
    { projection: { localMonth: "2026-11", localDate: "2026-11-03", classification: "Fire", classificationDetail: "Structure", address: "512 Oak Ave", units: [1, 2, 3], responseSeconds: 330, reportNumber: "26-100" },
      report: { workspace: { casualties: { injuries: 1 }, propertyLoss: { property: 80000, contents: 20000 } } } },
    { projection: { localMonth: "2026-11", localDate: "2026-11-04", classification: "Medical", address: "9 Elm St", units: [1] }, report: { workspace: {} } },
    { projection: { localMonth: "2026-11", localDate: "2026-11-05", classification: "Fire", address: "77 Pine Rd", units: [1], voided: true }, report: {} },
  ];
  const notable = m.notableIncidents(pairs, "2026-11");
  assert.equal(notable.length, 1);
  assert.equal(notable[0].location, "500 block of Oak Ave");
  assert.equal(notable[0].type, "Fire: Structure");
  assert.equal(notable[0].estimatedLoss, 100000);
  assert.equal(notable[0].civilianInjuries, 1);
  assert.equal(notable[0].responseMinutes, 5.5);
  assert.equal("score" in notable[0], false);
});

test("board draft is normalized to all sections in order", () => {
  const d = ai.normalizeDraft({
    title: "",
    executiveSummary: "Busy month.",
    sections: [{ key: "fleet", title: "Fleet", body: "E1 was out." }, { key: "bogus", body: "x" }, { key: "incidents", body: "Up 20%." }, { key: "incidents", body: "dup" }],
    highlights: ["a", "", "b"],
    concerns: "not a list",
  }, "November 2026");
  assert.equal(d.title, "Fire Chief's Report – November 2026");
  assert.deepEqual(d.sections.map((s) => s.key), ai.SECTION_KEYS);
  assert.equal(d.sections[0].body, "Up 20%.");
  assert.equal(d.sections[0].title, "Incident activity");
  assert.equal(d.sections[5].body, "E1 was out.");
  assert.deepEqual(d.highlights, ["a", "b"]);
  assert.deepEqual(d.concerns, []);
});

test("board prompt carries totals and the comparison table, wrapped as data", () => {
  const msg = ai.buildUserMessage({
    label: "November 2026",
    department: { name: "Test FD" },
    periods: { previous: { label: "October 2026" }, lastYear: { label: "November 2025" }, current: { incidents: { byType: [] } } },
    comparisons: [{ section: "incidents", label: "Incidents", current: 12, previous: 10, lastYear: 9, lowerIsBetter: false }],
    trend: [],
    notable: [],
    emptySources: ["fleet downtime"],
  });
  assert.match(msg, /<metrics>/);
  assert.match(msg, /"thisMonth": 12/);
  assert.match(msg, /fleet downtime/);
});
