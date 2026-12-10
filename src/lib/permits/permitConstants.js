/**
 * Permits and plan review: the lists and labels the screens show, and the pure helpers
 * behind the dashboards. The server's rules are in functions/lib/parity/permits/logic.js;
 * tests/unit/permits.test.mjs checks the lists here match it.
 */

export const PERMIT_CATEGORIES = [
  { id: "operational", label: "Operational (IFC 105.5)" },
  { id: "construction", label: "Construction (IFC 105.6)" },
];

export const PERMIT_STATUSES = ["submitted", "in_review", "approved", "denied", "issued", "expired", "revoked", "withdrawn"];
export const PERMIT_OPEN_STATUSES = ["submitted", "in_review", "approved"];

export const PERMIT_STATUS_LABELS = {
  submitted: "Submitted",
  in_review: "In review",
  approved: "Approved, not issued",
  denied: "Denied",
  issued: "Issued",
  expired: "Expired",
  revoked: "Revoked",
  withdrawn: "Withdrawn",
};

/** Badge tone per status (Badge in components/shell/ui.jsx). */
export const PERMIT_STATUS_TONES = {
  submitted: "info",
  in_review: "info",
  approved: "warning",
  denied: "critical",
  issued: "success",
  expired: "critical",
  revoked: "critical",
  withdrawn: "neutral",
};

export const FEE_MODES = [
  { id: "none", label: "No fee" },
  { id: "flat", label: "Flat amount" },
  { id: "schedule", label: "From the inspection fee schedule" },
];

export const FEE_STATUS_LABELS = {
  none: "No fee",
  unpaid: "Unpaid",
  partially_paid: "Partly paid",
  paid: "Paid",
  waived: "Waived",
};

export const PAYMENT_METHODS = [
  { id: "cash", label: "Cash" },
  { id: "check", label: "Check" },
  { id: "card", label: "Card" },
  { id: "ach", label: "ACH / e-check" },
  { id: "online", label: "Online" },
  { id: "other", label: "Other" },
];

export const PLAN_REVIEW_TYPES = [
  { id: "new_construction", label: "New construction" },
  { id: "tenant_finish", label: "Tenant finish" },
  { id: "sprinkler", label: "Fire sprinkler" },
  { id: "fire_alarm", label: "Fire alarm" },
  { id: "suppression", label: "Special suppression" },
  { id: "hood", label: "Kitchen hood" },
  { id: "site_access", label: "Site / fire access" },
  { id: "other", label: "Other" },
];

export const CYCLE_OUTCOMES = [
  { id: "approved", label: "Approved" },
  { id: "approved_conditions", label: "Approved with conditions" },
  { id: "revise_resubmit", label: "Revise and resubmit" },
  { id: "denied", label: "Denied" },
];

export const SUBMITTAL_STATUSES = ["received", "in_review", "awaiting_resubmittal", "approved", "approved_conditions", "denied", "withdrawn"];
export const SUBMITTAL_OPEN_STATUSES = ["received", "in_review", "awaiting_resubmittal"];

export const SUBMITTAL_STATUS_LABELS = {
  received: "Received",
  in_review: "In review",
  awaiting_resubmittal: "Waiting on resubmittal",
  approved: "Approved",
  approved_conditions: "Approved with conditions",
  denied: "Denied",
  withdrawn: "Withdrawn",
};

export const SUBMITTAL_STATUS_TONES = {
  received: "info",
  in_review: "info",
  awaiting_resubmittal: "warning",
  approved: "success",
  approved_conditions: "success",
  denied: "critical",
  withdrawn: "neutral",
};

export const COMMENT_SEVERITIES = [
  { id: "required", label: "Required correction" },
  { id: "advisory", label: "Advisory" },
];
export const COMMENT_STATUSES = ["open", "resolved", "withdrawn"];

const label = (list, id) => list.find((row) => row.id === id)?.label || id || "";
export const planReviewTypeLabel = (id) => label(PLAN_REVIEW_TYPES, id);
export const outcomeLabel = (id) => label(CYCLE_OUTCOMES, id);
export const paymentMethodLabel = (id) => label(PAYMENT_METHODS, id);
export const permitCategoryLabel = (id) => (id === "construction" ? "Construction" : id === "operational" ? "Operational" : id || "");

// ---------------------------------------------------------------- dates and money

const DAY_MS = 86_400_000;

/** Today's date (YYYY-MM-DD) on this device. */
export function localToday(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Whole days from one date (or ISO time) to another; null when either is missing. */
export function daysBetween(from, to) {
  if (!from || !to) return null;
  const a = Date.parse(String(from).length === 10 ? `${from}T00:00:00Z` : from);
  const b = Date.parse(String(to).length === 10 ? `${to}T00:00:00Z` : to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.floor((b - a) / DAY_MS);
}

export function formatMoney(value) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value) || 0);
}

/** "Mar 4, 2027" for a YYYY-MM-DD date or ISO time; "" when empty. */
export function formatDate(value) {
  if (!value) return "";
  const v = String(value);
  const date = v.length === 10 ? new Date(`${v}T12:00:00`) : new Date(v);
  if (Number.isNaN(date.getTime())) return v;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// ---------------------------------------------------------------- dashboards

/** Permits issued and expiring within `withinDays` (default 30), soonest first. */
export function expiringPermits(permits, today, withinDays = 30) {
  return (permits || [])
    .filter((p) => p.status === "issued" && p.expiresOn)
    .map((p) => ({ ...p, daysLeft: daysBetween(today, p.expiresOn) }))
    .filter((p) => p.daysLeft !== null && p.daysLeft <= withinDays)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

/** Counts for the permits dashboard. */
export function permitDashboard(permits, today) {
  const list = permits || [];
  const open = list.filter((p) => PERMIT_OPEN_STATUSES.includes(p.status));
  return {
    open: open.length,
    submitted: list.filter((p) => p.status === "submitted").length,
    inReview: list.filter((p) => p.status === "in_review").length,
    awaitingIssue: list.filter((p) => p.status === "approved").length,
    issued: list.filter((p) => p.status === "issued").length,
    expiring30: expiringPermits(list, today, 30).length,
    balanceDue: Math.round(open.concat(list.filter((p) => p.status === "issued")).reduce((sum, p) => sum + (Number(p.balanceDue) || 0), 0) * 100) / 100,
    oldestOpenDays: open.reduce((max, p) => Math.max(max, daysBetween((p.submittedAt || "").slice(0, 10), today) ?? 0), 0),
  };
}

/** Age buckets for open plan reviews (days since the current cycle was received). */
export const AGE_BUCKETS = [
  { id: "0-7", label: "0–7 days", max: 7 },
  { id: "8-14", label: "8–14 days", max: 14 },
  { id: "15-30", label: "15–30 days", max: 30 },
  { id: "31+", label: "Over 30 days", max: Infinity },
];

/** The current cycle's received date for a submittal. */
export function currentCycleReceived(submittal) {
  const cycles = submittal?.cycles || [];
  return cycles.find((c) => c.number === submittal.currentCycle)?.receivedOn || submittal?.receivedOn || "";
}

/**
 * Plan reviews by age. Only submittals with the department (received or in review)
 * count; ones waiting on the applicant are counted separately.
 */
export function planReviewAging(submittals, today) {
  const buckets = Object.fromEntries(AGE_BUCKETS.map((b) => [b.id, 0]));
  let overdue = 0;
  let withApplicant = 0;
  for (const s of submittals || []) {
    if (s.status === "awaiting_resubmittal") {
      withApplicant += 1;
      continue;
    }
    if (!["received", "in_review"].includes(s.status)) continue;
    const age = Math.max(0, daysBetween(currentCycleReceived(s), today) ?? 0);
    const bucket = AGE_BUCKETS.find((b) => age <= b.max);
    buckets[bucket.id] += 1;
    if (s.dueOn && s.dueOn < today) overdue += 1;
  }
  return { buckets, overdue, withApplicant };
}

/** Average and 90th percentile turnaround (days) of decided cycles. */
export function turnaroundStats(submittals) {
  const days = [];
  for (const s of submittals || []) {
    for (const c of s.cycles || []) if (Number.isFinite(c.turnaroundDays)) days.push(c.turnaroundDays);
  }
  if (!days.length) return { cycles: 0, average: null, p90: null };
  days.sort((a, b) => a - b);
  const average = Math.round((days.reduce((s, d) => s + d, 0) / days.length) * 10) / 10;
  const p90 = days[Math.min(days.length - 1, Math.ceil(days.length * 0.9) - 1)];
  return { cycles: days.length, average, p90 };
}

/** Whether a decided cycle met its due date. */
export function cycleOnTime(cycle) {
  return Boolean(cycle?.decidedOn && cycle?.dueOn && cycle.decidedOn <= cycle.dueOn);
}

/** "IFC 2024 903.3.1.1 NFPA 13 sprinkler systems" */
export function citationLabel(codeRef) {
  if (!codeRef) return "";
  return [codeRef.publicationLabel, codeRef.sectionNumber, codeRef.sectionTitle].filter(Boolean).join(" ").trim();
}

/** A person's display name from a personnel list entry. */
export function personName(person) {
  if (!person) return "";
  return String(person.name || [person.firstName, person.lastName].filter(Boolean).join(" ") || person.displayName || "").trim();
}

/** Text search over a few fields. */
export function matchesSearch(record, query, fields) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => String(typeof f === "function" ? f(record) : record?.[f] || "").toLowerCase().includes(q));
}
