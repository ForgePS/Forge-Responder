import { useEffect, useMemo, useState } from "react";
import { ClipboardList, FileSearch, Gauge, LayoutDashboard, Plus, Settings } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { Badge, FleetSummary, Modal, Panel } from "../components/shell/ui.jsx";
import {
  AGE_BUCKETS, PLAN_REVIEW_TYPES, SUBMITTAL_OPEN_STATUSES, SUBMITTAL_STATUSES, SUBMITTAL_STATUS_LABELS, SUBMITTAL_STATUS_TONES,
  currentCycleReceived, daysBetween, formatDate, localToday, matchesSearch, planReviewAging, planReviewTypeLabel, turnaroundStats,
} from "../lib/permits/permitConstants.js";
import {
  describeError, planReviewCall, watchInspectionTypes, watchOccupancies, watchPermitRecords, watchPersonnel, watchPlanReviewSettings, watchSubmittals,
} from "../lib/permits/permitsService.js";
import PlanReviewDetail from "../components/permits/PlanReviewDetail.jsx";
import SubmittalModal from "../components/permits/SubmittalModal.jsx";
import { ErrorBox, FormActions, useAction } from "../components/permits/common.jsx";
import "../styles/permits.css";

function SettingsModal({ departmentId, settings, inspectionTypes, onClose, onDone }) {
  const [form, setForm] = useState(() => ({
    submittalPrefix: settings?.submittalPrefix || "PR",
    targetDays: String(settings?.targetDays || 14),
    targetDaysByType: Object.fromEntries(PLAN_REVIEW_TYPES.map((t) => [t.id, settings?.targetDaysByType?.[t.id] ? String(settings.targetDaysByType[t.id]) : ""])),
    timeZone: settings?.timeZone || "America/Chicago",
    reviewerTitle: settings?.reviewerTitle ?? "Plans Examiner",
    letterFooter: settings?.letterFooter ?? "",
    acceptanceInspectionTypeId: settings?.acceptanceInspectionTypeId || "",
  }));
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  return (
    <Modal title="Plan review settings" onClose={onClose}>
      <form className="pmt-form" onSubmit={(e) => {
        e.preventDefault();
        const byType = {};
        for (const [k, v] of Object.entries(form.targetDaysByType)) if (Number(v) > 0) byType[k] = Math.round(Number(v));
        run(() => planReviewCall(departmentId, "saveSettings", { settings: { ...form, targetDays: Number(form.targetDays), targetDaysByType: byType } }), "Plan review settings saved.");
      }}>
        <ErrorBox error={error} />
        <div className="pmt-form-grid">
          <label className="config-field"><span>Submittal number prefix</span><input value={form.submittalPrefix} onChange={set("submittalPrefix")} maxLength={12} /></label>
          <label className="config-field"><span>Target turnaround (days)</span><input type="number" min={1} max={365} value={form.targetDays} onChange={set("targetDays")} /></label>
          {PLAN_REVIEW_TYPES.map((t) => (
            <label key={t.id} className="config-field"><span>{t.label} target (days)</span>
              <input type="number" min={1} max={365} value={form.targetDaysByType[t.id]} placeholder="Default"
                onChange={(e) => setForm((p) => ({ ...p, targetDaysByType: { ...p.targetDaysByType, [t.id]: e.target.value } }))} />
            </label>
          ))}
          <label className="config-field"><span>Time zone</span><input value={form.timeZone} onChange={set("timeZone")} maxLength={60} /></label>
          <label className="config-field"><span>Reviewer title on letters</span><input value={form.reviewerTitle} onChange={set("reviewerTitle")} maxLength={120} /></label>
          <label className="config-field pmt-span-2"><span>Acceptance inspection type</span>
            <select value={form.acceptanceInspectionTypeId} onChange={set("acceptanceInspectionTypeId")}>
              <option value="">Ask each time</option>
              {inspectionTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="config-field pmt-span-2"><span>Letter footer</span><textarea rows={3} value={form.letterFooter} onChange={set("letterFooter")} maxLength={1500} /></label>
        </div>
        <FormActions saving={saving} onCancel={onClose} submitLabel="Save settings" />
      </form>
    </Modal>
  );
}

function SubmittalTable({ submittals, today, onOpen, emptyText }) {
  return (
    <div className="data-table-wrap">
      <table className="pmt-table">
        <thead><tr><th>Number</th><th>Project</th><th>Type</th><th>Reviewer</th><th>Status</th><th>Review</th><th>Age</th></tr></thead>
        <tbody>
          {submittals.map((s) => {
            const active = ["received", "in_review"].includes(s.status);
            const age = daysBetween(currentCycleReceived(s), today) ?? 0;
            const late = active && s.dueOn && s.dueOn < today;
            return (
              <tr key={s.id}>
                <td><button type="button" className="pmt-row-link" onClick={() => onOpen(s.id)}>{s.submittalNumber}</button></td>
                <td>{s.projectName}<small className="pmt-block occupancy-muted">{s.occupancySnapshot?.name || s.address}</small></td>
                <td>{planReviewTypeLabel(s.projectType)}</td>
                <td>{s.reviewer?.name || <span className="occupancy-muted">Unassigned</span>}</td>
                <td><Badge tone={SUBMITTAL_STATUS_TONES[s.status]}>{SUBMITTAL_STATUS_LABELS[s.status] || s.status}</Badge></td>
                <td>{s.currentCycle}</td>
                <td>
                  {active ? <>{age} day{age === 1 ? "" : "s"}<small className={`pmt-block ${late ? "pmt-late" : "occupancy-muted"}`}>{late ? `Target ${formatDate(s.dueOn)} passed` : `Target ${formatDate(s.dueOn)}`}</small></>
                    : s.closedOn ? <span className="occupancy-muted">Closed {formatDate(s.closedOn)}</span> : <span className="occupancy-muted">With applicant</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!submittals.length ? <div className="empty-table">{emptyText}</div> : null}
    </div>
  );
}

/**
 * Fire protection plan review: submittals, plan sets, review cycles with code-cited
 * comments, outcomes and letters, turnaround, and the acceptance inspection.
 */
export default function PlanReviewPage({ permissions, isCreator, user }) {
  const { departmentId, profile } = useTenant();
  const has = (key) => isCreator || permissions?.[key] === true;
  const canReview = has("reviewPlans") || has("editInspections");
  const canConfig = has("reviewPlans") || has("manageInspectionConfig");
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;

  const [tab, setTab] = useState("dashboard");
  const [submittals, setSubmittals] = useState([]);
  const [settings, setSettings] = useState(null);
  const [occupancies, setOccupancies] = useState([]);
  const [permits, setPermits] = useState([]);
  const [personnel, setPersonnel] = useState([]);
  const [inspectionTypes, setInspectionTypes] = useState([]);
  const [openId, setOpenId] = useState("");
  const [modal, setModal] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("open");
  const [typeFilter, setTypeFilter] = useState("");
  const [mine, setMine] = useState(false);

  useEffect(() => {
    if (!ready) return undefined;
    const onError = (e) => setError(describeError(e));
    const quiet = () => undefined;
    const stops = [
      watchSubmittals(departmentId, setSubmittals, onError),
      watchPlanReviewSettings(departmentId, setSettings, quiet),
      watchOccupancies(departmentId, setOccupancies, quiet),
      watchPermitRecords(departmentId, setPermits, quiet),
      watchPersonnel(departmentId, setPersonnel, quiet),
      watchInspectionTypes(departmentId, setInspectionTypes, quiet),
    ];
    return () => stops.forEach((stop) => stop());
  }, [departmentId, ready]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(timer);
  }, [message]);

  const today = localToday();
  const uid = user?.uid || "";
  const aging = useMemo(() => planReviewAging(submittals, today), [submittals, today]);
  const turnaround = useMemo(() => turnaroundStats(submittals), [submittals]);
  const openSubmittal = submittals.find((s) => s.id === openId) || null;
  const activeInspectionTypes = inspectionTypes.filter((t) => t.lifecycleStatus !== "archived").sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const printContext = { departmentName: profile?.name || profile?.displayTitle || "", departmentAddress: profile?.address || "", departmentPhone: profile?.phone || "", reviewerTitle: settings?.reviewerTitle, footer: settings?.letterFooter };
  const withDepartment = useMemo(() => submittals
    .filter((s) => ["received", "in_review"].includes(s.status))
    .sort((a, b) => String(currentCycleReceived(a)).localeCompare(String(currentCycleReceived(b)))), [submittals]);

  const filtered = useMemo(() => submittals
    .filter((s) => (statusFilter === "open" ? SUBMITTAL_OPEN_STATUSES.includes(s.status) : !statusFilter || s.status === statusFilter))
    .filter((s) => !typeFilter || s.projectType === typeFilter)
    .filter((s) => !mine || s.reviewer?.uid === uid)
    .filter((s) => matchesSearch(s, query, ["submittalNumber", "projectName", "address", "permitNumber", "buildingPermitNumber", (r) => r.applicant?.name, (r) => r.applicant?.company, (r) => r.occupancySnapshot?.name, (r) => r.reviewer?.name]))
    .sort((a, b) => String(b.receivedOn).localeCompare(String(a.receivedOn))), [submittals, statusFilter, typeFilter, mine, uid, query]);

  const tabs = [
    { id: "dashboard", label: "Overview", icon: LayoutDashboard },
    { id: "submittals", label: "Submittals", icon: ClipboardList },
  ];

  return (
    <div className="module-page pmt-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><FileSearch size={22} /></span>
          <div>
            <h1>Plan Review</h1>
            <p>Fire protection plan submittals: review cycles, code-cited comments, letters and the acceptance inspection.</p>
          </div>
        </div>
        {ready && !openSubmittal ? (
          <div className="pmt-actions">
            {canConfig ? <button type="button" className="secondary-button" onClick={() => setModal("settings")}><Settings size={14} /> Settings</button> : null}
            {canReview ? <button type="button" className="primary-button" onClick={() => setModal("create")}><Plus size={14} /> New submittal</button> : null}
          </div>
        ) : null}
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          {message ? <div className="df-success" role="status">{message}</div> : null}
          {openSubmittal ? (
            <PlanReviewDetail departmentId={departmentId} submittal={openSubmittal} occupancies={occupancies} permits={permits} personnel={personnel}
              inspectionTypes={activeInspectionTypes} settings={settings} printContext={printContext} canReview={canReview} uid={uid}
              onBack={() => setOpenId("")} onMessage={setMessage} />
          ) : (
            <>
              <section className="cert-toolbar">
                <div className="segmented-control" role="tablist" aria-label="Plan review views">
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
              {tab === "dashboard" ? (
                <>
                  <FleetSummary items={[
                    ["In review with us", withDepartment.length, "info"],
                    ["Past target", aging.overdue, aging.overdue ? "warning" : "neutral"],
                    ["Waiting on applicant", aging.withApplicant, "neutral"],
                    ["Average turnaround", turnaround.average === null ? "—" : `${turnaround.average} days`, "neutral"],
                    ["90th percentile", turnaround.p90 === null ? "—" : `${turnaround.p90} days`, "neutral"],
                  ]} />
                  <Panel title="Plan reviews by age" icon={Gauge}>
                    <div className="pmt-aging">
                      {AGE_BUCKETS.map((b) => (
                        <div key={b.id} className={`pmt-aging-cell${b.id === "31+" && aging.buckets[b.id] ? " is-late" : ""}`}>
                          <strong>{aging.buckets[b.id]}</strong>
                          <span>{b.label}</span>
                        </div>
                      ))}
                    </div>
                    <p className="occupancy-muted">Days since the current review cycle was received. Turnaround covers {turnaround.cycles} decided review{turnaround.cycles === 1 ? "" : "s"}.</p>
                  </Panel>
                  <Panel title="In review, oldest first" icon={ClipboardList}>
                    <SubmittalTable submittals={withDepartment} today={today} onOpen={setOpenId} emptyText="Nothing waiting on review." />
                  </Panel>
                </>
              ) : null}
              {tab === "submittals" ? (
                <Panel title="Submittals" icon={ClipboardList}>
                  <div className="pmt-filters">
                    <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search number, project, applicant, address" aria-label="Search submittals" />
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Status">
                      <option value="open">Open</option>
                      <option value="">Everything</option>
                      {SUBMITTAL_STATUSES.map((s) => <option key={s} value={s}>{SUBMITTAL_STATUS_LABELS[s]}</option>)}
                    </select>
                    <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Project type">
                      <option value="">All types</option>
                      {PLAN_REVIEW_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                    </select>
                    <label className="pmt-check"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Assigned to me</label>
                  </div>
                  <SubmittalTable submittals={filtered} today={today} onOpen={setOpenId} emptyText="Nothing matches." />
                </Panel>
              ) : null}
            </>
          )}
          {modal === "create" ? (
            <SubmittalModal departmentId={departmentId} occupancies={occupancies} permits={permits}
              onClose={() => setModal("")}
              onDone={(text, result) => { setModal(""); setMessage(text); if (result?.submittalId) setOpenId(result.submittalId); }} />
          ) : null}
          {modal === "settings" ? (
            <SettingsModal departmentId={departmentId} settings={settings} inspectionTypes={activeInspectionTypes}
              onClose={() => setModal("")} onDone={(text) => { setModal(""); setMessage(text); }} />
          ) : null}
        </>
      )}
    </div>
  );
}
