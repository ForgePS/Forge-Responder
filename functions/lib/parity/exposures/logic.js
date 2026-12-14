/**
 * Health & exposure records: pure rules shared by the callables (./service.js) and the
 * unit tests. No Firestore here. The browser mirrors the lists and the due-date rules in
 * src/lib/exposures/exposureLogic.js (tests/unit/exposures.test.mjs checks they match).
 */

class ExposureRuleError extends Error {}

const fail = (message) => { throw new ExposureRuleError(message); };
const text = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));

// ---------------------------------------------------------------- value lists

const EXPOSURE_TYPES = {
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

const EXPOSURE_ROUTES = {
  inhalation: "Inhalation",
  skin: "Skin contact",
  eyes: "Eyes / mucous membrane",
  ingestion: "Ingestion",
  needlestick: "Needlestick or sharps",
  bodyFluid: "Body fluid splash",
  noise: "Noise (hearing)",
  unknown: "Unknown",
};

const PPE_WORN = {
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

const PPE_CONDITIONS = {
  intact: "Intact",
  contaminated: "Contaminated",
  damaged: "Damaged",
  improper: "Not worn correctly",
  unknown: "Not checked",
};

const SCBA_USE = {
  entire: "Worn on air the entire time",
  partial: "Worn on air part of the time",
  none: "Not worn",
  notApplicable: "Not applicable",
};

const MEDICAL_EVALUATION = {
  notNeeded: "Not needed",
  recommended: "Recommended",
  completed: "Completed",
  declined: "Declined by member",
};

const EXPOSURE_STATUSES = {
  reported: "Reported",
  reviewed: "Reviewed",
  closed: "Closed",
  voided: "Voided",
};

const FOLLOW_UP_STATUSES = { open: "Open", done: "Done", cancelled: "Cancelled" };

/**
 * Health record states. Officers' records are "active" when saved. A member's own record
 * (source "member") starts "pending" and becomes "active" when an officer verifies it, or
 * "rejected" (with a reason); the member may "withdraw" it while it is pending. Only
 * active records count toward due dates and required records (countsTowardDue).
 */
const HEALTH_RECORD_STATUSES = {
  active: "On file",
  pending: "Awaiting verification",
  rejected: "Not accepted",
  withdrawn: "Withdrawn",
  voided: "Voided",
};

/** Health record types with their default interval in months (0 = no repeat). */
const HEALTH_RECORD_TYPES = {
  physical: { label: "Annual medical exam (NFPA 1582)", months: 12 },
  fitness: { label: "Fitness evaluation (NFPA 1583)", months: 12 },
  cancerScreening: { label: "Cancer screening", months: 12 },
  vaccination: { label: "Vaccination", months: 0 },
  respiratorClearance: { label: "Respirator medical clearance", months: 12 },
  hearing: { label: "Hearing test (audiogram)", months: 12 },
  tbScreening: { label: "TB screening", months: 12 },
  other: { label: "Other", months: 0 },
};

/** Common subtypes. Vaccines carry their own repeat interval. */
const HEALTH_SUBTYPES = {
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

const HEALTH_RESULTS = {
  cleared: "Cleared for duty",
  restricted: "Cleared with restrictions",
  notCleared: "Not cleared",
  pending: "Results pending",
  completed: "Completed",
  followUp: "Needs follow-up",
};

const DEFAULT_SETTINGS = Object.freeze({
  dueSoonDays: 30,
  memberHealthRecords: true,
  requiredTypes: ["physical", "respiratorClearance"],
  intervals: Object.fromEntries(Object.entries(HEALTH_RECORD_TYPES).map(([k, v]) => [k, v.months])),
});

const LIMITS = Object.freeze({
  substances: 15,
  followUps: 25,
  gearItems: 30,
  documents: 20,
  description: 4000,
  symptoms: 2000,
  notes: 2000,
});

// ---------------------------------------------------------------- dates

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

function cleanDateValue(value, label, { required = false } = {}) {
  const v = text(value, 10);
  if (!v) {
    if (required) fail(`${label} is required.`);
    return "";
  }
  if (!isDate(v)) fail(`${label} must be a date (YYYY-MM-DD).`);
  return v;
}

/** A YYYY-MM-DD date plus whole months, clamped to the month's last day (Jan 31 + 1 month = Feb 28/29). */
function addMonths(date, months) {
  if (!isDate(date) || !months) return "";
  const [y, m, d] = date.split("-").map(Number);
  const total = (m - 1) + Number(months);
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD); negative when `to` is earlier. */
function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

/** Overdue / dueSoon / ok for a due date, or "" when there is none. */
function dueStatus(dueDate, today, dueSoonDays = DEFAULT_SETTINGS.dueSoonDays) {
  if (!isDate(dueDate || "")) return "";
  const days = daysBetween(today, dueDate);
  if (days < 0) return "overdue";
  if (days <= dueSoonDays) return "dueSoon";
  return "ok";
}

// ---------------------------------------------------------------- CAS numbers

/** A CAS Registry Number with a valid check digit (e.g. 50-00-0 formaldehyde), normalized; "" when empty. */
function normalizeCas(value) {
  const v = text(value, 20).replace(/\s+/g, "");
  if (!v) return "";
  const m = /^(\d{2,7})-?(\d{2})-?(\d)$/.exec(v);
  if (!m) return null;
  const digits = `${m[1]}${m[2]}`;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) sum += Number(digits[digits.length - 1 - i]) * (i + 1);
  if (sum % 10 !== Number(m[3])) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

// ---------------------------------------------------------------- input cleaning

const pickKey = (value, list, label, fallback) => {
  const v = text(value, 40);
  if (Object.hasOwn(list, v)) return v;
  if (!v && fallback !== undefined) return fallback;
  return fail(`Choose a ${label} from the list.`);
};

const pickKeys = (values, list, label) => {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) fail(`${label} must be a list.`);
  const out = [...new Set(values.map((v) => text(v, 40)))].filter(Boolean);
  for (const v of out) if (!Object.hasOwn(list, v)) fail(`Choose ${label.toLowerCase()} from the list.`);
  return out;
};

const bool = (v) => v === true;

function cleanSubstances(values) {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) fail("Substances must be a list.");
  const out = [];
  for (const raw of values) {
    const name = text(raw?.name, 120);
    const casRaw = text(raw?.casNumber, 20);
    if (!name && !casRaw) continue;
    const casNumber = normalizeCas(casRaw);
    if (casNumber === null) fail(`"${casRaw}" isn't a valid CAS number (format 1234-56-7, with a matching check digit).`);
    if (!name) fail("Name each substance.");
    out.push({ name, casNumber, unNumber: text(raw?.unNumber, 8).replace(/^UN/i, "") });
  }
  if (out.length > LIMITS.substances) fail(`List at most ${LIMITS.substances} substances.`);
  return out;
}

function cleanGearItemIds(values) {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) fail("Gear items must be a list.");
  const ids = [...new Set(values.map((v) => text(v, 120)).filter(Boolean))];
  for (const id of ids) if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) fail("A gear item id isn't valid.");
  if (ids.length > LIMITS.gearItems) fail(`Link at most ${LIMITS.gearItems} gear items.`);
  return ids;
}

/**
 * The exposure fields a member or officer may set when reporting or editing an
 * exposure. Member, incident link, follow-ups, review and status are handled by the
 * service. `today` (YYYY-MM-DD) refuses dates in the future.
 */
function cleanExposureFields(input = {}, today) {
  const type = pickKey(input.type, EXPOSURE_TYPES, "type of exposure");
  const occurredDate = cleanDateValue(input.occurredDate, "Date of exposure", { required: true });
  if (today && occurredDate > today) fail("The date of exposure can't be in the future.");
  const occurredTime = text(input.occurredTime, 5);
  if (occurredTime && !isTime(occurredTime)) fail("Time must be HH:MM (24-hour).");
  let durationMinutes = null;
  if (input.durationMinutes !== undefined && input.durationMinutes !== null && input.durationMinutes !== "") {
    durationMinutes = Number(input.durationMinutes);
    if (!Number.isInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > 7 * 24 * 60) {
      fail("Duration must be whole minutes (up to a week).");
    }
  }
  const substances = cleanSubstances(input.substances);
  const decon = input.decon || {};
  const medical = input.medicalEvaluation || {};
  const medicalStatus = pickKey(medical.status, MEDICAL_EVALUATION, "medical evaluation status", "notNeeded");
  const medicalDate = cleanDateValue(medical.date, "Medical evaluation date");
  if (medicalStatus === "completed" && !medicalDate) fail("Give the date of the medical evaluation.");
  const fields = {
    type,
    otherType: type === "other" ? text(input.otherType, 120) : "",
    occurredDate,
    occurredTime,
    durationMinutes,
    location: text(input.location, 200),
    activity: text(input.activity, 200),
    routes: pickKeys(input.routes, EXPOSURE_ROUTES, "Routes of exposure"),
    substances,
    agent: text(input.agent, 200),
    ppeWorn: pickKeys(input.ppeWorn, PPE_WORN, "PPE worn"),
    ppeCondition: pickKey(input.ppeCondition, PPE_CONDITIONS, "PPE condition", "unknown"),
    scbaUse: pickKey(input.scbaUse, SCBA_USE, "SCBA use", "notApplicable"),
    scbaNote: text(input.scbaNote, 300),
    decon: {
      grossOnScene: bool(decon.grossOnScene),
      skinWipes: bool(decon.skinWipes),
      showerWithinHour: bool(decon.showerWithinHour),
      gearBagged: bool(decon.gearBagged),
      gearAdvancedCleaning: bool(decon.gearAdvancedCleaning),
      note: text(decon.note, 500),
    },
    gearItemIds: cleanGearItemIds(input.gearItemIds),
    symptoms: text(input.symptoms, LIMITS.symptoms),
    description: text(input.description, LIMITS.description),
    medicalEvaluation: {
      status: medicalStatus,
      date: medicalDate,
      provider: text(medical.provider, 160),
      outcome: text(medical.outcome, 1000),
    },
  };
  if (type === "other" && !fields.otherType) fail("Say what the exposure was.");
  if (type === "hazmat" && !substances.length && !fields.agent) fail("Name the chemical (and its CAS number if you have it).");
  return fields;
}

function cleanFollowUp(input = {}) {
  const action = text(input.action, 300);
  if (!action) fail("Say what needs to be done.");
  return {
    action,
    dueDate: cleanDateValue(input.dueDate, "Due date"),
    status: pickKey(input.status, FOLLOW_UP_STATUSES, "follow-up status", "open"),
    note: text(input.note, 500),
    assignedTo: text(input.assignedTo, 120),
  };
}

function cleanHealthRecordFields(input = {}, today, settings = DEFAULT_SETTINGS) {
  const type = pickKey(input.type, HEALTH_RECORD_TYPES, "type of health record");
  const subtypes = HEALTH_SUBTYPES[type] || null;
  let subtype = "";
  if (subtypes) {
    subtype = pickKey(input.subtype, subtypes, type === "vaccination" ? "vaccine" : "screening");
  }
  const otherLabel = text(input.otherLabel, 120);
  if ((type === "other" || subtype === "other") && !otherLabel) fail("Say what it was.");
  const date = cleanDateValue(input.date, "Date", { required: true });
  if (today && date > today) fail("The date can't be in the future. Record it once it's done.");
  const result = pickKey(input.result, HEALTH_RESULTS, "result", "completed");
  let nextDueDate = cleanDateValue(input.nextDueDate, "Next due");
  if (nextDueDate && nextDueDate <= date) fail("Next due must be after the date.");
  const doseRaw = input.doseNumber;
  let doseNumber = null;
  if (doseRaw !== undefined && doseRaw !== null && doseRaw !== "") {
    doseNumber = Number(doseRaw);
    if (!Number.isInteger(doseNumber) || doseNumber < 1 || doseNumber > 10) fail("Dose number must be 1 to 10.");
  }
  const dueComputed = !nextDueDate;
  if (!nextDueDate) nextDueDate = addMonths(date, intervalMonths(type, subtype, settings));
  return {
    type,
    subtype,
    otherLabel: type === "other" || subtype === "other" ? otherLabel : "",
    date,
    result,
    restrictions: result === "restricted" ? text(input.restrictions, 500) : "",
    provider: text(input.provider, 160),
    doseNumber: type === "vaccination" ? doseNumber : null,
    nextDueDate,
    nextDueComputed: dueComputed && Boolean(nextDueDate),
    notes: text(input.notes, LIMITS.notes),
  };
}

/**
 * Months until the next one is due: a vaccine's own interval; a named cancer screening's
 * own interval; anything else the department's interval for the type (0 = no repeat).
 */
function intervalMonths(type, subtype, settings = DEFAULT_SETTINGS) {
  const sub = HEALTH_SUBTYPES[type]?.[subtype];
  if (type === "vaccination") return sub?.months || 0;
  if (type === "cancerScreening" && sub && subtype !== "other") return sub.months;
  const months = settings?.intervals?.[type];
  return Number.isFinite(months) ? months : HEALTH_RECORD_TYPES[type]?.months || 0;
}

function cleanSettings(input = {}) {
  const dueSoonDays = Number(input.dueSoonDays ?? DEFAULT_SETTINGS.dueSoonDays);
  if (!Number.isInteger(dueSoonDays) || dueSoonDays < 1 || dueSoonDays > 180) fail("Warn between 1 and 180 days ahead.");
  const intervals = {};
  for (const key of Object.keys(HEALTH_RECORD_TYPES)) {
    const raw = input.intervals?.[key];
    const months = raw === undefined || raw === null || raw === "" ? DEFAULT_SETTINGS.intervals[key] : Number(raw);
    if (!Number.isInteger(months) || months < 0 || months > 120) fail("Intervals must be 0 to 120 months.");
    intervals[key] = months;
  }
  const requiredTypes = pickKeys(input.requiredTypes ?? DEFAULT_SETTINGS.requiredTypes, HEALTH_RECORD_TYPES, "Required records");
  const memberHealthRecords = input.memberHealthRecords === undefined ? DEFAULT_SETTINGS.memberHealthRecords : input.memberHealthRecords === true;
  return { dueSoonDays, memberHealthRecords, intervals, requiredTypes };
}

/** The department's settings with defaults for anything not saved. */
function withDefaults(settings) {
  const s = settings || {};
  return {
    dueSoonDays: Number.isInteger(s.dueSoonDays) ? s.dueSoonDays : DEFAULT_SETTINGS.dueSoonDays,
    memberHealthRecords: s.memberHealthRecords !== false,
    intervals: { ...DEFAULT_SETTINGS.intervals, ...(s.intervals || {}) },
    requiredTypes: Array.isArray(s.requiredTypes) ? s.requiredTypes : [...DEFAULT_SETTINGS.requiredTypes],
  };
}

// ---------------------------------------------------------------- status changes

/**
 * Next status for an officer's action on an exposure, or a thrown rule error.
 * review: reported -> reviewed; close: reviewed -> closed (no open follow-ups);
 * reopen: reviewed|closed -> reported; void: anything but voided -> voided.
 */
function nextStatus(record, action) {
  const status = record.status || "reported";
  if (status === "voided") fail("This record was voided and can't be changed.");
  switch (action) {
    case "review":
      if (status !== "reported") fail("Only a newly reported exposure can be reviewed.");
      return "reviewed";
    case "close": {
      if (status !== "reviewed") fail("Review the exposure before closing it.");
      const open = (record.followUps || []).filter((f) => f.status === "open");
      if (open.length) fail(`Finish or cancel the ${open.length} open follow-up${open.length === 1 ? "" : "s"} first.`);
      return "closed";
    }
    case "reopen":
      if (status === "reported") fail("This exposure is already open.");
      return "reported";
    case "void":
      return "voided";
    default:
      return fail("Choose review, close, reopen or void.");
  }
}

// ---------------------------------------------------------------- member health records

/** True when a health record counts toward due dates and required records: officer-entered or verified. */
function countsTowardDue(record) {
  return Boolean(record) && (!record.status || record.status === "active");
}

/**
 * Why a member may not edit or withdraw this health record, or "" when they may:
 * "notOwn" (someone else's, or one an officer entered) or "notPending" (already
 * verified, rejected, withdrawn or voided: only officers change it now).
 */
function memberChangeBlock(record, caller) {
  if (!record || record.source !== "member" || !isOwnRecord(record, caller)) return "notOwn";
  if (record.status !== "pending") return "notPending";
  return "";
}

/** Next status when an officer verifies or rejects a member's record. */
function nextVerificationStatus(record, action) {
  if (!record || record.source !== "member") fail("Only records members added themselves need verifying.");
  if (record.status !== "pending") fail(`This record is ${String(HEALTH_RECORD_STATUSES[record.status] || record.status).toLowerCase()}, not awaiting verification.`);
  if (action === "verify") return "active";
  if (action === "reject") return "rejected";
  return fail("Choose verify or reject.");
}

/** True when the record belongs to this member (by sign-in or by linked personnel record). */
function isOwnRecord(record, { uid, personnelId }) {
  if (!record) return false;
  if (uid && record.memberUid && record.memberUid === uid) return true;
  return Boolean(personnelId && record.personnelId && record.personnelId === personnelId);
}

/** Storage folder for a record's documents: parity/<dept>/exposures/<owner uid or "unlinked">/<recordId>/ */
function documentPrefix(departmentId, record) {
  return `parity/${departmentId}/exposures/${record.memberUid || "unlinked"}/${record.id}/`;
}

const DOCUMENT_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const DOCUMENT_NAME = /^[A-Za-z0-9_-]{8,64}\.(pdf|jpg|png|webp)$/;
const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;

module.exports = {
  ExposureRuleError,
  EXPOSURE_TYPES,
  EXPOSURE_ROUTES,
  PPE_WORN,
  PPE_CONDITIONS,
  SCBA_USE,
  MEDICAL_EVALUATION,
  EXPOSURE_STATUSES,
  FOLLOW_UP_STATUSES,
  HEALTH_RECORD_STATUSES,
  HEALTH_RECORD_TYPES,
  HEALTH_SUBTYPES,
  HEALTH_RESULTS,
  DEFAULT_SETTINGS,
  LIMITS,
  DOCUMENT_TYPES,
  DOCUMENT_NAME,
  MAX_DOCUMENT_BYTES,
  isDate,
  addMonths,
  daysBetween,
  dueStatus,
  normalizeCas,
  cleanExposureFields,
  cleanFollowUp,
  cleanHealthRecordFields,
  intervalMonths,
  cleanSettings,
  withDefaults,
  nextStatus,
  isOwnRecord,
  countsTowardDue,
  memberChangeBlock,
  nextVerificationStatus,
  documentPrefix,
};
