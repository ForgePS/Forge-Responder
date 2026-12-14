import { useState } from "react";
import { Settings } from "lucide-react";
import { Panel } from "../shell/ui.jsx";
import { HEALTH_RECORD_TYPES, withDefaults } from "../../lib/exposures/exposureLogic.js";
import { saveExposureSettings } from "../../lib/exposures/exposureService.js";
import { ErrorNote, useAction } from "./exposureUi.jsx";

/** How often each health record repeats, which ones every member needs, and the warning window. */
export default function ExposureSettingsPanel({ departmentId, settings, canManage, onMessage }) {
  const [form, setForm] = useState(() => withDefaults(settings));
  const { error, saving, run } = useAction(onMessage);
  const setIntervalMonths = (key, value) => setForm((p) => ({ ...p, intervals: { ...p.intervals, [key]: value } }));
  const toggleRequired = (key) => setForm((p) => ({
    ...p, requiredTypes: p.requiredTypes.includes(key) ? p.requiredTypes.filter((k) => k !== key) : [...p.requiredTypes, key],
  }));

  return (
    <Panel title="Health record settings" icon={Settings}>
      <form className="ems-form" onSubmit={(e) => {
        e.preventDefault();
        const intervals = Object.fromEntries(Object.entries(form.intervals).map(([k, v]) => [k, v === "" ? 0 : Number(v)]));
        run(() => saveExposureSettings(departmentId, { ...form, dueSoonDays: Number(form.dueSoonDays), intervals }), "Settings saved.");
      }}>
        <ErrorNote error={error} />
        <p className="occupancy-muted">Next due dates are worked out from these when a record is saved without one. Vaccines and named cancer screenings use their own schedule.</p>
        <div className="data-table-wrap">
          <table className="ems-table">
            <thead><tr><th>Record</th><th>Repeats every (months)</th><th>Every member needs one</th></tr></thead>
            <tbody>
              {Object.entries(HEALTH_RECORD_TYPES).map(([key, type]) => (
                <tr key={key}>
                  <td>{type.label}</td>
                  <td>
                    {key === "vaccination" ? <small className="occupancy-muted">Per vaccine</small> : (
                      <input type="number" min="0" max="120" step="1" value={form.intervals[key]} disabled={!canManage}
                        onChange={(e) => setIntervalMonths(key, e.target.value)} aria-label={`${type.label} interval in months`} />
                    )}
                  </td>
                  <td><input type="checkbox" checked={form.requiredTypes.includes(key)} disabled={!canManage} onChange={() => toggleRequired(key)} aria-label={`${type.label} required`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <label className="ems-check">
          <input type="checkbox" checked={form.memberHealthRecords !== false} disabled={!canManage}
            onChange={(e) => setForm((p) => ({ ...p, memberHealthRecords: e.target.checked }))} />
          {" "}Members may add their own health records from the Employee Portal (they wait for an officer to verify them)
        </label>
        <label className="config-field">
          <span>Show as due soon this many days ahead</span>
          <input type="number" min="1" max="180" value={form.dueSoonDays} disabled={!canManage} onChange={(e) => setForm((p) => ({ ...p, dueSoonDays: e.target.value }))} />
        </label>
        {canManage ? (
          <div className="df-actions"><button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save settings"}</button></div>
        ) : null}
      </form>
    </Panel>
  );
}
