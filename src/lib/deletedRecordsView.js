/**
 * Pure helpers for the Deleted Records page (no Firebase, so tests load them).
 * Who may restore each kind matches functions/lib/recordDeletion.js.
 */
const RESTORE_KEYS = {
  inspection: ["manageInspectionConfig", "manageSystemSettings"],
  preplan: ["managePreplanConfig", "manageInspectionConfig", "manageSystemSettings"],
};

export const DELETED_RECORD_KINDS = [
  { id: "all", label: "All" },
  { id: "inspection", label: "Inspections" },
  { id: "preplan", label: "Preplans" },
];

/** Who opens the page: any administrator of inspections or preplans. */
export function canViewDeletedRecords(permissions = {}, isCreator = false) {
  return Boolean(isCreator)
    || ["manageInspectionConfig", "managePreplanConfig", "manageSystemSettings"].some((key) => permissions?.[key] === true);
}

/** Whether this person may restore a deleted record of this kind. */
export function canRestoreKind(kind, permissions = {}, isCreator = false) {
  if (isCreator) return true;
  return (RESTORE_KEYS[kind] || []).some((key) => permissions?.[key] === true);
}

/** Rows for the chosen kind, hiding restored ones unless asked, matching the search text. */
export function filterDeletedRecords(rows = [], { kind = "all", showRestored = false, search = "" } = {}) {
  const needle = String(search || "").trim().toLowerCase();
  return rows.filter((row) => {
    if (kind !== "all" && row.kind !== kind) return false;
    if (!showRestored && row.restoredAt) return false;
    if (!needle) return true;
    return [row.label, row.recordId, row.reason, row.notes, row.deletedByName]
      .some((value) => String(value || "").toLowerCase().includes(needle));
  });
}

/** A few facts from the saved copy, to recognise the record. */
export function snapshotFacts(row = {}) {
  const s = row.snapshot || {};
  const facts = row.kind === "inspection"
    ? [
      ["Status", s.status],
      ["Result", s.result],
      ["Occupancy", s.occupancyName || s.occupancySnapshot?.name],
      ["Type", s.inspectionTypeSnapshot?.label || s.inspectionTypeName],
      ["Scheduled", s.scheduledStart || s.scheduledAt],
      ["Completed", s.completedAt],
    ]
    : [
      ["Status", s.status],
      ["Facility", s.facilityName || s.businessName || s.occupancyName],
      ["Address", s.address],
      ["Risk", s.riskLevel],
      ["Revisions kept", row.relatedCount ? String(row.relatedCount) : ""],
    ];
  return facts.filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== "")
    .map(([label, value]) => [label, String(value)]);
}
