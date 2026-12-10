/**
 * EMS Performance: EMS response times, patient care report completion (posted within
 * 24 hours), QA review rates and outcomes, protocol indicators (cardiac arrest, STEMI,
 * stroke, trauma scene time) and refusals, by unit.
 *
 * Rows come from responsePerfEmsRows (no patient names, addresses or narratives), built
 * by functions/lib/parity/performance from PCRs. Counts of 1 to 4 show as "<5" and
 * percentages need at least five reports.
 */
import { useEffect, useMemo, useState } from "react";
import { Activity, ClipboardCheck, Download, FileSpreadsheet, HeartPulse, Printer, RefreshCw, Timer } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { Panel } from "../components/shell/ui.jsx";
import { hasPermission } from "../lib/permissions.js";
import { callableErrorMessage } from "../lib/parity/callable.js";
import { emsPerformance } from "../lib/performance/index.js";
import { loadEmsRows, presetRange, refreshPerformance, watchEmsMeta } from "../lib/performance/performanceService.js";
import { downloadCsv, downloadXlsx, printReport } from "../lib/performance/exportTables.js";
import { BenchmarkBars, ErrorNote, MetricCard, RangePicker, SelectFilter, fmt, pctText, smallCell } from "../components/performance/PerfUi.jsx";
import "../styles/performance.css";

const monthOf = (day) => String(day || "").slice(0, 7);
const rateText = (r) => (r ? `${pctText(r.percent)} (${smallCell(r.count)} of ${smallCell(r.total)})` : "—");
const minutes = (m) => (m === null || m === undefined ? "—" : `${Math.round(m * 10) / 10} min`);
const hoursText = (h) => (h === null || h === undefined ? "—" : `${Math.round(h * 10) / 10} h`);

function unitRows(perf) {
  return perf.units.map((u) => ({
    Unit: u.unit,
    Reports: smallCell(u.reports),
    "Response 90th pct": fmt(u.responseP90),
    "Turnout 90th pct": fmt(u.turnoutP90),
    "Posted within 24 h": pctText(u.within24),
    Refusals: smallCell(u.refusals),
    "Refusal rate": pctText(u.refusalRate),
  }));
}
function indicatorRows(perf) {
  return perf.groups.flatMap((g) => g.indicators.map((i) => ({ Group: g.label, Reports: smallCell(g.reports), Indicator: i.label, Met: smallCell(i.count), Of: smallCell(i.total), Percent: pctText(i.percent) })));
}

export default function EmsPerformancePage({ permissions = {}, isCreator = false }) {
  const { departmentId } = useTenant();
  const canManage = isCreator || hasPermission(permissions, "manageResponsePerformance") || hasPermission(permissions, "manageHeatZoneSettings");
  const [meta, setMeta] = useState(undefined);
  const [range, setRange] = useState(() => ({ preset: "90", ...presetRange("90") }));
  const [unit, setUnit] = useState("");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => watchEmsMeta(departmentId, setMeta, (e) => setError(callableErrorMessage(e, "Couldn't load EMS performance."))), [departmentId]);
  useEffect(() => {
    if (!departmentId) return undefined;
    let live = true;
    setLoading(true);
    loadEmsRows(departmentId, monthOf(range.from), monthOf(range.to))
      .then((list) => { if (live) { setRows(list); setError(""); } })
      .catch((e) => live && setError(callableErrorMessage(e, "Couldn't load EMS reports.")))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [departmentId, range.from, range.to, meta?.lastRunAt]);

  const filtered = useMemo(() => rows.filter((r) => r.date >= range.from && r.date <= range.to && (!unit || r.unit === unit)), [rows, range.from, range.to, unit]);
  const perf = useMemo(() => emsPerformance(filtered), [filtered]);

  const changeRange = (patch) => setRange((prev) => (patch.preset && patch.preset !== "custom" ? { preset: patch.preset, ...presetRange(patch.preset) } : { ...prev, ...patch }));
  const refresh = async () => {
    setRefreshing(true);
    try {
      await refreshPerformance(departmentId);
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setRefreshing(false);
    }
  };

  const summaryRows = [
    { Measure: "Turnout, emergent calls (90th pct)", Value: fmt(perf.times.turnout.p90), Detail: `${pctText(perf.times.turnout.within)} within ${fmt(perf.times.turnout.limit)} (${smallCell(perf.times.turnout.measured)})` },
    { Measure: "Response, emergent calls (90th pct)", Value: fmt(perf.times.response.p90), Detail: `${pctText(perf.times.response.within)} within ${fmt(perf.times.response.limit)} (${smallCell(perf.times.response.measured)})` },
    { Measure: "Posted within 24 hours", Value: pctText(perf.completion.within24.percent), Detail: `${smallCell(perf.completion.within24.count)} of ${smallCell(perf.completion.within24.total)}` },
    { Measure: "Drafts open more than 24 hours", Value: smallCell(perf.completion.overdueDrafts), Detail: "" },
    { Measure: "QA reviewed", Value: pctText(perf.qa.reviewed.percent), Detail: `${smallCell(perf.qa.reviewed.count)} of ${smallCell(perf.qa.reviewed.total)} posted` },
    { Measure: "Returned for correction", Value: pctText(perf.qa.returned.percent), Detail: `of reviewed` },
    { Measure: "Refusals", Value: pctText(perf.refusals.percent), Detail: `${smallCell(perf.refusals.count)} of ${smallCell(perf.refusals.total)} patient contacts` },
  ];
  const fileStem = `ems-performance-${range.from}-${range.to}${unit ? `-${unit}` : ""}`;
  const exportXlsx = () => downloadXlsx(`${fileStem}.xlsx`, [
    { name: "Summary", rows: summaryRows },
    { name: "Protocol indicators", rows: indicatorRows(perf) },
    { name: "By unit", rows: unitRows(perf) },
    { name: "QA checklist misses", rows: perf.qa.checklistMisses.map((c) => ({ Item: c.item, Times: smallCell(c.count) })) },
  ]);
  const print = () => printReport({
    title: "EMS performance",
    subtitle: `${range.from} to ${range.to}${unit ? ` · ${unit}` : ""} · ${perf.reports} reports. Counts under 5 show as "<5".`,
    sections: [
      { title: "Summary", columns: ["Measure", "Value", "Detail"].map((k) => ({ key: k, label: k })), rows: summaryRows },
      { title: "Protocol indicators", columns: ["Group", "Reports", "Indicator", "Met", "Of", "Percent"].map((k) => ({ key: k, label: k })), rows: indicatorRows(perf) },
      { title: "By unit", columns: Object.keys(unitRows(perf)[0] || { Unit: "" }).map((k) => ({ key: k, label: k })), rows: unitRows(perf) },
    ],
  });

  return (
    <div className="module-page perf-page">
      <div className="module-heading">
        <div>
          <h1><HeartPulse size={20} aria-hidden="true" /> EMS Performance</h1>
          <p className="occupancy-muted">
            EMS response times, report completion, QA and protocol measures from your patient care reports.
            {meta?.lastRunAt ? ` Updated ${new Date(meta.lastRunAt).toLocaleString()}.` : ""}
          </p>
        </div>
      </div>
      <div className="cert-toolbar">
        <div className="perf-filters" style={{ margin: 0 }}>
          <RangePicker preset={range.preset} from={range.from} to={range.to} onChange={changeRange} />
          <SelectFilter label="Unit" value={unit} options={meta?.units || []} onChange={setUnit} />
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" className="secondary-button" onClick={() => downloadCsv(`${fileStem}-units.csv`, unitRows(perf))} disabled={!perf.reports}><Download size={14} /> CSV</button>
        <button type="button" className="secondary-button" onClick={exportXlsx} disabled={!perf.reports}><FileSpreadsheet size={14} /> Excel</button>
        <button type="button" className="secondary-button" onClick={print} disabled={!perf.reports}><Printer size={14} /> Print</button>
        {canManage ? <button type="button" className="primary-button" onClick={refresh} disabled={refreshing}><RefreshCw size={14} /> {refreshing ? "Updating…" : "Update now"}</button> : null}
      </div>
      <ErrorNote>{error}</ErrorNote>
      {meta === null ? <Panel title="Not calculated yet" icon={Timer}><p className="perf-empty">EMS performance is worked out every night from patient care reports.</p></Panel> : null}
      <p className="perf-note">
        {loading ? "Loading…" : `${perf.reports} reports, ${perf.emergent} emergent responses.`} Times are measured on emergent (lights and siren) responses.
        Counts from 1 to 4 show as "&lt;5" and percentages need at least 5 reports, so patients can't be picked out.
      </p>

      <div className="perf-metrics">
        <MetricCard label="Response, 90th percentile" value={fmt(perf.times.response.p90)} sub={`${pctText(perf.times.response.within)} within ${fmt(perf.times.response.limit)} · ${smallCell(perf.times.response.measured)} measured`} />
        <MetricCard label="Turnout, 90th percentile" value={fmt(perf.times.turnout.p90)} sub={`${pctText(perf.times.turnout.within)} within ${fmt(perf.times.turnout.limit)}`} tone={perf.times.turnout.p90 === null ? "" : perf.times.turnout.p90 <= 60 ? "good" : "bad"} />
        <MetricCard label="Posted within 24 hours" value={pctText(perf.completion.within24.percent)} sub={`Median ${hoursText(perf.completion.medianHours)} after the call`} tone={perf.completion.within24.percent === null ? "" : perf.completion.within24.percent >= 90 ? "good" : "warn"} />
        <MetricCard label="Drafts open over 24 hours" value={smallCell(perf.completion.overdueDrafts)} tone={perf.completion.overdueDrafts ? "warn" : "good"} sub={perf.completion.nemsisFailed ? `${smallCell(perf.completion.nemsisFailed)} failed the NEMSIS check` : "NEMSIS checks passing"} />
        <MetricCard label="QA reviewed" value={pctText(perf.qa.reviewed.percent)} sub={`Returned for correction: ${pctText(perf.qa.returned.percent)}`} />
        <MetricCard label="Refusals" value={pctText(perf.refusals.percent)} sub={`${smallCell(perf.refusals.count)} of ${smallCell(perf.refusals.total)} patient contacts`} />
      </div>

      <div className="perf-grid">
        <Panel title="Protocol indicators" icon={Activity}>
          {perf.groups.every((g) => !g.reports) ? <p className="perf-empty">No cardiac arrest, STEMI, stroke or trauma reports in these dates.</p> : null}
          {perf.groups.filter((g) => g.reports).map((g) => (
            <div key={g.group}>
              <h4>{g.label} ({smallCell(g.reports)} reports{g.sceneTarget ? `; scene time median ${minutes(g.sceneMedian)}, 90th pct ${minutes(g.sceneP90)}` : ""})</h4>
              <table className="data-table">
                <tbody>
                  {g.indicators.map((i) => <tr key={i.key}><td>{i.label}</td><td className="num">{rateText(i)}</td></tr>)}
                  {!g.indicators.length ? <tr><td colSpan={2} className="occupancy-muted">No indicators for this group.</td></tr> : null}
                </tbody>
              </table>
            </div>
          ))}
          <p className="perf-note">Indicators count what was charted. Something done but not charted shows as not done.</p>
        </Panel>
        <Panel title="Response 90th percentile by unit" icon={Timer}>
          <BenchmarkBars rows={perf.units.map((u) => ({ key: u.unit, label: u.unit, value: u.responseP90, count: smallCell(u.reports) }))} benchmark={perf.times.response.limit} onSelect={(r) => setUnit(r.key === "Not recorded" ? "" : r.key)} />
        </Panel>
      </div>

      <div className="perf-grid">
        <Panel title="By unit" icon={ClipboardCheck}>
          <div className="perf-table-wrap">
            <table className="data-table">
              <thead><tr><th>Unit</th><th className="num">Reports</th><th className="num">Response 90th</th><th className="num">Turnout 90th</th><th className="num">Posted in 24 h</th><th className="num">Refusal rate</th></tr></thead>
              <tbody>{perf.units.map((u) => <tr key={u.unit}><td>{u.unit}</td><td className="num">{smallCell(u.reports)}</td><td className="num">{fmt(u.responseP90)}</td><td className="num">{fmt(u.turnoutP90)}</td><td className="num">{pctText(u.within24)}</td><td className="num">{pctText(u.refusalRate)}</td></tr>)}</tbody>
            </table>
          </div>
        </Panel>
        <Panel title="QA checklist items most often missed" icon={ClipboardCheck}>
          {perf.qa.checklistMisses.length ? (
            <table className="data-table">
              <tbody>{perf.qa.checklistMisses.slice(0, 15).map((c) => <tr key={c.item}><td>{c.item}</td><td className="num">{smallCell(c.count)}</td></tr>)}</tbody>
            </table>
          ) : <p className="perf-empty">No checklist items marked missed by reviewers.</p>}
          <p className="perf-note">Median time from posting to first QA decision: {hoursText(perf.qa.medianHoursToReview)}.</p>
        </Panel>
      </div>
    </div>
  );
}
