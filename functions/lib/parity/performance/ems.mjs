/**
 * EMS performance from patient care reports (pure).
 *
 * emsRow() reduces one PCR (departments/<id>/pcrs, NEMSIS 3.5.1 structure) and its QA
 * history to times, dispositions and documented-care indicators. No patient data is kept:
 * no names, numbers, addresses, dates of birth or diagnosis codes, only the clinical group
 * (cardiac arrest, STEMI, stroke, trauma, other) the indicators need.
 *
 * Indicators are "documented" measures: they say whether the chart shows a step was done,
 * not whether care was right. Percentages need at least five reports (small-cell rule, as
 * in src/lib/pcr/pcrAnalytics.js).
 */
import { median, percentile } from "./stats.mjs";
import { weekStart } from "./incidents.mjs";

export const SMALL_CELL = 5;

// NEMSIS 3.5.1 codes (official enumerations).
const CONTACT_MADE = "4227001";
const TRANSPORTED = new Set(["4230001", "4230003"]);
const REFUSED_CARE = new Set(["4228003", "4228007"]);
const REFUSED_TRANSPORT = "4230009";
const EMERGENT = new Set(["2223001", "2223007"]);
const ARREST_YES = new Set(["3001003", "3001005"]);
const RESUSCITATION_ATTEMPTED = new Set(["3003001", "3003003", "3003005"]);
const ROSC_ANY = new Set(["3012003", "3012005", "3012007"]);
const ROSC_OUTCOME = new Set(["3018007", "3018009"]);
const ACUITY = { 2813001: "critical", 2813003: "emergent", 2813005: "lower", 2813007: "dead", 2813009: "non-acute" };
/** SNOMED CT 268400002 "12 lead electrocardiogram"; RxNorm 1191 aspirin. */
const ECG_12_LEAD = new Set(["268400002"]);
const ASPIRIN = new Set(["1191"]);

export const EMS_GROUPS = Object.freeze({
  arrest: "Cardiac arrest",
  stemi: "STEMI",
  stroke: "Stroke",
  trauma: "Trauma",
  other: "Other",
});

/** Default scene-time targets (minutes) for the time-critical groups. */
export const EMS_SCENE_TARGETS = Object.freeze({ stemi: 15, stroke: 15, trauma: 10 });

/** Every raw leaf stored under `key` anywhere in the NEMSIS tree (repeating groups included). */
function findAll(node, key, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, key, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === key) {
      if (Array.isArray(v)) out.push(...v);
      else out.push(v);
    } else if (v && typeof v === "object") {
      findAll(v, key, out);
    }
  }
  return out;
}

/** Plain values (not-values and pertinent negatives left out). */
export function leafValues(nemsis, key) {
  return findAll(nemsis, key)
    .map((raw) => (raw && typeof raw === "object" ? (raw.NV || raw.PN ? "" : raw.value) : raw))
    .filter((v) => v !== undefined && v !== null && v !== "")
    .map(String);
}
const first = (nemsis, key) => leafValues(nemsis, key)[0] || "";

function groupOf(nemsis) {
  if (ARREST_YES.has(first(nemsis, "eArrest.01"))) return "arrest";
  const impressions = [...leafValues(nemsis, "eSituation.11"), ...leafValues(nemsis, "eSituation.12")].map((c) => c.toUpperCase());
  if (impressions.some((c) => /^I2[12]/.test(c))) return "stemi";
  if (impressions.some((c) => /^(I6[0-4]|G45)/.test(c))) return "stroke";
  if (impressions.some((c) => /^(S\d|T0[0-7]|T1[0-4]|T79)/.test(c)) || leafValues(nemsis, "eInjury.01").length) return "trauma";
  return "other";
}

const minutes = (a, b) => (a !== null && b !== null && b >= a ? Math.round((b - a) / 600) / 100 : null);
const seconds = (a, b, max = 7200) => {
  if (a === null || b === null) return null;
  const s = Math.round((b - a) / 1000);
  return s >= 0 && s <= max ? s : null;
};

/**
 * @param {object} pcr the report document ({ nemsis, status, createdAt, postedAt, qa, nemsisCheck, ... })
 * @param {{ parse(v): number|null, local(ms): { date, hour }, qaReviews?: object[], now?: number }} ctx
 */
export function emsRow(pcr, ctx) {
  if (!pcr || typeof pcr !== "object") return null;
  const n = pcr.nemsis || {};
  const time = (key) => {
    const v = first(n, key);
    return v ? ctx.parse(v) : null;
  };
  const notified = time("eTimes.03");
  const enroute = time("eTimes.05");
  const arrived = time("eTimes.06");
  const leftScene = time("eTimes.09");
  const atDestination = time("eTimes.11");
  const backInService = time("eTimes.13") ?? time("eTimes.12");
  const created = ctx.parse(pcr.createdAt) ?? null;
  const anchor = notified ?? created;
  if (anchor === null) return null;
  const local = ctx.local(anchor);
  const group = groupOf(n);
  const transported = TRANSPORTED.has(first(n, "eDisposition.30"));
  const procedures = new Set(leafValues(n, "eProcedures.03"));
  const meds = new Set(leafValues(n, "eMedications.03"));
  const scene = minutes(arrived, leftScene);

  const ind = {};
  if (group === "arrest") {
    ind.resuscitationAttempted = leafValues(n, "eArrest.03").some((c) => RESUSCITATION_ATTEMPTED.has(c));
    ind.rosc = ROSC_ANY.has(first(n, "eArrest.12")) || ROSC_OUTCOME.has(first(n, "eArrest.18"));
  }
  if (group === "stemi") {
    ind.ecg12 = [...procedures].some((c) => ECG_12_LEAD.has(c));
    ind.aspirin = [...meds].some((c) => ASPIRIN.has(c));
  }
  if (group === "stroke") {
    ind.glucose = leafValues(n, "eVitals.18").length > 0;
    ind.strokeScale = leafValues(n, "eVitals.29").length > 0 || leafValues(n, "eVitals.30").length > 0;
  }

  const posted = pcr.status === "posted";
  const postedAt = ctx.parse(pcr.postedAt) ?? null;
  const callEnd = backInService ?? leftScene ?? arrived ?? created;
  const hoursToPost = posted && postedAt !== null && callEnd !== null && postedAt >= callEnd ? Math.round((postedAt - callEnd) / 36000) / 100 : null;
  const now = ctx.now ?? Date.now();
  const overdue = !posted && created !== null && now - created > 24 * 3600000;

  const reviews = Array.isArray(ctx.qaReviews) ? ctx.qaReviews : [];
  const decisions = reviews.filter((r) => r.action === "reviewed" || r.action === "returned").sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const failed = new Set();
  for (const r of decisions) for (const [item, ok] of Object.entries(r.checklist || {})) if (ok === false) failed.add(String(item).slice(0, 120));
  const firstDecision = decisions[0] ? ctx.parse(decisions[0].createdAt) : null;

  return {
    id: String(pcr.id || "").slice(0, 160),
    date: local.date,
    month: local.date.slice(0, 7),
    week: weekStart(local.date),
    hour: local.hour,
    unit: (first(n, "eResponse.14") || first(n, "eResponse.13") || "").slice(0, 60),
    emergent: EMERGENT.has(first(n, "eResponse.23")),
    seg: {
      turnout: seconds(notified, enroute),
      travel: seconds(enroute, arrived),
      response: seconds(notified, arrived),
      scene: scene === null || scene > 480 ? null : scene,
      transport: minutes(leftScene, atDestination),
    },
    contact: first(n, "eDisposition.27") === CONTACT_MADE,
    transported,
    refusal: REFUSED_CARE.has(first(n, "eDisposition.28")) || first(n, "eDisposition.30") === REFUSED_TRANSPORT,
    acuity: ACUITY[first(n, "eSituation.13")] || "",
    group,
    ind,
    posted,
    hoursToPost,
    overdue,
    nemsisFailed: pcr.nemsisCheck?.ok === false,
    qa: {
      status: ["reviewed", "returned"].includes(pcr.qa?.status) ? pcr.qa.status : "none",
      reviews: reviews.length,
      returned: decisions.filter((r) => r.action === "returned").length,
      firstReviewHours: firstDecision !== null && postedAt !== null && firstDecision >= postedAt ? Math.round((firstDecision - postedAt) / 36000) / 100 : null,
      failed: [...failed],
    },
  };
}

/** A percentage only when at least five reports are counted. */
export const pct = (count, total) => (total >= SMALL_CELL ? Math.round((count / total) * 1000) / 10 : null);

function rate(rows, test) {
  const hit = rows.filter(test).length;
  return { count: hit, total: rows.length, percent: pct(hit, rows.length) };
}

/**
 * @param {object[]} rows emsRow() results
 * @param {{ responseSeconds?: number, turnoutSeconds?: number, sceneTargets?: object }} options
 */
export function emsPerformance(rows = [], { responseSeconds = 480, turnoutSeconds = 60, sceneTargets = EMS_SCENE_TARGETS } = {}) {
  const emergent = rows.filter((r) => r.emergent);
  const vals = (list, key) => list.map((r) => r.seg?.[key]).filter((v) => v !== null && v !== undefined);
  const timing = (key, limit) => {
    const v = vals(emergent, key);
    return { measured: v.length, p90: percentile(v, 90), median: median(v), within: limit && v.length >= SMALL_CELL ? pct(v.filter((x) => x <= limit).length, v.length) : null, limit: limit || null };
  };
  const units = [...new Set(rows.map((r) => r.unit || "Not recorded"))].sort().map((unit) => {
    const list = rows.filter((r) => (r.unit || "Not recorded") === unit);
    const em = list.filter((r) => r.emergent);
    const contacts = list.filter((r) => r.contact);
    return {
      unit,
      reports: list.length,
      responseP90: percentile(vals(em, "response"), 90),
      turnoutP90: percentile(vals(em, "turnout"), 90),
      refusals: list.filter((r) => r.refusal).length,
      refusalRate: pct(list.filter((r) => r.refusal).length, contacts.length),
      within24: pct(list.filter((r) => r.posted && r.hoursToPost !== null && r.hoursToPost <= 24).length, list.filter((r) => r.posted).length),
    };
  });
  const posted = rows.filter((r) => r.posted);
  const checklist = new Map();
  for (const r of rows) for (const item of r.qa?.failed || []) checklist.set(item, (checklist.get(item) || 0) + 1);
  const qaDecided = posted.filter((r) => r.qa?.status !== "none");

  const groups = Object.keys(EMS_GROUPS).filter((g) => g !== "other").map((group) => {
    const list = rows.filter((r) => r.group === group);
    const transportedList = list.filter((r) => r.transported);
    const sceneVals = vals(transportedList, "scene");
    const target = sceneTargets[group];
    const indicators = [];
    if (group === "arrest") {
      indicators.push({ key: "resuscitationAttempted", label: "Resuscitation attempted (CPR, ventilation or defibrillation charted)", ...rate(list, (r) => r.ind?.resuscitationAttempted) });
      const attempted = list.filter((r) => r.ind?.resuscitationAttempted);
      indicators.push({ key: "rosc", label: "Return of spontaneous circulation charted (of attempted)", ...rate(attempted, (r) => r.ind?.rosc) });
    }
    if (group === "stemi") {
      indicators.push({ key: "ecg12", label: "12-lead ECG charted", ...rate(list, (r) => r.ind?.ecg12) });
      indicators.push({ key: "aspirin", label: "Aspirin charted", ...rate(list, (r) => r.ind?.aspirin) });
    }
    if (group === "stroke") {
      indicators.push({ key: "glucose", label: "Blood glucose charted", ...rate(list, (r) => r.ind?.glucose) });
      indicators.push({ key: "strokeScale", label: "Stroke scale charted", ...rate(list, (r) => r.ind?.strokeScale) });
    }
    if (target) {
      indicators.push({ key: "scene", label: `Scene time ${target} minutes or less (transported)`, ...rate(transportedList.filter((r) => r.seg?.scene !== null && r.seg?.scene !== undefined), (r) => r.seg.scene <= target) });
    }
    return {
      group,
      label: EMS_GROUPS[group],
      reports: list.length,
      transported: transportedList.length,
      sceneMedian: sceneVals.length >= SMALL_CELL ? median(sceneVals) : null,
      sceneP90: sceneVals.length >= SMALL_CELL ? percentile(sceneVals, 90) : null,
      sceneTarget: target || null,
      indicators,
    };
  });

  const contacts = rows.filter((r) => r.contact);
  return {
    reports: rows.length,
    emergent: emergent.length,
    times: {
      turnout: timing("turnout", turnoutSeconds),
      travel: timing("travel"),
      response: timing("response", responseSeconds),
    },
    completion: {
      posted: posted.length,
      drafts: rows.length - posted.length,
      overdueDrafts: rows.filter((r) => r.overdue).length,
      within24: rate(posted.filter((r) => r.hoursToPost !== null), (r) => r.hoursToPost <= 24),
      medianHours: median(posted.map((r) => r.hoursToPost).filter((v) => v !== null)),
      nemsisFailed: rows.filter((r) => r.nemsisFailed).length,
    },
    qa: {
      reviewed: rate(posted, (r) => r.qa?.status !== "none"),
      returned: rate(qaDecided, (r) => r.qa?.status === "returned" || (r.qa?.returned || 0) > 0),
      medianHoursToReview: median(posted.map((r) => r.qa?.firstReviewHours).filter((v) => v !== null && v !== undefined)),
      checklistMisses: [...checklist.entries()].map(([item, count]) => ({ item, count })).sort((a, b) => b.count - a.count),
    },
    refusals: { ...rate(contacts, (r) => r.refusal), all: rows.filter((r) => r.refusal).length },
    groups,
    units,
  };
}
