import { useEffect, useMemo, useState } from "react";
import { Biohazard, CalendarClock, HeartPulse, History, Plus, Settings, UserRound } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { FleetSummary, Panel } from "../components/shell/ui.jsx";
import {
  EXPOSURE_STATUSES, EXPOSURE_TYPES, HEALTH_RECORD_STATUSES, HEALTH_RECORD_TYPES, HEALTH_RESULTS, departmentCompliance,
  exposureTypeLabel, filterExposures, filterHealthRecords, formatDate, healthRecordLabel, incidentLabel, isOwnRecordForUser,
  personLabel, todayIso, withDefaults,
} from "../lib/exposures/exposureLogic.js";
import {
  describeError, watchExposureAudit, watchExposureSettings, watchExposures, watchHealthRecords,
} from "../lib/exposures/exposureService.js";
import { loadIncidentOptions } from "../lib/exposures/nerisIncidents.js";
import ExposureFormModal from "../components/exposures/ExposureFormModal.jsx";
import ExposureDetailModal from "../components/exposures/ExposureDetailModal.jsx";
import { HealthRecordDetailModal, HealthRecordFormModal } from "../components/exposures/HealthRecordModals.jsx";
import MemberHistoryView from "../components/exposures/MemberHistoryView.jsx";
import ExposureSettingsPanel from "../components/exposures/ExposureSettingsPanel.jsx";
import { DueBadge, ExposureStatusBadge, HealthStatusBadge } from "../components/exposures/exposureUi.jsx";
import "../styles/ems-inventory.css";
import "../styles/exposures.css";

/**
 * Health & Exposure: every member's exposure records and health records (physicals,
 * fitness, cancer screenings, vaccinations, respirator clearances), what's due across
 * the department, one member's full history with export, and settings. Confidential:
 * only viewExposureRecords / manageExposureRecords open it. Changes go through the
 * exposure* Cloud Functions.
 */
export default function ExposureRecordsPage({ permissions, isCreator, personnel = [], user, membership }) {
  const { departmentId, profile, isModuleEnabled } = useTenant();
  const has = (key) => isCreator || permissions?.[key] === true;
  const canManage = has("manageExposureRecords");
  const canView = canManage || has("viewExposureRecords");
  const ready = Boolean(departmentId && departmentId !== PLATFORM_SCOPE_ID);

  const [tab, setTab] = useState("exposures");
  const [exposures, setExposures] = useState([]);
  const [healthRecords, setHealthRecords] = useState([]);
  const [settingsDoc, setSettingsDoc] = useState(null);
  const [audit, setAudit] = useState([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [modal, setModal] = useState(null);
  const [incidents, setIncidents] = useState(null);
  const [filters, setFilters] = useState({ query: "", type: "", status: "open", from: "", to: "" });
  const [healthFilter, setHealthFilter] = useState({ query: "", type: "", status: "" });
  const [memberId, setMemberId] = useState("");
  const today = todayIso();

  useEffect(() => {
    if (!ready || !canView) return undefined;
    const onError = (e) => setError(describeError(e));
    const stops = [
      watchExposures(departmentId, setExposures, onError),
      watchHealthRecords(departmentId, setHealthRecords, onError),
      watchExposureSettings(departmentId, setSettingsDoc, () => setSettingsDoc(null)),
      watchExposureAudit(departmentId, setAudit, () => setAudit([])),
    ];
    return () => stops.forEach((stop) => stop());
  }, [departmentId, ready, canView]);

  const canSeeNeris = (isCreator || permissions?.viewNerisReports === true) && (!isModuleEnabled || isModuleEnabled("nerisFireReports"));
  useEffect(() => {
    if (!ready || !canManage || !canSeeNeris || incidents) return;
    loadIncidentOptions(departmentId).then(setIncidents).catch(() => setIncidents([]));
  }, [ready, canManage, canSeeNeris, departmentId, incidents]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(timer);
  }, [message]);

  const settings = useMemo(() => withDefaults(settingsDoc), [settingsDoc]);
  const people = useMemo(() => (Array.isArray(personnel) ? personnel : []).filter((p) => p?.id), [personnel]);
  const compliance = useMemo(() => departmentCompliance({ people, exposures, healthRecords, settings, today }),
    [people, exposures, healthRecords, settings, today]);
  const shownExposures = useMemo(() => filterExposures(exposures, filters), [exposures, filters]);
  const shownHealth = useMemo(() => filterHealthRecords(healthRecords, healthFilter), [healthRecords, healthFilter]);
  const memberHistory = useMemo(() => (memberId ? {
    exposures: exposures.filter((e) => e.personnelId === memberId && e.status !== "voided"),
    healthRecords: healthRecords.filter((r) => r.personnelId === memberId && !["voided", "withdrawn"].includes(r.status)),
    settings,
  } : null), [memberId, exposures, healthRecords, settings]);

  const me = { uid: user?.uid || "", personnelId: membership?.personnelId || "" };
  const openExposure = modal?.kind === "exposure" ? exposures.find((e) => e.id === modal.id) : null;
  const editExposure = modal?.kind === "editExposure" ? exposures.find((e) => e.id === modal.id) : null;
  const openHealth = modal?.kind === "health" ? healthRecords.find((r) => r.id === modal.id) : null;
  const editHealth = modal?.kind === "editHealth" ? healthRecords.find((r) => r.id === modal.id) : null;
  const done = (text) => { setModal(null); setMessage(text); };

  const openCount = exposures.filter((e) => e.status === "reported").length;
  const pendingHealth = healthRecords.filter((r) => r.status === "pending").length;
  const totals = compliance.reduce((t, r) => ({ overdue: t.overdue + r.overdue, dueSoon: t.dueSoon + r.dueSoon, missing: t.missing + r.missing }), { overdue: 0, dueSoon: 0, missing: 0 });
  const openFollowUps = exposures.filter((e) => !["closed", "voided"].includes(e.status)).reduce((n, e) => n + (e.followUps || []).filter((f) => f.status === "open").length, 0);

  const tabs = [
    { id: "exposures", label: `Exposures${openCount ? ` (${openCount} to review)` : ""}`, icon: Biohazard },
    { id: "health", label: `Health records${pendingHealth ? ` (${pendingHealth} to verify)` : ""}`, icon: HeartPulse },
    { id: "due", label: `Due${totals.overdue ? ` (${totals.overdue} overdue)` : ""}`, icon: CalendarClock },
    { id: "member", label: "Member history", icon: UserRound },
    { id: "activity", label: "Activity", icon: History },
    { id: "settings", label: "Settings", icon: Settings },
  ];
  const setFilter = (key) => (e) => setFilters((p) => ({ ...p, [key]: e.target.value }));

  return (
    <div className="module-page ems-inventory-page exposure-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><HeartPulse size={22} /></span>
          <div>
            <h1>Health &amp; Exposure</h1>
            <p>Exposure records, physicals, screenings and vaccinations for every member, with follow-up and due dates. Confidential: only health and safety officers see this page.</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : !canView ? (
        <p className="occupancy-muted">You don't have permission to see health and exposure records. Your own are in the Employee Portal under My Exposures.</p>
      ) : (
        <>
          <FleetSummary items={[
            ["Exposures to review", openCount, openCount ? "warning" : "neutral"],
            ["Health records to verify", pendingHealth, pendingHealth ? "warning" : "neutral"],
            ["Open follow-ups", openFollowUps, openFollowUps ? "info" : "neutral"],
            ["Overdue health records", totals.overdue, totals.overdue ? "critical" : "neutral"],
            ["Due soon", totals.dueSoon, totals.dueSoon ? "warning" : "neutral"],
            ["Required, not on file", totals.missing, totals.missing ? "critical" : "neutral"],
          ]} />
          <section className="cert-toolbar">
            <div className="segmented-control" role="tablist" aria-label="Health and exposure views">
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

          {tab === "exposures" ? (
            <Panel title="Exposure records" icon={Biohazard}
              action={canManage ? <button type="button" className="primary-button" onClick={() => setModal({ kind: "newExposure" })}><Plus size={14} /> Record an exposure</button> : null}>
              <div className="ems-filters exposure-filters">
                <input value={filters.query} onChange={setFilter("query")} placeholder="Search member, incident, chemical…" aria-label="Search exposures" />
                <select value={filters.type} onChange={setFilter("type")} aria-label="Type">
                  <option value="">All types</option>
                  {Object.entries(EXPOSURE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <select value={filters.status} onChange={setFilter("status")} aria-label="Status">
                  <option value="open">Open (reported or reviewed)</option>
                  <option value="">All but voided</option>
                  {Object.entries(EXPOSURE_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <label>From <input type="date" value={filters.from} onChange={setFilter("from")} /></label>
                <label>To <input type="date" value={filters.to} onChange={setFilter("to")} /></label>
              </div>
              <div className="data-table-wrap">
                <table className="ems-table">
                  <thead><tr><th>Date</th><th>Member</th><th>Exposure</th><th>Incident</th><th>Follow-up</th><th>Status</th><th><span className="sr-only">Open</span></th></tr></thead>
                  <tbody>
                    {shownExposures.map((e) => {
                      const open = (e.followUps || []).filter((f) => f.status === "open").length;
                      return (
                        <tr key={e.id}>
                          <td>{formatDate(e.occurredDate)}{e.occurredTime ? <small className="ems-block occupancy-muted">{e.occurredTime}</small> : null}</td>
                          <td><strong>{e.memberName}</strong>{!e.reportedBySelf ? <small className="ems-block occupancy-muted">Recorded by {e.createdByName}</small> : null}</td>
                          <td>{exposureTypeLabel(e)}{e.agent ? <small className="ems-block occupancy-muted">{e.agent}</small> : null}</td>
                          <td>{incidentLabel(e.incident) || "—"}</td>
                          <td>{open ? `${open} open` : "—"}</td>
                          <td><ExposureStatusBadge status={e.status} /></td>
                          <td><button type="button" className="link-button" onClick={() => setModal({ kind: "exposure", id: e.id })}>View</button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!shownExposures.length ? <div className="empty-table">{exposures.length ? "No exposures match." : "No exposures recorded yet."}</div> : null}
              </div>
            </Panel>
          ) : null}

          {tab === "health" ? (
            <Panel title="Health records" icon={HeartPulse}
              action={canManage ? <button type="button" className="primary-button" onClick={() => setModal({ kind: "newHealth" })}><Plus size={14} /> Add a health record</button> : null}>
              <div className="ems-filters exposure-filters">
                <input value={healthFilter.query} onChange={(e) => setHealthFilter((p) => ({ ...p, query: e.target.value }))} placeholder="Search member, provider…" aria-label="Search health records" />
                <select value={healthFilter.type} onChange={(e) => setHealthFilter((p) => ({ ...p, type: e.target.value }))} aria-label="Record type">
                  <option value="">All records</option>
                  {Object.entries(HEALTH_RECORD_TYPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
                <select value={healthFilter.status} onChange={(e) => setHealthFilter((p) => ({ ...p, status: e.target.value }))} aria-label="Record status">
                  <option value="">All but voided and withdrawn</option>
                  {Object.entries(HEALTH_RECORD_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}{k === "pending" && pendingHealth ? ` (${pendingHealth})` : ""}</option>)}
                </select>
              </div>
              <p className="occupancy-muted">Records members add themselves wait for verification. They count toward what's due only once verified.</p>
              <div className="data-table-wrap">
                <table className="ems-table">
                  <thead><tr><th>Date</th><th>Member</th><th>Record</th><th>Result</th><th>Status</th><th>Next due</th><th><span className="sr-only">Open</span></th></tr></thead>
                  <tbody>
                    {shownHealth.map((r) => (
                      <tr key={r.id}>
                        <td>{formatDate(r.date)}</td>
                        <td><strong>{r.memberName}</strong>{r.source === "member" ? <small className="ems-block occupancy-muted">Added by the member</small> : null}</td>
                        <td>{healthRecordLabel(r)}</td>
                        <td>{HEALTH_RESULTS[r.result] || r.result}</td>
                        <td><HealthStatusBadge status={r.status} /></td>
                        <td>{r.nextDueDate ? formatDate(r.nextDueDate) : "—"}</td>
                        <td><button type="button" className="link-button" onClick={() => setModal({ kind: "health", id: r.id })}>View</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!shownHealth.length ? <div className="empty-table">{healthRecords.length ? "No records match." : "No health records yet."}</div> : null}
              </div>
            </Panel>
          ) : null}

          {tab === "due" ? (
            <Panel title="Due across the department" icon={CalendarClock}>
              <p className="occupancy-muted">Each member's next physical, screening and vaccination from their latest record, records every member needs ({settings.requiredTypes.map((t) => HEALTH_RECORD_TYPES[t]?.label).filter(Boolean).join(", ") || "none set"}), and open exposure follow-ups.</p>
              <div className="data-table-wrap">
                <table className="ems-table">
                  <thead><tr><th>Member</th><th>Needs attention</th><th><span className="sr-only">Open</span></th></tr></thead>
                  <tbody>
                    {compliance.filter((r) => r.overdue || r.dueSoon || r.missing || r.items.some((i) => i.status === "open")).map((r) => (
                      <tr key={r.personnelId}>
                        <td><strong>{r.name}</strong></td>
                        <td>
                          <ul className="exposure-due-inline">
                            {r.items.filter((i) => i.status !== "ok").map((i) => (
                              <li key={`${i.kind}-${i.recordId}-${i.followUpId || i.label}`}><DueBadge status={i.status} dueDate={i.dueDate} /> {i.label}</li>
                            ))}
                          </ul>
                        </td>
                        <td><button type="button" className="link-button" onClick={() => { setMemberId(r.personnelId); setTab("member"); }}>History</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!compliance.some((r) => r.items.some((i) => i.status !== "ok")) ? <div className="empty-table">Everyone is current.</div> : null}
              </div>
            </Panel>
          ) : null}

          {tab === "member" ? (
            <>
              <section className="ems-filters exposure-filters">
                <label className="config-field">
                  <span>Member</span>
                  <select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
                    <option value="">Choose a member…</option>
                    {people.map((p) => ({ id: p.id, name: personLabel(p) })).sort((a, b) => a.name.localeCompare(b.name))
                      .map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
              </section>
              {memberHistory ? (
                <MemberHistoryView departmentId={departmentId} history={memberHistory} target={{ personnelId: memberId }} departmentName={profile?.name || ""}
                  onReport={canManage ? () => setModal({ kind: "newExposure", personnelId: memberId }) : null} reportLabel="Record an exposure"
                  onOpenExposure={(e) => setModal({ kind: "exposure", id: e.id })}
                  onOpenHealth={(r) => setModal({ kind: "health", id: r.id })} />
              ) : <p className="occupancy-muted">Choose a member to see their full history and export it for a claim.</p>}
            </>
          ) : null}

          {tab === "activity" ? (
            <Panel title="Activity" icon={History}>
              <div className="data-table-wrap">
                <table className="ems-table">
                  <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
                  <tbody>
                    {audit.map((a) => (
                      <tr key={a.id}><td>{String(a.at || "").slice(0, 16).replace("T", " ")}</td><td>{a.actorName}</td><td>{a.summary}</td></tr>
                    ))}
                  </tbody>
                </table>
                {!audit.length ? <div className="empty-table">No activity yet.</div> : null}
              </div>
            </Panel>
          ) : null}

          {tab === "settings" ? (
            <ExposureSettingsPanel key={settingsDoc?.updatedAt || "default"} departmentId={departmentId} settings={settingsDoc} canManage={canManage} onMessage={setMessage} />
          ) : null}

          {modal?.kind === "newExposure" || editExposure ? (
            <ExposureFormModal departmentId={departmentId} record={editExposure} people={canManage ? people : null} incidents={incidents}
              key={modal.personnelId || modal.id || "new"}
              initialPersonnelId={modal.personnelId || ""} onClose={() => setModal(null)} onDone={done} />
          ) : null}
          {openExposure ? (
            <ExposureDetailModal departmentId={departmentId} record={openExposure} canManage={canManage}
              isOwn={isOwnRecordForUser(openExposure, me)} uid={user?.uid} settings={settings}
              onEdit={() => setModal({ kind: "editExposure", id: openExposure.id })}
              onClose={() => setModal(null)} onMessage={setMessage} />
          ) : null}
          {modal?.kind === "newHealth" || editHealth ? (
            <HealthRecordFormModal departmentId={departmentId} record={editHealth} people={people} personnelId={memberId} settings={settings}
              onClose={() => setModal(null)} onDone={done} />
          ) : null}
          {openHealth ? (
            <HealthRecordDetailModal departmentId={departmentId} record={openHealth} canManage={canManage} uid={user?.uid} personnelId={me.personnelId}
              onEdit={() => setModal({ kind: "editHealth", id: openHealth.id })}
              onClose={() => setModal(null)} onMessage={setMessage} />
          ) : null}
        </>
      )}
    </div>
  );
}
