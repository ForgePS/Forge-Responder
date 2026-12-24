import { useEffect, useState } from "react";
import { Check, RefreshCw, ShieldCheck, ShieldOff, X } from "lucide-react";
import {
  approveSupportGrant,
  declineSupportGrant,
  formatWhen,
  grantSupportAccess,
  listSupportAudit,
  revokeSupportGrant,
  supportAccessError,
  supportDepartmentOverview,
  timeLeft
} from "../../lib/supportAccessService.js";
import "./support.css";

const HOUR_CHOICES = [[4, "4 hours"], [24, "24 hours"], [72, "3 days"], [168, "7 days"]];

/**
 * Department admins decide whether FORGE support may look inside their
 * department, for how long, and see everything support did. Creators can view
 * and revoke but never approve: approval has to come from the department.
 */
export default function SupportAccessPanel({ departmentId, canApprove = true }) {
  const [overview, setOverview] = useState({ grants: [], sessions: [] });
  const [audit, setAudit] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState({ tone: "", text: "" });
  const [hours, setHours] = useState({});
  const [grantForm, setGrantForm] = useState({ hours: 24, reason: "" });

  async function load() {
    if (!departmentId) return;
    setLoading(true);
    try {
      const [next, events] = await Promise.all([
        supportDepartmentOverview(departmentId),
        listSupportAudit(departmentId),
      ]);
      setOverview({ grants: next.grants || [], sessions: next.sessions || [] });
      setAudit(events);
    } catch (error) {
      setMessage({ tone: "error", text: supportAccessError(error, "Support access couldn't load.") });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [departmentId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(key, action, success) {
    setBusy(key);
    setMessage({ tone: "", text: "" });
    try {
      await action();
      setMessage({ tone: "success", text: success });
      await load();
    } catch (error) {
      setMessage({ tone: "error", text: supportAccessError(error) });
    } finally {
      setBusy("");
    }
  }

  const active = overview.grants.filter((grant) => grant.status === "active");
  const pending = overview.grants.filter((grant) => grant.status === "pending");

  if (loading) return <p className="auth-help">Loading support access…</p>;

  return (
    <div>
      <p className="auth-help">
        FORGE support can look inside your department only while you allow it. Access is read-only, ends on its own,
        and you can revoke it at any time. Everything support opens is listed below.
      </p>
      {message.text ? <p className={`banner ${message.tone || "error"}`} role={message.tone === "error" ? "alert" : "status"}>{message.text}</p> : null}

      <div className="support-section">
        <h2>Current access</h2>
        {active.length ? (
          <ul className="support-list">
            {active.map((grant) => (
              <li key={grant.id} className="support-row">
                <div className="support-row-main">
                  <strong><span className="support-status active">Open</span> Read-only until {formatWhen(grant.expiresAt)} ({timeLeft(grant.expiresAt)} left)</strong>
                  <span>Approved by {grant.approvedByName || "an administrator"}{grant.reason ? ` · ${grant.reason}` : ""}</span>
                </div>
                <div className="support-row-actions">
                  <button
                    type="button"
                    className="secondary-button danger-button"
                    disabled={busy === grant.id}
                    onClick={() => run(grant.id, () => revokeSupportGrant({ departmentId, grantId: grant.id }), "Support access revoked. Any open session has ended.")}
                  >
                    <ShieldOff size={15} /> Revoke now
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="muted">FORGE support has no access to your department.</p>}
        {overview.sessions.length ? (
          <ul className="support-list">
            {overview.sessions.map((session) => (
              <li key={session.sessionId} className="support-row">
                <div className="support-row-main">
                  <strong>{session.staffName} is in a session now</strong>
                  <span>
                    Started {formatWhen(session.startedAt)} · ends {formatWhen(session.expiresAt)}
                    {session.viewAsName ? ` · viewing as ${session.viewAsName}` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {pending.length ? (
        <div className="support-section">
          <h2>Requests waiting for you</h2>
          <ul className="support-list">
            {pending.map((grant) => (
              <li key={grant.id} className="support-row">
                <div className="support-row-main">
                  <strong>{grant.requestedByName || "FORGE support"} asks for read-only access</strong>
                  <span>{grant.reason}{grant.ticketNumber || grant.ticketReference ? ` · ${grant.ticketNumber || grant.ticketReference}` : ""} · asked {grant.createdAt ? new Date(grant.createdAt).toLocaleString() : ""}</span>
                </div>
                {canApprove ? (
                  <div className="support-row-actions">
                    <select
                      aria-label="How long"
                      value={hours[grant.id] || grant.requestedHours || 24}
                      onChange={(event) => setHours({ ...hours, [grant.id]: Number(event.target.value) })}
                    >
                      {HOUR_CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    <button
                      type="button"
                      className="primary-button"
                      disabled={busy === grant.id}
                      onClick={() => run(grant.id, () => approveSupportGrant({
                        departmentId, grantId: grant.id, hours: hours[grant.id] || grant.requestedHours || 24,
                      }), "Approved. FORGE support can now open a read-only session.")}
                    >
                      <Check size={15} /> Approve
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy === grant.id}
                      onClick={() => run(grant.id, () => declineSupportGrant({ departmentId, grantId: grant.id }), "Request declined.")}
                    >
                      <X size={15} /> Decline
                    </button>
                  </div>
                ) : <span className="support-status pending">Pending</span>}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {canApprove && !active.length ? (
        <form
          className="support-section"
          onSubmit={(event) => {
            event.preventDefault();
            run("grant", () => grantSupportAccess({ departmentId, hours: Number(grantForm.hours), reason: grantForm.reason }),
              "FORGE support can now open a read-only session.");
          }}
        >
          <h2>Let FORGE support in now</h2>
          <div className="support-form">
            <label className="rms-field">
              <span>For how long</span>
              <select value={grantForm.hours} onChange={(event) => setGrantForm({ ...grantForm, hours: event.target.value })}>
                {HOUR_CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="rms-field">
              <span>Reason (optional)</span>
              <input maxLength={500} value={grantForm.reason} onChange={(event) => setGrantForm({ ...grantForm, reason: event.target.value })} placeholder="Help request HD-1042" />
            </label>
          </div>
          <div className="support-row-actions">
            <button type="submit" className="primary-button" disabled={busy === "grant"}><ShieldCheck size={15} /> Allow read-only access</button>
          </div>
        </form>
      ) : null}

      <div className="support-section">
        <h2>What support did</h2>
        <div className="support-row-actions">
          <button type="button" className="secondary-button" onClick={load}><RefreshCw size={15} /> Refresh</button>
        </div>
        {audit.length ? (
          <table className="support-audit-table">
            <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
            <tbody>
              {audit.map((event) => (
                <tr key={event.id}>
                  <td>{event.createdAt ? new Date(event.createdAt).toLocaleString() : ""}</td>
                  <td>{event.actorName}</td>
                  <td>{event.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted">Nothing yet.</p>}
      </div>
    </div>
  );
}
