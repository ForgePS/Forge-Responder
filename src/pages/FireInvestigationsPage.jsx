import { useEffect, useMemo, useState } from "react";
import { FileSearch, Plus } from "lucide-react";
import { Badge, Panel } from "../components/shell/ui.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { Tabs } from "../components/incidentReviews/common.jsx";
import NewCaseModal from "../components/incidentReviews/investigations/NewCaseModal.jsx";
import CaseDetail from "../components/incidentReviews/investigations/CaseDetail.jsx";
import { callableErrorMessage, watchCases, watchMembers } from "../lib/incidentReviews/service.js";
import { CASE_STATUS_LABELS, CAUSE_CLASS_LABELS, formatDate } from "../lib/incidentReviews/display.js";
import "../styles/incidentReviews.css";

const FILTERS = [
  { id: "active", label: "Active", statuses: ["open", "pendingLab", "referred"] },
  { id: "open", label: "Open", statuses: ["open"] },
  { id: "pendingLab", label: "Pending lab", statuses: ["pendingLab"] },
  { id: "referred", label: "Referred", statuses: ["referred"] },
  { id: "closed", label: "Closed", statuses: ["closed"] },
  { id: "all", label: "All", statuses: null },
];

/**
 * Fire investigations (NFPA 921 / 1033): case files linked to NERIS reports, origin and
 * cause, hypotheses, evidence with chain of custody, photo, interview and lab logs, law
 * enforcement referral, narrative with dictation and a printable case report. Every change
 * goes through the fireInvestigations callable; this page only reads.
 */
export default function FireInvestigationsPage(props) {
  const auth = useAuth();
  const { departmentId, profile } = useTenant();
  const permissions = props.permissions || auth.permissions || {};
  const isCreator = props.isCreator ?? auth.isCreator;
  const user = props.user || auth.user;
  const has = (key) => isCreator || permissions?.[key] === true;
  const canManage = has("manageInvestigations");
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;

  const [cases, setCases] = useState([]);
  const [members, setMembers] = useState([]);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("active");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    if (!ready) return undefined;
    const onError = (e) => setError(callableErrorMessage(e, "Couldn't load investigations."));
    const stops = [watchCases(departmentId, setCases, onError), watchMembers(departmentId, setMembers, () => setMembers([]))];
    return () => stops.forEach((s) => s());
  }, [departmentId, ready]);

  const shown = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter);
    const q = query.trim().toLowerCase();
    return cases
      .filter((c) => !f.statuses || f.statuses.includes(c.status))
      .filter((c) => !q || [c.caseNumber, c.title, c.address, c.nerisReportNumber, ...(c.investigators || []).map((m) => m.name)].join(" ").toLowerCase().includes(q));
  }, [cases, filter, query]);

  const me = members.find((m) => m.uid === user?.uid)?.name || user?.displayName || user?.email || "";
  const counts = (statuses) => cases.filter((c) => !statuses || statuses.includes(c.status)).length;

  return (
    <div className="module-page ir-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><FileSearch size={22} /></span>
          <div>
            <h1>Fire Investigations</h1>
            <p>Origin and cause case files: evidence and chain of custody, photos, interviews, lab work and referrals.</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : selected ? (
        <CaseDetail departmentId={departmentId} caseId={selected} members={members} canManage={canManage} me={me}
          departmentName={profile?.name || ""} onBack={() => setSelected("")} />
      ) : (
        <>
          <div className="ir-toolbar">
            <div className="ir-toolbar-left">
              <Tabs tabs={FILTERS.map((f) => ({ id: f.id, label: `${f.label} (${counts(f.statuses)})` }))} value={filter} onChange={setFilter} label="Case status" />
              <input type="search" placeholder="Search cases" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search cases" />
            </div>
            {canManage ? <button type="button" className="primary-button" onClick={() => setOpening(true)}><Plus size={14} /> Open a case</button> : null}
          </div>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          <Panel title="Cases" icon={FileSearch}>
            {!shown.length ? (
              <p className="ir-muted">{cases.length ? "No cases match." : `No investigations yet.${canManage ? " Open one from a NERIS fire report." : ""}`}</p>
            ) : (
              <div className="data-table-wrap">
                <table className="ir-table">
                  <thead><tr><th>Case</th><th>Title</th><th>Incident</th><th>Lead</th><th>Cause</th><th>Evidence</th><th>Status</th></tr></thead>
                  <tbody>
                    {shown.map((c) => (
                      <tr key={c.id} className="ir-clickable" onClick={() => setSelected(c.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setSelected(c.id); }}>
                        <td className="ir-num"><strong>{c.caseNumber}</strong></td>
                        <td>{c.title}{c.nerisReportNumber ? <span className="ir-muted ir-small"><br />NERIS {c.nerisReportNumber}</span> : null}</td>
                        <td>{formatDate(c.incidentDate)}{c.address ? <span className="ir-muted ir-small"><br />{c.address}</span> : null}</td>
                        <td>{(c.investigators || []).find((m) => m.uid === c.leadUid)?.name || ""}</td>
                        <td>{CAUSE_CLASS_LABELS[c.cause?.classification] || <span className="ir-muted">Not determined</span>}</td>
                        <td className="ir-num">{c.counts?.evidence || 0}</td>
                        <td><Badge>{CASE_STATUS_LABELS[c.status] || c.status}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          {opening ? (
            <NewCaseModal departmentId={departmentId} members={members} currentUid={user?.uid || ""} onClose={() => setOpening(false)}
              onOpened={(r) => { setOpening(false); if (r?.caseId) setSelected(r.caseId); }} />
          ) : null}
        </>
      )}
    </div>
  );
}
