import { useState } from "react";
import { FileText, Paperclip, Trash2 } from "lucide-react";
import { Badge } from "../shell/ui.jsx";
import { DUE_LABELS, EXPOSURE_STATUSES, HEALTH_RECORD_STATUSES, formatDate } from "../../lib/exposures/exposureLogic.js";
import { describeError, openDocument } from "../../lib/exposures/exposureService.js";

/** Run a callable action with saving/error state; onDone gets the message. */
export function useAction(onDone) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function run(fn, message) {
    setSaving(true);
    setError("");
    try {
      const result = await fn();
      onDone?.(typeof message === "function" ? message(result) : message, result);
      return result;
    } catch (e) {
      setError(describeError(e) || e?.message || "Something went wrong. Try again.");
      return null;
    } finally {
      setSaving(false);
    }
  }
  return { error, saving, run, setError };
}

const STATUS_TONES = { reported: "warning", reviewed: "info", closed: "success", voided: "neutral" };
export function ExposureStatusBadge({ status }) {
  return <Badge tone={STATUS_TONES[status] || "neutral"}>{EXPOSURE_STATUSES[status] || status || "Reported"}</Badge>;
}

const HEALTH_STATUS_TONES = { active: "success", pending: "warning", rejected: "critical", withdrawn: "neutral", voided: "neutral" };
/** A health record's state: on file, awaiting verification, not accepted, withdrawn, voided. */
export function HealthStatusBadge({ status }) {
  const key = status || "active";
  return <Badge tone={HEALTH_STATUS_TONES[key] || "neutral"}>{HEALTH_RECORD_STATUSES[key] || key}</Badge>;
}

const DUE_TONES = { overdue: "critical", dueSoon: "warning", missing: "critical", open: "info", pending: "warning", ok: "success" };
export function DueBadge({ status, dueDate }) {
  if (!status) return null;
  const label = status === "dueSoon" || status === "overdue" ? `${DUE_LABELS[status]}${dueDate ? ` · ${formatDate(dueDate)}` : ""}` : DUE_LABELS[status];
  return <span className={`badge badge-${DUE_TONES[status] || "neutral"}`}>{label}</span>;
}

export function ErrorNote({ error }) {
  return error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null;
}

/** Checkbox chips for a { key: label } list. */
export function ChipChecks({ legend, options, value = [], onChange, disabled }) {
  const toggle = (key) => onChange(value.includes(key) ? value.filter((k) => k !== key) : [...value, key]);
  return (
    <fieldset className="config-field ems-fieldset">
      <legend>{legend}</legend>
      <div className="ems-chip-list">
        {Object.entries(options).map(([key, label]) => (
          <label key={key} className="ems-chip">
            <input type="checkbox" checked={value.includes(key)} onChange={() => toggle(key)} disabled={disabled} /> {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A record's documents: open each; officers may remove (with a reason); attach when allowed. */
export function DocumentList({ documents = [], canAttach, canRemove, onAttach, onRemove, busy }) {
  const [error, setError] = useState("");
  const [file, setFile] = useState(null);
  const [label, setLabel] = useState("");
  async function open(doc) {
    setError("");
    try {
      await openDocument(doc);
    } catch (e) {
      setError(describeError(e) || "Couldn't open the file.");
    }
  }
  return (
    <div className="exposure-documents">
      <ErrorNote error={error} />
      {documents.length ? (
        <ul className="exposure-doc-list">
          {documents.map((d) => (
            <li key={d.id}>
              <button type="button" className="link-button" onClick={() => open(d)}><FileText size={14} /> {d.label || d.name}</button>
              <small className="occupancy-muted">{d.label ? `${d.name} · ` : ""}{formatDate(String(d.addedAt || "").slice(0, 10))} · {d.addedByName}</small>
              {canRemove ? (
                <button type="button" className="link-button" aria-label={`Remove ${d.name}`} onClick={() => onRemove(d)} disabled={busy}><Trash2 size={14} /></button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : <p className="occupancy-muted">No documents attached.</p>}
      {canAttach ? (
        <form className="exposure-attach" onSubmit={async (e) => {
          e.preventDefault();
          if (!file) return;
          const ok = await onAttach(file, label);
          if (ok !== false) { setFile(null); setLabel(""); e.target.reset(); }
        }}>
          <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} aria-label="Choose a document" />
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="What is it? (e.g. ER discharge note)" aria-label="Document description" />
          <button type="submit" className="secondary-button" disabled={!file || busy}><Paperclip size={14} /> {busy ? "Uploading…" : "Attach"}</button>
        </form>
      ) : null}
    </div>
  );
}
