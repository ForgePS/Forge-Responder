// Automatic post-incident community feedback surveys against the Firestore emulator:
// the NERIS report trigger queues a survey (never sends) when a report is completed and
// the automation is on; idempotent across duplicate events, re-approval, concurrent
// deliveries and the legacy list format; opt-outs and the per-contact frequency cap give
// a "skipped" record instead; sensitive incidents, the demo department and plans without
// the module get nothing; the hourly job sends automatic surveys under the automation's
// own switch and quiet hours; staff can cancel before sending; settings are validated.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/communityFeedbackAuto.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const feedback = require("./lib/parity/engagement/feedback.js");
const autoSurvey = require("./lib/parity/engagement/autoSurvey.js");
const autoLogic = require("./lib/parity/engagement/autoSurveyLogic.js");
const logic = require("./lib/parity/engagement/logic.js");

const PROJECT_ID = "demo-forge-rms";
const A = "dept-a";
const DEMO = "forge-demo";
const NOW = Date.parse("2026-12-15T18:00:00Z"); // 12:00 in Chicago
const HOUR = 3600000;
const LIST = `lists/${autoSurvey.NERIS_REPORTS_LIST}`;

let db;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: `Name of ${uid}` } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data });
let seq = 0;
const rid = () => `req${Date.now().toString(36)}${(seq += 1)}xx`;
const at = (ms) => ({ now: () => ms });

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test` });

function fakeSenders(now = NOW) {
  const sms = [];
  const email = [];
  return {
    sms,
    email,
    now: () => now,
    sendSms: async (to, body) => { sms.push({ to, body }); return { status: "sent" }; },
    sendEmail: async (message) => { email.push(message); return "sent"; },
  };
}

function report(overrides = {}) {
  const { contact = { phone: "(601) 555-0101", email: "pat@example.com", consent: true }, type = "MEDICAL: INJURY: FALL", ...rest } = overrides;
  return {
    id: "NERIS-26-0042",
    reportNumber: "26-0042",
    incidentDate: "2026-12-14",
    incidentAddress: "1 Main St",
    status: "Approved",
    modules: { core_mod_incident: { incident_final_type: [type] } },
    workspace: { surveyContact: contact, casualties: {} },
    ...rest,
  };
}

const snap = (data) => (data ? { exists: true, data: () => data } : { exists: false, data: () => undefined });
const itemEvent = (before, afterData, departmentId = A) => ({
  id: `evt-${Math.random()}`,
  params: { departmentId, itemId: encodeURIComponent((afterData || before).id) },
  data: { before: snap(before), after: snap(afterData) },
});
const complete = (r, ctx = at(NOW), departmentId = A) =>
  autoSurvey.handleReportItemWritten(db, itemEvent({ ...r, status: "Needs Review" }, r, departmentId), ctx);

async function enable(extra = {}, uid = "chief-a") {
  return feedback.saveSettings(db, req(uid, { departmentId: A, settings: { autoSurvey: { enabled: true, ...extra } } }));
}

const surveys = async (departmentId = A) => (await db.collection(`departments/${departmentId}/communityFeedbackSurveys`).get()).docs.map((d) => d.data());
const survey = async (id) => (await db.doc(`departments/${A}/communityFeedbackSurveys/${id}`).get()).data();
const audits = async (action) => (await db.collection(`departments/${A}/communityFeedbackAuditEvents`).get()).docs.map((d) => d.data()).filter((e) => !action || e.action === action);

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID });
  db = admin.firestore();
});

after(async () => {
  await admin.app().delete();
});

beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
  await Promise.all([
    db.doc(`platformDepartments/${A}`).set({ name: "Alpha Fire", status: "active" }),
    db.doc(`departments/${A}/profile/main`).set({ name: "Alpha Fire Department", timezone: "America/Chicago" }),
    db.doc(`platformDepartments/${DEMO}`).set({ name: "Demo", status: "active" }),
    member(A, "chief-a", ["fireChief"]),
    member(A, "ff1", ["firefighter"]),
    member(DEMO, "chief-demo", ["fireChief"]),
  ]);
});

describe("automatic surveys: queueing", () => {
  it("is off by default: completing a report queues nothing", async () => {
    assert.equal(await complete(report()), "disabled");
    assert.equal((await surveys()).length, 0);
    const settings = await feedback.loadSettings(db, A);
    assert.equal(settings.autoSurvey.enabled, false);
  });

  it("queues one survey, marked automatic, with the contact kept apart and an audit event", async () => {
    await enable({ delayHours: 6 });
    assert.equal(await complete(report()), "queued");
    const all = await surveys();
    assert.equal(all.length, 1);
    const s = all[0];
    assert.equal(s.id, autoLogic.autoSurveyId("NERIS-26-0042"));
    assert.equal(s.status, "queued");
    assert.equal(s.automatic, true);
    assert.equal(s.channel, "sms");
    assert.equal(s.contactMasked, "(•••) •••-0101");
    assert.equal(s.incidentType, "medical");
    assert.equal(s.incidentDate, "2026-12-14");
    assert.deepEqual(s.incidentRef, { source: "neris", id: "NERIS-26-0042", label: "26-0042" });
    assert.equal(s.sendAfter, new Date(NOW + 6 * HOUR).toISOString());
    assert.ok(!JSON.stringify(s).includes("5550101") && !JSON.stringify(s).includes("pat@example.com"), "no raw contact on the survey");
    const contact = (await db.doc(`departments/${A}/communityFeedbackContacts/${s.id}`).get()).data();
    assert.equal(contact.contact, "+16015550101");
    // Both of the person's contacts are noted for the frequency cap.
    for (const [channel, value] of [["sms", "+16015550101"], ["email", "pat@example.com"]]) {
      const ledger = (await db.doc(`departments/${A}/communityFeedbackContactLedger/${autoLogic.contactKey(channel, value)}`).get()).data();
      assert.equal(ledger.lastSurveyId, s.id);
    }
    const events = await audits("survey.autoQueue");
    assert.equal(events.length, 1);
    assert.equal(events[0].actorUid, "system");
    assert.equal(events[0].recordId, s.id);
  });

  it("uses email when the department prefers it or there is no phone", async () => {
    await enable({ channel: "email_first" });
    assert.equal(await complete(report()), "queued");
    assert.equal((await surveys())[0].channel, "email");
  });

  it("ignores edits, drafts and deletions; only the completion counts", async () => {
    await enable();
    const r = report();
    assert.equal(await autoSurvey.handleReportItemWritten(db, itemEvent(r, { ...r, incidentAddress: "2 Main St" }), at(NOW)), "ignored");
    assert.equal(await autoSurvey.handleReportItemWritten(db, itemEvent({ ...r, status: "Draft" }, { ...r, status: "Needs Review" }), at(NOW)), "ignored");
    assert.equal(await autoSurvey.handleReportItemWritten(db, itemEvent(r, null), at(NOW)), "ignored");
    assert.equal((await surveys()).length, 0);
  });

  it("skips sensitive incidents, excluded categories, missing consent and old incidents", async () => {
    await enable();
    assert.equal(await complete(report({ id: "R1", type: "MEDICAL: ILLNESS: OVERDOSE" })), "sensitive");
    assert.equal(await complete(report({ id: "R2", type: "LAWENFORCE" })), "category");
    assert.equal(await complete(report({ id: "R3", workspace: { surveyContact: { phone: "6015550101", consent: true }, casualties: { fatalities: "1" } } })), "sensitive");
    assert.equal(await complete(report({ id: "R4", contact: { phone: "6015550101", consent: false } })), "no_contact");
    assert.equal(await complete(report({ id: "R5", incidentDate: "2026-11-01" })), "too_old");
    assert.equal(await complete(report({ id: "R6", type: "NOEMERG: CANCELLED" })), "category");
    assert.equal((await surveys()).length, 0);
  });

  it("never queues for the demo department", async () => {
    await db.doc(`departments/${DEMO}/communityFeedbackSettings/main`).set({ autoSurvey: { enabled: true } });
    assert.equal(await complete(report(), at(NOW), DEMO), "demo");
    assert.equal((await surveys(DEMO)).length, 0);
  });

  it("does nothing when the plan leaves out the module", async () => {
    await enable();
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    assert.equal(await complete(report()), "module_off");
    assert.equal((await surveys()).length, 0);
  });
});

describe("automatic surveys: idempotency", () => {
  it("duplicate events, re-approval after an unlock and concurrent deliveries queue exactly once", async () => {
    await enable();
    const r = report();
    const event = itemEvent({ ...r, status: "Needs Review" }, r);
    // Three deliveries at once. Under contention the emulator can reject a transaction outright ("Transaction is
    // invalid or closed") where production Firestore retries; the trigger has retry: true, so a failed delivery is
    // delivered again, as here.
    const settled = await Promise.allSettled([
      autoSurvey.handleReportItemWritten(db, event, at(NOW)),
      autoSurvey.handleReportItemWritten(db, event, at(NOW)),
      autoSurvey.handleReportItemWritten(db, event, at(NOW)),
    ]);
    const results = [];
    for (const outcome of settled) {
      results.push(outcome.status === "fulfilled" ? outcome.value : await autoSurvey.handleReportItemWritten(db, event, at(NOW)));
    }
    assert.deepEqual(results.filter((x) => x === "queued").length, 1, JSON.stringify(results));
    assert.ok(results.every((x) => ["queued", "exists"].includes(x)));
    // Unlocked for corrections, then approved again days later.
    assert.equal(await autoSurvey.handleReportItemWritten(db, itemEvent({ ...r, status: "In Progress" }, { ...r, status: "Approved" }), at(NOW + 48 * HOUR)), "exists");
    assert.equal(await autoSurvey.handleReportItemWritten(db, itemEvent(null, r), at(NOW)), "exists");
    assert.equal((await surveys()).length, 1);
    assert.equal((await audits("survey.autoQueue")).length, 1);
  });

  it("the legacy list format maps to the same survey as the per-item format", async () => {
    await enable();
    const r = report();
    const other = report({ id: "NERIS-OTHER", status: "Draft", contact: null });
    const listEvent = {
      params: { departmentId: A },
      data: { before: snap({ items: [{ ...r, status: "Needs Review" }, other] }), after: snap({ items: [r, other] }) },
    };
    assert.deepEqual(await autoSurvey.handleReportListWritten(db, listEvent, at(NOW)), ["queued"]);
    assert.deepEqual(await autoSurvey.handleReportListWritten(db, listEvent, at(NOW)), ["exists"]);
    assert.equal(await complete(r), "exists");
    // A header that says items live in their own records is left to the item trigger.
    assert.deepEqual(await autoSurvey.handleReportListWritten(db, { params: { departmentId: A }, data: { before: snap(null), after: snap({ storage: "items" }) } }, at(NOW)), []);
    assert.equal((await surveys()).length, 1);
  });
});

describe("automatic surveys: opt-outs and the frequency cap", () => {
  it("an opted-out contact gets a skipped record, no stored contact, and nothing is sent", async () => {
    await enable();
    // Opted out of email; the survey would go by text, but the person said no.
    await db.doc(`departments/${A}/communityFeedbackOptOuts/${logic.optOutKey("email", "pat@example.com")}`).set({ channel: "email", source: "survey page" });
    assert.equal(await complete(report()), "skipped:opted_out");
    const s = (await surveys())[0];
    assert.equal(s.status, "skipped");
    assert.equal(s.skipReason, "opted_out");
    assert.equal((await db.doc(`departments/${A}/communityFeedbackContacts/${s.id}`).get()).exists, false);
    assert.equal((await audits("survey.autoSkip")).length, 1);
    assert.equal(await complete(report()), "exists", "idempotent");
    const ctx = fakeSenders(NOW + 30 * HOUR);
    assert.deepEqual(await feedback.sendDue(db, ctx), { sent: 0 });
    await expectCode(feedback.sendSurvey(db, req("chief-a", { departmentId: A, surveyId: s.id }), ctx), "failed-precondition");
  });

  it("an opt-out recorded after queueing is honoured at send time", async () => {
    await enable();
    assert.equal(await complete(report()), "queued");
    await db.doc(`departments/${A}/communityFeedbackOptOuts/${logic.optOutKey("sms", "+16015550101")}`).set({ channel: "sms", source: "sms reply" });
    const ctx = fakeSenders(NOW + 30 * HOUR);
    assert.deepEqual(await feedback.sendDue(db, ctx), { sent: 0 });
    assert.equal(ctx.sms.length, 0);
    assert.equal((await surveys())[0].status, "opted_out");
  });

  it("one survey per contact per N days, counting staff surveys; cancelled ones don't count", async () => {
    await enable({ capDays: 30 });
    assert.equal(await complete(report({ id: "R1" })), "queued");
    // Same person, matched by email alone.
    assert.equal(await complete(report({ id: "R2", contact: { email: "PAT@example.com", consent: true } }), at(NOW + 24 * HOUR)), "skipped:recently_surveyed");
    // Cancelling the first survey frees the person up again.
    await feedback.cancelSurvey(db, req("chief-a", { departmentId: A, surveyId: autoLogic.autoSurveyId("R1") }));
    assert.equal(await complete(report({ id: "R3" }), at(NOW + 48 * HOUR)), "queued");
    // After the cap has passed a new incident is surveyed.
    assert.equal(await complete(report({ id: "R4", incidentDate: "2027-01-20" }), at(Date.parse("2027-01-21T18:00:00Z"))), "queued");

    // A survey staff sent by hand counts toward the cap too.
    const staffCtx = fakeSenders();
    await feedback.createSurvey(db, req("chief-a", {
      departmentId: A, requestId: rid(), incidentType: "medical", incidentDate: "2026-12-14", channel: "sms", contact: "601-555-0199", origin: "https://rms.example.test",
    }), staffCtx);
    assert.equal(await complete(report({ id: "R5", contact: { phone: "6015550199", consent: true } })), "skipped:recently_surveyed");
  });
});

describe("automatic surveys: sending and cancelling", () => {
  it("the hourly job sends automatic surveys after the delay, outside quiet hours, while the automation is on", async () => {
    await enable({ delayHours: 24, quietStartHour: 20, quietEndHour: 9, template: "brief" });
    assert.equal(await complete(report()), "queued");
    const id = autoLogic.autoSurveyId("NERIS-26-0042");
    // Not yet due.
    assert.deepEqual(await feedback.sendDue(db, fakeSenders(NOW + 2 * HOUR)), { sent: 0 });
    // Due, but 21:00 in Chicago: quiet hours.
    assert.deepEqual(await feedback.sendDue(db, fakeSenders(NOW + 33 * HOUR)), { sent: 0 });
    // Due at noon, but the automation was switched off (staff automatic sending is irrelevant).
    await feedback.saveSettings(db, req("chief-a", { departmentId: A, settings: { autoSendEnabled: true, autoSurvey: { enabled: false } } }));
    assert.deepEqual(await feedback.sendDue(db, fakeSenders(NOW + 48 * HOUR)), { sent: 0 });
    await feedback.saveSettings(db, req("chief-a", { departmentId: A, settings: { autoSendEnabled: false, autoSurvey: { enabled: true, template: "brief" } } }));
    const ctx = fakeSenders(NOW + 48 * HOUR);
    assert.deepEqual(await feedback.sendDue(db, ctx), { sent: 1 });
    assert.equal(ctx.sms.length, 1);
    assert.equal(ctx.sms[0].to, "+16015550101");
    assert.match(ctx.sms[0].body, /^Alpha Fire Department: how did we do on December 14\? 1-minute survey: .*\/feedback\/[A-Za-z0-9_-]{43} Reply STOP to opt out\.$/);
    const s = await survey(id);
    assert.equal(s.status, "sent");
    const send = (await audits("survey.send"))[0];
    assert.equal(send.actorName, "Automatic post-incident survey");
    // Sent once only.
    assert.deepEqual(await feedback.sendDue(db, fakeSenders(NOW + 49 * HOUR)), { sent: 0 });
  });

  it("staff can cancel an automatic survey before it goes out", async () => {
    await enable();
    assert.equal(await complete(report()), "queued");
    const id = autoLogic.autoSurveyId("NERIS-26-0042");
    await expectCode(feedback.cancelSurvey(db, req("ff1", { departmentId: A, surveyId: id })), "permission-denied");
    await feedback.cancelSurvey(db, req("chief-a", { departmentId: A, surveyId: id }));
    assert.equal((await survey(id)).status, "cancelled");
    const ctx = fakeSenders(NOW + 48 * HOUR);
    assert.deepEqual(await feedback.sendDue(db, ctx), { sent: 0 });
    assert.equal(ctx.sms.length, 0);
    assert.equal(await complete(report()), "exists", "a cancelled survey is not re-queued by a later event");
  });

  it("the demo department's queued surveys are never texted", async () => {
    // Even if something queued one there by hand, sending logs instead of texting.
    await db.doc(`departments/${DEMO}/communityFeedbackSettings/main`).set({ autoSurvey: { enabled: true } });
    await db.doc(`departments/${DEMO}/communityFeedbackSurveys/CFA-demo`).set({ id: "CFA-demo", status: "queued", automatic: true, channel: "sms", incidentDate: "2026-12-14", sendAfter: "" });
    await db.doc(`departments/${DEMO}/communityFeedbackContacts/CFA-demo`).set({ channel: "sms", contact: "+16015550101" });
    const ctx = fakeSenders(NOW);
    await feedback.sendDue(db, ctx);
    assert.equal(ctx.sms.length, 0);
  });
});

describe("automatic surveys: settings", () => {
  it("managers save validated settings; leaving the automation out keeps it as it was", async () => {
    await enable({ delayHours: 999, categories: ["FIRE", "LAWENFORCE"], excludeSensitive: ["fatality"], channel: "carrier pigeon", capDays: 14 });
    let s = (await feedback.loadSettings(db, A)).autoSurvey;
    assert.equal(s.enabled, true);
    assert.equal(s.delayHours, 168);
    assert.deepEqual(s.categories, ["FIRE"]);
    assert.deepEqual(s.excludeSensitive, ["fatality"]);
    assert.equal(s.channel, "sms_first");
    assert.equal(s.capDays, 14);
    await feedback.saveSettings(db, req("chief-a", { departmentId: A, settings: { followUpEnabled: false } }));
    s = (await feedback.loadSettings(db, A)).autoSurvey;
    assert.equal(s.enabled, true);
    assert.deepEqual(s.excludeSensitive, ["fatality"]);
    const events = await audits("settings.save");
    assert.ok(events.some((e) => /post-incident surveys on/.test(e.summary)));
  });

  it("only community feedback managers can change them", async () => {
    await expectCode(enable({}, "ff1"), "permission-denied");
    await expectCode(feedback.saveSettings(db, req(null, { departmentId: A, settings: { autoSurvey: { enabled: true } } })), "unauthenticated");
  });
});
