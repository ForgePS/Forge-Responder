import { useEffect, useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { submissionStatus } from "../../lib/pcr/pcrLifecycle.js";
import { loadSubmissionHistory, pcrStateAction } from "../../lib/nemsisStateService.js";

const tone = (t) => (t === "good" ? "nr-status-done" : t === "bad" ? "nr-status-returned" : t === "warn" ? "nr-status-review" : "nr-status-draft");

function when(value) {
  const d = new Date(value || "");
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
}

/**
 * A posted report's state submission: where it stands, each attempt with the state's code in plain words, and
 * "Send now" / "Check status" for members who may export reports. The state's detailed findings stay on the
 * attempt records (they can quote patient data); this shows counts.
 */
export default function PcrStateSubmissionPanel({ report: given, departmentId, stateConnection, canExport, onMessage, onError }) {
  const [history, setHistory] = useState(null);
  const [busy, setBusy] = useState("");
  // The editor holds its own copy of the report; show the result of "Send now" / "Check status" straight away.
  const [latest, setLatest] = useState(null);
  const report = latest ? { ...given, stateSubmission: { ...(given.stateSubmission || {}), ...latest } } : given;
  const status = submissionStatus(report, stateConnection);
  const configured = Boolean(stateConnection?.configured);
  const lastAt = report.stateSubmission?.lastAt || "";

  useEffect(() => {
    let live = true;
    if (!configured && !report.stateSubmission) return undefined;
    loadSubmissionHistory(departmentId, report.id).then((rows) => live && setHistory(rows)).catch(() => live && setHistory([]));
    return () => { live = false; };
  }, [departmentId, report.id, configured, lastAt, report.stateSubmission]);

  if (!configured && !report.stateSubmission) return null;

  async function act(action) {
    setBusy(action);
    try {
      const result = await pcrStateAction(departmentId, report.id, action);
      setLatest(result);
      onMessage?.(action === "send" ? `Sent to the state: ${result.status.replace(/-/g, " ")}.` : `State status: ${result.status.replace(/-/g, " ")}.`);
    } catch (error) {
      onError?.(error.message);
    } finally {
      setBusy("");
    }
  }

  const s = report.stateSubmission || {};
  const operational = Boolean(stateConnection?.operational);
  const canSend = canExport && operational && report.status === "posted" && report.nemsisCheck?.ok !== false && s.status !== "sending";
  const canCheck = canExport && operational && s.status === "pending";

  return (
    <section className="pcr-review-section pcr-state-submission">
      <h3>State submission</h3>
      <p>
        <span className={`nr-status ${tone(status.tone)}`}>{status.label}</span> <span className="nr-muted">{status.detail}</span>
      </p>
      {stateConnection?.queuePaused ? <p className="auth-error">{stateConnection.pausedReason || "Sending to the state is paused."}</p> : null}
      {canSend || canCheck ? (
        <div className="pcr-review-actions">
          {canSend ? (
            <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => act("send")}>
              {busy === "send" ? <Loader2 size={14} className="spin" /> : <Send size={14} />} {s.status ? "Send again now" : "Send now"}
            </button>
          ) : null}
          {canCheck ? (
            <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => act("check")}>
              {busy === "check" ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} Check status
            </button>
          ) : null}
        </div>
      ) : null}
      {history === null ? null : history.length ? (
        <ol className="pcr-state-history">
          {history.map((row) => (
            <li key={row.id}>
              <strong>{row.operation === "RetrieveStatus" ? "Status check" : `Sent (attempt ${row.attempt})`}</strong>{" "}
              <span className="nr-muted">{when(row.at)} · {row.environment === "production" ? "production" : "onboarding (test)"}{row.trigger === "manual" ? " · by hand" : ""}</span>
              <div>
                {row.statusCode !== null && row.statusCode !== undefined ? `State code ${row.statusCode}: ` : ""}{row.meaning || row.statusClass}
                {row.counts && (row.counts.fatal || row.counts.error || row.counts.warning || row.counts.xmlErrors) ? (
                  <span className="nr-muted">
                    {" "}({[
                      row.counts.xmlErrors ? `${row.counts.xmlErrors} XML` : "",
                      row.counts.fatal ? `${row.counts.fatal} fatal` : "",
                      row.counts.error ? `${row.counts.error} error` : "",
                      row.counts.warning ? `${row.counts.warning} warning` : "",
                    ].filter(Boolean).join(", ")} finding{row.counts.fatal + row.counts.error + row.counts.warning + row.counts.xmlErrors === 1 ? "" : "s"})
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      ) : <p className="nr-muted">Not sent to the state yet.</p>}
    </section>
  );
}
