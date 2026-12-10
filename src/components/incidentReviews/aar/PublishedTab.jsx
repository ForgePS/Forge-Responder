/** Published after action reviews: what the department reads, with print. */
import { useMemo, useState } from "react";
import { ArrowLeft, Megaphone, Printer } from "lucide-react";
import { Badge, Panel } from "../../shell/ui.jsx";
import { fileObjectUrl } from "../../../lib/incidentReviews/service.js";
import { ACTION_STATUS_LABELS, aarPrintHtml, formatDate, formatWhen, openPrintWindow, todayIso } from "../../../lib/incidentReviews/display.js";

function PublishedView({ review: r, departmentName, onBack }) {
  const [error, setError] = useState("");
  const today = todayIso();
  return (
    <div>
      <div className="ir-detail-head">
        <div>
          <button type="button" className="secondary-button" onClick={onBack}><ArrowLeft size={14} /> All published reviews</button>
          <h2>{r.reviewNumber}: {r.title}</h2>
          <p className="ir-muted">{[formatDate(r.incidentDate), r.address, r.incidentType, `Facilitator: ${r.facilitatorName}`, `version ${r.version}, ${formatWhen(r.publishedAt)}`].filter(Boolean).join(" · ")}</p>
        </div>
        <button type="button" className="secondary-button" onClick={() => openPrintWindow(async () => aarPrintHtml({ review: r, departmentName })).catch((e) => setError(e.message))}><Printer size={14} /> Print</button>
      </div>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <Panel title="Review" icon={Megaphone}>
        {r.summary ? <p className="ir-pre">{r.summary}</p> : null}
        <dl className="ir-detail-list">
          <dt>Participants</dt><dd>{(r.participants || []).map((p) => [p.name, p.unit, p.role].filter(Boolean).join(", ")).join("; ") || "—"}</dd>
          <dt>Supposed to happen</dt><dd>{r.planned || "—"}</dd>
          <dt>What happened</dt><dd>{r.happened || "—"}</dd>
          <dt>Why the difference</dt><dd>{r.why || "—"}</dd>
        </dl>
        {r.themes?.length ? <><h3>Themes</h3><ul>{r.themes.map((t, i) => <li key={i}><strong>{t.title}</strong>{t.detail ? `: ${t.detail}` : ""}</li>)}</ul></> : null}
        <div className="ir-grid">
          <div><h3>Sustain</h3><ul>{(r.sustains || []).map((s, i) => <li key={i}>{s}</li>)}</ul></div>
          <div><h3>Improve</h3><ul>{(r.improves || []).map((s, i) => <li key={i}>{s}</li>)}</ul></div>
        </div>
        <h3>Action items</h3>
        <div className="data-table-wrap">
          <table className="ir-table">
            <thead><tr><th>Action</th><th>Owner</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>
              {(r.actionItems || []).map((a) => (
                <tr key={a.id}>
                  <td>{a.text}</td>
                  <td>{a.ownerName || a.ownerRole || "—"}</td>
                  <td>{a.dueDate ? <Badge tone={["open", "inProgress"].includes(a.status) && a.dueDate < today ? "critical" : "neutral"}>{formatDate(a.dueDate)}</Badge> : "—"}</td>
                  <td>{ACTION_STATUS_LABELS[a.status] || a.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {r.timeline?.length ? (
          <>
            <h3>Timeline</h3>
            <div className="data-table-wrap">
              <table className="ir-table"><tbody>{r.timeline.map((t) => <tr key={t.id}><td className="ir-num">{formatWhen(t.at)}</td><td>{t.unit}</td><td>{t.label}</td></tr>)}</tbody></table>
            </div>
          </>
        ) : null}
        {r.attachments?.length ? (
          <>
            <h3>Attachments</h3>
            <ul>{r.attachments.map((a) => (
              <li key={a.path}><button type="button" className="secondary-button" onClick={() => fileObjectUrl(a.path).then((u) => window.open(u, "_blank", "noopener")).catch(() => setError("Couldn't open the attachment."))}>{a.name}</button></li>
            ))}</ul>
          </>
        ) : null}
        {r.aiAssisted ? <p className="ir-muted ir-small">Started from an AI draft ({r.aiAssisted.model}) that the facilitator reviewed, edited and approved.</p> : null}
      </Panel>
    </div>
  );
}

export default function PublishedTab({ published, departmentName }) {
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...published]
      .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))
      .filter((r) => !q || [r.reviewNumber, r.title, r.address, r.incidentType].join(" ").toLowerCase().includes(q));
  }, [published, query]);
  const current = published.find((r) => r.id === selected);
  if (current) return <PublishedView review={current} departmentName={departmentName} onBack={() => setSelected("")} />;
  return (
    <Panel title="Published reviews" icon={Megaphone} action={<input type="search" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search published reviews" />}>
      {!shown.length ? <p className="ir-muted">No published reviews yet.</p> : (
        <div className="data-table-wrap">
          <table className="ir-table">
            <thead><tr><th>Review</th><th>Incident</th><th>Published</th><th>Open action items</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="ir-clickable" onClick={() => setSelected(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setSelected(r.id); }}>
                  <td><strong>{r.reviewNumber}</strong><br />{r.title}</td>
                  <td>{formatDate(r.incidentDate)}<span className="ir-muted ir-small"><br />{r.address}</span></td>
                  <td>{formatWhen(r.publishedAt)}</td>
                  <td className="ir-num">{(r.actionItems || []).filter((a) => ["open", "inProgress"].includes(a.status)).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
