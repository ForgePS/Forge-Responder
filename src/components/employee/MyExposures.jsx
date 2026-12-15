import { useCallback, useEffect, useState } from "react";
import { Biohazard } from "lucide-react";
import { useTenant } from "../../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../../lib/tenantPaths.js";
import { describeError, memberHistory } from "../../lib/exposures/exposureService.js";
import { loadIncidentOptions } from "../../lib/exposures/nerisIncidents.js";
import MemberHistoryView from "../exposures/MemberHistoryView.jsx";
import ExposureFormModal from "../exposures/ExposureFormModal.jsx";
import ExposureDetailModal from "../exposures/ExposureDetailModal.jsx";
import { HealthRecordDetailModal, HealthRecordFormModal } from "../exposures/HealthRecordModals.jsx";
import "../../styles/ems-inventory.css";
import "../../styles/exposures.css";

/**
 * Employee Portal: My Exposures. The member reports their own exposures, adds their own
 * health records (pending until an officer verifies them; the department can turn this
 * off in Health & Exposure settings), sees their own exposure and health records with
 * what's due, and exports their history for a claim.
 * Records come from the exposureMemberHistory callable (the member can't read the
 * collections directly), so the list is reloaded after each change.
 * Every member opens the page and sees their own records; reporting, adding, editing,
 * withdrawing and attaching need reportExposure (or manageExposureRecords), the same
 * check the server makes, so without it the page is read-only.
 */
export default function MyExposures({ user, permissions, isCreator, membership, person }) {
  const { departmentId, profile, isModuleEnabled } = useTenant();
  const has = (key) => isCreator || permissions?.[key] === true;
  const canReport = has("reportExposure") || has("manageExposureRecords");
  const ready = Boolean(departmentId && departmentId !== PLATFORM_SCOPE_ID);
  const [history, setHistory] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [modal, setModal] = useState(null);
  const [incidents, setIncidents] = useState(null);

  const reload = useCallback(async () => {
    if (!ready) return;
    setLoading(true);
    try {
      setHistory(await memberHistory(departmentId));
      setError("");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setLoading(false);
    }
  }, [departmentId, ready]);

  useEffect(() => { reload(); }, [reload]);

  const canSeeNeris = (isCreator || permissions?.viewNerisReports === true) && (!isModuleEnabled || isModuleEnabled("nerisFireReports"));
  useEffect(() => {
    if (!ready || !canSeeNeris || incidents) return;
    loadIncidentOptions(departmentId).then(setIncidents).catch(() => setIncidents([]));
  }, [ready, canSeeNeris, departmentId, incidents]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(timer);
  }, [message]);

  const done = (text) => { setMessage(text); setModal(null); reload(); };
  const changed = (text) => { setMessage(text); reload(); };
  const openExposure = modal?.kind === "exposure" ? history?.exposures?.find((e) => e.id === modal.id) : null;
  const openHealth = modal?.kind === "health" ? history?.healthRecords?.find((r) => r.id === modal.id) : null;
  const editHealth = modal?.kind === "editHealth" ? history?.healthRecords?.find((r) => r.id === modal.id) : null;
  const myPersonnelId = history?.member?.personnelId || membership?.personnelId || person?.id || "";
  const canAddHealth = canReport && Boolean(myPersonnelId) && history?.settings?.memberHealthRecords !== false;

  if (!ready) return <p className="occupancy-muted">Choose a department first.</p>;

  return (
    <div className="module-page ems-inventory-page exposure-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><Biohazard size={22} /></span>
          <div>
            <h1>My Exposures</h1>
            <p>Log smoke, chemical, bloodborne and other exposures, keep your physicals, screenings and vaccinations up to date, and export your history for a claim. Only you and health and safety officers can see these records.</p>
          </div>
        </div>
      </section>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      {message ? <div className="df-success" role="status">{message}</div> : null}
      {loading && !history ? <div className="page-loading" role="status">Loading your records…</div> : null}
      {history && !canReport ? (
        <p className="occupancy-muted">You can see your own records here. To report an exposure or add a health record, ask your health and safety officer, or ask an administrator for permission to report exposures.</p>
      ) : null}
      {history ? (
        <MemberHistoryView departmentId={departmentId} history={history} departmentName={profile?.name || ""}
          onReport={canReport ? () => setModal({ kind: "report" }) : null}
          onAddHealth={canAddHealth ? () => setModal({ kind: "newHealth" }) : null} addHealthLabel="Add my health record"
          onOpenExposure={(e) => setModal({ kind: "exposure", id: e.id })}
          onOpenHealth={(r) => setModal({ kind: "health", id: r.id })} />
      ) : null}
      {modal?.kind === "report" || modal?.kind === "edit" ? (
        <ExposureFormModal departmentId={departmentId} incidents={incidents}
          record={modal.kind === "edit" ? history?.exposures?.find((e) => e.id === modal.id) : null}
          onClose={() => setModal(null)} onDone={done} />
      ) : null}
      {openExposure ? (
        <ExposureDetailModal departmentId={departmentId} record={openExposure} canManage={false} isOwn readOnly={!canReport} uid={user?.uid}
          settings={history?.settings} onEdit={() => setModal({ kind: "edit", id: openExposure.id })}
          onClose={() => setModal(null)} onMessage={changed} />
      ) : null}
      {openHealth ? (
        <HealthRecordDetailModal departmentId={departmentId} record={openHealth} canManage={false} selfService readOnly={!canReport}
          uid={user?.uid} personnelId={myPersonnelId}
          onEdit={() => setModal({ kind: "editHealth", id: openHealth.id })}
          onClose={() => setModal(null)} onMessage={changed} />
      ) : null}
      {modal?.kind === "newHealth" || editHealth ? (
        <HealthRecordFormModal departmentId={departmentId} record={editHealth} settings={history?.settings} selfService
          onClose={() => setModal(null)} onDone={done} />
      ) : null}
    </div>
  );
}
