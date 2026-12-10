import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describeChange, editableDraft, formatValue, incidentTypeSeries, monthOptions, paragraphs, sectionSeries } from "../../src/lib/aiStudio/boardFormat.js";
import { filingProblems as browserProblems, hydrantActivityRow, matchAttendees, matchPerson, trainingRecordFromCapture, TRAINING_DISCIPLINES } from "../../src/lib/aiStudio/captureFiling.js";
import { CAPTURE_FORMS, blankFields } from "../../src/lib/aiStudio/captureForms.js";
import { clockLabel, incidentTimeAt, offsetLabel, pickRecordingType, sceneAt, tilesAround, unitState, videoFileName, wrapText } from "../../src/lib/aiStudio/videoTimeline.js";

const require = createRequire(import.meta.url);
const server = require("../../functions/lib/parity/aiStudio/capture.js");

test("month picker lists whole months before today, newest first", () => {
  const opts = monthOptions(new Date(2026, 0, 10), 3);
  assert.deepEqual(opts.map((o) => o.value), ["2025-12", "2025-11", "2025-10"]);
  assert.equal(opts[0].label, "December 2025");
});

test("changes read as better or worse depending on the measure", () => {
  assert.deepEqual(describeChange({ delta: 3, percent: 25 }), { text: "+3 (+25%)", tone: "better" });
  assert.deepEqual(describeChange({ delta: 0.5, percent: 10 }, true), { text: "+0.5 (+10%)", tone: "worse" });
  assert.deepEqual(describeChange({ delta: -2, percent: null }, true), { text: "−2", tone: "better" });
  assert.deepEqual(describeChange({ delta: 0, percent: 0 }), { text: "No change", tone: "same" });
  assert.deepEqual(describeChange({ delta: null, percent: null }), { text: "—", tone: "none" });
  assert.equal(formatValue(null), "—");
  assert.equal(formatValue(1234), "1,234");
  assert.equal(formatValue(2.345), "2.3");
});

test("chart series come from the comparison table and fold extra types into Other", () => {
  const metrics = {
    comparisons: [{ section: "ems", label: "PCRs", current: 4, previous: 3, lastYear: 2 }, { section: "fleet", label: "OOS", current: 1 }],
    periods: {
      current: { incidents: { byType: [{ label: "Medical", count: 9 }, { label: "Fire", count: 3 }, { label: "Alarm", count: 2 }, { label: "Hazard", count: 1 }] } },
      previous: { incidents: { byType: [{ label: "Medical", count: 7 }, { label: "Rescue", count: 2 }] } },
      lastYear: { incidents: { byType: [] } },
    },
  };
  assert.deepEqual(sectionSeries(metrics, "ems"), [{ label: "PCRs", current: 4, previous: 3, lastYear: 2 }]);
  const rows = incidentTypeSeries(metrics, 3);
  assert.deepEqual(rows.map((r) => r.label), ["Medical", "Fire", "Other"]);
  assert.deepEqual(rows[2], { label: "Other", current: 3, previous: 2, lastYear: 0 });
  assert.deepEqual(paragraphs("One.\n\n  Two.\n\n\n"), ["One.", "Two."]);
  assert.deepEqual(editableDraft({ title: "T", sections: [{ key: "ems", title: "EMS", body: "b", extra: 1 }] }).sections, [{ key: "ems", title: "EMS", body: "b" }]);
});

const roster = [
  { id: "p1", firstName: "John", lastName: "Smith", employeeId: "104", rank: "FF" },
  { id: "p2", name: "Ann Jones" },
  { id: "p3", name: "Amy Jones" },
  { id: "p4", name: "Gone Person", deletedAt: "x" },
];

test("written names match the roster by number, full name or a unique initial", () => {
  assert.equal(matchPerson({ name: "whoever", idNumber: "104" }, roster)?.id, "p1");
  assert.equal(matchPerson({ name: "Smith, John" }, roster)?.id, "p1");
  assert.equal(matchPerson({ name: "J. Smith" }, roster)?.id, "p1");
  assert.equal(matchPerson({ name: "A. Jones" }, roster), null); // two A. Joneses
  assert.equal(matchPerson({ name: "Ann Jones" }, roster)?.id, "p2");
  assert.equal(matchPerson({ name: "Gone Person" }, roster), null);
  assert.equal(matchPerson({ name: "Smith" }, roster), null);
});

test("a sign-in sheet becomes a draft training record", () => {
  const fields = { topic: "Ladders", date: "2026-11-04", startTime: "18:30", endTime: "20:30", durationHours: "2", discipline: "", location: "Station 1", instructors: ["Ann Jones"], notes: "", attendees: [] };
  const matches = matchAttendees([
    { name: "J. Smith", idNumber: "", signed: true },
    { name: "John Smith", idNumber: "104", signed: true },
    { name: "Visitor Guy", idNumber: "", signed: false },
  ], roster);
  const record = trainingRecordFromCapture(fields, matches, { captureId: "DC-abc", personnel: roster });
  assert.equal(record.title, "Ladders");
  assert.equal(record.discipline, "Other");
  assert.equal(record.durationHours, 2);
  assert.equal(record.participants.length, 2); // duplicate Smith collapsed
  assert.deepEqual(record.participants[0], { personId: "p1", name: "John Smith", rank: "FF", attendance: "present", creditedHours: "" });
  assert.equal(record.participants[1].external, true);
  assert.equal(record.participants[1].personId, "EXT-DC-abc-3");
  assert.equal(record.participants[1].attendance, "");
  assert.deepEqual(record.instructors, [{ personId: "p2", name: "Ann Jones" }]);
  assert.deepEqual(record.source, { kind: "documentCapture", captureId: "DC-abc" });
});

test("hydrant form becomes an activity-import row", () => {
  const row = hydrantActivityRow({ recordType: "flow", hydrantId: "H-12", date: "2026-11-02", time: "09:15", staticPsi: "72", residualPsi: "60", pitotPsi: "30", flowGpm: "", repairNeeded: "yes", notes: "" });
  assert.equal(row.record_type, "Flow Test");
  assert.equal(row.hydrant_id, "H-12");
  assert.equal(row.repair_needed, "Yes");
  assert.equal(hydrantActivityRow({ recordType: "inspection" }).record_type, "Inspection");
});

test("browser and server agree on what blocks filing, and forms cover every kind", () => {
  const cases = [
    ["training_signin", { topic: "", date: "x" }],
    ["certification_card", { holderName: "A", certificationType: "", category: "", expirationDate: "", issueDate: "bad" }],
    ["hydrant_test", { recordType: "", hydrantId: "", date: "" }],
    ["receipt", {}],
  ];
  for (const [type, fields] of cases) assert.deepEqual(browserProblems(type, fields), server.filingProblems(type, fields), type);
  assert.deepEqual(TRAINING_DISCIPLINES, server.TRAINING_DISCIPLINES);
  for (const type of server.DOC_TYPES) {
    assert.ok(CAPTURE_FORMS[type], type);
    const blank = blankFields(type);
    assert.deepEqual(Object.keys(server.cleanFields(type, blank)).sort(), Object.keys(blank).sort(), `${type} form keys match the server schema`);
  }
});

const plan = {
  reportNumber: "26-0042",
  scenes: [
    { key: "dispatch", startSeconds: 0, durationSeconds: 10, timelineSeconds: 0 },
    { key: "arrival", startSeconds: 10, durationSeconds: 10, timelineSeconds: 360 },
    { key: "actions", startSeconds: 20, durationSeconds: 10, timelineSeconds: 1800 },
  ],
};

test("video timing finds the scene and moves the incident playhead", () => {
  assert.equal(sceneAt(plan, 0).index, 0);
  assert.equal(sceneAt(plan, 15).index, 1);
  assert.equal(sceneAt(plan, 15).progress, 0.5);
  assert.equal(sceneAt(plan, 99).index, 2);
  assert.equal(sceneAt({ scenes: [] }, 3).index, -1);
  assert.equal(incidentTimeAt(plan, 5), 180);
  assert.equal(incidentTimeAt(plan, 10), 360);
  assert.equal(incidentTimeAt(plan, 25), 1800);
  const unit = { dispatched: 0, enroute: 60, arrived: 360, cleared: 3600 };
  assert.equal(unitState(unit, 30), "dispatched");
  assert.equal(unitState(unit, 61), "en route");
  assert.equal(unitState(unit, 400), "on scene");
  assert.equal(unitState(unit, 3600), "cleared");
  assert.equal(unitState({ dispatched: null, arrived: null }, 10), "");
  assert.equal(offsetLabel(65), "+1:05");
  assert.equal(offsetLabel(3725), "+1:02:05");
  assert.equal(clockLabel(75.9), "1:15");
});

test("captions wrap to the width and end with an ellipsis when cut", () => {
  const measure = (s) => s.length * 10;
  assert.deepEqual(wrapText("one two three four", 100, measure), ["one two", "three four"]);
  const lines = wrapText("a b c d e f g h i j k l", 30, measure, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines[1].endsWith("…"));
});

test("map tiles cover the frame around the point", () => {
  const tiles = tilesAround(39.78, -89.65, 16, 760, 560);
  assert.ok(tiles.length >= 9 && tiles.length <= 20);
  assert.ok(tiles.every((t) => t.z === 16 && t.dx > -256 && t.dx < 760 && t.dy > -256 && t.dy < 560));
});

test("recording type and file name", () => {
  assert.equal(pickRecordingType((t) => t === "video/webm"), "video/webm");
  assert.equal(pickRecordingType(() => { throw new Error("no"); }), "");
  assert.equal(pickRecordingType((t) => t.includes("vp9,opus")), "video/webm;codecs=vp9,opus");
  assert.equal(videoFileName(plan), "incident-26-0042-summary.webm");
  assert.equal(videoFileName({}), "incident-incident-summary.webm");
});
