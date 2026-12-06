// ePCR reporting (EMS analytics and the "Report" section): department admins and billing users only.
import test from "node:test";
import assert from "node:assert/strict";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { canAccessNavItem, canViewPcrReporting } from "../../src/lib/permissions.js";
import { SOFTWARE, fillRecordDefaults, getValue, newPcr, postCheck, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { PCR_REPORTING_SECTIONS, normalizePcrForm, visibleSections } from "../../src/lib/pcr/pcrForm.js";
import fs from "node:fs";
import path from "node:path";
import { ADMIN_PERMISSION_GROUPS, ADMIN_PERMISSION_KEYS, ADMIN_PERMISSION_LABELS } from "../../src/data/adminRegistry.js";

const supervisor = { editPcrs: true, viewAllPcrs: true, unlockPcrs: true, exportPcrs: true, reviewPcrs: true };

test("admins, billing users and the creator see ePCR reporting", () => {
  assert.equal(canViewPcrReporting({}, false, { roleIds: ["fireChief"] }), true);
  assert.equal(canViewPcrReporting({}, false, { roleIds: ["itAdmin"] }), true);
  assert.equal(canViewPcrReporting({}, false, { role: "department_admin" }), true);
  assert.equal(canViewPcrReporting({ viewPcrBilling: true }, false, { roleIds: ["firefighter"] }), true);
  assert.equal(canViewPcrReporting({}, true, {}), true);
});

test("everyone else doesn't, supervisors with every other PCR key included", () => {
  assert.equal(canViewPcrReporting({ editPcrs: true }, false, { roleIds: ["firefighter"] }), false);
  assert.equal(canViewPcrReporting(supervisor, false, { roleIds: ["battalionChief"] }), false);
  assert.equal(canViewPcrReporting({ viewPcrBilling: false }, false, { roleIds: ["member"] }), false);
  assert.equal(canViewPcrReporting(), false);
});

test("the Report section is left out of the editor for people without reporting access", () => {
  const schema = loadNemsisSchema();
  const form = normalizePcrForm(null);
  const ids = (opts) => visibleSections(schema, form, opts).map((s) => s.id);
  assert.deepEqual(PCR_REPORTING_SECTIONS, ["record"]);
  assert.ok(ids().includes("record"), "default keeps it (callers opt out)");
  assert.ok(ids({ canViewReporting: true }).includes("record"));
  const hidden = ids({ canViewReporting: false });
  assert.ok(!hidden.includes("record"));
  assert.equal(hidden.length, ids().length - 1, "only the Report section goes");
  assert.ok(hidden.includes("payment") && hidden.includes("narrative"));
});

// fieldSession.js pulls in browser-only imports (images), so check the wiring in the source; the logic is above.
test("FORGE FIELD and the RMS use the same check", () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
  // FIELD's access snapshot keeps roleIds (legacy department_admin maps to fireChief), not membership.role.
  assert.equal(canViewPcrReporting({}, false, { roleIds: ["fireChief"] }), true);
  assert.match(read("src/field/fieldSession.js"), /pcrReporting: canViewPcrReporting\(permissions, isCreator, \{ roleIds \}\)/);
  assert.match(read("src/field/screens/PcrFormScreen.jsx"), /visibleSections\(schema, pcrForm, \{ canViewReporting: Boolean\(caps\.pcrReporting\) \}\)/);
  assert.match(read("src/components/pcr/PcrEditor.jsx"), /visibleSections\(schema, form, \{ canViewReporting \}\)/);
  const page = read("src/pages/PatientCareReportsPage.jsx");
  assert.match(page, /view === "analytics" && canViewReporting/);
  assert.match(page, /\{canViewReporting \? <button.*setView\("analytics"\)/);
  assert.match(read("src/App.jsx"), /canViewReporting=\{canViewPcrReporting\(permissions, isCreator, membership\)\}/);
});

test("viewPcrBilling can be granted in System Admin", () => {
  assert.ok(ADMIN_PERMISSION_KEYS.includes("viewPcrBilling"));
  assert.ok(ADMIN_PERMISSION_LABELS.viewPcrBilling);
  assert.ok(ADMIN_PERMISSION_GROUPS.find((g) => g.label === "EMS patient care reports (PHI)").keys.includes("viewPcrBilling"));
});

test("blank eRecord values are filled in; values already there are kept", () => {
  const schema = loadNemsisSchema();
  const full = newPcr(schema, { uuid: "u-1", number: "PCR-2026-0001", softwareVersion: "0.1.0", agency: { number: "A1" } });
  assert.equal(fillRecordDefaults(schema, full, { number: "OTHER", softwareVersion: "9.9.9" }), full, "nothing blank, same object");

  let blank = full;
  for (const el of ["eRecord.01", "eRecord.02", "eRecord.03", "eRecord.04"]) blank = setLeaf(schema, blank, el, "");
  const filled = fillRecordDefaults(schema, blank, { number: "PCR-2026-0001", softwareVersion: "0.2.0" });
  assert.equal(getValue(schema, filled, "eRecord.01"), "PCR-2026-0001");
  assert.equal(getValue(schema, filled, "eRecord.02"), SOFTWARE.creator);
  assert.equal(getValue(schema, filled, "eRecord.03"), SOFTWARE.name);
  assert.equal(getValue(schema, filled, "eRecord.04"), "0.2.0");

  const recordIssues = (pcr) => postCheck(schema, pcr).blocking.filter((i) => String(i.path || "").includes("eRecord"));
  assert.ok(recordIssues(blank).length > 0, "blank eRecord blocks posting");
  assert.deepEqual(recordIssues(filled), [], "filled eRecord doesn't");
});

test("both editors fill eRecord, and FIELD won't open the Report section for crews", () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
  assert.match(read("src/components/pcr/PcrEditor.jsx"), /fillRecordDefaults\(schema, nemsis, \{ number: report\.number, softwareVersion: APP_VERSION \}\)/);
  const field = read("src/field/screens/PcrFormScreen.jsx");
  assert.match(field, /fillRecordDefaults\(schema, nemsis, \{ number: data\.number, softwareVersion: APP_VERSION \}\)/);
  assert.match(field, /sectionHidden = !caps\.pcrReporting && PCR_REPORTING_SECTIONS\.includes\(sectionId\)/);
  assert.match(field, /\{sectionHidden \? \(/);
});

test("admins and billing users open Patient Care Reports even without other PCR permissions", () => {
  const nav = (permissions, membership = {}, isCreator = false) => canAccessNavItem("Patient Care Reports", permissions, { isCreator, membership });
  assert.equal(nav({}, { roleIds: ["itAdmin"] }), true, "IT Admin by role");
  assert.equal(nav({ viewPcrBilling: true }, { roleIds: ["member"] }), true, "billing permission only");
  assert.equal(nav({ editPcrs: true }, { roleIds: ["firefighter"] }), true, "crews as before");
  assert.equal(nav({ viewAllPcrs: true }), true, "supervisors as before");
  assert.equal(nav({}, { roleIds: ["member"] }), false, "everyone else still doesn't");
  assert.equal(nav({}), false, "no membership passed: no admin role");
});

test("the menu and the page use the same gate, with membership", () => {
  const app = fs.readFileSync(path.join(ROOT, "src/App.jsx"), "utf8");
  assert.match(app, /filterNavGroups\(navGroups, permissions, \{ isCreator, membership \}\)/);
  assert.match(app, /current === "Patient Care Reports" \? \(\s*canAccessNavItem\("Patient Care Reports", permissions, \{ isCreator, membership \}\)/);
  // Reading stays as before: without a read-all key the list asks only for the reports this person was on.
  const page = fs.readFileSync(path.join(ROOT, "src/pages/PatientCareReportsPage.jsx"), "utf8");
  assert.match(page, /listPcrs\(departmentId, \{ uid, readAll: canViewAll \}\)/);
});
