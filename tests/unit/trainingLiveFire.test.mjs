import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BURN_SERVER_FIELDS, canBurnTransition, evolutionWarnings, goNoGo, liveFireSettings, liveFireSummary, nfaFireFlow, planContentChanged,
  POSTBURN_CHECKS, postBurnProblems, PREBURN_CHECKS, ratioCheck, roleProblems, STRUCTURE_ITEMS, structureMoveProblems, structureReadiness,
  trainingRecordFromBurn, waterSupplyProblems, weatherProblems,
} from "../../src/lib/training/liveFire.js";
import { liveFireProblems, submissionProblems } from "../../src/lib/training/trainingWorkflow.js";

const settings = liveFireSettings({});
const allDone = (extra = {}) => ({
  ...Object.fromEntries(STRUCTURE_ITEMS.filter((i) => !i.optional).map((i) => [i.key, { done: true, date: "2026-12-05", ref: i.ref ? "REF-1" : "" }])),
  ...extra,
});

function readyStructure(extra = {}) {
  return {
    id: "ACQ-1", name: "Elm St", address: "1420 Elm St", owner: { name: "J. Owner" }, status: "ready", lengthFt: 40, widthFt: 30,
    exposures: [{ side: "B (left)", description: "Shed", distanceFt: 30 }], items: allDone(), ...extra,
  };
}

const students = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ personId: `p${i}`, name: `FF ${i}`, prereqVerified: true, scbaFit: true, briefed: true, walkthrough: true, attendance: "present", ...extra }));

function goodBurn(extra = {}) {
  return {
    id: "BURN-1", title: "Acquired structure burn", date: "2026-12-10", startTime: "08:00", endTime: "15:30", siteType: "acquired", structureId: "ACQ-1",
    createdBy: "author", status: "planning", evolutionsPlanned: 4,
    roles: { instructorInCharge: "Capt A", safetyOfficer: "BC S", ignitionOfficer: "Lt I", waterSupplyOfficer: "Eng W", accountabilityOfficer: "Lt Acc", ricLeader: "Capt R", emsLead: "Medic 1" },
    instructors: [{ name: "Lt B" }],
    participants: students(8),
    water: { requiredGpm: 200, attackLines: [{ gpm: 150 }, { gpm: 150 }], backupLines: [{ gpm: 150 }], primarySource: { location: "Hydrant 22", capacityGpm: 1000 }, secondarySource: { location: "Tender 3", capacityGpm: 500 }, sourcesIndependent: true },
    fuel: { classAOnly: true, noProhibited: true, description: "Pallets and excelsior" },
    weather: { forecastChecked: true, windMph: 8, humidityPct: 45 },
    comms: { primaryChannel: "FG-3", emergencyChannel: "FG-1" },
    emergencyPlan: { hospital: "Regional", evacSignal: "3 long blasts" },
    preBurn: Object.fromEntries(PREBURN_CHECKS.map(([k]) => [k, true])),
    ...extra,
  };
}

// ---------- structures

test("a blank structure isn't ready and lists what's missing", () => {
  const r = structureReadiness({}, settings);
  assert.equal(r.ready, false);
  assert.ok(r.problems.some((p) => /address/.test(p)));
  assert.ok(r.problems.some((p) => /owner/.test(p)));
  assert.ok(r.open.length > 30);
});

test("a fully prepared structure is ready; a missing permit number blocks it", () => {
  assert.equal(structureReadiness(readyStructure(), settings).ready, true);
  const s = readyStructure({ items: allDone({ burnPermit: { done: true, ref: "" } }) });
  const r = structureReadiness(s, settings);
  assert.equal(r.ready, false);
  assert.ok(r.problems.some((p) => /reference number/.test(p) && /burn/.test(p)));
});

test("optional items become required when the department switches them on", () => {
  assert.equal(structureReadiness(readyStructure(), liveFireSettings({ liveFire: { requireLienholderConsent: true } })).ready, false);
  assert.equal(structureReadiness(readyStructure(), liveFireSettings({ liveFire: { optionalItemsRequired: ["mutualAid"] } })).ready, false);
});

test("structure status moves follow the pipeline", () => {
  assert.deepEqual(structureMoveProblems({ status: "prospect", items: { ownerAgreement: { done: true } } }, "agreement", settings), []);
  assert.match(structureMoveProblems({ status: "prospect" }, "agreement", settings)[0], /owner agreement/);
  assert.match(structureMoveProblems({ status: "prospect" }, "ready", settings)[0], /can't move/);
  assert.deepEqual(structureMoveProblems({ ...readyStructure(), status: "preparing" }, "ready", settings), []);
  assert.ok(structureMoveProblems({ status: "burned" }, "closed", settings).length);
  assert.deepEqual(structureMoveProblems({ status: "burned", demolition: { completedDate: "2027-01-05" } }, "closed", settings), []);
});

// ---------- water supply

test("NFA fire flow: (L × W) / 3 × involvement, rounded up to 5 gpm", () => {
  assert.equal(nfaFireFlow(30, 20, 100), 200);
  assert.equal(nfaFireFlow(30, 20, 25), 50);
  assert.equal(nfaFireFlow(31, 20, 100), 210);
  assert.equal(nfaFireFlow(0, 20, 100), 0);
});

test("water supply: separate sources, backup at least the attack line, enough flow", () => {
  assert.deepEqual(waterSupplyProblems(goodBurn().water), []);
  const w = goodBurn().water;
  assert.ok(waterSupplyProblems({ ...w, backupLines: [{ gpm: 95 }] }).some((p) => /backup line/.test(p)));
  assert.ok(waterSupplyProblems({ ...w, sourcesIndependent: false }).some((p) => /separate/.test(p)));
  assert.ok(waterSupplyProblems({ ...w, secondarySource: { location: "hydrant 22" } }).some((p) => /same source/.test(p)));
  assert.ok(waterSupplyProblems({ ...w, requiredGpm: 500 }).some((p) => /required fire flow is 500/.test(p)));
  assert.ok(waterSupplyProblems({ ...w, primarySource: { location: "Hydrant 22", capacityGpm: 250 } }).some((p) => /can't supply the attack/.test(p)));
});

// ---------- people and roles

test("instructor ratio counts the IIC and stops at the department limit", () => {
  assert.deepEqual(ratioCheck(goodBurn(), settings), { students: 8, instructors: 2, max: 5, ok: true, needed: 0 });
  const r = ratioCheck(goodBurn({ participants: students(11) }), settings);
  assert.equal(r.ok, false);
  assert.equal(r.needed, 1);
  assert.equal(ratioCheck(goodBurn({ participants: [...students(10), ...students(3, { attendance: "absent" })] }), settings).ok, true);
});

test("the safety officer can't double as IIC or ignition officer; required roles are named", () => {
  assert.deepEqual(roleProblems(goodBurn()), []);
  const b = goodBurn({ roles: { ...goodBurn().roles, ignitionOfficer: "bc s " } });
  assert.ok(roleProblems(b).some((p) => /safety officer can't also be the ignition officer/.test(p)));
  assert.ok(roleProblems(goodBurn({ roles: { instructorInCharge: "A" } })).some((p) => /rapid intervention/.test(p)));
  assert.ok(roleProblems(goodBurn({ participants: [{ name: "Lt I", attendance: "present" }] })).some((p) => /also listed as a student/.test(p)));
});

test("weather limits come from settings", () => {
  assert.deepEqual(weatherProblems(goodBurn(), settings), []);
  assert.ok(weatherProblems(goodBurn({ weather: { forecastChecked: true, windMph: 22 } }), settings).some((p) => /over the department limit/.test(p)));
  assert.deepEqual(weatherProblems(goodBurn({ weather: { forecastChecked: true, windMph: 22 } }), liveFireSettings({ liveFire: { maxWindMph: 25 } })), []);
  assert.ok(weatherProblems(goodBurn({ weather: { forecastChecked: true, redFlag: true } }), settings).length);
  assert.ok(weatherProblems(goodBurn({ weather: {} }), settings).some((p) => /Check and record/.test(p)));
});

// ---------- go / no-go

test("a complete plan on a ready structure is GO", () => {
  const g = goNoGo(goodBurn(), { structure: readyStructure(), settings });
  assert.deepEqual(g.blockers, []);
  assert.equal(g.go, true);
  assert.deepEqual(g.burnDay, []);
});

test("an acquired-structure burn is NO-GO until the structure is ready", () => {
  const g = goNoGo(goodBurn(), { structure: readyStructure({ status: "preparing" }), settings });
  assert.equal(g.go, false);
  assert.ok(g.groups.find((x) => x.key === "site").problems.some((p) => /marked ready/.test(p)));
  assert.equal(goNoGo(goodBurn({ structureId: "" }), { structure: null, settings }).go, false);
});

test("final inspections must fall within the validity window before the burn", () => {
  const old = readyStructure({ items: allDone({ iicInspection: { done: true, date: "2026-11-01" } }) });
  const g = goNoGo(goodBurn(), { structure: old, settings });
  assert.ok(g.blockers.some((p) => /within 7 days/.test(p)));
});

test("burn-building burns check the prop instead of a structure", () => {
  const b = goodBurn({ siteType: "burnBuilding", structureId: "", siteName: "Tower 1", siteInspectionDue: "2027-06-01" });
  assert.equal(goNoGo(b, { settings }).go, true);
  assert.ok(goNoGo({ ...b, siteInspectionDue: "2026-12-01" }, { settings }).blockers.some((p) => /expired/.test(p)));
});

test("unbriefed students don't block approval but do block ignition", () => {
  const b = goodBurn({ participants: students(4, { briefed: false }), preBurn: {} });
  const g = goNoGo(b, { structure: readyStructure(), settings });
  assert.equal(g.go, true);
  assert.ok(g.burnDay.length >= 2);
});

// ---------- workflow

test("approval needs an approver other than the author and a GO", () => {
  const structure = readyStructure();
  assert.equal(canBurnTransition(goodBurn(), "approve", { uid: "bc", canApprove: true }, { structure, settings }).ok, true);
  assert.match(canBurnTransition(goodBurn(), "approve", { uid: "author", canApprove: true }, { structure, settings }).reason, /other than/);
  assert.match(canBurnTransition(goodBurn(), "approve", { uid: "lt", canEdit: true }, { structure, settings }).reason, /approvers/);
  assert.match(canBurnTransition(goodBurn({ fuel: {} }), "approve", { uid: "bc", canApprove: true }, { structure, settings }).reason, /Not ready/);
});

test("starting a burn needs approval, burn-day checks and the planned date", () => {
  const structure = readyStructure();
  const actor = { uid: "lt", canEdit: true, today: "2026-12-10" };
  assert.equal(canBurnTransition(goodBurn({ status: "approved" }), "start", actor, { structure, settings }).ok, true);
  assert.equal(canBurnTransition(goodBurn(), "start", actor, { structure, settings }).ok, false);
  assert.match(canBurnTransition(goodBurn({ status: "approved", preBurn: {} }), "start", actor, { structure, settings }).reason, /Before ignition/);
  assert.match(canBurnTransition(goodBurn({ status: "approved" }), "start", { ...actor, today: "2026-12-09" }, { structure, settings }).reason, /planned for/);
  assert.match(canBurnTransition(goodBurn({ status: "approved", weather: { forecastChecked: true, windMph: 30 } }), "start", actor, { structure, settings }).reason, /Conditions changed/);
});

test("cancel and revoke need a reason; close needs the post-burn work", () => {
  const ap = { uid: "bc", canApprove: true, canEdit: true };
  assert.equal(canBurnTransition(goodBurn(), "cancel", ap, { reason: "" }).ok, false);
  assert.equal(canBurnTransition(goodBurn(), "cancel", ap, { reason: "Rain" }).ok, true);
  const done = goodBurn({ status: "completed", postBurn: { ...Object.fromEntries(POSTBURN_CHECKS.map(([k]) => [k, true])), debriefNotes: "Good", injuries: "None" } });
  assert.deepEqual(postBurnProblems(done), []);
  assert.equal(canBurnTransition(done, "close", ap, {}).ok, true);
  assert.equal(canBurnTransition({ ...done, postBurn: {} }, "close", ap, {}).ok, false);
  assert.equal(canBurnTransition(done, "close", { uid: "lt", canEdit: true }, {}).ok, false);
});

test("only plan content (not day-of updates or workflow stamps) sends an approved plan back", () => {
  const b = goodBurn({ status: "approved", approvedBy: "bc" });
  assert.equal(planContentChanged(b, { ...b, weather: { windMph: 3 }, preBurn: { ppeInspected: true }, participants: students(2) }), false);
  assert.equal(planContentChanged(b, { ...b, fuel: { ...b.fuel, description: "Hay" } }), true);
  const stamps = Object.fromEntries(BURN_SERVER_FIELDS.map((k) => [k, "x"]));
  assert.equal(planContentChanged(b, { ...b, ...stamps }), false);
});

test("ignition log flags two fires at once and the wrong igniter", () => {
  const b = goodBurn({
    evolutions: [
      { n: 1, ignitionTime: "09:00", knockdownTime: "09:12", ignitedBy: "Lt I", fireRoom: "Bedroom 1" },
      { n: 2, ignitionTime: "09:10", knockdownTime: "09:25", ignitedBy: "FF 3", fireRoom: "Hallway" },
    ],
    exitPathRooms: "Hallway, Kitchen",
  });
  const w = evolutionWarnings(b);
  assert.ok(w.some((x) => /one fire at a time/.test(x)));
  assert.ok(w.some((x) => /not the designated ignition officer/.test(x)));
  assert.ok(w.some((x) => /exit path/.test(x)));
});

// ---------- hand-off to the training record

test("a closed burn becomes a live-fire training record that passes submission", () => {
  const burn = goodBurn({ status: "closed", date: "2026-11-14", postBurn: { ...Object.fromEntries(POSTBURN_CHECKS.map(([k]) => [k, true])), debriefNotes: "Good", injuries: "None" } });
  const rec = trainingRecordFromBurn(burn, readyStructure());
  assert.equal(rec.type, "Live fire");
  assert.equal(rec.durationHours, 7.5);
  assert.equal(rec.participants.length, 8);
  assert.equal(rec.liveFire.safetyOfficer, "BC S");
  assert.deepEqual(liveFireProblems(rec), []);
  assert.deepEqual(submissionProblems(rec), []);
});

test("summary counts", () => {
  const s = liveFireSummary({
    burns: [goodBurn({ date: "2026-12-20" }), goodBurn({ status: "approved", date: "2026-12-21" }), goodBurn({ status: "closed", date: "2026-03-01" }), goodBurn({ status: "cancelled" })],
    structures: [{ status: "prospect" }, { status: "ready" }, { status: "burned" }, { status: "withdrawn" }],
  }, "2026-12-08");
  assert.equal(s.upcoming, 2);
  assert.equal(s.awaitingGo, 1);
  assert.equal(s.closedThisYear, 1);
  assert.equal(s.structuresInPipeline, 1);
  assert.equal(s.structuresReady, 1);
  assert.equal(s.structuresAwaitingCloseout, 1);
});
