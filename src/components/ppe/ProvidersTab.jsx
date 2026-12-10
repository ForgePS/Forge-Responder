import { useState } from "react";
import { BadgeCheck, Building2, Pencil, Plus } from "lucide-react";
import { Badge, Modal, Panel } from "../shell/ui.jsx";
import { PROVIDER_SERVICE_LABELS, dueState, formatDate } from "../../lib/ppe/ppeDisplay.js";
import { describeError, saveProvider } from "../../lib/ppe/ppeService.js";

const EMPTY = {
  name: "", contactName: "", phone: "", email: "", address: "", accountNumber: "", services: [],
  verifiedIsp: false, verifiedBy: "", verifiedThrough: "", notes: "", active: true,
};

function ProviderForm({ departmentId, record, onClose, onDone }) {
  const [form, setForm] = useState(() => ({ ...EMPTY, ...(record || {}) }));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const toggleService = (s) => setForm((p) => ({ ...p, services: p.services.includes(s) ? p.services.filter((x) => x !== s) : [...p.services, s] }));

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await saveProvider(departmentId, { ...form, id: record?.id || "" });
      onDone(`Saved ${form.name}.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  const input = (key, label, { required = false, type = "text", max = 120, wide = false } = {}) => (
    <label className={`config-field${wide ? " ems-span-2" : ""}`}>
      <span>{label}{required ? " *" : ""}</span>
      <input type={type} value={form[key]} onChange={set(key)} maxLength={max} required={required} />
    </label>
  );
  return (
    <Modal title={record ? `Edit ${record.name}` : "Add a service provider"} onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <div className="ems-form-grid">
          {input("name", "Name", { required: true, wide: true })}
          {input("contactName", "Contact")}
          {input("phone", "Phone", { type: "tel", max: 40 })}
          {input("email", "Email", { type: "email", max: 160 })}
          {input("accountNumber", "Our account number", { max: 60 })}
          {input("address", "Address", { wide: true, max: 300 })}
          <fieldset className="ems-fieldset ems-span-2">
            <legend>Services</legend>
            <div className="ems-chip-list">
              {Object.entries(PROVIDER_SERVICE_LABELS).map(([k, label]) => (
                <label key={k} className="ems-inline-check"><input type="checkbox" checked={form.services.includes(k)} onChange={() => toggleService(k)} /> {label}</label>
              ))}
            </div>
          </fieldset>
          <label className="ems-check ems-span-2"><input type="checkbox" checked={form.verifiedIsp} onChange={set("verifiedIsp")} /> Verified Independent Service Provider</label>
          {form.verifiedIsp ? (
            <>
              {input("verifiedBy", "Verified by", { required: true })}
              {input("verifiedThrough", "Verified through", { type: "date" })}
            </>
          ) : null}
          <label className="config-field ems-span-2"><span>Notes</span><textarea rows={2} value={form.notes} onChange={set("notes")} maxLength={2000} /></label>
          {record ? <label className="ems-check ems-span-2"><input type="checkbox" checked={form.active} onChange={set("active")} /> Active (can be sent work)</label> : null}
        </div>
        <div className="ems-row-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

/** The service providers directory: who cleans, inspects, repairs and tests gear, and whether they are a verified ISP. */
export default function ProvidersTab({ departmentId, providers, canManage, onMessage }) {
  const [editing, setEditing] = useState(null);
  const sorted = providers.slice().sort((a, b) => (a.active === false) - (b.active === false) || a.name.localeCompare(b.name));
  return (
    <Panel title="Service providers" icon={Building2}
      action={canManage ? <button type="button" className="primary-button" onClick={() => setEditing({})}><Plus size={14} /> Add provider</button> : null}>
      <div className="data-table-wrap">
        <table className="ems-table">
          <thead><tr><th>Provider</th><th>Contact</th><th>Services</th><th>Verified ISP</th>{canManage ? <th /> : null}</tr></thead>
          <tbody>
            {sorted.map((p) => {
              const lapse = p.verifiedIsp && p.verifiedThrough ? dueState(p.verifiedThrough) : "";
              return (
                <tr key={p.id}>
                  <td><strong>{p.name}</strong>{p.active === false ? <small className="ems-block occupancy-muted">Inactive</small> : null}</td>
                  <td>{[p.contactName, p.phone, p.email].filter(Boolean).join(" · ")}</td>
                  <td>{(p.services || []).map((s) => PROVIDER_SERVICE_LABELS[s]).join(", ")}</td>
                  <td>
                    {p.verifiedIsp ? (
                      <div className="ems-badges">
                        <Badge tone={lapse === "overdue" ? "critical" : "success"}><BadgeCheck size={12} /> {p.verifiedBy}</Badge>
                        {p.verifiedThrough ? <Badge tone={lapse ? "warning" : "neutral"}>{lapse === "overdue" ? "Lapsed" : "Through"} {formatDate(p.verifiedThrough)}</Badge> : null}
                      </div>
                    ) : "No"}
                  </td>
                  {canManage ? <td><button type="button" className="secondary-button" onClick={() => setEditing(p)}><Pencil size={14} /> Edit</button></td> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!providers.length ? <div className="empty-table">No service providers yet.{canManage ? " Add the companies that clean, inspect, repair or test your gear." : ""}</div> : null}
      </div>
      {editing ? (
        <ProviderForm departmentId={departmentId} record={editing.id ? editing : null} onClose={() => setEditing(null)}
          onDone={(text) => { setEditing(null); onMessage(text); }} />
      ) : null}
    </Panel>
  );
}
