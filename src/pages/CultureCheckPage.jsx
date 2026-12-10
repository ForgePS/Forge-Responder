import { useEffect, useMemo, useState } from "react";
import { BarChart3, ClipboardList, HeartHandshake, Lock, Plus, Settings, TrendingUp } from "lucide-react";
import { Badge, Modal, Panel } from "../components/shell/ui.jsx";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { callableErrorMessage } from "../lib/parity/callable.js";
import {
  ANONYMITY_FLOOR, CULTURE_AREAS, ROUND_STATUS_LABELS, areaLabel, delta, listInvitees, progressText, reviewSummary,
  saveCultureSettings, saveRound, setRoundStatus, summarizeRound, trendRows, watchCultureSettings, watchRounds, watchSummaries,
} from "../lib/engagement/cultureCheck.js";
import "../styles/engagement.css";

function useAction(onDone) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(fn, message) {
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      onDone?.(typeof message === "function" ? message(result) : message);
      return result;
    } catch (e) {
      setError(callableErrorMessage(e));
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, run };
}

const fmtDay = (v) => {
  if (!v) return "—";
  const d = new Date(`${String(v).slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const fmtScore = (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(1));

function RoundModal({ departmentId, round, onClose, onDone }) {
  const [form, setForm] = useState({
    title: round?.title || "",
    opensOn: round?.opensOn || new Date().toISOString().slice(0, 10),
    closesOn: round?.closesOn || "",
    inviteAll: round ? round.inviteAll === true : true,
    invitedUids: round?.invitedUids || [],
  });
  const [members, setMembers] = useState([]);
  const [filter, setFilter] = useState("");
  const { error, busy, run } = useAction(onDone);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  useEffect(() => {
    listInvitees(departmentId).then((r) => setMembers(r.members || [])).catch(() => setMembers([]));
  }, [departmentId]);

  const shown = members.filter((m) => !filter || m.name.toLowerCase().includes(filter.toLowerCase()));
  const toggle = (uid) => setForm((f) => ({ ...f, invitedUids: f.invitedUids.includes(uid) ? f.invitedUids.filter((x) => x !== uid) : [...f.invitedUids, uid] }));
  const locked = round?.status === "open" ? new Set(round.invitedUids || []) : new Set();

  return (
    <Modal title={round ? "Edit check-in" : "New check-in"} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); run(() => saveRound(departmentId, { ...form, id: round?.id }), round ? "Check-in saved." : "Check-in created. Open it when you're ready."); }}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <label className="config-field"><span>Name *</span><input value={form.title} onChange={set("title")} maxLength={120} required placeholder="Spring 2027 check-in" /></label>
        <div className="engagement-grid">
          <label className="config-field"><span>Opens on</span><input type="date" value={form.opensOn} onChange={set("opensOn")} /></label>
          <label className="config-field"><span>Closes on</span><input type="date" value={form.closesOn} onChange={set("closesOn")} /></label>
        </div>
        <fieldset className="config-field">
          <legend>Who is invited</legend>
          <label><input type="radio" checked={form.inviteAll} onChange={() => setForm((f) => ({ ...f, inviteAll: true }))} /> Every active member</label>
          <label><input type="radio" checked={!form.inviteAll} onChange={() => setForm((f) => ({ ...f, inviteAll: false }))} /> Members I choose</label>
          {!form.inviteAll ? (
            <>
              <input type="search" placeholder="Find a member" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find a member" />
              <div className="engagement-invitees">
                {shown.map((m) => (
                  <label key={m.uid}>
                    <input type="checkbox" checked={form.invitedUids.includes(m.uid) || locked.has(m.uid)} disabled={locked.has(m.uid)} onChange={() => toggle(m.uid)} /> {m.name}
                  </label>
                ))}
                {!members.length ? <small className="occupancy-muted">Loading members…</small> : null}
              </div>
              <small className="occupancy-muted">{form.invitedUids.length} chosen. Invite at least {ANONYMITY_FLOOR}; a summary needs {ANONYMITY_FLOOR} finished check-ins.</small>
            </>
          ) : null}
        </fieldset>
        <p className="occupancy-muted">Members see the check-in in the Employee Portal under My Check-in once it&apos;s open.{round?.status === "open" ? " While it's open you can add members but not remove them." : ""}</p>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={busy || !form.title.trim()}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

function ConfirmModal({ title, children, confirmLabel, onConfirm, onClose, busy, error }) {
  return (
    <Modal title={title} onClose={onClose}>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      {children}
      <div className="df-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="primary-button" disabled={busy} onClick={onConfirm}>{busy ? "Working…" : confirmLabel}</button>
      </div>
    </Modal>
  );
}

function RoundsTab({ departmentId, rounds, summaries, floor, canManage, onMessage, onOpenSummary }) {
  const [modal, setModal] = useState(null);
  const done = (text) => { setModal(null); onMessage(text); };
  const action = useAction(done);
  const hasSummary = (id) => summaries.some((s) => s.roundId === id);

  return (
    <Panel title="Check-ins" icon={ClipboardList}
      action={canManage ? <button type="button" className="primary-button" onClick={() => setModal({ kind: "edit" })}><Plus size={14} /> New check-in</button> : null}>
      <div className="engagement-note">
        <Lock size={14} aria-hidden="true" /> Members talk with an AI interviewer in the Employee Portal. No one can open an individual&apos;s answers, including you.
        A summary can be written once a check-in is closed and at least {floor} members finished.
      </div>
      <div className="data-table-wrap">
        <table className="engagement-table">
          <thead><tr><th>Check-in</th><th>Dates</th><th className="engagement-num">Invited</th><th>Progress</th><th>Status</th><th /></tr></thead>
          <tbody>
            {rounds.map((r) => (
              <tr key={r.id}>
                <td><strong>{r.title}</strong></td>
                <td>{fmtDay(r.opensOn)} – {fmtDay(r.closesOn)}</td>
                <td className="engagement-num">{r.invitedCount ?? (r.invitedUids || []).length}</td>
                <td>{r.status === "draft" ? "—" : progressText(r, floor)}</td>
                <td><Badge tone={r.status === "open" ? "success" : "neutral"}>{ROUND_STATUS_LABELS[r.status] || r.status}</Badge></td>
                <td>
                  <div className="engagement-actions">
                    {canManage && (r.status === "draft" || r.status === "open") ? <button type="button" className="link-button" onClick={() => setModal({ kind: "edit", round: r })}>Edit</button> : null}
                    {canManage && r.status === "draft" ? <button type="button" className="link-button" onClick={() => setModal({ kind: "open", round: r })}>Open</button> : null}
                    {canManage && (r.status === "open" || r.status === "closing") ? <button type="button" className="link-button" onClick={() => setModal({ kind: "close", round: r })}>Close</button> : null}
                    {canManage && r.status === "closed" && r.summaryAllowed && !hasSummary(r.id) ? <button type="button" className="link-button" onClick={() => setModal({ kind: "summarize", round: r })}>Write summary</button> : null}
                    {r.status === "closed" && !r.summaryAllowed ? <small className="occupancy-muted">Too few finished for a summary</small> : null}
                    {hasSummary(r.id) ? <button type="button" className="link-button" onClick={() => onOpenSummary(r.id)}>View summary</button> : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rounds.length ? <div className="empty-table">No check-ins yet.{canManage ? " Start one with New check-in." : ""}</div> : null}
      </div>
      {modal?.kind === "edit" ? <RoundModal departmentId={departmentId} round={modal.round} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.kind === "open" ? (
        <ConfirmModal title={`Open ${modal.round.title}`} confirmLabel="Open check-in" busy={action.busy} error={action.error} onClose={() => setModal(null)}
          onConfirm={() => action.run(() => setRoundStatus(departmentId, modal.round.id, "open"), "Check-in opened. Invited members can start it in the Employee Portal.")}>
          <p>{modal.round.invitedCount} members will see it in the Employee Portal. Let them know it&apos;s there; FORGE doesn&apos;t send a message.</p>
        </ConfirmModal>
      ) : null}
      {modal?.kind === "close" ? (
        <ConfirmModal title={`Close ${modal.round.title}`} confirmLabel="Close check-in" busy={action.busy} error={action.error} onClose={() => setModal(null)}
          onConfirm={() => action.run(() => setRoundStatus(departmentId, modal.round.id, "closed"),
            (r) => (r?.summaryAllowed ? "Check-in closed. You can write the summary now." : `Check-in closed. Fewer than ${floor} members finished, so no summary can be written.`))}>
          <p>Closing ends the check-in for everyone. Unfinished check-ins are deleted, and finished ones are separated from the people who wrote them for good: members can no longer read or delete their answers.</p>
        </ConfirmModal>
      ) : null}
      {modal?.kind === "summarize" ? (
        <ConfirmModal title={`Summarize ${modal.round.title}`} confirmLabel="Write summary" busy={action.busy} error={action.error} onClose={() => setModal(null)}
          onConfirm={() => action.run(() => summarizeRound(departmentId, modal.round.id), (r) => {
            onOpenSummary(modal.round.id);
            const removed = (r?.identifiabilityCheck?.namesRemoved || 0) + (r?.identifiabilityCheck?.quotesRemoved || 0);
            return `Summary written from ${r?.interviewCount} check-ins.${removed ? ` ${removed} passage${removed === 1 ? "" : "s"} that could identify someone ${removed === 1 ? "was" : "were"} removed.` : ""} Review it before sharing.`;
          })}>
          <p>The AI reads the finished answers (without names) and writes a summary: a score for each area, themes, strengths, concerns and suggested actions. It&apos;s told to quote nothing and leave out anything that could point to a person, and the result is checked for names and quotes before it&apos;s saved.</p>
        </ConfirmModal>
      ) : null}
    </Panel>
  );
}

function SummaryView({ departmentId, summary, previous, canManage, onMessage }) {
  const [notes, setNotes] = useState(summary.leadershipNotes || "");
  const action = useAction(onMessage);
  const rows = CULTURE_AREAS.map(({ key, label }) => {
    const area = (summary.areas || []).find((a) => a.key === key) || {};
    const prevArea = (previous?.areas || []).find((a) => a.key === key);
    return { key, label, area, rating: summary.ratings?.[key], change: delta(area.score ?? null, prevArea?.score ?? null) };
  });
  return (
    <Panel title={`Summary: ${summary.roundTitle}`} icon={BarChart3}>
      <p className="occupancy-muted">
        From {summary.interviewCount} finished check-ins{summary.invitedCount ? ` of ${summary.invitedCount} invited` : ""} · closed {fmtDay(summary.roundClosedOn)} ·{" "}
        {summary.draft ? <Badge tone="warning">AI draft: review before sharing</Badge> : <Badge tone="success">Reviewed by {summary.reviewedByName}</Badge>}
      </p>
      {summary.overview ? <p>{summary.overview}</p> : null}
      <div className="data-table-wrap">
        <table className="engagement-table">
          <thead><tr><th>Area</th><th className="engagement-num">AI score (1–5)</th><th className="engagement-num">Members&apos; rating</th><th className="engagement-num">Change</th><th>Summary</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td><strong>{r.label}</strong>{r.area.themes?.length ? <small className="occupancy-muted" style={{ display: "block" }}>{r.area.themes.join(" · ")}</small> : null}</td>
                <td className="engagement-num">{fmtScore(r.area.score)}</td>
                <td className="engagement-num">{fmtScore(r.rating?.average)}{r.rating?.responses ? <small className="occupancy-muted"> ({r.rating.responses})</small> : null}</td>
                <td className={`engagement-num ${r.change > 0 ? "engagement-up" : r.change < 0 ? "engagement-down" : ""}`}>{r.change === null ? "—" : `${r.change > 0 ? "+" : ""}${r.change.toFixed(1)}`}</td>
                <td>{r.area.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small className="occupancy-muted">Members&apos; ratings are shown only for areas at least {ANONYMITY_FLOOR} members rated.</small>
      {summary.strengths?.length ? <><h3 className="engagement-subhead">Strengths</h3><ul className="engagement-list">{summary.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
      {summary.concerns?.length ? <><h3 className="engagement-subhead">Concerns</h3><ul className="engagement-list">{summary.concerns.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
      {summary.suggestedActions?.length ? (
        <>
          <h3 className="engagement-subhead">Suggested leadership actions</h3>
          <ul className="engagement-list">{summary.suggestedActions.map((a, i) => <li key={i}><strong>{a.action}</strong>{a.area ? ` (${areaLabel(a.area)})` : ""}{a.why ? <span className="occupancy-muted">: {a.why}</span> : null}</li>)}</ul>
        </>
      ) : null}
      {summary.representativeComments?.length ? (
        <>
          <h3 className="engagement-subhead">What members said (paraphrased)</h3>
          <ul className="engagement-list">{summary.representativeComments.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </>
      ) : null}
      <p className="occupancy-muted">
        Written by AI ({summary.model}) on {fmtDay(summary.createdAt)}.
        {summary.identifiabilityCheck && (summary.identifiabilityCheck.namesRemoved || summary.identifiabilityCheck.quotesRemoved)
          ? ` The privacy check removed ${summary.identifiabilityCheck.namesRemoved} name reference(s) and ${summary.identifiabilityCheck.quotesRemoved} quote(s).` : ""}
      </p>
      {canManage ? (
        <div className="engagement-compose">
          {action.error ? <div className="checklist-missing-alert" role="alert">{action.error}</div> : null}
          <label className="config-field"><span>Leadership notes (what you&apos;ll do about it)</span><textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={3000} /></label>
          <div className="engagement-actions">
            <button type="button" className="primary-button" disabled={action.busy} onClick={() => action.run(() => reviewSummary(departmentId, summary.roundId, notes), "Summary marked reviewed.")}>
              {summary.draft ? "Mark reviewed" : "Save notes"}
            </button>
            <button type="button" className="secondary-button" onClick={() => window.print()}>Print</button>
          </div>
        </div>
      ) : summary.leadershipNotes ? <><h3 className="engagement-subhead">Leadership notes</h3><p>{summary.leadershipNotes}</p></> : null}
    </Panel>
  );
}

function TrendsTab({ summaries }) {
  const rows = useMemo(() => trendRows(summaries), [summaries]);
  if (!rows.length) return <Panel title="Trends" icon={TrendingUp}><p className="occupancy-muted">Trends appear after the first summary is written.</p></Panel>;
  return (
    <Panel title="Trends across check-ins" icon={TrendingUp}>
      <div className="data-table-wrap">
        <table className="engagement-table">
          <thead>
            <tr><th>Area</th>{rows.map((r) => <th key={r.roundId} className="engagement-num">{r.title}<small className="occupancy-muted" style={{ display: "block" }}>{fmtDay(r.closedOn)} · {r.count} finished</small></th>)}</tr>
          </thead>
          <tbody>
            {CULTURE_AREAS.map(({ key, label }) => (
              <tr key={key}>
                <td><strong>{label}</strong></td>
                {rows.map((r, i) => {
                  const cur = r.areas[key].score;
                  const change = i ? delta(cur, rows[i - 1].areas[key].score) : null;
                  return (
                    <td key={r.roundId} className="engagement-num">
                      {fmtScore(cur)}
                      {change ? <small className={change > 0 ? "engagement-up" : "engagement-down"}> {change > 0 ? "▲" : "▼"}{Math.abs(change).toFixed(1)}</small> : null}
                      <small className="occupancy-muted" style={{ display: "block" }}>rated {fmtScore(r.areas[key].rating)}</small>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small className="occupancy-muted">AI score per area (1–5), with members&apos; average rating underneath.</small>
    </Panel>
  );
}

function SettingsTab({ departmentId, settings, canManage, onMessage }) {
  const [minimum, setMinimum] = useState(settings?.minimumResponses || ANONYMITY_FLOOR);
  const action = useAction(onMessage);
  useEffect(() => setMinimum(settings?.minimumResponses || ANONYMITY_FLOOR), [settings?.minimumResponses]);
  return (
    <Panel title="Settings" icon={Settings}>
      {action.error ? <div className="checklist-missing-alert" role="alert">{action.error}</div> : null}
      <label className="config-field">
        <span>Finished check-ins needed before a summary</span>
        <input type="number" min={ANONYMITY_FLOOR} max={50} value={minimum} disabled={!canManage} onChange={(e) => setMinimum(Number(e.target.value))} />
        <small className="occupancy-muted">At least {ANONYMITY_FLOOR}. Raise it for a large department so no small group can be singled out.</small>
      </label>
      {canManage ? (
        <div className="df-actions">
          <button type="button" className="primary-button" disabled={action.busy} onClick={() => action.run(() => saveCultureSettings(departmentId, { minimumResponses: minimum }), "Settings saved.")}>Save</button>
        </div>
      ) : null}
    </Panel>
  );
}

/** Culture Check: anonymous AI stay interviews and leadership summaries. */
export default function CultureCheckPage({ permissions, isCreator }) {
  const { departmentId } = useTenant();
  const has = (key) => isCreator || permissions?.[key] === true;
  const canManage = has("manageCultureCheck");
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;
  const [tab, setTab] = useState("rounds");
  const [rounds, setRounds] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [settings, setSettings] = useState(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!ready) return undefined;
    const onError = (e) => setError(callableErrorMessage(e, "Couldn't load Culture Check."));
    const stops = [
      watchRounds(departmentId, setRounds, onError),
      watchSummaries(departmentId, setSummaries, onError),
      watchCultureSettings(departmentId, setSettings, () => setSettings(null)),
    ];
    return () => stops.forEach((stop) => stop());
  }, [departmentId, ready]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 10000);
    return () => clearTimeout(timer);
  }, [message]);

  const floor = Math.max(ANONYMITY_FLOOR, Number(settings?.minimumResponses) || ANONYMITY_FLOOR);
  const ordered = useMemo(() => trendRows(summaries).map((r) => summaries.find((s) => s.roundId === r.roundId)), [summaries]);
  const current = ordered.find((s) => s.roundId === selected) || ordered[ordered.length - 1];
  const previous = current ? ordered[ordered.indexOf(current) - 1] : null;

  const tabs = [
    { id: "rounds", label: "Check-ins", icon: ClipboardList },
    { id: "insights", label: "Insights", icon: BarChart3 },
    { id: "trends", label: "Trends", icon: TrendingUp },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  return (
    <div className="module-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><HeartHandshake size={22} /></span>
          <div>
            <h1>Culture Check</h1>
            <p>Anonymous stay interviews with an AI interviewer, summarized for leadership once enough members have taken part.</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          <section className="cert-toolbar">
            <div className="segmented-control" role="tablist" aria-label="Culture Check views">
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
          {tab === "rounds" ? (
            <RoundsTab departmentId={departmentId} rounds={rounds} summaries={summaries} floor={floor} canManage={canManage} onMessage={setMessage}
              onOpenSummary={(id) => { setSelected(id); setTab("insights"); }} />
          ) : null}
          {tab === "insights" ? (
            ordered.length ? (
              <>
                {ordered.length > 1 ? (
                  <label className="config-field">
                    <span>Check-in</span>
                    <select value={current?.roundId || ""} onChange={(e) => setSelected(e.target.value)}>
                      {ordered.map((s) => <option key={s.roundId} value={s.roundId}>{s.roundTitle}</option>)}
                    </select>
                  </label>
                ) : null}
                {current ? <SummaryView key={current.roundId} departmentId={departmentId} summary={current} previous={previous} canManage={canManage} onMessage={setMessage} /> : null}
              </>
            ) : <Panel title="Insights" icon={BarChart3}><p className="occupancy-muted">No summaries yet. Close a check-in with at least {floor} finished, then write its summary.</p></Panel>
          ) : null}
          {tab === "trends" ? <TrendsTab summaries={summaries} /> : null}
          {tab === "settings" ? <SettingsTab departmentId={departmentId} settings={settings} canManage={canManage} onMessage={setMessage} /> : null}
        </>
      )}
    </div>
  );
}
