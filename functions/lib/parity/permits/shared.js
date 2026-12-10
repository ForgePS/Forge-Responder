/**
 * Shared by the permit and plan review callables: who may do what, record numbers
 * from server-side counters, uploaded file checks and the history kept on each record.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");

const { text, nowIso } = common;
const MODULE_KEY = "inspections";

/** Permission sets. Members with editInspections may also process (docs/parity/PLAN.md). */
const KEYS = {
  permitView: ["viewPermits", "managePermits", "viewInspections", "editInspections"],
  permitProcess: ["managePermits", "editInspections"],
  permitConfig: ["managePermits", "manageInspectionConfig"],
  planView: ["viewPlanReviews", "reviewPlans", "viewInspections", "editInspections"],
  planReview: ["reviewPlans", "editInspections"],
  planConfig: ["reviewPlans", "manageInspectionConfig"],
};

const paths = {
  permitTypes: (d) => `departments/${d}/permitTypes`,
  permitRecords: (d) => `departments/${d}/permitRecords`,
  permitSettings: (d) => `departments/${d}/permitSettings/main`,
  permitCounters: (d) => `departments/${d}/permitCounters`,
  submittals: (d) => `departments/${d}/planReviewSubmittals`,
  cycles: (d) => `departments/${d}/planReviewCycles`,
  comments: (d) => `departments/${d}/planReviewComments`,
  planSettings: (d) => `departments/${d}/planReviewSettings/main`,
  planCounters: (d) => `departments/${d}/planReviewCounters`,
};
const AUDIT = { permits: "permitAuditEvents", planReviews: "planReviewAuditEvents" };

const MESSAGES = {
  permitProcess: "Processing permits needs the Manage permits or Edit inspections permission.",
  permitConfig: "Setting up permit types needs the Manage permits or Manage inspection settings permission.",
  planReview: "Reviewing plans needs the Review plans or Edit inspections permission.",
  planConfig: "Plan review settings need the Review plans or Manage inspection settings permission.",
};

function caller(db, request, set) {
  return common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: KEYS[set], message: MESSAGES[set] });
}

/** The department's time zone day ("today") for dates on permits and letters. */
function today(timeZone) {
  return logic.dayIn(new Date(), timeZone || "America/Chicago");
}

/**
 * Claim the next number of `kind` for this year inside the transaction. Reads the counter
 * (call before any write in the transaction) and returns { number, commit } where
 * commit() writes the counter's new value.
 */
async function claimNumber(tx, db, counterCollection, { kind, prefix, year, padding = 4 }) {
  const ref = db.collection(counterCollection).doc(logic.counterId(kind, year));
  const snap = await tx.get(ref);
  const sequence = logic.nextSequence(snap.data()?.value);
  return {
    number: logic.formatNumber(prefix, year, sequence, padding),
    commit: () => tx.set(ref, { kind, year, value: sequence, updatedAt: nowIso() }),
  };
}

/** One line of a record's own history (kept short; the audit collection has everything). */
function historyEntry(caller, action, note = "") {
  return { at: nowIso(), action, byUid: caller.uid, byName: caller.name, ...(note ? { note: text(note, 500) } : {}) };
}
const MAX_HISTORY = 200;
function withHistory(record, entry) {
  return [...(record.history || []), entry].slice(-MAX_HISTORY);
}

// ---------------------------------------------------------------- uploaded files

const FILE_RULES = {
  permits: { types: ["application/pdf", "image/jpeg", "image/png"], maxBytes: 25 * 1024 * 1024, label: "a PDF, JPEG or PNG under 25 MB" },
  planReviews: { types: ["application/pdf"], maxBytes: 100 * 1024 * 1024, label: "a PDF under 100 MB" },
};
const EXT = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

/** Storage path for a record's file: parity/<dept>/permits/<area>/<recordId>/<fileId>.<ext> */
function filePath(departmentId, area, recordId, fileId, ext) {
  return `parity/${departmentId}/permits/${area}/${recordId}/${fileId}.${ext}`;
}

/**
 * Check a file the browser uploaded (storage.rules let it write there) and describe it for
 * the record. Throws when it isn't there, wasn't uploaded by the caller, or isn't allowed.
 */
async function verifyUpload(bucket, caller, { area, recordId, file }) {
  const rules = FILE_RULES[area];
  const fileId = common.cleanDocId(file?.id, "File");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(fileId)) throw new HttpsError("invalid-argument", "File id is invalid.");
  const ext = text(file?.ext, 4).toLowerCase();
  if (!Object.values(EXT).includes(ext)) throw new HttpsError("invalid-argument", `Upload ${rules.label}.`);
  const path = filePath(caller.departmentId, area, recordId, fileId, ext);
  if (!bucket) throw new HttpsError("failed-precondition", "File storage isn't available.");
  let metadata;
  try {
    [metadata] = await bucket.file(path).getMetadata();
  } catch (error) {
    if (error?.code === 404 || /not found|No such object/i.test(String(error?.message))) {
      throw new HttpsError("not-found", "The upload wasn't found. Upload the file again.");
    }
    throw error;
  }
  const contentType = String(metadata.contentType || "");
  const size = Number(metadata.size || 0);
  if (!rules.types.includes(contentType) || EXT[contentType] !== ext || size <= 0 || size > rules.maxBytes) {
    throw new HttpsError("invalid-argument", `Upload ${rules.label}.`);
  }
  if (metadata.metadata?.uploadedBy && metadata.metadata.uploadedBy !== caller.uid) {
    throw new HttpsError("permission-denied", "That file was uploaded by someone else.");
  }
  const name = text(file?.name, 160).replace(/[\\/\r\n\t]/g, " ") || `${fileId}.${ext}`;
  return {
    id: fileId,
    name,
    path,
    contentType,
    size,
    uploadedAt: nowIso(),
    uploadedByUid: caller.uid,
    uploadedByName: caller.name,
  };
}

/** Delete a stored file; a file already gone is fine. */
async function deleteStored(bucket, path) {
  if (!bucket || !path) return;
  await bucket.file(path).delete().catch((error) => {
    if (!(error?.code === 404 || /not found|No such object/i.test(String(error?.message)))) throw error;
  });
}

/** A person's contact block (applicant, contractor). */
function cleanContact(input = {}, { requireName = false, label = "applicant" } = {}) {
  const contact = {
    name: text(input.name, 120),
    company: text(input.company, 160),
    phone: text(input.phone, 40),
    email: text(input.email, 160).toLowerCase(),
    address: text(input.address, 240),
  };
  if (requireName && !contact.name && !contact.company) {
    throw new HttpsError("invalid-argument", `Enter the ${label}'s name or company.`);
  }
  if (contact.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) {
    throw new HttpsError("invalid-argument", `The ${label}'s email address doesn't look right.`);
  }
  return contact;
}

/** The occupancy a record is linked to (read in the transaction), as a snapshot. */
async function readOccupancy(tx, db, departmentId, occupancyId) {
  if (!occupancyId) return null;
  const snap = await tx.get(db.doc(`departments/${departmentId}/occupancies/${occupancyId}`));
  if (!snap.exists) throw new HttpsError("not-found", "That occupancy wasn't found. Choose one from the Occupancies list.");
  const o = snap.data() || {};
  return {
    id: snap.id,
    name: text(o.name, 200),
    address: text(o.address, 240),
    city: text(o.city, 120),
    state: text(o.state, 40),
    zip: text(o.zip, 20),
    occupancyType: text(o.occupancyType || o.type, 80),
  };
}

function fullAddress(occupancy, fallback = "") {
  if (!occupancy) return text(fallback, 300);
  const cityLine = [occupancy.city, [occupancy.state, occupancy.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [occupancy.address, cityLine].filter(Boolean).join(", ") || text(fallback, 300);
}

/** A list of short strings (conditions), cleaned. */
function cleanLines(values, { max = 30, maxLength = 500, label = "conditions" } = {}) {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) throw new HttpsError("invalid-argument", `List the ${label} one per line.`);
  const lines = values.map((v) => text(v, maxLength)).filter(Boolean);
  if (lines.length > max) throw new HttpsError("invalid-argument", `List at most ${max} ${label}.`);
  return lines;
}

module.exports = {
  MODULE_KEY,
  KEYS,
  paths,
  AUDIT,
  caller,
  today,
  claimNumber,
  historyEntry,
  withHistory,
  FILE_RULES,
  filePath,
  verifyUpload,
  deleteStored,
  cleanContact,
  readOccupancy,
  fullAddress,
  cleanLines,
};
