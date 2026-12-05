/**
 * State submission records (pure; unit tested).
 *
 * Each send or status check is one record at departments/{id}/pcrs/{pcrId}/submissions/{attemptId}, written only by
 * the server (firestore.rules) and readable like the report itself. The report carries a summary,
 * `stateSubmission`, that src/lib/pcr/pcrLifecycle.js submissionStatus() turns into the badge:
 *
 *   stateSubmission: {
 *     status,          // queued | sending | pending | accepted | accepted-with-warnings | partially-accepted |
 *                      // rejected | retrying | needs-attention | status-lost
 *     lastStatusCode,  // the state's last code, or null after a network failure
 *     lastStatusClass, // nemsisWsStatus.classifyStatus class, or "transport-error"
 *     lastAt,
 *     requestHandle,   // while the state is still processing
 *     submittedHash,   // postedHash of the version last sent
 *     submittedTo,     // { stateCode, environment, key } it was sent to (key: targetKey fingerprint)
 *     acceptedHash,    // postedHash of the version the state accepted
 *     attempts,        // sends of the current version
 *     failures,        // sends in a row that failed to reach the state
 *     nextAttemptAt,   // when the sender may try again (retrying, status-lost)
 *   }
 *
 * Records keep counts of the state's findings; the findings themselves (`reportXml`) can hold PHI and stay on the
 * record only, never in logs or audit summaries.
 */

const crypto = require("node:crypto");
const { classifyStatus, retryDelayMs, ALERT_AFTER_FAILURES } = require("./nemsisWsStatus");

const SUMMARY_STATUSES = Object.freeze([
  "queued",
  "sending",
  "pending",
  "accepted",
  "accepted-with-warnings",
  "partially-accepted",
  "rejected",
  "retrying",
  "needs-attention",
  "status-lost",
]);

// Kept on a record at most; a larger report is cut and marked, so one record stays well under Firestore's 1 MiB.
const MAX_REPORT_CHARS = 400_000;

// Problems on FORGE's side of the call, in plain words. (Error messages themselves aren't stored: keep them generic.)
const ERROR_MEANINGS = {
  unavailable: "FORGE couldn't reach the state's server.",
  http: "The state's server answered with an HTTP error.",
  fault: "The state's server reported an internal error.",
  "bad-response": "The state's answer couldn't be read.",
  "too-large": "The file is larger than the state accepts.",
  config: "The state connection isn't set up correctly.",
  "build-failed": "FORGE couldn't build the NEMSIS file.",
};

function iso(value) {
  const d = value instanceof Date ? value : new Date(value ?? Date.now());
  return d.toISOString();
}

/**
 * One record for a SubmitData or RetrieveStatus call.
 * @param {object} input
 * @param {"SubmitData"|"RetrieveStatus"} input.operation
 * @param {{ postedHash?: string, amendments?: number }} input.pcr
 * @param {object} [input.result] nemsisWsClient result (when the state answered)
 * @param {{ code?: string, retry?: boolean }} [input.error] NemsisWsError (when it didn't)
 * @param {number} input.attempt send number for this version (1 for the first send)
 */
function submissionRecord({
  operation = "SubmitData",
  pcr = {},
  result = null,
  error = null,
  attempt = 1,
  environment = "",
  stateCode = "",
  targetKey = "",
  schemaVersion = "3.5.1",
  requestDataSchema = 61,
  trigger = "",
  byUid = "",
  requestHandle = "",
  now = new Date(),
}) {
  const at = iso(now);
  let statusClass;
  let statusCode = null;
  let retry = false;
  let meaning;
  if (result) {
    const c = result.classification || classifyStatus(result.statusCode, operation);
    statusClass = c.statusClass;
    statusCode = c.code;
    retry = c.retry;
    meaning = c.meaning;
  } else {
    // No answer from the state: a network problem or an unreadable answer.
    statusClass = error?.code === "config" || error?.code === "too-large" ? "request-error" : "transport-error";
    retry = Boolean(error?.retry ?? statusClass === "transport-error");
    meaning = ERROR_MEANINGS[error?.code] || "FORGE couldn't get an answer from the state.";
  }
  let reportXml = result?.reportXml || "";
  let reportTruncated = false;
  if (reportXml.length > MAX_REPORT_CHARS) {
    reportXml = reportXml.slice(0, MAX_REPORT_CHARS);
    reportTruncated = true;
  }
  return {
    operation,
    at,
    attempt,
    trigger: String(trigger || ""),
    byUid: String(byUid || ""),
    environment: String(environment || ""),
    stateCode: String(stateCode || ""),
    targetKey: String(targetKey || ""),
    schemaVersion: String(schemaVersion || ""),
    requestDataSchema: Number(requestDataSchema) || 61,
    postedHash: String(pcr.postedHash || ""),
    amendmentCount: Number(pcr.amendments) || 0,
    requestHandle: String(result?.requestHandle || requestHandle || ""),
    statusCode,
    statusClass,
    meaning,
    retry,
    errorCode: result ? "" : String(error?.code || "error"),
    counts: result?.counts || { xmlErrors: 0, fatal: 0, error: 0, warning: 0, serverError: false },
    reportXml,
    reportTruncated,
    nextAttemptAt: retry ? iso(new Date(Date.parse(at) + retryDelayMs(attempt))) : "",
  };
}

/**
 * A short fingerprint of exactly where a connection sends: state, environment, web service address and the
 * agency's organization. The address and organization stay out of the report (department members can read it);
 * the fingerprint is enough to tell that they changed.
 */
function targetKey({ stateCode = "", environment = "", endpoint = "", organization = "" } = {}) {
  return crypto.createHash("sha256").update([stateCode, environment, endpoint, organization].map(String).join("\n")).digest("hex").slice(0, 16);
}

/** The target a record went to. */
function targetOf(record = {}) {
  return { stateCode: String(record.stateCode || ""), environment: String(record.environment || ""), key: String(record.targetKey || "") };
}

/**
 * Has the department pointed its connection somewhere else since this summary's version was sent (another state,
 * environment, address or organization)? Then the state's request handle, and the version itself, belong to the
 * old target: polling the new one with that handle, or resending on its own, could send the report to the wrong
 * place.
 * @param {object} summary the report's stateSubmission
 * @param {{ stateCode, environment, key }} target where the connection sends now (nemsisStateStore.connectionClient)
 */
function targetChanged(summary = {}, target = {}) {
  const to = summary?.submittedTo;
  // A summary with no fingerprint (saved before it was recorded) can't prove where it went: treat it as changed,
  // so it waits for a person rather than being polled or resent somewhere it may not belong.
  if (!to?.key || !target?.key) return true;
  if (to.stateCode !== String(target.stateCode || "") || to.environment !== String(target.environment || "")) return true;
  return to.key !== target.key;
}

/** The summary for a report held back because the connection's target changed. */
function targetChangedSummary(previous = {}, target = {}, { now = new Date() } = {}) {
  const to = previous.submittedTo || {};
  const sameStateAndEnv = to.stateCode === target.stateCode && to.environment === target.environment;
  const unknown = !to.key;
  return {
    ...previous,
    status: "needs-attention",
    attentionReason: "target-changed",
    attentionDetail: unknown
      ? "FORGE can't confirm this version went to the connection set up now (it was sent before FORGE recorded the full destination). It won't be checked or resent on its own."
      : sameStateAndEnv
      ? `The state ${to.stateCode} (${to.environment}) connection's address or organization changed after this version was sent. It won't be checked or resent on its own.`
      : `This version was sent to state ${to.stateCode} (${to.environment}); the connection now points to state ${target.stateCode || ""} (${target.environment || ""}). It won't be checked or resent on its own.`,
    requestHandle: "",
    nextAttemptAt: "",
    leaseUntil: "",
    sendingSince: "",
    lastAt: iso(now),
  };
}

/** The PCR summary after a record. `previous` is the report's current stateSubmission (or empty). */
function applyRecord(previous = {}, record) {
  const prev = previous || {};
  const sameVersion = record.postedHash && record.postedHash === prev.submittedHash;
  const sending = record.operation === "SubmitData";
  const attempts = sending ? (sameVersion ? Number(prev.attempts) || 0 : 0) + 1 : Number(prev.attempts) || 0;
  const reached = record.statusClass !== "transport-error";
  const failures = reached ? 0 : (Number(prev.failures) || 0) + 1;
  // The version this answer is about: the one sent now, or for a status check the one sent earlier. Never the
  // report's current version, which may have been amended while the state was still processing the earlier one.
  const versionHash = sending ? record.postedHash : prev.submittedHash || record.postedHash;
  const base = {
    lastStatusCode: record.statusCode,
    lastStatusClass: record.statusClass,
    lastAt: record.at,
    submittedHash: versionHash,
    // Where that version went. Status checks and resends of it must go to the same state and environment.
    submittedTo: sending || !prev.submittedTo ? targetOf(record) : prev.submittedTo,
    acceptedHash: prev.acceptedHash || "",
    attempts,
    failures,
    requestHandle: "",
    nextAttemptAt: "",
    attentionReason: "",
    attentionDetail: "",
  };
  const accepted = (status) => ({ ...base, status, acceptedHash: versionHash });
  switch (record.statusClass) {
    case "accepted":
      return accepted("accepted");
    case "accepted-with-warnings":
      return accepted("accepted-with-warnings");
    case "partial":
      // Partly imported: the state is missing part of this version. Not accepted; someone has to review it.
      return { ...base, status: "partially-accepted" };
    case "duplicate":
      // The state already has this exact file. If it's the version FORGE sent before, that send got through (as
      // far as it got: a version the state only partly imported stays partly imported).
      if (versionHash && versionHash === prev.acceptedHash) return accepted(prev.status === "accepted-with-warnings" ? "accepted-with-warnings" : "accepted");
      if (versionHash && versionHash === prev.submittedHash) {
        return prev.status === "partially-accepted" ? { ...base, status: "partially-accepted" } : accepted(prev.status === "accepted-with-warnings" ? "accepted-with-warnings" : "accepted");
      }
      return { ...base, status: "rejected" };
    case "pending":
      return { ...base, status: "pending", requestHandle: record.requestHandle };
    case "rejected":
      return { ...base, status: "rejected" };
    case "transport-error":
      return record.retry
        ? { ...base, status: "retrying", nextAttemptAt: record.nextAttemptAt, requestHandle: sending ? "" : record.requestHandle || prev.requestHandle || "" }
        : { ...base, status: "needs-attention" };
    case "status-lost":
      // The state forgot the submission: send this version again.
      return { ...base, status: "status-lost", nextAttemptAt: record.at };
    default:
      // credential-error, request-error, unknown: stop until an administrator looks.
      return { ...base, status: "needs-attention" };
  }
}

/** Should the department's administrators hear about this summary? (Repeated failures, or a connection problem.) */
function needsAlert(summary = {}) {
  return summary.status === "needs-attention" || (summary.status === "retrying" && Number(summary.failures) >= ALERT_AFTER_FAILURES);
}

/**
 * Should a posted report be queued on its own (on post)? Posted, a postedHash, the server check found no errors,
 * and this version hasn't been queued or sent already. ("Send now" / "Resend" are separate, deliberate actions.)
 */
function shouldQueue(pcr = {}) {
  if (pcr.status !== "posted" || !pcr.postedHash) return false;
  if (pcr.nemsisCheck && pcr.nemsisCheck.ok === false) return false;
  const s = pcr.stateSubmission || {};
  // A rejected version waits for an amendment (a new postedHash); a connection problem waits for an administrator.
  // Only "status-lost" sends the same version again on its own.
  if (s.submittedHash === pcr.postedHash && s.status && s.status !== "status-lost") return false;
  if (s.acceptedHash === pcr.postedHash) return false;
  return true;
}

/** Summary for a report placed in the queue. */
function queuedSummary(previous = {}, { now = new Date() } = {}) {
  return { ...(previous || {}), status: "queued", queuedAt: iso(now), nextAttemptAt: "" };
}

/** Audit log line: codes and counts only, never PHI. */
function auditSummary(record, pcrNumber = "") {
  const what = record.operation === "RetrieveStatus" ? "Checked state status for" : "Sent to state:";
  const code = record.statusCode === null ? record.errorCode : `code ${record.statusCode}`;
  return `${what} patient care report ${pcrNumber || ""} (${record.statusClass}, ${code})`.replace(/\s+/g, " ");
}

module.exports = {
  SUMMARY_STATUSES,
  MAX_REPORT_CHARS,
  submissionRecord,
  applyRecord,
  targetKey,
  targetOf,
  targetChanged,
  targetChangedSummary,
  needsAlert,
  shouldQueue,
  queuedSummary,
  auditSummary,
};
