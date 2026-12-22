import { useEffect, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import { LifeBuoy, LogIn, RefreshCw, Send } from "lucide-react";
import ThemeToggle from "../components/ThemeToggle.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { getFirestoreDb } from "../lib/firebaseClient.js";
import {
  formatWhen,
  listSupportMembers,
  requestSupportAccess,
  startSupportSession,
  supportAccessError,
  supportStaffOverview,
  timeLeft
} from "../lib/supportAccessService.js";
import "../components/support/support.css";

/** One department that approved access: open a session, optionally as one of its members. */
function OpenGrantRow({ grant, onError }) {
  const [members, setMembers] = useState(null);
  const [viewAsUid, setViewAsUid] = useState(grant.session?.viewAsUid || "");
  const [opening, setOpening] = useState(false);

  async function loadMembers() {
    if (members) return;
    try {
      const result = await listSupportMembers(grant.departmentId);
      setMembers(result.members || []);
    } catch (error) {
      onError(supportAccessError(error, "The member list couldn't load."));
      setMembers([]);
    }
  }

  async function open() {
    setOpening(true);
    try {
      await startSupportSession({ departmentId: grant.departmentId, viewAsUid });
    } catch (error) {
      onError(supportAccessError(error, "The session couldn't be started."));
      setOpening(false);
    }
  }

  return (
    <li className="support-row">
      <div className="support-row-main">
        <strong>{grant.departmentName}</strong>
        <span>
          Read-only · approved by {grant.approvedByName || "an administrator"} · until {formatWhen(grant.expiresAt)}
          {grant.session ? ` · your session ends in ${timeLeft(grant.session.expiresAt)}` : ""}
        </span>
        {grant.reason ? <span>{grant.reason}</span> : null}
      </div>
      <div className="support-row-actions">
        <select
          aria-label={`View ${grant.departmentName} as`}
          value={viewAsUid}
          onFocus={loadMembers}
          onChange={(event) => setViewAsUid(event.target.value)}
        >
          <option value="">Whole department</option>
          {(members || []).map((member) => (
            <option key={member.uid} value={member.uid}>View as {member.displayName}</option>
          ))}
        </select>
        <button type="button" className="primary-button" onClick={open} disabled={opening}>
          <LogIn size={15} /> {opening ? "Opening…" : grant.session ? "Re-enter" : "Open session"}
        </button>
      </div>
    </li>
  );
}

/**
 * FORGE support staff land here. They see the departments whose admins approved
 * access, open a read-only session in one, or ask a department for access.
 */
export default function SupportConsolePage() {
  const { user, signOut } = useAuth();
  const [overview, setOverview] = useState({ open: [], pending: [] });
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState({ tone: "", text: "" });
  const [form, setForm] = useState({ departmentId: "", reason: "", hours: 24, ticketId: "" });
  const [sending, setSending] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const [next, registry] = await Promise.all([
        supportStaffOverview(),
        getDocs(collection(getFirestoreDb(), "platformDepartments")),
      ]);
      setOverview({ open: next.open || [], pending: next.pending || [] });
      setDepartments(registry.docs
        .map((item) => ({ id: item.id, ...item.data() }))
        .filter((item) => !["disabled", "archived"].includes(item.status))
        .sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id))));
    } catch (error) {
      setMessage({ tone: "error", text: supportAccessError(error, "Support access couldn't load.") });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function submitRequest(event) {
    event.preventDefault();
    setSending(true);
    setMessage({ tone: "", text: "" });
    try {
      const result = await requestSupportAccess({ ...form, hours: Number(form.hours) || 24 });
      setMessage({
        tone: "success",
        text: result.alreadyPending
          ? "You already have a request waiting with that department."
          : "Request sent. The department's administrators approve it under Admin › Forge Support Access.",
      });
      setForm({ departmentId: "", reason: "", hours: 24, ticketId: "" });
      await load();
    } catch (error) {
      setMessage({ tone: "error", text: supportAccessError(error, "The request couldn't be sent.") });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="auth-screen">
      <div className="auth-theme-toggle-wrap"><ThemeToggle /></div>
      <section className="auth-card support-console-card">
        <div className="auth-heading">
          <LifeBuoy size={22} />
          <div>
            <h1>Forge Support</h1>
            <p>
              Signed in as <strong>{user?.email}</strong>. You can open a department only after its administrator
              approves access. Sessions are read-only, last up to 2 hours, and every page you open is logged for the department.
            </p>
          </div>
        </div>

        {message.text ? <p className={`banner ${message.tone || "error"}`} role={message.tone === "error" ? "alert" : "status"}>{message.text}</p> : null}

        <div className="support-section">
          <h2>Departments you can open</h2>
          {loading ? <p className="muted">Loading…</p> : overview.open.length ? (
            <ul className="support-list">
              {overview.open.map((grant) => (
                <OpenGrantRow key={grant.id} grant={grant} onError={(text) => setMessage({ tone: "error", text })} />
              ))}
            </ul>
          ) : <p className="muted">No department has approved access right now.</p>}
        </div>

        {overview.pending.length ? (
          <div className="support-section">
            <h2>Waiting for approval</h2>
            <ul className="support-list">
              {overview.pending.map((grant) => (
                <li key={grant.id} className="support-row">
                  <div className="support-row-main">
                    <strong>{grant.departmentName}</strong>
                    <span>{grant.requestedHours} hours requested · {grant.reason}</span>
                  </div>
                  <span className="support-status pending">Pending</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <form className="support-section" onSubmit={submitRequest}>
          <h2>Ask a department for access</h2>
          <div className="support-form">
            <label className="rms-field">
              <span>Department</span>
              <select required value={form.departmentId} onChange={(event) => setForm({ ...form, departmentId: event.target.value })}>
                <option value="">Choose…</option>
                {departments.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
              </select>
            </label>
            <label className="rms-field">
              <span>Hours needed</span>
              <select value={form.hours} onChange={(event) => setForm({ ...form, hours: event.target.value })}>
                {[4, 24, 72, 168].map((hours) => <option key={hours} value={hours}>{hours === 168 ? "7 days" : `${hours} hours`}</option>)}
              </select>
            </label>
            <label className="rms-field">
              <span>Help request number (optional)</span>
              <input value={form.ticketId} onChange={(event) => setForm({ ...form, ticketId: event.target.value })} placeholder="HD-1042" />
            </label>
            <label className="rms-field rms-field-wide">
              <span>Why you need access</span>
              <input required maxLength={500} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} placeholder="Checking why time cards won't save (HD-1042)" />
            </label>
          </div>
          <div className="support-row-actions">
            <button type="submit" className="primary-button" disabled={sending}><Send size={15} /> {sending ? "Sending…" : "Send request"}</button>
            <button type="button" className="secondary-button" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh</button>
            <button type="button" className="secondary-button" onClick={signOut}>Sign out</button>
          </div>
        </form>
      </section>
    </div>
  );
}
