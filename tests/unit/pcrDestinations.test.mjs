// Department destinations: the Destination section's drop-down (settings/emsForm.destinations).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import {
  DESTINATION_FIELDS,
  DESTINATION_TYPES,
  DESTINATION_TYPE_ORDER,
  FACILITY_TYPE_TO_DESTINATION,
  MAX_DESTINATIONS,
  applyDestination,
  clearListedDestination,
  destinationDetail,
  destinationErrors,
  destinationHandoffEmail,
  destinationListProblems,
  destinationOptions,
  destinationStateCode,
  destinationsFromDem,
  hasDestination,
  matchedDestination,
  matchedDestinationId,
  mergeDestinations,
  newDestinationId,
  normalizeDestinations,
} from "../../src/lib/pcr/destinations.js";
import { normalizePcrForm } from "../../src/lib/pcr/pcrForm.js";
import { handoffSummary } from "../../src/lib/pcr/pcrHandoff.js";
import { fieldInput, getValue, pcrXml, postCheck, setLeaf, setNotValue } from "../../src/lib/nemsis/pcrModel.js";
import { importNemsisTree } from "../../src/lib/nemsis/xmlImport.js";

const require = createRequire(import.meta.url);
const { runNemsisSchematron } = require("../../functions/lib/nemsis/schematron.js");

const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const basePcr = () => ({ ...fixture.data, attrs: { UUID: fixture.uuid } });
/** The fixture with its destination taken out, as a report before a destination is charted. */
const blankPcr = () => {
  let pcr = basePcr();
  for (const el of Object.values(DESTINATION_FIELDS)) pcr = setLeaf(schema, pcr, el, undefined);
  return pcr;
};

const REGIONAL = {
  id: "regional",
  name: "Regional Medical Center",
  code: "RMC-01",
  address: "7601 Southcrest Pkwy",
  city: "2405844",
  state: "28",
  county: "28033",
  zip: "38671",
  type: "4221003",
  handoffEmail: "er@regional.example.org",
};
const CLINIC = { id: "clinic", name: "Northside Clinic", state: "28", zip: "38637", type: "4221007" };

test("destination types and the DEM facility-type map follow the NEMSIS 3.5.1 code lists", () => {
  const codes = Object.keys(schema.enumerations?.EMSDataSet?.["eDisposition.21"] || {});
  const fromSchema = codes.length ? codes : DESTINATION_TYPE_ORDER;
  assert.deepEqual([...DESTINATION_TYPE_ORDER].sort(), [...fromSchema].sort());
  for (const code of DESTINATION_TYPE_ORDER) {
    assert.equal(DESTINATION_TYPES[code], schema.codeLabel("eDisposition.21", code, "EMSDataSet"), code);
  }
  for (const [facility, destination] of Object.entries(FACILITY_TYPE_TO_DESTINATION)) {
    const facilityLabel = schema.codeLabel("dFacility.01", facility, "DEMDataSet");
    assert.ok(facilityLabel, facility);
    if (facility === "1701005") assert.equal(DESTINATION_TYPES[destination], "Hospital-Emergency Department");
    else assert.equal(DESTINATION_TYPES[destination], facilityLabel, facility);
  }
  // The fields a pick fills are the ones the schema has.
  for (const el of Object.values(DESTINATION_FIELDS)) assert.ok(fieldInput(schema, el), el);
});

test("state codes: USPS abbreviations or FIPS codes", () => {
  assert.equal(destinationStateCode("MS"), "28");
  assert.equal(destinationStateCode("ms"), "28");
  assert.equal(destinationStateCode("28"), "28");
  assert.equal(destinationStateCode("99"), "");
  assert.equal(destinationStateCode("Mississippi"), "");
});

test("normalize: never saved means no list; names required and unique; bad codes dropped", () => {
  assert.deepEqual(normalizeDestinations(undefined), []);
  assert.deepEqual(normalizeDestinations({}), []);
  const list = normalizeDestinations([
    REGIONAL,
    { name: "regional medical center", zip: "38671" }, // same name, different case
    { name: "X" }, // too short
    null,
    "Some text",
    { id: "regional", name: "  St.   Mary's  ", state: "TN", county: "4715", zip: "3810", city: "Memphis", type: "123", code: "A", handoffEmail: "not an email" },
  ]);
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], REGIONAL);
  // A taken id gets a new one; codes NEMSIS would reject are dropped, the rest kept.
  assert.deepEqual(list[1], { id: "st-mary-s", name: "St. Mary's", state: "47" });
});

test("normalize keeps ids unique and caps the list", () => {
  const many = Array.from({ length: MAX_DESTINATIONS + 5 }, (_, i) => ({ name: `Hospital ${i + 1}` }));
  const list = normalizeDestinations(many);
  assert.equal(list.length, MAX_DESTINATIONS);
  assert.equal(new Set(list.map((d) => d.id)).size, MAX_DESTINATIONS);
  assert.equal(newDestinationId("Hospital 1", new Set(["hospital-1", "hospital-1-2"])), "hospital-1-3");
  assert.equal(newDestinationId("!!!", new Set()), "destination");
});

test("form settings carry the destinations", () => {
  assert.deepEqual(normalizePcrForm(null).destinations, []);
  assert.deepEqual(normalizePcrForm({ destinations: [REGIONAL, CLINIC] }).destinations, [REGIONAL, CLINIC]);
});

test("errors are shown per field, and a list with problems can't be saved", () => {
  assert.deepEqual(destinationErrors(REGIONAL), {});
  const errors = destinationErrors({ name: "A", code: "1", city: "Southaven", state: "99", county: "123", zip: "abc", type: "1", handoffEmail: "a@b" });
  assert.deepEqual(Object.keys(errors).sort(), ["city", "code", "county", "handoffEmail", "name", "state", "type", "zip"]);
  assert.deepEqual(destinationErrors({ name: "Clinic", state: "MS", zip: "38671-1234" }), {});
  assert.deepEqual(destinationListProblems([REGIONAL, CLINIC]), []);
  const problems = destinationListProblems([REGIONAL, { ...CLINIC, name: "REGIONAL medical center" }, { name: "" }]);
  assert.deepEqual(problems.map((p) => [p.index, Object.keys(p.errors)]), [[1, ["name"]], [2, ["name"]]]);
});

test("the drop-down lists names, with address and type but no codes", () => {
  const options = destinationOptions([REGIONAL, CLINIC]);
  assert.deepEqual(options.map((o) => o.label), ["Regional Medical Center", "Northside Clinic"]);
  assert.equal(options[0].detail, "7601 Southcrest Pkwy · Hospital-Emergency Department");
  assert.equal(destinationDetail(CLINIC), "Clinic");
  for (const o of options) {
    for (const code of ["RMC-01", "4221003", "28033", "2405844"]) assert.ok(!`${o.label} ${o.detail}`.includes(code), code);
  }
});

test("picking a destination fills every destination field; the result exports and passes national Schematron", async () => {
  const pcr = applyDestination(schema, blankPcr(), REGIONAL);
  for (const [key, el] of Object.entries(DESTINATION_FIELDS)) assert.equal(String(getValue(schema, pcr, el)), REGIONAL[key], el);
  assert.equal(matchedDestinationId(schema, pcr, [CLINIC, REGIONAL]), "regional");
  assert.equal(matchedDestination(schema, pcr, [CLINIC, REGIONAL]), REGIONAL);

  const check = postCheck(schema, pcr, { now: Date.parse("2026-11-17T00:00:00Z") });
  assert.deepEqual(check.blocking, []);
  const xml = pcrXml(schema, { agency: fixture.agency, uuid: fixture.uuid, pcr });
  assert.ok(xml.includes("<eDisposition.01>Regional Medical Center</eDisposition.01>"));
  assert.ok(xml.includes("<eDisposition.06>28033</eDisposition.06>"));
  assert.ok(xml.includes("<eDisposition.21>4221003</eDisposition.21>"));
  const result = await runNemsisSchematron(xml);
  assert.equal(result.errorCount, 0);

  // The handoff (print and email) names the destination.
  const summary = handoffSummary(schema, { nemsis: pcr, number: "T-1" });
  assert.equal(summary.transport.destination, "Regional Medical Center");
  assert.equal(summary.transport.type, "Hospital-Emergency Department");
});

test("a second pick replaces the first and leaves nothing behind; crews can still edit", () => {
  let pcr = applyDestination(schema, blankPcr(), REGIONAL);
  pcr = applyDestination(schema, pcr, CLINIC);
  assert.equal(getValue(schema, pcr, "eDisposition.01"), "Northside Clinic");
  for (const el of ["eDisposition.02", "eDisposition.03", "eDisposition.04", "eDisposition.06"]) assert.equal(getValue(schema, pcr, el), undefined, el);
  assert.equal(getValue(schema, pcr, "eDisposition.07"), "38637");
  assert.equal(getValue(schema, pcr, "eDisposition.21"), "4221007");

  // An entry without a type leaves the charted type alone.
  pcr = setLeaf(schema, pcr, "eDisposition.21", "4221005");
  pcr = applyDestination(schema, pcr, { id: "x", name: "Other Hospital" });
  assert.equal(getValue(schema, pcr, "eDisposition.21"), "4221005");

  // A crew edit to the address keeps the pick; renaming it makes it "not listed".
  pcr = applyDestination(schema, pcr, REGIONAL);
  pcr = setLeaf(schema, pcr, "eDisposition.03", "Ambulance entrance, 7601 Southcrest Pkwy");
  assert.equal(matchedDestinationId(schema, pcr, [REGIONAL]), "regional");
  pcr = setLeaf(schema, pcr, "eDisposition.01", "Regional Medical Center - Olive Branch");
  assert.equal(matchedDestinationId(schema, pcr, [REGIONAL]), "");
  // A picked destination replaces a "not applicable" on a field.
  const nv = setNotValue(schema, blankPcr(), "eDisposition.06", "7701001");
  assert.equal(getValue(schema, applyDestination(schema, nv, REGIONAL), "eDisposition.06"), "28033");
});

test("matching is by name (and code when both have one), case ignored", () => {
  let pcr = setLeaf(schema, blankPcr(), "eDisposition.01", "regional medical center");
  assert.equal(matchedDestinationId(schema, pcr, [REGIONAL]), "regional");
  pcr = setLeaf(schema, pcr, "eDisposition.02", "OTHER");
  assert.equal(matchedDestinationId(schema, pcr, [REGIONAL]), "");
  assert.equal(matchedDestinationId(schema, blankPcr(), [REGIONAL]), "");
  assert.equal(matchedDestinationId(schema, pcr, []), "");
});

test("Other / not listed clears what the pick filled in, and keeps what the crew typed", () => {
  let pcr = applyDestination(schema, blankPcr(), REGIONAL);
  pcr = setLeaf(schema, pcr, "eDisposition.03", "Helipad");
  pcr = clearListedDestination(schema, pcr, [REGIONAL]);
  assert.equal(getValue(schema, pcr, "eDisposition.01"), undefined);
  assert.equal(getValue(schema, pcr, "eDisposition.07"), undefined);
  assert.equal(getValue(schema, pcr, "eDisposition.21"), undefined);
  assert.equal(getValue(schema, pcr, "eDisposition.03"), "Helipad");
  assert.ok(hasDestination(schema, pcr));

  // A destination typed in by hand isn't touched.
  const typed = setLeaf(schema, blankPcr(), "eDisposition.01", "Somewhere Else");
  assert.equal(clearListedDestination(schema, typed, [REGIONAL]), typed);
  assert.ok(hasDestination(schema, typed));
  assert.ok(!hasDestination(schema, blankPcr()));
});

test("the handoff email is offered only for an exact listed destination (name and code)", () => {
  const list = [REGIONAL, CLINIC];
  const picked = applyDestination(schema, blankPcr(), REGIONAL);
  assert.equal(destinationHandoffEmail(schema, picked, list), "er@regional.example.org");
  // Case and spacing in the name don't matter.
  assert.equal(destinationHandoffEmail(schema, setLeaf(schema, picked, "eDisposition.01", "regional medical center"), list), "er@regional.example.org");
  // A crew edit to the address keeps the match.
  assert.equal(destinationHandoffEmail(schema, setLeaf(schema, picked, "eDisposition.03", "Ambulance bay"), list), "er@regional.example.org");
  // Same name, different or missing code: no address (the picker's looser match would still accept a blank code).
  assert.equal(destinationHandoffEmail(schema, setLeaf(schema, picked, "eDisposition.02", "RMC-02"), list), "");
  assert.equal(destinationHandoffEmail(schema, setLeaf(schema, picked, "eDisposition.02", undefined), list), "");
  // Renamed, typed in by hand, blank, or a listed destination without an address: none.
  assert.equal(destinationHandoffEmail(schema, setLeaf(schema, picked, "eDisposition.01", "Regional Medical Center - Olive Branch"), list), "");
  assert.equal(destinationHandoffEmail(schema, setLeaf(schema, blankPcr(), "eDisposition.01", "Somewhere Else"), list), "");
  assert.equal(destinationHandoffEmail(schema, blankPcr(), list), "");
  assert.equal(destinationHandoffEmail(schema, applyDestination(schema, blankPcr(), CLINIC), list), "");
  // A listed destination without a code matches only a report without one.
  const noCode = { ...REGIONAL, id: "nocode", code: undefined, name: "County Hospital" };
  const pickedNoCode = applyDestination(schema, blankPcr(), noCode);
  assert.equal(destinationHandoffEmail(schema, pickedNoCode, [noCode]), "er@regional.example.org");
  assert.equal(destinationHandoffEmail(schema, setLeaf(schema, pickedNoCode, "eDisposition.02", "CH"), [noCode]), "");
});

/** A DEMDataSet with two facility types, as the XML import builds it. */
function demTree() {
  const leaf = (name, text) => ({ name, attrs: {}, children: [], text });
  const el = (name, children) => ({ name, attrs: {}, children, text: "" });
  const facility = (name, code, extra = []) => el("dFacility.FacilityGroup", [leaf("dFacility.02", name), leaf("dFacility.03", code), ...extra]);
  return el("DEMDataSet", [
    el("DemographicReport", [
      el("dFacility", [
        el("dFacilityGroup", [
          leaf("dFacility.01", "1701005"),
          facility("Regional Medical Center", "RMC-01", [
            leaf("dFacility.07", "7601 Southcrest Pkwy"), leaf("dFacility.08", "2405844"), leaf("dFacility.09", "28"),
            leaf("dFacility.10", "38671"), leaf("dFacility.11", "28033"),
          ]),
          facility("Methodist South", "MS-1"),
        ]),
        el("dFacilityGroup", [leaf("dFacility.01", "1701017"), facility("Dialysis of Horn Lake", "DHL")]),
      ]),
    ]),
  ]);
}

test("DEM facilities (dFacility) become destinations", () => {
  const { dataset, doc } = importNemsisTree(schema, demTree());
  assert.equal(dataset, "DEMDataSet");
  const rows = destinationsFromDem(doc);
  assert.deepEqual(rows.map((r) => [r.name, r.type]), [
    ["Regional Medical Center", "4221003"],
    ["Methodist South", "4221003"],
    ["Dialysis of Horn Lake", "4221025"],
  ]);
  const { id, handoffEmail, ...expected } = REGIONAL;
  assert.deepEqual(normalizeDestinations(rows)[0], { id: "regional-medical-center", ...expected });
  // settings/emsDem.report holds the DemographicReport itself.
  assert.equal(destinationsFromDem(doc.DemographicReport[0] ?? doc.DemographicReport).length, 3);
  assert.deepEqual(destinationsFromDem(undefined), []);
  assert.deepEqual(destinationsFromDem({}), []);
});

test("importing adds only destinations not already listed", () => {
  const rows = destinationsFromDem(importNemsisTree(schema, demTree()).doc);
  const first = mergeDestinations([REGIONAL], rows);
  assert.equal(first.added, 2);
  assert.equal(first.skipped, 1);
  assert.deepEqual(first.list.map((d) => d.name), ["Regional Medical Center", "Methodist South", "Dialysis of Horn Lake"]);
  assert.equal(first.list[0].handoffEmail, REGIONAL.handoffEmail); // the listed one is kept as it was
  const again = mergeDestinations(first.list, rows);
  assert.equal(again.added, 0);
  assert.equal(again.skipped, 3);
  const nearlyFull = Array.from({ length: MAX_DESTINATIONS - 1 }, (_, i) => ({ name: `Hospital ${i + 1}` }));
  const capped = mergeDestinations(nearlyFull, rows);
  assert.equal(capped.list.length, MAX_DESTINATIONS);
  assert.equal(capped.added, 1);
  assert.equal(capped.skipped, 2);
});
