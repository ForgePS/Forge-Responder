/**
 * State NEMSIS profiles (server only): what each state requires, versioned because states publish rule updates.
 * Loaded by FORGE staff (platform creators) in the owner console; never by departments.
 *
 *   platformNemsisStates/{stateCode}                     { stateCode, name, activeVersionId, activatedAt, ... }
 *   platformNemsisStates/{stateCode}/versions/{versionId}
 *     { versionId, stateCode, label, schemaVersion, deadlineDays, endpoints: { onboarding, production },
 *       schematron: [{ id, fileName, dataset, schemaVersion, title, hash, size, path }],
 *       stateDataSet: { fileName, hash, size, path, parsedPath, summary } | null, notes, createdAt, createdByUid }
 *   nemsisStateConfigs/{stateCode}   (readable by signed-in users; written on activation)
 *     { stateCode, name, versionId, schemaVersion, deadlineDays, requiredElements, emsCustomElements,
 *       demCustomElements, updatedAt }
 *
 * The files themselves (Schematron, the StateDataSet and its parsed agency and facility lists) can be large, so they
 * live in Cloud Storage under nemsisStates/{stateCode}/{versionId}/, which browsers can't write (storage.rules).
 * NEMSIS requires state Schematron to be loaded at runtime rather than built into the software: this is that loader.
 * None of these files hold patient data.
 */
const crypto = require("node:crypto");
const { compileSchematron } = require("./nemsis/schematron");
const { parseStateDataSet, stateDataSetSummary } = require("./nemsis/stateDataSet");
const { assertPublicHttpsUrl } = require("./safeOutboundUrl");

const STATE_CODE = /^\d{2}$/;
const MAX_SCHEMATRON_FILES = 10;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const DEFAULT_DEADLINE_DAYS = 14;

class StateProfileError extends Error {
  constructor(message, code = "invalid") {
    super(message);
    this.name = "StateProfileError";
    this.code = code;
  }
}

const sha256 = (text) => crypto.createHash("sha256").update(String(text)).digest("hex");
const safeName = (name, fallback) => String(name || fallback).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || fallback;

function normalizeStateCode(value) {
  const code = String(value ?? "").trim();
  if (!STATE_CODE.test(code)) throw new StateProfileError("Use the state's two-digit code (e.g. 28 for Mississippi).");
  return code;
}

function normalizeEndpoint(value, label) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  try {
    return assertPublicHttpsUrl(text, label).toString();
  } catch (error) {
    throw new StateProfileError(error.message);
  }
}

function versionIdFor(now) {
  return `v${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
}

/**
 * Check what an owner submitted and work out what to store. Pure apart from compiling the Schematron.
 * @param {object} input { stateCode, name, label, schemaVersion, deadlineDays, endpoints, notes,
 *   schematron: [{ fileName, text }], stateDataSet: { fileName, text } | null }
 */
function prepareProfileVersion(input = {}, { now = new Date() } = {}) {
  const stateCode = normalizeStateCode(input.stateCode);
  const versionId = versionIdFor(now);
  const files = Array.isArray(input.schematron) ? input.schematron : [];
  if (files.length > MAX_SCHEMATRON_FILES) throw new StateProfileError(`Load at most ${MAX_SCHEMATRON_FILES} Schematron files.`);
  const deadlineDays = Number(input.deadlineDays ?? DEFAULT_DEADLINE_DAYS);
  if (!Number.isInteger(deadlineDays) || deadlineDays < 1 || deadlineDays > 365) throw new StateProfileError("The submission deadline must be 1 to 365 days.");
  const schemaVersion = String(input.schemaVersion || "3.5.1").trim();
  // The sender builds every file from the bundled NEMSIS 3.5.1 schema and checks it with the 3.5.1 Schematron. A 3.5.0
  // state would need its own schema and check path (EPCR_STATUS.md row 3–4), so it is refused until then.
  assertSupportedSchemaVersion(schemaVersion);
  const endpoints = {
    onboarding: normalizeEndpoint(input.endpoints?.onboarding, "The onboarding (test) address"),
    production: normalizeEndpoint(input.endpoints?.production, "The production address"),
  };

  const base = `nemsisStates/${stateCode}/${versionId}`;
  const uploads = [];
  const schematron = files.map((file, i) => {
    const text = String(file?.text || "");
    if (!text.trim()) throw new StateProfileError(`Schematron file ${i + 1} is empty.`);
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new StateProfileError(`Schematron file ${i + 1} is larger than 8 MB.`);
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new StateProfileError(`Schematron file ${i + 1} can't contain a DOCTYPE.`);
    let compiled;
    try {
      compiled = compileSchematron(text);
    } catch {
      throw new StateProfileError(`${file.fileName || `Schematron file ${i + 1}`} couldn't be compiled. Check that it's an ISO Schematron file.`);
    }
    if (!compiled.dataset) throw new StateProfileError(`${file.fileName || `Schematron file ${i + 1}`} doesn't say whether it's for EMSDataSet or DEMDataSet (sch:schema/@id).`);
    const fileName = safeName(file.fileName, `schematron-${i + 1}.sch`);
    const path = `${base}/schematron/${i + 1}-${fileName}`;
    uploads.push({ path, text, contentType: "application/xml" });
    return {
      id: `state-${stateCode}-${i + 1}`,
      fileName,
      dataset: compiled.dataset,
      schemaVersion: compiled.schemaVersion || "",
      title: compiled.title || "",
      hash: compiled.hash,
      size: Buffer.byteLength(text),
      path,
    };
  });

  let stateDataSet = null;
  let parsed = null;
  if (input.stateDataSet?.text) {
    const text = String(input.stateDataSet.text);
    if (Buffer.byteLength(text) > MAX_FILE_BYTES * 4) throw new StateProfileError("The StateDataSet file is larger than 32 MB.");
    try {
      parsed = parseStateDataSet(text);
    } catch (error) {
      throw new StateProfileError(error.message);
    }
    if (parsed.state !== stateCode) throw new StateProfileError(`The StateDataSet is for state ${parsed.state}, not ${stateCode}.`);
    const path = `${base}/StateDataSet.xml`;
    const parsedPath = `${base}/stateDataSet.json`;
    uploads.push({ path, text, contentType: "application/xml" });
    uploads.push({ path: parsedPath, text: JSON.stringify(parsed), contentType: "application/json" });
    stateDataSet = {
      fileName: safeName(input.stateDataSet.fileName, "StateDataSet.xml"),
      hash: sha256(text),
      size: Buffer.byteLength(text),
      path,
      parsedPath,
      summary: stateDataSetSummary(parsed),
    };
  }

  const version = {
    versionId,
    stateCode,
    label: String(input.label || "").trim().slice(0, 120),
    schemaVersion,
    deadlineDays,
    endpoints,
    schematron,
    stateDataSet,
    notes: String(input.notes || "").trim().slice(0, 2000),
  };
  return { stateCode, name: String(input.name || "").trim().slice(0, 80), version, uploads };
}

/** Store a new (inactive) version. */
async function saveProfileVersion(db, bucket, input, { uid = "", now = new Date() } = {}) {
  const { stateCode, name, version, uploads } = prepareProfileVersion(input, { now });
  for (const file of uploads) {
    await bucket.file(file.path).save(file.text, { contentType: file.contentType, resumable: false });
  }
  const at = now.toISOString();
  const stateRef = db.doc(`platformNemsisStates/${stateCode}`);
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(stateRef)).data() || {};
    tx.set(stateRef.collection("versions").doc(version.versionId), { ...version, createdAt: at, createdByUid: uid });
    tx.set(stateRef, {
      stateCode,
      name: name || current.name || "",
      activeVersionId: current.activeVersionId || "",
      versionCount: Number(current.versionCount || 0) + 1,
      updatedAt: at,
    }, { merge: true });
  });
  return { ...version, createdAt: at, createdByUid: uid };
}

/** Make a version the one used for checks and submissions, and publish its form configuration. */
const SUPPORTED_SCHEMA_VERSION = "3.5.1";

/** Profiles stored before the 3.5.1-only rule may say 3.5.0: refuse them wherever they'd be used. */
function assertSupportedSchemaVersion(schemaVersion) {
  if (String(schemaVersion || "") !== SUPPORTED_SCHEMA_VERSION) {
    throw new StateProfileError("FORGE sends NEMSIS 3.5.1 only. States that take 3.5.0 aren't supported yet.", "unsupported-version");
  }
}

async function activateProfileVersion(db, stateCode, versionId, { uid = "", now = new Date() } = {}) {
  const code = normalizeStateCode(stateCode);
  const stateRef = db.doc(`platformNemsisStates/${code}`);
  const versionSnap = await stateRef.collection("versions").doc(String(versionId || "")).get();
  if (!versionSnap.exists) throw new StateProfileError("That profile version doesn't exist.", "not-found");
  const version = versionSnap.data();
  if (!version.endpoints?.onboarding && !version.endpoints?.production) {
    throw new StateProfileError("Add the state's onboarding or production web service address before turning this version on.");
  }
  assertSupportedSchemaVersion(version.schemaVersion);
  const at = now.toISOString();
  const stateSnap = await stateRef.get();
  const summary = version.stateDataSet?.summary || {};
  await stateRef.set({ activeVersionId: version.versionId, activatedAt: at, activatedByUid: uid, updatedAt: at }, { merge: true });
  await db.doc(`nemsisStateConfigs/${code}`).set({
    stateCode: code,
    name: stateSnap.data()?.name || "",
    versionId: version.versionId,
    schemaVersion: version.schemaVersion,
    deadlineDays: version.deadlineDays,
    requiredElements: summary.requiredElements || [],
    emsCustomElements: summary.emsCustomElements || [],
    demCustomElements: summary.demCustomElements || [],
    updatedAt: at,
  });
  return version;
}

async function listProfiles(db) {
  const states = await db.collection("platformNemsisStates").get();
  const out = [];
  for (const state of states.docs) {
    const versions = await state.ref.collection("versions").orderBy("createdAt", "desc").limit(20).get();
    out.push({
      ...state.data(),
      versions: versions.docs.map((v) => {
        const data = v.data();
        return {
          versionId: data.versionId,
          label: data.label,
          schemaVersion: data.schemaVersion,
          deadlineDays: data.deadlineDays,
          endpoints: data.endpoints,
          schematron: (data.schematron || []).map(({ id, fileName, dataset, schemaVersion, title, size }) => ({ id, fileName, dataset, schemaVersion, title, size })),
          stateDataSet: data.stateDataSet ? { fileName: data.stateDataSet.fileName, size: data.stateDataSet.size, summary: { ...data.stateDataSet.summary, requiredElements: undefined, emsCustomElements: undefined, demCustomElements: undefined, requiredElementCount: data.stateDataSet.summary.requiredElements.length, emsCustomElementCount: data.stateDataSet.summary.emsCustomElements.length, demCustomElementCount: data.stateDataSet.summary.demCustomElements.length } } : null,
          notes: data.notes,
          createdAt: data.createdAt,
        };
      }),
    });
  }
  return JSON.parse(JSON.stringify(out));
}

// Schematron texts per version, kept for the life of the instance (versions never change once stored).
const textCache = new Map();

/**
 * The active version of a state's profile with its Schematron texts, or null when the state has none.
 * @returns {Promise<null | { version: object, schematron: { id: string, text: string, dataset: string }[] }>}
 */
async function loadActiveProfile(db, bucket, stateCode) {
  if (!STATE_CODE.test(String(stateCode || ""))) return null;
  const state = await db.doc(`platformNemsisStates/${stateCode}`).get();
  const versionId = state.data()?.activeVersionId;
  if (!versionId) return null;
  const snap = await state.ref.collection("versions").doc(versionId).get();
  if (!snap.exists) return null;
  const version = snap.data();
  if (!textCache.has(versionId + stateCode)) {
    const schematron = [];
    for (const file of version.schematron || []) {
      const [buffer] = await bucket.file(file.path).download();
      const text = buffer.toString("utf8");
      if (sha256(text) !== file.hash) throw new StateProfileError(`State Schematron ${file.fileName} doesn't match what was loaded.`, "tampered");
      schematron.push({ id: file.id, text, dataset: file.dataset });
    }
    textCache.set(versionId + stateCode, schematron);
  }
  return { version, schematron: textCache.get(versionId + stateCode) };
}

/** extraSchematron for runPcrCheck: the active state profile's files for that dataset. */
function extraSchematronFrom(profile, dataset = "EMSDataSet") {
  return (profile?.schematron || []).filter((f) => f.dataset === dataset).map(({ id, text }) => ({ id, text }));
}

function clearProfileCache() {
  textCache.clear();
}

module.exports = {
  SUPPORTED_SCHEMA_VERSION,
  assertSupportedSchemaVersion,
  DEFAULT_DEADLINE_DAYS,
  StateProfileError,
  normalizeStateCode,
  prepareProfileVersion,
  saveProfileVersion,
  activateProfileVersion,
  listProfiles,
  loadActiveProfile,
  extraSchematronFrom,
  clearProfileCache,
};
