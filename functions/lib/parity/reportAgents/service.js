/**
 * Callables for the report agents workstream (docs/parity/reportAgents.md):
 *
 *   NERIS report agent  reportAgentSend, reportAgentDecide, reportAgentReset
 *   Dispatch audio      dispatchAudioCreateUpload, dispatchAudioUpdate, dispatchAudioTranscribe,
 *                       dispatchAudioCheck, dispatchAudioExtract, dispatchAudioDelete, dispatchAudioRecentAlerts
 *
 * Each takes (db, request, deps) so tests can pass stand-ins for the Anthropic client
 * (deps.getClient) and Speech-to-Text (deps.speech) and the Storage bucket (deps.bucket).
 * Every change is written with an audit event in one transaction. Nothing here writes a
 * NERIS report: the agent returns proposals, and the member's browser applies the ones
 * they accept to their own draft.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const { isDemoDepartment } = require("../../demoGuard");
const catalog = require("./generated/fieldCatalog.cjs");
const agent = require("./agent");
const { parseBatchResult, clockAt, timestampedText } = require("./transcript");
const { extractDispatch, spokenClock } = require("./extract");

const MODULE = "aiAgents";
const COLLECTIONS = {
  conversations: "aiAgentConversations",
  agentAudit: "aiAgentAuditEvents",
  recordings: "dispatchAudioRecordings",
  audioAudit: "dispatchAudioAuditEvents",
};
const LIMITS = { reportAgent: 300, dispatchAudioTranscribe: 60, dispatchAudioExtract: 120 };
const MAX_MESSAGE = 4000;
const MAX_MESSAGES = 80;
const MAX_PROPOSALS = 200;
const MAX_DRAFT_BYTES = 300_000;
const TURN_LOCK_MS = 3 * 60_000;
const STALE_EXTRACTING_MS = 5 * 60_000;
const ACTIVE911_LIST = "hlfd-rms-active911-alerts";

/** Audio files Speech-to-Text decodes on its own, with their file extension. */
const AUDIO_TYPES = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
};
const MAX_AUDIO_BYTES = 50 * 1024 * 1024;

const { text, nowIso } = common;
const deptPath = (departmentId, name) => `departments/${departmentId}/${name}`;
const audioPath = (departmentId, recordingId, ext) => `parity/${departmentId}/reportAgents/dispatchAudio/${recordingId}/audio.${ext}`;

// ---------------------------------------------------------------- NERIS report agent

/** Only what the agent needs from the draft; no crew names; free text scrubbed. */
function cleanDraft(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) throw new HttpsError("invalid-argument", "Open a report first.");
  let size = 0;
  try {
    size = Buffer.byteLength(JSON.stringify(report));
  } catch {
    throw new HttpsError("invalid-argument", "The report couldn't be read.");
  }
  if (size > MAX_DRAFT_BYTES) throw new HttpsError("invalid-argument", "This report is too large for the assistant.");
  const ws = report.workspace && typeof report.workspace === "object" ? report.workspace : {};
  const pickModule = (id) => {
    const mod = report.modules?.[id];
    if (!mod || typeof mod !== "object") return {};
    const out = {};
    for (const [key, value] of Object.entries(mod)) {
      if (/name|phone|email|birth|contact/i.test(key) && key !== "incident_aid_department_name") continue;
      if (/narrative/i.test(key)) continue;
      out[key] = value;
    }
    return out;
  };
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  return {
    reportNumber: text(report.reportNumber, 60),
    status: text(report.status, 40),
    incidentDate: text(report.incidentDate, 20),
    incidentAddress: text(report.incidentAddress, 200),
    incidentTypeSummary: text(report.incidentTypeSummary, 400),
    disciplines: Array.isArray(report.disciplines) ? report.disciplines.map((d) => text(d, 40)).slice(0, 10) : [],
    modules: {
      core_mod_incident: pickModule("core_mod_incident"),
      mod_fire: pickModule("mod_fire"),
      mod_alarms: pickModule("mod_alarms"),
      mod_hazard: pickModule("mod_hazard"),
      mod_medical: pickModule("mod_medical"),
    },
    workspace: {
      disciplines: Array.isArray(ws.disciplines) ? ws.disciplines.map((d) => text(d, 40)).slice(0, 10) : [],
      cad: { ...obj(ws.cad), initialComments: common.scrubFreeText(ws.cad?.initialComments, 2000) },
      units: (Array.isArray(ws.units) ? ws.units : []).slice(0, 40).map((u) => ({
        unitId: text(u?.unitId, 40),
        dispatchTime: text(u?.dispatchTime, 30),
        enrouteTime: text(u?.enrouteTime, 30),
        arrivalTime: text(u?.arrivalTime, 30),
        clearTime: text(u?.clearTime, 30),
      })),
      location: { occupancyName: text(ws.location?.occupancyName, 120), propertyUse: text(ws.location?.propertyUse, 120), displaced: text(ws.location?.displaced, 10) },
      ems: obj(ws.ems),
      rescue: { type: text(ws.rescue?.type, 120), extricated: text(ws.rescue?.extricated, 10) },
      casualties: { injuries: text(ws.casualties?.injuries, 10), fatalities: text(ws.casualties?.fatalities, 10), ffInjuries: text(ws.casualties?.ffInjuries, 10) },
      propertyLoss: { property: text(ws.propertyLoss?.property, 20), contents: text(ws.propertyLoss?.contents, 20) },
      wildland: { acresBurned: text(ws.wildland?.acresBurned, 20) },
      actions: Array.isArray(ws.actions) ? ws.actions.slice(0, 60) : [],
      narrative: { body: common.scrubFreeText(ws.narrative?.body || report.modules?.core_mod_incident?.incident_narrative_outcome, 3000) },
    },
  };
}

function conversationId(reportId, uid) {
  return `${reportId}__${uid}`.slice(0, 700);
}

function proposalSummary(p) {
  const field = catalog.agentField(p.field);
  return `${field?.label || p.field} = ${catalog.describeValue(field, p.value)}`;
}

/** Earlier turns as plain text messages (what was said, and what was proposed and decided). */
function historyMessages(conversation) {
  const proposals = new Map((conversation.proposals || []).map((p) => [p.id, p]));
  return (conversation.messages || []).slice(-30).map((m) => {
    if (m.role !== "assistant") return { role: "user", content: m.text || "(no message)" };
    const made = (m.proposalIds || []).map((id) => proposals.get(id)).filter(Boolean);
    const note = made.length
      ? `\n\n[Proposed: ${made.map((p) => `${proposalSummary(p)} (${p.status})`).join("; ")}]`
      : "";
    return { role: "assistant", content: `${m.text || ""}${note}`.slice(0, 6000) };
  });
}

function dispatchContext(recording) {
  const x = recording.extraction || {};
  return [
    "<dispatch_recording>",
    `Recording: ${text(recording.title || recording.fileName, 120)}; started at ${recording.recordedAt || "unknown"}.`,
    `Extracted by the assistant from the transcript (check it): ${JSON.stringify({
      nature: x.nature, callKind: x.callKind, address: x.address, crossStreet: x.crossStreet,
      units: (x.units || []).map((u) => u.unitId),
      times: (x.times || []).map((t) => ({ event: t.event, unit: t.unitId, clockTime: t.clockTime || "", atSecond: t.offsetSeconds })),
      events: (x.events || []).map((e) => ({ clockTime: e.clockTime || "", description: e.description })),
      uncertain: x.uncertain,
    })}`,
    "Transcript:",
    common.scrubFreeText(timestampedText(recording.transcript, 8000), 8000),
    "</dispatch_recording>",
  ].join("\n");
}

function turnContext(draft, pending, { dispatch } = {}) {
  const working = catalog.applyChanges(draft, pending);
  const view = {
    reportNumber: draft.reportNumber,
    status: draft.status,
    valuesOnReport: catalog.filledValues(draft),
    awaitingMemberDecision: pending.map((p) => proposalSummary(p)),
    missingForNeris: catalog.missingItems(working),
    stillOpenFields: catalog.openFields(working),
  };
  return `<report>\n${JSON.stringify(view)}\n</report>${dispatch ? `\n\n${dispatch}` : ""}`;
}

async function loadRecording(db, departmentId, recordingId) {
  const snap = await db.doc(`${deptPath(departmentId, COLLECTIONS.recordings)}/${recordingId}`).get();
  if (!snap.exists || snap.data().deleted) throw new HttpsError("not-found", "That recording wasn't found.");
  return { id: snap.id, ...snap.data() };
}

/** One turn of the report agent. */
async function reportAgentSend(db, request, { getClient }) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: ["useAiAgents"], message: "You don't have permission to use the report assistant." });
  const requestId = common.cleanRequestId(request.data?.requestId);
  const reportId = common.cleanDocId(request.data?.reportId, "Report");
  const dispatchAudioId = request.data?.dispatchAudioId ? common.cleanDocId(request.data.dispatchAudioId, "Recording") : "";
  const rawMessage = text(request.data?.message, MAX_MESSAGE);
  if (!rawMessage && !dispatchAudioId) throw new HttpsError("invalid-argument", "Type or dictate a message first.");
  const message = common.scrubFreeText(rawMessage, MAX_MESSAGE);
  const draft = cleanDraft(request.data?.report);

  let recording = null;
  if (dispatchAudioId) {
    if (!caller.isCreator && !caller.can("transcribeDispatchAudio")) {
      throw new HttpsError("permission-denied", "You don't have permission to use dispatch recordings.");
    }
    recording = await loadRecording(db, caller.departmentId, dispatchAudioId);
    if (!recording.transcript?.text || !recording.extraction) {
      throw new HttpsError("failed-precondition", "That recording hasn't been transcribed and read yet.");
    }
  }

  const ref = db.doc(`${deptPath(caller.departmentId, COLLECTIONS.conversations)}/${conversationId(reportId, caller.uid)}`);
  // Claim the turn: a retry of the same request gets the saved answer; a second message waits.
  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : null;
    if (data?.lastRequestId === requestId && data.lastResult) return { replay: data.lastResult };
    if (data?.pendingRequestId && data.pendingRequestId !== requestId && Date.now() - Date.parse(data.pendingSince || 0) < TURN_LOCK_MS) {
      throw new HttpsError("failed-precondition", "The assistant is still answering your last message.");
    }
    const base = data || {
      id: ref.id,
      reportId,
      ownerUid: caller.uid,
      ownerName: caller.name,
      messages: [],
      proposals: [],
      turnCount: 0,
      createdAt: nowIso(),
    };
    tx.set(ref, { ...base, reportNumber: draft.reportNumber || base.reportNumber || "", pendingRequestId: requestId, pendingSince: nowIso(), updatedAt: nowIso() });
    return { conversation: base };
  });
  if (claim.replay) return claim.replay;
  const conversation = claim.conversation;

  const releaseLock = () => ref.update({ pendingRequestId: "", pendingSince: "" }).catch(() => undefined);
  let reserved = false;
  let turn;
  try {
    const pendingProposals = (conversation.proposals || []).filter((p) => p.status === "pending");
    const pending = pendingProposals.map((p) => ({ field: p.field, op: p.op, value: p.value }));
    const dispatch = recording ? dispatchContext(recording) : "";
    const ask = message || "Start this report from the dispatch recording: propose what it tells us, then ask me what's missing.";
    const userContent = `${turnContext(draft, pending, { dispatch })}\n\n<member_message>\n${ask}\n</member_message>`;
    const client = deps_getClient(getClient);
    await common.reserveAiUse(db, caller.departmentId, "reportAgent", LIMITS.reportAgent);
    reserved = true;
    turn = await agent.runTurn(client, { history: historyMessages(conversation), userContent, draft, pending, model: common.MODELS.reasoning });
  } catch (error) {
    if (reserved) await common.releaseAiUse(db, caller.departmentId, "reportAgent");
    await releaseLock();
    throw common.aiError(error, "Report assistant");
  }

  const at = nowIso();
  const userMessageId = common.newId("M");
  const replyId = common.newId("M");
  const newProposals = turn.proposals.map((p) => {
    const field = catalog.agentField(p.field);
    return {
      id: common.newId("P"),
      field: p.field,
      label: field?.label || p.field,
      op: p.op,
      value: p.value,
      display: catalog.describeValue(field, p.value),
      reason: text(p.reason, 200),
      status: "pending",
      messageId: replyId,
      model: turn.model,
      at,
      decidedAt: "",
    };
  });
  const result = {
    conversationId: ref.id,
    reply: turn.reply,
    kind: newProposals.length ? "proposals" : /\?\s*$/.test(turn.reply) ? "question" : "answer",
    proposals: newProposals,
    model: turn.model,
  };

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() || conversation;
    // A new value for a field supersedes an older pending proposal for the same field (or unit).
    const key = (p) => (p.field === "unit" ? `unit:${String(p.value?.unitId || "").toUpperCase().replace(/[^A-Z0-9]/g, "")}` : p.field);
    const replaced = new Set(newProposals.filter((p) => p.op !== "add").map(key));
    const proposals = (data.proposals || []).map((p) => (p.status === "pending" && replaced.has(key(p)) ? { ...p, status: "superseded", decidedAt: at } : p));
    const messages = [
      ...(data.messages || []),
      { id: userMessageId, role: "user", text: message || "(Started from the dispatch recording)", at, ...(dispatchAudioId ? { dispatchAudioId } : {}) },
      { id: replyId, role: "assistant", text: turn.reply, at, kind: result.kind, proposalIds: newProposals.map((p) => p.id), model: turn.model },
    ].slice(-MAX_MESSAGES);
    tx.set(ref, {
      ...data,
      messages,
      proposals: [...proposals, ...newProposals].slice(-MAX_PROPOSALS),
      reportNumber: draft.reportNumber || data.reportNumber || "",
      ...(dispatchAudioId ? { dispatchAudioId } : {}),
      model: turn.model,
      turnCount: Number(data.turnCount || 0) + 1,
      lastRequestId: requestId,
      lastResult: result,
      pendingRequestId: "",
      pendingSince: "",
      updatedAt: at,
    });
    if (recording) {
      const recRef = db.doc(`${deptPath(caller.departmentId, COLLECTIONS.recordings)}/${recording.id}`);
      const drafts = [...(recording.nerisDrafts || []).filter((d) => !(d.reportId === reportId && d.uid === caller.uid)), { reportId, reportNumber: draft.reportNumber, uid: caller.uid, name: caller.name, at }].slice(-20);
      tx.update(recRef, { nerisDrafts: drafts, updatedAt: at });
      common.auditEvent(db, tx, caller, COLLECTIONS.audioAudit, {
        action: "dispatchAudio.nerisDraft", recordType: "dispatchAudioRecording", recordId: recording.id,
        summary: `Started NERIS report ${draft.reportNumber || reportId} from the recording`,
      });
    }
    common.auditEvent(db, tx, caller, COLLECTIONS.agentAudit, {
      action: "reportAgent.turn", recordType: "aiAgentConversation", recordId: ref.id,
      summary: `Report assistant answered on ${draft.reportNumber || reportId}${newProposals.length ? ` with ${newProposals.length} proposal${newProposals.length === 1 ? "" : "s"}` : ""}`,
      details: { model: turn.model, proposals: newProposals.length, stopReason: turn.stopReason, ...(dispatchAudioId ? { dispatchAudioId } : {}) },
    });
  });
  return result;
}

/** Allow deps.getClient to be missing in a clear way. */
function deps_getClient(getClient) {
  if (typeof getClient !== "function") throw new HttpsError("failed-precondition", "AI features aren't set up yet.");
  return getClient();
}

/** Record the member's accept or reject of proposals (the browser applies accepted ones to its draft). */
async function reportAgentDecide(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: ["useAiAgents"], message: "You don't have permission to use the report assistant." });
  const reportId = common.cleanDocId(request.data?.reportId, "Report");
  const decision = common.cleanEnum(request.data?.decision, ["accepted", "rejected"], "decision");
  const ids = [...new Set((Array.isArray(request.data?.proposalIds) ? request.data.proposalIds : []).map((id) => text(id, 60)).filter(Boolean))].slice(0, 100);
  if (!ids.length) throw new HttpsError("invalid-argument", "Choose at least one proposal.");
  const ref = db.doc(`${deptPath(caller.departmentId, COLLECTIONS.conversations)}/${conversationId(reportId, caller.uid)}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That conversation wasn't found.");
    const data = snap.data();
    const at = nowIso();
    const decided = [];
    const proposals = (data.proposals || []).map((p) => {
      if (!ids.includes(p.id) || p.status !== "pending") return p;
      decided.push(p.id);
      return { ...p, status: decision, decidedAt: at, decidedBy: caller.uid };
    });
    if (!decided.length) throw new HttpsError("failed-precondition", "Those proposals were already decided.");
    tx.update(ref, { proposals, updatedAt: at });
    common.auditEvent(db, tx, caller, COLLECTIONS.agentAudit, {
      action: `reportAgent.${decision}`, recordType: "aiAgentConversation", recordId: ref.id,
      summary: `${decision === "accepted" ? "Accepted" : "Rejected"} ${decided.length} proposal${decided.length === 1 ? "" : "s"} on ${data.reportNumber || reportId}`,
      details: { proposalIds: decided, fields: proposals.filter((p) => decided.includes(p.id)).map((p) => p.field) },
    });
    return { decided, decision };
  });
}

/** Start the conversation over (the report is untouched). */
async function reportAgentReset(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: ["useAiAgents"], message: "You don't have permission to use the report assistant." });
  const reportId = common.cleanDocId(request.data?.reportId, "Report");
  const ref = db.doc(`${deptPath(caller.departmentId, COLLECTIONS.conversations)}/${conversationId(reportId, caller.uid)}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    tx.update(ref, { messages: [], proposals: [], lastRequestId: "", lastResult: null, pendingRequestId: "", pendingSince: "", dispatchAudioId: "", updatedAt: nowIso() });
    common.auditEvent(db, tx, caller, COLLECTIONS.agentAudit, {
      action: "reportAgent.reset", recordType: "aiAgentConversation", recordId: ref.id,
      summary: `Cleared the report assistant conversation on ${snap.data().reportNumber || reportId}`,
    });
  });
  return { ok: true };
}

// ---------------------------------------------------------------- Dispatch audio

async function audioCaller(db, request) {
  return common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: ["transcribeDispatchAudio"], message: "You don't have permission to transcribe dispatch audio." });
}

function recordingRef(db, departmentId, recordingId) {
  return db.doc(`${deptPath(departmentId, COLLECTIONS.recordings)}/${recordingId}`);
}

async function findAlert(db, departmentId, alertId) {
  if (!alertId) return null;
  const { readListItems } = require("../../listStore");
  const items = await readListItems(db, departmentId, ACTIVE911_LIST).catch(() => []);
  const alert = (items || []).find((a) => String(a?.id || "") === alertId);
  if (!alert) throw new HttpsError("not-found", "That Active911 alert wasn't found. Sync Active911 and try again.");
  return {
    id: text(alert.id, 60),
    description: text(alert.description, 300),
    address: text([alert.address, alert.city].filter(Boolean).join(", "), 200),
    units: text(alert.units, 200),
    sentAt: text(alert.sentAt, 40),
  };
}

/** Recent Active911 alerts to link a recording to (from the department's synced list). */
async function dispatchAudioRecentAlerts(db, request) {
  const caller = await audioCaller(db, request);
  const { readListItems } = require("../../listStore");
  const items = await readListItems(db, caller.departmentId, ACTIVE911_LIST).catch(() => []);
  const alerts = (items || [])
    .filter((a) => a && a.id)
    .map((a) => ({ id: text(a.id, 60), description: text(a.description, 200), address: text(a.address, 200), units: text(a.units, 200), sentAt: text(a.sentAt, 40) }))
    .sort((a, b) => String(b.sentAt).localeCompare(String(a.sentAt)))
    .slice(0, 25);
  return { alerts };
}

function cleanRecordedAt(value) {
  if (!value) return "";
  const v = catalog.normalizeDateTime(value);
  if (!v) throw new HttpsError("invalid-argument", "When the recording started must be a date and time.");
  return v;
}

/** Reserve a recording and its upload path; the browser then uploads the audio there. */
async function dispatchAudioCreateUpload(db, request) {
  const caller = await audioCaller(db, request);
  // storage.rules refuse the upload in the shared demo department (its sign-in is public), so
  // say so here instead of leaving a recording stuck at "Waiting for the upload".
  if (isDemoDepartment(caller.departmentId)) {
    throw new HttpsError("failed-precondition", "Dispatch audio uploads are turned off in the demo department.");
  }
  const contentType = text(request.data?.contentType, 60).toLowerCase();
  const ext = AUDIO_TYPES[contentType];
  if (!ext) throw new HttpsError("invalid-argument", "Upload an MP3, WAV, M4A, OGG, WebM or FLAC audio file.");
  const size = Number(request.data?.size);
  if (!Number.isFinite(size) || size <= 0) throw new HttpsError("invalid-argument", "The file is empty.");
  if (size > MAX_AUDIO_BYTES) throw new HttpsError("invalid-argument", "The recording is larger than 50 MB.");
  const fileName = text(request.data?.fileName, 160).replace(/[\\/]/g, "_") || `recording.${ext}`;
  const recordedAt = cleanRecordedAt(request.data?.recordedAt);
  const alert = await findAlert(db, caller.departmentId, text(request.data?.active911AlertId, 60));
  const ref = db.collection(deptPath(caller.departmentId, COLLECTIONS.recordings)).doc();
  const uploadPath = audioPath(caller.departmentId, ref.id, ext);
  const at = nowIso();
  const record = {
    id: ref.id,
    status: "awaiting_upload",
    title: text(request.data?.title, 120) || fileName,
    fileName,
    contentType,
    size,
    uploadPath,
    recordedAt,
    active911Alert: alert,
    createdBy: caller.uid,
    createdByName: caller.name,
    createdAt: at,
    updatedAt: at,
    error: "",
    nerisDrafts: [],
  };
  const batch = db.batch();
  batch.create(ref, record);
  common.auditEvent(db, batch, caller, COLLECTIONS.audioAudit, { action: "dispatchAudio.created", recordType: "dispatchAudioRecording", recordId: ref.id, summary: `Started an upload of ${fileName}` });
  await batch.commit();
  return { recordingId: ref.id, uploadPath, maxBytes: MAX_AUDIO_BYTES };
}

/** Recompute clock times when the recording's start time changes. */
function retime(extraction, recordedAt) {
  if (!extraction) return extraction;
  return {
    ...extraction,
    times: (extraction.times || []).map((t) => ({ ...t, clockTime: spokenClock(recordedAt, t.spokenTime) || clockAt(recordedAt, t.offsetSeconds) })),
    events: (extraction.events || []).map((e) => ({ ...e, clockTime: clockAt(recordedAt, e.offsetSeconds) })),
  };
}

/** Change the title, start time or linked Active911 alert. */
async function dispatchAudioUpdate(db, request) {
  const caller = await audioCaller(db, request);
  const recordingId = common.cleanDocId(request.data?.recordingId, "Recording");
  const ref = recordingRef(db, caller.departmentId, recordingId);
  const changes = {};
  if (request.data?.title !== undefined) changes.title = text(request.data.title, 120);
  if (request.data?.recordedAt !== undefined) changes.recordedAt = cleanRecordedAt(request.data.recordedAt);
  if (request.data?.active911AlertId !== undefined) changes.active911Alert = await findAlert(db, caller.departmentId, text(request.data.active911AlertId, 60));
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().deleted) throw new HttpsError("not-found", "That recording wasn't found.");
    const data = snap.data();
    const update = { ...changes, updatedAt: nowIso() };
    if (changes.recordedAt !== undefined && data.extraction) update.extraction = retime(data.extraction, changes.recordedAt);
    tx.update(ref, update);
    common.auditEvent(db, tx, caller, COLLECTIONS.audioAudit, { action: "dispatchAudio.updated", recordType: "dispatchAudioRecording", recordId: recordingId, summary: `Updated ${data.title || data.fileName}`, details: { fields: Object.keys(changes) } });
  });
  return { ok: true };
}

/** The audio file's first bytes must match its declared type. */
function audioSignatureOk(buffer, ext) {
  const b = Buffer.from(buffer || []);
  const ascii = (start, end) => b.subarray(start, end).toString("latin1");
  if (ext === "mp3") return ascii(0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
  if (ext === "wav") return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE";
  if (ext === "m4a") return ascii(4, 8) === "ftyp";
  if (ext === "ogg") return ascii(0, 4) === "OggS";
  if (ext === "webm") return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
  if (ext === "flac") return ascii(0, 4) === "fLaC";
  return false;
}

function speechError(error) {
  if (error instanceof HttpsError) return error;
  const code = Number(error?.code);
  console.error("dispatchAudio: Speech-to-Text failed", error?.code, error?.message);
  if (code === 7 || code === 16) return new HttpsError("failed-precondition", "Transcription isn't set up for this project yet. Contact FORGE Public Safety.");
  if (code === 8) return new HttpsError("resource-exhausted", "The transcription service is busy. Try again in a few minutes.");
  if (code === 3) return new HttpsError("invalid-argument", "The transcription service couldn't read this audio file.");
  if (code === 14 || code === 4) return new HttpsError("unavailable", "Couldn't reach the transcription service. Try again.");
  return new HttpsError("internal", "Transcription failed. Try again.");
}

/** Check the uploaded file and start Speech-to-Text batch recognition. */
async function dispatchAudioTranscribe(db, request, { bucket, speech }) {
  const caller = await audioCaller(db, request);
  const recordingId = common.cleanDocId(request.data?.recordingId, "Recording");
  const ref = recordingRef(db, caller.departmentId, recordingId);
  const record = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().deleted) throw new HttpsError("not-found", "That recording wasn't found.");
    const data = snap.data();
    if (!["awaiting_upload", "failed"].includes(data.status)) {
      throw new HttpsError("failed-precondition", data.status === "transcribing" ? "This recording is already being transcribed." : "This recording has already been transcribed.");
    }
    tx.update(ref, { status: "transcribing", error: "", updatedAt: nowIso() });
    return { id: snap.id, ...data };
  });

  let reserved = false;
  try {
    const ext = AUDIO_TYPES[record.contentType];
    const expected = audioPath(caller.departmentId, recordingId, ext);
    if (record.uploadPath !== expected) throw new HttpsError("failed-precondition", "That upload is incomplete. Upload the file again.");
    const file = bucket.file(expected);
    const [exists] = await file.exists();
    if (!exists) throw new HttpsError("failed-precondition", "The recording hasn't finished uploading. Try again.");
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size) > MAX_AUDIO_BYTES) throw new HttpsError("invalid-argument", "The recording is larger than 50 MB.");
    if (metadata.contentType !== record.contentType) throw new HttpsError("invalid-argument", "The file type doesn't match the upload.");
    const [head] = await file.download({ start: 0, end: 15 });
    if (!audioSignatureOk(head, ext)) throw new HttpsError("invalid-argument", "That file isn't a valid audio recording of the type it says.");
    await common.reserveAiUse(db, caller.departmentId, "dispatchAudioTranscribe", LIMITS.dispatchAudioTranscribe);
    reserved = true;
    const gcsUri = `gs://${bucket.name}/${expected}`;
    const started = await speech.start({ gcsUri, languageCode: "en-US" });
    await db.runTransaction(async (tx) => {
      tx.update(ref, {
        status: "transcribing",
        operationName: started.operationName,
        gcsUri,
        size: Number(metadata.size),
        speechModel: started.model || "",
        speechLocation: started.location || "",
        transcribeStartedAt: nowIso(),
        transcribeStartedBy: caller.uid,
        updatedAt: nowIso(),
      });
      common.auditEvent(db, tx, caller, COLLECTIONS.audioAudit, { action: "dispatchAudio.transcribeStarted", recordType: "dispatchAudioRecording", recordId: recordingId, summary: `Started transcribing ${record.title || record.fileName}` });
    });
    return { status: "transcribing" };
  } catch (error) {
    if (reserved) await common.releaseAiUse(db, caller.departmentId, "dispatchAudioTranscribe");
    const mapped = speechError(error);
    await ref.update({ status: "failed", error: mapped.message, updatedAt: nowIso() }).catch(() => undefined);
    throw mapped;
  }
}

/** Run the AI extraction on a stored transcript and save it. */
async function runExtraction(db, caller, ref, record, getClient) {
  let reserved = false;
  try {
    const client = deps_getClient(getClient);
    await common.reserveAiUse(db, caller.departmentId, "dispatchAudioExtract", LIMITS.dispatchAudioExtract);
    reserved = true;
    const { extraction, model } = await extractDispatch(client, { transcript: record.transcript, recordedAt: record.recordedAt, alert: record.active911Alert });
    await db.runTransaction(async (tx) => {
      tx.update(ref, { status: "ready", extraction, extractionModel: model, extractedAt: nowIso(), extractionError: "", updatedAt: nowIso() });
      common.auditEvent(db, tx, caller, COLLECTIONS.audioAudit, {
        action: "dispatchAudio.extracted", recordType: "dispatchAudioRecording", recordId: record.id,
        summary: `Read units, times and address from ${record.title || record.fileName}`, details: { model },
      });
    });
    return { status: "ready" };
  } catch (error) {
    if (reserved) await common.releaseAiUse(db, caller.departmentId, "dispatchAudioExtract");
    const mapped = common.aiError(error, "Dispatch audio extraction");
    await ref.update({ status: "transcribed", extractionError: mapped.message, updatedAt: nowIso() }).catch(() => undefined);
    return { status: "transcribed", extractionError: mapped.message };
  }
}

/** Finish step: check the transcription; when it's done, store the transcript and read it. */
async function dispatchAudioCheck(db, request, { speech, getClient }) {
  const caller = await audioCaller(db, request);
  const recordingId = common.cleanDocId(request.data?.recordingId, "Recording");
  const ref = recordingRef(db, caller.departmentId, recordingId);
  const record = await loadRecording(db, caller.departmentId, recordingId);
  if (record.status !== "transcribing") return { status: record.status };
  if (!record.operationName) return { status: "transcribing", progress: 0 };

  let outcome;
  try {
    outcome = await speech.check(record.operationName);
  } catch (error) {
    throw speechError(error);
  }
  if (!outcome.done) return { status: "transcribing", progress: Number(outcome.progress) || 0 };

  const transcript = outcome.error
    ? { ok: false, error: String(outcome.error).slice(0, 300) }
    : parseBatchResult(outcome.response, record.gcsUri);

  // Claim the finish so two checks don't both store and extract.
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() || {};
    if (data.status !== "transcribing") return false;
    if (!transcript.ok) {
      tx.update(ref, { status: "failed", error: transcript.error || "The recording couldn't be transcribed.", updatedAt: nowIso() });
      return false;
    }
    const { ok: _ok, ...stored } = transcript;
    tx.update(ref, { status: transcript.text ? "extracting" : "transcribed", transcript: stored, transcribedAt: nowIso(), extractingSince: nowIso(), updatedAt: nowIso(), error: transcript.text ? "" : "No speech was found in this recording." });
    common.auditEvent(db, tx, caller, COLLECTIONS.audioAudit, {
      action: "dispatchAudio.transcribed", recordType: "dispatchAudioRecording", recordId: recordingId,
      summary: `Transcribed ${data.title || data.fileName} (${transcript.wordCount} words)`,
    });
    return Boolean(transcript.text);
  });
  if (!transcript.ok) throw new HttpsError("failed-precondition", transcript.error || "The recording couldn't be transcribed.");
  if (!claimed) return { status: (await ref.get()).data()?.status || "transcribed" };
  return runExtraction(db, caller, ref, { ...record, transcript }, getClient);
}

/** Read (or re-read) a stored transcript with the AI model. */
async function dispatchAudioExtract(db, request, { getClient }) {
  const caller = await audioCaller(db, request);
  const recordingId = common.cleanDocId(request.data?.recordingId, "Recording");
  const ref = recordingRef(db, caller.departmentId, recordingId);
  const record = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().deleted) throw new HttpsError("not-found", "That recording wasn't found.");
    const data = snap.data();
    const stale = data.status === "extracting" && Date.now() - Date.parse(data.extractingSince || 0) > STALE_EXTRACTING_MS;
    if (!["transcribed", "ready"].includes(data.status) && !stale) {
      throw new HttpsError("failed-precondition", data.status === "extracting" ? "This recording is already being read." : "Transcribe the recording first.");
    }
    if (!data.transcript?.text) throw new HttpsError("failed-precondition", "There's no transcript to read.");
    tx.update(ref, { status: "extracting", extractingSince: nowIso(), updatedAt: nowIso() });
    return { id: snap.id, ...data };
  });
  return runExtraction(db, caller, ref, record, getClient);
}

/** Delete the audio and its transcript (the uploader, or a platform creator). */
async function dispatchAudioDelete(db, request, { bucket }) {
  const caller = await audioCaller(db, request);
  const recordingId = common.cleanDocId(request.data?.recordingId, "Recording");
  const ref = recordingRef(db, caller.departmentId, recordingId);
  const record = await loadRecording(db, caller.departmentId, recordingId);
  if (record.createdBy !== caller.uid && !caller.isCreator) {
    throw new HttpsError("permission-denied", "Only the person who uploaded this recording can delete it.");
  }
  if (record.uploadPath) await bucket.file(record.uploadPath).delete({ ignoreNotFound: true }).catch(() => undefined);
  await db.runTransaction(async (tx) => {
    tx.delete(ref);
    common.auditEvent(db, tx, caller, COLLECTIONS.audioAudit, { action: "dispatchAudio.deleted", recordType: "dispatchAudioRecording", recordId: recordingId, summary: `Deleted ${record.title || record.fileName}` });
  });
  return { ok: true };
}

module.exports = {
  COLLECTIONS,
  LIMITS,
  AUDIO_TYPES,
  MAX_AUDIO_BYTES,
  audioPath,
  audioSignatureOk,
  cleanDraft,
  conversationId,
  turnContext,
  reportAgentSend,
  reportAgentDecide,
  reportAgentReset,
  dispatchAudioRecentAlerts,
  dispatchAudioCreateUpload,
  dispatchAudioUpdate,
  dispatchAudioTranscribe,
  dispatchAudioCheck,
  dispatchAudioExtract,
  dispatchAudioDelete,
};
