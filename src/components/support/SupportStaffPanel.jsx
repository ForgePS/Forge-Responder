import { useEffect, useState } from "react";
import { Plus, UserX } from "lucide-react";
import { listSupportStaff, setSupportStaff, supportAccessError } from "../../lib/supportAccessService.js";
import "./support.css";

/**
 * Creator Console: who counts as FORGE support staff. Staff can ask departments
 * for access and open read-only sessions once a department admin approves.
 * Removing someone ends their open sessions straight away.
 */
export default function SupportStaffPanel() {
  const [staff, setStaff] = useState([]);
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState({ tone: "", text: "" });

  async function load() {
    setLoading(true);
    try {
      const result = await listSupportStaff();
      setStaff(result.staff || []);
    } catch (error) {
      setMessage({ tone: "error", text: supportAccessError(error, "The staff list couldn't load.") });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function change(nextEmail, status) {
    setBusy(nextEmail);
    setMessage({ tone: "", text: "" });
    try {
      await setSupportStaff({ email: nextEmail, status });
      setMessage({ tone: "success", text: status === "active" ? `${nextEmail} is now support staff.` : `${nextEmail} was removed and any open sessions ended.` });
      if (status === "active") setEmail("");
      await load();
    } catch (error) {
      setMessage({ tone: "error", text: supportAccessError(error) });
    } finally {
      setBusy("");
    }
  }

  return (
    <div>
      <p className="auth-help">
        Support staff sign in with their own FORGE account and see a department only after its administrator approves
        access. Sessions are read-only and logged for the department. Platform creators don't need to be listed here.
      </p>
      {message.text ? <p className={`banner ${message.tone || "error"}`} role={message.tone === "error" ? "alert" : "status"}>{message.text}</p> : null}
      <form
        className="support-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (email.trim()) change(email.trim().toLowerCase(), "active");
        }}
      >
        <label className="rms-field">
          <span>Add by account email</span>
          <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@forgepublicsafety.com" />
        </label>
        <div className="support-row-actions">
          <button type="submit" className="primary-button" disabled={!email.trim() || Boolean(busy)}><Plus size={15} /> Add staff</button>
        </div>
      </form>
      <div className="support-section">
        {loading ? <p className="muted">Loading…</p> : staff.length ? (
          <ul className="support-list">
            {staff.map((member) => (
              <li key={member.uid} className="support-row">
                <div className="support-row-main">
                  <strong>{member.displayName || member.email}</strong>
                  <span>{member.email} · {member.status === "active" ? "Active" : "Removed"}</span>
                </div>
                <div className="support-row-actions">
                  {member.status === "active" ? (
                    <button type="button" className="secondary-button danger-button" disabled={busy === member.email} onClick={() => change(member.email, "inactive")}>
                      <UserX size={15} /> Remove
                    </button>
                  ) : (
                    <button type="button" className="secondary-button" disabled={busy === member.email} onClick={() => change(member.email, "active")}>
                      <Plus size={15} /> Restore
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No support staff yet.</p>}
      </div>
    </div>
  );
}
