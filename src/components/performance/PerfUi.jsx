/**
 * Shared pieces for the performance pages: metric cards, filters, tabs and small inline
 * SVG / CSS charts (the app draws its charts itself; see src/components/heatZone).
 */
import { formatDuration } from "../../lib/performance/index.js";
import { RANGE_PRESETS } from "../../lib/performance/performanceService.js";

export const fmt = (seconds) => formatDuration(seconds);
export const pctText = (value) => (value === null || value === undefined ? "—" : `${value}%`);
/** Counts from 1 to 4 shown as "<5" where patient data could be identified (EMS). */
export const smallCell = (n) => (n > 0 && n < 5 ? "<5" : String(n));

export function MetricCard({ label, value, sub, tone = "", title }) {
  return (
    <div className={`perf-metric${tone ? ` is-${tone}` : ""}`} title={title}>
      <span>{label}</span>
      <strong>{value}</strong>
      {sub ? <small>{sub}</small> : null}
    </div>
  );
}

export function MeetsBadge({ meets, measured }) {
  if (meets === null || meets === undefined || !measured) return <span className="perf-pill is-muted">Not enough data</span>;
  return meets ? <span className="perf-pill is-good">Meets</span> : <span className="perf-pill is-bad">Doesn't meet</span>;
}

export function Tabs({ tabs, value, onChange, label }) {
  return (
    <div className="segmented-control" role="tablist" aria-label={label}>
      {tabs.map((t) => {
        const Icon = t.icon;
        return (
          <button key={t.id} type="button" role="tab" aria-selected={value === t.id} className={value === t.id ? "active" : ""} onClick={() => onChange(t.id)}>
            {Icon ? <Icon size={14} /> : null} {t.label}
          </button>
        );
      })}
    </div>
  );
}

/** Date range preset plus custom dates. */
export function RangePicker({ preset, from, to, onChange }) {
  return (
    <>
      <label className="perf-field">
        <span>Dates</span>
        <select value={preset} onChange={(e) => onChange({ preset: e.target.value })}>
          {RANGE_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      {preset === "custom" ? (
        <>
          <label className="perf-field"><span>From</span><input type="date" value={from} max={to} onChange={(e) => onChange({ from: e.target.value })} /></label>
          <label className="perf-field"><span>To</span><input type="date" value={to} min={from} onChange={(e) => onChange({ to: e.target.value })} /></label>
        </>
      ) : null}
    </>
  );
}

export function SelectFilter({ label, value, options, onChange, allLabel = "All" }) {
  return (
    <label className="perf-field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {options.map((o) => (typeof o === "string" ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>))}
      </select>
    </label>
  );
}

/**
 * Horizontal bars of a time (seconds) per group with the benchmark marked.
 * rows = [{ key, label, value, count }]
 */
export function BenchmarkBars({ rows = [], benchmark = null, format = fmt, onSelect, emptyText = "Nothing measured for these filters.", limit = 25 }) {
  const shown = rows.filter((r) => r.value !== null && r.value !== undefined).slice(0, limit);
  if (!shown.length) return <p className="perf-empty">{emptyText}</p>;
  const max = Math.max(1, benchmark || 0, ...shown.map((r) => r.value)) * 1.05;
  return (
    <ul className="perf-bars" aria-label={shown.map((r) => `${r.label} ${format(r.value)}`).join(", ")}>
      {shown.map((row) => {
        const over = benchmark && row.value > benchmark;
        const inner = (
          <>
            <span className="perf-bar-label" title={row.label}>{row.label}</span>
            <span className="perf-bar-track" aria-hidden="true">
              <span className={over ? "is-over" : ""} style={{ width: `${Math.max(1.5, (row.value / max) * 100)}%` }} />
              {benchmark ? <i style={{ left: `${(benchmark / max) * 100}%` }} title={`Benchmark ${format(benchmark)}`} /> : null}
            </span>
            <strong className="perf-bar-value">{format(row.value)}</strong>
            <small className="perf-bar-count">{row.count ?? ""}</small>
          </>
        );
        return (
          <li key={String(row.key)}>
            {onSelect ? <button type="button" className="perf-bar-row" onClick={() => onSelect(row)} title={`Filter to ${row.label}`}>{inner}</button> : <div className="perf-bar-row">{inner}</div>}
          </li>
        );
      })}
    </ul>
  );
}

const W = 680;
const H = 210;
const PAD = { top: 14, right: 14, bottom: 30, left: 52 };

/** Line chart of a time per period (points = [{ key, label, value, count }]) with a dashed benchmark line. */
export function TrendLine({ points = [], benchmark = null, format = fmt, label = "Trend", emptyText = "Not enough data for a trend yet." }) {
  const shown = points.filter((p) => p.value !== null && p.value !== undefined);
  if (shown.length < 2) return <p className="perf-empty">{emptyText}</p>;
  const max = Math.max(1, benchmark || 0, ...shown.map((p) => p.value)) * 1.1;
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (i) => PAD.left + (i / (shown.length - 1)) * innerW;
  const y = (v) => PAD.top + innerH - (v / max) * innerH;
  const line = shown.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const ticks = Math.min(6, shown.length);
  const tickIdx = Array.from({ length: ticks }, (_, i) => Math.round((i / (ticks - 1)) * (shown.length - 1)));
  return (
    <svg className="perf-trend" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: ${shown.map((p) => `${p.label} ${format(p.value)}`).join(", ")}`}>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line className="perf-trend-grid" x1={PAD.left} x2={W - PAD.right} y1={y(max * f)} y2={y(max * f)} />
          <text className="perf-trend-axis" x={PAD.left - 6} y={y(max * f) + 4} textAnchor="end">{format(Math.round(max * f))}</text>
        </g>
      ))}
      {benchmark ? (
        <g>
          <line className="perf-trend-bench" x1={PAD.left} x2={W - PAD.right} y1={y(benchmark)} y2={y(benchmark)} />
          <text className="perf-trend-bench-label" x={W - PAD.right} y={y(benchmark) - 4} textAnchor="end">Benchmark {format(benchmark)}</text>
        </g>
      ) : null}
      <polyline className="perf-trend-line" points={line} />
      {shown.map((p, i) => (
        <circle key={p.key} className={`perf-trend-dot${benchmark && p.value > benchmark ? " is-over" : ""}`} cx={x(i)} cy={y(p.value)} r={shown.length > 40 ? 2 : 3.5}>
          <title>{`${p.label}: ${format(p.value)}${p.count !== undefined ? ` (${p.count})` : ""}`}</title>
        </circle>
      ))}
      {tickIdx.map((i) => (
        <text key={i} className="perf-trend-axis" x={x(i)} y={H - 10} textAnchor={i === 0 ? "start" : i === shown.length - 1 ? "end" : "middle"}>{shown[i].label}</text>
      ))}
    </svg>
  );
}

/** Columns for ordered groups (hour of day). rows = [{ key, label, value, count }] */
export function Columns({ rows = [], benchmark = null, format = fmt }) {
  const max = Math.max(1, benchmark || 0, ...rows.map((r) => r.value || 0)) * 1.05;
  if (!rows.some((r) => r.value)) return <p className="perf-empty">Nothing measured for these filters.</p>;
  return (
    <div className="perf-columns" style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}>
      {rows.map((row, i) => {
        const label = `${row.label}: ${row.value === null || row.value === undefined ? "nothing measured" : format(row.value)}${row.count ? ` (${row.count})` : ""}`;
        return (
          <div key={String(row.key)} className="perf-col" role="img" aria-label={label} title={label}>
            <span className="perf-col-track">
              <span className={benchmark && row.value > benchmark ? "is-over" : ""} style={{ height: `${row.value ? Math.max(2, (row.value / max) * 100) : 0}%` }} />
              {benchmark ? <i style={{ bottom: `${(benchmark / max) * 100}%` }} /> : null}
            </span>
            <span className="perf-col-tick">{i % 3 === 0 ? row.label : ""}</span>
          </div>
        );
      })}
    </div>
  );
}

export function ErrorNote({ children }) {
  return children ? <div className="checklist-missing-alert" role="alert">{children}</div> : null;
}
