/**
 * PPE & SCBA due-date reminders: the rules, with no Firestore access.
 *
 *   - which gear is due (advanced inspection, advanced cleaning, SCBA flow test, cylinder
 *     hydrostatic test, retirement) within the department's lead time, or overdue
 *   - which members' facepiece fit tests are due (their latest passing test only)
 *   - the dedupe key: one reminder per item (or member), due kind, due date and state
 *     ("soon" while inside the lead time, "overdue" on or after the due date). A member is
 *     told once when something comes due and once more when it becomes overdue; recording
 *     the work moves the due date, which starts a new cycle.
 *   - the member's email and the managers' digest (plain text)
 *
 * reminders.js reads Firestore, sends the email and keeps the log (ppeReminderLog).
 */
const logic = require("./logic");

const DEFAULT_REMINDERS = Object.freeze({ enabled: false, leadDays: 14, recipients: [] });
const LEAD_DAYS_LIMITS = [1, 90];
const MAX_RECIPIENTS = 20;
const EMAIL_PATTERN = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
/** The digest lists at most this many lines; the rest are counted. */
const DIGEST_MAX_LINES = 200;

class ReminderSettingsError extends Error {}

/** Reminder settings as stored on ppeSettings/config.reminders. Throws ReminderSettingsError. */
function cleanReminderSettings(input = {}) {
  const enabled = input.enabled === true;
  let leadDays = DEFAULT_REMINDERS.leadDays;
  if (input.leadDays !== undefined && input.leadDays !== null && input.leadDays !== "") {
    const n = Number(input.leadDays);
    const [min, max] = LEAD_DAYS_LIMITS;
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new ReminderSettingsError(`Reminder lead time must be a whole number of days from ${min} to ${max}.`);
    }
    leadDays = n;
  }
  const raw = Array.isArray(input.recipients) ? input.recipients : String(input.recipients || "").split(/[;,\s]+/);
  const recipients = [...new Set(raw.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean))];
  if (recipients.length > MAX_RECIPIENTS) throw new ReminderSettingsError(`List at most ${MAX_RECIPIENTS} digest recipients.`);
  const invalid = recipients.filter((e) => e.length > 254 || !EMAIL_PATTERN.test(e));
  if (invalid.length) throw new ReminderSettingsError(`Not an email address: ${invalid.slice(0, 3).join(", ")}`);
  return { enabled, leadDays, recipients };
}

/** Stored settings (possibly missing or old) with defaults filled in; never throws. */
function readReminderSettings(stored = {}) {
  try {
    return cleanReminderSettings(stored || {});
  } catch {
    return { ...DEFAULT_REMINDERS, enabled: stored?.enabled === true };
  }
}

/** "overdue" (on or before today), "soon" (within leadDays) or "". */
function reminderState(date, today, leadDays) {
  if (!logic.isIsoDate(date)) return "";
  const days = logic.daysBetween(today, date);
  if (days <= 0) return "overdue";
  if (days <= leadDays) return "soon";
  return "";
}

/** A Firestore document id for one reminder: what, which, which due date, which state. */
function reminderKey({ kind, subjectId, dueKind, date, state }) {
  const safe = (v) => String(v || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
  return `${kind === "fit" ? "F" : "I"}-${safe(subjectId)}-${safe(dueKind)}-${safe(date)}-${safe(state)}`;
}

/**
 * Reminder entries for gear. `items` are ppeItems documents ({ id, ...data }); each keeps
 * its due dates in `due` (worked out by the server when it last changed). Retired items
 * have nothing due. Returns entries soonest first.
 */
function itemReminderEntries(items = [], { today = logic.isoDate(), leadDays = DEFAULT_REMINDERS.leadDays, settings = logic.DEFAULT_SETTINGS } = {}) {
  const out = [];
  for (const item of items) {
    if (!item || item.status === "retired") continue;
    const due = item.due || logic.computeDue(item, settings);
    for (const dueKind of logic.DUE_KINDS) {
      const date = due[dueKind];
      const state = reminderState(date, today, leadDays);
      if (!state) continue;
      const entry = {
        kind: "item",
        subjectId: item.id,
        dueKind,
        label: logic.DUE_LABELS[dueKind],
        date,
        state,
        itemId: item.id,
        itemNumber: item.itemNumber || "",
        category: item.category || "",
        description: [logic.CATEGORY_LABELS[item.category] || "Item", item.itemNumber].filter(Boolean).join(" "),
        makeModel: [item.manufacturer, item.model].filter(Boolean).join(" "),
        personId: item.assigneePersonId || "",
        uid: item.assigneeUid || "",
        assigneeName: item.assignee?.kind === "member" ? item.assignee.personName || "" : "",
        where: item.assignee?.kind === "pool" ? `${item.assignee.stationName || "Station"} pool` : "",
        status: item.status || "",
      };
      entry.key = reminderKey(entry);
      out.push(entry);
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.description.localeCompare(b.description));
}

/**
 * Fit test reminders: each member's latest test (by test date, then entry time); when it
 * passed and its next due date is within the lead time or past, one entry. A latest test
 * that failed is left to the SCBA page (the member needs a new test, not a reminder).
 */
function fitTestReminderEntries(tests = [], { today = logic.isoDate(), leadDays = DEFAULT_REMINDERS.leadDays, settings = logic.DEFAULT_SETTINGS } = {}) {
  const latest = new Map();
  for (const t of tests) {
    if (!t?.personId) continue;
    const prior = latest.get(t.personId);
    if (!prior || `${t.testedOn}|${t.createdAt || ""}` > `${prior.testedOn}|${prior.createdAt || ""}`) latest.set(t.personId, t);
  }
  const out = [];
  for (const t of latest.values()) {
    if (t.result !== "pass") continue;
    const date = t.nextDue || logic.fitTestDue(t, settings);
    const state = reminderState(date, today, leadDays);
    if (!state) continue;
    const entry = {
      kind: "fit",
      subjectId: t.personId,
      dueKind: "fitTest",
      label: "SCBA fit test",
      date,
      state,
      itemId: "",
      itemNumber: "",
      category: "",
      description: "Facepiece fit test",
      makeModel: [t.facepiece?.make, t.facepiece?.model, t.facepiece?.size].filter(Boolean).join(" "),
      personId: t.personId,
      uid: "",
      assigneeName: t.personName || "",
      where: "",
      status: "",
    };
    entry.key = reminderKey(entry);
    out.push(entry);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.assigneeName.localeCompare(b.assigneeName));
}

/** Statuses after which a reminder is not sent again (failed or unconfigured sends are retried). */
const FINAL_STATUSES = ["sent", "logged", "demo", "no_email", "no_member", "no_recipient", "skipped"];
const isFinal = (part) => Boolean(part && FINAL_STATUSES.includes(part.status));

/**
 * Which entries still need the member's email and which still need the managers' digest,
 * given the log documents already kept (keyed by entry key).
 */
function pendingReminders(entries = [], log = new Map()) {
  const member = [];
  const managers = [];
  for (const entry of entries) {
    const prior = log.get(entry.key) || null;
    if (!isFinal(prior?.member)) member.push(entry);
    if (!isFinal(prior?.managers)) managers.push(entry);
  }
  return { member, managers };
}

/** Entries grouped by who they're for: personId when known, else the linked uid. Pools and unassigned gear are left out. */
function groupByMember(entries = []) {
  const groups = new Map();
  for (const entry of entries) {
    const id = entry.personId ? `p:${entry.personId}` : entry.uid ? `u:${entry.uid}` : "";
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, { personId: entry.personId, uid: entry.uid, name: entry.assigneeName, entries: [] });
    groups.get(id).entries.push(entry);
  }
  return groups;
}

function whenText(entry, today) {
  const days = logic.daysBetween(today, entry.date);
  if (entry.dueKind === "retirement") {
    if (days < 0) return `past its retirement date (${entry.date})`;
    if (days === 0) return `reaches its retirement date today (${entry.date})`;
    return `reaches its retirement date ${entry.date} (in ${days} day${days === 1 ? "" : "s"})`;
  }
  if (days < 0) return `overdue since ${entry.date}`;
  if (days === 0) return `due today (${entry.date})`;
  return `due ${entry.date} (in ${days} day${days === 1 ? "" : "s"})`;
}

function entryLine(entry, today, { withAssignee = false } = {}) {
  const what = entry.kind === "fit" ? "SCBA fit test" : `${entry.description}${entry.makeModel ? ` (${entry.makeModel})` : ""}: ${entry.label.toLowerCase()}`;
  const who = withAssignee ? (entry.assigneeName || entry.where || "unassigned") : "";
  return `- ${what} ${whenText(entry, today)}${who ? ` — ${who}` : ""}`;
}

const oneLine = (value, max = 120) => String(value || "").replace(/[\r\n]+/g, " ").trim().slice(0, max);

/** The member's email: their own gear (and fit test) that's due or overdue. */
function memberEmail({ departmentName = "", personName = "", entries = [], today = logic.isoDate(), link = "" }) {
  const dept = oneLine(departmentName) || "Your department";
  const overdue = entries.filter((e) => e.state === "overdue").length;
  const subject = overdue
    ? `${dept}: ${overdue} PPE item${overdue === 1 ? " is" : "s are"} overdue`
    : `${dept}: PPE coming due`;
  const lines = [
    `${personName ? `Hi ${oneLine(personName, 80)},` : "Hello,"}`,
    "",
    `${dept} tracks care and testing of your gear under NFPA 1850. This is due:`,
    "",
    ...entries.map((e) => entryLine(e, today)),
    "",
    "Talk to your PPE officer about getting it inspected, cleaned or tested. Gear past its retirement date should come out of service.",
  ];
  if (link) lines.push("", `See your gear in My PPE: ${link}`);
  lines.push("", "You get this email because your department turned on PPE reminders. You'll hear once when something comes due and once if it becomes overdue.");
  return { subject, text: lines.join("\n") };
}

/** The managers' digest: what came due or became overdue since the last digest, plus totals. */
function managerDigest({ departmentName = "", entries = [], totals = null, today = logic.isoDate(), link = "" }) {
  const dept = oneLine(departmentName) || "Your department";
  const overdue = entries.filter((e) => e.state === "overdue");
  const soon = entries.filter((e) => e.state === "soon");
  const subject = `${dept}: PPE reminders — ${overdue.length} overdue, ${soon.length} coming due`;
  const lines = [`PPE and SCBA reminders for ${dept}, ${today}.`, ""];
  if (totals) {
    lines.push(`Right now: ${totals.overdue} overdue and ${totals.soon} coming due within ${totals.leadDays} days (gear and fit tests).`, "");
  }
  let shown = 0;
  const section = (title, list) => {
    if (!list.length) return;
    lines.push(`${title} (${list.length}):`);
    for (const e of list) {
      if (shown >= DIGEST_MAX_LINES) break;
      lines.push(entryLine(e, today, { withAssignee: true }));
      shown += 1;
    }
    lines.push("");
  };
  section("Newly overdue", overdue);
  section("Coming due", soon);
  const hidden = entries.length - shown;
  if (hidden > 0) lines.push(`…and ${hidden} more. See the Compliance tab for the full list.`, "");
  if (link) lines.push(`Open PPE & Gear: ${link}`, "");
  lines.push("Each item appears in a digest once when it comes due and once if it becomes overdue. Change reminder settings in PPE & Gear > Settings.");
  return { subject, text: lines.join("\n") };
}

module.exports = {
  DEFAULT_REMINDERS,
  LEAD_DAYS_LIMITS,
  MAX_RECIPIENTS,
  DIGEST_MAX_LINES,
  FINAL_STATUSES,
  ReminderSettingsError,
  cleanReminderSettings,
  readReminderSettings,
  reminderState,
  reminderKey,
  itemReminderEntries,
  fitTestReminderEntries,
  pendingReminders,
  groupByMember,
  memberEmail,
  managerDigest,
};
