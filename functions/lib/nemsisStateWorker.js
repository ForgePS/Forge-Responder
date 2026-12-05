/**
 * State NEMSIS submission worker (server only).
 *
 *   - queuePatch():   on post, a checked report on an operational connection is marked "queued".
 *   - runWorker():    scheduled; for each operational department, sends queued reports (one EMSDataSet per report,
 *                     because the state accepts or rejects a file as a whole), polls reports the state is still
 *                     processing, and sends the agency's DEMDataSet when it's queued.
 *   - sendNow() / checkNow(): the department's "Send now" and "Check status" buttons.
 *
 * A transaction-held lease ("sending" + leaseUntil) makes sure two runs never send the same report. Network and
 * state server problems retry with backoff (nemsisWsStatus.retryDelayMs); bad credentials pause the department's
 * queue until the connection is tested again; data rejections wait for an amendment.
 *
 * PHI: reports and the state's findings are never logged. Logs and audit lines carry codes, counts and ids only.
 */
const core = require("./nemsis/generated/nemsisCore.cjs");
const { agencyFromSettings } = require("./nemsis/pcrCheck");
const { NemsisWsError } = require("./nemsisWsClient");
const subs = require("./nemsisSubmissions");
const store = require("./nemsisStateStore");

const LEASE_MS = 10 * 60_000;
const POLL_AFTER_MS = 2 * 60_000;
const MAX_SENDS_PER_RUN = 25;
const MAX_POLLS_PER_RUN = 50;
const SENDABLE = ["queued", "retrying", "status-lost", "sending"];

const pcrRef = (db, departmentId, pcrId) => db.doc(`departments/${departmentId}/pcrs/${pcrId}`);
const iso = (d) => d.toISOString();

function audit(db, departmentId, action, recordId, summary) {
  return db.collection(`departments/${departmentId}/auditLogs`).add({
    action,
    module: "EMS",
    recordId,
    summary,
    actorUid: "system",
    actorName: "FORGE state submission",
    created_at: new Date().toISOString(),
  }).catch(() => undefined);
}

/** On post: the stateSubmission patch for a report that should be queued, or null. */
function queuePatch(report, connection, { now = new Date() } = {}) {
  if (!connection?.operational || connection.queuePaused) return null;
  if (!subs.shouldQueue(report)) return null;
  return { stateSubmission: subs.queuedSummary(report.stateSubmission, { now }) };
}

/** Can this report be taken for sending right now? */
function claimable(report, now) {
  if (report?.status !== "posted" || !report.postedHash) return false;
  if (report.nemsisCheck && report.nemsisCheck.ok === false) return false;
  const s = report.stateSubmission || {};
  const t = now.getTime();
  if (s.status === "queued" || s.status === "status-lost") return true;
  if (s.status === "retrying") return !s.nextAttemptAt || Date.parse(s.nextAttemptAt) <= t;
  if (s.status === "sending") return !s.leaseUntil || Date.parse(s.leaseUntil) <= t; // a crashed run's lease ran out
  return false;
}

/**
 * Would this report re-use an earlier send (its request handle, or a resend of the same version) after the
 * department pointed the connection at another state or environment? Those wait for an administrator.
 * A version that's simply queued goes to whatever the connection points to now.
 */
function heldByTargetChange(report, target) {
  const s = report?.stateSubmission || {};
  if (!s.status || s.status === "queued") return false;
  if (s.status !== "pending" && s.submittedHash !== report.postedHash) return false;
  return subs.targetChanged(s, target);
}

/** Mark a report held after a target change (if it still is). Returns the summary, or null. */
async function holdForTarget(db, departmentId, pcrId, target, { now = new Date() } = {}) {
  const ref = pcrRef(db, departmentId, pcrId);
  const summary = await db.runTransaction(async (tx) => {
    const report = (await tx.get(ref)).data();
    if (!report || !heldByTargetChange(report, target)) return null;
    const s = report.stateSubmission || {};
    if (s.status === "sending" && s.leaseUntil && Date.parse(s.leaseUntil) > now.getTime()) return null;
    const next = subs.targetChangedSummary(s, target, { now });
    tx.set(ref, { stateSubmission: next }, { merge: true });
    return next;
  });
  if (summary) {
    await audit(db, departmentId, "pcr.state-held", pcrId, `Not checked or resent: sent to state ${summary.submittedTo?.stateCode} (${summary.submittedTo?.environment}); the connection's target has changed since (now ${target.stateCode} ${target.environment})`);
  }
  return summary;
}

/** Take the lease on a report. Returns the report as it was, or null when someone else has it. */
async function claim(db, departmentId, pcrId, { now = new Date(), force = false } = {}) {
  const ref = pcrRef(db, departmentId, pcrId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const report = snap.data();
    if (!report) return null;
    const s = report.stateSubmission || {};
    const leased = s.status === "sending" && s.leaseUntil && Date.parse(s.leaseUntil) > now.getTime();
    if (force ? (report.status !== "posted" || !report.postedHash || leased) : !claimable(report, now)) return null;
    tx.set(ref, { stateSubmission: { ...s, status: "sending", leaseUntil: iso(new Date(now.getTime() + LEASE_MS)), sendingSince: iso(now) } }, { merge: true });
    return report;
  });
}

function attemptId(now, attempt) {
  return `${iso(now).replace(/[-:.]/g, "")}-${attempt}`;
}

/** Store the record and the new summary. Returns the summary. */
async function recordResult(db, departmentId, pcrId, record, previous) {
  const ref = pcrRef(db, departmentId, pcrId);
  const summary = subs.applyRecord(previous, record);
  const batch = db.batch();
  batch.set(ref.collection("submissions").doc(attemptId(new Date(record.at), record.attempt)), record);
  batch.set(ref, { stateSubmission: { ...summary, leaseUntil: "", sendingSince: "" } }, { merge: true });
  await batch.commit();
  return summary;
}

async function emsXml(db, departmentId, report) {
  const settings = (await db.doc(`departments/${departmentId}/settings/ems`).get()).data() || {};
  const nemsis = { ...(report.nemsis || {}), attrs: { ...(report.nemsis?.attrs || {}), UUID: report.nemsis?.attrs?.UUID || report.uuid } };
  return core.pcrXml(core.nemsisSchema, { agency: agencyFromSettings(settings), pcr: nemsis });
}

/**
 * Send one claimed report. Returns { summary, record }.
 * @param {{ client, profile, connection }} ctx from nemsisStateStore.connectionClient
 */
async function sendClaimed(db, departmentId, pcrId, report, ctx, { now = new Date(), trigger = "worker", byUid = "" } = {}) {
  const previous = report.stateSubmission || {};
  const attempt = (previous.submittedHash === report.postedHash ? Number(previous.attempts) || 0 : 0) + 1;
  let result = null;
  let error = null;
  try {
    const xml = await emsXml(db, departmentId, report);
    result = await ctx.client.submitData({
      payloadXml: xml,
      requestDataSchema: 61,
      schemaVersion: ctx.profile.version.schemaVersion,
      limitKb: ctx.connection.limitKb || null,
      additionalInfo: "",
    });
  } catch (e) {
    error = e instanceof NemsisWsError ? e : { code: "build-failed", retry: false };
    if (!(e instanceof NemsisWsError)) console.error("nemsis-state build failed", departmentId, pcrId, e?.code || e?.name || "");
  }
  const record = subs.submissionRecord({
    operation: "SubmitData",
    pcr: report,
    result,
    error,
    attempt,
    environment: ctx.connection.environment,
    stateCode: ctx.connection.stateCode, targetKey: ctx.target?.key,
    schemaVersion: ctx.profile.version.schemaVersion,
    requestDataSchema: 61,
    trigger,
    byUid,
    now,
  });
  const summary = await recordResult(db, departmentId, pcrId, record, previous);
  await audit(db, departmentId, "pcr.state-submit", pcrId, subs.auditSummary(record, report.number || ""));
  return { summary, record };
}

/** Ask the state about a report it was still processing. */
async function pollReport(db, departmentId, pcrId, ctx, { now = new Date(), trigger = "worker", byUid = "" } = {}) {
  const snap = await pcrRef(db, departmentId, pcrId).get();
  const report = snap.data();
  const previous = report?.stateSubmission || {};
  if (previous.status !== "pending") return null;
  // The handle belongs to the destination the report went to. Never ask another endpoint about it. (Checked
  // first, so a summary with no handle and no known destination is held too.)
  if (heldByTargetChange(report, ctx.target)) return (await holdForTarget(db, departmentId, pcrId, ctx.target, { now })) || previous;
  if (!previous.requestHandle) {
    // "Pending" with no handle to ask about can never be checked: hand it to a person instead of waiting forever.
    // Only while it's still that same pending send: a re-post in the meantime queues the amendment, which wins.
    const ref = pcrRef(db, departmentId, pcrId);
    const next = await db.runTransaction(async (tx) => {
      const s = (await tx.get(ref)).data()?.stateSubmission || {};
      if (s.status !== "pending" || s.requestHandle || s.submittedHash !== previous.submittedHash) return null;
      const held = {
        ...s,
        status: "needs-attention",
        attentionReason: "no-handle",
        attentionDetail: "The state said it was processing this report but gave no request handle to check on. Ask the state, or use Send again now.",
        lastAt: iso(now),
      };
      tx.set(ref, { stateSubmission: held }, { merge: true });
      return held;
    });
    if (!next) return (await ref.get()).data()?.stateSubmission || null;
    await audit(db, departmentId, "pcr.state-held", pcrId, "Not checked: the state gave no request handle for this submission");
    return next;
  }
  let result = null;
  let error = null;
  try {
    result = await ctx.client.retrieveStatus({ requestHandle: previous.requestHandle });
  } catch (e) {
    error = e instanceof NemsisWsError ? e : { code: "error", retry: true };
  }
  if (error?.retry) {
    // The state couldn't be reached: keep waiting on the same handle and ask again next run.
    return previous;
  }
  const record = subs.submissionRecord({
    operation: "RetrieveStatus",
    pcr: { postedHash: previous.submittedHash || report.postedHash, amendments: report.amendments },
    result,
    error,
    attempt: Number(previous.attempts) || 1,
    environment: ctx.connection.environment,
    stateCode: ctx.connection.stateCode, targetKey: ctx.target?.key,
    schemaVersion: ctx.profile.version.schemaVersion,
    requestHandle: previous.requestHandle,
    trigger,
    byUid,
    now,
  });
  const summary = await recordResult(db, departmentId, pcrId, record, previous);
  if (summary.status !== "pending") await audit(db, departmentId, "pcr.state-status", pcrId, subs.auditSummary(record, report.number || ""));
  return summary;
}

/** What to do with the department after a result: pause on bad credentials, alert on repeated failures. */
async function afterResult(db, departmentId, summary, record, ctx) {
  if (record.statusClass === "credential-error") {
    await store.updateConnection(db, departmentId, {
      queuePaused: true,
      pausedReason: "The state rejected the saved credentials. Sending is paused until the connection is tested again.",
      status: "bad_credentials",
      statusMessage: "The state rejected the user name or password.",
      lastStatusCode: record.statusCode,
      alert: { at: record.at, message: "State credentials were rejected; sending is paused." },
    }, { deadlineDays: ctx.profile.version.deadlineDays });
    await audit(db, departmentId, "nemsis-state.connection-paused", "nemsis-state", `State rejected the credentials (code ${record.statusCode}); sending paused`);
    return "stop";
  }
  if (subs.needsAlert(summary)) {
    const message = summary.status === "needs-attention"
      ? `The state answered code ${record.statusCode ?? record.errorCode}; a report needs an administrator.`
      : `FORGE couldn't reach the state ${summary.failures} times in a row.`;
    await store.updateConnection(db, departmentId, { alert: { at: record.at, message } }, { deadlineDays: ctx.profile.version.deadlineDays });
    await audit(db, departmentId, "nemsis-state.alert", "nemsis-state", message);
  }
  return "continue";
}

// ---------------------------------------------------------------------------------------------------------------
// DEMDataSet (the agency's own data: schema 62)
// ---------------------------------------------------------------------------------------------------------------

/**
 * The agency's DEMDataSet. A full DEM record (settings/emsDem.report, NEMSIS DEM JSON) is used when an admin has
 * entered one; otherwise the agency fields from settings/ems. (The full DEM editor is compliance phase S4.)
 */
async function demXml(db, departmentId, now) {
  const [dem, ems] = await Promise.all([
    db.doc(`departments/${departmentId}/settings/emsDem`).get(),
    db.doc(`departments/${departmentId}/settings/ems`).get(),
  ]);
  const settings = ems.data() || {};
  const report = dem.data()?.report || {
    dAgency: {
      "dAgency.01": String(settings.stateAgencyId || ""),
      "dAgency.02": String(settings.agencyNumber || ""),
      "dAgency.03": String(settings.agencyName || ""),
      "dAgency.04": String(settings.state || ""),
    },
  };
  return core.buildDemDataSetXml(core.nemsisSchema, { report, timeStamp: iso(now) });
}

async function sendDem(db, departmentId, ctx, { now = new Date(), trigger = "worker" } = {}) {
  const prev = ctx.connection.demStatus || {};
  let result = null;
  let error = null;
  try {
    result = await ctx.client.submitData({
      payloadXml: await demXml(db, departmentId, now),
      requestDataSchema: 62,
      schemaVersion: ctx.profile.version.schemaVersion,
      limitKb: ctx.connection.limitKb || null,
    });
  } catch (e) {
    error = e instanceof NemsisWsError ? e : { code: "build-failed", retry: false };
  }
  const attempt = (Number(prev.attempts) || 0) + 1;
  const record = subs.submissionRecord({
    operation: "SubmitData", pcr: {}, result, error, attempt, environment: ctx.connection.environment,
    stateCode: ctx.connection.stateCode, targetKey: ctx.target?.key, schemaVersion: ctx.profile.version.schemaVersion, requestDataSchema: 62, trigger, now,
  });
  return storeDem(db, departmentId, ctx, prev, record, attempt);
}

async function pollDem(db, departmentId, ctx, { now = new Date() } = {}) {
  const prev = ctx.connection.demStatus || {};
  let result;
  try {
    result = await ctx.client.retrieveStatus({ requestHandle: prev.requestHandle });
  } catch (e) {
    return prev;
  }
  const record = subs.submissionRecord({
    operation: "RetrieveStatus", pcr: {}, result, attempt: Number(prev.attempts) || 1, environment: ctx.connection.environment,
    stateCode: ctx.connection.stateCode, targetKey: ctx.target?.key, schemaVersion: ctx.profile.version.schemaVersion, requestDataSchema: 62,
    requestHandle: prev.requestHandle, trigger: "worker", now,
  });
  return storeDem(db, departmentId, ctx, prev, record, Number(prev.attempts) || 1);
}

async function storeDem(db, departmentId, ctx, prev, record, attempts) {
  const summary = subs.applyRecord({ ...prev, submittedHash: "", acceptedHash: "" }, record);
  // DEM records sit under the connection, which browsers can't read: they hold no patient data, but personnel
  // details can appear in the state's findings.
  await db.collection(`departments/${departmentId}/integrations/nemsisState/demSubmissions`).doc(attemptId(new Date(record.at), attempts)).set(record);
  const demStatus = {
    status: summary.status === "status-lost" ? "queued" : summary.status,
    lastStatusCode: record.statusCode,
    lastStatusClass: record.statusClass,
    at: record.at,
    requestHandle: summary.requestHandle || "",
    targetKey: record.targetKey || "",
    attempts,
    nextAttemptAt: summary.nextAttemptAt || "",
    counts: record.counts,
  };
  await store.updateConnection(db, departmentId, { demStatus }, { deadlineDays: ctx.profile.version.deadlineDays });
  await audit(db, departmentId, "nemsis-state.dem-submit", "nemsis-state", `Agency DEMDataSet: ${record.statusClass} (${record.statusCode ?? record.errorCode})`);
  ctx.connection = { ...ctx.connection, demStatus };
  return demStatus;
}

// ---------------------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------------------

/** One department's run. Returns counts for the log. */
async function runDepartment(db, bucket, departmentId, { secrets, clientFactory, now = new Date() } = {}) {
  const counts = { sent: 0, polled: 0, held: 0, dem: "", skipped: "" };
  const connection = await store.loadConnection(db, departmentId);
  if (!connection?.operational) return { ...counts, skipped: "off" };
  if (connection.queuePaused) return { ...counts, skipped: "paused" };
  const ctx = await store.connectionClient(db, bucket, departmentId, { secrets, clientFactory, connection });

  const pcrs = db.collection(`departments/${departmentId}/pcrs`);
  const candidates = await pcrs.where("stateSubmission.status", "in", SENDABLE).limit(MAX_SENDS_PER_RUN * 2).get();
  for (const doc of candidates.docs) {
    if (counts.sent >= MAX_SENDS_PER_RUN) break;
    if (!claimable(doc.data(), now)) continue;
    if (heldByTargetChange(doc.data(), ctx.target)) {
      if (await holdForTarget(db, departmentId, doc.id, ctx.target, { now })) counts.held += 1;
      continue;
    }
    const report = await claim(db, departmentId, doc.id, { now });
    if (!report) continue;
    const { summary, record } = await sendClaimed(db, departmentId, doc.id, report, ctx, { now });
    counts.sent += 1;
    if ((await afterResult(db, departmentId, summary, record, ctx)) === "stop") return { ...counts, skipped: "paused" };
  }

  const pending = await pcrs.where("stateSubmission.status", "==", "pending").limit(MAX_POLLS_PER_RUN).get();
  for (const doc of pending.docs) {
    const s = doc.data().stateSubmission || {};
    if (s.lastAt && now.getTime() - Date.parse(s.lastAt) < POLL_AFTER_MS) continue;
    const summary = await pollReport(db, departmentId, doc.id, ctx, { now });
    if (summary?.attentionReason === "target-changed" || summary?.attentionReason === "no-handle") {
      counts.held += 1;
      continue;
    }
    counts.polled += 1;
    if (summary && summary.lastStatusClass === "credential-error") {
      await afterResult(db, departmentId, summary, { statusClass: "credential-error", statusCode: summary.lastStatusCode, at: iso(now) }, ctx);
      return { ...counts, skipped: "paused" };
    }
  }

  let dem = ctx.connection.demStatus || {};
  if (dem.status === "pending" && dem.targetKey !== ctx.target.key) {
    // The agency's own data belongs with the current target too: send it there again instead of asking the new
    // address about the old request (also when the old request has no fingerprint, so its destination is unknown).
    dem = { ...dem, status: "queued", requestHandle: "" };
    await store.updateConnection(db, departmentId, { demStatus: dem }, { deadlineDays: ctx.profile.version.deadlineDays });
    ctx.connection = { ...ctx.connection, demStatus: dem };
  }
  const demDue = dem.status === "queued" || dem.status === "status-lost"
    || (dem.status === "retrying" && (!dem.nextAttemptAt || Date.parse(dem.nextAttemptAt) <= now.getTime()));
  if (demDue) counts.dem = (await sendDem(db, departmentId, ctx, { now })).status;
  else if (dem.status === "pending" && dem.requestHandle && now.getTime() - Date.parse(dem.at || 0) >= POLL_AFTER_MS) counts.dem = (await pollDem(db, departmentId, ctx, { now })).status;
  return counts;
}

/** Every operational department. One department's failure never stops the others. */
async function runWorker(db, bucket, { secrets, clientFactory, now = new Date() } = {}) {
  const list = await db.collection("platformNemsisConnections").where("operational", "==", true).get();
  const results = {};
  for (const doc of list.docs) {
    if (doc.data().queuePaused) {
      results[doc.id] = { skipped: "paused" };
      continue;
    }
    try {
      results[doc.id] = await runDepartment(db, bucket, doc.id, { secrets, clientFactory, now });
    } catch (error) {
      results[doc.id] = { error: error?.code || error?.name || "error" };
      console.error("nemsis-state worker failed", doc.id, error?.code || error?.name || "");
    }
  }
  return results;
}

/**
 * "Send now" / "Resend": send this report immediately, whatever its queue state (posted and checked only). This is
 * also how a report held after a target change goes out: a person chose to send it to the current connection.
 */
async function sendNow(db, bucket, departmentId, pcrId, { secrets, clientFactory, byUid = "", now = new Date() } = {}) {
  const connection = await store.loadConnection(db, departmentId);
  if (!connection?.operational) throw new store.StateConnectionError("State submission isn't turned on for this department.", "not-operational");
  if (connection.queuePaused) throw new store.StateConnectionError(connection.pausedReason || "Sending to the state is paused.", "paused");
  const current = (await pcrRef(db, departmentId, pcrId).get()).data();
  if (!current) throw new store.StateConnectionError("That report isn't available.", "not-found");
  if (current.status !== "posted") throw new store.StateConnectionError("Post the report before sending it to the state.", "not-posted");
  if (current.nemsisCheck?.ok === false) throw new store.StateConnectionError("The server NEMSIS check found errors. Fix them and re-post the report first.", "check-failed");
  const ctx = await store.connectionClient(db, bucket, departmentId, { secrets, clientFactory, connection });
  const report = await claim(db, departmentId, pcrId, { now, force: true });
  if (!report) throw new store.StateConnectionError("The report is being sent right now.", "busy");
  const { summary, record } = await sendClaimed(db, departmentId, pcrId, report, ctx, { now, trigger: "manual", byUid });
  await afterResult(db, departmentId, summary, record, ctx);
  return summary;
}

/** "Check status": ask the state about a report it's still processing. */
async function checkNow(db, bucket, departmentId, pcrId, { secrets, clientFactory, byUid = "", now = new Date() } = {}) {
  const ctx = await store.connectionClient(db, bucket, departmentId, { secrets, clientFactory });
  const summary = await pollReport(db, departmentId, pcrId, ctx, { now, trigger: "manual", byUid });
  if (!summary) throw new store.StateConnectionError("The state isn't processing this report; there's nothing to check.", "not-pending");
  return summary;
}

module.exports = {
  LEASE_MS,
  queuePatch,
  claimable,
  heldByTargetChange,
  claim,
  sendClaimed,
  pollReport,
  sendDem,
  runDepartment,
  runWorker,
  sendNow,
  checkNow,
};
