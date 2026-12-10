/**
 * Read-only access to the department's NERIS reports (departments/<id>/lists/
 * hlfd-rms-neris-fire-reports, in either list format; see ../../listStore.js).
 * Investigations and AARs copy facts from a report when they start; nothing here writes
 * to a report.
 */
const { readListItems } = require("../../listStore");
const { isItemsStorage, itemDocId } = require("../../listItemsPlan");
const { reportSummary } = require("./logic");

const NERIS_REPORTS_LIST = "hlfd-rms-neris-fire-reports";

/** One report by id, or null. Per-item lists read just that record. */
async function readNerisReport(db, departmentId, reportId) {
  if (!reportId) return null;
  const listRef = db.doc(`departments/${departmentId}/lists/${NERIS_REPORTS_LIST}`);
  const header = await listRef.get();
  if (!header.exists) return null;
  if (isItemsStorage(header.data())) {
    const snap = await listRef.collection("items").doc(itemDocId(reportId)).get();
    if (snap.exists && String(snap.data()?.id || "") === reportId) return snap.data();
    // An id that was suffixed when the list was migrated: fall back to a scan.
  }
  const items = await readListItems(db, departmentId, NERIS_REPORTS_LIST);
  return items.find((r) => String(r?.id || "") === reportId) || null;
}

/** Newest reports first, as short summaries, for the "start from a report" pickers. */
async function listNerisReports(db, departmentId, { max = 150, fireOnly = false } = {}) {
  const items = await readListItems(db, departmentId, NERIS_REPORTS_LIST);
  return items
    .filter((r) => r && typeof r === "object" && r.id && !r.deletedAt)
    .map(reportSummary)
    .filter((r) => !fireOnly || r.fire)
    .sort((a, b) => String(b.incidentDate).localeCompare(String(a.incidentDate)) || String(b.reportNumber).localeCompare(String(a.reportNumber)))
    .slice(0, max);
}

module.exports = { NERIS_REPORTS_LIST, readNerisReport, listNerisReports };
