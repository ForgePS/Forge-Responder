/**
 * Response Performance: NFPA 1710 / 1720 compliance, 90th-percentile times by station,
 * unit, shift, hour and call type, trends, response time flags and the incident list.
 *
 * Figures come from responsePerfRows, built nightly (or with "Update now") from NERIS
 * reports by functions/lib/parity/performance. The math lives in
 * functions/lib/parity/performance/*.mjs and is shared with the server.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Download, FileSpreadsheet, Gauge, LayoutDashboard, ListChecks, Printer, RefreshCw, Settings, SlidersHorizontal, Timer } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { Panel } from "../components/shell/ui.jsx";
import { hasPermission } from "../lib/permissions.js";
import { callableErrorMessage } from "../lib/parity/callable.js";
import {
  DIMENSIONS, SEGMENTS, RESPONSE_SEGMENTS, TIME_LABELS, breakdown, filterRows, limitFor, normalizeResponseSettings, overview, trend,
} from "../lib/performance/index.js";
import {
  loadIncidentRows, presetRange, refreshPerformance, watchAnomalies, watchMeta, watchResponseSettings,
} from "../lib/performance/performanceService.js";
import { downloadCsv, downloadXlsx, printReport } from "../lib/performance/exportTables.js";
import {
  BenchmarkBars, Columns, ErrorNote, MeetsBadge, MetricCard, RangePicker, SelectFilter, Tabs, TrendLine, fmt, pctText,
} from "../components/performance/PerfUi.jsx";
import AnomalyList, { anomalyExportRows } from "../components/performance/AnomalyList.jsx";
import ResponseSettingsForm from "../components/performance/ResponseSettingsForm.jsx";
import "../styles/performance.css";

const TABS = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "breakdown", label: "Breakdown", icon: SlidersHorizontal },
  { id: "flags", label: "Flags", icon: AlertTriangle },
  { id: "incidents", label: "Incidents", icon: ListChecks },
  { id: "settings", label: "Settings", icon: Settings, manage: true },
];
const BREAKDOWN_DIMENSIONS = ["station", "unit", "shift", "hour", "dow", "cat", "district", "zone", "priority"];
const FILTER_KEYS = ["station", "unit", "shift", "cat", "district", "zone", "priority"];
const EMPTY_FILTERS = Object.fromEntries(FILTER_KEYS.map((k) => [k, ""]));
const ZONE_OPTIONS = [
  { value: "urban", label: "Urban" }, { value: "suburban", label: "Suburban" }, { value: "rural", label: "Rural" }, { value: "remote", label: "Remote" },
];
const PRIORITY_OPTIONS = [{ value: "high", label: "High priority" }, { value: "normal", label: "Normal" }, { value: "low", label: "Low priority" }];
const PROBLEM_TEXT = { order: "times out of order", zero: "copied time (0 s)", "too-long": "too long", date: "date doesn't match" };

const monthOf = (day) => String(day || "").slice(0, 7);
function clock(ms, timeZone) {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleTimeString("en-US", { hour12: false, timeZone: timeZone || undefined });
  } catch {
    return new Date(ms).toLocaleTimeString("en-US", { hour12: false });
  }
}

function incidentExportRows(rows) {
  return rows.map((r) => ({
    Date: r.date,
    Hour: r.hour,
    Report: r.no,
    Type: r.type,
    "Call type": r.cat,
    Priority: r.priority,
    Station: r.station,
    Shift: r.shift,
    District: r.districtName || "",
    "First unit": r.first?.u || "",
    "Alarm processing (s)": r.seg?.alarm ?? "",
    "Turnout (s)": r.seg?.turnout ?? "",
    "Travel (s)": r.seg?.travel ?? "",
    "Response (s)": r.seg?.response ?? "",
    "Call to arrival (s)": r.seg?.total ?? "",
    "First engine travel (s)": r.engine?.travel ?? "",
    "Full alarm travel (s)": r.erfTravel ?? "",
    "Staff on scene": r.staff ?? "",
    Problems: (r.problems || []).map((p) => `${SEGMENTS[p.segment]?.label || p.segment}: ${PROBLEM_TEXT[p.code] || p.code}${p.unit ? ` (${p.unit})` : ""}`).join("; "),
  }));
}

const nfpaRows = (list) => list.map((m) => ({
  Measure: m.label,
  "What it times": m.detail,
  Benchmark: `${fmt(m.seconds)} at ${m.percentile}%`,
  "Time at that percent": m.valueAtPercentile === null ? "" : fmt(m.valueAtPercentile),
  "Within benchmark": m.within === null ? "" : `${m.within}%`,
  Measured: m.measured,
  Result: m.meets === null ? "Not enough data" : m.meets ? "Meets" : "Doesn't meet",
}));
const zoneRows = (list) => list.map((z) => ({
  Zone: z.label,
  Target: `${z.staff} staff${z.minutes ? ` in ${z.minutes} min` : ""}, ${z.percentile}%`,
  "Structure fires": z.incidents,
  Measured: z.measured,
  Met: z.met,
  Percent: z.percent === null ? "" : `${z.percent}%`,
  Result: z.meets === null ? "Not enough data" : z.meets ? "Meets" : "Doesn't meet",
}));

export default function ResponsePerformancePage({ permissions = {}, isCreator = false }) {
  const { departmentId } = useTenant();
  const canManage = isCreator || hasPermission(permissions, "manageResponsePerformance") || hasPermission(permissions, "manageHeatZoneSettings");
  const [tab, setTab] = useState("overview");
  const [range, setRange] = useState(() => ({ preset: "365", ...presetRange("365") }));
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [segment, setSegment] = useState("response");
  const [dimension, setDimension] = useState("station");
  const [meta, setMeta] = useState(undefined);
  const [settingsDoc, setSettingsDoc] = useState(null);
  const [flags, setFlags] = useState([]);
  const [flagError, setFlagError] = useState("");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState("");
  const [incidentLimit, setIncidentLimit] = useState(100);

  useEffect(() => watchMeta(departmentId, setMeta, (e) => setError(callableErrorMessage(e, "Couldn't load response performance."))), [departmentId]);
  useEffect(() => watchResponseSettings(departmentId, setSettingsDoc, () => {}), [departmentId]);
  useEffect(() => watchAnomalies(departmentId, (list) => { setFlags(list); setFlagError(""); }, (e) => setFlagError(callableErrorMessage(e, "Couldn't load flags."))), [departmentId]);

  const settings = useMemo(() => normalizeResponseSettings(settingsDoc || {}), [settingsDoc]);

  const load = useCallback(async () => {
    if (!departmentId) return;
    setLoading(true);
    setError("");
    try {
      setRows(await loadIncidentRows(departmentId, monthOf(range.from), monthOf(range.to)));
    } catch (e) {
      setError(callableErrorMessage(e, "Couldn't load incidents."));
    } finally {
      setLoading(false);
    }
  }, [departmentId, range.from, range.to]);
  // Reload when the date range changes or the nightly job writes new figures.
  useEffect(() => { load(); }, [load, meta?.lastRunAt]);

  const filtered = useMemo(() => filterRows(rows, { from: range.from, to: range.to, ...filters }), [rows, range.from, range.to, filters]);
  const summary = useMemo(() => overview(filtered, settings), [filtered, settings]);
  const trendPoints = useMemo(() => trend(filtered, segment, range.preset === "30" || range.preset === "90" ? "week" : "month", settings)
    .map((p) => ({ key: p.key, label: String(p.key).slice(range.preset === "30" || range.preset === "90" ? 5 : 0), value: p.p90, count: p.count })), [filtered, segment, range.preset, settings]);
  const groups = useMemo(() => breakdown(filtered, segment, dimension, settings), [filtered, segment, dimension, settings]);
  const segmentLimit = useMemo(() => {
    if (segment === "turnout") return null; // EMS and fire differ; bars show the share within instead
    return limitFor(segment, null, settings);
  }, [segment, settings]);

  const changeRange = (patch) => setRange((prev) => {
    if (patch.preset && patch.preset !== "custom") return { preset: patch.preset, ...presetRange(patch.preset) };
    return { ...prev, ...patch };
  });
  const setFilter = (key, value) => setFilters((prev) => ({ ...prev, [key]: value }));
  const activeFilters = FILTER_KEYS.filter((k) => filters[k]).length;

  const refresh = async () => {
    setRefreshing(true);
    setNotice("");
    setError("");
    try {
      const res = await refreshPerformance(departmentId);
      setNotice(`Updated. ${res?.result?.anomalies?.found ?? 0} flags found.`);
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setRefreshing(false);
    }
  };

  const options = {
    station: meta?.stations || [],
    unit: meta?.units || [],
    shift: meta?.shifts || [],
    cat: meta?.categories || [],
    district: (meta?.districts || []).map((d) => ({ value: d.id, label: d.name })),
  };

  const subtitle = `${range.from} to ${range.to}${activeFilters ? ` · ${FILTER_KEYS.filter((k) => filters[k]).map((k) => `${DIMENSIONS[k]}: ${filters[k]}`).join(", ")}` : ""}`;

  const exportXlsx = () => downloadXlsx(`response-performance-${range.from}-${range.to}.xlsx`, [
    { name: "NFPA 1710", rows: nfpaRows(summary.nfpa1710) },
    { name: "NFPA 1720", rows: zoneRows(summary.nfpa1720) },
    { name: `By ${DIMENSIONS[dimension]}`, rows: groups.map((g) => ({ [DIMENSIONS[dimension]]: g.label, Incidents: g.count, [`${SEGMENTS[segment].label} 90th percentile (s)`]: g.p90, "Median (s)": g.median, "Within benchmark %": g.within ?? "" })) },
    { name: "Incidents", rows: incidentExportRows(filtered) },
    { name: "Flags", rows: anomalyExportRows(flags) },
  ]);
  const print = () => printReport({
    title: "Response performance",
    subtitle,
    sections: [
      { title: "NFPA 1710", columns: Object.keys(nfpaRows([summary.nfpa1710[0]])[0] || {}).map((k) => ({ key: k, label: k })), rows: nfpaRows(summary.nfpa1710) },
      { title: "NFPA 1720 (structure fires)", columns: Object.keys(zoneRows([summary.nfpa1720[0]])[0] || {}).map((k) => ({ key: k, label: k })), rows: zoneRows(summary.nfpa1720) },
      {
        title: `${SEGMENTS[segment].label} by ${DIMENSIONS[dimension].toLowerCase()}`,
        note: "90th percentile: 9 of 10 incidents were this fast or faster.",
        columns: [{ key: "label", label: DIMENSIONS[dimension] }, { key: "count", label: "Incidents" }, { key: "p90", label: "90th percentile" }, { key: "median", label: "Median" }, { key: "within", label: "Within benchmark" }],
        rows: groups.map((g) => ({ label: g.label, count: g.count, p90: fmt(g.p90), median: fmt(g.median), within: pctText(g.within) })),
      },
    ],
  });

  const selectedRow = selected ? rows.find((r) => r.id === selected) : null;
  const shownIncidents = useMemo(() => [...filtered].reverse(), [filtered]);
  const openFlags = flags.filter((f) => f.status === "open").length;
  const tabs = TABS.filter((t) => !t.manage || canManage).map((t) => (t.id === "flags" && openFlags ? { ...t, label: `Flags (${openFlags})` } : t));

  return (
    <div className="module-page perf-page">
      <div className="module-heading">
        <div>
          <h1><Gauge size={20} aria-hidden="true" /> Response Performance</h1>
          <p className="occupancy-muted">
            How fast calls are handled, crews turn out and units arrive, measured against NFPA standards.
            {meta?.lastRunAt ? ` Updated ${new Date(meta.lastRunAt).toLocaleString()} (${meta.lastRunBy || "nightly"}).` : ""}
          </p>
        </div>
      </div>

      <div className="cert-toolbar">
        <Tabs tabs={tabs} value={tab} onChange={setTab} label="Response performance views" />
        <span style={{ flex: 1 }} />
        <button type="button" className="secondary-button" onClick={() => downloadCsv(`response-incidents-${range.from}-${range.to}.csv`, incidentExportRows(filtered))} disabled={!filtered.length}><Download size={14} /> CSV</button>
        <button type="button" className="secondary-button" onClick={exportXlsx} disabled={!rows.length}><FileSpreadsheet size={14} /> Excel</button>
        <button type="button" className="secondary-button" onClick={print} disabled={!rows.length}><Printer size={14} /> Print</button>
        {canManage ? <button type="button" className="primary-button" onClick={refresh} disabled={refreshing}><RefreshCw size={14} /> {refreshing ? "Updating…" : "Update now"}</button> : null}
      </div>

      <ErrorNote>{error}</ErrorNote>
      {notice ? <p className="df-success">{notice}</p> : null}

      {meta === null ? (
        <Panel title="Not calculated yet" icon={Timer}>
          <p className="perf-empty">
            Response performance is worked out every night from your NERIS fire reports.
            {canManage ? " Use Update now to work it out right away." : " Check back tomorrow, or ask a chief officer to update it now."}
          </p>
        </Panel>
      ) : null}

      {tab !== "settings" ? (
        <div className="perf-filters" aria-label="Filters">
          <RangePicker preset={range.preset} from={range.from} to={range.to} onChange={changeRange} />
          <SelectFilter label="Station" value={filters.station} options={options.station} onChange={(v) => setFilter("station", v)} />
          <SelectFilter label="Unit" value={filters.unit} options={options.unit} onChange={(v) => setFilter("unit", v)} />
          <SelectFilter label="Shift" value={filters.shift} options={options.shift} onChange={(v) => setFilter("shift", v)} />
          <SelectFilter label="Call type" value={filters.cat} options={options.cat} onChange={(v) => setFilter("cat", v)} />
          {options.district.length ? <SelectFilter label="District" value={filters.district} options={options.district} onChange={(v) => setFilter("district", v)} /> : null}
          <SelectFilter label="Demand zone" value={filters.zone} options={ZONE_OPTIONS} onChange={(v) => setFilter("zone", v)} />
          <SelectFilter label="Priority" value={filters.priority} options={PRIORITY_OPTIONS} onChange={(v) => setFilter("priority", v)} />
          {activeFilters ? <button type="button" className="secondary-button" onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</button> : null}
        </div>
      ) : null}

      {tab !== "settings" && tab !== "flags" ? (
        <p className="perf-note">
          {loading ? "Loading…" : `${summary.incidents} incidents; ${summary.withTimes} with usable times${summary.withProblems ? `, ${summary.withProblems} with times that can't be right (left out of those segments)` : ""}.`}
          {" "}90th percentile means 9 of 10 incidents were this fast or faster.
        </p>
      ) : null}

      {tab === "overview" ? (
        <>
          {settings.standard !== "1720" ? (
            <Panel title="NFPA 1710" icon={Timer}>
              <div className="perf-metrics">
                {summary.nfpa1710.map((m) => (
                  <MetricCard
                    key={m.key}
                    label={m.label}
                    value={m.valueAtPercentile === null ? "—" : fmt(m.valueAtPercentile)}
                    sub={<>Goal {fmt(m.seconds)} on {m.percentile}% · {m.measured ? `${pctText(m.within)} within (${m.measured})` : "nothing measured"} <MeetsBadge meets={m.meets} measured={m.measured} /></>}
                    tone={m.meets === null ? "" : m.meets ? "good" : "bad"}
                    title={m.detail}
                  />
                ))}
              </div>
            </Panel>
          ) : null}
          {settings.standard !== "1710" ? (
            <Panel title="NFPA 1720 staffing and response (structure fires)" icon={Timer}>
              <div className="perf-table-wrap">
                <table className="data-table">
                  <thead><tr><th>Demand zone</th><th>Goal</th><th className="num">Structure fires</th><th className="num">Measured</th><th className="num">Met</th><th className="num">Never reached</th><th>Result</th></tr></thead>
                  <tbody>
                    {summary.nfpa1720.map((z) => (
                      <tr key={z.key}>
                        <td>{z.label}</td>
                        <td>{z.staff} on scene{z.minutes ? ` within ${z.minutes} min` : ""}, {z.percentile}% of calls</td>
                        <td className="num">{z.incidents}</td>
                        <td className="num">{z.measured}</td>
                        <td className="num">{z.measured ? `${z.met} (${pctText(z.percent)})` : "—"}</td>
                        <td className="num">{z.neverAssembled}</td>
                        <td><MeetsBadge meets={z.meets} measured={z.measured} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="perf-note">Staff on scene counts the crew listed on the report for each unit; units with no crew listed count {settings.defaultStaff}.</p>
            </Panel>
          ) : null}
          <div className="perf-grid">
            <Panel title="90th percentile times" icon={Gauge}>
              <BenchmarkBars rows={RESPONSE_SEGMENTS.map((k) => ({ key: k, label: SEGMENTS[k].label, value: summary.p90[k], count: summary.measured[k] }))} onSelect={(r) => { setSegment(r.key); setTab("breakdown"); }} />
            </Panel>
            <Panel title={`${SEGMENTS[segment].label} trend`} icon={Timer} action={
              <select value={segment} onChange={(e) => setSegment(e.target.value)} aria-label="Segment">
                {RESPONSE_SEGMENTS.map((k) => <option key={k} value={k}>{SEGMENTS[k].label}</option>)}
              </select>
            }>
              <TrendLine points={trendPoints} benchmark={segmentLimit} label={`${SEGMENTS[segment].label} 90th percentile`} />
            </Panel>
          </div>
        </>
      ) : null}

      {tab === "breakdown" ? (
        <>
          <div className="perf-filters">
            <SelectFilter label="Time" value={segment} onChange={(v) => setSegment(v || "response")} allLabel="Choose…" options={Object.entries(SEGMENTS).map(([value, s]) => ({ value, label: `${s.label} (${s.fromLabel} to ${s.toLabel.toLowerCase()})` }))} />
            <SelectFilter label="Group by" value={dimension} onChange={(v) => setDimension(v || "station")} allLabel="Choose…" options={BREAKDOWN_DIMENSIONS.map((value) => ({ value, label: DIMENSIONS[value] }))} />
          </div>
          <div className="perf-grid">
            <Panel title={`${SEGMENTS[segment].label} by ${DIMENSIONS[dimension].toLowerCase()} (90th percentile)`} icon={SlidersHorizontal}>
              {dimension === "hour" ? (
                <Columns rows={Array.from({ length: 24 }, (_, h) => {
                  const g = groups.find((x) => x.key === h);
                  return { key: h, label: String(h).padStart(2, "0"), value: g?.p90 ?? null, count: g?.count || 0 };
                })} benchmark={segmentLimit} />
              ) : (
                <BenchmarkBars
                  rows={groups.map((g) => ({ key: g.key, label: g.label, value: g.p90, count: g.count }))}
                  benchmark={segmentLimit}
                  onSelect={FILTER_KEYS.includes(dimension) ? (r) => r.key !== "Not recorded" && setFilter(dimension, String(r.key)) : undefined}
                />
              )}
              {FILTER_KEYS.includes(dimension) ? <p className="perf-note">Pick a bar to filter the page to it.</p> : null}
            </Panel>
            <Panel title="Table" icon={ListChecks}>
              <div className="perf-table-wrap">
                <table className="data-table">
                  <thead><tr><th>{DIMENSIONS[dimension]}</th><th className="num">Incidents</th><th className="num">90th pct</th><th className="num">Median</th><th className="num">Within benchmark</th></tr></thead>
                  <tbody>
                    {groups.map((g) => (
                      <tr key={String(g.key)}><td>{g.label}</td><td className="num">{g.count}</td><td className="num">{fmt(g.p90)}</td><td className="num">{fmt(g.median)}</td><td className="num">{pctText(g.within)}</td></tr>
                    ))}
                  </tbody>
                </table>
                {!groups.length ? <p className="perf-empty">Nothing measured for these filters.</p> : null}
              </div>
            </Panel>
          </div>
        </>
      ) : null}

      {tab === "flags" ? (
        <Panel title="Response time flags" icon={AlertTriangle}>
          <AnomalyList flags={flags} departmentId={departmentId} canManage={canManage} error={flagError} onOpenIncident={(id) => { setSelected(id); setTab("incidents"); }} />
        </Panel>
      ) : null}

      {tab === "incidents" ? (
        <>
          {selectedRow ? (
            <Panel title={`Report ${selectedRow.no || selectedRow.id}`} icon={Timer} action={<button type="button" className="secondary-button" onClick={() => setSelected("")}>Close</button>}>
              <p className="perf-note">{selectedRow.date} · {selectedRow.type || selectedRow.cat} · {selectedRow.station || "No station"} · shift {selectedRow.shift || "—"}</p>
              <div className="perf-table-wrap">
                <table className="data-table">
                  <thead><tr><th>Unit</th><th>Type</th><th>Station</th><th className="num">Turnout</th><th className="num">Travel</th><th className="num">Response</th><th className="num">Staff</th></tr></thead>
                  <tbody>
                    <tr><td colSpan={7}>{Object.entries(TIME_LABELS).map(([k, label]) => `${label} ${clock(selectedRow.t?.[k], meta?.timeZone) || "—"}`).join(" · ")}</td></tr>
                    {(selectedRow.units || []).map((u) => (
                      <tr key={u.u}><td>{u.u}</td><td>{u.type}</td><td>{u.st}</td><td className="num">{fmt(u.seg?.turnout)}</td><td className="num">{fmt(u.seg?.travel)}</td><td className="num">{fmt(u.seg?.response)}</td><td className="num">{u.staff}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(selectedRow.problems || []).length ? (
                <ul className="perf-problem">{selectedRow.problems.map((p, i) => <li key={i}>{SEGMENTS[p.segment]?.label || p.segment}: {PROBLEM_TEXT[p.code] || p.code}{p.unit ? ` (${p.unit})` : ""}{p.detail ? ` — ${p.detail}` : ""}</li>)}</ul>
              ) : null}
            </Panel>
          ) : null}
          <Panel title="Incidents" icon={ListChecks}>
            <div className="perf-table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>Date</th><th>Report</th><th>Call type</th><th>Station</th><th>First unit</th>
                    {RESPONSE_SEGMENTS.map((k) => <th key={k} className="num">{SEGMENTS[k].label}</th>)}<th>Problems</th></tr>
                </thead>
                <tbody>
                  {shownIncidents.slice(0, incidentLimit).map((r) => (
                    <tr key={r.id} className={r.id === selected ? "is-selected" : ""}>
                      <td>{r.date} {String(r.hour ?? "").padStart(2, "0")}:00</td>
                      <td><button type="button" className="link-button" onClick={() => setSelected(r.id)}>{r.no || "View"}</button></td>
                      <td>{r.cat}</td>
                      <td>{r.station}</td>
                      <td>{r.first?.u || ""}</td>
                      {RESPONSE_SEGMENTS.map((k) => <td key={k} className="num">{fmt(r.seg?.[k])}</td>)}
                      <td className="perf-problem">{(r.problems || []).map((p) => PROBLEM_TEXT[p.code] || p.code).filter((v, i, a) => a.indexOf(v) === i).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!shownIncidents.length ? <p className="perf-empty">No incidents for these filters.</p> : null}
            </div>
            {shownIncidents.length > incidentLimit ? <button type="button" className="secondary-button" onClick={() => setIncidentLimit(incidentLimit + 200)}>Show more ({shownIncidents.length - incidentLimit} left)</button> : null}
          </Panel>
        </>
      ) : null}

      {tab === "settings" && canManage ? (
        <Panel title="Benchmarks and settings" icon={Settings}>
          <ResponseSettingsForm departmentId={departmentId} settings={settings} districts={meta?.districts || []} updatedBy={settingsDoc?.updatedByName} />
        </Panel>
      ) : null}
    </div>
  );
}
