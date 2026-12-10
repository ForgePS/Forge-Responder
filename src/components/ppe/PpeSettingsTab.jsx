import { useState } from "react";
import { Settings } from "lucide-react";
import { Panel } from "../shell/ui.jsx";
import { DEFAULT_SETTINGS, SETTING_LABELS, SETTING_LIMITS } from "../../lib/ppe/ppeDisplay.js";
import { describeError, saveSettings } from "../../lib/ppe/ppeService.js";

/**
 * The department's intervals. The upper limits are the NFPA 1850 maximums, so a
 * department can be stricter than the standard but not looser. Saving moves every
 * item's due dates.
 */
export default function PpeSettingsTab({ departmentId, settings, onMessage }) {
  const [form, setForm] = useState(() => Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, String(settings[k] ?? DEFAULT_SETTINGS[k])])));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const result = await saveSettings(departmentId, Object.fromEntries(Object.entries(form).map(([k, v]) => [k, Number(v)])));
      onMessage(`Settings saved. ${result.itemsUpdated || 0} item${result.itemsUpdated === 1 ? "" : "s"} got new due dates.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Panel title="Settings" icon={Settings}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <p className="occupancy-muted ems-hint">Defaults follow NFPA 1850 (2025). You can make an interval shorter than the standard, not longer.</p>
        <div className="ems-form-grid">
          {Object.keys(DEFAULT_SETTINGS).map((key) => {
            const [min, max] = SETTING_LIMITS[key];
            return (
              <label key={key} className="config-field">
                <span>{SETTING_LABELS[key]}</span>
                <input type="number" min={min} max={max} step="1" value={form[key]} required
                  onChange={(e) => setForm((p) => ({ ...p, [key]: e.target.value }))} />
                <small className="occupancy-muted">{min} to {max}; standard {DEFAULT_SETTINGS[key]}</small>
              </label>
            );
          })}
        </div>
        <div className="ems-row-actions">
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save settings"}</button>
        </div>
      </form>
    </Panel>
  );
}
