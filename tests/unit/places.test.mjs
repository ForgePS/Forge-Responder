// Places by name: states, counties, cities and countries are shown and picked by name; the NEMSIS code is saved.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import {
  COUNTRIES,
  STATES,
  STATE_FIELD_FOR,
  countyState,
  placeCode,
  placeKind,
  placeName,
  placeOptions,
  placeStateFor,
  placeStatesIn,
  placesToClear,
  placeText,
  rememberStatePlaces,
} from "../../src/lib/nemsis/places.js";
import { OMITTED_FIELDS, fieldInput, leafText, sectionLayout } from "../../src/lib/nemsis/pcrModel.js";

const schema = loadNemsisSchema("3.5.1");
const placesDir = path.join(ROOT, "src", "data", "places");
const mississippi = JSON.parse(fs.readFileSync(path.join(placesDir, "28.json"), "utf8"));

test("every state and territory has a two-digit code and a county and city list", () => {
  assert.equal(STATES.length, 56);
  for (const [name, code] of STATES) {
    assert.match(code, /^\d{2}$/, name);
    const file = path.join(placesDir, `${code}.json`);
    // The Census lists cover the states, DC and Puerto Rico; the smaller territories have no list.
    if (["60", "66", "69", "78"].includes(code)) continue;
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(data.counties.length > 0 && data.cities.length > 0, name);
    for (const [, fips] of data.counties) assert.equal(fips.slice(0, 2), code, `${name} county ${fips}`);
    for (const [cityName, gnis] of data.cities) assert.match(gnis, /^[1-9]\d{0,9}$/, `${name} ${cityName}`);
  }
});

test("names are looked up from codes and codes from typed names", () => {
  assert.equal(placeName("state", "28"), "Mississippi");
  assert.equal(placeCode("state", "MS"), "28");
  assert.equal(placeCode("state", "mississippi"), "28");
  assert.equal(placeName("country", "US"), "United States");
  assert.equal(placeCode("country", "United States"), "US");
  assert.equal(placeCode("country", "usa"), "US");
  assert.equal(placeName("county", "28033", mississippi), "DeSoto County");
  assert.equal(placeCode("county", "Desoto", mississippi), "28033");
  assert.equal(placeCode("county", "DeSoto County", mississippi), "28033");
  assert.equal(placeName("city", "2404729", mississippi), "Horn Lake");
  assert.equal(placeCode("city", "horn lake", mississippi), "2404729");
  assert.equal(placeCode("city", "Nowhere Special", mississippi), "");
  assert.equal(placeCode("county", "Desoto", null), "", "no county without the state's list");
});

test("city names drop the Census wording and stay unique within a state", () => {
  let checked = 0;
  for (const file of fs.readdirSync(placesDir)) {
    const { cities } = JSON.parse(fs.readFileSync(path.join(placesDir, file), "utf8"));
    for (const [name] of cities) assert.doesNotMatch(name, / (city|town|village|CDP|borough)$/, `${file} ${name}`);
    // No two choices in a state read alike, or a crew could pick the wrong place without knowing.
    const labels = cities.map(([name]) => name.toLowerCase());
    assert.equal(new Set(labels).size, labels.length, `${file} has two cities with the same label`);
    checked += cities.length;
  }
  assert.ok(checked > 30000);
});

test("pickers list names with codes as values", () => {
  const states = placeOptions("state");
  assert.deepEqual(states.find((o) => o.value === "28"), { value: "28", label: "Mississippi" });
  assert.equal(COUNTRIES.length, 249);
  assert.ok(placeOptions("country").every((o) => /^[A-Z]{2}$/.test(o.value)));
  assert.equal(placeOptions("city", mississippi).length, mississippi.cities.length);
  assert.deepEqual(placeOptions("county", null), []);
});

test("a city or county follows its address's state, then the incident's state", () => {
  const values = { "ePatient.08": "", "eScene.18": "28" };
  assert.equal(placeStateFor("ePatient.06", (el) => values[el]), "28");
  values["ePatient.08"] = "47";
  assert.equal(placeStateFor("ePatient.06", (el) => values[el]), "47");
  assert.equal(placeStateFor("ePatient.05", (el) => values[el]), "", "not a city or county");
  assert.equal(countyState("28033"), "28");
  assert.deepEqual(placeStatesIn((el) => ({ "ePatient.08": "47", "eScene.21": "28033" })[el]).sort(), ["28", "47"]);
});

test("the patient's address fields are picked by name with plain labels", () => {
  const f = (el) => fieldInput(schema, el);
  assert.deepEqual(
    ["ePatient.05", "ePatient.06", "ePatient.07", "ePatient.08", "ePatient.09", "ePatient.10"].map((el) => f(el).label),
    ["Patient's Address", "City", "County", "State", "ZIP Code", "Country of Residence"],
  );
  assert.equal(f("ePatient.06").place, "city");
  assert.equal(f("ePatient.07").place, "county");
  assert.equal(f("ePatient.08").place, "state");
  assert.equal(f("ePatient.10").place, "country");
  for (const el of Object.keys(STATE_FIELD_FOR)) assert.ok(f(el).place, el);
  assert.equal(f("eScene.18").place, "state");
  assert.equal(f("ePatient.05").place, undefined);
  assert.equal(placeKind("CityGnisCode"), "city");
});

test("the census tract isn't on the patient form", () => {
  assert.ok(OMITTED_FIELDS.has("ePatient.11"));
  const els = [];
  const walk = (items) => items.forEach((i) => (i.type === "field" ? els.push(i.field.el) : walk(i.children)));
  walk(sectionLayout(schema, "patient"));
  assert.ok(!els.includes("ePatient.11"));
  assert.ok(els.includes("ePatient.06") && els.includes("ePatient.12"));
});

test("read-only views show place names", () => {
  assert.deepEqual(leafText(fieldInput(schema, "ePatient.08"), "28"), ["Mississippi"]);
  assert.deepEqual(leafText(fieldInput(schema, "ePatient.10"), "US"), ["United States"]);
  // County and city names once their state's list is loaded; the code until then.
  assert.equal(placeText("city", "9999999"), "9999999");
  rememberStatePlaces("28", mississippi);
  assert.deepEqual(leafText(fieldInput(schema, "ePatient.07"), "28033"), ["DeSoto County"]);
  assert.deepEqual(leafText(fieldInput(schema, "ePatient.06"), "2404729"), ["Horn Lake"]);
});

test("changing an address's state clears its county and city from another state", () => {
  const values = { "ePatient.06": "2404729", "ePatient.07": "28033", "ePatient.08": "28", "eScene.18": "37" };
  const read = (el) => values[el];
  assert.deepEqual(placesToClear("ePatient.08", "47", read).sort(), ["ePatient.06", "ePatient.07"]);
  assert.deepEqual(placesToClear("ePatient.08", "28", read), []);
  // Picked from the incident's state before the patient's state was chosen: kept when that state is chosen.
  const fromScene = { "ePatient.07": "37183", "eScene.18": "37" };
  assert.deepEqual(placesToClear("ePatient.08", "37", (el) => fromScene[el]), []);
  assert.deepEqual(placesToClear("eScene.18", "28", (el) => fromScene[el]), [], "the scene's state doesn't touch the patient's address");
});
