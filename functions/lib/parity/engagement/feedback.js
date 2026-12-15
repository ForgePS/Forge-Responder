/**
 * Community feedback: post-incident surveys of residents and patients.
 *
 * - Staff create a survey for one incident (date and a call type from a fixed list) and
 *   one contact (text or email), and send it now; or, when a manager has switched on
 *   automatic sending, queue it and the hourly job sends it within local daytime hours.
 *   Nothing is sent without one of those. Opt-outs are checked before every message,
 *   and the demo department never sends (the link is shown to staff instead).
 * - The invitation link is /feedback/<token>: 32 random bytes; only a SHA-256 hash is kept
 *   (communityFeedbackTokens, unreadable from the browser). One token belongs to one
 *   survey, expires after the department's setting (default 14 days), and is replaced
 *   when the survey is re-sent. The public page learns only the department's name, the
 *   incident date and the call type.
 * - Public calls are rate-limited per caller address (per instance) and per survey.
 * - The optional AI follow-up asks at most three polite questions and stops when the
 *   resident says so. Staff see responses, scores, AI sentiment and themes, period
 *   summaries, and can reply (AI drafts; a person edits and sends).
 * - The contact is kept apart (communityFeedbackContacts, unreadable from the browser);
 *   staff see it masked.
 * - Automatic post-incident surveys (./autoSurvey.js) queue surveys marked `automatic`
 *   when a NERIS report is completed; they go out through sendDue like any queued survey,
 *   under the automation's own switch and quiet hours. Every survey to a contact is noted
 *   in communityFeedbackContactLedger (server-only) for the automation's frequency cap.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const autoLogic = require("./autoSurveyLogic");
const ai = require("./ai");
const { isDemoDepartment, logDemoOutbound, DEMO_OUTBOUND_MESSAGE } = require("../../demoGuard");
const { safeAppOrigin, loadDepartmentName } = require("../../invites");

const MODULE = "aiAgents";
const VIEW = ["viewCommunityFeedback", "manageCommunityFeedback"];
const MANAGE = ["manageCommunityFeedback"];
const AUDIT = "communityFeedbackAuditEvents";
const DEFAULT_EXPIRY_DAYS = 14;
const PUBLIC_LIMIT_PER_SURVEY = { limit: 40, windowMs: 60 * 60 * 1000 };
const PUBLIC_LIMIT_PER_ADDRESS = { limit: 60, windowMs: 10 * 60 * 1000 };
const FOLLOW_UP_DAILY_LIMIT = 1000;
const ANALYSIS_DAILY_LIMIT = 100;
const STATUSES_OPEN_TO_PUBLIC = ["link_ready", "sent", "completed"];

const col = (departmentId, name) => `departments/${departmentId}/${name}`;
const clock = (ctx) => (typeof ctx?.now === "function" ? ctx.now() : Date.now());
const clean = (value, max) => common.scrubFreeText(value, max);

const DEFAULT_SETTINGS = {
  autoSendEnabled: false,
  autoSendDelayHours: 24,
  expiryDays: DEFAULT_EXPIRY_DAYS,
  followUpEnabled: true,
  senderName: "",
  autoSurvey: autoLogic.DEFAULT_AUTO_SURVEY,
};

async function loadSettings(db, departmentId) {
  const snap = await db.doc(`${col(departmentId, "communityFeedbackSettings")}/main`).get();
  const data = snap.data() || {};
  return { ...DEFAULT_SETTINGS, ...data, autoSurvey: autoLogic.normalizeAutoSurvey(data.autoSurvey) };
}

/** Note a survey to a contact in the frequency ledger (inside the caller's transaction). */
function noteContactInLedger(db, tx, departmentId, channel, contact, surveyId, at) {
  if (!contact || channel === "link") return;
  tx.set(db.doc(`${col(departmentId, "communityFeedbackContactLedger")}/${autoLogic.contactKey(channel, contact)}`),
    { channel, lastSurveyId: surveyId, lastSurveyAt: at }, { merge: true });
}

async function departmentInfo(db, departmentId, settings) {
  const [name, profile] = await Promise.all([
    loadDepartmentName(db, departmentId),
    db.doc(`departments/${departmentId}/profile/main`).get(),
  ]);
  return { name: common.text(settings?.senderName, 80) || name || "Your fire department", timeZone: profile.data()?.timezone || "America/Chicago" };
}

function dateLabel(isoDate) {
  const d = new Date(`${isoDate}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? isoDate : d.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

// ---------------------------------------------------------------- Sending

async function isOptedOut(db, departmentId, channel, contact) {
  const snap = await db.doc(`${col(departmentId, "communityFeedbackOptOuts")}/${logic.optOutKey(channel, contact)}`).get();
  return snap.exists;
}

async function recordOptOut(db, departmentId, channel, contact, source) {
  await db.doc(`${col(departmentId, "communityFeedbackOptOuts")}/${logic.optOutKey(channel, contact)}`)
    .set({ channel, source, at: common.nowIso() }, { merge: true });
}

function invitationText({ channel, departmentName, incidentDate, url, expiryDays = DEFAULT_EXPIRY_DAYS, template = "standard" }) {
  const when = dateLabel(incidentDate);
  if (template === "brief") return autoLogic.briefInvitation({ channel, departmentName, when, url });
  if (channel === "sms") {
    return { body: `${departmentName}: thank you for letting us help on ${when}. Would you tell us how we did? It takes a minute: ${url} Reply STOP to opt out.` };
  }
  return {
    subject: `How did we do? ${departmentName}`,
    text: [
      "Hello,",
      "",
      `${departmentName} responded to a call with you on ${when}. We'd like to know how we did. The survey takes about a minute and is optional:`,
      url,
      "",
      `The link works for ${expiryDays} days and only for this survey.`,
      "",
      `To stop these emails, open ${url}?stop=1 and choose "Don't contact me again".`,
    ].join("\n"),
  };
}

/**
 * Issue a new token for a survey (replacing any earlier one) and send the invitation on
 * its channel. Returns { status, url?, message }. Writes the survey, token and audit.
 */
async function issueAndSend(db, departmentId, surveyId, ctx, { actor = null, settings, origin }) {
  const surveyRef = db.doc(`${col(departmentId, "communityFeedbackSurveys")}/${surveyId}`);
  const tokenRef = db.doc(`${col(departmentId, "communityFeedbackTokens")}/${surveyId}`);
  const contactRef = db.doc(`${col(departmentId, "communityFeedbackContacts")}/${surveyId}`);
  const [surveySnap, contactSnap] = await Promise.all([surveyRef.get(), contactRef.get()]);
  const survey = surveySnap.data();
  if (!survey) throw new HttpsError("not-found", "Survey not found.");
  if (["completed", "cancelled", "opted_out", "skipped"].includes(survey.status)) {
    throw new HttpsError("failed-precondition", "This survey is closed and can't be sent again.");
  }
  const contact = contactSnap.data()?.contact || "";
  const channel = survey.channel;
  const now = clock(ctx);
  const at = new Date(now).toISOString();

  if (channel !== "link" && await isOptedOut(db, departmentId, channel, contact)) {
    await surveyRef.update({ status: "opted_out", updatedAt: at });
    return { status: "opted_out", message: "This person asked not to be contacted. Nothing was sent." };
  }

  const token = logic.newSurveyToken();
  const expiresAt = new Date(now + Number(settings.expiryDays || DEFAULT_EXPIRY_DAYS) * 86400000).toISOString();
  const base = safeAppOrigin(origin || survey.origin || "");
  const url = `${base}/feedback/${token}`;
  const info = await departmentInfo(db, departmentId, settings);

  let status = "link_ready";
  let sendResult = "link";
  let message = "Survey link ready. Copy it and share it with the person.";
  let returnUrl = url;
  if (channel !== "link") {
    if (isDemoDepartment(departmentId)) {
      logDemoOutbound(`community feedback ${channel}`, { surveyId });
      sendResult = "demo";
      message = `${DEMO_OUTBOUND_MESSAGE} Use the link to try the survey.`;
    } else {
      const content = invitationText({ channel, departmentName: info.name, incidentDate: survey.incidentDate, url, expiryDays: Number(settings.expiryDays || DEFAULT_EXPIRY_DAYS), template: survey.template });
      if (channel === "sms") {
        const r = await ctx.sendSms(contact, content.body);
        sendResult = r.status;
        if (r.status === "opted_out") await recordOptOut(db, departmentId, "sms", contact, "carrier");
      } else {
        sendResult = await ctx.sendEmail({ to: contact, subject: content.subject, text: content.text, fromName: info.name });
      }
      returnUrl = undefined;
      if (sendResult === "sent" || sendResult === "logged") {
        status = "sent";
        message = channel === "sms" ? "Survey sent by text." : "Survey sent by email.";
      } else if (sendResult === "opted_out") {
        status = "opted_out";
        message = "This person has opted out of texts. Nothing was sent.";
      } else {
        status = "failed";
        message = sendResult === "not_configured"
          ? `${channel === "sms" ? "Texting" : "Email"} isn't set up for your department yet. Nothing was sent.`
          : "The message couldn't be sent. Try again later.";
      }
    }
  }

  await db.runTransaction(async (tx) => {
    if (status === "link_ready" || status === "sent") {
      tx.set(tokenRef, { departmentId, surveyId, tokenHash: logic.hashToken(token), expiresAt, createdAt: at, rate: {} });
    } else {
      tx.delete(tokenRef);
    }
    tx.update(surveyRef, {
      status,
      sendResult,
      ...(status === "sent" ? { sentAt: at } : {}),
      ...(status === "link_ready" ? { linkIssuedAt: at } : {}),
      expiresAt: status === "link_ready" || status === "sent" ? expiresAt : "",
      sendCount: Number(survey.sendCount || 0) + 1,
      origin: base,
      updatedAt: at,
    });
    const caller = actor || { departmentId, uid: "system", name: survey.automatic ? "Automatic post-incident survey" : "Automatic sending" };
    common.auditEvent(db, tx, caller, AUDIT, { action: "survey.send", recordType: "communityFeedbackSurvey", recordId: surveyId, summary: `${channel}: ${sendResult}` });
  });
  return { status, message, ...(returnUrl ? { url: returnUrl } : {}) };
}

// ---------------------------------------------------------------- Staff callables

async function saveSettings(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE, message: "Only community feedback managers can change these settings." });
  const s = request.data?.settings || {};
  const delay = Math.round(Number(s.autoSendDelayHours));
  const expiry = Math.round(Number(s.expiryDays));
  const data = {
    autoSendEnabled: s.autoSendEnabled === true,
    autoSendDelayHours: Number.isFinite(delay) ? Math.min(168, Math.max(1, delay)) : DEFAULT_SETTINGS.autoSendDelayHours,
    expiryDays: Number.isFinite(expiry) ? Math.min(30, Math.max(1, expiry)) : DEFAULT_EXPIRY_DAYS,
    followUpEnabled: s.followUpEnabled !== false,
    senderName: common.text(s.senderName, 80),
    // Automatic post-incident surveys: only changed when the request carries them.
    ...(s.autoSurvey && typeof s.autoSurvey === "object" ? { autoSurvey: autoLogic.normalizeAutoSurvey(s.autoSurvey) } : {}),
    updatedAt: common.nowIso(),
    updatedBy: caller.uid,
    updatedByName: caller.name,
  };
  const autoSummary = data.autoSurvey
    ? `; post-incident surveys ${data.autoSurvey.enabled ? `on (${data.autoSurvey.delayHours} h, ${data.autoSurvey.channel}, cap ${data.autoSurvey.capDays} d)` : "off"}`
    : "";
  await db.runTransaction(async (tx) => {
    tx.set(db.doc(`${col(caller.departmentId, "communityFeedbackSettings")}/main`), data, { merge: true });
    common.auditEvent(db, tx, caller, AUDIT, { action: "settings.save", recordType: "communityFeedbackSettings", recordId: "main", summary: `Automatic sending ${data.autoSendEnabled ? "on" : "off"}${autoSummary}` });
  });
  return { settings: data };
}

/**
 * Create a survey. data: { incidentType, incidentDate, incidentRef?: { source, id, label },
 * channel: "sms" | "email" | "link", contact, send: "now" | "queue" | "none", origin, requestId }.
 */
async function createSurvey(db, request, ctx = {}) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE, message: "Only community feedback managers can send surveys." });
  const d = request.data || {};
  const requestId = common.cleanRequestId(d.requestId);
  const type = logic.FEEDBACK_INCIDENT_TYPES[d.incidentType];
  if (!type) throw new HttpsError("invalid-argument", "Choose the call type from the list.");
  const incidentDate = common.cleanDate(d.incidentDate, "Incident date");
  if (!incidentDate) throw new HttpsError("invalid-argument", "Enter the incident date.");
  const now = clock(ctx);
  if (incidentDate > new Date(now + 86400000).toISOString().slice(0, 10)) throw new HttpsError("invalid-argument", "The incident date is in the future.");
  const channel = common.cleanEnum(d.channel, ["sms", "email", "link"], "way to send");
  const contact = channel === "link" ? "" : logic.normalizeContact(channel, d.contact);
  if (channel !== "link" && !contact) {
    throw new HttpsError("invalid-argument", channel === "sms" ? "Enter a 10-digit US mobile number." : "Enter a valid email address.");
  }
  const send = common.cleanEnum(d.send, ["now", "queue", "none"], "sending option", "now");
  const settings = await loadSettings(db, caller.departmentId);
  if (send === "queue" && !settings.autoSendEnabled) {
    throw new HttpsError("failed-precondition", "Automatic sending is off. A manager can switch it on in Settings, or send the survey now.");
  }
  if (channel !== "link" && await isOptedOut(db, caller.departmentId, channel, contact)) {
    throw new HttpsError("failed-precondition", "This person asked not to be contacted about surveys.");
  }

  const ref = d.incidentRef || {};
  const surveyId = `CF-${requestId}`.slice(0, 80);
  const surveyRef = db.doc(`${col(caller.departmentId, "communityFeedbackSurveys")}/${surveyId}`);
  const at = new Date(now).toISOString();
  let created = false;
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(surveyRef);
    if (existing.exists) return; // a retry of the same action
    created = true;
    tx.create(surveyRef, {
      id: surveyId,
      status: send === "queue" ? "queued" : "draft",
      incidentType: d.incidentType,
      incidentTypeLabel: type.label,
      incidentKind: type.kind,
      incidentDate,
      incidentRef: {
        source: common.cleanEnum(ref.source, ["neris", "pcr", "cad", "manual"], "incident source", "manual"),
        id: common.text(ref.id, 120),
        label: common.text(ref.label, 120),
      },
      channel,
      contactMasked: logic.maskContact(channel, contact),
      origin: safeAppOrigin(d.origin || ""),
      sendAfter: send === "queue" ? new Date(now + settings.autoSendDelayHours * 3600000).toISOString() : "",
      sendCount: 0,
      followUp: { status: "none", turns: [], questionsAsked: 0 },
      replies: [],
      createdAt: at,
      createdBy: caller.uid,
      createdByName: caller.name,
      updatedAt: at,
    });
    if (channel !== "link") {
      tx.create(db.doc(`${col(caller.departmentId, "communityFeedbackContacts")}/${surveyId}`), { channel, contact, createdAt: at });
      noteContactInLedger(db, tx, caller.departmentId, channel, contact, surveyId, at);
    }
    common.auditEvent(db, tx, caller, AUDIT, { action: "survey.create", recordType: "communityFeedbackSurvey", recordId: surveyId, summary: `${type.label} on ${incidentDate} by ${channel}${send === "queue" ? " (queued)" : ""}` });
  });
  if (!created) return { surveyId, status: "exists" };
  if (send !== "now") return { surveyId, status: send === "queue" ? "queued" : "draft", message: send === "queue" ? "Survey queued for automatic sending." : "Survey saved." };
  const result = await issueAndSend(db, caller.departmentId, surveyId, ctx, { actor: caller, settings, origin: d.origin });
  return { surveyId, ...result };
}

/** Send (or re-send, with a new link) a survey. data: { surveyId, origin }. */
async function sendSurvey(db, request, ctx = {}) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE, message: "Only community feedback managers can send surveys." });
  const surveyId = common.cleanDocId(request.data?.surveyId, "Survey");
  const settings = await loadSettings(db, caller.departmentId);
  return { surveyId, ...(await issueAndSend(db, caller.departmentId, surveyId, ctx, { actor: caller, settings, origin: request.data?.origin })) };
}

/** Cancel a survey and its link. */
async function cancelSurvey(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE });
  const surveyId = common.cleanDocId(request.data?.surveyId, "Survey");
  const ref = db.doc(`${col(caller.departmentId, "communityFeedbackSurveys")}/${surveyId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Survey not found.");
    if (snap.data().status === "completed") throw new HttpsError("failed-precondition", "This survey has a response and can't be cancelled.");
    tx.update(ref, { status: "cancelled", updatedAt: common.nowIso() });
    tx.delete(db.doc(`${col(caller.departmentId, "communityFeedbackTokens")}/${surveyId}`));
    common.auditEvent(db, tx, caller, AUDIT, { action: "survey.cancel", recordType: "communityFeedbackSurvey", recordId: surveyId, summary: "Cancelled" });
  });
  return { ok: true };
}

/**
 * Hourly: send queued surveys whose time has come. The one send path for queued surveys:
 * - queued by staff: only while automatic sending is on, between 9:00 and 20:00 local time;
 * - queued by the post-incident automation (`automatic: true`): only while the automation is
 *   on, outside its quiet hours.
 */
async function sendDue(db, ctx = {}) {
  const now = clock(ctx);
  const snap = await db.collectionGroup("communityFeedbackSurveys").where("status", "==", "queued").get();
  const byDept = new Map();
  for (const doc of snap.docs) {
    const departmentId = doc.ref.parent.parent?.id;
    if (!departmentId) continue;
    if (String(doc.data().sendAfter || "") > new Date(now).toISOString()) continue;
    if (!byDept.has(departmentId)) byDept.set(departmentId, []);
    byDept.get(departmentId).push({ id: doc.id, automatic: doc.data().automatic === true });
  }
  let sent = 0;
  for (const [departmentId, queued] of byDept) {
    const settings = await loadSettings(db, departmentId);
    if (!settings.autoSendEnabled && !settings.autoSurvey.enabled) continue;
    try {
      await common.assertModuleOn(db, departmentId, MODULE);
    } catch {
      continue;
    }
    const info = await departmentInfo(db, departmentId, settings);
    const at = new Date(now);
    const manualOk = settings.autoSendEnabled && logic.withinSendingHours(at, info.timeZone);
    const autoOk = settings.autoSurvey.enabled
      && !autoLogic.inQuietHours(at, info.timeZone, settings.autoSurvey.quietStartHour, settings.autoSurvey.quietEndHour);
    const ids = queued.filter((q) => (q.automatic ? autoOk : manualOk)).map((q) => q.id);
    for (const id of ids.slice(0, 100)) {
      try {
        const r = await issueAndSend(db, departmentId, id, ctx, { settings });
        if (r.status === "sent") sent += 1;
      } catch (error) {
        console.error("Community feedback automatic send failed", departmentId, id, error?.message);
      }
    }
  }
  return { sent };
}

async function aiClientOrFail(ctx) {
  const client = ctx.getClient?.();
  if (!client) throw new HttpsError("failed-precondition", "AI features aren't set up yet (missing API key).");
  return client;
}

/** Sentiment and themes for responses not yet analysed (up to 25). data: { surveyIds? }. */
async function analyzeResponses(db, request, ctx = {}) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE });
  const client = await aiClientOrFail(ctx);
  const ids = Array.isArray(request.data?.surveyIds) ? request.data.surveyIds.slice(0, 25).map((id) => common.cleanDocId(id, "Survey")) : null;
  let surveys;
  if (ids?.length) {
    const snaps = await Promise.all(ids.map((id) => db.doc(`${col(caller.departmentId, "communityFeedbackSurveys")}/${id}`).get()));
    surveys = snaps.filter((s) => s.exists).map((s) => s.data());
  } else {
    const snap = await db.collection(col(caller.departmentId, "communityFeedbackSurveys")).where("status", "==", "completed").get();
    surveys = snap.docs.map((d) => d.data()).filter((s) => !s.analysis).slice(0, 25);
  }
  surveys = surveys.filter((s) => s.response?.submittedAt);
  if (!surveys.length) return { analyzed: 0 };
  await common.reserveAiUse(db, caller.departmentId, "communityFeedbackAnalysis", ANALYSIS_DAILY_LIMIT);
  let result;
  try {
    result = await ai.analyzeResponses(client, surveys.map((s) => ({
      ref: s.id,
      incidentTypeLabel: s.incidentTypeLabel,
      ratings: s.response.ratings,
      comment: s.response.comment,
      followUp: (s.followUp?.turns || []).filter((t) => t.by === "resident"),
    })));
  } catch (error) {
    await common.releaseAiUse(db, caller.departmentId, "communityFeedbackAnalysis");
    throw common.aiError(error, "Feedback analysis");
  }
  const at = common.nowIso();
  const batch = db.batch();
  let analyzed = 0;
  for (const r of result.results) {
    const s = surveys.find((x) => x.id === r.ref);
    if (!s) continue;
    analyzed += 1;
    batch.update(db.doc(`${col(caller.departmentId, "communityFeedbackSurveys")}/${s.id}`), {
      analysis: {
        sentiment: ["positive", "mixed", "negative"].includes(r.sentiment) ? r.sentiment : "mixed",
        themes: (r.themes || []).slice(0, 3).map((t) => common.text(t, 60).toLowerCase()).filter(Boolean),
        note: common.text(r.note, 300),
        model: result.model,
        at,
      },
    });
  }
  common.auditEvent(db, batch, caller, AUDIT, { action: "survey.analyze", recordType: "communityFeedbackSurvey", recordId: "batch", summary: `${analyzed} responses analysed` });
  await batch.commit();
  return { analyzed, model: result.model };
}

/** An AI summary of responses in a date range. data: { from, to } (incident dates). */
async function summarizePeriod(db, request, ctx = {}) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE });
  const from = common.cleanDate(request.data?.from, "From");
  const to = common.cleanDate(request.data?.to, "To");
  if (!from || !to || to < from) throw new HttpsError("invalid-argument", "Choose a date range.");
  const client = await aiClientOrFail(ctx);
  const snap = await db.collection(col(caller.departmentId, "communityFeedbackSurveys")).where("incidentDate", ">=", from).where("incidentDate", "<=", to).get();
  const surveys = snap.docs.map((d) => d.data());
  const stats = logic.feedbackStats(surveys);
  const responses = surveys.filter((s) => s.response?.submittedAt).slice(0, 200).map((s) => ({
    incidentTypeLabel: s.incidentTypeLabel,
    score: s.response.score,
    comment: s.response.comment,
    followUp: (s.followUp?.turns || []).filter((t) => t.by === "resident").map((t) => t.text).join(" / "),
  }));
  if (!responses.length) throw new HttpsError("failed-precondition", "No responses in this period yet.");
  await common.reserveAiUse(db, caller.departmentId, "communityFeedbackSummary", 50);
  let result;
  try {
    result = await ai.summarizeFeedback(client, { from, to, stats, responses });
  } catch (error) {
    await common.releaseAiUse(db, caller.departmentId, "communityFeedbackSummary");
    throw common.aiError(error, "Feedback summary");
  }
  const id = `${from}_${to}`;
  const at = common.nowIso();
  await db.runTransaction(async (tx) => {
    tx.set(db.doc(`${col(caller.departmentId, "communityFeedbackSummaries")}/${id}`), {
      id, from, to, stats, ...result.summary, model: result.model, draft: true, createdAt: at, createdBy: caller.uid, createdByName: caller.name,
    });
    common.auditEvent(db, tx, caller, AUDIT, { action: "summary.create", recordType: "communityFeedbackSummary", recordId: id, summary: `${from} to ${to}: ${responses.length} responses` });
  });
  return { summaryId: id };
}

async function surveyForReply(db, caller, surveyId) {
  const snap = await db.doc(`${col(caller.departmentId, "communityFeedbackSurveys")}/${surveyId}`).get();
  const survey = snap.data();
  if (!survey) throw new HttpsError("not-found", "Survey not found.");
  if (!survey.response?.submittedAt) throw new HttpsError("failed-precondition", "There's no response to reply to yet.");
  if (!survey.response.allowContact) throw new HttpsError("failed-precondition", "This person didn't ask to be contacted about their feedback.");
  if (survey.channel === "link") throw new HttpsError("failed-precondition", "This survey was shared by link, so there's no contact to reply to.");
  return survey;
}

/** An AI draft reply for staff to edit. data: { surveyId, staffNote? }. */
async function draftReply(db, request, ctx = {}) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE });
  const surveyId = common.cleanDocId(request.data?.surveyId, "Survey");
  const survey = await surveyForReply(db, caller, surveyId);
  const client = await aiClientOrFail(ctx);
  const settings = await loadSettings(db, caller.departmentId);
  const info = await departmentInfo(db, caller.departmentId, settings);
  await common.reserveAiUse(db, caller.departmentId, "communityFeedbackReply", 200);
  try {
    return await ai.draftReply(client, {
      channel: survey.channel, departmentName: info.name, incidentTypeLabel: survey.incidentTypeLabel,
      ratings: survey.response.ratings, comment: survey.response.comment, staffNote: clean(request.data?.staffNote, 500),
    });
  } catch (error) {
    await common.releaseAiUse(db, caller.departmentId, "communityFeedbackReply");
    throw common.aiError(error, "Reply draft");
  }
}

/** Send a staff reply. data: { surveyId, message, aiDrafted?, model? }. */
async function sendReply(db, request, ctx = {}) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE, message: "Only community feedback managers can reply." });
  const surveyId = common.cleanDocId(request.data?.surveyId, "Survey");
  const survey = await surveyForReply(db, caller, surveyId);
  const max = survey.channel === "sms" ? 480 : 4000;
  const message = common.text(request.data?.message, max);
  if (!message) throw new HttpsError("invalid-argument", "Write the reply first.");
  if ((survey.replies || []).length >= 10) throw new HttpsError("failed-precondition", "This conversation has reached the reply limit.");
  const contact = (await db.doc(`${col(caller.departmentId, "communityFeedbackContacts")}/${surveyId}`).get()).data()?.contact || "";
  if (!contact) throw new HttpsError("failed-precondition", "The contact for this survey is no longer on file.");
  if (await isOptedOut(db, caller.departmentId, survey.channel, contact)) {
    throw new HttpsError("failed-precondition", "This person asked not to be contacted. The reply wasn't sent.");
  }
  const settings = await loadSettings(db, caller.departmentId);
  const info = await departmentInfo(db, caller.departmentId, settings);
  let result;
  if (isDemoDepartment(caller.departmentId)) {
    logDemoOutbound(`community feedback reply ${survey.channel}`, { surveyId });
    result = "demo";
  } else if (survey.channel === "sms") {
    const r = await ctx.sendSms(contact, `${info.name}: ${message} Reply STOP to opt out.`);
    result = r.status;
    if (r.status === "opted_out") await recordOptOut(db, caller.departmentId, "sms", contact, "carrier");
  } else {
    result = await ctx.sendEmail({ to: contact, subject: `Your feedback to ${info.name}`, text: message, fromName: info.name });
  }
  const ok = ["sent", "logged", "demo"].includes(result);
  const at = common.nowIso();
  const ref = db.doc(`${col(caller.departmentId, "communityFeedbackSurveys")}/${surveyId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    tx.update(ref, {
      replies: [...(snap.data().replies || []), {
        text: message, channel: survey.channel, result, sentAt: at, by: caller.uid, byName: caller.name,
        aiDrafted: request.data?.aiDrafted === true, model: request.data?.aiDrafted === true ? common.text(request.data?.model, 80) : "",
      }],
      updatedAt: at,
    });
    common.auditEvent(db, tx, caller, AUDIT, { action: "survey.reply", recordType: "communityFeedbackSurvey", recordId: surveyId, summary: `Reply by ${survey.channel}: ${result}` });
  });
  return { result, ok, message: result === "demo" ? DEMO_OUTBOUND_MESSAGE : ok ? "Reply sent." : "The reply couldn't be sent." };
}

// ---------------------------------------------------------------- Public (no sign-in)

const addressHits = new Map();
/** Per-instance limit by caller address (hashed). */
function checkAddress(request, now) {
  const ip = String(request.rawRequest?.ip || request.rawRequest?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  if (!ip) return;
  const key = logic.hashToken(`ip:${ip}`);
  const r = logic.rateWindow(addressHits.get(key), now, PUBLIC_LIMIT_PER_ADDRESS);
  addressHits.set(key, r.state);
  if (addressHits.size > 5000) addressHits.delete(addressHits.keys().next().value);
  if (!r.allowed) throw new HttpsError("resource-exhausted", "Too many requests. Please wait a few minutes and try again.");
}

/** Resolve a public token to its survey; counts the call against the survey's rate limit. */
async function resolveToken(db, request, ctx) {
  const now = clock(ctx);
  checkAddress(request, now);
  const token = String(request.data?.token || "").trim();
  if (!logic.isTokenShape(token)) throw new HttpsError("not-found", "This survey link isn't valid.");
  const snap = await db.collectionGroup("communityFeedbackTokens").where("tokenHash", "==", logic.hashToken(token)).limit(1).get();
  const doc = snap.docs[0];
  const record = doc?.data();
  const state = logic.tokenState(record, now);
  if (state === "missing" || state === "revoked") throw new HttpsError("not-found", "This survey link isn't valid. It may have been replaced by a newer one.");
  if (state === "expired") throw new HttpsError("failed-precondition", "This survey link has expired. Thank you for your interest.");
  const departmentId = doc.ref.parent.parent.id;
  let allowed = true;
  await db.runTransaction(async (tx) => {
    const fresh = await tx.get(doc.ref);
    const r = logic.rateWindow(fresh.data()?.rate, now, PUBLIC_LIMIT_PER_SURVEY);
    allowed = r.allowed;
    tx.update(doc.ref, { rate: r.state });
  });
  if (!allowed) throw new HttpsError("resource-exhausted", "Too many requests for this survey. Please try again later.");
  const surveyRef = db.doc(`${col(departmentId, "communityFeedbackSurveys")}/${record.surveyId}`);
  const survey = (await surveyRef.get()).data();
  if (!survey || !STATUSES_OPEN_TO_PUBLIC.includes(survey.status)) throw new HttpsError("not-found", "This survey is no longer available.");
  return { departmentId, survey, surveyRef, tokenRef: doc.ref, now };
}

function publicView(survey, departmentName, settings, client) {
  const fu = survey.followUp || {};
  return {
    ok: true,
    departmentName,
    incidentDate: survey.incidentDate,
    incidentTypeLabel: survey.incidentTypeLabel,
    questions: logic.FEEDBACK_QUESTIONS,
    submitted: Boolean(survey.response?.submittedAt),
    followUp: {
      available: Boolean(settings.followUpEnabled && client && survey.response?.submittedAt),
      status: fu.status || "none",
      turns: (fu.turns || []).map((t) => ({ by: t.by, text: t.text })),
    },
  };
}

async function publicGetSurvey(db, request, ctx = {}) {
  const { departmentId, survey, surveyRef } = await resolveToken(db, request, ctx);
  const settings = await loadSettings(db, departmentId);
  const info = await departmentInfo(db, departmentId, settings);
  if (!survey.openedAt) await surveyRef.update({ openedAt: common.nowIso() });
  return publicView(survey, info.name, settings, ctx.getClient?.());
}

/** data: { token, ratings, comment, allowContact }. One response per survey. */
async function publicSubmit(db, request, ctx = {}) {
  const { departmentId, surveyRef } = await resolveToken(db, request, ctx);
  const ratings = logic.cleanRatings(request.data?.ratings);
  const comment = clean(request.data?.comment, 2000);
  if (!Object.keys(ratings).length && !comment) throw new HttpsError("invalid-argument", "Answer at least one question or leave a comment.");
  const score = logic.scoreSurvey(ratings);
  const at = common.nowIso();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(surveyRef);
    if (snap.data().response?.submittedAt) throw new HttpsError("already-exists", "This survey was already answered. Thank you!");
    tx.update(surveyRef, {
      status: "completed",
      response: { ratings, comment, allowContact: request.data?.allowContact === true, submittedAt: at, average: score.average, score: score.score, band: score.band },
      updatedAt: at,
    });
    common.auditEvent(db, tx, { departmentId, uid: "public", name: "Survey respondent" }, AUDIT, { action: "survey.response", recordType: "communityFeedbackSurvey", recordId: snap.id, summary: `Score ${score.score ?? "n/a"}` });
  });
  const settings = await loadSettings(db, departmentId);
  const info = await departmentInfo(db, departmentId, settings);
  return publicView((await surveyRef.get()).data(), info.name, settings, ctx.getClient?.());
}

const THANKS = "Thank you for taking the time to share this. It helps us do better.";

/** The AI follow-up. data: { token, message? } (no message = start). */
async function publicFollowUp(db, request, ctx = {}) {
  const { departmentId, survey, surveyRef } = await resolveToken(db, request, ctx);
  const settings = await loadSettings(db, departmentId);
  const info = await departmentInfo(db, departmentId, settings);
  if (!survey.response?.submittedAt) throw new HttpsError("failed-precondition", "Submit the survey first.");
  const fu = { status: "none", turns: [], questionsAsked: 0, ...(survey.followUp || {}) };
  if (["done", "declined"].includes(fu.status)) return publicView(survey, info.name, settings, ctx.getClient?.());
  const client = ctx.getClient?.();
  if (!settings.followUpEnabled || !client) throw new HttpsError("failed-precondition", "Follow-up questions aren't available for this survey.");
  const message = clean(request.data?.message, 1000);
  const at = common.nowIso();
  const turns = [...fu.turns];
  let status = fu.status === "none" ? "active" : fu.status;
  let model = fu.model || "";

  if (fu.status === "active" && !message && request.data?.stop !== true) throw new HttpsError("invalid-argument", "Type an answer, or choose No thanks.");
  if (message) turns.push({ by: "resident", text: message, at });
  if (request.data?.stop === true || (message && logic.wantsToStop(message))) {
    status = "declined";
    turns.push({ by: "department", text: THANKS, at });
  } else if (fu.questionsAsked >= logic.MAX_FOLLOW_UP_QUESTIONS) {
    status = "done";
    turns.push({ by: "department", text: THANKS, at });
  } else {
    await common.reserveAiUse(db, departmentId, "communityFeedbackFollowUp", FOLLOW_UP_DAILY_LIMIT);
    let r;
    try {
      r = await ai.feedbackFollowUp(client, {
        incidentTypeLabel: survey.incidentTypeLabel,
        ratings: survey.response.ratings,
        comment: survey.response.comment,
        exchange: turns,
        questionsAsked: fu.questionsAsked,
        maxQuestions: logic.MAX_FOLLOW_UP_QUESTIONS,
      });
    } catch (error) {
      await common.releaseAiUse(db, departmentId, "communityFeedbackFollowUp");
      throw common.aiError(error, "Feedback follow-up");
    }
    model = r.model;
    if (r.done) {
      status = "done";
      turns.push({ by: "department", text: r.message || THANKS, at });
    } else {
      fu.questionsAsked += 1;
      turns.push({ by: "department", text: r.message, at, question: true });
    }
  }
  await surveyRef.update({ followUp: { status, turns, questionsAsked: fu.questionsAsked, model }, updatedAt: at });
  return publicView((await surveyRef.get()).data(), info.name, settings, client);
}

/** "Don't contact me again": records the opt-out for this contact and closes the link. */
async function publicOptOut(db, request, ctx = {}) {
  const { departmentId, survey, surveyRef, tokenRef } = await resolveToken(db, request, ctx);
  const contact = (await db.doc(`${col(departmentId, "communityFeedbackContacts")}/${survey.id}`).get()).data()?.contact || "";
  if (contact) await recordOptOut(db, departmentId, survey.channel, contact, "survey page");
  const at = common.nowIso();
  await db.runTransaction(async (tx) => {
    tx.update(surveyRef, { optedOutAt: at, ...(survey.status === "completed" ? {} : { status: "opted_out" }), updatedAt: at });
    if (survey.status !== "completed") tx.delete(tokenRef);
    common.auditEvent(db, tx, { departmentId, uid: "public", name: "Survey respondent" }, AUDIT, { action: "survey.optOut", recordType: "communityFeedbackSurvey", recordId: survey.id, summary: "Opted out" });
  });
  return { ok: true, message: "Done. You won't receive more survey messages from us." };
}

/**
 * An inbound text to the department number (Twilio webhook, signature already checked).
 * STOP-type replies record an opt-out in every department that surveyed this number.
 * Returns the TwiML reply text ("" = none; Twilio confirms STOP itself).
 */
async function handleInboundSms(db, { from, body }) {
  const phone = logic.normalizeContact("sms", from);
  if (!phone || !logic.isSmsStop(body)) return "";
  const snap = await db.collectionGroup("communityFeedbackContacts").where("contact", "==", phone).get();
  const departments = new Set(snap.docs.map((d) => d.ref.parent.parent?.id).filter(Boolean));
  for (const departmentId of departments) await recordOptOut(db, departmentId, "sms", phone, "sms reply");
  return "";
}

module.exports = {
  MODULE,
  AUDIT,
  VIEW,
  MANAGE,
  DEFAULT_SETTINGS,
  loadSettings,
  departmentInfo,
  saveSettings,
  createSurvey,
  sendSurvey,
  cancelSurvey,
  sendDue,
  analyzeResponses,
  summarizePeriod,
  draftReply,
  sendReply,
  publicGetSurvey,
  publicSubmit,
  publicFollowUp,
  publicOptOut,
  handleInboundSms,
  invitationText,
  _addressHits: addressHits,
};
