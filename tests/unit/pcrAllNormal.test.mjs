// "All normal" on the Assessment step (src/lib/pcr/pcrAllNormal.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { fieldInput, getLeaf, groupRows, postCheck, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { PN } from "../../src/lib/nemsis/schema.js";
import { validateNemsis, summarizeNemsisIssues } from "../../src/lib/nemsis/validation.js";
import { buildEmsDataSetXml } from "../../src/lib/nemsis/xmlExport.js";
import { AREA_NORMAL_CODES, ASSESSMENT_GROUP, addAnatomyFinding, anatomyFindings, reconcileAreaNormals, setTargetFindings } from "../../src/lib/pcr/pcrAnatomy.js";
import { NORMAL_FINDINGS, blankNormalFindings, fillAllNormal, undoAllNormal } from "../../src/lib/pcr/pcrAllNormal.js";

const require = createRequire(import.meta.url);
const { runNemsisSchematron } = require("../../functions/lib/nemsis/schematron.js");

const schema = loadNemsisSchema();
const exam0 = { [ASSESSMENT_GROUP]: 0 };
const NOW = new Date("2026-12-05T14:03:00Z");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));

const LACERATION_HEAD = "3505029";
const RALES = "3523021";
const DEFORMITY_EXT = "3516025";

test("every normal code is a real, current code of its NEMSIS list, and each list is in the exam", () => {
  for (const n of NORMAL_FINDINGS) {
    const field = fieldInput(schema, n.el);
    const option = field.options.find((o) => o.code === n.code);
    assert.ok(option, `${n.el} has no code ${n.code}`);
    assert.doesNotMatch(option.label, /DEPRECATED/i, `${n.el} ${n.code}`);
    assert.ok(field.repeating, `${n.el} is a list`);
  }
  assert.equal(fieldInput(schema, "eExam.23").options.find((o) => o.code === RALES).label, "Rales");
  // Every eExam finding list (all but location, time, weight, tape and stroke resolved) gets a normal value.
  const lists = ["04", "05", "06", "07", "09", "11", "12", "14", "16", "18", "19", "20", "23", "25"].map((n) => `eExam.${n}`);
  assert.deepEqual(NORMAL_FINDINGS.map((n) => n.el).sort(), lists.sort());
});

test("on a report with no exam: adds Exam 1 with its time and charts every area normal", () => {
  const { pcr, exam, filled, addedExam } = fillAllNormal(schema, {}, { now: NOW });
  assert.equal(exam, 0);
  assert.equal(filled.length, NORMAL_FINDINGS.length);
  assert.match(addedExam, /^2026-12-05T\d{2}:03:00[+-]\d{2}:\d{2}$/);
  assert.equal(getLeaf(schema, pcr, "eExam.03", exam0), addedExam);
  assert.deepEqual(getLeaf(schema, pcr, "eExam.04", exam0), ["3504021"]);
  assert.deepEqual(getLeaf(schema, pcr, "eExam.19", exam0), ["3519007"]);
  // Areas kept in location rows get one row with no location (the whole area).
  assert.deepEqual(groupRows(schema, pcr, "eExam.ExtremityGroup", exam0), [{ "eExam.16": ["3516049"] }]);
  assert.deepEqual(groupRows(schema, pcr, "eExam.EyeGroup", exam0), [{ "eExam.18": ["3518047"] }]);
  // The body diagram shows head, face, neck and pelvis as Normal (the same fields); whole-area rows have no location,
  // so they aren't drawn on a part of the body.
  assert.deepEqual(anatomyFindings(schema, pcr, 0).map((f) => f.targetId), ["head", "face", "neck", "pelvis"]);
  assert.ok(anatomyFindings(schema, pcr, 0).every((f) => f.label === "Normal"));
});

test("fills blanks only: findings and pertinent negatives already charted stay as they are", () => {
  let pcr = setLeaf(schema, {}, "eExam.03", "2026-12-05T08:00:00-06:00", exam0);
  pcr = setLeaf(schema, pcr, "eExam.04", ["3504025", "3504007"], exam0); // pale, diaphoretic
  pcr = setLeaf(schema, pcr, "eExam.09", [{ PN: PN.ExamFindingNotPresent }], exam0);
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "lung:3522001", code: RALES }).pcr;
  const before = structuredClone(pcr);
  const { pcr: next, filled, addedExam } = fillAllNormal(schema, pcr, { exam: 0, now: NOW });
  assert.equal(addedExam, null);
  assert.deepEqual(pcr, before, "the input isn't changed");
  assert.equal(getLeaf(schema, next, "eExam.03", exam0), "2026-12-05T08:00:00-06:00");
  assert.deepEqual(getLeaf(schema, next, "eExam.04", exam0), ["3504025", "3504007"]);
  assert.deepEqual(getLeaf(schema, next, "eExam.09", exam0), [{ PN: PN.ExamFindingNotPresent }]);
  assert.deepEqual(groupRows(schema, next, "eExam.LungGroup", exam0), [{ "eExam.22": "3522001", "eExam.23": [RALES] }]);
  assert.deepEqual(filled.map((f) => f.id).sort(), NORMAL_FINDINGS.map((n) => n.id).filter((id) => !["skin", "heart", "lung"].includes(id)).sort());
  assert.deepEqual(getLeaf(schema, next, "eExam.05", exam0), ["3505033"]);
});

test("body diagram: an area with an injury is left alone, the rest is charted normal", () => {
  let pcr = addAnatomyFinding(schema, {}, { exam: 0, targetId: "head", code: LACERATION_HEAD }).pcr;
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "extremity:3515001", code: DEFORMITY_EXT }).pcr;
  const { pcr: next } = fillAllNormal(schema, pcr, { exam: 0, now: NOW });
  assert.deepEqual(getLeaf(schema, next, "eExam.05", exam0), [LACERATION_HEAD]);
  assert.deepEqual(groupRows(schema, next, "eExam.ExtremityGroup", exam0), [{ "eExam.15": "3515001", "eExam.16": [DEFORMITY_EXT] }]);
  assert.deepEqual(getLeaf(schema, next, "eExam.06", exam0), ["3506035"]);
  assert.deepEqual(anatomyFindings(schema, next, 0).map((f) => `${f.targetId}|${f.label}`), [
    "head|Laceration", "face|Normal", "neck|Normal", "pelvis|Normal", "extremity:3515001|Deformity",
  ]);
});

test("each filled field stays independent: editing one changes only that one", () => {
  const { pcr } = fillAllNormal(schema, {}, { now: NOW });
  const lungAt = { ...exam0, "eExam.LungGroup": 0 };
  const edited = setLeaf(schema, pcr, "eExam.23", [RALES], lungAt);
  for (const n of NORMAL_FINDINGS.filter((x) => x.id !== "lung")) {
    const at = n.group ? { ...exam0, [n.group]: 0 } : exam0;
    assert.deepEqual(getLeaf(schema, edited, n.el, at), getLeaf(schema, pcr, n.el, at), n.id);
  }
  assert.deepEqual(getLeaf(schema, edited, "eExam.23", lungAt), [RALES]);
  // Clicking again changes nothing: there are no blanks left, and the edit stays.
  const again = fillAllNormal(schema, edited, { exam: 0, now: NOW });
  assert.equal(again.pcr, edited);
  assert.deepEqual(again.filled, []);
  assert.deepEqual(blankNormalFindings(schema, edited, { exam: 0 }), []);
});

test("charts the chosen exam; a later exam is filled on its own", () => {
  let pcr = setLeaf(schema, {}, "eExam.03", "2026-12-05T08:00:00-06:00", exam0);
  pcr = setLeaf(schema, pcr, "eExam.03", "2026-12-05T08:20:00-06:00", { [ASSESSMENT_GROUP]: 1 });
  const { pcr: next, exam } = fillAllNormal(schema, pcr, { exam: 1, now: NOW });
  assert.equal(exam, 1);
  assert.equal(getLeaf(schema, next, "eExam.04", exam0), undefined);
  assert.deepEqual(getLeaf(schema, next, "eExam.04", { [ASSESSMENT_GROUP]: 1 }), ["3504021"]);
});

test("department form: a hidden field, or a list without Normal on it, isn't filled", () => {
  const form = { fields: { "eExam.09": { hidden: true }, "eExam.04": { options: ["3504025", "3504033"] }, "eExam.05": { options: ["3505033", LACERATION_HEAD] } } };
  const { filled } = fillAllNormal(schema, {}, { form, now: NOW });
  const ids = filled.map((f) => f.id);
  assert.ok(!ids.includes("heart") && !ids.includes("skin"));
  assert.ok(ids.includes("head"));
});

test("undo takes back only what is still as All normal wrote it", () => {
  let pcr = setLeaf(schema, {}, "eExam.03", "2026-12-05T08:00:00-06:00", exam0);
  pcr = setLeaf(schema, pcr, "eExam.04", ["3504025"], exam0);
  const result = fillAllNormal(schema, pcr, { exam: 0, now: NOW });
  // The crew changes chest and adds to neuro after the click.
  let edited = setLeaf(schema, result.pcr, "eExam.25", ["3525027"], { ...exam0, "eExam.ChestGroup": 0 });
  edited = setLeaf(schema, edited, "eExam.20", ["3520021", "3520027"], exam0);
  const undone = undoAllNormal(schema, edited, result);
  assert.equal(getLeaf(schema, undone, "eExam.03", exam0), "2026-12-05T08:00:00-06:00");
  assert.deepEqual(getLeaf(schema, undone, "eExam.04", exam0), ["3504025"]);
  assert.deepEqual(groupRows(schema, undone, "eExam.ChestGroup", exam0), [{ "eExam.25": ["3525027"] }]);
  assert.deepEqual(getLeaf(schema, undone, "eExam.20", exam0), ["3520021", "3520027"]);
  assert.equal(getLeaf(schema, undone, "eExam.05", exam0), undefined);
  assert.deepEqual(groupRows(schema, undone, "eExam.ExtremityGroup", exam0), []);
  // Undo right after the click on an empty report leaves no exam behind.
  const fresh = fillAllNormal(schema, {}, { now: NOW });
  assert.deepEqual(undoAllNormal(schema, fresh.pcr, fresh), {});
});

test("NEMSIS: the filled exam has no issues, exports in eExam order and passes the national Schematron", async () => {
  const { pcr } = fillAllNormal(schema, structuredClone(fixture.data), { now: NOW });
  const data = { ...pcr, attrs: { UUID: fixture.uuid } };
  assert.deepEqual(postCheck(schema, pcr).issues.filter((i) => String(i.path).includes(".eExam")), []);
  assert.equal(summarizeNemsisIssues(validateNemsis(schema, "EMSDataSet", data)).blocking, false);
  const xml = buildEmsDataSetXml(schema, { agency: fixture.agency, reports: [{ uuid: fixture.uuid, data: pcr }] });
  assert.match(xml, /<eExam\.AssessmentGroup>\s*<eExam\.03>[^<]+<\/eExam\.03>\s*<eExam\.04>3504021<\/eExam\.04>\s*<eExam\.05>3505033<\/eExam\.05>/);
  assert.match(xml, /<eExam\.ExtremityGroup>\s*<eExam\.16>3516049<\/eExam\.16>\s*<\/eExam\.ExtremityGroup>/);
  assert.match(xml, /<eExam\.LungGroup>\s*<eExam\.23>3523013<\/eExam\.23>\s*<\/eExam\.LungGroup>/);
  for (const n of NORMAL_FINDINGS) assert.ok(xml.includes(`<${n.el}>${n.code}</${n.el}>`), n.el);
  const result = await runNemsisSchematron(xml);
  assert.equal(result.errorCount, 0, JSON.stringify(result.findings.filter((f) => f.severity !== "warning")));
  assert.ok(!result.findings.some((f) => String(f.location).includes("eExam")), "no Schematron finding on the exam");
});

// Codex review on #128: a whole-area Normal must not stay next to an abnormal finding charted at a location.
const GROUPED = [
  { id: "chest", group: "eExam.ChestGroup", el: "eExam.25", target: "chest:3524001", abnormal: "3525027" }, // laceration
  { id: "lung", group: "eExam.LungGroup", el: "eExam.23", target: "lung:3522001", abnormal: RALES },
  { id: "abdomen", group: "eExam.AbdomenGroup", el: "eExam.11", target: "abdomen:3510011", abnormal: "3511041" }, // pain
  { id: "spine", group: "eExam.SpineGroup", el: "eExam.14", target: "spine:3513011", abnormal: "3514055" }, // tenderness
  { id: "extremity", group: "eExam.ExtremityGroup", el: "eExam.16", target: "extremity:3515001", abnormal: DEFORMITY_EXT },
  { id: "eye", group: "eExam.EyeGroup", el: "eExam.18", target: "eye:3517003", abnormal: "3518057" }, // contusion
];

test("the body diagram and All normal agree on each area's normal finding", () => {
  for (const n of NORMAL_FINDINGS.filter((x) => AREA_NORMAL_CODES[x.id] !== undefined)) assert.equal(AREA_NORMAL_CODES[n.id], n.code, n.id);
  assert.equal(Object.keys(AREA_NORMAL_CODES).length, 10);
});

for (const area of GROUPED) {
  test(`body diagram after All normal (${area.id}): an abnormal finding at a location replaces the whole-area Normal`, () => {
    const { pcr } = fillAllNormal(schema, {}, { now: NOW });
    const next = addAnatomyFinding(schema, pcr, { exam: 0, targetId: area.target, code: area.abnormal }).pcr;
    const rows = groupRows(schema, next, area.group, exam0);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.deepEqual(rows[0][area.el], [area.abnormal]);
    assert.ok(rows[0][Object.keys(rows[0]).find((k) => k !== area.el)], "the row keeps its location");
    // No other area changes.
    for (const other of GROUPED.filter((g) => g.id !== area.id)) assert.deepEqual(groupRows(schema, next, other.group, exam0), groupRows(schema, pcr, other.group, exam0));
    assert.deepEqual(getLeaf(schema, next, "eExam.04", exam0), ["3504021"]);
    // Exported: no Normal for that area next to the finding.
    const xml = buildEmsDataSetXml(schema, { agency: fixture.agency, reports: [{ uuid: fixture.uuid, data: { ...structuredClone(fixture.data), eExam: next.eExam } }] });
    const normal = NORMAL_FINDINGS.find((n) => n.id === area.id).code;
    assert.ok(!xml.includes(`<${area.el}>${normal}</${area.el}>`));
    assert.ok(xml.includes(`<${area.el}>${area.abnormal}</${area.el}>`));
  });
}

test("body diagram: a normal finding at a location keeps the whole-area Normal; other findings on that row stay", () => {
  const { pcr } = fillAllNormal(schema, {}, { now: NOW });
  const pulse = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "extremity:3515001", code: "3516061" }).pcr; // Pulse-Normal
  assert.equal(groupRows(schema, pulse, "eExam.ExtremityGroup", exam0).length, 2);
  // The crew added Motor Function-Normal to the whole-area row: only Normal goes when an injury is charted.
  let edited = setLeaf(schema, pcr, "eExam.16", ["3516049", "3516047"], { ...exam0, "eExam.ExtremityGroup": 0 });
  edited = addAnatomyFinding(schema, edited, { exam: 0, targetId: "extremity:3515001", code: DEFORMITY_EXT }).pcr;
  assert.deepEqual(groupRows(schema, edited, "eExam.ExtremityGroup", exam0), [{ "eExam.16": ["3516047"] }, { "eExam.15": "3515001", "eExam.16": [DEFORMITY_EXT] }]);
});

test("body diagram: an abnormal head, face, neck or pelvis finding replaces Normal in that list", () => {
  const { pcr } = fillAllNormal(schema, {}, { now: NOW });
  const next = setTargetFindings(schema, pcr, { exam: 0, targetId: "head", codes: ["3505033", LACERATION_HEAD] }).pcr;
  assert.deepEqual(getLeaf(schema, next, "eExam.05", exam0), [LACERATION_HEAD]);
  assert.deepEqual(getLeaf(schema, next, "eExam.06", exam0), ["3506035"]);
  assert.deepEqual(anatomyFindings(schema, next, 0).filter((f) => f.targetId === "head").map((f) => f.label), ["Laceration"]);
});

test("exam fields: a located row with an abnormal finding added by hand clears the whole-area Normal in every exam", () => {
  let { pcr } = fillAllNormal(schema, {}, { now: NOW });
  pcr = fillAllNormal(schema, pcr, { exam: 1, now: NOW }).pcr;
  // As the exam fields write it: a new lung row, location Left, finding Rales, in exam 2.
  const exam1 = { [ASSESSMENT_GROUP]: 1 };
  let typed = setLeaf(schema, pcr, "eExam.22", "3522001", { ...exam1, "eExam.LungGroup": 1 });
  typed = setLeaf(schema, typed, "eExam.23", [RALES], { ...exam1, "eExam.LungGroup": 1 });
  const next = reconcileAreaNormals(schema, typed);
  assert.deepEqual(groupRows(schema, next, "eExam.LungGroup", exam1), [{ "eExam.22": "3522001", "eExam.23": [RALES] }]);
  assert.deepEqual(groupRows(schema, next, "eExam.LungGroup", exam0), [{ "eExam.23": ["3523013"] }], "exam 1 is its own exam");
  // A location picked with no finding yet, or nothing abnormal: nothing changes.
  const started = setLeaf(schema, pcr, "eExam.22", "3522001", { ...exam0, "eExam.LungGroup": 1 });
  assert.equal(reconcileAreaNormals(schema, started), started);
  assert.equal(reconcileAreaNormals(schema, pcr), pcr);
});
