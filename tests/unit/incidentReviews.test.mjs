// Run: npm run test:unit
// Fire investigations and after action reviews: the pure rules in
// functions/lib/parity/incidentReviews/logic.js and the page helpers in src/lib/incidentReviews/.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  aarPrintHtml, caseReportHtml, custodyRows, correctedIds, escapeHtml, latestEntries, mergeAiDraft, timelineTime,
} from "../../src/lib/incidentReviews/display.js";
import * as display from "../../src/lib/incidentReviews/display.js";

const require = createRequire(import.meta.url);
const logic = require("../../functions/lib/parity/incidentReviews/logic.js");
const { scrubFreeText } = require("../../functions/lib/nerisNarrative.js");

const REPORT = {
  id: "r1",
  reportNumber: "NERIS-2026-001",
  incidentDate: "2026-11-02",
  incidentAddress: "100 Main St",
  incidentTypeSummary: "Room and contents fire",
  modules: { mod_fire: { structure_fire_cause: "INCENDIARY", structure_room_of_origin: "LIVING_SPACE", structure_floor_of_origin: "2", fire_investigation_need: "YES" } },
  workspace: {
    cad: { receivedTime: "2026-11-02T14:00:00Z", dispatchTime: "2026-11-02T14:01:00Z", arrivalTime: "bad" },
    units: [{ unitId: "E1", dispatchTime: "2026-11-02T14:01:00Z", arrivalTime: "2026-11-02T14:06:00Z" }, { unitId: "M2", enrouteTime: "2026-11-02T14:03:00Z" }],
  },
};

describe("investigation pre-fill from NERIS", () => {
  it("maps the NERIS cause to an NFPA 921 classification suggestion", () => {
    assert.equal(logic.nerisCauseClassification("INCENDIARY"), "incendiary");
    assert.equal(logic.nerisCauseClassification("ACT_OF_NATURE"), "natural");
    assert.equal(logic.nerisCauseClassification("NATURAL"), "natural");
    assert.equal(logic.nerisCauseClassification("UNABLE_TO_BE_DETERMINED"), "undetermined");
    assert.equal(logic.nerisCauseClassification("COOKING"), "accidental");
    assert.equal(logic.nerisCauseClassification(""), "");
  });

  it("copies cause, room and floor of origin, and identifiers", () => {
    const p = logic.investigationPrefill(REPORT);
    assert.equal(p.nerisReportNumber, "NERIS-2026-001");
    assert.equal(p.nerisFire.causeCode, "INCENDIARY");
    assert.equal(p.suggested.originArea, "Living space, floor 2");
    assert.equal(p.suggested.heatSource, "Incendiary");
    assert.equal(p.suggested.classification, "incendiary");
    assert.deepEqual(logic.investigationPrefill({}).suggested.classification, "");
  });
});

describe("chain of custody", () => {
  const entry = (seq, prevHash, extra = {}) => {
    const e = { id: `e${seq}`, seq, action: "transfer", from: "A", to: `T${seq}`, at: "2026-11-03T10:00:00.000Z", prevHash, ...extra };
    e.hash = logic.custodyEntryHash(prevHash, e);
    return e;
  };
  const chain = () => {
    const one = entry(1, "", { action: "collected", from: "" });
    const two = entry(2, one.hash);
    const three = entry(3, two.hash, { action: "labSubmission", to: "State lab" });
    return [one, two, three];
  };

  it("canonical JSON doesn't depend on key order", () => {
    assert.equal(logic.canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), logic.canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 }));
  });

  it("verifies an intact chain and catches edits, gaps and re-ordering", () => {
    assert.equal(logic.verifyCustodyChain(chain()).ok, true);
    const edited = chain();
    edited[1].to = "Someone else";
    assert.match(logic.verifyCustodyChain(edited).problems.join(" "), /fingerprint/);
    const gap = chain().filter((e) => e.seq !== 2);
    assert.equal(logic.verifyCustodyChain(gap).ok, false);
    const relinked = chain();
    relinked[2].prevHash = "x";
    assert.equal(logic.verifyCustodyChain(relinked).ok, false);
  });

  it("works out who has the item, skipping voided entries", () => {
    const entries = chain();
    assert.deepEqual(
      (({ status, custodian }) => ({ status, custodian }))(logic.custodyState(entries)),
      { status: "atLab", custodian: "State lab" },
    );
    entries.push(entry(4, entries[2].hash, { action: "void", voidsEntryId: "e3", to: "" }));
    assert.equal(logic.custodyState(entries).custodian, "T2");
    assert.equal(logic.custodyState(entries).status, "inCustody");
  });

  it("refuses actions that can't follow the current state", () => {
    const none = logic.custodyState([]);
    assert.throws(() => logic.assertCustodyAction(none, "transfer"), /collection first/);
    const released = logic.custodyState([{ seq: 1, action: "collected", to: "A" }, { seq: 2, action: "released", to: "Owner" }]);
    assert.equal(released.status, "released");
    assert.throws(() => logic.assertCustodyAction(released, "transfer"), logic.ReviewRuleError);
    const held = logic.custodyState([{ seq: 1, action: "collected", to: "A" }]);
    assert.throws(() => logic.assertCustodyAction(held, "labReturn"), /isn't at a lab/);
    assert.throws(() => logic.assertCustodyAction(held, "collected"), /already collected/);
    logic.assertCustodyAction(held, "transfer");
  });
});

describe("after action review helpers", () => {
  it("builds a timeline from CAD and unit times, oldest first, ignoring bad times", () => {
    const t = logic.buildTimeline(REPORT);
    assert.deepEqual(t.map((x) => [x.unit, x.label]), [
      ["", "Incident: call received"],
      ["", "Incident: dispatched"],
      ["E1", "Dispatched"],
      ["M2", "En route"],
      ["E1", "On scene"],
    ]);
  });

  it("numbers participants instead of naming them, only sends submitted answers, and scrubs text", () => {
    const participants = [{ uid: "u1", name: "Jane Firefighter", unit: "E1", role: "Nozzle" }, { uid: "u2", name: "Bob Captain" }];
    const blocks = logic.participantBlocks([
      { uid: "u2", submittedAt: "x", answers: { happened: "Owner John Smith called 662-555-0100" } },
      { uid: "u1", submittedAt: "x", answers: { planned: "Fire attack", other: "Nothing" } },
      { uid: "u3", submittedAt: "", answers: { planned: "never sent" } },
    ], participants, scrubFreeText);
    assert.equal(blocks.length, 2);
    assert.match(blocks[0], /^<participant id="P1" role="E1, Nozzle">/);
    assert.match(blocks[1], /id="P2"/);
    const all = blocks.join("\n");
    for (const secret of ["Jane", "Bob", "John Smith", "662-555-0100", "never sent"]) assert.ok(!all.includes(secret), secret);
  });

  it("trims the AI draft to the page's sizes and fills defaults", () => {
    const d = logic.normalizeAarDraft({ sustains: Array(20).fill("x"), actionItems: [{ text: "a", priority: "urgent" }, { text: "" }], timeline: [{ time: "14:00", event: "e", source: "made up" }] });
    assert.equal(d.sustains.length, 8);
    assert.deepEqual(d.actionItems, [{ text: "a", ownerRole: "", priority: "medium" }]);
    assert.equal(d.timeline[0].source, "report");
    assert.equal(d.summary, "");
  });

  it("the draft schema requires every field the page shows", () => {
    assert.deepEqual([...logic.AAR_DRAFT_SCHEMA.required].sort(), Object.keys(logic.AAR_DRAFT_SCHEMA.properties).sort());
    assert.equal(logic.AAR_PROMPTS.length, 5);
  });

  it("marks open action items past their due date as overdue", () => {
    assert.equal(logic.actionItemOverdue({ status: "open", dueDate: "2026-01-01" }, "2026-02-01"), true);
    assert.equal(logic.actionItemOverdue({ status: "done", dueDate: "2026-01-01" }, "2026-02-01"), false);
    assert.equal(logic.actionItemOverdue({ status: "open", dueDate: "" }, "2026-02-01"), false);
  });
});

describe("page helpers", () => {
  it("offers the same options the server accepts", () => {
    assert.deepEqual(Object.keys(display.CASE_STATUS_LABELS), logic.CASE_STATUSES);
    assert.deepEqual(Object.keys(display.CAUSE_CLASS_LABELS), logic.CAUSE_CLASSES);
    assert.deepEqual(Object.keys(display.CAUSE_CERTAINTY_LABELS), logic.CAUSE_CERTAINTY);
    assert.deepEqual(Object.keys(display.HYPOTHESIS_RESULT_LABELS), logic.HYPOTHESIS_RESULTS);
    assert.deepEqual(Object.keys(display.EVIDENCE_TYPE_LABELS), logic.EVIDENCE_TYPES);
    assert.deepEqual(Object.keys(display.INTERVIEW_ROLE_LABELS), logic.INTERVIEW_ROLES);
    assert.deepEqual(Object.keys(display.CUSTODY_ACTION_LABELS), Object.keys(logic.CUSTODY_ACTIONS));
    assert.deepEqual(Object.keys(display.ACTION_STATUS_LABELS), logic.ACTION_STATUSES);
    assert.deepEqual(display.AAR_PROMPTS, logic.AAR_PROMPTS);
  });

  it("escapes HTML for printed reports", () => {
    assert.equal(escapeHtml(`<b>"Tom" & 'Jerry'</b>`), "&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;");
  });

  it("knows which log entries were corrected and shows only the latest version", () => {
    const entries = [{ id: "a", createdAt: "1" }, { id: "b", correctsId: "a", createdAt: "2" }, { id: "c", correctsId: "b", createdAt: "3" }, { id: "d", createdAt: "4" }];
    assert.deepEqual([...correctedIds(entries)].sort(), ["a", "b"]);
    assert.deepEqual(latestEntries(entries).map((e) => e.id), ["c", "d"]);
  });

  it("lists custody entries in order with voided ones marked", () => {
    const rows = custodyRows([{ id: "x2", seq: 2, action: "transfer" }, { id: "x1", seq: 1, action: "collected" }, { id: "x3", seq: 3, action: "void", voidsEntryId: "x2" }]);
    assert.deepEqual(rows.map((r) => [r.seq, r.voided]), [[1, false], [2, true], [3, false]]);
  });

  it("merges an AI draft into the facilitator's form without dropping what they wrote", () => {
    const form = { summary: "", happened: "Mine", sustains: ["Keep A"], improves: [], themes: [], actionItems: [{ id: "a1", text: "Existing" }], timeline: [] };
    const draft = { summary: "S", happened: "AI", planned: "P", why: "W", sustains: ["Keep A", "Keep B"], improves: ["Fix C"], themes: [{ title: "T", detail: "D" }], actionItems: [{ text: "New", ownerRole: "Training", priority: "high" }], timeline: [] };
    const merged = mergeAiDraft(form, draft);
    assert.equal(merged.summary, "S");
    assert.equal(merged.happened, "Mine", "filled-in sections are kept");
    assert.deepEqual(merged.sustains, ["Keep A", "Keep B"]);
    assert.deepEqual(merged.actionItems.map((a) => [a.text, a.source]), [["Existing", undefined], ["New", "ai"]]);
    assert.equal(mergeAiDraft(form, draft, { replace: true }).happened, "AI");
  });

  it("prints a case report and an AAR with the record's content, escaped", () => {
    const html = caseReportHtml({
      caseFile: { caseNumber: "FI-2026-0001", title: "Fire <script>", status: "open", cause: { classification: "accidental" }, origin: {}, scene: {}, referral: {}, hypotheses: [], investigators: [{ name: "Inv A" }], narrative: "Line one\nLine two" },
      evidence: [{ id: "e", itemNumber: "E-001", description: "Outlet", custody: { custodian: "Room" } }],
      custody: [{ id: "c", evidenceId: "e", seq: 1, action: "collected", to: "Inv", at: "2026-11-02T10:00:00Z" }],
      photos: [], interviews: [], lab: [], departmentName: "Test FD",
    });
    assert.match(html, /FI-2026-0001/);
    assert.match(html, /Fire &lt;script&gt;/);
    assert.match(html, /E-001/);
    assert.match(html, /Accidental/);
    const aar = aarPrintHtml({ review: { reviewNumber: "AAR-2026-001", title: "Fire", sustains: ["A"], improves: ["B"], actionItems: [{ text: "Do X", ownerName: "Pat", status: "open" }], timeline: [{ at: "2026-11-02T14:00:00Z", label: "Dispatched" }], aiAssisted: { model: "m" } }, departmentName: "Test FD" });
    assert.match(aar, /AAR-2026-001/);
    assert.match(aar, /Do X/);
    assert.match(aar, /AI-assisted draft/);
  });

  it("shows times as 24-hour HH:MM", () => {
    assert.match(timelineTime("2026-11-02T14:05:00Z"), /^\d{2}:\d{2}$/);
    assert.equal(timelineTime(""), "");
  });
});
