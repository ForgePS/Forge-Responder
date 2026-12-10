// PPE & SCBA rules (functions/lib/parity/ppe/logic.js): the NFPA 1850 due-date and
// retirement engine, what a service record changes, status changes, fit tests, seats and
// work order totals; and the browser helpers (src/lib/ppe/ppeDisplay.js) that must agree
// with it.
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as display from "../../src/lib/ppe/ppeDisplay.js";

const require = createRequire(import.meta.url);
const logic = require("../../functions/lib/parity/ppe/logic.js");

const TODAY = "2026-12-10";
const coat = (extra = {}) => ({ id: "c1", category: "coat", status: "in_service", manufactureDate: "2018-04-10", inServiceDate: "2018-07-01", last: {}, ...extra });

describe("dates", () => {
  it("adds years with February 29 becoming February 28", () => {
    assert.equal(logic.addYears("2020-02-29", 1), "2021-02-28");
    assert.equal(logic.addYears("2020-02-29", 4), "2024-02-29");
    assert.equal(logic.addYears("2016-01-31", 10), "2026-01-31");
    assert.equal(logic.addYears("nope", 1), "");
  });

  it("adds days across a leap day and reads dates out of timestamps", () => {
    assert.equal(logic.addDays("2024-02-28", 1), "2024-02-29");
    assert.equal(logic.addDays("2024-01-01", 365), "2024-12-31");
    assert.equal(logic.dateOf("2026-03-01T12:00:00.000Z"), "2026-03-01");
    assert.equal(logic.dateOf("2026-02-30"), "");
  });

  it("calls a due date overdue on the day and soon within the window", () => {
    assert.equal(logic.dueState("2026-12-10", TODAY), "overdue");
    assert.equal(logic.dueState("2026-12-11", TODAY), "soon");
    assert.equal(logic.dueState("2027-01-09", TODAY), "soon");
    assert.equal(logic.dueState("2027-01-10", TODAY), "");
    assert.equal(logic.dueState("", TODAY), "");
  });
});

describe("due-date engine", () => {
  it("starts the yearly clocks at the in-service date and retires ensembles 10 years from manufacture", () => {
    const due = logic.computeDue(coat());
    assert.equal(due.advancedInspection, "2019-07-01");
    assert.equal(due.advancedCleaning, "2019-07-01");
    assert.equal(due.retirement, "2028-04-10");
    assert.equal(due.retirementBasis, "manufacture");
    assert.equal(due.flowTest, "");
    assert.equal(due.hydroTest, "");
    assert.equal(due.next, "2019-07-01");
  });

  it("counts from the last advanced inspection and cleaning", () => {
    const due = logic.computeDue(coat({ last: { advancedInspection: "2026-05-01", advancedCleaning: "2026-08-15" } }));
    assert.equal(due.advancedInspection, "2027-05-01");
    assert.equal(due.advancedCleaning, "2027-08-15");
    assert.equal(due.nextKind, "advancedInspection");
  });

  it("makes advanced cleaning due on the day of contamination", () => {
    const due = logic.computeDue(coat({ status: "contaminated", contaminatedAt: "2026-12-01", last: { advancedCleaning: "2026-11-01" } }));
    assert.equal(due.advancedCleaning, "2026-12-01");
  });

  it("estimates retirement from the in-service date when the manufacture date is missing", () => {
    const due = logic.computeDue(coat({ manufactureDate: "" }));
    assert.equal(due.retirement, "2028-07-01");
    assert.equal(due.retirementBasis, "estimated");
  });

  it("handles SCBA: packs flow test yearly and retire at 15 years; cylinders hydro every 5 years; composite life 15 years", () => {
    const pack = logic.computeDue({ category: "scba_pack", status: "in_service", manufactureDate: "2015-03-01", last: { flowTest: "2026-02-01" } });
    assert.equal(pack.flowTest, "2027-02-01");
    assert.equal(pack.retirement, "2030-03-01");
    assert.equal(pack.advancedCleaning, "");
    const composite = logic.computeDue({ category: "scba_cylinder", cylinderType: "composite", status: "in_service", manufactureDate: "2014-06-01", last: { hydroTest: "2024-05-20" } });
    assert.equal(composite.hydroTest, "2029-05-20");
    assert.equal(composite.retirement, "2029-06-01");
    const aluminum = logic.computeDue({ category: "scba_cylinder", cylinderType: "aluminum", status: "in_service", manufactureDate: "2014-06-01" });
    assert.equal(aluminum.hydroTest, "2019-06-01");
    assert.equal(aluminum.retirement, "");
    const facepiece = logic.computeDue({ category: "scba_facepiece", status: "in_service", manufactureDate: "2020-01-01" });
    assert.equal(facepiece.retirement, "2035-01-01");
    assert.ok(facepiece.advancedCleaning);
  });

  it("puts nothing due on station wear's retirement or on retired gear", () => {
    const station = logic.computeDue({ category: "station", status: "in_service", manufactureDate: "2020-01-01" });
    assert.equal(station.retirement, "");
    assert.equal(station.advancedInspection, "");
    assert.equal(logic.computeDue(coat({ status: "retired" })).next, "");
  });

  it("uses stricter department intervals", () => {
    const due = logic.computeDue(coat(), { advancedInspectionDays: 180, ensembleRetirementYears: 8 });
    assert.equal(due.advancedInspection, "2018-12-28");
    assert.equal(due.retirement, "2026-04-10");
  });

  it("refuses settings looser than NFPA 1850", () => {
    assert.throws(() => logic.cleanSettings({ advancedInspectionDays: 400 }), logic.PpeRuleError);
    assert.throws(() => logic.cleanSettings({ ensembleRetirementYears: 12 }), /1 to 10/);
    assert.throws(() => logic.cleanSettings({ hydroTestYears: 2.5 }), /whole number/);
    assert.deepEqual(logic.cleanSettings({}), { ...logic.DEFAULT_SETTINGS });
    assert.equal(logic.cleanSettings({ fitTestDays: "180" }).fitTestDays, 180);
  });

  it("lists what's due soonest first, with a wider window for retirement", () => {
    const item = coat({ last: { advancedInspection: "2025-12-01", advancedCleaning: "2026-01-01" }, manufactureDate: "2017-03-01" });
    const due = logic.dueItems(item, TODAY);
    assert.deepEqual(due.map((d) => [d.kind, d.state]), [["advancedInspection", "overdue"], ["advancedCleaning", "soon"], ["retirement", "soon"]]);
  });
});

describe("compliance view", () => {
  it("counts overdue inspections, cleanings, tests and retirement once per item", () => {
    const items = [
      coat({ id: "a", last: { advancedInspection: "2025-01-01", advancedCleaning: "2025-01-01" } }),
      coat({ id: "b", last: { advancedInspection: "2026-10-01", advancedCleaning: "2026-10-01" }, manufactureDate: "2022-01-01" }),
      coat({ id: "c", status: "contaminated", contaminatedAt: "2026-12-05", last: { advancedInspection: "2026-10-01", advancedCleaning: "2026-10-01" }, manufactureDate: "2022-01-01" }),
      { id: "d", category: "scba_pack", status: "out_for_service", manufactureDate: "2010-01-01", last: { flowTest: "2025-06-01" } },
      coat({ id: "e", status: "retired" }),
    ];
    const s = logic.complianceSummary(items, TODAY);
    assert.equal(s.activeCount, 4);
    // SCBA packs have a yearly advanced inspection too.
    assert.deepEqual(s.lists.inspectionOverdue.map((i) => i.id), ["a", "d"]);
    assert.deepEqual(s.lists.cleaningOverdue.map((i) => i.id), ["a", "c"]);
    assert.deepEqual(s.lists.flowTestOverdue.map((i) => i.id), ["d"]);
    assert.deepEqual(s.lists.retirementPast.map((i) => i.id), ["d"]);
    assert.deepEqual(s.lists.contaminated.map((i) => i.id), ["c"]);
    assert.deepEqual(s.lists.outForService.map((i) => i.id), ["d"]);
    assert.equal(s.compliantCount, 1);
    assert.equal(s.compliancePercent, 25);
  });

  it("the browser's summary from stored due dates matches the server's", () => {
    const items = [
      coat({ id: "a", last: { advancedInspection: "2025-01-01" } }),
      coat({ id: "b", manufactureDate: "2017-02-01", last: { advancedInspection: "2026-12-20", advancedCleaning: "2026-11-01" } }),
      { id: "c", category: "scba_cylinder", cylinderType: "composite", status: "in_service", manufactureDate: "2012-01-01", last: { hydroTest: "2022-01-01" } },
      { id: "d", category: "scba_pack", status: "in_service", manufactureDate: "2019-01-01", last: { flowTest: "2026-01-02" } },
    ].map((i) => ({ ...i, due: logic.computeDue(i) }));
    const server = logic.complianceSummary(items, TODAY);
    const client = display.complianceSummary(items, TODAY);
    const ids = (s) => Object.fromEntries(Object.entries(s.lists).map(([k, v]) => [k, v.map((i) => i.id)]));
    assert.deepEqual(ids(client), ids(server));
    assert.equal(client.compliancePercent, server.compliancePercent);
    for (const item of items) assert.deepEqual(display.dueItems(item, TODAY), logic.dueItems(item, TODAY));
  });
});

describe("service records", () => {
  it("a passing advanced inspection also counts as a routine one", () => {
    const u = logic.applyService(coat(), { type: "advanced_inspection", result: "pass", performedOn: "2026-12-01" });
    assert.equal(u.last.advancedInspection, "2026-12-01");
    assert.equal(u.last.routineInspection, "2026-12-01");
    assert.equal(u.status, "in_service");
  });

  it("never moves a last date backwards", () => {
    const u = logic.applyService(coat({ last: { advancedCleaning: "2026-11-01" } }), { type: "advanced_cleaning", performedOn: "2026-10-01" });
    assert.equal(u.last.advancedCleaning, "2026-11-01");
  });

  it("a failed inspection takes the item out with the findings; it doesn't count as done", () => {
    const u = logic.applyService(coat(), { type: "routine_inspection", result: "fail", performedOn: "2026-12-01", findings: "Torn knee" });
    assert.equal(u.status, "out_for_service");
    assert.equal(u.openProblem.description, "Torn knee");
    assert.equal(u.last.routineInspection, undefined);
  });

  it("cleaning ends contamination; a repair alone doesn't", () => {
    const dirty = coat({ status: "contaminated", contaminatedAt: "2026-12-01" });
    assert.equal(logic.applyService(dirty, { type: "repair", performedOn: "2026-12-02" }).status, "contaminated");
    const clean = logic.applyService(dirty, { type: "advanced_cleaning", performedOn: "2026-12-02" });
    assert.equal(clean.status, "in_service");
    assert.equal(clean.contaminatedAt, "");
    const damagedAndDirty = coat({ status: "contaminated", contaminatedAt: "2026-12-01", openProblem: { description: "Torn" } });
    assert.equal(logic.applyService(damagedAndDirty, { type: "specialized_cleaning", performedOn: "2026-12-02" }).status, "out_for_service");
  });

  it("a repair returns damaged gear to service", () => {
    const u = logic.applyService(coat({ status: "out_for_service", openProblem: { description: "Torn" } }), { type: "repair", performedOn: "2026-12-02" });
    assert.equal(u.status, "in_service");
    assert.equal(u.openProblem, null);
  });

  it("refuses retired gear, unknown work and a missing date", () => {
    assert.throws(() => logic.applyService(coat({ status: "retired" }), { type: "repair", performedOn: "2026-12-02" }), /Retired/);
    assert.throws(() => logic.applyService(coat(), { type: "polish", performedOn: "2026-12-02" }), /what was done/);
    assert.throws(() => logic.applyService(coat(), { type: "repair" }), /date/);
  });

  it("guards manual status changes", () => {
    assert.throws(() => logic.assertStatusChange("in_service", "contaminated"), /Report contamination/);
    assert.throws(() => logic.assertStatusChange("contaminated", "in_service"), /cleaning/);
    assert.throws(() => logic.assertStatusChange("retired", "retired"), /already/);
    logic.assertStatusChange("contaminated", "out_for_service");
    logic.assertStatusChange("in_service", "retired");
  });
});

describe("SCBA, seats and work orders", () => {
  it("fit tests are due a year after a pass; a failed test leaves the member not cleared", () => {
    assert.equal(logic.fitTestDue({ result: "pass", testedOn: "2026-03-01" }), "2027-03-01");
    assert.equal(logic.fitTestDue({ result: "fail", testedOn: "2026-03-01" }), "");
    const tests = [
      { personId: "P1", personName: "Pat", testedOn: "2025-11-01", result: "pass", nextDue: "2026-11-01" },
      { personId: "P1", personName: "Pat", testedOn: "2026-12-01", result: "pass", nextDue: "2027-12-01" },
      { personId: "P2", personName: "Ann", testedOn: "2026-12-01", result: "fail" },
      { personId: "P3", personName: "Zed", testedOn: "2025-12-20", result: "pass", nextDue: "2026-12-20" },
    ];
    const status = logic.fitTestStatus(tests, TODAY);
    assert.deepEqual(status.map((s) => [s.personName, s.state]), [["Ann", "failed"], ["Pat", ""], ["Zed", "soon"]]);
    assert.deepEqual(display.fitTestStatus(tests, TODAY).map((s) => s.state), status.map((s) => s.state));
  });

  it("seat keys ignore case and punctuation", () => {
    assert.equal(logic.seatKey("E1", "Officer"), logic.seatKey("E1", "officer "));
    assert.equal(logic.seatKey("E1", ""), "");
  });

  it("totals work order charges", () => {
    assert.deepEqual(logic.workOrderTotals([{ charge: 10.1, returned: true }, { charge: null }, { charge: 5.25, returned: true }]), { lineCount: 3, returnedCount: 2, total: 15.35 });
  });
});

describe("browser constants match the server", () => {
  it("categories, statuses, services, due kinds and settings", () => {
    assert.deepEqual(display.CATEGORIES, logic.CATEGORIES);
    assert.deepEqual(display.SCBA_CATEGORIES, logic.SCBA_CATEGORIES);
    assert.deepEqual(display.CATEGORY_LABELS, logic.CATEGORY_LABELS);
    assert.deepEqual(display.STATUSES, logic.STATUSES);
    assert.deepEqual(Object.fromEntries(display.STATUSES.map((s) => [s, display.STATUS_INFO[s].label])), logic.STATUS_LABELS);
    assert.deepEqual(display.CYLINDER_TYPES, logic.CYLINDER_TYPES);
    assert.deepEqual(display.SERVICE_TYPES, logic.SERVICE_TYPES);
    assert.deepEqual(display.SERVICE_LABELS, logic.SERVICE_LABELS);
    assert.deepEqual(display.INSPECTION_TYPES, logic.INSPECTION_TYPES);
    assert.deepEqual(display.DUE_KINDS, logic.DUE_KINDS);
    assert.deepEqual(display.DUE_LABELS, logic.DUE_LABELS);
    assert.deepEqual({ ...display.DEFAULT_SETTINGS }, { ...logic.DEFAULT_SETTINGS });
    assert.deepEqual(display.SETTING_LIMITS, logic.SETTING_LIMITS);
    assert.deepEqual(display.SETTING_LABELS, logic.SETTING_LABELS);
  });
});

describe("browser helpers", () => {
  it("finds gear by label address, ID number or serial", () => {
    const items = [{ id: "G-1", itemNumber: "C-101", serialNumber: "GX 123", category: "coat" }, { id: "G-2", itemNumber: "PK-1", category: "scba_pack" }];
    assert.deepEqual(display.findGear("https://app.example/?page=ppe-and-gear&gear=G-2", items).map((i) => i.id), ["G-2"]);
    assert.deepEqual(display.findGear("c101", items).map((i) => i.id), ["G-1"]);
    assert.deepEqual(display.findGear("gx-123", items).map((i) => i.id), ["G-1"]);
    assert.deepEqual(display.findGear("", items), []);
  });

  it("label addresses open the SCBA page for SCBA parts", () => {
    const loc = { origin: "https://app.example", pathname: "/" };
    assert.equal(display.gearUrl({ id: "G-1", category: "coat" }, loc), "https://app.example/?page=ppe-and-gear&gear=G-1");
    assert.equal(display.gearUrl({ id: "G-2", category: "scba_pack" }, loc), "https://app.example/?page=scba&gear=G-2");
  });

  it("abilities follow permissions, status and work orders", () => {
    const item = { status: "in_service", category: "scba_pack" };
    assert.equal(display.gearAbilities(item, { view: true }).service, false);
    assert.equal(display.gearAbilities(item, { service: true }).service, true);
    assert.equal(display.gearAbilities(item, { service: true }).assign, false);
    assert.equal(display.gearAbilities({ ...item, workOrderId: "WO-1" }, { manage: true }).service, false);
    assert.equal(display.gearAbilities({ ...item, status: "retired" }, { manage: true }).flowTest, false);
    assert.equal(display.gearAbilities(item, { manage: true }).seat, true);
  });

  it("badges say what's overdue and when retirement comes", () => {
    const item = { status: "in_service", due: { advancedInspection: "2026-12-01", retirement: "2027-03-01" } };
    assert.deepEqual(display.dueBadges(item, TODAY).map((b) => b.tone), ["critical", "warning"]);
    assert.equal(display.dueBadges(item, TODAY)[0].label, "Advanced inspection overdue");
  });
});
