/**
 * Client for the parity modules' Cloud Functions (functions/lib/parity/*). Every change
 * goes through a callable that checks membership, permissions and the plan; Firestore
 * rules let the browser read only. Nothing in the parity modules writes Firestore directly.
 */
import { httpsCallable } from "firebase/functions";
import { collection, doc, onSnapshot, query } from "firebase/firestore";
import { getFirebaseFunctions, getFirestoreDb } from "../firebaseClient.js";

/** Call a parity callable; resolves to its result data. */
export async function callParity(name, payload = {}, timeout = 60000) {
  const functions = getFirebaseFunctions();
  if (!functions) throw new Error("Firebase Functions are not configured.");
  const result = await httpsCallable(functions, name, { timeout })(payload);
  return result.data || {};
}

/** A new id per user action. Retrying the same action re-sends the same id. */
export function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().replace(/-/g, "");
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** The readable message of a callable error. */
export function callableErrorMessage(error, fallback = "Something went wrong. Try again.") {
  const message = String(error?.message || "").replace(/^Firebase:\s*/i, "").trim();
  return message && !/^internal$/i.test(message) ? message : fallback;
}

/** departments/<id>/<name> as a collection reference, or null before sign-in. */
export function tenantCollection(departmentId, name) {
  const db = getFirestoreDb();
  if (!db || !departmentId) return null;
  return collection(db, "departments", departmentId, name);
}

/**
 * Watch a tenant collection (optionally narrowed with query constraints).
 * Returns the unsubscribe function; onData receives [{ id, ...data }].
 */
export function watchTenantCollection(departmentId, name, constraints, onData, onError = () => {}) {
  const ref = tenantCollection(departmentId, name);
  if (!ref) return () => {};
  return onSnapshot(query(ref, ...(constraints || [])),
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    onError);
}

/** Watch one tenant document; onData receives { id, ...data } or null. */
export function watchTenantDoc(departmentId, name, id, onData, onError = () => {}) {
  const db = getFirestoreDb();
  if (!db || !departmentId || !id) return () => {};
  return onSnapshot(doc(db, "departments", departmentId, name, id),
    (snap) => onData(snap.exists() ? { id: snap.id, ...snap.data() } : null),
    onError);
}
