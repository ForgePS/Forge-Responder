import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const stateDistricts = require("../../functions/lib/heatZone/stateDistricts.js");

describe("statewide fire district matching", () => {
  const data = stateDistricts.loadState("AR");

  it("bundles every Arkansas district within the boundary limits", () => {
    const { validateGeometry } = require("../../functions/lib/heatZone/geo.js");
    assert.equal(data.districts.length, 973);
    for (const d of data.districts) assert.ok(validateGeometry(d.geometry).ok, d.name);
    assert.equal(stateDistricts.loadState("ZZ"), null);
    assert.deepEqual(stateDistricts.availableStates(), ["AR"]);
  });

  it("normalises names and FDIDs", () => {
    assert.equal(stateDistricts.normalizeName("Alexander Fire Department"), "alexander");
    assert.equal(stateDistricts.normalizeName("Boston Mtn Rural VFD"), "boston mtn");
    assert.equal(stateDistricts.normalizeFdid("1002"), "01002");
    assert.equal(stateDistricts.normalizeFdid("AR-63016"), "63016");
    assert.equal(stateDistricts.normalizeFdid("12"), "");
  });

  it("matches the production Arkansas departments by name", () => {
    const match = (p) => stateDistricts.matchDepartment({ stateId: "AR", ...p }, data);
    assert.equal(match({ name: "Alexander Fire Department" }).fdid, "63016");
    assert.equal(match({ name: "St. Charles Fire Department" }).fdid, "01002");
    assert.equal(match({ name: "Camden Fire Department" }).fdid, "52300");
    assert.equal(match({ name: "Booneville Fire Department" }), null, "ambiguous names are not matched");
    assert.equal(match({ name: "Camden Fire Department", fdid: "63016" }).districts[0].name, "Alexander", "FDID wins over the name");
    assert.equal(match({ name: "Fire Department" }), null);
  });
});
