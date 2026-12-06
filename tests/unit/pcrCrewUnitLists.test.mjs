// Department crew members, units and devices: the report's crew, unit and device drop-downs
// (settings/emsForm.crewMembers / .units / .devices) and the FORGE FIELD shift that fills new reports.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import {
  CREW_FIELDS,
  CREW_LEVELS,
  CREW_LEVEL_ORDER,
  DEVICE_FIELDS,
  MAX_UNITS,
  UNIT_CAPABILITIES,
  UNIT_CAPABILITY_ORDER,
  UNIT_FIELDS,
  applyCrewMember,
  applyDevice,
  applyShiftExtras,
  applyUnit,
  callSignOptions,
  clearListedValue,
  crewFromPersonnel,
  crewLevelFromCredential,
  crewMemberId,
  entryErrors,
  isShiftActive,
  listOptions,
  listProblems,
  listsFromDem,
  matchedCallSign,
  matchedCrewMember,
  matchedDevice,
  matchedUnit,
  mergeList,
  newShift,
  normalizeCrewMembers,
  normalizeDevices,
  normalizeUnits,
  resolveShift,
  shiftReportInput,
  shiftSummary,
  unitCallSign,
  unitsFromApparatus,
  unitFieldWriter,
} from "../../src/lib/pcr/crewUnitLists.js";
import { normalizePcrForm } from "../../src/lib/pcr/pcrForm.js";
import { addGroupRow, fieldInput, getValue, newPcr, pcrXml, postCheck, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { importNemsisTree } from "../../src/lib/nemsis/xmlImport.js";

const require = createRequire(import.meta.url);
const { runNemsisSchematron } = require("../../functions/lib/nemsis/schematron.js");

const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const basePcr = () => ({ ...fixture.data, attrs: { UUID: fixture.uuid } });

const SMITH = { id: "smith", name: "Dana Smith", memberId: "P12345", level: "9925007" };
const JONES = { id: "jones", name: "Lee Jones", level: "9925005" };
const MEDIC1 = { id: "medic-1", number: "1401", callSign: "Medic 1", capability: "2207015" };
const ENGINE = { id: "engine-2", number: "E2", capability: "2207021" };
const MONITOR = { id: "monitor-2", name: "Monitor 2", serial: "LP15-0042", manufacturer: "Stryker" };

test("crew levels and unit capabilities follow the NEMSIS 3.5.1 code lists; the fields exist", () => {
  for (const [el, labels, order] of [["eCrew.02", CREW_LEVELS, CREW_LEVEL_ORDER], ["eResponse.07", UNIT_CAPABILITIES, UNIT_CAPABILITY_ORDER]]) {
    assert.deepEqual([...order].sort(), Object.keys(labels).sort(), el);
    const fromSchema = Object.keys(schema.enumerations?.EMSDataSet?.[el] || {});
    if (fromSchema.length) assert.deepEqual([...order].sort(), fromSchema.sort(), el);
    for (const code of order) assert.equal(labels[code], schema.codeLabel(el, code, "EMSDataSet"), `${el} ${code}`);
  }
  for (const el of [...Object.values(CREW_FIELDS), ...Object.values(UNIT_FIELDS), ...Object.values(DEVICE_FIELDS)]) assert.ok(fieldInput(schema, el), el);
});

test("lists are cleaned when saved: bad values, repeats and junk dropped; never saved = none", () => {
  assert.deepEqual(normalizePcrForm(null).crewMembers, []);
  assert.deepEqual(normalizePcrForm(null).units, []);
  assert.deepEqual(normalizePcrForm(null).devices, []);
  const form = normalizePcrForm({ crewMembers: [SMITH, JONES], units: [MEDIC1, ENGINE], devices: [MONITOR] });
  assert.deepEqual(form.crewMembers, [SMITH, JONES]);
  assert.deepEqual(form.units, [MEDIC1, ENGINE]);
  assert.deepEqual(form.devices, [MONITOR]);
  assert.deepEqual(normalizePcrForm(form), form);

  assert.deepEqual(normalizeCrewMembers([
    { name: "  Dana   Smith ", memberId: "P12345", level: "9925007" },
    { name: "dana smith" }, // same name
    { name: "Pat Lee", memberId: "P12345" }, // same ID
    { name: "X" }, // too short
    { name: "Sam Ray", memberId: "1", level: "bogus", extra: "kept out" },
    "junk",
  ]), [
    { id: "dana-smith", name: "Dana Smith", memberId: "P12345", level: "9925007" },
    { id: "sam-ray", name: "Sam Ray" },
  ]);
  assert.deepEqual(normalizeUnits([{ number: " 1401 ", callSign: "Medic 1", capability: "2207015" }, { number: "1401" }, { number: "" }, { number: "M2", capability: "999" }]), [
    { id: "1401", number: "1401", callSign: "Medic 1", capability: "2207015" },
    { id: "m2", number: "M2" },
  ]);
  assert.deepEqual(normalizeDevices([{ name: "Monitor 2", serial: "LP15-0042" }, { name: "Monitor 3", serial: "lp15-0042" }, { name: "AED", serial: "" }]), [
    { id: "monitor-2", name: "Monitor 2", serial: "LP15-0042" },
  ]);
  assert.equal(normalizeUnits(Array.from({ length: MAX_UNITS + 5 }, (_, i) => ({ number: `U${i}` }))).length, MAX_UNITS);
  assert.deepEqual(normalizeUnits("nope"), []);
});

test("problems are shown before saving, repeats included", () => {
  assert.deepEqual(entryErrors("crew", SMITH), {});
  assert.ok(entryErrors("crew", { name: "A" }).name);
  assert.ok(entryErrors("crew", { name: "Al Bo", memberId: "1" }).memberId);
  assert.ok(entryErrors("units", { number: "" }).number);
  assert.ok(entryErrors("devices", { name: "AED" }).serial);
  const problems = listProblems("crew", [SMITH, { ...JONES, memberId: "p12345" }, { name: "dana smith" }]);
  assert.deepEqual(problems.map((p) => [p.index, Object.keys(p.errors)]), [[1, ["memberId"]], [2, ["name"]]]);
  assert.deepEqual(listProblems("units", [MEDIC1, ENGINE]), []);
  assert.equal(listProblems("units", Array.from({ length: MAX_UNITS + 1 }, (_, i) => ({ number: `U${i}` }))).at(-1).errors.list, `At most ${MAX_UNITS} units.`);
});

test("choices show names, levels and call signs", () => {
  assert.deepEqual(listOptions("crew", [SMITH, JONES]), [
    { value: "smith", label: "Dana Smith", detail: "Paramedic · ID P12345" },
    { value: "jones", label: "Lee Jones", detail: "Emergency Medical Technician (EMT)" },
  ]);
  assert.deepEqual(listOptions("units", [MEDIC1, ENGINE]), [
    { value: "medic-1", label: "1401", detail: "Call sign Medic 1 · Ground Transport (ALS Equipped)" },
    { value: "engine-2", label: "E2", detail: "Non-Transport-Medical Treatment (ALS Equipped)" },
  ]);
  assert.deepEqual(listOptions("devices", [MONITOR]), [{ value: "monitor-2", label: "Monitor 2", detail: "Stryker · Serial LP15-0042" }]);
  assert.deepEqual(callSignOptions([MEDIC1, ENGINE, { number: "1402", callSign: "medic 1" }]).map((o) => o.value), ["Medic 1", "E2"]);
  assert.equal(unitCallSign(ENGINE), "E2");
  assert.equal(crewMemberId(JONES), "Lee Jones");
});

test("picking a unit, crew members and a monitor fills the report; it exports and passes national Schematron", async () => {
  let pcr = applyUnit(schema, basePcr(), MEDIC1);
  assert.equal(getValue(schema, pcr, "eResponse.13"), "1401");
  assert.equal(getValue(schema, pcr, "eResponse.14"), "Medic 1");
  assert.equal(getValue(schema, pcr, "eResponse.07"), "2207015");
  assert.equal(matchedUnit(schema, pcr, [ENGINE, MEDIC1]), MEDIC1);
  assert.equal(matchedCallSign(schema, setLeaf(schema, pcr, "eResponse.14", "MEDIC 1"), [MEDIC1]), "Medic 1");

  const row0 = { "eCrew.CrewGroup": 0 };
  const row1 = { "eCrew.CrewGroup": 1 };
  pcr = applyCrewMember(schema, pcr, SMITH, row0);
  pcr = applyCrewMember(schema, pcr, JONES, row1);
  assert.equal(getValue(schema, pcr, "eCrew.01", row0), "P12345");
  assert.equal(getValue(schema, pcr, "eCrew.02", row1), "9925005");
  assert.equal(getValue(schema, pcr, "eCrew.01", row1), "Lee Jones");
  assert.deepEqual(getValue(schema, pcr, "eCrew.03", row0), ["2403011", "2403013"], "the response role stays as charted");
  assert.equal(matchedCrewMember(schema, pcr, [SMITH, JONES], row1), JONES);

  ({ pcr } = addGroupRow(schema, pcr, "eDevice.DeviceGroup"));
  const dev = { "eDevice.DeviceGroup": 0 };
  pcr = setLeaf(schema, pcr, "eDevice.02", "2026-11-17T08:20:00-06:00", dev);
  pcr = applyDevice(schema, pcr, MONITOR, dev);
  assert.equal(getValue(schema, pcr, "eDevice.01", dev), "LP15-0042");
  assert.equal(matchedDevice(schema, pcr, [MONITOR], dev), MONITOR);

  const check = postCheck(schema, pcr, { now: Date.parse("2026-11-17T12:00:00Z") });
  assert.deepEqual(check.blocking, []);
  const xml = pcrXml(schema, { agency: fixture.agency, uuid: fixture.uuid, pcr });
  for (const piece of ["<eResponse.13>1401</eResponse.13>", "<eResponse.14>Medic 1</eResponse.14>", "<eCrew.01>P12345</eCrew.01>", "<eCrew.01>Lee Jones</eCrew.01>", "<eDevice.01>LP15-0042</eDevice.01>"]) {
    assert.ok(xml.includes(piece), piece);
  }
  const result = await runNemsisSchematron(xml);
  assert.equal(result.errorCount, 0);
});

test("a unit without a capability leaves the charted one; Other clears only that field", () => {
  let pcr = applyUnit(schema, basePcr(), { id: "u", number: "M9" });
  assert.equal(getValue(schema, pcr, "eResponse.07"), "2207015");
  assert.equal(getValue(schema, pcr, "eResponse.14"), "M9");
  pcr = clearListedValue(schema, pcr, "eResponse.13");
  assert.equal(getValue(schema, pcr, "eResponse.13"), undefined);
  assert.equal(getValue(schema, pcr, "eResponse.14"), "M9");
  assert.equal(matchedUnit(schema, pcr, [MEDIC1]), null);
  assert.equal(applyUnit(schema, pcr, null), pcr);
  assert.equal(applyCrewMember(schema, pcr, { name: "" }), pcr);
});

test("the report's unit follows a typed (unlisted) call sign or unit number, not only a pick", () => {
  let report = { unit: "Medic 1", nemsis: applyUnit(schema, basePcr(), MEDIC1) };
  const update = (fn) => { report = { ...report, ...fn(report) }; };
  const write = unitFieldWriter(schema, update);
  write((nemsis) => setLeaf(schema, nemsis, "eResponse.14", "Rescue 7"));
  assert.equal(report.unit, "Rescue 7");
  assert.equal(getValue(schema, report.nemsis, "eResponse.14"), "Rescue 7");
  write((nemsis) => setLeaf(schema, nemsis, "eResponse.14", undefined));
  assert.equal(report.unit, "1401", "falls back to the unit number");
});

test("today's shift fills a new report's unit, capability and crew; unlisted picks are dropped", () => {
  const lists = { crewMembers: [SMITH, JONES], units: [MEDIC1], devices: [MONITOR] };
  const now = Date.parse("2026-12-06T12:00:00Z");
  const shift = newShift({ unitId: "medic-1", crewIds: ["smith", "jones", "smith", "gone"], deviceId: "monitor-2" }, now);
  assert.deepEqual(shift.crewIds, ["smith", "jones", "gone"]);
  assert.ok(isShiftActive(shift, now + 23 * 3_600_000));
  assert.ok(!isShiftActive(shift, now + 25 * 3_600_000));
  assert.ok(!isShiftActive(null));

  const resolved = resolveShift(shift, lists);
  assert.deepEqual(resolved.crew, [SMITH, JONES]);
  assert.equal(shiftSummary(resolved), "Medic 1 · 2 crew · Monitor 2");
  assert.equal(shiftSummary(resolveShift({}, lists)), "");

  const input = shiftReportInput(resolved);
  assert.deepEqual(input, { unit: { vehicleNumber: "1401", callSign: "Medic 1" }, crew: [{ id: "P12345", level: "9925007" }, { id: "Lee Jones", level: "9925005" }] });
  let pcr = newPcr(schema, { uuid: "u-1", number: "PCR-1", agency: { number: "TEST001" }, ...input });
  pcr = applyShiftExtras(schema, pcr, resolved);
  assert.equal(getValue(schema, pcr, "eResponse.13"), "1401");
  assert.equal(getValue(schema, pcr, "eResponse.07"), "2207015");
  assert.equal(getValue(schema, pcr, "eCrew.01", { "eCrew.CrewGroup": 1 }), "Lee Jones");
  assert.deepEqual(shiftReportInput(resolveShift(null, lists)), {});
});

test("DEM personnel, vehicles and devices become list entries", () => {
  const { dataset, doc } = importNemsisTree(schema, demTree());
  assert.equal(dataset, "DEMDataSet");
  const lists = listsFromDem(doc);
  assert.deepEqual(lists.crewMembers, [
    { name: "Dana Q Smith", memberId: "P12345", level: "9925007" },
    { name: "Lee Jones", memberId: "", level: "9925005" },
  ]);
  assert.deepEqual(lists.units, [{ number: "1401", callSign: "Medic 1" }, { number: "1402", callSign: "" }]);
  assert.deepEqual(lists.devices, [
    { name: "Monitor 2", serial: "LP15-0042", manufacturer: "Stryker" },
    { name: "ZOLL X Series", serial: "X-77", manufacturer: "ZOLL" },
  ]);
  assert.deepEqual(normalizeUnits(lists.units), [{ id: "1401", number: "1401", callSign: "Medic 1" }, { id: "1402", number: "1402" }]);
  assert.deepEqual(listsFromDem(undefined), { crewMembers: [], units: [], devices: [] });
});

test("importing adds only entries not already listed", () => {
  const first = mergeList("units", [MEDIC1], [{ number: "1401" }, { number: "1402" }, { number: "" }]);
  assert.deepEqual(first.list.map((u) => u.number), ["1401", "1402"]);
  assert.equal(first.added, 1);
  assert.equal(first.skipped, 2);
  assert.equal(mergeList("crew", [SMITH], [{ name: "Dana Smith" }]).added, 0);
});

test("RMS personnel and apparatus as starting lists", () => {
  assert.equal(crewLevelFromCredential("Paramedic"), "9925007");
  assert.equal(crewLevelFromCredential("Advanced EMT"), "9925001");
  assert.equal(crewLevelFromCredential("EMT"), "9925005");
  assert.equal(crewLevelFromCredential("EMR"), "9925003");
  assert.equal(crewLevelFromCredential("Critical Care Paramedic"), "9925033");
  assert.equal(crewLevelFromCredential("Firefighter II"), "");
  assert.deepEqual(crewFromPersonnel([{ name: "Dana Smith", emsLevel: "Paramedic" }, { name: "Chief Brown", emsLevel: "" }, { name: "X" }]), [{ name: "Dana Smith", level: "9925007" }]);
  assert.deepEqual(crewFromPersonnel([{ name: "Chief Brown" }]), [{ name: "Chief Brown" }]);
  assert.deepEqual(unitsFromApparatus([
    { fleetNumber: "1401", unitDesignation: "Medic 1", type: "Ambulance" },
    { fleetNumber: "301", unitDesignation: "Engine 3", type: "Engine" },
  ]), [{ number: "1401", callSign: "Medic 1" }]);
  assert.deepEqual(unitsFromApparatus([{ unitDesignation: "Engine 3", type: "Engine" }]), [{ number: "Engine 3" }]);
});

/** A DEMDataSet with personnel, vehicles and devices, as the XML import builds it. */
function demTree() {
  const leaf = (name, text) => ({ name, attrs: {}, children: [], text });
  const el = (name, children) => ({ name, attrs: {}, children, text: "" });
  return el("DEMDataSet", [
    el("DemographicReport", [
      el("dPersonnel", [
        el("dPersonnel.PersonnelGroup", [
          el("dPersonnel.NameGroup", [leaf("dPersonnel.01", "Smith"), leaf("dPersonnel.02", "Dana"), leaf("dPersonnel.03", "Q")]),
          el("dPersonnel.LicensureGroup", [leaf("dPersonnel.22", "28"), leaf("dPersonnel.23", "P12345"), leaf("dPersonnel.24", "9925005")]),
          el("dPersonnel.CertificationLevelGroup", [leaf("dPersonnel.38", "9925007")]),
        ]),
        el("dPersonnel.PersonnelGroup", [
          el("dPersonnel.NameGroup", [leaf("dPersonnel.01", "Jones"), leaf("dPersonnel.02", "Lee")]),
          el("dPersonnel.LicensureGroup", [leaf("dPersonnel.24", "9925005")]),
        ]),
      ]),
      el("dVehicle", [
        el("dVehicle.VehicleGroup", [leaf("dVehicle.01", "1401"), leaf("dVehicle.03", "Medic 1")]),
        el("dVehicle.VehicleGroup", [leaf("dVehicle.01", "1402")]),
      ]),
      el("dDevice", [
        el("dDevice.DeviceGroup", [leaf("dDevice.01", "LP15-0042"), leaf("dDevice.02", "Monitor 2"), leaf("dDevice.04", "Stryker")]),
        el("dDevice.DeviceGroup", [leaf("dDevice.01", "X-77"), leaf("dDevice.04", "ZOLL"), leaf("dDevice.05", "X Series")]),
      ]),
    ]),
  ]);
}

test("each listed report field is a drop-down: choices, current pick, picking and Other", async () => {
  const { LISTED_FIELDS, OTHER_CHOICE, listedFieldOptions, listedFieldValue, pickListedField } = await import("../../src/lib/pcr/crewUnitLists.js");
  const lists = { crewMembers: [SMITH, JONES], units: [MEDIC1, ENGINE], devices: [MONITOR] };
  assert.deepEqual(Object.keys(LISTED_FIELDS).sort(), ["eCrew.01", "eDevice.01", "eResponse.13", "eResponse.14"]);
  assert.deepEqual(listedFieldOptions("eResponse.13", lists).map((o) => o.label), ["1401", "E2"]);
  assert.deepEqual(listedFieldOptions("eResponse.14", lists).map((o) => o.value), ["Medic 1", "E2"]);
  assert.deepEqual(listedFieldOptions("eCrew.01", lists).map((o) => o.label), ["Dana Smith", "Lee Jones"]);
  assert.deepEqual(listedFieldOptions("eDevice.01", { units: [MEDIC1] }), [], "no list, no drop-down");
  assert.deepEqual(listedFieldOptions("eVitals.01", lists), []);

  // The fixture charts unit "M1" / "MEDIC 1": not the listed unit number, but the listed call sign (case ignored).
  let pcr = basePcr();
  assert.equal(listedFieldValue(schema, pcr, "eResponse.13", lists), "");
  pcr = pickListedField(schema, pcr, "eResponse.13", lists, "engine-2");
  assert.equal(listedFieldValue(schema, pcr, "eResponse.13", lists), "engine-2");
  assert.equal(getValue(schema, pcr, "eResponse.07"), "2207021");
  pcr = pickListedField(schema, pcr, "eResponse.14", lists, "Medic 1");
  assert.equal(getValue(schema, pcr, "eResponse.14"), "Medic 1");
  assert.equal(getValue(schema, pcr, "eResponse.13"), "E2", "a call sign alone leaves the unit number");

  const row = { "eCrew.CrewGroup": 1 };
  pcr = pickListedField(schema, pcr, "eCrew.01", lists, "smith", row);
  assert.equal(listedFieldValue(schema, pcr, "eCrew.01", lists, row), "smith");
  assert.equal(listedFieldValue(schema, pcr, "eCrew.01", lists, { "eCrew.CrewGroup": 0 }), "");
  pcr = pickListedField(schema, pcr, "eCrew.01", lists, OTHER_CHOICE, row);
  assert.equal(getValue(schema, pcr, "eCrew.01", row), undefined);
  // Other on a value the crew typed leaves it alone.
  const typed = setLeaf(schema, pcr, "eCrew.01", "P9999", row);
  assert.equal(pickListedField(schema, typed, "eCrew.01", lists, OTHER_CHOICE, row), typed);
  assert.equal(pickListedField(schema, typed, "eCrew.01", lists, "nobody", row), typed);
});

test("tablets and phones: a department list, cleaned like the others", async () => {
  const { normalizeReportDevices, listProblems: problems, crewUnitProblemMessage } = await import("../../src/lib/pcr/crewUnitLists.js");
  assert.deepEqual(normalizePcrForm(null).reportDevices, []);
  assert.deepEqual(normalizeReportDevices([
    { name: "Medic 1 tablet", assetTag: "T-104" },
    { name: "medic 1 tablet" },
    { name: "Spare phone", assetTag: "t-104" },
    { name: "X" },
    { name: "Engine 2 tablet" },
  ]), [
    { id: "medic-1-tablet", name: "Medic 1 tablet", assetTag: "T-104" },
    { id: "engine-2-tablet", name: "Engine 2 tablet" },
  ]);
  assert.deepEqual(problems("reportDevices", [{ name: "A" }]).map((p) => Object.keys(p.errors)), [["name"]]);
  assert.match(crewUnitProblemMessage({ reportDevices: [{ name: "A" }] }), /tablets and phones/);
  assert.equal(crewUnitProblemMessage({ crewMembers: [SMITH], reportDevices: [{ name: "Tab 1" }] }), "");
});

test("the report's tablet or phone: detected, picked from the list, and kept out of NEMSIS", async () => {
  const { describeThisDevice, newReportDevice, normalizeReportDevice, pickReportDevice, reportDeviceLabel } = await import("../../src/lib/pcr/reportDevice.js");
  const { pcrMergePaths, pcrBase, pcrDeviceData, newPcrRecordData } = await import("../../src/field/fieldPcr.js");
  const UA = {
    androidTablet: "Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    androidPhone: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
    ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0",
  };
  assert.equal(describeThisDevice({ userAgent: UA.androidTablet }), "Android tablet · Chrome");
  assert.equal(describeThisDevice({ userAgent: UA.androidPhone }), "Android phone · Chrome");
  assert.equal(describeThisDevice({ userAgent: UA.ipad, maxTouchPoints: 5 }), "iPad · Safari");
  assert.equal(describeThisDevice({ userAgent: UA.ipad, maxTouchPoints: 0 }), "Mac · Safari");
  assert.equal(describeThisDevice({ userAgent: UA.iphone }), "iPhone · Safari");
  assert.equal(describeThisDevice({ userAgent: UA.windows }), "Windows computer · Edge");
  assert.equal(describeThisDevice({}), "Unknown device");

  const tablet = { id: "medic-1-tablet", name: "Medic 1 tablet", assetTag: "T-104" };
  const auto = newReportDevice({ app: "FORGE FIELD", nav: { userAgent: UA.androidTablet } });
  assert.deepEqual(auto, { app: "FORGE FIELD", detected: "Android tablet · Chrome" });
  assert.equal(reportDeviceLabel(auto), "Android tablet · Chrome (detected)");
  const listed = newReportDevice({ app: "FORGE FIELD", nav: { userAgent: UA.androidTablet }, listed: tablet });
  assert.deepEqual(listed, { app: "FORGE FIELD", detected: "Android tablet · Chrome", listedId: "medic-1-tablet", name: "Medic 1 tablet", assetTag: "T-104" });
  assert.equal(reportDeviceLabel(listed), "Medic 1 tablet (asset tag T-104)");
  assert.deepEqual(pickReportDevice(listed, null), auto, "clearing the pick keeps what was detected");
  assert.deepEqual(pickReportDevice(auto, { id: "spare", name: "Spare phone" }), { ...auto, listedId: "spare", name: "Spare phone" });
  assert.equal(normalizeReportDevice("junk"), null);
  assert.equal(normalizeReportDevice({ listedId: "bad id!", name: "X tablet" }), null);

  // Stored on the report beside the NEMSIS document, synced, and never in the export.
  const record = newPcrRecordData(schema, { uuid: "u-2", number: "PCR-2", uid: "me", agency: { number: "TEST001" }, reportDevice: listed });
  assert.deepEqual(record.reportDevice, listed);
  assert.ok(pcrMergePaths(schema).includes("reportDevice"));
  assert.deepEqual(pcrBase(record).reportDevice, listed);
  assert.deepEqual(pcrDeviceData(record).reportDevice, listed);
  assert.equal(pcrBase({ status: "draft" }).reportDevice, null);
  const xml = pcrXml(schema, { agency: fixture.agency, uuid: fixture.uuid, pcr: basePcr() });
  assert.ok(!xml.includes("Medic 1 tablet") && !xml.includes("T-104"));
});
