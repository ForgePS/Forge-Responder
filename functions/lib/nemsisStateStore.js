/**
 * A department's state NEMSIS connection (server only). Turned on by FORGE staff, never by the department
 * (decision D8 in the state plan): credentials are secrets, and a wrong endpoint would send PHI to the wrong place.
 *
 *   departments/{id}/integrations/nemsisState   closed to browsers (firestore.rules)
 *     { stateCode, environment: "onboarding"|"production", organization, secretName, secretVersion, usernameHint,
 *       operational, status: "unchecked"|"connected"|"bad_credentials"|"error", statusMessage, lastStatusCode,
 *       lastCheckedAt, limitKb, queuePaused, pausedReason, alert, demStatus, savedAt, savedByUid }
 *   departments/{id}/integrationStatus/nemsisState   read by the department's members: no secrets, no endpoint
 *   platformNemsisConnections/{departmentId}          the worker's list of departments to serve
 *
 * The user name and password live in Secret Manager (secretStore.js) as one JSON secret per department; the
 * organization value isn't secret and stays on the document.
 */
const { createNemsisWsClient, NemsisWsError } = require("./nemsisWsClient");
const { secretIdFor } = require("./secretStore");
const { targetKey } = require("./nemsisSubmissions");
const { loadActiveProfile, normalizeStateCode, DEFAULT_DEADLINE_DAYS, SUPPORTED_SCHEMA_VERSION } = require("./nemsisStateProfiles");

const ENVIRONMENTS = ["onboarding", "production"];

class StateConnectionError extends Error {
  constructor(message, code = "invalid") {
    super(message);
    this.name = "StateConnectionError";
    this.code = code;
  }
}

const connectionRef = (db, departmentId) => db.doc(`departments/${departmentId}/integrations/nemsisState`);
const mirrorRef = (db, departmentId) => db.doc(`departments/${departmentId}/integrationStatus/nemsisState`);
const indexRef = (db, departmentId) => db.doc(`platformNemsisConnections/${departmentId}`);

function maskUsername(username) {
  const text = String(username || "");
  return text.length <= 2 ? "••" : `${text.slice(0, 2)}${"•".repeat(Math.min(6, text.length - 2))}`;
}

function endpointFor(version, environment) {
  return String(version?.endpoints?.[environment] || "");
}

function allowedEndpoints(version) {
  return [version?.endpoints?.onboarding, version?.endpoints?.production].filter(Boolean);
}

/** What the department sees: no secret, no user name, no endpoint. */
function publicStatus(connection, { deadlineDays = DEFAULT_DEADLINE_DAYS, stateName = "" } = {}) {
  if (!connection) return { configured: false, operational: false, status: "not_set_up", deadlineDays };
  return {
    configured: true,
    stateCode: connection.stateCode,
    stateName,
    environment: connection.environment,
    operational: Boolean(connection.operational) && !connection.queuePaused,
    status: connection.status || "unchecked",
    statusMessage: connection.statusMessage || "",
    queuePaused: Boolean(connection.queuePaused),
    pausedReason: connection.pausedReason || "",
    lastCheckedAt: connection.lastCheckedAt || "",
    deadlineDays,
    dem: connection.demStatus ? {
      status: connection.demStatus.status || "",
      lastStatusCode: connection.demStatus.lastStatusCode ?? null,
      at: connection.demStatus.at || "",
    } : null,
    alert: connection.alert || null,
  };
}

/** Owner console view: public status plus the non-secret settings. */
function ownerStatus(connection, extra = {}) {
  const base = publicStatus(connection, extra);
  if (!connection) return base;
  return {
    ...base,
    organization: connection.organization || "",
    usernameHint: connection.usernameHint || "",
    limitKb: connection.limitKb ?? null,
    lastStatusCode: connection.lastStatusCode ?? null,
    savedAt: connection.savedAt || "",
  };
}

/** Write the connection, the department's status copy and the worker index together. */
async function writeConnection(db, departmentId, connection, { deadlineDays, stateName } = {}) {
  const batch = db.batch();
  batch.set(connectionRef(db, departmentId), connection);
  batch.set(mirrorRef(db, departmentId), { ...publicStatus(connection, { deadlineDays, stateName }), updatedAt: new Date().toISOString() });
  batch.set(indexRef(db, departmentId), {
    departmentId,
    stateCode: connection.stateCode,
    environment: connection.environment,
    operational: Boolean(connection.operational),
    queuePaused: Boolean(connection.queuePaused),
    updatedAt: new Date().toISOString(),
  });
  await batch.commit();
}

async function loadConnection(db, departmentId) {
  const snap = await connectionRef(db, departmentId).get();
  return snap.exists ? snap.data() : null;
}

async function profileFor(db, bucket, stateCode) {
  const profile = await loadActiveProfile(db, bucket, stateCode);
  if (!profile) throw new StateConnectionError("That state has no active NEMSIS profile yet. Load and turn on a profile first.", "no-profile");
  // An active version saved before the 3.5.1-only rule: never send with it.
  if (profile.version?.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    throw new StateConnectionError("The state's active profile is for NEMSIS 3.5.0, which FORGE doesn't send. Turn on a 3.5.1 profile version.", "unsupported-version");
  }
  return profile;
}

async function stateNameOf(db, stateCode) {
  return (await db.doc(`platformNemsisStates/${stateCode}`).get()).data()?.name || "";
}

/**
 * A web service client for the department, with its credentials read from the secret store.
 * @returns {Promise<{ connection, profile, client }>}
 */
async function connectionClient(db, bucket, departmentId, { secrets, clientFactory = createNemsisWsClient, connection: given = null } = {}) {
  const connection = given || await loadConnection(db, departmentId);
  if (!connection) throw new StateConnectionError("This department has no state NEMSIS connection.", "not-set-up");
  const profile = await profileFor(db, bucket, connection.stateCode);
  const endpoint = endpointFor(profile.version, connection.environment);
  if (!endpoint) throw new StateConnectionError(`The state profile has no ${connection.environment} address yet.`, "no-endpoint");
  let stored;
  try {
    stored = JSON.parse(await secrets.get(connection.secretName, connection.secretVersion || "latest"));
  } catch {
    throw new StateConnectionError("The saved state credentials couldn't be read. Save them again.", "no-secret");
  }
  const client = clientFactory({
    endpoint,
    allowedEndpoints: allowedEndpoints(profile.version),
    credentials: { username: stored.username, password: stored.password, organization: connection.organization },
    log: (entry) => console.info("nemsis-state", departmentId, JSON.stringify(entry)),
  });
  // Where this connection sends: each submission records it, so a later change never redirects an earlier send.
  const target = {
    stateCode: String(connection.stateCode || ""),
    environment: String(connection.environment || ""),
    key: targetKey({ stateCode: connection.stateCode, environment: connection.environment, endpoint, organization: connection.organization }),
  };
  return { connection, profile, client, target };
}

/** QueryLimit: a cheap credential and reachability check. Returns the fields to merge into the connection. */
async function probe(client) {
  try {
    const result = await client.queryLimit();
    const cls = result.classification.statusClass;
    if (cls === "accepted") return { status: "connected", statusMessage: "", lastStatusCode: result.statusCode, limitKb: result.limitKb > 0 ? result.limitKb : null };
    if (cls === "credential-error") return { status: "bad_credentials", statusMessage: result.classification.meaning, lastStatusCode: result.statusCode };
    return { status: "error", statusMessage: result.classification.meaning, lastStatusCode: result.statusCode };
  } catch (error) {
    const message = error instanceof NemsisWsError ? error.message : "Couldn't reach the state's server.";
    return { status: "error", statusMessage: message, lastStatusCode: null };
  }
}

/**
 * Save (or replace) a department's connection, store the credentials, and test them right away.
 * A blank password keeps the stored credentials (to change only the organization or environment).
 */
async function saveConnection(db, bucket, departmentId, input = {}, { uid = "", secrets, clientFactory, now = new Date() } = {}) {
  const stateCode = normalizeStateCode(input.stateCode);
  const environment = String(input.environment || "onboarding");
  if (!ENVIRONMENTS.includes(environment)) throw new StateConnectionError("Choose onboarding (test) or production.");
  const organization = String(input.organization || "").trim();
  if (!organization || organization.length > 100) throw new StateConnectionError("Enter the organization the state issued (up to 100 characters).");
  const username = String(input.username || "").trim();
  const password = String(input.password || "");
  const previous = await loadConnection(db, departmentId);
  const profile = await profileFor(db, bucket, stateCode);
  if (!endpointFor(profile.version, environment)) throw new StateConnectionError(`The state profile has no ${environment} address yet.`);

  let secretName = previous?.secretName || secretIdFor("nemsis-state", departmentId);
  let secretVersion = previous?.secretVersion || "";
  let usernameHint = previous?.usernameHint || "";
  if (password || username) {
    if (!username || username.length > 100) throw new StateConnectionError("Enter the state user name (up to 100 characters).");
    if (!password || password.length > 250) throw new StateConnectionError("Enter the state password (up to 250 characters).");
    const saved = await secrets.put(secretName, JSON.stringify({ username, password }));
    secretName = saved.name;
    secretVersion = saved.version;
    usernameHint = maskUsername(username);
  } else if (!previous?.secretVersion) {
    throw new StateConnectionError("Enter the state user name and password.");
  }

  const changedTarget = previous && (previous.stateCode !== stateCode || previous.environment !== environment);
  const draft = {
    ...(previous || {}),
    stateCode,
    environment,
    organization,
    secretName,
    secretVersion,
    usernameHint,
    // Moving to another state or environment always turns sending off until it is turned on again.
    operational: changedTarget ? false : Boolean(previous?.operational),
    savedAt: now.toISOString(),
    savedByUid: uid,
  };
  const { client } = await connectionClient(db, bucket, departmentId, { secrets, clientFactory, connection: draft });
  const result = await probe(client);
  const connection = {
    ...draft,
    ...result,
    lastCheckedAt: now.toISOString(),
    operational: draft.operational && result.status === "connected",
    queuePaused: result.status === "connected" ? false : Boolean(draft.queuePaused),
    pausedReason: result.status === "connected" ? "" : draft.pausedReason || "",
  };
  await writeConnection(db, departmentId, connection, { deadlineDays: profile.version.deadlineDays, stateName: await stateNameOf(db, stateCode) });
  return connection;
}

/** Re-test the stored credentials. A good answer lifts a pause caused by bad credentials. */
async function testConnection(db, bucket, departmentId, { secrets, clientFactory, now = new Date() } = {}) {
  const { connection, profile, client } = await connectionClient(db, bucket, departmentId, { secrets, clientFactory });
  const result = await probe(client);
  const ok = result.status === "connected";
  const next = {
    ...connection,
    ...result,
    lastCheckedAt: now.toISOString(),
    queuePaused: ok ? false : connection.queuePaused,
    pausedReason: ok ? "" : connection.pausedReason || "",
    alert: ok ? null : connection.alert || null,
  };
  await writeConnection(db, departmentId, next, { deadlineDays: profile.version.deadlineDays, stateName: await stateNameOf(db, connection.stateCode) });
  return next;
}

/** Turn sending on or off. On needs a connection that passed its last test; turning on queues the DEM file. */
async function setOperational(db, bucket, departmentId, on, { uid = "", now = new Date() } = {}) {
  const connection = await loadConnection(db, departmentId);
  if (!connection) throw new StateConnectionError("This department has no state NEMSIS connection.", "not-set-up");
  if (on && connection.status !== "connected") throw new StateConnectionError("Test the connection successfully before turning sending on.");
  const profile = await profileFor(db, bucket, connection.stateCode);
  const turningOn = on && !connection.operational;
  const next = {
    ...connection,
    operational: Boolean(on),
    operationalChangedAt: now.toISOString(),
    operationalChangedByUid: uid,
    ...(turningOn ? { demStatus: { ...(connection.demStatus || {}), status: "queued", at: now.toISOString(), trigger: "turned-on" } } : {}),
  };
  await writeConnection(db, departmentId, next, { deadlineDays: profile.version.deadlineDays, stateName: await stateNameOf(db, connection.stateCode) });
  return next;
}

/** Merge fields into the connection (worker updates), keeping the status copy and index in step. */
async function updateConnection(db, departmentId, patch, { deadlineDays, stateName } = {}) {
  const current = await loadConnection(db, departmentId);
  if (!current) return null;
  const next = { ...current, ...patch };
  await writeConnection(db, departmentId, next, { deadlineDays, stateName });
  return next;
}

/** Remove the connection and its stored credentials. Submission history on reports is kept. */
async function removeConnection(db, departmentId, { secrets } = {}) {
  const connection = await loadConnection(db, departmentId);
  if (connection?.secretName) await secrets.remove(connection.secretName);
  const batch = db.batch();
  batch.delete(connectionRef(db, departmentId));
  batch.set(mirrorRef(db, departmentId), { ...publicStatus(null), updatedAt: new Date().toISOString() });
  batch.delete(indexRef(db, departmentId));
  await batch.commit();
  return connection;
}

module.exports = {
  ENVIRONMENTS,
  StateConnectionError,
  publicStatus,
  ownerStatus,
  endpointFor,
  allowedEndpoints,
  loadConnection,
  connectionClient,
  saveConnection,
  testConnection,
  setOperational,
  updateConnection,
  removeConnection,
  maskUsername,
};
