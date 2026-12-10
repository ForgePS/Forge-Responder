import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, Ban, CheckCircle2, ClipboardCheck, DollarSign, FilePlus2, FileText, History, Pencil, Printer, RefreshCcw, Stamp, XCircle,
} from "lucide-react";
import { Badge, Modal, Panel } from "../shell/ui.jsx";
import {
  FEE_STATUS_LABELS, PAYMENT_METHODS, PERMIT_STATUS_LABELS, PERMIT_STATUS_TONES, daysBetween, formatDate, formatMoney, localToday,
  paymentMethodLabel, permitCategoryLabel,
} from "../../lib/permits/permitConstants.js";
import { newRequestId, permitsCall } from "../../lib/permits/permitsService.js";
import { buildPermitDecisionLetterHtml, buildPermitHtml, buildPermitReceiptHtml, openPrintWindow } from "../../lib/permits/permitPrint.js";
import { watchTenantDoc } from "../../lib/parity/callable.js";
import { ErrorBox, FileList, FormActions, HistoryList, LinesField, splitLines, useAction } from "./common.jsx";
import PermitApplicationModal from "./PermitApplicationModal.jsx";

const can = (action, status) => ({
  startReview: ["submitted"],
  decide: ["submitted", "in_review"],
  issue: ["approved"],
  revoke: ["issued"],
  withdraw: ["submitted", "in_review", "approved"],
  renew: ["issued", "expired"],
  edit: ["submitted", "in_review", "approved"],
  conditions: ["submitted", "in_review", "approved", "issued"],
  fee: ["submitted", "in_review", "approved", "issued"],
  inspection: ["in_review", "approved", "issued"],
  documents: ["submitted", "in_review", "approved", "issued"],
}[action] || []).includes(status);

/** A short form with one required reason (deny, revoke, withdraw, waive, void). */
function ReasonModal({ title, intro, label, submitLabel, danger, onSubmit, onClose, onDone, extra = null }) {
  const [reason, setReason] = useState("");
  const { error, saving, run } = useAction(onDone);
  return (
    <Modal title={title} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => onSubmit(reason.trim())); }}>
        <ErrorBox error={error} />
        {intro ? <p>{intro}</p> : null}
        {extra}
        <label className="config-field"><span>{label} *</span><textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} required /></label>
        <FormActions saving={saving} onCancel={onClose} submitLabel={submitLabel} danger={danger} disabled={!reason.trim()} />
      </form>
    </Modal>
  );
}

function DecideModal({ departmentId, permit, decision, onClose, onDone }) {
  const [note, setNote] = useState("");
  const [conditions, setConditions] = useState((permit.conditions || []).join("\n"));
  const { error, saving, run } = useAction(onDone);
  const approve = decision === "approve";
  return (
    <Modal title={approve ? `Approve ${permit.applicationNumber}` : `Deny ${permit.applicationNumber}`} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => permitsCall(departmentId, "decide", { permitId: permit.id, decision, note, ...(approve ? { conditions: splitLines(conditions) } : {}) }),
          approve ? "Application approved." : "Application denied.");
      }}>
        <ErrorBox error={error} />
        {approve ? <LinesField label="Conditions of the permit" value={conditions} onChange={setConditions} className="config-field" /> : null}
        <label className="config-field">
          <span>{approve ? "Note" : "Reason for denial *"}</span>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} required={!approve} />
          {!approve ? <small className="occupancy-muted">This goes on the denial letter.</small> : null}
        </label>
        <FormActions saving={saving} onCancel={onClose} submitLabel={approve ? "Approve" : "Deny"} danger={!approve} disabled={!approve && !note.trim()} />
      </form>
    </Modal>
  );
}

function PaymentModal({ departmentId, permit, onClose, onDone }) {
  const [form, setForm] = useState({ amount: String(permit.balanceDue || ""), method: "card", reference: "", receivedOn: localToday(), note: "" });
  const [requestId] = useState(() => newRequestId());
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  return (
    <Modal title={`Record a payment on ${permit.applicationNumber}`} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => permitsCall(departmentId, "recordPayment", { permitId: permit.id, requestId, ...form, amount: Number(form.amount) }), "Payment recorded."); }}>
        <ErrorBox error={error} />
        <p>Balance due: <strong>{formatMoney(permit.balanceDue)}</strong> of {formatMoney(permit.fee?.amount)}</p>
        <div className="pmt-form-grid">
          <label className="config-field"><span>Amount *</span><input type="number" min="0.01" step="0.01" value={form.amount} onChange={set("amount")} required /></label>
          <label className="config-field"><span>Method *</span><select value={form.method} onChange={set("method")}>{PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
          <label className="config-field"><span>{form.method === "check" ? "Check number *" : "Reference"}</span><input value={form.reference} onChange={set("reference")} maxLength={80} required={form.method === "check"} /></label>
          <label className="config-field"><span>Received on</span><input type="date" value={form.receivedOn} onChange={set("receivedOn")} /></label>
          <label className="config-field pmt-span-2"><span>Note</span><input value={form.note} onChange={set("note")} maxLength={300} /></label>
        </div>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Record payment" disabled={!(Number(form.amount) > 0)} />
      </form>
    </Modal>
  );
}

function FeeModal({ departmentId, permit, onClose, onDone }) {
  const [amount, setAmount] = useState(String(permit.fee?.amount ?? 0));
  const [reason, setReason] = useState("");
  const { error, saving, run } = useAction(onDone);
  return (
    <Modal title="Change the fee" onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => permitsCall(departmentId, "setFee", { permitId: permit.id, amount: Number(amount), reason }), "Fee changed."); }}>
        <ErrorBox error={error} />
        <div className="pmt-form-grid">
          <label className="config-field"><span>Fee *</span><input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>
          <label className="config-field"><span>Why *</span><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required placeholder="Multiple-day event, nonprofit rate…" /></label>
        </div>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Change fee" disabled={!reason.trim() || amount === ""} />
      </form>
    </Modal>
  );
}

function ConditionsModal({ departmentId, permit, onClose, onDone }) {
  const [text, setText] = useState((permit.conditions || []).join("\n"));
  const [note, setNote] = useState("");
  const { error, saving, run } = useAction(onDone);
  const issued = permit.status === "issued";
  return (
    <Modal title={issued ? "Amend the permit's conditions" : "Conditions"} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => permitsCall(departmentId, "updateConditions", { permitId: permit.id, conditions: splitLines(text), note }), "Conditions saved."); }}>
        <ErrorBox error={error} />
        <LinesField label="Conditions" value={text} onChange={setText} rows={6} className="config-field" />
        <label className="config-field"><span>{issued ? "Reason for the amendment *" : "Note"}</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required={issued} /></label>
        {issued ? <p className="occupancy-muted">Reprint the permit after amending it.</p> : null}
        <FormActions saving={saving} onCancel={onClose} submitLabel="Save conditions" disabled={issued && !note.trim()} />
      </form>
    </Modal>
  );
}

function InspectionModal({ departmentId, permit, inspectionTypes, onClose, onDone }) {
  const required = permit.typeSnapshot?.requiredInspections || [];
  const requested = new Set((permit.inspections || []).map((i) => i.inspectionTypeId));
  const [picked, setPicked] = useState(() => required.filter((r) => !requested.has(r.id)).map((r) => r.id));
  const [scheduledOn, setScheduledOn] = useState("");
  const [requestId] = useState(() => newRequestId());
  const { error, saving, run } = useAction(onDone);
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const others = inspectionTypes.filter((t) => !required.some((r) => r.id === t.id));
  return (
    <Modal title="Request inspections" onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => permitsCall(departmentId, "requestInspections", { permitId: permit.id, requestId, inspectionTypeIds: picked, scheduledOn }),
          (r) => `Requested ${r.inspections?.map((i) => i.inspectionNumber).join(", ") || "inspection"}. It is in the inspection work queue to assign.`);
      }}>
        <ErrorBox error={error} />
        {!permit.occupancyId ? <p className="checklist-missing-alert">Link an occupancy to this application first (Edit). Inspections are done at an occupancy.</p> : null}
        <fieldset className="pmt-fieldset">
          <legend>Inspection types</legend>
          <div className="pmt-chip-list">
            {required.map((r) => (
              <label key={r.id} className="pmt-chip"><input type="checkbox" checked={picked.includes(r.id)} onChange={() => toggle(r.id)} /> {r.name}{requested.has(r.id) ? " (requested)" : " (required)"}</label>
            ))}
            {others.map((t) => (
              <label key={t.id} className="pmt-chip"><input type="checkbox" checked={picked.includes(t.id)} onChange={() => toggle(t.id)} /> {t.name}</label>
            ))}
          </div>
        </fieldset>
        <label className="config-field"><span>Inspection date (optional)</span><input type="date" value={scheduledOn} onChange={(e) => setScheduledOn(e.target.value)} /></label>
        <p className="occupancy-muted">Each inspection is created in the Inspections module, linked to this permit, for a scheduler to assign.</p>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Request" disabled={!picked.length || !permit.occupancyId} />
      </form>
    </Modal>
  );
}

function IssueModal({ departmentId, permit, linked, onClose, onDone }) {
  const [effectiveDate, setEffectiveDate] = useState(localToday());
  const { error, saving, run } = useAction(onDone);
  const type = permit.typeSnapshot || {};
  const missing = type.inspectionBeforeIssue
    ? (type.requiredInspections || []).filter((r) => !linked.some((l) => l.inspectionTypeId === r.id && l.passed))
    : [];
  const unpaid = !["none", "paid", "waived"].includes(permit.feeStatus);
  return (
    <Modal title={`Issue the ${type.name || ""} permit`} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => permitsCall(departmentId, "issue", { permitId: permit.id, effectiveDate }), (r) => `Permit ${r.permitNumber} issued.`); }}>
        <ErrorBox error={error} />
        {unpaid ? <p className="checklist-missing-alert">The fee isn't paid: {formatMoney(permit.balanceDue)} due.</p> : null}
        {missing.length ? <p className="checklist-missing-alert">These inspections must pass first: {missing.map((m) => m.name).join(", ")}.</p> : null}
        <label className="config-field"><span>Effective date</span><input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} /></label>
        <p className="occupancy-muted">
          The permit gets the next permit number. {type.termDays ? `It expires after ${type.termDays} days${permit.endDate ? `, or on ${formatDate(permit.endDate)} if sooner` : ""}.` : permit.endDate ? `It expires on ${formatDate(permit.endDate)}.` : "It has no set expiration."}
        </p>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Issue permit" disabled={unpaid || missing.length > 0} />
      </form>
    </Modal>
  );
}

/** Linked inspections with their current status from the Inspections module. */
function useLinkedInspections(departmentId, links) {
  const [live, setLive] = useState({});
  const ids = (links || []).map((l) => l.inspectionId).join("|");
  useEffect(() => {
    const stops = (ids ? ids.split("|") : []).map((id) => watchTenantDoc(departmentId, "inspections", id,
      (doc) => setLive((p) => ({ ...p, [id]: doc })), () => undefined));
    return () => stops.forEach((s) => s());
  }, [departmentId, ids]);
  return useMemo(() => (links || []).map((l) => {
    const doc = live[l.inspectionId];
    const status = doc?.status || l.status || "draft";
    const result = doc?.result || l.result || "";
    return { ...l, status, result, passed: status === "completed" && /^pass/i.test(result) };
  }), [links, live]);
}

/** One permit application / permit, with everything that can be done to it. */
export default function PermitDetail({ departmentId, permit, types, occupancies, inspectionTypes, settings, printContext, canProcess, uid, onBack, onMessage, onOpenPermit }) {
  const [modal, setModal] = useState(null);
  const linked = useLinkedInspections(departmentId, permit.inspections);
  const done = (text) => {
    setModal(null);
    if (text) onMessage(text);
  };
  const type = permit.typeSnapshot || {};
  const status = permit.status;
  const today = localToday();
  const daysLeft = permit.expiresOn ? daysBetween(today, permit.expiresOn) : null;
  const ctx = { ...printContext, issuingOfficial: settings?.issuingOfficial, officialTitle: settings?.officialTitle, permitFooter: settings?.permitFooter };
  const print = (html) => { if (!openPrintWindow(html)) onMessage("Allow pop-ups for this site to print."); };
  const activePayments = (permit.payments || []);

  const actions = canProcess ? [
    can("edit", status) && <button key="edit" type="button" className="secondary-button" onClick={() => setModal({ kind: "edit" })}><Pencil size={14} /> Edit</button>,
    can("startReview", status) && <button key="review" type="button" className="secondary-button" onClick={() => setModal({ kind: "startReview" })}><ClipboardCheck size={14} /> Start review</button>,
    can("decide", status) && <button key="approve" type="button" className="primary-button" onClick={() => setModal({ kind: "decide", decision: "approve" })}><CheckCircle2 size={14} /> Approve</button>,
    can("decide", status) && <button key="deny" type="button" className="secondary-button" onClick={() => setModal({ kind: "decide", decision: "deny" })}><XCircle size={14} /> Deny</button>,
    can("issue", status) && <button key="issue" type="button" className="primary-button" onClick={() => setModal({ kind: "issue" })}><Stamp size={14} /> Issue permit</button>,
    can("renew", status) && type.renewable !== false && !permit.renewalId && <button key="renew" type="button" className="secondary-button" onClick={() => setModal({ kind: "renew" })}><RefreshCcw size={14} /> Start renewal</button>,
    can("revoke", status) && <button key="revoke" type="button" className="secondary-button" onClick={() => setModal({ kind: "revoke" })}><Ban size={14} /> Revoke</button>,
    can("withdraw", status) && <button key="withdraw" type="button" className="secondary-button" onClick={() => setModal({ kind: "withdraw" })}>Withdraw</button>,
  ].filter(Boolean) : [];

  return (
    <div>
      <div className="pmt-detail-head">
        <div>
          <button type="button" className="link-button" onClick={onBack}><ArrowLeft size={14} /> All permits</button>
          <h2>{type.name} <span className="pmt-number">{permit.permitNumber || permit.applicationNumber}</span></h2>
          <div className="pmt-actions" style={{ marginTop: 4 }}>
            <Badge tone={PERMIT_STATUS_TONES[status]}>{PERMIT_STATUS_LABELS[status] || status}</Badge>
            <span className="occupancy-muted">{permitCategoryLabel(type.category)}{type.codeReference ? ` · ${type.codeReference}` : ""} · Application {permit.applicationNumber}</span>
          </div>
        </div>
        <div className="pmt-actions">
          {actions}
          {status === "issued" || status === "expired" || status === "revoked" ? <button type="button" className="secondary-button" onClick={() => print(buildPermitHtml(permit, ctx))}><Printer size={14} /> Print permit</button> : null}
          {permit.decision ? <button type="button" className="secondary-button" onClick={() => print(buildPermitDecisionLetterHtml(permit, ctx))}><FileText size={14} /> {status === "denied" ? "Denial letter" : "Approval letter"}</button> : null}
        </div>
      </div>

      <div className="pmt-detail-grid">
        <div>
          <Panel title="Application" icon={FileText}>
            <dl className="pmt-dl">
              <dt>Applicant</dt><dd>{[permit.applicant?.company, permit.applicant?.name].filter(Boolean).join(" · ")}{permit.applicant?.phone ? `\n${permit.applicant.phone}` : ""}{permit.applicant?.email ? `\n${permit.applicant.email}` : ""}</dd>
              <dt>Location</dt><dd>{permit.occupancySnapshot?.name ? `${permit.occupancySnapshot.name}\n` : ""}{permit.address}</dd>
              <dt>Work or activity</dt><dd>{permit.description}</dd>
              {permit.startDate ? <><dt>Dates</dt><dd>{formatDate(permit.startDate)}{permit.endDate ? ` to ${formatDate(permit.endDate)}` : ""}</dd></> : null}
              <dt>Submitted</dt><dd>{formatDate(permit.submittedAt)} by {permit.createdByName}</dd>
              {permit.reviewer ? <><dt>Reviewer</dt><dd>{permit.reviewer.name}</dd></> : null}
              {permit.decision ? <><dt>Decision</dt><dd>{permit.decision.decision === "approved" ? "Approved" : "Denied"} {formatDate(permit.decision.at)} by {permit.decision.byName}{permit.decision.note ? `: ${permit.decision.note}` : ""}</dd></> : null}
              {permit.permitNumber ? <><dt>Permit</dt><dd>{permit.permitNumber}, effective {formatDate(permit.effectiveDate)}{permit.expiresOn ? `, expires ${formatDate(permit.expiresOn)}` : ", no set expiration"}{status === "issued" && daysLeft !== null && daysLeft <= 30 ? ` (${daysLeft} day${daysLeft === 1 ? "" : "s"} left)` : ""}</dd></> : null}
              {permit.revokeReason ? <><dt>Revoked</dt><dd>{formatDate(permit.revokedAt)}: {permit.revokeReason}</dd></> : null}
              {permit.withdrawReason ? <><dt>Withdrawn</dt><dd>{permit.withdrawReason}</dd></> : null}
              {permit.renewalOf ? <><dt>Renews</dt><dd><button type="button" className="pmt-row-link" onClick={() => onOpenPermit(permit.renewalOf)}>{permit.renewalOfNumber || "earlier permit"}</button></dd></> : null}
              {permit.renewalId ? <><dt>Renewal</dt><dd><button type="button" className="pmt-row-link" onClick={() => onOpenPermit(permit.renewalId)}>{permit.renewalNumber || "renewal application"}</button></dd></> : null}
              {permit.notes ? <><dt>Notes</dt><dd>{permit.notes}</dd></> : null}
            </dl>
          </Panel>

          <Panel title="Conditions" icon={ClipboardCheck}
            action={canProcess && can("conditions", status) ? <button type="button" className="secondary-button" onClick={() => setModal({ kind: "conditions" })}><Pencil size={14} /> {status === "issued" ? "Amend" : "Edit"}</button> : null}>
            {(permit.conditions || []).length ? <ol className="pmt-conditions">{permit.conditions.map((c, i) => <li key={i}>{c}</li>)}</ol> : <p className="occupancy-muted">No special conditions.</p>}
          </Panel>

          <Panel title="Documents" icon={FilePlus2}>
            <FileList departmentId={departmentId} area="permits" recordId={permit.id} files={permit.documents} uid={uid}
              canEdit={canProcess && can("documents", status)} onMessage={onMessage}
              onRemove={(file) => setModal({ kind: "removeDoc", file })}
              emptyText="No documents. Upload site plans, insurance certificates, MSDS or other attachments." />
          </Panel>
        </div>

        <div>
          <Panel title="Fee" icon={DollarSign}
            action={canProcess && can("fee", status) && permit.feeStatus !== "waived" ? (
              <div className="pmt-actions">
                {permit.balanceDue > 0 ? <button type="button" className="primary-button" onClick={() => setModal({ kind: "payment" })}>Record payment</button> : null}
                <button type="button" className="secondary-button" onClick={() => setModal({ kind: "fee" })}>Change</button>
                {permit.balanceDue > 0 ? <button type="button" className="secondary-button" onClick={() => setModal({ kind: "waive" })}>Waive</button> : null}
              </div>
            ) : null}>
            <dl className="pmt-dl">
              <dt>Fee</dt><dd>{formatMoney(permit.fee?.amount)}{permit.fee?.description ? ` · ${permit.fee.description}` : ""}</dd>
              <dt>Paid</dt><dd>{formatMoney(permit.amountPaid)}</dd>
              <dt>Balance</dt><dd><Badge tone={permit.balanceDue > 0 ? "warning" : "success"}>{FEE_STATUS_LABELS[permit.feeStatus] || permit.feeStatus}</Badge> {permit.balanceDue > 0 ? formatMoney(permit.balanceDue) : ""}</dd>
              {permit.fee?.adjustedReason ? <><dt>Changed</dt><dd>{permit.fee.adjustedBy}: {permit.fee.adjustedReason}</dd></> : null}
              {permit.fee?.waivedAt ? <><dt>Waived</dt><dd>{permit.fee.waivedBy}: {permit.fee.waivedReason}</dd></> : null}
            </dl>
            {activePayments.length ? (
              <>
                <h3 className="pmt-subhead">Payments</h3>
                <ul className="pmt-list">
                  {activePayments.map((p) => (
                    <li key={p.id}>
                      <span style={p.voidedAt ? { textDecoration: "line-through" } : undefined}>
                        {formatMoney(p.amount)} · {paymentMethodLabel(p.method)}{p.reference ? ` #${p.reference}` : ""} · {formatDate(p.receivedOn)}
                        <small className="pmt-block occupancy-muted">{p.recordedByName}{p.voidedAt ? ` · voided: ${p.voidReason}` : ""}</small>
                      </span>
                      {canProcess && !p.voidedAt && can("fee", status) ? <button type="button" className="link-button" onClick={() => setModal({ kind: "void", payment: p })}>Void</button> : null}
                    </li>
                  ))}
                </ul>
                <button type="button" className="secondary-button" style={{ marginTop: 8 }} onClick={() => print(buildPermitReceiptHtml(permit, ctx))}><Printer size={14} /> Receipt</button>
              </>
            ) : null}
          </Panel>

          <Panel title="Inspections" icon={ClipboardCheck}
            action={canProcess && can("inspection", status) ? <button type="button" className="secondary-button" onClick={() => setModal({ kind: "inspection" })}>Request</button> : null}>
            {(type.requiredInspections || []).length ? (
              <p className="occupancy-muted">Required: {type.requiredInspections.map((r) => r.name).join(", ")}{type.inspectionBeforeIssue ? " (must pass before issue)" : ""}</p>
            ) : null}
            {linked.length ? (
              <ul className="pmt-list">
                {linked.map((l) => (
                  <li key={l.inspectionId}>
                    <span><strong>{l.inspectionNumber}</strong> {l.inspectionTypeName}<small className="pmt-block occupancy-muted">Requested {formatDate(l.requestedAt)} by {l.requestedBy}</small></span>
                    <Badge tone={l.passed ? "success" : l.status === "completed" ? "critical" : "info"}>{l.status === "completed" ? (l.result || "Completed") : l.status.replace(/_/g, " ")}</Badge>
                  </li>
                ))}
              </ul>
            ) : <p className="occupancy-muted">No inspections requested.</p>}
          </Panel>

          <Panel title="History" icon={History}>
            <HistoryList history={permit.history} />
          </Panel>
        </div>
      </div>

      {modal?.kind === "edit" ? <PermitApplicationModal departmentId={departmentId} permit={permit} types={types} occupancies={occupancies} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "startReview" ? (
        <ReasonlessConfirm title="Start review" text={`You'll be recorded as the reviewer of ${permit.applicationNumber}.`} submitLabel="Start review"
          onSubmit={() => permitsCall(departmentId, "startReview", { permitId: permit.id })} onClose={() => setModal(null)} onDone={() => done("Review started.")} />
      ) : null}
      {modal?.kind === "renew" ? (
        <ReasonlessConfirm title="Start a renewal" text={`A new application for the same type, applicant and place is entered, with the current fee. It is reviewed and issued like any application.`} submitLabel="Start renewal"
          onSubmit={() => permitsCall(departmentId, "renew", { permitId: permit.id, requestId: newRequestId() })} onClose={() => setModal(null)}
          onDone={(r) => { setModal(null); onMessage(`Renewal ${r.applicationNumber} entered.`); if (r.permitId) onOpenPermit(r.permitId); }} />
      ) : null}
      {modal?.kind === "decide" ? <DecideModal departmentId={departmentId} permit={permit} decision={modal.decision} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "payment" ? <PaymentModal departmentId={departmentId} permit={permit} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "fee" ? <FeeModal departmentId={departmentId} permit={permit} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "conditions" ? <ConditionsModal departmentId={departmentId} permit={permit} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "inspection" ? <InspectionModal departmentId={departmentId} permit={permit} inspectionTypes={inspectionTypes} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "issue" ? <IssueModal departmentId={departmentId} permit={permit} linked={linked} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "waive" ? (
        <ReasonModal title="Waive the fee" intro={`The ${formatMoney(permit.balanceDue)} balance is waived.`} label="Why" submitLabel="Waive"
          onSubmit={(reason) => permitsCall(departmentId, "waiveFee", { permitId: permit.id, reason })} onClose={() => setModal(null)} onDone={() => done("Fee waived.")} />
      ) : null}
      {modal?.kind === "void" ? (
        <ReasonModal title={`Void the ${formatMoney(modal.payment.amount)} payment`} label="Why" submitLabel="Void payment" danger
          onSubmit={(reason) => permitsCall(departmentId, "voidPayment", { permitId: permit.id, paymentId: modal.payment.id, reason })} onClose={() => setModal(null)} onDone={() => done("Payment voided.")} />
      ) : null}
      {modal?.kind === "revoke" ? (
        <ReasonModal title={`Revoke permit ${permit.permitNumber}`} intro="The permit stops being valid now. This can't be undone." label="Reason" submitLabel="Revoke" danger
          onSubmit={(reason) => permitsCall(departmentId, "revoke", { permitId: permit.id, reason })} onClose={() => setModal(null)} onDone={() => done("Permit revoked.")} />
      ) : null}
      {modal?.kind === "withdraw" ? (
        <ReasonModal title={`Withdraw application ${permit.applicationNumber}`} label="Reason" submitLabel="Withdraw" danger
          onSubmit={(reason) => permitsCall(departmentId, "withdraw", { permitId: permit.id, reason })} onClose={() => setModal(null)} onDone={() => done("Application withdrawn.")} />
      ) : null}
      {modal?.kind === "removeDoc" ? (
        <ReasonlessConfirm title={`Remove ${modal.file.name}?`} text="The file is deleted." submitLabel="Remove" danger
          onSubmit={() => permitsCall(departmentId, "removeDocument", { permitId: permit.id, fileId: modal.file.id })} onClose={() => setModal(null)} onDone={() => done("Document removed.")} />
      ) : null}
    </div>
  );
}

export function ReasonlessConfirm({ title, text, submitLabel, danger = false, onSubmit, onClose, onDone }) {
  const { error, saving, run } = useAction(null);
  return (
    <Modal title={title} onClose={onClose}>
      <form className="pmt-form" onSubmit={async (e) => {
        e.preventDefault();
        const result = await run(onSubmit);
        if (result) onDone(result);
      }}>
        <ErrorBox error={error} />
        <p>{text}</p>
        <FormActions saving={saving} onCancel={onClose} submitLabel={submitLabel} danger={danger} />
      </form>
    </Modal>
  );
}
