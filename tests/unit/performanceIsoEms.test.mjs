import { test } from "node:test";
import assert from "node:assert/strict";
import {
  creditedHours, emsPerformance, emsRow, instructionalHours, isoRoster, isoTrainingReport, memberTrainingHours, normalizeAccreditationSettings, recordCategories,
} from "../../functions/lib/parity/performance/index.mjs";
import { creditedHoursFor, instructionalHours as moduleInstructionalHours } from "../../src/lib/training/trainingHours.js";
import { local, parse } from "./performanceFixtures.mjs";

const acc = normalizeAccreditationSettings({});

// ---------- ISO training

test("credited hours match the Training module exactly", () => {
  const records = [
    { durationHours: 3 },
    { durationHours: "2.5" },
    { startTime: "08:00", endTime: "12:30", breakMinutes: 30 },
    { startTime: "22:00", endTime: "02:00" },
    { startTime: "09:00", endTime: "bad" },
    { durationHours: "" , startTime: "13:00", endTime: "15:15" },
    {},
  ];
  const participants = [
    { attendance: "present" },
    { attendance: "partial", creditedHours: 1.25 },
    { attendance: "partial", creditedHours: 99 },
    { attendance: "partial", creditedHours: -2 },
    { attendance: "absent" },
    { attendance: "excused", creditedHours: 3 },
    { attendance: "present", creditedHours: "" },
  ];
  for (const r of records) {
    assert.equal(instructionalHours(r), moduleInstructionalHours(r), JSON.stringify(r));
    for (const p of participants) assert.equal(creditedHours(p, r), creditedHoursFor(p, r), `${JSON.stringify(p)} ${JSON.stringify(r)}`);
  }
});

test("record categories: company unless excluded, facilities by location or live fire, officer/driver/hazmat by discipline", () => {
  assert.deepEqual([...recordCategories({ discipline: "Fire", location: "Station 1" }, acc.iso)], ["company"]);
  assert.deepEqual([...recordCategories({ discipline: "Fire", location: "County Training Center" }, acc.iso)].sort(), ["company", "facilities"]);
  assert.deepEqual([...recordCategories({ discipline: "Fire", type: "Live Fire" }, acc.iso)].sort(), ["company", "facilities"]);
  assert.deepEqual([...recordCategories({ discipline: "EMS" }, acc.iso)], []);
  assert.deepEqual([...recordCategories({ discipline: "Officer Development" }, acc.iso)].sort(), ["company", "officer"]);
  assert.deepEqual([...recordCategories({ discipline: "HazMat" }, acc.iso)].sort(), ["company", "hazmat"]);
});

const personnel = [
  { id: "p1", firstName: "Ana", lastName: "Cruz", rank: "Captain", station: "Station 1", status: "Active", hireDate: "2015-03-01" },
  { id: "p2", firstName: "Ben", lastName: "Ode", rank: "Engineer", station: "Station 1", status: "Active", hireDate: "2018-01-01" },
  { id: "p3", firstName: "Cy", lastName: "New", rank: "Firefighter", status: "Active", hireDate: "2026-02-01" },
  { id: "p4", firstName: "Old", lastName: "Timer", rank: "Firefighter", status: "Retired" },
  { id: "p5", firstName: "Dee", lastName: "Desk", rank: "Administrative Assistant", status: "Active" },
];

test("the ISO roster leaves out inactive and administrative members and marks roles", () => {
  const roster = isoRoster(personnel, acc.iso, "2026");
  assert.deepEqual(roster.map((m) => m.personId), ["p1", "p2", "p3"]);
  const by = Object.fromEntries(roster.map((m) => [m.personId, m]));
  assert.equal(by.p1.officer, true);
  assert.equal(by.p2.driver, true);
  assert.equal(by.p3.recruit, true);
  assert.equal(by.p1.recruit, false);
});

test("ISO report: hours per category, monthly company hours, gaps and a credit estimate", () => {
  const all = (h) => ["p1", "p2", "p3"].map((personId) => ({ personId, attendance: "present", creditedHours: h }));
  const records = [];
  for (let m = 1; m <= 12; m += 1) {
    records.push({ date: `2026-${String(m).padStart(2, "0")}-10`, status: "approved", discipline: "Fire", durationHours: 16, location: "Station 1", participants: all(16) });
  }
  records.push({ date: "2026-05-02", status: "approved", discipline: "Fire", durationHours: 18, location: "Regional Burn Building", participants: all(18) });
  records.push({ date: "2026-06-02", status: "locked", discipline: "Officer Development", durationHours: 6, participants: [{ personId: "p1", attendance: "present" }] });
  records.push({ date: "2026-06-03", status: "submitted", discipline: "Driver/Operator", durationHours: 12, participants: [{ personId: "p2", attendance: "present" }] });
  records.push({ date: "2025-06-03", status: "approved", discipline: "Fire", durationHours: 50, participants: all(50) });

  const report = isoTrainingReport({ records, personnel, year: 2026, settings: acc });
  assert.equal(report.recordsUsed, 14);
  assert.equal(report.recordsUnverified, 1, "submitted records don't count");
  const p1 = report.members.find((m) => m.personId === "p1");
  assert.equal(p1.hours.company, 16 * 12 + 18 + 6);
  assert.equal(p1.hours.facilities, 18);
  assert.equal(p1.hours.officer, 6);
  assert.equal(p1.gaps.officer, 6);
  assert.equal(p1.gaps.company, 0);
  assert.equal(p1.monthsMet, 12);
  assert.equal(p1.gaps.driver, undefined, "not a driver");
  const p2 = report.members.find((m) => m.personId === "p2");
  assert.equal(p2.hours.driver, 0);
  assert.equal(p2.gaps.driver, 12);
  const p3 = report.members.find((m) => m.personId === "p3");
  assert.ok(p3.hours.recruit > 0 && p3.gaps.recruit > 0);

  const company = report.categories.find((c) => c.key === "company");
  assert.equal(company.membersMeeting, 3);
  assert.equal(company.share, 100);
  assert.equal(company.earned, 25);
  const facilities = report.categories.find((c) => c.key === "facilities");
  assert.equal(facilities.earned, 35);
  assert.ok(report.creditEstimate > 5 && report.creditEstimate < 9);
  assert.equal(report.possiblePoints, 88);
});

test("on-track figures prorate the current year", () => {
  const records = [{ date: "2026-03-10", status: "approved", discipline: "Fire", durationHours: 50, participants: [{ personId: "p2", attendance: "present" }] }];
  const r = isoTrainingReport({ records, personnel, year: 2026, settings: acc, asOf: "2026-03-31" });
  const p2 = r.members.find((m) => m.personId === "p2");
  assert.equal(p2.onTrack.company, true, "50 h by the end of March is on pace for 192 (48 due)");
  assert.equal(p2.gaps.company, 142);
  const behind = isoTrainingReport({ records: [{ ...records[0], durationHours: 30 }], personnel, year: 2026, settings: acc, asOf: "2026-03-31" });
  assert.equal(behind.members.find((m) => m.personId === "p2").onTrack.company, false);
});

test("a member's own training hours", () => {
  const records = [
    { date: "2026-02-01", status: "approved", discipline: "Fire", durationHours: 3, participants: [{ personId: "p1", attendance: "present" }] },
    { date: "2026-03-01", status: "approved", discipline: "EMS", durationHours: 2, participants: [{ personId: "p1", attendance: "partial", creditedHours: 1.5 }] },
    { date: "2026-04-01", status: "submitted", discipline: "Fire", durationHours: 4, participants: [{ personId: "p1", attendance: "present" }] },
    { date: "2025-12-20", status: "approved", discipline: "Fire", durationHours: 5, participants: [{ personId: "p1", attendance: "present" }] },
    { date: "2025-01-20", status: "approved", discipline: "Fire", durationHours: 7, participants: [{ personId: "p1", attendance: "present" }] },
    { date: "2026-02-02", status: "approved", discipline: "Fire", durationHours: 9, participants: [{ personId: "p9", attendance: "present" }] },
  ];
  const out = memberTrainingHours(records, "p1", acc, { today: "2026-06-30" });
  assert.equal(out.thisYear, 4.5);
  assert.equal(out.pending, 4);
  assert.equal(out.lastYear, 12);
  assert.equal(out.last12Months, 9.5);
  assert.equal(out.byCategory.company, 3);
  assert.equal(out.byDiscipline.EMS, 1.5);
  assert.equal("recruit" in out.byCategory, false);
});

// ---------- EMS

const pcr = (id, n, extra = {}) => ({
  id,
  status: "posted",
  createdAt: "2026-11-02T10:00:00Z",
  postedAt: "2026-11-02T14:00:00Z",
  qa: { status: "reviewed" },
  nemsis: {
    eResponse: { "eResponse.14": "M3", "eResponse.23": "2223001" },
    eTimes: { "eTimes.03": "2026-11-02T10:00:00", "eTimes.05": "2026-11-02T10:01:00", "eTimes.06": "2026-11-02T10:07:00", "eTimes.09": "2026-11-02T10:19:00", "eTimes.11": "2026-11-02T10:35:00", "eTimes.13": "2026-11-02T11:00:00" },
    eDisposition: { "eDisposition.27": "4227001", "eDisposition.30": "4230001" },
    ...n,
  },
  ...extra,
});
const ctx = { parse: (v) => (typeof v === "string" && v.endsWith("Z") ? Date.parse(v) : parse(v)), local, now: Date.parse("2026-11-05T00:00:00Z") };

test("an EMS row keeps times and indicators but no patient details", () => {
  const stemi = pcr("s1", {
    eSituation: { "eSituation.11": "I21.4" },
    eProcedures: [{ "eProcedures.03": "268400002" }],
    eMedications: [{ "eMedications.03": "1191" }],
    ePatient: { "ePatient.02": "Doe", "ePatient.03": "Jane" },
  });
  const row = emsRow(stemi, { ...ctx, qaReviews: [{ action: "reviewed", createdAt: "2026-11-03T14:00:00Z", checklist: { Vitals: true, "Times documented": false } }] });
  assert.equal(row.group, "stemi");
  assert.deepEqual(row.ind, { ecg12: true, aspirin: true });
  assert.deepEqual(row.seg, { turnout: 60, travel: 360, response: 420, scene: 12, transport: 16 });
  assert.equal(row.emergent, true);
  assert.equal(row.transported, true);
  assert.equal(row.hoursToPost, 3);
  assert.equal(row.qa.firstReviewHours, 24);
  assert.deepEqual(row.qa.failed, ["Times documented"]);
  assert.equal(JSON.stringify(row).includes("Doe"), false);
  assert.equal(JSON.stringify(row).includes("I21"), false, "diagnosis codes aren't kept");
});

test("EMS performance hides small counts and computes rates", () => {
  const rows = [];
  for (let i = 0; i < 8; i += 1) rows.push(emsRow(pcr(`a${i}`, { eArrest: { "eArrest.01": "3001003", "eArrest.03": ["3003001"], "eArrest.12": i < 3 ? "3012003" : "3012001" } }), ctx));
  for (let i = 0; i < 3; i += 1) rows.push(emsRow(pcr(`r${i}`, { eDisposition: { "eDisposition.27": "4227001", "eDisposition.28": "4228003", "eDisposition.30": "4230009" } }), ctx));
  rows.push(emsRow(pcr("draft", {}, { status: "draft", postedAt: null, qa: {}, createdAt: "2026-11-02T10:00:00Z" }), ctx));
  const perf = emsPerformance(rows);
  assert.equal(perf.reports, 12);
  const arrest = perf.groups.find((g) => g.group === "arrest");
  assert.equal(arrest.reports, 8);
  const rosc = arrest.indicators.find((i) => i.key === "rosc");
  assert.deepEqual([rosc.count, rosc.total, rosc.percent], [3, 8, 37.5]);
  const stroke = perf.groups.find((g) => g.group === "stroke");
  assert.equal(stroke.reports, 0);
  assert.equal(perf.refusals.count, 3);
  assert.equal(perf.refusals.percent, 25);
  assert.equal(perf.completion.overdueDrafts, 1);
  assert.equal(perf.completion.within24.percent, 100);
  assert.equal(perf.times.response.p90, 420);
  // Fewer than five: no percentage.
  const few = emsPerformance(rows.slice(8, 11));
  assert.equal(few.refusals.percent, null);
});
