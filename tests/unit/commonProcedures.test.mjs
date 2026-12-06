// Common procedures: the department's drop-down on the Procedures step (settings/emsForm.commonProcedures).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import {
  MAX_COMMON_PROCEDURES,
  STARTER_PROCEDURES,
  addCommonProcedure,
  commonProcedureOptions,
  isSnomedCode,
  normalizeCommonProcedures,
  procedureCodeHint,
} from "../../src/lib/pcr/commonProcedures.js";
import { NEMSIS_PROCEDURES, PROCEDURE_EL, PROCEDURE_GROUP, nemsisProcedure, procedureLabel, searchProcedures } from "../../src/lib/nemsis/procedureList.js";
import { normalizePcrForm } from "../../src/lib/pcr/pcrForm.js";
import { addGroupRow, fieldInput, getValue, groupRows, pcrXml, postCheck } from "../../src/lib/nemsis/pcrModel.js";

const require = createRequire(import.meta.url);
const { runNemsisSchematron } = require("../../functions/lib/nemsis/schematron.js");

const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const NOW = "2026-11-15T14:21:00-06:00";

test("the NEMSIS procedure list: unique SNOMED codes, each with a name and category", () => {
  assert.equal(NEMSIS_PROCEDURES.length, 115);
  assert.equal(new Set(NEMSIS_PROCEDURES.map((p) => p.code)).size, NEMSIS_PROCEDURES.length);
  for (const p of NEMSIS_PROCEDURES) {
    assert.ok(isSnomedCode(p.code), p.code);
    assert.ok(p.label && p.category, p.code);
  }
  // eProcedures.03 is a NEMSIS "snomed" integer field (100000 and up).
  assert.equal(fieldInput(schema, PROCEDURE_EL).kind, "number");
});

test("procedure names and search", () => {
  assert.equal(procedureLabel("268400002"), "12 lead electrocardiogram");
  assert.equal(procedureLabel("123456789"), "SNOMED 123456789");
  assert.equal(procedureLabel(""), "");
  assert.equal(nemsisProcedure("nope"), null);
  assert.deepEqual(searchProcedures("tourniquet").map((p) => p.code), ["20655006"]);
  assert.ok(searchProcedures("airway insertion").some((p) => p.code === "7443007"));
  assert.ok(searchProcedures("430824005").some((p) => p.label === "Intraosseous cannulation"));
  assert.equal(searchProcedures("  ").length, NEMSIS_PROCEDURES.length);
});

test("the starter list: everyday procedures, every code on the NEMSIS list", () => {
  assert.ok(STARTER_PROCEDURES.length >= 15);
  assert.equal(new Set(STARTER_PROCEDURES.map((p) => p.code)).size, STARTER_PROCEDURES.length);
  for (const p of STARTER_PROCEDURES) assert.ok(nemsisProcedure(p.code), `${p.label} (${p.code}) is on the NEMSIS list`);
  const labels = STARTER_PROCEDURES.map((p) => p.label);
  for (const name of ["IV access", "IO access", "12-lead ECG", "CPR", "Tourniquet", "Blood glucose check", "Oxygen", "Suction", "Endotracheal intubation"]) {
    assert.ok(labels.includes(name), name);
  }
});

test("a department that never saved a list gets the starter list; a saved empty list means none", () => {
  assert.deepEqual(normalizeCommonProcedures(undefined), STARTER_PROCEDURES.map((p) => ({ ...p })));
  assert.deepEqual(normalizePcrForm(null).commonProcedures, STARTER_PROCEDURES.map((p) => ({ ...p })));
  assert.deepEqual(normalizePcrForm({ commonProcedures: [] }).commonProcedures, []);
  // The starter list isn't shared: changing one department's copy doesn't change it.
  const copy = normalizeCommonProcedures(null);
  copy[0].label = "Changed";
  assert.equal(STARTER_PROCEDURES[0].label, "IV access");
});

test("a saved list is cleaned: SNOMED codes only, no repeats, trimmed names, a limit", () => {
  const out = normalizeCommonProcedures([
    { code: " 392230005 ", label: "  Peripheral IV  " },
    { code: "392230005", label: "again" },
    "57485005",
    { code: "abc" },
    { code: "12345" },
    { code: "0123456" },
    null,
    { code: "20655006", label: "x".repeat(200) },
    { code: "999999999", label: "" },
  ]);
  assert.deepEqual(out, [
    { code: "392230005", label: "Peripheral IV" },
    { code: "57485005" },
    { code: "20655006", label: "x".repeat(60) },
    { code: "999999999" },
  ]);
  const many = NEMSIS_PROCEDURES.map((p) => ({ code: p.code }));
  assert.equal(normalizeCommonProcedures(many).length, MAX_COMMON_PROCEDURES);
  // Saved with the rest of the form settings.
  const form = normalizePcrForm({ aiNarrative: true, commonProcedures: [{ code: "89666000", label: "CPR" }] });
  assert.deepEqual(form.commonProcedures, [{ code: "89666000", label: "CPR" }]);
  assert.deepEqual(normalizePcrForm(form), form);
});

test("drop-down choices use the department's name, else the NEMSIS name", () => {
  assert.deepEqual(commonProcedureOptions([{ code: "89666000", label: "CPR" }, { code: "57485005" }]), [
    { code: "89666000", label: "CPR", nemsisLabel: "Cardiopulmonary resuscitation" },
    { code: "57485005", label: "Oxygen therapy", nemsisLabel: "Oxygen therapy" },
  ]);
  assert.deepEqual(commonProcedureOptions(undefined), []);
  assert.equal(procedureCodeHint("89666000", [{ code: "89666000", label: "CPR" }]), "CPR (Cardiopulmonary resuscitation)");
  assert.equal(procedureCodeHint("57485005", []), "Oxygen therapy");
  assert.equal(procedureCodeHint("123456789", []), "Not on the NEMSIS procedure list");
  assert.equal(procedureCodeHint("", []), "");
});

test("picking a common procedure adds a row timed now with eProcedures.03 filled in", () => {
  const first = addCommonProcedure(schema, {}, "392230005", { now: NOW });
  assert.equal(first.index, 0);
  assert.equal(getValue(schema, first.pcr, PROCEDURE_EL, { [PROCEDURE_GROUP]: 0 }), "392230005");
  assert.equal(getValue(schema, first.pcr, "eProcedures.01", { [PROCEDURE_GROUP]: 0 }), NOW);

  const second = addCommonProcedure(schema, first.pcr, "268400002", { now: NOW });
  assert.equal(second.index, 1);
  assert.equal(groupRows(schema, second.pcr, PROCEDURE_GROUP).length, 2);
  assert.equal(groupRows(schema, first.pcr, PROCEDURE_GROUP).length, 1, "the report passed in isn't changed");

  // A blank row ("Add procedure" was just pressed) is filled rather than left behind; its time is kept.
  const blank = addGroupRow(schema, second.pcr, PROCEDURE_GROUP, { "eProcedures.01": "2026-11-15T14:18:00-06:00" }).pcr;
  const filled = addCommonProcedure(schema, blank, "57485005", { now: NOW });
  assert.equal(filled.index, 2);
  assert.equal(groupRows(schema, filled.pcr, PROCEDURE_GROUP).length, 3);
  assert.equal(getValue(schema, filled.pcr, PROCEDURE_EL, { [PROCEDURE_GROUP]: 2 }), "57485005");
  assert.equal(getValue(schema, filled.pcr, "eProcedures.01", { [PROCEDURE_GROUP]: 2 }), "2026-11-15T14:18:00-06:00");

  // Not a SNOMED id: nothing changes.
  const refused = addCommonProcedure(schema, first.pcr, "IV", { now: NOW });
  assert.equal(refused.index, -1);
  assert.equal(refused.pcr, first.pcr);
});

test("a report with every starter procedure added still passes NEMSIS checks and the national Schematron", async () => {
  let pcr = { ...fixture.data, attrs: { UUID: fixture.uuid } };
  for (const p of STARTER_PROCEDURES) pcr = addCommonProcedure(schema, pcr, p.code, { now: NOW }).pcr;
  assert.equal(groupRows(schema, pcr, PROCEDURE_GROUP).length, 1 + STARTER_PROCEDURES.length);
  const check = postCheck(schema, pcr, { now: Date.parse("2026-11-17T00:00:00Z") });
  assert.deepEqual(check.blocking, []);
  const xml = pcrXml(schema, { agency: fixture.agency, uuid: fixture.uuid, pcr });
  for (const p of STARTER_PROCEDURES) assert.ok(xml.includes(`<eProcedures.03>${p.code}</eProcedures.03>`), p.code);
  const result = await runNemsisSchematron(xml);
  assert.equal(result.errorCount, 0);
});

test("crews see procedure names, never SNOMED codes", async () => {
  const { procedureDisplayName, procedureCodeForName, procedureCodeHint } = await import("../../src/lib/pcr/commonProcedures.js");
  const own = [{ code: "20655006", label: "TQ" }];
  assert.equal(procedureDisplayName("20655006", own), "TQ");
  assert.equal(procedureDisplayName("20655006", []), "Application of tourniquet");
  assert.equal(procedureDisplayName("999999999", []), "");
  assert.equal(procedureDisplayName("", []), "");
  assert.doesNotMatch(procedureCodeHint("20655006", own), /\d{6,}/);
  // A typed or picked name goes back to its code.
  assert.equal(procedureCodeForName("tq", own), "20655006");
  assert.equal(procedureCodeForName("  application  of TOURNIQUET ", []), "20655006");
  assert.equal(procedureCodeForName("20655006", []), "20655006");
  assert.equal(procedureCodeForName("appl", []), "");
  assert.equal(procedureCodeForName("", own), "");
});

test("the procedure fields don't show SNOMED codes to crews", () => {
  const rms = fs.readFileSync(path.join(ROOT, "src/components/pcr/PcrFields.jsx"), "utf8");
  const field = fs.readFileSync(path.join(ROOT, "src/field/screens/PcrFormScreen.jsx"), "utf8");
  for (const src of [rms, field]) {
    assert.doesNotMatch(src, /type a SNOMED code/);
    assert.doesNotMatch(src, /`SNOMED \$\{/);
  }
  assert.doesNotMatch(field, /detail: `\$\{p\.category\} · \$\{p\.code\}`/);
});

test("a name two procedures share still gives one code for each", async () => {
  const { procedureNameOptions, procedureDisplayName, procedureCodeForName } = await import("../../src/lib/pcr/commonProcedures.js");
  // Two department procedures with the same name, and a department name that is another code's NEMSIS name.
  const list = [
    { code: "20655006", label: "Bleeding" },
    { code: "447686008", label: "Bleeding" },
    { code: "26906007", label: "Application of tourniquet" },
  ];
  const names = procedureNameOptions(list);
  const labels = names.map((n) => n.label.toLowerCase());
  assert.equal(new Set(labels).size, labels.length, "every name is unique");
  assert.equal(new Set(names.map((n) => n.code)).size, names.length, "every code appears once");
  for (const code of ["20655006", "447686008", "26906007"]) {
    const name = procedureDisplayName(code, list);
    assert.ok(name);
    assert.equal(procedureCodeForName(name, list), code, `${name} maps back to ${code}`);
  }
  assert.equal(procedureDisplayName("20655006", list), "Bleeding (Application of tourniquet)");
  assert.equal(procedureCodeForName("Bleeding", list), "");
  // A unique department name stays as the department wrote it.
  assert.equal(procedureDisplayName("20655006", [{ code: "20655006", label: "TQ" }]), "TQ");
});
