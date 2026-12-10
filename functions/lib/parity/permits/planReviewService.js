/**
 * Plan review: construction and fire protection submittals, plan sets (PDF), an assigned
 * reviewer, review cycles with comments tied to a sheet and a code section, an outcome per
 * cycle with its letter, turnaround times, and the acceptance inspection at the end.
 *
 *   planReviewSettings/main            numbering, target turnaround days, letter text
 *   planReviewSubmittals/{id}          the project: status, reviewer, cycle summaries
 *   planReviewCycles/{id}_C{n}         one submission of plans: plan sets, outcome, letter
 *   planReviewComments/{id}            review comments; open required ones block approval
 *   planReviewCounters/{kind-year}     submittal number counter
 *   planReviewAuditEvents/{id}         every change, written in the change's transaction
 *
 * A cycle's letter is a snapshot taken when the cycle is decided, so a reprint later says
 * exactly what was sent.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const shared = require("./shared");
const inspections = require("./inspections");

const { text, nowIso, cleanDocId, cleanRequestId, cleanDate } = common;
const { paths, AUDIT } = shared;
const MAX_PLAN_SETS = 40;
const MAX_LETTER_COMMENTS = 300;

const DEFAULT_SETTINGS = {
  submittalPrefix: "PR",
  padding: 4,
  targetDays: 14,
  targetDaysByType: {},
  timeZone: "America/Chicago",
  reviewerTitle: "Plans Examiner",
  letterFooter: "Approval of plans does not authorize any violation of the adopted fire code. Call the fire prevention office to schedule the acceptance inspection.",
  acceptanceInspectionTypeId: "",
};

function normalizeSettings(raw) {
  const s = raw || {};
  const target = Math.round(Number(s.targetDays));
  const byType = {};
  for (const type of logic.PLAN_REVIEW_TYPES) {
    const v = Math.round(Number(s.targetDaysByType?.[type]));
    if (Number.isInteger(v) && v >= 1 && v <= 365) byType[type] = v;
  }
  return {
    submittalPrefix: logic.cleanPrefix(s.submittalPrefix, DEFAULT_SETTINGS.submittalPrefix),
    padding: Math.min(Math.max(Math.round(Number(s.padding)) || DEFAULT_SETTINGS.padding, 3), 6),
    targetDays: Number.isInteger(target) && target >= 1 && target <= 365 ? target : DEFAULT_SETTINGS.targetDays,
    targetDaysByType: byType,
    timeZone: text(s.timeZone, 60) || DEFAULT_SETTINGS.timeZone,
    reviewerTitle: s.reviewerTitle === "" ? "" : (text(s.reviewerTitle, 120) || DEFAULT_SETTINGS.reviewerTitle),
    letterFooter: s.letterFooter === "" ? "" : (text(s.letterFooter, 1500) || DEFAULT_SETTINGS.letterFooter),
    acceptanceInspectionTypeId: /^[A-Za-z0-9_-]{1,120}$/.test(String(s.acceptanceInspectionTypeId || "")) ? s.acceptanceInspectionTypeId : "",
  };
}

const audit = (db, tx, caller, args) => common.auditEvent(db, tx, caller, AUDIT.planReviews, { recordType: "submittal", ...args });
const cycleId = (submittalId, n) => `${submittalId}_C${n}`;

function targetFor(settings, projectType) {
  return settings.targetDaysByType[projectType] || settings.targetDays;
}

async function saveSettings(db, request) {
  const caller = await shared.caller(db, request, "planConfig");
  const input = request.data?.settings || {};
  const settings = normalizeSettings(input);
  if (input.submittalPrefix && settings.submittalPrefix !== String(input.submittalPrefix).trim().toUpperCase()) {
    throw new HttpsError("invalid-argument", "The number prefix is 1 to 12 letters or digits.");
  }
  if (input.targetDays !== undefined && settings.targetDays !== Math.round(Number(input.targetDays))) {
    throw new HttpsError("invalid-argument", "The target turnaround is 1 to 365 days.");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: settings.timeZone });
  } catch {
    throw new HttpsError("invalid-argument", "Choose a valid time zone.");
  }
  const ref = db.doc(paths.planSettings(caller.departmentId));
  await db.runTransaction(async (tx) => {
    if (settings.acceptanceInspectionTypeId) {
      const typeSnap = await tx.get(db.doc(`departments/${caller.departmentId}/inspectionTypes/${settings.acceptanceInspectionTypeId}`));
      if (!typeSnap.exists) throw new HttpsError("not-found", "That inspection type wasn't found.");
    }
    tx.set(ref, { ...settings, updatedAt: nowIso(), updatedBy: caller.uid, updatedByName: caller.name });
    audit(db, tx, caller, { action: "planReview.settings.saved", recordType: "settings", recordId: "main", summary: "Saved plan review settings" });
  });
  return { settings };
}

function cleanSubmittalFields(input) {
  const projectName = text(input.projectName, 200);
  if (!projectName) throw new HttpsError("invalid-argument", "Name the project.");
  const valuation = input.valuation === "" || input.valuation === undefined || input.valuation === null ? null : logic.money(input.valuation);
  if (input.valuation !== "" && input.valuation !== undefined && input.valuation !== null && valuation === null) {
    throw new HttpsError("invalid-argument", "The valuation must be a dollar amount.");
  }
  return {
    projectName,
    projectType: common.cleanEnum(input.projectType, logic.PLAN_REVIEW_TYPES, "submittal type"),
    description: text(input.description, 4000),
    siteAddress: text(input.siteAddress, 300),
    applicant: shared.cleanContact(input.applicant, { requireName: true, label: "applicant" }),
    contractor: shared.cleanContact(input.contractor, { label: "contractor" }),
    valuation,
    buildingPermitNumber: text(input.buildingPermitNumber, 60),
  };
}

async function readPermitLink(tx, db, d, permitId) {
  if (!permitId) return null;
  const snap = await tx.get(db.doc(`${paths.permitRecords(d)}/${permitId}`));
  if (!snap.exists) throw new HttpsError("not-found", "That permit wasn't found.");
  return { id: snap.id, number: snap.data().permitNumber || snap.data().applicationNumber || "" };
}

async function createSubmittal(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const requestId = cleanRequestId(request.data?.requestId);
  const input = request.data?.submittal || {};
  const d = caller.departmentId;
  const fields = cleanSubmittalFields(input);
  const occupancyId = input.occupancyId ? cleanDocId(input.occupancyId, "Occupancy") : "";
  const permitId = input.permitId ? cleanDocId(input.permitId, "Permit") : "";
  if (!occupancyId && !fields.siteAddress) throw new HttpsError("invalid-argument", "Link an occupancy or enter the project address.");
  const receivedOnInput = cleanDate(input.receivedOn, "Received on");
  const ref = db.collection(paths.submittals(d)).doc(`PR-${requestId}`);
  const cRef = db.collection(paths.cycles(d)).doc(cycleId(ref.id, 1));

  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) return { submittalId: ref.id, submittalNumber: existing.data().submittalNumber, repeated: true };
    const settings = normalizeSettings((await tx.get(db.doc(paths.planSettings(d)))).data());
    const occupancy = await shared.readOccupancy(tx, db, d, occupancyId);
    const permit = await readPermitLink(tx, db, d, permitId);
    const todayDay = shared.today(settings.timeZone);
    const receivedOn = receivedOnInput || todayDay;
    if (receivedOn > todayDay) throw new HttpsError("invalid-argument", "The received date can't be in the future.");
    const claim = await shared.claimNumber(tx, db, paths.planCounters(d), { kind: "submittal", prefix: settings.submittalPrefix, year: receivedOn.slice(0, 4), padding: settings.padding });
    const at = nowIso();
    const dueOn = logic.addDays(receivedOn, targetFor(settings, fields.projectType));
    claim.commit();
    tx.create(ref, {
      id: ref.id,
      submittalNumber: claim.number,
      status: "received",
      ...fields,
      occupancyId,
      occupancySnapshot: occupancy,
      address: shared.fullAddress(occupancy, fields.siteAddress),
      permitId: permit?.id || "",
      permitNumber: permit?.number || "",
      reviewer: null,
      currentCycle: 1,
      cycles: [{ number: 1, receivedOn, dueOn, outcome: "", decidedOn: "", turnaroundDays: null }],
      openCommentCount: 0,
      receivedOn,
      dueOn,
      conditions: [],
      acceptanceInspections: [],
      finalOutcome: "",
      closedAt: "",
      createdAt: at,
      createdBy: caller.uid,
      createdByName: caller.name,
      updatedAt: at,
      history: [shared.historyEntry(caller, "received")],
    });
    tx.create(cRef, {
      id: cRef.id, submittalId: ref.id, number: 1, receivedOn, dueOn, planSets: [], reviewStartedAt: "",
      outcome: "", decidedAt: "", decidedOn: "", summary: "", letter: null, note: text(input.note, 1000), createdAt: at, updatedAt: at,
    });
    audit(db, tx, caller, {
      action: "planReview.submittal.created", recordId: ref.id,
      summary: `Submittal ${claim.number}: ${fields.projectName} (${fields.projectType.replace(/_/g, " ")})`,
    });
    return { submittalId: ref.id, submittalNumber: claim.number, cycleId: cRef.id };
  });
}

/** Run a change on one submittal (and optionally its current cycle) in a transaction. */
async function changeSubmittal(db, caller, submittalId, { statuses, withCycle = false }, change) {
  const d = caller.departmentId;
  const ref = db.collection(paths.submittals(d)).doc(cleanDocId(submittalId, "Submittal"));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That submittal wasn't found.");
    const submittal = snap.data();
    if (statuses && !statuses.includes(submittal.status)) {
      throw new HttpsError("failed-precondition", `That can't be done while the submittal is ${submittal.status.replace(/_/g, " ")}.`);
    }
    let cycle = null;
    let cRef = null;
    if (withCycle) {
      cRef = db.collection(paths.cycles(d)).doc(cycleId(ref.id, submittal.currentCycle));
      const cSnap = await tx.get(cRef);
      if (!cSnap.exists) throw new HttpsError("not-found", "The current review cycle wasn't found.");
      cycle = cSnap.data();
    }
    return change(tx, { ref, submittal, cRef, cycle });
  });
}

const UNDECIDED = ["received", "in_review"];

async function updateSubmittal(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const input = request.data?.submittal || {};
  const fields = cleanSubmittalFields(input);
  const occupancyId = input.occupancyId ? cleanDocId(input.occupancyId, "Occupancy") : "";
  const permitId = input.permitId ? cleanDocId(input.permitId, "Permit") : "";
  if (!occupancyId && !fields.siteAddress) throw new HttpsError("invalid-argument", "Link an occupancy or enter the project address.");
  return changeSubmittal(db, caller, request.data?.submittalId, { statuses: logic.SUBMITTAL_OPEN_STATUSES }, async (tx, { ref, submittal }) => {
    const occupancy = await shared.readOccupancy(tx, db, caller.departmentId, occupancyId);
    const permit = await readPermitLink(tx, db, caller.departmentId, permitId);
    tx.update(ref, {
      ...fields,
      occupancyId,
      occupancySnapshot: occupancy,
      address: shared.fullAddress(occupancy, fields.siteAddress),
      permitId: permit?.id || "",
      permitNumber: permit?.number || "",
      updatedAt: nowIso(),
      history: shared.withHistory(submittal, shared.historyEntry(caller, "edited")),
    });
    audit(db, tx, caller, { action: "planReview.submittal.updated", recordId: ref.id, summary: `Edited submittal ${submittal.submittalNumber}` });
    return { submittalId: ref.id };
  });
}

async function assignReviewer(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const input = request.data?.reviewer || {};
  const self = input.self === true;
  const reviewer = self
    ? { uid: caller.uid, personnelId: text(input.personnelId, 120), name: caller.name }
    : { uid: "", personnelId: text(input.personnelId, 120), name: text(input.name, 120) };
  if (!reviewer.name) throw new HttpsError("invalid-argument", "Choose the reviewer.");
  return changeSubmittal(db, caller, request.data?.submittalId, { statuses: logic.SUBMITTAL_OPEN_STATUSES }, async (tx, { ref, submittal }) => {
    const at = nowIso();
    tx.update(ref, {
      reviewer: { ...reviewer, assignedAt: at, assignedByName: caller.name },
      updatedAt: at,
      history: shared.withHistory(submittal, shared.historyEntry(caller, `assigned to ${reviewer.name}`)),
    });
    audit(db, tx, caller, { action: "planReview.reviewer.assigned", recordId: ref.id, summary: `Assigned ${submittal.submittalNumber} to ${reviewer.name}` });
    return { submittalId: ref.id };
  });
}

async function startReview(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  return changeSubmittal(db, caller, request.data?.submittalId, { statuses: ["received"], withCycle: true }, async (tx, { ref, submittal, cRef }) => {
    const at = nowIso();
    tx.update(cRef, { reviewStartedAt: at, updatedAt: at });
    tx.update(ref, {
      status: "in_review",
      reviewer: submittal.reviewer || { uid: caller.uid, personnelId: "", name: caller.name, assignedAt: at, assignedByName: caller.name },
      updatedAt: at,
      history: shared.withHistory(submittal, shared.historyEntry(caller, `review of cycle ${submittal.currentCycle} started`)),
    });
    audit(db, tx, caller, { action: "planReview.review.started", recordId: ref.id, summary: `Started review of ${submittal.submittalNumber} cycle ${submittal.currentCycle}` });
    return { submittalId: ref.id };
  });
}

// ---------------------------------------------------------------- plan sets

async function attachPlanSet(db, bucket, request) {
  const caller = await shared.caller(db, request, "planReview");
  const submittalId = cleanDocId(request.data?.submittalId, "Submittal");
  const file = await shared.verifyUpload(bucket, caller, { area: "planReviews", recordId: submittalId, file: request.data?.file });
  file.label = text(request.data?.file?.label, 120);
  return changeSubmittal(db, caller, submittalId, { statuses: UNDECIDED, withCycle: true }, async (tx, { ref, submittal, cRef, cycle }) => {
    const sets = cycle.planSets || [];
    if (sets.some((f) => f.id === file.id)) return { submittalId: ref.id, fileId: file.id, repeated: true };
    if (sets.length >= MAX_PLAN_SETS) throw new HttpsError("failed-precondition", `A cycle can hold at most ${MAX_PLAN_SETS} plan files.`);
    tx.update(cRef, { planSets: [...sets, { ...file, cycleNumber: cycle.number }], updatedAt: nowIso() });
    tx.update(ref, { updatedAt: nowIso() });
    audit(db, tx, caller, { action: "planReview.planSet.added", recordId: ref.id, summary: `Added ${file.name} to ${submittal.submittalNumber} cycle ${cycle.number}` });
    return { submittalId: ref.id, fileId: file.id };
  });
}

async function removePlanSet(db, bucket, request) {
  const caller = await shared.caller(db, request, "planReview");
  const fileId = cleanDocId(request.data?.fileId, "File");
  const removed = await changeSubmittal(db, caller, request.data?.submittalId, { statuses: UNDECIDED, withCycle: true }, async (tx, { ref, submittal, cRef, cycle }) => {
    const file = (cycle.planSets || []).find((f) => f.id === fileId);
    if (!file) throw new HttpsError("not-found", "That plan file isn't on the current cycle.");
    tx.update(cRef, { planSets: cycle.planSets.filter((f) => f.id !== fileId), updatedAt: nowIso() });
    audit(db, tx, caller, { action: "planReview.planSet.removed", recordId: ref.id, summary: `Removed ${file.name} from ${submittal.submittalNumber} cycle ${cycle.number}` });
    return file;
  });
  await shared.deleteStored(bucket, removed.path);
  return { removed: fileId };
}

// ---------------------------------------------------------------- comments

/** The code section a comment cites: a Code Library node (checked) or typed text. */
async function readCodeRef(tx, db, input) {
  if (!input) return null;
  // Code Library node ids keep dots from section numbers (ifc-2024_section_903.3.1.1).
  const codeNodeId = text(input.codeNodeId, 200);
  if (codeNodeId && (!/^[A-Za-z0-9_.-]{1,200}$/.test(codeNodeId) || /^\.+$/.test(codeNodeId))) {
    throw new HttpsError("invalid-argument", "That code section isn't valid.");
  }
  if (codeNodeId) {
    const snap = await tx.get(db.doc(`codeNodes/${codeNodeId}`));
    if (!snap.exists) throw new HttpsError("not-found", "That code section wasn't found in the Code Library.");
    const node = snap.data();
    let publicationLabel = "";
    if (node.publicationId && /^[A-Za-z0-9_-]{1,120}$/.test(node.publicationId)) {
      const pub = await tx.get(db.doc(`codePublications/${node.publicationId}`));
      if (pub.exists) publicationLabel = text(pub.data().shortName || pub.data().code || pub.data().name, 60);
    }
    return {
      codeNodeId,
      publicationId: text(node.publicationId, 120),
      publicationLabel,
      sectionNumber: text(node.number, 40),
      sectionTitle: text(node.title, 200),
    };
  }
  const sectionNumber = text(input.sectionNumber, 40);
  if (!sectionNumber) return null;
  return { codeNodeId: "", publicationId: "", publicationLabel: text(input.publicationLabel, 60), sectionNumber, sectionTitle: text(input.sectionTitle, 200) };
}

function cleanCommentFields(input) {
  const comment = text(input.comment, 4000);
  if (!comment) throw new HttpsError("invalid-argument", "Write the comment.");
  return {
    comment,
    sheet: text(input.sheet, 40),
    detail: text(input.detail, 80),
    discipline: text(input.discipline, 60),
    severity: common.cleanEnum(input.severity, logic.COMMENT_SEVERITIES, "comment type", "required"),
  };
}

async function openCommentCount(tx, db, d, submittalId) {
  const snap = await tx.get(db.collection(paths.comments(d)).where("submittalId", "==", submittalId).where("status", "==", "open"));
  return snap.size;
}

async function addComment(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const requestId = cleanRequestId(request.data?.requestId);
  const input = request.data?.comment || {};
  const fields = cleanCommentFields(input);
  const d = caller.departmentId;
  const commentRef = db.collection(paths.comments(d)).doc(`PRC-${requestId}`);
  return changeSubmittal(db, caller, request.data?.submittalId, { statuses: UNDECIDED, withCycle: true }, async (tx, { ref, submittal, cRef, cycle }) => {
    const existing = await tx.get(commentRef);
    if (existing.exists) return { commentId: commentRef.id, repeated: true };
    const codeRef = await readCodeRef(tx, db, input.codeRef);
    const open = await openCommentCount(tx, db, d, ref.id);
    const at = nowIso();
    tx.create(commentRef, {
      id: commentRef.id,
      submittalId: ref.id,
      cycleNumber: cycle.number,
      ...fields,
      codeRef,
      status: "open",
      response: "",
      resolution: "",
      createdAt: at,
      createdByUid: caller.uid,
      createdByName: caller.name,
      updatedAt: at,
    });
    if (submittal.status === "received") tx.update(cRef, { reviewStartedAt: at, updatedAt: at });
    tx.update(ref, { openCommentCount: open + 1, status: submittal.status === "received" ? "in_review" : submittal.status, updatedAt: at });
    audit(db, tx, caller, {
      action: "planReview.comment.added", recordId: ref.id,
      summary: `Comment on ${submittal.submittalNumber}${fields.sheet ? ` sheet ${fields.sheet}` : ""}${codeRef ? ` (${logic.citationLabel(codeRef)})` : ""}`,
    });
    return { commentId: commentRef.id };
  });
}

async function updateComment(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const d = caller.departmentId;
  const commentRef = db.collection(paths.comments(d)).doc(cleanDocId(request.data?.commentId, "Comment"));
  const input = request.data?.comment || {};
  const status = input.status === undefined ? null : common.cleanEnum(input.status, logic.COMMENT_STATUSES, "comment status");
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(commentRef);
    if (!snap.exists) throw new HttpsError("not-found", "That comment wasn't found.");
    const current = snap.data();
    const ref = db.collection(paths.submittals(d)).doc(current.submittalId);
    const sSnap = await tx.get(ref);
    if (!sSnap.exists) throw new HttpsError("not-found", "That submittal wasn't found.");
    const submittal = sSnap.data();
    if (!logic.SUBMITTAL_OPEN_STATUSES.includes(submittal.status)) throw new HttpsError("failed-precondition", "The submittal is closed.");
    const editingText = input.comment !== undefined;
    // Wording, sheet and citation change only during review of the cycle the comment was made in.
    if (editingText && (current.cycleNumber !== submittal.currentCycle || !UNDECIDED.includes(submittal.status))) {
      throw new HttpsError("failed-precondition", "Comments from an earlier cycle can be resolved or answered, not reworded.");
    }
    const patch = { updatedAt: nowIso() };
    if (editingText) {
      Object.assign(patch, cleanCommentFields({ ...current, ...input }));
      if (input.codeRef !== undefined) patch.codeRef = await readCodeRef(tx, db, input.codeRef);
    }
    if (input.response !== undefined) patch.response = text(input.response, 4000);
    if (status && status !== current.status) {
      patch.status = status;
      if (status === "resolved") {
        patch.resolution = text(input.resolution, 1000);
        patch.resolvedAt = nowIso();
        patch.resolvedByName = caller.name;
        patch.resolvedInCycle = submittal.currentCycle;
      } else if (status === "open") {
        patch.resolvedAt = "";
        patch.resolvedByName = "";
        patch.resolvedInCycle = null;
      }
    }
    const open = await openCommentCount(tx, db, d, ref.id);
    const delta = (patch.status === "open" ? 1 : 0) - (patch.status && current.status === "open" && patch.status !== "open" ? 1 : 0);
    tx.update(commentRef, patch);
    tx.update(ref, { openCommentCount: Math.max(0, open + delta), updatedAt: patch.updatedAt });
    audit(db, tx, caller, {
      action: patch.status ? `planReview.comment.${patch.status}` : "planReview.comment.updated", recordType: "comment", recordId: commentRef.id,
      summary: `${patch.status ? `Marked ${patch.status}` : "Edited"} a comment on ${submittal.submittalNumber}${current.sheet ? ` sheet ${current.sheet}` : ""}`,
    });
    return { commentId: commentRef.id };
  });
}

// ---------------------------------------------------------------- decisions

async function decideCycle(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const outcome = common.cleanEnum(request.data?.outcome, logic.CYCLE_OUTCOMES, "outcome");
  const summary = text(request.data?.summary, 4000);
  const conditions = shared.cleanLines(request.data?.conditions);
  if (outcome === "approved_conditions" && !conditions.length) throw new HttpsError("invalid-argument", "List the conditions of approval.");
  if (outcome === "denied" && !summary) throw new HttpsError("invalid-argument", "Give the reason the plans are denied. It goes on the letter.");
  const d = caller.departmentId;
  return changeSubmittal(db, caller, request.data?.submittalId, { statuses: UNDECIDED, withCycle: true }, async (tx, { ref, submittal, cRef, cycle }) => {
    const settings = normalizeSettings((await tx.get(db.doc(paths.planSettings(d)))).data());
    const commentsSnap = await tx.get(db.collection(paths.comments(d)).where("submittalId", "==", ref.id));
    const comments = commentsSnap.docs.map((doc) => doc.data());
    const blocking = logic.blockingComments(comments);
    if ((outcome === "approved" || outcome === "approved_conditions") && blocking.length) {
      throw new HttpsError("failed-precondition", `${blocking.length} required comment${blocking.length === 1 ? " is" : "s are"} still open. Resolve them or choose Revise and resubmit.`);
    }
    const open = comments.filter((c) => c.status === "open");
    if (outcome === "revise_resubmit" && !open.length) throw new HttpsError("failed-precondition", "Add the comments the applicant has to address first.");
    if (!(cycle.planSets || []).length && outcome !== "denied") throw new HttpsError("failed-precondition", "Attach the plan set reviewed in this cycle first.");
    const at = nowIso();
    const decidedOn = shared.today(settings.timeZone);
    const turnaround = Math.max(0, logic.daysBetween(cycle.receivedOn, decidedOn) ?? 0);
    // The letter lists what is open now and what was resolved in this cycle.
    const letterComments = comments
      .filter((c) => c.status === "open" || (c.status === "resolved" && c.resolvedInCycle === cycle.number))
      .sort((a, b) => (a.cycleNumber - b.cycleNumber) || String(a.sheet).localeCompare(String(b.sheet), undefined, { numeric: true }) || String(a.createdAt).localeCompare(String(b.createdAt)))
      .slice(0, MAX_LETTER_COMMENTS)
      .map((c) => ({
        id: c.id, cycleNumber: c.cycleNumber, sheet: c.sheet, detail: c.detail, discipline: c.discipline || "", severity: c.severity,
        comment: c.comment, codeRef: c.codeRef || null, status: c.status, resolution: c.resolution || "",
      }));
    const letter = {
      issuedAt: at,
      date: decidedOn,
      outcome,
      summary,
      conditions,
      comments: letterComments,
      reviewerName: submittal.reviewer?.name || caller.name,
      reviewerTitle: settings.reviewerTitle,
      footer: settings.letterFooter,
      planSets: (cycle.planSets || []).map((f) => ({ name: f.name, label: f.label || "" })),
    };
    tx.update(cRef, { outcome, summary, decidedAt: at, decidedOn, decidedByUid: caller.uid, decidedByName: caller.name, turnaroundDays: turnaround, letter, updatedAt: at });
    const status = logic.statusAfterOutcome(outcome);
    const final = status !== "awaiting_resubmittal";
    const cycles = (submittal.cycles || []).map((c) => (c.number === cycle.number ? { ...c, outcome, decidedOn, turnaroundDays: turnaround } : c));
    tx.update(ref, {
      status,
      cycles,
      conditions: outcome === "approved_conditions" ? conditions : submittal.conditions || [],
      ...(final ? { finalOutcome: outcome, closedAt: at, closedOn: decidedOn, totalDays: Math.max(0, logic.daysBetween(submittal.receivedOn, decidedOn) ?? 0) } : {}),
      updatedAt: at,
      history: shared.withHistory(submittal, shared.historyEntry(caller, `cycle ${cycle.number}: ${outcome.replace(/_/g, " ")}`, summary)),
    });
    audit(db, tx, caller, {
      action: `planReview.cycle.${outcome}`, recordId: ref.id,
      summary: `${submittal.submittalNumber} cycle ${cycle.number}: ${outcome.replace(/_/g, " ")} after ${turnaround} day${turnaround === 1 ? "" : "s"} (${open.length} open comment${open.length === 1 ? "" : "s"})`,
    });
    return { submittalId: ref.id, status, cycleId: cRef.id, turnaroundDays: turnaround };
  });
}

async function resubmit(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const receivedOnInput = cleanDate(request.data?.receivedOn, "Received on");
  const note = text(request.data?.note, 1000);
  const d = caller.departmentId;
  return changeSubmittal(db, caller, request.data?.submittalId, { statuses: ["awaiting_resubmittal"] }, async (tx, { ref, submittal }) => {
    const settings = normalizeSettings((await tx.get(db.doc(paths.planSettings(d)))).data());
    const n = (submittal.currentCycle || 1) + 1;
    const cRef = db.collection(paths.cycles(d)).doc(cycleId(ref.id, n));
    const todayDay = shared.today(settings.timeZone);
    const receivedOn = receivedOnInput || todayDay;
    if (receivedOn > todayDay) throw new HttpsError("invalid-argument", "The received date can't be in the future.");
    const dueOn = logic.addDays(receivedOn, targetFor(settings, submittal.projectType));
    const at = nowIso();
    tx.create(cRef, {
      id: cRef.id, submittalId: ref.id, number: n, receivedOn, dueOn, planSets: [], reviewStartedAt: "",
      outcome: "", decidedAt: "", decidedOn: "", summary: "", letter: null, note, createdAt: at, updatedAt: at,
    });
    tx.update(ref, {
      status: "received",
      currentCycle: n,
      cycles: [...(submittal.cycles || []), { number: n, receivedOn, dueOn, outcome: "", decidedOn: "", turnaroundDays: null }],
      dueOn,
      updatedAt: at,
      history: shared.withHistory(submittal, shared.historyEntry(caller, `resubmitted (cycle ${n})`, note)),
    });
    audit(db, tx, caller, { action: "planReview.resubmitted", recordId: ref.id, summary: `${submittal.submittalNumber} resubmitted: cycle ${n}` });
    return { submittalId: ref.id, cycleId: cRef.id, cycleNumber: n };
  });
}

async function withdraw(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const reason = text(request.data?.reason, 1000);
  if (!reason) throw new HttpsError("invalid-argument", "Say why the submittal is withdrawn.");
  return changeSubmittal(db, caller, request.data?.submittalId, { statuses: logic.SUBMITTAL_OPEN_STATUSES }, async (tx, { ref, submittal }) => {
    const at = nowIso();
    tx.update(ref, {
      status: "withdrawn", finalOutcome: "withdrawn", withdrawReason: reason, closedAt: at, updatedAt: at,
      history: shared.withHistory(submittal, shared.historyEntry(caller, "withdrawn", reason)),
    });
    audit(db, tx, caller, { action: "planReview.withdrawn", recordId: ref.id, summary: `Withdrew ${submittal.submittalNumber}: ${reason}` });
    return { submittalId: ref.id };
  });
}

async function requestAcceptanceInspection(db, request) {
  const caller = await shared.caller(db, request, "planReview");
  const requestId = cleanRequestId(request.data?.requestId);
  const scheduledOn = cleanDate(request.data?.scheduledOn, "Inspection date");
  const d = caller.departmentId;
  const suffix = requestId.replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
  return changeSubmittal(db, caller, request.data?.submittalId, { statuses: ["approved", "approved_conditions"] }, async (tx, { ref, submittal }) => {
    const linked = submittal.acceptanceInspections || [];
    if (linked.some((l) => l.requestId === requestId)) return { submittalId: ref.id, repeated: true };
    const settings = normalizeSettings((await tx.get(db.doc(paths.planSettings(d)))).data());
    const typeId = request.data?.inspectionTypeId ? cleanDocId(request.data.inspectionTypeId, "Inspection type") : settings.acceptanceInspectionTypeId;
    if (!typeId) throw new HttpsError("invalid-argument", "Choose the inspection type for the acceptance inspection.");
    const year = shared.today(settings.timeZone).slice(0, 4);
    const plans = await inspections.prepareInspections(tx, db, d, { inspectionTypeIds: [typeId], occupancyId: submittal.occupancyId, year });
    const [link] = inspections.writeInspections(tx, db, d, caller, plans, () => ({
      link: {
        source: "planReview", planReviewId: ref.id, submittalNumber: submittal.submittalNumber,
        note: `Acceptance inspection for plan review ${submittal.submittalNumber}: ${submittal.projectName}.${(submittal.conditions || []).length ? ` Conditions: ${submittal.conditions.join("; ")}` : ""}`.slice(0, 1000),
      },
      scheduledStart: scheduledOn ? `${scheduledOn}T09:00:00.000Z` : "",
      idSuffix: `R${suffix}`,
    }));
    tx.update(ref, {
      acceptanceInspections: [...linked, { ...link, requestId }],
      updatedAt: nowIso(),
      history: shared.withHistory(submittal, shared.historyEntry(caller, `acceptance inspection ${link.inspectionNumber} requested`)),
    });
    audit(db, tx, caller, { action: "planReview.inspection.requested", recordId: ref.id, summary: `Requested acceptance inspection ${link.inspectionNumber} for ${submittal.submittalNumber}` });
    return { submittalId: ref.id, inspection: link };
  });
}

const ACTIONS = {
  saveSettings,
  createSubmittal,
  updateSubmittal,
  assignReviewer,
  startReview,
  addComment,
  updateComment,
  decideCycle,
  resubmit,
  withdraw,
  requestAcceptanceInspection,
};
const FILE_ACTIONS = { attachPlanSet, removePlanSet };

module.exports = {
  DEFAULT_SETTINGS,
  normalizeSettings,
  ...ACTIONS,
  ...FILE_ACTIONS,
  ACTIONS,
  FILE_ACTIONS,
};
