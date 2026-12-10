/**
 * The two NERIS Analytics fixes made by the performance workstream
 * (src/lib/neris/analytics.js): call processing that read as 100% compliant, and
 * casualty / loss totals that read as 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAnnualSurveyTotals, buildNfpa1710Metrics, extractIncidentTimings, readCasualties, readPropertyLoss } from "../../src/lib/neris/analytics.js";
import { toCsv } from "../../src/lib/performance/exportTables.js";

const report = (id, cad = {}, workspace = {}) => ({ id, reportNumber: id, incidentDate: "2026-10-20", workspace: { cad, ...workspace } });

test("call processing: received copied into dispatched (same second) isn't a perfect 0 s", () => {
  const copied = report("A", { receivedTime: "2026-10-20T14:00:00", dispatchTime: "2026-10-20T14:00:00" });
  const t = extractIncidentTimings(copied);
  assert.equal(t.callProcessingSeconds, null);
  assert.equal(t.callProcessingCopied, true);
  const real = report("B", { receivedTime: "2026-10-20T14:00:00", dispatchTime: "2026-10-20T14:01:30" });
  const m = buildNfpa1710Metrics([copied, real, copied]);
  assert.equal(m.compliance.callProcessingSeconds.measured, 1);
  assert.equal(m.compliance.callProcessingSeconds.percentage, 0, "the one real call took 90 s");
  assert.equal(m.copiedCallProcessing, 2);
});

test("call processing: minute-precision times may really be under a minute, so they still count", () => {
  const t = extractIncidentTimings(report("A", { receivedTime: "2026-10-20T14:00", dispatchTime: "2026-10-20T14:00" }));
  assert.equal(t.callProcessingSeconds, 0);
  assert.equal(t.callProcessingCopied, false);
});

test("call processing is judged against NFPA 1710's 64 seconds", () => {
  const r = report("A", { receivedTime: "2026-10-20T14:00:00", dispatchTime: "2026-10-20T14:01:03" });
  const m = buildNfpa1710Metrics([r]);
  assert.equal(m.compliance.callProcessingSeconds.benchmark, 64);
  assert.equal(m.compliance.callProcessingSeconds.percentage, 100);
});

test("casualties and losses typed with commas or dollar signs are counted, not zeroed", () => {
  const r = report("A", {}, { casualties: { injuries: "1,200", fatalities: " 2 " }, propertyLoss: { property: "$25,000", contents: "1,500.50" } });
  r.incidentDate = "2026-03-01";
  assert.equal(readCasualties(r).civilianInjuries, 1200);
  assert.equal(readCasualties(r).civilianDeaths, 2);
  assert.equal(readPropertyLoss(r).total, 26500.5);
  const totals = buildAnnualSurveyTotals([r], 2026);
  assert.equal(totals.civilianCasualties, 1202);
  assert.equal(totals.propertyLoss, 26500.5);
});

test("negative or junk numbers aren't real counts", () => {
  const r = report("A", {}, { casualties: { injuries: "-3", civilianInjuries: "4", fatalities: "abc" }, propertyLoss: { property: "-100" } });
  assert.equal(readCasualties(r).civilianInjuries, 4, "falls through to the next field");
  assert.equal(readCasualties(r).civilianDeaths, 0);
  assert.equal(readPropertyLoss(r).entered, false);
});

test("CSV export quotes properly and defuses spreadsheet formulas", () => {
  const csv = toCsv([{ a: "=HYPERLINK(\"x\")", b: "plain, with comma", c: -5, d: null }], [
    { key: "a", label: "A" }, { key: "b", label: "B" }, { key: "c", label: "C" }, { key: "d", label: "D" },
  ]);
  const [head, line] = csv.split("\r\n");
  assert.equal(head, "A,B,C,D");
  assert.equal(line, "\"'=HYPERLINK(\"\"x\"\")\",\"plain, with comma\",-5,");
});
