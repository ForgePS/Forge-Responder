/**
 * Board report display helpers (pure; unit tested in tests/unit/aiStudioBrowser.test.mjs).
 * The figures come from the server (functions/lib/parity/aiStudio/boardMetrics.js).
 */

/** The last `count` whole months before `now`, newest first, as { value: "YYYY-MM", label }. */
export function monthOptions(now = new Date(), count = 24) {
  const out = [];
  for (let i = 1; i <= count; i += 1) {
    const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() - i, 15));
    const value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    out.push({ value, label: d.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) });
  }
  return out;
}

export function formatValue(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return Number.isInteger(value) ? value.toLocaleString("en-US") : value.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return String(value);
}

/**
 * A change as words and a tone: { text: "+12 (+8.5%)", tone: "better" | "worse" | "same" | "none" }.
 * `lowerIsBetter` flips which direction is good (response times, out-of-service days).
 */
export function describeChange(change, lowerIsBetter = false) {
  if (!change || change.delta === null || change.delta === undefined) return { text: "—", tone: "none" };
  if (change.delta === 0) return { text: "No change", tone: "same" };
  const sign = change.delta > 0 ? "+" : "−";
  const abs = Math.abs(change.delta);
  const pct = change.percent === null || change.percent === undefined ? "" : ` (${sign}${Math.abs(change.percent).toLocaleString("en-US", { maximumFractionDigits: 1 })}%)`;
  const up = change.delta > 0;
  return { text: `${sign}${formatValue(abs)}${pct}`, tone: up === !lowerIsBetter ? "better" : "worse" };
}

/** Rows for one section's grouped bar chart: [{ label, current, previous, lastYear }]. */
export function sectionSeries(metrics, section) {
  return (metrics?.comparisons || []).filter((c) => c.section === section).map((c) => ({
    label: c.label, current: c.current, previous: c.previous, lastYear: c.lastYear,
  }));
}

/** Incident types this month vs. the comparison months, top `limit` types by this month's count. */
export function incidentTypeSeries(metrics, limit = 6) {
  const cur = metrics?.periods?.current?.incidents?.byType || [];
  const prev = new Map((metrics?.periods?.previous?.incidents?.byType || []).map((r) => [r.label, r.count]));
  const year = new Map((metrics?.periods?.lastYear?.incidents?.byType || []).map((r) => [r.label, r.count]));
  const labels = [...cur.map((r) => r.label), ...prev.keys(), ...year.keys()];
  const unique = [...new Set(labels)];
  const curMap = new Map(cur.map((r) => [r.label, r.count]));
  const rows = unique.map((label) => ({ label, current: curMap.get(label) || 0, previous: prev.get(label) || 0, lastYear: year.get(label) || 0 }));
  rows.sort((a, b) => b.current - a.current || b.previous - a.previous || a.label.localeCompare(b.label));
  if (rows.length <= limit) return rows;
  const rest = rows.slice(limit - 1).reduce((o, r) => ({ label: "Other", current: o.current + r.current, previous: o.previous + r.previous, lastYear: o.lastYear + r.lastYear }), { label: "Other", current: 0, previous: 0, lastYear: 0 });
  return [...rows.slice(0, limit - 1), rest];
}

/** Report text as plain paragraphs (blank lines split them). */
export function paragraphs(text) {
  return String(text || "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}

/** The editable fields of a report, for the editor and the save call. */
export function editableDraft(report = {}) {
  return {
    title: report.title || "",
    executiveSummary: report.executiveSummary || "",
    sections: (report.sections || []).map((s) => ({ key: s.key, title: s.title || "", body: s.body || "" })),
    highlights: [...(report.highlights || [])],
    concerns: [...(report.concerns || [])],
  };
}
