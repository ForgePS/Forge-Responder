/**
 * CFAI Standards of Cover tables (pure): baseline (what the department did, 90th
 * percentile) against benchmark (its target), by program and risk category, in the
 * layout CFAI accreditation exhibits use; plus distribution (first-due travel by station),
 * concentration (effective response force travel by district) and call volume.
 */
import { groupBy, percentile } from "./stats.mjs";
import { safePattern, CFAI_PROGRAMS, CFAI_RISKS } from "./settings.mjs";
import { secondsToStaff } from "./incidents.mjs";

export const CFAI_METRICS = Object.freeze([
  { key: "alarm", label: "Alarm handling", detail: "Call received to dispatch" },
  { key: "turnout", label: "Turnout time", detail: "1st unit: dispatch to en route" },
  { key: "travelFirst", label: "Travel time, 1st unit (distribution)", detail: "En route to 1st unit on scene" },
  { key: "travelErf", label: "Travel time, ERF (concentration)", detail: "1st unit en route to the initial assignment on scene" },
  { key: "totalFirst", label: "Total response time, 1st unit", detail: "Call received to 1st unit on scene" },
  { key: "totalErf", label: "Total response time, ERF", detail: "Call received to the effective response force assembled" },
]);

/** { program, risk } for a row: the first matching rule. */
export function classifyRisk(row, accreditation) {
  for (const rule of accreditation.cfai.riskRules) {
    if (rule.minAlarm && (row.alarm || 1) < rule.minAlarm) continue;
    if (safePattern(rule.match)?.test(row.type || "")) return { program: rule.program, risk: rule.risk };
  }
  return { program: "Other", risk: "Low" };
}

/** The six measured values for one incident (seconds or null). */
export function cfaiValues(row, risk, accreditation) {
  const staff = accreditation.cfai.benchmarks[risk]?.erfStaff || 1;
  const toStaff = secondsToStaff(row, staff);
  const alarm = row.seg?.alarm ?? null;
  return {
    alarm,
    turnout: row.seg?.turnout ?? null,
    travelFirst: row.seg?.travel ?? null,
    travelErf: row.erfTravel ?? null,
    totalFirst: row.seg?.total ?? null,
    totalErf: alarm !== null && toStaff !== null ? alarm + toStaff : null,
  };
}

export function cfaiBenchmarks(program, risk, accreditation) {
  const b = accreditation.cfai.benchmarks[risk] || accreditation.cfai.benchmarks.Low;
  const turnout = program === "EMS" ? b.turnoutEms : b.turnoutFire;
  return {
    alarm: b.alarm,
    turnout,
    travelFirst: b.travelFirst,
    travelErf: b.travelErf,
    totalFirst: b.alarm + turnout + b.travelFirst,
    totalErf: b.alarm + turnout + b.travelErf,
    erfStaff: b.erfStaff,
  };
}

const cell = (values) => {
  const list = values.filter((v) => v !== null && v !== undefined);
  return { value: percentile(list, 90), n: list.length };
};

/**
 * @param {object[]} rows response-performance rows (cancelled calls are left out)
 * @param {object} accreditation normalizeAccreditationSettings()
 * @param {{ years?: string[] }} options years shown as columns (default: every year in the rows)
 */
export function standardsOfCover(rows = [], accreditation, { years } = {}) {
  const live = rows.filter((r) => !r.cancelled);
  const classified = live.map((row) => ({ row, ...classifyRisk(row, accreditation) }));
  const yearList = years || [...new Set(live.map((r) => r.date.slice(0, 4)))].sort();
  const tables = [];
  for (const program of CFAI_PROGRAMS) {
    for (const risk of CFAI_RISKS) {
      const list = classified.filter((c) => c.program === program && c.risk === risk);
      if (!list.length) continue;
      const bench = cfaiBenchmarks(program, risk, accreditation);
      const values = list.map((c) => ({ year: c.row.date.slice(0, 4), v: cfaiValues(c.row, risk, accreditation) }));
      tables.push({
        program,
        risk,
        incidents: list.length,
        erfStaff: bench.erfStaff,
        metrics: CFAI_METRICS.map((m) => {
          const overall = cell(values.map((x) => x.v[m.key]));
          return {
            ...m,
            benchmark: bench[m.key],
            overall,
            meets: overall.value === null ? null : overall.value <= bench[m.key],
            years: Object.fromEntries(yearList.map((year) => [year, cell(values.filter((x) => x.year === year).map((x) => x.v[m.key]))])),
          };
        }),
      });
    }
  }

  const distribution = [...groupBy(live, (r) => r.first?.st || r.station || "", "No station").entries()]
    .map(([station, list]) => ({ station, incidents: list.length, ...cell(list.map((r) => r.seg?.travel)), first: cell(list.map((r) => r.seg?.total)) }))
    .sort((a, b) => b.incidents - a.incidents);
  const concentration = [...groupBy(live, (r) => r.districtName || r.district || "", "No district").entries()]
    .map(([district, list]) => ({ district, incidents: list.length, ...cell(list.map((r) => r.erfTravel)) }))
    .sort((a, b) => b.incidents - a.incidents);
  const volume = [];
  for (const program of CFAI_PROGRAMS) {
    for (const risk of CFAI_RISKS) {
      const list = classified.filter((c) => c.program === program && c.risk === risk);
      if (!list.length) continue;
      volume.push({ program, risk, total: list.length, years: Object.fromEntries(yearList.map((y) => [y, list.filter((c) => c.row.date.startsWith(y)).length])) });
    }
  }
  return { years: yearList, tables, distribution, concentration, volume, incidents: live.length };
}
