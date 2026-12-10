// Controlled substances ledger (EMS E5): the hash chain, balances and lot picking,
// count and seal discrepancy detection, the witness checks (functions/lib/parity/
// controlledSubstances/logic.js), and the report calculations the page prints
// (src/lib/controlledSubstances/reports.js).
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as reports from "../../src/lib/controlledSubstances/reports.js";

const require = createRequire(import.meta.url);
const logic = require("../../functions/lib/parity/controlledSubstances/logic.js");
const inventoryLogic = require("../../functions/lib/emsInventory/logic.js");

const TODAY = "2026-12-10";
const bal = (containerId, itemId, lot, expiration, quantity, reserved = 0) => ({
  id: logic.balanceId(containerId, itemId, logic.lotKey(lot, expiration)), containerId, itemId, lotKey: logic.lotKey(lot, expiration), lot, expiration, quantity, reserved,
});

function buildChain(contents) {
  const entries = [];
  let head = null;
  for (const c of contents) {
    const entry = logic.chainEntry(c, head);
    entries.push(entry);
    head = { seq: entry.seq, hash: entry.hash, entryId: entry.id };
  }
  return { entries, head };
}

describe("hash chain", () => {
  const contents = [
    { id: "e1", type: "receive", at: "2026-12-01T10:00:00.000Z", quantity: 10, lines: [{ containerId: "v", itemId: "fent", lotKey: "k1", delta: 10 }] },
    { id: "e2", type: "transfer", at: "2026-12-02T10:00:00.000Z", quantity: 2, lines: [{ containerId: "v", itemId: "fent", lotKey: "k1", delta: -2 }, { containerId: "m1", itemId: "fent", lotKey: "k1", delta: 2 }] },
    { id: "e3", type: "administration", at: "2026-12-03T10:00:00.000Z", quantity: 1, details: { doseAmount: 50, doseUnit: "mcg" }, lines: [{ containerId: "m1", itemId: "fent", lotKey: "k1", delta: -1 }] },
  ];

  it("canonical JSON ignores key order and drops undefined", () => {
    assert.equal(logic.canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: undefined } }), '{"a":{"d":[1,{"x":1,"y":2}]},"b":1}');
    assert.equal(logic.canonicalJson({ a: 1, b: 2 }), logic.canonicalJson({ b: 2, a: 1 }));
  });

  it("links each entry to the one before, starting from the genesis hash", () => {
    const { entries, head } = buildChain(contents);
    assert.deepEqual(entries.map((e) => e.seq), [1, 2, 3]);
    assert.equal(entries[0].prevHash, logic.GENESIS_HASH);
    assert.equal(entries[1].prevHash, entries[0].hash);
    assert.match(entries[2].hash, /^[0-9a-f]{64}$/);
    const result = logic.verifyChain(entries, head);
    assert.equal(result.ok, true);
    assert.equal(result.count, 3);
    assert.equal(result.lastHash, head.hash);
  });

  it("detects a changed field, a removed entry, a re-ordered link and a truncated end", () => {
    const { entries, head } = buildChain(contents);
    const tampered = entries.map((e) => ({ ...e }));
    tampered[1] = { ...tampered[1], quantity: 1 };
    let r = logic.verifyChain(tampered, head);
    assert.equal(r.ok, false);
    assert.equal(r.problems[0].seq, 2);
    assert.match(r.problems[0].problem, /changed/);

    const nested = entries.map((e) => JSON.parse(JSON.stringify(e)));
    nested[0].lines[0].delta = 11;
    assert.equal(logic.verifyChain(nested, head).problems[0].seq, 1);

    r = logic.verifyChain([entries[0], entries[2]], head);
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => /missing/.test(p.problem)));

    // Rehashing a changed entry doesn't help: the next entry no longer links to it.
    const rehashed = entries.map((e) => ({ ...e }));
    const changed = { ...rehashed[0], quantity: 99 };
    rehashed[0] = { ...changed, hash: logic.entryHash(changed) };
    r = logic.verifyChain(rehashed, head);
    assert.ok(r.problems.some((p) => p.seq === 2 && /link/.test(p.problem)));

    r = logic.verifyChain(entries.slice(0, 2), head);
    assert.ok(r.problems.some((p) => /should end at entry 3/.test(p.problem)));
  });

  it("an empty ledger verifies", () => {
    assert.equal(logic.verifyChain([], null).ok, true);
  });
});

describe("balances", () => {
  it("picks the soonest-expiring available lot, skipping reserved units and (for administration) expired lots", () => {
    const balances = [
      bal("m1", "fent", "A", "2027-06-01", 2),
      bal("m1", "fent", "B", "2027-01-01", 2, 1),
      bal("m1", "fent", "OLD", "2026-11-01", 3),
    ];
    const picks = logic.pickLots(balances, 2, { stock: "unexpired", today: TODAY });
    assert.deepEqual(picks.map((p) => [p.lot, p.take]), [["B", 1], ["A", 1]]);
    assert.throws(() => logic.pickLots(balances, 4, { stock: "unexpired", today: TODAY }), /Only 3 available.*1 held/);
    assert.throws(() => logic.pickLots(balances, 1, { stock: "unexpired", today: TODAY, lotKey: logic.lotKey("OLD", "2026-11-01") }), /expired/);
    // Waste and removal may take expired stock.
    assert.equal(logic.pickLots(balances, 6, { stock: "any", today: TODAY }).reduce((s, p) => s + p.take, 0), 6);
  });

  it("applies lines with the running balance, and never goes below zero or below what is reserved", () => {
    const b = bal("v", "fent", "A", "2027-06-01", 5, 2);
    const balances = new Map([[b.id, b]]);
    const out = logic.applyLines(balances, [{ containerId: "v", itemId: "fent", lotKey: b.lotKey, lot: "A", expiration: "2027-06-01", delta: -3 }], { at: "t", entryId: "e" });
    assert.equal(out.next.get(b.id).quantity, 2);
    assert.equal(out.lines[0].after, 2);
    assert.throws(() => logic.applyLines(balances, [{ containerId: "v", itemId: "fent", lotKey: b.lotKey, lot: "A", delta: -4 }], { at: "t", entryId: "e" }), /held for actions/);
    assert.throws(() => logic.applyLines(balances, [{ containerId: "v", itemId: "fent", lotKey: b.lotKey, lot: "A", delta: -6 }], { at: "t", entryId: "e" }), /less than zero/);
    // A witnessed action releases its reservation as it posts.
    const posted = logic.applyLines(balances, [{ containerId: "v", itemId: "fent", lotKey: b.lotKey, lot: "A", delta: -2 }], { at: "t", entryId: "e", release: new Map([[b.id, 2]]) });
    assert.deepEqual([posted.next.get(b.id).quantity, posted.next.get(b.id).reserved], [3, 0]);
  });

  it("a transfer moves the same lots; a receipt adds a new lot; a reversal undoes exactly", () => {
    const from = [bal("v", "fent", "A", "2027-06-01", 5)];
    const lines = logic.movementLines("transfer", { quantity: 2, fromContainerId: "v", toContainerId: "m1", fromBalances: from, itemId: "fent", today: TODAY });
    assert.deepEqual(lines.map((l) => [l.containerId, l.delta]), [["v", -2], ["m1", 2]]);
    const received = logic.movementLines("receive", { quantity: 10, toContainerId: "v", itemId: "fent", lot: "Z", expiration: "2028-01-01" });
    assert.equal(received[0].lotKey, logic.lotKey("Z", "2028-01-01"));
    assert.deepEqual(logic.reversedLines(lines.map((l) => ({ ...l, after: 1 }))).map((l) => [l.containerId, l.delta, l.after]), [["v", 2, undefined], ["m1", -2, undefined]]);
  });

  it("lot keys match the E1/E4 inventory's, so a lot is the same lot in both", () => {
    assert.equal(logic.lotKey("AB1", "2027-01-01"), inventoryLogic.lotKey("AB1", "2027-01-01"));
  });

  it("reserving more than is available is refused", () => {
    const b = bal("v", "fent", "A", "2027-06-01", 2, 1);
    assert.throws(() => logic.reserveUnits(new Map([[b.id, b]]), [{ id: b.id, units: 2 }], "t"), /no longer available/);
    assert.equal(logic.reserveUnits(new Map([[b.id, b]]), [{ id: b.id, units: 1 }], "t").get(b.id).reserved, 2);
  });
});

describe("counts and seals", () => {
  const expected = [
    { itemId: "fent", lotKey: "k1", lot: "A", expected: 4 },
    { itemId: "mid", lotKey: "k2", lot: "M", expected: 2 },
  ];
  it("finds no difference when every line matches", () => {
    const r = logic.compareCount(expected, [{ itemId: "fent", lotKey: "k1", counted: 4 }, { itemId: "mid", lotKey: "k2", counted: 2 }]);
    assert.equal(r.differences.length, 0);
  });
  it("reports short and over lines, and stock found that isn't on the books", () => {
    const r = logic.compareCount(expected, [
      { itemId: "fent", lotKey: "k1", counted: 3 },
      { itemId: "mid", lotKey: "k2", counted: 2 },
      { itemId: "ket", lotKey: "k3", lot: "K", counted: 1 },
    ]);
    assert.deepEqual(r.differences.map((d) => [d.itemId, d.difference]), [["fent", -1], ["ket", 1]]);
  });
  it("every line on the books must be counted", () => {
    assert.throws(() => logic.compareCount(expected, [{ itemId: "fent", lotKey: "k1", counted: 4 }]), /Count every line/);
  });
  it("a seal check needs the number on record and an intact seal", () => {
    const sealed = { seal: { number: "S-100", status: "sealed" } };
    assert.deepEqual(logic.sealProblems(sealed, { sealNumberSeen: "s-100", intact: true }), []);
    assert.equal(logic.sealProblems(sealed, { sealNumberSeen: "S-101", intact: true }).length, 1);
    assert.equal(logic.sealProblems(sealed, { sealNumberSeen: "S-100", intact: false }).length, 1);
    assert.match(logic.sealProblems({ seal: { number: "S-1", status: "open" } }, { sealNumberSeen: "S-1" })[0], /no seal/);
    assert.equal(logic.cleanSealNumber(" ab 12-3 "), "AB12-3");
  });
});

describe("witness checks", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  it("needs a sign-in within the last 5 minutes", () => {
    assert.equal(logic.recentAuthProblem(now / 1000 - 60, now), "");
    assert.equal(logic.recentAuthProblem(now / 1000 - 300, now), "");
    assert.match(logic.recentAuthProblem(now / 1000 - 301, now), /password again/);
    assert.match(logic.recentAuthProblem(undefined, now), /couldn't be checked/);
    assert.match(logic.recentAuthProblem(now / 1000 + 600, now), /future/);
  });
  it("never the same person", () => {
    assert.match(logic.witnessProblem("u1", "u1"), /second person/);
    assert.equal(logic.witnessProblem("u1", "u2"), "");
  });
  it("pending actions expire at their time", () => {
    assert.equal(logic.pendingExpired({ expiresAt: "2026-12-10T12:00:00.000Z" }, "2026-12-10T12:00:00.000Z"), true);
    assert.equal(logic.pendingExpired({ expiresAt: "2026-12-10T12:30:00.000Z" }, "2026-12-10T12:00:00.000Z"), false);
  });
});

describe("DEA references", () => {
  it("checks a DEA registration number's check digit", () => {
    assert.equal(logic.validDeaNumber("AB1234563"), true);
    assert.equal(logic.validDeaNumber("AB1234564"), false);
    assert.equal(logic.validDeaNumber("A11234563"), false);
  });
  it("Schedule II receipts need a 222 or CSOS number; III–V don't", () => {
    assert.match(logic.receiptReferenceProblem("II", {}), /222/);
    assert.equal(logic.receiptReferenceProblem("II", { csosOrderNumber: "C1" }), "");
    assert.equal(logic.receiptReferenceProblem("IV", {}), "");
  });
});

describe("reports", () => {
  const med = (itemId, name, schedule) => ({ itemId, name, schedule, strength: "", unitOfMeasure: "vial" });
  const FENT = med("fent", "Fentanyl 100 mcg/2 mL", "II");
  const MID = med("mid", "Midazolam 5 mg/mL", "IV");
  const entries = [
    { id: "e1", seq: 1, type: "receive", at: "2026-11-01T10:00:00.000Z", medication: FENT, quantity: 10, lines: [{ containerId: "v", itemId: "fent", lotKey: "k1", lot: "A", delta: 10, after: 10 }] },
    { id: "e2", seq: 2, type: "receive", at: "2026-11-01T11:00:00.000Z", medication: MID, quantity: 5, lines: [{ containerId: "v", itemId: "mid", lotKey: "k2", lot: "M", delta: 5, after: 5 }] },
    { id: "e3", seq: 3, type: "transfer", at: "2026-11-02T10:00:00.000Z", medication: FENT, quantity: 4, fromContainerId: "v", toContainerId: "m1", containerNames: { v: "Vault", m1: "Medic 1" }, lines: [{ containerId: "v", itemId: "fent", lotKey: "k1", lot: "A", delta: -4, after: 6 }, { containerId: "m1", itemId: "fent", lotKey: "k1", lot: "A", delta: 4, after: 4 }] },
    { id: "e4", seq: 4, type: "administration", at: "2026-11-05T10:00:00.000Z", itemId: "fent", medication: FENT, quantity: 1, fromContainerId: "m1", containerNames: { m1: "Medic 1" }, details: { doseAmount: 50, doseUnit: "mcg", wasteAmount: 50, wasteUnit: "mcg", pcrNumber: "PCR-1" }, actor: { name: "Medic A" }, witness: { name: "Medic B" }, lines: [{ containerId: "m1", itemId: "fent", lotKey: "k1", lot: "A", delta: -1, after: 3 }] },
    { id: "e5", seq: 5, type: "waste", at: "2026-11-06T10:00:00.000Z", itemId: "fent", medication: FENT, quantity: 1, fromContainerId: "m1", containerNames: { m1: "Medic 1" }, details: { reason: "Dropped vial" }, actor: { name: "Medic A" }, witness: { name: "Medic C" }, lines: [{ containerId: "m1", itemId: "fent", lotKey: "k1", lot: "A", delta: -1, after: 2 }] },
    { id: "e6", seq: 6, type: "administration", at: "2026-11-07T10:00:00.000Z", itemId: "fent", medication: FENT, quantity: 1, fromContainerId: "m1", containerNames: { m1: "Medic 1" }, details: { doseAmount: 100, doseUnit: "mcg" }, lines: [{ containerId: "m1", itemId: "fent", lotKey: "k1", lot: "A", delta: -1, after: 1 }] },
    { id: "e7", seq: 7, type: "reversal", at: "2026-11-07T11:00:00.000Z", medication: FENT, reversesEntryId: "e6", lines: [{ containerId: "m1", itemId: "fent", lotKey: "k1", lot: "A", delta: 1, after: 2 }] },
  ];

  it("rebuilds balances as of a moment from the ledger", () => {
    const now = reports.balancesAsOf(entries);
    assert.equal(now.get("m1__fent__k1").quantity, 2);
    assert.equal(now.get("v__fent__k1").quantity, 6);
    const earlier = reports.balancesAsOf(entries, "2026-11-05T12:00:00.000Z");
    assert.equal(earlier.get("m1__fent__k1").quantity, 3);
    assert.equal(earlier.get("m1__fent__k1").medication.name, FENT.name);
  });

  it("shows the running balance of a container", () => {
    const rows = reports.runningBalance(entries, "m1");
    assert.deepEqual(rows.map((r) => [r.seq, r.delta, r.after]), [[3, 4, 4], [4, -1, 3], [5, -1, 2], [6, -1, 1], [7, 1, 2]]);
  });

  it("usage by medication and unit leaves out reversed entries", () => {
    const rows = reports.usageReport(entries, { from: "2026-11-01", to: "2026-11-30" });
    assert.deepEqual(rows.map((r) => [r.medication, r.containerName, r.administered, r.doses, r.wasted]), [[FENT.name, "Medic 1", 1, 1, 1]]);
  });

  it("the waste report lists whole-unit and partial waste with both people", () => {
    const rows = reports.wasteReport(entries);
    assert.deepEqual(rows.map((r) => [r.seq, r.unitsWasted, r.amountWasted, r.witness]), [[4, 0, "50 mcg", "Medic B"], [5, 1, "", "Medic C"]]);
  });

  it("the biennial inventory lists Schedule II separately", () => {
    const inv = reports.biennialInventory(entries, "2026-12-01T00:00:00.000Z", { v: { name: "Vault" }, m1: { name: "Medic 1" } });
    assert.deepEqual(inv.scheduleII.map((r) => [r.containerName, r.quantity]), [["Medic 1", 2], ["Vault", 6]]);
    assert.deepEqual(inv.scheduleIIItoV.map((r) => [r.medicationName, r.quantity]), [[MID.name, 5]]);
    assert.equal(inv.totalUnits, 13);
  });

  it("the discrepancy report counts days open", () => {
    const rows = reports.discrepancyReport([
      { id: "d1", openedAt: "2026-11-01T00:00:00.000Z", status: "resolved", rows: [{ medicationName: "Fentanyl", lot: "A", difference: -1 }], resolution: { at: "2026-11-04T00:00:00.000Z", outcome: "countError" } },
      { id: "d2", openedAt: "2026-11-09T00:00:00.000Z", status: "open", rows: [] },
    ], { now: new Date("2026-11-10T00:00:00.000Z") });
    assert.deepEqual(rows.map((r) => [r.id, r.daysOpen, r.rows]), [["d1", 3, "Fentanyl lot A: -1"], ["d2", 1, ""]]);
  });

  it("CSV escapes quotes, commas and line breaks", () => {
    assert.equal(reports.toCsv([["a", 'b "c"', "d,e"]]), 'a,"b ""c""","d,e"');
  });

  it("client labels match the server's entry types", () => {
    assert.deepEqual(Object.keys(reports.ENTRY_TYPE_LABELS).sort(), Object.keys(logic.ENTRY_TYPES).sort());
    for (const [k, v] of Object.entries(logic.ENTRY_TYPES)) assert.equal(reports.ENTRY_TYPE_LABELS[k], v.label);
    for (const [k, v] of Object.entries(reports.ACTIONS)) {
      assert.equal(v.access, logic.ENTRY_TYPES[k].access, k);
      assert.equal(v.witness, logic.ENTRY_TYPES[k].witness, k);
    }
    assert.deepEqual(reports.DOSE_UNITS, logic.DOSE_UNITS);
    assert.deepEqual(Object.keys(reports.CONTAINER_TYPE_LABELS), logic.CONTAINER_TYPES);
    assert.deepEqual(Object.keys(reports.REMOVAL_REASONS), logic.REMOVAL_REASONS);
    assert.deepEqual(Object.keys(reports.DISCREPANCY_OUTCOMES), logic.DISCREPANCY_OUTCOMES);
  });
});
