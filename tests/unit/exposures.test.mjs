// Health & exposure records: the server's pure rules (functions/lib/parity/exposures/logic.js),
// the browser's mirror of them and its due-date, compliance and export helpers
// (src/lib/exposures/exposureLogic.js), and the NERIS incident options.
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as client from "../../src/lib/exposures/exposureLogic.js";

const { incidentOptions } = client;

const require = createRequire(import.meta.url);
const logic = require("../../functions/lib/parity/exposures/logic.js");

const TODAY = "2026-12-10";
const ruleError = (fn, pattern) => assert.throws(fn, (e) => e instanceof logic.ExposureRuleError && (!pattern || pattern.test(e.message)));

describe("client lists mirror the server", () => {
  it("has the same keys and labels", () => {
    for (const name of ["EXPOSURE_TYPES", "EXPOSURE_ROUTES", "PPE_WORN", "PPE_CONDITIONS", "SCBA_USE", "MEDICAL_EVALUATION",
      "EXPOSURE_STATUSES", "FOLLOW_UP_STATUSES", "HEALTH_RECORD_STATUSES", "HEALTH_RECORD_TYPES", "HEALTH_SUBTYPES", "HEALTH_RESULTS"]) {
      assert.deepEqual(client[name], logic[name], name);
    }
    assert.deepEqual(client.DEFAULT_SETTINGS, { ...logic.DEFAULT_SETTINGS, intervals: { ...logic.DEFAULT_SETTINGS.intervals } });
  });

  it("works out the same next due dates", () => {
    for (const [type, subtypes] of [["physical", [""]], ["vaccination", Object.keys(logic.HEALTH_SUBTYPES.vaccination)],
      ["cancerScreening", Object.keys(logic.HEALTH_SUBTYPES.cancerScreening)], ["other", [""]]]) {
      for (const sub of subtypes) {
        assert.equal(client.intervalMonths(type, sub), logic.intervalMonths(type, sub), `${type}/${sub}`);
      }
    }
    for (const [date, months] of [["2026-01-31", 1], ["2024-02-29", 12], ["2026-12-15", 1], ["2026-05-05", 120]]) {
      assert.equal(client.addMonths(date, months), logic.addMonths(date, months));
    }
  });
});

describe("dates", () => {
  it("adds months, keeping month ends valid", () => {
    assert.equal(logic.addMonths("2026-01-31", 1), "2026-02-28");
    assert.equal(logic.addMonths("2024-02-29", 12), "2025-02-28");
    assert.equal(logic.addMonths("2026-12-15", 1), "2027-01-15");
    assert.equal(logic.addMonths("2026-03-10", 0), "");
    assert.equal(logic.addMonths("bad", 12), "");
  });

  it("classifies due dates", () => {
    assert.equal(logic.dueStatus("2026-12-09", TODAY), "overdue");
    assert.equal(logic.dueStatus("2026-12-10", TODAY), "dueSoon");
    assert.equal(logic.dueStatus("2027-01-09", TODAY, 30), "dueSoon");
    assert.equal(logic.dueStatus("2027-01-10", TODAY, 30), "ok");
    assert.equal(logic.dueStatus("", TODAY), "");
  });

  it("refuses impossible dates", () => {
    assert.equal(logic.isDate("2026-02-30"), false);
    assert.equal(logic.isDate("2026-02-28"), true);
  });
});

describe("CAS numbers", () => {
  it("accepts valid numbers and normalizes dashes", () => {
    assert.equal(logic.normalizeCas("50-00-0"), "50-00-0"); // formaldehyde
    assert.equal(logic.normalizeCas("71-43-2"), "71-43-2"); // benzene
    assert.equal(logic.normalizeCas("7732-18-5"), "7732-18-5"); // water
    assert.equal(logic.normalizeCas("7732185"), "7732-18-5");
    assert.equal(logic.normalizeCas("335-67-1"), "335-67-1"); // PFOA
    assert.equal(logic.normalizeCas(""), "");
  });

  it("refuses a wrong check digit or format", () => {
    assert.equal(logic.normalizeCas("50-00-1"), null);
    assert.equal(logic.normalizeCas("1-00-0"), null);
    assert.equal(logic.normalizeCas("abc"), null);
  });
});

describe("exposure fields", () => {
  const base = { type: "smoke", occurredDate: "2026-12-01" };

  it("cleans a full report", () => {
    const f = logic.cleanExposureFields({
      ...base, occurredTime: "14:05", durationMinutes: "45", routes: ["inhalation", "skin", "skin"], ppeWorn: ["scba", "hood"],
      scbaUse: "partial", scbaNote: "Off during overhaul", decon: { grossOnScene: true, showerWithinHour: "yes" },
      gearItemIds: ["PPE-1", "PPE-1", "PPE-2"], medicalEvaluation: { status: "completed", date: "2026-12-02", provider: "ER" },
      substances: [{ name: "Benzene", casNumber: "71432" }, { name: "", casNumber: "" }],
    }, TODAY);
    assert.equal(f.durationMinutes, 45);
    assert.deepEqual(f.routes, ["inhalation", "skin"]);
    assert.deepEqual(f.gearItemIds, ["PPE-1", "PPE-2"]);
    assert.equal(f.decon.grossOnScene, true);
    assert.equal(f.decon.showerWithinHour, false, "only true counts");
    assert.deepEqual(f.substances, [{ name: "Benzene", casNumber: "71-43-2", unNumber: "" }]);
    assert.equal(f.ppeCondition, "unknown");
  });

  it("refuses what doesn't make sense", () => {
    ruleError(() => logic.cleanExposureFields({ ...base, type: "radiation" }, TODAY), /type of exposure/);
    ruleError(() => logic.cleanExposureFields({ ...base, occurredDate: "" }, TODAY), /required/);
    ruleError(() => logic.cleanExposureFields({ ...base, occurredDate: "2026-12-20" }, TODAY), /future/);
    ruleError(() => logic.cleanExposureFields({ ...base, occurredTime: "25:00" }, TODAY), /HH:MM/);
    ruleError(() => logic.cleanExposureFields({ ...base, durationMinutes: -5 }, TODAY), /Duration/);
    ruleError(() => logic.cleanExposureFields({ ...base, routes: ["telepathy"] }, TODAY), /routes/i);
    ruleError(() => logic.cleanExposureFields({ ...base, type: "hazmat" }, TODAY), /chemical/);
    ruleError(() => logic.cleanExposureFields({ ...base, type: "other" }, TODAY), /what the exposure was/);
    ruleError(() => logic.cleanExposureFields({ ...base, substances: [{ name: "X", casNumber: "50-00-1" }] }, TODAY), /CAS/);
    ruleError(() => logic.cleanExposureFields({ ...base, medicalEvaluation: { status: "completed" } }, TODAY), /date of the medical/);
    ruleError(() => logic.cleanExposureFields({ ...base, gearItemIds: ["a/b"] }, TODAY), /gear item/);
  });

  it("accepts a hazmat exposure named by agent only", () => {
    const f = logic.cleanExposureFields({ ...base, type: "hazmat", agent: "Unknown white powder" }, TODAY);
    assert.equal(f.agent, "Unknown white powder");
  });
});

describe("health records", () => {
  it("computes the next due date from the department's interval", () => {
    const r = logic.cleanHealthRecordFields({ type: "physical", date: "2026-03-15", result: "cleared" }, TODAY);
    assert.equal(r.nextDueDate, "2027-03-15");
    assert.equal(r.nextDueComputed, true);
    const custom = logic.cleanHealthRecordFields({ type: "physical", date: "2026-03-15" }, TODAY, logic.withDefaults({ intervals: { physical: 24 } }));
    assert.equal(custom.nextDueDate, "2028-03-15");
  });

  it("uses a vaccine's own schedule and keeps one-time vaccines without a due date", () => {
    assert.equal(logic.cleanHealthRecordFields({ type: "vaccination", subtype: "tdap", date: "2026-01-01" }, TODAY).nextDueDate, "2036-01-01");
    assert.equal(logic.cleanHealthRecordFields({ type: "vaccination", subtype: "influenza", date: "2026-10-01" }, TODAY).nextDueDate, "2027-10-01");
    const hepB = logic.cleanHealthRecordFields({ type: "vaccination", subtype: "hepB", date: "2026-01-01", doseNumber: 2 }, TODAY);
    assert.equal(hepB.nextDueDate, "");
    assert.equal(hepB.doseNumber, 2);
    assert.equal(hepB.result, "completed");
  });

  it("keeps a date set by hand", () => {
    const r = logic.cleanHealthRecordFields({ type: "cancerScreening", subtype: "colorectal", date: "2026-01-01", nextDueDate: "2031-01-01" }, TODAY);
    assert.equal(r.nextDueDate, "2031-01-01");
    assert.equal(r.nextDueComputed, false);
  });

  it("refuses bad input", () => {
    ruleError(() => logic.cleanHealthRecordFields({ type: "xray", date: "2026-01-01" }, TODAY), /type of health record/);
    ruleError(() => logic.cleanHealthRecordFields({ type: "vaccination", date: "2026-01-01" }, TODAY), /vaccine/);
    ruleError(() => logic.cleanHealthRecordFields({ type: "other", date: "2026-01-01" }, TODAY), /what it was/);
    ruleError(() => logic.cleanHealthRecordFields({ type: "physical", date: "2027-01-01" }, TODAY), /future/);
    ruleError(() => logic.cleanHealthRecordFields({ type: "physical", date: "2026-01-01", nextDueDate: "2025-01-01" }, TODAY), /after the date/);
  });

  it("cleans settings", () => {
    const s = logic.cleanSettings({ dueSoonDays: 45, intervals: { physical: 24 }, requiredTypes: ["physical"] });
    assert.equal(s.intervals.physical, 24);
    assert.equal(s.intervals.fitness, 12);
    assert.deepEqual(s.requiredTypes, ["physical"]);
    ruleError(() => logic.cleanSettings({ dueSoonDays: 0 }), /180/);
    ruleError(() => logic.cleanSettings({ intervals: { physical: 500 } }), /120/);
    ruleError(() => logic.cleanSettings({ requiredTypes: ["nope"] }), /list/);
  });
});

describe("status and ownership", () => {
  it("moves reported -> reviewed -> closed, with reopen and void", () => {
    assert.equal(logic.nextStatus({ status: "reported" }, "review"), "reviewed");
    assert.equal(logic.nextStatus({ status: "reviewed" }, "close"), "closed");
    assert.equal(logic.nextStatus({ status: "closed" }, "reopen"), "reported");
    assert.equal(logic.nextStatus({ status: "reviewed" }, "void"), "voided");
    ruleError(() => logic.nextStatus({ status: "reported" }, "close"), /Review/);
    ruleError(() => logic.nextStatus({ status: "reviewed", followUps: [{ status: "open" }, { status: "done" }] }, "close"), /1 open follow-up/);
    ruleError(() => logic.nextStatus({ status: "voided" }, "reopen"), /voided/);
    ruleError(() => logic.nextStatus({ status: "reported" }, "reopen"), /already open/);
  });

  it("matches a record to its member by sign-in or personnel id, on both sides", () => {
    const record = { memberUid: "u1", personnelId: "P-1" };
    for (const fn of [logic.isOwnRecord, client.isOwnRecordForUser]) {
      assert.equal(fn(record, { uid: "u1", personnelId: "" }), true);
      assert.equal(fn(record, { uid: "u2", personnelId: "P-1" }), true);
      assert.equal(fn(record, { uid: "u2", personnelId: "P-2" }), false);
      assert.equal(fn({ memberUid: "", personnelId: "" }, { uid: "", personnelId: "" }), false);
    }
  });

  it("puts documents in the member's folder", () => {
    assert.equal(logic.documentPrefix("d1", { id: "EXP-1", memberUid: "u1" }), "parity/d1/exposures/u1/EXP-1/");
    assert.equal(logic.documentPrefix("d1", { id: "HR-1", memberUid: "" }), "parity/d1/exposures/unlinked/HR-1/");
    assert.ok(logic.DOCUMENT_NAME.test("abcdef123456.pdf"));
    assert.ok(!logic.DOCUMENT_NAME.test("../x.pdf"));
  });
});

describe("due items and compliance", () => {
  const health = [
    { id: "h1", personnelId: "P-1", type: "physical", date: "2025-11-01", nextDueDate: "2026-11-01" },
    { id: "h2", personnelId: "P-1", type: "physical", date: "2024-11-01", nextDueDate: "2025-11-01" },
    { id: "h3", personnelId: "P-1", type: "vaccination", subtype: "influenza", date: "2025-12-20", nextDueDate: "2026-12-20" },
    { id: "h4", personnelId: "P-1", type: "vaccination", subtype: "hepB", date: "2020-01-01", nextDueDate: "" },
    { id: "h5", personnelId: "P-2", type: "respiratorClearance", date: "2026-06-01", nextDueDate: "2027-06-01" },
    { id: "h6", personnelId: "P-2", type: "physical", date: "2026-06-01", nextDueDate: "2026-01-01", status: "voided" },
  ];
  const exposures = [
    { id: "e1", personnelId: "P-1", type: "smoke", occurredDate: "2026-11-01", status: "reviewed",
      followUps: [{ id: "f1", action: "Blood draw", dueDate: "2026-12-01", status: "open" }, { id: "f2", action: "Done", status: "done" }] },
    { id: "e2", personnelId: "P-1", type: "smoke", occurredDate: "2026-10-01", status: "closed", followUps: [{ id: "f3", action: "Old", status: "open" }] },
  ];

  it("lists one member's due items, latest record of each kind only", () => {
    const items = client.memberDueItems({ exposures: exposures.filter((e) => e.personnelId === "P-1"), healthRecords: health.filter((h) => h.personnelId === "P-1"), today: TODAY });
    const summary = items.map((i) => `${i.label}:${i.status}`);
    assert.deepEqual(summary, [
      "Annual medical exam (NFPA 1582):overdue",
      "Blood draw:overdue",
      "Respirator medical clearance:missing",
      "Vaccination: Influenza:dueSoon",
    ]);
  });

  it("ranks members by what needs attention, skipping voided records and inactive members", () => {
    const people = [{ id: "P-1", firstName: "Ann", lastName: "Lee" }, { id: "P-2", name: "Bo Diaz" }, { id: "P-3", name: "Retired Rae", status: "Retired" }];
    const rows = client.departmentCompliance({ people, exposures, healthRecords: health, today: TODAY });
    assert.deepEqual(rows.map((r) => [r.name, r.overdue, r.dueSoon, r.missing]), [["Ann Lee", 2, 1, 1], ["Bo Diaz", 0, 0, 1]]);
  });
});

describe("history export", () => {
  const history = {
    member: { name: "Ann Lee", personnelId: "P-1" },
    generatedAt: "2026-12-10T15:00:00.000Z",
    exposures: [{
      id: "e1", type: "hazmat", occurredDate: "2026-11-01", occurredTime: "10:00", status: "reviewed", agent: "=HYPERLINK(\"x\")",
      substances: [{ name: "Benzene", casNumber: "71-43-2" }], routes: ["inhalation"], ppeWorn: ["scba"], scbaUse: "entire",
      decon: { grossOnScene: true }, description: "Line 1, \"quoted\"\nLine 2", incident: { incidentNumber: "26-100", incidentAddress: "1 Main St" },
      followUps: [{ action: "Blood draw", status: "open", dueDate: "2026-12-01" }], documents: [{ name: "er.pdf" }],
    }],
    healthRecords: [{ id: "h1", type: "physical", date: "2026-01-05", result: "cleared", nextDueDate: "2027-01-05", provider: "City Clinic" }],
  };

  it("writes CSV with escaped cells and neutralized formulas", () => {
    const csv = client.historyCsv(history);
    const lines = csv.split("\r\n");
    assert.match(lines[0], /Ann Lee/);
    assert.equal(lines[3], client.HISTORY_COLUMNS.join(","));
    assert.match(csv, /"Line 1, ""quoted""\nLine 2"/);
    assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
    assert.match(csv, /Benzene \(CAS 71-43-2\)/);
    assert.match(csv, /Health record,2026-01-05,,Annual medical exam \(NFPA 1582\)/);
    // The health row lines up with the header (its cells hold no commas, so a split is exact).
    const healthLine = lines.find((l) => l.startsWith("Health record,"));
    assert.equal(healthLine.split(",").length, client.HISTORY_COLUMNS.length);
  });

  it("quotes cells correctly", () => {
    assert.equal(client.csvCell("a,b"), "\"a,b\"");
    assert.equal(client.csvCell("-5"), "'-5");
    assert.equal(client.csvCell(null), "");
    assert.equal(client.csvCell("plain"), "plain");
  });

  it("builds a printable page with everything escaped", () => {
    const html = client.historyPrintHtml({ ...history, departmentName: "Station <1>", exposures: [{ ...history.exposures[0], symptoms: "<script>alert(1)</script>" }] });
    assert.match(html, /CONFIDENTIAL/);
    assert.match(html, /Station &lt;1&gt;/);
    assert.ok(!html.includes("<script>alert(1)</script>"));
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /26-100/);
    assert.match(html, /City Clinic/);
  });

  it("names the file after the member", () => {
    assert.equal(client.historyFileName({ name: "Ann O'Lee" }, "csv", TODAY), "exposure-history-Ann-O-Lee-2026-12-10.csv");
  });
});

describe("forms and filters", () => {
  it("round-trips a saved exposure into the form and back", () => {
    const saved = { id: "e1", type: "smoke", occurredDate: "2026-11-01", durationMinutes: 30, incident: { nerisReportId: "N1", incidentNumber: "26-1" }, decon: { grossOnScene: true }, updatedAt: "t1", personnelId: "P-1" };
    const form = client.exposureToForm(saved);
    assert.equal(form.nerisReportId, "N1");
    assert.equal(form.decon.grossOnScene, true);
    assert.equal(form.decon.skinWipes, false);
    assert.equal(form.expectedUpdatedAt, "t1");
    assert.equal(client.exposurePayload({ ...form, durationMinutes: "" }).durationMinutes, null);
    assert.equal(client.exposurePayload(form).durationMinutes, 30);
  });

  it("filters exposures; voided only when asked", () => {
    const list = [
      { id: "1", type: "smoke", status: "reported", occurredDate: "2026-11-01", memberName: "Ann" },
      { id: "2", type: "noise", status: "closed", occurredDate: "2026-10-01", memberName: "Bo" },
      { id: "3", type: "smoke", status: "voided", occurredDate: "2026-09-01", memberName: "Cy" },
    ];
    assert.deepEqual(client.filterExposures(list, { status: "open" }).map((e) => e.id), ["1"]);
    assert.deepEqual(client.filterExposures(list, {}).map((e) => e.id), ["1", "2"]);
    assert.deepEqual(client.filterExposures(list, { status: "voided" }).map((e) => e.id), ["3"]);
    assert.deepEqual(client.filterExposures(list, { query: "bo" }).map((e) => e.id), ["2"]);
    assert.deepEqual(client.filterExposures(list, { from: "2026-10-15" }).map((e) => e.id), ["1"]);
  });

  it("labels health records with their subtype", () => {
    assert.equal(client.healthRecordLabel({ type: "vaccination", subtype: "hepB", doseNumber: 3 }), "Vaccination: Hepatitis B (dose 3)");
    assert.equal(client.healthRecordLabel({ type: "cancerScreening", subtype: "other", otherLabel: "Oral" }), "Cancer screening: Oral");
    assert.equal(client.healthRecordLabel({ type: "other", otherLabel: "Eye exam" }), "Eye exam");
  });

  it("lists NERIS reports newest first", () => {
    const options = incidentOptions([
      { id: "a", reportNumber: "N-1", incidentDate: "2026-01-01" },
      { id: "b", reportNumber: "N-2", incidentDate: "2026-03-01", incidentAddress: "2 Elm" },
      { reportNumber: "no id" },
    ]);
    assert.deepEqual(options.map((o) => o.id), ["b", "a"]);
  });
});
