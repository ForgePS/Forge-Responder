/**
 * Callables for state NEMSIS submission.
 *
 *   nemsisStateAdmin       FORGE staff only (platform creators): state profiles and department connections.
 *   nemsisStatePcrAction   A department's "Send now" / "Check status" on a posted report (exportPcrs permission).
 *
 * Errors are turned into messages an administrator can act on; nothing here returns or logs a secret, and
 * nothing returns patient data (results are statuses and codes).
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { assertDepartmentAccess, assertMemberPermission, isPlatformCreator } = require("./access");
const { isDemoDepartment } = require("./demoGuard");
const profiles = require("./nemsisStateProfiles");
const store = require("./nemsisStateStore");
const worker = require("./nemsisStateWorker");

const DEPARTMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

function toHttpsError(error) {
  if (error instanceof HttpsError) return error;
  if (error instanceof profiles.StateProfileError || error instanceof store.StateConnectionError) {
    const code = error.code === "not-found" ? "not-found" : error.code === "invalid" ? "invalid-argument" : "failed-precondition";
    return new HttpsError(code, error.message);
  }
  if (error?.name === "SecretStoreError") return new HttpsError("unavailable", "Couldn't reach Secret Manager. Try again.");
  console.error("nemsis-state callable failed", error?.code || error?.name || "");
  return new HttpsError("internal", "Something went wrong with the state connection. Try again.");
}

function audit(db, departmentId, auth, action, summary) {
  return db.collection(`departments/${departmentId}/auditLogs`).add({
    action,
    module: "EMS",
    recordId: "nemsis-state",
    summary,
    actorUid: auth?.uid || "",
    actorName: auth?.token?.email || "",
    created_at: new Date().toISOString(),
  }).catch(() => undefined);
}

function departmentIdOf(data) {
  const id = String(data?.departmentId || "").trim();
  if (!DEPARTMENT_ID.test(id)) throw new HttpsError("invalid-argument", "Choose a department.");
  return id;
}

async function statusFor(db, bucket, departmentId) {
  const connection = await store.loadConnection(db, departmentId);
  if (!connection) return store.ownerStatus(null);
  const profile = await profiles.loadActiveProfile(db, bucket, connection.stateCode).catch(() => null);
  const name = (await db.doc(`platformNemsisStates/${connection.stateCode}`).get()).data()?.name || "";
  return store.ownerStatus(connection, { deadlineDays: profile?.version?.deadlineDays, stateName: name });
}

/**
 * @param {{ secrets, clientFactory? }} deps
 */
async function handleAdmin(db, bucket, request, deps) {
  if (!request.auth?.uid || !(await isPlatformCreator(db, request.auth))) {
    throw new HttpsError("permission-denied", "Only FORGE Public Safety staff can manage state NEMSIS submission.");
  }
  const data = request.data || {};
  const uid = request.auth.uid;
  try {
    switch (data.action) {
      case "listProfiles":
        return { states: await profiles.listProfiles(db) };
      case "saveProfile": {
        const version = await profiles.saveProfileVersion(db, bucket, data.profile || {}, { uid });
        return { versionId: version.versionId, stateCode: version.stateCode };
      }
      case "activateProfile": {
        const version = await profiles.activateProfileVersion(db, data.stateCode, data.versionId, { uid });
        return { versionId: version.versionId, stateCode: version.stateCode };
      }
      case "listConnections": {
        const list = await db.collection("platformNemsisConnections").get();
        const out = [];
        for (const doc of list.docs) out.push({ departmentId: doc.id, ...(await statusFor(db, bucket, doc.id)) });
        return { connections: out };
      }
      case "getConnection":
        return statusFor(db, bucket, departmentIdOf(data));
      case "saveConnection": {
        const departmentId = departmentIdOf(data);
        // The demo department's sign-in is public: it never gets a state connection.
        if (isDemoDepartment(departmentId)) throw new HttpsError("failed-precondition", "The demo department can't send to a state.");
        const connection = await store.saveConnection(db, bucket, departmentId, data.connection || {}, { uid, ...deps });
        await audit(db, departmentId, request.auth, "nemsis-state.connection-saved",
          `State ${connection.stateCode} ${connection.environment} connection saved (${connection.status})`);
        return statusFor(db, bucket, departmentId);
      }
      case "testConnection": {
        const departmentId = departmentIdOf(data);
        const connection = await store.testConnection(db, bucket, departmentId, deps);
        await audit(db, departmentId, request.auth, "nemsis-state.connection-tested", `State connection test: ${connection.status}`);
        return statusFor(db, bucket, departmentId);
      }
      case "setOperational": {
        const departmentId = departmentIdOf(data);
        const on = data.operational === true;
        await store.setOperational(db, bucket, departmentId, on, { uid });
        await audit(db, departmentId, request.auth, "nemsis-state.connection-operational", `State submission turned ${on ? "on" : "off"}`);
        return statusFor(db, bucket, departmentId);
      }
      case "queueDem": {
        const departmentId = departmentIdOf(data);
        const connection = await store.loadConnection(db, departmentId);
        if (!connection) throw new HttpsError("failed-precondition", "This department has no state NEMSIS connection.");
        await store.updateConnection(db, departmentId, { demStatus: { ...(connection.demStatus || {}), status: "queued", at: new Date().toISOString(), trigger: "manual" } });
        await audit(db, departmentId, request.auth, "nemsis-state.dem-queued", "Agency DEMDataSet queued for the state");
        return statusFor(db, bucket, departmentId);
      }
      case "removeConnection": {
        const departmentId = departmentIdOf(data);
        const removed = await store.removeConnection(db, departmentId, deps);
        if (removed) await audit(db, departmentId, request.auth, "nemsis-state.connection-removed", `State ${removed.stateCode} connection removed`);
        return store.ownerStatus(null);
      }
      default:
        throw new HttpsError("invalid-argument", "Unknown action.");
    }
  } catch (error) {
    throw toHttpsError(error);
  }
}

async function handlePcrAction(db, bucket, request, deps) {
  const data = request.data || {};
  const departmentId = departmentIdOf(data);
  const pcrId = String(data.pcrId || "").trim();
  if (!pcrId || pcrId.includes("/")) throw new HttpsError("invalid-argument", "Choose a report.");
  await assertDepartmentAccess(db, departmentId, request.auth);
  const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
  const modules = ent.data()?.modules;
  if (Array.isArray(modules) && !modules.includes("ems")) {
    throw new HttpsError("permission-denied", "Patient care reports aren't included in your department's plan.");
  }
  await assertMemberPermission(db, departmentId, request.auth, ["exportPcrs"], "You need permission to export reports to send them to the state.");
  try {
    let summary;
    if (data.action === "send") summary = await worker.sendNow(db, bucket, departmentId, pcrId, { ...deps, byUid: request.auth.uid });
    else if (data.action === "check") summary = await worker.checkNow(db, bucket, departmentId, pcrId, { ...deps, byUid: request.auth.uid });
    else throw new HttpsError("invalid-argument", "Unknown action.");
    // Codes and states only; the state's findings stay on the submission record (read like the report).
    return {
      status: summary.status,
      lastStatusCode: summary.lastStatusCode,
      lastStatusClass: summary.lastStatusClass,
      lastAt: summary.lastAt,
    };
  } catch (error) {
    throw toHttpsError(error);
  }
}

module.exports = { handleAdmin, handlePcrAction, toHttpsError };
