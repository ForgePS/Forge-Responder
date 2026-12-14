/**
 * PPE & SCBA client. Every change goes through a Cloud Function (functions/lib/parity/ppe/)
 * that checks membership, permissions and the plan, and writes the record, its history
 * event and the audit event together. Firestore rules let members with a PPE permission
 * read; nothing here writes Firestore directly. Files upload to Storage under
 * parity/{departmentId}/ppe/ first, then a callable checks and lists them.
 */
import { limit, orderBy, where } from "firebase/firestore";
import { getDownloadURL, ref } from "firebase/storage";
import { getFirebaseStorage, uploadFirebaseFile } from "../firebaseClient.js";
import { callParity, callableErrorMessage, newRequestId, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";

export { newRequestId };
export const describeError = (error) => callableErrorMessage(error);

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// ---------------------------------------------------------------- gear
export const saveSettings = (departmentId, intervals) => callParity("ppeSaveSettings", { departmentId, intervals }, 300000);
/** Reminder settings only ({ enabled, leadDays, recipients }); intervals and due dates are left alone. */
export const saveReminderSettings = (departmentId, reminders) => callParity("ppeSaveSettings", { departmentId, reminders });
export const sendRemindersNow = (departmentId) => callParity("ppeSendRemindersNow", { departmentId }, 300000);

// ---------------------------------------------------------------- spreadsheet import
/** sheet is { headers, rows, headerRow } from readImportFile (src/lib/ppe/ppeImport.js). */
export const previewImport = (departmentId, fileName, sheet) => callParity("ppeImportPreview", { departmentId, fileName, ...sheet }, 120000);
export const applyImport = (departmentId, requestId, fileName, sheet) => callParity("ppeImportApply", { departmentId, requestId, fileName, ...sheet }, 540000);
export const rollbackImport = (departmentId, importId) => callParity("ppeImportRollback", { departmentId, importId }, 540000);
export const saveItem = (departmentId, requestId, item) => callParity("ppeSaveItem", { departmentId, requestId, item });
export const assignItem = (departmentId, itemId, requestId, to, note) => callParity("ppeAssignItem", { departmentId, itemId, requestId, to, note });
export const recordService = (departmentId, itemId, requestId, data) => callParity("ppeRecordService", { departmentId, itemId, requestId, ...data });
export const reportContamination = (departmentId, itemId, requestId, data) => callParity("ppeReportContamination", { departmentId, itemId, requestId, ...data });
export const reportProblem = (departmentId, itemId, requestId, data) => callParity("ppeReportProblem", { departmentId, itemId, requestId, ...data });
export const setStatus = (departmentId, itemId, requestId, status, reason) => callParity("ppeSetStatus", { departmentId, itemId, requestId, status, reason });
export const removeFile = (departmentId, itemId, path) => callParity("ppeRemoveFile", { departmentId, itemId, requestId: newRequestId(), path });
export const myGear = (departmentId) => callParity("ppeMyGear", { departmentId });
export const reportMyGear = (departmentId, itemId, requestId, data) => callParity("ppeReportMyGear", { departmentId, itemId, requestId, ...data });

// ---------------------------------------------------------------- providers and work orders
export const saveProvider = (departmentId, provider) => callParity("ppeSaveProvider", { departmentId, provider });
export const createWorkOrder = (departmentId, requestId, data) => callParity("ppeCreateWorkOrder", { departmentId, requestId, ...data });
export const returnWorkOrderItems = (departmentId, workOrderId, requestId, returnedOn, returns) =>
  callParity("ppeReturnWorkOrderItems", { departmentId, workOrderId, requestId, returnedOn, returns });
export const recordInvoice = (departmentId, workOrderId, invoice) => callParity("ppeRecordInvoice", { departmentId, workOrderId, invoice });
export const cancelWorkOrder = (departmentId, workOrderId, reason) => callParity("ppeCancelWorkOrder", { departmentId, workOrderId, reason });

// ---------------------------------------------------------------- SCBA
export const recordFlowTest = (departmentId, itemId, requestId, data) => callParity("scbaRecordFlowTest", { departmentId, itemId, requestId, ...data });
export const recordHydroTest = (departmentId, itemId, requestId, data) => callParity("scbaRecordHydroTest", { departmentId, itemId, requestId, ...data });
export const recordFitTest = (departmentId, requestId, test) => callParity("scbaRecordFitTest", { departmentId, requestId, test });
export const assignSeat = (departmentId, itemId, requestId, fleetAssetId, seat) => callParity("scbaAssignSeat", { departmentId, itemId, requestId, fleetAssetId, seat });

// ---------------------------------------------------------------- files

function safeFileName(file, fallbackExt) {
  const ext = (String(file?.name || "").split(".").pop() || fallbackExt).toLowerCase().replace(/[^a-z0-9]/g, "");
  const allowed = ["jpg", "jpeg", "png", "webp", "heic", "pdf"];
  return `${newRequestId().slice(0, 20)}.${allowed.includes(ext) ? ext : fallbackExt}`;
}

/** Upload one file into a PPE folder (storage.rules: images or PDF, under 25 MB). Returns { path, name }. */
export async function uploadPpeFile(folder, file, { imagesOnly = false } = {}) {
  if (!file) throw new Error("Choose a file.");
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("Files must be under 25 MB.");
  const isImage = /^image\//.test(file.type || "");
  if (imagesOnly && !isImage) throw new Error("Photos must be images.");
  if (!isImage && file.type !== "application/pdf") throw new Error("Upload a photo or a PDF.");
  const path = `${folder}${safeFileName(file, isImage ? "jpg" : "pdf")}`;
  await uploadFirebaseFile(path, file);
  return { path, name: String(file.name || "file").slice(0, 160) };
}

export const itemFolder = (departmentId, itemId) => `parity/${departmentId}/ppe/items/${itemId}/`;
export const reportFolder = (departmentId, uid) => `parity/${departmentId}/ppe/reports/${uid}/`;
export const workOrderFolder = (departmentId, workOrderId) => `parity/${departmentId}/ppe/workOrders/${workOrderId}/`;

/** Upload a photo or document to an item's folder, then list it on the item. */
export async function addItemFile(departmentId, itemId, file, kind) {
  const uploaded = await uploadPpeFile(itemFolder(departmentId, itemId), file, { imagesOnly: kind === "photo" });
  return callParity("ppeAddFile", { departmentId, itemId, requestId: newRequestId(), kind, ...uploaded });
}

export async function fileUrl(path) {
  const storage = getFirebaseStorage();
  if (!storage || !path) return "";
  return getDownloadURL(ref(storage, path));
}

/** Open a stored file in a new tab (opened from the click so pop-up blockers allow it). */
export async function openFile(path) {
  const win = window.open("", "_blank");
  try {
    const url = await fileUrl(path);
    if (win) win.location.href = url;
  } catch (error) {
    win?.close();
    throw error;
  }
}

// ---------------------------------------------------------------- reads

export const watchItems = (departmentId, onData, onError) => watchTenantCollection(departmentId, "ppeItems", [], onData, onError);
export const watchProviders = (departmentId, onData, onError) => watchTenantCollection(departmentId, "ppeProviders", [], onData, onError);
export const watchWorkOrders = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "ppeWorkOrders", [orderBy("createdAt", "desc"), limit(300)], onData, onError);
export const watchFitTests = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "scbaFitTests", [orderBy("testedOn", "desc"), limit(1000)], onData, onError);
export const watchScbaTests = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "scbaTests", [orderBy("testedOn", "desc"), limit(500)], onData, onError);
export const watchSettings = (departmentId, onData, onError) =>
  watchTenantDoc(departmentId, "ppeSettings", "config", (doc) => onData(doc?.intervals || {}), onError);
/** Reminder settings ({ enabled, leadDays, recipients }) from the settings document. */
export const watchReminderSettings = (departmentId, onData, onError) =>
  watchTenantDoc(departmentId, "ppeSettings", "config", (doc) => onData(doc?.reminders || null), onError);
/** The reminders' last run (written by the scheduled job and Send now). */
export const watchReminderStatus = (departmentId, onData, onError) =>
  watchTenantDoc(departmentId, "ppeSettings", "reminders", (doc) => onData(doc || null), onError);
export const watchImports = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "ppeImports", [orderBy("createdAt", "desc"), limit(20)], onData, onError);

/** Newest history events, for one item or the whole department. */
export function watchEvents(departmentId, { itemId = "", max = 200 } = {}, onData, onError) {
  const filters = itemId ? [where("itemId", "==", itemId)] : [];
  return watchTenantCollection(departmentId, "ppeEvents", [...filters, orderBy("at", "desc"), limit(max)], onData, onError);
}
