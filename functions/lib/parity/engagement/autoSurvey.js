/**
 * Automatic post-incident surveys: the Firestore trigger on the department's NERIS reports
 * (departments/<id>/lists/hlfd-rms-neris-fire-reports, per-item or legacy array storage).
 *
 * When a report becomes complete (see autoSurveyLogic.isCompletionTransition) and the
 * department switched the automation on, a survey is QUEUED, never sent here: sendDue sends
 * it after the delay, outside quiet hours, so there is one send path.
 *
 * Idempotent: the survey id is derived from the report id (autoSurveyId), and the queueing
 * transaction does nothing when that survey already exists, so retried or duplicate events,
 * re-approval after an unlock, and the per-item migration of a legacy list never queue twice.
 * Contact-specific refusals (opted out, surveyed recently) are recorded as a `skipped`
 * survey with the same id, so they are idempotent too and staff can see why nothing went out.
 * Nothing is queued for the demo department.
 */
const common = require("../common");
const logic = require("./logic");
const autoLogic = require("./autoSurveyLogic");
const feedback = require("./feedback");
const { isDemoDepartment } = require("../../demoGuard");
const { isItemsStorage, itemDocId } = require("../../listItemsPlan");

const NERIS_REPORTS_LIST = "hlfd-rms-neris-fire-reports";
const SYSTEM_ACTOR = (departmentId) => ({ departmentId, uid: "system", name: "Automatic post-incident survey" });
const col = (departmentId, name) => `departments/${departmentId}/${name}`;
const clock = (ctx) => (typeof ctx?.now === "function" ? ctx.now() : Date.now());

const SKIP_LABELS = {
  opted_out: "This person asked not to be contacted.",
  recently_surveyed: "This person was surveyed recently (frequency limit).",
};

/**
 * Queue (or record as skipped) the automatic survey for one report write. Returns a short
 * outcome string: ignored, demo, disabled, module_off, an ineligibility reason, exists,
 * queued, skipped:opted_out or skipped:recently_surveyed.
 */
async function processReport(db, departmentId, before, after, ctx = {}) {
  if (!departmentId || isDemoDepartment(departmentId)) return isDemoDepartment(departmentId) ? "demo" : "ignored";
  // Cheap check first: most report writes are edits, not completions.
  if (!autoLogic.isCompletionTransition(before, after)) return "ignored";
  const settings = await feedback.loadSettings(db, departmentId);
  if (!settings.autoSurvey.enabled) return "disabled";
  try {
    await common.assertModuleOn(db, departmentId, feedback.MODULE);
  } catch {
    return "module_off";
  }
  const now = clock(ctx);
  const decision = autoLogic.evaluateIncident({ before, after, settings: settings.autoSurvey, now });
  if (!decision.eligible) return decision.reason;

  const auto = settings.autoSurvey;
  const surveyId = autoLogic.autoSurveyId(decision.reportId);
  const surveyRef = db.doc(`${col(departmentId, "communityFeedbackSurveys")}/${surveyId}`);
  const type = logic.FEEDBACK_INCIDENT_TYPES[decision.incidentType] || logic.FEEDBACK_INCIDENT_TYPES.fire_other;
  const contactEntries = Object.entries(decision.contacts).filter(([, value]) => value);
  const at = new Date(now).toISOString();

  return db.runTransaction(async (tx) => {
    const existing = await tx.get(surveyRef);
    if (existing.exists) return "exists";
    // Opt-outs: any of the person's contacts opted out means no survey on any channel.
    const optOutSnaps = await Promise.all(contactEntries.map(([channel, value]) =>
      tx.get(db.doc(`${col(departmentId, "communityFeedbackOptOuts")}/${logic.optOutKey(channel, value)}`))));
    // Frequency cap: the ledger of the person's contacts, and the status of the survey each points to.
    const ledgerRefs = contactEntries.map(([channel, value]) =>
      db.doc(`${col(departmentId, "communityFeedbackContactLedger")}/${autoLogic.contactKey(channel, value)}`));
    const ledgerSnaps = await Promise.all(ledgerRefs.map((ref) => tx.get(ref)));
    const lastIds = [...new Set(ledgerSnaps.map((snap) => String(snap.data()?.lastSurveyId || "")).filter((id) => /^[A-Za-z0-9_-]{1,120}$/.test(id)))];
    const lastSnaps = await Promise.all(lastIds.map((id) => tx.get(db.doc(`${col(departmentId, "communityFeedbackSurveys")}/${id}`))));
    const statusOf = (id) => {
      const snap = lastSnaps[lastIds.indexOf(id)];
      return snap?.exists ? snap.data().status : "missing";
    };
    let skipReason = "";
    if (optOutSnaps.some((snap) => snap.exists)) skipReason = "opted_out";
    else if (ledgerSnaps.some((snap) => !autoLogic.capAllows(snap.data(), statusOf(String(snap.data()?.lastSurveyId || "")), now, auto.capDays))) {
      skipReason = "recently_surveyed";
    }

    const base = {
      id: surveyId,
      automatic: true,
      incidentType: decision.incidentType,
      incidentTypeLabel: type.label,
      incidentKind: type.kind,
      incidentDate: decision.incidentDate,
      incidentRef: { source: "neris", id: decision.reportId.slice(0, 120), label: decision.reportNumber },
      channel: decision.channel,
      contactMasked: logic.maskContact(decision.channel, decision.contact),
      template: auto.template,
      origin: "",
      sendCount: 0,
      followUp: { status: "none", turns: [], questionsAsked: 0 },
      replies: [],
      createdAt: at,
      createdBy: "system",
      createdByName: "Automatic post-incident survey",
      updatedAt: at,
    };
    const actor = SYSTEM_ACTOR(departmentId);
    if (skipReason) {
      tx.create(surveyRef, { ...base, status: "skipped", skipReason, skipLabel: SKIP_LABELS[skipReason], sendAfter: "" });
      common.auditEvent(db, tx, actor, feedback.AUDIT, {
        action: "survey.autoSkip", recordType: "communityFeedbackSurvey", recordId: surveyId,
        summary: `${type.label} on ${decision.incidentDate}: not queued (${skipReason})`,
      });
      return `skipped:${skipReason}`;
    }
    tx.create(surveyRef, { ...base, status: "queued", sendAfter: new Date(now + auto.delayHours * 3600000).toISOString() });
    tx.create(db.doc(`${col(departmentId, "communityFeedbackContacts")}/${surveyId}`), { channel: decision.channel, contact: decision.contact, createdAt: at, automatic: true });
    // The cap is per person: note every contact they gave, not only the one used.
    ledgerRefs.forEach((ref, i) => tx.set(ref, { channel: contactEntries[i][0], lastSurveyId: surveyId, lastSurveyAt: at }, { merge: true }));
    common.auditEvent(db, tx, actor, feedback.AUDIT, {
      action: "survey.autoQueue", recordType: "communityFeedbackSurvey", recordId: surveyId,
      summary: `${type.label} on ${decision.incidentDate} by ${decision.channel} (automatic, after ${auto.delayHours} h)`,
    });
    return "queued";
  });
}

/** Trigger: departments/{departmentId}/lists/hlfd-rms-neris-fire-reports/items/{itemId}. */
async function handleReportItemWritten(db, event, ctx = {}) {
  const { departmentId } = event.params || {};
  const before = event.data?.before?.exists ? event.data.before.data() || null : null;
  const after = event.data?.after?.exists ? event.data.after.data() || null : null;
  return processReport(db, departmentId, before, after, ctx);
}

/**
 * Trigger: departments/{departmentId}/lists/hlfd-rms-neris-fire-reports (legacy storage with
 * every report in an `items` array). Per-item lists are handled by the item trigger.
 */
async function handleReportListWritten(db, event, ctx = {}) {
  const { departmentId } = event.params || {};
  const before = event.data?.before?.exists ? event.data.before.data() || {} : null;
  const after = event.data?.after?.exists ? event.data.after.data() || {} : null;
  if (!after || isItemsStorage(after)) return [];
  const byId = (items) => new Map((Array.isArray(items) ? items : [])
    .filter((i) => i && typeof i === "object" && String(i.id || "").trim())
    .map((i) => [itemDocId(i.id), i]));
  const b = byId(before?.items);
  const a = byId(after.items);
  const results = [];
  for (const [docId, item] of a) {
    const prior = b.get(docId) || null;
    if (!autoLogic.isCompletionTransition(prior, item)) continue;
    results.push(await processReport(db, departmentId, prior, item, ctx));
  }
  return results;
}

module.exports = { NERIS_REPORTS_LIST, processReport, handleReportItemWritten, handleReportListWritten };
