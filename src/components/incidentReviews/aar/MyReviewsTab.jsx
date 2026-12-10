/**
 * A participant's side of after action reviews: the reviews they're listed on, the guided
 * questions (typed or dictated), and the action items they own. Works through the
 * afterActionReviews callable, so it needs no AAR permission.
 */
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ClipboardList, ListTodo, Send, Save } from "lucide-react";
import { Badge, Panel } from "../../shell/ui.jsx";
import { DictatedTextArea, ErrorNote, useAction } from "../common.jsx";
import { callableErrorMessage, reviewCall } from "../../../lib/incidentReviews/service.js";
import { AAR_PROMPTS, ACTION_STATUS_LABELS, formatDate, formatWhen, todayIso } from "../../../lib/incidentReviews/display.js";

function ReviewInput({ departmentId, review, prompts, onSaved }) {
  const [answers, setAnswers] = useState(() => ({ ...(review.input?.answers || {}) }));
  const [dictated, setDictated] = useState(false);
  const [note, setNote] = useState("");
  const { error, saving, run } = useAction((m) => { setNote(m); onSaved(); });
  const locked = review.status === "published";
  const set = (key) => (value) => setAnswers((a) => ({ ...a, [key]: value }));
  const send = (submit) => run(() => reviewCall(departmentId, "submitInput", { reviewId: review.id, answers, submit, dictated }),
    submit ? "Sent to the facilitator. You can still change your answers until the review is published." : "Saved. Send it when you're done.");
  return (
    <div className="ir-card">
      <div className="ir-card-head">
        <div>
          <h3>{review.reviewNumber}: {review.title}</h3>
          <span className="ir-muted ir-small">{[formatDate(review.incidentDate), review.address, `Facilitator: ${review.facilitatorName}`].filter(Boolean).join(" · ")}</span>
        </div>
        <div className="ir-actions">
          {review.input?.submittedAt ? <Badge tone="success">Sent {formatWhen(review.input.submittedAt)}</Badge> : <Badge tone="warning">Not sent</Badge>}
          {review.inputDueDate && !review.input?.submittedAt ? <Badge tone={review.inputDueDate < todayIso() ? "critical" : "warning"}>Due {formatDate(review.inputDueDate)}</Badge> : null}
        </div>
      </div>
      {locked ? <p className="ir-muted">This review has been published. Your answers are kept as you sent them.</p> : (
        <p className="ir-muted ir-small">Answer on your own, in your own words. Only the facilitator reads your answers; the published review doesn't quote them or name you.</p>
      )}
      <ErrorNote error={error} />
      {note ? <div className="df-success" role="status">{note}</div> : null}
      <div className="ir-grid">
        {prompts.map((p) => (
          <DictatedTextArea key={p.key} label={p.label} hint={p.hint} value={answers[p.key] || ""} onChange={set(p.key)} disabled={locked} rows={3} maxLength={6000}
            className="ir-span-2" onDictated={() => setDictated(true)} />
        ))}
        <DictatedTextArea label="Anything else?" value={answers.other || ""} onChange={set("other")} disabled={locked} rows={2} maxLength={6000} className="ir-span-2" onDictated={() => setDictated(true)} />
      </div>
      {!locked ? (
        <div className="ir-actions ir-actions-end">
          <button type="button" className="secondary-button" disabled={saving} onClick={() => send(false)}><Save size={14} /> Save draft</button>
          <button type="button" className="primary-button" disabled={saving} onClick={() => send(true)}><Send size={14} /> {review.input?.submittedAt ? "Send update" : "Send to facilitator"}</button>
        </div>
      ) : null}
    </div>
  );
}

function MyActionItem({ departmentId, item, onSaved }) {
  const [status, setStatus] = useState(item.status);
  const [note, setNote] = useState("");
  const { error, saving, run } = useAction(onSaved);
  const overdue = ["open", "inProgress"].includes(item.status) && item.dueDate && item.dueDate < todayIso();
  return (
    <tr>
      <td>{item.text}<span className="ir-muted ir-small"><br />{item.reviewNumber}: {item.reviewTitle}</span>{error ? <><br /><span className="dictation-error">{error}</span></> : null}</td>
      <td className="ir-num">{item.dueDate ? <Badge tone={overdue ? "critical" : "neutral"}>{formatDate(item.dueDate)}</Badge> : "—"}</td>
      <td>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          {["open", "inProgress", "done"].map((s) => <option key={s} value={s}>{ACTION_STATUS_LABELS[s]}</option>)}
          {item.status === "dropped" ? <option value="dropped">{ACTION_STATUS_LABELS.dropped}</option> : null}
        </select>
      </td>
      <td><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" maxLength={500} aria-label="Note" /></td>
      <td>
        <button type="button" className="secondary-button" disabled={saving || status === item.status}
          onClick={() => run(() => reviewCall(departmentId, "updateItem", { itemDocId: item.id, status, note }), "Action item updated.")}>
          <CheckCircle2 size={14} /> Update
        </button>
      </td>
    </tr>
  );
}

export default function MyReviewsTab({ departmentId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const load = useCallback(() => {
    reviewCall(departmentId, "mine").then((d) => { setData(d); setError(""); }).catch((e) => setError(callableErrorMessage(e, "Couldn't load your reviews.")));
  }, [departmentId]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className="checklist-missing-alert" role="alert">{error}</div>;
  if (!data) return <p className="ir-muted">Loading your reviews…</p>;
  const open = data.reviews.filter((r) => r.status !== "published");
  const prompts = data.prompts?.length ? data.prompts : AAR_PROMPTS;
  return (
    <>
      {message ? <div className="df-success" role="status">{message}</div> : null}
      <Panel title="Reviews waiting for your input" icon={ClipboardList}>
        {!open.length ? <p className="ir-muted">Nothing waiting. When a facilitator lists you on an after action review, its questions show up here.</p> : (
          <div className="ir-card-list">
            {open.map((r) => <ReviewInput key={r.id} departmentId={departmentId} review={r} prompts={prompts} onSaved={load} />)}
          </div>
        )}
      </Panel>
      <Panel title="My action items" icon={ListTodo}>
        {!data.actionItems.length ? <p className="ir-muted">No action items assigned to you.</p> : (
          <div className="data-table-wrap">
            <table className="ir-table">
              <thead><tr><th>Action</th><th>Due</th><th>Status</th><th>Note</th><th /></tr></thead>
              <tbody>
                {data.actionItems.map((item) => <MyActionItem key={`${item.id}-${item.status}`} departmentId={departmentId} item={item} onSaved={(m) => { setMessage(m); load(); }} />)}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
