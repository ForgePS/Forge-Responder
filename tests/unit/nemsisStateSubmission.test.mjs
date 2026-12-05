// State NEMSIS submission, phase S1: status codes, the SOAP client (against a local stub), submission records and
// the submission badge. Nothing real is contacted.
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadNemsisSchema, ROOT } from "./helpers/nemsisSchema.mjs";
import { pcrXml } from "../../src/lib/nemsis/pcrModel.js";
import { STATE_SUBMISSION_STATUSES, submissionStatus } from "../../src/lib/pcr/pcrLifecycle.js";
import { startNemsisWsStub } from "../fixtures/nemsisWsStub.mjs";

const require = createRequire(import.meta.url);
const status = require("../../functions/lib/nemsisWsStatus.js");
const ws = require("../../functions/lib/nemsisWsClient.js");
const subs = require("../../functions/lib/nemsisSubmissions.js");

const schema = loadNemsisSchema("3.5.1");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const emsXml = () => pcrXml(schema, { agency: fixture.agency, uuid: fixture.uuid, pcr: fixture.data });
const credentials = { username: "agency-user", password: "good-password", organization: "T0001" };
const noCheck = async () => {};

async function withStub(options, fn) {
  const stub = await startNemsisWsStub(options);
  const logs = [];
  const client = ws.createNemsisWsClient({ endpoint: stub.url, allowedEndpoints: [stub.url], credentials, checkTarget: noCheck, log: (e) => logs.push(e), timeoutMs: 2000 });
  try {
    await fn({ stub, client, logs });
  } finally {
    await stub.close();
  }
}

describe("status codes (from the WSDL)", () => {
  const cls = (code, op) => status.classifyStatus(code, op).statusClass;

  it("sorts every SubmitData code", () => {
    assert.equal(cls(1), "accepted");
    for (const c of [2, 3, 4, 5]) assert.equal(cls(c), "accepted-with-warnings", `code ${c}`);
    assert.equal(cls(6), "partial", "a partial import isn't an acceptance");
    for (const c of [0, 10]) assert.equal(cls(c), "pending", `code ${c}`);
    assert.equal(cls(-11), "duplicate");
    for (const c of [-12, -13, -14, -15, -16, -30]) assert.equal(cls(c), "rejected", `code ${c}`);
    for (const c of [-1, -2, -3]) assert.equal(cls(c), "credential-error", `code ${c}`);
    for (const c of [-4, -5]) assert.equal(cls(c), "request-error", `code ${c}`);
    for (const c of [-20, -21, -22]) assert.equal(cls(c), "transport-error", `code ${c}`);
    assert.equal(cls(150), "accepted", "state custom success");
    assert.equal(cls(-150), "rejected", "state custom error");
    assert.equal(cls(7), "unknown");
    assert.equal(cls("not a number"), "unknown");
  });

  it("only server errors retry on their own; pending isn't final", () => {
    assert.equal(status.classifyStatus(-21).retry, true);
    assert.equal(status.classifyStatus(-1).retry, false);
    assert.equal(status.classifyStatus(-14).retry, false);
    assert.equal(status.classifyStatus(0).final, false);
    assert.equal(status.classifyStatus(1).final, true);
  });

  it("RetrieveStatus: -40 to -43 mean the state lost the submission", () => {
    for (const c of [-40, -41, -42, -43]) assert.equal(cls(c, "RetrieveStatus"), "status-lost");
    assert.equal(cls(-43, "SubmitData"), "unknown");
  });

  it("QueryLimit: 51 ok, -50 busy, -1 bad credentials", () => {
    assert.equal(cls(51, "QueryLimit"), "accepted");
    assert.equal(cls(-50, "QueryLimit"), "transport-error");
    assert.equal(cls(-1, "QueryLimit"), "credential-error");
    assert.equal(cls(-51, "QueryLimit"), "request-error");
  });

  it("every known code has a plain-language meaning", () => {
    for (const c of [1, 2, 3, 4, 5, 6, 10, 0, -1, -2, -3, -4, -5, -11, -12, -13, -14, -15, -16, -20, -21, -22, -30, -40, -41, -42, -43]) {
      assert.ok(status.CODE_MEANINGS[c], `code ${c}`);
    }
  });

  it("backs off 5 min, 30 min, 2 h, 12 h, then daily", () => {
    const min = (n) => status.retryDelayMs(n) / 60_000;
    assert.deepEqual([1, 2, 3, 4, 5, 9].map(min), [5, 30, 120, 720, 1440, 1440]);
  });
});

describe("SOAP envelopes", () => {
  it("SubmitData follows the WSDL: fields in order, the document embedded as XML", () => {
    const xml = ws.submitDataEnvelope({ credentials, payloadXml: emsXml(), requestDataSchema: 61, schemaVersion: "3.5.1" });
    const order = ["username", "password", "organization", "requestType", "submitPayload", "requestDataSchema", "schemaVersion", "additionalInfo"]
      .map((name) => xml.indexOf(`<nem:${name}>`));
    assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), `order ${order}`);
    assert.match(xml, /<nem:payloadOfXmlElement><EMSDataSet[\s>]/);
    assert.doesNotMatch(xml.slice(40), /<\?xml/, "the document's own declaration is removed");
    assert.match(xml, /xmlns:nem="http:\/\/ws\.nemsis\.org\/"/);
  });

  it("escapes credentials", () => {
    const xml = ws.queryLimitEnvelope({ credentials: { ...credentials, password: "a<b&c\"" } });
    assert.match(xml, /<nem:password>a&lt;b&amp;c&quot;<\/nem:password>/);
  });

  it("refuses a document that doesn't match the schema, or carries a DOCTYPE", () => {
    assert.throws(() => ws.preparePayload("<DEMDataSet/>", 61), /EMSDataSet/);
    assert.throws(() => ws.preparePayload("<!DOCTYPE x><EMSDataSet/>", 61), /DOCTYPE/);
    assert.throws(() => ws.preparePayload("", 61), /no file/);
    assert.equal(ws.preparePayload("﻿<?xml version=\"1.0\"?>\n<DEMDataSet a=\"1\"/>", 62), "<DEMDataSet a=\"1\"/>");
  });

  it("refuses missing or over-long credentials", () => {
    assert.throws(() => ws.queryLimitEnvelope({ credentials: { ...credentials, organization: "" } }), /organization/);
    assert.throws(() => ws.queryLimitEnvelope({ credentials: { ...credentials, username: "x".repeat(101) } }), /100/);
  });
});

describe("responses", () => {
  it("reads codes, handles and finding counts under any namespace prefix", () => {
    const xml = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><SubmitDataResponse xmlns="http://ws.nemsis.org/"><requestType>SubmitData</requestType><requestHandle>H&amp;1</requestHandle><statusCode>2</statusCode><reports><xmlValidationErrorReport><totalErrorCount>0</totalErrorCount></xmlValidationErrorReport><schematronReport><completeSchematronReport><completeReport><payloadOfXmlElement><svrl:schematron-output xmlns:svrl="x"><svrl:failed-assert role="[ERROR]"/><svrl:failed-assert role="[WARNING]"/><svrl:successful-report role="[FATAL]"/></svrl:schematron-output></payloadOfXmlElement></completeReport></completeSchematronReport></schematronReport></reports></SubmitDataResponse></soap:Body></soap:Envelope>`;
    const r = ws.parseResponse(xml, "SubmitData");
    assert.equal(r.statusCode, 2);
    assert.equal(r.requestHandle, "H&1");
    assert.equal(r.classification.statusClass, "accepted-with-warnings");
    assert.deepEqual(r.counts, { xmlErrors: 0, fatal: 1, error: 1, warning: 1, serverError: false });
    assert.match(r.reportXml, /^<reports>/);
  });

  it("a SOAP fault or a missing status code is an error, never a guess", () => {
    assert.throws(() => ws.parseResponse("<S:Envelope xmlns:S='x'><S:Body><S:Fault><faultstring>boom</faultstring></S:Fault></S:Body></S:Envelope>", "SubmitData"), { code: "fault" });
    assert.throws(() => ws.parseResponse("<S:Envelope xmlns:S='x'><S:Body><ns:SubmitDataResponse xmlns:ns='y'><ns:requestHandle>h</ns:requestHandle></ns:SubmitDataResponse></S:Body></S:Envelope>", "SubmitData"), { code: "bad-response" });
    assert.throws(() => ws.parseResponse("<html>gateway</html>", "SubmitData"), { code: "bad-response" });
  });
});

describe("client against a local stub state server", () => {
  it("QueryLimit checks credentials and reads the size limit", async () => {
    await withStub({ limitKb: 4096 }, async ({ client, stub }) => {
      const r = await client.queryLimit();
      assert.equal(r.statusCode, 51);
      assert.equal(r.limitKb, 4096);
      assert.equal(stub.requests[0].soapAction, "\"http://ws.nemsis.org/QueryLimit\"");
      assert.match(stub.requests[0].contentType, /^text\/xml/);
    });
    await withStub({ password: "other" }, async ({ client }) => {
      const r = await client.queryLimit();
      assert.equal(r.classification.statusClass, "credential-error");
    });
  });

  it("sends a real EMSDataSet from a chart, then polls until the state answers", async () => {
    await withStub({ submitCodes: [0], retrieveCodes: [10, 3], findings: [{ role: "[WARNING]", text: "Patient Doe" }] }, async ({ client, stub, logs }) => {
      const xml = emsXml();
      const sent = await client.submitData({ payloadXml: xml, limitKb: 2048 });
      assert.equal(sent.statusCode, 0);
      assert.equal(sent.classification.statusClass, "pending");
      assert.equal(stub.requests[0].payload, ws.preparePayload(xml, 61), "the state receives the document unchanged");
      const mid = await client.retrieveStatus({ requestHandle: sent.requestHandle });
      assert.equal(mid.classification.statusClass, "pending");
      const done = await client.retrieveStatus({ requestHandle: sent.requestHandle });
      assert.equal(done.classification.statusClass, "accepted-with-warnings");
      assert.equal(done.counts.warning, 1);
      // Logs carry the operation, code, handle and time: never the chart or the state's findings.
      const logged = JSON.stringify(logs);
      assert.equal(logs.length, 3);
      assert.ok(logs.every((e) => Object.keys(e).every((k) => ["operation", "statusCode", "requestHandle", "ms"].includes(k))));
      assert.doesNotMatch(logged, /Doe|EMSDataSet|svrl/);
    });
  });

  it("an unknown handle is status-lost", async () => {
    await withStub({}, async ({ client }) => {
      const r = await client.retrieveStatus({ requestHandle: "never-sent" });
      assert.equal(r.classification.statusClass, "status-lost");
    });
  });

  it("refuses a file larger than the state's limit before sending", async () => {
    await withStub({}, async ({ client, stub }) => {
      await assert.rejects(client.submitData({ payloadXml: emsXml(), limitKb: 1 }), { code: "too-large" });
      assert.equal(stub.requests.length, 0);
    });
  });

  it("faults and HTTP errors are retryable transport problems, and the fault text isn't passed on", async () => {
    await withStub({ fault: true }, async ({ client, logs }) => {
      const error = await client.submitData({ payloadXml: emsXml() }).catch((e) => e);
      assert.equal(error.code, "fault");
      assert.equal(error.retry, true);
      assert.doesNotMatch(error.message + JSON.stringify(logs), /EMSDataSet|Internal error near/);
    });
    await withStub({ httpStatus: 503 }, async ({ client }) => {
      const error = await client.queryLimit().catch((e) => e);
      assert.equal(error.code, "http");
      assert.equal(error.retry, true);
    });
  });

  it("times out instead of hanging", async () => {
    const stub = await startNemsisWsStub({ delayMs: 500 });
    try {
      const client = ws.createNemsisWsClient({ endpoint: stub.url, allowedEndpoints: [stub.url], credentials, checkTarget: noCheck, timeoutMs: 50 });
      await assert.rejects(client.queryLimit(), (e) => e.code === "unavailable" && e.retry === true);
    } finally {
      await stub.close();
    }
  });

  it("sends only to an allowlisted, public HTTPS address", async () => {
    let fetched = false;
    const fetchImpl = async () => { fetched = true; throw new Error("should not fetch"); };
    const off = ws.createNemsisWsClient({ endpoint: "https://state.example.gov/ws", allowedEndpoints: ["https://other.example.gov/ws"], credentials, fetchImpl, checkTarget: noCheck });
    await assert.rejects(off.queryLimit(), { code: "config" });
    const local = ws.createNemsisWsClient({ endpoint: "http://127.0.0.1:9/ws", allowedEndpoints: ["http://127.0.0.1:9/ws"], credentials, fetchImpl });
    await assert.rejects(local.queryLimit(), (e) => e.code === "config" && /https/.test(e.message));
    const meta = ws.createNemsisWsClient({ endpoint: "https://metadata.google.internal/ws", allowedEndpoints: ["https://metadata.google.internal/ws"], credentials, fetchImpl });
    await assert.rejects(meta.queryLimit(), { code: "config" });
    assert.equal(fetched, false);
  });
});

describe("submission records and the PCR summary", () => {
  const pcr = { postedHash: "hash-1", amendments: 0 };
  const now = new Date("2026-12-05T12:00:00Z");
  const result = (statusCode, operation = "SubmitData", extra = {}) => ({ statusCode, requestHandle: "h-1", classification: status.classifyStatus(statusCode, operation), counts: { xmlErrors: 0, fatal: 0, error: 0, warning: 0, serverError: false }, reportXml: "", ...extra });

  it("accepted: the version is recorded as accepted", () => {
    const rec = subs.submissionRecord({ pcr, result: result(1), now, stateCode: "28", environment: "onboarding", trigger: "post" });
    assert.equal(rec.statusClass, "accepted");
    assert.equal(rec.nextAttemptAt, "");
    const s = subs.applyRecord({ status: "sending" }, rec);
    assert.deepEqual([s.status, s.acceptedHash, s.submittedHash, s.attempts, s.lastStatusCode], ["accepted", "hash-1", "hash-1", 1, 1]);
  });

  it("pending keeps the handle for the poller; the poll's answer finishes it without counting a new send", () => {
    const first = subs.applyRecord({}, subs.submissionRecord({ pcr, result: result(0), now }));
    assert.deepEqual([first.status, first.requestHandle], ["pending", "h-1"]);
    const polled = subs.applyRecord(first, subs.submissionRecord({ operation: "RetrieveStatus", pcr, result: result(3, "RetrieveStatus"), now }));
    assert.deepEqual([polled.status, polled.attempts, polled.requestHandle], ["accepted-with-warnings", 1, ""]);
  });

  it("network failures retry with backoff and alert after repeated failures", () => {
    let s = {};
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const rec = subs.submissionRecord({ pcr, error: { code: "unavailable", retry: true }, attempt, now });
      assert.equal(rec.statusClass, "transport-error");
      assert.equal(Date.parse(rec.nextAttemptAt) - now.getTime(), status.retryDelayMs(attempt));
      s = subs.applyRecord(s, rec);
    }
    assert.deepEqual([s.status, s.failures, s.attempts], ["retrying", 4, 4]);
    assert.equal(subs.needsAlert(s), true);
    assert.equal(subs.applyRecord(s, subs.submissionRecord({ pcr, result: result(1), now })).failures, 0);
  });

  it("credential problems stop and need an administrator; data rejections wait for an amendment", () => {
    const cred = subs.applyRecord({}, subs.submissionRecord({ pcr, result: result(-1), now }));
    assert.equal(cred.status, "needs-attention");
    assert.equal(subs.needsAlert(cred), true);
    const rej = subs.applyRecord({}, subs.submissionRecord({ pcr, result: result(-14), now }));
    assert.equal(rej.status, "rejected");
    assert.equal(subs.shouldQueue({ status: "posted", postedHash: "hash-1", stateSubmission: rej }), false, "same version isn't resent");
    assert.equal(subs.shouldQueue({ status: "posted", postedHash: "hash-2", stateSubmission: rej }), true, "the amendment is queued");
  });

  it("a duplicate of the version already sent counts as accepted; otherwise it's rejected", () => {
    const sent = { status: "retrying", submittedHash: "hash-1" };
    assert.equal(subs.applyRecord(sent, subs.submissionRecord({ pcr, result: result(-11), now })).status, "accepted");
    assert.equal(subs.applyRecord({ submittedHash: "other" }, subs.submissionRecord({ pcr, result: result(-11), now })).status, "rejected");
  });

  it("code 6 (partly imported) is never recorded as accepted, and the same version isn't resent on its own", () => {
    const partial = subs.applyRecord({ status: "sending" }, subs.submissionRecord({ pcr, result: result(6), now }));
    assert.equal(partial.status, "partially-accepted");
    assert.equal(partial.acceptedHash, "");
    assert.equal(subs.shouldQueue({ status: "posted", postedHash: "hash-1", stateSubmission: partial }), false);
    assert.equal(subs.shouldQueue({ status: "posted", postedHash: "hash-2", stateSubmission: partial }), true, "the amendment is queued");
    const polled = subs.applyRecord({ status: "pending", submittedHash: "hash-1", requestHandle: "h-1" }, subs.submissionRecord({ operation: "RetrieveStatus", pcr, result: result(6, "RetrieveStatus"), now }));
    assert.equal(polled.status, "partially-accepted");
    assert.equal(polled.acceptedHash, "");
    // A duplicate of a version the state only partly imported stays partly imported.
    assert.equal(subs.applyRecord(partial, subs.submissionRecord({ pcr, result: result(-11), now })).status, "partially-accepted");
  });

  it("a status check binds acceptance to the version that was sent, not an amendment made meanwhile", () => {
    // hash-1 was sent and is pending; the report was amended and re-posted as hash-2 before the state answered.
    const pending = { status: "pending", submittedHash: "hash-1", attempts: 1, requestHandle: "h-1" };
    const amended = { postedHash: "hash-2", amendments: 1 };
    const answered = subs.applyRecord(pending, subs.submissionRecord({ operation: "RetrieveStatus", pcr: amended, result: result(1, "RetrieveStatus"), requestHandle: "h-1", now }));
    assert.equal(answered.status, "accepted");
    assert.equal(answered.acceptedHash, "hash-1", "the earlier version is the one accepted");
    assert.equal(answered.submittedHash, "hash-1");
    const report = { status: "posted", postedHash: "hash-2", postedAt: "2026-12-05T11:00:00Z", nemsisCheck: { ok: true }, stateSubmission: answered };
    assert.equal(subs.shouldQueue(report), true, "the amendment still goes to the state");
    assert.equal(submissionStatus(report, { operational: true }, { now }).id, "out-of-date", "and isn't shown as accepted");
  });

  it("a lost status sends the same version again", () => {
    const lost = subs.applyRecord({ status: "pending", submittedHash: "hash-1", requestHandle: "h-1" }, subs.submissionRecord({ operation: "RetrieveStatus", pcr, result: result(-43, "RetrieveStatus"), now }));
    assert.equal(lost.status, "status-lost");
    assert.equal(subs.shouldQueue({ status: "posted", postedHash: "hash-1", stateSubmission: lost }), true);
  });

  it("queues only posted, checked reports not already handled", () => {
    assert.equal(subs.shouldQueue({ status: "draft", postedHash: "h" }), false);
    assert.equal(subs.shouldQueue({ status: "posted" }), false);
    assert.equal(subs.shouldQueue({ status: "posted", postedHash: "h", nemsisCheck: { ok: false } }), false);
    assert.equal(subs.shouldQueue({ status: "posted", postedHash: "h", nemsisCheck: { ok: true } }), true);
    assert.equal(subs.shouldQueue({ status: "posted", postedHash: "h", stateSubmission: { status: "accepted", acceptedHash: "h", submittedHash: "h" } }), false);
    assert.equal(subs.queuedSummary({ acceptedHash: "old" }, { now }).status, "queued");
  });

  it("very large reports are cut so the record fits; audit lines carry no PHI", () => {
    const rec = subs.submissionRecord({ pcr, result: result(2, "SubmitData", { reportXml: "x".repeat(subs.MAX_REPORT_CHARS + 10) }), now });
    assert.equal(rec.reportXml.length, subs.MAX_REPORT_CHARS);
    assert.equal(rec.reportTruncated, true);
    assert.equal(subs.auditSummary(rec, "2026-0042"), "Sent to state: patient care report 2026-0042 (accepted-with-warnings, code 2)");
  });
});

describe("submission badge (submissionStatus)", () => {
  const conn = { operational: true };
  const now = new Date("2026-12-05T12:00:00Z");
  const posted = (stateSubmission, extra = {}) => ({ status: "posted", postedAt: "2026-12-04T12:00:00Z", postedHash: "h1", stateSubmission, ...extra });

  it("the browser's words cover every status the server writes", () => {
    assert.deepEqual(Object.keys(STATE_SUBMISSION_STATUSES).sort(), [...subs.SUMMARY_STATUSES].sort());
  });

  it("without an operational connection nothing claims to be sent", () => {
    assert.equal(submissionStatus(posted({ status: "accepted" })).id, "not-configured");
    assert.equal(submissionStatus(posted({ status: "accepted" }), { operational: false }).label, "Not submitted");
  });

  it("shows the server's summary", () => {
    assert.equal(submissionStatus(posted(undefined), conn, { now }).id, "not-submitted");
    assert.equal(submissionStatus(posted({ status: "queued" }), conn, { now }).label, "Queued for state");
    assert.equal(submissionStatus(posted({ status: "pending", lastStatusCode: 0 }), conn, { now }).label, "Waiting on state");
    const ok = submissionStatus(posted({ status: "accepted", acceptedHash: "h1", lastStatusCode: 1 }), conn, { now });
    assert.deepEqual([ok.label, ok.tone], ["Accepted by state", "good"]);
    const rej = submissionStatus(posted({ status: "rejected", lastStatusCode: -14 }), conn, { now });
    assert.equal(rej.tone, "bad");
    assert.match(rej.detail, /state code -14/);
    assert.equal(submissionStatus(posted({ status: "needs-attention" }), conn, { now }).label, "State connection problem");
    const held = submissionStatus(posted({ status: "needs-attention", attentionReason: "target-changed" }), conn, { now });
    assert.deepEqual([held.id, held.label, held.tone], ["needs-attention", "State connection changed", "bad"]);
    assert.match(held.detail, /Send again now/);
    const partial = submissionStatus(posted({ status: "partially-accepted", lastStatusCode: 6 }), conn, { now });
    assert.deepEqual([partial.label, partial.tone], ["Partly accepted by state", "warn"]);
    assert.match(partial.detail, /only part.*state code 6/);
    assert.equal(submissionStatus(posted({ status: "mystery" }), conn, { now }).id, "not-submitted");
  });

  it("amended after acceptance is out of date", () => {
    const s = submissionStatus(posted({ status: "accepted", acceptedHash: "h0" }), conn, { now });
    assert.equal(s.id, "out-of-date");
    assert.equal(submissionStatus({ status: "draft", stateSubmission: { status: "accepted" } }, conn, { now }).id, "not-ready");
  });

  it("overdue after the state's deadline unless accepted", () => {
    const old = { postedAt: "2026-11-01T12:00:00Z" };
    const late = submissionStatus(posted({ status: "retrying" }, old), conn, { now });
    assert.deepEqual([late.id, late.underlying], ["overdue", "retrying"]);
    assert.match(late.detail, /14 days/);
    assert.equal(submissionStatus(posted({ status: "accepted", acceptedHash: "h1" }, old), conn, { now }).id, "accepted");
    assert.equal(submissionStatus(posted({ status: "partially-accepted" }, old), conn, { now }).id, "overdue", "a partial import doesn't meet the deadline");
    assert.equal(submissionStatus(posted({ status: "queued" }, { postedAt: "2026-11-28T12:00:00Z" }), { operational: true, deadlineDays: 5 }, { now }).id, "overdue");
  });
});
