import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const c = require("../../functions/lib/parity/aiStudio/capture.js");

test("every document kind has a strict extraction schema", () => {
  for (const type of c.DOC_TYPES) {
    const schema = c.extractSchema(type);
    assert.equal(schema.additionalProperties, false, type);
    assert.deepEqual(schema.required.sort(), ["fields", "warnings"]);
    const walk = (node) => {
      if (node?.type === "object") {
        assert.equal(node.additionalProperties, false, `${type} object must be closed`);
        assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${type} every property required`);
        Object.values(node.properties).forEach(walk);
      }
      if (node?.type === "array") walk(node.items);
    };
    walk(schema);
    assert.ok(c.extractPrompt(type).length > 50);
    assert.ok(c.FILE_TARGETS[type]);
  }
  assert.deepEqual(c.CLASSIFY_SCHEMA.properties.docType.enum, c.DOC_TYPES);
});

test("dates, times and numbers are normalized; unreadable values stay as written", () => {
  assert.equal(c.normalizeDate("11/4/2026"), "2026-11-04");
  assert.equal(c.normalizeDate("11-04-26"), "2026-11-04");
  assert.equal(c.normalizeDate("Nov 4, 2026"), "2026-11-04");
  assert.equal(c.normalizeDate("2026-11-04"), "2026-11-04");
  assert.equal(c.normalizeDate("sometime in fall"), "sometime in fall");
  assert.equal(c.normalizeDate("13/40/2026"), "13/40/2026");
  assert.equal(c.normalizeTime("7:05 pm"), "19:05");
  assert.equal(c.normalizeTime("1905"), "19:05");
  assert.equal(c.normalizeTime("12:30 am"), "00:30");
  assert.equal(c.normalizeTime("noonish"), "noonish");
  assert.equal(c.normalizeNumber("$1,234.50"), "1234.5");
  assert.equal(c.normalizeNumber("about 60 psi"), "60");
  assert.equal(c.normalizeNumber("n/a"), "");
});

test("cleanFields keeps known keys, enums and list caps", () => {
  const t = c.cleanFields("training_signin", {
    topic: "  Ladder   drills ",
    date: "11/4/2026",
    startTime: "6:30 pm",
    discipline: "Underwater basket weaving",
    attendees: [{ name: "J. Smith", idNumber: "104", signed: true }, { name: "", idNumber: "" }, { name: "A. Jones", signed: "yes" }],
    instructors: ["Capt. Lee", ""],
    injected: "drop me",
  });
  assert.equal(t.topic, "Ladder drills");
  assert.equal(t.date, "2026-11-04");
  assert.equal(t.startTime, "18:30");
  assert.equal(t.discipline, "");
  assert.equal(t.attendees.length, 2);
  assert.equal(t.attendees[1].signed, false);
  assert.deepEqual(t.instructors, ["Capt. Lee"]);
  assert.equal("injected" in t, false);
  const h = c.cleanFields("hydrant_test", { recordType: "flow", hydrantId: "H-12", date: "2026-11-02", staticPsi: "72 psi", repairNeeded: "maybe" });
  assert.equal(h.staticPsi, "72");
  assert.equal(h.repairNeeded, "");
  assert.deepEqual(c.cleanFields("unknown", { title: "x", other: 1 }), { title: "x", summary: "" });
});

test("filing problems name what a person still has to fill in", () => {
  assert.deepEqual(c.filingProblems("receipt", {}), []);
  assert.equal(c.filingProblems("training_signin", { topic: "", date: "Nov" }).length, 2);
  assert.deepEqual(c.filingProblems("certification_card", {
    holderName: "A", certificationType: "EMT", category: "EMS", expirationDate: "2027-01-01", issueDate: "",
  }), []);
  assert.equal(c.filingProblems("certification_card", { holderName: "A", certificationType: "EMT", category: "EMS", expirationDate: "soon" }).length, 1);
  assert.equal(c.filingProblems("hydrant_test", { recordType: "flow", hydrantId: "", date: "2026-11-02" }).length, 1);
});

test("certification record matches the Certifications list shape", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const fields = { holderName: "Pat Doe", certificationType: "EMT", category: "EMS", issuingAgency: "State", certificationNumber: "E-1", issueDate: "2025-01-01", expirationDate: "2026-12-30" };
  const r = c.certificationRecord(fields, { id: "CERT-DC-1", personName: "Doe, Pat", personnelId: "P1", captureId: "DC-1", storagePath: "p/x.pdf", fileName: "card.pdf", now });
  assert.equal(r.person, "Doe, Pat");
  assert.equal(r.personnelId, "P1");
  assert.equal(r.days, 20);
  assert.equal(r.status, "Due Soon");
  assert.equal(r.source, "documentCapture");
  assert.equal(c.certificationRecord({ ...fields, expirationDate: "2026-01-01" }, { id: "x", captureId: "y", now }).status, "Expired");
  assert.equal(c.certificationRecord({ ...fields, expirationDate: "2028-01-01" }, { id: "x", captureId: "y", now }).status, "Active");
});

test("source block sends PDFs as documents and images as images", () => {
  const pdf = c.sourceBlock(Buffer.from("%PDF"), "application/pdf");
  assert.equal(pdf.type, "document");
  assert.equal(pdf.source.media_type, "application/pdf");
  const img = c.sourceBlock(Buffer.from([1, 2, 3]), "image/png");
  assert.equal(img.type, "image");
  assert.equal(img.source.data, Buffer.from([1, 2, 3]).toString("base64"));
});
