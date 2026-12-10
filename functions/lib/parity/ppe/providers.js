/**
 * PPE & SCBA: Independent Service Providers, work orders and billing.
 *
 *   ppeProviders/{providerId}     the directory: contact details, services offered, and the
 *                                 "verified ISP" flag (verified by whom, and until when)
 *   ppeWorkOrders/{workOrderId}   a batch of items sent out to a provider; each line comes
 *                                 back with what was done, findings, the result and its charge;
 *                                 then the provider's invoice is recorded against it
 *
 * Sending items out marks each one Out for service on the work order; recording a return
 * writes each item's care dates (logic.applyService) and puts it back in service, keeps it
 * out, or retires it, with a history event per item, in one transaction.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const {
  SERVICE, MANAGE, paths, resolveCaller, ruleError, audit, readSettings, dueFields, optionalDate, optionalMoney,
  describeItem, checkFiles,
} = require("./shared");

const { text, nowIso, cleanDocId, cleanRequestId } = common;
const MAX_ITEMS = 100;
const PROVIDER_SERVICES = [...logic.SERVICE_TYPES, "flow_test", "hydro_test"];

// ---------------------------------------------------------------- providers

function cleanProvider(input = {}) {
  const name = text(input.name, 120);
  if (!name) throw new HttpsError("invalid-argument", "Give the provider's name.");
  const email = text(input.email, 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError("invalid-argument", "That email address doesn't look right.");
  const services = [...new Set((Array.isArray(input.services) ? input.services : []).map((s) => text(s, 30)))];
  if (services.some((s) => !PROVIDER_SERVICES.includes(s))) throw new HttpsError("invalid-argument", "Choose services from the list.");
  const verifiedIsp = input.verifiedIsp === true;
  const verifiedBy = text(input.verifiedBy, 120);
  const verifiedThrough = optionalDate(input.verifiedThrough, "Verified through");
  if (verifiedIsp && !verifiedBy) throw new HttpsError("invalid-argument", "Say who verified the provider (the certification organization).");
  return {
    name,
    contactName: text(input.contactName, 120),
    phone: text(input.phone, 40),
    email,
    address: text(input.address, 300),
    accountNumber: text(input.accountNumber, 60),
    services,
    verifiedIsp,
    verifiedBy: verifiedIsp ? verifiedBy : "",
    verifiedThrough: verifiedIsp ? verifiedThrough : "",
    notes: text(input.notes, 2000),
    active: input.active !== false,
  };
}

async function saveProvider(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const input = request.data?.provider || {};
  const fields = cleanProvider(input);
  const existingId = input.id ? cleanDocId(input.id, "Service provider") : "";
  const providerId = existingId || common.newId("ISP");
  const ref = db.doc(`${paths.providers(caller.departmentId)}/${providerId}`);
  const at = nowIso();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (existingId && !snap.exists) throw new HttpsError("not-found", "That service provider wasn't found.");
    if (snap.exists) {
      tx.update(ref, { ...fields, updatedAt: at, updatedBy: caller.uid });
    } else {
      tx.create(ref, { id: providerId, ...fields, createdAt: at, createdBy: caller.uid, createdByName: caller.name, updatedAt: at, updatedBy: caller.uid });
    }
    const before = snap.exists ? snap.data() : null;
    const ispChange = before && before.verifiedIsp !== fields.verifiedIsp ? ` (verified ISP ${fields.verifiedIsp ? "on" : "off"})` : "";
    audit(db, tx, caller, {
      action: snap.exists ? "ppe.provider.updated" : "ppe.provider.created", recordType: "ppeProvider", recordId: providerId,
      summary: `${snap.exists ? "Updated" : "Added"} service provider ${fields.name}${ispChange}`,
    });
  });
  return { providerId };
}

// ---------------------------------------------------------------- work orders

function cleanServiceList(values, label) {
  const list = [...new Set((Array.isArray(values) ? values : []).map((s) => text(s, 30)).filter(Boolean))];
  if (list.some((s) => !logic.SERVICE_TYPES.includes(s))) throw new HttpsError("invalid-argument", `Choose ${label} from the list.`);
  return list;
}

/** Send a batch of items to a provider. The work order id comes from the request id, so a retry acts once. */
async function createWorkOrder(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const requestId = cleanRequestId(request.data?.requestId);
  const providerId = cleanDocId(request.data?.providerId, "Service provider");
  const itemIds = [...new Set((Array.isArray(request.data?.itemIds) ? request.data.itemIds : []).map((id) => cleanDocId(id, "Gear item")))];
  if (!itemIds.length) throw new HttpsError("invalid-argument", "Choose the gear to send.");
  if (itemIds.length > MAX_ITEMS) throw new HttpsError("invalid-argument", `Send at most ${MAX_ITEMS} items on one work order.`);
  const requested = cleanServiceList(request.data?.requestedServices, "the services");
  if (!requested.length) throw new HttpsError("invalid-argument", "Choose what the provider should do.");
  const sentOn = optionalDate(request.data?.sentOn, "Sent on") || logic.isoDate();
  const expectedBack = optionalDate(request.data?.expectedBack, "Expected back");
  if (expectedBack && expectedBack < sentOn) throw new HttpsError("invalid-argument", "Expected back can't be before the date sent.");
  const notes = text(request.data?.notes, 1000);
  const d = caller.departmentId;
  const workOrderId = `WO-${requestId}`;
  const ref = db.doc(`${paths.workOrders(d)}/${workOrderId}`);

  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) {
      if (existing.data().createdBy !== caller.uid) throw new HttpsError("already-exists", "That request id was already used for something else.");
      return { workOrderId, replayed: true };
    }
    const providerSnap = await tx.get(db.doc(`${paths.providers(d)}/${providerId}`));
    if (!providerSnap.exists) throw new HttpsError("not-found", "That service provider wasn't found.");
    const provider = providerSnap.data();
    if (provider.active === false) throw new HttpsError("failed-precondition", `${provider.name} is marked inactive.`);
    const itemSnaps = await Promise.all(itemIds.map((id) => tx.get(db.doc(`${paths.items(d)}/${id}`))));
    const settings = await readSettings(db, d, tx);
    const items = itemSnaps.map((snap) => {
      if (!snap.exists) throw new HttpsError("not-found", "A chosen gear item wasn't found.");
      const item = { id: snap.id, ...snap.data() };
      if (item.status === "retired") throw new HttpsError("failed-precondition", `${describeItem(item)} is retired.`);
      if (item.workOrderId) throw new HttpsError("failed-precondition", `${describeItem(item)} is already out on work order ${item.workOrderId}.`);
      return item;
    });
    const at = nowIso();
    const number = `${sentOn.replace(/-/g, "")}-${requestId.slice(0, 4).toUpperCase()}`;
    const lines = items.map((item) => ({
      itemId: item.id, itemNumber: item.itemNumber || "", category: item.category, serialNumber: item.serialNumber || "",
      assigneeName: item.assignee?.personName || item.assignee?.stationName || "",
      statusBefore: item.status, returned: false, returnedOn: "", services: [], result: "", findings: "", disposition: "", charge: null,
    }));
    for (const item of items) {
      const update = {
        status: item.status === "contaminated" ? "contaminated" : "out_for_service",
        statusSince: at,
        statusReason: `Sent to ${provider.name}`,
        workOrderId,
        workOrder: { id: workOrderId, number, providerId, providerName: provider.name, sentOn },
      };
      tx.update(db.doc(`${paths.items(d)}/${item.id}`), { ...update, ...dueFields({ ...item, ...update }, settings), version: (item.version || 1) + 1, updatedAt: at, updatedBy: caller.uid });
      tx.create(db.doc(`${paths.events(d)}/E-${requestId}-${item.id}`), {
        id: `E-${requestId}-${item.id}`, itemId: item.id, itemNumber: item.itemNumber || "", category: item.category, requestId,
        type: "sent_for_service", fromStatus: item.status, toStatus: update.status, at, actorUid: caller.uid, actorName: caller.name,
        workOrderId, providerId, providerName: provider.name, requestedServices: requested,
      });
    }
    tx.create(ref, {
      id: workOrderId,
      number,
      providerId,
      providerName: provider.name,
      providerVerifiedIsp: provider.verifiedIsp === true,
      requestedServices: requested,
      sentOn,
      expectedBack,
      notes,
      status: "open",
      lines,
      itemIds: items.map((i) => i.id),
      ...logic.workOrderTotals(lines),
      billingStatus: "unbilled",
      invoice: null,
      createdAt: at,
      createdBy: caller.uid,
      createdByName: caller.name,
      updatedAt: at,
    });
    audit(db, tx, caller, {
      action: "ppe.workOrder.created", recordType: "ppeWorkOrder", recordId: workOrderId,
      summary: `Sent ${items.length} item${items.length === 1 ? "" : "s"} to ${provider.name} for ${requested.map((s) => logic.SERVICE_LABELS[s].toLowerCase()).join(", ")} (work order ${number})`,
    });
    return { workOrderId, number, replayed: false };
  });
}

/**
 * Record items coming back. Each return: { itemId, services: [types done], result (for
 * inspections: pass/fail), findings, charge, disposition: in_service | out_for_service | retire }.
 */
async function returnWorkOrderItems(db, request) {
  const caller = await resolveCaller(db, request, SERVICE);
  const requestId = cleanRequestId(request.data?.requestId);
  const workOrderId = cleanDocId(request.data?.workOrderId, "Work order");
  const returnedOn = optionalDate(request.data?.returnedOn, "Returned on") || logic.isoDate();
  if (returnedOn > logic.isoDate()) throw new HttpsError("invalid-argument", "Returned on can't be in the future.");
  const returns = (Array.isArray(request.data?.returns) ? request.data.returns : []).map((r) => {
    const services = cleanServiceList(r?.services, "the work done");
    const hasInspection = services.some((s) => logic.INSPECTION_TYPES.includes(s));
    const result = hasInspection ? text(r?.result, 10) : "";
    if (hasInspection && !["pass", "fail"].includes(result)) throw new HttpsError("invalid-argument", "Choose pass or fail for each inspection.");
    const disposition = text(r?.disposition, 20) || (result === "fail" ? "out_for_service" : "in_service");
    if (!["in_service", "out_for_service", "retire"].includes(disposition)) throw new HttpsError("invalid-argument", "Choose what happens to each item.");
    const findings = text(r?.findings, 2000);
    if ((result === "fail" || disposition === "retire") && !findings) throw new HttpsError("invalid-argument", "Give the findings for items that failed or are retired.");
    if (result === "fail" && disposition === "in_service") throw new HttpsError("invalid-argument", "An item that failed inspection can't go straight back in service.");
    return { itemId: cleanDocId(r?.itemId, "Gear item"), services, result, findings, disposition, charge: optionalMoney(r?.charge, "Charge") };
  });
  if (!returns.length) throw new HttpsError("invalid-argument", "Choose the items that came back.");
  if (new Set(returns.map((r) => r.itemId)).size !== returns.length) throw new HttpsError("invalid-argument", "List each item once.");
  const d = caller.departmentId;
  const ref = db.doc(`${paths.workOrders(d)}/${workOrderId}`);
  const firstEvent = db.doc(`${paths.events(d)}/E-${requestId}-${returns[0].itemId}`);

  try {
    return await db.runTransaction(async (tx) => {
      const [snap, prior] = await Promise.all([tx.get(ref), tx.get(firstEvent)]);
      if (prior.exists) {
        if (prior.data().actorUid !== caller.uid || prior.data().workOrderId !== workOrderId) throw new HttpsError("already-exists", "That request id was already used for something else.");
        return { workOrderId, replayed: true, status: snap.data()?.status || "" };
      }
      if (!snap.exists) throw new HttpsError("not-found", "That work order wasn't found.");
      const wo = snap.data();
      if (!["open", "partly_returned"].includes(wo.status)) throw new HttpsError("failed-precondition", "That work order is closed.");
      const lines = wo.lines.map((l) => ({ ...l }));
      for (const r of returns) {
        const line = lines.find((l) => l.itemId === r.itemId);
        if (!line) throw new HttpsError("invalid-argument", "An item isn't on this work order.");
        if (line.returned) throw new HttpsError("failed-precondition", `${line.itemNumber || r.itemId} was already recorded as returned.`);
      }
      const itemSnaps = await Promise.all(returns.map((r) => tx.get(db.doc(`${paths.items(d)}/${r.itemId}`))));
      const settings = await readSettings(db, d, tx);
      const at = nowIso();
      returns.forEach((r, i) => {
        const snapItem = itemSnaps[i];
        const line = lines.find((l) => l.itemId === r.itemId);
        Object.assign(line, { returned: true, returnedOn, services: r.services, result: r.result, findings: r.findings, disposition: r.disposition, charge: r.charge });
        if (!snapItem.exists) return; // Deleted meanwhile: the line is still closed for billing.
        const item = { id: snapItem.id, ...snapItem.data() };
        // Apply each service in turn (inspections carry the result).
        let state = { ...item, workOrderId: "" };
        for (const type of r.services) {
          const changes = logic.applyService(state, {
            type, performedOn: returnedOn, findings: r.findings,
            result: logic.INSPECTION_TYPES.includes(type) ? r.result : "",
          });
          state = { ...state, ...changes };
        }
        const update = { last: state.last || {}, contaminatedAt: state.contaminatedAt || "", openProblem: state.openProblem || null, workOrderId: "", workOrder: null };
        if (r.disposition === "retire") {
          Object.assign(update, { status: "retired", retiredAt: at, retirementReason: r.findings, seat: null, seatKey: "", assignee: { kind: "", personId: "", personName: "", uid: "", stationName: "" }, assigneePersonId: "", assigneeUid: "" });
        } else if (r.disposition === "out_for_service") {
          update.status = "out_for_service";
          if (!update.openProblem) update.openProblem = { kind: "service", description: r.findings || `Not returned to service by ${wo.providerName}`, at: returnedOn };
        } else {
          if (update.contaminatedAt) throw new HttpsError("failed-precondition", `${describeItem(item)} was contaminated. Record its advanced or specialized cleaning, or keep it out of service.`);
          update.status = "in_service";
          update.openProblem = null;
        }
        Object.assign(update, { statusSince: at, statusReason: r.disposition === "retire" ? r.findings : r.disposition === "out_for_service" ? update.openProblem.description : "" });
        tx.update(snapItem.ref, { ...update, ...dueFields({ ...item, ...update }, settings), version: (item.version || 1) + 1, updatedAt: at, updatedBy: caller.uid });
        tx.create(db.doc(`${paths.events(d)}/E-${requestId}-${r.itemId}`), {
          id: `E-${requestId}-${r.itemId}`, itemId: r.itemId, itemNumber: item.itemNumber || "", category: item.category, requestId,
          type: r.disposition === "retire" ? "retired" : "returned_from_service",
          fromStatus: item.status, toStatus: update.status, at, actorUid: caller.uid, actorName: caller.name,
          workOrderId, providerId: wo.providerId, providerName: wo.providerName, verifiedIsp: wo.providerVerifiedIsp === true,
          services: r.services, result: r.result, findings: r.findings, performedOn: returnedOn, charge: r.charge,
          reason: r.disposition === "retire" ? r.findings : "",
        });
      });
      const totals = logic.workOrderTotals(lines);
      const status = totals.returnedCount === totals.lineCount ? "returned" : "partly_returned";
      tx.update(ref, { lines, ...totals, status, ...(status === "returned" ? { returnedOn } : {}), updatedAt: at });
      audit(db, tx, caller, {
        action: "ppe.workOrder.returned", recordType: "ppeWorkOrder", recordId: workOrderId,
        summary: `${returns.length} item${returns.length === 1 ? "" : "s"} back from ${wo.providerName} on ${returnedOn} (work order ${wo.number}); ${totals.returnedCount} of ${totals.lineCount} returned`,
      });
      return { workOrderId, status, replayed: false, ...totals };
    });
  } catch (error) {
    throw ruleError(error);
  }
}

/** Record the provider's invoice for a work order (and payment), optionally with the invoice document. */
async function recordInvoice(db, request, bucket) {
  const caller = await resolveCaller(db, request, MANAGE);
  const workOrderId = cleanDocId(request.data?.workOrderId, "Work order");
  const input = request.data?.invoice || {};
  const number = text(input.number, 60);
  if (!number) throw new HttpsError("invalid-argument", "Give the invoice number.");
  const invoiceDate = optionalDate(input.invoiceDate, "Invoice date") || logic.isoDate();
  const status = text(input.status, 10) || "invoiced";
  if (!["invoiced", "paid"].includes(status)) throw new HttpsError("invalid-argument", "Choose invoiced or paid.");
  const paidOn = status === "paid" ? optionalDate(input.paidOn, "Paid on") || logic.isoDate() : "";
  const charges = input.charges && typeof input.charges === "object" ? input.charges : {};
  const files = await checkFiles(bucket, input.document ? [input.document] : [], paths.workOrderFiles(caller.departmentId, workOrderId), { max: 1 });
  const ref = db.doc(`${paths.workOrders(caller.departmentId)}/${workOrderId}`);
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That work order wasn't found.");
    const wo = snap.data();
    if (wo.status === "cancelled") throw new HttpsError("failed-precondition", "That work order was cancelled.");
    const lines = wo.lines.map((l) => {
      if (!(l.itemId in charges)) return l;
      return { ...l, charge: optionalMoney(charges[l.itemId], "Charge") };
    });
    const totals = logic.workOrderTotals(lines);
    const amount = input.amount === undefined || input.amount === "" || input.amount === null ? totals.total : optionalMoney(input.amount, "Invoice amount");
    const invoice = {
      number, invoiceDate, amount, status, paidOn, note: text(input.note, 500),
      document: files[0] || wo.invoice?.document || null,
      recordedAt: at, recordedBy: caller.uid, recordedByName: caller.name,
    };
    tx.update(ref, { lines, ...totals, invoice, billingStatus: status, updatedAt: at });
    audit(db, tx, caller, {
      action: `ppe.workOrder.${status}`, recordType: "ppeWorkOrder", recordId: workOrderId,
      summary: `Invoice ${number} from ${wo.providerName} for ${amount === null ? "no amount" : `$${amount.toFixed(2)}`} ${status === "paid" ? `paid ${paidOn}` : "recorded"}${amount !== null && Math.abs(amount - totals.total) > 0.004 ? ` (line charges total $${totals.total.toFixed(2)})` : ""}`,
    });
    return { workOrderId, billingStatus: status, total: totals.total, amount };
  });
}

/** Cancel a work order nothing has come back on: every item goes back to its status before it was sent. */
async function cancelWorkOrder(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const workOrderId = cleanDocId(request.data?.workOrderId, "Work order");
  const reason = text(request.data?.reason, 500);
  if (!reason) throw new HttpsError("invalid-argument", "Say why the work order is cancelled.");
  const d = caller.departmentId;
  const ref = db.doc(`${paths.workOrders(d)}/${workOrderId}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That work order wasn't found.");
    const wo = snap.data();
    if (wo.status !== "open") throw new HttpsError("failed-precondition", "Only a work order with nothing returned yet can be cancelled.");
    const itemSnaps = await Promise.all(wo.lines.map((l) => tx.get(db.doc(`${paths.items(d)}/${l.itemId}`))));
    const settings = await readSettings(db, d, tx);
    const at = nowIso();
    wo.lines.forEach((line, i) => {
      const s = itemSnaps[i];
      if (!s.exists || s.data().workOrderId !== workOrderId) return;
      const item = { id: s.id, ...s.data() };
      const status = line.statusBefore === "retired" ? "out_for_service" : (item.contaminatedAt ? "contaminated" : line.statusBefore || "in_service");
      const update = { status, statusSince: at, statusReason: "", workOrderId: "", workOrder: null };
      tx.update(s.ref, { ...update, ...dueFields({ ...item, ...update }, settings), version: (item.version || 1) + 1, updatedAt: at, updatedBy: caller.uid });
      tx.create(db.doc(`${paths.events(d)}/${workOrderId}-X-${item.id}`), {
        id: `${workOrderId}-X-${item.id}`, itemId: item.id, itemNumber: item.itemNumber || "", category: item.category,
        type: "work_order_cancelled", fromStatus: item.status, toStatus: status, at, actorUid: caller.uid, actorName: caller.name,
        workOrderId, providerName: wo.providerName, reason,
      });
    });
    tx.update(ref, { status: "cancelled", cancelReason: reason, cancelledAt: at, cancelledBy: caller.uid, updatedAt: at });
    audit(db, tx, caller, {
      action: "ppe.workOrder.cancelled", recordType: "ppeWorkOrder", recordId: workOrderId,
      summary: `Cancelled work order ${wo.number} with ${wo.providerName}: ${reason}`,
    });
    return { workOrderId, status: "cancelled" };
  });
}

module.exports = {
  PROVIDER_SERVICES,
  saveProvider,
  createWorkOrder,
  returnWorkOrderItems,
  recordInvoice,
  cancelWorkOrder,
};
