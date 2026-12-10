/**
 * After action reviews (AARs), AI-facilitated. Plan module "nerisFireReports".
 *
 * Data (all under departments/{departmentId}/, written by these callables only):
 *   afterActionReviews/{reviewId}     the working review: NERIS link and facts, timeline from unit
 *                                     times, participants, the guided sections, action items, the
 *                                     latest AI draft (kept apart from the sections until the
 *                                     facilitator applies it). Readable by AAR managers only.
 *   afterActionInputs/{reviewId__uid} each participant's own answers. Managers read them; a
 *                                     participant reads and edits their own through `mine` and
 *                                     `submitInput` (they need no AAR permission for that).
 *   afterActionPublished/{reviewId}   what the department sees: a copy of the review made when the
 *                                     facilitator publishes (no raw answers). Readable with
 *                                     viewAfterActionReviews.
 *   afterActionItems/{reviewId__id}   published action items with owner, due date and status;
 *                                     the owner or a manager updates the status.
 *   afterActionCounters/{year}        review numbers (AAR-2026-001)
 *   afterActionAuditEvents/{id}       who did what, written in the same transaction
 *
 * Claude writes a draft from the report's facts and the participants' answers (names are
 * replaced by P1, P2 and free text is scrubbed). The draft sits in `aiDraft`; nothing
 * AI-written reaches the sections or the department until the facilitator applies, edits
 * and publishes it. A published review records the model when a draft was used.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const { readMembers, cleanStringList, ruleError, verifyUpload } = require("./shared");
const { readNerisReport, listNerisReports } = require("./nerisSource");
const { buildNarrativeFacts } = require("../../nerisNarrative");

const { text, nowIso, cleanDocId, cleanRequestId, cleanDate, cleanEnum } = common;

const MODULE_KEY = "nerisFireReports";
const VIEW = ["viewAfterActionReviews", "manageAfterActionReviews"];
const MANAGE = ["manageAfterActionReviews"];
const AUDIT = "afterActionAuditEvents";
const AI_FEATURE = "afterActionDrafts";
const AI_DAILY_LIMIT = 60;
const MAX_PARTICIPANTS = 40;
const MAX_ACTION_ITEMS = 30;
const MAX_TIMELINE = 200;
const MAX_ATTACHMENTS = 20;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const FILE_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

const paths = {
  reviews: (d) => `departments/${d}/afterActionReviews`,
  inputs: (d) => `departments/${d}/afterActionInputs`,
  published: (d) => `departments/${d}/afterActionPublished`,
  items: (d) => `departments/${d}/afterActionItems`,
  counters: (d) => `departments/${d}/afterActionCounters`,
  filePrefix: (d, reviewId) => `parity/${d}/incidentReviews/afterActions/${reviewId}/`,
};
const inputId = (reviewId, uid) => `${reviewId}__${uid}`;
const itemDocId = (reviewId, id) => `${reviewId}__${id}`;

const resolve = (db, request, anyOf = MANAGE) => common.resolveCaller(db, request, {
  moduleKey: MODULE_KEY,
  anyOf,
  message: "You need permission to run after action reviews.",
});

const audit = (db, tx, caller, action, recordType, recordId, summary, details) =>
  common.auditEvent(db, tx, caller, AUDIT, { action: `aar.${action}`, recordType, recordId, summary, details });

async function readReview(tx, db, d, reviewId) {
  const ref = db.collection(paths.reviews(d)).doc(reviewId);
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "That review wasn't found.");
  return { ref, data: snap.data() };
}

function checkVersion(data, review) {
  if (data.expectedVersion !== undefined && Number(data.expectedVersion) !== Number(review.version || 1)) {
    throw new HttpsError("aborted", "Someone else saved this review while you were working. Reload it and make your changes again.");
  }
}

// ---------------------------------------------------------------- cleaning

function cleanParticipants(list, members, previous = []) {
  const extra = new Map((Array.isArray(list) ? list : []).map((p) => [String(p?.uid || ""), p || {}]));
  const before = new Map(previous.map((p) => [p.uid, p]));
  const at = nowIso();
  return members.map((m) => ({
    uid: m.uid,
    name: m.name,
    unit: text(extra.get(m.uid)?.unit, 40),
    role: text(extra.get(m.uid)?.role, 60),
    addedAt: before.get(m.uid)?.addedAt || at,
  }));
}

function cleanTimeline(list) {
  if (!Array.isArray(list)) throw new HttpsError("invalid-argument", "The timeline must be a list.");
  if (list.length > MAX_TIMELINE) throw new HttpsError("invalid-argument", `Keep the timeline to ${MAX_TIMELINE} entries.`);
  return list.map((t, i) => {
    const label = text(t?.label, 300);
    if (!label) throw new HttpsError("invalid-argument", `Timeline entry ${i + 1} needs a description.`);
    const at = logic.isoDateTime(t?.at);
    if (at === null) throw new HttpsError("invalid-argument", `Timeline entry ${i + 1} has a time that isn't a date and time.`);
    return {
      id: /^[A-Za-z0-9_-]{1,40}$/.test(String(t?.id || "")) ? String(t.id) : `T${i + 1}`,
      at: at || "",
      label,
      unit: text(t?.unit, 40),
      source: ["report", "participant", "facilitator"].includes(t?.source) ? t.source : "facilitator",
    };
  }).sort((a, b) => (a.at || "9").localeCompare(b.at || "9"));
}

function cleanThemes(list) {
  return (Array.isArray(list) ? list : []).slice(0, 12).map((t) => ({ title: text(t?.title, 120), detail: text(t?.detail, 1000) })).filter((t) => t.title);
}

async function cleanActionItems(tx, db, d, list, previous = []) {
  if (!Array.isArray(list)) throw new HttpsError("invalid-argument", "Action items must be a list.");
  if (list.length > MAX_ACTION_ITEMS) throw new HttpsError("invalid-argument", `Keep it to ${MAX_ACTION_ITEMS} action items.`);
  const before = new Map(previous.map((a) => [a.id, a]));
  const ownerUids = [...new Set(list.map((a) => String(a?.ownerUid || "")).filter(Boolean))];
  const owners = new Map((await readMembers(db, d, ownerUids, { tx, label: "Action item owner" })).map((m) => [m.uid, m]));
  return list.map((a, i) => {
    const itemText = text(a?.text, 600);
    if (!itemText) throw new HttpsError("invalid-argument", `Action item ${i + 1} needs a description.`);
    const id = /^[A-Za-z0-9_-]{1,40}$/.test(String(a?.id || "")) ? String(a.id) : `A${Date.now().toString(36)}${i}`;
    const old = before.get(id);
    const owner = owners.get(String(a?.ownerUid || ""));
    return {
      id,
      text: itemText,
      ownerUid: owner?.uid || "",
      ownerName: owner?.name || "",
      ownerRole: text(a?.ownerRole, 80),
      dueDate: cleanDate(a?.dueDate, `Action item ${i + 1} due date`),
      priority: cleanEnum(a?.priority, ["high", "medium", "low"], "priority", "medium"),
      // Once published, status changes go through updateItem so the owner's updates aren't lost.
      status: old?.publishedAt ? old.status : cleanEnum(a?.status, logic.ACTION_STATUSES, "status", "open"),
      source: a?.source === "ai" ? "ai" : "facilitator",
      publishedAt: old?.publishedAt || "",
    };
  });
}

function cleanAnswers(answers = {}) {
  const out = {};
  for (const key of [...logic.AAR_PROMPT_KEYS, "other"]) out[key] = text(answers?.[key], 6000);
  return out;
}

// ---------------------------------------------------------------- actions

async function sources(db, request) {
  const caller = await resolve(db, request);
  return { reports: await listNerisReports(db, caller.departmentId) };
}

async function start(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const requestId = cleanRequestId(data.requestId);
  const d = caller.departmentId;
  const nerisReportId = data.nerisReportId ? text(data.nerisReportId, 120) : "";
  const report = nerisReportId ? await readNerisReport(db, d, nerisReportId) : null;
  if (nerisReportId && !report) throw new HttpsError("not-found", "That NERIS report wasn't found.");
  const summary = report ? logic.reportSummary(report) : null;
  const title = text(data.title, 200) || (summary ? [summary.incidentType, summary.address].filter(Boolean).join(" at ") : "");
  if (!title) throw new HttpsError("invalid-argument", "Give the review a title, or start it from a NERIS report.");
  const uids = Array.isArray(data.participantUids) ? data.participantUids : [];
  if (uids.length > MAX_PARTICIPANTS) throw new HttpsError("invalid-argument", `Invite at most ${MAX_PARTICIPANTS} participants.`);
  const inputDueDate = cleanDate(data.inputDueDate, "Answers due");
  const incidentDate = summary?.incidentDate ? summary.incidentDate.slice(0, 10) : cleanDate(data.incidentDate, "Incident date");
  const ref = db.collection(paths.reviews(d)).doc(`AAR-${requestId}`);
  const at = nowIso();
  const year = (incidentDate || at).slice(0, 4);

  try {
    return await db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      if (existing.exists) {
        if (existing.data().createdBy !== caller.uid) throw new HttpsError("already-exists", "That request id was already used.");
        return { reviewId: ref.id, reviewNumber: existing.data().reviewNumber, replayed: true };
      }
      const counterRef = db.collection(paths.counters(d)).doc(year);
      const [counter, members] = await Promise.all([tx.get(counterRef), readMembers(db, d, uids, { tx, label: "Participant" })]);
      const next = Number(counter.data()?.next || 1);
      const reviewNumber = `AAR-${year}-${String(next).padStart(3, "0")}`;
      tx.set(counterRef, { year, next: next + 1, updatedAt: at }, { merge: true });
      const participants = cleanParticipants(data.participants, members);
      const review = {
        id: ref.id,
        reviewNumber,
        title,
        status: "gathering",
        nerisReportId: summary?.id || "",
        nerisReportNumber: summary?.reportNumber || "",
        incidentDate,
        address: summary?.address || text(data.address, 200),
        incidentType: summary?.incidentType || text(data.incidentType, 200),
        reportFacts: report ? buildNarrativeFacts(report) : null,
        timeline: report ? logic.buildTimeline(report).map((t, i) => ({ id: `T${i + 1}`, ...t })) : [],
        facilitatorUid: caller.uid,
        facilitatorName: caller.name,
        participants,
        participantUids: participants.map((p) => p.uid),
        inputDueDate,
        submittedUids: [],
        summary: "",
        planned: "",
        happened: "",
        why: "",
        sustains: [],
        improves: [],
        themes: [],
        actionItems: [],
        facilitatorNotes: "",
        attachments: [],
        aiDraft: null,
        aiAssist: null,
        published: null,
        changedSincePublish: false,
        version: 1,
        createdAt: at,
        createdBy: caller.uid,
        createdByName: caller.name,
        updatedAt: at,
        updatedBy: caller.uid,
        requestId,
      };
      tx.create(ref, review);
      audit(db, tx, caller, "started", "review", ref.id, `Started ${reviewNumber}: ${title} with ${participants.length} participant${participants.length === 1 ? "" : "s"}`);
      return { reviewId: ref.id, reviewNumber, replayed: false };
    });
  } catch (error) {
    throw ruleError(error);
  }
}

async function save(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const reviewId = cleanDocId(data.reviewId, "Review");
  const fields = data.review || {};
  const d = caller.departmentId;
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const { ref, data: review } = await readReview(tx, db, d, reviewId);
    checkVersion(data, review);
    const update = {};
    const changed = [];
    if (fields.title !== undefined) {
      update.title = text(fields.title, 200);
      if (!update.title) throw new HttpsError("invalid-argument", "The review needs a title.");
    }
    if (fields.participantUids !== undefined) {
      const uids = Array.isArray(fields.participantUids) ? fields.participantUids : [];
      if (uids.length > MAX_PARTICIPANTS) throw new HttpsError("invalid-argument", `Invite at most ${MAX_PARTICIPANTS} participants.`);
      const members = await readMembers(db, d, uids, { tx, label: "Participant" });
      update.participants = cleanParticipants(fields.participants, members, review.participants || []);
      update.participantUids = update.participants.map((p) => p.uid);
      changed.push("participants");
    }
    if (fields.actionItems !== undefined) {
      update.actionItems = await cleanActionItems(tx, db, d, fields.actionItems, review.actionItems || []);
      changed.push("action items");
    }
    if (fields.inputDueDate !== undefined) update.inputDueDate = cleanDate(fields.inputDueDate, "Answers due");
    if (fields.timeline !== undefined) { update.timeline = cleanTimeline(fields.timeline); changed.push("timeline"); }
    for (const key of ["summary", "planned", "happened", "why", "facilitatorNotes"]) {
      if (fields[key] !== undefined) {
        update[key] = text(fields[key], key === "summary" ? 3000 : 12000);
        if (update[key] !== review[key]) changed.push(key);
      }
    }
    for (const key of ["sustains", "improves"]) {
      if (fields[key] !== undefined) { update[key] = cleanStringList(fields[key], { max: 20, len: 600 }); changed.push(key); }
    }
    if (fields.themes !== undefined) { update.themes = cleanThemes(fields.themes); changed.push("themes"); }
    if (fields.status !== undefined && review.status !== "published") {
      update.status = cleanEnum(fields.status, ["gathering", "review"], "status");
    }
    // The facilitator applied the AI draft to the sections (in the page): record which draft.
    if (data.appliedAiDraft === true) {
      if (!review.aiDraft) throw new HttpsError("failed-precondition", "There is no AI draft on this review.");
      update.aiAssist = { model: review.aiDraft.model, draftedAt: review.aiDraft.generatedAt, appliedAt: at, appliedBy: caller.name };
      changed.push("applied the AI draft");
    }
    if (!Object.keys(update).length) return { reviewId, version: review.version || 1, unchanged: true };
    const version = Number(review.version || 1) + 1;
    tx.update(ref, { ...update, version, changedSincePublish: Boolean(review.published), updatedAt: at, updatedBy: caller.uid });
    audit(db, tx, caller, "saved", "review", reviewId, `Updated ${review.reviewNumber}${changed.length ? `: ${changed.join(", ")}` : ""}`);
    return { reviewId, version };
  });
}

/** A participant's answers: save as a draft, or submit (they can still change them until it's published). */
async function submitInput(db, request) {
  const caller = await resolve(db, request, []);
  const data = request.data || {};
  const reviewId = cleanDocId(data.reviewId, "Review");
  const answers = cleanAnswers(data.answers);
  const submit = data.submit === true;
  if (submit && !logic.AAR_PROMPT_KEYS.some((k) => answers[k])) throw new HttpsError("invalid-argument", "Answer at least one question before you send it.");
  const d = caller.departmentId;
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const { ref, data: review } = await readReview(tx, db, d, reviewId).catch((error) => {
      if (error.code === "not-found") throw new HttpsError("permission-denied", "You aren't listed on that review.");
      throw error;
    });
    if (!(review.participantUids || []).includes(caller.uid)) throw new HttpsError("permission-denied", "You aren't listed on that review.");
    if (review.status === "published") throw new HttpsError("failed-precondition", "This review has been published. Talk to the facilitator to add anything.");
    const inRef = db.collection(paths.inputs(d)).doc(inputId(reviewId, caller.uid));
    const before = await tx.get(inRef);
    const prior = before.exists ? before.data() : null;
    const record = {
      id: inRef.id,
      reviewId,
      uid: caller.uid,
      name: (review.participants || []).find((p) => p.uid === caller.uid)?.name || caller.name,
      answers,
      dictated: data.dictated === true || Boolean(prior?.dictated),
      submittedAt: submit ? at : prior?.submittedAt || "",
      createdAt: prior?.createdAt || at,
      updatedAt: at,
    };
    tx.set(inRef, record);
    if (submit) {
      const submittedUids = [...new Set([...(review.submittedUids || []), caller.uid])];
      tx.update(ref, { submittedUids, updatedAt: at });
    }
    audit(db, tx, caller, submit ? "input.submitted" : "input.saved", "input", inRef.id,
      `${submit ? (prior?.submittedAt ? "Updated" : "Sent") : "Saved"} answers for ${review.reviewNumber}`);
    return { reviewId, submittedAt: record.submittedAt };
  });
}

/** Reviews the caller is a participant on, with their own answers, and action items they own. */
async function mine(db, request) {
  const caller = await resolve(db, request, []);
  const d = caller.departmentId;
  const [reviewSnap, itemSnap] = await Promise.all([
    db.collection(paths.reviews(d)).where("participantUids", "array-contains", caller.uid).get(),
    db.collection(paths.items(d)).where("ownerUid", "==", caller.uid).get(),
  ]);
  const reviews = reviewSnap.docs.map((s) => s.data())
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 50);
  const inputSnaps = await Promise.all(reviews.map((r) => db.collection(paths.inputs(d)).doc(inputId(r.id, caller.uid)).get()));
  return {
    prompts: logic.AAR_PROMPTS,
    reviews: reviews.map((r, i) => ({
      id: r.id,
      reviewNumber: r.reviewNumber,
      title: r.title,
      status: r.status,
      incidentDate: r.incidentDate,
      address: r.address,
      incidentType: r.incidentType,
      facilitatorName: r.facilitatorName,
      inputDueDate: r.inputDueDate || "",
      published: Boolean(r.published),
      input: inputSnaps[i].exists ? { answers: inputSnaps[i].data().answers, submittedAt: inputSnaps[i].data().submittedAt || "", updatedAt: inputSnaps[i].data().updatedAt } : null,
    })),
    actionItems: itemSnap.docs.map((s) => s.data()).filter((i) => !i.removed).sort((a, b) => String(a.dueDate || "9").localeCompare(String(b.dueDate || "9"))),
  };
}

function publishedCopy(review, version, at, caller, itemsById) {
  return {
    id: review.id,
    reviewId: review.id,
    reviewNumber: review.reviewNumber,
    title: review.title,
    nerisReportNumber: review.nerisReportNumber || "",
    incidentDate: review.incidentDate || "",
    address: review.address || "",
    incidentType: review.incidentType || "",
    facilitatorName: review.facilitatorName || "",
    participants: (review.participants || []).map((p) => ({ name: p.name, unit: p.unit || "", role: p.role || "" })),
    inputCount: (review.submittedUids || []).length,
    summary: review.summary || "",
    planned: review.planned || "",
    happened: review.happened || "",
    why: review.why || "",
    sustains: review.sustains || [],
    improves: review.improves || [],
    themes: review.themes || [],
    timeline: review.timeline || [],
    actionItems: (review.actionItems || []).map((a) => ({
      itemDocId: itemDocId(review.id, a.id), id: a.id, text: a.text, ownerUid: a.ownerUid, ownerName: a.ownerName, ownerRole: a.ownerRole,
      dueDate: a.dueDate, priority: a.priority, status: itemsById.get(a.id)?.status || a.status,
    })),
    attachments: review.attachments || [],
    aiAssisted: review.aiAssist ? { model: review.aiAssist.model, draftedAt: review.aiAssist.draftedAt } : null,
    version,
    publishedAt: at,
    publishedBy: caller.uid,
    publishedByName: caller.name,
  };
}

async function publish(db, request) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const reviewId = cleanDocId(data.reviewId, "Review");
  const d = caller.departmentId;
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const { ref, data: review } = await readReview(tx, db, d, reviewId);
    checkVersion(data, review);
    if (!String(review.happened || review.summary || "").trim()) {
      throw new HttpsError("failed-precondition", "Fill in at least the summary or what happened before publishing.");
    }
    // An AI draft that was never applied isn't published: only the sections the facilitator saved are.
    const itemRefs = (review.actionItems || []).map((a) => db.collection(paths.items(d)).doc(itemDocId(reviewId, a.id)));
    const itemSnaps = await Promise.all(itemRefs.map((r) => tx.get(r)));
    const itemsById = new Map(itemSnaps.filter((s) => s.exists).map((s) => [s.data().itemId, s.data()]));
    // Items removed from the review since the last publish are dropped, not deleted.
    const staleSnap = await tx.get(db.collection(paths.items(d)).where("reviewId", "==", reviewId));
    const keep = new Set((review.actionItems || []).map((a) => a.id));
    const version = Number(review.published?.version || 0) + 1;

    (review.actionItems || []).forEach((a, i) => {
      const prior = itemsById.get(a.id);
      tx.set(itemRefs[i], {
        id: itemRefs[i].id,
        reviewId,
        reviewNumber: review.reviewNumber,
        reviewTitle: review.title,
        itemId: a.id,
        text: a.text,
        ownerUid: a.ownerUid,
        ownerName: a.ownerName,
        ownerRole: a.ownerRole,
        dueDate: a.dueDate,
        priority: a.priority,
        status: prior?.status || a.status,
        statusHistory: prior?.statusHistory || [{ status: a.status, at, by: caller.name, note: "Published" }],
        removed: false,
        createdAt: prior?.createdAt || at,
        updatedAt: at,
      });
    });
    for (const s of staleSnap.docs) {
      if (!keep.has(s.data().itemId) && !s.data().removed) tx.update(s.ref, { removed: true, status: "dropped", updatedAt: at });
    }
    tx.set(db.collection(paths.published(d)).doc(reviewId), publishedCopy(review, version, at, caller, itemsById));
    tx.update(ref, {
      status: "published",
      published: { version, at, by: caller.uid, byName: caller.name },
      changedSincePublish: false,
      actionItems: (review.actionItems || []).map((a) => ({ ...a, status: itemsById.get(a.id)?.status || a.status, publishedAt: a.publishedAt || at })),
      version: Number(review.version || 1) + 1,
      updatedAt: at,
      updatedBy: caller.uid,
    });
    audit(db, tx, caller, "published", "review", reviewId,
      `Published ${review.reviewNumber} (version ${version})${review.aiAssist ? `; drafted with AI (${review.aiAssist.model}) and reviewed by the facilitator` : ""}`);
    return { reviewId, publishedVersion: version };
  });
}

/** Update an action item's status: the facilitator/managers, or the item's owner. */
async function updateItem(db, request) {
  const caller = await resolve(db, request, []);
  const data = request.data || {};
  const id = text(data.itemDocId, 200);
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new HttpsError("invalid-argument", "Action item is required.");
  const status = cleanEnum(data.status, logic.ACTION_STATUSES, "status");
  const note = text(data.note, 500);
  const d = caller.departmentId;
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const ref = db.collection(paths.items(d)).doc(id);
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().removed) throw new HttpsError("not-found", "That action item wasn't found.");
    const item = snap.data();
    if (item.ownerUid !== caller.uid && !caller.can("manageAfterActionReviews")) {
      throw new HttpsError("permission-denied", "Only the item's owner or an AAR manager can update it.");
    }
    if (status === "dropped" && !caller.can("manageAfterActionReviews")) throw new HttpsError("permission-denied", "Only an AAR manager can drop an action item.");
    const [reviewSnap, pubSnap] = await Promise.all([
      tx.get(db.collection(paths.reviews(d)).doc(item.reviewId)),
      tx.get(db.collection(paths.published(d)).doc(item.reviewId)),
    ]);
    tx.update(ref, {
      status,
      statusHistory: [...(item.statusHistory || []), { status, at, by: caller.name, note }].slice(-50),
      ...(status === "done" ? { completedAt: at } : {}),
      updatedAt: at,
    });
    if (reviewSnap.exists) {
      const actionItems = (reviewSnap.data().actionItems || []).map((a) => (a.id === item.itemId ? { ...a, status } : a));
      tx.update(reviewSnap.ref, { actionItems, updatedAt: at });
    }
    if (pubSnap.exists) {
      const actionItems = (pubSnap.data().actionItems || []).map((a) => (a.id === item.itemId ? { ...a, status } : a));
      tx.update(pubSnap.ref, { actionItems });
    }
    audit(db, tx, caller, "item.updated", "actionItem", id, `${item.reviewNumber}: "${item.text.slice(0, 80)}" → ${status}${note ? ` (${note})` : ""}`);
    return { itemDocId: id, status };
  });
}

async function addAttachment(db, request, { bucket } = {}) {
  const caller = await resolve(db, request);
  const data = request.data || {};
  const reviewId = cleanDocId(data.reviewId, "Review");
  const d = caller.departmentId;
  const name = text(data.name, 160);
  const file = await verifyUpload(bucket, data.path, paths.filePrefix(d, reviewId), { maxBytes: MAX_FILE_BYTES, types: FILE_TYPES });
  const at = nowIso();
  return db.runTransaction(async (tx) => {
    const { ref, data: review } = await readReview(tx, db, d, reviewId);
    const list = review.attachments || [];
    if (list.some((f) => f.path === file.path)) return { reviewId, replayed: true };
    if (list.length >= MAX_ATTACHMENTS) throw new HttpsError("failed-precondition", `Keep at most ${MAX_ATTACHMENTS} attachments.`);
    const entry = { path: file.path, name: name || file.path.split("/").pop(), contentType: file.contentType, size: file.size, addedAt: at, addedBy: caller.name };
    tx.update(ref, { attachments: [...list, entry], changedSincePublish: Boolean(review.published), updatedAt: at });
    audit(db, tx, caller, "attachment.added", "review", reviewId, `${review.reviewNumber}: attached ${entry.name}`);
    return { reviewId, attachment: entry };
  });
}

// ---------------------------------------------------------------- AI draft

/**
 * Claude drafts the AAR from the report facts, the unit timeline and the participants'
 * submitted answers. Stored on the review as `aiDraft`; the sections don't change.
 * `getClient()` returns an Anthropic SDK client (tests pass a fake).
 */
async function aiDraft(db, request, { getClient }) {
  const caller = await resolve(db, request);
  const reviewId = cleanDocId(request.data?.reviewId, "Review");
  const d = caller.departmentId;
  const { ref, data: review } = await readReview(null, db, d, reviewId);
  const inputSnap = await db.collection(paths.inputs(d)).where("reviewId", "==", reviewId).get();
  const inputs = inputSnap.docs.map((s) => s.data()).filter((i) => i.submittedAt && (review.participantUids || []).includes(i.uid));
  if (!inputs.length && !review.reportFacts) {
    throw new HttpsError("failed-precondition", "There's nothing to draft from yet: link a NERIS report or wait for participants' answers.");
  }
  const blocks = logic.participantBlocks(inputs, review.participants || [], common.scrubFreeText);
  const user = logic.buildAarUserMessage({
    title: review.title,
    facts: review.reportFacts || { incidentType: review.incidentType, incidentDate: review.incidentDate },
    timeline: review.timeline || [],
    blocks,
    facilitatorNotes: common.scrubFreeText(review.facilitatorNotes || "", 3000),
  });

  await common.reserveAiUse(db, d, AI_FEATURE, AI_DAILY_LIMIT);
  let result;
  try {
    const client = getClient();
    result = await common.structuredJson(client, {
      system: logic.AAR_SYSTEM_PROMPT,
      content: user,
      schema: logic.AAR_DRAFT_SCHEMA,
      model: common.MODELS.reasoning,
      maxTokens: 12000,
    });
  } catch (error) {
    await common.releaseAiUse(db, d, AI_FEATURE);
    throw common.aiError(error, "AAR draft");
  }
  const draft = logic.normalizeAarDraft(result.data);
  const at = nowIso();
  const aiDraftRecord = {
    data: draft,
    model: result.model,
    generatedAt: at,
    generatedBy: caller.uid,
    generatedByName: caller.name,
    inputCount: inputs.length,
    participantKey: (review.participants || []).map((p, i) => ({ id: `P${i + 1}`, uid: p.uid, name: p.name })),
  };
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That review wasn't found.");
    tx.update(ref, { aiDraft: aiDraftRecord, status: snap.data().status === "gathering" ? "review" : snap.data().status, updatedAt: at });
    audit(db, tx, caller, "aiDraft", "review", reviewId, `Drafted ${review.reviewNumber} with AI (${result.model}) from ${inputs.length} participant answer${inputs.length === 1 ? "" : "s"}`);
  });
  return { reviewId, draft, model: result.model, generatedAt: at, inputCount: inputs.length };
}

const ACTIONS = { sources, start, save, submitInput, mine, publish, updateItem, addAttachment };

/** The afterActionReviews callable: { action, departmentId, ... }. */
function dispatch(db, request, deps = {}) {
  const fn = ACTIONS[request.data?.action];
  if (!fn) throw new HttpsError("invalid-argument", "Unknown after action review action.");
  return fn(db, request, deps);
}

module.exports = { MODULE_KEY, VIEW, MANAGE, AI_FEATURE, AI_DAILY_LIMIT, paths, ACTIONS, dispatch, aiDraft, ...ACTIONS };
