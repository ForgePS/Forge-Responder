/**
 * Browser side of fire investigations and after action reviews. Every change goes through
 * the fireInvestigations / afterActionReviews / afterActionAiDraft callables
 * (functions/lib/parity/incidentReviews/); the browser reads with Firestore listeners.
 */
import { getBlob, ref, uploadBytes } from "firebase/storage";
import { onSnapshot, orderBy, where } from "firebase/firestore";
import { getFirebaseAuth, getFirebaseStorage } from "../firebaseClient.js";
import {
  callParity, callableErrorMessage, newRequestId, tenantCollection, watchTenantCollection, watchTenantDoc,
} from "../parity/callable.js";

export { callableErrorMessage, newRequestId, watchTenantCollection, watchTenantDoc };

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };

export const investigationCall = (departmentId, action, data = {}, timeout) =>
  callParity("fireInvestigations", { departmentId, action, ...data }, timeout);
export const reviewCall = (departmentId, action, data = {}, timeout) =>
  callParity("afterActionReviews", { departmentId, action, ...data }, timeout);
export const draftReviewWithAi = (departmentId, reviewId) =>
  callParity("afterActionAiDraft", { departmentId, reviewId }, 180000);

/** Active members of the department, for investigator, participant and owner pickers. */
export function watchMembers(departmentId, onData, onError) {
  const target = tenantCollection(departmentId, "users");
  if (!target) return () => {};
  return onSnapshot(target, (snap) => onData(snap.docs
    .map((d) => ({ uid: d.id, ...d.data() }))
    .filter((m) => m.status === "active")
    .map((m) => ({ uid: m.uid, name: m.displayName || m.name || m.email || m.uid, email: m.email || "" }))
    .sort((a, b) => a.name.localeCompare(b.name))), onError);
}

/** Every record of one case in a log collection. */
export const watchCaseLog = (departmentId, name, caseId, onData, onError) =>
  watchTenantCollection(departmentId, name, [where("caseId", "==", caseId)], onData, onError);

export const watchCases = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "fireInvestigationCases", [orderBy("createdAt", "desc")], onData, onError);

/**
 * Upload a file to the record's Storage folder (rules: investigators or AAR managers only,
 * never replaced). Returns { path, fileName, contentType }; the caller then lists it on the
 * record through the callable.
 */
export async function uploadReviewFile(departmentId, folder, recordId, file) {
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("File storage isn't configured.");
  if (!file) throw new Error("Choose a file.");
  const ext = TYPES[file.type];
  if (!ext) throw new Error("Use a JPEG, PNG or WebP photo, or a PDF.");
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("Files must be under 25 MB.");
  const uid = getFirebaseAuth()?.currentUser?.uid || "";
  const path = `parity/${departmentId}/incidentReviews/${folder}/${recordId}/${newRequestId().slice(0, 24)}.${ext}`;
  await uploadBytes(ref(storage, path), file, { contentType: file.type, customMetadata: { uploadedBy: uid } });
  return { path, fileName: String(file.name || "").slice(0, 160), contentType: file.type };
}

/** A stored file as an object URL (read with the member's own credentials). */
export async function fileObjectUrl(path) {
  const storage = getFirebaseStorage();
  if (!storage || !path) return "";
  const blob = await getBlob(ref(storage, path));
  return URL.createObjectURL(blob);
}

/** A stored image as a data URL, for embedding in a printed report. */
export async function fileDataUrl(path) {
  const storage = getFirebaseStorage();
  if (!storage || !path) return "";
  const blob = await getBlob(ref(storage, path));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
