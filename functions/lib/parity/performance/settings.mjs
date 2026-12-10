/**
 * Benchmarks and settings for response performance, ISO and CFAI reporting (pure).
 *
 * Every number a department is measured against lives here with its default, and every
 * one can be changed per department (responsePerfSettings/main, accreditationSettings/main).
 * normalize*() never throws: unknown keys are dropped and bad numbers fall back to the default.
 */

// ---------------------------------------------------------------- response performance

/** NFPA 1710 (2020 edition) defaults. seconds = the limit; percentile = share of incidents that must meet it. */
export const NFPA1710_DEFAULTS = Object.freeze({
  alarmHandling: { seconds: 64, percentile: 90, label: "Alarm processing", detail: "Call received to dispatch" },
  alarmHandlingExtended: { seconds: 106, percentile: 95, label: "Alarm processing (95%)", detail: "Call received to dispatch" },
  turnoutEms: { seconds: 60, percentile: 90, label: "Turnout, EMS calls", detail: "Dispatch to en route" },
  turnoutFire: { seconds: 80, percentile: 90, label: "Turnout, fire and special operations", detail: "Dispatch to en route" },
  firstEngineTravel: { seconds: 240, percentile: 90, label: "First engine travel", detail: "En route to first engine on scene" },
  fullAlarmTravel: { seconds: 480, percentile: 90, label: "Full first alarm travel", detail: "First unit en route to last unit of the initial assignment on scene (structure fires)" },
});

/** NFPA 1720 (2020 edition) demand zones. minutes null = depends on travel distance (remote). */
export const NFPA1720_ZONES = Object.freeze({
  urban: { label: "Urban (more than 1,000 people per sq mi)", staff: 15, minutes: 9, percentile: 90 },
  suburban: { label: "Suburban (500 to 1,000 people per sq mi)", staff: 10, minutes: 10, percentile: 80 },
  rural: { label: "Rural (fewer than 500 people per sq mi)", staff: 6, minutes: 14, percentile: 80 },
  remote: { label: "Remote (travel distance of 8 miles or more)", staff: 4, minutes: null, percentile: 90 },
});
export const ZONE_KEYS = Object.keys(NFPA1720_ZONES);

export const DEFAULT_RESPONSE_SETTINGS = Object.freeze({
  /** "1710" (career), "1720" (volunteer/combination) or "both". */
  standard: "1710",
  nfpa1710: NFPA1710_DEFAULTS,
  nfpa1720: { zones: NFPA1720_ZONES, defaultZone: "suburban", districtZones: {} },
  /** Staff counted for a unit when the report lists no crew for it (first match on the apparatus type). */
  staffing: [
    { match: "engine|pumper|quint", staff: 3 },
    { match: "ladder|truck|aerial|tower", staff: 3 },
    { match: "rescue|squad", staff: 3 },
    { match: "medic|ambulance|ems", staff: 2 },
    { match: "battalion|chief|command", staff: 1 },
  ],
  defaultStaff: 2,
  engineTypes: "engine|pumper|quint",
  /** Units dispatched within this many minutes of the first dispatch are the initial (first alarm) assignment. */
  initialAssignmentMinutes: 2,
  /** CAD priorities treated as high-priority (lowercase words; partial match). */
  highPriority: ["emergency", "high", "hot", "priority 1", "p1", "echo", "delta", "charlie"],
  /** Local hour the shift changes; calls before it belong to the previous day's shift. */
  shiftChangeHour: 7,
  anomalies: {
    /** |robust z| at or above this flags a time as unusual. */
    zThreshold: 3.5,
    /** Fewest comparable times before a time is judged. */
    minSamples: 20,
    /** Days of history the department's own distribution is built from. */
    baselineDays: 365,
    /** Only incidents from the last this-many days are flagged. */
    flagDays: 120,
    /** A response segment longer than this is treated as a wrong time, not a slow response. */
    maxSegmentSeconds: 7200,
    /** Time on scene longer than this is treated as a wrong time. */
    maxSceneSeconds: 86400,
    /** Recent weeks compared with the weeks before them for drift. */
    driftWeeks: 8,
    driftMinSamples: 10,
    driftMinSeconds: 15,
    driftMinPercent: 20,
    /** A missing time is only flagged when the department records it on at least this share of incidents. */
    missingFlagShare: 60,
  },
});

const num = (value, fallback, { min = -Infinity, max = Infinity, integer = false } = {}) => {
  const n = Number(value);
  if (value === "" || value === null || value === undefined || !Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  return integer ? Math.round(clamped) : clamped;
};
const str = (value, max = 200) => (value === null || value === undefined ? "" : String(value).trim().slice(0, max));

/** A safe case-insensitive regular expression from a department's "a|b|c" text, or null. */
export function safePattern(source) {
  const text = str(source, 300);
  if (!text) return null;
  try {
    return new RegExp(text, "i");
  } catch {
    const escaped = text.split("|").map((p) => p.trim()).filter(Boolean).map((p) => p.replace(/[.*+?^${}()[\]\\]/g, "\\$&"));
    return escaped.length ? new RegExp(escaped.join("|"), "i") : null;
  }
}

function benchmark(raw = {}, base) {
  return {
    ...base,
    seconds: num(raw?.seconds, base.seconds, { min: 1, max: 7200, integer: true }),
    percentile: num(raw?.percentile, base.percentile, { min: 50, max: 100, integer: true }),
  };
}

export function normalizeResponseSettings(raw = {}) {
  const d = DEFAULT_RESPONSE_SETTINGS;
  const r = raw && typeof raw === "object" ? raw : {};
  const nfpa1710 = Object.fromEntries(Object.entries(d.nfpa1710).map(([key, base]) => [key, benchmark(r.nfpa1710?.[key], base)]));
  const zones = Object.fromEntries(ZONE_KEYS.map((key) => {
    const base = d.nfpa1720.zones[key];
    const z = r.nfpa1720?.zones?.[key] || {};
    return [key, {
      ...base,
      staff: num(z.staff, base.staff, { min: 1, max: 100, integer: true }),
      minutes: base.minutes === null && (z.minutes === undefined || z.minutes === null || z.minutes === "") ? null : num(z.minutes, base.minutes ?? 20, { min: 1, max: 120 }),
      percentile: num(z.percentile, base.percentile, { min: 50, max: 100, integer: true }),
    }];
  }));
  const districtZones = {};
  for (const [id, zone] of Object.entries(r.nfpa1720?.districtZones || {})) {
    if (ZONE_KEYS.includes(zone) && str(id, 120)) districtZones[str(id, 120)] = zone;
  }
  const staffing = (Array.isArray(r.staffing) ? r.staffing : d.staffing)
    .map((s) => ({ match: str(s?.match, 120), staff: num(s?.staff, 0, { min: 0, max: 50, integer: true }) }))
    .filter((s) => s.match && safePattern(s.match))
    .slice(0, 20);
  const highPriority = (Array.isArray(r.highPriority) ? r.highPriority : d.highPriority)
    .map((p) => str(p, 40).toLowerCase()).filter(Boolean).slice(0, 30);
  const a = r.anomalies || {};
  const da = d.anomalies;
  return {
    standard: ["1710", "1720", "both"].includes(r.standard) ? r.standard : d.standard,
    nfpa1710,
    nfpa1720: { zones, defaultZone: ZONE_KEYS.includes(r.nfpa1720?.defaultZone) ? r.nfpa1720.defaultZone : d.nfpa1720.defaultZone, districtZones },
    staffing,
    defaultStaff: num(r.defaultStaff, d.defaultStaff, { min: 0, max: 20, integer: true }),
    engineTypes: safePattern(r.engineTypes) ? str(r.engineTypes, 120) : d.engineTypes,
    initialAssignmentMinutes: num(r.initialAssignmentMinutes, d.initialAssignmentMinutes, { min: 0, max: 30 }),
    highPriority,
    shiftChangeHour: num(r.shiftChangeHour, d.shiftChangeHour, { min: 0, max: 23, integer: true }),
    anomalies: {
      zThreshold: num(a.zThreshold, da.zThreshold, { min: 2, max: 10 }),
      minSamples: num(a.minSamples, da.minSamples, { min: 5, max: 500, integer: true }),
      baselineDays: num(a.baselineDays, da.baselineDays, { min: 30, max: 1095, integer: true }),
      flagDays: num(a.flagDays, da.flagDays, { min: 7, max: 730, integer: true }),
      maxSegmentSeconds: num(a.maxSegmentSeconds, da.maxSegmentSeconds, { min: 600, max: 86400, integer: true }),
      maxSceneSeconds: num(a.maxSceneSeconds, da.maxSceneSeconds, { min: 3600, max: 172800, integer: true }),
      driftWeeks: num(a.driftWeeks, da.driftWeeks, { min: 2, max: 26, integer: true }),
      driftMinSamples: num(a.driftMinSamples, da.driftMinSamples, { min: 3, max: 200, integer: true }),
      driftMinSeconds: num(a.driftMinSeconds, da.driftMinSeconds, { min: 1, max: 600, integer: true }),
      driftMinPercent: num(a.driftMinPercent, da.driftMinPercent, { min: 1, max: 500 }),
      missingFlagShare: num(a.missingFlagShare, da.missingFlagShare, { min: 0, max: 100 }),
    },
  };
}

// ---------------------------------------------------------------- accreditation (ISO and CFAI)

/**
 * ISO Fire Suppression Rating Schedule, item 581 (Credit for Training). Hours are the
 * schedule's targets; points are the most each item can earn out of the 9 training points
 * (scaled from 100). Facilities points here cover use of the facility only; what ISO credits
 * for owning a tower, burn building or drill ground is entered by the department.
 */
export const ISO_CATEGORIES = Object.freeze([
  { key: "company", label: "Company training", hours: 192, per: "member per year (16 a month)", points: 25 },
  { key: "facilities", label: "Training facility use", hours: 18, per: "member per year", points: 35 },
  { key: "officer", label: "Officer training", hours: 12, per: "officer per year", points: 12 },
  { key: "driver", label: "Driver/operator training", hours: 12, per: "driver/operator per year", points: 10 },
  { key: "hazmat", label: "Hazardous materials training", hours: 6, per: "member per year", points: 1 },
  { key: "recruit", label: "Recruit training", hours: 240, per: "new member (first year)", points: 5 },
]);
export const ISO_PREFIRE_POINTS = 12;

export const CFAI_RISKS = Object.freeze(["Low", "Moderate", "High", "Maximum"]);
export const CFAI_PROGRAMS = Object.freeze(["Fire suppression", "EMS", "Technical rescue", "Hazardous materials", "Other"]);

/** First matching rule decides an incident's program and risk category. `match` is tested against the NERIS type code. */
export const DEFAULT_RISK_RULES = Object.freeze([
  { match: "^FIRE: STRUCTURE_FIRE", minAlarm: 2, program: "Fire suppression", risk: "High" },
  { match: "^FIRE: STRUCTURE_FIRE: CONFINED", program: "Fire suppression", risk: "Low" },
  { match: "^FIRE: STRUCTURE_FIRE", program: "Fire suppression", risk: "Moderate" },
  { match: "^FIRE", program: "Fire suppression", risk: "Low" },
  { match: "^MEDICAL: .*(CARDIAC_ARREST|CARDIAC_RESPIRATORY_ARREST)", program: "EMS", risk: "High" },
  { match: "^MEDICAL", program: "EMS", risk: "Moderate" },
  { match: "^RESCUE: TRANSPORTATION", program: "Technical rescue", risk: "Moderate" },
  { match: "^RESCUE", program: "Technical rescue", risk: "Moderate" },
  { match: "^HAZSIT: HAZARDOUS_MATERIALS", program: "Hazardous materials", risk: "Moderate" },
  { match: "^HAZSIT", program: "Hazardous materials", risk: "Low" },
  { match: ".", program: "Other", risk: "Low" },
]);

/** Benchmarks (seconds, at the 90th percentile) and effective response force staffing by risk category. */
export const DEFAULT_CFAI_BENCHMARKS = Object.freeze({
  Low: { alarm: 64, turnoutFire: 80, turnoutEms: 60, travelFirst: 240, travelErf: 240, erfStaff: 4 },
  Moderate: { alarm: 64, turnoutFire: 80, turnoutEms: 60, travelFirst: 240, travelErf: 480, erfStaff: 15 },
  High: { alarm: 64, turnoutFire: 80, turnoutEms: 60, travelFirst: 240, travelErf: 480, erfStaff: 28 },
  Maximum: { alarm: 64, turnoutFire: 80, turnoutEms: 60, travelFirst: 240, travelErf: 610, erfStaff: 43 },
});

export const DEFAULT_ACCREDITATION_SETTINGS = Object.freeze({
  iso: {
    targets: Object.fromEntries(ISO_CATEGORIES.map((c) => [c.key, c.hours])),
    points: Object.fromEntries(ISO_CATEGORIES.map((c) => [c.key, c.points])),
    companyMonthlyHours: 16,
    officerRanks: "captain|lieutenant|chief|officer|commander",
    driverRanks: "engineer|driver|operator|chauffeur|apparatus",
    facilityWords: "training center|training ground|drill ground|drill tower|training tower|burn building|burn tower|academy|training facility|training site",
    /** Disciplines that don't count toward company training (ISO credits fire training). */
    companyExcludes: ["EMS", "Prevention"],
    /** Personnel ranks or positions left out of the ISO roster (administrative staff). */
    excludeRanks: "civilian|administrative|admin|secretary|clerk",
  },
  cfai: { riskRules: DEFAULT_RISK_RULES, benchmarks: DEFAULT_CFAI_BENCHMARKS },
});

export function normalizeAccreditationSettings(raw = {}) {
  const d = DEFAULT_ACCREDITATION_SETTINGS;
  const r = raw && typeof raw === "object" ? raw : {};
  const iso = r.iso || {};
  const targets = Object.fromEntries(ISO_CATEGORIES.map((c) => [c.key, num(iso.targets?.[c.key], c.hours, { min: 0, max: 2000 })]));
  const points = Object.fromEntries(ISO_CATEGORIES.map((c) => [c.key, num(iso.points?.[c.key], c.points, { min: 0, max: 100 })]));
  const pattern = (value, fallback) => (safePattern(value) ? str(value, 300) : fallback);
  const rules = (Array.isArray(r.cfai?.riskRules) && r.cfai.riskRules.length ? r.cfai.riskRules : d.cfai.riskRules)
    .map((rule) => ({
      match: str(rule?.match, 160),
      ...(Number(rule?.minAlarm) > 0 ? { minAlarm: num(rule.minAlarm, 1, { min: 1, max: 10, integer: true }) } : {}),
      program: CFAI_PROGRAMS.includes(rule?.program) ? rule.program : "Other",
      risk: CFAI_RISKS.includes(rule?.risk) ? rule.risk : "Low",
    }))
    .filter((rule) => rule.match && safePattern(rule.match))
    .slice(0, 40);
  const benchmarks = Object.fromEntries(CFAI_RISKS.map((risk) => {
    const base = d.cfai.benchmarks[risk];
    const b = r.cfai?.benchmarks?.[risk] || {};
    return [risk, Object.fromEntries(Object.entries(base).map(([key, value]) => [key, num(b[key], value, { min: 0, max: 7200, integer: true })]))];
  }));
  return {
    iso: {
      targets,
      points,
      companyMonthlyHours: num(iso.companyMonthlyHours, d.iso.companyMonthlyHours, { min: 0, max: 200 }),
      officerRanks: pattern(iso.officerRanks, d.iso.officerRanks),
      driverRanks: pattern(iso.driverRanks, d.iso.driverRanks),
      facilityWords: pattern(iso.facilityWords, d.iso.facilityWords),
      companyExcludes: (Array.isArray(iso.companyExcludes) ? iso.companyExcludes : d.iso.companyExcludes).map((v) => str(v, 60)).filter(Boolean).slice(0, 20),
      excludeRanks: iso.excludeRanks === "" ? "" : pattern(iso.excludeRanks, d.iso.excludeRanks),
    },
    cfai: { riskRules: rules.length ? rules : d.cfai.riskRules.map((x) => ({ ...x })), benchmarks },
  };
}
