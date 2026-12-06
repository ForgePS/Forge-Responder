/**
 * Department form settings for patient care reports (settings/emsForm, src/lib/pcr/pcrForm.js): rename fields,
 * add help, choose and order the drop-down choices, add drop-downs to text fields, set defaults, require fields,
 * hide fields and sections, choose which signatures block posting, list the common procedures offered on the Procedures
 * step, the destinations offered on the Destination section and the crew members, units and devices offered on the
 * Crew, Response and Devices sections, and switch the AI narrator on. Applied in the RMS editor and in FORGE FIELD.
 */
import { useMemo, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronRight, Eye, EyeOff, Loader2, PenLine, Plus, RotateCcw, Search, ShieldCheck, Sparkles, Star, Stethoscope, Trash2 } from "lucide-react";
import { PCR_SECTIONS } from "../../lib/nemsis/pcrModel.js";
import { formFieldIndex, mustShow, normalizePcrForm, sectionCanHide, setFieldSetting } from "../../lib/pcr/pcrForm.js";
import { SIGNATURE_ROLES, SIGNATURE_ROLE_IDS } from "../../lib/pcr/pcrSignatures.js";
import { MAX_COMMON_PROCEDURES, STARTER_PROCEDURES } from "../../lib/pcr/commonProcedures.js";
import { procedureLabel, searchProcedures } from "../../lib/nemsis/procedureList.js";
import { destinationListProblems } from "../../lib/pcr/destinations.js";
import PcrDestinationsEditor from "./PcrDestinationsEditor.jsx";
import PcrCrewUnitEditor from "./PcrCrewUnitEditor.jsx";
import { crewUnitProblemMessage } from "../../lib/pcr/crewUnitLists.js";

/** When each signature is needed (pcrSignatures.js roleExpected), in words. */
const ROLE_WHEN = {
  patient: "when the patient is transported",
  facility: "when the patient is transported",
  crew: "when there was patient contact",
  driver: "when a transported patient can't sign",
  witness: "on a refusal",
  refusal: "on a refusal",
};

/** departmentId: offers the agency's DEM facilities as destinations. defaultState: new destinations' state (FIPS). */
export default function PcrFormSettings({ schema, initial, onSave, onClose, departmentId = "", defaultState = "" }) {
  const [form, setForm] = useState(() => normalizePcrForm(initial));
  const [sectionId, setSectionId] = useState("dispatch");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const index = useMemo(() => formFieldIndex(schema), [schema]);

  const change = (next) => {
    setForm(next);
    setDirty(true);
  };
  const setField = (el, patch) => change(setFieldSetting(form, el, patch));

  const term = query.trim().toLowerCase();
  const entries = useMemo(() => [...index.values()].filter((entry) => (term
    ? `${entry.field.label} ${entry.field.el} ${form.fields[entry.field.el]?.label || ""}`.toLowerCase().includes(term)
    : entry.sectionId === sectionId)), [index, term, sectionId, form.fields]);
  const customizedCount = (id) => [...index.values()].filter((e) => e.sectionId === id && form.fields[e.field.el]).length;
  const sectionHidden = Boolean(form.sections[sectionId]?.hidden);

  // Crews pick destinations by name: every one needs a valid name and NEMSIS-shaped codes before the form is saved.
  const destinationProblems = useMemo(() => destinationListProblems(form.destinations), [form.destinations]);

  const save = async () => {
    if (destinationProblems.length) {
      setError(`Fix the destination${destinationProblems.length === 1 ? "" : "s"} marked below before saving: ${destinationProblems.map((p) => p.name || `number ${p.index + 1}`).join(", ")}.`);
      return;
    }
    const crewUnitProblem = crewUnitProblemMessage(form);
    if (crewUnitProblem) {
      setError(crewUnitProblem);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(form);
      setDirty(false);
    } catch (err) {
      setError(err?.code?.includes?.("permission") ? "Only administrators can change the form." : "The form settings couldn't be saved. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="nr-editor pcr-settings">
      <header className="nr-editor-head">
        <button type="button" className="nr-btn nr-btn-ghost" onClick={onClose}><ArrowLeft size={16} /> All reports</button>
        <div className="nr-editor-title">
          <h1>Patient care report form</h1>
          <p><span>Your department's wording, drop-downs, defaults and required fields. Used here and in FORGE FIELD.</span></p>
        </div>
        <div className="nr-editor-status">
          {dirty ? <span className="nr-saved">Unsaved changes</span> : null}
          <button type="button" className="nr-btn nr-btn-primary" onClick={save} disabled={saving || !dirty}>
            {saving ? <Loader2 size={15} className="nr-spin" /> : <Check size={15} />} Save form
          </button>
        </div>
      </header>
      {error ? <p className="nr-error" role="alert">{error}</p> : null}

      <section className="nr-section pcr-ai-setting">
        <header>
          <div className="nr-section-title">
            <span className="nr-section-icon"><Sparkles size={16} /></span>
            <div>
              <h3>AI narrator</h3>
              <p>
                Lets crews draft the narrative with AI. Only de-identified clinical details are sent to the AI service: coded
                findings, vital signs, medications, procedures, clock times, age and sex. Never names, dates of birth,
                addresses, phone numbers, record numbers or dates. Crew notes are scrubbed of names after words like
                "patient", phone numbers and dates of birth. Check with your privacy officer before switching it on.
              </p>
            </div>
          </div>
          <label className="pcr-switch">
            <input type="checkbox" checked={form.aiNarrative} onChange={(e) => change({ ...form, aiNarrative: e.target.checked })} />
            <span>{form.aiNarrative ? "On" : "Off"}</span>
          </label>
        </header>
      </section>

      <section className="nr-section pcr-sig-settings">
        <header>
          <div className="nr-section-title">
            <span className="nr-section-icon"><PenLine size={16} /></span>
            <div>
              <h3>Signatures required before posting</h3>
              <p>
                A checked signature blocks posting when the report needs it, until it's signed or marked unable to sign
                with the reason written down. Unchecked ones are reminders only.
              </p>
            </div>
          </div>
        </header>
        <div className="pcr-sig-settings-list">
          {SIGNATURE_ROLE_IDS.map((id) => {
            const on = form.requiredSignatures.includes(id);
            return (
              <label key={id} className="pcr-refusal-check">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) => change({ ...form, requiredSignatures: SIGNATURE_ROLE_IDS.filter((r) => (r === id ? e.target.checked : form.requiredSignatures.includes(r))) })}
                />
                <span><strong>{SIGNATURE_ROLES[id].label}</strong> <span className="nr-muted">({ROLE_WHEN[id]})</span></span>
              </label>
            );
          })}
          <label className="pcr-refusal-check">
            <input type="checkbox" checked={form.requireRefusalChecklist} onChange={(e) => change({ ...form, requireRefusalChecklist: e.target.checked })} />
            <span><strong>Refusal checklist</strong> <span className="nr-muted">(decision-making capacity and risks explained, on a refusal)</span></span>
          </label>
        </div>
      </section>

      <CommonProceduresEditor list={form.commonProcedures} onChange={(commonProcedures) => change({ ...form, commonProcedures })} />

      <PcrDestinationsEditor
        list={form.destinations}
        onChange={(destinations) => change({ ...form, destinations })}
        departmentId={departmentId}
        schema={schema}
        defaultState={defaultState}
      />

      <PcrCrewUnitEditor
        lists={{ crewMembers: form.crewMembers, units: form.units, devices: form.devices, reportDevices: form.reportDevices }}
        onChange={(lists) => change({ ...form, ...lists })}
        departmentId={departmentId}
        schema={schema}
      />

      <div className="pcr-settings-body">
        <nav className="pcr-settings-nav" aria-label="Sections">
          <label className="nr-search">
            <Search size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a field…" aria-label="Find a field" />
          </label>
          {PCR_SECTIONS.map((section) => {
            const hidden = form.sections[section.id]?.hidden;
            const n = customizedCount(section.id);
            return (
              <button key={section.id} type="button" className={`pcr-settings-section${section.id === sectionId && !term ? " active" : ""}${hidden ? " is-hidden" : ""}`} onClick={() => { setSectionId(section.id); setQuery(""); }}>
                <span>{section.label}</span>
                {hidden ? <EyeOff size={14} aria-label="Hidden" /> : n ? <span className="nr-count-badge">{n}</span> : null}
              </button>
            );
          })}
        </nav>

        <section className="nr-section pcr-settings-fields">
          <header>
            <div className="nr-section-title">
              <div>
                <h3>{term ? `Fields matching "${query}"` : PCR_SECTIONS.find((s) => s.id === sectionId)?.label}</h3>
                <p>{entries.length} field{entries.length === 1 ? "" : "s"}. NEMSIS Mandatory and Required fields can't be hidden.</p>
              </div>
            </div>
            {!term ? (
              <button
                type="button"
                className="nr-btn nr-btn-ghost"
                disabled={!sectionCanHide(schema, sectionId)}
                title={sectionCanHide(schema, sectionId) ? "" : "This section has NEMSIS required fields"}
                onClick={() => change(normalizePcrForm({ ...form, sections: { ...form.sections, [sectionId]: { hidden: !sectionHidden } } }))}
              >
                {sectionHidden ? <><Eye size={15} /> Show this section</> : <><EyeOff size={15} /> Hide this section</>}
              </button>
            ) : null}
          </header>
          <ul className="pcr-settings-list">
            {entries.map((entry) => (
              <FieldSettings
                key={entry.field.el}
                entry={entry}
                cfg={form.fields[entry.field.el] || {}}
                open={open === entry.field.el}
                onToggle={() => setOpen(open === entry.field.el ? "" : entry.field.el)}
                onChange={(patch) => setField(entry.field.el, patch)}
                showSection={Boolean(term)}
              />
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function FieldSettings({ entry, cfg, open, onToggle, onChange, showSection }) {
  const { field, inRepeat, groups } = entry;
  const required = mustShow(field);
  const textKind = (field.kind === "text" || field.kind === "textarea") && !field.repeating;
  const summary = [
    cfg.label && "renamed",
    cfg.hidden && "hidden",
    cfg.required && "required",
    cfg.defaultValue && "default",
    cfg.options?.length && `${cfg.options.length} of ${field.options?.length} choices`,
    cfg.pinned?.length && `${cfg.pinned.length} pinned`,
    cfg.choices?.length && `${cfg.choices.length} drop-down choices`,
  ].filter(Boolean);
  return (
    <li className={`pcr-setting${cfg.hidden ? " is-hidden" : ""}`}>
      <button type="button" className="pcr-setting-head" onClick={onToggle} aria-expanded={open}>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <span className="pcr-setting-name">
          <strong>{cfg.label || field.label}</strong>
          <small>
            {field.el}{cfg.label ? ` · NEMSIS: ${field.label}` : ""}{groups.length ? ` · in ${groups.join(" › ")}` : ""}
            {showSection ? ` · ${PCR_SECTIONS.find((s) => s.id === entry.sectionId)?.label}` : ""}
          </small>
        </span>
        <span className={`nr-pill${required ? " nr-pill-ok" : ""}`}>{required ? <><ShieldCheck size={11} /> NEMSIS {field.usage}</> : field.usage}</span>
        {summary.length ? <span className="nr-pill nr-pill-warn">{summary.join(" · ")}</span> : null}
      </button>
      {open ? (
        <div className="pcr-setting-body nr-grid">
          <div className="nr-field">
            <span className="nr-label">Label on the form</span>
            <input className="nr-input" value={cfg.label || ""} placeholder={field.label} maxLength={80} onChange={(e) => onChange({ label: e.target.value })} />
          </div>
          <div className="nr-field">
            <span className="nr-label">Help text</span>
            <input className="nr-input" value={cfg.help || ""} placeholder="Shown under the field" maxLength={300} onChange={(e) => onChange({ help: e.target.value })} />
          </div>
          <div className="nr-field">
            <span className="nr-label">Default on new reports</span>
            {field.options && !field.repeating ? (
              <select className="nr-input" value={cfg.defaultValue || ""} disabled={inRepeat} onChange={(e) => onChange({ defaultValue: e.target.value })}>
                <option value="">No default</option>
                {field.options.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
              </select>
            ) : (
              <input className="nr-input" value={cfg.defaultValue || ""} disabled={inRepeat || field.kind === "datetime" || field.kind === "file"} placeholder={inRepeat ? "Not for repeating rows" : "No default"} onChange={(e) => onChange({ defaultValue: e.target.value })} />
            )}
          </div>
          <div className="nr-field pcr-setting-toggles">
            <span className="nr-label">On the form</span>
            <label className="pcr-check">
              <input type="checkbox" checked={Boolean(cfg.required)} disabled={required || inRepeat} onChange={(e) => onChange({ required: e.target.checked })} />
              <span>Required by the department{required ? " (NEMSIS already requires it)" : inRepeat ? " (not for repeating rows)" : ""}</span>
            </label>
            <label className="pcr-check">
              <input type="checkbox" checked={Boolean(cfg.hidden)} disabled={required} onChange={(e) => onChange({ hidden: e.target.checked })} />
              <span>Hide this field{required ? " (NEMSIS requires it)" : ""}</span>
            </label>
          </div>
          {field.options ? <OptionsEditor field={field} cfg={cfg} onChange={onChange} /> : null}
          {textKind ? (
            <div className="nr-field nr-wide">
              <span className="nr-label">Drop-down choices</span>
              <textarea
                className="nr-input nr-textarea"
                rows={4}
                value={(cfg.choices || []).join("\n")}
                placeholder={"One per line, e.g.\nRiverside Regional Medical Center\nSt. Mary's Hospital"}
                onChange={(e) => onChange({ choices: e.target.value.split("\n") })}
              />
              <small className="nr-help">Crews pick from these or type something else.</small>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function OptionsEditor({ field, cfg, onChange }) {
  const [filter, setFilter] = useState("");
  const allowed = cfg.options?.length ? new Set(cfg.options) : null;
  const pinned = new Set(cfg.pinned || []);
  const all = field.options;
  const term = filter.trim().toLowerCase();
  const shown = term ? all.filter((o) => `${o.label} ${o.code}`.toLowerCase().includes(term)) : all;
  const toggle = (code) => {
    const current = allowed ? [...allowed] : all.map((o) => o.code);
    const next = current.includes(code) ? current.filter((c) => c !== code) : all.map((o) => o.code).filter((c) => c === code || current.includes(c));
    onChange({ options: next.length === all.length ? [] : next, pinned: (cfg.pinned || []).filter((c) => next.includes(c)) });
  };
  const togglePin = (code) => onChange({ pinned: pinned.has(code) ? [...pinned].filter((c) => c !== code) : [...pinned, code] });
  return (
    <div className="nr-field nr-wide">
      <span className="nr-label">Drop-down choices ({allowed ? allowed.size : all.length} of {all.length} offered)</span>
      <div className="pcr-options-tools">
        <label className="nr-search">
          <Search size={14} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a choice…" aria-label="Find a choice" />
        </label>
        <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => onChange({ options: [] })} disabled={!allowed}>Offer all</button>
        <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => onChange({ options: (cfg.pinned || []).length ? [...cfg.pinned] : [all[0].code] })}>Offer only pinned</button>
      </div>
      <ul className="pcr-options">
        {shown.slice(0, 400).map((o) => {
          const on = !allowed || allowed.has(o.code);
          return (
            <li key={o.code} className={on ? "" : "is-off"}>
              <label className="pcr-check">
                <input type="checkbox" checked={on} onChange={() => toggle(o.code)} />
                <span>{o.label} <small>{o.code}</small></span>
              </label>
              <button type="button" className={`nr-icon-btn pcr-pin${pinned.has(o.code) ? " on" : ""}`} disabled={!on} aria-pressed={pinned.has(o.code)} title={pinned.has(o.code) ? "Unpin" : "Pin to the top"} onClick={() => togglePin(o.code)}>
                <Star size={14} />
              </button>
            </li>
          );
        })}
        {shown.length > 400 ? <li className="nr-muted">{shown.length - 400} more: search to find them.</li> : null}
      </ul>
      <small className="nr-help">Unticked choices aren't offered on new charts. Pinned choices are listed first, under "Common".</small>
    </div>
  );
}

/**
 * The Procedures step's drop-down (settings/emsForm.commonProcedures, commonProcedures.js): procedures from the NEMSIS
 * list (eProcedures.03, SNOMED), in the department's order and, optionally, its own words.
 */
function CommonProceduresEditor({ list, onChange }) {
  const [query, setQuery] = useState("");
  const chosen = new Set(list.map((p) => p.code));
  const term = query.trim();
  const matches = term ? searchProcedures(term).filter((p) => !chosen.has(p.code)).slice(0, 12) : [];
  const full = list.length >= MAX_COMMON_PROCEDURES;
  const move = (index, by) => {
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    onChange(next);
  };
  const rename = (index, label) => onChange(list.map((p, i) => (i === index ? { ...p, label } : p)));
  const add = (code) => {
    onChange([...list, { code }]);
    setQuery("");
  };
  return (
    <section className="nr-section pcr-common-procs">
      <header>
        <div className="nr-section-title">
          <span className="nr-section-icon"><Stethoscope size={16} /></span>
          <div>
            <h3>Common procedures</h3>
            <p>
              The drop-down on the Procedures step, here and in FORGE FIELD. Picking one adds a procedure timed now with
              its NEMSIS code filled in. Crews can still search the full NEMSIS procedure list for anything else.
            </p>
          </div>
        </div>
        <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => onChange(STARTER_PROCEDURES.map((p) => ({ ...p })))}>
          <RotateCcw size={14} /> Use the starter list
        </button>
      </header>
      {list.length ? (
        <ol className="pcr-common-procs-list">
          {list.map((p, index) => (
            <li key={p.code}>
              <span className="pcr-common-procs-n">{index + 1}</span>
              <input
                className="nr-input"
                value={p.label || ""}
                placeholder={procedureLabel(p.code)}
                maxLength={60}
                aria-label={`Name for ${procedureLabel(p.code)}`}
                onChange={(e) => rename(index, e.target.value)}
              />
              <small className="nr-muted">NEMSIS: {procedureLabel(p.code)} · {p.code}</small>
              <span className="pcr-common-procs-actions">
                <button type="button" className="nr-icon-btn" aria-label={`Move ${p.label || procedureLabel(p.code)} up`} title="Move up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
                <button type="button" className="nr-icon-btn" aria-label={`Move ${p.label || procedureLabel(p.code)} down`} title="Move down" disabled={index === list.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
                <button type="button" className="nr-icon-btn" aria-label={`Remove ${p.label || procedureLabel(p.code)}`} title="Remove" onClick={() => onChange(list.filter((_, i) => i !== index))}><Trash2 size={14} /></button>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="nr-muted">No common procedures: the Procedures step has no drop-down. Add some below, or use the starter list.</p>
      )}
      <div className="pcr-common-procs-add">
        <label className="nr-search">
          <Search size={14} />
          <input
            value={query}
            disabled={full}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={full ? `At most ${MAX_COMMON_PROCEDURES} common procedures` : "Add a procedure from the NEMSIS list…"}
            aria-label="Find a NEMSIS procedure to add"
          />
        </label>
        {term ? (
          <ul className="pcr-common-procs-matches">
            {matches.map((p) => (
              <li key={p.code}>
                <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => add(p.code)}>
                  <Plus size={14} /> {p.label} <small className="nr-muted">{p.category} · {p.code}</small>
                </button>
              </li>
            ))}
            {!matches.length ? <li className="nr-muted">No NEMSIS procedure matches "{term}" that isn't already listed.</li> : null}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
