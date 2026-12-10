/**
 * Benchmarks and flag settings for Response Performance (managers). Saved through the
 * performanceSaveSettings callable; the server checks and clamps every value.
 */
import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { NFPA1720_ZONES, ZONE_KEYS } from "../../lib/performance/index.js";
import { savePerformanceSettings } from "../../lib/performance/performanceService.js";
import { callableErrorMessage } from "../../lib/parity/callable.js";
import { ErrorNote } from "./PerfUi.jsx";

const clone = (v) => JSON.parse(JSON.stringify(v));

function NumberField({ label, value, onChange, step = 1, min, max, help }) {
  return (
    <label className="perf-field" title={help}>
      <span>{label}</span>
      <input type="number" value={value ?? ""} step={step} min={min} max={max} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} />
    </label>
  );
}

export default function ResponseSettingsForm({ departmentId, settings, districts = [], updatedBy }) {
  const [draft, setDraft] = useState(() => clone(settings));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => setDraft(clone(settings)), [settings]);

  const set = (path, value) => setDraft((prev) => {
    const next = clone(prev);
    let target = next;
    for (const key of path.slice(0, -1)) target = target[key] ??= {};
    target[path[path.length - 1]] = value;
    return next;
  });

  const save = async () => {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const { highPriorityText, ...rest } = draft;
      await savePerformanceSettings(departmentId, "response", clone({
        ...rest,
        highPriority: String(highPriorityText ?? draft.highPriority.join(", ")).split(",").map((s) => s.trim()).filter(Boolean),
      }));
      setSaved("Saved. The figures update on the next refresh (use Update now, or wait for tonight).");
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="perf-note">
        Defaults follow NFPA 1710 and 1720 (2020 editions). Change them only if your department has adopted different targets.
        {updatedBy ? ` Last changed by ${updatedBy}.` : ""}
      </p>
      <div className="perf-settings-grid">
        <label className="perf-field">
          <span>Standard to show first</span>
          <select value={draft.standard} onChange={(e) => set(["standard"], e.target.value)}>
            <option value="1710">NFPA 1710 (career)</option>
            <option value="1720">NFPA 1720 (volunteer / combination)</option>
            <option value="both">Both</option>
          </select>
        </label>
        <NumberField label="Shift change hour (0-23)" value={draft.shiftChangeHour} min={0} max={23} onChange={(v) => set(["shiftChangeHour"], v)} />
        <NumberField label="Initial assignment: units dispatched within (minutes)" value={draft.initialAssignmentMinutes} min={0} max={30} onChange={(v) => set(["initialAssignmentMinutes"], v)} />
        <NumberField label="Staff counted per unit with no crew listed" value={draft.defaultStaff} min={0} max={20} onChange={(v) => set(["defaultStaff"], v)} />
        <label className="perf-field">
          <span>High-priority CAD words (comma separated)</span>
          <input value={draft.highPriorityText ?? draft.highPriority.join(", ")} onChange={(e) => set(["highPriorityText"], e.target.value)} />
        </label>
        <label className="perf-field">
          <span>Apparatus types that count as engines</span>
          <input value={draft.engineTypes} onChange={(e) => set(["engineTypes"], e.target.value)} />
        </label>
      </div>

      <h4>NFPA 1710 benchmarks</h4>
      <div className="perf-table-wrap">
        <table className="data-table">
          <thead><tr><th>Measure</th><th>What it times</th><th className="num">Seconds</th><th className="num">Percent of calls</th></tr></thead>
          <tbody>
            {Object.entries(draft.nfpa1710).map(([key, b]) => (
              <tr key={key}>
                <td>{b.label}</td>
                <td>{b.detail}</td>
                <td className="num"><input type="number" min={1} max={7200} value={b.seconds} onChange={(e) => set(["nfpa1710", key, "seconds"], Number(e.target.value))} aria-label={`${b.label} seconds`} /></td>
                <td className="num"><input type="number" min={50} max={100} value={b.percentile} onChange={(e) => set(["nfpa1710", key, "percentile"], Number(e.target.value))} aria-label={`${b.label} percent`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h4>NFPA 1720 demand zones</h4>
      <div className="perf-table-wrap">
        <table className="data-table">
          <thead><tr><th>Zone</th><th className="num">Staff on scene</th><th className="num">Within (minutes)</th><th className="num">Percent of calls</th></tr></thead>
          <tbody>
            {ZONE_KEYS.map((key) => {
              const z = draft.nfpa1720.zones[key];
              return (
                <tr key={key}>
                  <td>{NFPA1720_ZONES[key].label}</td>
                  <td className="num"><input type="number" min={1} max={100} value={z.staff} onChange={(e) => set(["nfpa1720", "zones", key, "staff"], Number(e.target.value))} aria-label={`${key} staff`} /></td>
                  <td className="num">{z.minutes === null ? "By distance" : <input type="number" min={1} max={120} value={z.minutes} onChange={(e) => set(["nfpa1720", "zones", key, "minutes"], Number(e.target.value))} aria-label={`${key} minutes`} />}</td>
                  <td className="num"><input type="number" min={50} max={100} value={z.percentile} onChange={(e) => set(["nfpa1720", "zones", key, "percentile"], Number(e.target.value))} aria-label={`${key} percent`} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="perf-settings-grid">
        <label className="perf-field">
          <span>Zone for incidents with no district</span>
          <select value={draft.nfpa1720.defaultZone} onChange={(e) => set(["nfpa1720", "defaultZone"], e.target.value)}>
            {ZONE_KEYS.map((k) => <option key={k} value={k}>{NFPA1720_ZONES[k].label}</option>)}
          </select>
        </label>
        {districts.map((d) => (
          <label key={d.id} className="perf-field">
            <span>Zone for {d.name}</span>
            <select value={draft.nfpa1720.districtZones?.[d.id] || ""} onChange={(e) => set(["nfpa1720", "districtZones", d.id], e.target.value || undefined)}>
              <option value="">Same as no district</option>
              {ZONE_KEYS.map((k) => <option key={k} value={k}>{NFPA1720_ZONES[k].label}</option>)}
            </select>
          </label>
        ))}
      </div>

      <h4>Flags</h4>
      <div className="perf-settings-grid">
        <NumberField label="How unusual before flagging (robust z, default 3.5)" step={0.1} min={2} max={10} value={draft.anomalies.zThreshold} onChange={(v) => set(["anomalies", "zThreshold"], v)} />
        <NumberField label="Fewest past times to compare with" min={5} max={500} value={draft.anomalies.minSamples} onChange={(v) => set(["anomalies", "minSamples"], v)} />
        <NumberField label="Flag incidents from the last (days)" min={7} max={730} value={draft.anomalies.flagDays} onChange={(v) => set(["anomalies", "flagDays"], v)} />
        <NumberField label="A segment longer than this is a wrong time (seconds)" min={600} max={86400} value={draft.anomalies.maxSegmentSeconds} onChange={(v) => set(["anomalies", "maxSegmentSeconds"], v)} />
        <NumberField label="Weeks compared for slipping times" min={2} max={26} value={draft.anomalies.driftWeeks} onChange={(v) => set(["anomalies", "driftWeeks"], v)} />
        <NumberField label="Slipping: at least this many seconds worse" min={1} max={600} value={draft.anomalies.driftMinSeconds} onChange={(v) => set(["anomalies", "driftMinSeconds"], v)} />
        <NumberField label="Slipping: and at least this percent worse" min={1} max={500} value={draft.anomalies.driftMinPercent} onChange={(v) => set(["anomalies", "driftMinPercent"], v)} />
        <NumberField label="Flag a missing time when it's recorded on at least (% of incidents)" min={0} max={100} value={draft.anomalies.missingFlagShare} onChange={(v) => set(["anomalies", "missingFlagShare"], v)} />
      </div>
      <ErrorNote>{error}</ErrorNote>
      {saved ? <p className="df-success">{saved}</p> : null}
      <button type="button" className="primary-button" disabled={busy} onClick={save}><Save size={14} /> {busy ? "Saving…" : "Save settings"}</button>
    </div>
  );
}
