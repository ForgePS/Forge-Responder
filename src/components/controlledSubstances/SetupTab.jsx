import { useEffect, useState } from "react";
import { Settings } from "lucide-react";
import { Modal, Panel } from "../shell/ui.jsx";
import { CONTAINER_TYPE_LABELS } from "../../lib/controlledSubstances/reports.js";
import { describeError, saveContainer, saveControlledSettings } from "../../lib/controlledSubstances/service.js";

/** Managers: safes, unit boxes and drug bags, and the registrant and witness settings. */
export default function SetupTab({ departmentId, containers, balances, settings, onMessage }) {
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ registrantName: "", deaRegistrationNumber: "", registrantAddress: "", witnessMinutes: 30 });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (settings) setForm({ registrantName: settings.registrantName || "", deaRegistrationNumber: settings.deaRegistrationNumber || "", registrantAddress: settings.registrantAddress || "", witnessMinutes: settings.witnessMinutes || 30 });
  }, [settings]);
  const set = (k) => (e) => setForm((p) => ({ ...p, [k]: e.target.value }));
  const units = (id) => balances.filter((b) => b.containerId === id).reduce((s, b) => s + (b.quantity || 0), 0);

  async function saveSettings(ev) {
    ev.preventDefault();
    setSaving(true);
    setError("");
    try {
      await saveControlledSettings(departmentId, { ...form, witnessMinutes: Number(form.witnessMinutes) });
      onMessage("Settings saved.");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Panel title="Containers" icon={Settings} action={<button type="button" className="primary-button" onClick={() => setEditing({ type: "vault" })}>Add container</button>}>
        <div className="data-table-wrap">
          <table className="ems-table">
            <thead><tr><th>Name</th><th>Type</th><th>Station / unit</th><th>Units</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {[...containers].sort((a, b) => a.name.localeCompare(b.name)).map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td><td>{CONTAINER_TYPE_LABELS[c.type]}</td><td>{[c.stationName, c.unitName].filter(Boolean).join(" · ")}</td>
                  <td className="ems-num">{units(c.id)}</td><td>{c.active === false ? "Out of use" : "In use"}</td>
                  <td><button type="button" className="secondary-button" onClick={() => setEditing(c)}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!containers.length ? <div className="empty-table">No containers yet.</div> : null}
        </div>
        <p className="occupancy-muted">Seals are put on and checked from the On hand tab, with a witness.</p>
      </Panel>
      <Panel title="Registrant and witnesses" icon={Settings}>
        <form className="ems-form" onSubmit={saveSettings}>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          <div className="ems-form-grid">
            <label className="config-field"><span>Registrant name (on reports)</span><input value={form.registrantName} onChange={set("registrantName")} maxLength={160} /></label>
            <label className="config-field"><span>DEA registration number</span><input value={form.deaRegistrationNumber} onChange={set("deaRegistrationNumber")} maxLength={12} /></label>
            <label className="config-field ems-span-2"><span>Registered address</span><input value={form.registrantAddress} onChange={set("registrantAddress")} maxLength={300} /></label>
            <label className="config-field">
              <span>Minutes to witness an action</span>
              <input type="number" min={5} max={240} step={1} value={form.witnessMinutes} onChange={set("witnessMinutes")} />
              <small className="occupancy-muted">After this, a waiting action expires and the units it held are released.</small>
            </label>
          </div>
          <div className="df-actions"><button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save settings"}</button></div>
        </form>
      </Panel>
      {editing ? <ContainerModal departmentId={departmentId} container={editing} onClose={() => setEditing(null)} onDone={(t) => { setEditing(null); onMessage(t); }} /> : null}
    </>
  );
}

function ContainerModal({ departmentId, container, onClose, onDone }) {
  const [form, setForm] = useState({ name: "", stationName: "", unitName: "", notes: "", active: true, ...container });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setForm((p) => ({ ...p, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  async function save(ev) {
    ev.preventDefault();
    setSaving(true);
    setError("");
    try {
      await saveContainer(departmentId, { id: container.id || "", name: form.name, type: form.type, stationName: form.stationName, unitName: form.unitName, notes: form.notes, active: form.active !== false });
      onDone(`${form.name} saved.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal title={container.id ? `Edit ${container.name}` : "Add a container"} onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <div className="ems-form-grid">
          <label className="config-field"><span>Name *</span><input value={form.name} onChange={set("name")} maxLength={120} required /></label>
          <label className="config-field">
            <span>Type *</span>
            <select value={form.type} onChange={set("type")}>{Object.entries(CONTAINER_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </label>
          <label className="config-field"><span>Station</span><input value={form.stationName} onChange={set("stationName")} maxLength={120} /></label>
          <label className="config-field"><span>Unit</span><input value={form.unitName} onChange={set("unitName")} maxLength={60} /></label>
          <label className="config-field ems-span-2"><span>Notes</span><input value={form.notes} onChange={set("notes")} maxLength={500} /></label>
          {container.id ? <label className="config-field"><span>In use</span><input type="checkbox" checked={form.active !== false} onChange={set("active")} /></label> : null}
        </div>
        <div className="df-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}
