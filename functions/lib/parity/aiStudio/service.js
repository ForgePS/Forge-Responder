/**
 * aiStudio callables (docs/parity/PLAN.md section 8): monthly board reports, document
 * capture and incident summary videos. Module aiAgents.
 *
 * Every handler takes (db, request, deps) so tests can pass the emulator database, the
 * Storage bucket and a stand-in Claude client. Each one checks membership, a permission
 * and the plan with common.resolveCaller, and writes its record and an audit event in one
 * transaction. AI output is always stored as a draft that a person edits and then
 * publishes, files or approves; every AI draft records the model that wrote it.
 *
 * Collections (departments/<id>/):
 *   boardReportDrafts, boardReportVersions, boardReportPublished, boardReportAuditEvents
 *   docCaptureRecords, docCaptureAuditEvents
 *   incidentVideoScripts, incidentVideoAuditEvents
 * Storage: parity/<id>/aiStudio/captures/<captureId>/source.<ext>
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const { isDemoDepartment } = require("../../demoGuard");
const { readList, replaceListItems } = require("../../listStore");
const { SOURCE_LIST_KEY } = require("../../heatZone/projection");
const { gatherBoardMetrics, departmentContext } = require("./boardData");
const { isMonth } = require("./boardMetrics");
const boardAi = require("./boardAi");
const capture = require("./capture");
const video = require("./video");

const MODULE_KEY = "aiAgents";
const VIEW_BOARD = ["viewBoardReports", "manageBoardReports"];
const MANAGE_BOARD = ["manageBoardReports"];
const USE_AI = ["useAiAgents"];
const CERT_EDITORS = ["editCertifications", "editPersonnel"];
const CERT_LIST_KEY = "hlfd-rms-certifications";

/** Daily allowance per department, by feature (platformAiUsage/<dept>_<day>). */
const AI_FEATURES = {
  board: { key: "aiStudioBoardReports", limit: 30 },
  capture: { key: "aiStudioDocCapture", limit: 200 },
  video: { key: "aiStudioIncidentVideos", limit: 60 },
};

const FILE_TYPES = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // Claude's per-image limit; the browser shrinks photos first.
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const STALE_READING_MS = 10 * 60 * 1000;

const C = {
  reports: (d) => `departments/${d}/boardReportDrafts`,
  versions: (d) => `departments/${d}/boardReportVersions`,
  published: (d) => `departments/${d}/boardReportPublished`,
  captures: (d) => `departments/${d}/docCaptureRecords`,
  videos: (d) => `departments/${d}/incidentVideoScripts`,
};
const AUDIT = { board: "boardReportAuditEvents", capture: "docCaptureAuditEvents", video: "incidentVideoAuditEvents" };

const { text, nowIso } = common;

function assertAiAllowed(caller) {
  if (isDemoDepartment(caller.departmentId) && !caller.isCreator) {
    throw new HttpsError("permission-denied", "AI drafting is turned off in the demo department.");
  }
}

/** Reserve the daily allowance, run `work`, give the reservation back if it fails. */
async function withAi(db, caller, feature, label, work) {
  await common.reserveAiUse(db, caller.departmentId, AI_FEATURES[feature].key, AI_FEATURES[feature].limit);
  try {
    return await work();
  } catch (error) {
    await common.releaseAiUse(db, caller.departmentId, AI_FEATURES[feature].key);
    throw common.aiError(error, label);
  }
}

function cleanMonth(value) {
  const month = text(value, 7);
  if (!isMonth(month)) throw new HttpsError("invalid-argument", "Choose a month.");
  const now = new Date();
  const thisMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  if (month > thisMonth) throw new HttpsError("invalid-argument", "That month hasn't happened yet.");
  return month;
}

const reportIdFor = (month) => `BR-${month}`;

// =================================================================== board reports

async function boardMetrics(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: VIEW_BOARD, message: "You don't have permission to view board reports." });
  const month = cleanMonth(request.data?.month);
  return gatherBoardMetrics(db, caller.departmentId, month);
}

function versionData(reportId, report, kind, caller, extra = {}) {
  return {
    reportId,
    month: report.month,
    version: report.version,
    kind,
    title: report.title,
    executiveSummary: report.executiveSummary,
    sections: report.sections,
    highlights: report.highlights,
    concerns: report.concerns,
    metrics: report.metrics,
    model: report.ai?.model || "",
    savedAt: nowIso(),
    savedBy: caller.uid,
    savedByName: caller.name,
    ...extra,
  };
}

async function boardDraft(db, request, { getClient }) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: MANAGE_BOARD, message: "You don't have permission to write board reports." });
  assertAiAllowed(caller);
  const month = cleanMonth(request.data?.month);
  const requestId = common.cleanRequestId(request.data?.requestId);
  const reportId = reportIdFor(month);
  const ref = db.doc(`${C.reports(caller.departmentId)}/${reportId}`);
  const before = await ref.get();
  if (before.exists && before.data().lastRequestId === requestId) return { reportId, version: before.data().version, repeated: true };

  const metrics = await gatherBoardMetrics(db, caller.departmentId, month);
  const { data, model } = await withAi(db, caller, "board", "Board report draft", () => common.structuredJson(getClient(), {
    system: boardAi.SYSTEM_PROMPT,
    content: boardAi.buildUserMessage(metrics),
    schema: boardAi.OUTPUT_SCHEMA,
    maxTokens: 16000,
    effort: "medium",
  }));
  const draft = boardAi.normalizeDraft(data, metrics.label);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists ? snap.data() : null;
    if (existing?.lastRequestId === requestId) return { reportId, version: existing.version, repeated: true };
    const at = nowIso();
    const report = {
      id: reportId,
      month,
      label: metrics.label,
      status: "draft",
      ...draft,
      metrics,
      version: (existing?.version || 0) + 1,
      publishedVersion: existing?.publishedVersion || 0,
      publishedAt: existing?.publishedAt || "",
      ai: { model, draftedAt: at, draftedBy: caller.uid, draftedByName: caller.name },
      createdAt: existing?.createdAt || at,
      createdBy: existing?.createdBy || caller.uid,
      createdByName: existing?.createdByName || caller.name,
      updatedAt: at,
      updatedBy: caller.uid,
      updatedByName: caller.name,
      lastRequestId: requestId,
    };
    tx.set(ref, report);
    tx.set(db.doc(`${C.versions(caller.departmentId)}/${reportId}-v${report.version}`), versionData(reportId, report, "ai-draft", caller));
    common.auditEvent(db, tx, caller, AUDIT.board, {
      action: "draft", recordType: "boardReport", recordId: reportId,
      summary: `AI draft of the ${metrics.label} board report (version ${report.version})`, details: { model },
    });
    return { reportId, version: report.version };
  });
}

async function boardRefreshMetrics(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: MANAGE_BOARD, message: "You don't have permission to write board reports." });
  const reportId = common.cleanDocId(request.data?.reportId, "Report");
  const requestId = common.cleanRequestId(request.data?.requestId);
  const ref = db.doc(`${C.reports(caller.departmentId)}/${reportId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "That report wasn't found.");
  if (snap.data().lastRequestId === requestId) return { reportId, version: snap.data().version, repeated: true };
  const metrics = await gatherBoardMetrics(db, caller.departmentId, snap.data().month);
  return db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    const report = { ...current.data(), metrics, version: current.data().version + 1, status: "draft", updatedAt: nowIso(), updatedBy: caller.uid, updatedByName: caller.name, lastRequestId: requestId };
    tx.set(ref, report);
    tx.set(db.doc(`${C.versions(caller.departmentId)}/${reportId}-v${report.version}`), versionData(reportId, report, "metrics", caller));
    common.auditEvent(db, tx, caller, AUDIT.board, { action: "refresh", recordType: "boardReport", recordId: reportId, summary: `Refreshed the figures (version ${report.version})` });
    return { reportId, version: report.version };
  });
}

async function boardSave(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: MANAGE_BOARD, message: "You don't have permission to edit board reports." });
  const reportId = common.cleanDocId(request.data?.reportId, "Report");
  const requestId = common.cleanRequestId(request.data?.requestId);
  const baseVersion = Number(request.data?.baseVersion);
  const ref = db.doc(`${C.reports(caller.departmentId)}/${reportId}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That report wasn't found.");
    const existing = snap.data();
    if (existing.lastRequestId === requestId) return { reportId, version: existing.version, repeated: true };
    if (baseVersion !== existing.version) {
      throw new HttpsError("aborted", "Someone saved a newer version of this report. Reload it and make your changes again.");
    }
    const edits = boardAi.cleanEdits(request.data?.draft || {}, existing.label);
    const report = { ...existing, ...edits, status: "draft", version: existing.version + 1, updatedAt: nowIso(), updatedBy: caller.uid, updatedByName: caller.name, lastRequestId: requestId };
    tx.set(ref, report);
    tx.set(db.doc(`${C.versions(caller.departmentId)}/${reportId}-v${report.version}`), versionData(reportId, report, "edit", caller));
    common.auditEvent(db, tx, caller, AUDIT.board, { action: "edit", recordType: "boardReport", recordId: reportId, summary: `Edited the ${existing.label} board report (version ${report.version})` });
    return { reportId, version: report.version };
  });
}

async function boardPublish(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: MANAGE_BOARD, message: "You don't have permission to publish board reports." });
  const reportId = common.cleanDocId(request.data?.reportId, "Report");
  const baseVersion = Number(request.data?.baseVersion);
  const ref = db.doc(`${C.reports(caller.departmentId)}/${reportId}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That report wasn't found.");
    const existing = snap.data();
    if (existing.status === "published" && existing.publishedVersion === existing.version) return { reportId, version: existing.version, repeated: true };
    if (baseVersion !== existing.version) {
      throw new HttpsError("aborted", "This report changed since you opened it. Reload it, check it, then publish.");
    }
    if (!existing.executiveSummary || !existing.sections?.some((s) => s.body)) {
      throw new HttpsError("failed-precondition", "Write the summary and at least one section before publishing.");
    }
    const at = nowIso();
    const report = { ...existing, status: "published", publishedVersion: existing.version, publishedAt: at, publishedBy: caller.uid, publishedByName: caller.name, updatedAt: at };
    tx.set(ref, report);
    tx.set(db.doc(`${C.versions(caller.departmentId)}/${reportId}-v${existing.version}`), { published: true, publishedAt: at, publishedByName: caller.name }, { merge: true });
    tx.set(db.doc(`${C.published(caller.departmentId)}/${reportId}`), {
      id: reportId,
      month: existing.month,
      label: existing.label,
      version: existing.version,
      title: existing.title,
      executiveSummary: existing.executiveSummary,
      sections: existing.sections,
      highlights: existing.highlights,
      concerns: existing.concerns,
      metrics: existing.metrics,
      model: existing.ai?.model || "",
      publishedAt: at,
      publishedBy: caller.uid,
      publishedByName: caller.name,
    });
    common.auditEvent(db, tx, caller, AUDIT.board, { action: "publish", recordType: "boardReport", recordId: reportId, summary: `Published the ${existing.label} board report (version ${existing.version})` });
    return { reportId, version: existing.version };
  });
}

// =================================================================== document capture

function captureRef(db, caller, captureId) {
  return db.doc(`${C.captures(caller.departmentId)}/${captureId}`);
}

const capturePath = (departmentId, captureId, ext) => `parity/${departmentId}/aiStudio/captures/${captureId}/source.${ext}`;

async function captureCreate(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: USE_AI, message: "You don't have permission to use document capture." });
  assertAiAllowed(caller);
  const requestId = common.cleanRequestId(request.data?.requestId);
  const contentType = text(request.data?.contentType, 60);
  const ext = FILE_TYPES[contentType];
  if (!ext) throw new HttpsError("invalid-argument", "Upload a photo (JPG, PNG or WebP) or a PDF.");
  const size = Number(request.data?.size);
  const max = contentType === "application/pdf" ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
  if (!Number.isFinite(size) || size <= 0 || size > max) {
    throw new HttpsError("invalid-argument", contentType === "application/pdf" ? "PDFs can be up to 20 MB." : "Photos can be up to 5 MB.");
  }
  const hint = capture.DOC_TYPES.includes(request.data?.docTypeHint) ? request.data.docTypeHint : "";
  const captureId = `DC-${requestId}`;
  const ref = captureRef(db, caller, captureId);
  const uploadPath = capturePath(caller.departmentId, captureId, ext);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      if (snap.data().createdBy !== caller.uid) throw new HttpsError("already-exists", "Start the upload again.");
      return { captureId, uploadPath: snap.data().storagePath };
    }
    const at = nowIso();
    tx.set(ref, {
      id: captureId,
      status: "awaiting_upload",
      fileName: text(request.data?.fileName, 200) || `capture.${ext}`,
      contentType,
      size,
      storagePath: uploadPath,
      docTypeHint: hint,
      docType: hint,
      fields: null,
      warnings: [],
      createdAt: at,
      createdBy: caller.uid,
      createdByName: caller.name,
      updatedAt: at,
    });
    common.auditEvent(db, tx, caller, AUDIT.capture, { action: "upload", recordType: "docCapture", recordId: captureId, summary: `Started a document capture (${text(request.data?.fileName, 120) || ext})` });
    return { captureId, uploadPath };
  });
}

async function readUpload(bucket, record) {
  const file = bucket.file(record.storagePath);
  const [exists] = await file.exists();
  if (!exists) throw new HttpsError("failed-precondition", "The file hasn't finished uploading. Try again.");
  const [meta] = await file.getMetadata();
  const size = Number(meta.size);
  const max = record.contentType === "application/pdf" ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
  if (meta.contentType !== record.contentType || !(size > 0) || size > max) {
    throw new HttpsError("invalid-argument", "The uploaded file doesn't match what was started. Upload it again.");
  }
  const [buffer] = await file.download();
  return buffer;
}

async function captureExtract(db, request, { getClient, bucket }) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: USE_AI, message: "You don't have permission to use document capture." });
  assertAiAllowed(caller);
  const captureId = common.cleanDocId(request.data?.captureId, "Capture");
  const forced = capture.DOC_TYPES.includes(request.data?.docType) ? request.data.docType : "";
  const ref = captureRef(db, caller, captureId);

  // Claim it so two clicks can't read (and bill) it twice.
  const record = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That capture wasn't found.");
    const data = snap.data();
    const stale = data.status === "reading" && Date.now() - Date.parse(data.updatedAt || 0) > STALE_READING_MS;
    if (!["awaiting_upload", "review", "failed"].includes(data.status) && !stale) {
      throw new HttpsError("failed-precondition", data.status === "reading" ? "This document is already being read." : "This capture has already been filed or discarded.");
    }
    tx.update(ref, { status: "reading", error: "", updatedAt: nowIso() });
    return data;
  });

  try {
    const buffer = await readUpload(bucket, record);
    const source = capture.sourceBlock(buffer, record.contentType);
    const result = await withAi(db, caller, "capture", "Document capture", async () => {
      const client = getClient();
      let classification = { docType: forced || record.docTypeHint, confidence: "high", reason: "Chosen by the person who uploaded it." };
      if (!classification.docType) {
        const { data } = await common.structuredJson(client, {
          system: capture.CLASSIFY_PROMPT,
          content: [source, { type: "text", text: "Which kind of record is this?" }],
          schema: capture.CLASSIFY_SCHEMA,
          maxTokens: 2000,
          effort: "low",
        });
        classification = {
          docType: capture.DOC_TYPES.includes(data.docType) ? data.docType : "other",
          confidence: ["high", "medium", "low"].includes(data.confidence) ? data.confidence : "low",
          reason: text(data.reason, 300),
        };
      }
      const { data, model } = await common.structuredJson(client, {
        system: capture.extractPrompt(classification.docType),
        content: [source, { type: "text", text: `File name: ${text(record.fileName, 200)}\nCopy this ${capture.DOC_TYPE_LABELS[classification.docType].toLowerCase()} into the fields.` }],
        schema: capture.extractSchema(classification.docType),
        maxTokens: 16000,
        effort: "medium",
      });
      return { classification, model, fields: capture.cleanFields(classification.docType, data.fields), warnings: (Array.isArray(data.warnings) ? data.warnings : []).map((w) => text(w, 300)).filter(Boolean).slice(0, 20) };
    });

    await db.runTransaction(async (tx) => {
      tx.update(ref, {
        status: "review",
        docType: result.classification.docType,
        classification: result.classification,
        fields: result.fields,
        aiFields: result.fields,
        warnings: result.warnings,
        model: result.model,
        extractedAt: nowIso(),
        extractedBy: caller.uid,
        updatedAt: nowIso(),
      });
      common.auditEvent(db, tx, caller, AUDIT.capture, {
        action: "extract", recordType: "docCapture", recordId: captureId,
        summary: `Read as ${capture.DOC_TYPE_LABELS[result.classification.docType].toLowerCase()}`, details: { model: result.model },
      });
    });
    return { captureId, docType: result.classification.docType, fields: result.fields, warnings: result.warnings, model: result.model };
  } catch (error) {
    await ref.update({ status: "failed", error: text(error.message, 300), updatedAt: nowIso() }).catch(() => undefined);
    throw error;
  }
}

async function loadCapture(tx, ref) {
  const snap = await tx.get(ref);
  if (!snap.exists) throw new HttpsError("not-found", "That capture wasn't found.");
  return snap.data();
}

async function captureSave(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: USE_AI, message: "You don't have permission to use document capture." });
  const captureId = common.cleanDocId(request.data?.captureId, "Capture");
  const docType = common.cleanEnum(request.data?.docType, capture.DOC_TYPES, "document type");
  const ref = captureRef(db, caller, captureId);
  return db.runTransaction(async (tx) => {
    const data = await loadCapture(tx, ref);
    if (!["review", "failed"].includes(data.status)) throw new HttpsError("failed-precondition", "Only captures waiting for review can be changed.");
    const fields = capture.cleanFields(docType, request.data?.fields);
    tx.update(ref, { docType, fields, status: "review", updatedAt: nowIso(), reviewedBy: caller.uid, reviewedByName: caller.name });
    return { captureId, fields };
  });
}

/** Training records and hydrant activity are written by the browser through their modules' writers; check they exist. */
async function verifyBrowserFiled(db, caller, docType, recordId) {
  // Hydrant activity ids carry a timestamp (colons and dots), so only path characters are refused.
  const id = text(recordId, 160);
  if (!id || /[/]/.test(id) || id === "." || id === "..") throw new HttpsError("invalid-argument", "Record is required.");
  if (docType === "training_signin") {
    const snap = await db.doc(`departments/${caller.departmentId}/trainingRecords/${id}`).get();
    if (!snap.exists || snap.data().createdBy !== caller.uid) throw new HttpsError("failed-precondition", "The training record wasn't found. Save it again.");
    return { kind: "training", collection: "trainingRecords", recordId: id };
  }
  const [flow, inspection] = await Promise.all([
    db.doc(`departments/${caller.departmentId}/hydrantFlowTests/${id}`).get(),
    db.doc(`departments/${caller.departmentId}/hydrantInspections/${id}`).get(),
  ]);
  if (!flow.exists && !inspection.exists) throw new HttpsError("failed-precondition", "The hydrant record wasn't found. Save it again.");
  return { kind: "hydrant", collection: flow.exists ? "hydrantFlowTests" : "hydrantInspections", recordId: id };
}

async function captureFile(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: USE_AI, message: "You don't have permission to use document capture." });
  const captureId = common.cleanDocId(request.data?.captureId, "Capture");
  const docType = common.cleanEnum(request.data?.docType, capture.DOC_TYPES, "document type");
  const fields = capture.cleanFields(docType, request.data?.fields);
  const problems = capture.filingProblems(docType, fields);
  if (problems.length) throw new HttpsError("invalid-argument", problems.join(" "));
  const ref = captureRef(db, caller, captureId);
  const current = (await ref.get()).data();
  if (!current) throw new HttpsError("not-found", "That capture wasn't found.");
  if (current.status === "filed") return { captureId, filed: current.filed, repeated: true };
  if (current.status !== "review") throw new HttpsError("failed-precondition", "Read the document and review it before filing.");

  const targetKind = capture.FILE_TARGETS[docType];
  let filed;
  if (targetKind === "certification") {
    if (!caller.isCreator && !CERT_EDITORS.some((k) => caller.can(k))) {
      throw new HttpsError("permission-denied", "Filing certifications needs permission to edit certifications.");
    }
    await common.assertModuleOn(db, caller.departmentId, "certifications");
    const list = await readList(db, caller.departmentId, CERT_LIST_KEY);
    const id = `CERT-${captureId}`.slice(0, 80);
    if (!(list.items || []).some((item) => item?.id === id)) {
      const item = capture.certificationRecord(fields, {
        id,
        personName: text(request.data?.target?.personName, 120),
        personnelId: text(request.data?.target?.personnelId, 120),
        captureId,
        storagePath: current.storagePath,
        fileName: current.fileName,
      });
      await replaceListItems(db, caller.departmentId, CERT_LIST_KEY, [...(list.items || []), item], { updatedBy: caller.uid });
    }
    filed = { kind: "certification", listKey: CERT_LIST_KEY, recordId: id };
  } else if (targetKind === "training" || targetKind === "hydrant") {
    filed = await verifyBrowserFiled(db, caller, docType, request.data?.target?.recordId);
  } else {
    filed = { kind: "note", recordId: captureId };
  }

  return db.runTransaction(async (tx) => {
    const data = await loadCapture(tx, ref);
    if (data.status === "filed") return { captureId, filed: data.filed, repeated: true };
    const at = nowIso();
    const record = { ...filed, at, by: caller.uid, byName: caller.name };
    tx.update(ref, { status: "filed", docType, fields, filed: record, updatedAt: at });
    common.auditEvent(db, tx, caller, AUDIT.capture, {
      action: "file", recordType: "docCapture", recordId: captureId,
      summary: filed.kind === "note" ? `Filed ${capture.DOC_TYPE_LABELS[docType].toLowerCase()} as a captured document` : `Filed ${capture.DOC_TYPE_LABELS[docType].toLowerCase()} as ${filed.kind} record ${filed.recordId}`,
      details: filed,
    });
    return { captureId, filed: record };
  });
}

async function captureDiscard(db, request, { bucket }) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: USE_AI, message: "You don't have permission to use document capture." });
  const captureId = common.cleanDocId(request.data?.captureId, "Capture");
  const ref = captureRef(db, caller, captureId);
  const record = await db.runTransaction(async (tx) => {
    const data = await loadCapture(tx, ref);
    if (data.status === "filed") throw new HttpsError("failed-precondition", "Filed captures are kept with the record they created.");
    if (data.createdBy !== caller.uid && !caller.isCreator && !caller.can("managePermissions")) {
      throw new HttpsError("permission-denied", "Only the person who uploaded it can discard this capture.");
    }
    if (data.status === "discarded") return data;
    tx.update(ref, { status: "discarded", fields: null, aiFields: null, updatedAt: nowIso(), discardedBy: caller.uid });
    common.auditEvent(db, tx, caller, AUDIT.capture, { action: "discard", recordType: "docCapture", recordId: captureId, summary: "Discarded a document capture and its file" });
    return data;
  });
  await bucket.file(record.storagePath).delete().catch(() => undefined);
  return { captureId, status: "discarded" };
}

// =================================================================== incident videos

async function nerisReports(db, departmentId) {
  return (await readList(db, departmentId, SOURCE_LIST_KEY)).items || [];
}

async function videoReports(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: USE_AI, message: "You don't have permission to make incident videos." });
  const ctx = await departmentContext(db, caller.departmentId);
  const search = text(request.data?.search, 80).toLowerCase();
  const rows = (await nerisReports(db, caller.departmentId))
    .filter((r) => r && r.id && !r.voided && !["voided", "void", "deleted"].includes(text(r.status).toLowerCase()))
    .map((r) => video.reportSummary(r, ctx.timeZone))
    .filter((r) => !search || `${r.reportNumber} ${r.type} ${r.location} ${r.date}`.toLowerCase().includes(search))
    .sort((a, b) => b.sortMs - a.sortMs)
    .slice(0, 100)
    .map(({ sortMs, ...rest }) => rest); // eslint-disable-line no-unused-vars
  return { reports: rows };
}

async function videoScript(db, request, { getClient }) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: USE_AI, message: "You don't have permission to make incident videos." });
  assertAiAllowed(caller);
  const reportId = text(request.data?.reportId, 120);
  if (!reportId) throw new HttpsError("invalid-argument", "Choose a NERIS report.");
  const requestId = common.cleanRequestId(request.data?.requestId);
  const videoId = `IV-${requestId}`;
  const ref = db.doc(`${C.videos(caller.departmentId)}/${videoId}`);
  const existing = await ref.get();
  if (existing.exists) return { videoId, repeated: true };

  const ctx = await departmentContext(db, caller.departmentId);
  const report = (await nerisReports(db, caller.departmentId)).find((r) => text(r?.id, 120) === reportId);
  if (!report) throw new HttpsError("not-found", "That NERIS report wasn't found.");
  const facts = video.buildVideoFacts(report);
  const { data, model } = await withAi(db, caller, "video", "Incident video script", () => common.structuredJson(getClient(), {
    system: video.SYSTEM_PROMPT,
    content: video.buildUserMessage(facts),
    schema: video.OUTPUT_SCHEMA,
    maxTokens: 8000,
    effort: "medium",
  }));
  const script = video.normalizeScript(data);
  const plan = video.buildScenePlan(report, script, { timeZone: ctx.timeZone });
  const summary = video.reportSummary(report, ctx.timeZone);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return { videoId, repeated: true };
    const at = nowIso();
    tx.set(ref, {
      id: videoId,
      nerisReportId: reportId,
      reportNumber: summary.reportNumber,
      incidentDate: summary.date,
      incidentType: summary.type,
      status: "draft",
      script,
      scenePlan: plan,
      factsSent: facts,
      model,
      createdAt: at,
      createdBy: caller.uid,
      createdByName: caller.name,
      updatedAt: at,
    });
    common.auditEvent(db, tx, caller, AUDIT.video, { action: "script", recordType: "incidentVideo", recordId: videoId, summary: `AI script for report ${summary.reportNumber || reportId}`, details: { model } });
    return { videoId };
  });
}

/** Re-time the scenes after edits, keeping each scene's point on the incident timeline. */
function replan(plan, script) {
  const focus = Object.fromEntries((plan.scenes || []).map((s) => [s.key, s.timelineSeconds]));
  let start = 0;
  const scenes = script.scenes.map((s) => {
    const scene = { ...s, startSeconds: start, timelineSeconds: focus[s.key] ?? 0 };
    start += s.durationSeconds;
    return scene;
  });
  return { ...plan, scenes, totalSeconds: start };
}

async function videoSave(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE_KEY, anyOf: USE_AI, message: "You don't have permission to make incident videos." });
  const videoId = common.cleanDocId(request.data?.videoId, "Video");
  const approve = request.data?.approve === true;
  const ref = db.doc(`${C.videos(caller.departmentId)}/${videoId}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That video wasn't found.");
    const existing = snap.data();
    const script = video.normalizeScript(request.data?.script || existing.script);
    const at = nowIso();
    tx.update(ref, {
      script,
      scenePlan: replan(existing.scenePlan || {}, script),
      status: approve ? "reviewed" : "draft",
      ...(approve ? { reviewedAt: at, reviewedBy: caller.uid, reviewedByName: caller.name } : {}),
      updatedAt: at,
      updatedBy: caller.uid,
    });
    common.auditEvent(db, tx, caller, AUDIT.video, { action: approve ? "review" : "edit", recordType: "incidentVideo", recordId: videoId, summary: approve ? "Script reviewed and approved" : "Script edited" });
    return { videoId };
  });
}

module.exports = {
  AI_FEATURES,
  boardDraft,
  boardMetrics,
  boardPublish,
  boardRefreshMetrics,
  boardSave,
  captureCreate,
  captureDiscard,
  captureExtract,
  captureFile,
  captureSave,
  replan,
  videoReports,
  videoSave,
  videoScript,
};
