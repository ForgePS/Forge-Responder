/**
 * The facilitator's view of one after action review: participants and who has answered,
 * their answers, the AI draft (kept apart until the facilitator applies it), the guided
 * sections, timeline, action items, attachments, publishing and printing.
 */
import { useEffect, useState } from "react";
import {
  ArrowLeft, Bot, CalendarClock, ClipboardList, FileText, ListTodo, Megaphone, Paperclip, Plus, Printer, Save, Sparkles, Trash2, Users,
} from "lucide-react";
import { Badge, Modal, Panel } from "../../shell/ui.jsx";
import { DictatedTextArea, ErrorNote, MemberChecklist, StringListEditor, Tabs, TextField, useAction } from "../common.jsx";
import {
  callableErrorMessage, draftReviewWithAi, fileObjectUrl, reviewCall, uploadReviewFile, watchTenantCollection, watchTenantDoc,
} from "../../../lib/incidentReviews/service.js";
import {
  AAR_PROMPTS, AAR_STATUS_LABELS, ACTION_STATUS_LABELS, aarPrintHtml, formatDate, formatWhen, fromLocalInput, mergeAiDraft, openPrintWindow, timelineTime, toLocalInput,
} from "../../../lib/incidentReviews/display.js";
import { where } from "firebase/firestore";

function formFrom(r) {
  return {
    title: r.title || "",
    participantUids: r.participantUids || [],
    participants: r.participants || [],
    inputDueDate: r.inputDueDate || "",
    summary: r.summary || "",
    planned: r.planned || "",
    happened: r.happened || "",
    why: r.why || "",
    sustains: [...(r.sustains || [])],
    improves: [...(r.improves || [])],
    themes: (r.themes || []).map((t) => ({ ...t })),
    timeline: (r.timeline || []).map((t) => ({ ...t, at: toLocalInput(t.at) })),
    actionItems: (r.actionItems || []).map((a) => ({ ...a })),
    facilitatorNotes: r.facilitatorNotes || "",
  };
}

function AiDraftPanel({ draft, onApply, disabled }) {
  const d = draft.data || {};
  return (
    <div className="ir-ai-panel">
      <h3><Sparkles size={15} /> AI draft</h3>
      <p className="ir-muted ir-small">
        Written by {draft.model} {formatWhen(draft.generatedAt)} from {draft.inputCount} participant answer{draft.inputCount === 1 ? "" : "s"} and the report. Check it against what you know: nothing here is in the review until you apply it, edit it and save.
        Participants are numbered: {(draft.participantKey || []).map((p) => `${p.id} ${p.name}`).join(", ")}.
      </p>
      {d.summary ? <p className="ir-pre">{d.summary}</p> : null}
      {d.themes?.length ? <><strong>Themes</strong><ul>{d.themes.map((t, i) => <li key={i}><strong>{t.title}</strong>: {t.detail} {t.participants?.length ? <span className="ir-muted">({t.participants.join(", ")})</span> : null}</li>)}</ul></> : null}
      {d.sustains?.length ? <><strong>Sustain</strong><ul>{d.sustains.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
      {d.improves?.length ? <><strong>Improve</strong><ul>{d.improves.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
      {d.actionItems?.length ? <><strong>Suggested action items</strong><ul>{d.actionItems.map((a, i) => <li key={i}>{a.text} <span className="ir-muted">({a.ownerRole || "no owner"}, {a.priority})</span></li>)}</ul></> : null}
      {d.timeline?.length ? <><strong>Key moments</strong><ul>{d.timeline.map((t, i) => <li key={i}>{t.time ? `${t.time} ` : ""}{t.event} <span className="ir-muted">({t.source})</span></li>)}</ul></> : null}
      {d.openQuestions?.length ? <><strong>Questions to ask</strong><ul>{d.openQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul></> : null}
      {!disabled ? (
        <div className="ir-actions">
          <button type="button" className="secondary-button" onClick={() => onApply(false)}>Fill empty sections and add new items</button>
          <button type="button" className="secondary-button" onClick={() => onApply(true)}>Replace the sections with the draft</button>
        </div>
      ) : null}
    </div>
  );
}

function ActionItemsEditor({ items, members, onChange, disabled }) {
  const set = (i, key, value) => onChange(items.map((a, j) => (j === i ? { ...a, [key]: value } : a)));
  return (
    <div className="data-table-wrap">
      <table className="ir-table">
        <thead><tr><th>Action</th><th>Owner</th><th>Owner role</th><th>Due</th><th>Priority</th><th>Status</th><th /></tr></thead>
        <tbody>
          {items.map((a, i) => (
            <tr key={a.id || i}>
              <td><textarea rows={2} value={a.text} onChange={(e) => set(i, "text", e.target.value)} disabled={disabled} maxLength={600} aria-label="Action" />{a.source === "ai" ? <span className="ir-muted ir-small">Suggested by AI</span> : null}</td>
              <td>
                <select value={a.ownerUid || ""} onChange={(e) => set(i, "ownerUid", e.target.value)} disabled={disabled} aria-label="Owner">
                  <option value="">Unassigned</option>
                  {members.map((m) => <option key={m.uid} value={m.uid}>{m.name}</option>)}
                </select>
              </td>
              <td><input value={a.ownerRole || ""} onChange={(e) => set(i, "ownerRole", e.target.value)} disabled={disabled} maxLength={80} aria-label="Owner role" /></td>
              <td><input type="date" value={a.dueDate || ""} onChange={(e) => set(i, "dueDate", e.target.value)} disabled={disabled} aria-label="Due date" /></td>
              <td>
                <select value={a.priority || "medium"} onChange={(e) => set(i, "priority", e.target.value)} disabled={disabled} aria-label="Priority">
                  <option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
                </select>
              </td>
              <td>{a.publishedAt ? <Badge>{ACTION_STATUS_LABELS[a.status] || a.status}</Badge> : (
                <select value={a.status || "open"} onChange={(e) => set(i, "status", e.target.value)} disabled={disabled} aria-label="Status">
                  {Object.entries(ACTION_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              )}</td>
              <td>{!disabled ? <button type="button" className="secondary-button ir-icon-button" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Remove"><Trash2 size={14} /></button> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!disabled ? <button type="button" className="secondary-button" onClick={() => onChange([...items, { id: `a${Date.now().toString(36)}`, text: "", ownerUid: "", ownerRole: "", dueDate: "", priority: "medium", status: "open", source: "facilitator" }])}><Plus size={14} /> Add action item</button> : null}
      <p className="ir-muted ir-small">After publishing, the owner (or an AAR manager) updates the status from My reviews.</p>
    </div>
  );
}

function TimelineEditor({ items, onChange, disabled }) {
  const set = (i, key, value) => onChange(items.map((t, j) => (j === i ? { ...t, [key]: value } : t)));
  return (
    <div className="data-table-wrap">
      <table className="ir-table">
        <thead><tr><th>Time</th><th>Unit</th><th>Event</th><th>Source</th><th /></tr></thead>
        <tbody>
          {items.map((t, i) => (
            <tr key={t.id || i}>
              <td><input type="datetime-local" value={t.at || ""} onChange={(e) => set(i, "at", e.target.value)} disabled={disabled} aria-label="Time" /></td>
              <td><input value={t.unit || ""} onChange={(e) => set(i, "unit", e.target.value)} disabled={disabled} maxLength={40} aria-label="Unit" /></td>
              <td><input value={t.label} onChange={(e) => set(i, "label", e.target.value)} disabled={disabled} maxLength={300} aria-label="Event" /></td>
              <td className="ir-small ir-muted">{t.source === "report" ? "Report" : t.source === "participant" ? "Participant" : "Facilitator"}</td>
              <td>{!disabled ? <button type="button" className="secondary-button ir-icon-button" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Remove"><Trash2 size={14} /></button> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!disabled ? <button type="button" className="secondary-button" onClick={() => onChange([...items, { id: `T${Date.now().toString(36)}`, at: "", unit: "", label: "", source: "facilitator" }])}><Plus size={14} /> Add event</button> : null}
    </div>
  );
}

function PublishModal({ departmentId, review, onClose, onDone }) {
  const { error, saving, run } = useAction(onDone);
  const unapplied = review.aiDraft && !review.aiAssist;
  return (
    <Modal title={`Publish ${review.reviewNumber}`} onClose={onClose}>
      <ErrorNote error={error} />
      <p>Everyone with access to after action reviews will see the review as saved now: summary, sections, timeline, themes, action items and attachments. Participants' own answers aren't published.</p>
      {review.aiAssist ? <p className="ir-muted">The published review notes that it started from an AI draft ({review.aiAssist.model}) that you reviewed and edited.</p> : null}
      {unapplied ? <p className="ir-muted">The AI draft wasn't applied, so nothing from it is published.</p> : null}
      {review.published ? <p className="ir-muted">This replaces version {review.published.version}. Action item statuses are kept.</p> : null}
      <div className="df-actions">
        <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="button" className="primary-button" disabled={saving}
          onClick={() => run(() => reviewCall(departmentId, "publish", { reviewId: review.id, expectedVersion: review.version }), (r) => `Published (version ${r.publishedVersion}).`)}>
          <Megaphone size={14} /> Publish
        </button>
      </div>
    </Modal>
  );
}

export default function ReviewEditor({ departmentId, reviewId, members, departmentName, onBack }) {
  const [review, setReview] = useState(null);
  const [inputs, setInputs] = useState([]);
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState("review");
  const [form, setForm] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [appliedDraft, setAppliedDraft] = useState(false);
  const [message, setMessage] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const { error, saving, run, setError } = useAction((m) => { setDirty(false); setAppliedDraft(false); setMessage(m); });
  const attachAction = useAction((m) => setMessage(m));

  useEffect(() => {
    const onError = (e) => setLoadError(callableErrorMessage(e, "Couldn't load the review."));
    const stops = [
      watchTenantDoc(departmentId, "afterActionReviews", reviewId, setReview, onError),
      watchTenantCollection(departmentId, "afterActionInputs", [where("reviewId", "==", reviewId)], setInputs, onError),
    ];
    return () => stops.forEach((s) => s());
  }, [departmentId, reviewId]);

  useEffect(() => {
    if (review && !dirty) setForm(formFrom(review));
  }, [review?.version, dirty]);

  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(t);
  }, [message]);

  if (loadError) return <div className="checklist-missing-alert" role="alert">{loadError}</div>;
  if (!review || !form) return <p className="ir-muted">Loading the review…</p>;

  const set = (key) => (value) => { setDirty(true); setForm((f) => ({ ...f, [key]: value })); };
  const submitted = inputs.filter((i) => i.submittedAt && review.participantUids.includes(i.uid));

  const save = () => run(() => reviewCall(departmentId, "save", {
    reviewId,
    expectedVersion: review.version,
    appliedAiDraft: appliedDraft,
    review: {
      ...form,
      participants: form.participantUids.map((uid) => form.participants.find((p) => p.uid === uid) || { uid }),
      timeline: form.timeline.map((t) => ({ ...t, at: fromLocalInput(t.at) })),
      sustains: form.sustains.filter((s) => s.trim()),
      improves: form.improves.filter((s) => s.trim()),
    },
  }), "Review saved.");

  const generate = async () => {
    if (dirty && !window.confirm("Save your changes first? The AI draft uses the saved facilitator notes. Continue without saving?")) return;
    setDrafting(true);
    setError("");
    try {
      await draftReviewWithAi(departmentId, reviewId);
      setMessage("AI draft ready. Read it, then apply what's right.");
    } catch (e) {
      setError(callableErrorMessage(e, "Couldn't draft the review. Try again."));
    } finally {
      setDrafting(false);
    }
  };

  const apply = (replace) => {
    setForm((f) => mergeAiDraft(f, review.aiDraft.data, { replace }));
    setDirty(true);
    setAppliedDraft(true);
    setTab("review");
    setMessage("Draft applied to the form. Edit it, then save.");
  };

  const attach = async (file) => {
    if (!file) return;
    await attachAction.run(async () => {
      const up = await uploadReviewFile(departmentId, "afterActions", reviewId, file);
      return reviewCall(departmentId, "addAttachment", { reviewId, path: up.path, name: up.fileName });
    }, "Attachment added.");
  };

  const setParticipantField = (uid, key, value) => {
    setDirty(true);
    setForm((f) => {
      const exists = f.participants.some((p) => p.uid === uid);
      const participants = exists ? f.participants.map((p) => (p.uid === uid ? { ...p, [key]: value } : p)) : [...f.participants, { uid, [key]: value }];
      return { ...f, participants };
    });
  };

  const tabs = [
    { id: "review", label: "Review", icon: ClipboardList },
    { id: "participants", label: `Participants (${submitted.length}/${review.participantUids.length})`, icon: Users },
    { id: "answers", label: "Answers", icon: FileText },
    { id: "timeline", label: `Timeline (${form.timeline.length})`, icon: CalendarClock },
    { id: "actions", label: `Action items (${form.actionItems.length})`, icon: ListTodo },
    { id: "attachments", label: `Attachments (${(review.attachments || []).length})`, icon: Paperclip },
  ];
  const nameOf = (uid) => review.participants.find((p) => p.uid === uid)?.name || members.find((m) => m.uid === uid)?.name || uid;

  return (
    <div>
      <div className="ir-detail-head">
        <div>
          <button type="button" className="secondary-button" onClick={() => (dirty && !window.confirm("Leave without saving your changes?") ? null : onBack())}><ArrowLeft size={14} /> All reviews</button>
          <h2>{review.reviewNumber}: {review.title}</h2>
          <p className="ir-muted">{[formatDate(review.incidentDate), review.address, review.incidentType, review.nerisReportNumber ? `NERIS ${review.nerisReportNumber}` : ""].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="ir-actions">
          <Badge>{AAR_STATUS_LABELS[review.status] || review.status}</Badge>
          {review.published ? <span className="ir-muted ir-small">Version {review.published.version} published {formatWhen(review.published.at)}{review.changedSincePublish ? " · changed since" : ""}</span> : null}
          <button type="button" className="secondary-button" onClick={() => openPrintWindow(async () => aarPrintHtml({ review: { ...review, version: review.published?.version, publishedAt: review.published?.at }, departmentName })).catch((e) => setError(e.message))}>
            <Printer size={14} /> Print
          </button>
          <button type="button" className="primary-button" disabled={dirty} title={dirty ? "Save your changes first" : ""} onClick={() => setPublishing(true)}><Megaphone size={14} /> {review.published ? "Republish" : "Publish"}</button>
        </div>
      </div>
      <Tabs tabs={tabs} value={tab} onChange={setTab} label="Review sections" />
      <ErrorNote error={error} />
      {message ? <div className="df-success" role="status">{message}</div> : null}
      {dirty ? (
        <div className="ir-actions ir-actions-end">
          <span className="ir-muted">Unsaved changes{appliedDraft ? " (includes the AI draft)" : ""}</span>
          <button type="button" className="secondary-button" disabled={saving} onClick={() => { setDirty(false); setAppliedDraft(false); setError(""); }}>Discard</button>
          <button type="button" className="primary-button" disabled={saving} onClick={save}><Save size={14} /> {saving ? "Saving…" : "Save review"}</button>
        </div>
      ) : null}

      {tab === "review" ? (
        <>
          <Panel title="AI facilitation" icon={Bot}>
            <p className="ir-muted ir-small">{submitted.length} of {review.participantUids.length} participants have sent answers. The AI reads their answers (names replaced by P1, P2…), the report's facts and the unit timeline, and writes a draft for you to check.</p>
            <div className="ir-actions">
              <button type="button" className="secondary-button" onClick={generate} disabled={drafting || (!submitted.length && !review.nerisReportId)}>
                <Sparkles size={14} /> {drafting ? "Drafting… (up to a minute)" : review.aiDraft ? "Draft again" : "Draft with AI"}
              </button>
            </div>
            {review.aiDraft ? <AiDraftPanel draft={review.aiDraft} onApply={apply} disabled={false} /> : null}
          </Panel>
          <Panel title="Guided review" icon={ClipboardList}>
            <div className="ir-grid">
              <TextField label="Title" value={form.title} onChange={set("title")} maxLength={200} className="ir-span-2" />
              <DictatedTextArea label="Summary" value={form.summary} onChange={set("summary")} rows={3} maxLength={3000} className="ir-span-2" />
              <DictatedTextArea label={AAR_PROMPTS[0].label} value={form.planned} onChange={set("planned")} rows={4} className="ir-span-2" />
              <DictatedTextArea label={AAR_PROMPTS[1].label} value={form.happened} onChange={set("happened")} rows={6} className="ir-span-2" />
              <DictatedTextArea label={AAR_PROMPTS[2].label} value={form.why} onChange={set("why")} rows={4} className="ir-span-2" />
              <div className="ir-span-2"><StringListEditor label="Sustain (keep doing)" items={form.sustains} onChange={set("sustains")} placeholder="Add a sustain" /></div>
              <div className="ir-span-2"><StringListEditor label="Improve (do differently)" items={form.improves} onChange={set("improves")} placeholder="Add an improve" /></div>
              <div className="config-field ir-span-2">
                <span>Themes</span>
                {form.themes.map((t, i) => (
                  <div className="ir-list-editor-row" key={i}>
                    <input value={t.title} onChange={(e) => set("themes")(form.themes.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} maxLength={120} placeholder="Theme" aria-label="Theme" />
                    <input value={t.detail} onChange={(e) => set("themes")(form.themes.map((x, j) => (j === i ? { ...x, detail: e.target.value } : x)))} maxLength={1000} placeholder="Detail" aria-label="Theme detail" />
                    <button type="button" className="secondary-button ir-icon-button" onClick={() => set("themes")(form.themes.filter((_, j) => j !== i))} aria-label="Remove"><Trash2 size={14} /></button>
                  </div>
                ))}
                <button type="button" className="secondary-button" onClick={() => set("themes")([...form.themes, { title: "", detail: "" }])}><Plus size={14} /> Add theme</button>
              </div>
              <DictatedTextArea label="Facilitator notes (not published; the AI reads them)" value={form.facilitatorNotes} onChange={set("facilitatorNotes")} rows={3} className="ir-span-2" />
            </div>
          </Panel>
        </>
      ) : null}

      {tab === "participants" ? (
        <Panel title="Participants" icon={Users}>
          <MemberChecklist legend="Who was there" members={members} selected={form.participantUids} onChange={set("participantUids")} />
          <TextField label="Answers due" type="date" value={form.inputDueDate} onChange={set("inputDueDate")} />
          <div className="data-table-wrap">
            <table className="ir-table">
              <thead><tr><th>Participant</th><th>Unit</th><th>Role</th><th>Answers</th></tr></thead>
              <tbody>
                {form.participantUids.map((uid) => {
                  const p = form.participants.find((x) => x.uid === uid) || {};
                  const input = inputs.find((i) => i.uid === uid);
                  return (
                    <tr key={uid}>
                      <td>{nameOf(uid)}</td>
                      <td><input value={p.unit || ""} onChange={(e) => setParticipantField(uid, "unit", e.target.value)} maxLength={40} aria-label="Unit" /></td>
                      <td><input value={p.role || ""} onChange={(e) => setParticipantField(uid, "role", e.target.value)} maxLength={60} aria-label="Role" placeholder="Nozzle, IC, driver…" /></td>
                      <td>{input?.submittedAt ? <Badge tone="success">Sent {formatWhen(input.submittedAt)}</Badge> : input ? <Badge tone="warning">Started</Badge> : <Badge tone="neutral">Not started</Badge>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="ir-muted ir-small">Participants answer from After Action Reviews → My reviews (they need no other permission). Unit and role go to the AI with their number, not their name.</p>
        </Panel>
      ) : null}

      {tab === "answers" ? (
        <Panel title="Participants' answers" icon={FileText}>
          {!submitted.length ? <p className="ir-muted">No answers sent yet.</p> : (
            <div className="ir-card-list">
              {submitted.map((i) => (
                <div key={i.id} className="ir-card">
                  <h3>{nameOf(i.uid)} <span className="ir-muted ir-small">sent {formatWhen(i.submittedAt)}{i.dictated ? " · dictated" : ""}</span></h3>
                  {[...AAR_PROMPTS, { key: "other", label: "Anything else?" }].filter((p) => i.answers?.[p.key]).map((p) => (
                    <div key={p.key}><strong>{p.label}</strong><p className="ir-pre">{i.answers[p.key]}</p></div>
                  ))}
                </div>
              ))}
            </div>
          )}
          <p className="ir-muted ir-small">Only AAR managers see these. They are never published.</p>
        </Panel>
      ) : null}

      {tab === "timeline" ? (
        <Panel title="Timeline" icon={CalendarClock}>
          <p className="ir-muted ir-small">Built from the NERIS report's unit times when the review started. Add what participants describe. {form.timeline[0]?.at ? `First entry ${timelineTime(fromLocalInput(form.timeline[0].at))}.` : ""}</p>
          <TimelineEditor items={form.timeline} onChange={set("timeline")} />
        </Panel>
      ) : null}

      {tab === "actions" ? (
        <Panel title="Action items" icon={ListTodo}>
          <ActionItemsEditor items={form.actionItems} members={members} onChange={set("actionItems")} />
        </Panel>
      ) : null}

      {tab === "attachments" ? (
        <Panel title="Attachments" icon={Paperclip}>
          <ErrorNote error={attachAction.error} />
          <ul>
            {(review.attachments || []).map((a) => (
              <li key={a.path}>
                <button type="button" className="secondary-button" onClick={() => fileObjectUrl(a.path).then((u) => window.open(u, "_blank", "noopener")).catch((e) => setError(callableErrorMessage(e)))}>
                  <Paperclip size={14} /> {a.name}
                </button> <span className="ir-muted ir-small">{a.addedBy} {formatWhen(a.addedAt)}</span>
              </li>
            ))}
          </ul>
          {!(review.attachments || []).length ? <p className="ir-muted">No attachments.</p> : null}
          <label className="config-field">
            <span>Add a diagram, photo or PDF (under 25 MB)</span>
            <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" disabled={attachAction.saving} onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
        </Panel>
      ) : null}

      {publishing ? <PublishModal departmentId={departmentId} review={review} onClose={() => setPublishing(false)} onDone={(m) => { setPublishing(false); setMessage(m); }} /> : null}
    </div>
  );
}

