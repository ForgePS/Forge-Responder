import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const v = require("../../functions/lib/parity/aiStudio/video.js");

const report = {
  id: "R1",
  reportNumber: "26-0042",
  status: "approved",
  incidentAddress: "1234 Main St, Springfield",
  incidentDate: "2026-11-04",
  modules: { core_mod_incident: { incident_final_type: ["FIRE||STRUCTURE_FIRE||RESIDENTIAL_SINGLE"] } },
  workspace: {
    location: { latitude: 39.7817213, longitude: -89.6501481 },
    cad: { dispatchTime: "2026-11-04T14:30", arrivalTime: "2026-11-04T14:36", clearTime: "2026-11-04T15:30" },
    units: [
      { unitId: "E1", apparatusType: "Engine", dispatchTime: "2026-11-04T14:30", enrouteTime: "2026-11-04T14:31", arrivalTime: "2026-11-04T14:36", clearTime: "2026-11-04T15:30" },
      { unitId: "T2", apparatusType: "Truck", dispatchTime: "2026-11-04T14:30", enrouteTime: "2026-11-04T14:32", arrivalTime: "2026-11-04T14:39", clearTime: "2026-11-04T15:10" },
    ],
    casualties: { injuries: 1, notes: "Patient John Smith, burns to hands" },
    ems: { patientCount: "1", disposition: "Transported", chiefComplaint: "burns", patientAge: "54" },
    staffing: [{ name: "FF Jane Roe" }],
    narrative: { body: "Patient John Smith (555-123-4567) was evaluated. Crews made an interior attack." },
  },
};

test("video facts drop names, patient details, staffing and the house number", () => {
  const facts = v.buildVideoFacts(report);
  const json = JSON.stringify(facts);
  assert.equal(facts.staffing, undefined);
  assert.doesNotMatch(json, /Jane Roe/);
  assert.doesNotMatch(json, /John Smith/);
  assert.doesNotMatch(json, /555-123-4567/);
  assert.doesNotMatch(json, /burns to hands/);
  assert.doesNotMatch(json, /chiefComplaint|patientAge/);
  assert.doesNotMatch(json, /1234 Main/);
  assert.match(json, /interior attack/);
  assert.equal(facts.ems.patientCount, "1");
  assert.equal(facts.ems.patientTransported, true);
  if (facts.location?.address) assert.equal(facts.location.address, "1200 block of Main St");
});

test("script is normalized to five scenes with durations long enough to speak", () => {
  const s = v.normalizeScript({
    title: "House fire",
    scenes: [
      { key: "outcome", title: "Outcome", narration: "Fire under control.", caption: "Under control", keyFacts: ["15:10"], durationSeconds: 3 },
      { key: "dispatch", title: "Dispatch", narration: Array(60).fill("word").join(" "), caption: "Call 555-123-4567", keyFacts: ["a", "b", "c", "d", "e"], durationSeconds: 10 },
      { key: "nope", narration: "x" },
    ],
    missing: ["cause"],
  });
  assert.deepEqual(s.scenes.map((x) => x.key), v.SCENE_KEYS);
  const dispatch = s.scenes[0];
  assert.equal(dispatch.durationSeconds, 26); // 60 words / 2.5 + 1.5 rounded up
  assert.equal(dispatch.keyFacts.length, 4);
  assert.doesNotMatch(dispatch.caption, /555/);
  assert.equal(s.scenes[3].durationSeconds, 5);
  assert.equal(s.scenes[1].title, "Arrival and size-up");
  assert.equal(v.sceneDuration({ narration: "", durationSeconds: 99 }), 30);
});

test("scene plan puts units on a timeline from first dispatch and points scenes at it", () => {
  const script = v.normalizeScript({ title: "t", scenes: v.SCENE_KEYS.map((key) => ({ key, narration: "Short line.", durationSeconds: 10 })) });
  const plan = v.buildScenePlan(report, script, { timeZone: "America/Chicago" });
  assert.equal(plan.units.length, 2);
  assert.deepEqual(plan.units[0], { unit: "E1", type: "Engine", dispatched: 0, enroute: 60, arrived: 360, cleared: 3600 });
  assert.equal(plan.units[1].arrived, 540);
  assert.equal(plan.spanSeconds, 3600);
  assert.equal(plan.scenes[0].startSeconds, 0);
  assert.equal(plan.scenes[1].startSeconds, 10);
  assert.equal(plan.scenes[1].timelineSeconds, 360);
  assert.equal(plan.scenes[3].timelineSeconds, 3600);
  assert.equal(plan.totalSeconds, 50);
  assert.equal(plan.timeLabel, "14:30");
  assert.equal(plan.dateLabel, "2026-11-04");
  assert.equal(plan.locationLabel, "1200 block of Main St");
  assert.deepEqual(plan.location, { lat: 39.78172, lng: -89.65015 });
  assert.match(plan.incidentType, /^Fire/);
  assert.ok(plan.facts.some((f) => f.label === "First arrival" && f.value === "6 min after dispatch"));
});

test("scene plan without times or coordinates still plays", () => {
  const script = v.normalizeScript({});
  const plan = v.buildScenePlan({ incidentDate: "2026-11-04" }, script, {});
  assert.equal(plan.location, null);
  assert.equal(plan.units.length, 0);
  assert.equal(plan.spanSeconds, 60);
  assert.equal(plan.scenes.length, 5);
  assert.ok(plan.totalSeconds >= 25);
});

test("report summary for the picker carries no narrative or people", () => {
  const s = v.reportSummary(report, "America/Chicago");
  assert.equal(s.reportNumber, "26-0042");
  assert.equal(s.date, "2026-11-04");
  assert.equal(s.location, "1200 block of Main St");
  assert.equal(s.units, 2);
  assert.doesNotMatch(JSON.stringify(s), /Smith|Roe|interior/);
});

test("video prompt wraps the facts as data", () => {
  const msg = v.buildUserMessage({ incidentType: "Fire" });
  assert.match(msg, /<report_facts>[\s\S]*"incidentType": "Fire"[\s\S]*<\/report_facts>/);
  assert.match(v.SYSTEM_PROMPT, /Never name anyone/);
});
