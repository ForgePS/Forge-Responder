import { useEffect, useMemo, useState } from "react";
import { FileText, Inbox, MessageSquareHeart, Send, Settings, Sparkles } from "lucide-react";
import { Badge, Modal, Panel } from "../components/shell/ui.jsx";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { callableErrorMessage } from "../lib/parity/callable.js";
import ChatBubbles from "../components/engagement/ChatBubbles.jsx";
import {
  INCIDENT_TYPES, QUESTION_LABELS, SENTIMENT_LABELS, SURVEY_STATUS_LABELS, analyzeResponses, cancelSurvey, createSurvey,
  draftReply, feedbackStats, saveFeedbackSettings, sendReply, sendSurvey, sentimentOf, summarizePeriod,
  watchFeedbackSettings, watchFeedbackSummaries, watchSurveys,
} from "../lib/engagement/communityFeedback.js";
import "../styles/engagement.css";

function useAction(onDone) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(fn, message) {
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      if (message !== undefined) onDone?.(typeof message === "function" ? message(result) : message);
      return result;
    } catch (e) {
      setError(callableErrorMessage(e));
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, run, setError };
}

const fmtDay = (v) => {
  if (!v) return "—";
  const d = new Date(`${String(v).slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const fmtWhen = (v) => (v ? new Date(v).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const sentimentTone = (s) => (s === "positive" ? "success" : s === "negative" ? "critical" : s === "mixed" ? "warning" : "neutral");
const CHANNEL_LABELS = { sms: "Text", email: "Email", link: "Link" };

function SendTab({ departmentId, settings, onDone }) {
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ incidentType: "medical", incidentDate: today, channel: "sms", contact: "", reference: "", send: "now" });
  const [link, setLink] = useState("");
  const action = useAction((text) => onDone(text));
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setLink("");
    const result = await action.run(() => createSurvey(departmentId, {
      incidentType: form.incidentType, incidentDate: form.incidentDate, channel: form.channel,
      contact: form.channel === "link" ? "" : form.contact, send: form.send,
      incidentRef: { source: "manual", label: form.reference },
    }), (r) => r?.message || "Survey saved.");
    if (result?.url) setLink(result.url);
    if (result) setForm((f) => ({ ...f, contact: "", reference: "" }));
  }

  return (
    <Panel title="Send a survey" icon={Send}>
      <div className="engagement-note">
        One survey goes to one person you choose after a call: a resident, a patient or a family member. The survey page shows only your department&apos;s name, the date and the call type.
        People who opt out are never contacted again.
      </div>
      <form onSubmit={submit}>
        {action.error ? <div className="checklist-missing-alert" role="alert">{action.error}</div> : null}
        <div className="engagement-grid">
          <label className="config-field">
            <span>Call type *</span>
            <select value={form.incidentType} onChange={set("incidentType")}>{INCIDENT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
          </label>
          <label className="config-field"><span>Incident date *</span><input type="date" value={form.incidentDate} max={today} onChange={set("incidentDate")} required /></label>
          <label className="config-field">
            <span>Incident or report number</span>
            <input value={form.reference} onChange={set("reference")} maxLength={120} placeholder="For your records; never shown to them" />
          </label>
        </div>
        <div className="engagement-grid">
          <label className="config-field">
            <span>Send by</span>
            <select value={form.channel} onChange={set("channel")}>
              <option value="sms">Text message</option>
              <option value="email">Email</option>
              <option value="link">Copy a link to share myself</option>
            </select>
          </label>
          {form.channel !== "link" ? (
            <label className="config-field">
              <span>{form.channel === "sms" ? "Mobile number *" : "Email *"}</span>
              <input type={form.channel === "sms" ? "tel" : "email"} value={form.contact} onChange={set("contact")} required autoComplete="off" />
            </label>
          ) : null}
          {form.channel !== "link" ? (
            <label className="config-field">
              <span>When</span>
              <select value={form.send} onChange={set("send")}>
                <option value="now">Send now</option>
                <option value="queue" disabled={!settings?.autoSendEnabled}>Queue for automatic sending{settings?.autoSendEnabled ? ` (about ${settings.autoSendDelayHours} h, daytime only)` : " (off in Settings)"}</option>
                <option value="none">Save, send later</option>
              </select>
            </label>
          ) : null}
        </div>
        <p className="occupancy-muted">Only send to someone who gave you their number or email and agreed to be contacted. Texts say &ldquo;Reply STOP to opt out.&rdquo;</p>
        <div className="df-actions">
          <button type="submit" className="primary-button" disabled={action.busy}>{action.busy ? "Working…" : form.channel === "link" ? "Create link" : form.send === "now" ? "Send survey" : "Save"}</button>
        </div>
      </form>
      {link ? (
        <div className="engagement-note">
          <strong>Survey link</strong> (works for {settings?.expiryDays || 14} days, for this survey only):
          <div className="engagement-actions"><input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Survey link" style={{ flex: 1 }} />
            <button type="button" className="secondary-button" onClick={() => navigator.clipboard?.writeText(link)}>Copy</button></div>
        </div>
      ) : null}
    </Panel>
  );
}

function SurveyModal({ departmentId, survey, canManage, onClose, onMessage }) {
  const [reply, setReply] = useState("");
  const [note, setNote] = useState("");
  const [aiDraft, setAiDraft] = useState(null);
  const [link, setLink] = useState("");
  const action = useAction(onMessage);
  const r = survey.response;
  const conversation = (survey.followUp?.turns || []).map((t) => ({ mine: t.by === "resident", label: t.by === "resident" ? "Resident" : "Follow-up", text: t.text }));
  const canReply = canManage && r?.allowContact && survey.channel !== "link";
  const canSend = canManage && !["completed", "cancelled", "opted_out"].includes(survey.status);

  return (
    <Modal title={`${survey.incidentTypeLabel} · ${fmtDay(survey.incidentDate)}`} onClose={onClose}>
      {action.error ? <div className="checklist-missing-alert" role="alert">{action.error}</div> : null}
      <dl className="engagement-detail">
        <dt>Status</dt><dd>{SURVEY_STATUS_LABELS[survey.status] || survey.status}{survey.sendResult === "demo" ? " (demo: not sent)" : ""}</dd>
        <dt>Sent to</dt><dd>{CHANNEL_LABELS[survey.channel]}{survey.contactMasked ? ` · ${survey.contactMasked}` : ""}</dd>
        {survey.incidentRef?.label || survey.incidentRef?.id ? <><dt>Reference</dt><dd>{survey.incidentRef.label || survey.incidentRef.id}</dd></> : null}
        <dt>Created</dt><dd>{fmtWhen(survey.createdAt)} by {survey.createdByName}</dd>
        {survey.sentAt ? <><dt>Sent</dt><dd>{fmtWhen(survey.sentAt)}</dd></> : null}
        {survey.optedOutAt ? <><dt>Opted out</dt><dd>{fmtWhen(survey.optedOutAt)}</dd></> : null}
      </dl>
      {r ? (
        <>
          <h3 className="engagement-subhead">Response · {fmtWhen(r.submittedAt)}</h3>
          <div className="engagement-grid">
            {Object.entries(QUESTION_LABELS).map(([k, label]) => (
              <div key={k} className="engagement-stat"><strong>{r.ratings?.[k] ?? "—"}</strong><span>{label} (1–5)</span></div>
            ))}
            <div className="engagement-stat"><strong>{r.score ?? "—"}</strong><span>Score (0–100)</span></div>
          </div>
          {r.comment ? <blockquote>{r.comment}</blockquote> : <p className="occupancy-muted">No comment.</p>}
          <p className="occupancy-muted">{r.allowContact ? "They asked to be contacted about their feedback." : "They didn't ask to be contacted."}</p>
          {survey.analysis ? (
            <p><Badge tone={sentimentTone(survey.analysis.sentiment)}>{SENTIMENT_LABELS[survey.analysis.sentiment]}</Badge> {survey.analysis.themes?.join(" · ")}
              {survey.analysis.note ? <span className="occupancy-muted"> · {survey.analysis.note}</span> : null}
              <small className="occupancy-muted"> (AI, {survey.analysis.model})</small></p>
          ) : null}
          {conversation.length ? <><h3 className="engagement-subhead">Follow-up conversation</h3><ChatBubbles messages={conversation} label="Follow-up conversation" /></> : null}
        </>
      ) : <p className="occupancy-muted">No response yet.</p>}
      {(survey.replies || []).length ? (
        <>
          <h3 className="engagement-subhead">Replies</h3>
          <ul className="engagement-list">
            {survey.replies.map((rep, i) => <li key={i}>{rep.text}<small className="occupancy-muted" style={{ display: "block" }}>{rep.byName} · {fmtWhen(rep.sentAt)} · {rep.result}{rep.aiDrafted ? " · drafted with AI" : ""}</small></li>)}
          </ul>
        </>
      ) : null}
      {canReply ? (
        <div className="engagement-compose">
          <h3 className="engagement-subhead">Reply</h3>
          <label className="config-field"><span>What should the reply say? (for the AI draft)</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. thank them; we're reviewing response times in their area" /></label>
          <label className="config-field"><span>Reply *</span><textarea value={reply} onChange={(e) => setReply(e.target.value)} maxLength={survey.channel === "sms" ? 480 : 4000} /></label>
          <div className="engagement-actions">
            <button type="button" className="secondary-button" disabled={action.busy} onClick={async () => {
              const d = await action.run(() => draftReply(departmentId, survey.id, note));
              if (d?.reply) { setReply(d.reply); setAiDraft({ model: d.model }); }
            }}><Sparkles size={14} /> Draft with AI</button>
            <button type="button" className="primary-button" disabled={action.busy || !reply.trim()} onClick={async () => {
              const res = await action.run(() => sendReply(departmentId, survey.id, reply, aiDraft), (x) => x?.message);
              if (res?.ok) { setReply(""); setAiDraft(null); }
            }}>Send reply</button>
          </div>
          {aiDraft ? <small className="occupancy-muted">AI draft: read and edit it before sending.</small> : null}
        </div>
      ) : null}
      {canSend ? (
        <div className="engagement-actions">
          <button type="button" className="secondary-button" disabled={action.busy} onClick={async () => {
            const res = await action.run(() => sendSurvey(departmentId, survey.id), (x) => x?.message);
            if (res?.url) setLink(res.url);
          }}>{survey.sendCount ? "Send again (new link)" : survey.channel === "link" ? "Create link" : "Send now"}</button>
          <button type="button" className="link-button" disabled={action.busy} onClick={() => action.run(() => cancelSurvey(departmentId, survey.id), "Survey cancelled.")}>Cancel survey</button>
        </div>
      ) : null}
      {link ? <div className="engagement-note"><input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Survey link" style={{ width: "100%" }} /></div> : null}
      <div className="df-actions"><button type="button" className="secondary-button" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

function ResponsesTab({ departmentId, surveys, canManage, onMessage }) {
  const [filter, setFilter] = useState("all");
  const [openId, setOpenId] = useState("");
  const action = useAction(onMessage);
  const stats = useMemo(() => feedbackStats(surveys), [surveys]);
  const unanalyzed = surveys.filter((s) => s.response?.submittedAt && !s.analysis).length;
  const shown = surveys.filter((s) => {
    if (filter === "responses") return s.response?.submittedAt;
    if (filter === "negative") return s.response?.submittedAt && sentimentOf(s) === "negative";
    if (filter === "contact") return s.response?.allowContact && !(s.replies || []).length;
    if (filter === "pending") return !s.response?.submittedAt;
    return true;
  });
  const open = surveys.find((s) => s.id === openId);

  return (
    <>
      <div className="engagement-grid">
        <div className="engagement-stat"><strong>{stats.sent}</strong><span>Surveys sent</span></div>
        <div className="engagement-stat"><strong>{stats.responded}</strong><span>Responses{stats.responseRate !== null ? ` (${stats.responseRate}%)` : ""}</span></div>
        <div className="engagement-stat"><strong>{stats.averageScore ?? "—"}</strong><span>Average score (0–100)</span></div>
        <div className="engagement-stat"><strong>{stats.sentiment.positive} / {stats.sentiment.mixed} / {stats.sentiment.negative}</strong><span>Positive / mixed / negative</span></div>
      </div>
      {stats.themes.length ? <p className="occupancy-muted">Themes: {stats.themes.map((t) => `${t.theme} (${t.count})`).join(" · ")}</p> : null}
      <Panel title="Surveys and responses" icon={Inbox}
        action={canManage && unanalyzed ? (
          <button type="button" className="secondary-button" disabled={action.busy} onClick={() => action.run(() => analyzeResponses(departmentId), (r) => `${r?.analyzed || 0} responses analysed.`)}>
            <Sparkles size={14} /> {action.busy ? "Analysing…" : `Analyse ${unanalyzed} new response${unanalyzed === 1 ? "" : "s"}`}
          </button>
        ) : null}>
        {action.error ? <div className="checklist-missing-alert" role="alert">{action.error}</div> : null}
        <div className="segmented-control" role="tablist" aria-label="Filter surveys">
          {[["all", "All"], ["responses", "Responses"], ["negative", "Negative"], ["contact", "Wants a reply"], ["pending", "Waiting"]].map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? "active" : ""} onClick={() => setFilter(id)}>{label}</button>
          ))}
        </div>
        <div className="data-table-wrap">
          <table className="engagement-table">
            <thead><tr><th>Incident</th><th>Sent</th><th>Status</th><th className="engagement-num">Score</th><th>Sentiment</th><th>Comment</th><th /></tr></thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s.id}>
                  <td><strong>{s.incidentTypeLabel}</strong><small className="occupancy-muted" style={{ display: "block" }}>{fmtDay(s.incidentDate)}{s.incidentRef?.label ? ` · ${s.incidentRef.label}` : ""}</small></td>
                  <td>{CHANNEL_LABELS[s.channel]}<small className="occupancy-muted" style={{ display: "block" }}>{s.contactMasked}</small></td>
                  <td><Badge tone={s.status === "completed" ? "success" : s.status === "failed" ? "critical" : "neutral"}>{SURVEY_STATUS_LABELS[s.status] || s.status}</Badge></td>
                  <td className="engagement-num">{s.response?.score ?? "—"}</td>
                  <td>{s.response ? <Badge tone={sentimentTone(sentimentOf(s))}>{SENTIMENT_LABELS[sentimentOf(s)]}</Badge> : "—"}</td>
                  <td>{s.response?.comment ? String(s.response.comment).slice(0, 120) : ""}</td>
                  <td><button type="button" className="link-button" onClick={() => setOpenId(s.id)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length ? <div className="empty-table">No surveys here yet.</div> : null}
        </div>
      </Panel>
      {open ? <SurveyModal departmentId={departmentId} survey={open} canManage={canManage} onClose={() => setOpenId("")} onMessage={onMessage} /> : null}
    </>
  );
}

function SummariesTab({ departmentId, summaries, canManage, onMessage }) {
  const now = new Date();
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10);
  const [range, setRange] = useState({ from: first, to: last });
  const action = useAction(onMessage);
  const sorted = [...summaries].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const list = (title, items) => (items?.length ? <><h3 className="engagement-subhead">{title}</h3><ul className="engagement-list">{items.map((x, i) => <li key={i}>{x}</li>)}</ul></> : null);
  return (
    <Panel title="Summaries" icon={FileText}>
      {canManage ? (
        <div className="engagement-actions">
          {action.error ? <div className="checklist-missing-alert" role="alert">{action.error}</div> : null}
          <label className="config-field"><span>From</span><input type="date" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} /></label>
          <label className="config-field"><span>To</span><input type="date" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} /></label>
          <button type="button" className="primary-button" disabled={action.busy} onClick={() => action.run(() => summarizePeriod(departmentId, range.from, range.to), "Summary written. It's an AI draft: read it before sharing.")}>
            <Sparkles size={14} /> {action.busy ? "Writing…" : "Summarize this period"}
          </button>
        </div>
      ) : null}
      {sorted.map((s) => (
        <section key={s.id} className="engagement-round">
          <h3 className="engagement-subhead">{fmtDay(s.from)} – {fmtDay(s.to)}</h3>
          <p className="occupancy-muted">{s.stats?.responded} responses of {s.stats?.sent} sent · average score {s.stats?.averageScore ?? "—"} · AI draft ({s.model}) by {s.createdByName}, {fmtWhen(s.createdAt)}</p>
          <p>{s.overview}</p>
          {list("Praise", s.praise)}
          {list("Concerns", s.concerns)}
          {list("Themes", s.themes)}
          {list("Suggested actions", s.suggestedActions)}
        </section>
      ))}
      {!sorted.length ? <p className="occupancy-muted">No summaries yet.</p> : null}
    </Panel>
  );
}

function SettingsTab({ departmentId, settings, canManage, onMessage }) {
  const [form, setForm] = useState(null);
  const action = useAction(onMessage);
  useEffect(() => {
    setForm({ autoSendEnabled: false, autoSendDelayHours: 24, expiryDays: 14, followUpEnabled: true, senderName: "", ...(settings || {}) });
  }, [settings]);
  if (!form) return null;
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  return (
    <Panel title="Settings" icon={Settings}>
      {action.error ? <div className="checklist-missing-alert" role="alert">{action.error}</div> : null}
      <fieldset className="config-field" disabled={!canManage}>
        <label><input type="checkbox" checked={form.autoSendEnabled} onChange={(e) => set("autoSendEnabled", e.target.checked)} /> Send queued surveys automatically</label>
        <small className="occupancy-muted">When on, staff can queue a survey and it goes out after the delay, between 9 am and 8 pm local time. When off, nothing is sent unless someone presses Send.</small>
        <label>Delay (hours after queuing) <input type="number" min={1} max={168} value={form.autoSendDelayHours} onChange={(e) => set("autoSendDelayHours", Number(e.target.value))} /></label>
      </fieldset>
      <div className="engagement-grid">
        <label className="config-field"><span>Links expire after (days)</span><input type="number" min={1} max={30} value={form.expiryDays} disabled={!canManage} onChange={(e) => set("expiryDays", Number(e.target.value))} /></label>
        <label className="config-field"><span>Name in messages</span><input value={form.senderName} maxLength={80} disabled={!canManage} onChange={(e) => set("senderName", e.target.value)} placeholder="Your department's name" /></label>
      </div>
      <label className="config-field">
        <span><input type="checkbox" checked={form.followUpEnabled} disabled={!canManage} onChange={(e) => set("followUpEnabled", e.target.checked)} /> Offer an AI follow-up after the survey</span>
        <small className="occupancy-muted">Optional for the person: up to three short, polite questions about their experience. It stops as soon as they say so.</small>
      </label>
      {canManage ? (
        <div className="df-actions">
          <button type="button" className="primary-button" disabled={action.busy} onClick={() => action.run(() => saveFeedbackSettings(departmentId, form), "Settings saved.")}>Save</button>
        </div>
      ) : null}
    </Panel>
  );
}

/** Community feedback: post-incident surveys of residents and patients. */
export default function CommunityFeedbackPage({ permissions, isCreator }) {
  const { departmentId } = useTenant();
  const has = (key) => isCreator || permissions?.[key] === true;
  const canManage = has("manageCommunityFeedback");
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;
  const [tab, setTab] = useState("responses");
  const [surveys, setSurveys] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!ready) return undefined;
    const onError = (e) => setError(callableErrorMessage(e, "Couldn't load community feedback."));
    const stops = [
      watchSurveys(departmentId, setSurveys, onError),
      watchFeedbackSummaries(departmentId, setSummaries, onError),
      watchFeedbackSettings(departmentId, setSettings, () => setSettings(null)),
    ];
    return () => stops.forEach((stop) => stop());
  }, [departmentId, ready]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 10000);
    return () => clearTimeout(timer);
  }, [message]);

  const tabs = [
    { id: "responses", label: "Responses", icon: Inbox },
    ...(canManage ? [{ id: "send", label: "Send a survey", icon: Send }] : []),
    { id: "summaries", label: "Summaries", icon: FileText },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  return (
    <div className="module-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><MessageSquareHeart size={22} /></span>
          <div>
            <h1>Community Feedback</h1>
            <p>Short surveys to residents and patients after a call, with an optional AI follow-up, sentiment and themes, and replies.</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          <section className="cert-toolbar">
            <div className="segmented-control" role="tablist" aria-label="Community feedback views">
              {tabs.map((t) => {
                const Icon = t.icon;
                return (
                  <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)}>
                    <Icon size={14} /> {t.label}
                  </button>
                );
              })}
            </div>
          </section>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          {message ? <div className="df-success" role="status">{message}</div> : null}
          {tab === "responses" ? <ResponsesTab departmentId={departmentId} surveys={surveys} canManage={canManage} onMessage={setMessage} /> : null}
          {tab === "send" && canManage ? <SendTab departmentId={departmentId} settings={settings} onDone={setMessage} /> : null}
          {tab === "summaries" ? <SummariesTab departmentId={departmentId} summaries={summaries} canManage={canManage} onMessage={setMessage} /> : null}
          {tab === "settings" ? <SettingsTab departmentId={departmentId} settings={settings} canManage={canManage} onMessage={setMessage} /> : null}
        </>
      )}
    </div>
  );
}
