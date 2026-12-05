/**
 * NEMSIS v3 web service client (server only): SubmitData, RetrieveStatus and QueryLimit.
 *
 * The standard is SOAP 1.1, document/literal, over HTTPS, defined by the public NEMSIS_V3_core.wsdl. The envelope is
 * small and fixed, so it is written by hand: no SOAP library and no new dependency. Credentials travel in the SOAP
 * body (username, password, organization), as the WSDL defines; there is no WS-Security header.
 *
 * Safety:
 *   - Requests go only to an endpoint on the allowlist the caller passes (the state profile's onboarding and
 *     production URLs), and only to public HTTPS addresses (safeOutboundUrl.js). Redirects are refused.
 *   - The payload and the state's reports can hold PHI. Nothing here logs them: `log` receives the operation, the
 *     status code, the request handle and the time taken, nothing else. Error messages never quote the payload,
 *     the reports or a SOAP fault's text.
 *
 * Local testing: in the Functions emulator only, NEMSIS_WS_STUB_URL replaces the endpoint (tests/fixtures/nemsisWsStub.mjs).
 */

const { assertPublicHttpsTarget } = require("./safeOutboundUrl");
const { classifyStatus, DATA_SCHEMAS } = require("./nemsisWsStatus");

const NS = "http://ws.nemsis.org/";
const SOAP_NS = "http://schemas.xmlsoap.org/soap/envelope/";
const SOAP_ACTIONS = Object.freeze({
  SubmitData: "http://ws.nemsis.org/SubmitData",
  RetrieveStatus: "http://ws.nemsis.org/RetrieveStatus",
  QueryLimit: "http://ws.nemsis.org/QueryLimit",
});
const DEFAULT_TIMEOUT_MS = 60_000;
// The WSDL's PrivilegeGroup limits.
const FIELD_LIMITS = { username: 100, password: 250, organization: 100 };

class NemsisWsError extends Error {
  /**
   * @param {"config"|"too-large"|"unavailable"|"http"|"fault"|"bad-response"} code
   */
  constructor(code, message, { httpStatus = 0 } = {}) {
    super(message);
    this.name = "NemsisWsError";
    this.code = code;
    this.httpStatus = httpStatus;
    // Network trouble, timeouts and server-side HTTP errors can be retried; the rest need a person.
    this.retry = code === "unavailable" || (code === "http" && (httpStatus >= 500 || httpStatus === 429 || httpStatus === 408));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Envelopes
// ---------------------------------------------------------------------------------------------------------------

function xmlEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function el(name, value) {
  return `<nem:${name}>${xmlEscape(value)}</nem:${name}>`;
}

function privilege(credentials = {}) {
  for (const [field, max] of Object.entries(FIELD_LIMITS)) {
    const value = String(credentials[field] ?? "");
    if (!value) throw new NemsisWsError("config", `The state connection has no ${field}.`);
    if (value.length > max) throw new NemsisWsError("config", `The state connection's ${field} is longer than ${max} characters.`);
  }
  return el("username", credentials.username) + el("password", credentials.password) + el("organization", credentials.organization);
}

function envelope(body) {
  return `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="${SOAP_NS}" xmlns:nem="${NS}"><soapenv:Header/><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`;
}

/**
 * The XML document to embed in submitPayload/payloadOfXmlElement: the declaration and any BOM are removed (it is
 * embedded as an element, not as text), and its root must match the data schema.
 */
function preparePayload(xml, requestDataSchema) {
  const root = DATA_SCHEMAS[requestDataSchema];
  if (!root) throw new NemsisWsError("config", `Unknown NEMSIS data schema ${requestDataSchema}.`);
  const body = String(xml || "").replace(/^﻿/, "").replace(/^\s*<\?xml[^?]*\?>\s*/, "").trim();
  if (!body) throw new NemsisWsError("config", "There's no file to send.");
  if (/<!DOCTYPE|<!ENTITY/i.test(body)) throw new NemsisWsError("config", "The file can't contain a DOCTYPE.");
  const match = /^<(?:[\w.-]+:)?([\w.-]+)[\s>/]/.exec(body);
  if (!match || match[1] !== root) throw new NemsisWsError("config", `A schema ${requestDataSchema} file must be a ${root} document.`);
  return body;
}

function submitDataEnvelope({ credentials, payloadXml, requestDataSchema = 61, schemaVersion = "3.5.1", additionalInfo = "" }) {
  const payload = preparePayload(payloadXml, Number(requestDataSchema));
  return envelope(
    `<nem:SubmitDataRequest>${privilege(credentials)}${el("requestType", "SubmitData")}`
    + `<nem:submitPayload><nem:payloadOfXmlElement>${payload}</nem:payloadOfXmlElement></nem:submitPayload>`
    + `${el("requestDataSchema", Number(requestDataSchema))}${el("schemaVersion", schemaVersion)}${el("additionalInfo", additionalInfo)}`
    + "</nem:SubmitDataRequest>",
  );
}

function retrieveStatusEnvelope({ credentials, requestHandle, originalRequestType = "SubmitData", additionalInfo = "" }) {
  if (!String(requestHandle || "").trim()) throw new NemsisWsError("config", "There's no submission reference to check.");
  return envelope(
    `<nem:RetrieveStatusRequest>${privilege(credentials)}${el("requestType", "RetrieveStatus")}`
    + `${el("requestHandle", requestHandle)}${el("originalRequestType", originalRequestType)}${el("additionalInfo", additionalInfo)}`
    + "</nem:RetrieveStatusRequest>",
  );
}

function queryLimitEnvelope({ credentials }) {
  return envelope(`<nem:QueryLimitRequest>${privilege(credentials)}${el("requestType", "QueryLimit")}</nem:QueryLimitRequest>`);
}

// ---------------------------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------------------------

function xmlUnescape(text) {
  return String(text)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

const P = "(?:[\\w.-]+:)?"; // any namespace prefix, or none

/** Text of the first element with this local name, or null. */
function textOf(xml, name) {
  const m = new RegExp(`<${P}${name}(?:\\s[^>]*)?>([^<]*)</${P}${name}\\s*>`).exec(xml);
  return m ? xmlUnescape(m[1]).trim() : null;
}

/** The whole first element with this local name (start to end tag), or "". */
function elementOf(xml, name) {
  const open = new RegExp(`<(${P})${name}(?:\\s[^>]*)?(/?)>`).exec(xml);
  if (!open) return "";
  if (open[2] === "/") return open[0];
  const close = new RegExp(`</${open[1].replace(/[.]/g, "\\.")}${name}\\s*>`, "g");
  close.lastIndex = open.index + open[0].length;
  const end = close.exec(xml);
  return end ? xml.slice(open.index, end.index + end[0].length) : "";
}

/**
 * Counts from a submit report (SubmitDataReport): XML validation errors and Schematron findings by severity.
 * SVRL marks severity in the role attribute of failed-assert / successful-report ([FATAL], [ERROR], [WARNING]).
 */
function reportCounts(reportXml) {
  const counts = { xmlErrors: 0, fatal: 0, error: 0, warning: 0, serverError: false };
  if (!reportXml) return counts;
  const total = textOf(reportXml, "totalErrorCount");
  counts.xmlErrors = Number.parseInt(total ?? "0", 10) || 0;
  counts.serverError = Boolean(elementOf(reportXml, "serverErrorReport"));
  const findings = reportXml.match(new RegExp(`<${P}(?:failed-assert|successful-report)\\b[^>]*>`, "g")) || [];
  for (const tag of findings) {
    const role = (/\brole\s*=\s*["']([^"']*)["']/.exec(tag) || [])[1] || "";
    if (/FATAL/i.test(role)) counts.fatal += 1;
    else if (/WARN/i.test(role)) counts.warning += 1;
    else counts.error += 1;
  }
  return counts;
}

/**
 * Parse a SOAP response for one operation.
 * @returns {{ operation, statusCode, requestHandle, limitKb, classification, counts, reportXml }}
 *   reportXml can hold PHI: store it only where the report itself may be read; never log it.
 */
function parseResponse(xml, operation) {
  const text = String(xml || "");
  const body = elementOf(text, "Body");
  if (!body) throw new NemsisWsError("bad-response", "The state's answer wasn't a SOAP message.");
  if (elementOf(body, "Fault")) throw new NemsisWsError("fault", "The state's server returned a SOAP fault.");
  const responseEl = elementOf(body, `${operation}Response`);
  if (!responseEl) throw new NemsisWsError("bad-response", `The state's answer had no ${operation} result.`);
  const statusText = textOf(responseEl, "statusCode");
  if (statusText === null || !/^-?\d+$/.test(statusText)) throw new NemsisWsError("bad-response", "The state's answer had no status code.");
  const statusCode = Number(statusText);
  const reportXml = operation === "SubmitData" ? elementOf(responseEl, "reports") : operation === "RetrieveStatus" ? elementOf(responseEl, "retrieveResult") : "";
  const limitText = operation === "QueryLimit" ? textOf(responseEl, "limit") : null;
  return {
    operation,
    statusCode,
    requestHandle: textOf(responseEl, "requestHandle") || "",
    limitKb: limitText !== null && /^-?\d+$/.test(limitText) ? Number(limitText) : null,
    classification: classifyStatus(statusCode, operation),
    counts: reportCounts(reportXml),
    reportXml,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------------------------------------------

function normalizeEndpoint(value) {
  try {
    const url = new URL(String(value || "").trim());
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

function stubEndpoint() {
  // Local emulator only: a stand-in state server. Ignored when deployed.
  return process.env.FUNCTIONS_EMULATOR === "true" && process.env.NEMSIS_WS_STUB_URL ? process.env.NEMSIS_WS_STUB_URL : "";
}

/**
 * @param {object} options
 * @param {string} options.endpoint the state's web service address
 * @param {string[]} options.allowedEndpoints the state profile's onboarding and production addresses
 * @param {{ username: string, password: string, organization: string }} options.credentials
 * @param {Function} [options.fetchImpl]
 * @param {Function} [options.checkTarget] public-address check (tests pass a no-op for the local stub)
 * @param {number} [options.timeoutMs]
 * @param {(entry: { operation: string, statusCode?: number, requestHandle?: string, ms: number, error?: string }) => void} [options.log]
 */
function createNemsisWsClient({
  endpoint,
  allowedEndpoints = [],
  credentials,
  fetchImpl = globalThis.fetch,
  checkTarget = assertPublicHttpsTarget,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  log = () => {},
} = {}) {
  const stub = stubEndpoint();
  const target = normalizeEndpoint(stub || endpoint);
  const allowed = new Set(allowedEndpoints.map(normalizeEndpoint).filter(Boolean));

  async function call(operation, xmlBody) {
    if (!target) throw new NemsisWsError("config", "The state connection has no web service address.");
    if (!stub) {
      if (!allowed.has(target)) throw new NemsisWsError("config", "That web service address isn't one of the state's published addresses.");
      try {
        await checkTarget(target, "The state's web service address");
      } catch (error) {
        throw new NemsisWsError("config", error.message);
      }
    }
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let text;
    try {
      response = await fetchImpl(target, {
        method: "POST",
        headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${SOAP_ACTIONS[operation]}"` },
        body: xmlBody,
        redirect: "error",
        signal: controller.signal,
      });
      text = await response.text();
    } catch (error) {
      const timedOut = error?.name === "AbortError";
      log({ operation, ms: Date.now() - started, error: timedOut ? "timeout" : "network" });
      throw new NemsisWsError("unavailable", timedOut ? "The state didn't answer in time." : "Couldn't reach the state's server.");
    } finally {
      clearTimeout(timer);
    }
    let result;
    try {
      result = parseResponse(text, operation);
    } catch (error) {
      // SOAP faults arrive with HTTP 500; any other non-200 without a usable answer is an HTTP error.
      const failed = error instanceof NemsisWsError && error.code === "bad-response" && !response.ok;
      const out = failed ? new NemsisWsError("http", `The state's server answered HTTP ${response.status}.`, { httpStatus: response.status }) : error;
      if (out instanceof NemsisWsError && out.code === "fault" && response.status >= 500) out.retry = true;
      log({ operation, ms: Date.now() - started, error: out.code || "error", httpStatus: response.status });
      throw out;
    }
    log({ operation, statusCode: result.statusCode, requestHandle: result.requestHandle, ms: Date.now() - started });
    return result;
  }

  return {
    endpoint: target,

    /** Cheap credential and reachability check, and the payload size limit (KB). */
    async queryLimit() {
      return call("QueryLimit", queryLimitEnvelope({ credentials }));
    },

    /**
     * Send one NEMSIS XML document.
     * @param {{ payloadXml: string, requestDataSchema?: number, schemaVersion?: string, additionalInfo?: string, limitKb?: number }} input
     */
    async submitData({ payloadXml, requestDataSchema = 61, schemaVersion = "3.5.1", additionalInfo = "", limitKb = null }) {
      const xml = submitDataEnvelope({ credentials, payloadXml, requestDataSchema, schemaVersion, additionalInfo });
      if (Number(limitKb) > 0) {
        const payloadBytes = Buffer.byteLength(preparePayload(payloadXml, Number(requestDataSchema)), "utf8");
        if (payloadBytes > Number(limitKb) * 1024) throw new NemsisWsError("too-large", `The file is ${Math.ceil(payloadBytes / 1024)} KB; the state accepts up to ${limitKb} KB.`);
      }
      return call("SubmitData", xml);
    },

    /** Ask about an earlier submission. */
    async retrieveStatus({ requestHandle, originalRequestType = "SubmitData", additionalInfo = "" }) {
      return call("RetrieveStatus", retrieveStatusEnvelope({ credentials, requestHandle, originalRequestType, additionalInfo }));
    },
  };
}

module.exports = {
  NemsisWsError,
  SOAP_ACTIONS,
  createNemsisWsClient,
  submitDataEnvelope,
  retrieveStatusEnvelope,
  queryLimitEnvelope,
  preparePayload,
  parseResponse,
  reportCounts,
  xmlEscape,
};
