/**
 * Browser side of state NEMSIS submission (functions/lib/nemsisState*.js).
 *
 *   - nemsisStateAdmin(action, data): FORGE staff only (the owner console): state profiles and connections.
 *   - pcrStateAction(departmentId, pcrId, "send" | "check"): a department's "Send now" / "Check status".
 *   - watchStateConnection(departmentId, cb): the department's connection status (no secrets), for the badge.
 *   - loadSubmissionHistory(departmentId, pcrId): a report's attempts (read like the report itself).
 */
import { httpsCallable } from "firebase/functions";
import { collection, doc, getDocs, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { getFirebaseFunctions, getFirestoreDb } from "./firebaseClient.js";

function callableMessage(error, fallback) {
  const message = String(error?.message || "");
  if (/offline|network|unavailable/i.test(error?.code || message)) return "You're offline. Try again when you're connected.";
  return message.replace(/^.*?: /, "") || fallback;
}

export async function nemsisStateAdmin(action, data = {}) {
  const functions = getFirebaseFunctions();
  if (!functions) throw new Error("This needs a connection to FORGE.");
  try {
    const result = await httpsCallable(functions, "nemsisStateAdmin", { timeout: 300000 })({ action, ...data });
    return result.data;
  } catch (error) {
    throw new Error(callableMessage(error, "Couldn't update state NEMSIS submission. Try again."));
  }
}

export async function pcrStateAction(departmentId, pcrId, action) {
  const functions = getFirebaseFunctions();
  if (!functions) throw new Error("Sending to the state needs a connection to FORGE.");
  try {
    const result = await httpsCallable(functions, "nemsisStatePcrAction", { timeout: 120000 })({ departmentId, pcrId, action });
    return result.data;
  } catch (error) {
    throw new Error(callableMessage(error, "Couldn't reach the state. Try again."));
  }
}

/** Calls back with the connection status ({ configured, operational, deadlineDays, ... }) or null. */
export function watchStateConnection(departmentId, callback) {
  const db = getFirestoreDb();
  if (!db || !departmentId) {
    callback(null);
    return () => {};
  }
  return onSnapshot(
    doc(db, `departments/${departmentId}/integrationStatus/nemsisState`),
    (snap) => callback(snap.exists() ? snap.data() : null),
    () => callback(null),
  );
}

export async function loadSubmissionHistory(departmentId, pcrId, max = 20) {
  const db = getFirestoreDb();
  if (!db) return [];
  const snap = await getDocs(query(collection(db, `departments/${departmentId}/pcrs/${pcrId}/submissions`), orderBy("at", "desc"), limit(max)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** Read a picked file as text (Schematron, StateDataSet). */
export function readFileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Couldn't read ${file?.name || "the file"}.`));
    reader.readAsText(file);
  });
}
