// Automatic post-incident surveys: the pure eligibility rules (completion, incident
// categories, sensitive incidents, contact and consent, channel choice, incident age),
// settings normalization, the frequency cap, quiet hours and deterministic ids.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const auto = require("../../functions/lib/parity/engagement/autoSurveyLogic.js");

const NOW = Date.parse("2026-12-15T18:00:00Z");
const ON = { enabled: true };

function report(overrides = {}) {
  const { type = "FIRE: STRUCTURE_FIRE: ROOM_AND_CONTENTS_FIRE", contact = { phone: "601-555-0101", email: "pat@example.com", consent: true }, workspace = {}, modules = {}, ...rest } = overrides;
  return {
    id: "NERIS-1",
    reportNumber: "26-0042",
    incidentDate: "2026-12-14",
    status: "Approved",
    modules: { core_mod_incident: { incident_final_type: type ? [type] : [] }, ...modules },
    workspace: { surveyContact: contact, ...workspace },
    ...rest,
  };
}
const draft = (r) => ({ ...r, status: "Needs Review" });
const evaluate = (after, { before = draft(after), settings = ON, now = NOW } = {}) => auto.evaluateIncident({ before, after, settings, now });

describe("completion", () => {
  it("fires only on the move into Approved, Ready for Submission or Submitted", () => {
    for (const status of auto.COMPLETED_STATUSES) assert.equal(auto.isCompletionTransition({ status: "Needs Review" }, { status }), true);
    assert.equal(auto.isCompletionTransition(null, { status: "Submitted" }), true);
    assert.equal(auto.isCompletionTransition({ status: "Approved" }, { status: "Submitted" }), false, "already complete");
    assert.equal(auto.isCompletionTransition({ status: "Approved" }, { status: "Approved" }), false);
    assert.equal(auto.isCompletionTransition({ status: "Draft" }, { status: "In Progress" }), false);
    assert.equal(auto.isCompletionTransition({ status: "Approved" }, null), false, "deleted");
    assert.equal(auto.isCompletionTransition({ status: "Draft" }, { status: "Approved", deletedAt: "2026-12-15" }), false);
    assert.equal(auto.isCompletionTransition({ status: "Draft" }, { status: "Approved", voided: true }), false);
  });

  it("an edit to a completed report is not a completion", () => {
    const r = report();
    assert.deepEqual(evaluate(r, { before: r }), { eligible: false, reason: "not_completed" });
  });
});

describe("settings", () => {
  it("defaults to off, with every sensitive category excluded", () => {
    const s = auto.normalizeAutoSurvey(undefined);
    assert.equal(s.enabled, false);
    assert.deepEqual(s.excludeSensitive, auto.SENSITIVE_KEYS);
    assert.deepEqual(s.categories, ["FIRE", "MEDICAL", "RESCUE", "HAZSIT", "PUBSERV"]);
    assert.equal(s.delayHours, 24);
    assert.equal(s.capDays, 90);
    assert.equal(s.channel, "sms_first");
    assert.equal(s.template, "standard");
    assert.deepEqual([s.quietStartHour, s.quietEndHour], [20, 9]);
    assert.deepEqual(evaluate(report(), { settings: {} }), { eligible: false, reason: "disabled" });
  });

  it("clamps numbers and drops unknown values", () => {
    const s = auto.normalizeAutoSurvey({
      enabled: "yes", delayHours: 9999, capDays: 0, quietStartHour: -3, quietEndHour: 40,
      categories: ["FIRE", "LAWENFORCE", "nope", "FIRE"], excludeSensitive: ["fatality", "bogus"], channel: "fax", template: "<b>",
    });
    assert.equal(s.enabled, false);
    assert.equal(s.delayHours, 168);
    assert.equal(s.capDays, 1);
    assert.deepEqual([s.quietStartHour, s.quietEndHour], [0, 23]);
    assert.deepEqual(s.categories, ["FIRE"], "law enforcement can never be chosen");
    assert.deepEqual(s.excludeSensitive, ["fatality"]);
    assert.equal(s.channel, "sms_first");
    assert.equal(s.template, "standard");
    assert.deepEqual(auto.normalizeAutoSurvey({ excludeSensitive: [] }).excludeSensitive, [], "a manager may include everything");
  });
});

describe("incident types", () => {
  it("qualifies by the primary type's category", () => {
    assert.equal(evaluate(report()).eligible, true);
    assert.deepEqual(evaluate(report({ type: "NOEMERG: FALSE_ALARM: ACCIDENTAL_ALARM" })), { eligible: false, reason: "category", category: "NOEMERG" });
    assert.equal(evaluate(report({ type: "NOEMERG: FALSE_ALARM: ACCIDENTAL_ALARM" }), { settings: { enabled: true, categories: ["NOEMERG"] } }).eligible, true);
    assert.deepEqual(evaluate(report({ type: "" })), { eligible: false, reason: "no_type" });
    assert.equal(evaluate(report({ type: "MEDICAL||ILLNESS||STROKE_CVA" })).category, "MEDICAL", "pipe-separated codes");
  });

  it("maps NERIS types to the survey's public call type", () => {
    const t = (type) => auto.feedbackTypeFor(report({ type }));
    assert.equal(t("FIRE: STRUCTURE_FIRE: CHIMNEY_FIRE"), "structure_fire");
    assert.equal(t("FIRE: TRANSPORTATION_FIRE: VEHICLE_FIRE_PASSENGER"), "vehicle_fire");
    assert.equal(t("FIRE: OUTSIDE_FIRE: TRASH_RUBBISH_FIRE"), "outdoor_fire");
    assert.equal(t("FIRE: SPECIAL_FIRE: EXPLOSION"), "fire_other");
    assert.equal(t("MEDICAL: ILLNESS: STROKE_CVA"), "medical");
    assert.equal(t("MEDICAL: INJURY: MOTOR_VEHICLE_COLLISION"), "vehicle_crash");
    assert.equal(t("HAZSIT: HAZARD_NONCHEM: MOTOR_VEHICLE_COLLISION"), "vehicle_crash");
    assert.equal(t("PUBSERV: ALARMS_NONMED: CO_ALARM"), "fire_alarm");
    assert.equal(t("RESCUE: WATER: PERSON_IN_WATER_STANDING"), "rescue");
    assert.equal(t("PUBSERV: CITIZEN_ASSIST: LIFT_ASSIST"), "service");
  });
});

describe("sensitive incidents", () => {
  const cases = [
    ["fatality", report({ type: "MEDICAL: ILLNESS: CARDIAC_ARREST" })],
    ["fatality", report({ workspace: { casualties: { fatalities: "1" } } })],
    ["fatality", report({ type: "MEDICAL: INJURY: FALL", modules: { mod_medical: { patient_evaluation_care: "PATIENT_DEAD_ON_ARRIVAL" } } })],
    ["fatality", report({ modules: { mod_casualty_nonff: [{ nonff_casualty_casualty_type: "INJURED_FATAL" }] } })],
    ["mental_health", report({ type: "MEDICAL: ILLNESS: PSYCHOLOGICAL_BEHAVIOR_ISSUES" })],
    ["mental_health", report({ type: "PUBSERV: CITIZEN_ASSIST: PERSON_IN_DISTRESS" })],
    ["overdose", report({ type: "MEDICAL: ILLNESS: OVERDOSE" })],
    ["violence", report({ type: "MEDICAL: INJURY: ASSAULT" })],
    ["violence", report({ type: "MEDICAL: INJURY: GUNSHOT_WOUND" })],
    ["law_enforcement", report({ type: "LAWENFORCE" })],
    ["law_enforcement", report({ type: "NOEMERG: FALSE_ALARM: BOMB_SCARE" })],
    ["law_enforcement", report({ workspace: { investigations: { status: "in_progress" } } })],
    ["juvenile", report({ modules: { mod_rescue_nonff: { nonff_rescue_birth_month_year: "2015-06" } } })],
    ["childbirth", report({ type: "MEDICAL: ILLNESS: PREGNANCY_CHILDBIRTH" })],
  ];

  it("detects each sensitive category and excludes it by default", () => {
    for (const [key, r] of cases) {
      assert.ok(auto.sensitiveCategories(r).includes(key), `${key}: ${JSON.stringify(r.modules)}`);
      const result = evaluate(r, { settings: { enabled: true, categories: auto.CATEGORY_KEYS } });
      assert.equal(result.eligible, false, key);
      assert.ok(["sensitive", "category"].includes(result.reason), key);
    }
  });

  it("a type found in any of the report's types counts, not only the primary", () => {
    const r = report({ type: null, modules: { core_mod_incident: { incident_final_type: ["MEDICAL: INJURY: FALL", "MEDICAL: INJURY: ASSAULT"] } } });
    assert.deepEqual(evaluate(r), { eligible: false, reason: "sensitive", sensitive: ["violence"] });
  });

  it("a department can include a category it chooses to survey", () => {
    const r = report({ type: "MEDICAL: ILLNESS: PREGNANCY_CHILDBIRTH" });
    const s = { enabled: true, excludeSensitive: auto.SENSITIVE_KEYS.filter((k) => k !== "childbirth") };
    assert.equal(evaluate(r, { settings: s }).eligible, true);
  });

  it("ordinary incidents are not flagged", () => {
    assert.deepEqual(auto.sensitiveCategories(report()), []);
    assert.deepEqual(auto.sensitiveCategories(report({ workspace: { casualties: { fatalities: "0", injuries: "2" }, investigations: { status: "complete" } } })), []);
    assert.deepEqual(auto.sensitiveCategories(report({ modules: { mod_rescue_nonff: { nonff_rescue_birth_month_year: "1980-02" } } })), []);
  });

  it("reads birth month/year in common shapes and errs toward minor at 18", () => {
    assert.deepEqual(auto.parseBirthMonthYear("2010-04"), { year: 2010, month: 4 });
    assert.deepEqual(auto.parseBirthMonthYear("04/2010"), { year: 2010, month: 4 });
    assert.deepEqual(auto.parseBirthMonthYear("2010-04-22"), { year: 2010, month: 4 });
    assert.equal(auto.parseBirthMonthYear("soon"), null);
    assert.equal(auto.couldBeMinor({ year: 2008, month: 12 }, "2026-12-14"), true, "may turn 18 later this month");
    assert.equal(auto.couldBeMinor({ year: 2008, month: 11 }, "2026-12-14"), false);
  });
});

describe("contact and channel", () => {
  it("needs the crew's consent tick and a valid phone or email", () => {
    assert.deepEqual(evaluate(report({ contact: { phone: "601-555-0101", consent: false } })), { eligible: false, reason: "no_contact" });
    assert.deepEqual(evaluate(report({ contact: { phone: "601-555-0101", consent: "true" } })), { eligible: false, reason: "no_contact" });
    assert.deepEqual(evaluate(report({ contact: { phone: "12", email: "nope", consent: true } })), { eligible: false, reason: "no_contact" });
    assert.deepEqual(evaluate(report({ contact: null })), { eligible: false, reason: "no_contact" });
  });

  it("picks the channel by the department's preference and what's on file", () => {
    const both = { sms: "+16015550101", email: "pat@example.com" };
    assert.deepEqual(auto.chooseChannel(both, "sms_first"), { channel: "sms", contact: "+16015550101" });
    assert.deepEqual(auto.chooseChannel(both, "email_first"), { channel: "email", contact: "pat@example.com" });
    assert.deepEqual(auto.chooseChannel({ sms: "", email: "pat@example.com" }, "sms_first"), { channel: "email", contact: "pat@example.com" });
    assert.equal(auto.chooseChannel({ sms: "", email: "pat@example.com" }, "sms"), null);
    assert.deepEqual(evaluate(report({ contact: { email: "pat@example.com", consent: true } }), { settings: { enabled: true, channel: "sms" } }), { eligible: false, reason: "no_channel" });
    const ok = evaluate(report());
    assert.equal(ok.channel, "sms");
    assert.equal(ok.contact, "+16015550101");
    assert.deepEqual(ok.contacts, both);
  });
});

describe("incident age and dates", () => {
  it("never surveys incidents more than 14 days old (imports, late paperwork)", () => {
    assert.deepEqual(evaluate(report({ incidentDate: "2026-11-20" })), { eligible: false, reason: "too_old" });
    assert.equal(evaluate(report({ incidentDate: "2026-12-01" })).eligible, true);
  });

  it("uses today when the report has no date, and never a future date", () => {
    assert.equal(evaluate(report({ incidentDate: "" })).incidentDate, "2026-12-15");
    assert.equal(evaluate(report({ incidentDate: "2026-12-20" })).incidentDate, "2026-12-15");
  });

  it("returns what the survey needs", () => {
    const r = evaluate(report());
    assert.equal(r.eligible, true);
    assert.equal(r.reportId, "NERIS-1");
    assert.equal(r.reportNumber, "26-0042");
    assert.equal(r.incidentType, "structure_fire");
    assert.equal(r.incidentDate, "2026-12-14");
  });
});

describe("frequency cap, quiet hours, ids", () => {
  it("allows a new survey once the cap has passed, or when the last one was cancelled or skipped", () => {
    const ledger = { lastSurveyAt: new Date(NOW - 10 * 86400000).toISOString() };
    assert.equal(auto.capAllows(null, "missing", NOW, 90), true);
    assert.equal(auto.capAllows(ledger, "sent", NOW, 90), false);
    assert.equal(auto.capAllows(ledger, "queued", NOW, 90), false);
    assert.equal(auto.capAllows(ledger, "sent", NOW, 10), true);
    assert.equal(auto.capAllows(ledger, "cancelled", NOW, 90), true);
    assert.equal(auto.capAllows(ledger, "skipped", NOW, 90), true);
    assert.equal(auto.capAllows(ledger, "missing", NOW, 90), true);
  });

  it("quiet hours wrap past midnight in the department's time zone", () => {
    const at = (iso) => new Date(iso);
    // America/Chicago is UTC-6 in December.
    assert.equal(auto.inQuietHours(at("2026-12-15T03:00:00Z"), "America/Chicago", 20, 9), true, "21:00");
    assert.equal(auto.inQuietHours(at("2026-12-15T13:00:00Z"), "America/Chicago", 20, 9), true, "07:00");
    assert.equal(auto.inQuietHours(at("2026-12-15T18:00:00Z"), "America/Chicago", 20, 9), false, "12:00");
    assert.equal(auto.inQuietHours(at("2026-12-15T18:00:00Z"), "America/Chicago", 12, 14), true, "same-day window");
    assert.equal(auto.inQuietHours(at("2026-12-15T18:00:00Z"), "America/Chicago", 9, 9), false, "no quiet hours");
  });

  it("derives one stable, path-safe survey id per report", () => {
    const id = auto.autoSurveyId("NERIS/26 0042");
    assert.match(id, /^CFA-[a-f0-9]{40}$/);
    assert.equal(auto.autoSurveyId("NERIS/26 0042"), id);
    assert.notEqual(auto.autoSurveyId("NERIS-2"), id);
    assert.notEqual(auto.contactKey("sms", "+16015550101"), auto.contactKey("email", "+16015550101"));
  });

  it("the brief template keeps the opt-out wording", () => {
    assert.match(auto.briefInvitation({ channel: "sms", departmentName: "Alpha", when: "December 14", url: "https://x/feedback/t" }).body, /Reply STOP to opt out\.$/);
    assert.match(auto.briefInvitation({ channel: "email", departmentName: "Alpha", when: "December 14", url: "https://x/feedback/t" }).text, /\?stop=1/);
  });
});
