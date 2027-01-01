/**
 * Sends one approved FORGE report to NERIS (nerisSubmitIncident in index.js).
 * The RMS and FORGE FIELD call the same function, so neither can skip a check:
 *
 *   permission (editNerisReports, active member of this department) → plan →
 *   connection (checked against the NERIS environment FORGE now uses) → the
 *   SAVED report (never the browser's copy), unchanged since the caller loaded
 *   it → approved → FORGE checks → NERIS validate → claim (one send at a time)
 *   → create (POST) or correction (PUT) → link saved → report marked Submitted
 *   by the server → audit.
 *
 * A report never becomes two NERIS incidents: corrections reuse the saved link,
 * a send in progress blocks others, and a create whose outcome is unknown
 * (timeout, NERIS 5xx, no ID back) blocks further sends until FORGE support
 * checks NERIS (see nerisStore.claimIncidentSubmission).
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { assertMemberPermission, isPlatformCreator } = require("./access");
const { isDemoDepartment } = require("./demoGuard");
const { readListItems, updateListItem } = require("./listStore");
const { NerisError, nerisRequest, normalizeEnvironment } = require("./nerisClient");
const nerisIncident = require("./nerisIncident");
const nerisStore = require("./nerisStore");

const NERIS_REPORTS_LIST = "hlfd-rms-neris-fire-reports";
const NERIS_SUBMITTABLE = ["Approved", "Ready for Submission"];

const text = (value) => String(value ?? "").trim();
const environmentLabel = (environment) => (environment === "production" ? "live NERIS (production)" : "NERIS test sandbox");

// The demo department's sign-in is public (and that user is a department admin),
// so only platform creators may change its NERIS connection, and only against
// the NERIS test sandbox.
async function assertNerisDemoGuard(db, departmentId, auth, environment) {
  if (!isDemoDepartment(departmentId)) return;
  if (!(await isPlatformCreator(db, auth))) {
    throw new HttpsError("permission-denied", "Only FORGE Public Safety can change the demo department's NERIS connection.");
  }
  if (normalizeEnvironment(environment) !== "test") {
    throw new HttpsError("failed-precondition", "The demo department can only connect to the NERIS test sandbox.");
  }
}

async function assertNerisPlan(db, departmentId) {
  const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
  const modules = ent.data()?.modules;
  if (Array.isArray(modules) && !modules.includes("nerisFireReports")) {
    throw new HttpsError("permission-denied", "NERIS reports aren't included in your department's plan.");
  }
}

function nerisHttpsError(error) {
  if (error instanceof HttpsError) return error;
  if (error instanceof NerisError && error.code === "invalid") return new HttpsError("invalid-argument", error.message);
  if (error instanceof NerisError) return new HttpsError("failed-precondition", error.message);
  console.error("NERIS connection failed", error);
  return new HttpsError("internal", "Couldn't update the NERIS connection. Try again.");
}

function audit(db, departmentId, auth, action, summary, recordId = "neris-connection") {
  return db.collection(`departments/${departmentId}/auditLogs`).add({
    action,
    module: "NERIS",
    recordId,
    summary,
    actorUid: auth?.uid || "",
    actorName: auth?.token?.email || "",
    created_at: new Date().toISOString(),
  }).catch(() => undefined);
}

/** A link made in one NERIS environment is never sent to the other. */
function assertSameEnvironment(link, environment) {
  if (link?.nerisIncidentId && link.environment && link.environment !== environment) {
    throw new HttpsError("failed-precondition",
      `This report was sent to the ${environmentLabel(link.environment)}, but FORGE now sends to the ${environmentLabel(environment)}. It won't be sent again. Contact FORGE Public Safety.`);
  }
}

/** What the server writes on the report once NERIS has it (same fields the RMS used to write). Pure. */
function submittedReport(report, submission) {
  const previous = report.nerisSubmission || {};
  const history = [...(previous.history || []), {
    action: submission.action,
    at: submission.submittedAt,
    by: submission.submittedBy,
  }].slice(-20);
  return {
    ...report,
    status: "Submitted",
    locked: true,
    submittedAt: submission.submittedAt,
    submissionMethod: "neris-api",
    nerisSubmission: {
      nerisIncidentId: submission.nerisIncidentId,
      incidentStatus: submission.incidentStatus || "",
      environment: submission.environment,
      lastSubmittedAt: submission.submittedAt,
      history,
    },
    modules: {
      ...(report.modules || {}),
      core_mod_incident: { ...(report.modules?.core_mod_incident || {}), incident_neris_id: submission.nerisIncidentId },
    },
    updatedAt: submission.submittedAt,
    updatedBy: submission.submittedBy,
  };
}

const PATCH_FIELDS = ["status", "locked", "submittedAt", "submissionMethod", "nerisSubmission", "updatedAt"];

/**
 * @param {object} input
 * @param {object} input.db           Firestore (admin)
 * @param {object} input.auth         callable request.auth
 * @param {object} input.data         { departmentId, reportId, mode: "validate"|"submit", updatedAt, source }
 * @param {object} input.credentials  { clientId, clientSecret, environment }
 * @param {Function} [input.request]  nerisRequest(path, { credentials, method, body })
 */
async function submitIncident({ db, auth, data = {}, credentials = {}, request = nerisRequest, now = () => new Date() }) {
  const departmentId = text(data.departmentId);
  const reportId = text(data.reportId);
  const mode = data.mode === "submit" ? "submit" : "validate";
  const source = data.source === "field" ? "field" : "rms";
  const environment = normalizeEnvironment(credentials.environment);

  await assertMemberPermission(db, departmentId, auth, ["editNerisReports"],
    "You need permission to edit NERIS reports.");
  await assertNerisDemoGuard(db, departmentId, auth, environment);
  await assertNerisPlan(db, departmentId);
  if (!reportId) throw new HttpsError("invalid-argument", "Open a report first.");

  const connection = await nerisStore.loadConnection(db, departmentId);
  if (!connection?.nerisId) {
    throw new HttpsError("failed-precondition", "This department isn't connected to NERIS yet. An administrator can set it up under System Admin → Connected Services.");
  }
  if (connection.status !== "connected") {
    throw new HttpsError("failed-precondition", "An administrator must successfully test this department's NERIS connection before sending.");
  }
  const expectedEnvironment = text(data.expectedEnvironment);
  // The newer clients tell the server which destination the user saw. Old RMS clients remain compatible.
  if ((source === "field" || expectedEnvironment) && expectedEnvironment !== environment) {
    throw new HttpsError("failed-precondition", "The NERIS destination changed. Reload the connection and confirm the intended environment again.");
  }
  if ((connection.checkedEnvironment || environment === "production" || source === "field") && connection.checkedEnvironment !== environment) {
    throw new HttpsError("failed-precondition",
      `The NERIS connection has not been verified for the ${environmentLabel(environment)} destination. An administrator needs to test the connection again under System Admin → Connected Services.`);
  }

  const loadReport = async () => (await readListItems(db, departmentId, NERIS_REPORTS_LIST))
    .find((r) => text(r?.id) === reportId) || null;
  const [report, profileSnap, apparatus] = await Promise.all([
    loadReport(),
    db.doc(`departments/${departmentId}/profile/main`).get(),
    readListItems(db, departmentId, "hlfd-rms-apparatus"),
  ]);
  if (!report) throw new HttpsError("not-found", "FORGE hasn't saved this report yet. Wait a moment and try again.");
  // The caller must be looking at the saved version. Sending always needs the
  // version stamp, so a device with unsent changes (or an old copy) can't send.
  const expected = text(data.updatedAt);
  const saved = text(report.updatedAt);
  const stale = mode === "submit" ? !expected || !saved || expected !== saved : Boolean(expected && saved && expected !== saved);
  if (stale) {
    throw new HttpsError("failed-precondition", "This report has changes FORGE hasn't saved yet, or it changed somewhere else. Wait for it to save (or reload the latest copy) and try again.");
  }
  if (!NERIS_SUBMITTABLE.includes(report.status)) {
    throw new HttpsError("failed-precondition", "The report must be approved before it goes to NERIS.");
  }

  // An older disconnect may have deleted the server link, or a department may
  // have already entered this report in the portal. Do not trust an editable
  // report field as an upstream ID and do not silently create a second incident.
  const priorLink = connection.incidentLinks?.[reportId];
  const reportIncidentId = text(report.nerisSubmission?.nerisIncidentId) || text(report.modules?.core_mod_incident?.incident_neris_id);
  const previouslySent = Boolean(reportIncidentId || report.submittedAt || report.submissionMethod);
  if (!priorLink?.nerisIncidentId && !priorLink?.pending && !priorLink?.unconfirmed && previouslySent) {
    throw new HttpsError("failed-precondition", "This report may already exist in NERIS, but FORGE has no confirmed incident link. Contact FORGE support before sending it again.");
  }

  const { payload, problems, warnings } = nerisIncident.buildIncidentPayload({
    report,
    nerisId: connection.nerisId,
    profile: profileSnap.data() || {},
    apparatus,
    unitLinks: connection.unitLinks || {},
  });
  if (!payload) return { ok: false, stage: "forge", problems, warnings };
  assertSameEnvironment(connection.incidentLinks?.[reportId], environment);

  const entityPath = `/incident/${encodeURIComponent(connection.nerisId)}`;
  const call = (path, method, body) => request(path, { credentials, method, body });

  const validation = await call(`${entityPath}/validate`, "POST", payload).catch((error) => { throw nerisHttpsError(error); });
  if (!validation.ok) {
    return { ok: false, stage: "neris", problems: nerisIncident.validationMessages(validation), warnings };
  }
  if (mode === "validate") return { ok: true, validated: true, warnings };

  // One send at a time per report, across tabs and devices.
  const by = text(auth?.token?.email) || auth.uid;
  const number = report.reportNumber || reportId;
  const existing = await nerisStore.claimIncidentSubmission(db, departmentId, reportId, { by, environment, source, expectedNerisId: connection.nerisId, expectedGeneration: connection.connectionGeneration, now })
    .catch((error) => { throw nerisHttpsError(error); });
  const release = (extra = {}) => nerisStore.releaseIncidentClaim(db, departmentId, reportId, { ...extra, now })
    .catch((error) => console.error("NERIS claim not released", departmentId, reportId, error));

  try {
    assertSameEnvironment(existing, environment);
    if (!existing?.nerisIncidentId && previouslySent) {
      throw new HttpsError("failed-precondition", "This report may already exist in NERIS, but FORGE has no confirmed incident link. Contact FORGE support before sending it again.");
    }
    // Someone may have changed, unlocked or sent it between the checks and the claim.
    const fresh = await loadReport();
    if (!fresh || text(fresh.updatedAt) !== saved || !NERIS_SUBMITTABLE.includes(fresh.status)) {
      throw new HttpsError("failed-precondition", "The report changed while it was being checked. Reload it and try again.");
    }
  } catch (error) {
    await release();
    throw nerisHttpsError(error);
  }

  let nerisIncidentId = text(existing?.nerisIncidentId);
  let incidentStatus = text(existing?.status);
  const action = nerisIncidentId ? "update" : "create";

  // A create that may have reached NERIS without FORGE hearing back.
  async function unconfirmed(reason) {
    await release({ unconfirmed: { reason, by, environment, source } });
    await audit(db, departmentId, auth, "neris.incident-unconfirmed",
      `Couldn't confirm whether NERIS received ${number} (${reason}). Not marked submitted; FORGE support must check NERIS before it is sent again.`, reportId);
    throw new HttpsError("unavailable", "FORGE couldn't confirm whether NERIS received this report, so it hasn't been marked submitted. Don't send it again or enter it in the NERIS portal. FORGE support will check NERIS.");
  }

  let result;
  try {
    result = action === "update"
      ? await call(`${entityPath}/${encodeURIComponent(nerisIncidentId)}`, "PUT", payload)
      : await call(entityPath, "POST", payload);
  } catch (error) {
    if (action === "create") await unconfirmed(error.message || "no response");
    await release();
    throw nerisHttpsError(error);
  }
  if (action === "create") {
    if (result.ok && result.data?.neris_id) {
      nerisIncidentId = String(result.data.neris_id);
      incidentStatus = String(result.data.incident_status?.status || "");
    } else if (result.ok || !result.status || result.status >= 500) {
      await unconfirmed(result.ok ? "NERIS sent no incident ID" : `NERIS returned ${result.status || "no response"}`);
    } else {
      await release();
      return { ok: false, stage: "neris", problems: nerisIncident.validationMessages(result), warnings };
    }
  } else if (!result.ok) {
    await release();
    return { ok: false, stage: "neris", problems: nerisIncident.validationMessages(result), warnings };
  }

  const at = now().toISOString();
  try {
    await nerisStore.saveIncidentLink(db, departmentId, reportId, {
      nerisIncidentId,
      reportNumber: String(report.reportNumber || ""),
      status: incidentStatus,
      environment,
      firstSubmittedAt: existing?.firstSubmittedAt || at,
      lastSubmittedAt: at,
      lastAction: action,
      lastSource: source,
      submissions: (existing?.submissions || 0) + 1,
    }, { now });
  } catch (error) {
    // The claim stays in place, so nobody can send it again until support records this ID.
    console.error("NERIS incident link not saved", departmentId, reportId, nerisIncidentId, error);
  }

  const submission = { nerisIncidentId, incidentStatus, environment, submittedAt: at, submittedBy: by, action };
  // The server marks the report, so a phone or tab that closes now can't leave it unmarked.
  let reportPatch = null;
  let notice = "";
  try {
    const written = await updateListItem(db, departmentId, NERIS_REPORTS_LIST, reportId, (current) => (
      text(current.updatedAt) === saved && NERIS_SUBMITTABLE.includes(current.status) ? submittedReport(current, submission) : null
    ));
    if (written) reportPatch = Object.fromEntries(PATCH_FIELDS.map((key) => [key, written[key]]));
    else notice = "NERIS has the report, but it changed in FORGE while it was being sent, so it isn't marked submitted. Review it, approve it and send it again (NERIS gets it as a correction).";
  } catch (error) {
    console.error("NERIS report not marked submitted", departmentId, reportId, error);
    notice = "NERIS has the report, but FORGE couldn't mark it submitted. Reload the report; sending it again goes to NERIS as a correction, not a new incident.";
  }

  await audit(db, departmentId, auth, action === "create" ? "neris.incident-created" : "neris.incident-updated",
    `${action === "create" ? "Submitted" : "Sent correction for"} ${number} to ${environmentLabel(environment)} (${nerisIncidentId}) from ${source === "field" ? "FORGE FIELD" : "the RMS"}`, reportId);

  return {
    ok: true,
    action,
    warnings,
    reportRecorded: Boolean(reportPatch),
    notice,
    submission: { ...submission, reportPatch },
  };
}

module.exports = {
  NERIS_REPORTS_LIST,
  NERIS_SUBMITTABLE,
  assertNerisDemoGuard,
  assertNerisPlan,
  nerisHttpsError,
  submitIncident,
  submittedReport,
};
