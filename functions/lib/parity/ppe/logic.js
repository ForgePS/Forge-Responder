/**
 * PPE & SCBA rules with no Firestore access (NFPA 1850, 2025 edition, which took in
 * NFPA 1851 care and maintenance of structural/proximity ensembles and NFPA 1852
 * SCBA selection, care and maintenance).
 *
 * The due-date and retirement engine lives here:
 *   - advanced inspection: at least every 12 months (ensemble elements and SCBA)
 *   - advanced cleaning: at least every 12 months, and due at once after contamination
 *   - retirement: 10 years from the date of manufacture for ensemble elements,
 *     15 years for SCBA packs and facepieces; a failed inspection that can't be
 *     repaired also retires an item (recorded by a person)
 *   - SCBA flow test (posi-check): every 12 months
 *   - cylinder hydrostatic test: every 5 years (composite, aluminum and steel), and
 *     composite cylinders reach the end of their service life 15 years after manufacture
 *   - facepiece fit test: every 12 months per member (passing tests only)
 *
 * Every interval is a department setting with these defaults. The server works out
 * each item's due dates whenever the item or the settings change and stores them on
 * the item; the browser only compares them with today (src/lib/ppe/ppeDisplay.js,
 * checked against this file by tests/unit/ppeLogic.test.mjs).
 */

class PpeRuleError extends Error {}

const CATEGORIES = [
  "coat", "pants", "helmet", "hood", "gloves", "boots", "wildland", "technical", "station",
  "scba_pack", "scba_cylinder", "scba_facepiece", "other",
];
const SCBA_CATEGORIES = ["scba_pack", "scba_cylinder", "scba_facepiece"];
/** Structural/proximity ensemble elements and other gear NFPA 1850 covers. */
const ENSEMBLE_CATEGORIES = ["coat", "pants", "helmet", "hood", "gloves", "boots", "wildland", "technical"];

const CATEGORY_LABELS = {
  coat: "Coat", pants: "Pants", helmet: "Helmet", hood: "Hood", gloves: "Gloves", boots: "Boots",
  wildland: "Wildland gear", technical: "Technical rescue gear", station: "Station wear",
  scba_pack: "SCBA pack", scba_cylinder: "SCBA cylinder", scba_facepiece: "SCBA facepiece", other: "Other",
};

const STATUSES = ["in_service", "out_for_service", "contaminated", "retired"];
const STATUS_LABELS = { in_service: "In service", out_for_service: "Out for service", contaminated: "Contaminated", retired: "Retired" };

const CYLINDER_TYPES = ["composite", "aluminum", "steel"];

/** Care and maintenance a member with servicePpe records. */
const SERVICE_TYPES = [
  "routine_inspection", "advanced_inspection",
  "routine_cleaning", "advanced_cleaning", "specialized_cleaning",
  "repair", "alteration",
];
const INSPECTION_TYPES = ["routine_inspection", "advanced_inspection"];
const SERVICE_LABELS = {
  routine_inspection: "Routine inspection",
  advanced_inspection: "Advanced inspection",
  routine_cleaning: "Routine cleaning",
  advanced_cleaning: "Advanced cleaning",
  specialized_cleaning: "Specialized cleaning",
  repair: "Repair",
  alteration: "Alteration",
};

/** Which due dates apply to a category. */
function categoryRules(category) {
  const ensemble = ENSEMBLE_CATEGORIES.includes(category);
  return {
    advancedInspection: ensemble || SCBA_CATEGORIES.includes(category),
    advancedCleaning: ensemble || category === "scba_facepiece",
    retirement: ensemble ? "ensemble" : (category === "scba_pack" || category === "scba_facepiece") ? "scba" : "",
    flowTest: category === "scba_pack",
    hydroTest: category === "scba_cylinder",
  };
}

const DEFAULT_SETTINGS = Object.freeze({
  advancedInspectionDays: 365,
  advancedCleaningDays: 365,
  ensembleRetirementYears: 10,
  scbaRetirementYears: 15,
  flowTestDays: 365,
  hydroTestYears: 5,
  compositeServiceLifeYears: 15,
  fitTestDays: 365,
  dueSoonDays: 30,
  retirementSoonDays: 180,
});

const SETTING_LIMITS = {
  advancedInspectionDays: [30, 365],
  advancedCleaningDays: [30, 365],
  ensembleRetirementYears: [1, 10],
  scbaRetirementYears: [1, 15],
  flowTestDays: [30, 365],
  hydroTestYears: [1, 5],
  compositeServiceLifeYears: [1, 15],
  fitTestDays: [30, 365],
  dueSoonDays: [1, 120],
  retirementSoonDays: [30, 730],
};

/**
 * Settings with every value a whole number inside its limits. The upper limits are
 * the NFPA maximums, so a department can be stricter than the standard but never looser.
 */
function cleanSettings(input = {}) {
  const out = {};
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === "") { out[key] = fallback; continue; }
    const n = Number(raw);
    const [min, max] = SETTING_LIMITS[key];
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new PpeRuleError(`${SETTING_LABELS[key]} must be a whole number from ${min} to ${max}.`);
    }
    out[key] = n;
  }
  return out;
}

const SETTING_LABELS = {
  advancedInspectionDays: "Advanced inspection interval (days)",
  advancedCleaningDays: "Advanced cleaning interval (days)",
  ensembleRetirementYears: "Ensemble retirement (years from manufacture)",
  scbaRetirementYears: "SCBA retirement (years from manufacture)",
  flowTestDays: "SCBA flow test interval (days)",
  hydroTestYears: "Cylinder hydrostatic test interval (years)",
  compositeServiceLifeYears: "Composite cylinder service life (years)",
  fitTestDays: "Fit test interval (days)",
  dueSoonDays: "Due soon window (days)",
  retirementSoonDays: "Reaching retirement window (days)",
};

// ---------------------------------------------------------------- dates

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = (date = new Date()) => date.toISOString().slice(0, 10);

function isIsoDate(value) {
  if (!ISO_DATE.test(String(value || ""))) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && isoDate(new Date(time)) === value;
}

/** The date part of a date or ISO timestamp, or "" when it isn't one. */
function dateOf(value) {
  const v = String(value || "").slice(0, 10);
  return isIsoDate(v) ? v : "";
}

function addDays(date, days) {
  if (!isIsoDate(date)) return "";
  return isoDate(new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000));
}

/** Same month and day `years` later; February 29 becomes February 28 in a non-leap year. */
function addYears(date, years) {
  if (!isIsoDate(date)) return "";
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(Date.UTC(y + years, m - 1, d));
  if (target.getUTCMonth() !== m - 1) target.setUTCDate(0);
  return isoDate(target);
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** "overdue" (on or before today), "soon" (within soonDays) or "" for a due date. */
function dueState(date, today = isoDate(), soonDays = DEFAULT_SETTINGS.dueSoonDays) {
  if (!isIsoDate(date)) return "";
  const days = daysBetween(today, date);
  if (days <= 0) return "overdue";
  if (days <= soonDays) return "soon";
  return "";
}

const earliest = (...dates) => dates.filter(isIsoDate).sort()[0] || "";

// ---------------------------------------------------------------- the due-date engine

const DUE_KINDS = ["advancedInspection", "advancedCleaning", "retirement", "flowTest", "hydroTest"];
const DUE_LABELS = {
  advancedInspection: "Advanced inspection",
  advancedCleaning: "Advanced cleaning",
  retirement: "Retirement",
  flowTest: "Flow test",
  hydroTest: "Hydrostatic test",
};

/**
 * The date an item's clock starts when it has never had the work done: its in-service
 * date, else its manufacture date, else the date it was entered.
 */
function startDate(item) {
  return dateOf(item.inServiceDate) || dateOf(item.manufactureDate) || dateOf(item.createdAt);
}

/**
 * Every due date for one item. `item.last` holds the dates work was last done
 * ({ advancedInspection, advancedCleaning, flowTest, hydroTest }), `item.contaminatedAt`
 * is set while it is contaminated. Returns { advancedInspection, advancedCleaning,
 * retirement, retirementBasis, flowTest, hydroTest, next, nextKind } with "" for
 * dates that don't apply. Retired items have nothing due.
 */
function computeDue(item = {}, settings = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const rules = categoryRules(item.category);
  const last = item.last || {};
  const out = { advancedInspection: "", advancedCleaning: "", retirement: "", retirementBasis: "", flowTest: "", hydroTest: "", next: "", nextKind: "" };
  if (item.status === "retired") return out;
  const start = startDate(item);
  const from = (lastDate) => dateOf(lastDate) || start;

  if (rules.advancedInspection) out.advancedInspection = addDays(from(last.advancedInspection), s.advancedInspectionDays);
  if (rules.advancedCleaning) {
    out.advancedCleaning = addDays(from(last.advancedCleaning), s.advancedCleaningDays);
    // After exposure: due on the day it was contaminated, until it is cleaned.
    const contaminated = dateOf(item.contaminatedAt);
    if (contaminated) out.advancedCleaning = earliest(out.advancedCleaning, contaminated);
  }
  if (rules.flowTest) out.flowTest = addDays(from(last.flowTest), s.flowTestDays);
  if (rules.hydroTest) out.hydroTest = addYears(dateOf(last.hydroTest) || dateOf(item.manufactureDate) || start, s.hydroTestYears);

  const made = dateOf(item.manufactureDate);
  if (rules.retirement === "ensemble") {
    if (made) { out.retirement = addYears(made, s.ensembleRetirementYears); out.retirementBasis = "manufacture"; }
    else if (start) { out.retirement = addYears(start, s.ensembleRetirementYears); out.retirementBasis = "estimated"; }
  } else if (rules.retirement === "scba") {
    if (made) { out.retirement = addYears(made, s.scbaRetirementYears); out.retirementBasis = "manufacture"; }
    else if (start) { out.retirement = addYears(start, s.scbaRetirementYears); out.retirementBasis = "estimated"; }
  } else if (rules.hydroTest && item.cylinderType === "composite") {
    if (made) { out.retirement = addYears(made, s.compositeServiceLifeYears); out.retirementBasis = "manufacture"; }
    else if (start) { out.retirement = addYears(start, s.compositeServiceLifeYears); out.retirementBasis = "estimated"; }
  }

  for (const kind of DUE_KINDS) {
    if (out[kind] && (!out.next || out[kind] < out.next)) { out.next = out[kind]; out.nextKind = kind; }
  }
  return out;
}

/** What's due for one item on `today`: [{ kind, label, date, state }] for overdue and soon items, soonest first. */
function dueItems(item = {}, today = isoDate(), settings = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const due = item.due || computeDue(item, s);
  if (item.status === "retired") return [];
  return DUE_KINDS
    .map((kind) => ({ kind, label: DUE_LABELS[kind], date: due[kind], state: dueState(due[kind], today, kind === "retirement" ? s.retirementSoonDays : s.dueSoonDays) }))
    .filter((d) => d.state)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The compliance view across the department: counts and lists of active items with
 * overdue advanced inspections and cleanings, overdue SCBA tests, items reaching or
 * past retirement, contaminated items and items out for service.
 */
function complianceSummary(items = [], today = isoDate(), settings = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const active = items.filter((i) => i.status !== "retired");
  const lists = {
    inspectionOverdue: [], cleaningOverdue: [], flowTestOverdue: [], hydroTestOverdue: [],
    retirementPast: [], retirementSoon: [], dueSoon: [], contaminated: [], outForService: [],
  };
  for (const item of active) {
    const due = item.due || computeDue(item, s);
    const state = (kind) => dueState(due[kind], today, kind === "retirement" ? s.retirementSoonDays : s.dueSoonDays);
    if (state("advancedInspection") === "overdue") lists.inspectionOverdue.push(item);
    if (state("advancedCleaning") === "overdue") lists.cleaningOverdue.push(item);
    if (state("flowTest") === "overdue") lists.flowTestOverdue.push(item);
    if (state("hydroTest") === "overdue") lists.hydroTestOverdue.push(item);
    if (state("retirement") === "overdue") lists.retirementPast.push(item);
    else if (state("retirement") === "soon") lists.retirementSoon.push(item);
    if (["advancedInspection", "advancedCleaning", "flowTest", "hydroTest"].some((k) => state(k) === "soon")) lists.dueSoon.push(item);
    if (item.status === "contaminated") lists.contaminated.push(item);
    if (item.status === "out_for_service") lists.outForService.push(item);
  }
  const overdue = new Set([...lists.inspectionOverdue, ...lists.cleaningOverdue, ...lists.flowTestOverdue, ...lists.hydroTestOverdue, ...lists.retirementPast]);
  return {
    activeCount: active.length,
    compliantCount: active.length - overdue.size,
    compliancePercent: active.length ? Math.round(((active.length - overdue.size) / active.length) * 100) : 100,
    lists,
  };
}

// ---------------------------------------------------------------- what a service record changes

/**
 * The item's fields after care or maintenance. `record` is { type, result, performedOn,
 * returnToService }. Returns { last, status, contaminatedAt, openProblem, retire } changes:
 *   - a passing inspection or any cleaning/repair sets the matching "last" date
 *   - an advanced cleaning ends contamination
 *   - a failed inspection takes the item out for service with the findings as its problem
 *   - a repair (or anything with returnToService) puts it back in service when nothing else holds it
 */
function applyService(item = {}, record = {}) {
  if (item.status === "retired") throw new PpeRuleError("Retired gear can't be serviced.");
  if (!SERVICE_TYPES.includes(record.type)) throw new PpeRuleError("Choose what was done.");
  const on = dateOf(record.performedOn);
  if (!on) throw new PpeRuleError("Give the date the work was done.");
  const last = { ...(item.last || {}) };
  const update = { last, status: item.status, contaminatedAt: item.contaminatedAt || "", openProblem: item.openProblem || null };
  const failed = INSPECTION_TYPES.includes(record.type) && record.result === "fail";

  const setLast = (key) => { if (!last[key] || on > last[key]) last[key] = on; };
  if (record.type === "routine_inspection" && !failed) setLast("routineInspection");
  if (record.type === "advanced_inspection" && !failed) { setLast("advancedInspection"); setLast("routineInspection"); }
  if (record.type === "routine_cleaning") setLast("routineCleaning");
  if (record.type === "advanced_cleaning") { setLast("advancedCleaning"); setLast("routineCleaning"); }
  if (record.type === "specialized_cleaning") setLast("specializedCleaning");
  if (record.type === "repair") setLast("repair");
  if (record.type === "alteration") setLast("alteration");

  // Advanced and specialized cleaning end contamination.
  if (["advanced_cleaning", "specialized_cleaning"].includes(record.type) && (item.contaminatedAt || item.status === "contaminated")) {
    update.contaminatedAt = "";
    if (item.status === "contaminated") update.status = item.openProblem ? "out_for_service" : "in_service";
  }
  if (failed) {
    update.status = "out_for_service";
    update.openProblem = { kind: "failed_inspection", description: record.findings || "Failed inspection", at: on };
  } else if (record.type === "repair" || record.returnToService === true) {
    update.openProblem = null;
    if (update.status === "out_for_service") update.status = update.contaminatedAt ? "contaminated" : "in_service";
  }
  return update;
}

/** Manual status changes a manager may make; contamination and failed inspections come from their own actions. */
function assertStatusChange(from, to) {
  if (!STATUSES.includes(to)) throw new PpeRuleError("Choose a status.");
  if (from === to) throw new PpeRuleError(`It's already ${STATUS_LABELS[to].toLowerCase()}.`);
  if (to === "contaminated") throw new PpeRuleError("Report contamination with Report contamination, so the incident is recorded.");
  if (from === "contaminated" && to === "in_service") {
    throw new PpeRuleError("Contaminated gear goes back in service after an advanced or specialized cleaning is recorded.");
  }
}

// ---------------------------------------------------------------- SCBA tests

/** Fit test next due date: passing tests only. */
function fitTestDue(test = {}, settings = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  if (test.result !== "pass") return "";
  return addDays(dateOf(test.testedOn), s.fitTestDays);
}

/** Each member's latest fit test and its state: [{ personId, personName, latest, due, state }]. */
function fitTestStatus(tests = [], today = isoDate(), settings = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const latest = new Map();
  for (const t of tests) {
    if (!t.personId) continue;
    const prior = latest.get(t.personId);
    if (!prior || `${t.testedOn}|${t.createdAt || ""}` > `${prior.testedOn}|${prior.createdAt || ""}`) latest.set(t.personId, t);
  }
  return [...latest.values()].map((t) => {
    const due = t.result === "pass" ? (t.nextDue || fitTestDue(t, s)) : "";
    return { personId: t.personId, personName: t.personName || "", latest: t, due, state: t.result === "pass" ? dueState(due, today, s.dueSoonDays) : "failed" };
  }).sort((a, b) => a.personName.localeCompare(b.personName));
}

/** Lookup key for item numbers and serials: letters and digits only, upper case. */
function lookupKey(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 80);
}

/** Apparatus seat key for a pack: one pack per seat. */
function seatKey(fleetAssetId, seat) {
  const s = lookupKey(seat);
  return fleetAssetId && s ? `${fleetAssetId}__${s}` : "";
}

/** Work order totals: charges per line, sum, and how many lines are back. */
function workOrderTotals(lines = []) {
  const total = lines.reduce((sum, l) => sum + (Number.isFinite(l.charge) ? l.charge : 0), 0);
  return {
    lineCount: lines.length,
    returnedCount: lines.filter((l) => l.returned).length,
    total: Math.round(total * 100) / 100,
  };
}

module.exports = {
  PpeRuleError,
  CATEGORIES,
  CATEGORY_LABELS,
  SCBA_CATEGORIES,
  ENSEMBLE_CATEGORIES,
  STATUSES,
  STATUS_LABELS,
  CYLINDER_TYPES,
  SERVICE_TYPES,
  SERVICE_LABELS,
  INSPECTION_TYPES,
  DEFAULT_SETTINGS,
  SETTING_LIMITS,
  SETTING_LABELS,
  DUE_KINDS,
  DUE_LABELS,
  categoryRules,
  cleanSettings,
  isoDate,
  isIsoDate,
  dateOf,
  addDays,
  addYears,
  daysBetween,
  dueState,
  computeDue,
  dueItems,
  complianceSummary,
  applyService,
  assertStatusChange,
  fitTestDue,
  fitTestStatus,
  lookupKey,
  seatKey,
  workOrderTotals,
};
