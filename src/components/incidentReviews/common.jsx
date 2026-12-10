/**
 * Small pieces shared by the investigation and AAR screens.
 */
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import DictationButton, { joinDictation } from "../voice/DictationButton.jsx";
import { callableErrorMessage } from "../../lib/incidentReviews/service.js";

/** Run a callable with saving/error state; onDone gets the message (or message(result)). */
export function useAction(onDone = () => {}) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function run(fn, message) {
    setSaving(true);
    setError("");
    try {
      const result = await fn();
      onDone(typeof message === "function" ? message(result) : message, result);
      return result;
    } catch (e) {
      setError(callableErrorMessage(e));
      return null;
    } finally {
      setSaving(false);
    }
  }
  return { error, saving, run, setError };
}

export function ErrorNote({ error }) {
  return error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null;
}

/** A labelled textarea with a dictation button; dictated phrases are appended. */
export function DictatedTextArea({ label, value, onChange, rows = 4, maxLength = 12000, disabled = false, placeholder = "", hint = "", className = "", onDictated }) {
  const [interim, setInterim] = useState("");
  return (
    <div className={`config-field ${className}`.trim()}>
      <div className="ir-field-head">
        <span>{label}</span>
        {!disabled ? (
          <DictationButton
            onText={(chunk) => { onChange(joinDictation(value, chunk)); onDictated?.(); }}
            onInterim={setInterim}
            disabled={disabled}
          />
        ) : null}
      </div>
      <textarea rows={rows} value={value || ""} onChange={(e) => onChange(e.target.value)} maxLength={maxLength} disabled={disabled} placeholder={placeholder} aria-label={label} />
      {interim ? <span className="ir-interim">{interim}…</span> : null}
      {hint ? <small className="ir-muted">{hint}</small> : null}
    </div>
  );
}

/** Edit a list of short statements (sustains, improves). */
export function StringListEditor({ label, items = [], onChange, disabled = false, placeholder = "", max = 20 }) {
  const set = (i, v) => onChange(items.map((x, j) => (j === i ? v : x)));
  return (
    <div className="config-field">
      <span>{label}</span>
      <div className="ir-list-editor">
        {items.map((item, i) => (
          <div className="ir-list-editor-row" key={i}>
            <input value={item} onChange={(e) => set(i, e.target.value)} disabled={disabled} maxLength={600} aria-label={`${label} ${i + 1}`} />
            {!disabled ? (
              <button type="button" className="secondary-button ir-icon-button" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Remove">
                <Trash2 size={14} />
              </button>
            ) : null}
          </div>
        ))}
        {!disabled && items.length < max ? (
          <button type="button" className="secondary-button" onClick={() => onChange([...items, ""])}><Plus size={14} /> {placeholder || "Add"}</button>
        ) : null}
      </div>
    </div>
  );
}

/** Pick members (checkboxes), with a filter box for large departments. */
export function MemberChecklist({ members = [], selected = [], onChange, legend, disabled = false }) {
  const [filter, setFilter] = useState("");
  const shown = members.filter((m) => !filter || `${m.name} ${m.email}`.toLowerCase().includes(filter.toLowerCase()));
  const toggle = (uid) => onChange(selected.includes(uid) ? selected.filter((x) => x !== uid) : [...selected, uid]);
  return (
    <fieldset className="config-field" disabled={disabled}>
      <legend>{legend}</legend>
      {members.length > 12 ? <input type="search" placeholder="Filter members" value={filter} onChange={(e) => setFilter(e.target.value)} /> : null}
      <div className="ir-chips">
        {shown.map((m) => (
          <label key={m.uid} className="ir-chip"><input type="checkbox" checked={selected.includes(m.uid)} onChange={() => toggle(m.uid)} /> {m.name}</label>
        ))}
        {!members.length ? <small className="ir-muted">No members found.</small> : null}
      </div>
    </fieldset>
  );
}

export function SelectField({ label, value, onChange, options, disabled = false, blank = "Choose…", required = false, className = "" }) {
  return (
    <label className={`config-field ${className}`.trim()}>
      <span>{label}{required ? " *" : ""}</span>
      <select value={value || ""} onChange={(e) => onChange(e.target.value)} disabled={disabled} required={required}>
        {blank !== null ? <option value="">{blank}</option> : null}
        {Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </label>
  );
}

export function TextField({ label, value, onChange, disabled = false, required = false, type = "text", maxLength = 300, className = "", placeholder = "" }) {
  return (
    <label className={`config-field ${className}`.trim()}>
      <span>{label}{required ? " *" : ""}</span>
      <input type={type} value={value || ""} onChange={(e) => onChange(e.target.value)} disabled={disabled} required={required} maxLength={maxLength} placeholder={placeholder} />
    </label>
  );
}

/** Tabs in the app's segmented-control style. */
export function Tabs({ tabs, value, onChange, label }) {
  return (
    <div className="segmented-control" role="tablist" aria-label={label}>
      {tabs.map((t) => {
        const Icon = t.icon;
        return (
          <button key={t.id} type="button" role="tab" aria-selected={value === t.id} className={value === t.id ? "active" : ""} onClick={() => onChange(t.id)}>
            {Icon ? <Icon size={14} /> : null} {t.label}
          </button>
        );
      })}
    </div>
  );
}
