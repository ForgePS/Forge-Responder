import { useState } from "react";
import { CheckCircle2, Pencil, Plus, RotateCcw, XCircle } from "lucide-react";
import { Modal } from "../shell/ui.jsx";
import {
  EXPOSURE_ROUTES, FOLLOW_UP_STATUSES, MEDICAL_EVALUATION, PPE_CONDITIONS, PPE_WORN, SCBA_USE,
  deconSummary, dueStatus, exposureTypeLabel, formatDate, incidentLabel, substancesSummary, todayIso,
} from "../../lib/exposures/exposureLogic.js";
import { attachDocument, removeDocument, saveFollowUp, setExposureStatus } from "../../lib/exposures/exposureService.js";
import { DocumentList, DueBadge, ErrorNote, ExposureStatusBadge, useAction } from "./exposureUi.jsx";

const labels = (keys, list) => (keys || []).map((k) => list[k] || k).join(", ");

function Row({ label, children }) {
  if (children === "" || children === null || children === undefined || children === false) return null;
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

function FollowUpForm({ initial, onCancel, onSave, saving }) {
  const [form, setForm] = useState(() => ({ action: "", dueDate: "", status: "open", note: "", assignedTo: "", ...(initial || {}) }));
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  return (
    <form className="exposure-followup-form" onSubmit={(e) => { e.preventDefault(); onSave(form); }}>
      <div className="ems-form-grid">
        <label className="config-field ems-span-2"><span>Action *</span><input value={form.action} onChange={set("action")} maxLength={300} required placeholder="e.g. Repeat blood draw at 6 weeks, send hood for advanced cleaning" /></label>
        <label className="config-field"><span>Due</span><input type="date" value={form.dueDate} onChange={set("dueDate")} /></label>
        <label className="config-field"><span>Who</span><input value={form.assignedTo} onChange={set("assignedTo")} maxLength={120} placeholder="Member, officer, clinic" /></label>
        <label className="config-field">
          <span>Status</span>
          <select value={form.status} onChange={set("status")}>
            {Object.entries(FOLLOW_UP_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="config-field"><span>Note</span><input value={form.note} onChange={set("note")} maxLength={500} /></label>
      </div>
      <div className="df-actions">
        <button type="button" className="secondary-button" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save follow-up"}</button>
      </div>
    </form>
  );
}

const ACTIONS = {
  review: { label: "Mark reviewed", note: "Review notes", required: false, done: "Exposure reviewed." },
  close: { label: "Close", note: "Closing note", required: false, done: "Exposure closed." },
  reopen: { label: "Reopen", note: "Why reopen it?", required: true, done: "Exposure reopened." },
  void: { label: "Void", note: "Why void it? (entered by mistake, duplicate…)", required: true, done: "Record voided." },
};

/**
 * One exposure: everything recorded, follow-ups, review, documents. Officers who
 * manage records review, close, reopen, void, add follow-ups and remove documents; the
 * member edits and adds documents until it's reviewed (not with `readOnly`: a member
 * without reportExposure only sees their record).
 */
export default function ExposureDetailModal({ departmentId, record, canManage, isOwn, readOnly = false, uid, settings, onEdit, onClose, onMessage }) {
  const [followUp, setFollowUp] = useState(null);
  const [statusAction, setStatusAction] = useState("");
  const [note, setNote] = useState("");
  const [removing, setRemoving] = useState(null);
  const [removeReason, setRemoveReason] = useState("");
  const { error, saving, run } = useAction((message) => { onMessage?.(message); });
  const today = todayIso();
  const open = !["closed", "voided"].includes(record.status);
  const memberCanEdit = isOwn && !readOnly && record.status === "reported";
  const med = record.medicalEvaluation || {};

  async function doStatus() {
    const result = await run(() => setExposureStatus(departmentId, record.id, statusAction, note), ACTIONS[statusAction].done);
    if (result) { setStatusAction(""); setNote(""); }
  }
  async function doFollowUp(form) {
    const result = await run(() => saveFollowUp(departmentId, record.id, form), form.id ? "Follow-up updated." : "Follow-up added.");
    if (result) setFollowUp(null);
  }
  async function doAttach(file, label) {
    const result = await run(() => attachDocument(departmentId, "exposure", record, file, { uid, label }), "Document attached.");
    return Boolean(result);
  }
  async function doRemove() {
    const result = await run(() => removeDocument(departmentId, "exposure", record.id, removing.id, removeReason), "Document removed.");
    if (result) { setRemoving(null); setRemoveReason(""); }
  }

  return (
    <Modal title={`${exposureTypeLabel(record)} · ${formatDate(record.occurredDate)}`} onClose={onClose}>
      <div className="exposure-detail">
        <ErrorNote error={error} />
        <div className="exposure-detail-head">
          <span><strong>{record.memberName}</strong> <ExposureStatusBadge status={record.status} /></span>
          <div className="ems-row-actions">
            {(canManage && open) || memberCanEdit ? <button type="button" className="secondary-button" onClick={onEdit}><Pencil size={14} /> Edit</button> : null}
            {canManage && record.status === "reported" && !isOwn ? <button type="button" className="secondary-button" onClick={() => setStatusAction("review")}><CheckCircle2 size={14} /> Mark reviewed</button> : null}
            {canManage && record.status === "reviewed" ? <button type="button" className="secondary-button" onClick={() => setStatusAction("close")}><CheckCircle2 size={14} /> Close</button> : null}
            {canManage && ["reviewed", "closed"].includes(record.status) ? <button type="button" className="secondary-button" onClick={() => setStatusAction("reopen")}><RotateCcw size={14} /> Reopen</button> : null}
            {canManage && record.status !== "voided" ? <button type="button" className="link-button" onClick={() => setStatusAction("void")}><XCircle size={14} /> Void</button> : null}
          </div>
        </div>
        {canManage && record.status === "reported" && isOwn ? <p className="occupancy-muted">Another officer needs to review your own exposure.</p> : null}

        {statusAction ? (
          <div className="exposure-inline-box">
            <label className="config-field">
              <span>{ACTIONS[statusAction].note}{ACTIONS[statusAction].required ? " *" : ""}</span>
              <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
            </label>
            <div className="df-actions">
              <button type="button" className="secondary-button" onClick={() => { setStatusAction(""); setNote(""); }} disabled={saving}>Cancel</button>
              <button type="button" className="primary-button" disabled={saving || (ACTIONS[statusAction].required && !note.trim())} onClick={doStatus}>{ACTIONS[statusAction].label}</button>
            </div>
          </div>
        ) : null}

        <dl className="ems-detail-list">
          <Row label="When">{`${formatDate(record.occurredDate)}${record.occurredTime ? ` ${record.occurredTime}` : ""}${record.durationMinutes ? ` · ${record.durationMinutes} min` : ""}`}</Row>
          <Row label="Incident">{incidentLabel(record.incident)}</Row>
          <Row label="Location">{record.location}</Row>
          <Row label="Activity">{record.activity}</Row>
          <Row label="Agent">{record.agent}</Row>
          <Row label="Chemicals">{substancesSummary(record.substances)}</Row>
          <Row label="Route">{labels(record.routes, EXPOSURE_ROUTES)}</Row>
          <Row label="PPE worn">{labels(record.ppeWorn, PPE_WORN)}</Row>
          <Row label="PPE condition">{PPE_CONDITIONS[record.ppeCondition]}</Row>
          <Row label="SCBA">{`${SCBA_USE[record.scbaUse] || ""}${record.scbaNote ? ` (${record.scbaNote})` : ""}`}</Row>
          <Row label="Decon">{`${deconSummary(record.decon)}${record.decon?.note ? `. ${record.decon.note}` : ""}`}</Row>
          <Row label="Linked gear">{(record.gearItemIds || []).join(", ")}</Row>
          <Row label="Description">{record.description}</Row>
          <Row label="Symptoms">{record.symptoms}</Row>
          <Row label="Medical evaluation">{[MEDICAL_EVALUATION[med.status], med.date && formatDate(med.date), med.provider, med.outcome].filter(Boolean).join(" · ")}</Row>
          <Row label="Reported">{`${formatDate(String(record.createdAt || "").slice(0, 10))} by ${record.createdByName}`}</Row>
          <Row label="Review">{record.review ? `${record.review.reviewerName}, ${formatDate(String(record.review.reviewedAt || "").slice(0, 10))}${record.review.notes ? `: ${record.review.notes}` : ""}` : ""}</Row>
          <Row label="Voided">{record.status === "voided" ? `${record.voidedByName}: ${record.voidReason}` : ""}</Row>
        </dl>

        <h3 className="ems-subhead">Follow-up</h3>
        {(record.followUps || []).length ? (
          <ul className="exposure-followups">
            {record.followUps.map((f) => (
              <li key={f.id}>
                <div>
                  <strong>{f.action}</strong>
                  <small className="ems-block occupancy-muted">
                    {[f.assignedTo, f.dueDate && `due ${formatDate(f.dueDate)}`, FOLLOW_UP_STATUSES[f.status], f.completedByName && f.status !== "open" && `by ${f.completedByName}`, f.note].filter(Boolean).join(" · ")}
                  </small>
                </div>
                {f.status === "open" ? <DueBadge status={f.dueDate ? dueStatus(f.dueDate, today, settings?.dueSoonDays) : "open"} dueDate={f.dueDate} /> : null}
                {canManage && open ? <button type="button" className="link-button" onClick={() => setFollowUp(f)}>Update</button> : null}
              </li>
            ))}
          </ul>
        ) : <p className="occupancy-muted">No follow-up actions.</p>}
        {followUp ? <FollowUpForm initial={followUp === "new" ? null : followUp} saving={saving} onCancel={() => setFollowUp(null)} onSave={doFollowUp} /> : null}
        {canManage && open && !followUp ? <button type="button" className="secondary-button" onClick={() => setFollowUp("new")}><Plus size={14} /> Add follow-up</button> : null}

        <h3 className="ems-subhead">Documents</h3>
        <DocumentList documents={record.documents || []} busy={saving}
          canAttach={(canManage && record.status !== "voided" && record.status !== "closed") || memberCanEdit}
          canRemove={canManage} onAttach={doAttach} onRemove={(d) => setRemoving(d)} />
        {removing ? (
          <div className="exposure-inline-box">
            <label className="config-field"><span>Why remove {removing.name}? *</span><input value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} maxLength={300} /></label>
            <div className="df-actions">
              <button type="button" className="secondary-button" onClick={() => setRemoving(null)} disabled={saving}>Cancel</button>
              <button type="button" className="primary-button" disabled={saving || !removeReason.trim()} onClick={doRemove}>Remove document</button>
            </div>
          </div>
        ) : null}

        {(record.statusHistory || []).length > 1 ? (
          <>
            <h3 className="ems-subhead">History</h3>
            <ul className="exposure-history-list">
              {record.statusHistory.map((h, i) => (
                <li key={`${h.at}-${i}`}><small>{String(h.at || "").slice(0, 16).replace("T", " ")} · {h.byName}: {h.status}{h.note ? ` · ${h.note}` : ""}</small></li>
              ))}
            </ul>
          </>
        ) : null}
        <div className="df-actions"><button type="button" className="secondary-button" onClick={onClose}>Close</button></div>
      </div>
    </Modal>
  );
}
