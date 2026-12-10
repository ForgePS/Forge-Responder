import { useState } from "react";
import { Modal } from "../shell/ui.jsx";
import { CATEGORY_LABELS, CYLINDER_TYPES, itemTitle } from "../../lib/ppe/ppeDisplay.js";
import { describeError, newRequestId, saveItem } from "../../lib/ppe/ppeService.js";
import AssigneeFields, { EMPTY_ASSIGNEE } from "./AssigneeFields.jsx";

const EMPTY = {
  itemNumber: "", category: "", manufacturer: "", model: "", serialNumber: "", size: "", color: "", manufactureDate: "",
  inServiceDate: "", purchaseDate: "", purchaseCost: "", nfpaEdition: "", cylinderType: "", cylinderCapacity: "", notes: "",
};
const blank = (v) => (v === null || v === undefined ? "" : String(v));

/** Add a gear item or SCBA part, or edit one's details. Status, assignment and care dates change through actions. */
export default function GearFormModal({ departmentId, record, categories, personnel, stations, onClose, onDone }) {
  const editing = Boolean(record?.id);
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState(() => {
    const base = { ...EMPTY, category: categories[0] || "" };
    for (const key of Object.keys(EMPTY)) if (record?.[key] !== undefined) base[key] = blank(record[key]);
    return base;
  });
  const [assignee, setAssignee] = useState({ ...EMPTY_ASSIGNEE });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const cylinder = form.category === "scba_cylinder";

  async function save(event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const item = { ...form, ...(editing ? { id: record.id } : { assignee }) };
      const { itemId } = await saveItem(departmentId, requestId, item);
      onDone(editing ? `Saved ${itemTitle(form)}.` : `Added ${itemTitle(form)}.`, itemId);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  const field = (key, label, { required = false, type = "text", max = 120, wide = false, hint = "", ...rest } = {}) => (
    <label className={`config-field${wide ? " ems-span-2" : ""}`}>
      <span>{label}{required ? " *" : ""}</span>
      <input type={type} value={form[key]} onChange={set(key)} maxLength={type === "text" ? max : undefined} required={required} {...rest} />
      {hint ? <small className="occupancy-muted">{hint}</small> : null}
    </label>
  );

  return (
    <Modal title={editing ? `Edit ${itemTitle(record)}` : "Add gear"} onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <div className="ems-form-grid">
          <label className="config-field">
            <span>Kind *</span>
            <select value={form.category} onChange={set("category")} required>
              {categories.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </select>
          </label>
          {field("itemNumber", "ID number", { max: 60, hint: "The department's number on the label. The serial number is used if blank." })}
          {field("manufacturer", "Manufacturer")}
          {field("model", "Model")}
          {field("serialNumber", "Serial number", { max: 80 })}
          {field("size", "Size", { max: 40 })}
          {field("manufactureDate", "Manufacture date", { type: "date", hint: "From the item's label. Retirement is counted from this date." })}
          {field("inServiceDate", "In-service date", { type: "date" })}
          {field("nfpaEdition", "NFPA edition on the label", { max: 40, placeholder: "e.g. NFPA 1970 (2024)" })}
          {field("color", "Color", { max: 40 })}
          {cylinder ? (
            <>
              <label className="config-field">
                <span>Cylinder type *</span>
                <select value={form.cylinderType} onChange={set("cylinderType")} required>
                  <option value="">Choose</option>
                  {CYLINDER_TYPES.map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}
                </select>
              </label>
              {field("cylinderCapacity", "Capacity / rating", { max: 40, placeholder: "e.g. 45 min, 4500 psi" })}
            </>
          ) : null}
          {field("purchaseDate", "Purchase date", { type: "date" })}
          {field("purchaseCost", "Purchase cost ($)", { type: "number", step: "0.01", min: "0", inputMode: "decimal" })}
          <label className="config-field ems-span-2"><span>Notes</span><textarea rows={2} value={form.notes} onChange={set("notes")} maxLength={2000} /></label>
        </div>
        {!editing ? (
          <>
            <h3 className="ems-subhead">Who has it</h3>
            <AssigneeFields value={assignee} onChange={setAssignee} personnel={personnel} stations={stations} />
          </>
        ) : null}
        <div className="ems-row-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : editing ? "Save" : "Add"}</button>
        </div>
      </form>
    </Modal>
  );
}
