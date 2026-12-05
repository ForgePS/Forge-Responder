// Treatment flowchart: key times, vitals, medications and procedures on one timeline.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { MEDS, PROCS, VITALS, copyLastVitalSet, flowchartEmpty, flowchartRowId, pcrFlowchart } from "../../src/lib/pcr/pcrFlowchart.js";
import { addGroupRow, getValue, groupRows, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { pcrPrintHtml } from "../../src/lib/nemsis/pcrPrint.js";

const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8")).data;

test("times, vitals, medications and procedures merge into one timeline in time order", () => {
  const { entries, untimed } = pcrFlowchart(schema, fixture);
  assert.deepEqual(untimed, []);
  assert.deepEqual(entries.map((e) => `${e.clock} ${e.title}`), [
    "14:02 Call received", "14:03 Unit notified", "14:04 En route", "14:10 On scene", "14:12 At patient",
    "14:13 12-lead ECG", "14:14 Vital signs", "14:16 Aspirin", "14:20 Nitroglycerin", "14:25 Vital signs",
    "14:31 Left scene", "14:48 At destination", "14:55 Transfer of care", "15:20 Back in service",
  ]);
  const first = entries.find((e) => e.kind === "vitals");
  assert.deepEqual(first.detail, ["Sinus Rhythm", "BP 158/94", "HR 96", "RR 18", "SpO2 97%"]);
  assert.equal(first.group, VITALS);
  assert.equal(first.row, 0);
  assert.equal(first.section, "vitals");
  const aspirin = entries.find((e) => e.title === "Aspirin");
  assert.equal(aspirin.group, MEDS);
  assert.match(aspirin.detail.join(" | "), /^324 Milligrams \(mg\) \| .+ \| Response: Unchanged$/);
  const ecg = entries.find((e) => e.kind === "procedure");
  assert.equal(ecg.group, PROCS);
  assert.deepEqual(ecg.detail.slice(0, 2), ["1 attempt", "successful"]);
});

test("rows without a time are listed after the timeline, in charting order", () => {
  let pcr = addGroupRow(schema, fixture, VITALS, { "eVitals.HeartRateGroup": { "eVitals.10": 120 } }).pcr;
  pcr = addGroupRow(schema, pcr, MEDS, { "eMedications.01": "not a time", "eMedications.03": "7242" }).pcr;
  const { entries, untimed } = pcrFlowchart(schema, pcr);
  assert.equal(entries.length, 14);
  assert.deepEqual(untimed.map((e) => [e.kind, e.title, e.clock, e.row]), [["vitals", "Vital signs", "", 2], ["medication", "Naloxone", "", 2]]);
  assert.deepEqual(untimed[0].detail, ["HR 120"]);
});

test("ties keep times first, then vitals, medications, procedures; prior-to-unit care is marked", () => {
  const at = "2026-11-15T14:10:42-06:00";
  let pcr = addGroupRow(schema, {}, PROCS, { "eProcedures.01": at, "eProcedures.02": "9923003" }).pcr;
  pcr = addGroupRow(schema, pcr, MEDS, { "eMedications.01": at }).pcr;
  pcr = addGroupRow(schema, pcr, VITALS, { "eVitals.01": at }).pcr;
  pcr = setLeaf(schema, pcr, "eTimes.06", at);
  const { entries } = pcrFlowchart(schema, pcr);
  assert.deepEqual(entries.map((e) => e.kind), ["time", "vitals", "medication", "procedure"]);
  assert.deepEqual(entries.map((e) => e.title), ["On scene", "Vital signs", "Medication", "Procedure"]);
  assert.equal(entries[3].prior, true);
  assert.equal(entries[1].prior, false);
});

test("times in different UTC offsets sort by the instant, not the text", () => {
  let pcr = addGroupRow(schema, {}, VITALS, { "eVitals.01": "2026-11-15T15:00:00-05:00" }).pcr; // 14:00 central
  pcr = addGroupRow(schema, pcr, VITALS, { "eVitals.01": "2026-11-15T14:30:00-06:00" }).pcr;
  assert.deepEqual(pcrFlowchart(schema, pcr).entries.map((e) => e.row), [0, 1]);
});

test("an empty report has an empty flowchart; not-values aren't shown as times", () => {
  assert.ok(flowchartEmpty(pcrFlowchart(schema, {})));
  assert.ok(flowchartEmpty(pcrFlowchart(schema, undefined)));
  const pcr = setLeaf(schema, {}, "eTimes.06", { NV: "7701003" });
  assert.ok(flowchartEmpty(pcrFlowchart(schema, pcr)));
});

test("row anchors are stable element ids", () => {
  assert.equal(flowchartRowId(VITALS, 2), "pcr-row-eVitals-VitalGroup-2");
  assert.match(flowchartRowId(MEDS, 0), /^[A-Za-z0-9-]+$/);
});

test("copy last vital set copies the latest set by time, timed now and taken by this unit", () => {
  // Rows out of time order: the later set is row 0.
  let pcr = addGroupRow(schema, {}, VITALS, { "eVitals.01": "2026-11-15T14:25:00-06:00", "eVitals.02": "9923003", "eVitals.HeartRateGroup": { "eVitals.10": 88 } }).pcr;
  pcr = addGroupRow(schema, pcr, VITALS, { "eVitals.01": "2026-11-15T14:14:00-06:00", "eVitals.HeartRateGroup": { "eVitals.10": 96 } }).pcr;
  const before = JSON.stringify(pcr);
  const result = copyLastVitalSet(schema, pcr, new Date("2026-11-15T20:40:00Z"));
  assert.equal(JSON.stringify(pcr), before, "the input isn't changed");
  assert.equal(result.index, 2);
  const at = { [VITALS]: 2 };
  assert.equal(getValue(schema, result.pcr, "eVitals.10", at), 88);
  assert.equal(getValue(schema, result.pcr, "eVitals.02", at), "9923001");
  assert.equal(Date.parse(getValue(schema, result.pcr, "eVitals.01", at)), Date.parse("2026-11-15T20:40:00Z"));
  // Changing the copy doesn't touch the original row.
  const changed = setLeaf(schema, result.pcr, "eVitals.10", 70, at);
  assert.equal(getValue(schema, changed, "eVitals.10", { [VITALS]: 0 }), 88);
  assert.equal(groupRows(schema, changed, VITALS).length, 3);
  assert.equal(copyLastVitalSet(schema, {}), null);
});

test("the print view includes the flowchart", () => {
  const html = pcrPrintHtml(schema, { number: "P-1", status: "draft", nemsis: fixture }, { when: (iso) => `@${iso}` });
  assert.match(html, /<h2>Treatment flowchart<\/h2>/);
  assert.match(html, /<td>14:16<\/td><td>Medication<\/td><td>Aspirin<\/td>/);
  assert.ok(html.indexOf("Treatment flowchart") < html.indexOf("<h2>Dispatch</h2>"), "the flowchart comes before the sections");
  const empty = pcrPrintHtml(schema, { number: "P-2", status: "draft", nemsis: {} }, { when: (iso) => iso });
  assert.doesNotMatch(empty, /Treatment flowchart/);
});
