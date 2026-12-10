import { useMemo, useState } from "react";
import { Plus, ScanFace } from "lucide-react";
import { Badge, Modal, Panel } from "../shell/ui.jsx";
import { fitTestStatus, formatDate, todayIso } from "../../lib/ppe/ppeDisplay.js";
import { describeError, newRequestId, recordFitTest } from "../../lib/ppe/ppeService.js";
import { personLabel } from "./AssigneeFields.jsx";

const STATE = {
  overdue: { label: "Overdue", tone: "critical" },
  soon: { label: "Due soon", tone: "warning" },
  failed: { label: "Failed: not cleared", tone: "critical" },
  "": { label: "Current", tone: "success" },
};

function FitTestForm({ departmentId, personnel, facepieces, presetPersonId, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({
    personId: presetPersonId || "", testedOn: todayIso(), result: "pass", method: "quantitative", protocol: "", fitFactor: "",
    facepieceItemId: "", make: "", model: "", size: "", tester: "", notes: "",
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const people = personnel.filter((p) => p?.id).map((p) => ({ id: String(p.id), label: personLabel(p) })).sort((a, b) => a.label.localeCompare(b.label));

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const { nextDue } = await recordFitTest(departmentId, requestId, form);
      onDone(`Fit test recorded${nextDue ? `; next due ${formatDate(nextDue)}` : ""}.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  const input = (key, label, props = {}) => (
    <label className="config-field"><span>{label}{props.required ? " *" : ""}</span><input value={form[key]} onChange={set(key)} {...props} /></label>
  );
  return (
    <Modal title="Record a fit test" onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <div className="ems-form-grid">
          <label className="config-field ems-span-2"><span>Member *</span>
            <select value={form.personId} onChange={set("personId")} required>
              <option value="">Choose a member</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          {input("testedOn", "Test date", { type: "date", required: true, max: todayIso() })}
          <label className="config-field"><span>Result *</span>
            <select value={form.result} onChange={set("result")}><option value="pass">Pass</option><option value="fail">Fail</option></select>
          </label>
          <label className="config-field"><span>Method *</span>
            <select value={form.method} onChange={set("method")}><option value="quantitative">Quantitative (QNFT)</option><option value="qualitative">Qualitative (QLFT)</option></select>
          </label>
          {form.method === "quantitative" ? input("fitFactor", "Fit factor", { type: "number", min: "0", step: "1", required: true }) : null}
          {input("protocol", "Protocol", { maxLength: 80, placeholder: "e.g. OSHA modified CNP" })}
          <label className="config-field"><span>Facepiece</span>
            <select value={form.facepieceItemId} onChange={set("facepieceItemId")}>
              <option value="">Not a tracked facepiece</option>
              {facepieces.map((f) => <option key={f.id} value={f.id}>{f.itemNumber}{f.size ? ` · ${f.size}` : ""}</option>)}
            </select>
          </label>
          {!form.facepieceItemId ? (
            <>
              {input("make", "Facepiece make", { maxLength: 80 })}
              {input("model", "Facepiece model", { maxLength: 80 })}
            </>
          ) : null}
          {input("size", "Size", { maxLength: 20 })}
          {input("tester", "Tested by", { maxLength: 120 })}
          <label className="config-field ems-span-2"><span>Notes</span><textarea rows={2} value={form.notes} onChange={set("notes")} maxLength={1000} /></label>
        </div>
        <div className="ems-row-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Facepiece fit tests per member: who is current, due soon, overdue, failed, or never tested. */
export default function FitTestsTab({ departmentId, fitTests, personnel, items, settings, canRecord, onMessage }) {
  const [recording, setRecording] = useState(null);
  const [filter, setFilter] = useState("");
  const status = useMemo(() => fitTestStatus(fitTests, undefined, settings), [fitTests, settings]);
  const tested = new Set(status.map((s) => s.personId));
  const never = personnel.filter((p) => p?.id && p.status !== "inactive" && !tested.has(String(p.id)));
  const rows = status.filter((s) => !filter || (filter === "attention" ? s.state !== "" : s.state === filter));
  const facepieces = items.filter((i) => i.category === "scba_facepiece" && i.status !== "retired");

  return (
    <Panel title="Fit tests" icon={ScanFace}
      action={canRecord ? <button type="button" className="primary-button" onClick={() => setRecording({})}><Plus size={14} /> Record a fit test</button> : null}>
      <div className="ems-filters">
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show">
          <option value="">Everyone tested</option>
          <option value="attention">Needs attention</option>
          <option value="overdue">Overdue</option>
          <option value="soon">Due soon</option>
          <option value="failed">Failed</option>
        </select>
      </div>
      <div className="data-table-wrap">
        <table className="ems-table">
          <thead><tr><th>Member</th><th>Last test</th><th>Method</th><th>Facepiece</th><th>Next due</th><th>State</th>{canRecord ? <th /> : null}</tr></thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.personId}>
                <td>{s.personName}</td>
                <td>{formatDate(s.latest.testedOn)} · {s.latest.result === "pass" ? "Pass" : "Fail"}</td>
                <td>{s.latest.method}{s.latest.fitFactor !== null && s.latest.fitFactor !== undefined ? ` (${s.latest.fitFactor})` : ""}</td>
                <td>{[s.latest.facepiece?.make, s.latest.facepiece?.model, s.latest.facepiece?.size].filter(Boolean).join(" · ") || "—"}</td>
                <td className="ems-num">{formatDate(s.due) || "—"}</td>
                <td><Badge tone={STATE[s.state].tone}>{STATE[s.state].label}</Badge></td>
                {canRecord ? <td><button type="button" className="secondary-button" onClick={() => setRecording({ personId: s.personId })}>Retest</button></td> : null}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length ? <div className="empty-table">{fitTests.length ? "Nobody matches." : "No fit tests recorded yet."}</div> : null}
      </div>
      {never.length && !filter ? (
        <p className="occupancy-muted">Never fit tested: {never.slice(0, 30).map(personLabel).join(", ")}{never.length > 30 ? ` and ${never.length - 30} more` : ""}.</p>
      ) : null}
      {recording ? (
        <FitTestForm departmentId={departmentId} personnel={personnel} facepieces={facepieces} presetPersonId={recording.personId}
          onClose={() => setRecording(null)} onDone={(text) => { setRecording(null); onMessage(text); }} />
      ) : null}
    </Panel>
  );
}
