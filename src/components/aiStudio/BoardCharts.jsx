import { formatValue } from "../../lib/aiStudio/boardFormat.js";

const SERIES = [
  { key: "current", cls: "s1" },
  { key: "previous", cls: "s2" },
  { key: "lastYear", cls: "s3" },
];

export function SeriesLegend({ labels }) {
  return (
    <div className="ais-legend" aria-hidden="true">
      {SERIES.map((s) => <span key={s.key}><i className={s.cls} />{labels[s.key]}</span>)}
    </div>
  );
}

/**
 * Horizontal grouped bars: one group per measure, three bars (this month, last month, last
 * year). Values for this month are labeled; every bar has a hover title. The comparison
 * table beside it is the table view.
 */
export function ComparisonBars({ title, rows = [], labels }) {
  const shown = rows.filter((r) => [r.current, r.previous, r.lastYear].some((v) => Number.isFinite(v)));
  if (!shown.length) return null;
  const W = 640;
  const labelW = 210;
  const barH = 9;
  const gap = 2;
  const groupH = SERIES.length * (barH + gap) + 14;
  const H = shown.length * groupH + 8;
  const max = Math.max(1, ...shown.flatMap((r) => [r.current, r.previous, r.lastYear].filter(Number.isFinite)));
  const x = (v) => ((Number.isFinite(v) ? v : 0) / max) * (W - labelW - 60);
  return (
    <figure className="ais-viz ais-chart">
      <figcaption className="ais-chart-title">{title}</figcaption>
      <SeriesLegend labels={labels} />
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: ${shown.map((r) => `${r.label} ${formatValue(r.current)} this month`).join(", ")}`}>
        {shown.map((r, i) => {
          const y0 = i * groupH + 4;
          return (
            <g key={r.label}>
              <text className="ais-label" x={labelW - 8} y={y0 + (SERIES.length * (barH + gap)) / 2 + 4} textAnchor="end">{r.label.length > 32 ? `${r.label.slice(0, 31)}…` : r.label}</text>
              {SERIES.map((s, j) => {
                const v = r[s.key];
                const w = Math.max(Number.isFinite(v) && v > 0 ? 3 : 0, x(v));
                const y = y0 + j * (barH + gap);
                return (
                  <g key={s.key}>
                    <rect className={`ais-bar ${s.cls}`} x={labelW} y={y} width={w} height={barH} rx="2">
                      <title>{`${r.label}, ${labels[s.key]}: ${formatValue(v)}`}</title>
                    </rect>
                    {j === 0 ? <text className="ais-value" x={labelW + w + 6} y={y + barH - 1}>{formatValue(v)}</text> : null}
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

/** Incidents per month for the last 13 months, the report's month last. */
export function IncidentTrend({ trend = [] }) {
  if (!trend.some((p) => p.count > 0)) return null;
  const W = 640;
  const H = 180;
  const P = { top: 14, right: 16, bottom: 26, left: 36 };
  const max = Math.max(1, ...trend.map((p) => p.count));
  const iw = W - P.left - P.right;
  const ih = H - P.top - P.bottom;
  const x = (i) => P.left + (trend.length <= 1 ? iw / 2 : (i / (trend.length - 1)) * iw);
  const y = (v) => P.top + ih - (v / max) * ih;
  const label = (m) => new Date(`${m}-15T00:00:00Z`).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const last = trend[trend.length - 1];
  return (
    <figure className="ais-viz ais-chart">
      <figcaption className="ais-chart-title">Incidents per month, last 13 months</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Incidents per month: ${trend.map((p) => `${label(p.month)} ${p.count}`).join(", ")}`}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line className="ais-gridline" x1={P.left} x2={W - P.right} y1={y(max * f)} y2={y(max * f)} />
            <text className="ais-axis" x={P.left - 6} y={y(max * f) + 4} textAnchor="end">{Math.round(max * f)}</text>
          </g>
        ))}
        <polyline className="ais-line" points={trend.map((p, i) => `${x(i).toFixed(1)},${y(p.count).toFixed(1)}`).join(" ")} />
        {trend.map((p, i) => (
          <g key={p.month}>
            <rect className="ais-hit" x={x(i) - 18} y={P.top} width="36" height={ih}><title>{`${label(p.month)} ${p.month.slice(0, 4)}: ${p.count} incidents`}</title></rect>
            <circle className="ais-dot" cx={x(i)} cy={y(p.count)} r={i === trend.length - 1 ? 5 : 4} />
            <text className="ais-axis" x={x(i)} y={H - 8} textAnchor="middle">{label(p.month)}</text>
          </g>
        ))}
        <text className="ais-label" x={x(trend.length - 1) - 8} y={y(last.count) - 10} textAnchor="end">{last.count}</text>
      </svg>
    </figure>
  );
}
