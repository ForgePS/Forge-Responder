// Patient weight in kilograms and pounds (src/lib/nemsis/weight.js): NEMSIS stores kilograms (eExam.01), pounds
// are worked out for entry and display.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { postCheck, sectionReadout, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { handoffSummary } from "../../src/lib/pcr/pcrHandoff.js";
import { KG_PER_LB, formatWeight, kgFromLb, lbFromKg, parseWeight, weightText } from "../../src/lib/nemsis/weight.js";

const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));

test("pounds and kilograms convert both ways, one decimal place", () => {
  assert.equal(KG_PER_LB, 0.45359237);
  assert.equal(kgFromLb("150"), "68");
  assert.equal(kgFromLb("200"), "90.7");
  assert.equal(kgFromLb(" 7.5 "), "3.4");
  assert.equal(lbFromKg("68"), "149.9");
  assert.equal(lbFromKg("90.7"), "200");
  assert.equal(lbFromKg("100"), "220.5");
  assert.equal(formatWeight(68.04), "68");
  assert.equal(formatWeight(68.46), "68.5");
  for (const bad of ["", "abc", "-5", "0", "1e3", "12kg", null, undefined]) {
    assert.equal(parseWeight(bad), null, String(bad));
    assert.equal(kgFromLb(bad), "");
    assert.equal(lbFromKg(bad), "");
  }
  assert.equal(parseWeight(".5"), 0.5);
  assert.equal(parseWeight("70."), 70);
});

test("kilograms worked out from pounds are valid NEMSIS weights", () => {
  for (const lb of ["1", "150", "180.5", "350", "2204"]) {
    const kg = kgFromLb(lb);
    const pcr = setLeaf(schema, structuredClone(fixture.data), "eExam.01", kg);
    const issues = postCheck(schema, pcr).issues.filter((i) => i.element === "eExam.01");
    assert.deepEqual(issues, [], `${lb} lb → ${kg} kg`);
  }
});

test("the weight shows in both units in the review readout and the handoff", () => {
  assert.equal(weightText("68"), "68 kg (149.9 lb)");
  assert.equal(weightText(""), "");
  assert.equal(weightText("Not Recorded"), "Not Recorded");
  const pcr = setLeaf(schema, structuredClone(fixture.data), "eExam.01", "90.7");
  const readout = JSON.stringify(sectionReadout(schema, pcr, "exam"));
  assert.ok(readout.includes('"values":["90.7 kg (200 lb)"]'), readout.slice(0, 300));
  assert.equal(handoffSummary(schema, { nemsis: pcr }).patient.weight, "90.7 kg (200 lb)");
  // Not recorded stays a not-value, without units.
  const nv = setLeaf(schema, structuredClone(fixture.data), "eExam.01", { NV: "7701003" });
  const nvReadout = sectionReadout(schema, nv, "exam").find((i) => i.el === "eExam.01");
  assert.ok(nvReadout && !nvReadout.values.join(" ").includes("lb"));
});
