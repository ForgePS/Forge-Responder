import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, BookOpen, CheckCircle2, ClipboardCheck, FileStack, History, MessageSquare, Pencil, Plus, Printer, RefreshCcw, UserCheck } from "lucide-react";
import { Badge, Modal, Panel } from "../shell/ui.jsx";
import {
  COMMENT_SEVERITIES, CYCLE_OUTCOMES, SUBMITTAL_OPEN_STATUSES, SUBMITTAL_STATUS_LABELS, SUBMITTAL_STATUS_TONES, citationLabel, cycleOnTime,
  daysBetween, formatDate, formatMoney, localToday, outcomeLabel, personName, planReviewTypeLabel,
} from "../../lib/permits/permitConstants.js";
import { describeError, newRequestId, planReviewCall, watchComments, watchCycles } from "../../lib/permits/permitsService.js";
import { buildPlanReviewLetterHtml, openPrintWindow } from "../../lib/permits/permitPrint.js";
import { ErrorBox, FileList, FormActions, HistoryList, LinesField, splitLines, useAction } from "./common.jsx";
import CodeSectionPicker from "./CodeSectionPicker.jsx";
import SubmittalModal from "./SubmittalModal.jsx";
import { ReasonlessConfirm } from "./PermitDetail.jsx";

const UNDECIDED = ["received", "in_review"];

function CommentModal({ departmentId, submittal, comment = null, onClose, onDone }) {
  const editing = Boolean(comment);
  const [form, setForm] = useState(() => ({
    sheet: comment?.sheet || "", detail: comment?.detail || "", discipline: comment?.discipline || "",
    severity: comment?.severity || "required", comment: comment?.comment || "",
  }));
  const [codeRef, setCodeRef] = useState(comment?.codeRef || null);
  const [requestId] = useState(() => newRequestId());
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  return (
    <Modal title={editing ? "Edit comment" : `Comment on ${submittal.submittalNumber}`} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => {
        e.preventDefault();
        const payload = { ...form, codeRef: codeRef ? { codeNodeId: codeRef.codeNodeId || "", sectionNumber: codeRef.sectionNumber, sectionTitle: codeRef.sectionTitle, publicationLabel: codeRef.publicationLabel } : null };
        if (editing) run(() => planReviewCall(departmentId, "updateComment", { commentId: comment.id, comment: payload }), "Comment saved.");
        else run(() => planReviewCall(departmentId, "addComment", { submittalId: submittal.id, requestId, comment: payload }), "Comment added.");
      }}>
        <ErrorBox error={error} />
        <div className="pmt-form-grid">
          <label className="config-field"><span>Sheet</span><input value={form.sheet} onChange={set("sheet")} maxLength={40} placeholder="FP-2" /></label>
          <label className="config-field"><span>Detail / location</span><input value={form.detail} onChange={set("detail")} maxLength={80} placeholder="Detail 4, riser room" /></label>
          <label className="config-field"><span>Discipline</span><input value={form.discipline} onChange={set("discipline")} maxLength={60} placeholder="Sprinkler, alarm, access…" /></label>
          <label className="config-field"><span>Type</span><select value={form.severity} onChange={set("severity")}>{COMMENT_SEVERITIES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
          <div className="config-field pmt-span-2">
            <span>Code section</span>
            <CodeSectionPicker departmentId={departmentId} value={codeRef} onChange={setCodeRef} />
          </div>
          <label className="config-field pmt-span-2"><span>Comment *</span><textarea rows={4} value={form.comment} onChange={set("comment")} maxLength={4000} required /></label>
        </div>
        <FormActions saving={saving} onCancel={onClose} submitLabel={editing ? "Save comment" : "Add comment"} disabled={!form.comment.trim()} />
      </form>
    </Modal>
  );
}

function ResolveModal({ departmentId, comment, onClose, onDone }) {
  const [response, setResponse] = useState(comment.response || "");
  const [resolution, setResolution] = useState("");
  const { error, saving, run } = useAction(onDone);
  return (
    <Modal title="Resolve comment" onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => planReviewCall(departmentId, "updateComment", { commentId: comment.id, comment: { status: "resolved", response, resolution } }), "Comment resolved."); }}>
        <ErrorBox error={error} />
        <p className="pmt-comment-body">{comment.comment}</p>
        <label className="config-field"><span>Applicant's response</span><textarea rows={2} value={response} onChange={(e) => setResponse(e.target.value)} maxLength={4000} /></label>
        <label className="config-field"><span>How it was resolved</span><input value={resolution} onChange={(e) => setResolution(e.target.value)} maxLength={1000} placeholder="Corrected on revised sheet FP-2" /></label>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Resolve" />
      </form>
    </Modal>
  );
}

function DecideModal({ departmentId, submittal, openRequired, openCount, onClose, onDone }) {
  const [outcome, setOutcome] = useState(openRequired ? "revise_resubmit" : "approved");
  const [summary, setSummary] = useState("");
  const [conditions, setConditions] = useState((submittal.conditions || []).join("\n"));
  const { error, saving, run } = useAction(onDone);
  const blocked = (outcome === "approved" || outcome === "approved_conditions") && openRequired > 0;
  return (
    <Modal title={`Decide review ${submittal.currentCycle} of ${submittal.submittalNumber}`} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => planReviewCall(departmentId, "decideCycle", { submittalId: submittal.id, outcome, summary, conditions: outcome === "approved_conditions" ? splitLines(conditions) : [] }),
          (r) => `Review ${submittal.currentCycle} decided: ${outcomeLabel(outcome).toLowerCase()} (${r.turnaroundDays} day turnaround). Print the letter from the review.`);
      }}>
        <ErrorBox error={error} />
        <fieldset className="pmt-fieldset">
          <legend>Outcome</legend>
          {CYCLE_OUTCOMES.map((o) => (
            <label key={o.id} className="pmt-check"><input type="radio" name="outcome" checked={outcome === o.id} onChange={() => setOutcome(o.id)} /> {o.label}</label>
          ))}
        </fieldset>
        {blocked ? <p className="checklist-missing-alert">{openRequired} required comment{openRequired === 1 ? " is" : "s are"} still open. Resolve them first, or choose Revise and resubmit.</p> : null}
        {outcome === "revise_resubmit" && !openCount ? <p className="checklist-missing-alert">Add the comments the applicant must address first.</p> : null}
        {outcome === "approved_conditions" ? <LinesField label="Conditions of approval *" value={conditions} onChange={setConditions} className="config-field" /> : null}
        <label className="config-field">
          <span>{outcome === "denied" ? "Reason for denial *" : "Letter text"}</span>
          <textarea rows={4} value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={4000} />
        </label>
        <p className="occupancy-muted">The letter lists the open comments and those resolved in this review, as they stand now.</p>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Record decision"
          disabled={blocked || (outcome === "denied" && !summary.trim()) || (outcome === "revise_resubmit" && !openCount) || (outcome === "approved_conditions" && !splitLines(conditions).length)} />
      </form>
    </Modal>
  );
}

function AssignModal({ departmentId, submittal, personnel, onClose, onDone }) {
  const [personnelId, setPersonnelId] = useState(submittal.reviewer?.personnelId || "");
  const { error, saving, run } = useAction(onDone);
  const people = (personnel || []).filter((p) => personName(p) && String(p.status || "active").toLowerCase() !== "inactive")
    .sort((a, b) => personName(a).localeCompare(personName(b)));
  const chosen = people.find((p) => String(p.id) === personnelId);
  return (
    <Modal title="Assign reviewer" onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => planReviewCall(departmentId, "assignReviewer", { submittalId: submittal.id, reviewer: { personnelId, name: personName(chosen) } }), "Reviewer assigned."); }}>
        <ErrorBox error={error} />
        <label className="config-field">
          <span>Reviewer</span>
          <select value={personnelId} onChange={(e) => setPersonnelId(e.target.value)}>
            <option value="">Choose…</option>
            {people.map((p) => <option key={p.id} value={String(p.id)}>{personName(p)}</option>)}
          </select>
        </label>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving}
            onClick={() => run(() => planReviewCall(departmentId, "assignReviewer", { submittalId: submittal.id, reviewer: { self: true } }), "Assigned to you.")}>
            <UserCheck size={14} /> Assign to me
          </button>
          <button type="submit" className="primary-button" disabled={saving || !chosen}>Assign</button>
        </div>
      </form>
    </Modal>
  );
}

function DateModal({ title, intro, submitLabel, extra, onSubmit, onClose, onDone, maxToday = false }) {
  const [date, setDate] = useState(maxToday ? localToday() : "");
  const [note, setNote] = useState("");
  const [choice, setChoice] = useState(extra?.initial || "");
  const { error, saving, run } = useAction(onDone);
  return (
    <Modal title={title} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => onSubmit({ date, note, choice })); }}>
        <ErrorBox error={error} />
        {intro ? <p>{intro}</p> : null}
        {extra ? (
          <label className="config-field"><span>{extra.label}</span>
            <select value={choice} onChange={(e) => setChoice(e.target.value)} required>
              <option value="">Choose…</option>
              {extra.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
        ) : null}
        <label className="config-field"><span>{maxToday ? "Received on" : "Inspection date (optional)"}</span><input type="date" value={date} max={maxToday ? localToday() : undefined} onChange={(e) => setDate(e.target.value)} /></label>
        {maxToday ? <label className="config-field"><span>Note</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="What changed" /></label> : null}
        <FormActions saving={saving} onCancel={onClose} submitLabel={submitLabel} disabled={extra ? !choice : false} />
      </form>
    </Modal>
  );
}

function ReasonModal({ title, label, submitLabel, onSubmit, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const { error, saving, run } = useAction(onDone);
  return (
    <Modal title={title} onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => { e.preventDefault(); run(() => onSubmit(reason.trim())); }}>
        <ErrorBox error={error} />
        <label className="config-field"><span>{label} *</span><textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} required /></label>
        <FormActions saving={saving} onCancel={onClose} submitLabel={submitLabel} danger disabled={!reason.trim()} />
      </form>
    </Modal>
  );
}

function CommentCard({ comment, currentCycle, canReview, canWord, onEdit, onResolve, onReopen }) {
  const classes = ["pmt-comment", `is-${comment.status}`, `is-${comment.severity}`].join(" ");
  return (
    <div className={classes}>
      <div className="pmt-comment-head">
        <span>
          <strong>{[comment.sheet && `Sheet ${comment.sheet}`, comment.detail].filter(Boolean).join(" · ") || "General"}</strong>
          {comment.discipline ? <span className="occupancy-muted"> · {comment.discipline}</span> : null}
          {comment.cycleNumber !== currentCycle ? <span className="occupancy-muted"> · from review {comment.cycleNumber}</span> : null}
        </span>
        <span className="pmt-actions">
          <Badge tone={comment.severity === "required" ? "warning" : "neutral"}>{comment.severity === "required" ? "Required" : "Advisory"}</Badge>
          <Badge tone={comment.status === "open" ? "info" : "success"}>{comment.status === "open" ? "Open" : comment.status === "resolved" ? "Resolved" : "Withdrawn"}</Badge>
        </span>
      </div>
      {comment.codeRef ? <div className="pmt-cited"><BookOpen size={14} /> {citationLabel(comment.codeRef)}</div> : null}
      <div className="pmt-comment-body">{comment.comment}</div>
      {comment.response ? <small><strong>Response:</strong> {comment.response}</small> : null}
      {comment.status === "resolved" ? <small className="occupancy-muted">Resolved {formatDate(comment.resolvedAt)} by {comment.resolvedByName}{comment.resolution ? `: ${comment.resolution}` : ""}</small> : null}
      <small className="occupancy-muted">{comment.createdByName} · {formatDate(comment.createdAt)}</small>
      {canReview ? (
        <div className="pmt-actions">
          {comment.status === "open" ? <button type="button" className="link-button" onClick={onResolve}>Resolve</button> : null}
          {comment.status !== "open" ? <button type="button" className="link-button" onClick={onReopen}>Reopen</button> : null}
          {canWord && comment.cycleNumber === currentCycle ? <button type="button" className="link-button" onClick={onEdit}>Edit</button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** One submittal: plan sets per review cycle, comments, decisions and letters. */
export default function PlanReviewDetail({ departmentId, submittal, occupancies, permits, personnel, inspectionTypes, settings, printContext, canReview, uid, onBack, onMessage }) {
  const [cycles, setCycles] = useState([]);
  const [comments, setComments] = useState([]);
  const [error, setError] = useState("");
  const [modal, setModal] = useState(null);
  const [commentFilter, setCommentFilter] = useState("open");

  useEffect(() => {
    const onError = (e) => setError(describeError(e));
    const stops = [
      watchCycles(departmentId, submittal.id, (rows) => setCycles(rows.sort((a, b) => a.number - b.number)), onError),
      watchComments(departmentId, submittal.id, setComments, onError),
    ];
    return () => stops.forEach((s) => s());
  }, [departmentId, submittal.id]);

  const done = (text) => { setModal(null); if (text) onMessage(text); };
  const status = submittal.status;
  const undecided = UNDECIDED.includes(status);
  const open = SUBMITTAL_OPEN_STATUSES.includes(status);
  const current = cycles.find((c) => c.number === submittal.currentCycle) || null;
  const openRequired = comments.filter((c) => c.status === "open" && c.severity === "required").length;
  const openCount = comments.filter((c) => c.status === "open").length;
  const shown = useMemo(() => comments
    .filter((c) => commentFilter === "all" || c.status === commentFilter)
    .sort((a, b) => (a.cycleNumber - b.cycleNumber) || String(a.sheet).localeCompare(String(b.sheet), undefined, { numeric: true }) || String(a.createdAt).localeCompare(String(b.createdAt))),
  [comments, commentFilter]);
  const today = localToday();
  const ctx = { ...printContext, office: "Fire Prevention · Plan Review" };
  const print = (cycle) => { if (!openPrintWindow(buildPlanReviewLetterHtml(submittal, cycle, ctx))) onMessage("Allow pop-ups for this site to print."); };
  const call = (action, payload) => planReviewCall(departmentId, action, { submittalId: submittal.id, ...payload });

  return (
    <div>
      <div className="pmt-detail-head">
        <div>
          <button type="button" className="link-button" onClick={onBack}><ArrowLeft size={14} /> All submittals</button>
          <h2>{submittal.projectName} <span className="pmt-number">{submittal.submittalNumber}</span></h2>
          <div className="pmt-actions" style={{ marginTop: 4 }}>
            <Badge tone={SUBMITTAL_STATUS_TONES[status]}>{SUBMITTAL_STATUS_LABELS[status] || status}</Badge>
            <span className="occupancy-muted">{planReviewTypeLabel(submittal.projectType)} · review {submittal.currentCycle}{undecided && submittal.dueOn ? ` · due ${formatDate(submittal.dueOn)}` : ""}</span>
            {undecided && submittal.dueOn && submittal.dueOn < today ? <span className="pmt-late">{daysBetween(submittal.dueOn, today)} days past target</span> : null}
          </div>
        </div>
        {canReview ? (
          <div className="pmt-actions">
            {open ? <button type="button" className="secondary-button" onClick={() => setModal({ kind: "edit" })}><Pencil size={14} /> Edit</button> : null}
            {open ? <button type="button" className="secondary-button" onClick={() => setModal({ kind: "assign" })}><UserCheck size={14} /> Reviewer</button> : null}
            {status === "received" ? <button type="button" className="secondary-button" onClick={() => setModal({ kind: "start" })}>Start review</button> : null}
            {undecided ? <button type="button" className="primary-button" onClick={() => setModal({ kind: "decide" })}><CheckCircle2 size={14} /> Decide review {submittal.currentCycle}</button> : null}
            {status === "awaiting_resubmittal" ? <button type="button" className="primary-button" onClick={() => setModal({ kind: "resubmit" })}><RefreshCcw size={14} /> Record resubmittal</button> : null}
            {["approved", "approved_conditions"].includes(status) ? <button type="button" className="primary-button" onClick={() => setModal({ kind: "acceptance" })}><ClipboardCheck size={14} /> Request acceptance inspection</button> : null}
            {open ? <button type="button" className="secondary-button" onClick={() => setModal({ kind: "withdraw" })}>Withdraw</button> : null}
          </div>
        ) : null}
      </div>
      <ErrorBox error={error} />

      <div className="pmt-detail-grid">
        <div>
          <Panel title={`Comments (${openCount} open)`} icon={MessageSquare}
            action={canReview && undecided ? <button type="button" className="primary-button" onClick={() => setModal({ kind: "comment" })}><Plus size={14} /> Add comment</button> : null}>
            <div className="pmt-filters">
              <select value={commentFilter} onChange={(e) => setCommentFilter(e.target.value)} aria-label="Which comments">
                <option value="open">Open</option>
                <option value="resolved">Resolved</option>
                <option value="all">All</option>
              </select>
              {openRequired ? <small className="occupancy-muted">{openRequired} required correction{openRequired === 1 ? "" : "s"} open: approval waits on them.</small> : null}
            </div>
            <div className="pmt-comments">
              {shown.map((c) => (
                <CommentCard key={c.id} comment={c} currentCycle={submittal.currentCycle} canReview={canReview && open} canWord={undecided}
                  onEdit={() => setModal({ kind: "comment", comment: c })}
                  onResolve={() => setModal({ kind: "resolve", comment: c })}
                  onReopen={() => call("updateComment", { commentId: c.id, comment: { status: "open" } }).then(() => onMessage("Comment reopened."), (e) => setError(describeError(e)))} />
              ))}
            </div>
            {!shown.length ? <p className="occupancy-muted">No {commentFilter === "all" ? "" : `${commentFilter} `}comments.</p> : null}
          </Panel>

          <Panel title="Review cycles and letters" icon={FileStack}>
            {cycles.map((c) => (
              <div key={c.id} style={{ marginBottom: 14 }}>
                <h3 className="pmt-subhead">
                  Review {c.number}: received {formatDate(c.receivedOn)}
                  {c.outcome ? <> · {outcomeLabel(c.outcome)} {formatDate(c.decidedOn)} · {c.turnaroundDays} day{c.turnaroundDays === 1 ? "" : "s"}{cycleOnTime(c) ? "" : <span className="pmt-late"> (past the {formatDate(c.dueOn)} target)</span>}</> : <> · target {formatDate(c.dueOn)}</>}
                </h3>
                {c.note ? <p className="occupancy-muted">{c.note}</p> : null}
                <FileList departmentId={departmentId} area="planReviews" recordId={submittal.id} files={c.planSets} uid={uid}
                  canEdit={canReview && undecided && c.number === submittal.currentCycle} onMessage={onMessage}
                  onRemove={(file) => setModal({ kind: "removePlan", file })}
                  emptyText={c.number === submittal.currentCycle && undecided ? "Upload the plan set for this review." : "No plan files."} />
                {c.letter ? <button type="button" className="secondary-button" style={{ marginTop: 6 }} onClick={() => print(c)}><Printer size={14} /> Letter for review {c.number}</button> : null}
              </div>
            ))}
            {!cycles.length ? <p className="occupancy-muted">Loading…</p> : null}
          </Panel>
        </div>

        <div>
          <Panel title="Project" icon={FileStack}>
            <dl className="pmt-dl">
              <dt>Location</dt><dd>{submittal.occupancySnapshot?.name ? `${submittal.occupancySnapshot.name}\n` : ""}{submittal.address}</dd>
              {submittal.description ? <><dt>Scope</dt><dd>{submittal.description}</dd></> : null}
              <dt>Applicant</dt><dd>{[submittal.applicant?.company, submittal.applicant?.name, submittal.applicant?.phone, submittal.applicant?.email].filter(Boolean).join("\n")}</dd>
              {submittal.contractor?.company || submittal.contractor?.name ? <><dt>Contractor</dt><dd>{[submittal.contractor.company, submittal.contractor.name, submittal.contractor.phone].filter(Boolean).join("\n")}</dd></> : null}
              {submittal.valuation ? <><dt>Valuation</dt><dd>{formatMoney(submittal.valuation)}</dd></> : null}
              {submittal.buildingPermitNumber ? <><dt>Building permit</dt><dd>{submittal.buildingPermitNumber}</dd></> : null}
              {submittal.permitNumber ? <><dt>Fire permit</dt><dd>{submittal.permitNumber}</dd></> : null}
              <dt>Reviewer</dt><dd>{submittal.reviewer?.name || "Not assigned"}</dd>
              <dt>Received</dt><dd>{formatDate(submittal.receivedOn)} by {submittal.createdByName}</dd>
              {submittal.closedOn ? <><dt>Closed</dt><dd>{formatDate(submittal.closedOn)} · {submittal.totalDays} days from first receipt</dd></> : null}
              {submittal.withdrawReason ? <><dt>Withdrawn</dt><dd>{submittal.withdrawReason}</dd></> : null}
            </dl>
            {(submittal.conditions || []).length ? <><h3 className="pmt-subhead">Conditions of approval</h3><ol className="pmt-conditions">{submittal.conditions.map((c, i) => <li key={i}>{c}</li>)}</ol></> : null}
          </Panel>
          <Panel title="Acceptance inspection" icon={ClipboardCheck}>
            {(submittal.acceptanceInspections || []).length ? (
              <ul className="pmt-list">
                {submittal.acceptanceInspections.map((l) => (
                  <li key={l.inspectionId}><span><strong>{l.inspectionNumber}</strong> {l.inspectionTypeName}<small className="pmt-block occupancy-muted">Requested {formatDate(l.requestedAt)} by {l.requestedBy}</small></span></li>
                ))}
              </ul>
            ) : <p className="occupancy-muted">{["approved", "approved_conditions"].includes(status) ? "Not requested yet." : "Requested once the plans are approved."}</p>}
            {current && !current.outcome && !(current.planSets || []).length ? <p className="occupancy-muted">Upload the plan set before deciding this review.</p> : null}
          </Panel>
          <Panel title="History" icon={History}>
            <HistoryList history={submittal.history} />
          </Panel>
        </div>
      </div>

      {modal?.kind === "edit" ? <SubmittalModal departmentId={departmentId} submittal={submittal} occupancies={occupancies} permits={permits} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "assign" ? <AssignModal departmentId={departmentId} submittal={submittal} personnel={personnel} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "start" ? (
        <ReasonlessConfirm title="Start review" text={`Review ${submittal.currentCycle} starts now${submittal.reviewer ? "" : " and you are assigned as reviewer"}.`} submitLabel="Start review"
          onSubmit={() => call("startReview")} onClose={() => setModal(null)} onDone={() => done("Review started.")} />
      ) : null}
      {modal?.kind === "comment" ? <CommentModal departmentId={departmentId} submittal={submittal} comment={modal.comment} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "resolve" ? <ResolveModal departmentId={departmentId} comment={modal.comment} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "decide" ? <DecideModal departmentId={departmentId} submittal={submittal} openRequired={openRequired} openCount={openCount} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "resubmit" ? (
        <DateModal title="Record resubmittal" intro="A new review starts. Open comments carry over; upload the revised plan set to it." submitLabel="Start review" maxToday
          onSubmit={({ date, note }) => call("resubmit", { receivedOn: date, note })} onClose={() => setModal(null)} onDone={() => done("Resubmittal recorded.")} />
      ) : null}
      {modal?.kind === "acceptance" ? (
        <DateModal title="Request the acceptance inspection" intro="An inspection is created in the Inspections module, linked to this submittal, for a scheduler to assign." submitLabel="Request"
          extra={{ label: "Inspection type", options: inspectionTypes, initial: settings?.acceptanceInspectionTypeId || "" }}
          onSubmit={({ date, choice }) => call("requestAcceptanceInspection", { requestId: newRequestId(), inspectionTypeId: choice, scheduledOn: date })}
          onClose={() => setModal(null)} onDone={() => done("Acceptance inspection requested.")} />
      ) : null}
      {modal?.kind === "withdraw" ? (
        <ReasonModal title={`Withdraw ${submittal.submittalNumber}`} label="Reason" submitLabel="Withdraw"
          onSubmit={(reason) => call("withdraw", { reason })} onClose={() => setModal(null)} onDone={() => done("Submittal withdrawn.")} />
      ) : null}
      {modal?.kind === "removePlan" ? (
        <ReasonlessConfirm title={`Remove ${modal.file.name}?`} text="The file is deleted from this review." submitLabel="Remove" danger
          onSubmit={() => call("removePlanSet", { fileId: modal.file.id })} onClose={() => setModal(null)} onDone={() => done("Plan file removed.")} />
      ) : null}
    </div>
  );
}
