/**
 * NEMSIS v3 web service status codes (pure; unit tested).
 *
 * Every code comes from the public NEMSIS_V3_core.wsdl
 * (https://nemsis.org/media/nemsis_v3/master/WSDL/NEMSIS_V3_core.wsdl). A code is turned into a class that decides
 * what FORGE does next: done, poll again, retry later, stop and ask an administrator, or send the report back to the
 * crew. src/lib/pcr/pcrLifecycle.js turns the classes into the words shown on a report.
 */

const STATUS_CLASSES = Object.freeze([
  "accepted",
  "accepted-with-warnings",
  "partial",
  "pending",
  "duplicate",
  "rejected",
  "transport-error",
  "credential-error",
  "request-error",
  "status-lost",
  "unknown",
]);

/** What each code means, in words an EMS administrator can act on. No PHI: codes only. */
const CODE_MEANINGS = Object.freeze({
  1: "Imported by the state.",
  2: "Imported, with [ERROR] Schematron findings reported.",
  3: "Imported, with [WARNING] Schematron findings reported.",
  4: "Imported, with ETL rule warnings.",
  5: "Imported, with business-intelligence warnings.",
  6: "Partly imported, with [ERROR] Schematron findings reported.",
  10: "Passed the state's validation; processing isn't finished.",
  0: "The state hasn't finished processing it.",
  "-1": "The state rejected the user name or password.",
  "-2": "The state account isn't allowed to do this.",
  "-3": "The state account isn't allowed to send for this organization.",
  "-4": "The state said a value in the request was invalid.",
  "-5": "The state said the request's values don't go together.",
  "-11": "The state already has this exact file.",
  "-12": "The file failed the state's XML (XSD) validation.",
  "-13": "The file failed a [FATAL] state Schematron rule.",
  "-14": "The file failed an [ERROR] state Schematron rule.",
  "-15": "The file broke a critical state ETL rule.",
  "-16": "The file broke a critical state business-intelligence rule.",
  "-20": "The state's server had an error.",
  "-21": "The state's server had a database error.",
  "-22": "The state's server had a file system or network error.",
  "-30": "The file is larger than the state accepts.",
  "-40": "The state no longer has a status for this submission.",
  "-41": "The state's status for this submission has expired.",
  "-42": "The state said the submission reference was malformed.",
  "-43": "The state doesn't recognise the submission reference.",
  51: "The state answered the size query.",
  "-50": "The state's server is busy.",
  "-51": "The state couldn't answer the size query.",
});

/**
 * @param {number|string} value statusCode from a response
 * @param {"SubmitData"|"RetrieveStatus"|"QueryLimit"} operation
 * @returns {{ code: number, statusClass: string, final: boolean, retry: boolean, meaning: string }}
 *   final: the submission's outcome is known (no more polling). retry: send again later on its own.
 */
function classifyStatus(value, operation = "SubmitData") {
  const code = Number.parseInt(String(value ?? "").trim(), 10);
  const out = (statusClass, { final = true, retry = false } = {}) => ({
    code: Number.isFinite(code) ? code : NaN,
    statusClass,
    final,
    retry,
    meaning: CODE_MEANINGS[code] || (code > 100 ? "State-specific success code." : code < -100 ? "State-specific error code." : "The state answered with a code FORGE doesn't know."),
  });
  if (!Number.isFinite(code)) return out("unknown");

  if (operation === "QueryLimit") {
    if (code === 51) return out("accepted");
    if (code === -50) return out("transport-error", { retry: true });
    if (code >= -3 && code <= -1) return out("credential-error");
    return out("request-error");
  }

  if (code === 1 || code > 100) return out("accepted");
  if (code >= 2 && code <= 5) return out("accepted-with-warnings");
  // 6 is a partial import with [ERROR] Schematron findings: part of the record is missing at the state, so it is
  // never counted as accepted.
  if (code === 6) return out("partial");
  if (code === 0 || code === 10) return out("pending", { final: false });
  if (code === -11) return out("duplicate");
  if ((code <= -12 && code >= -16) || code === -30 || code < -100) return out("rejected");
  if (code >= -3 && code <= -1) return out("credential-error");
  if (code === -4 || code === -5) return out("request-error");
  if (code <= -20 && code >= -22) return out("transport-error", { retry: true });
  if (operation === "RetrieveStatus" && code <= -40 && code >= -43) return out("status-lost");
  return out("unknown");
}

/** Wait before automatic retry number `attempt` (1 = the first retry): 5 min, 30 min, 2 h, 12 h, then daily. */
const RETRY_DELAYS_MS = Object.freeze([5 * 60_000, 30 * 60_000, 2 * 3600_000, 12 * 3600_000, 24 * 3600_000]);

function retryDelayMs(attempt) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  return RETRY_DELAYS_MS[Math.min(n, RETRY_DELAYS_MS.length) - 1];
}

/** After this many failed sends in a row, the department's administrators are told. */
const ALERT_AFTER_FAILURES = 4;

/** requestDataSchema values (WSDL NemsisDataSchema) and the root element each one carries. */
const DATA_SCHEMAS = Object.freeze({
  61: "EMSDataSet",
  62: "DEMDataSet",
  63: "CADDataSet",
  64: "MedicalDeviceDataSet",
  65: "StateDataSet",
});

module.exports = {
  STATUS_CLASSES,
  CODE_MEANINGS,
  classifyStatus,
  RETRY_DELAYS_MS,
  retryDelayMs,
  ALERT_AFTER_FAILURES,
  DATA_SCHEMAS,
};
