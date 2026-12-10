/**
 * Labels and display rules for the PPE & SCBA screens. The rules live on the server
 * (functions/lib/parity/ppe/logic.js), which works out each item's due dates and stores
 * them on the item (item.due); these helpers only compare them with today. The shared
 * constants and the compliance summary are checked against the server by
 * tests/unit/ppeLogic.test.mjs.
 */
import { pageSlug } from "../pageUrl.js";

export const GEAR_PAGE = "PPE & Gear";
export const SCBA_PAGE = "SCBA";
/** ?gear=<id> on the PPE & Gear or SCBA page opens that item (QR labels point here). */
export const GEAR_PARAM = "gear";

export const CATEGORIES = [
  "coat", "pants", "helmet", "hood", "gloves", "boots", "wildland", "technical", "station",
  "scba_pack", "scba_cylinder", "scba_facepiece", "other",
];
export const SCBA_CATEGORIES = ["scba_pack", "scba_cylinder", "scba_facepiece"];
export const GEAR_CATEGORIES = CATEGORIES.filter((c) => !SCBA_CATEGORIES.includes(c));
export const CATEGORY_LABELS = {
  coat: "Coat", pants: "Pants", helmet: "Helmet", hood: "Hood", gloves: "Gloves", boots: "Boots",
  wildland: "Wildland gear", technical: "Technical rescue gear", station: "Station wear",
  scba_pack: "SCBA pack", scba_cylinder: "SCBA cylinder", scba_facepiece: "SCBA facepiece", other: "Other",
};

export const STATUSES = ["in_service", "out_for_service", "contaminated", "retired"];
export const STATUS_INFO = {
  in_service: { label: "In service", tone: "success" },
  out_for_service: { label: "Out for service", tone: "warning" },
  contaminated: { label: "Contaminated", tone: "critical" },
  retired: { label: "Retired", tone: "neutral" },
};

export const CYLINDER_TYPES = ["composite", "aluminum", "steel"];

export const SERVICE_TYPES = [
  "routine_inspection", "advanced_inspection",
  "routine_cleaning", "advanced_cleaning", "specialized_cleaning",
  "repair", "alteration",
];
export const INSPECTION_TYPES = ["routine_inspection", "advanced_inspection"];
export const SERVICE_LABELS = {
  routine_inspection: "Routine inspection",
  advanced_inspection: "Advanced inspection",
  routine_cleaning: "Routine cleaning",
  advanced_cleaning: "Advanced cleaning",
  specialized_cleaning: "Specialized cleaning",
  repair: "Repair",
  alteration: "Alteration",
};
export const PROVIDER_SERVICE_LABELS = { ...SERVICE_LABELS, flow_test: "SCBA flow test", hydro_test: "Hydrostatic test" };

export const DUE_KINDS = ["advancedInspection", "advancedCleaning", "retirement", "flowTest", "hydroTest"];
export const DUE_LABELS = {
  advancedInspection: "Advanced inspection",
  advancedCleaning: "Advanced cleaning",
  retirement: "Retirement",
  flowTest: "Flow test",
  hydroTest: "Hydrostatic test",
};

export const DEFAULT_SETTINGS = Object.freeze({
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
export const SETTING_LIMITS = {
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
export const SETTING_LABELS = {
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

export const EVENT_LABELS = {
  registered: "Registered",
  updated: "Details edited",
  assigned: "Assigned",
  ...SERVICE_LABELS,
  contaminated: "Contamination reported",
  damage_reported: "Damage reported",
  status_changed: "Status changed",
  retired: "Retired",
  reinstated: "Brought back from retirement",
  file_added: "File added",
  file_removed: "File removed",
  sent_for_service: "Sent for service",
  returned_from_service: "Back from service",
  work_order_cancelled: "Work order cancelled",
  flow_test: "Flow test",
  hydro_test: "Hydrostatic test",
  seat_assigned: "Seat changed",
};

export const WORK_ORDER_STATUS = {
  open: { label: "Out", tone: "info" },
  partly_returned: { label: "Partly back", tone: "warning" },
  returned: { label: "Back", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};
export const BILLING_STATUS = {
  unbilled: { label: "Not invoiced", tone: "warning" },
  invoiced: { label: "Invoiced", tone: "info" },
  paid: { label: "Paid", tone: "success" },
};

// ---------------------------------------------------------------- dates

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function todayIso(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export function isIsoDate(value) {
  if (!ISO_DATE.test(String(value || ""))) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && todayIso(new Date(time)) === value;
}

export function daysUntil(date, today = todayIso()) {
  if (!isIsoDate(date)) return null;
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** "overdue" (on or before today), "soon" (within soonDays) or "". */
export function dueState(date, today = todayIso(), soonDays = DEFAULT_SETTINGS.dueSoonDays) {
  const days = daysUntil(date, today);
  if (days === null) return "";
  if (days <= 0) return "overdue";
  if (days <= soonDays) return "soon";
  return "";
}

const soonFor = (kind, s) => (kind === "retirement" ? s.retirementSoonDays : s.dueSoonDays);

/** What's due for one item: [{ kind, label, date, state }] for overdue and soon, soonest first. */
export function dueItems(item = {}, today = todayIso(), settings = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  if (item.status === "retired") return [];
  const due = item.due || {};
  return DUE_KINDS
    .map((kind) => ({ kind, label: DUE_LABELS[kind], date: due[kind] || "", state: dueState(due[kind], today, soonFor(kind, s)) }))
    .filter((d) => d.state)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Badges for what's due: [{ label, tone }]. */
export function dueBadges(item = {}, today = todayIso(), settings = DEFAULT_SETTINGS) {
  return dueItems(item, today, settings).map((d) => {
    if (d.kind === "retirement") {
      return d.state === "overdue" ? { label: "Past retirement", tone: "critical" } : { label: `Retire by ${formatDate(d.date)}`, tone: "warning" };
    }
    return d.state === "overdue" ? { label: `${d.label} overdue`, tone: "critical" } : { label: `${d.label} ${formatDate(d.date)}`, tone: "warning" };
  });
}

/** Same as the server's complianceSummary, from the stored due dates. */
export function complianceSummary(items = [], today = todayIso(), settings = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const active = items.filter((i) => i.status !== "retired");
  const lists = {
    inspectionOverdue: [], cleaningOverdue: [], flowTestOverdue: [], hydroTestOverdue: [],
    retirementPast: [], retirementSoon: [], dueSoon: [], contaminated: [], outForService: [],
  };
  for (const item of active) {
    const due = item.due || {};
    const state = (kind) => dueState(due[kind], today, soonFor(kind, s));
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

/** Each member's latest fit test and whether it's current: [{ personId, personName, latest, due, state }]. */
export function fitTestStatus(tests = [], today = todayIso(), settings = DEFAULT_SETTINGS) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const latest = new Map();
  for (const t of tests) {
    if (!t.personId) continue;
    const prior = latest.get(t.personId);
    if (!prior || `${t.testedOn}|${t.createdAt || ""}` > `${prior.testedOn}|${prior.createdAt || ""}`) latest.set(t.personId, t);
  }
  return [...latest.values()].map((t) => {
    const due = t.result === "pass" ? t.nextDue || "" : "";
    return { personId: t.personId, personName: t.personName || "", latest: t, due, state: t.result === "pass" ? dueState(due, today, s.dueSoonDays) : "failed" };
  }).sort((a, b) => a.personName.localeCompare(b.personName));
}

// ---------------------------------------------------------------- labels

export function describeAssignee(a = {}) {
  if (a?.kind === "member") return a.personName || "A member";
  if (a?.kind === "pool") return a.stationName ? `${a.stationName} pool` : "Pool";
  return "Unassigned";
}

export function describeSeat(seat) {
  return seat?.fleetAssetId ? `${seat.unitDesignation} · ${seat.seat}` : "";
}

export function itemTitle(item = {}) {
  return `${CATEGORY_LABELS[item.category] || "Item"} ${item.itemNumber || ""}`.trim();
}

export function lookupKey(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 80);
}

/** Search text for an item: ID, serial, maker, model, size and who has it. */
export function itemSearchText(item = {}) {
  return [item.itemNumber, item.serialNumber, item.manufacturer, item.model, item.size, CATEGORY_LABELS[item.category],
    describeAssignee(item.assignee), describeSeat(item.seat)].join(" ").toLowerCase();
}

export function formatDate(value) {
  if (!isIsoDate(String(value || "").slice(0, 10))) return value ? String(value) : "";
  const [y, m, d] = String(value).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function formatWhen(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export function formatMoney(value) {
  return Number.isFinite(value) ? value.toLocaleString(undefined, { style: "currency", currency: "USD" }) : "";
}

/** The address a QR label holds: this app's PPE & Gear (or SCBA) page with the item's id. */
export function gearUrl(item, location = typeof window !== "undefined" ? window.location : null) {
  const base = location ? `${location.origin}${location.pathname}` : "";
  const page = SCBA_CATEGORIES.includes(item?.category) ? SCBA_PAGE : GEAR_PAGE;
  const params = new URLSearchParams({ page: pageSlug(page), [GEAR_PARAM]: item?.id || "" });
  return `${base}?${params.toString()}`;
}

/** Find an item from a scanned label address, its id, its ID number or its serial. */
export function findGear(textValue, items = []) {
  const value = String(textValue || "").trim();
  if (!value) return [];
  if (/^https?:\/\//i.test(value)) {
    try {
      const id = new URL(value).searchParams.get(GEAR_PARAM) || "";
      return items.filter((i) => i.id === id);
    } catch {
      return [];
    }
  }
  const byId = items.filter((i) => i.id === value);
  if (byId.length) return byId;
  const key = lookupKey(value);
  if (!key) return [];
  return items.filter((i) => (i.itemNumberKey || lookupKey(i.itemNumber)) === key || (i.serialKey || lookupKey(i.serialNumber)) === key);
}

/** What this person may do on an item, from their permissions. */
export function gearAbilities(item = {}, can = {}) {
  const open = item.status !== "retired";
  const service = Boolean(can.service || can.manage);
  const onWorkOrder = Boolean(item.workOrderId);
  return {
    service: service && open && !onWorkOrder,
    contaminate: service && open,
    damage: service && open,
    assign: Boolean(can.manage) && open,
    status: Boolean(can.manage) && !onWorkOrder,
    edit: Boolean(can.manage),
    files: service,
    removeFiles: Boolean(can.manage),
    flowTest: service && open && item.category === "scba_pack",
    hydroTest: service && open && item.category === "scba_cylinder",
    seat: Boolean(can.manage) && item.category === "scba_pack" && (open || Boolean(item.seat)),
  };
}
