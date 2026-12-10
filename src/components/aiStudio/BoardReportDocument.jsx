import { ComparisonBars, IncidentTrend } from "./BoardCharts.jsx";
import { describeChange, formatValue, incidentTypeSeries, paragraphs, sectionSeries } from "../../lib/aiStudio/boardFormat.js";

function ChangeCell({ change, lowerIsBetter }) {
  const d = describeChange(change, lowerIsBetter);
  return <td className={d.tone === "better" ? "ais-better" : d.tone === "worse" ? "ais-worse" : ""}>{d.text}</td>;
}

export function ComparisonTable({ metrics }) {
  const p = metrics?.periods || {};
  return (
    <div className="data-table-wrap">
      <table className="ais-compare">
        <caption className="ais-muted ais-small" style={{ captionSide: "bottom", textAlign: "left", paddingTop: 6 }}>
          Changes are against {metrics?.label}. Green is an improvement, red a decline; for response times and out-of-service days lower is better.
        </caption>
        <thead>
          <tr><th>Measure</th><th>{p.current?.label}</th><th>{p.previous?.label}</th><th>Change</th><th>{p.lastYear?.label}</th><th>Change</th></tr>
        </thead>
        <tbody>
          {(metrics?.comparisons || []).map((c) => (
            <tr key={c.key}>
              <td>{c.label}</td>
              <td><strong>{formatValue(c.current)}</strong></td>
              <td>{formatValue(c.previous)}</td>
              <ChangeCell change={c.monthOverMonth} lowerIsBetter={c.lowerIsBetter} />
              <td>{formatValue(c.lastYear)}</td>
              <ChangeCell change={c.yearOverYear} lowerIsBetter={c.lowerIsBetter} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SectionChart({ sectionKey, metrics, labels }) {
  if (!metrics) return null;
  if (sectionKey === "incidents") {
    return (
      <>
        <IncidentTrend trend={metrics.trend} />
        <ComparisonBars title="Incidents by type" rows={incidentTypeSeries(metrics)} labels={labels} />
      </>
    );
  }
  if (sectionKey === "notable") {
    const rows = metrics.notable || [];
    if (!rows.length) return null;
    return (
      <div className="data-table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Type</th><th>Location</th><th>Units</th><th>Response (min)</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.reportNumber}-${r.date}`}><td>{r.date}</td><td>{r.type}</td><td>{r.location || "—"}</td><td>{r.units}</td><td>{formatValue(r.responseMinutes)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  const titles = { response: "Response times (minutes)", ems: "EMS volume", training: "Training", inspections: "Inspections and violations", fleet: "Apparatus out of service (days)", hydrants: "Hydrant work" };
  return <ComparisonBars title={titles[sectionKey] || ""} rows={sectionSeries(metrics, sectionKey)} labels={labels} />;
}

/** A board report as the board reads it: text, charts, the comparison table. Prints as is. */
export default function BoardReportDocument({ report, departmentName = "", footer = null }) {
  const metrics = report?.metrics;
  const p = metrics?.periods || {};
  const labels = { current: p.current?.label || "This month", previous: p.previous?.label || "Last month", lastYear: p.lastYear?.label || "Last year" };
  return (
    <article className="ais-report">
      <p className="ais-muted ais-small">{[departmentName || metrics?.department?.name, report?.label || metrics?.label].filter(Boolean).join(" · ")}</p>
      <h2>{report?.title || "Board report"}</h2>
      {footer}
      <h3>Summary</h3>
      {paragraphs(report?.executiveSummary).map((t, i) => <p key={i}>{t}</p>)}
      {report?.highlights?.length ? (<><h3>Highlights</h3><ul>{report.highlights.map((h, i) => <li key={i}>{h}</li>)}</ul></>) : null}
      {report?.concerns?.length ? (<><h3>Items for the board&apos;s attention</h3><ul>{report.concerns.map((h, i) => <li key={i}>{h}</li>)}</ul></>) : null}
      {metrics ? (<><h3>Key figures</h3><ComparisonTable metrics={metrics} /></>) : null}
      {(report?.sections || []).map((s) => (
        <section key={s.key}>
          <h3>{s.title}</h3>
          {paragraphs(s.body).map((t, i) => <p key={i}>{t}</p>)}
          <SectionChart sectionKey={s.key} metrics={metrics} labels={labels} />
        </section>
      ))}
      {metrics ? (
        <p className="ais-muted ais-small" style={{ marginTop: 18 }}>
          Figures from the department&apos;s FORGE records as of {new Date(metrics.gatheredAt).toLocaleString()}.
          {metrics.emptySources?.length ? ` Not recorded in FORGE for these months: ${metrics.emptySources.join(", ")}.` : ""}
          {" "}Response time is dispatch to first arrival. Training hours count approved records only.
        </p>
      ) : null}
    </article>
  );
}
