import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { parseCsv, parseDateTime, parseTimePart, readCadHistoryCsv } from "../../src/lib/heatZone/cadHistoryCsv.js";

const require = createRequire(import.meta.url);
const cadHistory = require("../../functions/lib/heatZone/cadHistory.js");

describe("CAD history CSV", () => {
  it("parses quoted fields, escaped quotes, line breaks in quotes and a BOM", () => {
    const rows = parseCsv('﻿a,b,c\r\n1,"two, ""2""","multi\nline"\n\n3,4,5\n');
    assert.deepEqual(rows, [["a", "b", "c"], ["1", 'two, "2"', "multi\nline"], ["3", "4", "5"]]);
  });

  it("detects tab- and semicolon-separated exports", () => {
    assert.deepEqual(parseCsv("a\tb\n1\t2"), [["a", "b"], ["1", "2"]]);
    assert.deepEqual(parseCsv("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
  });

  it("reads common date and time formats as wall-clock times", () => {
    assert.equal(parseDateTime("2026-01-05 14:03:22"), "2026-01-05T14:03:22");
    assert.equal(parseDateTime("2026-01-05T14:03"), "2026-01-05T14:03:00");
    assert.equal(parseDateTime("2026-01-05T20:03:00Z"), "2026-01-05T20:03:00Z");
    assert.equal(parseDateTime("1/5/2026 2:03:22 PM"), "2026-01-05T14:03:22");
    assert.equal(parseDateTime("01/05/26 00:15"), "2026-01-05T00:15:00");
    assert.equal(parseDateTime("12:00 AM", "2026-01-05"), "2026-01-05T00:00:00");
    assert.equal(parseDateTime("1403", "2026-01-05"), "2026-01-05T14:03:00");
    assert.equal(parseDateTime("1/5/2026"), "", "a date without a time of day has no time");
    assert.equal(parseDateTime("13/45/2026 10:00"), null);
    assert.equal(parseDateTime("tomorrow"), null);
    assert.equal(parseTimePart("25:00"), "");
  });

  it("maps typical CAD column names and builds rows", () => {
    const csv = [
      "Call Number,Call Date/Time,Dispatched,On Scene,Nature,Priority,Address,City,Latitude,Longitude,Units,Narrative",
      '24-0001,01/05/2026 14:03,01/05/2026 14:04,01/05/2026 14:10,Structure Fire,1,15413 S Alexander Rd,Alexander,34.6233,-92.4512,"E1, M2",Patient John Doe',
      "24-0002,01/06/2026 03:30,,,EMS,2,100 Main St,Alexander,,,M2,",
    ].join("\n");
    const res = readCadHistoryCsv(csv);
    assert.equal(res.error, undefined);
    assert.equal(res.summary.ready, 2);
    assert.equal(res.summary.withCoordinates, 1);
    assert.equal(res.summary.withAddressOnly, 1);
    assert.equal(res.summary.from, "2026-01-05");
    assert.equal(res.summary.to, "2026-01-06");
    assert.equal(res.columns.callNumber, "Call Number");
    assert.equal(res.columns.received, "Call Date/Time");
    assert.equal(res.columns.callType, "Nature");
    assert.deepEqual(res.rows[0], {
      callNumber: "24-0001",
      receivedAt: "2026-01-05T14:03:00",
      dispatchAt: "2026-01-05T14:04:00",
      enrouteAt: "",
      arrivalAt: "2026-01-05T14:10:00",
      clearAt: "",
      address: "15413 S Alexander Rd, Alexander",
      callType: "Structure Fire",
      priority: "1",
      latitude: 34.6233,
      longitude: -92.4512,
      units: ["E1", "M2"],
    });
    assert.ok(!JSON.stringify(res.rows).includes("John Doe"), "narrative columns are never read");
  });

  it("combines separate date and time columns", () => {
    const res = readCadHistoryCsv("Incident Number,Date,Time,Address\nA1,2026-02-03,0915,1 Elm St\nA2,2026-02-03,,2 Elm St");
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].receivedAt, "2026-02-03T09:15:00");
    assert.deepEqual(res.problems, [{ line: 3, error: "No time of day" }]);
  });

  it("a date-only date-time cell is reported as missing the time of day", () => {
    const res = readCadHistoryCsv("Call Number,Call Date/Time,Address\n1,12/05/2026,1 Elm St\n2,,2 Elm St");
    assert.deepEqual(res.problems, [{ line: 2, error: "No time of day" }, { line: 3, error: "No call date and time" }]);
  });

  it("keeps the last row for a repeated call number", () => {
    const res = readCadHistoryCsv("Call No,Received,Address\n7,2026-02-03 10:00,Old\n7,2026-02-03 10:00,New");
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].address, "New");
    assert.equal(res.summary.duplicates, 1);
  });

  it("explains which columns are missing", () => {
    assert.match(readCadHistoryCsv("Foo,Bar\n1,2").error, /call or incident number.*date and time.*address/);
    assert.match(readCadHistoryCsv("Call Number\n").error, /no call rows/);
  });

  it("projected coordinates (state plane feet) are not used as latitude/longitude", () => {
    const res = readCadHistoryCsv("Call Number,Received,Address,X,Y\n1,2026-02-03 10:00,1 Elm St,1234567.8,345678.9");
    assert.equal(res.rows[0].latitude, "");
    assert.equal(res.summary.withAddressOnly, 1);
  });
});

describe("CAD history server validation", () => {
  it("accepts clean rows and normalises them", () => {
    const { record, error } = cadHistory.normalizeCadRow({
      callNumber: " 24-0001 ", receivedAt: "2026-01-05T14:03:00", dispatchAt: "", address: "1 Elm St", latitude: 34.6, longitude: -92.4, units: ["E1", "E1", ""],
    });
    assert.equal(error, undefined);
    assert.equal(record.callNumber, "24-0001");
    assert.deepEqual(record.units, ["E1"]);
    assert.equal(record.latitude, 34.6);
  });

  it("rejects missing call numbers, missing times and unreadable times", () => {
    assert.match(cadHistory.normalizeCadRow({ receivedAt: "2026-01-05T14:03" }).error, /call number/);
    assert.match(cadHistory.normalizeCadRow({ callNumber: "1" }).error, /date and time/);
    assert.match(cadHistory.normalizeCadRow({ callNumber: "1", receivedAt: "01/05/2026 14:03" }).error, /received/);
    assert.match(cadHistory.normalizeCadRow({ callNumber: "1", receivedAt: "2026-13-45T10:00" }).error, /received/);
    assert.match(cadHistory.normalizeCadRow(["x"]).error, /Not a call/);
  });

  it("drops invalid coordinates instead of guessing", () => {
    const { record } = cadHistory.normalizeCadRow({ callNumber: "1", receivedAt: "2026-01-05T14:03", latitude: 0, longitude: 0 });
    assert.equal(record.latitude, null);
    assert.equal(cadHistory.normalizeCadRow({ callNumber: "1", receivedAt: "2026-01-05T14:03", latitude: 95, longitude: 10 }).record.latitude, null);
  });

  it("call numbers match without punctuation, and ids are safe", () => {
    assert.equal(cadHistory.cadDocId("24-0001"), cadHistory.cadDocId("24 0001"));
    assert.equal(cadHistory.cadDocId("24-0001"), "cad-240001");
    assert.match(cadHistory.cadDocId("x".repeat(200)), /^cad-h[0-9a-f]{40}$/);
    assert.equal(cadHistory.cadDocId("--"), "");
    assert.deepEqual(cadHistory.reportCallKeys({ reportNumber: "R-1", workspace: { cad: { incidentNumber: "24-0001", cadCallNumber: "24 0001" } } }), ["240001", "r1"]);
  });
});
