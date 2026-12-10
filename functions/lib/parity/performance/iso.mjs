/**
 * ISO Fire Suppression Rating Schedule training report (pure): each member's hours in the
 * schedule's training categories for a year, the gaps against its targets, and an
 * estimate of the training credit. ISO's own review decides the real credit; this shows
 * where the records stand.
 *
 * Hours come from approved (or locked) training records only, with each attendee's
 * credited hours computed the same way as the Training module (src/lib/training/
 * trainingHours.js creditedHoursFor; a unit test keeps the two in step).
 */
import { ISO_CATEGORIES, ISO_PREFIRE_POINTS, safePattern } from "./settings.mjs";

const VERIFIED = new Set(["approved", "locked"]);
const CREDITED = new Set(["present", "partial"]);
const text = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const blank = (v) => v === "" || v === undefined || v === null;

function minutesOfDay(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text(hhmm));
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Same as trainingHours.instructionalHours. */
export function instructionalHours(record = {}) {
  const explicit = Number(record.durationHours);
  if (!blank(record.durationHours) && Number.isFinite(explicit)) return round2(Math.max(0, explicit));
  const start = minutesOfDay(record.startTime);
  const end = minutesOfDay(record.endTime);
  if (start === null || end === null) return 0;
  let minutes = end - start;
  if (minutes <= 0) minutes += 24 * 60;
  minutes -= Math.max(0, Number(record.breakMinutes) || 0);
  return minutes <= 0 ? 0 : round2(minutes / 60);
}

/** Same as trainingHours.creditedHoursFor. */
export function creditedHours(participant = {}, record = {}) {
  if (!CREDITED.has(participant.attendance)) return 0;
  const cap = instructionalHours(record);
  const own = Number(participant.creditedHours);
  if (blank(participant.creditedHours) || !Number.isFinite(own)) return cap;
  return round2(Math.min(Math.max(0, own), cap));
}

export const isVerifiedRecord = (record) => VERIFIED.has(record?.status);

/** Which ISO categories a training record's hours count toward (before the member's role is considered). */
export function recordCategories(record = {}, iso) {
  const discipline = text(record.discipline);
  const type = text(record.type);
  const facilityRe = safePattern(iso.facilityWords);
  const where = [record.location, record.resourceName, record.facility, record.site, record.liveFire?.site].map((v) => text(v)).join(" ");
  const out = new Set();
  if (!iso.companyExcludes.includes(discipline)) out.add("company");
  if (record.trainingFacility === true || /live fire/i.test(type) || /live fire/i.test(text(record.deliveryMethod)) || (facilityRe && where && facilityRe.test(where))) out.add("facilities");
  if (discipline === "Officer Development") out.add("officer");
  if (discipline === "Driver/Operator") out.add("driver");
  if (discipline === "HazMat") out.add("hazmat");
  return out;
}

const INACTIVE = /inactive|retired|separated|terminated|resigned|deceased|former/i;

function personName(p = {}) {
  return text([p.firstName, p.lastName].filter(Boolean).join(" ") || p.name || p.displayName || p.id, 120);
}

/** The members ISO counts, with the roles that add categories. */
export function isoRoster(personnel = [], iso, year) {
  const officerRe = safePattern(iso.officerRanks);
  const driverRe = safePattern(iso.driverRanks);
  const excludeRe = iso.excludeRanks ? safePattern(iso.excludeRanks) : null;
  const yearEnd = `${year}-12-31`;
  const recruitFrom = `${Number(year) - 1}-12-31`;
  return personnel
    .filter((p) => p && text(p.id) && !INACTIVE.test(text(p.status)))
    .filter((p) => !(excludeRe && excludeRe.test(`${text(p.rank)} ${text(p.position)}`)))
    .map((p) => {
      const role = `${text(p.rank)} ${text(p.position)}`;
      const hire = text(p.hireDate, 10);
      return {
        personId: text(p.id, 120),
        name: personName(p),
        rank: text(p.rank, 60),
        station: text(p.station, 60),
        shift: text(p.shift, 60),
        hireDate: hire,
        officer: Boolean(officerRe?.test(role)),
        driver: Boolean(driverRe?.test(role)),
        // Hired during the year: recruit training is counted for their first year.
        recruit: /^\d{4}-\d{2}-\d{2}$/.test(hire) && hire > recruitFrom && hire <= yearEnd,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @param {{ records: object[], personnel: object[], year: string|number, settings: object, asOf?: string }} input
 *   settings = normalizeAccreditationSettings(); asOf "YYYY-MM-DD" prorates targets for the current year.
 */
export function isoTrainingReport({ records = [], personnel = [], year, settings, asOf = "" }) {
  const iso = settings.iso;
  const y = String(year);
  const roster = isoRoster(personnel, iso, y);
  const byId = new Map(roster.map((m) => [m.personId, { ...m, hours: Object.fromEntries(ISO_CATEGORIES.map((c) => [c.key, 0])), companyMonths: Array(12).fill(0) }]));
  let used = 0;
  let unverified = 0;
  for (const record of records) {
    const date = text(record.date, 10);
    if (!date.startsWith(y)) continue;
    if (!isVerifiedRecord(record)) { unverified += 1; continue; }
    used += 1;
    const categories = recordCategories(record, iso);
    const month = Number(date.slice(5, 7)) - 1;
    for (const p of record.participants || []) {
      const member = byId.get(text(p.personId, 120));
      if (!member) continue;
      const h = creditedHours(p, record);
      if (!h) continue;
      for (const key of categories) member.hours[key] = round2(member.hours[key] + h);
      if (categories.has("company") && month >= 0 && month < 12) member.companyMonths[month] = round2(member.companyMonths[month] + h);
      // A recruit's first-year training counts toward recruit hours whatever its subject.
      if (member.recruit && (!member.hireDate || date >= member.hireDate)) member.hours.recruit = round2(member.hours.recruit + h);
    }
  }

  // The share of the year that has passed (1 for a past year), for "on track" figures.
  const elapsed = asOf && asOf.startsWith(y)
    ? Math.min(1, Math.max(1 / 12, (Number(asOf.slice(5, 7)) - 1 + Number(asOf.slice(8, 10)) / 31) / 12))
    : 1;
  const applies = (m, key) => (key === "officer" ? m.officer : key === "driver" ? m.driver : key === "recruit" ? m.recruit : true);
  const members = [...byId.values()].map((m) => {
    const gaps = {};
    for (const c of ISO_CATEGORIES) {
      if (!applies(m, c.key)) continue;
      const target = iso.targets[c.key];
      gaps[c.key] = round2(Math.max(0, target - m.hours[c.key]));
    }
    return {
      ...m,
      monthsMet: m.companyMonths.filter((h) => h >= iso.companyMonthlyHours).length,
      gaps,
      onTrack: Object.fromEntries(ISO_CATEGORIES.filter((c) => applies(m, c.key)).map((c) => [c.key, m.hours[c.key] >= iso.targets[c.key] * elapsed])),
    };
  });

  const categories = ISO_CATEGORIES.map((c) => {
    const eligible = members.filter((m) => applies(m, c.key));
    const target = iso.targets[c.key];
    const points = iso.points[c.key];
    const share = eligible.length && target > 0
      ? eligible.reduce((s, m) => s + Math.min(1, m.hours[c.key] / target), 0) / eligible.length
      : null;
    return {
      key: c.key,
      label: c.label,
      per: c.per,
      target,
      points,
      eligible: eligible.length,
      averageHours: eligible.length ? round2(eligible.reduce((s, m) => s + m.hours[c.key], 0) / eligible.length) : null,
      membersMeeting: eligible.filter((m) => m.hours[c.key] >= target).length,
      share: share === null ? null : Math.round(share * 1000) / 10,
      earned: share === null ? null : round2(points * share),
    };
  });
  const counted = categories.filter((c) => c.earned !== null);
  const earned = round2(counted.reduce((s, c) => s + c.earned, 0));
  const possible = round2(categories.reduce((s, c) => s + c.points, 0));
  return {
    year: y,
    asOf: asOf || "",
    elapsedShare: Math.round(elapsed * 1000) / 1000,
    members,
    categories,
    earnedPoints: earned,
    possiblePoints: possible,
    prefirePlanningPoints: ISO_PREFIRE_POINTS,
    /** Out of ISO's 9 training points; pre-fire planning inspections (12 of 100) are not counted here. */
    creditEstimate: round2((earned / 100) * 9),
    recordsUsed: used,
    recordsUnverified: unverified,
  };
}

/** One member's own hours (portal "My Training"): this year, last year, and by ISO category this year. */
export function memberTrainingHours(records = [], personId, settings, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const y = today.slice(0, 4);
  const last = String(Number(y) - 1);
  const since12 = `${Number(y) - 1}${today.slice(4)}`;
  const out = { thisYear: 0, lastYear: 0, last12Months: 0, pending: 0, byCategory: Object.fromEntries(ISO_CATEGORIES.map((c) => [c.key, 0])), byDiscipline: {} };
  for (const record of records) {
    const p = (record.participants || []).find((x) => text(x.personId, 120) === text(personId, 120));
    if (!p) continue;
    const h = creditedHours(p, record);
    if (!h) continue;
    const date = text(record.date, 10);
    if (!isVerifiedRecord(record)) {
      if (date.startsWith(y)) out.pending = round2(out.pending + h);
      continue;
    }
    if (date.startsWith(y)) {
      out.thisYear = round2(out.thisYear + h);
      for (const key of recordCategories(record, settings.iso)) out.byCategory[key] = round2(out.byCategory[key] + h);
      const d = text(record.discipline) || "Other";
      out.byDiscipline[d] = round2((out.byDiscipline[d] || 0) + h);
    }
    if (date.startsWith(last)) out.lastYear = round2(out.lastYear + h);
    if (date > since12 && date <= today) out.last12Months = round2(out.last12Months + h);
  }
  delete out.byCategory.recruit;
  return out;
}
