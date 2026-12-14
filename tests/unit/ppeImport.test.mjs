// PPE & SCBA bulk import (functions/lib/parity/ppe/importLogic.js): the sheet's shape and
// limits, header matching, each row's checks (required fields, kinds, statuses, dates,
// cylinder types, last care dates), duplicates in the file and against existing gear,
// member matching, and the browser template (src/lib/ppe/ppeImport.js) agreeing with it.
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as browser from "../../src/lib/ppe/ppeImport.js";

const require = createRequire(import.meta.url);
const il = require("../../functions/lib/parity/ppe/importLogic.js");

const TODAY = "2026-12-14";
const HEADERS = ["ID number", "Kind", "Serial number", "Manufacturer", "Manufacture date", "Assigned to", "Employee ID", "Station pool", "Status", "Cylinder type", "Last advanced inspection", "Last hydrostatic test"];
const row = (values = {}) => HEADERS.map((h) => values[h] ?? "");
const PEOPLE = [
  { id: "P1", firstName: "Pat", lastName: "Jones", badgeNumber: "B-77" },
  { id: "P2", name: "Sam Ruiz", payrollId: "9001" },
  { id: "P3", firstName: "Chris", lastName: "Lee" },
  { id: "P4", firstName: "Chris", lastName: "Lee" },
];
const check = (rows, options = {}) => il.validateRows(il.readSheet({ headers: HEADERS, rows }), { personnel: PEOPLE, today: TODAY, ...options });

describe("sheet shape and limits", () => {
  it("needs a Kind column and an ID number or serial column", () => {
    assert.throws(() => il.readSheet({ headers: ["ID number"], rows: [["1"]] }), /Kind/);
    assert.throws(() => il.readSheet({ headers: ["Kind", "Size"], rows: [["Coat", "L"]] }), /ID number.*Serial number/);
    assert.throws(() => il.readSheet({ headers: [], rows: [] }), /header row/);
  });

  it("matches headers by name and alias, in any order, and lists columns it ignores", () => {
    const sheet = il.readSheet({ headers: ["Type", "S/N", "Make", "Favorite color"], rows: [["coat", "X1", "Globe", "red"]] });
    assert.deepEqual(sheet.columns, { category: 0, serialNumber: 1, manufacturer: 2 });
    assert.deepEqual(sheet.ignored, ["Favorite color"]);
    assert.throws(() => il.readSheet({ headers: ["Kind", "Serial", "S/N"], rows: [["coat", "1", "2"]] }), /Two columns/);
  });

  it("refuses files over the row, column and cell limits, and anything that isn't text", () => {
    const tooMany = Array.from({ length: il.MAX_ROWS + 1 }, () => ["coat", "1"]);
    assert.throws(() => il.readSheet({ headers: ["Kind", "ID"], rows: tooMany }), /at most 2000/);
    assert.throws(() => il.readSheet({ headers: Array.from({ length: il.MAX_COLUMNS + 1 }, (_, i) => `c${i}`), rows: [] }), /columns/);
    assert.throws(() => il.readSheet({ headers: ["Kind", "ID"], rows: [["coat", "x".repeat(il.MAX_CELL + 1)]] }), /longer than/);
    assert.throws(() => il.readSheet({ headers: ["Kind", "ID"], rows: [["coat", { a: 1 }]] }), /Cells/);
    assert.throws(() => il.readSheet({ headers: ["Kind", "ID"], rows: "nope" }), /no rows/);
  });

  it("drops empty rows but keeps spreadsheet row numbers", () => {
    const sheet = il.readSheet({ headers: ["Kind", "ID"], rows: [["coat", "1"], ["", ""], ["pants", "2"]], headerRow: 3 });
    assert.deepEqual(sheet.rows.map((r) => r.rowNumber), [4, 6]);
  });
});

describe("row checks", () => {
  it("reads kinds by key, label or common names, and statuses", () => {
    assert.equal(il.parseCategory("SCBA pack"), "scba_pack");
    assert.equal(il.parseCategory("scba_cylinder"), "scba_cylinder");
    assert.equal(il.parseCategory("Bunker Pants"), "pants");
    assert.equal(il.parseCategory("Jacket"), "coat");
    assert.equal(il.parseCategory("cape"), "");
    assert.equal(il.parseStatus(""), "in_service");
    assert.equal(il.parseStatus("Out of service"), "out_for_service");
    assert.equal(il.parseStatus("contaminated"), null);
  });

  it("reads ISO and US dates and refuses the rest", () => {
    assert.equal(il.parseDate("2021-03-05", TODAY), "2021-03-05");
    assert.equal(il.parseDate("3/5/2021", TODAY), "2021-03-05");
    assert.equal(il.parseDate("03/05/21", TODAY), "2021-03-05");
    assert.equal(il.parseDate("03/05/98", TODAY), "1998-03-05");
    assert.equal(il.parseDate("2021-02-30", TODAY), null);
    assert.equal(il.parseDate("March 5", TODAY), null);
    assert.equal(il.parseDate("", TODAY), "");
    assert.equal(il.parseMoney("$1,850.50"), 1850.5);
    assert.ok(Number.isNaN(il.parseMoney("abc")));
  });

  it("reports every problem on a row, not just the first", () => {
    const [r] = check([row({ "Kind": "cape", "Manufacture date": "2099-01-01", "Status": "lost", "Last advanced inspection": "soon" })]);
    assert.equal(r.ok, false);
    assert.equal(r.errors.length, 5, r.errors.join(" | "));
    assert.ok(r.errors.some((e) => /Kind "cape"/.test(e)));
    assert.ok(r.errors.some((e) => /ID number or a serial/.test(e)));
    assert.ok(r.errors.some((e) => /future/.test(e)));
    assert.ok(r.errors.some((e) => /Status "lost"/.test(e)));
    assert.ok(r.errors.some((e) => /Last advanced inspection "soon"/.test(e)));
  });

  it("cylinders need a type; last care dates set the clocks that apply and warn on the rest", () => {
    const [cyl, coat] = check([
      row({ "ID number": "Y1", "Kind": "SCBA cylinder", "Manufacture date": "2020-01-01", "Last hydrostatic test": "2024-01-01" }),
      row({ "ID number": "C1", "Kind": "Coat", "Manufacture date": "2020-01-01", "Last advanced inspection": "2026-02-01", "Last hydrostatic test": "2024-01-01" }),
    ]);
    assert.ok(cyl.errors.some((e) => /cylinder type/.test(e)));
    assert.equal(coat.ok, true);
    assert.deepEqual(coat.last, { advancedInspection: "2026-02-01", routineInspection: "2026-02-01" });
    assert.ok(coat.warnings.some((w) => /hydrostatic test doesn't apply/.test(w)));
    const [bad] = check([row({ "ID number": "C2", "Kind": "Coat", "Manufacture date": "2020-01-01", "Last advanced inspection": "2019-01-01" })]);
    assert.ok(bad.errors.some((e) => /before the manufacture date/.test(e)));
  });

  it("uses the serial number as the ID number when there isn't one", () => {
    const [r] = check([row({ "Kind": "Helmet", "Serial number": "HX-9" })]);
    assert.equal(r.ok, true);
    assert.equal(r.details.itemNumber, "HX-9");
  });
});

describe("duplicates", () => {
  it("finds duplicate ID and serial numbers in the file and against existing gear", () => {
    const rows = [
      row({ "ID number": "C-1", "Kind": "Coat", "Serial number": "S1" }),
      row({ "ID number": "c 1", "Kind": "Coat", "Serial number": "S2" }),
      row({ "ID number": "C-3", "Kind": "Coat", "Serial number": "s-1" }),
      row({ "ID number": "C-4", "Kind": "Coat", "Serial number": "OLD9" }),
      row({ "ID number": "OLD-1", "Kind": "Coat" }),
    ];
    const results = check(rows, { existing: { itemNumbers: new Set(["OLD1"]), serials: new Set(["OLD9"]) } });
    assert.deepEqual(results.map((r) => r.ok), [true, false, false, false, false]);
    assert.match(results[1].errors[0], /also on row 2/);
    assert.match(results[2].errors[0], /Serial number s-1 is also on row 2/);
    assert.match(results[3].errors[0], /already used by gear/);
    assert.match(results[4].errors[0], /already used by gear/);
  });
});

describe("member matching", () => {
  it("matches by employee id (any id field) before the name", () => {
    const [a, b, c] = check([
      row({ "ID number": "1", "Kind": "Coat", "Employee ID": "b77" }),
      row({ "ID number": "2", "Kind": "Coat", "Employee ID": "9001", "Assigned to": "Someone Else" }),
      row({ "ID number": "3", "Kind": "Coat", "Employee ID": "nope" }),
    ]);
    assert.deepEqual(a.assignee, { kind: "member", personId: "P1", personName: "Pat Jones", stationName: "" });
    assert.equal(b.assignee.personId, "P2");
    assert.match(c.errors[0], /employee ID "nope"/);
  });

  it("matches names as First Last or Last, First, and refuses unknown or ambiguous names", () => {
    const [a, b, c, d] = check([
      row({ "ID number": "1", "Kind": "Coat", "Assigned to": "jones, pat" }),
      row({ "ID number": "2", "Kind": "Coat", "Assigned to": "Sam  Ruiz" }),
      row({ "ID number": "3", "Kind": "Coat", "Assigned to": "Chris Lee" }),
      row({ "ID number": "4", "Kind": "Coat", "Assigned to": "Nobody Here" }),
    ]);
    assert.equal(a.assignee.personId, "P1");
    assert.equal(b.assignee.personId, "P2");
    assert.match(c.errors[0], /More than one member/);
    assert.match(d.errors[0], /No member in Personnel is named/);
  });

  it("assigns spare gear to a station pool, not both; retired gear isn't assigned", () => {
    const [pool, both, retired] = check([
      row({ "ID number": "1", "Kind": "Hood", "Station pool": "Station 2" }),
      row({ "ID number": "2", "Kind": "Hood", "Station pool": "Station 2", "Assigned to": "Pat Jones" }),
      row({ "ID number": "3", "Kind": "Hood", "Status": "Retired", "Assigned to": "Pat Jones" }),
    ]);
    assert.deepEqual(pool.assignee, { kind: "pool", personId: "", personName: "", stationName: "Station 2" });
    assert.match(both.errors[0], /not both/);
    assert.equal(retired.ok, true);
    assert.equal(retired.assignee.kind, "");
    assert.equal(retired.status, "retired");
  });

  it("counts a validated file", () => {
    const results = check([row({ "ID number": "1", "Kind": "Coat", "Assigned to": "Pat Jones" }), row({ "Kind": "Coat" })]);
    assert.deepEqual(il.summarize(results), { rowCount: 2, validCount: 1, errorCount: 1, warningCount: 2, assignedCount: 1 });
  });
});

describe("browser template", () => {
  it("has the server's columns in the same order", () => {
    assert.deepEqual(browser.IMPORT_COLUMNS.map(([key, header]) => [key, header]), il.COLUMNS.map((c) => [c.key, c.header]));
    assert.equal(browser.MAX_IMPORT_ROWS, il.MAX_ROWS);
    assert.equal(browser.templateCsv(), il.templateCsv());
  });

  it("the template's own example row passes the server's checks", () => {
    const lines = browser.templateCsv().trim().split("\n").map((l) => l.split(","));
    const sheet = il.readSheet({ headers: lines[0], rows: [lines[1]] });
    const [r] = il.validateRows(sheet, { personnel: PEOPLE, today: TODAY });
    assert.equal(r.ok, true, r.errors.join(" | "));
  });

  it("reads rows into a header and body, turning dates into YYYY-MM-DD", () => {
    const sheet = browser.sheetFromRows([[], ["Kind", "ID"], ["Coat", new Date(2021, 2, 5)], ["", ""]]);
    assert.deepEqual(sheet, { headers: ["Kind", "ID"], rows: [["Coat", "2021-03-05"]], headerRow: 2 });
    assert.throws(() => browser.sheetFromRows([["Kind"]]), /no gear rows/);
  });
});
