/**
 * Accreditation & ISO: CFAI Standards of Cover tables (baseline against benchmark by
 * program and risk, distribution, concentration, call volume) and ISO training credit
 * (hours by category, members with gaps, a credit estimate).
 *
 * Incident rows come from responsePerfRows; ISO figures from accreditationIsoYears, both
 * written by functions/lib/parity/performance.
 */
import { useEffect, useMemo, useState } from "react";
import { Award, FileSpreadsheet, GraduationCap, Printer, RefreshCw, Settings, ShieldCheck } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { Panel } from "../components/shell/ui.jsx";
import { hasPermission } from "../lib/permissions.js";
import { callableErrorMessage } from "../lib/parity/callable.js";
import { ISO_CATEGORIES, normalizeAccreditationSettings, standardsOfCover } from "../lib/performance/index.js";
import {
  loadIncidentRows, loadIsoYear, refreshPerformance, watchAccreditationSettings, watchMeta,
} from "../lib/performance/performanceService.js";
import { downloadXlsx, printReport } from "../lib/performance/exportTables.js";
import { ErrorNote, MeetsBadge, MetricCard, SelectFilter, Tabs, fmt, pctText } from "../components/performance/PerfUi.jsx";
import AccreditationSettingsForm from "../components/performance/AccreditationSettingsForm.jsx";
import "../styles/performance.css";

const TABS = [
  { id: "soc", label: "Standards of Cover", icon: ShieldCheck },
  { id: "iso", label: "ISO training", icon: GraduationCap },
  { id: "settings", label: "Settings", icon: Settings, manage: true },
];
const hours = (h) => (h === null || h === undefined ? "—" : Number(h).toLocaleString(undefined, { maximumFractionDigits: 1 }));
const cellText = (c) => (c?.value === null || c?.value === undefined ? "—" : `${fmt(c.value)} (${c.n})`);

/** Flat rows for the CFAI exhibit workbook / print. */
function socSheets(soc) {
  const tableRows = soc.tables.flatMap((t) => t.metrics.map((m) => ({
    Program: t.program,
    Risk: t.risk,
    "ERF staff": t.erfStaff,
    Measure: m.label,
    "What it times": m.detail,
    "Benchmark (90th pct)": fmt(m.benchmark),
    "Baseline (90th pct)": m.overall.value === null ? "" : fmt(m.overall.value),
    Incidents: m.overall.n,
    ...Object.fromEntries(soc.years.map((y) => [y, m.years[y]?.value === null ? "" : `${fmt(m.years[y].value)} (${m.years[y].n})`])),
    Result: m.meets === null ? "Not enough data" : m.meets ? "Meets" : "Doesn't meet",
  })));
  return [
    { name: "Baseline vs benchmark", rows: tableRows },
    { name: "Distribution", rows: soc.distribution.map((d) => ({ Station: d.station, Incidents: d.incidents, "1st unit travel 90th pct": fmt(d.value), Measured: d.n, "Call to 1st arrival 90th pct": fmt(d.first?.value) })) },
    { name: "Concentration", rows: soc.concentration.map((d) => ({ District: d.district, Incidents: d.incidents, "ERF travel 90th pct": fmt(d.value), Measured: d.n })) },
    { name: "Call volume", rows: soc.volume.map((v) => ({ Program: v.program, Risk: v.risk, Total: v.total, ...v.years })) },
  ];
}

function isoMemberRows(report) {
  return (report?.members || []).map((m) => ({
    Member: m.name,
    Rank: m.rank,
    Station: m.station,
    Shift: m.shift,
    ...Object.fromEntries(ISO_CATEGORIES.map((c) => [`${c.label} (h)`, m.gaps[c.key] === undefined ? "n/a" : m.hours[c.key]])),
    "Months with 16+ company hours": m.monthsMet,
    "Hours still needed": ISO_CATEGORIES.filter((c) => m.gaps[c.key] > 0).map((c) => `${c.label} ${m.gaps[c.key]}`).join("; "),
  }));
}

export default function AccreditationReportsPage({ permissions = {}, isCreator = false }) {
  const { departmentId } = useTenant();
  const canManage = isCreator || hasPermission(permissions, "manageResponsePerformance") || hasPermission(permissions, "manageHeatZoneSettings");
  const thisYear = new Date().getFullYear();
  const [tab, setTab] = useState("soc");
  const [meta, setMeta] = useState(undefined);
  const [settingsDoc, setSettingsDoc] = useState(null);
  const [yearsBack, setYearsBack] = useState("3");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [isoYear, setIsoYear] = useState(String(thisYear));
  const [iso, setIso] = useState(undefined);
  const [isoFilter, setIsoFilter] = useState("gaps");
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => watchMeta(departmentId, setMeta, () => {}), [departmentId]);
  useEffect(() => watchAccreditationSettings(departmentId, setSettingsDoc, () => {}), [departmentId]);
  const settings = useMemo(() => normalizeAccreditationSettings(settingsDoc || {}), [settingsDoc]);

  useEffect(() => {
    if (!departmentId) return undefined;
    let live = true;
    setLoading(true);
    loadIncidentRows(departmentId, `${thisYear - Number(yearsBack) + 1}-01`, `${thisYear}-12`)
      .then((list) => { if (live) { setRows(list); setError(""); } })
      .catch((e) => live && setError(callableErrorMessage(e, "Couldn't load incidents.")))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [departmentId, yearsBack, thisYear, meta?.lastRunAt]);

  useEffect(() => {
    if (!departmentId) return undefined;
    let live = true;
    setIso(undefined);
    loadIsoYear(departmentId, isoYear)
      .then((doc) => live && setIso(doc))
      .catch((e) => { if (live) { setIso(null); setError(callableErrorMessage(e, "Couldn't load ISO figures.")); } });
    return () => { live = false; };
  }, [departmentId, isoYear, meta?.lastRunAt]);

  const soc = useMemo(() => standardsOfCover(rows, settings), [rows, settings]);
  const isoMembers = useMemo(() => {
    const list = iso?.members || [];
    if (isoFilter === "gaps") return list.filter((m) => Object.values(m.gaps || {}).some((g) => g > 0));
    if (isoFilter === "officers") return list.filter((m) => m.officer);
    if (isoFilter === "drivers") return list.filter((m) => m.driver);
    if (isoFilter === "recruits") return list.filter((m) => m.recruit);
    return list;
  }, [iso, isoFilter]);

  const refresh = async () => {
    setRefreshing(true);
    setNotice("");
    try {
      await refreshPerformance(departmentId);
      setNotice("Updated.");
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setRefreshing(false);
    }
  };

  const exportSoc = () => downloadXlsx(`cfai-standards-of-cover-${soc.years[0] || thisYear}-${soc.years[soc.years.length - 1] || thisYear}.xlsx`, socSheets(soc));
  const exportIso = () => downloadXlsx(`iso-training-${isoYear}.xlsx`, [
    { name: "Categories", rows: (iso?.categories || []).map((c) => ({ Category: c.label, Target: `${c.target} h ${c.per}`, Members: c.eligible, "Average hours": c.averageHours, "Members meeting": c.membersMeeting, "Share of target": pctText(c.share), Points: c.points, "Points estimate": c.earned })) },
    { name: "Members", rows: isoMemberRows(iso) },
  ]);
  const print = () => {
    if (tab === "iso") {
      printReport({
        title: `ISO training credit, ${isoYear}`,
        subtitle: iso ? `Estimate ${iso.creditEstimate} of 9 training points. Verified records only.` : "",
        sections: [
          { title: "Categories", columns: ["Category", "Target", "Members", "Average hours", "Members meeting", "Points estimate"].map((k) => ({ key: k, label: k })), rows: (iso?.categories || []).map((c) => ({ Category: c.label, Target: `${c.target} h ${c.per}`, Members: c.eligible, "Average hours": hours(c.averageHours), "Members meeting": c.membersMeeting, "Points estimate": c.earned ?? "—" })) },
          { title: "Members", columns: Object.keys(isoMemberRows(iso)[0] || { Member: "" }).map((k) => ({ key: k, label: k })), rows: isoMemberRows(iso) },
        ],
      });
      return;
    }
    const sheets = socSheets(soc);
    printReport({
      title: "Standards of Cover: baseline and benchmark",
      subtitle: `${soc.years.join(", ")} · ${soc.incidents} incidents · 90th percentile (incidents measured)`,
      sections: sheets.map((s) => ({ title: s.name, columns: Object.keys(s.rows[0] || { Note: "" }).map((k) => ({ key: k, label: k })), rows: s.rows })),
    });
  };

  const tabs = TABS.filter((t) => !t.manage || canManage);

  return (
    <div className="module-page perf-page">
      <div className="module-heading">
        <div>
          <h1><Award size={20} aria-hidden="true" /> Accreditation &amp; ISO</h1>
          <p className="occupancy-muted">
            Tables for CFAI Standards of Cover and an estimate of ISO training credit.
            {meta?.lastRunAt ? ` Updated ${new Date(meta.lastRunAt).toLocaleString()}.` : ""}
          </p>
        </div>
      </div>
      <div className="cert-toolbar">
        <Tabs tabs={tabs} value={tab} onChange={setTab} label="Accreditation views" />
        <span style={{ flex: 1 }} />
        {tab === "soc" ? <button type="button" className="secondary-button" onClick={exportSoc} disabled={!soc.incidents}><FileSpreadsheet size={14} /> CFAI exhibit (Excel)</button> : null}
        {tab === "iso" ? <button type="button" className="secondary-button" onClick={exportIso} disabled={!iso}><FileSpreadsheet size={14} /> Excel</button> : null}
        {tab !== "settings" ? <button type="button" className="secondary-button" onClick={print}><Printer size={14} /> Print</button> : null}
        {canManage ? <button type="button" className="primary-button" onClick={refresh} disabled={refreshing}><RefreshCw size={14} /> {refreshing ? "Updating…" : "Update now"}</button> : null}
      </div>
      <ErrorNote>{error}</ErrorNote>
      {notice ? <p className="df-success">{notice}</p> : null}

      {tab === "soc" ? (
        <>
          <div className="perf-filters">
            <SelectFilter label="Years" value={yearsBack} onChange={(v) => setYearsBack(v || "3")} allLabel="Choose…"
              options={[{ value: "1", label: "This year" }, { value: "3", label: "Last 3 years" }, { value: "5", label: "Last 5 years" }]} />
          </div>
          <p className="perf-note">
            {loading ? "Loading…" : `${soc.incidents} incidents (cancelled calls left out).`} Baseline is what your department did at the 90th percentile;
            benchmark is the target. Each cell shows the time and, in brackets, how many incidents it was measured on.
          </p>
          {!soc.tables.length && !loading ? <Panel title="Baseline and benchmark" icon={ShieldCheck}><p className="perf-empty">No incidents in these years yet.</p></Panel> : null}
          {soc.tables.map((t) => (
            <Panel key={`${t.program}-${t.risk}`} title={`${t.program}: ${t.risk} risk (${t.incidents} incidents, ERF ${t.erfStaff} staff)`} icon={ShieldCheck}>
              <div className="perf-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr><th>Measure</th><th className="num">Benchmark</th><th className="num">Baseline</th>{soc.years.map((y) => <th key={y} className="num">{y}</th>)}<th>Result</th></tr>
                  </thead>
                  <tbody>
                    {t.metrics.map((m) => (
                      <tr key={m.key}>
                        <td title={m.detail}>{m.label}</td>
                        <td className="num">{fmt(m.benchmark)}</td>
                        <td className="num">{cellText(m.overall)}</td>
                        {soc.years.map((y) => <td key={y} className="num">{cellText(m.years[y])}</td>)}
                        <td><MeetsBadge meets={m.meets} measured={m.overall.n} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          ))}
          <div className="perf-grid">
            <Panel title="Distribution: first-due travel by station" icon={ShieldCheck}>
              <table className="data-table">
                <thead><tr><th>Station</th><th className="num">Incidents</th><th className="num">Travel 90th pct</th><th className="num">Call to arrival</th></tr></thead>
                <tbody>{soc.distribution.map((d) => <tr key={d.station}><td>{d.station}</td><td className="num">{d.incidents}</td><td className="num">{cellText(d)}</td><td className="num">{cellText(d.first)}</td></tr>)}</tbody>
              </table>
            </Panel>
            <Panel title="Concentration: ERF travel by district" icon={ShieldCheck}>
              <table className="data-table">
                <thead><tr><th>District</th><th className="num">Incidents</th><th className="num">ERF travel 90th pct</th></tr></thead>
                <tbody>{soc.concentration.map((d) => <tr key={d.district}><td>{d.district}</td><td className="num">{d.incidents}</td><td className="num">{cellText(d)}</td></tr>)}</tbody>
              </table>
              <p className="perf-note">Districts come from Heat Zone. Without them, every incident is under "No district".</p>
            </Panel>
            <Panel title="Call volume by program and risk" icon={ShieldCheck}>
              <table className="data-table">
                <thead><tr><th>Program</th><th>Risk</th>{soc.years.map((y) => <th key={y} className="num">{y}</th>)}<th className="num">Total</th></tr></thead>
                <tbody>{soc.volume.map((v) => <tr key={`${v.program}-${v.risk}`}><td>{v.program}</td><td>{v.risk}</td>{soc.years.map((y) => <td key={y} className="num">{v.years[y]}</td>)}<td className="num">{v.total}</td></tr>)}</tbody>
              </table>
            </Panel>
          </div>
        </>
      ) : null}

      {tab === "iso" ? (
        <>
          <div className="perf-filters">
            <SelectFilter label="Year" value={isoYear} onChange={(v) => setIsoYear(v || String(thisYear))} allLabel="Choose…" options={[String(thisYear), String(thisYear - 1)]} />
            <SelectFilter label="Show" value={isoFilter} onChange={setIsoFilter} allLabel="Everyone"
              options={[{ value: "gaps", label: "Members short of a target" }, { value: "officers", label: "Officers" }, { value: "drivers", label: "Driver/operators" }, { value: "recruits", label: "New members" }]} />
          </div>
          {iso === undefined ? <p className="perf-note">Loading…</p> : null}
          {iso === null ? (
            <Panel title="Not calculated yet" icon={GraduationCap}>
              <p className="perf-empty">ISO figures are worked out every night from approved training records.{canManage ? " Use Update now to work them out right away." : ""}</p>
            </Panel>
          ) : null}
          {iso ? (
            <>
              <div className="perf-metrics">
                <MetricCard label="Training credit estimate" value={`${iso.creditEstimate} of 9`} sub={`${iso.earnedPoints} of ${iso.possiblePoints} training-item points`} tone={iso.creditEstimate >= 7 ? "good" : iso.creditEstimate >= 4 ? "warn" : "bad"} />
                <MetricCard label="Members counted" value={iso.members.length} sub={`${iso.members.filter((m) => Object.values(m.gaps).some((g) => g > 0)).length} short of a target`} />
                <MetricCard label="Training records used" value={iso.recordsUsed} sub={iso.recordsUnverified ? `${iso.recordsUnverified} not yet approved (not counted)` : "All approved"} tone={iso.recordsUnverified ? "warn" : ""} />
                {iso.asOf ? <MetricCard label="Year so far" value={`${Math.round(iso.elapsedShare * 100)}%`} sub={`As of ${iso.asOf}; "on track" uses this share of each target`} /> : null}
              </div>
              <p className="perf-note">
                This is an estimate to plan with, not an ISO grade. ISO also credits pre-fire planning inspections ({iso.prefirePlanningPoints} of 100 points)
                and owning a training facility, which aren't counted here. Only approved or locked training records count.
              </p>
              <Panel title="Hours by ISO category" icon={GraduationCap}>
                <table className="data-table">
                  <thead><tr><th>Category</th><th>Target</th><th className="num">Members</th><th className="num">Average hours</th><th className="num">Meeting target</th><th className="num">Share of target</th><th className="num">Points</th></tr></thead>
                  <tbody>
                    {iso.categories.map((c) => (
                      <tr key={c.key}>
                        <td>{c.label}</td><td>{c.target} h {c.per}</td><td className="num">{c.eligible}</td><td className="num">{hours(c.averageHours)}</td>
                        <td className="num">{c.membersMeeting}</td><td className="num">{pctText(c.share)}</td><td className="num">{c.earned ?? "—"} / {c.points}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Panel>
              <Panel title={`Members (${isoMembers.length})`} icon={GraduationCap}>
                <div className="perf-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr><th>Member</th><th>Rank</th><th>Station</th>{ISO_CATEGORIES.map((c) => <th key={c.key} className="num">{c.label}</th>)}<th className="num">Months at {settings.iso.companyMonthlyHours} h</th></tr>
                    </thead>
                    <tbody>
                      {isoMembers.map((m) => (
                        <tr key={m.personId}>
                          <td>{m.name}</td><td>{m.rank}</td><td>{m.station}</td>
                          {ISO_CATEGORIES.map((c) => (
                            <td key={c.key} className="num" title={m.gaps[c.key] > 0 ? `${m.gaps[c.key]} h still needed` : ""}>
                              {m.gaps[c.key] === undefined ? <span className="occupancy-muted">n/a</span> : (
                                <>{hours(m.hours[c.key])}{m.gaps[c.key] > 0 ? <span className={`perf-pill ${m.onTrack?.[c.key] ? "is-warn" : "is-bad"}`}>-{hours(m.gaps[c.key])}</span> : null}</>
                              )}
                            </td>
                          ))}
                          <td className="num">{m.monthsMet} / 12</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!isoMembers.length ? <p className="perf-empty">No members match.</p> : null}
                </div>
                <p className="perf-note">Red: behind for the year so far. Amber: short of the full-year target but on track.</p>
              </Panel>
            </>
          ) : null}
        </>
      ) : null}

      {tab === "settings" && canManage ? (
        <Panel title="ISO and CFAI settings" icon={Settings}>
          <AccreditationSettingsForm departmentId={departmentId} settings={settings} updatedBy={settingsDoc?.updatedByName} />
        </Panel>
      ) : null}
    </div>
  );
}
