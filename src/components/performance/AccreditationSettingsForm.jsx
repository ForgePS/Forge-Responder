/**
 * ISO training targets and CFAI risk categories / benchmarks (managers). Saved through the
 * performanceSaveSettings callable ("accreditation" section); the server checks every value.
 */
import { useEffect, useState } from "react";
import { Plus, Save, Trash2 } from "lucide-react";
import { CFAI_PROGRAMS, CFAI_RISKS, ISO_CATEGORIES } from "../../lib/performance/index.js";
import { savePerformanceSettings } from "../../lib/performance/performanceService.js";
import { callableErrorMessage } from "../../lib/parity/callable.js";
import { ErrorNote } from "./PerfUi.jsx";

const clone = (v) => JSON.parse(JSON.stringify(v));
const BENCH_FIELDS = [
  ["alarm", "Alarm handling (s)"],
  ["turnoutFire", "Turnout, fire (s)"],
  ["turnoutEms", "Turnout, EMS (s)"],
  ["travelFirst", "Travel, 1st unit (s)"],
  ["travelErf", "Travel, ERF (s)"],
  ["erfStaff", "ERF staff"],
];

export default function AccreditationSettingsForm({ departmentId, settings, updatedBy }) {
  const [draft, setDraft] = useState(() => clone(settings));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => setDraft(clone(settings)), [settings]);

  const update = (fn) => setDraft((prev) => {
    const next = clone(prev);
    fn(next);
    return next;
  });

  const save = async () => {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const { companyExcludesText, ...rest } = draft.iso;
      const payload = clone({
        ...draft,
        iso: { ...rest, companyExcludes: String(companyExcludesText ?? draft.iso.companyExcludes.join(", ")).split(",").map((s) => s.trim()).filter(Boolean) },
      });
      await savePerformanceSettings(departmentId, "accreditation", payload);
      setSaved("Saved. Reports update on the next refresh.");
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="perf-note">
        Defaults follow the ISO Fire Suppression Rating Schedule (item 581, training) and common CFAI benchmarks.
        {updatedBy ? ` Last changed by ${updatedBy}.` : ""}
      </p>
      <h4>ISO training targets</h4>
      <div className="perf-table-wrap">
        <table className="data-table">
          <thead><tr><th>Category</th><th>Per</th><th className="num">Hours</th><th className="num">Points (of 100)</th></tr></thead>
          <tbody>
            {ISO_CATEGORIES.map((c) => (
              <tr key={c.key}>
                <td>{c.label}</td>
                <td>{c.per}</td>
                <td className="num"><input type="number" min={0} max={2000} value={draft.iso.targets[c.key]} aria-label={`${c.label} hours`} onChange={(e) => update((d) => { d.iso.targets[c.key] = Number(e.target.value); })} /></td>
                <td className="num"><input type="number" min={0} max={100} value={draft.iso.points[c.key]} aria-label={`${c.label} points`} onChange={(e) => update((d) => { d.iso.points[c.key] = Number(e.target.value); })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="perf-settings-grid">
        <label className="perf-field"><span>Company training hours per month</span>
          <input type="number" min={0} max={200} value={draft.iso.companyMonthlyHours} onChange={(e) => update((d) => { d.iso.companyMonthlyHours = Number(e.target.value); })} /></label>
        <label className="perf-field"><span>Ranks that are officers (words separated by |)</span>
          <input value={draft.iso.officerRanks} onChange={(e) => update((d) => { d.iso.officerRanks = e.target.value; })} /></label>
        <label className="perf-field"><span>Ranks that are driver/operators</span>
          <input value={draft.iso.driverRanks} onChange={(e) => update((d) => { d.iso.driverRanks = e.target.value; })} /></label>
        <label className="perf-field"><span>Locations that are training facilities</span>
          <input value={draft.iso.facilityWords} onChange={(e) => update((d) => { d.iso.facilityWords = e.target.value; })} /></label>
        <label className="perf-field"><span>Disciplines left out of company training (comma separated)</span>
          <input value={draft.iso.companyExcludesText ?? draft.iso.companyExcludes.join(", ")} onChange={(e) => update((d) => { d.iso.companyExcludesText = e.target.value; })} /></label>
        <label className="perf-field"><span>Ranks or positions left off the ISO roster</span>
          <input value={draft.iso.excludeRanks} onChange={(e) => update((d) => { d.iso.excludeRanks = e.target.value; })} /></label>
      </div>

      <h4>CFAI benchmarks (90th percentile)</h4>
      <div className="perf-table-wrap">
        <table className="data-table">
          <thead><tr><th>Risk</th>{BENCH_FIELDS.map(([, label]) => <th key={label} className="num">{label}</th>)}</tr></thead>
          <tbody>
            {CFAI_RISKS.map((risk) => (
              <tr key={risk}>
                <td>{risk}</td>
                {BENCH_FIELDS.map(([key, label]) => (
                  <td key={key} className="num"><input type="number" min={0} max={7200} value={draft.cfai.benchmarks[risk][key]} aria-label={`${risk} ${label}`} onChange={(e) => update((d) => { d.cfai.benchmarks[risk][key] = Number(e.target.value); })} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h4>Risk categories</h4>
      <p className="perf-note">The first rule whose pattern matches the NERIS incident type decides the program and risk. "Alarm at least" lets greater alarms count as a higher risk.</p>
      <div className="perf-table-wrap">
        <table className="data-table">
          <thead><tr><th>Incident type pattern</th><th className="num">Alarm at least</th><th>Program</th><th>Risk</th><th /></tr></thead>
          <tbody>
            {draft.cfai.riskRules.map((rule, i) => (
              <tr key={i}>
                <td><input value={rule.match} aria-label="Pattern" onChange={(e) => update((d) => { d.cfai.riskRules[i].match = e.target.value; })} /></td>
                <td className="num"><input type="number" min={0} max={10} value={rule.minAlarm || ""} aria-label="Alarm at least" onChange={(e) => update((d) => { d.cfai.riskRules[i].minAlarm = Number(e.target.value) || 0; })} /></td>
                <td><select value={rule.program} aria-label="Program" onChange={(e) => update((d) => { d.cfai.riskRules[i].program = e.target.value; })}>{CFAI_PROGRAMS.map((p) => <option key={p}>{p}</option>)}</select></td>
                <td><select value={rule.risk} aria-label="Risk" onChange={(e) => update((d) => { d.cfai.riskRules[i].risk = e.target.value; })}>{CFAI_RISKS.map((r) => <option key={r}>{r}</option>)}</select></td>
                <td><button type="button" className="secondary-button" aria-label="Remove rule" onClick={() => update((d) => { d.cfai.riskRules.splice(i, 1); })}><Trash2 size={14} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" className="secondary-button" onClick={() => update((d) => { d.cfai.riskRules.splice(Math.max(0, d.cfai.riskRules.length - 1), 0, { match: "", program: "Other", risk: "Low" }); })}>
        <Plus size={14} /> Add rule
      </button>
      <ErrorNote>{error}</ErrorNote>
      {saved ? <p className="df-success">{saved}</p> : null}
      <p><button type="button" className="primary-button" disabled={busy} onClick={save}><Save size={14} /> {busy ? "Saving…" : "Save settings"}</button></p>
    </div>
  );
}
