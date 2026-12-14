import { useEffect, useState } from "react";
import { BellRing } from "lucide-react";
import { Panel } from "../shell/ui.jsx";
import { formatWhen } from "../../lib/ppe/ppeDisplay.js";
import { describeError, saveReminderSettings, sendRemindersNow, watchReminderSettings, watchReminderStatus } from "../../lib/ppe/ppeService.js";

const DEFAULTS = { enabled: false, leadDays: 14, recipients: [] };

/** One line about the last run: when, how many emails, anything that failed. */
export function reminderStatusLine(status) {
  const run = status?.lastRun;
  if (!run) return status?.lastError ? `The last run failed: ${status.lastError.message}` : "Reminders haven't run yet.";
  const parts = [`Last run ${formatWhen(run.at) || run.date}${run.manual ? ` (sent by ${run.by || "hand"})` : ""}`];
  parts.push(`${run.dueCount || 0} due or overdue`);
  parts.push(`${run.memberEmails || 0} member email${run.memberEmails === 1 ? "" : "s"}`);
  parts.push(run.digestSent ? `digest of ${run.digestEntries} to ${run.digestRecipients} recipient${run.digestRecipients === 1 ? "" : "s"}` : "no digest needed");
  if (run.noEmail) parts.push(`${run.noEmail} member${run.noEmail === 1 ? "" : "s"} with no email`);
  if (run.failed) parts.push(`${run.failed} failed (retried next run)`);
  return `${parts.join(" · ")}.${run.note ? ` ${run.note}` : ""}`;
}

/**
 * Due-date reminder settings: on/off, how many days ahead, who gets the managers' digest,
 * and the last run. The daily job runs early each morning (Central time).
 */
export default function PpeRemindersPanel({ departmentId, onMessage }) {
  const [stored, setStored] = useState(null);
  const [status, setStatus] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  useEffect(() => {
    const stops = [
      watchReminderSettings(departmentId, (r) => setStored(r || DEFAULTS), () => setStored(DEFAULTS)),
      watchReminderStatus(departmentId, setStatus, () => setStatus(null)),
    ];
    return () => stops.forEach((stop) => stop());
  }, [departmentId]);

  const current = form || (stored ? { enabled: stored.enabled === true, leadDays: String(stored.leadDays ?? 14), recipients: (stored.recipients || []).join(", ") } : null);
  const set = (key) => (e) => setForm({ ...current, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  async function save(event) {
    event.preventDefault();
    setBusy("save");
    setError("");
    try {
      await saveReminderSettings(departmentId, {
        enabled: current.enabled,
        leadDays: Number(current.leadDays),
        recipients: current.recipients.split(/[;,\s]+/).map((s) => s.trim()).filter(Boolean),
      });
      setForm(null);
      onMessage(current.enabled ? "Reminders are on." : "Reminders are off.");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy("");
    }
  }

  async function sendNow() {
    setBusy("send");
    setError("");
    try {
      const r = await sendRemindersNow(departmentId);
      onMessage(`Reminders sent: ${r.memberEmails || 0} member email${r.memberEmails === 1 ? "" : "s"}${r.digestSent ? ", and the digest" : ""}.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <Panel title="Due-date reminders" icon={BellRing}>
      {!current ? <div className="page-loading" role="status">Loading…</div> : (
        <form className="ems-form" onSubmit={save}>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          <p className="occupancy-muted ems-hint">
            Each morning, members get an email listing their own gear (and fit test) that comes due within the lead time or is overdue:
            advanced inspections, advanced cleanings, flow and hydrostatic tests, and retirement. PPE managers get one digest.
            Each item is emailed once when it comes due and once if it becomes overdue.
          </p>
          <div className="ems-form-grid">
            <label className="ems-check ems-span-2">
              <input type="checkbox" checked={current.enabled} onChange={set("enabled")} /> Send due-date reminders by email
            </label>
            <label className="config-field">
              <span>Lead time (days)</span>
              <input type="number" min={1} max={90} step="1" value={current.leadDays} onChange={set("leadDays")} required />
              <small className="occupancy-muted">1 to 90; 14 if unsure</small>
            </label>
            <label className="config-field ems-span-2">
              <span>Digest recipients</span>
              <input type="text" value={current.recipients} onChange={set("recipients")} maxLength={2000} placeholder="Leave empty to send it to members who manage PPE" />
              <small className="occupancy-muted">Email addresses separated by commas (up to 20). Empty: every member with Manage PPE.</small>
            </label>
          </div>
          <p className="occupancy-muted" role="status" aria-live="polite">{reminderStatusLine(status)}</p>
          <div className="ems-row-actions">
            <button type="button" className="secondary-button" onClick={sendNow} disabled={Boolean(busy) || !stored?.enabled || Boolean(form)}
              title={!stored?.enabled ? "Turn reminders on and save first" : form ? "Save your changes first" : "Send what's due now"}>
              {busy === "send" ? "Sending…" : "Send now"}
            </button>
            <button type="submit" className="primary-button" disabled={Boolean(busy)}>{busy === "save" ? "Saving…" : "Save reminders"}</button>
          </div>
        </form>
      )}
    </Panel>
  );
}
