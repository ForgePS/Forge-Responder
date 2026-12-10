/**
 * Portal: My Incident Responses. The incidents the signed-in member is listed on in NERIS
 * crew lists, with the unit, role and the unit's times, and counts by call type, role and
 * month. Loaded through the performanceMyResponses callable (members can't read the
 * department-wide rows directly).
 */
import { useEffect, useState } from "react";
import { Download, Flame, Printer } from "lucide-react";
import { useTenant } from "../../context/TenantContext.jsx";
import { Panel } from "../shell/ui.jsx";
import { callableErrorMessage } from "../../lib/parity/callable.js";
import { loadMyResponses } from "../../lib/performance/performanceService.js";
import { downloadCsv, printReport } from "../../lib/performance/exportTables.js";
import { ErrorNote, MetricCard, SelectFilter, fmt } from "../performance/PerfUi.jsx";
import "../../styles/performance.css";

function CountList({ items = [] }) {
  if (!items.length) return <p className="perf-empty">None yet.</p>;
  const max = Math.max(...items.map((i) => i.count));
  return (
    <ul className="perf-bars">
      {items.slice(0, 12).map((i) => (
        <li key={i.label}>
          <div className="perf-bar-row">
            <span className="perf-bar-label" title={i.label}>{i.label}</span>
            <span className="perf-bar-track" aria-hidden="true"><span style={{ width: `${Math.max(2, (i.count / max) * 100)}%` }} /></span>
            <strong className="perf-bar-value">{i.count}</strong>
            <small />
          </div>
        </li>
      ))}
    </ul>
  );
}

const exportRows = (incidents) => incidents.map((i) => ({
  Date: i.date,
  Report: i.no,
  Type: i.type || i.cat,
  Unit: i.unit,
  Role: i.role,
  Station: i.station,
  "Turnout (s)": i.turnout ?? "",
  "Travel (s)": i.travel ?? "",
  "Time on scene (min)": i.scene === null || i.scene === undefined ? "" : Math.round(i.scene / 60),
  Cancelled: i.cancelled ? "Yes" : "",
}));

export default function MyIncidentResponses() {
  const { departmentId } = useTenant();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(String(thisYear));
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [shown, setShown] = useState(50);

  useEffect(() => {
    if (!departmentId) return undefined;
    let live = true;
    setLoading(true);
    setError("");
    loadMyResponses(departmentId, year)
      .then((res) => live && setData(res))
      .catch((e) => live && setError(callableErrorMessage(e, "Couldn't load your incident responses.")))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [departmentId, year]);

  const incidents = data?.incidents || [];
  const years = Array.from({ length: 5 }, (_, i) => String(thisYear - i));
  const print = () => printReport({
    title: `My incident responses, ${year}`,
    subtitle: `${data?.total || 0} incidents`,
    sections: [{ title: "Incidents", columns: Object.keys(exportRows([{}])[0]).map((k) => ({ key: k, label: k })), rows: exportRows(incidents) }],
  });

  return (
    <div className="module-page perf-page">
      <div className="module-heading">
        <div>
          <h1><Flame size={20} aria-hidden="true" /> My Incident Responses</h1>
          <p className="occupancy-muted">Incidents where you're listed on the crew of a NERIS fire report.</p>
        </div>
      </div>
      <div className="cert-toolbar">
        <div className="perf-filters" style={{ margin: 0 }}>
          <SelectFilter label="Year" value={year} onChange={(v) => setYear(v || String(thisYear))} allLabel="Choose…" options={years} />
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" className="secondary-button" disabled={!incidents.length} onClick={() => downloadCsv(`my-incident-responses-${year}.csv`, exportRows(incidents))}><Download size={14} /> CSV</button>
        <button type="button" className="secondary-button" disabled={!incidents.length} onClick={print}><Printer size={14} /> Print</button>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {loading ? <p className="perf-note">Loading…</p> : null}
      {data && data.linked === false ? (
        <div className="checklist-missing-alert">Your sign-in isn't linked to a personnel record yet, so we can't match you to crew lists. Ask an administrator to link it.</div>
      ) : null}
      {data && data.linked !== false ? (
        <>
          <div className="perf-metrics">
            <MetricCard label={`Incidents in ${year}`} value={data.total} />
            <MetricCard label="Hours on scene" value={data.sceneHours} sub="Unit arrival to clear, from the report" />
            <MetricCard label="Most common call type" value={data.byCategory?.[0]?.label || "—"} sub={data.byCategory?.[0] ? `${data.byCategory[0].count} incidents` : ""} />
            <MetricCard label="Unit ridden most" value={data.byUnit?.[0]?.label || "—"} sub={data.byUnit?.[0] ? `${data.byUnit[0].count} incidents` : ""} />
          </div>
          <div className="perf-grid">
            <Panel title="By call type" icon={Flame}><CountList items={data.byCategory} /></Panel>
            <Panel title="By role" icon={Flame}><CountList items={data.byRole} /></Panel>
            <Panel title="By month" icon={Flame}><CountList items={data.byMonth} /></Panel>
          </div>
          <Panel title="Incidents" icon={Flame}>
            <div className="perf-table-wrap">
              <table className="data-table">
                <thead><tr><th>Date</th><th>Report</th><th>Type</th><th>Unit</th><th>Role</th><th className="num">Turnout</th><th className="num">Travel</th><th className="num">On scene</th></tr></thead>
                <tbody>
                  {incidents.slice(0, shown).map((i) => (
                    <tr key={i.id}>
                      <td>{i.date}</td>
                      <td>{i.no}{i.cancelled ? <span className="perf-pill">cancelled</span> : null}</td>
                      <td>{i.type || i.cat}</td>
                      <td>{i.unit}</td>
                      <td>{i.role}{i.matchedByName ? <span className="occupancy-muted" title="Matched by your name; the crew line has no personnel record"> (by name)</span> : null}</td>
                      <td className="num">{fmt(i.turnout)}</td>
                      <td className="num">{fmt(i.travel)}</td>
                      <td className="num">{i.scene === null || i.scene === undefined ? "—" : `${Math.round(i.scene / 60)} min`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!incidents.length ? <p className="perf-empty">No incidents found for {year}.</p> : null}
            </div>
            {incidents.length > shown ? <button type="button" className="secondary-button" onClick={() => setShown(shown + 100)}>Show more</button> : null}
            {data.live ? <p className="perf-note">Worked out just now from the reports; figures are stored nightly.</p> : data.asOf ? <p className="perf-note">As of {new Date(data.asOf).toLocaleString()}. New reports show up after the nightly update.</p> : null}
          </Panel>
        </>
      ) : null}
    </div>
  );
}
