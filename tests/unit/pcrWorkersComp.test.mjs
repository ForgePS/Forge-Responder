// Workers' compensation and employee information on a patient care report (src/lib/pcr/pcrWorkersComp.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { addGroupRow, fieldInput, getValue, groupRows, postCheck, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { pcrPrintHtml } from "../../src/lib/nemsis/pcrPrint.js";
import { nemsisPhone } from "../../src/lib/nemsis/phone.js";
import { documentationSuggestions } from "../../src/lib/pcr/pcrQuality.js";
import { pcrBase, pcrDeviceData, pcrMergePaths } from "../../src/field/fieldPcr.js";
import {
  CARRIER_FIELDS,
  EMPLOYEE,
  EMPLOYEE_FIELDS,
  EMPLOYER_FIELDS,
  INSURANCE_GROUP,
  PRIMARY,
  SECONDARY,
  WORKERS_COMP_PAYMENT,
  WORK_RELATED_YES,
  billWorkersCompFirst,
  cleanWorkersComp,
  ensureWorkersCompRow,
  removeInsuranceRow,
  removeWorkersCompInsurance,
  setWorkersCompInsurance,
  withWorkersCompNote,
  workersCompGaps,
  workersCompNoteRows,
  workersCompRowIndex,
  workersCompState,
} from "../../src/lib/pcr/pcrWorkersComp.js";

const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const base = fixture.data;
const at = (i) => ({ [INSURANCE_GROUP]: i });

test("every field in the card is a real NEMSIS field", () => {
  for (const { el } of [...EMPLOYEE_FIELDS, ...EMPLOYER_FIELDS, ...CARRIER_FIELDS]) assert.ok(schema.node("EMSDataSet", el), el);
});

test("the workers' comp row is added once, with the patient as the insured's employee, and remembered", () => {
  assert.equal(workersCompRowIndex(schema, base, {}), -1);
  const { pcr, notes, index } = ensureWorkersCompRow(schema, base, {});
  assert.equal(getValue(schema, pcr, "ePayment.22", at(index)), EMPLOYEE);
  assert.equal(notes.carrierRow, index);
  assert.equal(ensureWorkersCompRow(schema, pcr, notes).pcr, pcr, "an existing row is reused");
  const named = setWorkersCompInsurance(schema, pcr, notes, "ePayment.10", "State Fund");
  assert.equal(groupRows(schema, named.pcr, INSURANCE_GROUP).length, groupRows(schema, pcr, INSURANCE_GROUP).length);
  assert.equal(getValue(schema, named.pcr, "ePayment.10", at(index)), "State Fund");
});

test("an ordinary insurance row with relationship Employee is never taken as the workers' comp row", () => {
  const ordinary = addGroupRow(schema, base, INSURANCE_GROUP, { "ePayment.10": "Employer Health Plan", "ePayment.22": EMPLOYEE }).pcr;
  assert.equal(workersCompRowIndex(schema, ordinary, {}), -1);
  const next = setWorkersCompInsurance(schema, ordinary, {}, "ePayment.10", "State Fund");
  assert.equal(groupRows(schema, next.pcr, INSURANCE_GROUP).length, 2, "a separate row is added");
  assert.equal(getValue(schema, next.pcr, "ePayment.10", at(0)), "Employer Health Plan", "the existing payer is untouched");
  assert.equal(next.notes.carrierRow, 1);
  // A pointer at a row that no longer says Employee is ignored.
  const changed = setLeaf(schema, next.pcr, "ePayment.22", "2622001", at(1));
  assert.equal(workersCompRowIndex(schema, changed, next.notes), -1);
  assert.equal(workersCompRowIndex(schema, next.pcr, { carrierRow: 9 }), -1);
});

test("removing another insurance row keeps the pointer on the workers' comp row", () => {
  let pcr = addGroupRow(schema, base, INSURANCE_GROUP, { "ePayment.10": "Blue Plan" }).pcr;
  let notes = {};
  ({ pcr, notes } = setWorkersCompInsurance(schema, pcr, notes, "ePayment.10", "State Fund"));
  pcr = addGroupRow(schema, pcr, INSURANCE_GROUP, { "ePayment.10": "Third Plan" }).pcr;
  assert.equal(notes.carrierRow, 1);
  const after = removeInsuranceRow(schema, pcr, notes, 0);
  assert.equal(after.notes.carrierRow, 0);
  assert.equal(getValue(schema, after.pcr, "ePayment.10", at(workersCompRowIndex(schema, after.pcr, after.notes))), "State Fund");
  const later = removeInsuranceRow(schema, pcr, notes, 2);
  assert.equal(later.notes.carrierRow, 1);
  const itself = removeInsuranceRow(schema, pcr, notes, 1);
  assert.equal("carrierRow" in itself.notes, false);
});

test("billing workers' comp first sets the payment method and leaves one primary payer", () => {
  const pcr0 = addGroupRow(schema, base, INSURANCE_GROUP, { "ePayment.10": "Blue Plan", "ePayment.11": PRIMARY }).pcr;
  const { pcr, notes } = billWorkersCompFirst(schema, pcr0, {});
  const wc = workersCompRowIndex(schema, pcr, notes);
  assert.equal(getValue(schema, pcr, "ePayment.01"), WORKERS_COMP_PAYMENT);
  assert.equal(getValue(schema, pcr, "ePayment.57"), "WC");
  assert.equal(getValue(schema, pcr, "ePayment.11", at(wc)), PRIMARY);
  const other = groupRows(schema, pcr, INSURANCE_GROUP).findIndex((_, i) => i !== wc);
  assert.equal(getValue(schema, pcr, "ePayment.11", at(other)), SECONDARY);
  assert.equal(workersCompState(schema, pcr, notes).billedFirst, true);
});

test("the workers' comp insurance can be removed again, keeping the employee information", () => {
  const work = setLeaf(schema, base, "eSituation.14", "9922001");
  let { pcr, notes } = billWorkersCompFirst(schema, work, { employeeId: "E-1", supervisorName: "Dana", claimNumber: "C-1", adjusterPhone: "512-555-0199" });
  ({ pcr, notes } = setWorkersCompInsurance(schema, pcr, notes, "ePayment.10", "State Fund"));
  assert.equal(workersCompState(schema, pcr, notes).removable, true);
  const undone = removeWorkersCompInsurance(schema, pcr, notes);
  assert.equal(groupRows(schema, undone.pcr, INSURANCE_GROUP).length, 0);
  assert.equal(getValue(schema, undone.pcr, "ePayment.01"), undefined);
  assert.equal(getValue(schema, undone.pcr, "ePayment.57"), undefined);
  assert.deepEqual(undone.notes, { employeeId: "E-1", supervisorName: "Dana" });
  const state = workersCompState(schema, undone.pcr, { employeeId: "E-1" });
  assert.equal(state.removable, false);
  assert.equal(state.open, false, "work-related is No and only employee details are left, so the card closes");
});

test("the claim, carrier and contacts open for a work-related injury or when any is filled in", () => {
  assert.equal(workersCompState(schema, base, {}).open, false);
  assert.equal(workersCompState(schema, setLeaf(schema, base, "eSituation.14", WORK_RELATED_YES), {}).open, true);
  assert.equal(workersCompState(schema, base, { claimNumber: "C-1" }).open, true);
  const row = ensureWorkersCompRow(schema, base, {});
  assert.equal(workersCompState(schema, row.pcr, row.notes).open, true);
  assert.equal(workersCompState(schema, base, { claimNumber: "   " }).open, false);
  assert.equal(workersCompState(schema, base, { employeeId: "E-1" }).open, false);
});

test("notes keep what's typed (spaces included), drop blanks and unknown keys, and are cleaned for printing", () => {
  let notes = withWorkersCompNote({}, "adjusterName", "Pat ");
  assert.deepEqual(notes, { adjusterName: "Pat " });
  notes = withWorkersCompNote(notes, "adjusterName", "Pat Lee");
  notes = withWorkersCompNote(notes, "claimNumber", "x".repeat(100));
  assert.equal(notes.claimNumber.length, 40);
  notes = withWorkersCompNote(notes, "bogus", "nope");
  assert.equal(notes.bogus, undefined);
  notes = withWorkersCompNote(notes, "claimNumber", "  ");
  assert.equal("claimNumber" in notes, false);
  assert.deepEqual(cleanWorkersComp({ adjusterName: " Pat Lee ", other: "x" }), { adjusterName: "Pat Lee" });
  assert.deepEqual(workersCompNoteRows({ injuryAt: "2026-12-03T09:15", adjusterPhone: "555-0100" }), [
    { label: "Date and time of injury", value: "2026-12-03 09:15" },
    { label: "Adjuster phone", value: "555-0100" },
  ]);
});

test("a work-related injury without an employer or carrier gets billing suggestions", () => {
  const work = setLeaf(schema, base, "eSituation.14", WORK_RELATED_YES);
  assert.deepEqual(workersCompGaps(schema, base, {}), []);
  assert.deepEqual(workersCompGaps(schema, work, {}).map((g) => g.code), ["work-related-no-employer", "work-related-no-carrier"]);
  const ids = documentationSuggestions(schema, work).map((s) => s.code);
  assert.ok(ids.includes("work-related-no-employer") && ids.includes("work-related-no-carrier"));
  const done = setWorkersCompInsurance(schema, setLeaf(schema, work, "ePayment.33", "Acme Steel"), {}, "ePayment.10", "State Fund");
  assert.deepEqual(workersCompGaps(schema, done.pcr, done.notes), []);
  assert.ok(!documentationSuggestions(schema, done.pcr, { workersComp: done.notes }).some((x) => x.code.startsWith("work-related")));
});

test("the NEMSIS part stays valid and the notes are printed, not exported", () => {
  let pcr = setLeaf(schema, base, "eSituation.14", WORK_RELATED_YES);
  pcr = setLeaf(schema, pcr, "ePayment.33", "Acme Steel");
  pcr = setLeaf(schema, pcr, "ePayment.39", nemsisPhone("(512) 555-0123"));
  let notes = {};
  ({ pcr, notes } = setWorkersCompInsurance(schema, pcr, notes, "ePayment.10", "State Fund"));
  ({ pcr, notes } = billWorkersCompFirst(schema, pcr, notes));
  const before = postCheck(schema, base).blocking.length;
  assert.equal(postCheck(schema, pcr).blocking.length, before, "no new NEMSIS errors");
  const html = pcrPrintHtml(schema, { number: "P-1", nemsis: pcr, workersComp: { claimNumber: "WC-<9>", adjusterName: "Pat Lee" } });
  assert.match(html, /<h2>Workers' compensation<\/h2>/);
  assert.match(html, /Claim number<\/dt><dd>WC-&lt;9&gt;/);
  assert.match(html, /Acme Steel/);
  assert.ok(!pcrPrintHtml(schema, { number: "P-1", nemsis: pcr }).includes("<h2>Workers' compensation</h2>"));
});

test("FORGE FIELD syncs and merges report.workersComp", () => {
  assert.ok(pcrMergePaths(schema).includes("workersComp"));
  const doc = { id: "p1", status: "draft", nemsis: {}, workersComp: { claimNumber: "C-1" } };
  assert.deepEqual(pcrBase(doc).workersComp, { claimNumber: "C-1" });
  assert.deepEqual(pcrDeviceData(doc).workersComp, { claimNumber: "C-1" });
  assert.deepEqual(pcrDeviceData({ id: "p2" }).workersComp, {});
});

test("phone numbers are put in NEMSIS form as they're typed", () => {
  assert.equal(nemsisPhone("(512) 555-0123"), "512-555-0123");
  assert.equal(nemsisPhone("1 512.555.0123"), "512-555-0123");
  assert.equal(nemsisPhone("5125550123"), "512-555-0123");
  assert.equal(nemsisPhone("512-55"), "512-55", "left alone while typing");
  assert.equal(nemsisPhone("+44 20 7946 0958"), "+44 20 7946 0958");
  assert.equal(fieldInput(schema, "ePayment.39").phone, true);
  assert.equal(fieldInput(schema, "ePayment.59").phone, true);
  assert.equal(fieldInput(schema, "ePayment.33").phone, undefined);
  const ok = setLeaf(schema, base, "ePayment.39", nemsisPhone("(512) 555-0123"));
  assert.ok(!postCheck(schema, ok).blocking.some((i) => i.path.endsWith("ePayment.39")));
});

test("attribute choices have readable names for every coded attribute NEMSIS uses", async () => {
  const { ATTRIBUTE_NAMES, attributeCodeLabel } = await import("../../src/lib/nemsis/pcrModel.js");
  const attrs = fieldInput(schema, "ePayment.39").attrs.filter((a) => a.codes?.length);
  assert.deepEqual(attrs.map((a) => ATTRIBUTE_NAMES[a.n]), ["Phone type"]);
  assert.deepEqual(attrs[0].codes.map(attributeCodeLabel), ["Fax", "Home", "Mobile", "Pager", "Work"]);
  for (const el of ["ePatient.19", "eInjury.22", "eVitals.16"]) {
    for (const a of fieldInput(schema, el).attrs.filter((x) => x.codes?.length)) {
      assert.ok(ATTRIBUTE_NAMES[a.n], `${el} ${a.n}`);
      for (const code of a.codes) assert.notEqual(attributeCodeLabel(code), String(code), `${el} ${code}`);
    }
  }
});
