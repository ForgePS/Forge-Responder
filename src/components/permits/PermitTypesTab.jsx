import { useState } from "react";
import { Plus, Settings2, Stamp } from "lucide-react";
import { Badge, Modal, Panel } from "../shell/ui.jsx";
import { FEE_MODES, PERMIT_CATEGORIES, formatMoney, permitCategoryLabel } from "../../lib/permits/permitConstants.js";
import { permitsCall } from "../../lib/permits/permitsService.js";
import { ErrorBox, FormActions, LinesField, splitLines, useAction } from "./common.jsx";

/** Common IFC 105.5 / 105.6 permits a department can start from. */
const SUGGESTED_TYPES = [
  { name: "Fireworks display", category: "operational", codeReference: "IFC 105.5.20", termDays: 30 },
  { name: "Open burning", category: "operational", codeReference: "IFC 105.5.33", termDays: 30 },
  { name: "Hot work operations", category: "operational", codeReference: "IFC 105.5.24", termDays: 365 },
  { name: "Tents and membrane structures", category: "operational", codeReference: "IFC 105.5.48", termDays: 30 },
  { name: "Places of assembly", category: "operational", codeReference: "IFC 105.5.37", termDays: 365 },
  { name: "Automatic fire sprinkler system", category: "construction", codeReference: "IFC 105.6.1", termDays: 180 },
  { name: "Fire alarm and detection systems", category: "construction", codeReference: "IFC 105.6.6", termDays: 180 },
  { name: "Fire pumps", category: "construction", codeReference: "IFC 105.6.7", termDays: 180 },
  { name: "Flammable and combustible liquids (tanks)", category: "construction", codeReference: "IFC 105.6.8", termDays: 180 },
];

function TypeModal({ departmentId, type, feeSchedules, inspectionTypes, onClose, onDone }) {
  const [form, setForm] = useState(() => ({
    name: type?.name || "",
    category: type?.category || "operational",
    codeReference: type?.codeReference || "",
    description: type?.description || "",
    feeMode: type?.feeMode || "none",
    feeAmount: type?.feeMode === "flat" ? String(type.feeAmount || "") : "",
    feeScheduleId: type?.feeScheduleId || "",
    termDays: String(type?.termDays ?? 365),
    renewable: type?.renewable !== false,
    requiredInspectionTypeIds: (type?.requiredInspections || []).map((r) => r.id),
    inspectionBeforeIssue: Boolean(type?.inspectionBeforeIssue),
    defaultConditions: (type?.defaultConditions || []).join("\n"),
    active: type?.active !== false,
  }));
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const toggleInspection = (id) => setForm((p) => ({
    ...p,
    requiredInspectionTypeIds: p.requiredInspectionTypeIds.includes(id) ? p.requiredInspectionTypeIds.filter((x) => x !== id) : [...p.requiredInspectionTypeIds, id],
  }));
  const schedules = feeSchedules.filter((s) => s.active !== false);

  return (
    <Modal title={type?.id ? `Edit ${type.name}` : "New permit type"} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => permitsCall(departmentId, "saveType", {
          type: {
            ...form, id: type?.id || undefined, feeAmount: Number(form.feeAmount || 0), termDays: Number(form.termDays || 0),
            defaultConditions: splitLines(form.defaultConditions),
          },
        }), `${form.name} saved.`);
      }}>
        <ErrorBox error={error} />
        {!type?.id ? (
          <label className="config-field">
            <span>Start from a common permit (optional)</span>
            <select value="" onChange={(e) => { const s = SUGGESTED_TYPES[Number(e.target.value)]; if (s) setForm((p) => ({ ...p, ...s, termDays: String(s.termDays) })); }}>
              <option value="">Choose…</option>
              {SUGGESTED_TYPES.map((s, i) => <option key={s.name} value={i}>{s.name} ({s.codeReference})</option>)}
            </select>
          </label>
        ) : null}
        <div className="pmt-form-grid">
          <label className="config-field"><span>Name *</span><input value={form.name} onChange={set("name")} maxLength={120} required /></label>
          <label className="config-field"><span>Kind *</span><select value={form.category} onChange={set("category")}>{PERMIT_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
          <label className="config-field"><span>Code reference</span><input value={form.codeReference} onChange={set("codeReference")} maxLength={80} placeholder="IFC 105.5.20" /></label>
          <label className="config-field"><span>Term (days)</span><input type="number" min="0" max="3650" value={form.termDays} onChange={set("termDays")} /><small className="occupancy-muted">0 = no set expiration</small></label>
          <label className="config-field pmt-span-2"><span>Description</span><textarea rows={2} value={form.description} onChange={set("description")} maxLength={1000} /></label>
          <label className="config-field"><span>Fee</span><select value={form.feeMode} onChange={set("feeMode")}>{FEE_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
          {form.feeMode === "flat" ? (
            <label className="config-field"><span>Amount *</span><input type="number" min="0.01" step="0.01" value={form.feeAmount} onChange={set("feeAmount")} required /></label>
          ) : null}
          {form.feeMode === "schedule" ? (
            <label className="config-field">
              <span>Fee schedule *</span>
              <select value={form.feeScheduleId} onChange={set("feeScheduleId")} required>
                <option value="">Choose…</option>
                {schedules.map((s) => <option key={s.id} value={s.id}>{s.name} · {formatMoney(s.amount)}</option>)}
              </select>
              {!schedules.length ? <small className="occupancy-muted">No fee schedules yet. Add one under Inspection Fees.</small> : null}
            </label>
          ) : null}
          <fieldset className="pmt-fieldset pmt-span-2">
            <legend>Required inspections</legend>
            <div className="pmt-chip-list">
              {inspectionTypes.map((t) => (
                <label key={t.id} className="pmt-chip"><input type="checkbox" checked={form.requiredInspectionTypeIds.includes(t.id)} onChange={() => toggleInspection(t.id)} /> {t.name}</label>
              ))}
            </div>
            {!inspectionTypes.length ? <small className="occupancy-muted">No inspection types yet. Set them up in Inspections configuration.</small> : null}
          </fieldset>
          <label className="pmt-check pmt-span-2"><input type="checkbox" checked={form.inspectionBeforeIssue} onChange={set("inspectionBeforeIssue")} disabled={!form.requiredInspectionTypeIds.length} /> Required inspections must pass before the permit is issued</label>
          <LinesField label="Standard conditions (copied to each application)" value={form.defaultConditions} onChange={(v) => setForm((p) => ({ ...p, defaultConditions: v }))} />
          <label className="pmt-check"><input type="checkbox" checked={form.renewable} onChange={set("renewable")} /> Renewable</label>
          <label className="pmt-check"><input type="checkbox" checked={form.active} onChange={set("active")} /> Taking applications</label>
        </div>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Save type" disabled={!form.name.trim()} />
      </form>
    </Modal>
  );
}

function SettingsModal({ departmentId, settings, onClose, onDone }) {
  const [form, setForm] = useState(() => ({
    applicationPrefix: settings?.applicationPrefix || "PA",
    permitPrefix: settings?.permitPrefix || "FP",
    reminderDays: (settings?.reminderDays || [30, 7]).join(", "),
    timeZone: settings?.timeZone || "America/Chicago",
    issuingOfficial: settings?.issuingOfficial || "",
    officialTitle: settings?.officialTitle ?? "Fire Marshal",
    permitFooter: settings?.permitFooter ?? "",
  }));
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  return (
    <Modal title="Permit settings" onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => {
        e.preventDefault();
        const reminderDays = form.reminderDays.split(/[\s,]+/).filter(Boolean).map(Number);
        run(() => permitsCall(departmentId, "saveSettings", { settings: { ...form, reminderDays } }), "Permit settings saved.");
      }}>
        <ErrorBox error={error} />
        <div className="pmt-form-grid">
          <label className="config-field"><span>Application number prefix</span><input value={form.applicationPrefix} onChange={set("applicationPrefix")} maxLength={12} /><small className="occupancy-muted">{form.applicationPrefix.toUpperCase()}-{new Date().getFullYear()}-0001</small></label>
          <label className="config-field"><span>Permit number prefix</span><input value={form.permitPrefix} onChange={set("permitPrefix")} maxLength={12} /><small className="occupancy-muted">{form.permitPrefix.toUpperCase()}-{new Date().getFullYear()}-0001</small></label>
          <label className="config-field"><span>Remind before expiration (days)</span><input value={form.reminderDays} onChange={set("reminderDays")} placeholder="30, 7" /><small className="occupancy-muted">Permit managers get a notification on each.</small></label>
          <label className="config-field"><span>Time zone</span><input value={form.timeZone} onChange={set("timeZone")} placeholder="America/Chicago" /></label>
          <label className="config-field"><span>Signing official</span><input value={form.issuingOfficial} onChange={set("issuingOfficial")} maxLength={120} placeholder="Defaults to the person issuing" /></label>
          <label className="config-field"><span>Title</span><input value={form.officialTitle} onChange={set("officialTitle")} maxLength={120} /></label>
          <label className="config-field pmt-span-2"><span>Text at the bottom of each permit</span><textarea rows={3} value={form.permitFooter} onChange={set("permitFooter")} maxLength={1000} /></label>
        </div>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Save settings" />
      </form>
    </Modal>
  );
}

/** Permit types and settings. */
export default function PermitTypesTab({ departmentId, types, settings, feeSchedules, inspectionTypes, canConfig, onMessage }) {
  const [modal, setModal] = useState(null);
  const done = (text) => { setModal(null); onMessage(text); };
  const sorted = [...types].sort((a, b) => (a.category || "").localeCompare(b.category || "") || String(a.name).localeCompare(String(b.name)));
  return (
    <>
      <Panel title="Permit types" icon={Stamp}
        action={canConfig ? (
          <div className="pmt-actions">
            <button type="button" className="secondary-button" onClick={() => setModal({ kind: "settings" })}><Settings2 size={14} /> Settings</button>
            <button type="button" className="primary-button" onClick={() => setModal({ kind: "type", type: null })}><Plus size={14} /> New type</button>
          </div>
        ) : null}>
        <div className="data-table-wrap">
          <table className="pmt-table">
            <thead><tr><th>Type</th><th>Kind</th><th>Fee</th><th>Term</th><th>Required inspections</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {sorted.map((t) => (
                <tr key={t.id}>
                  <td><strong>{t.name}</strong>{t.codeReference ? <small className="pmt-block occupancy-muted">{t.codeReference}</small> : null}</td>
                  <td>{permitCategoryLabel(t.category)}</td>
                  <td className="pmt-num">{t.feeMode === "none" ? "None" : formatMoney(t.feeAmount)}{t.feeMode === "schedule" ? <small className="pmt-block occupancy-muted">{t.feeScheduleName}</small> : null}</td>
                  <td>{t.termDays ? `${t.termDays} days` : "No set expiration"}{t.renewable === false ? <small className="pmt-block occupancy-muted">Not renewable</small> : null}</td>
                  <td>{(t.requiredInspections || []).map((r) => r.name).join(", ") || "—"}{t.inspectionBeforeIssue ? <small className="pmt-block occupancy-muted">Before issue</small> : null}</td>
                  <td><Badge tone={t.active === false ? "neutral" : "success"}>{t.active === false ? "Inactive" : "Active"}</Badge></td>
                  <td>{canConfig ? <button type="button" className="link-button" onClick={() => setModal({ kind: "type", type: t })}>Edit</button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!types.length ? <div className="empty-table">No permit types yet.{canConfig ? " Add the permits your department issues." : ""}</div> : null}
        </div>
      </Panel>
      {modal?.kind === "type" ? <TypeModal departmentId={departmentId} type={modal.type} feeSchedules={feeSchedules} inspectionTypes={inspectionTypes} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "settings" ? <SettingsModal departmentId={departmentId} settings={settings} onClose={() => setModal(null)} onDone={done} /> : null}
    </>
  );
}
