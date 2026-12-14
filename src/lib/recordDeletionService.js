/**
 * Delete an inspection or preplan with a reason. The server
 * (functions/lib/recordDeletion.js) checks the caller is an administrator,
 * keeps a copy of what was deleted and writes the audit log before deleting.
 */
import { httpsCallable } from "firebase/functions";
import { collection, getDocs, limit, orderBy, query } from "firebase/firestore";
import { getFirebaseFunctions, getFirestoreDb } from "./firebaseClient.js";

export { DELETE_REASONS, OTHER_DELETE_REASON, deleteReasonProblem } from "./recordDeletionReasons.js";

/** @param {"inspection"|"preplan"} kind */
export async function deleteRecordWithReason(departmentId, { kind, recordId, reason, notes = "" }) {
  const functions = getFirebaseFunctions();
  if (!functions) throw new Error("Firebase Functions are not configured.");
  const result = await httpsCallable(functions, "deleteRecordWithReason", { timeout: 60000 })({
    departmentId, kind, recordId, reason, notes,
  });
  return result.data || {};
}

/**
 * The department's deleted inspections and preplans, newest first
 * (deletedRecords; administrators only, per the Firestore rules).
 */
export async function listDeletedRecords(departmentId, { max = 300 } = {}) {
  const db = getFirestoreDb();
  if (!db || !departmentId) return [];
  const snap = await getDocs(query(
    collection(db, "departments", departmentId, "deletedRecords"),
    orderBy("deletedAt", "desc"),
    limit(max),
  ));
  return snap.docs.map((row) => ({ id: row.id, ...row.data() }));
}

/** Put a deleted record back (the server checks permissions and writes the audit log). */
export async function restoreDeletedRecord(departmentId, deletedRecordId) {
  const functions = getFirebaseFunctions();
  if (!functions) throw new Error("Firebase Functions are not configured.");
  const result = await httpsCallable(functions, "restoreDeletedRecord", { timeout: 60000 })({ departmentId, deletedRecordId });
  return result.data || {};
}
