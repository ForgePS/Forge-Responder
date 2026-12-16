import { useMemo, useState } from "react";
import { CheckCircle2, Pencil, Undo2, XCircle } from "lucide-react";
import { Modal } from "../shell/ui.jsx";
import {
  HEALTH_RECORD_TYPES, HEALTH_RESULTS, HEALTH_SUBTYPES, addMonths, formatDate, healthRecordLabel,
  intervalMonths, isOwnRecordForUser, memberMayChange, personLabel, todayIso,
} from "../../lib/exposures/exposureLogic.js";
import {
  attachDocument, newRequestId, removeDocument, saveHealthRecord, saveMyHealthRecord, verifyHealthRecord, voidHealthRecord,
  withdrawMyHealthRecord,
} from "../../lib/exposures/exposureService.js";
import { DocumentList, ErrorNote, HealthStatusBadge, useAction } from "./exposureUi.jsx";

const blank = (personnelId = "") => ({
  personnelId, type: "physical", subtype: "", otherLabel: "", date: todayIso(), result: "cleared",
  restrictions: "", provider: "", doseNumber: "", nextDueDate: "", notes: "",
});

/**
 * Record a physical, screening, vaccination or clearance, or correct one. With
 * `selfService` the member adds or corrects their own record (no member picker: the
 * server files it under the caller's own personnel record) and it waits for verification.
 */
export function HealthRecordFormModal({ departmentId, record = null, people = [], personnelId = "", settings, selfService = false, onClose, onDone }) {
  const [form, setForm] = useState(() => (record
    ? { ...blank(), ...record, doseNumber: record.doseNumber ?? "", nextDueDate: record.nextDueComputed ? "" : record.nextDueDate || "", expectedUpdatedAt: record.updatedAt }
    : blank(personnelId)));
  const [requestId] = useState(() => newRequestId());
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const subtypes = HEALTH_SUBTYPES[form.type];
  const sortedPeople = useMemo(() => people.filter((p) => p?.id).map((p) => ({ id: p.id, name: personLabel(p) })).sort((a, b) => a.name.localeCompare(b.name)), [people]);
  const computedDue = addMonths(form.date, intervalMonths(form.type, form.subtype, settings));

  return (
    <Modal title={record ? "Edit health record" : selfService ? "Add my health record" : "Add a health record"} onClose={onClose}>
      <form className="ems-form" onSubmit={(e) => {
        e.preventDefault();
        const payload = { ...form, doseNumber: form.doseNumber === "" ? null : Number(form.doseNumber) };
        if (selfService) {
          delete payload.personnelId;
          run(() => saveMyHealthRecord(departmentId, payload, requestId), `${record ? "Changes saved" : "Health record sent"}. It counts toward what's due once your health and safety officer verifies it.`);
        } else {
          run(() => saveHealthRecord(departmentId, payload, requestId), (r) => `Health record saved.${r?.nextDueDate ? ` Next due ${formatDate(r.nextDueDate)}.` : ""}`);
        }
      }}>
        <ErrorNote error={error} />
        {selfService ? (
          <p className="occupancy-muted">For a physical, screening, vaccination or clearance you had outside the department. A health and safety officer checks it before it counts toward what's due. You can change or withdraw it until then. Attach the document (a vaccination card or clinic note) after saving.</p>
        ) : null}
        <div className="ems-form-grid">
          {selfService ? null : (
            <label className="config-field ems-span-2">
              <span>Member *</span>
              <select value={form.personnelId} onChange={set("personnelId")} required>
                <option value="">{record ? record.memberName : "Choose…"}</option>
                {sortedPeople.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <label className="config-field">
            <span>Record *</span>
            <select value={form.type} onChange={(e) => setForm((p) => ({ ...p, type: e.target.value, subtype: "", result: e.target.value === "vaccination" ? "completed" : p.result }))}>
              {Object.entries(HEALTH_RECORD_TYPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </label>
          {subtypes ? (
            <label className="config-field">
              <span>{form.type === "vaccination" ? "Vaccine" : "Screening"} *</span>
              <select value={form.subtype} onChange={set("subtype")} required>
                <option value="">Choose…</option>
                {Object.entries(subtypes).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </label>
          ) : null}
          {form.type === "other" || form.subtype === "other" ? (
            <label className="config-field"><span>What was it? *</span><input value={form.otherLabel} onChange={set("otherLabel")} maxLength={120} required /></label>
          ) : null}
          {form.type === "vaccination" ? (
            <label className="config-field"><span>Dose number</span><input type="number" min="1" max="10" value={form.doseNumber} onChange={set("doseNumber")} /></label>
          ) : null}
          <label className="config-field"><span>Date *</span><input type="date" value={form.date} onChange={set("date")} max={todayIso()} required /></label>
          <label className="config-field">
            <span>Result</span>
            <select value={form.result} onChange={set("result")}>
              {Object.entries(HEALTH_RESULTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          {form.result === "restricted" ? (
            <label className="config-field ems-span-2"><span>Restrictions</span><input value={form.restrictions} onChange={set("restrictions")} maxLength={500} /></label>
          ) : null}
          <label className="config-field"><span>Provider</span><input value={form.provider} onChange={set("provider")} maxLength={160} placeholder="Clinic or physician" /></label>
          <label className="config-field">
            <span>Next due</span>
            <input type="date" value={form.nextDueDate} onChange={set("nextDueDate")} />
            <small className="occupancy-muted">{form.nextDueDate ? "Set by hand." : computedDue ? `Leave blank for ${formatDate(computedDue)}.` : "Doesn't repeat unless you set a date."}</small>
          </label>
          <label className="config-field ems-span-2"><span>Notes</span><textarea rows={2} value={form.notes} onChange={set("notes")} maxLength={2000} /></label>
        </div>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * One health record with its documents. Officers who manage records edit, void and
 * attach records on file, and verify or reject a member's pending record. With
 * `selfService` (the portal) the member edits, withdraws and attaches to their own
 * record while it is pending (not with `readOnly`: a member without reportExposure only
 * sees their record).
 */
export function HealthRecordDetailModal({ departmentId, record, canManage, uid, personnelId = "", selfService = false, readOnly = false, onEdit, onClose, onMessage }) {
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [removing, setRemoving] = useState(null);
  const [removeReason, setRemoveReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawReason, setWithdrawReason] = useState("");
  const { error, saving, run } = useAction((m) => onMessage?.(m));
  const status = record.status || "active";
  const onFile = status === "active";
  const pending = status === "pending";
  const officer = canManage && !selfService;
  const memberCanChange = selfService && !readOnly && memberMayChange(record, { uid, personnelId });
  const ownRecord = isOwnRecordForUser(record, { uid, personnelId });
  return (
    <Modal title={healthRecordLabel(record)} onClose={onClose}>
      <ErrorNote error={error} />
      <div className="exposure-detail-head">
        <strong>{record.memberName}</strong> <HealthStatusBadge status={status} />
        {officer && onFile ? (
          <div className="ems-row-actions">
            <button type="button" className="secondary-button" onClick={onEdit}><Pencil size={14} /> Edit</button>
            <button type="button" className="link-button" onClick={() => setVoiding(true)}><XCircle size={14} /> Void</button>
          </div>
        ) : null}
        {officer && pending && !ownRecord ? (
          <div className="ems-row-actions">
            <button type="button" className="primary-button" disabled={saving}
              onClick={() => run(() => verifyHealthRecord(departmentId, record.id, "verify", { expectedUpdatedAt: record.updatedAt }), "Health record verified. It now counts toward what's due.")}>
              <CheckCircle2 size={14} /> Verify
            </button>
            <button type="button" className="link-button" onClick={() => setRejecting(true)}><XCircle size={14} /> Reject</button>
          </div>
        ) : null}
        {memberCanChange ? (
          <div className="ems-row-actions">
            <button type="button" className="secondary-button" onClick={onEdit}><Pencil size={14} /> Edit</button>
            <button type="button" className="link-button" onClick={() => setWithdrawing(true)}><Undo2 size={14} /> Withdraw</button>
          </div>
        ) : null}
      </div>
      {officer && pending && ownRecord ? <p className="occupancy-muted">You added this record yourself. Another officer needs to verify it.</p> : null}
      {selfService && pending ? <p className="occupancy-muted">Waiting for a health and safety officer to verify it. It doesn't count toward what's due until then.</p> : null}
      {rejecting ? (
        <div className="exposure-inline-box">
          <label className="config-field"><span>Why isn't it accepted? (the member sees this) *</span><input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} maxLength={500} /></label>
          <div className="df-actions">
            <button type="button" className="secondary-button" onClick={() => setRejecting(false)} disabled={saving}>Cancel</button>
            <button type="button" className="primary-button" disabled={saving || !rejectReason.trim()}
              onClick={async () => { if (await run(() => verifyHealthRecord(departmentId, record.id, "reject", { reason: rejectReason, expectedUpdatedAt: record.updatedAt }), "Health record rejected.")) setRejecting(false); }}>Reject record</button>
          </div>
        </div>
      ) : null}
      {withdrawing ? (
        <div className="exposure-inline-box">
          <label className="config-field"><span>Why withdraw it? (optional)</span><input value={withdrawReason} onChange={(e) => setWithdrawReason(e.target.value)} maxLength={500} /></label>
          <div className="df-actions">
            <button type="button" className="secondary-button" onClick={() => setWithdrawing(false)} disabled={saving}>Cancel</button>
            <button type="button" className="primary-button" disabled={saving}
              onClick={async () => { if (await run(() => withdrawMyHealthRecord(departmentId, record.id, withdrawReason), "Health record withdrawn.")) setWithdrawing(false); }}>Withdraw record</button>
          </div>
        </div>
      ) : null}
      {voiding ? (
        <div className="exposure-inline-box">
          <label className="config-field"><span>Why void it? *</span><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></label>
          <div className="df-actions">
            <button type="button" className="secondary-button" onClick={() => setVoiding(false)} disabled={saving}>Cancel</button>
            <button type="button" className="primary-button" disabled={saving || !reason.trim()}
              onClick={async () => { if (await run(() => voidHealthRecord(departmentId, record.id, reason), "Health record voided.")) setVoiding(false); }}>Void record</button>
          </div>
        </div>
      ) : null}
      <dl className="ems-detail-list">
        <dt>Date</dt><dd>{formatDate(record.date)}</dd>
        <dt>Result</dt><dd>{HEALTH_RESULTS[record.result] || record.result}{record.restrictions ? `: ${record.restrictions}` : ""}</dd>
        {record.provider ? <><dt>Provider</dt><dd>{record.provider}</dd></> : null}
        <dt>Next due</dt><dd>{record.nextDueDate ? formatDate(record.nextDueDate) : "Doesn't repeat"}</dd>
        {record.notes ? <><dt>Notes</dt><dd>{record.notes}</dd></> : null}
        <dt>{record.source === "member" ? "Added by the member" : "Recorded"}</dt><dd>{formatDate(String(record.createdAt || "").slice(0, 10))} by {record.createdByName}</dd>
        {record.verification?.status === "verified" ? <><dt>Verified</dt><dd>{formatDate(String(record.verification.at || "").slice(0, 10))} by {record.verification.byName}</dd></> : null}
        {record.verification?.status === "rejected" ? <><dt>Not accepted</dt><dd>{record.verification.byName}: {record.verification.reason}</dd></> : null}
        {status === "withdrawn" ? <><dt>Withdrawn</dt><dd>{formatDate(String(record.withdrawnAt || "").slice(0, 10))}{record.withdrawReason ? `: ${record.withdrawReason}` : ""}</dd></> : null}
        {status === "voided" ? <><dt>Voided</dt><dd>{record.voidedByName}: {record.voidReason}</dd></> : null}
      </dl>
      <h3 className="ems-subhead">Documents</h3>
      <DocumentList documents={record.documents || []} busy={saving} canAttach={(officer && (onFile || pending)) || memberCanChange} canRemove={officer}
        onAttach={async (file, label) => Boolean(await run(() => attachDocument(departmentId, "health", record, file, { uid, label }), "Document attached."))}
        onRemove={(d) => setRemoving(d)} />
      {removing ? (
        <div className="exposure-inline-box">
          <label className="config-field"><span>Why remove {removing.name}? *</span><input value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} maxLength={300} /></label>
          <div className="df-actions">
            <button type="button" className="secondary-button" onClick={() => setRemoving(null)} disabled={saving}>Cancel</button>
            <button type="button" className="primary-button" disabled={saving || !removeReason.trim()}
              onClick={async () => { if (await run(() => removeDocument(departmentId, "health", record.id, removing.id, removeReason), "Document removed.")) setRemoving(null); }}>Remove document</button>
          </div>
        </div>
      ) : null}
      <div className="df-actions"><button type="button" className="secondary-button" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
