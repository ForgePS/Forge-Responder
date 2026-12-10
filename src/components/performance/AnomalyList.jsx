/**
 * Response time flags (responsePerfAnomalies): unusual times, impossible or missing
 * timestamps and units slipping over recent weeks. Managers mark them reviewed or dismiss
 * them with a reason; anyone who can view can ask for an AI explanation (a draft).
 */
import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, RotateCcw, Sparkles, XCircle } from "lucide-react";
import { SEGMENTS } from "../../lib/performance/index.js";
import { explainAnomaly, reviewAnomaly } from "../../lib/performance/performanceService.js";
import { callableErrorMessage } from "../../lib/parity/callable.js";
import { ErrorNote, SelectFilter, TrendLine, fmt } from "./PerfUi.jsx";

const KIND_LABELS = {
  outlier: "Unusual time",
  timestamp: "Time that can't be right",
  missing: "Missing time",
  drift: "Slipping over recent weeks",
};
const STATUS_LABELS = { open: "Open", reviewed: "Reviewed", dismissed: "Dismissed", resolved: "Resolved" };
const SEVERITY_TONE = { high: "is-bad", medium: "is-warn", low: "is-muted" };

export const anomalyExportRows = (flags) => flags.map((f) => ({
  Date: f.date,
  Kind: KIND_LABELS[f.kind] || f.kind,
  Severity: f.severity,
  Status: STATUS_LABELS[f.status] || f.status,
  Report: f.reportNumber || "",
  Station: f.station || "",
  Unit: f.unit || "",
  Segment: SEGMENTS[f.segment]?.label || "",
  "What we found": f.reason,
  "Review note": f.note || "",
  "Reviewed by": f.reviewedByName || "",
}));

function Explanation({ explanation }) {
  if (!explanation) return null;
  return (
    <div className="perf-ai">
      <strong>AI explanation (draft, check it yourself)</strong>
      <p>{explanation.summary}</p>
      {explanation.dataProblemLikely ? <p><strong>This looks more like a recording problem than a slow response.</strong></p> : null}
      {explanation.likelyCauses?.length ? (
        <>
          <span>Likely causes</span>
          <ul>{explanation.likelyCauses.map((c, i) => <li key={i}><strong>{c.cause}</strong> {c.why}</li>)}</ul>
        </>
      ) : null}
      {explanation.whatToCheck?.length ? (
        <>
          <span>What to check</span>
          <ul>{explanation.whatToCheck.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </>
      ) : null}
      <small>Written by {explanation.model || "an AI model"} for {explanation.generatedByName || "a member"} on {String(explanation.generatedAt || "").slice(0, 10)}.</small>
    </div>
  );
}

function FlagCard({ flag, departmentId, canManage, onOpenIncident }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [dismissing, setDismissing] = useState(false);

  const run = async (key, fn) => {
    setBusy(key);
    setError("");
    try {
      await fn();
      setDismissing(false);
      setNote("");
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setBusy("");
    }
  };

  const series = flag.kind === "drift" && Array.isArray(flag.series)
    ? flag.series.map((p) => ({ key: p.week, label: p.week.slice(5), value: p.p90, count: p.count }))
    : null;

  return (
    <article className="perf-flag">
      <header>
        <h4>
          <AlertTriangle size={14} aria-hidden="true" /> {KIND_LABELS[flag.kind] || flag.kind}
          {flag.unit ? ` · ${flag.unit}` : flag.station ? ` · ${flag.station}` : ""}
          {flag.segment ? ` · ${SEGMENTS[flag.segment]?.label || flag.segment}` : ""}
        </h4>
        <span>
          <span className={`perf-pill ${SEVERITY_TONE[flag.severity] || ""}`}>{flag.severity}</span>{" "}
          <span className="perf-pill">{STATUS_LABELS[flag.status] || flag.status}</span>
        </span>
      </header>
      <p>
        {flag.date}{Number.isFinite(flag.hour) ? `, ${String(flag.hour).padStart(2, "0")}:00` : ""}
        {flag.reportNumber ? <> · report{" "}
          {onOpenIncident && flag.incidentId ? <button type="button" className="link-button" onClick={() => onOpenIncident(flag.incidentId)}>{flag.reportNumber}</button> : flag.reportNumber}
        </> : null}
      </p>
      <p>{flag.reason}</p>
      {series ? <TrendLine points={series} label="Rolling 90th percentile by week" /> : null}
      {flag.note ? <p className="occupancy-muted">Note: {flag.note} {flag.reviewedByName ? `(${flag.reviewedByName}, ${String(flag.reviewedAt).slice(0, 10)})` : ""}</p> : null}
      {flag.status === "resolved" && flag.resolvedReason ? <p className="occupancy-muted">{flag.resolvedReason}</p> : null}
      <Explanation explanation={flag.explanation} />
      <ErrorNote>{error}</ErrorNote>
      {dismissing ? (
        <label className="perf-field">
          <span>Why dismiss it? (kept with the flag)</span>
          <textarea value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        </label>
      ) : null}
      <div className="perf-flag-actions">
        {canManage && flag.status === "open" && !dismissing ? (
          <>
            <button type="button" className="secondary-button" disabled={!!busy} onClick={() => run("review", () => reviewAnomaly(departmentId, flag.id, "reviewed", note))}>
              <CheckCircle2 size={14} /> Mark reviewed
            </button>
            <button type="button" className="secondary-button" disabled={!!busy} onClick={() => setDismissing(true)}>
              <XCircle size={14} /> Dismiss
            </button>
          </>
        ) : null}
        {dismissing ? (
          <>
            <button type="button" className="primary-button" disabled={!!busy || !note.trim()} onClick={() => run("dismiss", () => reviewAnomaly(departmentId, flag.id, "dismissed", note))}>Dismiss flag</button>
            <button type="button" className="secondary-button" onClick={() => setDismissing(false)}>Cancel</button>
          </>
        ) : null}
        {canManage && (flag.status === "reviewed" || flag.status === "dismissed") ? (
          <button type="button" className="secondary-button" disabled={!!busy} onClick={() => run("reopen", () => reviewAnomaly(departmentId, flag.id, "open"))}>
            <RotateCcw size={14} /> Reopen
          </button>
        ) : null}
        <button type="button" className="secondary-button" disabled={!!busy} onClick={() => run("explain", () => explainAnomaly(departmentId, flag.id))}>
          <Sparkles size={14} /> {busy === "explain" ? "Asking…" : flag.explanation ? "Explain again" : "Explain with AI"}
        </button>
      </div>
    </article>
  );
}

export default function AnomalyList({ flags = [], departmentId, canManage, onOpenIncident, error }) {
  const [status, setStatus] = useState("open");
  const [kind, setKind] = useState("");
  const [shown, setShown] = useState(50);
  const list = useMemo(() => flags.filter((f) => (!status || f.status === status) && (!kind || f.kind === kind)), [flags, status, kind]);
  const counts = useMemo(() => {
    const c = {};
    for (const f of flags) c[f.status] = (c[f.status] || 0) + 1;
    return c;
  }, [flags]);
  return (
    <div>
      <p className="perf-note">
        Flags compare each time with your department's own usual times for the same segment, station and time of day.
        A flag is a prompt to look, not a finding. Flags close by themselves when the times are corrected.
      </p>
      <div className="perf-filters">
        <SelectFilter label="Status" value={status} onChange={setStatus} allLabel={`All (${flags.length})`}
          options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label: `${label} (${counts[value] || 0})` }))} />
        <SelectFilter label="Kind" value={kind} onChange={setKind} options={Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label }))} />
      </div>
      <ErrorNote>{error}</ErrorNote>
      {!list.length ? <p className="perf-empty">No flags here.</p> : null}
      {list.slice(0, shown).map((flag) => (
        <FlagCard key={flag.id} flag={flag} departmentId={departmentId} canManage={canManage} onOpenIncident={onOpenIncident} />
      ))}
      {list.length > shown ? <button type="button" className="secondary-button" onClick={() => setShown(shown + 50)}>Show more ({list.length - shown} left)</button> : null}
    </div>
  );
}
