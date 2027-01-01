/**
 * Per-department NERIS connection record.
 *
 * Stored at departments/{id}/integrations/neris, which firestore.rules keeps
 * closed to browsers; only these server functions read or write it. Nothing
 * secret is kept here: FORGE's client secret lives in Firebase secrets.
 */
const { randomUUID } = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const {
  NERIS_ENROLLMENT_GUIDE_URL,
  NerisError,
  fetchEntity,
  isValidNerisId,
  normalizeEnvironment,
  normalizeNerisId,
} = require("./nerisClient");

// connected      - NERIS answered for this department's entity
// not_enrolled   - NERIS refused: the department hasn't enrolled FORGE (or removed it)
// not_found      - NERIS has no entity with that ID
// error          - anything else (NERIS down, FORGE credentials missing)
// unchecked      - ID saved, not tested yet
const STATUSES = ["connected", "not_enrolled", "not_found", "error", "unchecked"];

function connectionRef(db, departmentId) {
  return db.doc(`departments/${departmentId}/integrations/neris`);
}

async function loadConnection(db, departmentId) {
  const snap = await connectionRef(db, departmentId).get();
  return snap.exists ? snap.data() || null : null;
}

function statusFromError(error) {
  if (error instanceof NerisError && ["not_enrolled", "not_found"].includes(error.code)) return error.code;
  return "error";
}

/** What the setup screen may see. Safe for any department member. */
function publicStatus(connection, { clientId = "", environment = "test" } = {}) {
  const base = {
    clientId: String(clientId || "").trim(),
    environment: normalizeEnvironment(environment),
    enrollmentGuideUrl: NERIS_ENROLLMENT_GUIDE_URL,
  };
  if (!connection?.nerisId) {
    return { ...base, configured: false, status: "not_set_up" };
  }
  return {
    ...base,
    configured: true,
    nerisId: connection.nerisId,
    status: STATUSES.includes(connection.status) ? connection.status : "unchecked",
    entityName: connection.entityName || "",
    // Status was checked against a different NERIS environment than FORGE now uses.
    environmentMismatch: Boolean(connection.checkedEnvironment)
      && connection.checkedEnvironment !== base.environment,
    lastCheckedAt: connection.lastCheckedAt || "",
    lastConnectedAt: connection.lastConnectedAt || "",
    lastError: connection.lastError || "",
    lastSync: connection.lastSync || null,
    savedAt: connection.savedAt || "",
  };
}

/**
 * Asks NERIS for the department's entity and records the result. Never throws
 * for NERIS-side problems: the outcome is saved and returned as a status.
 */
async function checkConnection(db, departmentId, { credentials, fetchImpl, now = () => new Date() } = {}) {
  const connection = await loadConnection(db, departmentId);
  if (!connection?.nerisId) {
    throw new NerisError("invalid", "Enter the department's NERIS ID first.");
  }
  const checkedAt = now().toISOString();
  const environment = normalizeEnvironment(credentials?.environment);
  let patch;
  try {
    const entity = await fetchEntity(connection.nerisId, { credentials, fetchImpl });
    patch = {
      status: "connected",
      entityName: entity.name || connection.entityName || "",
      lastConnectedAt: checkedAt,
      lastError: "",
    };
  } catch (error) {
    patch = {
      status: statusFromError(error),
      lastError: error.message || "NERIS check failed.",
    };
  }
  const ref = connectionRef(db, departmentId);
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (!current?.nerisId || current.nerisId !== connection.nerisId ||
      current.connectionGeneration !== connection.connectionGeneration) {
      throw new NerisError("unavailable", "The NERIS connection changed during the check. Reload it and try again.");
    }
    tx.set(ref, { ...patch, checkedEnvironment: environment, lastCheckedAt: checkedAt, updatedAt: checkedAt }, { merge: true });
  });
  return loadConnection(db, departmentId);
}

/** Saves (or changes) the department's NERIS ID, then checks it. */
async function saveNerisId(db, departmentId, nerisId, { savedBy = "", credentials, fetchImpl, now = () => new Date() } = {}) {
  const id = normalizeNerisId(nerisId);
  if (!isValidNerisId(id)) {
    throw new NerisError("invalid", "That doesn't look like a NERIS ID. It starts with two letters and five digits, like FD24027214.");
  }
  const savedAt = now().toISOString();
  const ref = connectionRef(db, departmentId);
  const generation = randomUUID();
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    const priorId = current?.nerisId || current?.previousNerisId;
    if (hasIncidentHistory(current) && priorId !== id) {
      throw new NerisError("invalid", "This connection has NERIS incident history. Contact FORGE support before changing its NERIS ID.");
    }
    const changed = current?.nerisId !== id;
    tx.set(ref, {
      nerisId: id, savedAt, savedBy, updatedAt: savedAt,
      connectionGeneration: generation,
      previousNerisId: FieldValue.delete(),
      ...(changed ? { status: "unchecked", entityName: "", lastError: "", lastConnectedAt: "", lastCheckedAt: "", checkedEnvironment: "",
        stationLinks: FieldValue.delete(), unitLinks: FieldValue.delete(), unitSettings: FieldValue.delete(), lastSync: FieldValue.delete() } : {}),
    }, { merge: true });
  });
  return checkConnection(db, departmentId, { credentials, fetchImpl, now });
}

/**
 * Records a sync run: FORGE→NERIS links (merged into the existing maps), the
 * admin's unit type/staffing choices, and a short summary of the run.
 */
async function saveSyncResult(db, departmentId, { stationLinks = {}, unitLinks = {}, unitSettings = {}, summary = null, now = () => new Date() } = {}) {
  const at = now().toISOString();
  // A merge with an empty map would wipe the stored map, so skip empty ones.
  const nonEmpty = (key, value) => (value && Object.keys(value).length ? { [key]: value } : {});
  await connectionRef(db, departmentId).set({
    ...nonEmpty("stationLinks", stationLinks),
    ...nonEmpty("unitLinks", unitLinks),
    ...nonEmpty("unitSettings", unitSettings),
    ...(summary ? { lastSync: { ...summary, at } } : {}),
    updatedAt: at,
  }, { merge: true });
}

/**
 * Remembers which NERIS incident a FORGE report became, so corrections update
 * that incident instead of creating a new one. Server-side only.
 */
async function saveIncidentLink(db, departmentId, reportId, link, { now = () => new Date() } = {}) {
  const at = now().toISOString();
  await connectionRef(db, departmentId).set({
    incidentLinks: { [String(reportId)]: { ...link, pending: FieldValue.delete(), updatedAt: at } },
    updatedAt: at,
  }, { merge: true });
}

// A send normally finishes well inside the function's 60 s timeout. An older
// claim means the function died mid-send, so NERIS may have the incident.
const PENDING_LEASE_MS = 3 * 60 * 1000;

/**
 * Marks a report as being sent (transaction), so a second click, tab or device
 * can't send it at the same time. Resolves to the report's current link.
 * Refuses while another send is running, and after a send whose outcome FORGE
 * never heard (`unconfirmed`, or a claim past its lease): FORGE support checks
 * NERIS and clears it before the report can be sent again, so a report never
 * becomes two NERIS incidents.
 */
async function claimIncidentSubmission(db, departmentId, reportId, { by = "", environment = "test", source = "", expectedNerisId = "", expectedGeneration, now = () => new Date() } = {}) {
  const ref = connectionRef(db, departmentId);
  const id = String(reportId);
  const at = now();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || !snap.data()?.nerisId) {
      throw new NerisError("invalid", "This department isn't connected to NERIS.");
    }
    if (expectedNerisId && (snap.data().nerisId !== expectedNerisId || snap.data().connectionGeneration !== expectedGeneration || snap.data().status !== "connected" ||
      ((snap.data().checkedEnvironment || environment === "production" || source === "field") && snap.data().checkedEnvironment !== environment))) {
      throw new NerisError("unavailable", "The NERIS connection changed during validation. Reload it and try again.");
    }
    const link = snap.data().incidentLinks?.[id] || null;
    const stuck = "An earlier send of this report may have reached NERIS, but FORGE never heard back. FORGE support will check NERIS before it can be sent again. Don't enter it in the NERIS portal.";
    if (link?.unconfirmed) throw new NerisError("unconfirmed", stuck);
    if (link?.pending) {
      const age = at.getTime() - Date.parse(link.pending.at || "");
      if (age < PENDING_LEASE_MS) throw new NerisError("busy", "This report is already being sent to NERIS. Wait a moment, then reload it.");
      throw new NerisError("unconfirmed", stuck);
    }
    tx.set(ref, {
      incidentLinks: { [id]: { pending: { at: at.toISOString(), by, environment, source } } },
    }, { merge: true });
    return link;
  });
}

/** Ends a claim. `unconfirmed` ({ reason, ... }) blocks further sends until support checks NERIS. */
async function releaseIncidentClaim(db, departmentId, reportId, { unconfirmed = null, now = () => new Date() } = {}) {
  const at = now().toISOString();
  await connectionRef(db, departmentId).set({
    incidentLinks: {
      [String(reportId)]: {
        pending: FieldValue.delete(),
        ...(unconfirmed ? { unconfirmed: { ...unconfirmed, at } } : {}),
      },
    },
    updatedAt: at,
  }, { merge: true });
}

function hasIncidentHistory(connection) {
  return Object.values(connection?.incidentLinks || {}).some((link) => link?.nerisIncidentId || link?.pending || link?.unconfirmed);
}

async function removeConnection(db, departmentId) {
  const ref = connectionRef(db, departmentId);
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (!hasIncidentHistory(current)) { tx.delete(ref); return; }
    // Disconnect immediately, but retain canonical incident identities and in-flight
    // claims. Reconnecting the same entity must never create a duplicate incident.
    tx.set(ref, { nerisId: "", previousNerisId: current.nerisId || current.previousNerisId,
      status: "unchecked", incidentLinks: current.incidentLinks, connectionGeneration: randomUUID() });
  });
}

module.exports = {
  PENDING_LEASE_MS,
  STATUSES,
  checkConnection,
  claimIncidentSubmission,
  connectionRef,
  loadConnection,
  publicStatus,
  releaseIncidentClaim,
  removeConnection,
  saveIncidentLink,
  saveSyncResult,
  saveNerisId,
};
