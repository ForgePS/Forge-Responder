"use strict";
/**
 * Administrators delete an inspection, preplan, occupancy, violation, fire
 * protection system or hydrant, with a reason picked from a
 * fixed list (src/lib/recordDeletionReasons.js keeps the same list for the RMS).
 *
 * Deleting only happens here, so it can't skip the record of it: before
 * anything is removed, a copy of everything deleted is kept in
 * departments/{id}/deletedRecords/{archiveId} (and its documents/ subcollection),
 * readable only by administrators, and the deletion goes in the audit log.
 * The Firestore rules refuse deletes of these records from the app.
 *
 * restoreDeletedRecord puts a deleted record (and its related documents) back
 * from that copy, marks the copy restored and writes the audit log.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { assertMemberPermission, isPlatformCreator } = require("./access");
const { isDemoDepartment } = require("./demoGuard");

const OTHER_REASON = "Other (explain in notes)";
const DELETE_REASONS = Object.freeze([
  "Created by mistake",
  "Duplicate record",
  "Entered for the wrong occupancy or address",
  "Test or training record",
  "Business closed or building demolished",
  "Equipment removed or replaced",
  "Replaced by a newer record",
  OTHER_REASON,
]);
const MAX_NOTES = 1000;
const BATCH_LIMIT = 400;

/**
 * What can be deleted. related: documents deleted (and restored) with the record,
 * found by a field pointing at it. blockers: documents that must be gone first,
 * because they would be left pointing at nothing.
 */
const KINDS = Object.freeze({
  inspection: {
    collection: "inspections",
    noun: "inspection",
    plural: "inspections",
    module: "Inspections",
    planModule: "inspections",
    permissions: ["manageInspectionConfig", "manageSystemSettings"],
    label: (r) => [r.inspectionNumber, r.occupancyName || r.occupancySnapshot?.name].filter(Boolean).join(" · "),
    auditEvent: "inspection",
  },
  preplan: {
    collection: "preplans",
    noun: "preplan",
    plural: "preplans",
    module: "Preplans",
    planModule: "preplans",
    permissions: ["managePreplanConfig", "manageInspectionConfig", "manageSystemSettings"],
    label: (r) => [r.preplanNumber, r.facilityName || r.businessName || r.occupancyName || r.address].filter(Boolean).join(" · "),
    related: [{ collection: "preplanRevisions", field: "preplanId" }],
    // Each revision's restricted answers live under the revision's id.
    restoreCollections: ["preplanRevisions", "preplanRestricted"],
  },
  occupancy: {
    collection: "occupancies",
    noun: "occupancy",
    plural: "occupancies",
    module: "Occupancies",
    planModule: "occupancies",
    permissions: ["manageInspectionConfig", "manageSystemSettings"],
    label: (r) => [r.name || r.businessName || r.dbaName, r.address].filter(Boolean).join(" · "),
    auditEvent: "occupancy",
    blockers: [
      { collection: "inspections", field: "occupancyId", noun: "inspection" },
      { collection: "preplans", field: "occupancyId", noun: "preplan" },
      { collection: "fireProtectionSystems", field: "occupancyId", noun: "fire protection system" },
      { collection: "violations", field: "occupancyId", noun: "violation" },
    ],
  },
  violation: {
    collection: "violations",
    noun: "violation",
    plural: "violations",
    module: "Violations",
    planModule: "inspections",
    permissions: ["manageInspectionConfig", "manageSystemSettings"],
    label: (r) => [r.name || r.codeCitation, r.occupancyName, r.inspectionNumber].filter(Boolean).join(" · "),
    auditEvent: "violation",
  },
  fireProtectionSystem: {
    collection: "fireProtectionSystems",
    noun: "fire protection system",
    plural: "fire protection systems",
    module: "Fire Protection Systems",
    planModule: "inspections",
    permissions: ["manageInspectionConfig", "manageSystemSettings"],
    label: (r) => [r.systemNumber, r.name, r.occupancyName].filter(Boolean).join(" · "),
    auditEvent: "fireProtectionSystem",
    related: [
      { collection: "fpsTestReports", field: "systemId" },
      { collection: "fpsImpairments", field: "systemId" },
      { collection: "fpsDeficiencies", field: "systemId" },
    ],
  },
  // A hydrant can also come from a file shipped with the app
  // (public/departments/{id}/hydrants.json), so removing its document would
  // bring it back. Deleting leaves a marker (deleted: true) that every hydrant
  // list hides (src/lib/hydrantDeletion.js); restoring replaces the marker.
  // Its inspections, flow tests and damage reports stay as history.
  hydrant: {
    collection: "hydrants",
    noun: "hydrant",
    plural: "hydrants",
    module: "Hydrants",
    planModule: "hydrants",
    permissions: ["manageWaterCompanies", "manageWaterDistricts", "editHydrants", "manageSystemSettings"],
    label: (r) => [r.hydrant_id || r.official_hydrant_id || r.location_id, r.address || r.street || r.location].filter(Boolean).join(" · "),
    marker: true,
  },
});

/** What stays in a hydrant's document after it is deleted. */
function deletedMarker(record, departmentId, archiveId, stamp) {
  const keep = {};
  for (const key of ["location_id", "hydrant_id", "official_hydrant_id"]) {
    if (record[key] !== undefined && record[key] !== null && record[key] !== "") keep[key] = record[key];
  }
  return { ...keep, departmentId, deleted: true, deletedAt: stamp, deletedRecordId: archiveId };
}

/** Collections a restore may write back for this kind. */
function restoreCollectionsFor(config) {
  return new Set(config.restoreCollections || (config.related || []).map((row) => row.collection));
}

const text = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const nowIso = () => new Date().toISOString();

function cleanId(value, label) {
  const id = text(value, 200);
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) throw new HttpsError("invalid-argument", `${label} is required.`);
  return id;
}

/** The checked reason and notes, or an error a person can act on. */
function cleanReason(data = {}) {
  const reason = text(data.reason, 120);
  if (!DELETE_REASONS.includes(reason)) throw new HttpsError("invalid-argument", "Choose why this is being deleted.");
  const notes = text(data.notes, MAX_NOTES);
  if (reason === OTHER_REASON && notes.length < 3) {
    throw new HttpsError("invalid-argument", "Explain why in the notes when the reason is Other.");
  }
  return { reason, notes };
}

/** The other documents that go with a record (a preplan's revisions and restricted answers, a system's tests…). */
async function relatedDocs(db, departmentId, kind, recordId) {
  const config = KINDS[kind];
  const rows = [];
  for (const link of config.related || []) {
    const snap = await db.collection(`departments/${departmentId}/${link.collection}`).where(link.field, "==", recordId).get();
    rows.push(...snap.docs.map((row) => ({ collection: link.collection, id: row.id, ref: row.ref, data: row.data() })));
  }
  if (kind === "preplan") {
    const revisions = rows.filter((row) => row.collection === "preplanRevisions");
    const restricted = await Promise.all(revisions.map((row) => db.doc(`departments/${departmentId}/preplanRestricted/${row.id}`).get()));
    rows.push(...restricted.filter((row) => row.exists).map((row) => ({ collection: "preplanRestricted", id: row.id, ref: row.ref, data: row.data() })));
  }
  return rows;
}

/** Refuse when other records still point at this one (an occupancy's inspections…). */
async function assertNothingDependsOn(db, departmentId, config, recordId) {
  const left = [];
  for (const blocker of config.blockers || []) {
    const count = (await db.collection(`departments/${departmentId}/${blocker.collection}`)
      .where(blocker.field, "==", recordId).count().get()).data().count;
    if (count) left.push(`${count} ${blocker.noun}${count === 1 ? "" : "s"}`);
  }
  if (left.length) {
    throw new HttpsError("failed-precondition",
      `This ${config.noun} still has ${left.join(", ")}. Delete or move those first, so nothing is left pointing at it.`);
  }
}

async function commitInChunks(db, ops) {
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    for (const op of ops.slice(i, i + BATCH_LIMIT)) op(batch);
    await batch.commit();
  }
}

/** Who may manage deleted records of any kind (each kind is checked again below). */
const ANY_ADMIN = ["manageInspectionConfig", "managePreplanConfig", "manageSystemSettings",
  "manageWaterCompanies", "manageWaterDistricts", "editHydrants"];

async function assertDepartmentAllows(db, request, departmentId, config, verb) {
  if (isDemoDepartment(departmentId) && !(await isPlatformCreator(db, request.auth))) {
    throw new HttpsError("permission-denied", `${verb} records is turned off in the demo department.`);
  }
  const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
  const modules = ent.data()?.modules;
  if (Array.isArray(modules) && !modules.includes(config.planModule)) {
    throw new HttpsError("permission-denied", `${config.module} aren't included in your department's plan.`);
  }
}

/**
 * Put a deleted inspection or preplan back. The record must not exist again
 * under the same id, and each copy is restored once.
 */
async function restoreDeletedRecord(db, request) {
  const departmentId = cleanId(String(request.data?.departmentId || "").toLowerCase(), "departmentId");
  const archiveId = cleanId(request.data?.deletedRecordId, "deletedRecordId");
  const permissions = await assertMemberPermission(db, departmentId, request.auth, ANY_ADMIN,
    "Only administrators can restore deleted records.");

  const archiveRef = db.doc(`departments/${departmentId}/deletedRecords/${archiveId}`);
  const archiveSnap = await archiveRef.get();
  if (!archiveSnap.exists) throw new HttpsError("not-found", "That deleted record wasn't found.");
  const archive = archiveSnap.data();
  const config = KINDS[archive.kind];
  if (!config || !archive.recordId || !archive.snapshot) {
    throw new HttpsError("failed-precondition", "This copy can't be restored.");
  }
  if (!config.permissions.some((key) => permissions[key] === true)) {
    throw new HttpsError("permission-denied", `Only administrators can restore ${config.plural}.`);
  }
  await assertDepartmentAllows(db, request, departmentId, config, "Restoring");
  if (archive.restoredAt) throw new HttpsError("failed-precondition", "This record has already been restored.");

  const recordId = cleanId(archive.recordId, "recordId");
  const recordRef = db.doc(`departments/${departmentId}/${config.collection}/${recordId}`);
  const current = await recordRef.get();
  // A hydrant's deleted marker is the one thing a restore may replace.
  if (current.exists && !(config.marker && current.data()?.deleted === true)) {
    throw new HttpsError("failed-precondition", "A record with the same ID exists again, so this copy can't be restored over it.");
  }
  const allowedRelated = restoreCollectionsFor(config);
  const related = (await archiveRef.collection("documents").get()).docs
    .map((row) => row.data())
    .filter((row) => allowedRelated.has(row.collection) && /^[A-Za-z0-9_-]{1,160}$/.test(String(row.id || "")));

  const actorUid = request.auth.uid;
  const actorName = text(request.auth.token?.name || request.auth.token?.email, 200) || "User";
  const stamp = nowIso();
  const label = archive.label || recordId;
  const summary = `Restored ${archive.kind} ${label} (deleted ${archive.deletedAt ? archive.deletedAt.slice(0, 10) : ""} by ${archive.deletedByName || "an administrator"}: ${archive.reason || "no reason"})`;

  await commitInChunks(db, [
    ...related.map((row) => (b) => b.set(db.doc(`departments/${departmentId}/${row.collection}/${row.id}`), row.data || {})),
    (b) => b.set(recordRef, archive.snapshot),
    (b) => b.update(archiveRef, { restoredAt: stamp, restoredByUid: actorUid, restoredByName: actorName }),
    (b) => b.set(db.collection(`departments/${departmentId}/auditLogs`).doc(), {
      action: "restore",
      module: config.module,
      recordId,
      summary,
      deletedRecordId: archiveId,
      actorUid,
      actorName,
      before: null,
      after: { label, status: archive.snapshot.status || "" },
      created_at: stamp,
    }),
    ...(config.auditEvent ? [(b) => b.set(db.collection(`departments/${departmentId}/inspectionAuditEvents`).doc(), {
      action: "restore",
      recordType: config.auditEvent,
      recordId,
      summary,
      actorUid,
      actorName,
      before: { deletedRecordId: archiveId },
      after: { label, status: archive.snapshot.status || "" },
      created_at: stamp,
    })] : []),
  ]);
  return { kind: archive.kind, recordId, label, relatedCount: related.length };
}

async function deleteRecordWithReason(db, request) {
  const kind = text(request.data?.kind, 40);
  const config = KINDS[kind];
  if (!config) throw new HttpsError("invalid-argument", "That kind of record can't be deleted here.");
  const departmentId = cleanId(String(request.data?.departmentId || "").toLowerCase(), "departmentId");
  const recordId = cleanId(request.data?.recordId, "recordId");
  const { reason, notes } = cleanReason(request.data);

  await assertMemberPermission(db, departmentId, request.auth, config.permissions,
    `Only administrators can delete ${config.plural}.`);
  await assertDepartmentAllows(db, request, departmentId, config, "Deleting");

  const recordRef = db.doc(`departments/${departmentId}/${config.collection}/${recordId}`);
  const snap = await recordRef.get();
  if (!snap.exists || snap.data()?.deleted === true) {
    throw new HttpsError("not-found", "That record wasn't found. It may already have been deleted.");
  }
  const record = snap.data();
  await assertNothingDependsOn(db, departmentId, config, recordId);
  const related = await relatedDocs(db, departmentId, kind, recordId);

  const actorUid = request.auth.uid;
  const actorName = text(request.auth.token?.name || request.auth.token?.email, 200) || "User";
  const label = text(config.label(record), 300) || recordId;
  const stamp = nowIso();
  const archiveRef = db.collection(`departments/${departmentId}/deletedRecords`).doc();
  const summary = `Deleted ${kind} ${label}. Reason: ${reason}${notes ? ` (${notes})` : ""}`;

  // 1. Keep the copy and the audit entries. 2. Only then delete.
  await commitInChunks(db, [
    (b) => b.set(archiveRef, {
      id: archiveRef.id,
      kind,
      collection: config.collection,
      recordId,
      label,
      reason,
      notes,
      deletedAt: stamp,
      deletedByUid: actorUid,
      deletedByName: actorName,
      relatedCount: related.length,
      snapshot: record,
    }),
    ...related.map((row) => (b) => b.set(archiveRef.collection("documents").doc(), {
      collection: row.collection, id: row.id, data: row.data,
    })),
    (b) => b.set(db.collection(`departments/${departmentId}/auditLogs`).doc(), {
      action: "delete",
      module: config.module,
      recordId,
      summary,
      reason,
      notes,
      deletedRecordId: archiveRef.id,
      actorUid,
      actorName,
      before: { label, status: record.status || "" },
      after: null,
      created_at: stamp,
    }),
    ...(config.auditEvent ? [(b) => b.set(db.collection(`departments/${departmentId}/inspectionAuditEvents`).doc(), {
      action: "delete",
      recordType: config.auditEvent,
      recordId,
      summary,
      actorUid,
      actorName,
      before: { label, status: record.status || "" },
      after: { deletedRecordId: archiveRef.id, reason, notes },
      created_at: stamp,
    })] : []),
  ]);
  await commitInChunks(db, [
    ...related.map((row) => (b) => b.delete(row.ref)),
    config.marker
      ? (b) => b.set(recordRef, deletedMarker(record, departmentId, archiveRef.id, stamp))
      : (b) => b.delete(recordRef),
  ]);

  return { deletedRecordId: archiveRef.id, label, relatedCount: related.length };
}

module.exports = { DELETE_REASONS, OTHER_REASON, KINDS, cleanReason, deleteRecordWithReason, restoreDeletedRecord };
