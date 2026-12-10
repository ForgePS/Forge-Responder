import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Badge, Modal, Panel } from "../shell/ui.jsx";
import { DISCREPANCY_OUTCOMES, formatDateTime } from "../../lib/controlledSubstances/reports.js";
import { describeError, newRequestId, updateDiscrepancy } from "../../lib/controlledSubstances/service.js";

const STATUS = { open: "Open", investigating: "Under investigation", resolved: "Resolved" };

/** Discrepancies opened by counts and seal checks: investigate, then resolve. */
export default function DiscrepanciesTab({ departmentId, discrepancies, canManage, onMessage }) {
  const [show, setShow] = useState("open");
  const [working, setWorking] = useState(null);
  const list = discrepancies
    .filter((d) => (show === "open" ? d.status !== "resolved" : show === "resolved" ? d.status === "resolved" : true))
    .sort((a, b) => (a.openedAt < b.openedAt ? 1 : -1));

  return (
    <Panel title="Discrepancies" icon={AlertTriangle}>
      <p className="occupancy-muted">A witnessed count that doesn't match the books, or a seal check that finds the wrong or a broken seal, opens one automatically.</p>
      <div className="ems-filters">
        <select value={show} onChange={(e) => setShow(e.target.value)} aria-label="Show">
          <option value="open">Open and under investigation</option>
          <option value="resolved">Resolved</option>
          <option value="all">All</option>
        </select>
      </div>
      {!list.length ? <p className="occupancy-muted">None.</p> : null}
      {list.map((d) => (
        <article key={d.id} className="cs-witness-card">
          <div className="df-card-actions">
            <strong>{d.containerName}</strong>
            <Badge tone={d.status === "resolved" ? "success" : d.status === "investigating" ? "info" : "critical"}>{STATUS[d.status] || d.status}</Badge>
          </div>
          <small className="occupancy-muted">Opened {formatDateTime(d.openedAt)} · found by {d.foundBy?.name}, witnessed by {d.witnessedBy?.name}</small>
          {(d.rows || []).length ? (
            <ul className="ems-lots">
              {d.rows.map((r) => (
                <li key={`${r.itemId}-${r.lotKey}`}>
                  {r.medicationName || r.itemId} lot {r.lot}: counted {r.counted}, books {r.expected}
                  <span className={r.difference < 0 ? "cs-diff-short" : "cs-diff-over"}> ({r.difference > 0 ? "+" : ""}{r.difference})</span>
                </li>
              ))}
            </ul>
          ) : null}
          {(d.sealProblems || []).map((p) => <p key={p} className="cs-diff-short">{p}</p>)}
          {(d.notes || []).map((n, i) => <small key={i} className="ems-block">{formatDateTime(n.at)} · {n.name}: {n.note}</small>)}
          {d.resolution ? (
            <p><strong>{DISCREPANCY_OUTCOMES[d.resolution.outcome] || d.resolution.outcome}</strong> — {d.resolution.note}{d.resolution.dea106Reference ? ` (DEA 106 ${d.resolution.dea106Reference})` : ""}{d.resolution.adjustmentEntryId ? " · books adjusted" : ""}</p>
          ) : null}
          {canManage && d.status !== "resolved" ? (
            <div className="df-card-actions">
              <button type="button" className="secondary-button" onClick={() => setWorking({ d, action: "note" })}>Add note</button>
              {d.status === "open" ? <button type="button" className="secondary-button" onClick={() => setWorking({ d, action: "investigate" })}>Start investigation</button> : null}
              <button type="button" className="primary-button" onClick={() => setWorking({ d, action: "resolve" })}>Resolve</button>
            </div>
          ) : null}
        </article>
      ))}
      {working ? <WorkModal departmentId={departmentId} {...working} onClose={() => setWorking(null)} onDone={(t) => { setWorking(null); onMessage(t); }} /> : null}
    </Panel>
  );
}

function WorkModal({ departmentId, d, action, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState("countError");
  const [adjustBooks, setAdjustBooks] = useState(false);
  const [dea106Reference, setRef] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const canAdjust = (d.rows || []).some((r) => r.difference);

  async function save(ev) {
    ev.preventDefault();
    setSaving(true);
    setError("");
    try {
      const r = await updateDiscrepancy(departmentId, { discrepancyId: d.id, action, note, outcome, adjustBooks, dea106Reference, requestId });
      onDone(action === "resolve" ? `Resolved.${r.adjustment ? ` Books adjusted by entry #${r.adjustment.seq}.` : ""}` : "Saved.");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={action === "resolve" ? "Resolve discrepancy" : action === "investigate" ? "Start investigation" : "Add a note"} onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        {action === "resolve" ? (
          <>
            <label className="config-field">
              <span>Outcome *</span>
              <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                {Object.entries(DISCREPANCY_OUTCOMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            {outcome === "theftReported" ? (
              <label className="config-field"><span>DEA Form 106 reference *</span><input value={dea106Reference} onChange={(e) => setRef(e.target.value)} maxLength={80} required /></label>
            ) : null}
            {canAdjust ? (
              <label className="config-field">
                <span>Adjust the books to the count</span>
                <input type="checkbox" checked={adjustBooks} onChange={(e) => setAdjustBooks(e.target.checked)} />
                <small className="occupancy-muted">Posts a ledger entry for each difference (a loss takes units off; found stock adds them). Leave off if the count was wrong or another entry already fixed it.</small>
              </label>
            ) : null}
          </>
        ) : null}
        <label className="config-field"><span>{action === "resolve" ? "What was found *" : "Note *"}</span><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} required /></label>
        <div className="df-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}
