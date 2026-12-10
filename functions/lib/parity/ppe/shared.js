/**
 * PPE & SCBA: paths, permissions, the caller check and the per-item action runner shared
 * by the gear, service-provider and SCBA callables.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");

const MODULE_KEY = "ppe";
const PERMISSIONS = Object.freeze({ view: "viewPpe", service: "servicePpe", manage: "managePpe" });
const ANY = [PERMISSIONS.view, PERMISSIONS.service, PERMISSIONS.manage];
const SERVICE = [PERMISSIONS.service, PERMISSIONS.manage];
const MANAGE = [PERMISSIONS.manage];
const AUDIT = "ppeAuditEvents";
const MAX_FILES = 30;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_EVENT_PHOTOS = 6;

const paths = {
  items: (d) => `departments/${d}/ppeItems`,
  events: (d) => `departments/${d}/ppeEvents`,
  settings: (d) => `departments/${d}/ppeSettings/config`,
  providers: (d) => `departments/${d}/ppeProviders`,
  workOrders: (d) => `departments/${d}/ppeWorkOrders`,
  scbaTests: (d) => `departments/${d}/scbaTests`,
  fitTests: (d) => `departments/${d}/scbaFitTests`,
  users: (d) => `departments/${d}/users`,
  fleetAssets: (d) => `departments/${d}/fleetAssets`,
  itemFiles: (d, itemId) => `parity/${d}/ppe/items/${itemId}/`,
  reportFiles: (d, uid) => `parity/${d}/ppe/reports/${uid}/`,
  workOrderFiles: (d, workOrderId) => `parity/${d}/ppe/workOrders/${workOrderId}/`,
};

function resolveCaller(db, request, anyOf, message = "You don't have permission to do that with PPE and SCBA.") {
  return common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf, message });
}

/** A logic rule broken → a failed-precondition the member can read. */
function ruleError(error) {
  if (error instanceof logic.PpeRuleError) return new HttpsError("failed-precondition", error.message);
  return error;
}

function audit(db, tx, caller, entry) {
  return common.auditEvent(db, tx, caller, AUDIT, entry);
}

async function readSettings(db, departmentId, tx = null) {
  const ref = db.doc(paths.settings(departmentId));
  const snap = tx ? await tx.get(ref) : await ref.get();
  return { ...logic.DEFAULT_SETTINGS, ...(snap.exists ? snap.data().intervals || {} : {}) };
}

/** The fields kept on an item from its due dates, for sorting and queries. */
function dueFields(item, settings) {
  const due = logic.computeDue(item, settings);
  return { due, nextDueDate: due.next || "" };
}

const optionalDate = (value, label) => common.cleanDate(value, label);

const optionalMoney = (value, label) => {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw new HttpsError("invalid-argument", `${label} must be a dollar amount of zero or more.`);
  return Math.round(n * 100) / 100;
};

function describeItem(item = {}) {
  const label = logic.CATEGORY_LABELS[item.category] || "Item";
  return `${label} ${item.itemNumber || item.id || ""}`.trim();
}

function describeAssignee(a = {}) {
  if (a.kind === "member") return a.personName || "a member";
  if (a.kind === "pool") return a.stationName ? `${a.stationName} pool` : "Pool";
  return "Unassigned";
}

/**
 * Check uploaded files: each path must sit in `prefix`, exist in the bucket, be under the
 * size limit and (for photos) be an image. Returns [{ path, name, contentType, size }].
 */
async function checkFiles(bucket, files, prefix, { imagesOnly = false, max = MAX_EVENT_PHOTOS } = {}) {
  const list = Array.isArray(files) ? files : [];
  if (!list.length) return [];
  if (list.length > max) throw new HttpsError("invalid-argument", `Attach at most ${max} files.`);
  if (!bucket) throw new HttpsError("failed-precondition", "File storage isn't available.");
  const out = [];
  for (const f of list) {
    const path = common.text(f?.path, 500);
    if (!path.startsWith(prefix) || path.includes("..") || path.length <= prefix.length) {
      throw new HttpsError("invalid-argument", "That file isn't in this record's folder.");
    }
    const file = bucket.file(path);
    const [exists] = await file.exists();
    if (!exists) throw new HttpsError("not-found", "An upload wasn't found. Try again.");
    const [meta] = await file.getMetadata();
    const size = Number(meta.size) || 0;
    if (size > MAX_FILE_BYTES) throw new HttpsError("invalid-argument", "Files must be under 25 MB.");
    const contentType = common.text(meta.contentType, 100);
    if (imagesOnly && !/^image\//.test(contentType)) throw new HttpsError("invalid-argument", "Photos must be images.");
    out.push({ path, name: common.text(f?.name, 160) || path.split("/").pop(), contentType, size });
  }
  return out;
}

function isAlreadyExists(error) {
  return error?.code === 6 || error?.code === "already-exists" || /ALREADY_EXISTS/.test(String(error?.message || ""));
}

/**
 * Run one action on one item, once per request id. `act(item, at, tx, settings)` returns
 * { update, event: { type, details }, summary, audit? }. The item (with its due dates
 * worked out again), its history event and the audit event are written in one
 * transaction; a retry with the same request id returns the first result.
 */
async function applyItemAction(db, caller, request, act, { itemId: givenItemId } = {}) {
  const requestId = common.cleanRequestId(request.data?.requestId);
  const itemId = givenItemId || common.cleanDocId(request.data?.itemId, "Gear item");
  const d = caller.departmentId;
  const ref = db.doc(`${paths.items(d)}/${itemId}`);
  const eventRef = db.doc(`${paths.events(d)}/E-${requestId}`);
  const replay = (snap) => {
    const event = snap.data();
    if (event.itemId !== itemId || event.actorUid !== caller.uid) {
      throw new HttpsError("already-exists", "That request id was already used for something else.");
    }
    return { itemId, eventId: snap.id, status: event.toStatus || "", replayed: true };
  };
  try {
    return await db.runTransaction(async (tx) => {
      const [snap, prior] = await Promise.all([tx.get(ref), tx.get(eventRef)]);
      if (prior.exists) return replay(prior);
      if (!snap.exists) throw new HttpsError("not-found", "That gear item wasn't found.");
      const item = { id: snap.id, ...snap.data() };
      const settings = await readSettings(db, d, tx);
      const at = common.nowIso();
      const result = await act(item, at, tx, settings);
      const next = { ...item, ...result.update };
      const statusChanged = result.update.status && result.update.status !== item.status;
      const update = {
        ...(statusChanged ? { statusSince: at, statusReason: "" } : {}),
        ...result.update,
        ...dueFields(next, settings),
        version: (item.version || 1) + 1,
        updatedAt: at,
        updatedBy: caller.uid,
      };
      tx.update(ref, update);
      const toStatus = update.status || item.status;
      tx.create(eventRef, {
        ...result.event.details,
        id: eventRef.id,
        itemId,
        itemNumber: item.itemNumber || "",
        category: item.category,
        requestId,
        type: result.event.type,
        fromStatus: item.status,
        toStatus,
        at,
        actorUid: caller.uid,
        actorName: caller.name,
      });
      audit(db, tx, caller, {
        action: `ppe.item.${result.event.type}`, recordType: "ppeItem", recordId: itemId,
        summary: `${describeItem(item)}: ${result.summary}`,
        details: result.audit || null,
      });
      return { itemId, eventId: eventRef.id, status: toStatus, replayed: false, ...(result.extra || {}) };
    });
  } catch (error) {
    // A retry that raced the first attempt: if the first one committed, return it.
    if (!(error instanceof HttpsError) && !(error instanceof logic.PpeRuleError)) {
      const after = await eventRef.get().catch(() => null);
      if (after?.exists) return replay(after);
    }
    throw ruleError(error);
  }
}

module.exports = {
  MODULE_KEY,
  PERMISSIONS,
  ANY,
  SERVICE,
  MANAGE,
  AUDIT,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_EVENT_PHOTOS,
  paths,
  resolveCaller,
  ruleError,
  audit,
  readSettings,
  dueFields,
  optionalDate,
  optionalMoney,
  describeItem,
  describeAssignee,
  checkFiles,
  isAlreadyExists,
  applyItemAction,
};
