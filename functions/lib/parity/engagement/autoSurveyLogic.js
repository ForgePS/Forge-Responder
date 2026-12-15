/**
 * Automatic post-incident surveys: pure rules (no Firestore, no network), unit tested in
 * tests/unit/communityFeedbackAutoSurvey.test.mjs.
 *
 * The incident record is the department's NERIS report (lists/hlfd-rms-neris-fire-reports).
 * NERIS has no resident or patient contact, so a report only qualifies when the crew filled
 * in the report's "Community feedback survey" card: a phone and/or email the person gave
 * for this purpose, with their agreement ticked (workspace.surveyContact = { phone, email,
 * consent }). PCR patient phone numbers are never used.
 *
 * "Completed" means the report moved into Approved, Ready for Submission or Submitted from
 * any other status (or was first written in one of those). A report re-approved after an
 * unlock maps to the same survey id, so it is never surveyed twice.
 */
const crypto = require("crypto");
const logic = require("./logic");

/** Report statuses that mean the incident is finished (src/lib/neris/workflow.js). */
const COMPLETED_STATUSES = ["Approved", "Ready for Submission", "Submitted"];

/** Incidents older than this when they complete are never surveyed (imports, backfills, late paperwork). */
const MAX_INCIDENT_AGE_DAYS = 14;

/** NERIS incident-type categories (first segment of the type code) a department can choose. */
const CATEGORIES = {
  FIRE: "Fire",
  MEDICAL: "Medical",
  RESCUE: "Rescue",
  HAZSIT: "Hazardous condition",
  PUBSERV: "Public service",
  NOEMERG: "No emergency (false alarms, cancelled)",
};
const CATEGORY_KEYS = Object.keys(CATEGORIES);
const DEFAULT_CATEGORIES = ["FIRE", "MEDICAL", "RESCUE", "HAZSIT", "PUBSERV"];

/**
 * Sensitive incidents a department can exclude (all excluded by default). `codes` are the
 * last segment of a NERIS incident-type code; other signals are checked in sensitiveCategories.
 */
const SENSITIVE = {
  fatality: { label: "Deaths and cardiac arrests", codes: ["CARDIAC_ARREST"] },
  mental_health: { label: "Mental health and people in distress", codes: ["PSYCHOLOGICAL_BEHAVIOR_ISSUES", "PERSON_IN_DISTRESS"] },
  overdose: { label: "Overdoses and poisonings", codes: ["OVERDOSE", "POISONING"] },
  violence: { label: "Assaults, shootings and stabbings (including domestic)", codes: ["ASSAULT", "GUNSHOT_WOUND", "STAB_PENETRATING_TRAUMA"] },
  law_enforcement: {
    label: "Law enforcement, bomb threats, intentional false alarms and open fire investigations",
    codes: ["BOMB_THREAT_RESPONSE_SUSPICIOUS_PACKAGE", "BOMB_SCARE", "INTENTIONAL_FALSE_ALARM"],
  },
  juvenile: { label: "Anyone under 18 involved (from rescue/casualty birth dates)", codes: [] },
  childbirth: { label: "Pregnancy and childbirth", codes: ["PREGNANCY_CHILDBIRTH"] },
};
const SENSITIVE_KEYS = Object.keys(SENSITIVE);

const CHANNELS = ["sms_first", "email_first", "sms", "email"];
const TEMPLATES = ["standard", "brief"];

const DEFAULT_AUTO_SURVEY = Object.freeze({
  enabled: false,
  delayHours: 24,
  categories: DEFAULT_CATEGORIES,
  excludeSensitive: SENSITIVE_KEYS,
  channel: "sms_first",
  quietStartHour: 20,
  quietEndHour: 9,
  capDays: 90,
  template: "standard",
});

const text = (v) => (v === null || v === undefined ? "" : String(v).trim());
const intIn = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && value !== "" && value !== null ? Math.min(max, Math.max(min, n)) : fallback;
};
const pickList = (value, allowed, fallback) => (Array.isArray(value) ? [...new Set(value.filter((v) => allowed.includes(v)))] : [...fallback]);

/** The automation settings as stored: every key present, every value in range. */
function normalizeAutoSurvey(input = {}) {
  const s = input && typeof input === "object" ? input : {};
  return {
    enabled: s.enabled === true,
    delayHours: intIn(s.delayHours, 1, 168, DEFAULT_AUTO_SURVEY.delayHours),
    categories: pickList(s.categories, CATEGORY_KEYS, DEFAULT_CATEGORIES),
    excludeSensitive: pickList(s.excludeSensitive, SENSITIVE_KEYS, SENSITIVE_KEYS),
    channel: CHANNELS.includes(s.channel) ? s.channel : DEFAULT_AUTO_SURVEY.channel,
    quietStartHour: intIn(s.quietStartHour, 0, 23, DEFAULT_AUTO_SURVEY.quietStartHour),
    quietEndHour: intIn(s.quietEndHour, 0, 23, DEFAULT_AUTO_SURVEY.quietEndHour),
    capDays: intIn(s.capDays, 1, 365, DEFAULT_AUTO_SURVEY.capDays),
    template: TEMPLATES.includes(s.template) ? s.template : DEFAULT_AUTO_SURVEY.template,
  };
}

function asList(value) {
  if (Array.isArray(value)) return value.flat().filter((v) => text(v));
  return text(value) ? [value] : [];
}

/** "MEDICAL: ILLNESS: OVERDOSE" / "MEDICAL||ILLNESS||OVERDOSE" -> ["MEDICAL", "ILLNESS", "OVERDOSE"]. */
function codeSegments(code) {
  return text(code).split(/\s*(?:\|\||:)\s*/).filter(Boolean).map((s) => s.toUpperCase());
}

/** The report's incident-type codes, primary first (final types, else initial types). */
function incidentTypeCodes(report) {
  const c = report?.modules?.core_mod_incident || {};
  const finals = asList(c.incident_final_type);
  return (finals.length ? finals : asList(c.incident_initial_type)).map(text);
}

function isCompleted(report) {
  return Boolean(report) && COMPLETED_STATUSES.includes(text(report.status));
}

function isVoided(report) {
  return report?.voided === true
    || Boolean(report?.deletedAt)
    || ["voided", "void", "deleted"].includes(text(report?.status).toLowerCase())
    || ["deleted", "voided"].includes(text(report?.lifecycleStatus).toLowerCase());
}

/** True when this write is the moment the incident became complete. */
function isCompletionTransition(before, after) {
  return isCompleted(after) && !isVoided(after) && !isCompleted(before);
}

/** Every string value anywhere under `value` (bounded). */
function allStrings(value, out = [], depth = 0) {
  if (depth > 6 || out.length > 5000) return out;
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => allStrings(v, out, depth + 1));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => allStrings(v, out, depth + 1));
  return out;
}

/** Values of keys ending in `suffix` anywhere under `value`. */
function valuesOfKey(value, suffix, out = [], depth = 0) {
  if (depth > 6 || !value || typeof value !== "object") return out;
  for (const [k, v] of Object.entries(value)) {
    if (k.endsWith(suffix) && (typeof v === "string" || typeof v === "number")) out.push(String(v));
    else if (v && typeof v === "object") valuesOfKey(v, suffix, out, depth + 1);
  }
  return out;
}

/** { year, month } from "2010-04", "04/2010", "2010-04-15", "4-2010"; null when unreadable. */
function parseBirthMonthYear(value) {
  const v = text(value);
  let m = v.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?/);
  if (m) return { year: Number(m[1]), month: Number(m[2]) };
  m = v.match(/^(\d{1,2})[/-](\d{4})$/);
  if (m) return { year: Number(m[2]), month: Number(m[1]) };
  m = v.match(/^(\d{4})$/);
  if (m) return { year: Number(m[1]), month: 12 };
  return null;
}

/** True when a person born in that month could be under 18 on `incidentDate` (YYYY-MM-DD). */
function couldBeMinor(birth, incidentDate) {
  if (!birth || !(birth.month >= 1 && birth.month <= 12)) return false;
  const [y, mo] = String(incidentDate || "").split("-").map(Number);
  if (!y || !mo) return false;
  const months = (y - birth.year) * 12 + (mo - birth.month);
  return months < 18 * 12 + 1;
}

const positive = (...values) => values.some((v) => Number(v) > 0);

/** The sensitive categories this report falls into (keys of SENSITIVE). */
function sensitiveCategories(report = {}) {
  const found = new Set();
  const codes = incidentTypeCodes(report);
  const segs = codes.map(codeSegments);
  const lastSegs = new Set(segs.map((s) => s[s.length - 1]).filter(Boolean));
  for (const [key, def] of Object.entries(SENSITIVE)) {
    if (def.codes.some((code) => lastSegs.has(code))) found.add(key);
  }
  if (segs.some((s) => s[0] === "LAWENFORCE")) found.add("law_enforcement");

  const ws = report.workspace || {};
  const cas = ws.casualties || {};
  if (positive(cas.fatalities, cas.civilianFatalities, cas.civilianDeaths, cas.ffFatalities, cas.firefighterFatalities, cas.firefighterDeaths)) {
    found.add("fatality");
  }
  const moduleStrings = allStrings(report.modules || {});
  if (moduleStrings.some((s) => /\b(INJURED_FATAL|PATIENT_DEAD_ON_ARRIVAL)\b/.test(s))) found.add("fatality");
  if (["pending", "in_progress"].includes(text(ws.investigations?.status))) found.add("law_enforcement");

  const date = text(report.incidentDate).slice(0, 10);
  if (valuesOfKey(report.modules || {}, "birth_month_year").some((b) => couldBeMinor(parseBirthMonthYear(b), date))) found.add("juvenile");
  return SENSITIVE_KEYS.filter((k) => found.has(k));
}

/** The NERIS category of the primary incident type ("" when none). */
function incidentCategory(report) {
  const primary = incidentTypeCodes(report)[0];
  return primary ? codeSegments(primary)[0] || "" : "";
}

/** The survey's public call type (logic.FEEDBACK_INCIDENT_TYPES key) for a report. */
function feedbackTypeFor(report) {
  const segs = codeSegments(incidentTypeCodes(report)[0] || "");
  const [cat, sub = "", leaf = ""] = segs;
  if (/MOTOR_VEHICLE/.test(leaf)) return "vehicle_crash";
  if (cat === "FIRE") {
    if (sub === "STRUCTURE_FIRE") return "structure_fire";
    if (sub === "TRANSPORTATION_FIRE") return "vehicle_fire";
    if (sub === "OUTSIDE_FIRE") return "outdoor_fire";
    return "fire_other";
  }
  if (sub === "ALARMS_NONMED" || sub === "FALSE_ALARM") return "fire_alarm";
  if (cat === "MEDICAL") return "medical";
  if (cat === "RESCUE") return "rescue";
  return "service";
}

/** The contact the crew recorded for the survey, normalized; null without consent. */
function incidentContact(report) {
  const sc = report?.workspace?.surveyContact;
  if (!sc || typeof sc !== "object" || sc.consent !== true) return null;
  const sms = logic.normalizeContact("sms", sc.phone);
  const email = logic.normalizeContact("email", sc.email);
  return sms || email ? { sms, email } : null;
}

/** { channel, contact } for the department's channel preference, or null when none fits. */
function chooseChannel(contacts, preference = "sms_first") {
  if (!contacts) return null;
  const order = { sms_first: ["sms", "email"], email_first: ["email", "sms"], sms: ["sms"], email: ["email"] }[preference] || ["sms", "email"];
  for (const channel of order) if (contacts[channel]) return { channel, contact: contacts[channel] };
  return null;
}

/** A stable per-contact key for the frequency ledger (server-only documents). */
function contactKey(channel, normalized) {
  return crypto.createHash("sha256").update(`community-feedback-contact:${channel}:${normalized}`).digest("hex");
}

/** The deterministic survey id for an incident: one automatic survey per report, ever. */
function autoSurveyId(reportId) {
  return `CFA-${crypto.createHash("sha256").update(`community-feedback-auto:${text(reportId)}`).digest("hex").slice(0, 40)}`;
}

/**
 * Whether the frequency cap allows another survey to this contact. `ledger` is the contact's
 * ledger entry ({ lastSurveyAt }) and `lastSurveyStatus` that survey's current status: a
 * cancelled or skipped survey doesn't count.
 */
function capAllows(ledger, lastSurveyStatus, now, capDays) {
  if (!ledger?.lastSurveyAt) return true;
  if (["cancelled", "skipped"].includes(lastSurveyStatus) || lastSurveyStatus === "missing") return true;
  const last = Date.parse(ledger.lastSurveyAt);
  if (!Number.isFinite(last)) return true;
  return now - last >= Number(capDays) * 86400000;
}

/**
 * Quiet hours in the department's time zone: no automatic sending from `start` to `end`
 * (wrapping past midnight when start > end; none when start === end).
 */
function inQuietHours(date, timeZone, start, end) {
  const s = Number(start);
  const e = Number(end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s === e) return false;
  const h = logic.hourIn(date, timeZone);
  return s > e ? h >= s || h < e : h >= s && h < e;
}

/**
 * Everything about an incident write that can be decided without the database.
 * Returns { eligible: false, reason } or { eligible: true, reportId, incidentDate,
 * incidentType, category, channel, contact, contacts, sensitive }.
 * Reasons: not_completed, disabled, no_report_id, no_type, category, sensitive, too_old, no_contact, no_channel.
 */
function evaluateIncident({ before, after, settings, now = Date.now() }) {
  if (!isCompletionTransition(before, after)) return { eligible: false, reason: "not_completed" };
  const s = normalizeAutoSurvey(settings);
  if (!s.enabled) return { eligible: false, reason: "disabled" };
  const reportId = text(after.id);
  if (!reportId) return { eligible: false, reason: "no_report_id" };
  const category = incidentCategory(after);
  if (!category) return { eligible: false, reason: "no_type" };
  if (!s.categories.includes(category)) return { eligible: false, reason: "category", category };
  const sensitive = sensitiveCategories(after);
  const blocked = sensitive.filter((k) => s.excludeSensitive.includes(k));
  if (blocked.length) return { eligible: false, reason: "sensitive", sensitive: blocked };
  const today = new Date(now).toISOString().slice(0, 10);
  const incidentDate = /^\d{4}-\d{2}-\d{2}$/.test(text(after.incidentDate).slice(0, 10)) ? text(after.incidentDate).slice(0, 10) : today;
  const ageDays = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${incidentDate}T00:00:00Z`)) / 86400000;
  if (ageDays > MAX_INCIDENT_AGE_DAYS) return { eligible: false, reason: "too_old" };
  const contacts = incidentContact(after);
  if (!contacts) return { eligible: false, reason: "no_contact" };
  const choice = chooseChannel(contacts, s.channel);
  if (!choice) return { eligible: false, reason: "no_channel" };
  return {
    eligible: true,
    reportId,
    reportNumber: text(after.reportNumber).slice(0, 120),
    incidentDate: incidentDate > today ? today : incidentDate,
    incidentType: feedbackTypeFor(after),
    category,
    channel: choice.channel,
    contact: choice.contact,
    contacts,
    sensitive,
  };
}

/** Invitation wording by template. `standard` is the original text (feedback.invitationText). */
function briefInvitation({ channel, departmentName, when, url }) {
  if (channel === "sms") return { body: `${departmentName}: how did we do on ${when}? 1-minute survey: ${url} Reply STOP to opt out.` };
  return {
    subject: `${departmentName}: how did we do?`,
    text: [`How did we do on ${when}? One minute, optional:`, url, "", `To stop these emails, open ${url}?stop=1.`].join("\n"),
  };
}

module.exports = {
  COMPLETED_STATUSES,
  MAX_INCIDENT_AGE_DAYS,
  CATEGORIES,
  CATEGORY_KEYS,
  DEFAULT_CATEGORIES,
  SENSITIVE,
  SENSITIVE_KEYS,
  CHANNELS,
  TEMPLATES,
  DEFAULT_AUTO_SURVEY,
  normalizeAutoSurvey,
  codeSegments,
  incidentTypeCodes,
  isCompleted,
  isVoided,
  isCompletionTransition,
  parseBirthMonthYear,
  couldBeMinor,
  sensitiveCategories,
  incidentCategory,
  feedbackTypeFor,
  incidentContact,
  chooseChannel,
  contactKey,
  autoSurveyId,
  capAllows,
  inQuietHours,
  evaluateIncident,
  briefInvitation,
};
