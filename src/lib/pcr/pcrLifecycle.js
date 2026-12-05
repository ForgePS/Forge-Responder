/**
 * Where a patient care report stands, and what changed in an amendment (pure; unit tested).
 *
 * Three separate questions, never folded into one label:
 *   - report:     Draft → Posted (locked). Unlocked for amendment → re-posted = Amended. Posted with server NEMSIS
 *                 errors = Needs review.
 *   - qa:         Not reviewed → Returned to the crew / Reviewed (QA reviewers; reviewPcrs).
 *   - submission: state submission, read from the server-written stateSubmission summary. Without an operational
 *                 state connection every report says "Not submitted"; nothing here claims a report was submitted or
 *                 accepted unless the server recorded the state's answer.
 *
 * Amendments: unlocking keeps the posted version as an immutable revision (pcrs/{id}/revisions); re-posting writes
 * the element-level changes (from → to), with the reason and who made them. Each posted version gets a SHA-256 of its
 * NEMSIS content (postedHash) so later changes can be detected.
 */

export const QA_STATUSES = Object.freeze({
  none: { label: "Not reviewed", tone: "muted" },
  returned: { label: "Returned to crew", tone: "warn" },
  reviewed: { label: "QA reviewed", tone: "good" },
});

/** Overdue: a draft older than this. Departments can change it later; 24 hours is a common policy. */
export const OVERDUE_HOURS = 24;

/** @returns {{ id, label, tone, detail }} for the report itself. */
export function reportStatus(report = {}, { now = new Date() } = {}) {
  const posted = report.status === "posted";
  if (!posted) {
    if (report.qa?.status === "returned") return { id: "returned", label: "Returned for correction", tone: "warn", detail: report.qa.note || "" };
    if (report.amendment?.open) return { id: "amending", label: "Amendment in progress", tone: "warn", detail: report.amendment.reason || "" };
    const started = Date.parse(report.createdAt || report.updatedAt || "");
    if (Number.isFinite(started) && now.getTime() - started > OVERDUE_HOURS * 3600_000) return { id: "overdue", label: "Overdue draft", tone: "bad", detail: `Started more than ${OVERDUE_HOURS} hours ago` };
    return { id: "draft", label: "Draft", tone: "muted", detail: "" };
  }
  if (report.nemsisCheck && report.nemsisCheck.ok === false) return { id: "needs-review", label: "Needs review", tone: "bad", detail: "The server NEMSIS check found errors" };
  if (Number(report.amendments) > 0) return { id: "amended", label: "Amended", tone: "good", detail: `${report.amendments} amendment${report.amendments === 1 ? "" : "s"}` };
  return { id: "posted", label: "Posted", tone: "good", detail: "" };
}

export function qaStatus(report = {}) {
  const id = report.qa?.status && QA_STATUSES[report.qa.status] ? report.qa.status : "none";
  return { id, ...QA_STATUSES[id] };
}

/**
 * State submission summary states (report.stateSubmission.status, written only by the server:
 * functions/lib/nemsisSubmissions.js) and the words shown for each.
 */
export const STATE_SUBMISSION_STATUSES = Object.freeze({
  queued: { label: "Queued for state", tone: "muted", detail: "Waiting to be sent to the state" },
  sending: { label: "Sending to state", tone: "muted", detail: "Being sent now" },
  pending: { label: "Waiting on state", tone: "muted", detail: "The state received it and is still processing it" },
  accepted: { label: "Accepted by state", tone: "good", detail: "" },
  "accepted-with-warnings": { label: "Accepted with warnings", tone: "good", detail: "The state accepted it and reported findings to review" },
  "partially-accepted": { label: "Partly accepted by state", tone: "warn", detail: "The state imported only part of it and reported [ERROR] findings. Review them, then amend and re-post the report to resubmit" },
  rejected: { label: "Rejected by state", tone: "bad", detail: "Fix the findings, then amend and re-post the report to resubmit" },
  retrying: { label: "Couldn't reach state", tone: "warn", detail: "FORGE will try again automatically" },
  "needs-attention": { label: "State connection problem", tone: "bad", detail: "An administrator needs to check the state connection" },
  "status-lost": { label: "Resending to state", tone: "warn", detail: "The state lost track of it, so it will be sent again" },
});

/** Days a state allows to submit a run (Mississippi: 14). A state profile can set its own. */
export const DEFAULT_STATE_DEADLINE_DAYS = 14;

const ACCEPTED = new Set(["accepted", "accepted-with-warnings"]);

/**
 * Where a report stands with the state. Nothing here claims a report was sent unless the server recorded it.
 * @param {object} report the PCR document (status, postedAt, postedHash, stateSubmission)
 * @param {{ operational?: boolean, deadlineDays?: number } | null} stateConnection
 */
export function submissionStatus(report = {}, stateConnection = null, { now = new Date() } = {}) {
  if (!stateConnection?.operational) return { id: "not-configured", label: "Not submitted", tone: "muted", detail: "No state submission connection is set up" };
  const s = report.stateSubmission || {};
  if (report.status !== "posted") {
    const detail = ACCEPTED.has(s.status) ? "An earlier version was accepted; re-post the report to send the amendment" : "Post the report first";
    return { id: "not-ready", label: "Not submitted", tone: "muted", detail };
  }

  // Accepted, but the report was amended and re-posted since: the state has an old version.
  if (ACCEPTED.has(s.status) && s.acceptedHash && report.postedHash && s.acceptedHash !== report.postedHash) {
    return { id: "out-of-date", label: "Amended since accepted", tone: "warn", detail: "The state has an earlier version; the amendment will be sent" };
  }

  const known = STATE_SUBMISSION_STATUSES[s.status];
  const base = known ? { id: s.status, ...known } : { id: "not-submitted", label: "Not submitted", tone: "muted", detail: "Not sent to the state yet" };
  if (s.status === "needs-attention" && s.attentionReason === "target-changed") {
    base.label = "State connection changed";
    base.detail = "It went to a different state or environment than the one set up now, so it won't be checked or resent on its own. Check where it belongs, then use Send again now";
  } else if (known && typeof s.lastStatusCode === "number") {
    base.detail = base.detail ? `${base.detail} (state code ${s.lastStatusCode})` : `State code ${s.lastStatusCode}`;
  }
  if (ACCEPTED.has(base.id)) return base;

  const days = Number(stateConnection.deadlineDays) > 0 ? Number(stateConnection.deadlineDays) : DEFAULT_STATE_DEADLINE_DAYS;
  const posted = Date.parse(report.postedAt || "");
  if (Number.isFinite(posted) && now.getTime() - posted > days * 86_400_000) {
    return { id: "overdue", label: "Overdue for state", tone: "bad", detail: `Posted more than ${days} days ago and not accepted yet. ${base.label}.`, underlying: base.id };
  }
  return base;
}

// ---------------------------------------------------------------------------------------------------------------
// Amendment changes
// ---------------------------------------------------------------------------------------------------------------

const ELEMENT = /^e[A-Za-z]+\.\d{2,3}$/;

/** Every leaf in a NEMSIS document, path → JSON text. Paths are dotted keys with [n] for array entries. */
export function flattenLeaves(value, path = "", out = new Map()) {
  if (Array.isArray(value)) {
    value.forEach((entry, i) => flattenLeaves(entry, `${path}[${i}]`, out));
    return out;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    // A leaf stored as { value, NV, PN, attrs } (schema.js readLeaf) is one value, not a group.
    if (keys.length && keys.every((k) => k === "value" || k === "NV" || k === "PN" || k === "attrs")) {
      out.set(path, canonicalJson(value));
      return out;
    }
    for (const key of keys) flattenLeaves(value[key], path ? `${path}.${key}` : key, out);
    return out;
  }
  if (value !== undefined && value !== null && value !== "") out.set(path, JSON.stringify(value));
  return out;
}

/** The NEMSIS element a leaf path belongs to ("eVitals.VitalGroup[1].eVitals.06" → "eVitals.06"). */
export function elementOfPath(path) {
  const parts = String(path).replace(/\[\d+\]/g, "").split(".");
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const el = `${parts[i - 1]}.${parts[i]}`;
    if (ELEMENT.test(el)) return el;
  }
  return "";
}

/**
 * Element-level changes between two versions of a report: [{ path, element, from, to }] (from/to are the stored
 * leaf as JSON text, "" when absent). Signature images are compared, not copied, to keep amendment records small.
 */
export function diffPcr(before, after) {
  const a = flattenLeaves(before || {});
  const b = flattenLeaves(after || {});
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  const changes = [];
  for (const path of paths) {
    const from = a.get(path) ?? "";
    const to = b.get(path) ?? "";
    if (from === to) continue;
    const element = elementOfPath(path);
    const big = (s) => s.length > 400;
    changes.push({ path, element, from: big(from) ? "[file changed]" : from, to: big(to) ? "[file changed]" : to });
  }
  return changes;
}

/** Stable JSON (sorted keys) so the same content always hashes the same. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** SHA-256 hex of the NEMSIS content (Web Crypto; browsers and Node 20+). */
export async function contentHash(nemsis) {
  const bytes = new TextEncoder().encode(canonicalJson(nemsis || {}));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Does a posted report still match the hash taken when it was posted? null when there's no hash to compare. */
export async function verifyPosted(report) {
  if (!report?.postedHash) return null;
  return (await contentHash(report.nemsis || {})) === report.postedHash;
}

/** A leaf's JSON text as words for the amendment view. */
export function leafWords(json, label = (code) => code) {
  if (!json) return "—";
  if (json === "[file changed]") return json;
  try {
    const v = JSON.parse(json);
    if (v && typeof v === "object") {
      if (v.NV) return `Not recorded (${v.NV})`;
      if (v.PN) return `Pertinent negative (${v.PN})`;
      return label(String(v.value ?? ""));
    }
    return label(String(v));
  } catch {
    return json;
  }
}
