/**
 * Health & exposure records (docs/parity/PLAN.md workstream 2, docs/parity/exposures.md).
 *
 * Data (under departments/{departmentId}/, written only here; see firestore.rules
 * parityExposuresReadable for who reads them directly):
 *   exposureRecords/{id}        one exposure of one member: what, when, incident, routes,
 *                               PPE and SCBA, decon, symptoms, medical evaluation,
 *                               follow-ups, supervisor review, documents, linked gear
 *                               (gearItemIds; the PPE module reads exposureId from its side)
 *   healthRecordEntries/{id}    physicals, fitness evaluations, cancer screenings,
 *                               vaccinations, respirator clearances... with next due dates.
 *                               source "officer" (status active) or "member" (the member
 *                               added it from the portal: pending until an officer
 *                               verifies or rejects it; see logic.countsTowardDue)
 *   exposureSettings/main       intervals, warning window, records every member needs
 *   exposureAuditEvents/{id}    who did what, written in the same transaction as the change
 *
 * Confidential: only viewExposureRecords / manageExposureRecords read these collections
 * (Firestore rules). Every active member reads their own records, only through
 * memberHistory below. A member with reportExposure also reports their own exposures and
 * adds their own health records (saveMyHealthRecord: always for the caller's own linked
 * personnel record, never one named by the browser). Audit summaries never carry medical
 * details, only what kind of record changed.
 *
 * Documents live in Storage at parity/{d}/exposures/{memberUid|unlinked}/{recordId}/{file}
 * (storage.rules parity:exposures). The browser uploads, then attachDocument checks the
 * file is in the record's folder, has an allowed type and size, and was uploaded by the
 * caller before listing it.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const { loadPersonnelItems } = require("../../personnel");
const { isItemsStorage, itemDocId, ITEMS_SUBCOLLECTION } = require("../../listItemsPlan");

const { text, nowIso, cleanDocId, cleanRequestId, newId, auditEvent } = common;

const MODULE_KEY = "personnel";
const AUDIT = "exposureAuditEvents";
const NERIS_LIST_KEY = "hlfd-rms-neris-fire-reports";
const PERMISSIONS = Object.freeze({
  report: "reportExposure",
  view: "viewExposureRecords",
  manage: "manageExposureRecords",
});

const paths = {
  exposures: (d) => `departments/${d}/exposureRecords`,
  health: (d) => `departments/${d}/healthRecordEntries`,
  settings: (d) => `departments/${d}/exposureSettings/main`,
};

const STATUS_HISTORY_MAX = 50;

/** Run pure-logic validation, turning its rule errors into invalid-argument errors. */
function rule(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof logic.ExposureRuleError) throw new HttpsError("invalid-argument", error.message);
    throw error;
  }
}
function statusRule(fn) {
  try {
    return fn();
  } catch (error) {
    if (error instanceof logic.ExposureRuleError) throw new HttpsError("failed-precondition", error.message);
    throw error;
  }
}

/** Tomorrow (UTC): dates up to here aren't "in the future" for any US time zone. */
function latestAllowedDate() {
  return new Date(Date.now() + 86400000).toISOString().slice(0, 10);
}

/**
 * Membership, one of the permissions (none = any active member), and the plan's
 * Personnel module. Adds the caller's linked personnel record id and their role in
 * this module.
 */
async function resolve(db, request, anyOf) {
  const caller = await common.resolveCaller(db, request, {
    moduleKey: MODULE_KEY,
    anyOf,
    message: "You don't have permission to do that in Health & Exposure.",
  });
  const memberSnap = await db.doc(`departments/${caller.departmentId}/users/${caller.uid}`).get();
  caller.personnelId = text(memberSnap.data()?.personnelId, 120);
  caller.isManager = caller.can(PERMISSIONS.manage);
  caller.isViewer = caller.isManager || caller.can(PERMISSIONS.view);
  return caller;
}

function personName(person) {
  if (!person) return "";
  const parts = [person.firstName, person.middleName, person.lastName].map((p) => text(p, 80)).filter(Boolean);
  return parts.length ? parts.join(" ") : text(person.name, 160);
}

async function findPerson(db, departmentId, personnelId) {
  if (!personnelId) return null;
  const items = await loadPersonnelItems(db, departmentId);
  return items.find((p) => String(p?.id || "").trim() === personnelId) || null;
}

/** The sign-in linked to a personnel record, or "". */
async function uidForPersonnel(db, departmentId, personnelId) {
  if (!personnelId) return "";
  const snap = await db.collection(`departments/${departmentId}/users`).where("personnelId", "==", personnelId).limit(1).get();
  return snap.empty ? "" : snap.docs[0].id;
}

/**
 * Whose record this is. Members only ever name themselves; officers with
 * manageExposureRecords choose any member from Personnel.
 */
async function resolveSubject(db, caller, personnelIdInput) {
  const personnelId = text(personnelIdInput, 120);
  const self = !personnelId || personnelId === caller.personnelId;
  if (!self && !caller.isManager) {
    throw new HttpsError("permission-denied", "You can only report your own exposures.");
  }
  if (self) {
    const person = await findPerson(db, caller.departmentId, caller.personnelId);
    return { memberUid: caller.uid, personnelId: caller.personnelId, memberName: personName(person) || caller.name };
  }
  const person = await findPerson(db, caller.departmentId, personnelId);
  if (!person) throw new HttpsError("not-found", "That member isn't in Personnel.");
  return {
    memberUid: await uidForPersonnel(db, caller.departmentId, personnelId),
    personnelId,
    memberName: personName(person) || personnelId,
  };
}

// ---------------------------------------------------------------- incident link

/** A NERIS report by id or by report (incident) number, from the department's report list. */
async function findNerisReport(db, departmentId, { reportId, reportNumber }) {
  const headerRef = db.doc(`departments/${departmentId}/lists/${NERIS_LIST_KEY}`);
  const header = await headerRef.get();
  if (!header.exists) return null;
  if (isItemsStorage(header.data())) {
    const items = headerRef.collection(ITEMS_SUBCOLLECTION);
    if (reportId) {
      const snap = await items.doc(itemDocId(reportId)).get();
      return snap.exists ? { id: reportId, ...snap.data() } : null;
    }
    const snap = await items.where("reportNumber", "==", reportNumber).limit(1).get();
    return snap.empty ? null : snap.docs[0].data();
  }
  const list = Array.isArray(header.data()?.items) ? header.data().items : [];
  return list.find((r) => (reportId ? String(r?.id) === reportId : String(r?.reportNumber || "") === reportNumber)) || null;
}

const NO_INCIDENT = Object.freeze({ nerisReportId: "", incidentNumber: "", incidentDate: "", incidentAddress: "", incidentType: "" });

/**
 * The incident an exposure happened on: a NERIS report (its number, date, address and
 * type are copied onto the exposure so the history stands on its own) or, when there is
 * no report, the incident number as typed.
 */
async function resolveIncident(db, departmentId, input = {}) {
  const reportId = text(input.nerisReportId, 160);
  const incidentNumber = text(input.incidentNumber, 60);
  if (!reportId && !incidentNumber) return { ...NO_INCIDENT };
  const report = await findNerisReport(db, departmentId, { reportId, reportNumber: incidentNumber });
  if (reportId && !report) throw new HttpsError("not-found", "That NERIS report wasn't found.");
  if (!report) return { ...NO_INCIDENT, incidentNumber };
  return {
    nerisReportId: text(report.id, 160),
    incidentNumber: text(report.reportNumber, 60) || incidentNumber,
    incidentDate: text(report.incidentDate, 10),
    incidentAddress: text(report.incidentAddress, 200),
    incidentType: text(report.incidentTypeSummary, 200),
  };
}

const sameIncident = (a = {}, b = {}) => ["nerisReportId", "incidentNumber"].every((k) => (a[k] || "") === (b[k] || ""));

function changedKeys(before, after) {
  return Object.keys(after).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}

function assertNotStale(record, expectedUpdatedAt) {
  const expected = text(expectedUpdatedAt, 40);
  if (expected && record.updatedAt && expected !== record.updatedAt) {
    throw new HttpsError("aborted", "Someone else changed this record. Reload it and try again.");
  }
}

const typeLabel = (type, other) => (type === "other" && other ? other : logic.EXPOSURE_TYPES[type] || type);

// ---------------------------------------------------------------- exposures

/** Report a new exposure (members: their own) or edit one. */
async function saveExposure(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.report, PERMISSIONS.manage]);
  const input = request.data?.exposure || {};
  const fields = rule(() => logic.cleanExposureFields(input, latestAllowedDate()));
  const d = caller.departmentId;
  const at = nowIso();
  const actor = { updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name };

  if (!input.id) {
    const requestId = cleanRequestId(request.data?.requestId);
    const subject = await resolveSubject(db, caller, input.personnelId);
    const incident = await resolveIncident(db, d, input);
    const ref = db.collection(paths.exposures(d)).doc(`EXP-${requestId}`);
    return db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists) {
        if (existing.data().createdBy === caller.uid) return { exposureId: ref.id, replayed: true };
        throw new HttpsError("already-exists", "That request was already used. Try again.");
      }
      const record = {
        id: ref.id,
        ...subject,
        ...fields,
        incident,
        status: "reported",
        followUps: [],
        documents: [],
        review: null,
        statusHistory: [{ status: "reported", at, byUid: caller.uid, byName: caller.name, note: "" }],
        reportedBySelf: subject.memberUid === caller.uid,
        createdAt: at,
        createdBy: caller.uid,
        createdByName: caller.name,
        ...actor,
      };
      tx.create(ref, record);
      auditEvent(db, tx, caller, AUDIT, {
        action: "exposure.created", recordType: "exposure", recordId: ref.id,
        summary: `${record.reportedBySelf ? "Reported own exposure" : `Recorded an exposure for ${subject.memberName}`}: ${typeLabel(fields.type, fields.otherType)} on ${fields.occurredDate}`,
      });
      return { exposureId: ref.id };
    });
  }

  const exposureId = cleanDocId(input.id, "Exposure");
  const ref = db.collection(paths.exposures(d)).doc(exposureId);
  const current = await ref.get();
  if (!current.exists) throw new HttpsError("not-found", "That exposure record wasn't found.");
  const wantsNewMember = caller.isManager && text(input.personnelId, 120) && text(input.personnelId, 120) !== current.data().personnelId;
  const subject = wantsNewMember ? await resolveSubject(db, caller, input.personnelId) : null;
  const incident = sameIncident(current.data().incident, input) ? current.data().incident : await resolveIncident(db, d, input);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const record = snap.data();
    const own = logic.isOwnRecord(record, caller);
    if (!caller.isManager) {
      if (!own) throw new HttpsError("permission-denied", "You can only change your own exposure records.");
      if (record.status !== "reported") throw new HttpsError("failed-precondition", "This exposure has been reviewed. Ask your officer to change it.");
    } else if (["closed", "voided"].includes(record.status)) {
      throw new HttpsError("failed-precondition", record.status === "voided" ? "This record was voided and can't be changed." : "This exposure is closed. Reopen it to make changes.");
    }
    assertNotStale(record, input.expectedUpdatedAt);
    if (subject && (record.documents || []).length) {
      throw new HttpsError("failed-precondition", "This record has documents in the member's folder. Void it and record the exposure for the right member instead.");
    }
    const next = { ...fields, incident, ...(subject || {}) };
    const changed = changedKeys(record, next);
    if (!changed.length) return { exposureId, unchanged: true };
    tx.update(ref, { ...next, ...actor });
    auditEvent(db, tx, caller, AUDIT, {
      action: "exposure.updated", recordType: "exposure", recordId: exposureId,
      summary: `Updated the exposure of ${(subject || record).memberName} on ${fields.occurredDate}`,
      details: { fields: changed },
    });
    return { exposureId };
  });
}

/** Officer actions: review, close, reopen, void. */
async function setExposureStatus(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.manage]);
  const exposureId = cleanDocId(request.data?.exposureId, "Exposure");
  const action = text(request.data?.action, 20);
  const note = text(request.data?.note, 2000);
  if (action === "void" && !note) throw new HttpsError("invalid-argument", "Say why the record is voided.");
  if (action === "reopen" && !note) throw new HttpsError("invalid-argument", "Say why the exposure is reopened.");
  const ref = db.collection(paths.exposures(caller.departmentId)).doc(exposureId);
  const at = nowIso();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That exposure record wasn't found.");
    const record = snap.data();
    const status = statusRule(() => logic.nextStatus(record, action));
    if (action === "review" && logic.isOwnRecord(record, caller) && !caller.isCreator) {
      throw new HttpsError("permission-denied", "Another officer needs to review your own exposure.");
    }
    const update = {
      status,
      statusHistory: [...(record.statusHistory || []), { status, at, byUid: caller.uid, byName: caller.name, note }].slice(-STATUS_HISTORY_MAX),
      updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name,
    };
    if (action === "review") update.review = { notes: note, reviewedAt: at, reviewerUid: caller.uid, reviewerName: caller.name };
    if (action === "close") Object.assign(update, { closedAt: at, closedByName: caller.name });
    if (action === "void") Object.assign(update, { voidedAt: at, voidedByName: caller.name, voidReason: note });
    tx.update(ref, update);
    auditEvent(db, tx, caller, AUDIT, {
      action: `exposure.${action === "review" ? "reviewed" : action === "close" ? "closed" : action === "reopen" ? "reopened" : "voided"}`,
      recordType: "exposure", recordId: exposureId,
      summary: `${{ review: "Reviewed", close: "Closed", reopen: "Reopened", void: "Voided" }[action]} the exposure of ${record.memberName} on ${record.occurredDate}${action === "void" || action === "reopen" ? `: ${note}` : ""}`,
    });
    return { exposureId, status };
  });
}

/** Add or update a follow-up action (medical follow-up, retest, gear cleaning...). */
async function saveFollowUp(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.manage]);
  const exposureId = cleanDocId(request.data?.exposureId, "Exposure");
  const input = request.data?.followUp || {};
  const fields = rule(() => logic.cleanFollowUp(input));
  const followUpId = input.id ? cleanDocId(input.id, "Follow-up") : newId("FU");
  const ref = db.collection(paths.exposures(caller.departmentId)).doc(exposureId);
  const at = nowIso();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That exposure record wasn't found.");
    const record = snap.data();
    if (["closed", "voided"].includes(record.status)) {
      throw new HttpsError("failed-precondition", "Reopen the exposure to change its follow-ups.");
    }
    const list = Array.isArray(record.followUps) ? record.followUps : [];
    const before = list.find((f) => f.id === followUpId);
    if (input.id && !before) throw new HttpsError("not-found", "That follow-up wasn't found.");
    if (!before && list.length >= logic.LIMITS.followUps) {
      throw new HttpsError("failed-precondition", `An exposure can have at most ${logic.LIMITS.followUps} follow-ups.`);
    }
    const finished = fields.status !== "open";
    const entry = {
      id: followUpId,
      ...fields,
      createdAt: before?.createdAt || at,
      createdByName: before?.createdByName || caller.name,
      completedAt: finished ? (before?.status === fields.status ? before.completedAt : at) : "",
      completedByName: finished ? (before?.status === fields.status ? before.completedByName : caller.name) : "",
      updatedAt: at,
    };
    const followUps = before ? list.map((f) => (f.id === followUpId ? entry : f)) : [...list, entry];
    tx.update(ref, { followUps, updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name });
    auditEvent(db, tx, caller, AUDIT, {
      action: before ? "exposure.followUp.updated" : "exposure.followUp.added",
      recordType: "exposure", recordId: exposureId,
      summary: `${before ? "Updated" : "Added"} a follow-up on the exposure of ${record.memberName}${fields.dueDate ? ` (due ${fields.dueDate})` : ""}${finished ? `: ${fields.status}` : ""}`,
      details: { followUpId },
    });
    return { exposureId, followUpId };
  });
}

// ---------------------------------------------------------------- documents

function recordRef(db, departmentId, kind, recordId) {
  if (kind === "exposure") return db.collection(paths.exposures(departmentId)).doc(recordId);
  if (kind === "health") return db.collection(paths.health(departmentId)).doc(recordId);
  throw new HttpsError("invalid-argument", "Choose an exposure or a health record.");
}

/** List a file the browser uploaded into the record's folder. */
async function attachDocument(db, bucket, request) {
  const kind = text(request.data?.recordKind, 20);
  const caller = await resolve(db, request, [PERMISSIONS.report, PERMISSIONS.manage]);
  const recordId = cleanDocId(request.data?.recordId, "Record");
  const path = text(request.data?.path, 500);
  const name = text(request.data?.name, 160) || path.split("/").pop();
  const label = text(request.data?.label, 120);
  const ref = recordRef(db, caller.departmentId, kind, recordId);

  const first = await ref.get();
  if (!first.exists) throw new HttpsError("not-found", "That record wasn't found.");
  const prefix = logic.documentPrefix(caller.departmentId, first.data());
  const fileName = path.startsWith(prefix) ? path.slice(prefix.length) : "";
  if (!fileName || !logic.DOCUMENT_NAME.test(fileName)) throw new HttpsError("invalid-argument", "That file isn't in this record's folder.");
  const file = bucket.file(path);
  const [exists] = await file.exists();
  if (!exists) throw new HttpsError("not-found", "The upload wasn't found. Try again.");
  const [meta] = await file.getMetadata();
  const size = Number(meta.size) || 0;
  const contentType = text(meta.contentType, 100);
  if (size > logic.MAX_DOCUMENT_BYTES) throw new HttpsError("invalid-argument", "Files must be under 15 MB.");
  if (!logic.DOCUMENT_TYPES.includes(contentType)) throw new HttpsError("invalid-argument", "Attach a PDF or a photo (JPEG, PNG or WebP).");
  if ((meta.metadata?.uploadedBy || "") !== caller.uid) throw new HttpsError("permission-denied", "Attach files you uploaded yourself.");
  const at = nowIso();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const record = snap.data();
    if (logic.documentPrefix(caller.departmentId, record) !== prefix) throw new HttpsError("aborted", "The record changed. Try again.");
    if (record.status === "voided") throw new HttpsError("failed-precondition", "This record was voided.");
    if (kind === "exposure" && !caller.isManager) {
      if (!logic.isOwnRecord(record, caller)) throw new HttpsError("permission-denied", "You can only add documents to your own exposures.");
      if (record.status !== "reported") throw new HttpsError("failed-precondition", "This exposure has been reviewed. Ask your officer to add the document.");
    }
    if (kind === "health" && !caller.isManager) {
      const block = logic.memberChangeBlock(record, caller);
      if (block === "notOwn") throw new HttpsError("permission-denied", "You can only add documents to health records you added yourself.");
      if (block) throw new HttpsError("failed-precondition", "This record isn't awaiting verification any more. Ask your officer to add the document.");
    }
    if (kind === "exposure" && caller.isManager && record.status === "closed") {
      throw new HttpsError("failed-precondition", "Reopen the exposure to add documents.");
    }
    const list = Array.isArray(record.documents) ? record.documents : [];
    if (list.some((f) => f.path === path)) return { recordId, replayed: true };
    if (list.length >= logic.LIMITS.documents) throw new HttpsError("failed-precondition", `Keep at most ${logic.LIMITS.documents} documents on a record.`);
    const entry = { id: newId("DOC"), path, name, label, contentType, size, addedAt: at, addedBy: caller.uid, addedByName: caller.name };
    tx.update(ref, { documents: [...list, entry], updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name });
    auditEvent(db, tx, caller, AUDIT, {
      action: "exposure.document.added", recordType: kind === "health" ? "healthRecord" : "exposure", recordId,
      summary: `Added a document to the ${kind === "health" ? "health record" : "exposure"} of ${record.memberName}`,
      details: { documentId: entry.id },
    });
    return { recordId, documentId: entry.id };
  });
}

/** Officers remove a document (wrong file, wrong member). The file is deleted. */
async function removeDocument(db, bucket, request) {
  const caller = await resolve(db, request, [PERMISSIONS.manage]);
  const kind = text(request.data?.recordKind, 20);
  const recordId = cleanDocId(request.data?.recordId, "Record");
  const documentId = cleanDocId(request.data?.documentId, "Document");
  const reason = text(request.data?.reason, 300);
  if (!reason) throw new HttpsError("invalid-argument", "Say why the document is removed.");
  const ref = recordRef(db, caller.departmentId, kind, recordId);
  const at = nowIso();
  const removed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That record wasn't found.");
    const record = snap.data();
    const entry = (record.documents || []).find((f) => f.id === documentId);
    if (!entry) throw new HttpsError("not-found", "That document isn't on this record.");
    tx.update(ref, { documents: record.documents.filter((f) => f.id !== documentId), updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name });
    auditEvent(db, tx, caller, AUDIT, {
      action: "exposure.document.removed", recordType: kind === "health" ? "healthRecord" : "exposure", recordId,
      summary: `Removed a document (${entry.name}) from the record of ${record.memberName}: ${reason}`,
      details: { documentId },
    });
    return entry;
  });
  await bucket.file(removed.path).delete().catch(() => null);
  return { recordId, documentId };
}

// ---------------------------------------------------------------- health records

async function readSettings(db, departmentId, tx) {
  const ref = db.doc(paths.settings(departmentId));
  const snap = tx ? await tx.get(ref) : await ref.get();
  return logic.withDefaults(snap.exists ? snap.data() : null);
}

/**
 * Officers edit or void records that are on file (theirs or a verified member record).
 * A member's pending record is verified or rejected first; rejected and withdrawn ones
 * stay as they are.
 */
function assertOfficerMayChange(record) {
  const status = record.status || "active";
  if (status === "voided") throw new HttpsError("failed-precondition", "This record was voided and can't be changed.");
  if (status === "pending") throw new HttpsError("failed-precondition", "The member added this record. Verify or reject it first.");
  if (status !== "active") throw new HttpsError("failed-precondition", `This record was ${status === "rejected" ? "rejected" : "withdrawn"} and can't be changed.`);
}

/** Record a physical, screening, vaccination, clearance... or correct one. */
async function saveHealthRecord(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.manage]);
  const input = request.data?.record || {};
  const d = caller.departmentId;
  const settings = await readSettings(db, d);
  const fields = rule(() => logic.cleanHealthRecordFields(input, latestAllowedDate(), settings));
  const at = nowIso();
  const actor = { updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name };
  const label = logic.HEALTH_RECORD_TYPES[fields.type].label;

  if (!input.id) {
    const requestId = cleanRequestId(request.data?.requestId);
    const subject = await resolveSubject(db, caller, input.personnelId);
    const ref = db.collection(paths.health(d)).doc(`HR-${requestId}`);
    return db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists) {
        if (existing.data().createdBy === caller.uid) return { recordId: ref.id, replayed: true };
        throw new HttpsError("already-exists", "That request was already used. Try again.");
      }
      tx.create(ref, {
        id: ref.id, ...subject, ...fields, status: "active", source: "officer", documents: [],
        createdAt: at, createdBy: caller.uid, createdByName: caller.name, ...actor,
      });
      auditEvent(db, tx, caller, AUDIT, {
        action: "healthRecord.created", recordType: "healthRecord", recordId: ref.id,
        summary: `Recorded ${label.toLowerCase()} for ${subject.memberName} on ${fields.date}`,
      });
      return { recordId: ref.id, nextDueDate: fields.nextDueDate };
    });
  }

  const recordId = cleanDocId(input.id, "Health record");
  const ref = db.collection(paths.health(d)).doc(recordId);
  const current = await ref.get();
  if (!current.exists) throw new HttpsError("not-found", "That health record wasn't found.");
  const wantsNewMember = text(input.personnelId, 120) && text(input.personnelId, 120) !== current.data().personnelId;
  const subject = wantsNewMember ? await resolveSubject(db, caller, input.personnelId) : null;
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const record = snap.data();
    assertOfficerMayChange(record);
    assertNotStale(record, input.expectedUpdatedAt);
    if (subject && (record.documents || []).length) {
      throw new HttpsError("failed-precondition", "This record has documents in the member's folder. Void it and record it for the right member instead.");
    }
    const next = { ...fields, ...(subject || {}) };
    const changed = changedKeys(record, next);
    if (!changed.length) return { recordId, unchanged: true, nextDueDate: record.nextDueDate };
    tx.update(ref, { ...next, ...actor });
    auditEvent(db, tx, caller, AUDIT, {
      action: "healthRecord.updated", recordType: "healthRecord", recordId,
      summary: `Updated ${label.toLowerCase()} of ${(subject || record).memberName} (${fields.date})`,
      details: { fields: changed },
    });
    return { recordId, nextDueDate: fields.nextDueDate };
  });
}

async function voidHealthRecord(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.manage]);
  const recordId = cleanDocId(request.data?.recordId, "Health record");
  const reason = text(request.data?.reason, 500);
  if (!reason) throw new HttpsError("invalid-argument", "Say why the record is voided.");
  const ref = db.collection(paths.health(caller.departmentId)).doc(recordId);
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That health record wasn't found.");
    const record = snap.data();
    if (record.status === "voided") throw new HttpsError("failed-precondition", "This record is already voided.");
    assertOfficerMayChange(record);
    tx.update(ref, { status: "voided", voidedAt: at, voidedByName: caller.name, voidReason: reason, updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name });
    auditEvent(db, tx, caller, AUDIT, {
      action: "healthRecord.voided", recordType: "healthRecord", recordId,
      summary: `Voided a health record of ${record.memberName}: ${reason}`,
    });
    return { recordId };
  });
}

// ---------------------------------------------------------------- members' own health records

const MEMBER_HEALTH_OFF = "Your department doesn't take health records from members. Give the document to your health and safety officer.";

/**
 * A member adds (no id) or corrects (with id, while pending) their own physical,
 * screening, vaccination or clearance from the portal. The record is always for the
 * caller's own linked personnel record, resolved here from their membership; a
 * personnelId or memberUid from the browser is ignored. It is "pending" until an
 * officer with manageExposureRecords verifies it, and doesn't count toward due dates
 * until then.
 */
async function saveMyHealthRecord(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.report, PERMISSIONS.manage]);
  const d = caller.departmentId;
  if (!caller.personnelId) {
    throw new HttpsError("failed-precondition", "Your sign-in isn't linked to a personnel record. Ask an administrator to link it.");
  }
  const input = request.data?.record || {};
  const settings = await readSettings(db, d);
  if (!settings.memberHealthRecords) throw new HttpsError("failed-precondition", MEMBER_HEALTH_OFF);
  const fields = rule(() => logic.cleanHealthRecordFields(input, latestAllowedDate(), settings));
  const at = nowIso();
  const actor = { updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name };
  const label = logic.HEALTH_RECORD_TYPES[fields.type].label;

  if (!input.id) {
    const requestId = cleanRequestId(request.data?.requestId);
    const person = await findPerson(db, d, caller.personnelId);
    const subject = { memberUid: caller.uid, personnelId: caller.personnelId, memberName: personName(person) || caller.name };
    const ref = db.collection(paths.health(d)).doc(`HR-${requestId}`);
    return db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists) {
        if (existing.data().createdBy === caller.uid) return { recordId: ref.id, replayed: true, status: existing.data().status };
        throw new HttpsError("already-exists", "That request was already used. Try again.");
      }
      tx.create(ref, {
        id: ref.id, ...subject, ...fields, status: "pending", source: "member", verification: null, documents: [],
        createdAt: at, createdBy: caller.uid, createdByName: caller.name, ...actor,
      });
      auditEvent(db, tx, caller, AUDIT, {
        action: "healthRecord.member.submitted", recordType: "healthRecord", recordId: ref.id,
        summary: `Added own ${label.toLowerCase()} (${fields.date}) for verification`,
      });
      return { recordId: ref.id, status: "pending", nextDueDate: fields.nextDueDate };
    });
  }

  const recordId = cleanDocId(input.id, "Health record");
  const ref = db.collection(paths.health(d)).doc(recordId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That health record wasn't found.");
    const record = snap.data();
    assertMemberMayChange(record, caller);
    assertNotStale(record, input.expectedUpdatedAt);
    const changed = changedKeys(record, fields);
    if (!changed.length) return { recordId, unchanged: true, status: record.status, nextDueDate: record.nextDueDate };
    tx.update(ref, { ...fields, ...actor });
    auditEvent(db, tx, caller, AUDIT, {
      action: "healthRecord.member.updated", recordType: "healthRecord", recordId,
      summary: `Updated own ${label.toLowerCase()} (${fields.date}) awaiting verification`,
      details: { fields: changed },
    });
    return { recordId, status: record.status, nextDueDate: fields.nextDueDate };
  });
}

function assertMemberMayChange(record, caller) {
  const block = logic.memberChangeBlock(record, caller);
  if (block === "notOwn") throw new HttpsError("permission-denied", "You can only change health records you added yourself.");
  if (block) {
    throw new HttpsError("failed-precondition", record.status === "active"
      ? "This record has been verified. Ask your health and safety officer to change it."
      : "This record isn't awaiting verification any more.");
  }
}

/** A member withdraws their own record while it is pending. It is kept (status withdrawn), never deleted. */
async function withdrawMyHealthRecord(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.report, PERMISSIONS.manage]);
  const recordId = cleanDocId(request.data?.recordId, "Health record");
  const reason = text(request.data?.reason, 500);
  const ref = db.collection(paths.health(caller.departmentId)).doc(recordId);
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That health record wasn't found.");
    const record = snap.data();
    if (record.status === "withdrawn" && record.withdrawnBy === caller.uid) return { recordId, replayed: true };
    assertMemberMayChange(record, caller);
    tx.update(ref, {
      status: "withdrawn", withdrawnAt: at, withdrawnBy: caller.uid, withdrawnByName: caller.name, withdrawReason: reason,
      updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name,
    });
    auditEvent(db, tx, caller, AUDIT, {
      action: "healthRecord.member.withdrawn", recordType: "healthRecord", recordId,
      summary: `Withdrew own ${String(logic.HEALTH_RECORD_TYPES[record.type]?.label || "health record").toLowerCase()} (${record.date}) before verification`,
    });
    return { recordId, status: "withdrawn" };
  });
}

/**
 * An officer with manageExposureRecords verifies a member's pending record (it then
 * counts toward due dates) or rejects it with a reason the member sees. Nobody verifies
 * their own record (platform creators aside).
 */
async function verifyHealthRecord(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.manage]);
  const recordId = cleanDocId(request.data?.recordId, "Health record");
  const action = text(request.data?.action, 20);
  const reason = text(request.data?.reason, 500);
  if (action === "reject" && !reason) throw new HttpsError("invalid-argument", "Say why the record isn't accepted. The member sees this.");
  const ref = db.collection(paths.health(caller.departmentId)).doc(recordId);
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That health record wasn't found.");
    const record = snap.data();
    const target = action === "verify" ? "active" : action === "reject" ? "rejected" : "";
    if (target && record.status === target && record.verification?.byUid === caller.uid) return { recordId, status: target, replayed: true };
    const status = statusRule(() => logic.nextVerificationStatus(record, action));
    if (logic.isOwnRecord(record, caller) && !caller.isCreator) {
      throw new HttpsError("permission-denied", "Another officer needs to verify your own health record.");
    }
    assertNotStale(record, request.data?.expectedUpdatedAt);
    const verification = { status: action === "verify" ? "verified" : "rejected", at, byUid: caller.uid, byName: caller.name, reason: action === "reject" ? reason : "" };
    tx.update(ref, { status, verification, updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name });
    const label = String(logic.HEALTH_RECORD_TYPES[record.type]?.label || "health record").toLowerCase();
    auditEvent(db, tx, caller, AUDIT, {
      action: action === "verify" ? "healthRecord.verified" : "healthRecord.rejected", recordType: "healthRecord", recordId,
      summary: action === "verify"
        ? `Verified ${label} (${record.date}) added by ${record.memberName}`
        : `Rejected ${label} (${record.date}) added by ${record.memberName}: ${reason}`,
    });
    return { recordId, status };
  });
}

async function saveSettings(db, request) {
  const caller = await resolve(db, request, [PERMISSIONS.manage]);
  const settings = rule(() => logic.cleanSettings(request.data?.settings || {}));
  const ref = db.doc(paths.settings(caller.departmentId));
  const at = nowIso();
  await db.runTransaction(async (tx) => {
    tx.set(ref, { ...settings, updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name });
    auditEvent(db, tx, caller, AUDIT, {
      action: "exposure.settings.saved", recordType: "settings", recordId: "main",
      summary: `Saved health record settings: warn ${settings.dueSoonDays} days ahead; members ${settings.memberHealthRecords ? "may" : "may not"} add their own records; required ${settings.requiredTypes.map((t) => logic.HEALTH_RECORD_TYPES[t].label).join(", ") || "none"}`,
    });
  });
  return { settings };
}

// ---------------------------------------------------------------- a member's history

async function recordsOf(db, collectionPath, { uid, personnelId }) {
  const queries = [];
  if (uid) queries.push(db.collection(collectionPath).where("memberUid", "==", uid).get());
  if (personnelId) queries.push(db.collection(collectionPath).where("personnelId", "==", personnelId).get());
  const snaps = await Promise.all(queries);
  const byId = new Map();
  for (const snap of snaps) for (const doc of snap.docs) byId.set(doc.id, { id: doc.id, ...doc.data() });
  return [...byId.values()];
}

/**
 * One member's exposures and health records. Every active member of the department
 * (plan with Personnel) gets their own, whatever their exposure permissions: it is their
 * own medical and exposure record, and this is the only way they read it. Reporting and
 * adding records (saveExposure, saveMyHealthRecord, ...) still need reportExposure.
 * viewExposureRecords / manageExposureRecords may ask for anyone's.
 * `exportFormat` ("csv" | "print") records the export in the audit log.
 */
async function memberHistory(db, request) {
  const caller = await resolve(db, request, []);
  const d = caller.departmentId;
  const targetPid = text(request.data?.personnelId, 120);
  const targetUid = text(request.data?.memberUid, 128);
  const self = (!targetPid && !targetUid)
    || (targetUid && targetUid === caller.uid)
    || (!targetUid && targetPid && targetPid === caller.personnelId);
  if (!self && !caller.isViewer) throw new HttpsError("permission-denied", "You can only see your own health and exposure records.");

  let subject;
  if (self) subject = { uid: caller.uid, personnelId: caller.personnelId };
  else if (targetUid) {
    const memberSnap = await db.doc(`departments/${d}/users/${targetUid}`).get();
    subject = { uid: targetUid, personnelId: text(memberSnap.data()?.personnelId, 120) || targetPid };
  } else subject = { uid: await uidForPersonnel(db, d, targetPid), personnelId: targetPid };

  const [exposures, healthRecords, settings, person] = await Promise.all([
    recordsOf(db, paths.exposures(d), subject),
    recordsOf(db, paths.health(d), subject),
    readSettings(db, d),
    findPerson(db, d, subject.personnelId),
  ]);
  const includeVoided = caller.isViewer && request.data?.includeVoided === true;
  const keep = (r) => includeVoided || !["voided", "withdrawn"].includes(r.status);
  const byDateDesc = (field) => (a, b) => String(b[field] || "").localeCompare(String(a[field] || ""))
    || String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  const name = personName(person) || exposures[0]?.memberName || healthRecords[0]?.memberName || (self ? caller.name : "");

  const exportFormat = text(request.data?.exportFormat, 10);
  if (exportFormat) {
    if (!["csv", "print"].includes(exportFormat)) throw new HttpsError("invalid-argument", "Export as CSV or print.");
    await auditEvent(db, null, caller, AUDIT, {
      action: "exposure.history.exported", recordType: "member", recordId: subject.personnelId || subject.uid,
      summary: `Exported ${self ? "their own" : `${name}'s`} health and exposure history (${exportFormat === "csv" ? "CSV" : "printable"})`,
    });
  }
  return {
    member: { name, personnelId: subject.personnelId, memberUid: subject.uid },
    exposures: exposures.filter(keep).sort(byDateDesc("occurredDate")),
    healthRecords: healthRecords.filter(keep).sort(byDateDesc("date")),
    settings,
    generatedAt: nowIso(),
  };
}

module.exports = {
  MODULE_KEY,
  PERMISSIONS,
  paths,
  saveExposure,
  setExposureStatus,
  saveFollowUp,
  attachDocument,
  removeDocument,
  saveHealthRecord,
  voidHealthRecord,
  saveMyHealthRecord,
  withdrawMyHealthRecord,
  verifyHealthRecord,
  saveSettings,
  memberHistory,
  findNerisReport,
};
