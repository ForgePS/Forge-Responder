import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Modal } from "../shell/ui.jsx";
import DictationButton, { joinDictation } from "../voice/DictationButton.jsx";
import {
  EXPOSURE_ROUTES, EXPOSURE_TYPES, MEDICAL_EVALUATION, PPE_CONDITIONS, PPE_WORN, SCBA_USE,
  blankExposure, exposurePayload, exposureToForm, formatDate, personLabel, todayIso,
} from "../../lib/exposures/exposureLogic.js";
import { newRequestId, saveExposure } from "../../lib/exposures/exposureService.js";
import { ChipChecks, ErrorNote, useAction } from "./exposureUi.jsx";

const DECON_FIELDS = [
  ["grossOnScene", "Gross decon on scene"],
  ["skinWipes", "Skin wiped down on scene"],
  ["showerWithinHour", "Showered within the hour"],
  ["gearBagged", "Contaminated gear bagged for transport"],
  ["gearAdvancedCleaning", "Gear sent for advanced cleaning"],
];

/**
 * Report an exposure (a member: their own) or edit one. Officers who manage records
 * choose the member; `incidents` (NERIS reports) is offered when the user can read them.
 */
export default function ExposureFormModal({ departmentId, record = null, people = null, incidents = null, initialPersonnelId = "", onClose, onDone }) {
  const [form, setForm] = useState(() => (record ? exposureToForm(record) : { ...blankExposure(todayIso()), personnelId: initialPersonnelId }));
  const [requestId] = useState(() => newRequestId());
  const [gearText, setGearText] = useState(() => (record?.gearItemIds || []).join(", "));
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const setIn = (group, key, value) => setForm((p) => ({ ...p, [group]: { ...p[group], [key]: value } }));
  const sortedPeople = useMemo(() => (people || []).filter((p) => p?.id).map((p) => ({ id: p.id, name: personLabel(p) }))
    .sort((a, b) => a.name.localeCompare(b.name)), [people]);
  const linkedIncident = incidents?.find((i) => i.id === form.nerisReportId);

  const setSubstance = (i, key, value) => setForm((p) => ({ ...p, substances: p.substances.map((s, j) => (j === i ? { ...s, [key]: value } : s)) }));

  function submit(e) {
    e.preventDefault();
    const gearItemIds = gearText.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    const payload = exposurePayload({ ...form, gearItemIds });
    run(() => saveExposure(departmentId, payload, requestId), record ? "Exposure updated." : "Exposure reported.");
  }

  return (
    <Modal title={record ? "Edit exposure" : "Report an exposure"} onClose={onClose}>
      <form className="ems-form exposure-form" onSubmit={submit}>
        <ErrorNote error={error} />
        {people ? (
          <label className="config-field">
            <span>Member *</span>
            <select value={form.personnelId} onChange={set("personnelId")} required={!record}>
              <option value="">{record ? record.memberName : "Choose…"}</option>
              {sortedPeople.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        ) : null}

        <h3 className="ems-subhead">What and when</h3>
        <div className="ems-form-grid">
          <label className="config-field">
            <span>Type of exposure *</span>
            <select value={form.type} onChange={set("type")} required>
              {Object.entries(EXPOSURE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {form.type === "other" ? (
            <label className="config-field"><span>What was it? *</span><input value={form.otherType} onChange={set("otherType")} maxLength={120} required /></label>
          ) : (
            <label className="config-field"><span>Agent or source</span><input value={form.agent} onChange={set("agent")} maxLength={200} placeholder="e.g. vehicle fire, patient with TB, diesel exhaust" /></label>
          )}
          <label className="config-field"><span>Date *</span><input type="date" value={form.occurredDate} onChange={set("occurredDate")} max={todayIso()} required /></label>
          <label className="config-field"><span>Time</span><input type="time" value={form.occurredTime} onChange={set("occurredTime")} /></label>
          <label className="config-field"><span>How long (minutes)</span><input type="number" min="0" step="1" value={form.durationMinutes} onChange={set("durationMinutes")} /></label>
          <label className="config-field"><span>What you were doing</span><input value={form.activity} onChange={set("activity")} maxLength={200} placeholder="Interior attack, overhaul, patient care…" /></label>
          <label className="config-field ems-span-2"><span>Location</span><input value={form.location} onChange={set("location")} maxLength={200} placeholder="Address or place" /></label>
        </div>

        <h3 className="ems-subhead">Incident</h3>
        <div className="ems-form-grid">
          {incidents?.length ? (
            <label className="config-field ems-span-2">
              <span>NERIS report</span>
              <select value={form.nerisReportId} onChange={(e) => setForm((p) => ({ ...p, nerisReportId: e.target.value, incidentNumber: "" }))}>
                <option value="">Not linked</option>
                {form.nerisReportId && !linkedIncident ? <option value={form.nerisReportId}>{record?.incident?.incidentNumber || form.nerisReportId}</option> : null}
                {incidents.map((i) => (
                  <option key={i.id} value={i.id}>{[i.reportNumber, formatDate(i.incidentDate), i.incidentTypeSummary, i.incidentAddress].filter(Boolean).join(" · ")}</option>
                ))}
              </select>
            </label>
          ) : null}
          {!form.nerisReportId ? (
            <label className="config-field">
              <span>Incident number</span>
              <input value={form.incidentNumber} onChange={set("incidentNumber")} maxLength={60} placeholder="Linked to the NERIS report when it matches" />
            </label>
          ) : null}
        </div>

        {form.type === "hazmat" || form.substances.length ? (
          <fieldset className="config-field ems-fieldset">
            <legend>Chemicals{form.type === "hazmat" ? " *" : ""}</legend>
            {form.substances.map((s, i) => (
              <div key={i} className="exposure-substance-row">
                <input value={s.name} onChange={(e) => setSubstance(i, "name", e.target.value)} placeholder="Chemical name" maxLength={120} aria-label="Chemical name" />
                <input value={s.casNumber} onChange={(e) => setSubstance(i, "casNumber", e.target.value)} placeholder="CAS no. e.g. 50-00-0" maxLength={20} aria-label="CAS number" />
                <input value={s.unNumber || ""} onChange={(e) => setSubstance(i, "unNumber", e.target.value)} placeholder="UN no." maxLength={8} aria-label="UN number" />
                <button type="button" className="link-button" aria-label="Remove chemical" onClick={() => setForm((p) => ({ ...p, substances: p.substances.filter((_, j) => j !== i) }))}><Trash2 size={14} /></button>
              </div>
            ))}
            <button type="button" className="secondary-button" onClick={() => setForm((p) => ({ ...p, substances: [...p.substances, { name: "", casNumber: "", unNumber: "" }] }))}>
              <Plus size={14} /> Add a chemical
            </button>
          </fieldset>
        ) : (
          <button type="button" className="link-button" onClick={() => setForm((p) => ({ ...p, substances: [{ name: "", casNumber: "", unNumber: "" }] }))}>Add a named chemical (CAS number)</button>
        )}

        <ChipChecks legend="Route of exposure" options={EXPOSURE_ROUTES} value={form.routes} onChange={(routes) => setForm((p) => ({ ...p, routes }))} />

        <h3 className="ems-subhead">PPE and SCBA</h3>
        <ChipChecks legend="PPE worn" options={PPE_WORN} value={form.ppeWorn} onChange={(ppeWorn) => setForm((p) => ({ ...p, ppeWorn }))} />
        <div className="ems-form-grid">
          <label className="config-field">
            <span>PPE condition afterwards</span>
            <select value={form.ppeCondition} onChange={set("ppeCondition")}>
              {Object.entries(PPE_CONDITIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="config-field">
            <span>SCBA</span>
            <select value={form.scbaUse} onChange={set("scbaUse")}>
              {Object.entries(SCBA_USE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {form.scbaUse === "partial" || form.scbaUse === "none" ? (
            <label className="config-field ems-span-2"><span>When was the facepiece off?</span><input value={form.scbaNote} onChange={set("scbaNote")} maxLength={300} placeholder="e.g. removed during overhaul" /></label>
          ) : null}
          <label className="config-field ems-span-2">
            <span>Gear item IDs (from PPE &amp; Gear)</span>
            <input value={gearText} onChange={(e) => setGearText(e.target.value)} placeholder="Contaminated gear, separated by commas" />
          </label>
        </div>

        <fieldset className="config-field ems-fieldset">
          <legend>Decontamination</legend>
          {DECON_FIELDS.map(([key, label]) => (
            <label key={key} className="ems-check"><input type="checkbox" checked={Boolean(form.decon[key])} onChange={(e) => setIn("decon", key, e.target.checked)} /> {label}</label>
          ))}
          <input value={form.decon.note} onChange={(e) => setIn("decon", "note", e.target.value)} maxLength={500} placeholder="Decon notes" aria-label="Decon notes" />
        </fieldset>

        <h3 className="ems-subhead">What happened</h3>
        <label className="config-field">
          <span className="exposure-label-row">Description <DictationButton onText={(chunk) => setForm((p) => ({ ...p, description: joinDictation(p.description, chunk) }))} /></span>
          <textarea rows={4} value={form.description} onChange={set("description")} maxLength={4000} placeholder="What you were exposed to, how, and for how long." />
        </label>
        <label className="config-field">
          <span className="exposure-label-row">Symptoms <DictationButton onText={(chunk) => setForm((p) => ({ ...p, symptoms: joinDictation(p.symptoms, chunk) }))} /></span>
          <textarea rows={2} value={form.symptoms} onChange={set("symptoms")} maxLength={2000} placeholder="Coughing, headache, skin irritation… or none" />
        </label>

        <h3 className="ems-subhead">Medical evaluation</h3>
        <div className="ems-form-grid">
          <label className="config-field">
            <span>Status</span>
            <select value={form.medicalEvaluation.status} onChange={(e) => setIn("medicalEvaluation", "status", e.target.value)}>
              {Object.entries(MEDICAL_EVALUATION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {form.medicalEvaluation.status === "completed" ? (
            <>
              <label className="config-field"><span>Date *</span><input type="date" value={form.medicalEvaluation.date} onChange={(e) => setIn("medicalEvaluation", "date", e.target.value)} required /></label>
              <label className="config-field"><span>Provider</span><input value={form.medicalEvaluation.provider} onChange={(e) => setIn("medicalEvaluation", "provider", e.target.value)} maxLength={160} /></label>
              <label className="config-field"><span>Outcome</span><input value={form.medicalEvaluation.outcome} onChange={(e) => setIn("medicalEvaluation", "outcome", e.target.value)} maxLength={1000} /></label>
            </>
          ) : null}
        </div>

        <p className="occupancy-muted ems-hint">Exposure records are confidential: you and health and safety officers can see them.</p>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : record ? "Save changes" : "Report exposure"}</button>
        </div>
      </form>
    </Modal>
  );
}
