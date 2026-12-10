import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Biohazard, Camera, ScanFace, Shirt } from "lucide-react";
import { useTenant } from "../../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../../lib/tenantPaths.js";
import { Badge, Panel } from "../shell/ui.jsx";
import {
  CATEGORY_LABELS, DEFAULT_SETTINGS, STATUS_INFO, dueBadges, dueState, formatDate, todayIso,
} from "../../lib/ppe/ppeDisplay.js";
import { describeError, myGear, newRequestId, reportFolder, reportMyGear, uploadPpeFile } from "../../lib/ppe/ppeService.js";
import "../../styles/ems-inventory.css";
import "../../styles/ems-equipment.css";
import "../../styles/ppe.css";

/** Report damage or contamination on one of my items. */
function ReportForm({ departmentId, uid, item, kind, onCancel, onDone }) {
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ description: "", unsafe: false, incidentNumber: "", occurredOn: todayIso() });
  const [files, setFiles] = useState([]);
  const uploaded = useRef(new Map());
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const photos = [];
      for (const file of files) {
        if (!uploaded.current.has(file)) uploaded.current.set(file, await uploadPpeFile(reportFolder(departmentId, uid), file, { imagesOnly: true }));
        photos.push(uploaded.current.get(file));
      }
      await reportMyGear(departmentId, item.id, requestId, { kind, ...form, photos });
      onDone(kind === "contamination"
        ? `${item.itemNumber} is marked contaminated. Bag it and get it to your officer for an advanced cleaning.`
        : `Damage on ${item.itemNumber} reported to your officers.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="ems-form ems-action-form" onSubmit={save}>
      <h3 className="ems-subhead">{kind === "contamination" ? "Report contamination" : "Report damage"}: {item.itemNumber}</h3>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <div className="ems-form-grid">
        {kind === "contamination" ? (
          <>
            <label className="config-field"><span>Incident number *</span><input value={form.incidentNumber} onChange={set("incidentNumber")} maxLength={60} required /></label>
            <label className="config-field"><span>Date *</span><input type="date" value={form.occurredOn} max={todayIso()} onChange={set("occurredOn")} required /></label>
            <label className="config-field ems-span-2"><span>What was it exposed to?</span><textarea rows={2} value={form.description} onChange={set("description")} maxLength={1000} /></label>
          </>
        ) : (
          <>
            <label className="config-field ems-span-2"><span>What's wrong? *</span><textarea rows={3} value={form.description} onChange={set("description")} maxLength={1000} required /></label>
            <label className="ems-check ems-span-2"><input type="checkbox" checked={form.unsafe} onChange={set("unsafe")} /> It isn't safe to wear</label>
          </>
        )}
        <label className="config-field ems-span-2">
          <span><Camera size={14} /> Photos (up to 6)</span>
          <input type="file" accept="image/*" capture="environment" multiple onChange={(e) => setFiles([...e.target.files].slice(0, 6))} />
        </label>
      </div>
      <div className="ems-row-actions">
        <button type="button" className="secondary-button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary-button" disabled={saving}>{saving ? "Sending…" : "Send report"}</button>
      </div>
    </form>
  );
}

/** My PPE (Employee Portal): the gear assigned to me, what's due, my fit tests, and reporting damage or contamination. */
export default function MyPpe({ user }) {
  const { departmentId } = useTenant();
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reporting, setReporting] = useState(null);

  const load = useCallback(() => {
    if (!ready) return;
    setError("");
    myGear(departmentId).then(setData).catch((e) => { setError(describeError(e)); setData({ items: [], fitTests: [], linked: true }); });
  }, [departmentId, ready]);
  useEffect(() => { load(); }, [load]);

  const settings = { ...DEFAULT_SETTINGS, ...(data?.settings || {}) };
  const latestFit = data?.fitTests?.[0];
  const fitState = latestFit ? (latestFit.result === "pass" ? dueState(latestFit.nextDue, undefined, settings.dueSoonDays) : "failed") : "none";

  if (!ready) return <Panel title="My PPE" icon={Shirt}><p className="occupancy-muted">Choose a department first.</p></Panel>;

  return (
    <div className="ppe-portal">
      {message ? <div className="df-success" role="status">{message}</div> : null}
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <Panel title="My PPE" icon={Shirt}>
        {!data ? <div className="page-loading" role="status">Loading…</div> : null}
        {data && !data.linked ? (
          <p className="occupancy-muted">Your sign-in isn't linked to a Personnel record yet, so gear assigned to you can't be found. Ask an administrator to link it.</p>
        ) : null}
        {data && data.linked && !data.items.length ? <div className="empty-table">No gear is assigned to you.</div> : null}
        {reporting ? (
          <ReportForm departmentId={departmentId} uid={user?.uid} item={reporting.item} kind={reporting.kind}
            onCancel={() => setReporting(null)} onDone={(text) => { setReporting(null); setMessage(text); load(); }} />
        ) : null}
        {data?.items?.length ? (
          <ul className="ppe-my-list">
            {data.items.map((item) => {
              const info = STATUS_INFO[item.status] || STATUS_INFO.in_service;
              const badges = dueBadges(item, undefined, settings);
              return (
                <li key={item.id} className="ppe-my-item">
                  <div>
                    <strong>{CATEGORY_LABELS[item.category]} {item.itemNumber}</strong>
                    <small className="ems-block occupancy-muted">
                      {[item.manufacturer, item.model, item.size && `Size ${item.size}`].filter(Boolean).join(" · ")}
                      {item.manufactureDate ? ` · Made ${formatDate(item.manufactureDate)}` : ""}
                    </small>
                    <div className="ems-badges">
                      <Badge tone={info.tone}>{info.label}</Badge>
                      {badges.map((b) => <Badge key={b.label} tone={b.tone}>{b.label}</Badge>)}
                      {!badges.length && item.status === "in_service" ? <Badge tone="success">All current</Badge> : null}
                    </div>
                    {item.openProblem ? <p className="ems-problem"><AlertTriangle size={14} /> {item.openProblem.description}</p> : null}
                    {item.status === "contaminated" ? <p className="ems-problem"><Biohazard size={14} /> Don't wear it until it has had an advanced cleaning.</p> : null}
                  </div>
                  {item.status !== "retired" && !reporting ? (
                    <div className="ems-row-actions">
                      <button type="button" className="secondary-button" onClick={() => setReporting({ item, kind: "damage" })}><AlertTriangle size={14} /> Report damage</button>
                      {item.status !== "contaminated" ? (
                        <button type="button" className="secondary-button" onClick={() => setReporting({ item, kind: "contamination" })}><Biohazard size={14} /> Report contamination</button>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </Panel>
      <Panel title="My SCBA fit test" icon={ScanFace}>
        {fitState === "none" ? <p className="occupancy-muted">No fit test on file. Fit tests are required every year before you wear SCBA.</p> : null}
        {latestFit ? (
          <p>
            Last tested {formatDate(latestFit.testedOn)} ({latestFit.method}): {latestFit.result === "pass" ? "passed" : "failed"}.{" "}
            {latestFit.result === "pass" ? <>Next due {formatDate(latestFit.nextDue)}. </> : null}
            {fitState === "overdue" ? <Badge tone="critical">Overdue</Badge> : null}
            {fitState === "soon" ? <Badge tone="warning">Due soon</Badge> : null}
            {fitState === "failed" ? <Badge tone="critical">Not cleared: see your officer</Badge> : null}
          </p>
        ) : null}
      </Panel>
    </div>
  );
}
