/**
 * Portal My Training: the member's own credited training hours (this year, last 12
 * months, last year, by ISO category). Loaded through performanceMyTrainingHours because
 * members can't read the department's training records directly. Shows nothing when the
 * training module is off or the sign-in isn't linked to a personnel record.
 */
import { useEffect, useState } from "react";
import { ISO_CATEGORIES } from "../../lib/performance/index.js";
import { loadMyTrainingHours } from "../../lib/performance/performanceService.js";
import { useTenant } from "../../context/TenantContext.jsx";
import { MetricCard } from "./PerfUi.jsx";
import "../../styles/performance.css";

const h = (v) => `${Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 1 })} h`;

export default function MyTrainingHours() {
  const { departmentId } = useTenant();
  const [data, setData] = useState(null);
  useEffect(() => {
    if (!departmentId) return undefined;
    let live = true;
    loadMyTrainingHours(departmentId).then((res) => live && setData(res)).catch(() => live && setData(null));
    return () => { live = false; };
  }, [departmentId]);
  if (!data?.linked) return null;
  const year = String(data.today || "").slice(0, 4);
  const categories = ISO_CATEGORIES.filter((c) => c.key !== "recruit" && data.byCategory?.[c.key]);
  return (
    <div className="perf-metrics" aria-label="My training hours">
      <MetricCard label={`Hours in ${year}`} value={h(data.thisYear)} sub={data.pending ? `${h(data.pending)} waiting for approval` : "Approved records"} />
      <MetricCard label="Last 12 months" value={h(data.last12Months)} />
      <MetricCard label={`Hours in ${Number(year) - 1}`} value={h(data.lastYear)} />
      {categories.length ? (
        <MetricCard label={`ISO company training, ${year}`} value={h(data.byCategory.company)} sub={categories.filter((c) => c.key !== "company").map((c) => `${c.label}: ${h(data.byCategory[c.key])}`).join(" · ")} />
      ) : null}
    </div>
  );
}
