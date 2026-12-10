import { useEffect, useMemo, useState } from "react";
import { ClipboardList, Megaphone, PenLine, Plus, UserRound } from "lucide-react";
import { orderBy } from "firebase/firestore";
import { Badge, Panel } from "../components/shell/ui.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { Tabs } from "../components/incidentReviews/common.jsx";
import MyReviewsTab from "../components/incidentReviews/aar/MyReviewsTab.jsx";
import PublishedTab from "../components/incidentReviews/aar/PublishedTab.jsx";
import ReviewEditor from "../components/incidentReviews/aar/ReviewEditor.jsx";
import StartReviewModal from "../components/incidentReviews/aar/StartReviewModal.jsx";
import { callableErrorMessage, watchMembers, watchTenantCollection } from "../lib/incidentReviews/service.js";
import { AAR_STATUS_LABELS, formatDate } from "../lib/incidentReviews/display.js";
import "../styles/incidentReviews.css";

/**
 * After action reviews. Participants answer the guided questions on their own (typed or
 * dictated); the facilitator has Claude merge the answers with the NERIS report's facts
 * into a draft, edits it and publishes it to the department. Action items have an owner,
 * a due date and a status. Every change goes through the afterActionReviews callables.
 */
export default function AfterActionReviewsPage(props) {
  const auth = useAuth();
  const { departmentId, profile } = useTenant();
  const permissions = props.permissions || auth.permissions || {};
  const isCreator = props.isCreator ?? auth.isCreator;
  const has = (key) => isCreator || permissions?.[key] === true;
  const canManage = has("manageAfterActionReviews");
  const canView = canManage || has("viewAfterActionReviews");
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;

  const [tab, setTab] = useState(canView ? "published" : "mine");
  const [reviews, setReviews] = useState([]);
  const [published, setPublished] = useState([]);
  const [members, setMembers] = useState([]);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!ready) return undefined;
    const onError = (e) => setError(callableErrorMessage(e, "Couldn't load after action reviews."));
    const stops = [];
    if (canView) stops.push(watchTenantCollection(departmentId, "afterActionPublished", [], setPublished, onError));
    if (canManage) {
      stops.push(watchTenantCollection(departmentId, "afterActionReviews", [orderBy("createdAt", "desc")], setReviews, onError));
      stops.push(watchMembers(departmentId, setMembers, () => setMembers([])));
    }
    return () => stops.forEach((s) => s());
  }, [departmentId, ready, canView, canManage]);

  const working = useMemo(() => reviews.filter((r) => r.status !== "published" || r.changedSincePublish), [reviews]);

  const tabs = [
    ...(canView ? [{ id: "published", label: `Published (${published.length})`, icon: Megaphone }] : []),
    ...(canManage ? [{ id: "facilitate", label: `Facilitate (${working.length})`, icon: PenLine }] : []),
    { id: "mine", label: "My reviews", icon: UserRound },
  ];

  return (
    <div className="module-page ir-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><ClipboardList size={22} /></span>
          <div>
            <h1>After Action Reviews</h1>
            <p>What was supposed to happen, what happened, why, and what to sustain and improve, with action items that get done.</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : selected ? (
        <ReviewEditor departmentId={departmentId} reviewId={selected} members={members} departmentName={profile?.name || ""} onBack={() => setSelected("")} />
      ) : (
        <>
          <div className="ir-toolbar">
            <Tabs tabs={tabs} value={tab} onChange={setTab} label="After action review views" />
            {canManage ? <button type="button" className="primary-button" onClick={() => setStarting(true)}><Plus size={14} /> Start a review</button> : null}
          </div>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          {tab === "published" && canView ? <PublishedTab published={published} departmentName={profile?.name || ""} /> : null}
          {tab === "mine" ? <MyReviewsTab departmentId={departmentId} /> : null}
          {tab === "facilitate" && canManage ? (
            <Panel title="Reviews you can facilitate" icon={PenLine}>
              {!reviews.length ? <p className="ir-muted">No reviews yet. Start one from a NERIS report.</p> : (
                <div className="data-table-wrap">
                  <table className="ir-table">
                    <thead><tr><th>Review</th><th>Incident</th><th>Facilitator</th><th>Answers</th><th>Status</th></tr></thead>
                    <tbody>
                      {reviews.map((r) => (
                        <tr key={r.id} className="ir-clickable" onClick={() => setSelected(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setSelected(r.id); }}>
                          <td><strong>{r.reviewNumber}</strong><br />{r.title}</td>
                          <td>{formatDate(r.incidentDate)}<span className="ir-muted ir-small"><br />{r.address}</span></td>
                          <td>{r.facilitatorName}</td>
                          <td className="ir-num">{(r.submittedUids || []).length} / {(r.participantUids || []).length}</td>
                          <td><Badge>{AAR_STATUS_LABELS[r.status] || r.status}</Badge>{r.changedSincePublish ? <span className="ir-muted ir-small"><br />Changed since publishing</span> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          ) : null}
          {starting ? (
            <StartReviewModal departmentId={departmentId} members={members} onClose={() => setStarting(false)}
              onStarted={(r) => { setStarting(false); if (r?.reviewId) setSelected(r.reviewId); }} />
          ) : null}
        </>
      )}
    </div>
  );
}
