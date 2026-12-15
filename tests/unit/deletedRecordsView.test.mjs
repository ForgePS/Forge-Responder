// The Deleted Records page: who sees it, who restores what, filtering.
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canRestoreKind, canViewDeletedRecords, filterDeletedRecords, snapshotFacts } from "../../src/lib/deletedRecordsView.js";
import { canAccessNavItem } from "../../src/lib/permissions.js";

const rows = [
  { id: "a", kind: "inspection", label: "INS-2026-0001 · Main Street Diner", reason: "Duplicate record", deletedByName: "Chief Ray", snapshot: { status: "completed", result: "Passed", occupancyName: "Main Street Diner" } },
  { id: "b", kind: "preplan", label: "PP-0001 · Warehouse", reason: "Business closed or building demolished", notes: "Torn down in May", relatedCount: 2, snapshot: { status: "published", address: "1 Main" } },
  { id: "c", kind: "inspection", label: "INS-2026-0002", reason: "Created by mistake", restoredAt: "2026-12-01T00:00:00Z" },
];

describe("Deleted Records page", () => {
  it("is for administrators of inspections or preplans", () => {
    assert.equal(canViewDeletedRecords({ manageInspectionConfig: true }), true);
    assert.equal(canViewDeletedRecords({ managePreplanConfig: true }), true);
    assert.equal(canViewDeletedRecords({ editInspections: true }), false);
    assert.equal(canViewDeletedRecords({}, true), true);
    assert.equal(canAccessNavItem("Deleted Records", { manageSystemSettings: true }), true);
    assert.equal(canAccessNavItem("Deleted Records", { viewInspections: true, editInspections: true }), false);
  });

  it("restores only the kinds the person administers (same as the server)", () => {
    assert.equal(canRestoreKind("inspection", { managePreplanConfig: true }), false);
    assert.equal(canRestoreKind("preplan", { managePreplanConfig: true }), true);
    assert.equal(canRestoreKind("preplan", { manageInspectionConfig: true }), true);
    assert.equal(canRestoreKind("inspection", { manageSystemSettings: true }), true);
  });

  it("filters by kind, restored and search text", () => {
    assert.deepEqual(filterDeletedRecords(rows).map((r) => r.id), ["a", "b"]);
    assert.deepEqual(filterDeletedRecords(rows, { showRestored: true }).map((r) => r.id), ["a", "b", "c"]);
    assert.deepEqual(filterDeletedRecords(rows, { kind: "preplan" }).map((r) => r.id), ["b"]);
    assert.deepEqual(filterDeletedRecords(rows, { search: "torn down" }).map((r) => r.id), ["b"]);
    assert.deepEqual(filterDeletedRecords(rows, { search: "chief ray" }).map((r) => r.id), ["a"]);
  });

  it("shows a few facts from the saved copy", () => {
    assert.deepEqual(snapshotFacts(rows[0]), [["Status", "completed"], ["Result", "Passed"], ["Occupancy", "Main Street Diner"]]);
    assert.deepEqual(snapshotFacts(rows[1]), [["Status", "published"], ["Address", "1 Main"], ["Revisions kept", "2"]]);
  });
});

describe("Deleted Records: occupancies, violations and systems", () => {
  it("restores them for inspection administrators only", async () => {
    const { deletedKindLabel } = await import("../../src/lib/deletedRecordsView.js");
    for (const kind of ["occupancy", "violation", "fireProtectionSystem"]) {
      assert.equal(canRestoreKind(kind, { manageInspectionConfig: true }), true, kind);
      assert.equal(canRestoreKind(kind, { managePreplanConfig: true }), false, kind);
    }
    assert.equal(deletedKindLabel("fireProtectionSystem"), "Fire protection system");
    assert.deepEqual(snapshotFacts({ kind: "violation", snapshot: { status: "open", codeCitation: "IFC 1031.2" } }),
      [["Status", "open"], ["Citation", "IFC 1031.2"]]);
  });
});

describe("deleted hydrants", () => {
  it("hydrant administrators see only deleted hydrants", async () => {
    const { deletedRecordsScope } = await import("../../src/lib/deletedRecordsView.js");
    assert.equal(canViewDeletedRecords({ editHydrants: true }), true);
    assert.equal(deletedRecordsScope({ editHydrants: true }), "hydrant");
    assert.equal(deletedRecordsScope({ manageInspectionConfig: true, editHydrants: true }), "");
    assert.equal(deletedRecordsScope({}, true), "");
    assert.equal(canRestoreKind("hydrant", { manageWaterDistricts: true }), true);
    assert.equal(canRestoreKind("hydrant", { manageInspectionConfig: true }), false);
  });

  it("hydrant lists drop deleted markers and the shipped hydrants they match", async () => {
    const { withoutDeletedHydrants } = await import("../../src/lib/hydrantDeletion.js");
    const tenant = [{ location_id: "L1", hydrant_id: "H1", deleted: true }, { location_id: "L2", hydrant_id: "H2" }];
    const shipped = [{ location_id: "L1", hydrant_id: "H1" }, { location_id: "L3", hydrant_id: "H3" }];
    assert.deepEqual(withoutDeletedHydrants([...shipped, ...tenant], tenant).map((h) => h.hydrant_id), ["H3", "H2"]);
  });
});
