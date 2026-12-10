import { useEffect, useMemo, useState } from "react";
import { FileText, History, Pencil, Presentation, Printer, RefreshCw, Send, Sparkles } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { Badge, Panel } from "../components/shell/ui.jsx";
import BoardReportDocument from "../components/aiStudio/BoardReportDocument.jsx";
import { callableErrorMessage } from "../lib/parity/callable.js";
import {
  boardDraft, boardPublish, boardRefreshMetrics, boardSave, watchBoardReports, watchBoardReportVersions, watchPublishedBoardReports,
} from "../lib/aiStudio/api.js";
import { editableDraft, monthOptions } from "../lib/aiStudio/boardFormat.js";
import "../styles/aiStudio.css";

const KIND_LABELS = { "ai-draft": "AI draft", edit: "Edited", metrics: "Figures refreshed" };

function linesToList(text) {
  return String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
}

function ReportEditor({ draft, onChange }) {
  const set = (patch) => onChange({ ...draft, ...patch });
  const setSection = (key, patch) => set({ sections: draft.sections.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  return (
    <div className="ais-editor upload-form">
      <label className="rms-field"><span>Title</span><input value={draft.title} onChange={(e) => set({ title: e.target.value })} /></label>
      <label className="rms-field"><span>Summary (blank line between paragraphs)</span>
        <textarea rows={7} value={draft.executiveSummary} onChange={(e) => set({ executiveSummary: e.target.value })} />
      </label>
      <div className="ais-grid-2">
        <label className="rms-field"><span>Highlights (one per line)</span>
          <textarea rows={5} value={draft.highlights.join("\n")} onChange={(e) => set({ highlights: e.target.value.split("\n") })} />
        </label>
        <label className="rms-field"><span>Items for the board&apos;s attention (one per line)</span>
          <textarea rows={5} value={draft.concerns.join("\n")} onChange={(e) => set({ concerns: e.target.value.split("\n") })} />
        </label>
      </div>
      {draft.sections.map((s) => (
        <div key={s.key} className="ais-section-edit">
          <label className="rms-field"><span>Section title</span><input value={s.title} onChange={(e) => setSection(s.key, { title: e.target.value })} /></label>
          <label className="rms-field"><span>Text</span><textarea rows={5} value={s.body} onChange={(e) => setSection(s.key, { body: e.target.value })} /></label>
        </div>
      ))}
    </div>
  );
}

/**
 * Monthly board reports: the server gathers the month's figures (with last month and the
 * same month last year), Claude drafts the chief's report, a manager edits and publishes it.
 * Every save is a version. Members with view access read published reports only.
 */
export default function BoardReportsPage({ permissions = {}, isCreator = false }) {
  const { departmentId } = useTenant();
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;
  const canManage = isCreator || permissions?.manageBoardReports === true;

  const [reports, setReports] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [month, setMonth] = useState(() => monthOptions()[0].value);
  const [mode, setMode] = useState("view"); // view | edit | versions
  const [draft, setDraft] = useState(null);
  const [baseVersion, setBaseVersion] = useState(0);
  const [versions, setVersions] = useState([]);
  const [viewingVersion, setViewingVersion] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!ready) return undefined;
    const onError = () => setError("Board reports couldn't be loaded. Check your access and try again.");
    return canManage ? watchBoardReports(departmentId, setReports, onError) : watchPublishedBoardReports(departmentId, setReports, onError);
  }, [departmentId, ready, canManage]);

  const selected = useMemo(() => reports.find((r) => r.id === selectedId) || reports[0] || null, [reports, selectedId]);

  useEffect(() => {
    if (!canManage || !selected?.id || mode !== "versions") return undefined;
    return watchBoardReportVersions(departmentId, selected.id, setVersions, () => setVersions([]));
  }, [canManage, departmentId, selected?.id, mode]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(timer);
  }, [message]);

  async function run(label, fn, done) {
    setError("");
    setBusy(label);
    try {
      const result = await fn();
      if (done) setMessage(typeof done === "function" ? done(result) : done);
      return result;
    } catch (e) {
      setError(callableErrorMessage(e, "That didn't work. Try again."));
      return null;
    } finally {
      setBusy("");
    }
  }

  async function writeDraft() {
    const existing = reports.find((r) => r.month === month);
    if (existing && !window.confirm(`A report for this month already exists (version ${existing.version}). Write a new AI draft? Your current text stays in the version history.`)) return;
    const result = await run("draft", () => boardDraft(departmentId, month), "Draft written. Read it carefully and edit before publishing.");
    if (result?.reportId) { setSelectedId(result.reportId); setMode("view"); }
  }

  function startEdit(source = selected) {
    setDraft(editableDraft(source));
    setBaseVersion(selected.version);
    setMode("edit");
  }

  async function save() {
    const clean = { ...draft, highlights: draft.highlights.map((h) => h.trim()).filter(Boolean), concerns: draft.concerns.map((h) => h.trim()).filter(Boolean) };
    const result = await run("save", () => boardSave(departmentId, selected.id, baseVersion, clean), (r) => `Saved as version ${r.version}.`);
    if (result) setMode("view");
  }

  const statusBadge = (r) => (r.status === "published" && r.publishedVersion === r.version
    ? <Badge tone="success">Published</Badge>
    : r.publishedVersion ? <Badge tone="warning">Edited since publishing</Badge> : <Badge tone="info">Draft</Badge>);

  const shown = mode === "versions" && viewingVersion ? viewingVersion : selected;

  return (
    <div className="module-page ais-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><Presentation size={22} /></span>
          <div>
            <h1>Board Reports</h1>
            <p>The chief&apos;s monthly report to the governing board, drafted from the department&apos;s own records and compared with last month and last year.</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          {message ? <div className="df-success" role="status">{message}</div> : null}
          {canManage ? (
            <Panel title="New report" icon={Sparkles}>
              <div className="ais-row">
                <label className="rms-field" style={{ minWidth: 220 }}>
                  <span>Month</span>
                  <select value={month} onChange={(e) => setMonth(e.target.value)}>
                    {monthOptions().map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </label>
                <button type="button" className="primary-button" disabled={Boolean(busy)} onClick={writeDraft}>
                  <Sparkles size={15} /> {busy === "draft" ? "Gathering figures and writing… (up to a minute)" : "Write AI draft"}
                </button>
              </div>
              <p className="ais-muted ais-small">Figures come from NERIS reports, patient care reports (totals only), training records, inspections, fleet downtime and hydrant records. Only totals and general incident facts are sent to the AI: no names, addresses or patient details.</p>
            </Panel>
          ) : null}
          <div className="ais-grid-2" style={{ gridTemplateColumns: "minmax(200px, 280px) minmax(0, 1fr)" }}>
            <Panel title={canManage ? "Reports" : "Published reports"} icon={FileText}>
              {!reports.length ? <p className="ais-muted">{canManage ? "No reports yet. Pick a month and write a draft." : "No reports have been published yet."}</p> : (
                <ul className="ais-list">
                  {reports.map((r) => (
                    <li key={r.id}>
                      <button type="button" className="ais-list-item" aria-current={selected?.id === r.id} onClick={() => { setSelectedId(r.id); setMode("view"); setViewingVersion(null); }}>
                        <span>{r.label}<br /><span className="ais-muted ais-small">Version {r.version}</span></span>
                        {canManage ? statusBadge(r) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            {selected ? (
              <Panel title={selected.label} icon={Presentation} action={
                <div className="ais-row ais-no-print">
                  {canManage && mode !== "edit" ? <button type="button" className="secondary-button" onClick={() => startEdit()} disabled={Boolean(busy)}><Pencil size={14} /> Edit</button> : null}
                  {canManage && mode !== "edit" ? <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => run("refresh", () => boardRefreshMetrics(departmentId, selected.id), "Figures refreshed. Check the text still matches them.")}><RefreshCw size={14} /> {busy === "refresh" ? "Refreshing…" : "Refresh figures"}</button> : null}
                  {canManage ? <button type="button" className="secondary-button" onClick={() => { setMode(mode === "versions" ? "view" : "versions"); setViewingVersion(null); }}><History size={14} /> {mode === "versions" ? "Close history" : "Versions"}</button> : null}
                  {mode !== "edit" ? <button type="button" className="secondary-button" onClick={() => window.print()}><Printer size={14} /> Print / PDF</button> : null}
                  {canManage && mode === "view" && !(selected.status === "published" && selected.publishedVersion === selected.version) ? (
                    <button type="button" className="primary-button" disabled={Boolean(busy)} onClick={() => {
                      if (window.confirm("Publish this version to everyone who can view board reports?")) run("publish", () => boardPublish(departmentId, selected.id, selected.version), "Published.");
                    }}><Send size={14} /> {busy === "publish" ? "Publishing…" : "Publish"}</button>
                  ) : null}
                </div>
              }>
                {mode === "edit" && draft ? (
                  <>
                    <ReportEditor draft={draft} onChange={setDraft} />
                    <div className="ais-row end" style={{ marginTop: 12 }}>
                      <button type="button" className="secondary-button" onClick={() => setMode("view")} disabled={Boolean(busy)}>Cancel</button>
                      <button type="button" className="primary-button" onClick={save} disabled={Boolean(busy)}>{busy === "save" ? "Saving…" : "Save version"}</button>
                    </div>
                  </>
                ) : (
                  <>
                    {mode === "versions" ? (
                      <div className="ais-note ais-no-print" style={{ marginBottom: 12 }}>
                        <strong>Version history</strong>
                        <ul className="ais-list" style={{ marginTop: 8 }}>
                          {versions.map((v) => (
                            <li key={v.id}>
                              <button type="button" className="ais-list-item" aria-current={viewingVersion?.id === v.id} onClick={() => setViewingVersion(v)}>
                                <span>Version {v.version} · {KIND_LABELS[v.kind] || v.kind} by {v.savedByName}<br /><span className="ais-muted ais-small">{new Date(v.savedAt).toLocaleString()}{v.model ? ` · AI model ${v.model}` : ""}</span></span>
                                {v.published ? <Badge tone="success">Published</Badge> : null}
                              </button>
                            </li>
                          ))}
                        </ul>
                        {viewingVersion ? (
                          <div className="ais-row" style={{ marginTop: 8 }}>
                            <span className="ais-muted ais-small">Showing version {viewingVersion.version}.</span>
                            <button type="button" className="secondary-button" onClick={() => startEdit(viewingVersion)}>Copy this version into the editor</button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="ais-print">
                      <BoardReportDocument report={{ ...shown, label: selected.label }} footer={
                        <p className="ais-muted ais-small">
                          {canManage ? `Version ${shown.version}. ` : ""}
                          {selected.publishedAt ? `Published ${new Date(selected.publishedAt).toLocaleDateString()} by ${selected.publishedByName || "the department"}. ` : "Not published. "}
                          Drafted with AI{(shown.ai?.model || shown.model) ? ` (${shown.ai?.model || shown.model})` : ""} from department records and reviewed by the department.
                        </p>
                      } />
                    </div>
                  </>
                )}
              </Panel>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
