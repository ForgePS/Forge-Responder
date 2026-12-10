/**
 * Browser side of the aiStudio callables (functions/lib/parity/aiStudio). Every change
 * goes through a callable; the browser only reads (firestore.rules parityAiStudioReadable).
 */
import { getBlob, ref } from "firebase/storage";
import { orderBy, where } from "firebase/firestore";
import { callParity, newRequestId, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";
import { getFirebaseStorage, uploadFirebaseFile } from "../firebaseClient.js";

const AI_TIMEOUT = 540000;

// ---------------------------------------------------------------- board reports

export const boardMetrics = (departmentId, month) => callParity("aiStudioBoardMetrics", { departmentId, month }, 120000);
export const boardDraft = (departmentId, month, requestId = newRequestId()) => callParity("aiStudioBoardDraft", { departmentId, month, requestId }, AI_TIMEOUT);
export const boardRefreshMetrics = (departmentId, reportId, requestId = newRequestId()) => callParity("aiStudioBoardRefreshMetrics", { departmentId, reportId, requestId }, 120000);
export const boardSave = (departmentId, reportId, baseVersion, draft, requestId = newRequestId()) =>
  callParity("aiStudioBoardSave", { departmentId, reportId, baseVersion, draft, requestId });
export const boardPublish = (departmentId, reportId, baseVersion) => callParity("aiStudioBoardPublish", { departmentId, reportId, baseVersion });

export const watchBoardReports = (departmentId, onData, onError) => watchTenantCollection(departmentId, "boardReportDrafts", [orderBy("month", "desc")], onData, onError);
export const watchPublishedBoardReports = (departmentId, onData, onError) => watchTenantCollection(departmentId, "boardReportPublished", [orderBy("month", "desc")], onData, onError);
export const watchBoardReportVersions = (departmentId, reportId, onData, onError) =>
  watchTenantCollection(departmentId, "boardReportVersions", [where("reportId", "==", reportId)],
    (rows) => onData(rows.sort((a, b) => b.version - a.version)), onError);

// ---------------------------------------------------------------- document capture

export const watchCaptures = (departmentId, onData, onError) => watchTenantCollection(departmentId, "docCaptureRecords", [orderBy("createdAt", "desc")], onData, onError);
export const watchCapture = (departmentId, id, onData, onError) => watchTenantDoc(departmentId, "docCaptureRecords", id, onData, onError);

/** Start a capture, upload the file to the path the server gave, then have Claude read it. */
export async function startCapture(departmentId, file, docTypeHint = "") {
  const requestId = newRequestId();
  const { captureId, uploadPath } = await callParity("aiStudioCaptureCreate", {
    departmentId, requestId, fileName: file.name, contentType: file.type, size: file.size, docTypeHint,
  });
  await uploadFirebaseFile(uploadPath, file);
  return captureId;
}

export const extractCapture = (departmentId, captureId, docType = "") => callParity("aiStudioCaptureExtract", { departmentId, captureId, docType }, AI_TIMEOUT);
export const saveCapture = (departmentId, captureId, docType, fields) => callParity("aiStudioCaptureSave", { departmentId, captureId, docType, fields });
export const fileCapture = (departmentId, captureId, docType, fields, target = {}) => callParity("aiStudioCaptureFile", { departmentId, captureId, docType, fields, target });
export const discardCapture = (departmentId, captureId) => callParity("aiStudioCaptureDiscard", { departmentId, captureId });

/** The captured file as an object URL (read with the signed-in user's credentials; no download links are stored). */
export async function captureFileUrl(storagePath) {
  const storage = getFirebaseStorage();
  if (!storage || !storagePath) return "";
  const blob = await getBlob(ref(storage, storagePath));
  return URL.createObjectURL(blob);
}

// ---------------------------------------------------------------- incident videos

export const videoReports = (departmentId, search = "") => callParity("aiStudioVideoReports", { departmentId, search });
export const videoScript = (departmentId, reportId, requestId = newRequestId()) => callParity("aiStudioVideoScript", { departmentId, reportId, requestId }, AI_TIMEOUT);
export const videoSave = (departmentId, videoId, script, approve = false) => callParity("aiStudioVideoSave", { departmentId, videoId, script, approve });
export const watchVideos = (departmentId, onData, onError) => watchTenantCollection(departmentId, "incidentVideoScripts", [orderBy("createdAt", "desc")], onData, onError);
