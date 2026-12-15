/**
 * Pure helpers for the Deleted Records page (no Firebase, so tests load them).
 * Who may restore each kind matches functions/lib/recordDeletion.js.
 */
const INSPECTION_ADMIN = ["manageInspectionConfig", "manageSystemSettings"];
const HYDRANT_ADMIN = ["manageWaterCompanies", "manageWaterDistricts", "editHydrants", "manageSystemSettings"];
const RESTORE_KEYS = {
  inspection: INSPECTION_ADMIN,
  preplan: ["managePreplanConfig", ...INSPECTION_ADMIN],
  occupancy: INSPECTION_ADMIN,
  violation: INSPECTION_ADMIN,
  fireProtectionSystem: INSPECTION_ADMIN,
  hydrant: HYDRANT_ADMIN,
};

export const DELETED_RECORD_KINDS = [
  { id: "all", label: "All" },
  { id: "inspection", label: "Inspections" },
  { id: "preplan", label: "Preplans" },
  { id: "occupancy", label: "Occupancies" },
  { id: "violation", label: "Violations" },
  { id: "fireProtectionSystem", label: "Fire protection systems" },
  { id: "hydrant", label: "Hydrants" },
];

/** "Inspection", "Fire protection system"… for a badge. */
export function deletedKindLabel(kind) {
  return {
    inspection: "Inspection",
    preplan: "Preplan",
    occupancy: "Occupancy",
    violation: "Violation",
    fireProtectionSystem: "Fire protection system",
    hydrant: "Hydrant",
  }[kind] || "Record";
}

/** Who opens the page: any administrator of inspections, preplans or hydrants. */
export function canViewDeletedRecords(permissions = {}, isCreator = false) {
  return Boolean(isCreator)
    || ["manageInspectionConfig", "managePreplanConfig", ...HYDRANT_ADMIN].some((key) => permissions?.[key] === true);
}

/**
 * What this person may list: every deleted record ("") or only hydrants
 * ("hydrant"), matching the Firestore rules on deletedRecords.
 */
export function deletedRecordsScope(permissions = {}, isCreator = false) {
  if (isCreator) return "";
  return ["manageInspectionConfig", "managePreplanConfig", "manageSystemSettings"].some((key) => permissions?.[key] === true)
    ? ""
    : "hydrant";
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
  const kept = row.relatedCount ? String(row.relatedCount) : "";
  const facts = {
    inspection: [
      ["Status", s.status],
      ["Result", s.result],
      ["Occupancy", s.occupancyName || s.occupancySnapshot?.name],
      ["Type", s.inspectionTypeSnapshot?.label || s.inspectionTypeName],
      ["Scheduled", s.scheduledStart || s.scheduledAt],
      ["Completed", s.completedAt],
    ],
    preplan: [
      ["Status", s.status],
      ["Facility", s.facilityName || s.businessName || s.occupancyName],
      ["Address", s.address],
      ["Risk", s.riskLevel],
      ["Revisions kept", kept],
    ],
    occupancy: [
      ["Status", s.status],
      ["Address", s.address],
      ["Occupancy type", s.occupancyType || s.occupancyClassification],
      ["Contact", s.contactName],
    ],
    violation: [
      ["Status", s.status],
      ["Citation", s.codeCitation],
      ["Severity", s.severity],
      ["Occupancy", s.occupancyName],
      ["Inspection", s.inspectionNumber],
    ],
    fireProtectionSystem: [
      ["Status", s.status],
      ["Type", s.systemTypeId],
      ["Occupancy", s.occupancyName],
      ["Last test", s.lastTestAt],
      ["Tests, impairments and deficiencies kept", kept],
    ],
    hydrant: [
      ["Status", s.status],
      ["Address", s.address || s.street || s.location],
      ["District", s.district],
      ["Provider", s.provider || s.water_assoc],
    ],
  }[row.kind] || [["Status", s.status]];
  return facts.filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== "")
    .map(([label, value]) => [label, String(value)]);
}
