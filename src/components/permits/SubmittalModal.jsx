import { useMemo, useState } from "react";
import { Modal } from "../shell/ui.jsx";
import { PLAN_REVIEW_TYPES, localToday } from "../../lib/permits/permitConstants.js";
import { newRequestId, planReviewCall } from "../../lib/permits/permitsService.js";
import { ContactFields, ErrorBox, FormActions, useAction } from "./common.jsx";

const EMPTY_CONTACT = { name: "", company: "", phone: "", email: "", address: "" };

/** New plan review submittal, or edit an open one (`submittal` set). */
export default function SubmittalModal({ departmentId, submittal = null, occupancies, permits, onClose, onDone }) {
  const editing = Boolean(submittal);
  const [form, setForm] = useState(() => ({
    projectName: submittal?.projectName || "",
    projectType: submittal?.projectType || "new_construction",
    occupancyId: submittal?.occupancyId || "",
    siteAddress: submittal?.siteAddress || "",
    description: submittal?.description || "",
    valuation: submittal?.valuation ?? "",
    buildingPermitNumber: submittal?.buildingPermitNumber || "",
    permitId: submittal?.permitId || "",
    receivedOn: localToday(),
    applicant: submittal?.applicant || EMPTY_CONTACT,
    contractor: submittal?.contractor || EMPTY_CONTACT,
  }));
  const [requestId] = useState(() => newRequestId());
  const [occupancyQuery, setOccupancyQuery] = useState("");
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const occupancyOptions = useMemo(() => {
    const q = occupancyQuery.trim().toLowerCase();
    return [...occupancies]
      .filter((o) => !q || `${o.name} ${o.address}`.toLowerCase().includes(q) || o.id === form.occupancyId)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .slice(0, 200);
  }, [occupancies, occupancyQuery, form.occupancyId]);
  const constructionPermits = permits.filter((p) => p.typeSnapshot?.category === "construction" && !["denied", "withdrawn"].includes(p.status));

  function submit(e) {
    e.preventDefault();
    const payload = { ...form, valuation: form.valuation === "" ? "" : Number(form.valuation) };
    if (editing) run(() => planReviewCall(departmentId, "updateSubmittal", { submittalId: submittal.id, submittal: payload }), "Submittal saved.");
    else run(() => planReviewCall(departmentId, "createSubmittal", { requestId, submittal: payload }), (r) => `Submittal ${r.submittalNumber} received.`);
  }

  return (
    <Modal title={editing ? `Edit ${submittal.submittalNumber}` : "Receive plans for review"} onClose={onClose}>
      <form className="pmt-form" onSubmit={submit}>
        <ErrorBox error={error} />
        <div className="pmt-form-grid">
          <label className="config-field pmt-span-2"><span>Project *</span><input value={form.projectName} onChange={set("projectName")} maxLength={200} required /></label>
          <label className="config-field"><span>Type *</span><select value={form.projectType} onChange={set("projectType")}>{PLAN_REVIEW_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
          {!editing ? <label className="config-field"><span>Received on</span><input type="date" value={form.receivedOn} max={localToday()} onChange={set("receivedOn")} /></label> : <span />}
          <label className="config-field"><span>Find occupancy</span><input value={occupancyQuery} onChange={(e) => setOccupancyQuery(e.target.value)} placeholder="Name or address" /></label>
          <label className="config-field">
            <span>Occupancy</span>
            <select value={form.occupancyId} onChange={set("occupancyId")}>
              <option value="">Not in the Occupancies list</option>
              {occupancyOptions.map((o) => <option key={o.id} value={o.id}>{o.name}{o.address ? ` · ${o.address}` : ""}</option>)}
            </select>
          </label>
          {!form.occupancyId ? (
            <label className="config-field pmt-span-2">
              <span>Project address *</span>
              <input value={form.siteAddress} onChange={set("siteAddress")} maxLength={300} />
              <small className="occupancy-muted">The acceptance inspection needs an occupancy; add the building to Occupancies before then.</small>
            </label>
          ) : null}
          <label className="config-field pmt-span-2"><span>Scope of work</span><textarea rows={3} value={form.description} onChange={set("description")} maxLength={4000} /></label>
          <label className="config-field"><span>Valuation ($)</span><input type="number" min="0" step="1" value={form.valuation} onChange={set("valuation")} /></label>
          <label className="config-field"><span>Building permit number</span><input value={form.buildingPermitNumber} onChange={set("buildingPermitNumber")} maxLength={60} /></label>
          <label className="config-field pmt-span-2">
            <span>Fire construction permit</span>
            <select value={form.permitId} onChange={set("permitId")}>
              <option value="">None</option>
              {constructionPermits.map((p) => <option key={p.id} value={p.id}>{p.permitNumber || p.applicationNumber} · {p.typeSnapshot?.name} · {p.address}</option>)}
            </select>
          </label>
          <ContactFields title="Applicant / design professional" required value={form.applicant} onChange={(applicant) => setForm((p) => ({ ...p, applicant }))} />
          <ContactFields title="Contractor" value={form.contractor} onChange={(contractor) => setForm((p) => ({ ...p, contractor }))} />
        </div>
        <p className="occupancy-muted">Upload the plan set (PDF) from the submittal after it is saved.</p>
        <FormActions saving={saving} onCancel={onClose} submitLabel={editing ? "Save" : "Receive plans"} disabled={!form.projectName.trim()} />
      </form>
    </Modal>
  );
}
