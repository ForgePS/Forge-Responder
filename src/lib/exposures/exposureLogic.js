/**
 * Health & exposure records in the browser: the value lists (mirroring
 * functions/lib/parity/exposures/logic.js; tests/unit/exposures.test.mjs checks they
 * match), due dates for physicals, screenings and follow-ups, the compliance view,
 * and the member's history export (CSV and printable page). No Firebase here.
 */

export const EXPOSURE_TYPES = {
  smoke: "Fire smoke / products of combustion",
  hazmat: "Hazardous materials (chemical)",
  bloodborne: "Bloodborne pathogen",
  airborne: "Airborne pathogen",
  carcinogen: "Known or suspected carcinogen",
  noise: "Noise",
  heat: "Heat stress",
  pfas: "PFAS from turnout gear",
  other: "Other",
};

export const EXPOSURE_ROUTES = {
  inhalation: "Inhalation",
  skin: "Skin contact",
  eyes: "Eyes / mucous membrane",
  ingestion: "Ingestion",
  needlestick: "Needlestick or sharps",
  bodyFluid: "Body fluid splash",
  noise: "Noise (hearing)",
  unknown: "Unknown",
};

export const PPE_WORN = {
  structuralCoat: "Turnout coat",
  structuralPants: "Turnout pants",
  helmet: "Helmet",
  hood: "Hood",
  particulateHood: "Particulate-blocking hood",
  gloves: "Structural gloves",
  boots: "Boots",
  scba: "SCBA",
  wildland: "Wildland gear",
  respirator: "N95 or air-purifying respirator",
  eyeProtection: "Eye protection",
  medicalGloves: "Medical gloves",
  gown: "Gown",
  hearingProtection: "Hearing protection",
  chemicalSuit: "Chemical protective suit",
};

export const PPE_CONDITIONS = {
  intact: "Intact",
  contaminated: "Contaminated",
  damaged: "Damaged",
  improper: "Not worn correctly",
  unknown: "Not checked",
};

export const SCBA_USE = {
  entire: "Worn on air the entire time",
  partial: "Worn on air part of the time",
  none: "Not worn",
  notApplicable: "Not applicable",
};

export const MEDICAL_EVALUATION = {
  notNeeded: "Not needed",
  recommended: "Recommended",
  completed: "Completed",
  declined: "Declined by member",
};

export const EXPOSURE_STATUSES = {
  reported: "Reported",
  reviewed: "Reviewed",
  closed: "Closed",
  voided: "Voided",
};

export const FOLLOW_UP_STATUSES = { open: "Open", done: "Done", cancelled: "Cancelled" };

/** Same as the server's: a member's own record is pending until an officer verifies it. */
export const HEALTH_RECORD_STATUSES = {
  active: "On file",
  pending: "Awaiting verification",
  rejected: "Not accepted",
  withdrawn: "Withdrawn",
  voided: "Voided",
};

export const HEALTH_RECORD_TYPES = {
  physical: { label: "Annual medical exam (NFPA 1582)", months: 12 },
  fitness: { label: "Fitness evaluation (NFPA 1583)", months: 12 },
  cancerScreening: { label: "Cancer screening", months: 12 },
  vaccination: { label: "Vaccination", months: 0 },
  respiratorClearance: { label: "Respirator medical clearance", months: 12 },
  hearing: { label: "Hearing test (audiogram)", months: 12 },
  tbScreening: { label: "TB screening", months: 12 },
  other: { label: "Other", months: 0 },
};

export const HEALTH_SUBTYPES = {
  cancerScreening: {
    skin: { label: "Skin (dermatology)", months: 12 },
    colorectal: { label: "Colorectal", months: 0 },
    lungCt: { label: "Lung (low-dose CT)", months: 12 },
    prostate: { label: "Prostate (PSA)", months: 12 },
    breast: { label: "Breast (mammogram)", months: 12 },
    cervical: { label: "Cervical", months: 36 },
    thyroid: { label: "Thyroid", months: 12 },
    bladder: { label: "Bladder (urinalysis)", months: 12 },
    bloodWork: { label: "Blood work / tumor markers", months: 12 },
    multiCancer: { label: "Multi-cancer early detection test", months: 12 },
    other: { label: "Other", months: 0 },
  },
  vaccination: {
    hepB: { label: "Hepatitis B", months: 0 },
    hepA: { label: "Hepatitis A", months: 0 },
    tdap: { label: "Tdap / Td", months: 120 },
    influenza: { label: "Influenza", months: 12 },
    covid19: { label: "COVID-19", months: 12 },
    mmr: { label: "MMR", months: 0 },
    varicella: { label: "Varicella", months: 0 },
    other: { label: "Other", months: 0 },
  },
};

export const HEALTH_RESULTS = {
  cleared: "Cleared for duty",
  restricted: "Cleared with restrictions",
  notCleared: "Not cleared",
  pending: "Results pending",
  completed: "Completed",
  followUp: "Needs follow-up",
};

export const DEFAULT_SETTINGS = {
  dueSoonDays: 30,
  memberHealthRecords: true,
  requiredTypes: ["physical", "respiratorClearance"],
  intervals: Object.fromEntries(Object.entries(HEALTH_RECORD_TYPES).map(([k, v]) => [k, v.months])),
};

export const DUE_LABELS = { overdue: "Overdue", dueSoon: "Due soon", ok: "Current", missing: "Not on file", open: "Open", pending: "Awaiting verification" };

// ---------------------------------------------------------------- dates

export function todayIso(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** A YYYY-MM-DD date plus whole months, clamped to the month's last day. Same as the server's. */
export function addMonths(date, months) {
  if (!isDate(date) || !months) return "";
  const [y, m, d] = date.split("-").map(Number);
  const total = (m - 1) + Number(months);
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

export function dueStatus(dueDate, today, dueSoonDays = DEFAULT_SETTINGS.dueSoonDays) {
  if (!isDate(dueDate)) return "";
  const days = daysBetween(today, dueDate);
  if (days < 0) return "overdue";
  if (days <= dueSoonDays) return "dueSoon";
  return "ok";
}

export function formatDate(value) {
  if (!isDate(value)) return value ? String(value) : "";
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function withDefaults(settings) {
  const s = settings || {};
  return {
    dueSoonDays: Number.isInteger(s.dueSoonDays) ? s.dueSoonDays : DEFAULT_SETTINGS.dueSoonDays,
    memberHealthRecords: s.memberHealthRecords !== false,
    intervals: { ...DEFAULT_SETTINGS.intervals, ...(s.intervals || {}) },
    requiredTypes: Array.isArray(s.requiredTypes) ? s.requiredTypes : [...DEFAULT_SETTINGS.requiredTypes],
  };
}

/** Months until the next one is due (same rules as the server's intervalMonths). */
export function intervalMonths(type, subtype, settings = DEFAULT_SETTINGS) {
  const sub = HEALTH_SUBTYPES[type]?.[subtype];
  if (type === "vaccination") return sub?.months || 0;
  if (type === "cancerScreening" && sub && subtype !== "other") return sub.months;
  const months = settings?.intervals?.[type];
  return Number.isFinite(months) ? months : HEALTH_RECORD_TYPES[type]?.months || 0;
}

// ---------------------------------------------------------------- labels

export function exposureTypeLabel(record = {}) {
  if (record.type === "other" && record.otherType) return record.otherType;
  return EXPOSURE_TYPES[record.type] || record.type || "";
}

export function healthRecordLabel(record = {}) {
  const base = HEALTH_RECORD_TYPES[record.type]?.label || record.type || "";
  if (record.type === "other") return record.otherLabel || base;
  const sub = HEALTH_SUBTYPES[record.type]?.[record.subtype];
  if (!sub) return base;
  const subLabel = record.subtype === "other" ? record.otherLabel || sub.label : sub.label;
  const kind = record.type === "vaccination" ? "Vaccination" : "Cancer screening";
  return `${kind}: ${subLabel}${record.doseNumber ? ` (dose ${record.doseNumber})` : ""}`;
}

export function incidentLabel(incident = {}) {
  if (!incident) return "";
  const parts = [incident.incidentNumber, incident.incidentType, incident.incidentAddress].filter(Boolean);
  return parts.join(" · ");
}

const listLabels = (keys, labels) => (Array.isArray(keys) ? keys.map((k) => labels[k] || k).join(", ") : "");

export function deconSummary(decon = {}) {
  const done = [
    decon.grossOnScene && "Gross decon on scene",
    decon.skinWipes && "Skin wipes",
    decon.showerWithinHour && "Showered within the hour",
    decon.gearBagged && "Gear bagged",
    decon.gearAdvancedCleaning && "Gear sent for advanced cleaning",
  ].filter(Boolean);
  return done.length ? done.join(", ") : "None recorded";
}

export function substancesSummary(substances = []) {
  return (substances || []).map((s) => `${s.name}${s.casNumber ? ` (CAS ${s.casNumber})` : ""}${s.unNumber ? ` UN${s.unNumber}` : ""}`).join("; ");
}

// ---------------------------------------------------------------- due dates

const keyOf = (r) => `${r.type}|${r.subtype || ""}|${r.type === "other" || r.subtype === "other" ? (r.otherLabel || "").toLowerCase() : ""}`;

/**
 * True when a health record counts toward due dates and required records: entered by an
 * officer, or added by the member and verified. Pending, rejected, withdrawn and voided
 * records don't (same rule as the server's countsTowardDue).
 */
export function countsTowardDue(record) {
  return Boolean(record) && (!record.status || record.status === "active");
}

/** True when the member may still edit or withdraw their own record (same rule as the server). */
export function memberMayChange(record, user = {}) {
  return Boolean(record) && record.source === "member" && record.status === "pending" && isOwnRecordForUser(record, user);
}

/** The most recent record of each kind (type + subtype) that counts toward due dates. */
export function latestByKind(healthRecords = []) {
  const latest = new Map();
  for (const r of healthRecords) {
    if (!countsTowardDue(r)) continue;
    const k = keyOf(r);
    const cur = latest.get(k);
    if (!cur || String(r.date || "") > String(cur.date || "")
      || (r.date === cur.date && String(r.createdAt || "") > String(cur.createdAt || ""))) latest.set(k, r);
  }
  return latest;
}

/**
 * What a member has due: the next physical, screening, vaccination... (from each kind's
 * most recent record), required records never on file, and open exposure follow-ups.
 * Sorted overdue first, then by date.
 */
export function memberDueItems({ exposures = [], healthRecords = [], settings, today }) {
  const s = withDefaults(settings);
  const items = [];
  const latest = latestByKind(healthRecords);
  for (const r of latest.values()) {
    if (!r.nextDueDate) continue;
    items.push({
      kind: "health", recordId: r.id, label: healthRecordLabel(r), dueDate: r.nextDueDate,
      lastDate: r.date, status: dueStatus(r.nextDueDate, today, s.dueSoonDays),
    });
  }
  const onFile = new Set([...latest.values()].map((r) => r.type));
  for (const type of s.requiredTypes) {
    if (onFile.has(type) || !HEALTH_RECORD_TYPES[type]) continue;
    items.push({ kind: "health", recordId: "", label: HEALTH_RECORD_TYPES[type].label, dueDate: "", lastDate: "", status: "missing" });
  }
  // A member's own record awaiting verification is shown, but satisfies nothing yet.
  for (const r of healthRecords) {
    if (r?.status !== "pending") continue;
    items.push({ kind: "health", recordId: r.id, label: healthRecordLabel(r), dueDate: "", lastDate: r.date, status: "pending" });
  }
  for (const e of exposures) {
    if (!e || ["voided", "closed"].includes(e.status)) continue;
    for (const f of e.followUps || []) {
      if (f.status !== "open") continue;
      items.push({
        kind: "followUp", recordId: e.id, followUpId: f.id, label: f.action,
        context: `${exposureTypeLabel(e)} on ${formatDate(e.occurredDate)}`,
        dueDate: f.dueDate || "", status: f.dueDate ? dueStatus(f.dueDate, today, s.dueSoonDays) : "open",
      });
    }
  }
  const rank = { overdue: 0, missing: 1, dueSoon: 2, open: 3, pending: 4, ok: 5 };
  return items.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || String(a.dueDate || "9999").localeCompare(String(b.dueDate || "9999")));
}

/** True when the record is this user's own (same rule as the server's isOwnRecord). */
export function isOwnRecordForUser(record, { uid = "", personnelId = "" } = {}) {
  if (!record) return false;
  if (uid && record.memberUid && record.memberUid === uid) return true;
  return Boolean(personnelId && record.personnelId && record.personnelId === personnelId);
}

/** A personnel record's display name (first middle last, else name). */
export function personLabel(person = {}) {
  const parts = [person.firstName, person.middleName, person.lastName].map((p) => String(p || "").trim()).filter(Boolean);
  return parts.length ? parts.join(" ") : String(person.name || person.id || "").trim();
}

const isActivePerson = (p) => !/inactive|retired|separated|terminated|resigned/i.test(String(p?.status || p?.employmentStatus || ""));

/**
 * One row per active member: their due items and counts. Records are matched to
 * people by personnel id; records of people not in the list are skipped.
 */
export function departmentCompliance({ people = [], exposures = [], healthRecords = [], settings, today }) {
  const byPerson = (list) => {
    const map = new Map();
    for (const r of list) {
      if (!r?.personnelId) continue;
      if (!map.has(r.personnelId)) map.set(r.personnelId, []);
      map.get(r.personnelId).push(r);
    }
    return map;
  };
  const healthBy = byPerson(healthRecords);
  const exposureBy = byPerson(exposures);
  return people.filter((p) => p?.id && isActivePerson(p)).map((p) => {
    const items = memberDueItems({ exposures: exposureBy.get(p.id) || [], healthRecords: healthBy.get(p.id) || [], settings, today });
    const count = (status) => items.filter((i) => i.status === status).length;
    return { personnelId: p.id, name: personLabel(p), items, overdue: count("overdue"), dueSoon: count("dueSoon"), missing: count("missing") };
  }).sort((a, b) => (b.overdue - a.overdue) || (b.missing - a.missing) || (b.dueSoon - a.dueSoon) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- filters

export function filterExposures(list = [], { query = "", type = "", status = "", from = "", to = "" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  return list.filter((e) => {
    if (type && e.type !== type) return false;
    if (status === "open" ? ["closed", "voided"].includes(e.status) : status && e.status !== status) return false;
    if (!status && e.status === "voided") return false;
    if (from && String(e.occurredDate || "") < from) return false;
    if (to && String(e.occurredDate || "") > to) return false;
    if (!q) return true;
    return [e.memberName, exposureTypeLabel(e), e.location, e.agent, incidentLabel(e.incident), substancesSummary(e.substances)]
      .join(" ").toLowerCase().includes(q);
  });
}

/**
 * Health records for the officers' list. `status` "" shows everything but voided and
 * withdrawn records; "pending" shows members' records awaiting verification.
 */
export function filterHealthRecords(list = [], { query = "", type = "", status = "" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  return list.filter((r) => {
    if (!r) return false;
    const st = r.status || "active";
    if (status ? st !== status : ["voided", "withdrawn"].includes(st)) return false;
    if (type && r.type !== type) return false;
    return !q || `${r.memberName} ${healthRecordLabel(r)} ${r.provider || ""}`.toLowerCase().includes(q);
  });
}

// ---------------------------------------------------------------- export

/** One CSV cell, quoted, with spreadsheet formulas neutralized. */
export function csvCell(value) {
  let v = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, "\"\"")}"` : v;
}

export const HISTORY_COLUMNS = [
  "Record", "Date", "Time", "Type", "Incident", "Incident date", "Location", "Activity", "Duration (min)",
  "Routes", "Substances", "Agent", "PPE worn", "PPE condition", "SCBA", "Decon", "Linked gear", "Symptoms", "Description",
  "Medical evaluation", "Follow-ups", "Review", "Status", "Result", "Restrictions", "Provider", "Next due", "Notes", "Documents",
];

function exposureRow(e) {
  const med = e.medicalEvaluation || {};
  return [
    "Exposure", e.occurredDate, e.occurredTime, exposureTypeLabel(e), incidentLabel(e.incident), e.incident?.incidentDate || "",
    e.location, e.activity, e.durationMinutes ?? "", listLabels(e.routes, EXPOSURE_ROUTES), substancesSummary(e.substances), e.agent,
    listLabels(e.ppeWorn, PPE_WORN), PPE_CONDITIONS[e.ppeCondition] || "", `${SCBA_USE[e.scbaUse] || ""}${e.scbaNote ? ` (${e.scbaNote})` : ""}`,
    deconSummary(e.decon), (e.gearItemIds || []).join(", "), e.symptoms, e.description,
    [MEDICAL_EVALUATION[med.status] || "", med.date, med.provider, med.outcome].filter(Boolean).join("; "),
    (e.followUps || []).map((f) => `${f.action} [${FOLLOW_UP_STATUSES[f.status] || f.status}${f.dueDate ? `, due ${f.dueDate}` : ""}]`).join("; "),
    e.review ? `${e.review.reviewerName} ${String(e.review.reviewedAt || "").slice(0, 10)}${e.review.notes ? `: ${e.review.notes}` : ""}` : "",
    EXPOSURE_STATUSES[e.status] || e.status, "", "", "", "", "",
    (e.documents || []).map((d) => d.name).join("; "),
  ];
}

function healthRow(r) {
  return [
    "Health record", r.date, "", healthRecordLabel(r), "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "",
    r.status && r.status !== "active" ? HEALTH_RECORD_STATUSES[r.status] || r.status : "", HEALTH_RESULTS[r.result] || r.result, r.restrictions, r.provider, r.nextDueDate, r.notes,
    (r.documents || []).map((d) => d.name).join("; "),
  ];
}

/** The member's full exposure and health history as CSV (exposures first, newest first). */
export function historyCsv({ member = {}, exposures = [], healthRecords = [], generatedAt = "" } = {}) {
  const lines = [
    [`Health and exposure history: ${member.name || ""}`].map(csvCell).join(","),
    [`Generated ${String(generatedAt || "").slice(0, 16).replace("T", " ")}`].map(csvCell).join(","),
    "",
    HISTORY_COLUMNS.map(csvCell).join(","),
    ...exposures.map((e) => exposureRow(e).map(csvCell).join(",")),
    ...healthRecords.map((r) => healthRow(r).map(csvCell).join(",")),
  ];
  return `${lines.join("\r\n")}\r\n`;
}

export function historyFileName(member = {}, ext = "csv", today = todayIso()) {
  const safe = String(member.name || "member").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "member";
  return `exposure-history-${safe}-${today}.${ext}`;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const row = (label, value) => (value === "" || value === null || value === undefined ? "" : `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`);

/**
 * A printable page (print or save as PDF) of the member's whole history, for
 * presumptive-cancer and workers' compensation claims.
 */
export function historyPrintHtml({ member = {}, exposures = [], healthRecords = [], departmentName = "", generatedAt = "" } = {}) {
  const exposureBlocks = exposures.map((e, i) => {
    const med = e.medicalEvaluation || {};
    return `<section class="record">
<h3>${i + 1}. ${escapeHtml(exposureTypeLabel(e))} &middot; ${escapeHtml(formatDate(e.occurredDate))}${e.occurredTime ? ` ${escapeHtml(e.occurredTime)}` : ""}</h3>
<table>
${row("Status", EXPOSURE_STATUSES[e.status] || e.status)}
${row("Incident", incidentLabel(e.incident))}
${row("Location", e.location)}
${row("Activity", e.activity)}
${row("Duration", e.durationMinutes ? `${e.durationMinutes} minutes` : "")}
${row("Routes", listLabels(e.routes, EXPOSURE_ROUTES))}
${row("Substances", substancesSummary(e.substances))}
${row("Agent", e.agent)}
${row("PPE worn", listLabels(e.ppeWorn, PPE_WORN))}
${row("PPE condition", PPE_CONDITIONS[e.ppeCondition])}
${row("SCBA", `${SCBA_USE[e.scbaUse] || ""}${e.scbaNote ? ` (${e.scbaNote})` : ""}`)}
${row("Decon", deconSummary(e.decon))}
${row("Linked gear", (e.gearItemIds || []).join(", "))}
${row("Symptoms", e.symptoms)}
${row("What happened", e.description)}
${row("Medical evaluation", [MEDICAL_EVALUATION[med.status], med.date && formatDate(med.date), med.provider, med.outcome].filter(Boolean).join(" · "))}
${row("Follow-ups", (e.followUps || []).map((f) => `${f.action} (${FOLLOW_UP_STATUSES[f.status] || f.status}${f.dueDate ? `, due ${formatDate(f.dueDate)}` : ""})`).join("; "))}
${row("Supervisor review", e.review ? `${e.review.reviewerName}, ${formatDate(String(e.review.reviewedAt || "").slice(0, 10))}${e.review.notes ? `: ${e.review.notes}` : ""}` : "")}
${row("Documents", (e.documents || []).map((d) => d.name).join("; "))}
${row("Reported", `${String(e.createdAt || "").slice(0, 10)} by ${e.createdByName || ""}`)}
</table>
</section>`;
  }).join("\n");
  const healthRows = healthRecords.map((r) => `<tr><td>${escapeHtml(formatDate(r.date))}</td><td>${escapeHtml(healthRecordLabel(r))}</td><td>${escapeHtml(HEALTH_RESULTS[r.result] || r.result || "")}${r.restrictions ? `: ${escapeHtml(r.restrictions)}` : ""}${r.status && r.status !== "active" ? ` (${escapeHtml(HEALTH_RECORD_STATUSES[r.status] || r.status)})` : ""}</td><td>${escapeHtml(r.provider || "")}</td><td>${escapeHtml(formatDate(r.nextDueDate))}</td></tr>`).join("\n");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(`Exposure history - ${member.name || ""}`)}</title>
<style>
body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:24px;font-size:12px}
h1{font-size:18px;margin:0 0 4px}h2{font-size:15px;margin:20px 0 8px;border-bottom:1px solid #999}h3{font-size:13px;margin:12px 0 4px}
.meta{color:#444;margin:0 0 12px}.record{page-break-inside:avoid;border:1px solid #ccc;padding:6px 10px;margin:0 0 10px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:3px 6px;border-bottom:1px solid #eee}
.record th{width:160px;color:#333}.health th{background:#f2f2f2}.confidential{font-weight:bold;color:#900}
@media print{body{margin:0}button{display:none}}
</style></head><body>
<p class="confidential">CONFIDENTIAL: medical and exposure information.</p>
<h1>Health and exposure history: ${escapeHtml(member.name || "")}</h1>
<p class="meta">${escapeHtml(departmentName)}${member.personnelId ? ` &middot; Personnel ID ${escapeHtml(member.personnelId)}` : ""} &middot; Generated ${escapeHtml(String(generatedAt || "").slice(0, 16).replace("T", " "))} &middot; ${exposures.length} exposure${exposures.length === 1 ? "" : "s"}, ${healthRecords.length} health record${healthRecords.length === 1 ? "" : "s"}</p>
<button type="button" onclick="window.print()">Print or save as PDF</button>
<h2>Exposures</h2>
${exposureBlocks || "<p>No exposures recorded.</p>"}
<h2>Health records</h2>
${healthRows ? `<table class="health"><thead><tr><th>Date</th><th>Record</th><th>Result</th><th>Provider</th><th>Next due</th></tr></thead><tbody>${healthRows}</tbody></table>` : "<p>No health records.</p>"}
</body></html>`;
}

/** NERIS report summaries to link an exposure to, newest first. */
export function incidentOptions(reports = [], { max = 300 } = {}) {
  return (Array.isArray(reports) ? reports : [])
    .filter((r) => r && r.id)
    .map((r) => ({
      id: String(r.id),
      reportNumber: String(r.reportNumber || ""),
      incidentDate: String(r.incidentDate || ""),
      incidentAddress: String(r.incidentAddress || ""),
      incidentTypeSummary: String(r.incidentTypeSummary || ""),
    }))
    .sort((a, b) => b.incidentDate.localeCompare(a.incidentDate) || b.reportNumber.localeCompare(a.reportNumber))
    .slice(0, max);
}

// ---------------------------------------------------------------- forms

/** A blank exposure form (the shape cleanExposureFields accepts). */
export function blankExposure(today = todayIso()) {
  return {
    type: "smoke", otherType: "", occurredDate: today, occurredTime: "", durationMinutes: "",
    location: "", activity: "", routes: [], substances: [], agent: "",
    ppeWorn: [], ppeCondition: "unknown", scbaUse: "notApplicable", scbaNote: "",
    decon: { grossOnScene: false, skinWipes: false, showerWithinHour: false, gearBagged: false, gearAdvancedCleaning: false, note: "" },
    gearItemIds: [], symptoms: "", description: "",
    medicalEvaluation: { status: "notNeeded", date: "", provider: "", outcome: "" },
    nerisReportId: "", incidentNumber: "", personnelId: "",
  };
}

/** A saved exposure as form values. */
export function exposureToForm(record = {}) {
  const blank = blankExposure();
  return {
    ...blank,
    ...Object.fromEntries(Object.keys(blank).filter((k) => record[k] !== undefined && record[k] !== null).map((k) => [k, record[k]])),
    decon: { ...blank.decon, ...(record.decon || {}) },
    medicalEvaluation: { ...blank.medicalEvaluation, ...(record.medicalEvaluation || {}) },
    durationMinutes: record.durationMinutes ?? "",
    nerisReportId: record.incident?.nerisReportId || "",
    incidentNumber: record.incident?.incidentNumber || "",
    personnelId: record.personnelId || "",
    id: record.id,
    expectedUpdatedAt: record.updatedAt || "",
  };
}

/** The form's values ready for the callable. */
export function exposurePayload(form) {
  const duration = String(form.durationMinutes ?? "").trim();
  return { ...form, durationMinutes: duration === "" ? null : Number(duration) };
}
