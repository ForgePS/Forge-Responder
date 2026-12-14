/**
 * Fire investigations (NFPA 921 / NFPA 1033). Plan module "investigations".
 *
 * Data (all under departments/{departmentId}/, written by these callables only; browsers
 * read through firestore.rules parityIncidentReviewsReadable()):
 *   fireInvestigationCases/{caseId}          the case file: NERIS link, investigators, status and
 *                                            its history, scene, origin, cause, hypotheses, narrative,
 *                                            law enforcement referral, counts
 *   fireInvestigationEvidence/{evidenceId}   evidence items. What was recorded at collection never
 *                                            changes; `custody` is a projection of the custody log
 *   fireInvestigationCustody/{entryId}       chain of custody: append-only, one sequence per item,
 *                                            each entry hash-chained to the one before. A mistake is
 *                                            fixed with a "void" entry, never an edit
 *   fireInvestigationPhotos/{photoId}        photo and document log (files in Storage under
 *                                            parity/{d}/incidentReviews/investigations/{caseId}/)
 *   fireInvestigationInterviews/{id}         witness and interview log
 *   fireInvestigationLabSubmissions/{id}     lab submissions and, as their own entries, lab results
 *   fireInvestigationCounters/{year}         case numbers (FI-2026-0001)
 *   fireInvestigationAuditEvents/{id}        who did what, written in the same transaction
 *
 * Log entries (photos, interviews, lab) are never edited: a correction is a new entry with
 * `correctsId` and a reason, and the page shows the original as corrected. A case's facts
 * can be edited while it's open; closing locks them until a manager reopens the case.
 * Custody can still be recorded on a closed case (evidence is released or destroyed later).
 *
 * The NERIS report is read when a case opens, to copy its fire facts. Nothing is written
 * back to the report.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const { readMembers, cleanBool, ruleError, verifyUpload } = require("./shared");
const { readNerisReport, listNerisReports } = require("./nerisSource");

const { text, nowIso, cleanDocId, cleanRequestId, cleanDate, cleanEnum } = common;

const MODULE_KEY = "investigations";
const VIEW = ["viewInvestigations", "manageInvestigations"];
const MANAGE = ["manageInvestigations"];
const AUDIT = "fireInvestigationAuditEvents";
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const DOCUMENT_TYPES = [...PHOTO_TYPES, "application/pdf"];
const MAX_HYPOTHESES = 30;
const MAX_INVESTIGATORS = 12;
const MAX_LAB_ITEMS = 30;

const col = (d, name) => `departments/${d}/fireInvestigation${name}`;
const paths = {
  cases: (d) => col(d, "Cases"),
  evidence: (d) => col(d, "Evidence"),
  custody: (d) => col(d, "Custody"),
  photos: (d) => col(d, "Photos"),
  interviews: (d) => col(d, "Interviews"),
  lab: (d) => col(d, "LabSubmissions"),
  counters: (d) => col(d, "Counters"),
  filePrefix: (d, caseId) => `parity/${d}/incidentReviews/investigations/${caseId}/`,
};

const resolve = (db, request, anyOf = MANAGE) => common.resolveCaller(db, request, {
  moduleKey: MODULE_KEY,
  anyOf,
  message: anyOf === MANAGE ? "You need permission to work fire investigations." : "You need permission to view fire investigations.",
});

const audit = (db, tx, caller, action, recordType, recordId, summary, details) =>
  common.auditEvent(db, tx, caller, AUDIT, { action: `investigation.${action}`, recordType, recordId, summary, details });

const pad = (n, width) => String(n).padStart(width, "0");

/** Read a case in a transaction; throws when missing. */
async function readCase(tx, db, d, caseId) {
  const ref = db.collection(paths.cases(d)).doc(caseId);
  const snap = await tx.get(ref);
  if (!snap.exists) throw new HttpsError("not-found", "That case wasn't found.");
  return { ref, data: snap.data() };
}

function assertOpen(c) {
  if (c.status === "closed") throw new HttpsError("failed-precondition", `Case ${c.caseNumber} is closed. Reopen it to change it.`);
}

/**
 * Run a create-once action: the record id comes from the browser's request id, so a
 * retried request returns the first result instead of recording twice.
 */
async function createOnce(db, caller, ref, work) {
  const replay = (snap) => {
    const prior = snap.data();
    if (prior.createdBy !== caller.uid) throw new HttpsError("already-exists", "That request id was already used.");
    const numbers = ["caseNumber", "itemNumber", "photoNumber", "interviewNumber", "submissionNumber", "seq"]
      .filter((k) => prior[k] !== undefined).map((k) => [k, prior[k]]);
    return { id: ref.id, replayed: true, ...Object.fromEntries(numbers) };
  };
  try {
    return await db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists) return replay(existing);
      return work(tx);
    });
  } catch (error) {
    if (!(error instanceof HttpsError) && !(error instanceof logic.ReviewRuleError)) {
      const after = await ref.get().catch(() => null);
      if (after?.exists) return replay(after);
    }
    throw ruleError(error);
  }
}

function stamp(caller, at) {
  return { createdAt: at, createdBy: caller.uid, createdByName: caller.name };
}

// ---------------------------------------------------------------- case fields

function cleanScene(input = {}) {
  return {
    arrivalAt: logic.isoDateTime(input.arrivalAt) || "",
    weather: text(input.weather, 200),
    propertyType: text(input.propertyType, 120),
    occupancy: text(input.occupancy, 160),
    construction: text(input.construction, 160),
    stories: text(input.stories, 10),
    occupiedAtTime: cleanEnum(input.occupiedAtTime, ["", "yes", "no", "unknown"], "occupied answer", ""),
    utilities: text(input.utilities, 300),
    securedBy: text(input.securedBy, 160),
    examinedAt: logic.isoDateTime(input.examinedAt) || "",
    releasedAt: logic.isoDateTime(input.releasedAt) || "",
    releasedTo: text(input.releasedTo, 160),
    notes: text(input.notes, 4000),
  };
}

function cleanOrigin(input = {}) {
  return {
    area: text(input.area, 300),
    point: text(input.point, 300),
    floor: text(input.floor, 10),
    room: text(input.room, 120),
    determinedBy: text(input.determinedBy, 2000),
  };
}

function cleanCause(input = {}) {
  return {
    classification: cleanEnum(input.classification, ["", ...logic.CAUSE_CLASSES], "cause classification", ""),
    certainty: cleanEnum(input.certainty, ["", ...logic.CAUSE_CERTAINTY], "level of certainty", ""),
    heatSource: text(input.heatSource, 300),
    firstFuel: text(input.firstFuel, 300),
    ignitionSequence: text(input.ignitionSequence, 3000),
    contributingFactors: text(input.contributingFactors, 2000),
  };
}

function cleanReferral(input = {}) {
  const referred = cleanBool(input.referred);
  return {
    referred,
    agency: text(input.agency, 160),
    agencyCaseNumber: text(input.agencyCaseNumber, 80),
    referredOn: cleanDate(input.referredOn, "Referral date"),
    contact: text(input.contact, 200),
    reason: text(input.reason, 2000),
  };
}

function cleanHypotheses(list, previous = [], caller, at) {
  if (list === undefined) return previous;
  if (!Array.isArray(list)) throw new HttpsError("invalid-argument", "Hypotheses must be a list.");
  if (list.length > MAX_HYPOTHESES) throw new HttpsError("invalid-argument", `Keep at most ${MAX_HYPOTHESES} hypotheses.`);
  const before = new Map(previous.map((h) => [h.id, h]));
  return list.map((h, i) => {
    const statement = text(h?.statement, 1000);
    if (!statement) throw new HttpsError("invalid-argument", `Hypothesis ${i + 1} needs a statement.`);
    const id = /^[A-Za-z0-9_-]{1,40}$/.test(String(h?.id || "")) ? String(h.id) : `H${Date.now().toString(36)}${i}`;
    const next = {
      id,
      statement,
      testing: text(h?.testing, 3000),
      result: cleanEnum(h?.result, logic.HYPOTHESIS_RESULTS, "hypothesis result", "untested"),
      notes: text(h?.notes, 2000),
    };
    const old = before.get(id);
    const changed = !old || ["statement", "testing", "result", "notes"].some((k) => old[k] !== next[k]);
    return { ...next, updatedAt: changed ? at : old.updatedAt, updatedBy: changed ? caller.name : old.updatedBy };
  });
}

// ---------------------------------------------------------------- sources

/** NERIS reports to open a case from (fire reports first). */
async function sources(db, request) {
  const caller = await resolve(db, request);
  const reports = await listNerisReports(db, caller.departmentId);
  return { reports };
}

// ---------------------------------------------------------------- cases

async function openCase(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const requestId = cleanRequestId(data.requestId);
  const nerisReportId = data.nerisReportId ? text(data.nerisReportId, 120) : "";
  const d = caller.departmentId;
  const report = nerisReportId ? await readNerisReport(db, d, nerisReportId) : null;
  if (nerisReportId && !report) throw new HttpsError("not-found", "That NERIS report wasn't found.");
  const prefill = report ? logic.investigationPrefill(report) : null;
  const title = text(data.title, 200) || (prefill ? [prefill.incidentType, prefill.address].filter(Boolean).join(" at ") : "");
  if (!title) throw new HttpsError("invalid-argument", "Give the case a title, or start it from a NERIS report.");
  const incidentDate = prefill?.incidentDate ? prefill.incidentDate.slice(0, 10) : cleanDate(data.incidentDate, "Incident date");
  const address = prefill?.address || text(data.address, 200);
  const uids = Array.isArray(data.investigatorUids) ? data.investigatorUids : [];
  if (uids.length > MAX_INVESTIGATORS) throw new HttpsError("invalid-argument", `Assign at most ${MAX_INVESTIGATORS} investigators.`);
  const ref = db.collection(paths.cases(d)).doc(`FI-${requestId}`);
  const at = nowIso();
  const year = (/^\d{4}/.test(incidentDate) ? incidentDate : at).slice(0, 4);

  const result = await createOnce(db, caller, ref, async (tx) => {
    const counterRef = db.collection(paths.counters(d)).doc(year);
    const [counter, investigators, existing] = await Promise.all([
      tx.get(counterRef),
      readMembers(db, d, uids.length ? uids : [caller.uid], { tx, label: "Investigator" }),
      nerisReportId ? tx.get(db.collection(paths.cases(d)).where("nerisReportId", "==", nerisReportId).limit(5)) : null,
    ]);
    const openOne = existing?.docs.map((s) => s.data()).find((c) => c.status !== "closed");
    if (openOne) throw new HttpsError("already-exists", `Case ${openOne.caseNumber} is already open for this report.`);
    const leadUid = investigators.some((m) => m.uid === data.leadUid) ? data.leadUid : investigators[0].uid;
    const next = Number(counter.data()?.next || 1);
    const caseNumber = `FI-${year}-${pad(next, 4)}`;
    tx.set(counterRef, { year, next: next + 1, updatedAt: at }, { merge: true });
    const record = {
      id: ref.id,
      caseNumber,
      title,
      status: "open",
      statusHistory: [{ status: "open", at, by: caller.uid, byName: caller.name, note: "Case opened" }],
      nerisReportId: prefill?.nerisReportId || "",
      nerisReportNumber: prefill?.nerisReportNumber || "",
      incidentDate,
      address,
      incidentType: prefill?.incidentType || text(data.incidentType, 200),
      nerisFire: prefill ? { ...prefill.nerisFire, copiedAt: at } : null,
      investigators,
      investigatorUids: investigators.map((m) => m.uid),
      leadUid,
      scene: cleanScene({}),
      origin: cleanOrigin(prefill ? { area: prefill.suggested.originArea, floor: prefill.suggested.originFloor, room: prefill.suggested.originRoom } : {}),
      cause: cleanCause(prefill ? { heatSource: prefill.suggested.heatSource, classification: "" } : {}),
      suggestedClassification: prefill?.suggested.classification || "",
      hypotheses: [],
      narrative: "",
      referral: cleanReferral({}),
      counts: { evidence: 0, custody: 0, photos: 0, interviews: 0, lab: 0 },
      version: 1,
      ...stamp(caller, at),
      updatedAt: at,
      updatedBy: caller.uid,
      requestId,
    };
    tx.create(ref, record);
    audit(db, tx, caller, "case.opened", "case", ref.id,
      `Opened case ${caseNumber}: ${title}${record.nerisReportNumber ? ` (NERIS ${record.nerisReportNumber})` : ""}`);
    return { id: ref.id, caseNumber, replayed: false };
  });
  return { caseId: result.id, caseNumber: result.caseNumber, replayed: result.replayed };
}

async function saveCase(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const caseId = cleanDocId(data.caseId, "Case");
  const fields = data.case || {};
  const d = caller.departmentId;
  const at = nowIso();
  try {
    return await db.runTransaction(async (tx) => {
      const { ref, data: c } = await readCase(tx, db, d, caseId);
      assertOpen(c);
      if (data.expectedVersion !== undefined && Number(data.expectedVersion) !== Number(c.version || 1)) {
        throw new HttpsError("aborted", "Someone else saved this case while you were working. Reload it and make your changes again.");
      }
      const update = {};
      const changed = [];
      if (fields.title !== undefined) {
        const title = text(fields.title, 200);
        if (!title) throw new HttpsError("invalid-argument", "The case needs a title.");
        update.title = title;
      }
      if (fields.investigatorUids !== undefined) {
        const uids = Array.isArray(fields.investigatorUids) ? fields.investigatorUids : [];
        if (!uids.length) throw new HttpsError("invalid-argument", "Assign at least one investigator.");
        if (uids.length > MAX_INVESTIGATORS) throw new HttpsError("invalid-argument", `Assign at most ${MAX_INVESTIGATORS} investigators.`);
        const investigators = await readMembers(db, d, uids, { tx, label: "Investigator" });
        update.investigators = investigators;
        update.investigatorUids = investigators.map((m) => m.uid);
        update.leadUid = investigators.some((m) => m.uid === fields.leadUid) ? fields.leadUid : investigators[0].uid;
        changed.push("investigators");
      }
      if (fields.scene !== undefined) { update.scene = cleanScene(fields.scene); changed.push("scene"); }
      if (fields.origin !== undefined) { update.origin = cleanOrigin(fields.origin); changed.push("origin"); }
      if (fields.cause !== undefined) { update.cause = cleanCause(fields.cause); changed.push("cause"); }
      if (fields.referral !== undefined) {
        update.referral = cleanReferral(fields.referral);
        if (update.referral.referred && !update.referral.agency) throw new HttpsError("invalid-argument", "Name the agency the case was referred to.");
        changed.push("referral");
      }
      if (fields.hypotheses !== undefined) { update.hypotheses = cleanHypotheses(fields.hypotheses, c.hypotheses || [], caller, at); changed.push("hypotheses"); }
      if (fields.narrative !== undefined) {
        update.narrative = text(fields.narrative, 30000);
        if (update.narrative !== c.narrative) {
          update.narrativeUpdatedAt = at;
          update.narrativeUpdatedBy = caller.name;
          changed.push("narrative");
        }
      }
      if (!Object.keys(update).length) return { caseId, version: c.version || 1, unchanged: true };
      const version = Number(c.version || 1) + 1;
      tx.update(ref, { ...update, version, updatedAt: at, updatedBy: caller.uid });
      audit(db, tx, caller, "case.saved", "case", caseId, `Updated case ${c.caseNumber}${changed.length ? `: ${changed.join(", ")}` : ""}`,
        update.cause ? { classification: update.cause.classification } : null);
      return { caseId, version };
    });
  } catch (error) {
    throw ruleError(error);
  }
}

async function setStatus(db, request) {
  const caller = await resolve(db, request);
  const caseId = cleanDocId(request.data?.caseId, "Case");
  const status = cleanEnum(request.data?.status, logic.CASE_STATUSES, "status");
  const note = text(request.data?.note, 1000);
  const d = caller.departmentId;
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const { ref, data: c } = await readCase(tx, db, d, caseId);
    if (c.status === status) throw new HttpsError("failed-precondition", `The case is already ${logic.CASE_STATUS_LABELS[status].toLowerCase()}.`);
    if (c.status === "closed" && !note) throw new HttpsError("invalid-argument", "Say why the case is being reopened.");
    if (status === "closed") {
      if (!c.cause?.classification) throw new HttpsError("failed-precondition", "Record the cause classification before closing the case. Use Undetermined if the cause couldn't be found.");
      if (!String(c.narrative || "").trim()) throw new HttpsError("failed-precondition", "Write the case narrative before closing the case.");
    }
    if (status === "referred" && !c.referral?.agency) {
      throw new HttpsError("failed-precondition", "Fill in the law enforcement referral (agency) first.");
    }
    const entry = { status, at, by: caller.uid, byName: caller.name, note };
    const update = {
      status,
      statusHistory: [...(c.statusHistory || []), entry].slice(-100),
      version: Number(c.version || 1) + 1,
      updatedAt: at,
      updatedBy: caller.uid,
    };
    if (status === "closed") Object.assign(update, { closedAt: at, closedBy: caller.uid, closedByName: caller.name });
    tx.update(ref, update);
    audit(db, tx, caller, c.status === "closed" ? "case.reopened" : `case.${status}`, "case", caseId,
      `Case ${c.caseNumber}: ${logic.CASE_STATUS_LABELS[c.status]} → ${logic.CASE_STATUS_LABELS[status]}${note ? ` (${note})` : ""}`);
    return { caseId, status, version: update.version };
  });
}

// ---------------------------------------------------------------- evidence and custody

/** Read every custody entry of an item in the transaction, in order. */
async function readCustody(tx, db, d, evidenceId) {
  const snap = await tx.get(db.collection(paths.custody(d)).where("evidenceId", "==", evidenceId));
  return snap.docs.map((s) => s.data()).sort((a, b) => a.seq - b.seq);
}

function custodyEntry({ id, caseId, evidence, seq, prevHash, action, from, to, location, at, purpose, sealNumber, sealIntact, notes, voidsEntryId, caller, recordedAt, requestId }) {
  const entry = {
    id,
    caseId,
    evidenceId: evidence.id,
    itemNumber: evidence.itemNumber,
    seq,
    action,
    from: text(from, 160),
    to: text(to, 160),
    location: text(location, 200),
    at,
    purpose: text(purpose, 500),
    sealNumber: text(sealNumber, 60),
    sealIntact: sealIntact === "" || sealIntact === undefined || sealIntact === null ? "" : (cleanBool(sealIntact) ? "yes" : "no"),
    notes: text(notes, 1000),
    voidsEntryId: voidsEntryId || "",
    recordedAt,
    createdAt: recordedAt,
    createdBy: caller.uid,
    createdByName: caller.name,
    requestId,
    prevHash: prevHash || "",
  };
  entry.hash = logic.custodyEntryHash(entry.prevHash, entry);
  return entry;
}

async function addEvidence(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const requestId = cleanRequestId(data.requestId);
  const caseId = cleanDocId(data.caseId, "Case");
  const item = data.item || {};
  const description = text(item.description, 1000);
  if (!description) throw new HttpsError("invalid-argument", "Describe the evidence.");
  const evidenceType = cleanEnum(item.evidenceType, logic.EVIDENCE_TYPES, "evidence type", "other");
  const collectedAt = logic.isoDateTime(item.collectedAt);
  if (!collectedAt) throw new HttpsError("invalid-argument", "When was it collected? Enter a date and time.");
  const collectedBy = text(item.collectedBy, 160) || caller.name;
  const custodian = text(item.custodian, 160) || collectedBy;
  const d = caller.departmentId;
  const ref = db.collection(paths.evidence(d)).doc(`EV-${requestId}`);
  const at = nowIso();

  return createOnce(db, caller, ref, async (tx) => {
    const { ref: caseRef, data: c } = await readCase(tx, db, d, caseId);
    assertOpen(c);
    const n = Number(c.counts?.evidence || 0) + 1;
    const evidence = {
      id: ref.id,
      caseId,
      caseNumber: c.caseNumber,
      itemNumber: `E-${pad(n, 3)}`,
      description,
      evidenceType,
      locationFound: text(item.locationFound, 300),
      collectedAt,
      collectedBy,
      packaging: text(item.packaging, 200),
      sealNumber: text(item.sealNumber, 60),
      notes: text(item.notes, 1000),
      ...stamp(caller, at),
      requestId,
    };
    const first = custodyEntry({
      id: `CU-${requestId}`, caseId, evidence, seq: 1, prevHash: "", action: "collected",
      from: "", to: custodian, location: item.storageLocation || item.locationFound, at: collectedAt,
      purpose: "Collected at the scene", sealNumber: evidence.sealNumber, sealIntact: "", notes: "", caller, recordedAt: at, requestId,
    });
    const state = logic.custodyState([first]);
    tx.create(ref, { ...evidence, custody: { ...state, seq: 1, lastHash: first.hash, lastEntryId: first.id } });
    tx.create(db.collection(paths.custody(d)).doc(first.id), first);
    tx.update(caseRef, { "counts.evidence": n, "counts.custody": Number(c.counts?.custody || 0) + 1, updatedAt: at });
    audit(db, tx, caller, "evidence.collected", "evidence", ref.id, `Case ${c.caseNumber}: logged evidence ${evidence.itemNumber}, ${description.slice(0, 120)} (custody: ${custodian})`);
    return { id: ref.id, itemNumber: evidence.itemNumber, replayed: false };
  });
}

/** Write one custody entry for an item inside a transaction, after the reads. Returns the entry. */
function writeCustody(tx, db, d, { evidenceRef, evidence, entries, entry }) {
  const state = logic.custodyState([...entries, entry]);
  tx.create(db.collection(paths.custody(d)).doc(entry.id), entry);
  tx.update(evidenceRef, { custody: { ...state, seq: entry.seq, lastHash: entry.hash, lastEntryId: entry.id }, updatedAt: entry.recordedAt });
  return state;
}

async function recordCustody(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const requestId = cleanRequestId(data.requestId);
  const evidenceId = cleanDocId(data.evidenceId, "Evidence");
  // Through the fireInvestigations dispatcher `action` is "recordCustody", so the browser sends the
  // custody action as custodyAction (`action` still works when the handler is called directly).
  const action = text(data.custodyAction ?? data.action, 30);
  if (!logic.CUSTODY_ACTIONS[action] || action === "collected") throw new HttpsError("invalid-argument", "Choose what happened to the evidence.");
  const purpose = text(data.purpose, 500);
  if (!purpose) throw new HttpsError("invalid-argument", action === "void" ? "Say why the entry is wrong." : "Give the purpose of the hand-off.");
  const at = action === "void" ? nowIso() : logic.isoDateTime(data.at);
  if (!at) throw new HttpsError("invalid-argument", "Enter the date and time of the hand-off.");
  if (Date.parse(at) > Date.now() + 10 * 60 * 1000) throw new HttpsError("invalid-argument", "The hand-off time is in the future.");
  const to = text(data.to, 160);
  if (logic.CUSTODY_ACTIONS[action].to && !to) throw new HttpsError("invalid-argument", "Who received it?");
  const voidsEntryId = action === "void" ? cleanDocId(data.voidsEntryId, "The entry to void") : "";
  const d = caller.departmentId;
  const entryRef = db.collection(paths.custody(d)).doc(`CU-${requestId}`);
  const recordedAt = nowIso();

  return createOnce(db, caller, entryRef, async (tx) => {
    const evidenceRef = db.collection(paths.evidence(d)).doc(evidenceId);
    const evidenceSnap = await tx.get(evidenceRef);
    if (!evidenceSnap.exists) throw new HttpsError("not-found", "That evidence item wasn't found.");
    const evidence = evidenceSnap.data();
    const { ref: caseRef, data: c } = await readCase(tx, db, d, evidence.caseId);
    const entries = await readCustody(tx, db, d, evidenceId);
    if (entries.length !== Number(evidence.custody?.seq || 0) || (entries.at(-1)?.hash || "") !== (evidence.custody?.lastHash || "")) {
      throw new HttpsError("failed-precondition", "This item's custody log doesn't add up. Run the chain check and contact FORGE Public Safety.");
    }
    const current = logic.custodyState(entries);
    if (action === "void") {
      const target = entries.find((e) => e.id === voidsEntryId);
      if (!target) throw new HttpsError("not-found", "That custody entry isn't on this item.");
      if (target.action === "void") throw new HttpsError("failed-precondition", "A correction can't be voided. Record a new entry instead.");
      if (target.seq === 1) throw new HttpsError("failed-precondition", "The collection entry can't be voided. Record a correction note on the case instead.");
      if (entries.some((e) => e.action === "void" && e.voidsEntryId === voidsEntryId)) throw new HttpsError("failed-precondition", "That entry is already voided.");
    } else {
      logic.assertCustodyAction(current, action);
    }
    const last = entries.at(-1);
    const entry = custodyEntry({
      id: entryRef.id, caseId: evidence.caseId, evidence, seq: last.seq + 1, prevHash: last.hash, action,
      from: action === "void" ? "" : current.custodian, to, location: data.location, at, purpose,
      sealNumber: data.sealNumber, sealIntact: data.sealIntact, notes: data.notes, voidsEntryId, caller, recordedAt, requestId,
    });
    const state = writeCustody(tx, db, d, { evidenceRef, evidence, entries, entry });
    tx.update(caseRef, { "counts.custody": Number(c.counts?.custody || 0) + 1, updatedAt: recordedAt });
    const rule = logic.CUSTODY_ACTIONS[action];
    audit(db, tx, caller, `custody.${action}`, "custody", entry.id,
      action === "void"
        ? `Case ${c.caseNumber} ${evidence.itemNumber}: voided custody entry ${entries.find((e) => e.id === voidsEntryId).seq} (${purpose})`
        : `Case ${c.caseNumber} ${evidence.itemNumber}: ${rule.label.toLowerCase()}${entry.from ? ` from ${entry.from}` : ""}${to ? ` to ${to}` : ""}`);
    return { id: entry.id, seq: entry.seq, custody: state, replayed: false };
  });
}

async function verifyCustody(db, request) {
  const caller = await resolve(db, request, VIEW);
  const evidenceId = cleanDocId(request.data?.evidenceId, "Evidence");
  const d = caller.departmentId;
  const evidence = await db.collection(paths.evidence(d)).doc(evidenceId).get();
  if (!evidence.exists) throw new HttpsError("not-found", "That evidence item wasn't found.");
  const snap = await db.collection(paths.custody(d)).where("evidenceId", "==", evidenceId).get();
  const result = logic.verifyCustodyChain(snap.docs.map((s) => s.data()));
  if (result.ok && result.lastHash !== (evidence.data().custody?.lastHash || "")) {
    result.ok = false;
    result.problems.push("The item's latest entry doesn't match its log.");
  }
  return { evidenceId, ok: result.ok, problems: result.problems, count: result.count, lastHash: result.lastHash };
}

// ---------------------------------------------------------------- photo, interview and lab logs

/** Check `correctsId` names an entry of the same log and case; returns the original or null. */
async function readCorrected(tx, db, collectionPath, caseId, correctsId, reason) {
  if (!correctsId) return null;
  const id = cleanDocId(correctsId, "The entry to correct");
  if (!reason) throw new HttpsError("invalid-argument", "Say what was wrong with the original entry.");
  const snap = await tx.get(db.collection(collectionPath).doc(id));
  if (!snap.exists || snap.data().caseId !== caseId) throw new HttpsError("not-found", "The entry to correct wasn't found on this case.");
  return snap.data();
}

async function addPhoto(db, request, { bucket } = {}) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const requestId = cleanRequestId(data.requestId);
  const caseId = cleanDocId(data.caseId, "Case");
  const kind = data.kind === "document" ? "document" : "photo";
  const caption = text(data.caption, 500);
  if (!caption) throw new HttpsError("invalid-argument", kind === "photo" ? "Describe what the photo shows." : "Describe the document.");
  const correctionReason = text(data.correctionReason, 500);
  const d = caller.departmentId;
  const ref = db.collection(paths.photos(d)).doc(`PH-${requestId}`);
  const at = nowIso();
  const evidenceId = data.evidenceId ? cleanDocId(data.evidenceId, "Evidence") : "";
  // A correction reuses the original's file; a new entry needs an upload in the case folder.
  const file = data.correctsId ? null : await verifyUpload(bucket, data.path, paths.filePrefix(d, caseId), {
    maxBytes: MAX_FILE_BYTES, types: kind === "photo" ? PHOTO_TYPES : DOCUMENT_TYPES,
  });
  if (file && file.uploadedBy && file.uploadedBy !== caller.uid) throw new HttpsError("permission-denied", "That file was uploaded by someone else.");

  return createOnce(db, caller, ref, async (tx) => {
    const { ref: caseRef, data: c } = await readCase(tx, db, d, caseId);
    const original = await readCorrected(tx, db, paths.photos(d), caseId, data.correctsId, correctionReason);
    if (!original) assertOpen(c);
    if (file) {
      const dupe = await tx.get(db.collection(paths.photos(d)).where("path", "==", file.path).limit(1));
      if (!dupe.empty) throw new HttpsError("already-exists", "That file is already in the log.");
    }
    if (evidenceId) {
      const ev = await tx.get(db.collection(paths.evidence(d)).doc(evidenceId));
      if (!ev.exists || ev.data().caseId !== caseId) throw new HttpsError("not-found", "That evidence item isn't on this case.");
    }
    const n = Number(c.counts?.photos || 0) + 1;
    const entry = {
      id: ref.id,
      caseId,
      kind: original ? original.kind : kind,
      photoNumber: original ? original.photoNumber : `${kind === "photo" ? "P" : "D"}-${pad(n, 3)}`,
      path: original ? original.path : file.path,
      contentType: original ? original.contentType : file.contentType,
      size: original ? original.size : file.size,
      fileName: original ? original.fileName : text(data.fileName, 160),
      caption,
      location: text(data.location, 300),
      direction: text(data.direction, 60),
      takenAt: logic.isoDateTime(data.takenAt) || "",
      takenBy: text(data.takenBy, 160) || caller.name,
      evidenceId,
      correctsId: original ? original.id : "",
      correctionReason: original ? correctionReason : "",
      ...stamp(caller, at),
      requestId,
    };
    tx.create(ref, entry);
    if (!original) tx.update(caseRef, { "counts.photos": n, updatedAt: at });
    audit(db, tx, caller, original ? "photo.corrected" : `${kind}.added`, "photo", ref.id,
      original ? `Case ${c.caseNumber}: corrected ${original.photoNumber} (${correctionReason})` : `Case ${c.caseNumber}: added ${entry.photoNumber}, ${caption.slice(0, 120)}`);
    return { id: ref.id, photoNumber: entry.photoNumber, replayed: false };
  });
}

async function addInterview(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const requestId = cleanRequestId(data.requestId);
  const caseId = cleanDocId(data.caseId, "Case");
  const input = data.interview || {};
  const personName = text(input.personName, 160);
  if (!personName) throw new HttpsError("invalid-argument", "Who was interviewed?");
  const summary = text(input.summary, 20000);
  if (!summary) throw new HttpsError("invalid-argument", "Summarize the interview.");
  const conductedAt = logic.isoDateTime(input.conductedAt);
  if (!conductedAt) throw new HttpsError("invalid-argument", "When was the interview? Enter a date and time.");
  const correctionReason = text(data.correctionReason, 500);
  const d = caller.departmentId;
  const ref = db.collection(paths.interviews(d)).doc(`IN-${requestId}`);
  const at = nowIso();
  return createOnce(db, caller, ref, async (tx) => {
    const { ref: caseRef, data: c } = await readCase(tx, db, d, caseId);
    const original = await readCorrected(tx, db, paths.interviews(d), caseId, data.correctsId, correctionReason);
    if (!original) assertOpen(c);
    const n = Number(c.counts?.interviews || 0) + 1;
    const entry = {
      id: ref.id,
      caseId,
      interviewNumber: original ? original.interviewNumber : `I-${pad(n, 3)}`,
      personName,
      role: cleanEnum(input.role, logic.INTERVIEW_ROLES, "role", "witness"),
      contact: text(input.contact, 300),
      conductedAt,
      conductedBy: text(input.conductedBy, 160) || caller.name,
      location: text(input.location, 300),
      summary,
      recorded: cleanBool(input.recorded),
      statementSigned: cleanBool(input.statementSigned),
      mirandaGiven: cleanBool(input.mirandaGiven),
      correctsId: original ? original.id : "",
      correctionReason: original ? correctionReason : "",
      ...stamp(caller, at),
      requestId,
    };
    tx.create(ref, entry);
    if (!original) tx.update(caseRef, { "counts.interviews": n, updatedAt: at });
    audit(db, tx, caller, original ? "interview.corrected" : "interview.added", "interview", ref.id,
      original ? `Case ${c.caseNumber}: corrected interview ${original.interviewNumber} (${correctionReason})` : `Case ${c.caseNumber}: logged interview ${entry.interviewNumber} (${entry.role})`);
    return { id: ref.id, interviewNumber: entry.interviewNumber, replayed: false };
  });
}

/**
 * Send evidence to a lab: the submission entry, and a custody entry for each item (to the
 * lab), in one transaction. An open case moves to Pending lab.
 */
async function addLabSubmission(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const requestId = cleanRequestId(data.requestId);
  const caseId = cleanDocId(data.caseId, "Case");
  const input = data.submission || {};
  const labName = text(input.labName, 160);
  if (!labName) throw new HttpsError("invalid-argument", "Which lab?");
  const requestedAnalysis = text(input.requestedAnalysis, 2000);
  if (!requestedAnalysis) throw new HttpsError("invalid-argument", "What analysis was requested?");
  const submittedAt = logic.isoDateTime(input.submittedAt);
  if (!submittedAt) throw new HttpsError("invalid-argument", "When was it submitted? Enter a date and time.");
  const evidenceIds = [...new Set((Array.isArray(input.evidenceIds) ? input.evidenceIds : []).map((id) => cleanDocId(id, "Evidence")))];
  if (!evidenceIds.length) throw new HttpsError("invalid-argument", "Choose the evidence sent to the lab.");
  if (evidenceIds.length > MAX_LAB_ITEMS) throw new HttpsError("invalid-argument", `Send at most ${MAX_LAB_ITEMS} items in one submission.`);
  const d = caller.departmentId;
  const ref = db.collection(paths.lab(d)).doc(`LB-${requestId}`);
  const at = nowIso();

  return createOnce(db, caller, ref, async (tx) => {
    const { ref: caseRef, data: c } = await readCase(tx, db, d, caseId);
    assertOpen(c);
    const evidenceRefs = evidenceIds.map((id) => db.collection(paths.evidence(d)).doc(id));
    const evidenceSnaps = await Promise.all(evidenceRefs.map((r) => tx.get(r)));
    const logs = await Promise.all(evidenceIds.map((id) => readCustody(tx, db, d, id)));
    const items = evidenceSnaps.map((snap, i) => {
      if (!snap.exists || snap.data().caseId !== caseId) throw new HttpsError("not-found", "Evidence on this submission isn't on this case.");
      const evidence = snap.data();
      try {
        logic.assertCustodyAction(logic.custodyState(logs[i]), "labSubmission");
      } catch (error) {
        throw new HttpsError("failed-precondition", `${evidence.itemNumber}: ${error.message}`);
      }
      if (logic.custodyState(logs[i]).status === "atLab") throw new HttpsError("failed-precondition", `${evidence.itemNumber} is already at a lab.`);
      return { ref: evidenceRefs[i], evidence, entries: logs[i] };
    });
    const n = Number(c.counts?.lab || 0) + 1;
    const submission = {
      id: ref.id,
      caseId,
      kind: "submission",
      submissionNumber: `L-${pad(n, 3)}`,
      labName,
      labCaseNumber: text(input.labCaseNumber, 80),
      submittedAt,
      requestedAnalysis,
      shippedVia: text(input.shippedVia, 120),
      trackingNumber: text(input.trackingNumber, 120),
      evidenceIds,
      itemNumbers: items.map((x) => x.evidence.itemNumber),
      submissionId: ref.id,
      ...stamp(caller, at),
      requestId,
    };
    tx.create(ref, submission);
    items.forEach((x, i) => {
      const last = x.entries.at(-1);
      const entry = custodyEntry({
        id: `CU-${requestId}-${i + 1}`, caseId, evidence: x.evidence, seq: last.seq + 1, prevHash: last.hash, action: "labSubmission",
        from: logic.custodyState(x.entries).custodian, to: labName, location: labName, at: submittedAt,
        purpose: `Lab submission ${submission.submissionNumber}: ${requestedAnalysis.slice(0, 300)}`,
        sealNumber: input.sealNumber, sealIntact: "", notes: text(input.trackingNumber, 120) ? `Tracking ${text(input.trackingNumber, 120)}` : "",
        caller, recordedAt: at, requestId,
      });
      writeCustody(tx, db, d, { evidenceRef: x.ref, evidence: x.evidence, entries: x.entries, entry });
    });
    const update = { "counts.lab": n, "counts.custody": Number(c.counts?.custody || 0) + items.length, updatedAt: at };
    if (c.status === "open") {
      Object.assign(update, {
        status: "pendingLab",
        statusHistory: [...(c.statusHistory || []), { status: "pendingLab", at, by: caller.uid, byName: caller.name, note: `Evidence sent to ${labName}` }].slice(-100),
        version: Number(c.version || 1) + 1,
      });
    }
    tx.update(caseRef, update);
    audit(db, tx, caller, "lab.submitted", "lab", ref.id, `Case ${c.caseNumber}: sent ${submission.itemNumbers.join(", ")} to ${labName} (${submission.submissionNumber})`);
    return { id: ref.id, submissionNumber: submission.submissionNumber, replayed: false };
  });
}

async function addLabResult(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const requestId = cleanRequestId(data.requestId);
  const submissionId = cleanDocId(data.submissionId, "Lab submission");
  const input = data.result || {};
  const findings = text(input.findings, 20000);
  if (!findings) throw new HttpsError("invalid-argument", "Enter the lab's findings.");
  const receivedAt = logic.isoDateTime(input.receivedAt);
  if (!receivedAt) throw new HttpsError("invalid-argument", "When did the results come back? Enter a date and time.");
  const correctionReason = text(data.correctionReason, 500);
  const d = caller.departmentId;
  const ref = db.collection(paths.lab(d)).doc(`LR-${requestId}`);
  const at = nowIso();
  return createOnce(db, caller, ref, async (tx) => {
    const subSnap = await tx.get(db.collection(paths.lab(d)).doc(submissionId));
    if (!subSnap.exists || subSnap.data().kind !== "submission") throw new HttpsError("not-found", "That lab submission wasn't found.");
    const sub = subSnap.data();
    const { data: c } = await readCase(tx, db, d, sub.caseId);
    const original = await readCorrected(tx, db, paths.lab(d), sub.caseId, data.correctsId, correctionReason);
    if (original && original.submissionId !== submissionId) throw new HttpsError("invalid-argument", "That result belongs to another submission.");
    const entry = {
      id: ref.id,
      caseId: sub.caseId,
      kind: "result",
      submissionId,
      submissionNumber: sub.submissionNumber,
      labName: sub.labName,
      receivedAt,
      labReportNumber: text(input.labReportNumber, 80),
      findings,
      correctsId: original ? original.id : "",
      correctionReason: original ? correctionReason : "",
      ...stamp(caller, at),
      requestId,
    };
    tx.create(ref, entry);
    audit(db, tx, caller, original ? "lab.resultCorrected" : "lab.result", "lab", ref.id,
      `Case ${c.caseNumber}: ${original ? "corrected" : "recorded"} results for ${sub.submissionNumber} from ${sub.labName}`);
    return { id: ref.id, replayed: false };
  });
}

const ACTIONS = {
  sources,
  openCase,
  saveCase,
  setStatus,
  addEvidence,
  recordCustody,
  verifyCustody,
  addPhoto,
  addInterview,
  addLabSubmission,
  addLabResult,
};

/** The fireInvestigations callable: { action, departmentId, ... }. */
function dispatch(db, request, deps = {}) {
  const fn = ACTIONS[request.data?.action];
  if (!fn) throw new HttpsError("invalid-argument", "Unknown investigation action.");
  return fn(db, request, deps);
}

module.exports = { MODULE_KEY, paths, ACTIONS, dispatch, ...ACTIONS };
