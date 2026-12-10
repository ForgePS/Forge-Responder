/**
 * Browser side of permits and plan review: watch the collections (read-only to the
 * browser) and call permitsApi / planReviewApi for every change. Files go to Storage
 * first (storage.rules parity:permits), then the callable checks and records them.
 */
import { orderBy, limit as qLimit, where } from "firebase/firestore";
import { getBlob, ref, uploadBytes } from "firebase/storage";
import { getFirebaseStorage } from "../firebaseClient.js";
import { callParity, callableErrorMessage, newRequestId, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";

export { newRequestId };

export const describeError = (error) => callableErrorMessage(error);

export const permitsCall = (departmentId, action, payload = {}) => callParity("permitsApi", { departmentId, action, ...payload });
export const planReviewCall = (departmentId, action, payload = {}) => callParity("planReviewApi", { departmentId, action, ...payload });

// ---------------------------------------------------------------- watchers

export const watchPermitTypes = (departmentId, onData, onError) => watchTenantCollection(departmentId, "permitTypes", [], onData, onError);
export const watchPermitRecords = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "permitRecords", [orderBy("updatedAt", "desc"), qLimit(1000)], onData, onError);
export const watchPermitSettings = (departmentId, onData, onError) => watchTenantDoc(departmentId, "permitSettings", "main", onData, onError);
export const watchPermitAudit = (departmentId, recordId, onData, onError) =>
  watchTenantCollection(departmentId, "permitAuditEvents", [where("recordId", "==", recordId), qLimit(200)], onData, onError);

export const watchSubmittals = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "planReviewSubmittals", [orderBy("updatedAt", "desc"), qLimit(1000)], onData, onError);
export const watchPlanReviewSettings = (departmentId, onData, onError) => watchTenantDoc(departmentId, "planReviewSettings", "main", onData, onError);
export const watchCycles = (departmentId, submittalId, onData, onError) =>
  watchTenantCollection(departmentId, "planReviewCycles", [where("submittalId", "==", submittalId)], onData, onError);
export const watchComments = (departmentId, submittalId, onData, onError) =>
  watchTenantCollection(departmentId, "planReviewComments", [where("submittalId", "==", submittalId)], onData, onError);

/** Occupancies, inspection types and fee schedules (Inspections module collections). */
export const watchOccupancies = (departmentId, onData, onError) => watchTenantCollection(departmentId, "occupancies", [], onData, onError);
export const watchInspectionTypes = (departmentId, onData, onError) => watchTenantCollection(departmentId, "inspectionTypes", [], onData, onError);
export const watchPersonnel = (departmentId, onData, onError) => watchTenantCollection(departmentId, "personnel", [], onData, onError);
export const watchFeeSchedules = (departmentId, onData, onError) => watchTenantCollection(departmentId, "inspectionFeeSchedules", [], onData, onError);

// ---------------------------------------------------------------- files

const EXT = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
export const FILE_LIMITS = {
  permits: { types: ["application/pdf", "image/jpeg", "image/png"], maxBytes: 25 * 1024 * 1024, accept: "application/pdf,image/jpeg,image/png", label: "PDF, JPEG or PNG, under 25 MB" },
  planReviews: { types: ["application/pdf"], maxBytes: 100 * 1024 * 1024, accept: "application/pdf", label: "PDF, under 100 MB" },
};

/** Check a picked file against the area's limits; returns an error message or "". */
export function fileProblem(area, file) {
  const limits = FILE_LIMITS[area];
  if (!file) return "Choose a file.";
  if (!limits.types.includes(file.type)) return `Upload a ${limits.label}.`;
  if (file.size > limits.maxBytes) return `That file is too large (${limits.label}).`;
  return "";
}

/**
 * Upload a file to parity/<dept>/permits/<area>/<recordId>/<fileId>.<ext>, then record it
 * with the callable. `area` is "permits" or "planReviews".
 */
export async function uploadRecordFile(departmentId, area, recordId, file, uid, { label = "" } = {}) {
  const problem = fileProblem(area, file);
  if (problem) throw new Error(problem);
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("File storage isn't available.");
  const fileId = newRequestId().slice(0, 32);
  const ext = EXT[file.type];
  const path = `parity/${departmentId}/permits/${area}/${recordId}/${fileId}.${ext}`;
  await uploadBytes(ref(storage, path), file, { contentType: file.type, customMetadata: { uploadedBy: uid } });
  const payload = { file: { id: fileId, ext, name: file.name, label } };
  return area === "permits"
    ? permitsCall(departmentId, "attachDocument", { permitId: recordId, ...payload })
    : planReviewCall(departmentId, "attachPlanSet", { submittalId: recordId, ...payload });
}

/** Open a stored file in a new tab (read through the Storage rules, no lasting link). */
export async function openStoredFile(file) {
  const storage = getFirebaseStorage();
  if (!storage || !file?.path) throw new Error("File storage isn't available.");
  const win = window.open("", "_blank");
  try {
    const blob = await getBlob(ref(storage, file.path));
    const url = URL.createObjectURL(new Blob([blob], { type: file.contentType || blob.type }));
    if (win) win.location.href = url;
    else window.location.assign(url);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    win?.close();
    throw error;
  }
}
