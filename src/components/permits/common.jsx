import { useState } from "react";
import { FileText, Trash2, Upload } from "lucide-react";
import { describeError, fileProblem, FILE_LIMITS, openStoredFile, uploadRecordFile } from "../../lib/permits/permitsService.js";
import { formatDate } from "../../lib/permits/permitConstants.js";

/** Run a callable action with saving/error state; onDone receives the message. */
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
      setError(describeError(e));
      return null;
    } finally {
      setSaving(false);
    }
  }
  return { error, setError, saving, run };
}

export function ErrorBox({ error }) {
  return error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null;
}

export function FormActions({ saving, onCancel, submitLabel, disabled = false, danger = false }) {
  return (
    <div className="df-actions">
      <button type="button" className="secondary-button" disabled={saving} onClick={onCancel}>Cancel</button>
      <button type="submit" className={danger ? "danger-button primary-button" : "primary-button"} disabled={saving || disabled}>{saving ? "Saving…" : submitLabel}</button>
    </div>
  );
}

/** A textarea for a list of lines (conditions). */
export function LinesField({ label, value, onChange, placeholder = "One per line", rows = 4, className = "config-field pmt-span-2" }) {
  return (
    <label className={className}>
      <span>{label}</span>
      <textarea rows={rows} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </label>
  );
}
export const splitLines = (text) => String(text || "").split("\n").map((s) => s.trim()).filter(Boolean);

/** Applicant / contractor fields. */
export function ContactFields({ title, value, onChange, required = false }) {
  const set = (key) => (e) => onChange({ ...value, [key]: e.target.value });
  return (
    <fieldset className="pmt-fieldset pmt-span-2">
      <legend>{title}{required ? " *" : ""}</legend>
      <div className="pmt-form-grid">
        <label className="config-field"><span>Name</span><input value={value.name || ""} onChange={set("name")} maxLength={120} /></label>
        <label className="config-field"><span>Company</span><input value={value.company || ""} onChange={set("company")} maxLength={160} /></label>
        <label className="config-field"><span>Phone</span><input type="tel" value={value.phone || ""} onChange={set("phone")} maxLength={40} /></label>
        <label className="config-field"><span>Email</span><input type="email" value={value.email || ""} onChange={set("email")} maxLength={160} /></label>
        <label className="config-field pmt-span-2"><span>Mailing address</span><input value={value.address || ""} onChange={set("address")} maxLength={240} /></label>
      </div>
    </fieldset>
  );
}

const sizeText = (bytes) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/**
 * Files on a record with open, remove and upload. `area` is "permits" or "planReviews".
 * onRemove(file) calls the callable; upload goes through uploadRecordFile.
 */
export function FileList({ departmentId, area, recordId, files, uid, canEdit, onRemove, onMessage, emptyText = "No files yet." }) {
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const limits = FILE_LIMITS[area];

  async function pick(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const problem = fileProblem(area, file);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await uploadRecordFile(departmentId, area, recordId, file, uid, { label });
      setLabel("");
      onMessage?.(`${file.name} uploaded.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  async function open(file) {
    setError("");
    try {
      await openStoredFile(file);
    } catch (e) {
      setError(describeError(e));
    }
  }

  return (
    <div>
      <ErrorBox error={error} />
      {files?.length ? (
        <ul className="pmt-list">
          {files.map((f) => (
            <li key={f.id}>
              <span>
                <button type="button" className="pmt-row-link" onClick={() => open(f)}><FileText size={14} /> {f.label || f.name}</button>
                <small className="pmt-block occupancy-muted">{f.label ? `${f.name} · ` : ""}{sizeText(f.size)} · {formatDate(f.uploadedAt)} by {f.uploadedByName}</small>
              </span>
              {canEdit && onRemove ? (
                <button type="button" className="secondary-button" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f)}><Trash2 size={14} /></button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : <p className="occupancy-muted">{emptyText}</p>}
      {canEdit ? (
        <div className="pmt-filters" style={{ marginTop: 8 }}>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label (optional), e.g. Sheets FP-1 to FP-6" maxLength={120} aria-label="File label" />
          <label className="secondary-button" style={{ cursor: busy ? "wait" : "pointer" }}>
            <Upload size={14} /> {busy ? "Uploading…" : "Upload"}
            <input type="file" accept={limits.accept} onChange={pick} disabled={busy} hidden />
          </label>
          <small className="occupancy-muted">{limits.label}</small>
        </div>
      ) : null}
    </div>
  );
}

export function HistoryList({ history }) {
  const list = [...(history || [])].reverse();
  if (!list.length) return <p className="occupancy-muted">No history yet.</p>;
  return (
    <ul className="pmt-history">
      {list.map((h, i) => (
        <li key={`${h.at}-${i}`}>
          <strong>{formatDate(h.at)}</strong> {h.action} <span className="occupancy-muted">· {h.byName}</span>
          {h.note ? <span className="pmt-block occupancy-muted">{h.note}</span> : null}
        </li>
      ))}
    </ul>
  );
}
