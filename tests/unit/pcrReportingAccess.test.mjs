// ePCR reporting (EMS analytics and the "Report" section): department admins and billing users only.
import test from "node:test";
import assert from "node:assert/strict";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { canViewPcrReporting } from "../../src/lib/permissions.js";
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
