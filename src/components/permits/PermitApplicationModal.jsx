import { useMemo, useState } from "react";
import { Modal } from "../shell/ui.jsx";
import { formatMoney } from "../../lib/permits/permitConstants.js";
import { newRequestId, permitsCall } from "../../lib/permits/permitsService.js";
import { ContactFields, ErrorBox, FormActions, useAction } from "./common.jsx";

/** New permit application, or edit one that isn't issued yet (`permit` set). */
export default function PermitApplicationModal({ departmentId, permit = null, types, occupancies, onClose, onDone }) {
  const editing = Boolean(permit);
  const [form, setForm] = useState(() => ({
    permitTypeId: permit?.permitTypeId || "",
    occupancyId: permit?.occupancyId || "",
    siteAddress: permit?.siteAddress || "",
    description: permit?.description || "",
    startDate: permit?.startDate || "",
    endDate: permit?.endDate || "",
    notes: permit?.notes || "",
    applicant: permit?.applicant || { name: "", company: "", phone: "", email: "", address: "" },
  }));
  const [requestId] = useState(() => newRequestId());
  const [occupancyQuery, setOccupancyQuery] = useState("");
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const activeTypes = types.filter((t) => t.active !== false);
  const type = types.find((t) => t.id === form.permitTypeId);
  const occupancyOptions = useMemo(() => {
    const q = occupancyQuery.trim().toLowerCase();
    return [...occupancies]
      .filter((o) => !q || `${o.name} ${o.address}`.toLowerCase().includes(q) || o.id === form.occupancyId)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .slice(0, 200);
  }, [occupancies, occupancyQuery, form.occupancyId]);

  function submit(e) {
    e.preventDefault();
    const application = { ...form };
    if (editing) {
      run(() => permitsCall(departmentId, "updateApplication", { permitId: permit.id, application }), "Application saved.");
    } else {
      run(() => permitsCall(departmentId, "createApplication", { requestId, application }), (r) => `Application ${r.applicationNumber} entered.`);
    }
  }

  return (
    <Modal title={editing ? `Edit application ${permit.applicationNumber}` : "New permit application"} onClose={onClose}>
      <form className="pmt-form" onSubmit={submit}>
        <ErrorBox error={error} />
        <div className="pmt-form-grid">
          <label className="config-field pmt-span-2">
            <span>Permit type *</span>
            <select value={form.permitTypeId} onChange={set("permitTypeId")} required disabled={editing}>
              <option value="">Choose…</option>
              {activeTypes.map((t) => <option key={t.id} value={t.id}>{t.name}{t.codeReference ? ` (${t.codeReference})` : ""}</option>)}
            </select>
            {!activeTypes.length ? <small className="occupancy-muted">No permit types yet. Add them on the Permit types tab.</small> : null}
            {type && !editing ? (
              <small className="occupancy-muted">
                Fee: {type.feeMode === "none" ? "none" : formatMoney(type.feeAmount)}{type.feeMode === "schedule" ? ` (${type.feeScheduleName}, current schedule amount applies)` : ""}
                {" · "}Term: {type.termDays ? `${type.termDays} days` : "no set expiration"}
                {(type.requiredInspections || []).length ? ` · Inspections: ${type.requiredInspections.map((r) => r.name).join(", ")}` : ""}
              </small>
            ) : null}
          </label>
          <label className="config-field">
            <span>Find occupancy</span>
            <input value={occupancyQuery} onChange={(e) => setOccupancyQuery(e.target.value)} placeholder="Name or address" />
          </label>
          <label className="config-field">
            <span>Occupancy</span>
            <select value={form.occupancyId} onChange={set("occupancyId")}>
              <option value="">Not in the Occupancies list</option>
              {occupancyOptions.map((o) => <option key={o.id} value={o.id}>{o.name}{o.address ? ` · ${o.address}` : ""}</option>)}
            </select>
          </label>
          {!form.occupancyId ? (
            <label className="config-field pmt-span-2">
              <span>Site address *</span>
              <input value={form.siteAddress} onChange={set("siteAddress")} maxLength={300} placeholder="Where the work or activity happens" />
              <small className="occupancy-muted">Inspections need an occupancy. Add the site in Occupancies to request one.</small>
            </label>
          ) : null}
          <label className="config-field pmt-span-2">
            <span>Work or activity *</span>
            <textarea rows={3} value={form.description} onChange={set("description")} maxLength={4000} required />
          </label>
          <label className="config-field"><span>Start date</span><input type="date" value={form.startDate} onChange={set("startDate")} /></label>
          <label className="config-field"><span>End date</span><input type="date" value={form.endDate} onChange={set("endDate")} /></label>
          <ContactFields title="Applicant" required value={form.applicant} onChange={(applicant) => setForm((p) => ({ ...p, applicant }))} />
          <label className="config-field pmt-span-2"><span>Internal notes</span><textarea rows={2} value={form.notes} onChange={set("notes")} maxLength={2000} /></label>
        </div>
        <p className="occupancy-muted">Upload plans, certificates of insurance and other documents from the application after it is saved.</p>
        <FormActions saving={saving} onCancel={onClose} submitLabel={editing ? "Save" : "Enter application"} disabled={!form.permitTypeId} />
      </form>
    </Modal>
  );
}
