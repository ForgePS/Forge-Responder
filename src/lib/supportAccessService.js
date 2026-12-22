// Forge Support access: support staff look inside a department only through a
// grant its admin approved and a short read-only session (functions/lib/supportAccess.js).
// Reads come from Firestore where the rules allow it; every write is a callable.
import { collection, doc, getDoc, getDocs } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { getFirebaseFunctions, getFirestoreDb } from "./firebaseClient.js";
import { friendlyError, isHumanMessage } from "./friendlyError.js";
import { SUPPORT_CONSOLE_PATH, buildDepartmentGatewayPath, persistGatewayContext } from "./gatewayRouting.js";

const SESSION_KEY = "forge-support-session";

async function call(name, payload = {}) {
  const functions = getFirebaseFunctions();
  if (!functions) throw new Error("Support access isn't available right now.");
  const result = await httpsCallable(functions, name)(payload);
  return result.data || {};
}

/** Server messages for permission and validation problems are written for people. */
export function supportAccessError(error, fallback = "That didn't work. Please try again.") {
  const code = String(error?.code || "").replace(/^functions\//, "");
  if (["invalid-argument", "failed-precondition", "permission-denied", "not-found"].includes(code)
    && isHumanMessage(error?.message)) {
    return error.message;
  }
  return friendlyError(error, fallback);
}

// ---- Staff identity ----

export async function loadSupportStaff(uid) {
  const db = getFirestoreDb();
  if (!db || !uid) return null;
  try {
    const snap = await getDoc(doc(db, "platformSupportStaff", uid));
    return snap.exists() ? { uid, ...snap.data() } : null;
  } catch (error) {
    console.warn("Support staff lookup failed", error);
    return null;
  }
}

export const isActiveSupportStaff = (staff) => String(staff?.status || "").toLowerCase() === "active";

// ---- The session kept in this browser tab ----

export function readStoredSupportSession() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session?.departmentId || !session?.expiresAt || session.expiresAt <= Date.now()) {
      window.sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function storeSupportSession(session) {
  try {
    if (session) window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Private browsing without storage: the session just won't survive a reload.
  }
}

export function clearStoredSupportSession() {
  storeSupportSession(null);
}

/**
 * The membership a support session runs the app with, or null when this tab has
 * no live session for the department. The server document decides; the stored
 * copy only says which department to check.
 */
export async function resolveSupportMembership(user, departmentId) {
  const stored = readStoredSupportSession();
  const db = getFirestoreDb();
  if (!db || !user?.uid || !stored || stored.departmentId !== departmentId) return null;

  const snap = await getDoc(doc(db, "departments", departmentId, "supportSessions", user.uid));
  const session = snap.exists() ? snap.data() : null;
  const expiresAt = session?.expiresAt?.toMillis?.() || 0;
  if (!session || session.endedAt || expiresAt <= Date.now() || session.sessionId !== stored.sessionId) {
    clearStoredSupportSession();
    return null;
  }

  // Roles straight from Firestore: the usual loader also seeds missing defaults,
  // which a read-only session can't do.
  const rolesSnap = await getDocs(collection(db, "departments", departmentId, "roles"));
  const rolesById = Object.fromEntries(rolesSnap.docs.map((item) => [item.id, { id: item.id, ...item.data() }]));

  let viewAs = null;
  if (session.viewAsUid) {
    const memberSnap = await getDoc(doc(db, "departments", departmentId, "users", session.viewAsUid));
    viewAs = memberSnap.exists() ? memberSnap.data() : null;
  }

  const supportSession = {
    sessionId: session.sessionId,
    departmentId,
    departmentName: stored.departmentName || departmentId,
    scope: session.scope || "read",
    staffName: session.staffName || user.displayName || user.email || "Forge Support",
    viewAsUid: session.viewAsUid || "",
    viewAsName: session.viewAsName || "",
    expiresAt,
  };
  return {
    rolesById,
    membership: {
      uid: user.uid,
      email: user.email || "",
      displayName: supportSession.staffName,
      departmentId,
      status: "active",
      role: "support",
      // Viewing as someone shows their menus; otherwise the chief's, so every page can be opened.
      roleIds: viewAs?.roleIds?.length ? viewAs.roleIds : ["fireChief"],
      ...(viewAs?.permissions ? { permissions: viewAs.permissions } : {}),
      personnelId: viewAs?.personnelId || "",
      isPlatformCreator: false,
      isSupportSession: true,
      supportSession,
    },
  };
}

// ---- Staff actions ----

export const supportStaffOverview = () => call("supportStaffOverview");
export const requestSupportAccess = (payload) => call("supportRequestAccess", payload);
export const listSupportMembers = (departmentId) => call("supportListMembers", { departmentId });

/** Opens a session and moves this tab into the department. */
export async function startSupportSession({ departmentId, viewAsUid = "" }) {
  const { session } = await call("supportStartSession", { departmentId, viewAsUid });
  storeSupportSession(session);
  persistGatewayContext(departmentId, departmentId);
  window.location.assign(buildDepartmentGatewayPath(departmentId));
  return session;
}

/** Ends the session on the server, forgets it here, and goes back to the support console. */
export async function endSupportSession(departmentId) {
  try {
    if (departmentId) await call("supportEndSession", { departmentId });
  } finally {
    clearStoredSupportSession();
    persistGatewayContext("", "");
    window.location.assign(SUPPORT_CONSOLE_PATH);
  }
}

/** Best effort: the department's admins see which pages a session opened. */
export function logSupportView(departmentId, page) {
  if (!departmentId || !page) return;
  call("supportLogView", { departmentId, page }).catch((error) => {
    console.warn("Support page view not logged", error);
  });
}

// ---- Department admins ----

export const supportDepartmentOverview = (departmentId) => call("supportDepartmentOverview", { departmentId });
export const approveSupportGrant = (payload) => call("supportApproveGrant", payload);
export const grantSupportAccess = (payload) => call("supportGrantAccess", payload);
export const declineSupportGrant = (payload) => call("supportDeclineGrant", payload);
export const revokeSupportGrant = (payload) => call("supportRevokeGrant", payload);

export async function listSupportAudit(departmentId, max = 200) {
  const db = getFirestoreDb();
  if (!db || !departmentId) return [];
  const snap = await getDocs(collection(db, "departments", departmentId, "supportAudit"));
  return snap.docs
    .map((item) => ({ id: item.id, ...item.data() }))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, max);
}

// ---- Platform creators ----

export const listSupportStaff = () => call("supportStaffList");
export const setSupportStaff = (payload) => call("supportStaffSet", payload);

// ---- Formatting ----

export function formatWhen(millis) {
  if (!millis) return "";
  return new Date(millis).toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

export function timeLeft(millis, now = Date.now()) {
  const ms = Math.max(0, millis - now);
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`;
}
