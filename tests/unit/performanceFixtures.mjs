/**
 * Realistic NERIS report fixtures for the performance tests (no randomness: a small
 * seeded generator so failures reproduce).
 */
import { DEFAULT_RESPONSE_SETTINGS, incidentRow, normalizeResponseSettings } from "../../functions/lib/parity/performance/index.mjs";

export const settings = normalizeResponseSettings(DEFAULT_RESPONSE_SETTINGS);
export const rotation = { sequence: ["A", "B", "C"], anchorDate: "2026-06-07", anchorShift: "A" };

/** Naive local times read as UTC (the department's zone is UTC in these tests). */
export function parse(value) {
  if (typeof value === "number") return value;
  const s = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return null;
  const ms = Date.parse(s.length === 16 ? `${s}:00Z` : `${s}Z`);
  return Number.isFinite(ms) ? ms : null;
}
export function local(ms) {
  const d = new Date(ms);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours(), dow: d.getUTCDay() };
}
export const ctx = { parse, local, settings, rotation, district: () => null };

/** "YYYY-MM-DDTHH:MM:SS" for a base time plus seconds. */
export function at(base, plusSeconds = 0) {
  return new Date(Date.parse(`${base}Z`) + plusSeconds * 1000).toISOString().slice(0, 19);
}

export function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * One report. times = seconds after call received: { dsp, enr, arr, clr }; units = [{ id, type, station, dsp, enr, arr, clr }].
 */
export function report({ id, start, type = "MEDICAL: ILLNESS: GENERAL_ILLNESS", priority = "Emergency", times = {}, units = [], crew = [], cad = {}, extra = {} }) {
  const tt = (s) => (s === null || s === undefined ? "" : at(start, s));
  return {
    id,
    reportNumber: `R-${id}`,
    incidentDate: start.slice(0, 10),
    status: "submitted",
    modules: { core_mod_incident: { incident_final_type: [type] } },
    workspace: {
      cad: {
        receivedTime: times.rcv === null ? "" : tt(times.rcv ?? 0),
        dispatchTime: tt(times.dsp),
        enrouteTime: tt(times.enr),
        arrivalTime: tt(times.arr),
        clearTime: tt(times.clr),
        priority,
        ...cad,
      },
      units: units.map((u) => ({
        unitId: u.id,
        apparatusType: u.type || "Engine",
        station: u.station || "Station 1",
        dispatchTime: tt(u.dsp),
        enrouteTime: tt(u.enr),
        arrivalTime: tt(u.arr),
        clearTime: tt(u.clr),
      })),
      personnel: crew,
    },
    ...extra,
  };
}

/**
 * A year or so of calls for three stations. Station 2's Engine 2 turns out slower; the
 * dispatch center takes 30-70 s. Returns reports (newest last) ending the day before `end`.
 */
export function department({ days = 200, perDay = 3, end = "2026-12-01T00:00:00", seed = 7 } = {}) {
  const rnd = seeded(seed);
  const reports = [];
  const stations = [
    { st: "Station 1", unit: "E1", turn: [40, 75], travel: [150, 260] },
    { st: "Station 2", unit: "E2", turn: [55, 95], travel: [180, 300] },
    { st: "Station 3", unit: "M3", type: "Medic", turn: [35, 65], travel: [160, 280] },
  ];
  const endMs = Date.parse(`${end}Z`);
  let n = 0;
  for (let d = days; d >= 1; d -= 1) {
    for (let k = 0; k < perDay; k += 1) {
      n += 1;
      const s = stations[n % stations.length];
      const startMs = endMs - d * 86400000 + Math.floor(rnd() * 86400) * 1000;
      const start = new Date(startMs).toISOString().slice(0, 19);
      const r = (lo, hi) => Math.round(lo + rnd() * (hi - lo));
      const dsp = r(30, 70);
      const enr = dsp + r(...s.turn);
      const arr = enr + r(...s.travel);
      const clr = arr + r(900, 3600);
      const fire = n % 10 === 0;
      reports.push(report({
        id: `D${n}`,
        start,
        type: fire ? "FIRE: STRUCTURE_FIRE: RESIDENTIAL_SINGLE" : "MEDICAL: ILLNESS: GENERAL_ILLNESS",
        times: { dsp, enr, arr, clr },
        units: [{ id: s.unit, type: s.type || "Engine", station: s.st, dsp, enr, arr, clr }],
        crew: [{ personnelId: `P-${s.unit}`, name: `Crew ${s.unit}`, unitId: s.unit, role: "Firefighter" }],
      }));
    }
  }
  return reports;
}

export const rowsOf = (reports) => reports.map((r) => incidentRow(r, ctx)).filter(Boolean).sort((a, b) => a.at - b.at);
