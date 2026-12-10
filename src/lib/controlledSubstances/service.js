/**
 * Controlled substances client. Every change goes through a callable in
 * functions/lib/parity/controlledSubstances (membership, permission and plan checked
 * there; the ledger entry, balances, chain head and audit event written together).
 * Firestore rules let the browser read only.
 */
import { EmailAuthProvider, reauthenticateWithCredential } from "firebase/auth";
import { collection, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { ref, uploadBytes } from "firebase/storage";
import { getFirebaseAuth, getFirebaseStorage, getFirestoreDb } from "../firebaseClient.js";
import { callParity, callableErrorMessage, newRequestId, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";

export { newRequestId };
export const describeError = (error) => callableErrorMessage(error);

export const saveControlledSettings = (departmentId, settings) => callParity("controlledSubstancesSaveSettings", { departmentId, settings });
export const saveContainer = (departmentId, container) => callParity("controlledSubstancesSaveContainer", { departmentId, container });
export const listControlledMedications = (departmentId) => callParity("controlledSubstancesListMedications", { departmentId });
/** Record an action. Witnessed types come back with `pendingId`; the rest with `entryId`. */
export const recordControlled = (departmentId, action) => callParity("controlledSubstancesRecord", { departmentId, ...action });
export const witnessPending = (departmentId, pendingId, decision, note = "") =>
  callParity("controlledSubstancesWitness", { departmentId, pendingId, decision, note });
export const cancelPending = (departmentId, pendingId) => callParity("controlledSubstancesCancelPending", { departmentId, pendingId });
export const reverseEntry = (departmentId, entryId, reason, requestId) => callParity("controlledSubstancesReverse", { departmentId, entryId, reason, requestId });
export const updateDiscrepancy = (departmentId, payload) => callParity("controlledSubstancesUpdateDiscrepancy", { departmentId, ...payload });
export const verifyLedger = (departmentId) => callParity("controlledSubstancesVerifyChain", { departmentId }, 300000);

export const watchContainers = (departmentId, onData, onError) => watchTenantCollection(departmentId, "emsControlledContainers", [], onData, onError);
export const watchBalances = (departmentId, onData, onError) => watchTenantCollection(departmentId, "emsControlledBalances", [], onData, onError);
export const watchOpenPending = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "emsControlledPending", [where("status", "==", "pending")], onData, onError);
export const watchDiscrepancies = (departmentId, onData, onError) => watchTenantCollection(departmentId, "emsControlledDiscrepancies", [], onData, onError);
export const watchRecentEntries = (departmentId, count, onData, onError) =>
  watchTenantCollection(departmentId, "emsControlledEntries", [orderBy("seq", "desc"), limit(count)], onData, onError);
export const watchAttachments = (departmentId, onData, onError) => watchTenantCollection(departmentId, "emsControlledAttachments", [], onData, onError);
export const watchChainHead = (departmentId, onData, onError) => watchTenantDoc(departmentId, "emsControlledChain", "head", onData, onError);
export const watchVerification = (departmentId, onData, onError) => watchTenantDoc(departmentId, "emsControlledChain", "verification", onData, onError);
export const watchSettings = (departmentId, onData, onError) => watchTenantDoc(departmentId, "emsControlledSettings", "main", onData, onError);

/** Every ledger entry, oldest first (reports rebuild balances from the lines). */
export async function loadAllEntries(departmentId) {
  const db = getFirestoreDb();
  if (!db || !departmentId) return [];
  const all = [];
  let last = 0;
  for (;;) {
    const snap = await getDocs(query(collection(db, "departments", departmentId, "emsControlledEntries"), where("seq", ">", last), orderBy("seq"), limit(500)));
    all.push(...snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    if (snap.size < 500) break;
    last = all[all.length - 1].seq;
  }
  return all;
}

/**
 * Enter the password again so the server sees a fresh sign-in (the ID token's auth_time)
 * before witnessing. Refreshes the ID token so the next call carries the new time.
 */
export async function confirmPasswordForWitness(password) {
  const auth = getFirebaseAuth();
  const user = auth?.currentUser;
  if (!user?.email) throw new Error("Sign in with your email and password to witness.");
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  } catch (error) {
    const code = String(error?.code || "");
    if (/wrong-password|invalid-credential|invalid-login/.test(code)) throw new Error("That password isn't right.", { cause: error });
    if (/multi-factor/.test(code)) throw new Error("Your account uses a sign-in code. Sign out and sign in again (with your code), then witness within 5 minutes.", { cause: error });
    if (/too-many-requests/.test(code)) throw new Error("Too many tries. Wait a few minutes and try again.", { cause: error });
    throw error;
  }
  await user.getIdToken(true);
}

/** Seconds since this device's current sign-in, from the ID token (null if unknown). */
export async function signInAgeSeconds() {
  const user = getFirebaseAuth()?.currentUser;
  if (!user) return null;
  const result = await user.getIdTokenResult();
  const authTime = Number(result?.claims?.auth_time);
  return Number.isFinite(authTime) ? Math.floor(Date.now() / 1000 - authTime) : null;
}

const FILE_TYPES = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Upload a receipt or DEA form for a ledger entry, then list it on the entry. */
export async function attachDocument(departmentId, entryId, file, kind) {
  const ext = FILE_TYPES[file?.type];
  if (!ext) throw new Error("Attach a PDF or a photo (JPEG, PNG or WebP).");
  if (file.size >= 15 * 1024 * 1024) throw new Error("Files must be under 15 MB.");
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("File storage isn't configured.");
  const path = `parity/${departmentId}/controlledSubstances/${entryId}/${newRequestId().slice(0, 24)}.${ext}`;
  await uploadBytes(ref(storage, path), file, { contentType: file.type });
  return callParity("controlledSubstancesAddAttachment", { departmentId, entryId, kind, path, name: file.name });
}
