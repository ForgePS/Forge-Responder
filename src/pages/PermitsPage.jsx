import { useEffect, useMemo, useState } from "react";
import { CalendarClock, ClipboardList, LayoutDashboard, ListChecks, Plus, Stamp } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { Badge, FleetSummary, Panel } from "../components/shell/ui.jsx";
import {
  FEE_STATUS_LABELS, PERMIT_STATUSES, PERMIT_STATUS_LABELS, PERMIT_STATUS_TONES, daysBetween, expiringPermits, formatDate, formatMoney,
  localToday, matchesSearch, permitDashboard,
} from "../lib/permits/permitConstants.js";
import {
  describeError, watchFeeSchedules, watchInspectionTypes, watchOccupancies, watchPermitRecords, watchPermitSettings, watchPermitTypes,
} from "../lib/permits/permitsService.js";
import PermitApplicationModal from "../components/permits/PermitApplicationModal.jsx";
import PermitDetail from "../components/permits/PermitDetail.jsx";
import PermitTypesTab from "../components/permits/PermitTypesTab.jsx";
import "../styles/permits.css";

function PermitTable({ permits, onOpen, today, emptyText }) {
  return (
    <div className="data-table-wrap">
      <table className="pmt-table">
        <thead><tr><th>Number</th><th>Type</th><th>Applicant</th><th>Location</th><th>Status</th><th>Fee</th><th>Dates</th></tr></thead>
        <tbody>
          {permits.map((p) => {
            const left = p.status === "issued" && p.expiresOn ? daysBetween(today, p.expiresOn) : null;
            return (
              <tr key={p.id}>
                <td><button type="button" className="pmt-row-link" onClick={() => onOpen(p.id)}>{p.permitNumber || p.applicationNumber}</button>{p.permitNumber ? <small className="pmt-block occupancy-muted">{p.applicationNumber}</small> : null}</td>
                <td>{p.typeSnapshot?.name}</td>
                <td>{p.applicant?.company || p.applicant?.name}{p.applicant?.company && p.applicant?.name ? <small className="pmt-block occupancy-muted">{p.applicant.name}</small> : null}</td>
                <td>{p.occupancySnapshot?.name || p.address}{p.occupancySnapshot?.name ? <small className="pmt-block occupancy-muted">{p.address}</small> : null}</td>
                <td><Badge tone={PERMIT_STATUS_TONES[p.status]}>{PERMIT_STATUS_LABELS[p.status] || p.status}</Badge></td>
                <td className="pmt-num">{p.fee?.amount ? <>{formatMoney(p.fee.amount)}<small className="pmt-block occupancy-muted">{FEE_STATUS_LABELS[p.feeStatus]}</small></> : "—"}</td>
                <td>
                  {p.status === "issued" || p.status === "expired"
                    ? <>{p.expiresOn ? `Expires ${formatDate(p.expiresOn)}` : "No expiration"}{left !== null && left <= 30 ? <small className={`pmt-block ${left < 0 ? "pmt-late" : "occupancy-muted"}`}>{left < 0 ? "Past" : `${left} days left`}</small> : null}</>
                    : <>Submitted {formatDate(p.submittedAt)}<small className="pmt-block occupancy-muted">{daysBetween((p.submittedAt || "").slice(0, 10), today) ?? 0} days</small></>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!permits.length ? <div className="empty-table">{emptyText}</div> : null}
    </div>
  );
}

/**
 * Permits (IFC 105): applications, review, fees, issue, conditions, required inspections,
 * expiration and renewal. Every change goes through the permitsApi callable.
 */
export default function PermitsPage({ permissions, isCreator, user }) {
  const { departmentId, profile } = useTenant();
  const has = (key) => isCreator || permissions?.[key] === true;
  const canProcess = has("managePermits") || has("editInspections");
  const canConfig = has("managePermits") || has("manageInspectionConfig");
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;

  const [tab, setTab] = useState("dashboard");
  const [permits, setPermits] = useState([]);
  const [types, setTypes] = useState([]);
  const [settings, setSettings] = useState(null);
  const [occupancies, setOccupancies] = useState([]);
  const [inspectionTypes, setInspectionTypes] = useState([]);
  const [feeSchedules, setFeeSchedules] = useState([]);
  const [openId, setOpenId] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("open");
  const [typeFilter, setTypeFilter] = useState("");

  useEffect(() => {
    if (!ready) return undefined;
    const onError = (e) => setError(describeError(e));
    const quiet = () => undefined;
    const stops = [
      watchPermitRecords(departmentId, setPermits, onError),
      watchPermitTypes(departmentId, setTypes, onError),
      watchPermitSettings(departmentId, setSettings, quiet),
      watchOccupancies(departmentId, setOccupancies, quiet),
      watchInspectionTypes(departmentId, setInspectionTypes, quiet),
      watchFeeSchedules(departmentId, setFeeSchedules, quiet),
    ];
    return () => stops.forEach((stop) => stop());
  }, [departmentId, ready]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(timer);
  }, [message]);

  const today = localToday();
  const stats = useMemo(() => permitDashboard(permits, today), [permits, today]);
  const expiring = useMemo(() => expiringPermits(permits, today, 30), [permits, today]);
  const openPermit = permits.find((p) => p.id === openId) || null;
  const printContext = { departmentName: profile?.name || profile?.displayTitle || "", departmentAddress: profile?.address || "", departmentPhone: profile?.phone || "" };
  const activeInspectionTypes = inspectionTypes.filter((t) => t.lifecycleStatus !== "archived").sort((a, b) => String(a.name).localeCompare(String(b.name)));

  const filtered = useMemo(() => permits
    .filter((p) => (statusFilter === "open" ? ["submitted", "in_review", "approved"].includes(p.status) : !statusFilter || p.status === statusFilter))
    .filter((p) => !typeFilter || p.permitTypeId === typeFilter)
    .filter((p) => matchesSearch(p, query, ["applicationNumber", "permitNumber", "address", "description", (r) => r.applicant?.name, (r) => r.applicant?.company, (r) => r.occupancySnapshot?.name]))
    .sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt))), [permits, statusFilter, typeFilter, query]);

  const tabs = [
    { id: "dashboard", label: "Overview", icon: LayoutDashboard },
    { id: "permits", label: "Applications and permits", icon: ClipboardList },
    { id: "types", label: "Permit types", icon: ListChecks },
  ];

  return (
    <div className="module-page pmt-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><Stamp size={22} /></span>
          <div>
            <h1>Permits</h1>
            <p>Operational and construction permits: applications, review, fees, issue, inspections and renewals.</p>
          </div>
        </div>
        {ready && canProcess && !openPermit ? <button type="button" className="primary-button" onClick={() => setCreating(true)}><Plus size={14} /> New application</button> : null}
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          {message ? <div className="df-success" role="status">{message}</div> : null}
          {openPermit ? (
            <PermitDetail departmentId={departmentId} permit={openPermit} types={types} occupancies={occupancies} inspectionTypes={activeInspectionTypes}
              settings={settings} printContext={printContext} canProcess={canProcess} uid={user?.uid || ""}
              onBack={() => setOpenId("")} onMessage={setMessage} onOpenPermit={setOpenId} />
          ) : (
            <>
              <section className="cert-toolbar">
                <div className="segmented-control" role="tablist" aria-label="Permit views">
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
                    ["Open applications", stats.open, "info"],
                    ["Waiting to be issued", stats.awaitingIssue, "warning"],
                    ["Active permits", stats.issued, "success"],
                    ["Expiring in 30 days", stats.expiring30, stats.expiring30 ? "warning" : "neutral"],
                    ["Fees due", formatMoney(stats.balanceDue), stats.balanceDue ? "warning" : "neutral"],
                  ]} />
                  <Panel title="Open applications" icon={ClipboardList}>
                    <PermitTable today={today} onOpen={setOpenId}
                      permits={permits.filter((p) => ["submitted", "in_review", "approved"].includes(p.status)).sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)))}
                      emptyText="No open applications." />
                  </Panel>
                  <Panel title="Permits expiring in the next 30 days" icon={CalendarClock}>
                    <PermitTable today={today} onOpen={setOpenId} permits={expiring} emptyText="No permits expire in the next 30 days." />
                  </Panel>
                </>
              ) : null}
              {tab === "permits" ? (
                <Panel title="Applications and permits" icon={ClipboardList}>
                  <div className="pmt-filters">
                    <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search number, applicant, address" aria-label="Search permits" />
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Status">
                      <option value="open">Open applications</option>
                      <option value="">Everything</option>
                      {PERMIT_STATUSES.map((s) => <option key={s} value={s}>{PERMIT_STATUS_LABELS[s]}</option>)}
                    </select>
                    <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Permit type">
                      <option value="">All types</option>
                      {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                  <PermitTable today={today} onOpen={setOpenId} permits={filtered} emptyText="Nothing matches." />
                </Panel>
              ) : null}
              {tab === "types" ? (
                <PermitTypesTab departmentId={departmentId} types={types} settings={settings} feeSchedules={feeSchedules}
                  inspectionTypes={activeInspectionTypes} canConfig={canConfig} onMessage={setMessage} />
              ) : null}
            </>
          )}
          {creating ? (
            <PermitApplicationModal departmentId={departmentId} types={types} occupancies={occupancies}
              onClose={() => setCreating(false)}
              onDone={(text, result) => { setCreating(false); setMessage(text); if (result?.permitId) setOpenId(result.permitId); }} />
          ) : null}
        </>
      )}
    </div>
  );
}
