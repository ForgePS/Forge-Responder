/**
 * Permits (IFC section 105): permit types per department, applications, review, fees and
 * payments, issue with a permit number, conditions, required inspections in the
 * Inspections module, documents, renewal, revocation, and the daily expiration job.
 *
 *   permitSettings/main          numbering prefixes, reminder days, signature block
 *   permitTypes/{typeId}         operational or construction permit type: fee, term,
 *                                required inspections, default conditions
 *   permitRecords/{recordId}     one application through its life: submitted -> in review
 *                                -> approved -> issued -> expired/revoked, or denied/withdrawn
 *   permitCounters/{kind-year}   application and permit number counters (transactions)
 *   permitAuditEvents/{id}       every change, written in the change's transaction
 *
 * Every write goes through here; Firestore rules give the browser read access only.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const shared = require("./shared");
const inspections = require("./inspections");

const { text, nowIso, cleanDocId, cleanRequestId, cleanDate } = common;
const { paths, AUDIT } = shared;
const MAX_DOCUMENTS = 30;
const MAX_PAYMENTS = 50;
const MAX_REQUIRED_INSPECTIONS = 10;

const DEFAULT_SETTINGS = {
  permitPrefix: "FP",
  applicationPrefix: "PA",
  padding: 4,
  reminderDays: [30, 7],
  timeZone: "America/Chicago",
  issuingOfficial: "",
  officialTitle: "Fire Marshal",
  permitFooter: "This permit must be kept on the premises and shown to a fire official on request. It is not transferable.",
};

function normalizeSettings(raw) {
  const s = raw || {};
  const days = logic.cleanReminderDays(s.reminderDays);
  return {
    permitPrefix: logic.cleanPrefix(s.permitPrefix, DEFAULT_SETTINGS.permitPrefix),
    applicationPrefix: logic.cleanPrefix(s.applicationPrefix, DEFAULT_SETTINGS.applicationPrefix),
    padding: Math.min(Math.max(Math.round(Number(s.padding)) || DEFAULT_SETTINGS.padding, 3), 6),
    reminderDays: days.length || Array.isArray(s.reminderDays) ? days : DEFAULT_SETTINGS.reminderDays,
    timeZone: text(s.timeZone, 60) || DEFAULT_SETTINGS.timeZone,
    issuingOfficial: text(s.issuingOfficial, 120),
    officialTitle: text(s.officialTitle, 120) || (s.officialTitle === "" ? "" : DEFAULT_SETTINGS.officialTitle),
    permitFooter: text(s.permitFooter, 1000) || (s.permitFooter === "" ? "" : DEFAULT_SETTINGS.permitFooter),
  };
}

const audit = (db, tx, caller, args) => common.auditEvent(db, tx, caller, AUDIT.permits, { recordType: "permit", ...args });

function validTimeZone(zone) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- settings and types

async function saveSettings(db, request) {
  const caller = await shared.caller(db, request, "permitConfig");
  const input = request.data?.settings || {};
  if (input.reminderDays !== undefined && !Array.isArray(input.reminderDays)) throw new HttpsError("invalid-argument", "Reminder days must be a list.");
  const settings = normalizeSettings({ ...input, reminderDays: input.reminderDays ?? DEFAULT_SETTINGS.reminderDays });
  if (input.permitPrefix && settings.permitPrefix !== String(input.permitPrefix).trim().toUpperCase()) {
    throw new HttpsError("invalid-argument", "Number prefixes are 1 to 12 letters or digits.");
  }
  if (input.applicationPrefix && settings.applicationPrefix !== String(input.applicationPrefix).trim().toUpperCase()) {
    throw new HttpsError("invalid-argument", "Number prefixes are 1 to 12 letters or digits.");
  }
  if (settings.permitPrefix === settings.applicationPrefix) throw new HttpsError("invalid-argument", "Use different prefixes for applications and permits.");
  if (!validTimeZone(settings.timeZone)) throw new HttpsError("invalid-argument", "Choose a valid time zone.");
  const ref = db.doc(paths.permitSettings(caller.departmentId));
  await db.runTransaction(async (tx) => {
    tx.set(ref, { ...settings, updatedAt: nowIso(), updatedBy: caller.uid, updatedByName: caller.name });
    audit(db, tx, caller, { action: "permit.settings.saved", recordType: "settings", recordId: "main", summary: "Saved permit settings" });
  });
  return { settings };
}

async function saveType(db, request) {
  const caller = await shared.caller(db, request, "permitConfig");
  const input = request.data?.type || {};
  const d = caller.departmentId;
  const id = input.id ? cleanDocId(input.id, "Permit type") : common.newId("PT");
  const name = text(input.name, 120);
  if (!name) throw new HttpsError("invalid-argument", "Name the permit type.");
  const category = common.cleanEnum(input.category, logic.PERMIT_CATEGORIES, "permit category (operational or construction)");
  const feeMode = common.cleanEnum(input.feeMode, logic.FEE_MODES, "fee", "none");
  const feeAmount = feeMode === "flat" ? logic.money(input.feeAmount) : 0;
  if (feeMode === "flat" && !(feeAmount > 0)) throw new HttpsError("invalid-argument", "Enter the fee amount.");
  const feeScheduleId = feeMode === "schedule" ? cleanDocId(input.feeScheduleId, "Fee schedule") : "";
  const termDays = Math.round(Number(input.termDays || 0));
  if (!Number.isInteger(termDays) || termDays < 0 || termDays > 3650) throw new HttpsError("invalid-argument", "The term is 0 (no set expiration) to 3650 days.");
  const requiredIds = [...new Set((Array.isArray(input.requiredInspectionTypeIds) ? input.requiredInspectionTypeIds : []).map((v) => cleanDocId(v, "Inspection type")))];
  if (requiredIds.length > MAX_REQUIRED_INSPECTIONS) throw new HttpsError("invalid-argument", `A permit type can require at most ${MAX_REQUIRED_INSPECTIONS} inspections.`);
  const defaultConditions = shared.cleanLines(input.defaultConditions);
  const fields = {
    name,
    nameKey: name.toLowerCase(),
    category,
    codeReference: text(input.codeReference, 80),
    description: text(input.description, 1000),
    feeMode,
    feeAmount,
    feeScheduleId,
    termDays,
    renewable: input.renewable !== false,
    inspectionBeforeIssue: Boolean(input.inspectionBeforeIssue) && requiredIds.length > 0,
    defaultConditions,
    active: input.active !== false,
  };
  const ref = db.collection(paths.permitTypes(d)).doc(id);
  const at = nowIso();

  return db.runTransaction(async (tx) => {
    const [snap, sameName, scheduleSnap, typeSnaps] = await Promise.all([
      tx.get(ref),
      tx.get(db.collection(paths.permitTypes(d)).where("nameKey", "==", fields.nameKey).limit(2)),
      feeScheduleId ? tx.get(db.doc(`departments/${d}/inspectionFeeSchedules/${feeScheduleId}`)) : Promise.resolve(null),
      Promise.all(requiredIds.map((tid) => tx.get(db.doc(`departments/${d}/inspectionTypes/${tid}`)))),
    ]);
    if (input.id && !snap.exists) throw new HttpsError("not-found", "That permit type wasn't found.");
    if (sameName.docs.some((doc) => doc.id !== id)) throw new HttpsError("already-exists", "Another permit type has that name.");
    let feeScheduleName = "";
    let scheduleAmount = 0;
    if (feeScheduleId) {
      if (!scheduleSnap.exists) throw new HttpsError("not-found", "That fee schedule wasn't found. Add it under Inspection Fees first.");
      feeScheduleName = text(scheduleSnap.data().name, 120);
      scheduleAmount = logic.money(scheduleSnap.data().amount) || 0;
    }
    const requiredInspections = typeSnaps.map((s, i) => {
      if (!s.exists) throw new HttpsError("not-found", "One of the required inspection types wasn't found.");
      return { id: requiredIds[i], name: text(s.data().name, 120) || "Inspection" };
    });
    const before = snap.exists ? snap.data() : null;
    const record = {
      id,
      ...fields,
      feeScheduleName,
      // The schedule's amount when the type was saved; applications read the schedule again.
      feeAmount: feeMode === "schedule" ? scheduleAmount : fields.feeAmount,
      requiredInspections,
      createdAt: before?.createdAt || at,
      createdBy: before?.createdBy || caller.uid,
      updatedAt: at,
      updatedBy: caller.uid,
      updatedByName: caller.name,
    };
    tx.set(ref, record);
    audit(db, tx, caller, {
      action: before ? "permit.type.updated" : "permit.type.created", recordType: "permitType", recordId: id,
      summary: `${before ? "Updated" : "Added"} permit type ${name}${record.active ? "" : " (inactive)"}`,
    });
    return { typeId: id };
  });
}

// ---------------------------------------------------------------- applications

async function feeFromType(tx, db, d, type) {
  if (type.feeMode === "flat") return { amount: logic.money(type.feeAmount) || 0, source: "type", description: `${type.name} permit fee` };
  if (type.feeMode === "schedule" && type.feeScheduleId) {
    const snap = await tx.get(db.doc(`departments/${d}/inspectionFeeSchedules/${type.feeScheduleId}`));
    if (snap.exists && snap.data().active !== false) {
      return {
        amount: logic.money(snap.data().amount) || 0,
        source: "schedule",
        feeScheduleId: type.feeScheduleId,
        description: text(snap.data().name, 120) || type.feeScheduleName || `${type.name} permit fee`,
      };
    }
    // Schedule removed or switched off: fall back to the amount saved on the type.
    return { amount: logic.money(type.feeAmount) || 0, source: "type", description: type.feeScheduleName || `${type.name} permit fee` };
  }
  return { amount: 0, source: "none", description: "" };
}

function cleanApplicationFields(input) {
  const startDate = cleanDate(input.startDate, "Start date");
  const endDate = cleanDate(input.endDate, "End date");
  if (startDate && endDate && endDate < startDate) throw new HttpsError("invalid-argument", "The end date is before the start date.");
  const description = text(input.description, 4000);
  if (!description) throw new HttpsError("invalid-argument", "Describe the work or activity the permit is for.");
  return {
    applicant: shared.cleanContact(input.applicant, { requireName: true }),
    description,
    siteAddress: text(input.siteAddress, 300),
    startDate,
    endDate,
    notes: text(input.notes, 2000),
  };
}

function withFee(record, fee, payments = record.payments || []) {
  return { ...record, fee, payments, ...logic.feeSummary(fee, payments) };
}

async function createApplication(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const requestId = cleanRequestId(request.data?.requestId);
  const input = request.data?.application || {};
  const d = caller.departmentId;
  const typeId = cleanDocId(input.permitTypeId, "Permit type");
  const occupancyId = input.occupancyId ? cleanDocId(input.occupancyId, "Occupancy") : "";
  const fields = cleanApplicationFields(input);
  if (!occupancyId && !fields.siteAddress) throw new HttpsError("invalid-argument", "Link an occupancy or enter the site address.");
  const ref = db.collection(paths.permitRecords(d)).doc(`PA-${requestId}`);

  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) return { permitId: ref.id, applicationNumber: existing.data().applicationNumber, repeated: true };
    const [typeSnap, settingsSnap] = await Promise.all([
      tx.get(db.collection(paths.permitTypes(d)).doc(typeId)),
      tx.get(db.doc(paths.permitSettings(d))),
    ]);
    if (!typeSnap.exists) throw new HttpsError("not-found", "That permit type wasn't found.");
    const type = typeSnap.data();
    if (type.active === false) throw new HttpsError("failed-precondition", `${type.name} permits aren't being issued (the type is inactive).`);
    const settings = normalizeSettings(settingsSnap.data());
    const occupancy = await shared.readOccupancy(tx, db, d, occupancyId);
    const fee = await feeFromType(tx, db, d, type);
    const year = shared.today(settings.timeZone).slice(0, 4);
    const claim = await shared.claimNumber(tx, db, paths.permitCounters(d), { kind: "application", prefix: settings.applicationPrefix, year, padding: settings.padding });
    const at = nowIso();
    const record = withFee({
      id: ref.id,
      applicationNumber: claim.number,
      permitNumber: "",
      status: "submitted",
      permitTypeId: typeId,
      typeSnapshot: {
        name: type.name,
        category: type.category,
        codeReference: type.codeReference || "",
        termDays: type.termDays || 0,
        renewable: type.renewable !== false,
        inspectionBeforeIssue: Boolean(type.inspectionBeforeIssue),
        requiredInspections: type.requiredInspections || [],
      },
      ...fields,
      occupancyId,
      occupancySnapshot: occupancy,
      address: shared.fullAddress(occupancy, fields.siteAddress),
      conditions: type.defaultConditions || [],
      documents: [],
      inspections: [],
      reviewer: null,
      decision: null,
      issuedAt: "",
      effectiveDate: "",
      expiresOn: "",
      remindersSent: [],
      renewalOf: "",
      renewedById: "",
      submittedAt: at,
      createdAt: at,
      createdBy: caller.uid,
      createdByName: caller.name,
      updatedAt: at,
      history: [shared.historyEntry(caller, "submitted")],
    }, fee, []);
    claim.commit();
    tx.create(ref, record);
    audit(db, tx, caller, {
      action: "permit.application.created", recordId: ref.id,
      summary: `Application ${claim.number}: ${type.name} for ${record.address || fields.applicant.name}`,
    });
    return { permitId: ref.id, applicationNumber: claim.number };
  });
}

/** Run a change on one permit record in a transaction, with the status check and audit. */
async function changePermit(db, caller, permitId, action, change) {
  const ref = db.collection(paths.permitRecords(caller.departmentId)).doc(cleanDocId(permitId, "Permit"));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That permit wasn't found.");
    const record = snap.data();
    if (action && !logic.canTransition(action, record.status)) {
      throw new HttpsError("failed-precondition", `That can't be done while the permit is ${record.status.replace(/_/g, " ")}.`);
    }
    return change(tx, ref, record);
  });
}

async function updateApplication(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const input = request.data?.application || {};
  const fields = cleanApplicationFields(input);
  const occupancyId = input.occupancyId ? cleanDocId(input.occupancyId, "Occupancy") : "";
  if (!occupancyId && !fields.siteAddress) throw new HttpsError("invalid-argument", "Link an occupancy or enter the site address.");
  return changePermit(db, caller, request.data?.permitId, "edit", async (tx, ref, record) => {
    const occupancy = await shared.readOccupancy(tx, db, caller.departmentId, occupancyId);
    tx.update(ref, {
      ...fields,
      occupancyId,
      occupancySnapshot: occupancy,
      address: shared.fullAddress(occupancy, fields.siteAddress),
      updatedAt: nowIso(),
      history: shared.withHistory(record, shared.historyEntry(caller, "edited")),
    });
    audit(db, tx, caller, { action: "permit.application.updated", recordId: ref.id, summary: `Edited application ${record.applicationNumber}` });
    return { permitId: ref.id };
  });
}

async function startReview(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  return changePermit(db, caller, request.data?.permitId, "startReview", async (tx, ref, record) => {
    const at = nowIso();
    tx.update(ref, {
      status: "in_review",
      reviewer: { uid: caller.uid, name: caller.name, startedAt: at },
      updatedAt: at,
      history: shared.withHistory(record, shared.historyEntry(caller, "review started")),
    });
    audit(db, tx, caller, { action: "permit.review.started", recordId: ref.id, summary: `Started review of ${record.applicationNumber}` });
    return { permitId: ref.id };
  });
}

async function decide(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const decision = common.cleanEnum(request.data?.decision, ["approve", "deny"], "decision");
  const note = text(request.data?.note, 2000);
  if (decision === "deny" && !note) throw new HttpsError("invalid-argument", "Give the reason the application is denied. It goes on the denial letter.");
  const conditions = request.data?.conditions === undefined ? null : shared.cleanLines(request.data.conditions);
  return changePermit(db, caller, request.data?.permitId, decision, async (tx, ref, record) => {
    const at = nowIso();
    const status = decision === "approve" ? "approved" : "denied";
    tx.update(ref, {
      status,
      decision: { decision: status, note, byUid: caller.uid, byName: caller.name, at },
      reviewer: record.reviewer || { uid: caller.uid, name: caller.name, startedAt: at },
      ...(conditions ? { conditions } : {}),
      ...(status === "denied" ? { closedAt: at } : {}),
      updatedAt: at,
      history: shared.withHistory(record, shared.historyEntry(caller, status, note)),
    });
    audit(db, tx, caller, {
      action: `permit.${status}`, recordId: ref.id,
      summary: `${status === "approved" ? "Approved" : "Denied"} application ${record.applicationNumber}${note ? `: ${note}` : ""}`,
    });
    return { permitId: ref.id, status };
  });
}

async function updateConditions(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const conditions = shared.cleanLines(request.data?.conditions);
  const note = text(request.data?.note, 500);
  return changePermit(db, caller, request.data?.permitId, "conditions", async (tx, ref, record) => {
    if (record.status === "issued" && !note) throw new HttpsError("invalid-argument", "Say why the conditions of an issued permit are changing.");
    tx.update(ref, {
      conditions,
      updatedAt: nowIso(),
      history: shared.withHistory(record, shared.historyEntry(caller, record.status === "issued" ? "conditions amended" : "conditions updated", note)),
    });
    audit(db, tx, caller, {
      action: "permit.conditions.updated", recordId: ref.id,
      summary: `${record.status === "issued" ? "Amended" : "Updated"} conditions on ${record.permitNumber || record.applicationNumber} (${conditions.length})${note ? `: ${note}` : ""}`,
    });
    return { permitId: ref.id };
  });
}

// ---------------------------------------------------------------- fees and payments

async function setFee(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const amount = logic.money(request.data?.amount);
  if (amount === null) throw new HttpsError("invalid-argument", "Enter the fee amount (0 or more).");
  const reason = text(request.data?.reason, 300);
  if (!reason) throw new HttpsError("invalid-argument", "Say why the fee is changing.");
  return changePermit(db, caller, request.data?.permitId, "fee", async (tx, ref, record) => {
    if (record.fee?.waivedAt) throw new HttpsError("failed-precondition", "The fee was waived.");
    const summary = logic.feeSummary(record.fee, record.payments);
    if (amount < summary.amountPaid) throw new HttpsError("failed-precondition", `${summary.amountPaid.toFixed(2)} has already been paid. Void a payment first.`);
    const fee = { ...record.fee, amount, source: "manual", adjustedReason: reason, adjustedAt: nowIso(), adjustedBy: caller.name, description: record.fee?.description || "Permit fee" };
    tx.update(ref, {
      ...withFee({}, fee, record.payments || []),
      updatedAt: nowIso(),
      history: shared.withHistory(record, shared.historyEntry(caller, `fee set to ${amount.toFixed(2)}`, reason)),
    });
    audit(db, tx, caller, { action: "permit.fee.set", recordId: ref.id, summary: `Fee on ${record.applicationNumber} set to ${amount.toFixed(2)} (was ${(record.fee?.amount || 0).toFixed(2)}): ${reason}` });
    return { permitId: ref.id };
  });
}

async function recordPayment(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const requestId = cleanRequestId(request.data?.requestId);
  const amount = logic.money(request.data?.amount);
  if (!(amount > 0)) throw new HttpsError("invalid-argument", "Enter the amount received.");
  const method = common.cleanEnum(request.data?.method, logic.PAYMENT_METHODS, "payment method");
  const receivedOn = cleanDate(request.data?.receivedOn, "Received on");
  const reference = text(request.data?.reference, 80);
  if (method === "check" && !reference) throw new HttpsError("invalid-argument", "Enter the check number.");
  const paymentId = `PAY-${requestId}`;
  return changePermit(db, caller, request.data?.permitId, "fee", async (tx, ref, record) => {
    const payments = record.payments || [];
    if (payments.some((p) => p.id === paymentId)) return { permitId: ref.id, paymentId, repeated: true };
    if (record.fee?.waivedAt) throw new HttpsError("failed-precondition", "The fee was waived.");
    if (payments.length >= MAX_PAYMENTS) throw new HttpsError("failed-precondition", "This permit has too many payments recorded.");
    const before = logic.feeSummary(record.fee, payments);
    if (amount > before.balanceDue) throw new HttpsError("invalid-argument", `The balance due is ${before.balanceDue.toFixed(2)}.`);
    const at = nowIso();
    const payment = {
      id: paymentId, amount, method, reference, receivedOn: receivedOn || shared.today().slice(0, 10),
      note: text(request.data?.note, 300), recordedAt: at, recordedByUid: caller.uid, recordedByName: caller.name,
    };
    const next = [...payments, payment];
    tx.update(ref, {
      ...withFee({}, record.fee, next),
      updatedAt: at,
      history: shared.withHistory(record, shared.historyEntry(caller, `payment ${amount.toFixed(2)} (${method})`)),
    });
    audit(db, tx, caller, { action: "permit.payment.recorded", recordId: ref.id, summary: `Payment of ${amount.toFixed(2)} by ${method}${reference ? ` #${reference}` : ""} on ${record.applicationNumber}` });
    return { permitId: ref.id, paymentId, ...logic.feeSummary(record.fee, next) };
  });
}

async function voidPayment(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const paymentId = cleanDocId(request.data?.paymentId, "Payment");
  const reason = text(request.data?.reason, 300);
  if (!reason) throw new HttpsError("invalid-argument", "Say why the payment is voided.");
  return changePermit(db, caller, request.data?.permitId, "fee", async (tx, ref, record) => {
    const payments = record.payments || [];
    const payment = payments.find((p) => p.id === paymentId);
    if (!payment) throw new HttpsError("not-found", "That payment wasn't found.");
    if (payment.voidedAt) throw new HttpsError("failed-precondition", "That payment is already voided.");
    const at = nowIso();
    const next = payments.map((p) => (p.id === paymentId ? { ...p, voidedAt: at, voidedByName: caller.name, voidReason: reason } : p));
    tx.update(ref, {
      ...withFee({}, record.fee, next),
      updatedAt: at,
      history: shared.withHistory(record, shared.historyEntry(caller, `payment ${payment.amount.toFixed(2)} voided`, reason)),
    });
    audit(db, tx, caller, { action: "permit.payment.voided", recordId: ref.id, summary: `Voided payment of ${payment.amount.toFixed(2)} on ${record.applicationNumber}: ${reason}` });
    return { permitId: ref.id };
  });
}

async function waiveFee(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const reason = text(request.data?.reason, 300);
  if (!reason) throw new HttpsError("invalid-argument", "Say why the fee is waived.");
  return changePermit(db, caller, request.data?.permitId, "fee", async (tx, ref, record) => {
    if (record.fee?.waivedAt) throw new HttpsError("failed-precondition", "The fee is already waived.");
    const summary = logic.feeSummary(record.fee, record.payments);
    if (!(summary.balanceDue > 0)) throw new HttpsError("failed-precondition", "Nothing is owed.");
    const at = nowIso();
    const fee = { ...record.fee, waivedAt: at, waivedBy: caller.name, waivedReason: reason };
    tx.update(ref, {
      ...withFee({}, fee, record.payments || []),
      updatedAt: at,
      history: shared.withHistory(record, shared.historyEntry(caller, "fee waived", reason)),
    });
    audit(db, tx, caller, { action: "permit.fee.waived", recordId: ref.id, summary: `Waived the ${summary.balanceDue.toFixed(2)} balance on ${record.applicationNumber}: ${reason}` });
    return { permitId: ref.id };
  });
}

// ---------------------------------------------------------------- inspections

async function requestInspections(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const requestId = cleanRequestId(request.data?.requestId);
  const wanted = Array.isArray(request.data?.inspectionTypeIds)
    ? [...new Set(request.data.inspectionTypeIds.map((v) => cleanDocId(v, "Inspection type")))]
    : null;
  if (wanted && wanted.length > MAX_REQUIRED_INSPECTIONS) throw new HttpsError("invalid-argument", "Request fewer inspections at once.");
  const scheduledOn = cleanDate(request.data?.scheduledOn, "Inspection date");
  const suffix = requestId.replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
  return changePermit(db, caller, request.data?.permitId, "inspection", async (tx, ref, record) => {
    const linked = record.inspections || [];
    if (linked.some((l) => l.requestId === requestId)) return { permitId: ref.id, repeated: true, inspections: linked.filter((l) => l.requestId === requestId) };
    const required = record.typeSnapshot?.requiredInspections || [];
    // Default: each required inspection not requested yet.
    const typeIds = wanted || required.map((r) => r.id).filter((id) => !linked.some((l) => l.inspectionTypeId === id && l.status !== "cancelled"));
    if (!typeIds.length) throw new HttpsError("failed-precondition", required.length ? "Every required inspection has been requested. Choose the type to request another." : "Choose the inspection type.");
    const settings = normalizeSettings((await tx.get(db.doc(paths.permitSettings(caller.departmentId)))).data());
    const year = shared.today(settings.timeZone).slice(0, 4);
    const plans = await inspections.prepareInspections(tx, db, caller.departmentId, { inspectionTypeIds: typeIds, occupancyId: record.occupancyId, year });
    const links = inspections.writeInspections(tx, db, caller.departmentId, caller, plans, (plan, i) => ({
      link: {
        source: "permit", permitId: ref.id, permitNumber: record.permitNumber || record.applicationNumber,
        note: `Required for ${record.typeSnapshot?.name || "permit"} ${record.permitNumber || record.applicationNumber}. ${record.description}`.slice(0, 1000),
      },
      scheduledStart: scheduledOn ? `${scheduledOn}T09:00:00.000Z` : "",
      idSuffix: `P${suffix}-${i + 1}`,
    })).map((l) => ({ ...l, requestId }));
    tx.update(ref, {
      inspections: [...linked, ...links],
      updatedAt: nowIso(),
      history: shared.withHistory(record, shared.historyEntry(caller, `inspection requested: ${links.map((l) => `${l.inspectionTypeName} ${l.inspectionNumber}`).join(", ")}`)),
    });
    audit(db, tx, caller, {
      action: "permit.inspection.requested", recordId: ref.id,
      summary: `Requested ${links.map((l) => `${l.inspectionTypeName} (${l.inspectionNumber})`).join(", ")} for ${record.permitNumber || record.applicationNumber}`,
    });
    return { permitId: ref.id, inspections: links };
  });
}

// ---------------------------------------------------------------- issue, revoke, withdraw, renew

async function issue(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const effectiveInput = cleanDate(request.data?.effectiveDate, "Effective date");
  return changePermit(db, caller, request.data?.permitId, "issue", async (tx, ref, record) => {
    const d = caller.departmentId;
    const settings = normalizeSettings((await tx.get(db.doc(paths.permitSettings(d)))).data());
    const linked = await inspections.readLinkedInspections((r) => tx.get(r), db, d, record.inspections || []);
    const todayDay = shared.today(settings.timeZone);
    const effectiveDate = effectiveInput || todayDay;
    if (Math.abs(logic.daysBetween(todayDay, effectiveDate)) > 366) throw new HttpsError("invalid-argument", "The effective date must be within a year of today.");
    const summary = logic.feeSummary(record.fee, record.payments);
    if (!logic.feeSettled(summary)) throw new HttpsError("failed-precondition", `The fee isn't paid (${summary.balanceDue.toFixed(2)} due). Record the payment or waive the fee first.`);
    if (record.typeSnapshot?.inspectionBeforeIssue) {
      const missing = logic.missingInspections(record.typeSnapshot.requiredInspections, linked);
      if (missing.length) throw new HttpsError("failed-precondition", `Required inspections haven't passed: ${missing.map((m) => m.name).join(", ")}.`);
    }
    const claim = await shared.claimNumber(tx, db, paths.permitCounters(d), { kind: "permit", prefix: settings.permitPrefix, year: effectiveDate.slice(0, 4), padding: settings.padding });
    const expiresOn = logic.expirationFor(effectiveDate, record.typeSnapshot?.termDays, record.endDate);
    const at = nowIso();
    claim.commit();
    tx.update(ref, {
      status: "issued",
      permitNumber: claim.number,
      issuedAt: at,
      issuedByUid: caller.uid,
      issuedByName: caller.name,
      effectiveDate,
      expiresOn,
      remindersSent: [],
      inspections: linked.map(({ passed, ...l }) => l),
      signature: { official: settings.issuingOfficial || caller.name, title: settings.officialTitle },
      updatedAt: at,
      history: shared.withHistory(record, shared.historyEntry(caller, `issued ${claim.number}`)),
    });
    audit(db, tx, caller, {
      action: "permit.issued", recordId: ref.id,
      summary: `Issued permit ${claim.number} (${record.typeSnapshot?.name}) to ${record.applicant?.company || record.applicant?.name}${expiresOn ? `, expires ${expiresOn}` : ""}`,
    });
    // A renewal: the permit it renews is marked replaced when its renewal is issued.
    if (record.renewalOf) {
      const prior = db.collection(paths.permitRecords(d)).doc(record.renewalOf);
      tx.set(prior, { renewedById: ref.id, renewedByNumber: claim.number, updatedAt: at }, { merge: true });
    }
    return { permitId: ref.id, permitNumber: claim.number, expiresOn };
  });
}

async function revoke(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const reason = text(request.data?.reason, 1000);
  if (!reason) throw new HttpsError("invalid-argument", "Give the reason the permit is revoked.");
  return changePermit(db, caller, request.data?.permitId, "revoke", async (tx, ref, record) => {
    const at = nowIso();
    tx.update(ref, {
      status: "revoked", revokedAt: at, revokedByName: caller.name, revokeReason: reason, closedAt: at, updatedAt: at,
      history: shared.withHistory(record, shared.historyEntry(caller, "revoked", reason)),
    });
    audit(db, tx, caller, { action: "permit.revoked", recordId: ref.id, summary: `Revoked permit ${record.permitNumber}: ${reason}` });
    return { permitId: ref.id };
  });
}

async function withdraw(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const reason = text(request.data?.reason, 1000);
  if (!reason) throw new HttpsError("invalid-argument", "Say why the application is withdrawn.");
  return changePermit(db, caller, request.data?.permitId, "withdraw", async (tx, ref, record) => {
    const at = nowIso();
    tx.update(ref, {
      status: "withdrawn", withdrawnAt: at, withdrawReason: reason, closedAt: at, updatedAt: at,
      history: shared.withHistory(record, shared.historyEntry(caller, "withdrawn", reason)),
    });
    audit(db, tx, caller, { action: "permit.withdrawn", recordId: ref.id, summary: `Withdrew application ${record.applicationNumber}: ${reason}` });
    return { permitId: ref.id };
  });
}

/** Start a renewal application from an issued or expired permit (same type, applicant and place). */
async function renew(db, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const requestId = cleanRequestId(request.data?.requestId);
  const d = caller.departmentId;
  const priorRef = db.collection(paths.permitRecords(d)).doc(cleanDocId(request.data?.permitId, "Permit"));
  const ref = db.collection(paths.permitRecords(d)).doc(`PA-${requestId}`);
  return db.runTransaction(async (tx) => {
    const [existing, priorSnap] = await Promise.all([tx.get(ref), tx.get(priorRef)]);
    if (existing.exists) return { permitId: ref.id, applicationNumber: existing.data().applicationNumber, repeated: true };
    if (!priorSnap.exists) throw new HttpsError("not-found", "That permit wasn't found.");
    const prior = priorSnap.data();
    if (!logic.canTransition("renew", prior.status)) throw new HttpsError("failed-precondition", "Only issued or expired permits can be renewed.");
    if (prior.typeSnapshot?.renewable === false) throw new HttpsError("failed-precondition", "This type of permit isn't renewable. Start a new application.");
    if (prior.renewalId) {
      const open = await tx.get(db.collection(paths.permitRecords(d)).doc(prior.renewalId));
      if (open.exists && logic.PERMIT_OPEN_STATUSES.includes(open.data().status)) {
        throw new HttpsError("already-exists", `A renewal is already open: ${open.data().applicationNumber}.`);
      }
    }
    const [typeSnap, settingsSnap] = await Promise.all([
      tx.get(db.collection(paths.permitTypes(d)).doc(prior.permitTypeId)),
      tx.get(db.doc(paths.permitSettings(d))),
    ]);
    if (!typeSnap.exists || typeSnap.data().active === false) throw new HttpsError("failed-precondition", "That permit type is no longer issued.");
    const type = typeSnap.data();
    const settings = normalizeSettings(settingsSnap.data());
    const occupancy = await shared.readOccupancy(tx, db, d, prior.occupancyId || "").catch(() => prior.occupancySnapshot || null);
    const fee = await feeFromType(tx, db, d, type);
    const year = shared.today(settings.timeZone).slice(0, 4);
    const claim = await shared.claimNumber(tx, db, paths.permitCounters(d), { kind: "application", prefix: settings.applicationPrefix, year, padding: settings.padding });
    const at = nowIso();
    const record = withFee({
      id: ref.id,
      applicationNumber: claim.number,
      permitNumber: "",
      status: "submitted",
      permitTypeId: prior.permitTypeId,
      typeSnapshot: {
        name: type.name, category: type.category, codeReference: type.codeReference || "", termDays: type.termDays || 0,
        renewable: type.renewable !== false, inspectionBeforeIssue: Boolean(type.inspectionBeforeIssue), requiredInspections: type.requiredInspections || [],
      },
      applicant: prior.applicant,
      description: prior.description,
      siteAddress: prior.siteAddress || "",
      startDate: "",
      endDate: "",
      notes: "",
      occupancyId: occupancy?.id || "",
      occupancySnapshot: occupancy,
      address: shared.fullAddress(occupancy, prior.siteAddress),
      conditions: prior.conditions || type.defaultConditions || [],
      documents: [],
      inspections: [],
      reviewer: null,
      decision: null,
      issuedAt: "",
      effectiveDate: "",
      expiresOn: "",
      remindersSent: [],
      renewalOf: priorRef.id,
      renewalOfNumber: prior.permitNumber,
      renewedById: "",
      submittedAt: at,
      createdAt: at,
      createdBy: caller.uid,
      createdByName: caller.name,
      updatedAt: at,
      history: [shared.historyEntry(caller, `renewal of ${prior.permitNumber}`)],
    }, fee, []);
    claim.commit();
    tx.create(ref, record);
    tx.update(priorRef, {
      renewalId: ref.id,
      renewalNumber: claim.number,
      updatedAt: at,
      history: shared.withHistory(prior, shared.historyEntry(caller, `renewal started: ${claim.number}`)),
    });
    audit(db, tx, caller, { action: "permit.renewal.started", recordId: ref.id, summary: `Renewal ${claim.number} of permit ${prior.permitNumber}` });
    return { permitId: ref.id, applicationNumber: claim.number };
  });
}

// ---------------------------------------------------------------- documents

async function attachDocument(db, bucket, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const permitId = cleanDocId(request.data?.permitId, "Permit");
  const file = await shared.verifyUpload(bucket, caller, { area: "permits", recordId: permitId, file: request.data?.file });
  file.label = text(request.data?.file?.label, 120);
  return changePermit(db, caller, permitId, "documents", async (tx, ref, record) => {
    const documents = record.documents || [];
    if (documents.some((f) => f.id === file.id)) return { permitId: ref.id, fileId: file.id, repeated: true };
    if (documents.length >= MAX_DOCUMENTS) throw new HttpsError("failed-precondition", `A permit can hold at most ${MAX_DOCUMENTS} documents.`);
    tx.update(ref, { documents: [...documents, file], updatedAt: nowIso() });
    audit(db, tx, caller, { action: "permit.document.added", recordId: ref.id, summary: `Added ${file.name} to ${record.permitNumber || record.applicationNumber}` });
    return { permitId: ref.id, fileId: file.id };
  });
}

async function removeDocument(db, bucket, request) {
  const caller = await shared.caller(db, request, "permitProcess");
  const fileId = cleanDocId(request.data?.fileId, "File");
  const removed = await changePermit(db, caller, request.data?.permitId, "documents", async (tx, ref, record) => {
    const file = (record.documents || []).find((f) => f.id === fileId);
    if (!file) throw new HttpsError("not-found", "That document wasn't found.");
    tx.update(ref, { documents: record.documents.filter((f) => f.id !== fileId), updatedAt: nowIso() });
    audit(db, tx, caller, { action: "permit.document.removed", recordId: ref.id, summary: `Removed ${file.name} from ${record.permitNumber || record.applicationNumber}` });
    return file;
  });
  await shared.deleteStored(bucket, removed.path);
  return { removed: fileId };
}

// ---------------------------------------------------------------- daily job

const SYSTEM = (departmentId) => ({ departmentId, uid: "system", name: "Permit reminders" });
const NOTIFY_KEYS = ["managePermits"];
const MAX_RECIPIENTS = 25;

async function permitStaff(db, departmentId) {
  const snaps = await Promise.all(NOTIFY_KEYS.map((key) => db.collection(`departments/${departmentId}/memberGrants`).where(`permissions.${key}`, "==", true).limit(MAX_RECIPIENTS).get()));
  return [...new Set(snaps.flatMap((s) => s.docs.map((doc) => doc.id)))].slice(0, MAX_RECIPIENTS);
}

async function notifyStaff(db, departmentId, key, { title, message, recordId }) {
  const recipients = await permitStaff(db, departmentId);
  const at = nowIso();
  let sent = 0;
  for (const uid of recipients) {
    const id = `NTF-PRM-${key}-${uid}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 140);
    try {
      await db.doc(`departments/${departmentId}/notifications/${id}`).create({
        id, userId: uid, module: "Permits", openPage: "Permits", recordId, status: "unread", title, message, created_at: at,
      });
      sent += 1;
    } catch (error) {
      if (!(error?.code === 6 || /already exists/i.test(String(error?.message)))) throw error;
    }
  }
  return sent;
}

/**
 * Daily: mark issued permits past their expiration date expired, and remind permit staff
 * (in-app notifications) as permits reach each of the department's reminder days.
 * Nothing is sent to applicants automatically.
 */
async function runDailyJob(db, { now = new Date() } = {}) {
  const horizon = logic.addDays(logic.dayIn(now, "UTC"), 366);
  const snap = await db.collectionGroup("permitRecords").where("status", "==", "issued")
    .where("expiresOn", ">", "").where("expiresOn", "<=", horizon).get();
  const settingsCache = new Map();
  const result = { checked: snap.size, expired: 0, reminded: 0 };
  for (const doc of snap.docs) {
    const departmentId = doc.ref.parent.parent?.id;
    if (!departmentId || !doc.data().expiresOn) continue;
    if (!settingsCache.has(departmentId)) {
      settingsCache.set(departmentId, normalizeSettings((await db.doc(paths.permitSettings(departmentId)).get()).data()));
    }
    const settings = settingsCache.get(departmentId);
    const todayDay = logic.dayIn(now, settings.timeZone);
    const caller = SYSTEM(departmentId);
    const outcome = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(doc.ref);
      const permit = fresh.data();
      if (!permit) return null;
      if (logic.isPastExpiration(permit, todayDay)) {
        const at = nowIso();
        tx.update(doc.ref, {
          status: "expired", expiredAt: at, closedAt: at, updatedAt: at,
          history: shared.withHistory(permit, { at, action: "expired", byUid: "system", byName: caller.name }),
        });
        audit(db, tx, caller, { action: "permit.expired", recordId: doc.id, summary: `Permit ${permit.permitNumber} expired on ${permit.expiresOn}` });
        return { kind: "expired", permit };
      }
      const days = logic.dueReminder(permit, todayDay, settings.reminderDays);
      if (days === null) return null;
      // Mark every reminder at or above this one sent, so a late run doesn't send several.
      const sent = [...new Set([...(permit.remindersSent || []), ...settings.reminderDays.filter((d) => d >= days)])];
      tx.update(doc.ref, { remindersSent: sent, lastReminderAt: nowIso() });
      audit(db, tx, caller, { action: "permit.reminder", recordId: doc.id, summary: `Permit ${permit.permitNumber} expires ${permit.expiresOn} (${days}-day reminder)` });
      return { kind: "reminder", days, permit };
    });
    if (!outcome) continue;
    const { permit } = outcome;
    const who = permit.applicant?.company || permit.applicant?.name || "";
    if (outcome.kind === "expired") {
      result.expired += 1;
      await notifyStaff(db, departmentId, `${doc.id}-expired`, {
        recordId: doc.id,
        title: "Permit expired",
        message: `${permit.permitNumber} ${permit.typeSnapshot?.name || ""} for ${who} expired ${permit.expiresOn}.${permit.typeSnapshot?.renewable === false ? "" : " Start a renewal if it is still needed."}`,
      });
    } else {
      result.reminded += 1;
      await notifyStaff(db, departmentId, `${doc.id}-${outcome.days}`, {
        recordId: doc.id,
        title: "Permit expiring",
        message: `${permit.permitNumber} ${permit.typeSnapshot?.name || ""} for ${who} expires ${permit.expiresOn}.`,
      });
    }
  }
  return result;
}

const ACTIONS = {
  saveSettings,
  saveType,
  createApplication,
  updateApplication,
  startReview,
  decide,
  updateConditions,
  setFee,
  recordPayment,
  voidPayment,
  waiveFee,
  requestInspections,
  issue,
  revoke,
  withdraw,
  renew,
};
const FILE_ACTIONS = { attachDocument, removeDocument };

module.exports = {
  DEFAULT_SETTINGS,
  normalizeSettings,
  ...ACTIONS,
  ...FILE_ACTIONS,
  ACTIONS,
  FILE_ACTIONS,
  runDailyJob,
};
