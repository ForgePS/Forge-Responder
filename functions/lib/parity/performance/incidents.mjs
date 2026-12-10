/**
 * NERIS report -> response-performance row (pure).
 *
 * A row keeps only what performance reporting needs: when each step happened, the
 * segment times between them, the units and their own times, the crew (for "My Incident
 * Responses"), and every timestamp problem found on the way. Nothing is guessed:
 *   - a segment is measured only when both of its times were recorded (the same rule as
 *     src/lib/neris/analytics.js), never back-filled from another step;
 *   - an end before its start, a step longer than the limit, or two steps with the very
 *     same time to the second (a copied time) is a problem, not a measurement.
 *
 * ctx = {
 *   parse(value) -> epoch ms | null     (wall-clock values read in the department's zone)
 *   local(ms) -> { date: "YYYY-MM-DD", hour, dow }
 *   settings                            (normalizeResponseSettings)
 *   rotation: { sequence, anchorDate, anchorShift } | null
 *   district(report) -> { id, name } | null
 * }
 */
import { safePattern } from "./settings.mjs";

const text = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));

export const SEGMENTS = Object.freeze({
  alarm: { label: "Alarm processing", from: "rcv", to: "dsp", fromLabel: "Call received", toLabel: "Dispatched" },
  turnout: { label: "Turnout", from: "dsp", to: "enr", fromLabel: "Dispatched", toLabel: "En route" },
  travel: { label: "Travel", from: "enr", to: "arr", fromLabel: "En route", toLabel: "On scene" },
  response: { label: "Dispatch to arrival", from: "dsp", to: "arr", fromLabel: "Dispatched", toLabel: "On scene" },
  total: { label: "Call to arrival", from: "rcv", to: "arr", fromLabel: "Call received", toLabel: "On scene" },
  scene: { label: "Time on scene", from: "arr", to: "clr", fromLabel: "On scene", toLabel: "Cleared" },
});
export const RESPONSE_SEGMENTS = ["alarm", "turnout", "travel", "response", "total"];
export const TIME_LABELS = { rcv: "Call received", dsp: "Dispatched", enr: "En route", arr: "On scene", clr: "Cleared" };

const CATEGORIES = {
  FIRE: "Fire",
  MEDICAL: "Medical",
  RESCUE: "Rescue",
  HAZSIT: "Hazardous condition",
  PUBSERV: "Public service",
  NOEMERG: "No emergency",
  LAWENFORCE: "Law enforcement",
};

/** Flatten NERIS multi-values (arrays, nested arrays, {v0} tuples) to non-empty strings. */
export function asList(value) {
  if (value === null || value === undefined || value === "") return [];
  if (Array.isArray(value)) return value.flatMap(asList);
  if (typeof value === "object") return "v0" in value ? asList(value.v0) : [];
  return [String(value)];
}

/** The report's main NERIS type code ("FIRE: STRUCTURE_FIRE: ...") or its free-text summary. */
export function typeCode(report = {}) {
  const core = report.modules?.core_mod_incident || {};
  return text(asList(core.incident_final_type)[0] || asList(core.incident_initial_type)[0] || report.incidentTypeSummary, 160);
}

export function categoryOf(code = "") {
  const prefix = String(code).split(/\s*(?::|\|\|)\s*/)[0].trim().toUpperCase();
  return CATEGORIES[prefix] || (code ? "Other" : "Not recorded");
}

/** Has seconds ("…T14:02:37") or is an exact epoch: a copied time can be told from a short one. */
function precise(raw) {
  if (typeof raw === "number") return true;
  return /T\d{2}:\d{2}:\d{2}/.test(String(raw || ""));
}

function pickTime(ctx, raws) {
  for (const raw of raws) {
    if (raw === null || raw === undefined || raw === "") continue;
    const ms = ctx.parse(raw);
    if (ms !== null && ms !== undefined && Number.isFinite(ms)) return { ms, precise: precise(raw) };
  }
  return null;
}

function unitTime(ctx, units, field, mode = "earliest") {
  let best = null;
  for (const unit of units) {
    const t = pickTime(ctx, [unit?.[field]]);
    if (!t) continue;
    if (!best || (mode === "earliest" ? t.ms < best.ms : t.ms > best.ms)) best = t;
  }
  return best;
}

/**
 * Seconds between two recorded times, with the problem found (if any).
 * zeroIsCopy: two times identical to the second mean one was copied from the other.
 */
export function measure(a, b, { max = Infinity, zeroIsCopy = true } = {}) {
  if (!a || !b) return { seconds: null, problem: null };
  const seconds = Math.round((b.ms - a.ms) / 1000);
  if (seconds < 0) return { seconds: null, problem: "order" };
  if (seconds === 0 && zeroIsCopy && a.precise && b.precise) return { seconds: null, problem: "zero" };
  if (seconds > max) return { seconds: null, problem: "too-long" };
  return { seconds, problem: null };
}

/** The shift on duty: the department's rotation, counted from its anchor day (calls before shift change belong to the day before). */
export function shiftFor(localDate, hour, rotation, changeHour = 7) {
  const sequence = Array.isArray(rotation?.sequence) ? rotation.sequence.filter(Boolean) : [];
  if (!sequence.length || !/^\d{4}-\d{2}-\d{2}$/.test(String(localDate || "")) || !/^\d{4}-\d{2}-\d{2}$/.test(String(rotation?.anchorDate || ""))) return "";
  const day = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86400000;
  let offset = day(localDate) - day(rotation.anchorDate);
  if (Number.isFinite(hour) && hour < changeHour) offset -= 1;
  const anchorIndex = Math.max(0, sequence.indexOf(rotation.anchorShift));
  const index = (((anchorIndex + offset) % sequence.length) + sequence.length) % sequence.length;
  return sequence[index];
}

/** Monday of the week containing a YYYY-MM-DD date. */
export function weekStart(localDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(localDate || ""))) return "";
  const d = new Date(`${localDate}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - dow * 86400000).toISOString().slice(0, 10);
}

function priorityOf(raw, settings) {
  const p = text(raw, 60).toLowerCase();
  if (!p) return "";
  if (settings.highPriority.some((word) => p.includes(word))) return "high";
  if (/routine|low|non|cold|alpha|omega/.test(p)) return "low";
  return "normal";
}

function staffFor(unit, crewCount, settings) {
  if (crewCount > 0) return crewCount;
  const type = `${text(unit.apparatusType)} ${text(unit.unitId)}`;
  for (const rule of settings.staffing) {
    if (safePattern(rule.match)?.test(type)) return rule.staff;
  }
  return settings.defaultStaff;
}

function isVoided(report) {
  return report.voided === true
    || ["voided", "void", "deleted"].includes(text(report.status).toLowerCase())
    || ["deleted", "voided"].includes(text(report.lifecycleStatus).toLowerCase());
}

/**
 * @returns {object|null} the row, or null for a voided report or one with no usable time at all
 */
export function incidentRow(report, ctx) {
  if (!report || typeof report !== "object" || !text(report.id) || isVoided(report)) return null;
  const settings = ctx.settings;
  const max = settings.anomalies.maxSegmentSeconds;
  const cad = report.workspace?.cad || {};
  const units = (Array.isArray(report.workspace?.units) ? report.workspace.units : []).filter((u) => u && typeof u === "object");
  const core = report.modules?.core_mod_incident || {};

  const t = {
    rcv: pickTime(ctx, [cad.receivedTime, cad.callReceivedTime, cad.psapAnswerTime]),
    dsp: pickTime(ctx, [cad.dispatchTime]) || unitTime(ctx, units, "dispatchTime"),
    enr: pickTime(ctx, [cad.enrouteTime, cad.unitEnrouteTime]) || unitTime(ctx, units, "enrouteTime"),
    arr: pickTime(ctx, [cad.arrivalTime, cad.onSceneTime]) || unitTime(ctx, units, "arrivalTime"),
    clr: pickTime(ctx, [cad.clearTime]) || unitTime(ctx, units, "clearTime", "latest"),
  };
  const anchor = t.rcv || t.dsp || t.enr || t.arr;
  if (!anchor) return null;
  const local = ctx.local(anchor.ms);
  const code = typeCode(report);
  const category = categoryOf(code);
  const cancelled = asList(core.incident_noaction).length > 0;
  const structure = /STRUCTURE_FIRE/.test(code);

  const problems = [];
  const seg = {};
  // A composite segment (dispatch to arrival, call to arrival) repeats its parts' problems;
  // it is reported only when none of its parts already was (e.g. no en-route time recorded).
  const PARTS = { response: ["turnout", "travel"], total: ["alarm", "turnout", "travel", "response"] };
  for (const [key, def] of Object.entries(SEGMENTS)) {
    const m = measure(t[def.from], t[def.to], {
      max: key === "scene" ? settings.anomalies.maxSceneSeconds : max,
      zeroIsCopy: key !== "scene" && key !== "response" && key !== "total",
    });
    seg[key] = m.seconds;
    if (!m.problem) continue;
    if (PARTS[key] && problems.some((p) => !p.unit && PARTS[key].includes(p.segment))) continue;
    problems.push({ code: m.problem, segment: key });
  }
  // A time on a different day from the incident date is usually a typo in the date.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text(report.incidentDate))) {
    const diffDays = Math.abs(Date.parse(`${local.date}T00:00:00Z`) - Date.parse(`${report.incidentDate}T00:00:00Z`)) / 86400000;
    if (diffDays > 1) problems.push({ code: "date", segment: "", detail: `${local.date} vs incident date ${report.incidentDate}` });
  }
  const missing = Object.keys(TIME_LABELS).filter((key) => !t[key] && !(cancelled && (key === "arr")));

  // Crew: listed on the report (workspace.personnel), with the unit they rode.
  const crewList = (Array.isArray(report.workspace?.personnel) ? report.workspace.personnel : []).filter((p) => p && typeof p === "object");
  const crew = crewList
    .map((p) => ({ p: text(p.personnelId || p.personId || p.id, 120), n: text(p.name, 120), u: text(p.unitId, 60), r: text(p.role, 60) }))
    .filter((p) => p.p || p.n)
    .slice(0, 80);
  const crewByUnit = new Map();
  for (const p of crew) if (p.u) crewByUnit.set(p.u, (crewByUnit.get(p.u) || 0) + 1);

  const firstDispatch = t.dsp?.ms ?? null;
  const engineRe = safePattern(settings.engineTypes);
  const unitRows = units.slice(0, 40).map((unit) => {
    const ut = {
      dsp: pickTime(ctx, [unit.dispatchTime]),
      enr: pickTime(ctx, [unit.enrouteTime]),
      arr: pickTime(ctx, [unit.arrivalTime]),
      clr: pickTime(ctx, [unit.clearTime]),
    };
    const id = text(unit.unitId, 60) || "Unit";
    const useg = {};
    for (const key of ["turnout", "travel", "response"]) {
      const def = SEGMENTS[key];
      const m = measure(ut[def.from], ut[def.to], { max, zeroIsCopy: key !== "response" });
      useg[key] = m.seconds;
      if (m.problem && key !== "response") problems.push({ code: m.problem, segment: key, unit: id });
    }
    const type = text(unit.apparatusType, 60);
    const initial = ut.dsp && firstDispatch !== null ? ut.dsp.ms - firstDispatch <= settings.initialAssignmentMinutes * 60000 : !ut.dsp;
    return {
      u: id,
      type,
      st: text(unit.station, 60),
      engine: Boolean(engineRe?.test(`${type} ${id}`)),
      initial,
      staff: staffFor(unit, crewByUnit.get(id) || 0, settings),
      seg: useg,
      enr: ut.enr?.ms ?? null,
      arr: ut.arr?.ms ?? null,
    };
  });

  const arrived = unitRows.filter((u) => u.arr !== null).sort((a, b) => a.arr - b.arr);
  const first = arrived[0] || null;
  const firstEngine = arrived.find((u) => u.engine) || null;
  const station = first?.st || unitRows.find((u) => u.st)?.st || "";

  // Initial assignment: first unit en route to the last initial unit on scene.
  const initialArrived = arrived.filter((u) => u.initial);
  const firstEnroute = Math.min(...[t.enr?.ms, ...unitRows.map((u) => u.enr)].filter((v) => Number.isFinite(v)));
  let erfTravel = null;
  if (initialArrived.length && Number.isFinite(firstEnroute)) {
    const s = Math.round((initialArrived[initialArrived.length - 1].arr - firstEnroute) / 1000);
    erfTravel = s >= 0 && s <= max ? s : null;
  }
  // Staff on scene over time: { s: seconds after dispatch, n: cumulative staff } (objects: Firestore has no nested arrays).
  const arrivals = [];
  if (firstDispatch !== null) {
    let staff = 0;
    for (const u of arrived) {
      staff += u.staff;
      const s = Math.round((u.arr - firstDispatch) / 1000);
      if (s >= 0 && s <= max) arrivals.push({ s, n: staff });
    }
  }

  const district = ctx.district ? ctx.district(report) : null;
  const zones = settings.nfpa1720;
  const zone = (district?.id && zones.districtZones[district.id]) || zones.defaultZone;
  const shift = shiftFor(local.date, local.hour, ctx.rotation, settings.shiftChangeHour);
  const alarmLevel = Number(cad.alarmLevel);

  return {
    id: text(report.id, 160),
    no: text(report.reportNumber || cad.incidentNumber || cad.cadCallNumber, 60),
    date: local.date,
    month: local.date.slice(0, 7),
    week: weekStart(local.date),
    hour: local.hour,
    dow: local.dow,
    at: anchor.ms,
    type: code,
    cat: category,
    ems: category === "Medical",
    structure,
    priority: priorityOf(cad.priority, settings),
    cancelled,
    aid: text(asList(core.incident_aid_direction)[0], 20),
    alarm: Number.isFinite(alarmLevel) && alarmLevel > 0 ? alarmLevel : 1,
    station,
    stations: [...new Set(unitRows.map((u) => u.st).filter(Boolean))],
    district: district?.id || "",
    districtName: district?.name || "",
    zone,
    shift,
    precise: Boolean(t.dsp?.precise && (t.rcv ? t.rcv.precise : true)),
    t: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v ? v.ms : null])),
    seg,
    first: first ? { u: first.u, st: first.st, type: first.type } : null,
    engine: firstEngine ? { u: firstEngine.u, travel: firstEngine.seg.travel, response: firstEngine.seg.response } : null,
    erfTravel,
    arrivals,
    units: unitRows.map(({ u, type, st, engine, initial, staff, seg: s, arr }) => ({ u, type, st, engine, initial, staff, seg: s, arrived: arr !== null })),
    crew,
    staff: crew.length,
    problems,
    missing,
  };
}

/** Seconds from dispatch until at least `staff` people were on scene (null when never reached). */
export function secondsToStaff(row, staff) {
  for (const a of row.arrivals || []) if (a.n >= staff) return a.s;
  return null;
}
