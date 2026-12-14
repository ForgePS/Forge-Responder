/**
 * PPE & SCBA: gear items and their lifecycle (NFPA 1850).
 *
 * Data (under departments/{departmentId}/, written by these Cloud Functions only):
 *   ppeItems/{itemId}       one piece of gear or SCBA component: what it is, who or which
 *                           station pool has it, status, last care dates, due dates, files
 *   ppeEvents/{eventId}     its history (append-only): registration, edits, assignments,
 *                           inspections, cleanings, repairs, alterations, contamination,
 *                           status changes, retirement, files, SCBA tests
 *   ppeSettings/config      the department's intervals (defaults are the NFPA maximums)
 *   ppeAuditEvents/{id}     the audit trail
 *
 * Every action is one transaction: the item (with its due dates worked out again by
 * logic.computeDue), its history event and the audit event. The browser sends a request
 * id per action; the event id comes from it, so a retried request acts once.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const { loadPersonnelItems } = require("../../personnel");
const logic = require("./logic");
const reminderLogic = require("./reminderLogic");
const {
  ANY, SERVICE, MANAGE, MAX_FILES, paths, resolveCaller, ruleError, audit, readSettings, dueFields,
  optionalDate, optionalMoney, describeItem, describeAssignee, checkFiles, applyItemAction,
} = require("./shared");

const { text, nowIso, cleanDocId, cleanRequestId } = common;
const EMPTY_ASSIGNEE = Object.freeze({ kind: "", personId: "", personName: "", uid: "", stationName: "" });
const MAX_RECOMPUTE = 5000;

// ---------------------------------------------------------------- people

function personName(person = {}) {
  return text(person.name || [person.firstName, person.lastName].filter(Boolean).join(" ") || person.id, 120);
}

/** A personnel record in this department, with the member account linked to it (if any). */
async function resolvePerson(db, departmentId, personId) {
  const id = text(personId, 120);
  if (!id) throw new HttpsError("invalid-argument", "Choose a member.");
  const people = await loadPersonnelItems(db, departmentId);
  const person = people.find((p) => String(p?.id || "") === id);
  if (!person) throw new HttpsError("not-found", "That member isn't in Personnel.");
  const linked = await db.collection(paths.users(departmentId)).where("personnelId", "==", id).limit(1).get();
  return { personId: id, personName: personName(person), uid: linked.empty ? "" : linked.docs[0].id };
}

/** Who or where gear goes: a member (by personnel record), a station pool, or nobody. */
async function resolveAssignee(db, departmentId, input = {}) {
  const kind = text(input.kind, 10);
  if (kind === "member") return { ...EMPTY_ASSIGNEE, kind, ...(await resolvePerson(db, departmentId, input.personId)) };
  if (kind === "pool") {
    const stationName = text(input.stationName, 120);
    if (!stationName) throw new HttpsError("invalid-argument", "Choose the station whose pool it goes to.");
    return { ...EMPTY_ASSIGNEE, kind, stationName };
  }
  if (!kind) return { ...EMPTY_ASSIGNEE };
  throw new HttpsError("invalid-argument", "Assign gear to a member or a station pool.");
}

const assigneeFields = (a) => ({ assignee: a, assigneePersonId: a.personId || "", assigneeUid: a.uid || "" });

function sameAssignee(a = {}, b = {}) {
  return (a.kind || "") === (b.kind || "") && (a.personId || "") === (b.personId || "") && (a.stationName || "") === (b.stationName || "");
}

// ---------------------------------------------------------------- settings

/**
 * Intervals and/or reminder settings. Sending only `reminders` leaves the intervals (and
 * every item's due dates) alone; sending `intervals` recomputes every item's due dates.
 */
async function saveSettings(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const hasIntervals = request.data?.intervals !== undefined && request.data?.intervals !== null;
  const hasReminders = request.data?.reminders !== undefined && request.data?.reminders !== null;
  if (!hasIntervals && !hasReminders) throw new HttpsError("invalid-argument", "Nothing to save.");
  let cleanIntervals = null;
  let cleanReminders = null;
  try {
    if (hasIntervals) cleanIntervals = logic.cleanSettings(request.data.intervals || {});
    if (hasReminders) cleanReminders = reminderLogic.cleanReminderSettings(request.data.reminders || {});
  } catch (error) {
    if (error instanceof reminderLogic.ReminderSettingsError) throw new HttpsError("invalid-argument", error.message);
    throw ruleError(error);
  }
  const d = caller.departmentId;
  const ref = db.doc(paths.settings(d));
  const at = nowIso();
  const saved = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const stored = snap.exists ? snap.data() : {};
    const before = stored.intervals || {};
    const intervals = cleanIntervals || { ...logic.DEFAULT_SETTINGS, ...before };
    const reminders = cleanReminders || reminderLogic.readReminderSettings(stored.reminders);
    const changed = cleanIntervals ? Object.keys(intervals).filter((k) => intervals[k] !== (before[k] ?? logic.DEFAULT_SETTINGS[k])) : [];
    const parts = changed.map((k) => `${logic.SETTING_LABELS[k]} to ${intervals[k]}`);
    if (cleanReminders) {
      const prior = reminderLogic.readReminderSettings(stored.reminders);
      if (prior.enabled !== reminders.enabled) parts.push(`reminders ${reminders.enabled ? "on" : "off"}`);
      if (prior.leadDays !== reminders.leadDays) parts.push(`reminder lead time to ${reminders.leadDays} days`);
      if (prior.recipients.join(",") !== reminders.recipients.join(",")) {
        parts.push(reminders.recipients.length ? `digest recipients to ${reminders.recipients.length} address${reminders.recipients.length === 1 ? "" : "es"}` : "digest recipients to PPE managers");
      }
    }
    tx.set(ref, { id: "config", intervals, reminders, updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name });
    audit(db, tx, caller, {
      action: "ppe.settings.saved", recordType: "ppeSettings", recordId: "config",
      summary: parts.length ? `Changed ${parts.join("; ")}` : "Saved settings (no change)",
    });
    return { intervals, reminders };
  });
  if (!cleanIntervals) return { ...saved, itemsUpdated: 0 };
  // Every item's due dates follow the new intervals.
  const { intervals } = saved;
  const items = await db.collection(paths.items(d)).limit(MAX_RECOMPUTE).get();
  let batch = db.batch();
  let pending = 0;
  let updated = 0;
  for (const doc of items.docs) {
    const item = { id: doc.id, ...doc.data() };
    const fields = dueFields(item, intervals);
    if (JSON.stringify(fields.due) === JSON.stringify(item.due || null)) continue;
    batch.update(doc.ref, fields);
    pending += 1;
    updated += 1;
    if (pending >= 400) { await batch.commit(); batch = db.batch(); pending = 0; }
  }
  if (pending) await batch.commit();
  return { ...saved, itemsUpdated: updated };
}

// ---------------------------------------------------------------- register / edit

function cleanDetails(input = {}) {
  const category = text(input.category, 30);
  if (!logic.CATEGORIES.includes(category)) throw new HttpsError("invalid-argument", "Choose the kind of gear.");
  const serialNumber = text(input.serialNumber, 80);
  const itemNumber = text(input.itemNumber, 60) || serialNumber;
  if (!itemNumber) throw new HttpsError("invalid-argument", "Give the gear an ID number or a serial number.");
  const cylinderType = category === "scba_cylinder" ? text(input.cylinderType, 20) : "";
  if (category === "scba_cylinder" && !logic.CYLINDER_TYPES.includes(cylinderType)) {
    throw new HttpsError("invalid-argument", "Choose the cylinder type (composite, aluminum or steel).");
  }
  const details = {
    itemNumber,
    category,
    manufacturer: text(input.manufacturer, 120),
    model: text(input.model, 120),
    serialNumber,
    size: text(input.size, 40),
    color: text(input.color, 40),
    manufactureDate: optionalDate(input.manufactureDate, "Manufacture date"),
    inServiceDate: optionalDate(input.inServiceDate, "In-service date"),
    purchaseDate: optionalDate(input.purchaseDate, "Purchase date"),
    purchaseCost: optionalMoney(input.purchaseCost, "Purchase cost"),
    nfpaEdition: text(input.nfpaEdition, 40),
    cylinderType,
    cylinderCapacity: category === "scba_cylinder" ? text(input.cylinderCapacity, 40) : "",
    notes: text(input.notes, 2000),
  };
  const today = logic.isoDate();
  if (details.manufactureDate && details.manufactureDate > today) throw new HttpsError("invalid-argument", "Manufacture date can't be in the future.");
  if (details.manufactureDate && details.inServiceDate && details.inServiceDate < details.manufactureDate) {
    throw new HttpsError("invalid-argument", "In-service date can't be before the manufacture date.");
  }
  return details;
}

async function assertUniqueNumber(db, tx, departmentId, itemNumberKey, itemId) {
  if (!itemNumberKey) return;
  const clash = await tx.get(db.collection(paths.items(departmentId)).where("itemNumberKey", "==", itemNumberKey).limit(2));
  if (clash.docs.some((doc) => doc.id !== itemId)) throw new HttpsError("already-exists", "Another gear item already has that ID number.");
}

/**
 * A new item as stored: its details, lookup keys, assignment, status and care dates, with
 * its due dates worked out. `extra` (status, last care dates, import tag) overrides the defaults.
 */
function newItemRecord({ itemId, details, assignee, at, caller, settings, extra = {} }) {
  const record = {
    id: itemId,
    ...details,
    itemNumberKey: logic.lookupKey(details.itemNumber),
    serialKey: logic.lookupKey(details.serialNumber),
    ...assigneeFields(assignee || EMPTY_ASSIGNEE),
    status: "in_service",
    statusReason: "",
    statusSince: at,
    last: {},
    contaminatedAt: "",
    contamination: null,
    openProblem: null,
    seat: null,
    seatKey: "",
    workOrderId: "",
    workOrder: null,
    retiredAt: "",
    retirementReason: "",
    photos: [],
    documents: [],
    version: 1,
    createdAt: at,
    createdBy: caller.uid,
    createdByName: caller.name,
    updatedAt: at,
    updatedBy: caller.uid,
    ...extra,
  };
  Object.assign(record, dueFields(record, settings));
  return record;
}

async function saveItem(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const input = request.data?.item || {};
  const details = cleanDetails(input);
  const requestId = cleanRequestId(request.data?.requestId);
  const existingId = input.id ? cleanDocId(input.id, "Gear item") : "";
  const itemId = existingId || `G-${requestId}`;
  const d = caller.departmentId;
  const ref = db.doc(`${paths.items(d)}/${itemId}`);
  const eventRef = db.doc(`${paths.events(d)}/E-${requestId}`);
  const keys = { itemNumberKey: logic.lookupKey(details.itemNumber), serialKey: logic.lookupKey(details.serialNumber) };
  // A new item may start out assigned; resolve the person before the transaction.
  const assignee = existingId ? null : await resolveAssignee(db, d, input.assignee || {});

  return db.runTransaction(async (tx) => {
    const [snap, prior] = await Promise.all([tx.get(ref), tx.get(eventRef)]);
    if (prior.exists) {
      if (prior.data().itemId !== itemId || prior.data().actorUid !== caller.uid) throw new HttpsError("already-exists", "That request id was already used for something else.");
      return { itemId, replayed: true };
    }
    if (existingId && !snap.exists) throw new HttpsError("not-found", "That gear item wasn't found.");
    if (!existingId && snap.exists) throw new HttpsError("already-exists", "That request id was already used for something else.");
    await assertUniqueNumber(db, tx, d, keys.itemNumberKey, itemId);
    const settings = await readSettings(db, d, tx);
    const at = nowIso();
    const before = snap.exists ? { id: itemId, ...snap.data() } : null;
    if (before) {
      if (before.category !== details.category && (before.seat?.fleetAssetId || before.workOrderId)) {
        throw new HttpsError("failed-precondition", "Clear its seat or work order before changing what kind of gear it is.");
      }
      const next = { ...before, ...details };
      const changed = Object.keys(details).filter((k) => JSON.stringify(details[k]) !== JSON.stringify(before[k] ?? (typeof details[k] === "string" ? "" : null)));
      tx.update(ref, { ...details, ...keys, ...dueFields(next, settings), version: (before.version || 1) + 1, updatedAt: at, updatedBy: caller.uid });
      tx.create(eventRef, {
        id: eventRef.id, itemId, itemNumber: details.itemNumber, category: details.category, requestId, type: "updated",
        fromStatus: before.status, toStatus: before.status, at, actorUid: caller.uid, actorName: caller.name, changedFields: changed,
      });
      audit(db, tx, caller, {
        action: "ppe.item.updated", recordType: "ppeItem", recordId: itemId,
        summary: `Updated ${describeItem({ ...details, id: itemId })}${changed.length ? `: ${changed.join(", ")}` : ""}`,
        details: { before: Object.fromEntries(changed.map((k) => [k, before[k] ?? null])), after: Object.fromEntries(changed.map((k) => [k, details[k]])) },
      });
      return { itemId, replayed: false };
    }
    const record = newItemRecord({ itemId, details, assignee, at, caller, settings });
    tx.create(ref, record);
    tx.create(eventRef, {
      id: eventRef.id, itemId, itemNumber: details.itemNumber, category: details.category, requestId, type: "registered",
      fromStatus: "", toStatus: "in_service", at, actorUid: caller.uid, actorName: caller.name, to: assignee,
    });
    audit(db, tx, caller, {
      action: "ppe.item.registered", recordType: "ppeItem", recordId: itemId,
      summary: `Registered ${describeItem(record)} (${describeAssignee(assignee)})`,
    });
    return { itemId, replayed: false };
  });
}

// ---------------------------------------------------------------- assign

async function assignItem(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const to = await resolveAssignee(db, caller.departmentId, request.data?.to || {});
  const note = text(request.data?.note, 300);
  return applyItemAction(db, caller, request, async (item) => {
    if (item.status === "retired") throw new HttpsError("failed-precondition", "Retired gear can't be assigned.");
    const from = item.assignee || EMPTY_ASSIGNEE;
    if (sameAssignee(from, to)) throw new HttpsError("failed-precondition", `It's already with ${describeAssignee(to)}.`);
    return {
      update: assigneeFields(to),
      event: { type: "assigned", details: { from, to, note } },
      summary: `${describeAssignee(from)} → ${describeAssignee(to)}${note ? ` (${note})` : ""}`,
      audit: { from, to },
    };
  });
}

// ---------------------------------------------------------------- care and maintenance

/** Who did the work: in-house, or a service provider from the directory (name and ISP status copied from it). */
async function resolvePerformer(db, tx, departmentId, input = {}) {
  if (text(input.kind, 20) !== "provider") return { kind: "in_house", providerId: "", providerName: "", verifiedIsp: false, technician: text(input.technician, 120) };
  const providerId = cleanDocId(input.providerId, "Service provider");
  const snap = await tx.get(db.doc(`${paths.providers(departmentId)}/${providerId}`));
  if (!snap.exists) throw new HttpsError("not-found", "That service provider wasn't found.");
  const p = snap.data();
  return { kind: "provider", providerId, providerName: p.name, verifiedIsp: p.verifiedIsp === true, technician: text(input.technician, 120) };
}

function checkPerformedOn(value) {
  const on = optionalDate(value, "Date done") || logic.isoDate();
  if (on > logic.isoDate()) throw new HttpsError("invalid-argument", "The date done can't be in the future.");
  return on;
}

async function recordService(db, request, bucket) {
  const caller = await resolveCaller(db, request, SERVICE);
  const type = text(request.data?.type, 30);
  if (!logic.SERVICE_TYPES.includes(type)) throw new HttpsError("invalid-argument", "Choose what was done.");
  const isInspection = logic.INSPECTION_TYPES.includes(type);
  const result = isInspection ? text(request.data?.result, 10) : "";
  if (isInspection && !["pass", "fail"].includes(result)) throw new HttpsError("invalid-argument", "Choose pass or fail.");
  const findings = text(request.data?.findings, 2000);
  if (result === "fail" && !findings) throw new HttpsError("invalid-argument", "Say what failed.");
  if (["repair", "alteration"].includes(type) && !findings) throw new HttpsError("invalid-argument", `Describe the ${type}.`);
  const performedOn = checkPerformedOn(request.data?.performedOn);
  const cost = optionalMoney(request.data?.cost, "Cost");
  const returnToService = request.data?.returnToService === true;
  const itemId = cleanDocId(request.data?.itemId, "Gear item");
  const photos = await checkFiles(bucket, request.data?.photos, paths.itemFiles(caller.departmentId, itemId), { imagesOnly: true });

  return applyItemAction(db, caller, request, async (item, at, tx) => {
    if (item.workOrderId) throw new HttpsError("failed-precondition", "It's out on a work order. Record the work when it comes back.");
    const performedBy = await resolvePerformer(db, tx, caller.departmentId, request.data?.performedBy || {});
    const update = logic.applyService(item, { type, result, performedOn, findings, returnToService });
    const label = logic.SERVICE_LABELS[type];
    return {
      update,
      event: { type, details: { result, findings, performedOn, performedBy, cost, returnToService, photos } },
      summary: `${label}${result ? (result === "pass" ? " passed" : " failed") : ""} on ${performedOn}${performedBy.providerName ? ` by ${performedBy.providerName}` : ""}${findings ? `: ${findings}` : ""}`,
    };
  }, { itemId });
}

/** Contamination step, shared by staff and the member's own report. */
function contaminateAct({ incidentNumber, exposureId, occurredOn, description, photos, reportedBy }) {
  return async (item, at) => {
    if (item.status === "retired") throw new HttpsError("failed-precondition", "Retired gear can't be reported.");
    const entry = { incidentNumber, exposureId, occurredOn, description, reportedAt: at, reportedBy };
    const prior = item.contamination?.reports || [];
    const contaminatedAt = item.contaminatedAt && item.contaminatedAt < occurredOn ? item.contaminatedAt : occurredOn;
    return {
      update: {
        status: item.status === "out_for_service" && item.workOrderId ? item.status : "contaminated",
        contaminatedAt,
        contamination: { incidentNumber, exposureId, occurredOn: contaminatedAt, reports: [...prior, entry].slice(-10) },
        ...(item.status === "in_service" ? { statusSince: at, statusReason: "Contaminated" } : {}),
      },
      event: { type: "contaminated", details: { incidentNumber, exposureId, occurredOn, description, photos } },
      summary: `contaminated${incidentNumber ? ` at incident ${incidentNumber}` : ""}${exposureId ? ` (exposure ${exposureId})` : ""} on ${occurredOn}; advanced cleaning due`,
    };
  };
}

function cleanContamination(data = {}) {
  const incidentNumber = text(data.incidentNumber, 60);
  const exposureId = data.exposureId ? cleanDocId(data.exposureId, "Exposure record") : "";
  if (!incidentNumber && !exposureId) throw new HttpsError("invalid-argument", "Give the incident number.");
  const occurredOn = checkPerformedOn(data.occurredOn);
  return { incidentNumber, exposureId, occurredOn, description: text(data.description, 1000) };
}

async function reportContamination(db, request, bucket) {
  const caller = await resolveCaller(db, request, SERVICE);
  const fields = cleanContamination(request.data || {});
  const itemId = cleanDocId(request.data?.itemId, "Gear item");
  const photos = await checkFiles(bucket, request.data?.photos, paths.itemFiles(caller.departmentId, itemId), { imagesOnly: true });
  return applyItemAction(db, caller, request, contaminateAct({ ...fields, photos, reportedBy: { uid: caller.uid, name: caller.name } }), { itemId });
}

function problemAct({ description, unsafe, photos, reportedBy }) {
  return async (item, at) => {
    if (item.status === "retired") throw new HttpsError("failed-precondition", "Retired gear can't be reported.");
    const update = { openProblem: { kind: "damage", description, at: logic.isoDate(new Date(at)), reportedBy } };
    if (unsafe && item.status === "in_service") Object.assign(update, { status: "out_for_service", statusSince: at, statusReason: description });
    return {
      update,
      event: { type: "damage_reported", details: { description, unsafe, photos } },
      summary: `damage reported: ${description}${update.status ? " (taken out of service)" : ""}`,
    };
  };
}

async function reportProblem(db, request, bucket) {
  const caller = await resolveCaller(db, request, SERVICE);
  const description = text(request.data?.description, 1000);
  if (!description) throw new HttpsError("invalid-argument", "Describe the damage.");
  const itemId = cleanDocId(request.data?.itemId, "Gear item");
  const photos = await checkFiles(bucket, request.data?.photos, paths.itemFiles(caller.departmentId, itemId), { imagesOnly: true });
  return applyItemAction(db, caller, request, problemAct({ description, unsafe: request.data?.unsafe === true, photos, reportedBy: { uid: caller.uid, name: caller.name } }), { itemId });
}

// ---------------------------------------------------------------- status and retirement

async function setStatus(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const to = text(request.data?.status, 30);
  const reason = text(request.data?.reason, 500);
  return applyItemAction(db, caller, request, async (item, at) => {
    try {
      logic.assertStatusChange(item.status, to);
    } catch (error) {
      throw ruleError(error);
    }
    if (item.workOrderId) throw new HttpsError("failed-precondition", "It's out on a work order. Record its return first.");
    if (to !== "in_service" && !reason) throw new HttpsError("invalid-argument", "Give a reason.");
    if (item.status === "retired" && !reason) throw new HttpsError("invalid-argument", "Give a reason for bringing retired gear back.");
    const update = { status: to, statusSince: at, statusReason: reason };
    if (to === "in_service") update.openProblem = null;
    if (to === "retired") {
      Object.assign(update, { retiredAt: at, retirementReason: reason, seat: null, seatKey: "", ...assigneeFields({ ...EMPTY_ASSIGNEE }) });
    }
    if (item.status === "retired") Object.assign(update, { retiredAt: "", retirementReason: "" });
    return {
      update,
      event: { type: to === "retired" ? "retired" : item.status === "retired" ? "reinstated" : "status_changed", details: { reason } },
      summary: `${logic.STATUS_LABELS[item.status]} → ${logic.STATUS_LABELS[to]}${reason ? ` (${reason})` : ""}`,
    };
  });
}

// ---------------------------------------------------------------- photos and documents

/** The browser uploads to parity/{d}/ppe/items/{itemId}/... (storage.rules), then lists the file here. */
async function addFile(db, request, bucket) {
  const caller = await resolveCaller(db, request, SERVICE);
  const kind = request.data?.kind === "photo" ? "photo" : "document";
  const itemId = cleanDocId(request.data?.itemId, "Gear item");
  const [file] = await checkFiles(bucket, [{ path: request.data?.path, name: request.data?.name }], paths.itemFiles(caller.departmentId, itemId), { imagesOnly: kind === "photo", max: 1 });
  if (!file) throw new HttpsError("invalid-argument", "Choose a file.");
  return applyItemAction(db, caller, request, async (item) => {
    const field = kind === "photo" ? "photos" : "documents";
    const list = Array.isArray(item[field]) ? item[field] : [];
    if (list.some((f) => f.path === file.path)) throw new HttpsError("already-exists", "That file is already listed.");
    if (list.length >= MAX_FILES) throw new HttpsError("failed-precondition", `Keep at most ${MAX_FILES} ${field} per item.`);
    return {
      update: { [field]: [...list, { ...file, addedAt: nowIso(), addedBy: caller.uid, addedByName: caller.name }] },
      event: { type: "file_added", details: { kind, name: file.name } },
      summary: `added ${kind} ${file.name}`,
    };
  }, { itemId });
}

async function removeFile(db, request, bucket) {
  const caller = await resolveCaller(db, request, MANAGE);
  const path = text(request.data?.path, 500);
  const result = await applyItemAction(db, caller, request, async (item) => {
    const field = (item.photos || []).some((f) => f.path === path) ? "photos" : "documents";
    const entry = (item[field] || []).find((f) => f.path === path);
    if (!entry) throw new HttpsError("not-found", "That file isn't listed on this item.");
    return {
      update: { [field]: item[field].filter((f) => f.path !== path) },
      event: { type: "file_removed", details: { kind: field === "photos" ? "photo" : "document", name: entry.name } },
      summary: `removed ${entry.name}`,
    };
  });
  if (!result.replayed && bucket) await bucket.file(path).delete().catch(() => null);
  return result;
}

// ---------------------------------------------------------------- the member's own gear (Employee Portal)

/** The caller's personnel record id: from their membership, else their verified email in Personnel. */
async function callerPersonId(db, caller, request) {
  const member = (await db.doc(`${paths.users(caller.departmentId)}/${caller.uid}`).get()).data() || {};
  if (member.personnelId) return String(member.personnelId);
  const email = String(request.auth?.token?.email || "").trim().toLowerCase();
  if (!email || request.auth?.token?.email_verified !== true) return "";
  const matches = (await loadPersonnelItems(db, caller.departmentId)).filter((p) => String(p?.email || "").trim().toLowerCase() === email);
  return matches.length === 1 ? String(matches[0].id) : "";
}

const PORTAL_FIELDS = [
  "id", "itemNumber", "category", "manufacturer", "model", "serialNumber", "size", "manufactureDate", "inServiceDate",
  "status", "statusReason", "due", "nextDueDate", "last", "contaminatedAt", "openProblem", "seat", "cylinderType",
];

async function myItems(db, caller, personId) {
  const col = db.collection(paths.items(caller.departmentId));
  const [byPerson, byUid] = await Promise.all([
    personId ? col.where("assigneePersonId", "==", personId).get() : null,
    col.where("assigneeUid", "==", caller.uid).get(),
  ]);
  const map = new Map();
  for (const doc of [...(byPerson?.docs || []), ...byUid.docs]) map.set(doc.id, { id: doc.id, ...doc.data() });
  return [...map.values()];
}

async function myGear(db, request) {
  const caller = await resolveCaller(db, request, []);
  const personId = await callerPersonId(db, caller, request);
  const [items, settings, fits] = await Promise.all([
    myItems(db, caller, personId),
    readSettings(db, caller.departmentId),
    personId ? db.collection(paths.fitTests(caller.departmentId)).where("personId", "==", personId).get() : null,
  ]);
  const fitTests = (fits?.docs || []).map((doc) => doc.data())
    .sort((a, b) => `${b.testedOn}|${b.createdAt}`.localeCompare(`${a.testedOn}|${a.createdAt}`))
    .slice(0, 10)
    .map((t) => ({ id: t.id, testedOn: t.testedOn, result: t.result, method: t.method, facepiece: t.facepiece, nextDue: t.nextDue || "" }));
  return {
    linked: Boolean(personId),
    settings: { dueSoonDays: settings.dueSoonDays, retirementSoonDays: settings.retirementSoonDays },
    items: items.filter((i) => i.status !== "retired")
      .map((i) => Object.fromEntries(PORTAL_FIELDS.map((k) => [k, i[k] ?? null])))
      .sort((a, b) => String(a.category).localeCompare(String(b.category)) || String(a.itemNumber).localeCompare(String(b.itemNumber))),
    fitTests,
  };
}

/** A member reports damage or contamination on gear assigned to them. */
async function reportMyGear(db, request, bucket) {
  const caller = await resolveCaller(db, request, []);
  const itemId = cleanDocId(request.data?.itemId, "Gear item");
  const kind = text(request.data?.kind, 20);
  if (!["damage", "contamination"].includes(kind)) throw new HttpsError("invalid-argument", "Choose damage or contamination.");
  const personId = await callerPersonId(db, caller, request);
  const photos = await checkFiles(bucket, request.data?.photos, paths.reportFiles(caller.departmentId, caller.uid), { imagesOnly: true });
  const reportedBy = { uid: caller.uid, name: caller.name, self: true };
  let act;
  if (kind === "contamination") {
    act = contaminateAct({ ...cleanContamination(request.data || {}), photos, reportedBy });
  } else {
    const description = text(request.data?.description, 1000);
    if (!description) throw new HttpsError("invalid-argument", "Describe the damage.");
    act = problemAct({ description, unsafe: request.data?.unsafe === true, photos, reportedBy });
  }
  return applyItemAction(db, caller, request, async (item, at, tx, settings) => {
    const mine = (personId && item.assigneePersonId === personId) || item.assigneeUid === caller.uid;
    if (!mine) throw new HttpsError("permission-denied", "That gear isn't assigned to you.");
    return act(item, at, tx, settings);
  }, { itemId });
}

module.exports = {
  EMPTY_ASSIGNEE,
  cleanDetails,
  assigneeFields,
  newItemRecord,
  resolvePerson,
  resolveAssignee,
  saveSettings,
  saveItem,
  assignItem,
  recordService,
  reportContamination,
  reportProblem,
  setStatus,
  addFile,
  removeFile,
  myGear,
  reportMyGear,
};
