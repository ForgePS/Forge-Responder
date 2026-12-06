// Patient and receiving facility signatures (src/lib/pcr/pcrSignatures.js): role rows, signing, unable to sign,
// documentation, suggestions, printing, and NEMSIS validity of what is stored.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { SIGNATURE_GROUP, getValue, groupRows, pcrXml, postCheck, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { pcrPrintHtml } from "../../src/lib/nemsis/pcrPrint.js";
import { documentationSuggestions } from "../../src/lib/pcr/pcrQuality.js";
import { pcrBase, pcrDeviceData, pcrMergePaths } from "../../src/field/fieldPcr.js";
import {
  PAPER_COPY,
  SIGNATURE_ROLES,
  clearRoleSignature,
  ensureRoleRow,
  isUnableStatus,
  roleRowIndex,
  roleNamesSigner,
  roleRowIndexes,
  roleSignature,
  roleSignerName,
  setRoleField,
  setRoleUnable,
  signRole,
  signatureGaps,
  signatureNote,
  withSignatureNote,
} from "../../src/lib/pcr/pcrSignatures.js";

const require = createRequire(import.meta.url);
const { runNemsisSchematron } = require("../../functions/lib/nemsis/schematron.js");
const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const dataUrl = `data:image/png;base64,${PNG}`;
const at = (i) => ({ [SIGNATURE_GROUP]: i });

test("role rows are made with their defaults and found again; other signature rows are left alone", () => {
  // A controlled substance waste row charted first stays in the plain list.
  let pcr = setLeaf(schema, setLeaf(schema, {}, "eOther.12", "4512001", at(0)), "eOther.13", ["4513013"], at(0));
  assert.equal(roleRowIndex(schema, pcr, "patient"), -1);
  const made = ensureRoleRow(schema, pcr, "patient");
  pcr = made.pcr;
  assert.deepEqual(made.at, at(1));
  assert.equal(getValue(schema, pcr, "eOther.12", at(1)), "4512015");
  assert.deepEqual(getValue(schema, pcr, "eOther.13", at(1)), ["4513003", "4513001", "4513005"]);
  assert.equal(ensureRoleRow(schema, pcr, "patient").pcr, pcr, "an existing row is reused");

  pcr = ensureRoleRow(schema, pcr, "facility").pcr;
  assert.equal(getValue(schema, pcr, "eOther.12", at(2)), "4512005");
  assert.deepEqual(getValue(schema, pcr, "eOther.13", at(2)), ["4513007"]);
  assert.deepEqual(roleRowIndexes(schema, pcr), [1, 2]);

  // A refusal signed by the patient is not the patient signature card.
  const refusal = setLeaf(schema, setLeaf(schema, {}, "eOther.12", "4512015", at(0)), "eOther.13", ["4513009"], at(0));
  assert.equal(roleRowIndex(schema, refusal, "patient"), -1);
  // A representative signing still counts; the relationship goes when the patient signs instead.
  let rep = setRoleField(schema, {}, "patient", "eOther.12", "4512017");
  rep = setRoleField(schema, rep, "patient", "eOther.14", "4514013");
  assert.equal(roleSignature(schema, rep, "patient").relationship, "4514013");
  rep = setRoleField(schema, rep, "patient", "eOther.12", "4512015");
  assert.equal(roleSignature(schema, rep, "patient").relationship, "");
  assert.throws(() => roleRowIndex(schema, {}, "nobody"), /unknown signature role/);
});

test("signing, removing, and unable to sign replace each other", () => {
  let pcr = signRole(schema, {}, "patient", { dataUrl, signedAt: "2026-12-03T10:00:00-06:00" });
  let sig = roleSignature(schema, pcr, "patient");
  assert.equal(sig.status, "4515031");
  assert.equal(sig.signedAt, "2026-12-03T10:00:00-06:00");
  assert.equal(getValue(schema, pcr, "eOther.18", sig.at), PNG);
  assert.equal(sig.unable, false);

  pcr = setRoleUnable(schema, pcr, "patient", "4515023");
  sig = roleSignature(schema, pcr, "patient");
  assert.equal(sig.status, "4515023");
  assert.equal(sig.unable, true);
  assert.equal(getValue(schema, pcr, "eOther.18", sig.at), undefined, "an unable-to-sign status removes the drawing");
  assert.throws(() => setRoleUnable(schema, pcr, "facility", "4515023"), /not an unable-to-sign reason/);

  pcr = signRole(schema, pcr, "patient", { dataUrl });
  assert.equal(roleSignature(schema, pcr, "patient").status, "4515031", "signing replaces the unable status");
  pcr = setRoleUnable(schema, pcr, "patient", "");
  assert.equal(roleSignature(schema, pcr, "patient").status, "4515031", "going back to signing keeps a real signature");
  pcr = clearRoleSignature(schema, pcr, "patient");
  assert.equal(roleSignature(schema, pcr, "patient").status, "");
  assert.equal(groupRows(schema, pcr, SIGNATURE_GROUP).length, 1, "the row stays, with who signed");

  // Facility staff sign for the transfer of care.
  const facility = signRole(schema, setRoleField(schema, {}, "facility", "eOther.20", "Rivera"), "facility", { dataUrl });
  assert.equal(roleSignature(schema, facility, "facility").status, "4515033", "Signed-Not Patient");
  assert.equal(roleSignature(schema, facility, "facility").lastName, "Rivera");

  // Changing who signed after signing keeps the status true to the signer.
  let switched = signRole(schema, {}, "patient", { dataUrl });
  switched = setRoleField(schema, switched, "patient", "eOther.12", "4512017");
  assert.equal(roleSignature(schema, switched, "patient").status, "4515033", "representative → Signed-Not Patient");
  switched = setRoleField(schema, switched, "patient", "eOther.12", "4512015");
  assert.equal(roleSignature(schema, switched, "patient").status, "4515031", "back to the patient → Signed");
  const asRep = signRole(schema, setRoleField(schema, signRole(schema, {}, "patient", { dataUrl }), "patient", "eOther.12", "4512017"), "patient", { dataUrl });
  assert.equal(roleSignature(schema, asRep, "patient").status, "4515033", "signing again keeps the right status");
  const unsigned = setRoleUnable(schema, {}, "patient", "4515023");
  assert.equal(roleSignature(schema, setRoleField(schema, unsigned, "patient", "eOther.12", "4512017"), "patient").status, "4515023", "an unable status is left alone");

  assert.equal(isUnableStatus("4515031"), false);
  assert.equal(isUnableStatus(PAPER_COPY), true);
  assert.equal(isUnableStatus(""), false);
  for (const role of Object.values(SIGNATURE_ROLES)) {
    for (const code of role.unableStatuses) assert.ok(schema.codeLabel("eOther.15", code, "EMSDataSet"), `${code} is a NEMSIS signature status`);
  }
});

test("documentation is kept on the report, suggested when missing, and printed", () => {
  let notes = withSignatureNote(undefined, "patient", "Unresponsive throughout; GCS 3.");
  assert.deepEqual(notes, { patient: "Unresponsive throughout; GCS 3." });
  assert.equal(signatureNote({ signatureNotes: notes }, "patient"), "Unresponsive throughout; GCS 3.");
  assert.deepEqual(withSignatureNote(notes, "patient", "   "), {}, "empty text removes it");
  assert.equal(withSignatureNote({}, "facility", "x".repeat(3000)).facility.length, 2000);

  let pcr = setRoleUnable(schema, {}, "patient", "4515023");
  assert.deepEqual(signatureGaps(schema, pcr, { notes: {} }).map((g) => g.code), ["unable-to-sign-no-note"]);
  assert.deepEqual(signatureGaps(schema, pcr, { notes }), []);
  pcr = setRoleUnable(schema, pcr, "patient", PAPER_COPY);
  assert.deepEqual(signatureGaps(schema, pcr, { notes: {} }), [], "a paper copy needs no explanation");

  // Transported: both signatures (or reasons) are expected.
  assert.deepEqual(signatureGaps(schema, {}, { transported: true }).map((g) => g.code), ["transport-no-patient-signature", "transport-no-facility-signature", "no-crew-signature"]);
  const transported = setLeaf(schema, structuredClone(fixture.data), "eDisposition.30", "4230001");
  const codes = (n) => documentationSuggestions(schema, transported, { signatureNotes: n }).map((s) => s.code).filter((c) => c.includes("signature") || c.includes("sign-"));
  assert.ok(codes({}).includes("transport-no-facility-signature"));
  const signedBoth = signRole(schema, signRole(schema, transported, "patient", { dataUrl }), "facility", { dataUrl });
  assert.deepEqual(documentationSuggestions(schema, signedBoth, {}).filter((s) => s.code.startsWith("transport-no-") && s.code.endsWith("-signature")), []);

  const html = pcrPrintHtml(schema, { number: "PCR-1", nemsis: {}, signatureNotes: { facility: "ED charge nurse <busy>; signed paper log." } }, { when: (v) => v });
  assert.match(html, /Signature documentation/);
  assert.match(html, /ED charge nurse &lt;busy&gt;; signed paper log\./);
  assert.doesNotMatch(pcrPrintHtml(schema, { number: "PCR-2", nemsis: {} }, { when: (v) => v }), /Signature documentation/);
});

test("the notes sync between FORGE FIELD and the RMS", () => {
  assert.ok(pcrMergePaths(schema).includes("signatureNotes"));
  const doc = { id: "a", uuid: "a", number: "1", status: "draft", nemsis: {}, signatureNotes: { patient: "x" } };
  assert.deepEqual(pcrBase(doc).signatureNotes, { patient: "x" });
  assert.deepEqual(pcrDeviceData(doc).signatureNotes, { patient: "x" });
  assert.deepEqual(pcrDeviceData({ ...doc, signatureNotes: undefined }).signatureNotes, {});
});

test("signature rows validate and export: signed, signed by staff, and not signed", async () => {
  let pcr = structuredClone(fixture.data);
  // The fixture may carry its own signature rows; ours are added after them.
  pcr = signRole(schema, pcr, "patient", { dataUrl, signedAt: "2026-11-17T10:00:00-06:00" });
  pcr = setRoleField(schema, pcr, "facility", "eOther.21", "Dana");
  pcr = setRoleField(schema, pcr, "facility", "eOther.20", "Rivera");
  pcr = setRoleUnable(schema, pcr, "facility", "4515021");
  const issues = postCheck(schema, pcr).issues.filter((i) => i.element?.startsWith("eOther."));
  assert.deepEqual(issues, []);
  const xml = pcrXml(schema, { agency: fixture.agency, uuid: fixture.uuid, pcr });
  const flat = xml.replace(/>\s+</g, "><");
  assert.match(flat, /<eOther\.SignatureGroup><eOther\.12>4512005<\/eOther\.12><eOther\.13>4513007<\/eOther\.13><eOther\.15>4515021<\/eOther\.15><eOther\.20>Rivera<\/eOther\.20><eOther\.21>Dana<\/eOther\.21><\/eOther\.SignatureGroup>/);
  const result = await runNemsisSchematron(xml);
  assert.equal(result.errorCount, 0);
});

test("the signing screen can store the signer's printed name, and cards show who signed", () => {
  // Staff type their name on the signing sheet; it is stored with the drawing (eOther.21 first, eOther.20 last).
  let pcr = signRole(schema, {}, "facility", { dataUrl, firstName: "  Dana ", lastName: "Reyes" });
  let sig = roleSignature(schema, pcr, "facility");
  assert.equal(sig.firstName, "Dana");
  assert.equal(sig.lastName, "Reyes");
  assert.equal(sig.status, "4515033", "staff sign as Signed-Not Patient");
  assert.equal(roleSignerName(schema, pcr, "facility"), "Dana Reyes");
  // Signing again with blank names clears them; leaving the names out keeps what is there.
  pcr = signRole(schema, pcr, "facility", { dataUrl, firstName: "", lastName: " " });
  assert.equal(roleSignature(schema, pcr, "facility").firstName, "");
  assert.equal(roleSignerName(schema, pcr, "facility"), "");
  pcr = setRoleField(schema, pcr, "facility", "eOther.21", "Dana");
  pcr = signRole(schema, pcr, "facility", { dataUrl });
  assert.equal(roleSignerName(schema, pcr, "facility"), "Dana");

  // The patient signing for themself is named from the patient's charted name, before and after signing.
  let patient = setLeaf(schema, setLeaf(schema, {}, "ePatient.03", "Jane"), "ePatient.02", "Doe");
  assert.equal(roleSignerName(schema, patient, "patient"), "Jane Doe");
  patient = signRole(schema, patient, "patient", { dataUrl });
  assert.equal(roleSignerName(schema, patient, "patient"), "Jane Doe");
  // A representative is named on the row, not from the patient's name.
  patient = setRoleField(schema, patient, "patient", "eOther.12", "4512017");
  assert.equal(roleSignerName(schema, patient, "patient"), "");
  patient = setRoleField(schema, patient, "patient", "eOther.21", "Sam");
  assert.equal(roleSignerName(schema, patient, "patient"), "Sam");
  assert.equal(roleSignerName(schema, {}, "crew"), "");

  assert.equal(roleNamesSigner("facility", ""), true);
  assert.equal(roleNamesSigner("witness", ""), true);
  assert.equal(roleNamesSigner("patient", "4512015"), false);
  assert.equal(roleNamesSigner("patient", "4512017"), true);
  assert.equal(roleNamesSigner("refusal", "4512017"), true);
});
