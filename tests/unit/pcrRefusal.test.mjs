// Patient refusal workflow (src/lib/pcr/pcrRefusal.js) and the crew, driver, witness and refusal signature roles
// (src/lib/pcr/pcrSignatures.js): what is charted where, reminders, the department's posting rules (pcrForm.js),
// printing, sync, and NEMSIS validity of what is stored.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { SIGNATURE_GROUP, getValue, pcrXml, postCheck, sectionForPath, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { pcrPrintHtml } from "../../src/lib/nemsis/pcrPrint.js";
import { documentationSuggestions } from "../../src/lib/pcr/pcrQuality.js";
import { normalizePcrForm, withDepartmentIssues } from "../../src/lib/pcr/pcrForm.js";
import { postIssues } from "../../src/lib/pcr/pcrEditing.js";
import { pcrBase, pcrDeviceData, pcrMergePaths } from "../../src/field/fieldPcr.js";
import {
  AGAINST_MEDICAL_ADVICE,
  CAPACITY_ITEMS,
  REFUSAL_OF_CARE,
  REFUSAL_OF_TRANSPORT,
  RISK_ITEMS,
  isRefusal,
  normalizeRefusal,
  refusalChecklist,
  refusalGaps,
  refusalKinds,
  refusalSignatureReasons,
  withCapacityAnswer,
  withRefusalNote,
  withRiskChecked,
} from "../../src/lib/pcr/pcrRefusal.js";
import {
  PAPER_COPY,
  SIGNATURE_ROLES,
  SIGNATURE_ROLE_IDS,
  ensureRoleRow,
  requiredSignatureIssues,
  roleCards,
  roleDone,
  roleExpected,
  roleRowIndex,
  roleRowIndexes,
  roleSignature,
  setRoleField,
  setRoleUnable,
  signRole,
  signatureContext,
  signatureGaps,
} from "../../src/lib/pcr/pcrSignatures.js";

const require = createRequire(import.meta.url);
const { runNemsisSchematron } = require("../../functions/lib/nemsis/schematron.js");
const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const dataUrl = `data:image/png;base64,${PNG}`;
const at = (i) => ({ [SIGNATURE_GROUP]: i });

/** The chest pain fixture changed to a patient who refuses transport after evaluation. */
function refusalReport() {
  let pcr = structuredClone(fixture.data);
  pcr = setLeaf(schema, pcr, "eDisposition.28", "4228003");
  pcr = setLeaf(schema, pcr, "eDisposition.30", "4230009");
  pcr = setLeaf(schema, pcr, "eDisposition.01", undefined);
  return pcr;
}
const fullChecklist = () => {
  let r = {};
  for (const item of CAPACITY_ITEMS) r = withCapacityAnswer(r, item.id, true);
  for (const item of RISK_ITEMS) r = withRiskChecked(r, item.id, true);
  return r;
};

test("a refusal is read from the NEMSIS disposition, and its signature reasons follow it", () => {
  assert.equal(isRefusal(schema, fixture.data), false);
  assert.deepEqual(refusalKinds(schema, setLeaf(schema, {}, "eDisposition.30", "4230009")), { care: false, transport: true });
  assert.deepEqual(refusalKinds(schema, setLeaf(schema, {}, "eDisposition.28", "4228007")), { care: true, transport: false });
  const both = refusalReport();
  assert.deepEqual(refusalSignatureReasons(schema, both), [REFUSAL_OF_CARE, REFUSAL_OF_TRANSPORT]);
  assert.deepEqual(refusalSignatureReasons(schema, {}), [REFUSAL_OF_CARE], "refusal of care when nothing says otherwise");
  for (const code of [REFUSAL_OF_CARE, REFUSAL_OF_TRANSPORT]) assert.ok(schema.codeLabel("eOther.13", code, "EMSDataSet"));
  assert.equal(schema.codeLabel("eDisposition.31", AGAINST_MEDICAL_ADVICE, "EMSDataSet"), "Against Medical Advice");
});

test("the capacity checklist and risks attestation are kept clean on the report", () => {
  assert.deepEqual(normalizeRefusal({ capacity: { oriented: true, bogus: true, ofAge: "yes" }, risks: { explained: true, understood: false, x: true }, note: "  ", extra: 1 }), {
    capacity: { oriented: true },
    risks: { explained: true },
  });
  let r = withCapacityAnswer(undefined, "oriented", true);
  r = withCapacityAnswer(r, "unimpaired", false);
  assert.deepEqual(r.capacity, { oriented: true, unimpaired: false });
  assert.deepEqual(withCapacityAnswer(r, "unimpaired", undefined).capacity, { oriented: true }, "undefined clears an answer");
  assert.throws(() => withCapacityAnswer(r, "nope", true), /unknown capacity item/);
  assert.throws(() => withRiskChecked(r, "nope", true), /unknown risk item/);
  r = withRiskChecked(r, "explained", true);
  assert.deepEqual(withRiskChecked(r, "explained", false).risks, {});
  r = withRefusalNote(r, "Medical control (Dr. on call) agreed.");
  assert.equal(r.note, "Medical control (Dr. on call) agreed.");
  assert.equal(withRefusalNote(r, "").note, undefined);
  assert.equal(withRefusalNote(r, "x".repeat(5000)).note.length, 2000);

  const state = refusalChecklist(r);
  assert.equal(state.capacityAnswered, false);
  assert.deepEqual(state.capacityConcerns, ["unimpaired"]);
  assert.equal(state.complete, false);
  assert.equal(refusalChecklist(fullChecklist()).complete, true);
  assert.equal(refusalChecklist(withCapacityAnswer(fullChecklist(), "noDanger", false)).complete, true, "a No is an answer; it is flagged, not missing");
});

test("refusal suggestions: reason, capacity, a No answer, risks; none when it isn't a refusal", () => {
  const pcr = refusalReport();
  assert.deepEqual(refusalGaps(schema, pcr, {}).map((g) => g.code), ["refusal-no-reason", "refusal-capacity-unanswered", "refusal-risks-not-attested"]);
  const withReason = setLeaf(schema, pcr, "eDisposition.31", [AGAINST_MEDICAL_ADVICE]);
  assert.deepEqual(refusalGaps(schema, withReason, fullChecklist()), []);
  assert.deepEqual(refusalGaps(schema, withReason, withCapacityAnswer(fullChecklist(), "explainsBack", false)).map((g) => g.code), ["refusal-capacity-concern"]);
  assert.deepEqual(refusalGaps(schema, fixture.data, {}), []);
});

test("crew, driver, witness and refusal rows are told apart from each other and from record signatures", () => {
  let pcr = refusalReport();
  // A controlled substance waste witnessed by another crew member stays in the plain list.
  pcr = setLeaf(schema, setLeaf(schema, pcr, "eOther.12", "4512019", at(0)), "eOther.13", ["4513013"], at(0));
  for (const id of SIGNATURE_ROLE_IDS) assert.equal(roleRowIndex(schema, pcr, id), -1, id);
  pcr = ensureRoleRow(schema, pcr, "refusal").pcr;
  pcr = ensureRoleRow(schema, pcr, "witness").pcr;
  pcr = ensureRoleRow(schema, pcr, "crew").pcr;
  pcr = ensureRoleRow(schema, pcr, "driver").pcr;
  assert.deepEqual(["refusal", "witness", "crew", "driver"].map((id) => roleRowIndex(schema, pcr, id)), [1, 2, 3, 4]);
  assert.equal(roleRowIndex(schema, pcr, "patient"), -1, "the refusal row isn't the patient card");
  assert.deepEqual(getValue(schema, pcr, "eOther.13", at(1)), [REFUSAL_OF_CARE, REFUSAL_OF_TRANSPORT]);
  assert.equal(getValue(schema, pcr, "eOther.12", at(2)), "4512019");
  assert.deepEqual(getValue(schema, pcr, "eOther.13", at(2)), [REFUSAL_OF_CARE, REFUSAL_OF_TRANSPORT], "a refusal witness signs for the refusal");
  assert.equal(getValue(schema, pcr, "eOther.12", at(3)), "4512003");
  assert.deepEqual(getValue(schema, pcr, "eOther.13", at(4)), ["4513005"], "the driver signs a release for billing");
  assert.deepEqual(roleRowIndexes(schema, pcr).sort(), [1, 2, 3, 4]);
  // A witness outside a refusal starts with no reason.
  assert.equal(getValue(schema, ensureRoleRow(schema, {}, "witness").pcr, "eOther.13", at(0)), undefined);

  // The refusal can be signed by a representative; signing gives Signed-Not Patient.
  pcr = setRoleField(schema, pcr, "refusal", "eOther.12", "4512017");
  pcr = setRoleField(schema, pcr, "refusal", "eOther.14", "4514027");
  pcr = signRole(schema, pcr, "refusal", { dataUrl });
  const sig = roleSignature(schema, pcr, "refusal");
  assert.equal(sig.status, "4515033");
  assert.equal(sig.signed, true);
  assert.equal(roleSignature(schema, signRole(schema, pcr, "crew", { dataUrl }), "crew").status, "4515033");
  for (const role of Object.values(SIGNATURE_ROLES)) {
    for (const code of role.unableStatuses) assert.ok(schema.codeLabel("eOther.15", code, "EMSDataSet"), `${code} is a NEMSIS signature status`);
    for (const code of role.signers) assert.ok(schema.codeLabel("eOther.12", code, "EMSDataSet"), `${code} is a NEMSIS signer`);
  }
});

test("which signatures a report needs, and where their cards are", () => {
  const transported = signatureContext(schema, fixture.data);
  assert.deepEqual(transported, { contact: true, transported: true, refusal: false, patientUnable: false });
  assert.deepEqual(SIGNATURE_ROLE_IDS.filter((id) => roleExpected(id, transported)), ["patient", "facility", "crew"]);
  assert.deepEqual(roleCards(schema, fixture.data), { signatures: ["patient", "facility", "crew", "witness"], refusal: [] });

  // The patient can't sign: a crew member signs for them.
  const unable = setRoleUnable(schema, fixture.data, "patient", "4515023");
  const ctx = signatureContext(schema, unable);
  assert.equal(ctx.patientUnable, true);
  assert.ok(roleExpected("driver", ctx));
  assert.ok(roleCards(schema, unable).signatures.includes("driver"));
  // Signed on paper, or refused to sign: no driver signature.
  assert.equal(signatureContext(schema, setRoleUnable(schema, fixture.data, "patient", PAPER_COPY)).patientUnable, false);
  assert.equal(signatureContext(schema, setRoleUnable(schema, fixture.data, "patient", "4515019")).patientUnable, false);

  const refusal = signatureContext(schema, refusalReport());
  assert.deepEqual(SIGNATURE_ROLE_IDS.filter((id) => roleExpected(id, refusal)), ["crew", "witness", "refusal"]);
  assert.deepEqual(roleCards(schema, refusalReport()), { signatures: ["patient", "facility", "crew"], refusal: ["refusal", "witness"] });
});

test("reminders for crew, driver, witness and refusal signatures", () => {
  const codes = (pcr, notes = {}) => signatureGaps(schema, pcr, { notes }).map((g) => g.code);
  assert.deepEqual(codes(refusalReport()), ["no-crew-signature", "refusal-no-witness-signature", "refusal-no-patient-signature"]);
  let pcr = signRole(schema, refusalReport(), "crew", { dataUrl });
  pcr = setRoleUnable(schema, pcr, "refusal", "4515019"); // refused to sign the refusal
  pcr = setRoleUnable(schema, pcr, "witness", "4515021");
  assert.deepEqual(codes(pcr), ["unable-to-sign-no-note", "unable-to-sign-no-note"]);
  assert.deepEqual(codes(pcr, { refusal: "Refused to sign; police officer present.", witness: "Officer left before signing." }), []);

  const unable = setRoleUnable(schema, signRole(schema, signRole(schema, fixture.data, "facility", { dataUrl }), "crew", { dataUrl }), "patient", "4515023");
  assert.deepEqual(codes(unable, { patient: "GCS 3" }), ["patient-unable-no-driver-signature"]);
  assert.deepEqual(codes(signRole(schema, unable, "driver", { dataUrl }), { patient: "GCS 3" }), []);

  // In the documentation suggestions, each one links to its card.
  const s = documentationSuggestions(schema, refusalReport(), {});
  const refusalSig = s.find((x) => x.code === "refusal-no-patient-signature");
  assert.equal(sectionForPath(refusalSig.path), "disposition");
  assert.equal(sectionForPath(s.find((x) => x.code === "refusal-no-witness-signature").path), "disposition");
  assert.equal(sectionForPath(s.find((x) => x.code === "no-crew-signature").path), "other");
  assert.ok(!s.some((x) => x.code === "refusal-no-signature"), "the old one-line refusal hint is gone");
});

test("the department chooses which signatures block posting, and can require the refusal checklist", () => {
  assert.deepEqual(normalizePcrForm({}).requiredSignatures, []);
  assert.equal(normalizePcrForm({}).requireRefusalChecklist, false);
  const form = normalizePcrForm({ requiredSignatures: ["witness", "refusal", "crew", "nobody", "crew"], requireRefusalChecklist: true });
  assert.deepEqual(form.requiredSignatures, ["crew", "witness", "refusal"]);

  let pcr = refusalReport();
  const blocking = (nemsis, report) => withDepartmentIssues(postCheck(schema, nemsis), schema, nemsis, form, report).blocking.filter((i) => i.code === "department-required");
  assert.equal(blocking(pcr, {}).length, 4, "crew, witness, refusal, checklist");
  assert.ok(blocking(pcr, {}).every((i) => i.blocking && i.severity === "error"));
  assert.deepEqual([...new Set(blocking(pcr, {}).map((i) => sectionForPath(i.path)))].sort(), ["disposition", "other"]);

  pcr = signRole(schema, pcr, "crew", { dataUrl });
  pcr = signRole(schema, pcr, "refusal", { dataUrl });
  pcr = setRoleUnable(schema, pcr, "witness", "4515021");
  assert.equal(blocking(pcr, { refusal: fullChecklist() }).length, 1, "a witness marked not obtained still needs its reason written");
  assert.match(blocking(pcr, { refusal: fullChecklist() })[0].message, /Witness signature: write why/);
  assert.deepEqual(blocking(pcr, { refusal: fullChecklist(), signatureNotes: { witness: "Nobody else on scene." } }), []);
  assert.equal(roleDone(schema, pcr, "witness", { witness: "Nobody else on scene." }), true);

  // Not required: the same gaps are only suggestions. Required but not needed (no refusal): nothing.
  const relaxed = normalizePcrForm({});
  assert.deepEqual(withDepartmentIssues(postCheck(schema, refusalReport()), schema, refusalReport(), relaxed, {}).blocking.filter((i) => i.code === "department-required"), []);
  assert.deepEqual(requiredSignatureIssues(schema, fixture.data, ["witness", "refusal"]), []);
  // The editor's post check carries them too.
  assert.equal(postIssues(schema, form, refusalReport(), null, {}).ok, false);
});

test("a charted refusal stays valid NEMSIS: postCheck and Schematron are clean, and it exports", async () => {
  let pcr = refusalReport();
  pcr = setLeaf(schema, pcr, "eDisposition.31", [AGAINST_MEDICAL_ADVICE]);
  pcr = setRoleField(schema, pcr, "refusal", "eOther.12", "4512017");
  pcr = setRoleField(schema, pcr, "refusal", "eOther.14", "4514051");
  pcr = setRoleField(schema, pcr, "refusal", "eOther.21", "Pat");
  pcr = setRoleField(schema, pcr, "refusal", "eOther.20", "Lee");
  pcr = signRole(schema, pcr, "refusal", { dataUrl, signedAt: "2026-11-17T10:00:00-06:00" });
  pcr = setRoleField(schema, pcr, "witness", "eOther.21", "Sam");
  pcr = signRole(schema, pcr, "witness", { dataUrl, signedAt: "2026-11-17T10:01:00-06:00" });
  pcr = signRole(schema, setRoleField(schema, pcr, "crew", "eOther.20", "Medic"), "crew", { dataUrl, signedAt: "2026-11-17T10:02:00-06:00" });
  pcr = setRoleUnable(schema, pcr, "driver", "4515007");
  const check = postCheck(schema, pcr);
  assert.deepEqual(check.issues.filter((i) => i.element?.startsWith("eOther.") || i.element === "eDisposition.31"), []);
  const codes = (c) => c.blocking.map((i) => `${i.element}:${i.code}`).sort();
  assert.deepEqual(codes(check), codes(postCheck(schema, fixture.data)), "nothing blocking beyond what the plain fixture has");

  const xml = pcrXml(schema, { agency: fixture.agency, uuid: fixture.uuid, pcr });
  const flat = xml.replace(/>\s+</g, "><");
  assert.match(flat, /<eDisposition\.31>4231001<\/eDisposition\.31>/);
  assert.match(flat, /<eOther\.12>4512017<\/eOther\.12><eOther\.13>4513009<\/eOther\.13><eOther\.13>4513021<\/eOther\.13><eOther\.14>4514051<\/eOther\.14><eOther\.15>4515033<\/eOther\.15>/);
  assert.match(flat, /<eOther\.12>4512019<\/eOther\.12>/);
  assert.match(flat, /<eOther\.12>4512001<\/eOther\.12><eOther\.13>4513005<\/eOther\.13><eOther\.15>4515007<\/eOther\.15>/);
  assert.doesNotMatch(xml, /capacity|risks|explainsBack/, "the checklist is never put in the NEMSIS document");
  const result = await runNemsisSchematron(xml);
  assert.equal(result.errorCount, 0);
});

test("the checklist prints and syncs between FORGE FIELD and the RMS", () => {
  const refusal = withRefusalNote(withCapacityAnswer(withRiskChecked({}, "explained", true), "oriented", false), "Spouse <present>.");
  const html = pcrPrintHtml(schema, { number: "PCR-1", nemsis: {}, refusal, signatureNotes: { witness: "Nobody else on scene." } }, { when: (v) => v });
  assert.match(html, /Refusal: capacity and risks explained/);
  assert.match(html, /Alert and oriented to person, place, time and event<\/dt><dd>No/);
  assert.match(html, /Spouse &lt;present&gt;\./);
  assert.match(html, /Witness signature<\/dt><dd>Nobody else on scene\./);
  assert.doesNotMatch(pcrPrintHtml(schema, { number: "PCR-2", nemsis: {} }, { when: (v) => v }), /Refusal:/);

  assert.ok(pcrMergePaths(schema).includes("refusal"));
  const doc = { id: "a", uuid: "a", number: "1", status: "draft", nemsis: {}, refusal };
  assert.deepEqual(pcrBase(doc).refusal, refusal);
  assert.deepEqual(pcrDeviceData(doc).refusal, refusal);
  assert.deepEqual(pcrDeviceData({ ...doc, refusal: undefined }).refusal, {});
});
