/**
 * Controlled substances ledger (EMS slice E5; docs/parity/PLAN.md workstream 5).
 *
 * Schedule II–V medications from the E4 catalog (emsInventoryItems with controlledSchedule
 * set) are tracked here, never on the E4 supply ledger (which refuses them).
 *
 * Data (all under departments/{departmentId}/, written only by these Cloud Functions;
 * browsers read through firestore.rules parityControlledSubstancesReadable()):
 *   emsControlledSettings/main           registrant name, DEA registration, witness window
 *   emsControlledContainers/{id}         safes / vaults, unit lock boxes, drug bags, with seal
 *   emsControlledBalances/{c__item__lot} quantity and reserved units per container and lot
 *   emsControlledEntries/{id}            the ledger: append-only, hash-chained, never edited
 *   emsControlledChain/head              the chain head: last seq and hash
 *   emsControlledChain/verification      the last full-chain check
 *   emsControlledPending/{id}            actions waiting for a witness (pending → witnessed |
 *                                        declined | cancelled | expired)
 *   emsControlledReversals/{entryId}     marks an entry reversed (created once)
 *   emsControlledDiscrepancies/{id}      opened automatically by a count or seal check that
 *                                        doesn't match; investigated and resolved by managers
 *   emsControlledAttachments/{id}        receipts and DEA forms uploaded to Storage
 *   emsControlledAuditEvents/{id}        who did what, written with the change
 *
 * Every change to stock is one transaction that reads the chain head and the balances,
 * checks the rules, creates the ledger entry (linked to the head by its hash), updates
 * the balances and the head, and writes the audit event. Every ledger write in a
 * department goes through the head document, so entries are strictly ordered.
 *
 * Two-person actions (waste, administration with a wasted remainder, expired/damaged
 * removal, counts and seal checks/changes) start as a pending action that reserves the
 * units it takes. Nothing reaches the ledger until a different signed-in member, who
 * entered their password in the last 5 minutes (ID token auth_time), witnesses it with
 * their own call. A pending action not witnessed in the department's window expires and
 * its reserved units are released.
 *
 * Corrections are reversing entries, never edits.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");

const MODULE_KEY = "emsManagement";
const P = Object.freeze({
  view: "viewControlledSubstances",
  use: "useControlledSubstances",
  manage: "manageControlledSubstances",
});
const ALL_KEYS = [P.view, P.use, P.manage];
const AUDIT = "emsControlledAuditEvents";
const ROUTES = ["IV", "IO", "IM", "SC", "IN", "PO", "SL", "Buccal", "Inhaled", "ET", "Topical", "PR"];
const MAX_COUNT_ROWS = 200;
const VERIFY_PAGE = 500;

const paths = {
  settings: (d) => `departments/${d}/emsControlledSettings/main`,
  containers: (d) => `departments/${d}/emsControlledContainers`,
  balances: (d) => `departments/${d}/emsControlledBalances`,
  entries: (d) => `departments/${d}/emsControlledEntries`,
  head: (d) => `departments/${d}/emsControlledChain/head`,
  verification: (d) => `departments/${d}/emsControlledChain/verification`,
  pending: (d) => `departments/${d}/emsControlledPending`,
  reversals: (d) => `departments/${d}/emsControlledReversals`,
  discrepancies: (d) => `departments/${d}/emsControlledDiscrepancies`,
  attachments: (d) => `departments/${d}/emsControlledAttachments`,
  items: (d) => `departments/${d}/emsInventoryItems`,
  pcrs: (d) => `departments/${d}/pcrs`,
  filePrefix: (d, entryId) => `parity/${d}/controlledSubstances/${entryId}/`,
};

const { text, nowIso } = common;

function resolveCaller(db, request, anyOf) {
  return common.resolveCaller(db, request, {
    moduleKey: MODULE_KEY,
    anyOf,
    message: "You don't have permission to do that with controlled substances.",
  });
}

function assertAccess(caller, access) {
  const ok = access === "manage" ? caller.can(P.manage) : caller.can(P.use) || caller.can(P.manage);
  if (!ok) {
    throw new HttpsError("permission-denied", access === "manage"
      ? "Only controlled substance managers can do that."
      : "You don't have permission to do that with controlled substances.");
  }
}

function ruleError(error) {
  if (error instanceof logic.ControlledRuleError) return new HttpsError("failed-precondition", error.message);
  return error;
}

function audit(db, tx, caller, event) {
  return common.auditEvent(db, tx, caller, AUDIT, event);
}

const person = (caller) => ({ uid: caller.uid, name: caller.name });

async function readSettings(db, departmentId, tx = null) {
  const ref = db.doc(paths.settings(departmentId));
  const snap = tx ? await tx.get(ref) : await ref.get();
  const s = snap.exists ? snap.data() : {};
  const minutes = Number(s.witnessMinutes);
  return {
    registrantName: s.registrantName || "",
    deaRegistrationNumber: s.deaRegistrationNumber || "",
    registrantAddress: s.registrantAddress || "",
    witnessMinutes: Number.isInteger(minutes) && minutes >= logic.MIN_WITNESS_MINUTES && minutes <= logic.MAX_WITNESS_MINUTES
      ? minutes : logic.DEFAULT_WITNESS_MINUTES,
  };
}

// ---------------------------------------------------------------- settings

async function saveSettings(db, request) {
  const caller = await resolveCaller(db, request, [P.manage]);
  const input = request.data?.settings || {};
  const dea = text(input.deaRegistrationNumber, 12).toUpperCase();
  if (dea && !logic.validDeaNumber(dea)) throw new HttpsError("invalid-argument", "That isn't a valid DEA registration number (two letters and seven digits).");
  const minutes = Number(input.witnessMinutes || logic.DEFAULT_WITNESS_MINUTES);
  if (!Number.isInteger(minutes) || minutes < logic.MIN_WITNESS_MINUTES || minutes > logic.MAX_WITNESS_MINUTES) {
    throw new HttpsError("invalid-argument", `The witness window must be ${logic.MIN_WITNESS_MINUTES} to ${logic.MAX_WITNESS_MINUTES} minutes.`);
  }
  const settings = {
    registrantName: text(input.registrantName, 160),
    deaRegistrationNumber: dea,
    registrantAddress: text(input.registrantAddress, 300),
    witnessMinutes: minutes,
  };
  await db.runTransaction(async (tx) => {
    const before = await readSettings(db, caller.departmentId, tx);
    tx.set(db.doc(paths.settings(caller.departmentId)), { ...settings, updatedAt: nowIso(), updatedBy: caller.uid, updatedByName: caller.name });
    audit(db, tx, caller, {
      action: "controlled.settings.saved", recordType: "settings", recordId: "main",
      summary: `Controlled substance settings saved (witness window ${minutes} minutes)`,
      details: { before, after: settings },
    });
  });
  return { settings };
}

// ---------------------------------------------------------------- containers

async function saveContainer(db, request) {
  const caller = await resolveCaller(db, request, [P.manage]);
  const input = request.data?.container || {};
  const name = text(input.name, 120);
  if (!name) throw new HttpsError("invalid-argument", "Give the container a name.");
  const type = common.cleanEnum(input.type, logic.CONTAINER_TYPES, "container type");
  const id = input.id ? common.cleanDocId(input.id, "Container") : common.newId("CSC");
  const active = input.active !== false;
  const ref = db.collection(paths.containers(caller.departmentId)).doc(id);
  const at = nowIso();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (input.id && !snap.exists) throw new HttpsError("not-found", "That container wasn't found.");
    const before = snap.exists ? snap.data() : null;
    if (before && before.active !== false && !active) {
      const [stock, pending] = await Promise.all([
        tx.get(db.collection(paths.balances(caller.departmentId)).where("containerId", "==", id)),
        tx.get(db.collection(paths.pending(caller.departmentId)).where("containerIds", "array-contains", id).where("status", "==", "pending")),
      ]);
      if (stock.docs.some((d) => (d.data().quantity || 0) > 0)) throw new HttpsError("failed-precondition", "Move or remove the stock in this container before taking it out of use.");
      if (!pending.empty) throw new HttpsError("failed-precondition", "This container has actions waiting for a witness.");
    }
    const fields = {
      name,
      type,
      stationName: text(input.stationName, 120),
      unitName: text(input.unitName, 60),
      notes: text(input.notes, 500),
      active,
      updatedAt: at,
      updatedBy: caller.uid,
    };
    const record = before ? { ...fields } : {
      id, ...fields, seal: { number: "", status: "none", at: "", entryId: "" }, version: 0, createdAt: at, createdBy: caller.uid,
    };
    tx.set(ref, record, { merge: true });
    audit(db, tx, caller, {
      action: before ? "controlled.container.updated" : "controlled.container.created", recordType: "container", recordId: id,
      summary: `${before ? "Updated" : "Added"} ${logic.CONTAINER_TYPE_LABELS[type]} ${name}${active ? "" : " (out of use)"}`,
      details: before ? { before: { name: before.name, type: before.type, active: before.active !== false }, after: fields } : { after: fields },
    });
  });
  return { containerId: id };
}

// ---------------------------------------------------------------- catalog (E4)

function medicationSnapshot(item) {
  return {
    itemId: item.id,
    name: text(item.name, 160),
    genericName: text(item.genericName, 120),
    schedule: item.controlledSchedule || "",
    strength: text(item.strength, 60),
    concentration: text(item.concentration, 60),
    dosageForm: text(item.dosageForm, 40),
    unitOfMeasure: text(item.unitOfMeasure, 30) || "each",
    ndc: text(item.ndc, 20),
  };
}

/** The scheduled medications in the department's E4 catalog. */
async function listMedications(db, request) {
  const caller = await resolveCaller(db, request, ALL_KEYS);
  const snap = await db.collection(paths.items(caller.departmentId)).where("itemClass", "==", "medication").get();
  const medications = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((m) => logic.SCHEDULES.includes(m.controlledSchedule))
    .map((m) => ({ ...medicationSnapshot(m), active: m.active !== false }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { medications };
}

async function readControlledItem(tx, db, departmentId, itemId) {
  const snap = await tx.get(db.collection(paths.items(departmentId)).doc(itemId));
  const item = snap.exists ? { id: snap.id, ...snap.data() } : null;
  if (!item || item.itemClass !== "medication") throw new HttpsError("not-found", "That medication isn't in the catalog.");
  if (!logic.SCHEDULES.includes(item.controlledSchedule)) {
    throw new HttpsError("failed-precondition", `${item.name} isn't a scheduled (controlled) medication. Track it in EMS Medications.`);
  }
  return item;
}

// ---------------------------------------------------------------- input

function cleanQuantity(value, label = "Quantity") {
  const q = logic.wholeQuantity(value);
  if (q === null) throw new HttpsError("invalid-argument", `${label} must be a whole number of one or more.`);
  return q;
}

function cleanAmount(value, label, required) {
  const amount = logic.measuredAmount(value);
  if (amount === null) {
    if (required) throw new HttpsError("invalid-argument", `Give the ${label}.`);
    return null;
  }
  if (Number.isNaN(amount)) throw new HttpsError("invalid-argument", `The ${label} must be a number above zero.`);
  return amount;
}

/** Cleaned, type-specific input. Everything that doesn't need the database is checked here. */
function cleanInput(type, data = {}) {
  const rule = logic.ENTRY_TYPES[type];
  const input = { type, note: text(data.note, 500) };
  if (["in", "out", "move"].includes(rule.direction)) {
    input.itemId = common.cleanDocId(data.itemId, "Medication");
    input.quantity = cleanQuantity(data.quantity);
  }
  if (rule.direction === "out" || rule.direction === "move") {
    input.fromContainerId = common.cleanDocId(data.fromContainerId, "The container it comes from");
    input.lotKey = data.lotKey ? common.cleanDocId(data.lotKey, "Lot") : "";
  }
  if (rule.direction === "in" || rule.direction === "move") {
    input.toContainerId = common.cleanDocId(data.toContainerId, "The container it goes to");
  }
  if (rule.direction === "move" && input.fromContainerId === input.toContainerId) {
    throw new HttpsError("invalid-argument", "Choose two different containers.");
  }
  if (type === "receive") {
    input.lot = text(data.lot, 60);
    if (!input.lot) throw new HttpsError("invalid-argument", "Give the lot number.");
    input.expiration = common.cleanDate(data.expiration, "Expiration");
    if (!input.expiration) throw new HttpsError("invalid-argument", "Give the expiration date.");
    input.supplierName = text(data.supplierName, 160);
    if (!input.supplierName) throw new HttpsError("invalid-argument", "Give the supplier.");
    input.supplierDeaNumber = text(data.supplierDeaNumber, 12).toUpperCase();
    if (input.supplierDeaNumber && !logic.validDeaNumber(input.supplierDeaNumber)) {
      throw new HttpsError("invalid-argument", "The supplier's DEA number isn't valid.");
    }
    input.invoiceNumber = text(data.invoiceNumber, 60);
    input.dea222Number = text(data.dea222Number, 40);
    input.csosOrderNumber = text(data.csosOrderNumber, 60);
  }
  if (type === "administration") {
    input.doseAmount = cleanAmount(data.doseAmount, "dose given", true);
    input.doseUnit = common.cleanEnum(data.doseUnit, logic.DOSE_UNITS, "dose unit");
    input.route = data.route ? common.cleanEnum(data.route, ROUTES, "route") : "";
    input.wasteAmount = cleanAmount(data.wasteAmount, "amount wasted", false);
    input.wasteUnit = input.wasteAmount ? common.cleanEnum(data.wasteUnit || input.doseUnit, logic.DOSE_UNITS, "waste unit") : "";
    input.pcrId = data.pcrId ? common.cleanDocId(data.pcrId, "Patient care report") : "";
    input.pcrNumber = text(data.pcrNumber, 60);
    input.incidentNumber = text(data.incidentNumber, 40);
    if (!input.pcrId && !input.pcrNumber && !input.incidentNumber) {
      throw new HttpsError("invalid-argument", "Link the patient care report, or give its number or the incident number.");
    }
  }
  if (type === "waste") {
    input.reason = text(data.reason, 300);
    if (!input.reason) throw new HttpsError("invalid-argument", "Give the reason for the waste.");
    input.wasteAmount = cleanAmount(data.wasteAmount, "amount wasted", false);
    input.wasteUnit = input.wasteAmount ? common.cleanEnum(data.wasteUnit, logic.DOSE_UNITS, "waste unit") : "";
    input.incidentNumber = text(data.incidentNumber, 40);
  }
  if (type === "removal") {
    input.removalReason = common.cleanEnum(data.removalReason, logic.REMOVAL_REASONS, "reason");
    input.reason = text(data.reason, 300);
    if (input.removalReason === "other" && !input.reason) throw new HttpsError("invalid-argument", "Describe the reason.");
    input.reference = text(data.reference, 80);
    input.reverseDistributor = text(data.reverseDistributor, 160);
  }
  if (type === "return") {
    input.supplierName = text(data.supplierName, 160);
    if (!input.supplierName) throw new HttpsError("invalid-argument", "Give who it was returned to.");
    input.reference = text(data.reference, 80);
    input.dea222Number = text(data.dea222Number, 40);
    input.reason = text(data.reason, 300);
  }
  if (type === "transfer") input.reason = text(data.reason, 300);
  if (type === "count") {
    input.containerId = common.cleanDocId(data.containerId, "Container");
    const rows = Array.isArray(data.rows) ? data.rows : [];
    if (rows.length > MAX_COUNT_ROWS) throw new HttpsError("invalid-argument", `A count can have at most ${MAX_COUNT_ROWS} lines.`);
    input.rows = rows.map((r) => {
      const counted = logic.wholeQuantity(r?.counted, { allowZero: true });
      if (counted === null) throw new HttpsError("invalid-argument", "Every count must be a whole number of zero or more.");
      const row = { itemId: common.cleanDocId(r?.itemId, "Medication"), counted };
      if (r?.lotKey) row.lotKey = common.cleanDocId(r.lotKey, "Lot");
      else {
        row.lot = text(r?.lot, 60);
        row.expiration = common.cleanDate(r?.expiration, "Expiration");
        if (!row.lot) throw new HttpsError("invalid-argument", "Give the lot number of stock found that isn't on the books.");
        row.lotKey = logic.lotKey(row.lot, row.expiration);
      }
      return row;
    });
    input.sealNumberSeen = logic.cleanSealNumber(data.sealNumberSeen);
    input.sealIntact = data.sealIntact !== false;
  }
  if (type === "seal") {
    input.containerId = common.cleanDocId(data.containerId, "Container");
    input.action = common.cleanEnum(data.action, ["check", "reseal"], "seal action");
    if (input.action === "check") {
      input.sealNumberSeen = logic.cleanSealNumber(data.sealNumberSeen);
      if (!input.sealNumberSeen) throw new HttpsError("invalid-argument", "Give the seal number you see.");
      input.sealIntact = data.sealIntact !== false;
    } else {
      input.newSealNumber = logic.cleanSealNumber(data.newSealNumber);
      if (!input.newSealNumber) throw new HttpsError("invalid-argument", "Give the new seal number.");
    }
  }
  return input;
}

function needsWitness(type, input) {
  const rule = logic.ENTRY_TYPES[type].witness;
  return rule === "always" || (rule === "waste" && Boolean(input.wasteAmount));
}

// ---------------------------------------------------------------- shared transaction steps

async function readContainer(tx, db, departmentId, containerId, { activeOnly = true } = {}) {
  const snap = await tx.get(db.collection(paths.containers(departmentId)).doc(containerId));
  if (!snap.exists) throw new HttpsError("not-found", "That container wasn't found.");
  const container = snap.data();
  if (activeOnly && container.active === false) throw new HttpsError("failed-precondition", `${container.name} is out of use.`);
  return { ref: snap.ref, data: container };
}

async function readItemBalances(tx, db, departmentId, containerId, itemId) {
  const snap = await tx.get(db.collection(paths.balances(departmentId)).where("containerId", "==", containerId).where("itemId", "==", itemId));
  return snap.docs.map((d) => d.data());
}

async function readBalancesById(tx, db, departmentId, ids, into = new Map()) {
  const missing = [...new Set(ids)].filter((id) => !into.has(id));
  const snaps = await Promise.all(missing.map((id) => tx.get(db.collection(paths.balances(departmentId)).doc(id))));
  missing.forEach((id, i) => into.set(id, snaps[i].exists ? snaps[i].data() : null));
  return into;
}

async function readHead(tx, db, departmentId) {
  const snap = await tx.get(db.doc(paths.head(departmentId)));
  return snap.exists ? snap.data() : null;
}

async function readPcr(db, departmentId, pcrId) {
  if (!pcrId) return null;
  const snap = await db.doc(`${paths.pcrs(departmentId)}/${pcrId}`).get();
  if (!snap.exists) throw new HttpsError("not-found", "That patient care report wasn't found.");
  // Only the report's id and number go on the ledger: no patient details.
  return { pcrId, pcrNumber: text(snap.data().number, 60) };
}

/**
 * Write the ledger entry (linked to the head), the balances it changes, the new head, the
 * containers it touches (version, seal opened by a stock movement) and return the entry.
 */
function writeEntry(tx, db, departmentId, { entryRef, content, head, nextBalances, containers, at }) {
  const sealsBroken = [];
  for (const [id, c] of containers) {
    const update = { updatedAt: at };
    if (c.stockChanged) {
      update.version = (c.data.version || 0) + 1;
      if (c.data.seal?.status === "sealed") {
        sealsBroken.push({ containerId: id, sealNumber: c.data.seal.number });
        update.seal = { ...c.data.seal, status: "open", openedAt: at, openedByEntryId: entryRef.id };
      }
    }
    if (c.extra) Object.assign(update, c.extra(update));
    tx.update(c.ref, update);
  }
  const entry = logic.chainEntry({ ...content, sealsBroken }, head);
  tx.create(entryRef, entry);
  for (const [id, balance] of nextBalances) tx.set(db.collection(paths.balances(departmentId)).doc(id), balance);
  tx.set(db.doc(paths.head(departmentId)), { seq: entry.seq, hash: entry.hash, entryId: entry.id, updatedAt: at });
  return entry;
}

function baseContent({ id, type, at, actionAt, actor, witness = null, medication = null }) {
  return {
    id,
    type,
    at,
    actionAt: actionAt || at,
    actor,
    witness,
    medication,
    itemId: medication?.itemId || "",
    quantity: 0,
    fromContainerId: "",
    toContainerId: "",
    containerIds: [],
    containerNames: {},
    lines: [],
    details: {},
    note: "",
    pendingId: "",
    reversesEntryId: "",
    discrepancyId: "",
  };
}

function typeDetails(input, pcr) {
  const keys = {
    receive: ["lot", "expiration", "supplierName", "supplierDeaNumber", "invoiceNumber", "dea222Number", "csosOrderNumber"],
    transfer: ["reason"],
    administration: ["doseAmount", "doseUnit", "route", "wasteAmount", "wasteUnit", "pcrNumber", "incidentNumber"],
    waste: ["reason", "wasteAmount", "wasteUnit", "incidentNumber"],
    removal: ["removalReason", "reason", "reference", "reverseDistributor"],
    return: ["supplierName", "reference", "dea222Number", "reason"],
  }[input.type] || [];
  const details = {};
  for (const k of keys) details[k] = input[k] === undefined ? "" : input[k];
  if (input.type === "administration") {
    details.pcrId = pcr?.pcrId || "";
    details.pcrNumber = pcr?.pcrNumber || input.pcrNumber || "";
  }
  return details;
}

function summaryOf(type, input, medication, containerNames) {
  const label = logic.ENTRY_TYPES[type].label;
  const med = medication ? `${input.quantity} × ${medication.name}` : "";
  const from = input.fromContainerId ? containerNames[input.fromContainerId] : "";
  const to = input.toContainerId ? containerNames[input.toContainerId] : "";
  return `${label} ${med}${from ? ` from ${from}` : ""}${to ? ` to ${to}` : ""}`.replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- record (direct or pending)

/**
 * Record an action. Actions that need a witness become a pending action (the reply has
 * `pendingId`); the rest post straight to the ledger (`entryId`). The browser sends a
 * request id; retrying the same request returns the first result.
 */
async function record(db, request) {
  const caller = await resolveCaller(db, request, [P.use, P.manage]);
  const type = common.cleanEnum(request.data?.type, ["receive", "transfer", "administration", "waste", "removal", "return", "count", "seal"], "action");
  assertAccess(caller, logic.ENTRY_TYPES[type].access);
  const requestId = common.cleanRequestId(request.data?.requestId);
  const input = cleanInput(type, request.data || {});
  const pcr = type === "administration" ? await readPcr(db, caller.departmentId, input.pcrId) : null;
  try {
    if (needsWitness(type, input)) return await createPending(db, caller, requestId, input, pcr);
    return await postDirect(db, caller, requestId, input, pcr);
  } catch (error) {
    throw ruleError(error);
  }
}

async function postDirect(db, caller, requestId, input, pcr) {
  const { departmentId } = caller;
  const entryRef = db.collection(paths.entries(departmentId)).doc(`R-${requestId}`);
  const at = nowIso();
  const today = at.slice(0, 10);
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(entryRef);
    if (existing.exists) {
      if (existing.data().actor?.uid !== caller.uid) throw new HttpsError("already-exists", "That request was already used.");
      return { entryId: entryRef.id, seq: existing.data().seq, replayed: true };
    }
    const head = await readHead(tx, db, departmentId);
    const containers = new Map();
    if (input.fromContainerId) containers.set(input.fromContainerId, await readContainer(tx, db, departmentId, input.fromContainerId));
    if (input.toContainerId) containers.set(input.toContainerId, await readContainer(tx, db, departmentId, input.toContainerId));
    const item = await readControlledItem(tx, db, departmentId, input.itemId);
    if (input.type === "receive" && item.active === false) throw new HttpsError("failed-precondition", `${item.name} is inactive in the catalog.`);
    const refProblem = input.type === "receive" ? logic.receiptReferenceProblem(item.controlledSchedule, input) : "";
    if (refProblem) throw new HttpsError("invalid-argument", refProblem);
    if (input.type === "return" && item.controlledSchedule === "II" && !input.dea222Number) {
      throw new HttpsError("invalid-argument", "Returning a Schedule II medication needs the DEA Form 222 number.");
    }
    const medication = medicationSnapshot(item);
    const fromBalances = input.fromContainerId ? await readItemBalances(tx, db, departmentId, input.fromContainerId, input.itemId) : [];
    const lines = logic.movementLines(input.type, { ...input, fromBalances, today });
    const balances = new Map(fromBalances.map((b) => [b.id, b]));
    await readBalancesById(tx, db, departmentId, lines.map((l) => logic.balanceId(l.containerId, l.itemId, l.lotKey)), balances);
    const applied = logic.applyLines(balances, lines, { at, entryId: entryRef.id, medication: { [item.id]: medication } });
    for (const c of containers.values()) c.stockChanged = true;
    const containerNames = Object.fromEntries([...containers].map(([id, c]) => [id, c.data.name]));
    const content = {
      ...baseContent({ id: entryRef.id, type: input.type, at, actor: person(caller), medication }),
      quantity: input.quantity,
      fromContainerId: input.fromContainerId || "",
      toContainerId: input.toContainerId || "",
      containerIds: [...containers.keys()],
      containerNames,
      lines: applied.lines,
      details: typeDetails(input, pcr),
      note: input.note,
    };
    const entry = writeEntry(tx, db, departmentId, { entryRef, content, head, nextBalances: applied.next, containers, at });
    audit(db, tx, caller, {
      action: `controlled.${input.type}`, recordType: "entry", recordId: entry.id,
      summary: `#${entry.seq} ${summaryOf(input.type, input, medication, containerNames)}`,
    });
    return { entryId: entry.id, seq: entry.seq };
  });
}

/** Start an action that waits for a witness. Units it takes are reserved until then. */
async function createPending(db, caller, requestId, input, pcr) {
  const { departmentId } = caller;
  const settings = await readSettings(db, departmentId);
  const ref = db.collection(paths.pending(departmentId)).doc(`P-${requestId}`);
  const at = nowIso();
  const expiresAt = new Date(Date.parse(at) + settings.witnessMinutes * 60_000).toISOString();
  const today = at.slice(0, 10);
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) {
      if (existing.data().actor?.uid !== caller.uid) throw new HttpsError("already-exists", "That request was already used.");
      return { pendingId: ref.id, replayed: true, expiresAt: existing.data().expiresAt };
    }
    const containerId = input.fromContainerId || input.containerId;
    const container = await readContainer(tx, db, departmentId, containerId);
    let pending = {
      id: ref.id,
      type: input.type,
      status: "pending",
      actor: person(caller),
      createdAt: at,
      expiresAt,
      containerId,
      containerIds: [containerId],
      containerName: container.data.name,
      input,
      pcr: pcr || null,
      medication: null,
      picks: [],
      reservations: [],
      count: null,
      seal: null,
      summary: "",
      resolvedAt: "",
      resolvedBy: null,
      entryId: "",
    };
    const writes = [];
    if (["administration", "waste", "removal"].includes(input.type)) {
      const item = await readControlledItem(tx, db, departmentId, input.itemId);
      const medication = medicationSnapshot(item);
      const balances = await readItemBalances(tx, db, departmentId, containerId, input.itemId);
      const picks = logic.pickLots(balances, input.quantity, { lotKey: input.lotKey, stock: logic.ENTRY_TYPES[input.type].stock, today });
      const reservations = picks.map((p) => ({ id: logic.balanceId(containerId, p.itemId, p.lotKey), units: p.take }));
      const reserved = logic.reserveUnits(new Map(balances.map((b) => [b.id, b])), reservations, at);
      for (const [id, b] of reserved) writes.push([db.collection(paths.balances(departmentId)).doc(id), b]);
      pending = { ...pending, medication, picks, reservations, summary: summaryOf(input.type, input, medication, { [containerId]: container.data.name }) };
    } else if (input.type === "count") {
      const expected = await expectedRows(tx, db, departmentId, containerId);
      const extraIds = [...new Set(input.rows.filter((r) => !expected.some((e) => e.itemId === r.itemId && e.lotKey === r.lotKey)).map((r) => r.itemId))];
      const extraItems = await Promise.all(extraIds.map((id) => readControlledItem(tx, db, departmentId, id)));
      const names = Object.fromEntries(extraItems.map((i) => [i.id, i.name]));
      const counted = input.rows.map((r) => ({ ...r, medicationName: names[r.itemId] || "" }));
      const compared = logic.compareCount(expected, counted);
      const sealCheck = container.data.seal?.status === "sealed" && input.sealNumberSeen
        ? logic.sealProblems(container.data, { sealNumberSeen: input.sealNumberSeen, intact: input.sealIntact }) : [];
      pending = {
        ...pending,
        count: { rows: compared.rows, differences: compared.differences.length, sealProblems: sealCheck },
        summary: `Count of ${container.data.name}: ${compared.rows.length} line${compared.rows.length === 1 ? "" : "s"}, ${compared.differences.length ? `${compared.differences.length} not matching` : "all match"}`,
      };
    } else if (input.type === "seal") {
      const seal = container.data.seal || {};
      pending = {
        ...pending,
        seal: {
          action: input.action,
          previousNumber: seal.number || "",
          previousStatus: seal.status || "none",
          sealNumberSeen: input.sealNumberSeen || "",
          intact: input.action === "check" ? input.sealIntact : true,
          newSealNumber: input.newSealNumber || "",
          problems: input.action === "check" ? logic.sealProblems(container.data, { sealNumberSeen: input.sealNumberSeen, intact: input.sealIntact }) : [],
        },
        summary: input.action === "check"
          ? `Seal check of ${container.data.name}: ${input.sealNumberSeen}${input.sealIntact ? "" : " (not intact)"}`
          : `New seal ${input.newSealNumber} on ${container.data.name}`,
      };
    }
    for (const [docRef, data] of writes) tx.set(docRef, data);
    tx.create(ref, pending);
    audit(db, tx, caller, {
      action: "controlled.pending.created", recordType: "pending", recordId: ref.id,
      summary: `Waiting for a witness: ${pending.summary}`,
    });
    return { pendingId: ref.id, expiresAt };
  });
}

/** What a count should find: every lot on the books in the container, less units reserved by waiting actions. */
async function expectedRows(tx, db, departmentId, containerId) {
  const snap = await tx.get(db.collection(paths.balances(departmentId)).where("containerId", "==", containerId));
  return snap.docs.map((d) => d.data())
    .filter((b) => (b.quantity || 0) > 0)
    .map((b) => ({ itemId: b.itemId, lotKey: b.lotKey, lot: b.lot || "", expiration: b.expiration || "", medicationName: b.medicationName || "", expected: logic.available(b), onBooks: true }))
    .sort((a, b) => a.medicationName.localeCompare(b.medicationName) || a.lot.localeCompare(b.lot));
}

// ---------------------------------------------------------------- witness

/** Release a pending action's reserved units (reads first, then the writes are returned). */
async function readRelease(tx, db, departmentId, pending) {
  const ids = (pending.reservations || []).map((r) => r.id);
  const balances = await readBalancesById(tx, db, departmentId, ids);
  return (pending.reservations || []).map(({ id, units }) => {
    const b = balances.get(id);
    return b ? [db.collection(paths.balances(departmentId)).doc(id), { ...b, reserved: Math.max(0, (b.reserved || 0) - units) }] : null;
  }).filter(Boolean);
}

/**
 * A second member witnesses (attests) or declines a pending action, with their own call.
 * The witness must be an active member other than the person who started it, and must
 * have entered their password in the last 5 minutes (the ID token's auth_time).
 */
async function witness(db, request, { now = () => Date.now() } = {}) {
  const caller = await resolveCaller(db, request, [P.use, P.manage]);
  const pendingId = common.cleanDocId(request.data?.pendingId, "Pending action");
  const decision = common.cleanEnum(request.data?.decision, ["attest", "decline"], "decision");
  const note = text(request.data?.note, 500);
  if (decision === "decline" && !note) throw new HttpsError("invalid-argument", "Say why you're declining.");
  const member = await db.doc(`departments/${caller.departmentId}/users/${caller.uid}`).get();
  if (!member.exists || member.data().status !== "active") throw new HttpsError("permission-denied", "Only active members of this department can witness.");
  const authProblem = logic.recentAuthProblem(request.auth?.token?.auth_time, now());
  if (authProblem) throw new HttpsError("unauthenticated", authProblem);
  const authTime = new Date(Number(request.auth.token.auth_time) * 1000).toISOString();
  const { departmentId } = caller;
  const ref = db.collection(paths.pending(departmentId)).doc(pendingId);
  let expired = false;
  let result;
  try {
    result = await db.runTransaction(async (tx) => {
      expired = false;
      const snap = await tx.get(ref);
      if (!snap.exists) throw new HttpsError("not-found", "That action wasn't found.");
      const pending = snap.data();
      const problem = logic.witnessProblem(pending.actor?.uid, caller.uid);
      if (problem) throw new HttpsError("permission-denied", problem);
      if (pending.status !== "pending") {
        if (pending.status === "witnessed" && pending.resolvedBy?.uid === caller.uid) return { entryId: pending.entryId, replayed: true };
        throw new HttpsError("failed-precondition", `That action is already ${pending.status}.`);
      }
      const at = new Date(now()).toISOString();
      if (logic.pendingExpired(pending, at)) {
        const releases = await readRelease(tx, db, departmentId, pending);
        for (const [r, data] of releases) tx.set(r, { ...data, updatedAt: at });
        tx.update(ref, { status: "expired", resolvedAt: at, resolvedBy: null });
        audit(db, tx, caller, { action: "controlled.pending.expired", recordType: "pending", recordId: pendingId, summary: `Expired before it was witnessed: ${pending.summary}` });
        expired = true;
        return null;
      }
      const witnessInfo = { uid: caller.uid, name: caller.name, at, authTime };
      if (decision === "decline") {
        const releases = await readRelease(tx, db, departmentId, pending);
        for (const [r, data] of releases) tx.set(r, { ...data, updatedAt: at });
        tx.update(ref, { status: "declined", resolvedAt: at, resolvedBy: witnessInfo, declineNote: note });
        audit(db, tx, caller, { action: "controlled.pending.declined", recordType: "pending", recordId: pendingId, summary: `Declined to witness: ${pending.summary}. ${note}` });
        return { declined: true };
      }
      const entry = await postWitnessed(tx, db, departmentId, pending, witnessInfo, at, note);
      tx.update(ref, { status: "witnessed", resolvedAt: at, resolvedBy: witnessInfo, entryId: entry.id, witnessNote: note });
      audit(db, tx, caller, {
        action: `controlled.${pending.type}.witnessed`, recordType: "entry", recordId: entry.id,
        summary: `#${entry.seq} ${pending.summary} (by ${pending.actor.name}, witnessed by ${caller.name})`,
      });
      return { entryId: entry.id, seq: entry.seq, discrepancyId: entry.discrepancyId || "" };
    });
  } catch (error) {
    throw ruleError(error);
  }
  if (expired) throw new HttpsError("deadline-exceeded", "That action wasn't witnessed in time and has expired. Its units were released; record it again.");
  return result;
}

/** Post a witnessed pending action to the ledger (inside the witness's transaction). */
async function postWitnessed(tx, db, departmentId, pending, witnessInfo, at, witnessNote) {
  const entryRef = db.collection(paths.entries(departmentId)).doc(`W-${pending.id}`);
  const head = await readHead(tx, db, departmentId);
  const container = await readContainer(tx, db, departmentId, pending.containerId, { activeOnly: false });
  const containers = new Map([[pending.containerId, container]]);
  const input = pending.input || {};
  const content = {
    ...baseContent({ id: entryRef.id, type: pending.type, at, actionAt: pending.createdAt, actor: pending.actor, witness: witnessInfo, medication: pending.medication }),
    containerIds: [pending.containerId],
    containerNames: { [pending.containerId]: container.data.name },
    note: input.note || "",
    pendingId: pending.id,
  };
  if (witnessNote) content.details.witnessNote = witnessNote;
  let nextBalances = new Map();
  let discrepancy = null;

  if (pending.picks?.length) {
    const lines = pending.picks.map((p) => ({ containerId: pending.containerId, itemId: p.itemId, lotKey: p.lotKey, lot: p.lot, expiration: p.expiration, delta: -p.take }));
    const balances = await readBalancesById(tx, db, departmentId, lines.map((l) => logic.balanceId(l.containerId, l.itemId, l.lotKey)));
    const release = new Map(pending.reservations.map((r) => [r.id, r.units]));
    const applied = logic.applyLines(balances, lines, { at, entryId: entryRef.id, release });
    nextBalances = applied.next;
    container.stockChanged = true;
    Object.assign(content, {
      quantity: input.quantity,
      fromContainerId: pending.containerId,
      lines: applied.lines,
      details: { ...content.details, ...typeDetails(input, pending.pcr) },
    });
  } else if (pending.type === "count") {
    // The books must not have changed since the count was taken.
    const now = await expectedRows(tx, db, departmentId, pending.containerId);
    const key = (r) => `${r.itemId}__${r.lotKey}`;
    const then = new Map(pending.count.rows.filter((r) => r.onBooks).map((r) => [key(r), r.expected]));
    const changed = now.length !== then.size || now.some((r) => then.get(key(r)) !== r.expected);
    if (changed) throw new HttpsError("failed-precondition", "Stock in this container changed after the count was taken. Decline this count and count again.");
    const differences = pending.count.rows.filter((r) => r.difference !== 0);
    const sealProblems = pending.count.sealProblems || [];
    content.details = { ...content.details, rows: pending.count.rows, sealNumberSeen: input.sealNumberSeen || "", sealIntact: input.sealIntact !== false };
    if (differences.length || sealProblems.length) discrepancy = { kind: differences.length ? "count" : "seal", rows: differences, sealProblems };
    container.extra = () => ({ lastCountAt: at, lastCountEntryId: entryRef.id });
  } else if (pending.type === "seal") {
    const s = pending.seal;
    content.details = { ...content.details, action: s.action, previousNumber: s.previousNumber, previousStatus: s.previousStatus, sealNumberSeen: s.sealNumberSeen, intact: s.intact, newSealNumber: s.newSealNumber };
    if (s.action === "check") {
      const problems = logic.sealProblems(container.data, { sealNumberSeen: s.sealNumberSeen, intact: s.intact });
      content.details.problems = problems;
      if (problems.length) discrepancy = { kind: "seal", rows: [], sealProblems: problems };
      container.extra = () => ({ lastSealCheckAt: at, lastSealCheckEntryId: entryRef.id });
    } else {
      container.extra = () => ({ seal: { number: s.newSealNumber, status: "sealed", at, entryId: entryRef.id } });
    }
  }

  if (discrepancy) {
    const dRef = db.collection(paths.discrepancies(departmentId)).doc(`D-${pending.id}`);
    content.discrepancyId = dRef.id;
    tx.create(dRef, {
      id: dRef.id,
      status: "open",
      kind: discrepancy.kind,
      containerId: pending.containerId,
      containerName: container.data.name,
      entryId: entryRef.id,
      rows: discrepancy.rows,
      sealProblems: discrepancy.sealProblems,
      openedAt: at,
      foundBy: pending.actor,
      witnessedBy: { uid: witnessInfo.uid, name: witnessInfo.name },
      notes: [],
      resolution: null,
      updatedAt: at,
    });
  }
  return writeEntry(tx, db, departmentId, { entryRef, content, head, nextBalances, containers, at });
}

/** The person who started a pending action (or a manager) cancels it; reserved units are released. */
async function cancelPending(db, request) {
  const caller = await resolveCaller(db, request, [P.use, P.manage]);
  const pendingId = common.cleanDocId(request.data?.pendingId, "Pending action");
  const ref = db.collection(paths.pending(caller.departmentId)).doc(pendingId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That action wasn't found.");
    const pending = snap.data();
    if (pending.actor?.uid !== caller.uid && !caller.can(P.manage)) throw new HttpsError("permission-denied", "Only the person who started it, or a manager, can cancel it.");
    if (pending.status !== "pending") {
      if (pending.status === "cancelled") return;
      throw new HttpsError("failed-precondition", `That action is already ${pending.status}.`);
    }
    const at = nowIso();
    const releases = await readRelease(tx, db, caller.departmentId, pending);
    for (const [r, data] of releases) tx.set(r, { ...data, updatedAt: at });
    tx.update(ref, { status: "cancelled", resolvedAt: at, resolvedBy: person(caller) });
    audit(db, tx, caller, { action: "controlled.pending.cancelled", recordType: "pending", recordId: pendingId, summary: `Cancelled: ${pending.summary}` });
  });
  return { ok: true };
}

/**
 * Expire pending actions past their window in every department (scheduled), releasing
 * their reserved units. Returns how many expired.
 */
async function expireStalePending(db, at = nowIso()) {
  const snap = await db.collectionGroup("emsControlledPending").where("status", "==", "pending").where("expiresAt", "<=", at).limit(200).get();
  let expired = 0;
  for (const doc of snap.docs) {
    const departmentId = doc.ref.parent.parent?.id;
    if (!departmentId) continue;
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      const pending = fresh.data();
      if (!fresh.exists || pending.status !== "pending" || !logic.pendingExpired(pending, at)) return;
      const releases = await readRelease(tx, db, departmentId, pending);
      for (const [r, data] of releases) tx.set(r, { ...data, updatedAt: at });
      tx.update(doc.ref, { status: "expired", resolvedAt: at, resolvedBy: null });
      common.auditEvent(db, tx, { departmentId, uid: "system", name: "Scheduled check" }, AUDIT, {
        action: "controlled.pending.expired", recordType: "pending", recordId: doc.id,
        summary: `Expired before it was witnessed: ${pending.summary}`,
      });
      expired += 1;
    });
  }
  return { expired };
}

// ---------------------------------------------------------------- reversals

/** A manager reverses a posted entry with a reason: a new entry with the opposite lines. */
async function reverse(db, request) {
  const caller = await resolveCaller(db, request, [P.manage]);
  const entryId = common.cleanDocId(request.data?.entryId, "Entry");
  const reason = text(request.data?.reason, 300);
  if (!reason) throw new HttpsError("invalid-argument", "Give the reason for the correction.");
  const requestId = common.cleanRequestId(request.data?.requestId);
  const { departmentId } = caller;
  const entryRef = db.collection(paths.entries(departmentId)).doc(`R-${requestId}`);
  const at = nowIso();
  try {
    return await db.runTransaction(async (tx) => {
      const existing = await tx.get(entryRef);
      if (existing.exists) {
        if (existing.data().actor?.uid !== caller.uid || existing.data().reversesEntryId !== entryId) throw new HttpsError("already-exists", "That request was already used.");
        return { entryId: entryRef.id, seq: existing.data().seq, replayed: true };
      }
      const originalSnap = await tx.get(db.collection(paths.entries(departmentId)).doc(entryId));
      if (!originalSnap.exists) throw new HttpsError("not-found", "That entry wasn't found.");
      const original = originalSnap.data();
      if (!logic.ENTRY_TYPES[original.type]?.reversible) throw new HttpsError("failed-precondition", `A ${logic.ENTRY_TYPES[original.type]?.label.toLowerCase() || "this"} entry can't be reversed.`);
      const markerRef = db.collection(paths.reversals(departmentId)).doc(entryId);
      if ((await tx.get(markerRef)).exists) throw new HttpsError("failed-precondition", "That entry was already reversed.");
      const head = await readHead(tx, db, departmentId);
      const containers = new Map();
      for (const id of original.containerIds || []) {
        const c = await readContainer(tx, db, departmentId, id, { activeOnly: false });
        c.stockChanged = true;
        containers.set(id, c);
      }
      const lines = logic.reversedLines(original.lines);
      const balances = await readBalancesById(tx, db, departmentId, lines.map((l) => logic.balanceId(l.containerId, l.itemId, l.lotKey)));
      const applied = logic.applyLines(balances, lines, { at, entryId: entryRef.id });
      const content = {
        ...baseContent({ id: entryRef.id, type: "reversal", at, actor: person(caller), medication: original.medication || null }),
        quantity: original.quantity || 0,
        fromContainerId: original.toContainerId || "",
        toContainerId: original.fromContainerId || "",
        containerIds: original.containerIds || [],
        containerNames: original.containerNames || {},
        lines: applied.lines,
        details: { reason, reversedType: original.type, reversedSeq: original.seq },
        reversesEntryId: entryId,
      };
      const entry = writeEntry(tx, db, departmentId, { entryRef, content, head, nextBalances: applied.next, containers, at });
      tx.create(markerRef, { entryId, reversalEntryId: entry.id, at, by: person(caller), reason });
      audit(db, tx, caller, {
        action: "controlled.reversal", recordType: "entry", recordId: entry.id,
        summary: `#${entry.seq} reversed #${original.seq} (${logic.ENTRY_TYPES[original.type].label}): ${reason}`,
      });
      return { entryId: entry.id, seq: entry.seq };
    });
  } catch (error) {
    throw ruleError(error);
  }
}

// ---------------------------------------------------------------- discrepancies

/**
 * Managers work a discrepancy: add a note, mark it under investigation, or resolve it.
 * Resolving can post an adjustment entry that brings the books to what was counted
 * (each row's difference), e.g. a confirmed loss or stock found.
 */
async function updateDiscrepancy(db, request) {
  const caller = await resolveCaller(db, request, [P.manage]);
  const id = common.cleanDocId(request.data?.discrepancyId, "Discrepancy");
  const action = common.cleanEnum(request.data?.action, ["note", "investigate", "resolve"], "action");
  const note = text(request.data?.note, 1000);
  if (!note) throw new HttpsError("invalid-argument", "Write a note.");
  const outcome = action === "resolve" ? common.cleanEnum(request.data?.outcome, logic.DISCREPANCY_OUTCOMES, "outcome") : "";
  const adjust = action === "resolve" && request.data?.adjustBooks === true;
  const dea106Reference = text(request.data?.dea106Reference, 80);
  if (outcome === "theftReported" && !dea106Reference) throw new HttpsError("invalid-argument", "Give the DEA Form 106 reference for a theft or significant loss.");
  const requestId = adjust ? common.cleanRequestId(request.data?.requestId) : "";
  const { departmentId } = caller;
  const ref = db.collection(paths.discrepancies(departmentId)).doc(id);
  const at = nowIso();
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new HttpsError("not-found", "That discrepancy wasn't found.");
      const d = snap.data();
      if (d.status === "resolved") throw new HttpsError("failed-precondition", "That discrepancy is already resolved.");
      const notes = [...(d.notes || []), { at, uid: caller.uid, name: caller.name, note, action }];
      const update = { notes, updatedAt: at };
      let adjustment = null;
      if (action === "investigate") update.status = "investigating";
      if (action === "resolve") {
        if (adjust) {
          const rows = (d.rows || []).filter((r) => r.difference);
          if (!rows.length) throw new HttpsError("failed-precondition", "There's nothing to adjust: no count differences.");
          const entryRef = db.collection(paths.entries(departmentId)).doc(`R-${requestId}`);
          if ((await tx.get(entryRef)).exists) throw new HttpsError("already-exists", "That request was already used.");
          const head = await readHead(tx, db, departmentId);
          const container = await readContainer(tx, db, departmentId, d.containerId, { activeOnly: false });
          container.stockChanged = true;
          const itemIds = [...new Set(rows.map((r) => r.itemId))];
          const items = await Promise.all(itemIds.map((iid) => readControlledItem(tx, db, departmentId, iid)));
          const medication = Object.fromEntries(items.map((i) => [i.id, medicationSnapshot(i)]));
          const lines = rows.map((r) => ({ containerId: d.containerId, itemId: r.itemId, lotKey: r.lotKey, lot: r.lot || "", expiration: r.expiration || "", delta: r.difference }));
          const balances = await readBalancesById(tx, db, departmentId, lines.map((l) => logic.balanceId(l.containerId, l.itemId, l.lotKey)));
          const applied = logic.applyLines(balances, lines, { at, entryId: entryRef.id, medication });
          const content = {
            ...baseContent({ id: entryRef.id, type: "adjustment", at, actor: person(caller), medication: items.length === 1 ? medication[items[0].id] : null }),
            quantity: rows.reduce((s, r) => s + Math.abs(r.difference), 0),
            containerIds: [d.containerId],
            containerNames: { [d.containerId]: container.data.name },
            lines: applied.lines,
            details: { outcome, reason: note, dea106Reference },
            discrepancyId: id,
          };
          const entry = writeEntry(tx, db, departmentId, { entryRef, content, head, nextBalances: applied.next, containers: new Map([[d.containerId, container]]), at });
          adjustment = { entryId: entry.id, seq: entry.seq };
          audit(db, tx, caller, { action: "controlled.adjustment", recordType: "entry", recordId: entry.id, summary: `#${entry.seq} adjusted ${container.data.name} for discrepancy ${id}` });
        }
        update.status = "resolved";
        update.resolution = { outcome, note, dea106Reference, adjustmentEntryId: adjustment?.entryId || "", by: person(caller), at };
      }
      tx.update(ref, update);
      audit(db, tx, caller, {
        action: `controlled.discrepancy.${action}`, recordType: "discrepancy", recordId: id,
        summary: `${action === "resolve" ? `Resolved (${outcome})` : action === "investigate" ? "Investigating" : "Note"}: ${note}`.slice(0, 500),
      });
      return { ok: true, adjustment };
    });
  } catch (error) {
    throw ruleError(error);
  }
}

// ---------------------------------------------------------------- chain verification

async function readAllEntries(db, departmentId) {
  const entries = [];
  let last = 0;
  for (;;) {
    const snap = await db.collection(paths.entries(departmentId)).where("seq", ">", last).orderBy("seq").limit(VERIFY_PAGE).get();
    entries.push(...snap.docs.map((d) => d.data()));
    if (snap.size < VERIFY_PAGE) break;
    last = snap.docs[snap.docs.length - 1].data().seq;
  }
  // Entries with a missing or non-numeric seq would be skipped above; count them too.
  const total = (await db.collection(paths.entries(departmentId)).count().get()).data().count;
  return { entries, total };
}

/** Recompute every hash in the department's ledger and record the result. */
async function verifyChain(db, request) {
  const caller = await resolveCaller(db, request, ALL_KEYS);
  const { departmentId } = caller;
  const [{ entries, total }, headSnap] = await Promise.all([readAllEntries(db, departmentId), db.doc(paths.head(departmentId)).get()]);
  const result = logic.verifyChain(entries, headSnap.exists ? headSnap.data() : null);
  if (total !== entries.length) {
    result.ok = false;
    result.problems.push({ seq: 0, entryId: "", problem: `${total - entries.length} entr${total - entries.length === 1 ? "y has" : "ies have"} no valid sequence number.` });
  }
  const record = {
    ok: result.ok,
    count: result.count,
    lastSeq: result.lastSeq,
    lastHash: result.lastHash,
    problems: result.problems.slice(0, 25),
    problemCount: result.problems.length,
    checkedAt: nowIso(),
    checkedBy: person(caller),
  };
  const batch = db.batch();
  batch.set(db.doc(paths.verification(departmentId)), record);
  common.auditEvent(db, batch, caller, AUDIT, {
    action: result.ok ? "controlled.chain.verified" : "controlled.chain.broken", recordType: "chain", recordId: "verification",
    summary: result.ok ? `Ledger verified: ${result.count} entries intact` : `Ledger check FAILED: ${result.problems.length} problem(s), first at entry ${result.problems[0]?.seq}`,
  });
  await batch.commit();
  return record;
}

// ---------------------------------------------------------------- attachments

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const ATTACHMENT_KINDS = ["dea222", "csos", "invoice", "dea41", "dea106", "reverseDistributor", "other"];

/**
 * After the browser uploads a receipt or DEA form under
 * parity/<dept>/controlledSubstances/<entryId>/…, record it against the entry.
 */
async function addAttachment(db, bucket, request) {
  const caller = await resolveCaller(db, request, [P.use, P.manage]);
  const entryId = common.cleanDocId(request.data?.entryId, "Entry");
  const kind = common.cleanEnum(request.data?.kind, ATTACHMENT_KINDS, "document type");
  const path = text(request.data?.path, 500);
  const prefix = paths.filePrefix(caller.departmentId, entryId);
  if (!path.startsWith(prefix) || path.includes("..") || path.length <= prefix.length) {
    throw new HttpsError("invalid-argument", "That file isn't in this entry's folder.");
  }
  const entry = await db.doc(`${paths.entries(caller.departmentId)}/${entryId}`).get();
  if (!entry.exists) throw new HttpsError("not-found", "That entry wasn't found.");
  const file = bucket.file(path);
  const [exists] = await file.exists();
  if (!exists) throw new HttpsError("not-found", "The upload wasn't found. Try again.");
  const [meta] = await file.getMetadata();
  const size = Number(meta.size) || 0;
  if (size > MAX_FILE_BYTES) throw new HttpsError("invalid-argument", "Files must be under 15 MB.");
  const ref = db.collection(paths.attachments(caller.departmentId)).doc(common.cleanDocId(path.slice(prefix.length).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100), "File"));
  const at = nowIso();
  await db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) throw new HttpsError("already-exists", "That file is already attached.");
    tx.create(ref, {
      id: ref.id, entryId, entrySeq: entry.data().seq, kind, path,
      name: text(request.data?.name, 160) || path.split("/").pop(),
      contentType: text(meta.contentType, 100), size, md5Hash: text(meta.md5Hash, 60),
      addedAt: at, addedBy: person(caller),
    });
    audit(db, tx, caller, { action: "controlled.attachment.added", recordType: "entry", recordId: entryId, summary: `Attached ${kind} to entry #${entry.data().seq}` });
  });
  return { attachmentId: ref.id };
}

module.exports = {
  PERMISSIONS: P,
  MODULE_KEY,
  paths,
  addAttachment,
  cancelPending,
  expireStalePending,
  listMedications,
  readAllEntries,
  record,
  reverse,
  saveContainer,
  saveSettings,
  updateDiscrepancy,
  verifyChain,
  witness,
};
