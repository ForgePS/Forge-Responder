// NERIS report agent: the field catalog that checks every proposed change (codes from the
// NERIS value sets only), applies accepted changes to a draft, and the agent's tool loop
// with a stand-in Anthropic client. Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const catalog = require("./lib/parity/reportAgents/generated/fieldCatalog.cjs");
const agent = require("./lib/parity/reportAgents/agent.js");
const valueSets = JSON.parse(readFileSync(new URL("../../src/data/neris/valueSets.json", import.meta.url), "utf8")).valueSets;

const STRUCTURE = "FIRE: STRUCTURE_FIRE: ROOM_AND_CONTENTS_FIRE";
const blank = () => ({ id: "NERIS-1", reportNumber: "NERIS-2026-001", incidentDate: "2026-12-01", modules: { core_mod_incident: { incident_internal_id: "NERIS-2026-001" } }, workspace: { units: [], narrative: {} } });
const ok = (change, report = blank()) => {
  const result = catalog.validateChange(change, report);
  assert.equal(result.ok, true, result.error);
  return result.change;
};
const refused = (change, report = blank(), pattern) => {
  const result = catalog.validateChange(change, report);
  assert.equal(result.ok, false, `expected ${JSON.stringify(change)} to be refused`);
  if (pattern) assert.match(result.error, pattern);
  return result;
};
const withType = (type = STRUCTURE) => catalog.applyChange(blank(), ok({ field: "core.incident_final_type", value: [type] }));

describe("field catalog", () => {
  it("covers the editor's NERIS fields with value sets that exist", () => {
    const ids = catalog.AGENT_FIELDS.map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length, "field ids are unique");
    for (const id of ["core.incident_final_type", "core.incident_actions_taken", "cad.dispatchTime", "unit", "mod_fire.fire_water_supply", "mod_alarms.smoke_alarm_presence", "mod_medical.patient_evaluation_care", "narrative"]) {
      assert.ok(ids.includes(id), id);
    }
    for (const f of catalog.AGENT_FIELDS.filter((x) => x.valueSet)) {
      assert.ok(valueSets[f.valueSet]?.options?.length, `${f.id} uses ${f.valueSet}`);
      assert.equal(catalog.fieldChoices(f).length, valueSets[f.valueSet].options.length);
    }
  });

  it("lists every allowed code in the agent's instructions", () => {
    const text = catalog.catalogText();
    for (const o of valueSets.type_incident.options) assert.ok(text.includes(`${o.value} =`), o.value);
    for (const o of valueSets.type_water_supply.options) assert.ok(text.includes(`${o.value} =`), o.value);
  });

  // The functions must check proposals with exactly the editor's rules. If this fails,
  // run `node scripts/build-report-agents-catalog.mjs`.
  it("the committed server bundle matches a fresh build of src/lib/reportAgents/fieldCatalog.js", () => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), "report-agents-catalog-"));
    try {
      const out = join(dir, "fieldCatalog.cjs");
      execFileSync(process.execPath, [join(root, "scripts", "build-report-agents-catalog.mjs"), out], { cwd: root, stdio: "pipe" });
      const norm = (t) => t.replace(/\r\n/g, "\n");
      const committed = norm(readFileSync(join(root, "functions", "lib", "parity", "reportAgents", "generated", "fieldCatalog.cjs"), "utf8"));
      assert.equal(committed, norm(readFileSync(out, "utf8")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("patch validation", () => {
  it("accepts NERIS codes and refuses anything else, with close matches", () => {
    ok({ field: "core.incident_final_type", value: [STRUCTURE] });
    const bad = refused({ field: "core.incident_final_type", value: ["FIRE: STRUCTURE_FIRE: HOUSE_FIRE"] }, blank(), /allowed codes/);
    assert.ok(bad.hint.some((c) => c.startsWith("FIRE: STRUCTURE_FIRE")));
    refused({ field: "core.incident_final_type", value: ["Structure fire"] });
    refused({ field: "core.incident_final_type", value: [] }, blank(), /at least one/);
    refused({ field: "core.incident_noaction", value: "NOT_A_CODE" });
    refused({ field: "not.a.field", value: "x" }, blank(), /isn't a field/);
  });

  it("only allows module fields once the report calls for them", () => {
    refused({ field: "mod_fire.fire_water_supply", value: "HYDRANT_LESS_500" }, blank(), /only applies/);
    const fire = withType();
    assert.equal(ok({ field: "mod_fire.fire_water_supply", value: "HYDRANT_LESS_500" }, fire).value, "HYDRANT_LESS_500");
    refused({ field: "mod_fire.fire_water_supply", value: "HYDRANT" }, fire, /allowed code/);
    // Outside fires get the outside-fire cause, not the structure one.
    const grass = withType("FIRE: OUTSIDE_FIRE: VEGETATION_GRASS_FIRE");
    refused({ field: "mod_fire.structure_fire_cause", value: "ELECTRICAL" }, grass, /only applies/);
    ok({ field: "mod_fire.outside_fire_cause", value: valueSets.type_fire_cause_out.options[0].value }, grass);
    // Alarm follow-ups need the earlier answer.
    refused({ field: "mod_alarms.smoke_alarm_working", value: "True" }, fire, /only applies/);
    const withAlarm = catalog.applyChange(fire, ok({ field: "mod_alarms.smoke_alarm_presence", value: "PRESENT" }, fire));
    ok({ field: "mod_alarms.smoke_alarm_working", value: "yes" }, withAlarm);
    refused({ field: "ems.chiefComplaint", value: "CHEST_PAIN" }, fire, /only applies/);
    const medical = withType(valueSets.type_incident.options.find((o) => o.value.startsWith("MEDICAL")).value);
    ok({ field: "ems.chiefComplaint", value: "CHEST_PAIN" }, medical);
    refused({ field: "ems.chiefComplaint", value: "HEADACHE" }, medical);
  });

  it("normalizes yes/no, numbers, dates and times, and range-checks them", () => {
    assert.equal(ok({ field: "core.incident_people_present", value: true }).value, "True");
    assert.equal(ok({ field: "core.incident_people_present", value: "no" }).value, "False");
    refused({ field: "core.incident_people_present", value: "maybe" });
    const fire = withType();
    assert.equal(ok({ field: "propertyLoss.property", value: "$12,500" }, fire).value, "12500");
    assert.equal(ok({ field: "mod_fire.structure_floor_of_origin", value: "-1" }, fire).value, "-1");
    refused({ field: "mod_fire.structure_floor_of_origin", value: "1.5" }, fire, /whole number/);
    refused({ field: "casualties.injuries", value: "-2" }, fire, /between/);
    assert.equal(ok({ field: "cad.dispatchTime", value: "2026-12-01 14:32" }).value, "2026-12-01T14:32");
    assert.equal(ok({ field: "cad.arrivalTime", value: "2026-12-01T14:38:05" }).value, "2026-12-01T14:38:05");
    refused({ field: "cad.dispatchTime", value: "14:32" }, blank(), /YYYY-MM-DDTHH:mm/);
    refused({ field: "cad.dispatchTime", value: "2026-02-30T10:00" });
    refused({ field: "incidentDate", value: "12/01/2026" });
    assert.equal(ok({ field: "incidentAddress", value: "  412 Oak St  " }).value, "412 Oak St");
  });

  it("checks units and their times", () => {
    const c = ok({ field: "unit", value: { unitId: "E1", dispatchTime: "2026-12-01T14:30", arrivalTime: "2026-12-01T14:36" } });
    assert.deepEqual(c.value, { unitId: "E1", dispatchTime: "2026-12-01T14:30", arrivalTime: "2026-12-01T14:36" });
    refused({ field: "unit", value: { unitId: "", dispatchTime: "2026-12-01T14:30" } }, blank(), /unit's ID/);
    refused({ field: "unit", value: { unitId: "E1", dispatchTime: "2026-12-01T14:40", arrivalTime: "2026-12-01T14:36" } }, blank(), /before/);
    refused({ field: "unit", value: { unitId: "E1", arrivalTime: "soon" } });
  });
});

describe("applying accepted changes", () => {
  it("sets the primary type and summary with the incident type, and actions on both places", () => {
    const r = withType();
    assert.deepEqual(r.modules.core_mod_incident.incident_final_type, [STRUCTURE]);
    assert.deepEqual(r.modules.core_mod_incident.incident_final_type_primary, ["True"]);
    assert.match(r.incidentTypeSummary, /Room and Contents/i);
    const action = valueSets.type_action_tactic.options[0].value;
    const action2 = valueSets.type_action_tactic.options[1].value;
    const r2 = catalog.applyChange(r, ok({ field: "core.incident_actions_taken", value: [action] }, r));
    const r3 = catalog.applyChange(r2, ok({ field: "core.incident_actions_taken", op: "add", value: [action2] }, r2));
    assert.deepEqual(r3.modules.core_mod_incident.incident_actions_taken, [action, action2]);
    assert.deepEqual(r3.workspace.actions, [action, action2]);
    const r4 = catalog.applyChange(r3, ok({ field: "core.incident_actions_taken", op: "set", value: [action2] }, r3));
    assert.deepEqual(r4.modules.core_mod_incident.incident_actions_taken, [action2]);
  });

  it("adds a unit or fills in only the given times of one already there", () => {
    const base = { ...blank(), workspace: { units: [{ unitId: "E-1", apparatusType: "Engine", dispatchTime: "2026-12-01T14:30", arrivalTime: "", clearTime: "" }] } };
    const filled = catalog.applyChange(base, ok({ field: "unit", value: { unitId: "e1", arrivalTime: "2026-12-01T14:36" } }, base));
    assert.equal(filled.workspace.units.length, 1);
    assert.deepEqual(filled.workspace.units[0], { unitId: "E-1", apparatusType: "Engine", dispatchTime: "2026-12-01T14:30", arrivalTime: "2026-12-01T14:36", clearTime: "" });
    const added = catalog.applyChange(filled, ok({ field: "unit", value: { unitId: "M4", dispatchTime: "2026-12-01T14:31" } }, filled));
    assert.equal(added.workspace.units.length, 2);
    assert.equal(added.workspace.units[1].source, "ai-agent");
    assert.equal(base.workspace.units[0].arrivalTime, "", "the original draft is not changed");
  });

  it("marks an AI narrative for review and copies it to the NERIS field", () => {
    const r = catalog.applyChange(blank(), ok({ field: "narrative", value: "Engine 1 arrived to find smoke showing." }), { model: "claude-opus-5-5", at: "2026-12-01T15:00:00Z" });
    assert.equal(r.workspace.narrative.body, "Engine 1 arrived to find smoke showing.");
    assert.equal(r.workspace.narrative.aiGenerated, true);
    assert.equal(r.workspace.narrative.reviewedAt, "");
    assert.equal(r.workspace.narrative.model, "claude-opus-5-5");
    assert.equal(r.modules.core_mod_incident.incident_narrative_outcome, "Engine 1 arrived to find smoke showing.");
  });

  it("returns an editor patch with only the parts that change", () => {
    const patch = catalog.changesPatch(blank(), [ok({ field: "incidentAddress", value: "412 Oak St" })]);
    assert.deepEqual(Object.keys(patch), ["incidentAddress"]);
  });

  it("reports what's missing and describes values in plain words", () => {
    const missing = catalog.missingItems(withType());
    assert.ok(missing.some((m) => /Water supply/.test(m)));
    const f = catalog.agentField("mod_fire.fire_water_supply");
    assert.ok(catalog.describeValue(f, "HYDRANT_LESS_500").length > 0);
    assert.equal(catalog.describeValue(catalog.agentField("core.incident_people_present"), "True"), "Yes");
    assert.equal(catalog.describeValue(catalog.agentField("unit"), { unitId: "E1", arrivalTime: "2026-12-01T14:36" }), "E1: on scene 2026-12-01 14:36");
  });
});

// ---------------------------------------------------------------- the agent loop

function scripted(responses) {
  const calls = [];
  const client = { beta: { messages: { async create(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    const next = responses[calls.length - 1];
    if (!next) throw new Error("no more scripted responses");
    return typeof next === "function" ? next(params) : next;
  } } } };
  return { client, calls };
}
const toolUse = (name, input, id = `tu_${name}`) => ({ model: "claude-opus-5-5", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });
const final = (text) => ({ model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text }] });
const change = (field, { value = "", values = [], op = "set", reason = "You said so" } = {}) => ({ field, op, value, values, reason });

describe("agent turn", () => {
  it("keeps valid proposals, sends refusals back as tool errors, and never applies anything", async () => {
    const { client, calls } = scripted([
      toolUse("propose_changes", { changes: [
        change("core.incident_final_type", { values: [STRUCTURE] }),
        change("mod_fire.fire_water_supply", { value: "HYDRANT" }),
        change("incidentAddress", { value: "412 Oak St" }),
      ] }),
      toolUse("propose_changes", { changes: [change("mod_fire.fire_water_supply", { value: "HYDRANT_LESS_500" })] }, "tu_2"),
      toolUse("check_report", {}, "tu_3"),
      final("I proposed the type, address and water supply. What time were you dispatched?"),
    ]);
    const draft = blank();
    const turn = await agent.runTurn(client, { userContent: "Room and contents fire at 412 Oak St, hydrant", draft, model: "claude-opus-5-5" });
    assert.deepEqual(turn.proposals.map((p) => p.field), ["core.incident_final_type", "incidentAddress", "mod_fire.fire_water_supply"]);
    assert.equal(turn.reply, "I proposed the type, address and water supply. What time were you dispatched?");
    // The refusal went back with close codes; the water supply was valid once the type was proposed.
    const firstResult = JSON.parse(calls[1].messages.at(-1).content[0].content);
    assert.deepEqual(firstResult.proposedForReview, ["core.incident_final_type", "incidentAddress"]);
    assert.equal(firstResult.refused[0].field, "mod_fire.fire_water_supply");
    assert.ok(firstResult.refused[0].closeCodes.includes("HYDRANT_LESS_500"));
    const check = JSON.parse(calls[3].messages.at(-1).content[0].content);
    assert.ok(Array.isArray(check.missingForNeris) && !check.missingForNeris.some((m) => /Water supply/.test(m)));
    // The request: cached system prompt with the catalog, strict tools, refusal fallback.
    assert.equal(calls[0].model, "claude-opus-5-5");
    assert.deepEqual(calls[0].fallbacks, "default");
    assert.equal(calls[0].system[0].cache_control.type, "ephemeral");
    assert.ok(calls[0].system[0].text.includes("HYDRANT_LESS_500 ="));
    assert.ok(calls[0].tools.every((t) => t.strict === true));
    assert.equal(draft.incidentAddress, undefined, "the draft is untouched");
  });

  it("refuses values already on the report or awaiting a decision", async () => {
    const { client } = scripted([
      toolUse("propose_changes", { changes: [change("incidentDate", { value: "2026-12-01" }), change("incidentAddress", { value: "412 Oak St" })] }),
      final("Both of those are already there."),
    ]);
    const turn = await agent.runTurn(client, { userContent: "x", draft: blank(), pending: [{ field: "incidentAddress", op: "set", value: "412 Oak St" }], model: "m" });
    assert.deepEqual(turn.proposals, []);
  });

  it("handles a refusal stop and an empty answer", async () => {
    const refusal = await agent.runTurn(scripted([{ model: "m", stop_reason: "refusal", content: [] }]).client, { userContent: "x", draft: blank(), model: "m" });
    assert.match(refusal.reply, /can't help/);
    const empty = await agent.runTurn(scripted([final("")]).client, { userContent: "x", draft: blank(), model: "m" });
    assert.match(empty.reply, /Tell me a bit more/);
  });

  it("stops after the iteration cap", async () => {
    const loop = Array.from({ length: agent.MAX_ITERATIONS + 2 }, (_, i) => toolUse("check_report", {}, `tu_${i}`));
    const { client, calls } = scripted(loop);
    const turn = await agent.runTurn(client, { userContent: "x", draft: blank(), model: "m" });
    assert.equal(calls.length, agent.MAX_ITERATIONS);
    assert.ok(turn.reply.length > 0);
  });
});
