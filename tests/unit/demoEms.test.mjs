// Demo EMS data shared by the online and offline demos (src/data/demoEms.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { DEMO_PCR_IDS, DEMO_PCR_ROLE_GRANTS, buildDemoPcrs } from "../../src/data/demoEms.js";
import { getValue } from "../../src/lib/nemsis/pcrModel.js";
import { defaultRoles } from "../../src/data/defaultRoles.js";

const schema = loadNemsisSchema("3.5.1");
const sample = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "data", "demoPcrSample.json"), "utf8"));

test("demo sample reports: two posted (one missing a time), one draft, all charted by the demo crew", () => {
  const now = new Date("2026-11-18T15:00:00Z");
  const reports = buildDemoPcrs(schema, { sample, crewUid: "demo-uid", crewName: "Chief A. Sample", source: "demo-bootstrap", now });
  assert.deepEqual(reports.map((r) => r.id), DEMO_PCR_IDS);
  assert.deepEqual(reports.map((r) => r.status), ["posted", "posted", "draft"]);
  for (const report of reports) {
    assert.deepEqual(report.crewUids, ["demo-uid"], "the rules only let the crew create a report");
    assert.equal(report.source, "demo-bootstrap");
    assert.equal(report.uuid, report.id);
  }
  assert.ok(getValue(schema, reports[0].nemsis, "eTimes.03"));
  assert.equal(getValue(schema, reports[1].nemsis, "eTimes.03") ?? "", "", "the second sample is left with an error to review");
  assert.equal(getValue(schema, reports[0].nemsis, "eRecord.01"), "DEMO-PCR-0001");
  // Times move to recent days: the first sample is yesterday relative to `now`.
  const notified = Date.parse(getValue(schema, reports[0].nemsis, "eTimes.03"));
  const ageDays = (now.getTime() - notified) / 86_400_000;
  assert.ok(ageDays > 0 && ageDays < 3, `sample call is recent (${ageDays.toFixed(1)} days old)`);
  assert.ok(reports[0].postedAt && !reports[2].postedAt);
});

test("demo report permissions only go to roles that exist", () => {
  const ids = new Set(defaultRoles.map((role) => role.id));
  for (const roleId of Object.keys(DEMO_PCR_ROLE_GRANTS)) assert.ok(ids.has(roleId), roleId);
});

test("the demo sample matches the test fixture's synthetic call", () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
  assert.deepEqual(sample.data, fixture.data);
});

test("demo sample times are never in the future, whatever the hour the demo is seeded", () => {
  // Every half hour across a day: seeding in the afternoon once put "today's" report after now.
  for (let minutes = 0; minutes < 24 * 60; minutes += 30) {
    const now = new Date(Date.parse("2026-12-16T00:00:00Z") + minutes * 60_000);
    const reports = buildDemoPcrs(schema, { sample, crewUid: "demo-uid", crewName: "Chief A. Sample", source: "demo-bootstrap", now });
    for (const report of reports.slice(0, 2)) {
      const times = JSON.stringify(report.nemsis).match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/g) || [];
      assert.ok(times.length > 0);
      for (const time of times) assert.ok(Date.parse(time) <= now.getTime(), `${report.number} ${time} is after ${now.toISOString()}`);
      assert.ok(Date.parse(report.postedAt) <= now.getTime(), `${report.number} posted ${report.postedAt} after ${now.toISOString()}`);
      const ageDays = (now.getTime() - Date.parse(report.postedAt)) / 86_400_000;
      assert.ok(ageDays < 3, `${report.number} is recent (${ageDays.toFixed(1)} days old)`);
    }
  }
});
