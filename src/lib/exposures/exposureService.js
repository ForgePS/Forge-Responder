/**
 * Health & exposure records client. Every change goes through a Cloud Function
 * (functions/lib/parity/exposures/service.js). Officers with viewExposureRecords or
 * manageExposureRecords watch the collections directly (Firestore rules); members read
 * their own records only through exposureMemberHistory.
 */
import { limit, orderBy } from "firebase/firestore";
import { getBlob, ref, uploadBytes } from "firebase/storage";
import { getFirebaseStorage } from "../firebaseClient.js";
import { callParity, callableErrorMessage, newRequestId, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";

export { newRequestId };
export const describeError = (error) => callableErrorMessage(error);

export const COLLECTIONS = {
  exposures: "exposureRecords",
  health: "healthRecordEntries",
  settings: "exposureSettings",
  audit: "exposureAuditEvents",
};

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const EXTENSIONS = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

// ---------------------------------------------------------------- reads (officers)

export const watchExposures = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, COLLECTIONS.exposures, [orderBy("occurredDate", "desc"), limit(1000)], onData, onError);
export const watchHealthRecords = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, COLLECTIONS.health, [orderBy("date", "desc"), limit(2000)], onData, onError);
export const watchExposureSettings = (departmentId, onData, onError) =>
  watchTenantDoc(departmentId, COLLECTIONS.settings, "main", onData, onError);
export const watchExposureAudit = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, COLLECTIONS.audit, [orderBy("at", "desc"), limit(200)], onData, onError);

// ---------------------------------------------------------------- callables

/** Report (no id) or edit (with id) an exposure. `requestId` makes a retried report safe. */
export const saveExposure = (departmentId, exposure, requestId) =>
  callParity("exposureSaveRecord", { departmentId, exposure, requestId: exposure.id ? undefined : requestId });
export const setExposureStatus = (departmentId, exposureId, action, note = "") =>
  callParity("exposureSetStatus", { departmentId, exposureId, action, note });
export const saveFollowUp = (departmentId, exposureId, followUp) =>
  callParity("exposureSaveFollowUp", { departmentId, exposureId, followUp });
export const saveHealthRecord = (departmentId, record, requestId) =>
  callParity("exposureSaveHealthRecord", { departmentId, record, requestId: record.id ? undefined : requestId });
export const voidHealthRecord = (departmentId, recordId, reason) =>
  callParity("exposureVoidHealthRecord", { departmentId, recordId, reason });
/** A member adds (no id) or corrects (with id, while pending) their own health record. */
export const saveMyHealthRecord = (departmentId, record, requestId) =>
  callParity("exposureSaveMyHealthRecord", { departmentId, record, requestId: record.id ? undefined : requestId });
export const withdrawMyHealthRecord = (departmentId, recordId, reason = "") =>
  callParity("exposureWithdrawMyHealthRecord", { departmentId, recordId, reason });
/** Officers: action "verify" or "reject" (reason required) on a member's pending record. */
export const verifyHealthRecord = (departmentId, recordId, action, { reason = "", expectedUpdatedAt = "" } = {}) =>
  callParity("exposureVerifyHealthRecord", { departmentId, recordId, action, reason, expectedUpdatedAt });
export const saveExposureSettings = (departmentId, settings) =>
  callParity("exposureSaveSettings", { departmentId, settings });

/**
 * One member's history. No member = the caller's own. `exportFormat` ("csv" | "print")
 * records the export in the audit log.
 */
export const memberHistory = (departmentId, { personnelId = "", memberUid = "", includeVoided = false, exportFormat = "" } = {}) =>
  callParity("exposureMemberHistory", { departmentId, personnelId, memberUid, includeVoided, exportFormat });

export const removeDocument = (departmentId, recordKind, recordId, documentId, reason) =>
  callParity("exposureRemoveDocument", { departmentId, recordKind, recordId, documentId, reason });

// ---------------------------------------------------------------- documents

/** Upload a PDF or photo into the record's folder, then list it on the record. */
export async function attachDocument(departmentId, recordKind, record, file, { uid, label = "" } = {}) {
  if (!file) throw new Error("Choose a file.");
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("Files must be under 15 MB.");
  const ext = EXTENSIONS[file.type || ""];
  if (!ext) throw new Error("Attach a PDF or a photo (JPEG, PNG or WebP).");
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("File storage isn't configured.");
  const path = `parity/${departmentId}/exposures/${record.memberUid || "unlinked"}/${record.id}/${newRequestId().slice(0, 24)}.${ext}`;
  await uploadBytes(ref(storage, path), file, { contentType: file.type, customMetadata: { uploadedBy: uid } });
  return callParity("exposureAttachDocument", { departmentId, recordKind, recordId: record.id, path, name: file.name || `document.${ext}`, label });
}

/** Open a document in a new tab without creating a shareable download link. */
export async function openDocument(document) {
  const storage = getFirebaseStorage();
  if (!storage || !document?.path) throw new Error("File storage isn't configured.");
  const win = window.open("", "_blank");
  try {
    const blob = await getBlob(ref(storage, document.path));
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url;
    else window.location.assign(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    win?.close();
    throw error;
  }
}

/** Open the printable history in a new window (print or save as PDF from there). */
export function openPrintable(html) {
  const win = window.open("", "_blank");
  if (!win) throw new Error("Allow pop-ups for this site to print the history.");
  win.document.open();
  win.document.write(html);
  win.document.close();
}
