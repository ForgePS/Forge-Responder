/**
 * PPE & SCBA bulk import from a spreadsheet (CSV or XLSX read in the browser), following
 * the EMS equipment import: preview (nothing written), apply (the valid rows, tagged with
 * the import so it can be undone), roll back (items nobody has changed since).
 *
 * Data (under departments/{departmentId}/, written by these Cloud Functions only):
 *   ppeImports/{IMP-<requestId>}   one per import: file name, counts, row errors, who and
 *                                  when, status (applying, applied, rolled_back,
 *                                  partly_rolled_back)
 *   ppeItems/{G-IMP-<requestId>-<row>}  the new items, each with importId and import.rowNumber
 *   ppeEvents/{E-IMP-<requestId>-<row>} each item's "registered" event
 *   ppeAuditEvents                  one per item (in the same batch as the item) and one
 *                                   for the import (with the import record's final state)
 *
 * Every row is checked again on apply (importLogic.js); the browser's preview is only a
 * convenience. Item ids come from the request id and row number, so a retried apply
 * resumes where it stopped and never creates an item twice.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const importLogic = require("./importLogic");
const { MANAGE, paths, resolveCaller, audit, readSettings, describeItem, describeAssignee } = require("./shared");
const { cleanDetails, newItemRecord, EMPTY_ASSIGNEE } = require("./gear");
const { loadPersonnelItems } = require("../../personnel");

const { text, nowIso, cleanDocId, cleanRequestId } = common;
const ROWS_PER_BATCH = 150; // item + event + audit = 450 writes, under Firestore's 500
const LEASE_MS = 5 * 60 * 1000;
const MAX_STORED_ERRORS = 500;
const ROLLBACK_CHUNK = 100;

const importPath = (d) => `departments/${d}/ppeImports`;

function readSheet(data = {}) {
  try {
    return importLogic.readSheet({ headers: data.headers, rows: data.rows, headerRow: data.headerRow });
  } catch (error) {
    if (error instanceof importLogic.ImportError) throw new HttpsError("invalid-argument", error.message);
    throw error;
  }
}

/** ID number and serial lookup keys already used in the department (paged), leaving out one import's own items. */
async function existingKeys(db, departmentId, { exceptImportId = "" } = {}) {
  const itemNumbers = new Set();
  const serials = new Set();
  let last = null;
  for (;;) {
    let q = db.collection(paths.items(departmentId)).select("itemNumberKey", "serialKey", "importId").orderBy("__name__").limit(1000);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const doc of snap.docs) {
      const data = doc.data();
      if (exceptImportId && data.importId === exceptImportId) continue;
      if (data.itemNumberKey) itemNumbers.add(data.itemNumberKey);
      if (data.serialKey) serials.add(data.serialKey);
    }
    if (snap.size < 1000) break;
    last = snap.docs[snap.docs.length - 1];
  }
  return { itemNumbers, serials };
}

/** Every row checked: on its own, against the file, against existing gear and Personnel, and with gear.js's own check. */
async function checkRows(db, departmentId, sheet, options = {}) {
  const [existing, personnel] = await Promise.all([
    existingKeys(db, departmentId, options),
    loadPersonnelItems(db, departmentId),
  ]);
  const results = importLogic.validateRows(sheet, { existing, personnel, today: logic.isoDate() });
  for (const r of results) {
    if (!r.ok) continue;
    try {
      r.details = cleanDetails(r.details);
    } catch (error) {
      r.errors.push(error.message);
      r.ok = false;
    }
  }
  return results;
}

const cleanFileName = (value) => text(value, 160).replace(/[\r\n]/g, " ") || "spreadsheet";

function previewRow(r, settings) {
  const due = r.ok ? logic.computeDue({ ...r.details, status: r.status, last: r.last, createdAt: nowIso() }, settings) : null;
  return {
    rowNumber: r.rowNumber,
    ok: r.ok,
    errors: r.errors,
    warnings: r.warnings,
    item: {
      itemNumber: r.details.itemNumber,
      category: r.details.category,
      serialNumber: r.details.serialNumber,
      manufacturer: r.details.manufacturer,
      model: r.details.model,
      size: r.details.size,
      manufactureDate: r.details.manufactureDate,
      status: r.status,
      assignee: describeAssignee(r.assignee),
      nextDueDate: due?.next || "",
      nextDueKind: due?.nextKind || "",
    },
  };
}

/** Check a file and say what would happen to each row. Nothing is written. */
async function previewImport(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const sheet = readSheet(request.data);
  const [results, settings] = await Promise.all([checkRows(db, caller.departmentId, sheet), readSettings(db, caller.departmentId)]);
  return {
    fileName: cleanFileName(request.data?.fileName),
    ...importLogic.summarize(results),
    ignoredColumns: sheet.ignored,
    maxRows: importLogic.MAX_ROWS,
    rows: results.map((r) => previewRow(r, settings)),
  };
}

function replayResult(data) {
  return {
    importId: data.id, status: data.status, createdCount: data.createdCount || 0,
    errorCount: data.errorCount || 0, rowCount: data.rowCount || 0, replayed: true,
  };
}

/**
 * Write the valid rows (rows with errors are skipped and listed on the import record).
 * Retrying with the same request id resumes an import that stopped and returns a finished one.
 */
async function applyImport(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const requestId = cleanRequestId(request.data?.requestId);
  const sheet = readSheet(request.data);
  const d = caller.departmentId;
  const importId = `IMP-${requestId}`;
  const ref = db.doc(`${importPath(d)}/${importId}`);
  const fileName = cleanFileName(request.data?.fileName);

  // Claim the import id (or resume one this member started that stopped part way).
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    if (snap.exists) {
      const data = snap.data();
      if (data.createdBy !== caller.uid) throw new HttpsError("already-exists", "That request id was already used for something else.");
      if (data.status !== "applying") return { replay: replayResult(data) };
      if (Number(data.leaseUntil || 0) > now) throw new HttpsError("aborted", "This import is still running. Wait a minute and check the import list.");
      tx.update(ref, { leaseUntil: now + LEASE_MS });
      return { resumed: true };
    }
    tx.create(ref, {
      id: importId, requestId, fileName, status: "applying", leaseUntil: now + LEASE_MS,
      rowCount: sheet.rows.length, createdCount: 0, errorCount: 0, errors: [],
      createdAt: nowIso(), createdBy: caller.uid, createdByName: caller.name,
    });
    return { resumed: false };
  });
  if (claimed.replay) return claimed.replay;

  try {
    const [results, settings, usersSnap] = await Promise.all([
      checkRows(db, d, sheet, { exceptImportId: importId }),
      readSettings(db, d),
      db.collection(paths.users(d)).where("status", "==", "active").get(),
    ]);
    const uidByPerson = new Map();
    for (const doc of usersSnap.docs) {
      const personnelId = doc.data().personnelId;
      if (personnelId && !uidByPerson.has(String(personnelId))) uidByPerson.set(String(personnelId), doc.id);
    }
    const valid = results.filter((r) => r.ok);
    const itemRef = (r) => db.doc(`${paths.items(d)}/G-${importId}-${r.rowNumber}`);

    // A resumed import skips the items it already wrote.
    const done = new Set();
    if (claimed.resumed) {
      for (let i = 0; i < valid.length; i += 300) {
        const snaps = await db.getAll(...valid.slice(i, i + 300).map(itemRef));
        for (const snap of snaps) if (snap.exists) done.add(snap.id);
      }
    }
    const at = nowIso();
    let created = done.size;
    const todo = valid.filter((r) => !done.has(itemRef(r).id));
    for (let i = 0; i < todo.length; i += ROWS_PER_BATCH) {
      const batch = db.batch();
      for (const r of todo.slice(i, i + ROWS_PER_BATCH)) {
        const iref = itemRef(r);
        const assignee = r.assignee.kind ? { ...EMPTY_ASSIGNEE, ...r.assignee, uid: r.assignee.personId ? uidByPerson.get(r.assignee.personId) || "" : "" } : { ...EMPTY_ASSIGNEE };
        const extra = {
          status: r.status,
          statusReason: r.status === "out_for_service" ? "Out for service when imported" : r.status === "retired" ? "Retired before import" : "",
          last: r.last,
          importId,
          import: { id: importId, rowNumber: r.rowNumber, fileName },
          ...(r.status === "retired" ? { retiredAt: at, retirementReason: "Retired before import" } : {}),
        };
        const record = newItemRecord({ itemId: iref.id, details: r.details, assignee, at, caller, settings, extra });
        batch.create(iref, record);
        batch.create(db.doc(`${paths.events(d)}/E-${importId}-${r.rowNumber}`), {
          id: `E-${importId}-${r.rowNumber}`, itemId: iref.id, itemNumber: record.itemNumber, category: record.category,
          requestId, type: "registered", fromStatus: "", toStatus: record.status, at, actorUid: caller.uid, actorName: caller.name,
          to: assignee, importId, rowNumber: r.rowNumber,
        });
        audit(db, batch, caller, {
          action: "ppe.item.imported", recordType: "ppeItem", recordId: iref.id,
          summary: `Imported ${describeItem(record)} (${describeAssignee(assignee)}) from ${fileName}, row ${r.rowNumber}`,
          details: { importId, rowNumber: r.rowNumber },
        });
      }
      await batch.commit();
      created += Math.min(ROWS_PER_BATCH, todo.length - i);
      await ref.update({ createdCount: created, leaseUntil: Date.now() + LEASE_MS });
    }

    const errors = results.filter((r) => !r.ok).slice(0, MAX_STORED_ERRORS).map((r) => ({ rowNumber: r.rowNumber, errors: r.errors.slice(0, 5) }));
    const errorCount = results.length - valid.length;
    const finish = db.batch();
    finish.update(ref, {
      status: "applied", leaseUntil: 0, createdCount: created, errorCount, errors,
      warningCount: results.filter((r) => r.warnings.length).length, appliedAt: nowIso(),
    });
    audit(db, finish, caller, {
      action: "ppe.import.applied", recordType: "ppeImport", recordId: importId,
      summary: `Imported ${created} item${created === 1 ? "" : "s"} from ${fileName}${errorCount ? `; skipped ${errorCount} row${errorCount === 1 ? "" : "s"} with errors` : ""}`,
      details: { rowCount: results.length, createdCount: created, errorCount },
    });
    await finish.commit();
    return { importId, status: "applied", createdCount: created, errorCount, rowCount: results.length, replayed: false };
  } catch (error) {
    // Leave it "applying" with no lease, so retrying the same request resumes it.
    await ref.update({ leaseUntil: 0, lastError: text(error?.message || error, 300) }).catch(() => null);
    throw error;
  }
}

/**
 * Undo an import: delete the items it created that nobody has changed since (version 1, not
 * on a work order or seat), with their import event and an audit event each. Changed items
 * are kept and counted, so no recorded work is lost.
 */
async function rollbackImport(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const importId = cleanDocId(request.data?.importId, "Import");
  const d = caller.departmentId;
  const ref = db.doc(`${importPath(d)}/${importId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "That import wasn't found.");
  const status = snap.data().status;
  if (status === "rolled_back") throw new HttpsError("failed-precondition", "That import was already rolled back.");
  if (status === "applying") throw new HttpsError("failed-precondition", "That import hasn't finished. Retry it first.");

  let removed = 0;
  const kept = [];
  let last = null;
  for (;;) {
    let q = db.collection(paths.items(d)).where("importId", "==", importId).orderBy("__name__").limit(ROLLBACK_CHUNK);
    if (last) q = q.startAfter(last);
    const page = await q.get();
    if (page.empty) break;
    last = page.docs[page.docs.length - 1];
    await db.runTransaction(async (tx) => {
      const snaps = await Promise.all(page.docs.map((doc) => tx.get(doc.ref)));
      let removedHere = 0;
      const keptHere = [];
      for (const s of snaps) {
        if (!s.exists) continue;
        const item = { id: s.id, ...s.data() };
        if ((item.version || 1) > 1 || item.workOrderId || item.seat?.fleetAssetId) {
          keptHere.push({ itemId: item.id, itemNumber: item.itemNumber || "" });
          continue;
        }
        tx.delete(s.ref);
        if (item.import?.rowNumber) tx.delete(db.doc(`${paths.events(d)}/E-${importId}-${item.import.rowNumber}`));
        audit(db, tx, caller, {
          action: "ppe.item.import_rolled_back", recordType: "ppeItem", recordId: item.id,
          summary: `Removed ${describeItem(item)} (rolled back import ${importId})`,
        });
        removedHere += 1;
      }
      return { removedHere, keptHere };
    }).then(({ removedHere, keptHere }) => { removed += removedHere; kept.push(...keptHere); });
    if (page.size < ROLLBACK_CHUNK) break;
  }

  const at = nowIso();
  const finalStatus = kept.length ? "partly_rolled_back" : "rolled_back";
  const batch = db.batch();
  batch.update(ref, {
    status: finalStatus, rolledBackAt: at, rolledBackBy: caller.uid, rolledBackByName: caller.name,
    removedCount: (snap.data().removedCount || 0) + removed, kept: kept.slice(0, 500), keptCount: kept.length,
  });
  audit(db, batch, caller, {
    action: "ppe.import.rolled_back", recordType: "ppeImport", recordId: importId,
    summary: `Rolled back import ${importId}: removed ${removed}${kept.length ? `, kept ${kept.length} changed since` : ""}`,
  });
  await batch.commit();
  return { importId, status: finalStatus, removedCount: removed, keptCount: kept.length, kept: kept.slice(0, 100) };
}

module.exports = {
  importPath,
  previewImport,
  applyImport,
  rollbackImport,
};
