// Engagement (Culture Check and community feedback) against the Firestore emulator.
// Culture Check: invitations, the member's own interview (start, answer, finish, delete),
// names scrubbed, no identity stored, nobody else reaching an individual's answers,
// closing unlinks answers from members, the anonymity floor on summaries, and the
// identifiability check on what the AI writes.
// Community feedback: hashed expiring tokens, what the public page reveals, one
// response per survey, scoring, the AI follow-up's limits and stop requests, opt-outs
// (survey page and STOP texts), the demo guard, automatic sending only when switched on,
// replies, permissions and rate limits.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/engagement.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const culture = require("./lib/parity/engagement/culture.js");
const feedback = require("./lib/parity/engagement/feedback.js");
const logic = require("./lib/parity/engagement/logic.js");

const PROJECT_ID = "demo-forge-rms";
const A = "dept-a";
const B = "dept-b";
const DEMO = "forge-demo";
const FIREFIGHTERS = ["ff1", "ff2", "ff3", "ff4", "ff5", "ff6"];

let db;
const auth = (uid) => ({ uid, token: { email: `${uid}@example.test`, name: `Name of ${uid}` } });
const req = (uid, data) => ({ auth: uid ? auth(uid) : undefined, data });
const pub = (data) => ({ data, rawRequest: { ip: "203.0.113.7", headers: {} } });
let seq = 0;
const rid = () => `req${Date.now().toString(36)}${(seq += 1)}xx`;

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds, displayName) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test`, displayName });

/** A fake Anthropic client: answers by task (recognized from the system prompt) and records each request. */
function fakeClient(overrides = {}) {
  const calls = [];
  const answer = (system) => {
    if (/stay interviewer/.test(system)) return overrides.interview || { acknowledgement: "Thanks, that helps.", followUp: false, followUpQuestion: "", crisis: false };
    if (/anonymous stay-interview round/.test(system)) {
      return overrides.summary || {
        overview: "Morale is steady. Jordan Smith is unhappy. Members said the overtime on b shift is crushing me and my family has noticed.",
        areas: logic.CULTURE_AREA_KEYS.map((key) => ({ key, score: 3.7, summary: `Mixed views on ${key}.`, themes: ["staffing"] })),
        strengths: ["Crews look out for each other."],
        concerns: ["Overtime is wearing people down."],
        suggestedActions: [{ area: "workload", action: "Review mandatory overtime rules.", why: "Several members raised it." }],
        representativeComments: ["Captain Dawson should listen more."],
      };
    }
    if (/follow-up questions about their recent experience/.test(system)) return overrides.followUp || { message: "What could we have done better?", done: false };
    if (/community feedback surveys a fire department received/.test(system)) return { results: [] };
    if (/draft a short reply/.test(system)) return { reply: "Thank you for your kind words." };
    return {};
  };
  return {
    calls,
    beta: {
      messages: {
        create: async (body) => {
          calls.push(body);
          const out = typeof overrides.dynamic === "function" ? overrides.dynamic(body) : null;
          return { stop_reason: "end_turn", model: "claude-opus-5-5", content: [{ type: "text", text: JSON.stringify(out || answer(body.system)) }] };
        },
      },
    },
  };
}

function fakeSenders() {
  const sms = [];
  const email = [];
  return {
    sms,
    email,
    sendSms: async (to, body) => {
      sms.push({ to, body });
      return { status: "sent", sid: `SM${sms.length}` };
    },
    sendEmail: async (message) => {
      email.push(message);
      return "sent";
    },
  };
}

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
  feedback._addressHits.clear();
  await Promise.all([
    db.doc(`platformDepartments/${A}`).set({ name: "Alpha Fire", status: "active" }),
    db.doc(`departments/${A}/profile/main`).set({ name: "Alpha Fire Department", timezone: "America/Chicago" }),
    db.doc(`platformDepartments/${DEMO}`).set({ name: "Demo", status: "active" }),
    member(A, "chief-a", ["fireChief"], "Pat Chief"),
    member(A, "officer-a", ["companyOfficer"], "Alex Rivera"),
    ...FIREFIGHTERS.map((uid, i) => member(A, uid, ["firefighter"], ["Jordan Smith", "Casey Nguyen", "Morgan Lee", "Riley Ortiz", "Taylor Brooks", "Jamie Park"][i])),
    member(B, "chief-b", ["fireChief"], "Other Chief"),
    member(DEMO, "chief-demo", ["fireChief"], "Demo Chief"),
  ]);
});

// ---------------------------------------------------------------- Culture Check

async function openRound(invited = FIREFIGHTERS, departmentId = A, uid = "chief-a") {
  const { roundId } = await culture.saveRound(db, req(uid, { departmentId, round: { title: "Fall check-in", opensOn: "2026-12-01", closesOn: "2026-12-20", invitedUids: invited } }));
  await culture.setRoundStatus(db, req(uid, { departmentId, roundId, status: "open" }));
  return roundId;
}

/** Answer every question (rating 4 and a short answer) until the interview is finished. */
async function completeInterview(uid, roundId, ctx = {}, answer = (i) => `Answer ${i} from the member about the job.`) {
  let { interview } = await culture.interviewTurn(db, req(uid, { departmentId: A, roundId }), ctx);
  let i = 0;
  while (interview.status !== "completed") {
    ({ interview } = await culture.interviewTurn(db, req(uid, { departmentId: A, roundId, message: answer(i), rating: interview.askRating ? 4 : undefined }), ctx));
    i += 1;
    assert.ok(i < 20, "the interview should finish");
  }
  return interview;
}

const interviewDocs = async (departmentId = A) => (await db.collection(`departments/${departmentId}/cultureInterviews`).get()).docs;

describe("Culture Check rounds", () => {
  it("only Culture Check managers create, open and close rounds; other departments can't", async () => {
    await expectCode(culture.saveRound(db, req("ff1", { departmentId: A, round: { title: "X", inviteAll: true } })), "permission-denied");
    await expectCode(culture.saveRound(db, req("officer-a", { departmentId: A, round: { title: "X", inviteAll: true } })), "permission-denied");
    await expectCode(culture.saveRound(db, req("chief-b", { departmentId: A, round: { title: "X", inviteAll: true } })), "permission-denied");
    const { roundId } = await culture.saveRound(db, req("chief-a", { departmentId: A, round: { title: "All hands", inviteAll: true } }));
    const round = (await db.doc(`departments/${A}/cultureRounds/${roundId}`).get()).data();
    assert.equal(round.status, "draft");
    assert.equal(round.invitedCount, 8); // the chief, the officer and six firefighters
    await expectCode(culture.setRoundStatus(db, req("ff1", { departmentId: A, roundId, status: "open" })), "permission-denied");
  });

  it("is refused when the plan leaves out AI Agents", async () => {
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(culture.saveRound(db, req("chief-a", { departmentId: A, round: { title: "X", inviteAll: true } })), "permission-denied", /plan/);
    await expectCode(culture.getMyCheckIns(db, req("ff1", { departmentId: A })), "permission-denied", /plan/);
  });
});

describe("Culture Check interviews", () => {
  it("a member finishes an interview; answers are scrubbed and no identity is stored", async () => {
    const roundId = await openRound();
    const client = fakeClient();
    const done = await completeInterview("ff1", roundId, { getClient: () => client },
      (i) => (i === 0 ? "Casey Nguyen and Captain Dawson play favorites. Text me at 601-555-0100." : `Answer ${i}`));
    assert.equal(done.status, "completed");
    assert.equal(Object.keys(done.ratings).length, 6);
    const first = done.turns.find((t) => t.by === "member");
    assert.doesNotMatch(first.text, /Casey|Nguyen|Dawson|601-555/);
    assert.match(first.text, /\[name removed\]/);

    const docs = await interviewDocs();
    assert.equal(docs.length, 1);
    const raw = JSON.stringify(docs[0].data());
    for (const secret of ["ff1", "ff1@example.test", "Jordan Smith", "Name of ff1"]) assert.ok(!raw.includes(secret), `interview must not hold ${secret}`);
    assert.ok(!docs[0].id.includes("ff1"));
    assert.match(docs[0].data().startedOn, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(docs[0].data().model, "claude-opus-5-5");
    // Only the member's area and scrubbed answer go to the AI, never their name.
    assert.ok(client.calls.length >= 6);
    for (const c of client.calls) assert.ok(!JSON.stringify(c).includes("Jordan"));

    const round = (await db.doc(`departments/${A}/cultureRounds/${roundId}`).get()).data();
    assert.deepEqual(round.progress, { completedCount: null, belowFloor: true });
  });

  it("works without the AI, with the standard questions", async () => {
    const roundId = await openRound();
    const done = await completeInterview("ff2", roundId, {});
    assert.equal(done.status, "completed");
    assert.equal(done.turns.filter((t) => t.by === "interviewer").length, 2 + 7);
  });

  it("asks a follow-up when the AI wants one and adds crisis resources when needed", async () => {
    const roundId = await openRound();
    const client = fakeClient({ interview: { acknowledgement: "That sounds hard.", followUp: true, followUpQuestion: "What would help most?", crisis: false } });
    await culture.interviewTurn(db, req("ff1", { departmentId: A, roundId }), { getClient: () => client });
    let { interview } = await culture.interviewTurn(db, req("ff1", { departmentId: A, roundId, message: "Leadership is distant.", rating: 2 }), { getClient: () => client });
    assert.equal(interview.stage, "followup");
    assert.match(interview.turns.at(-1).text, /What would help most\?/);
    ({ interview } = await culture.interviewTurn(db, req("ff1", { departmentId: A, roundId, message: "Honestly I've thought about suicide after bad calls." }), { getClient: () => client }));
    assert.match(interview.turns.at(-1).text, /988/);
  });

  it("only invited members take part, and only in their own interview", async () => {
    const roundId = await openRound(["ff1", "ff2"]);
    await expectCode(culture.interviewTurn(db, req("ff3", { departmentId: A, roundId }), {}), "permission-denied", /invited/);
    await expectCode(culture.interviewTurn(db, req("chief-b", { departmentId: A, roundId }), {}), "permission-denied");
    await culture.interviewTurn(db, req("ff1", { departmentId: A, roundId }), {});
    await culture.interviewTurn(db, req("ff1", { departmentId: A, roundId, message: "My own words here", rating: 3 }), {});
    // ff2 sees only their own (not started) interview, never ff1's.
    const mine = await culture.getMyCheckIns(db, req("ff2", { departmentId: A }));
    assert.equal(mine.rounds.length, 1);
    assert.equal(mine.rounds[0].interview, null);
    const ff1 = await culture.getMyCheckIns(db, req("ff1", { departmentId: A }));
    assert.match(JSON.stringify(ff1.rounds[0].interview.turns), /My own words here/);
  });

  it("a chief can't read anyone's answers through any callable", async () => {
    const roundId = await openRound([...FIREFIGHTERS, "chief-a"]);
    await completeInterview("ff1", roundId, {}, () => "Secret answer only ff1 wrote");
    const chiefView = await culture.getMyCheckIns(db, req("chief-a", { departmentId: A }));
    assert.ok(!JSON.stringify(chiefView).includes("Secret answer"));
    assert.equal(chiefView.rounds[0].interview, null);
    // Deleting or finishing works only on the caller's own interview.
    assert.deepEqual(await culture.deleteMyInterview(db, req("chief-a", { departmentId: A, roundId })), { deleted: false });
    assert.equal((await interviewDocs()).length, 1);
    // Nothing a manager calls returns the interview: the round and settings carry no answers.
    const round = (await db.doc(`departments/${A}/cultureRounds/${roundId}`).get()).data();
    assert.ok(!JSON.stringify(round).includes("Secret answer"));
  });

  it("members delete their own answers until the round closes", async () => {
    const roundId = await openRound();
    await completeInterview("ff1", roundId, {});
    assert.deepEqual(await culture.deleteMyInterview(db, req("ff1", { departmentId: A, roundId })), { deleted: true });
    assert.equal((await interviewDocs()).length, 0);
    await completeInterview("ff1", roundId, {});
    await culture.setRoundStatus(db, req("chief-a", { departmentId: A, roundId, status: "closed" }));
    await expectCode(culture.deleteMyInterview(db, req("ff1", { departmentId: A, roundId })), "failed-precondition", /closed/);
    await expectCode(culture.interviewTurn(db, req("ff1", { departmentId: A, roundId, message: "more" }), {}), "failed-precondition");
    assert.deepEqual((await culture.getMyCheckIns(db, req("ff1", { departmentId: A }))).rounds, []);
  });

  it("closing unlinks answers from members and drops unfinished interviews", async () => {
    const roundId = await openRound();
    await completeInterview("ff1", roundId, {});
    await culture.interviewTurn(db, req("ff2", { departmentId: A, roundId }), {});
    const linkedId = (await interviewDocs()).map((d) => d.id);
    await culture.setRoundStatus(db, req("chief-a", { departmentId: A, roundId, status: "closed" }));
    const docs = await interviewDocs();
    assert.equal(docs.length, 1);
    assert.ok(!linkedId.includes(docs[0].id));
    assert.equal(docs[0].data().closed, true);
    assert.ok(!(await db.doc(`departments/${A}/cultureRoundKeys/${roundId}`).get()).exists);
    const round = (await db.doc(`departments/${A}/cultureRounds/${roundId}`).get()).data();
    assert.equal(round.status, "closed");
    assert.equal(round.summaryAllowed, false);
  });
});

describe("Culture Check summaries", () => {
  it("are refused below the anonymity floor and while the round is open", async () => {
    const roundId = await openRound();
    for (const uid of ["ff1", "ff2", "ff3", "ff4"]) await completeInterview(uid, roundId, {});
    const ctx = { getClient: () => fakeClient() };
    await expectCode(culture.summarizeRound(db, req("chief-a", { departmentId: A, roundId }), ctx), "failed-precondition", /Close the check-in/);
    await culture.setRoundStatus(db, req("chief-a", { departmentId: A, roundId, status: "closed" }));
    await expectCode(culture.summarizeRound(db, req("chief-a", { departmentId: A, roundId }), ctx), "failed-precondition", /at least 5/);
    assert.ok(!(await db.doc(`departments/${A}/cultureSummaries/${roundId}`).get()).exists);
  });

  it("a raised floor applies, and can't be set below 5", async () => {
    await culture.saveSettings(db, req("chief-a", { departmentId: A, settings: { minimumResponses: 2 } }));
    assert.equal((await db.doc(`departments/${A}/cultureSettings/main`).get()).data().minimumResponses, 5);
    await culture.saveSettings(db, req("chief-a", { departmentId: A, settings: { minimumResponses: 6 } }));
    const roundId = await openRound();
    for (const uid of FIREFIGHTERS.slice(0, 5)) await completeInterview(uid, roundId, {});
    await culture.setRoundStatus(db, req("chief-a", { departmentId: A, roundId, status: "closed" }));
    await expectCode(culture.summarizeRound(db, req("chief-a", { departmentId: A, roundId }), { getClient: () => fakeClient() }), "failed-precondition", /at least 6/);
  });

  it("are written from 5+ finished interviews, with names and verbatim quotes removed", async () => {
    const roundId = await openRound();
    for (const uid of FIREFIGHTERS.slice(0, 5)) {
      await completeInterview(uid, roundId, {}, (i) => (i === 2 ? "Honestly the overtime on B shift is crushing me and my family has noticed it" : `Answer number ${i}`));
    }
    const round = (await db.doc(`departments/${A}/cultureRounds/${roundId}`).get()).data();
    assert.deepEqual(round.progress, { completedCount: 5, belowFloor: false });
    await culture.setRoundStatus(db, req("chief-a", { departmentId: A, roundId, status: "closed" }));
    await expectCode(culture.summarizeRound(db, req("ff1", { departmentId: A, roundId }), { getClient: () => fakeClient() }), "permission-denied");
    const client = fakeClient();
    const result = await culture.summarizeRound(db, req("chief-a", { departmentId: A, roundId }), { getClient: () => client });
    assert.equal(result.interviewCount, 5);
    assert.ok(result.identifiabilityCheck.namesRemoved >= 2);
    assert.equal(result.identifiabilityCheck.quotesRemoved, 1);
    const summary = (await db.doc(`departments/${A}/cultureSummaries/${roundId}`).get()).data();
    const raw = JSON.stringify(summary);
    for (const bad of ["Jordan", "Smith", "Dawson", "crushing me and my family"]) assert.ok(!raw.includes(bad), `summary must not contain ${bad}`);
    assert.equal(summary.ratings.leadership.average, 4);
    assert.equal(summary.model, "claude-opus-5-5");
    assert.equal(summary.draft, true);
    assert.equal(summary.areas.length, 6);
    // What went to the AI: answers without names, uids or emails.
    const sent = JSON.stringify(client.calls[0]);
    for (const bad of ["ff1", "example.test", "Jordan"]) assert.ok(!sent.includes(bad));
    await culture.reviewSummary(db, req("chief-a", { departmentId: A, roundId, leadershipNotes: "Discuss at staff meeting." }));
    assert.equal((await db.doc(`departments/${A}/cultureSummaries/${roundId}`).get()).data().draft, false);
  });
});

// ---------------------------------------------------------------- Community feedback

async function createSurvey(extra = {}, uid = "chief-a", departmentId = A, ctx = fakeSenders()) {
  const result = await feedback.createSurvey(db, req(uid, {
    departmentId, requestId: rid(), incidentType: "medical", incidentDate: "2026-12-08", channel: "sms", contact: "(601) 555-0101",
    incidentRef: { source: "pcr", id: "PCR-26-0042", label: "26-0042" }, origin: "https://rms.forgepublicsafety.com", ...extra,
  }), ctx);
  return { result, ctx };
}
const tokenFromSms = (ctx) => ctx.sms.at(-1).body.match(/\/feedback\/([A-Za-z0-9_-]+)/)[1];
const survey = async (id, departmentId = A) => (await db.doc(`departments/${departmentId}/communityFeedbackSurveys/${id}`).get()).data();

describe("community feedback: sending", () => {
  it("staff send a survey by text; only the token's hash and a masked contact are kept", async () => {
    const { result, ctx } = await createSurvey();
    assert.equal(result.status, "sent");
    assert.equal(result.url, undefined);
    assert.equal(ctx.sms.length, 1);
    assert.equal(ctx.sms[0].to, "+16015550101");
    assert.match(ctx.sms[0].body, /Reply STOP/);
    assert.match(ctx.sms[0].body, /^Alpha Fire Department:/);
    const token = tokenFromSms(ctx);
    assert.equal(token.length, 43);
    const s = await survey(result.surveyId);
    assert.equal(s.status, "sent");
    assert.equal(s.contactMasked, "(•••) •••-0101");
    assert.ok(!JSON.stringify(s).includes("555-0101") && !JSON.stringify(s).includes("5550101"));
    assert.ok(!JSON.stringify(s).includes(token));
    const t = (await db.doc(`departments/${A}/communityFeedbackTokens/${result.surveyId}`).get()).data();
    assert.equal(t.tokenHash, logic.hashToken(token));
    assert.ok(Date.parse(t.expiresAt) > Date.now() + 13 * 86400000);
  });

  it("needs manageCommunityFeedback; viewers and other departments can't send", async () => {
    await expectCode(createSurvey({}, "officer-a"), "permission-denied");
    await expectCode(createSurvey({}, "ff1"), "permission-denied");
    await expectCode(createSurvey({}, "chief-b"), "permission-denied");
    await expectCode(createSurvey({ contact: "555-01" }), "invalid-argument", /mobile/);
    await expectCode(createSurvey({ incidentType: "arson investigation" }), "invalid-argument", /call type/);
  });

  it("the demo department never sends; staff get the link instead", async () => {
    const ctx = fakeSenders();
    const { result } = await createSurvey({}, "chief-demo", DEMO, ctx);
    assert.equal(ctx.sms.length, 0);
    assert.equal(result.status, "link_ready");
    assert.match(result.url, /^https:\/\/rms\.forgepublicsafety\.com\/feedback\/[A-Za-z0-9_-]{43}$/);
    assert.match(result.message, /demo/i);
  });

  it("queues only when automatic sending is on, and the hourly job sends in local daytime", async () => {
    await expectCode(createSurvey({ send: "queue" }), "failed-precondition", /Automatic sending is off/);
    await feedback.saveSettings(db, req("chief-a", { departmentId: A, settings: { autoSendEnabled: true, autoSendDelayHours: 1 } }));
    const ctx = fakeSenders();
    const { result } = await createSurvey({ send: "queue" }, "chief-a", A, ctx);
    assert.equal(result.status, "queued");
    assert.equal(ctx.sms.length, 0);
    const later = Date.now() + 2 * 3600000;
    const nightCtx = { ...ctx, now: () => Date.parse("2026-12-11T05:00:00Z") + 30 * 86400000 }; // 23:00 Chicago
    assert.deepEqual(await feedback.sendDue(db, nightCtx), { sent: 0 });
    // Switched off again: nothing goes out even when due.
    await feedback.saveSettings(db, req("chief-a", { departmentId: A, settings: { autoSendEnabled: false } }));
    const dayNow = (() => { const d = new Date(later); d.setUTCHours(17, 0, 0, 0); return d.getTime() < later ? d.getTime() + 86400000 : d.getTime(); })();
    assert.deepEqual(await feedback.sendDue(db, { ...ctx, now: () => dayNow }), { sent: 0 });
    await feedback.saveSettings(db, req("chief-a", { departmentId: A, settings: { autoSendEnabled: true } }));
    assert.deepEqual(await feedback.sendDue(db, { ...ctx, now: () => dayNow }), { sent: 1 });
    assert.equal(ctx.sms.length, 1);
    assert.equal((await survey(result.surveyId)).status, "sent");
  });

  it("re-sending replaces the link; the old one stops working", async () => {
    const { result, ctx } = await createSurvey();
    const first = tokenFromSms(ctx);
    await feedback.sendSurvey(db, req("chief-a", { departmentId: A, surveyId: result.surveyId }), ctx);
    const second = tokenFromSms(ctx);
    assert.notEqual(first, second);
    await expectCode(feedback.publicGetSurvey(db, pub({ token: first }), {}), "not-found");
    assert.equal((await feedback.publicGetSurvey(db, pub({ token: second }), {})).ok, true);
  });
});

describe("community feedback: the public survey", () => {
  it("reveals only the department, incident date and call type", async () => {
    const { ctx } = await createSurvey();
    const view = await feedback.publicGetSurvey(db, pub({ token: tokenFromSms(ctx) }), {});
    assert.deepEqual(Object.keys(view).sort(), ["departmentName", "followUp", "incidentDate", "incidentTypeLabel", "ok", "questions", "submitted"]);
    assert.equal(view.incidentDate, "2026-12-08");
    assert.equal(view.incidentTypeLabel, "Medical call");
    assert.equal(view.departmentName, "Alpha Fire Department");
    const raw = JSON.stringify(view);
    for (const bad of ["PCR-26-0042", "26-0042", "0101", "chief-a", "pcr"]) assert.ok(!raw.includes(bad), `public view must not include ${bad}`);
  });

  it("refuses unknown, malformed and expired tokens", async () => {
    await expectCode(feedback.publicGetSurvey(db, pub({ token: "x".repeat(43) }), {}), "not-found");
    await expectCode(feedback.publicGetSurvey(db, pub({ token: "../../etc" }), {}), "not-found");
    const { result, ctx } = await createSurvey();
    const token = tokenFromSms(ctx);
    await expectCode(feedback.publicGetSurvey(db, pub({ token }), { now: () => Date.now() + 15 * 86400000 }), "failed-precondition", /expired/);
    await feedback.cancelSurvey(db, req("chief-a", { departmentId: A, surveyId: result.surveyId }));
    await expectCode(feedback.publicGetSurvey(db, pub({ token }), {}), "not-found");
  });

  it("takes one response, scored, with the comment scrubbed", async () => {
    const { result, ctx } = await createSurvey();
    const token = tokenFromSms(ctx);
    await expectCode(feedback.publicSubmit(db, pub({ token, ratings: {} }), {}), "invalid-argument");
    const view = await feedback.publicSubmit(db, pub({ token, ratings: { overall: 5, timeliness: 4, courtesy: 5, communication: 4 }, comment: "Great crew. Call me at 601-555-9999.", allowContact: true }), {});
    assert.equal(view.submitted, true);
    const s = await survey(result.surveyId);
    assert.equal(s.status, "completed");
    assert.equal(s.response.score, 88);
    assert.equal(s.response.band, "positive");
    assert.doesNotMatch(s.response.comment, /555-9999/);
    await expectCode(feedback.publicSubmit(db, pub({ token, ratings: { overall: 1 } }), {}), "already-exists");
  });

  it("the AI follow-up asks at most three questions and stops when asked", async () => {
    const { result, ctx } = await createSurvey();
    const token = tokenFromSms(ctx);
    await expectCode(feedback.publicFollowUp(db, pub({ token }), { getClient: () => fakeClient() }), "failed-precondition", /Submit/);
    await feedback.publicSubmit(db, pub({ token, ratings: { overall: 2 }, comment: "Slow" }), {});
    const client = fakeClient();
    const c = { getClient: () => client };
    let view = await feedback.publicFollowUp(db, pub({ token }), c);
    assert.equal(view.followUp.status, "active");
    for (let i = 0; i < 4; i += 1) view = await feedback.publicFollowUp(db, pub({ token, message: `Answer ${i}` }), c);
    const s = await survey(result.surveyId);
    assert.equal(s.followUp.status, "done");
    assert.equal(s.followUp.questionsAsked, 3);
    assert.equal(s.followUp.turns.filter((t) => t.question).length, 3);
    assert.equal(client.calls.length, 3);
    assert.equal(s.followUp.model, "claude-opus-5-5");

    // A second survey: "no thanks" ends it without another AI call.
    const second = await createSurvey({ contact: "601-555-0202" });
    const t2 = tokenFromSms(second.ctx);
    await feedback.publicSubmit(db, pub({ token: t2, ratings: { overall: 5 } }), {});
    const client2 = fakeClient();
    await feedback.publicFollowUp(db, pub({ token: t2 }), { getClient: () => client2 });
    view = await feedback.publicFollowUp(db, pub({ token: t2, message: "No thanks" }), { getClient: () => client2 });
    assert.equal(view.followUp.status, "declined");
    assert.equal(client2.calls.length, 1);
  });

  it("is rate-limited per survey", async () => {
    const { ctx } = await createSurvey();
    const token = tokenFromSms(ctx);
    for (let i = 0; i < 40; i += 1) await feedback.publicGetSurvey(db, { data: { token } }, {});
    await expectCode(feedback.publicGetSurvey(db, { data: { token } }, {}), "resource-exhausted");
  });
});

describe("community feedback: opt-outs and replies", () => {
  it("an opt-out on the survey page blocks future surveys and replies to that contact", async () => {
    const { ctx } = await createSurvey();
    const out = await feedback.publicOptOut(db, pub({ token: tokenFromSms(ctx) }), {});
    assert.equal(out.ok, true);
    await expectCode(createSurvey(), "failed-precondition", /asked not to be contacted/);
  });

  it("a STOP text records an opt-out in each department that surveyed the number", async () => {
    await createSurvey({ contact: "601-555-0303" });
    assert.equal(await feedback.handleInboundSms(db, { from: "+16015550303", body: "Hello" }), "");
    await createSurvey({ contact: "601-555-0303" });
    await feedback.handleInboundSms(db, { from: "+16015550303", body: "STOP" });
    await expectCode(createSurvey({ contact: "601-555-0303" }), "failed-precondition");
  });

  it("staff reply only when the person asked to be contacted; AI drafts are marked", async () => {
    const { result, ctx } = await createSurvey({ channel: "email", contact: "pat@example.com" });
    const token = ctx.email[0].text.match(/\/feedback\/([A-Za-z0-9_-]+)/)[1];
    assert.match(ctx.email[0].text, /stop=1/);
    await feedback.publicSubmit(db, pub({ token, ratings: { overall: 5 }, comment: "Thank you!", allowContact: false }), {});
    await expectCode(feedback.sendReply(db, req("chief-a", { departmentId: A, surveyId: result.surveyId, message: "Thanks" }), ctx), "failed-precondition", /didn't ask/);

    const other = await createSurvey({ channel: "email", contact: "sam@example.com" });
    const t2 = other.ctx.email[0].text.match(/\/feedback\/([A-Za-z0-9_-]+)/)[1];
    await feedback.publicSubmit(db, pub({ token: t2, ratings: { overall: 4 }, comment: "Kind crew", allowContact: true }), {});
    const draft = await feedback.draftReply(db, req("chief-a", { departmentId: A, surveyId: other.result.surveyId }), { getClient: () => fakeClient() });
    assert.equal(draft.model, "claude-opus-5-5");
    await expectCode(feedback.sendReply(db, req("officer-a", { departmentId: A, surveyId: other.result.surveyId, message: draft.reply }), other.ctx), "permission-denied");
    const sent = await feedback.sendReply(db, req("chief-a", { departmentId: A, surveyId: other.result.surveyId, message: draft.reply, aiDrafted: true, model: draft.model }), other.ctx);
    assert.equal(sent.ok, true);
    assert.equal(other.ctx.email.at(-1).to, "sam@example.com");
    const s = await survey(other.result.surveyId);
    assert.equal(s.replies.length, 1);
    assert.equal(s.replies[0].aiDrafted, true);
    assert.equal(s.replies[0].model, "claude-opus-5-5");
  });

  it("analysis and period summaries are stored with the model", async () => {
    const { result, ctx } = await createSurvey();
    await feedback.publicSubmit(db, pub({ token: tokenFromSms(ctx), ratings: { overall: 3 }, comment: "Took a while but they were kind" }), {});
    const client = fakeClient({
      dynamic: (body) => {
        if (/community feedback surveys a fire department received/.test(body.system)) return { results: [{ ref: result.surveyId, sentiment: "mixed", themes: ["Response time", "crew courtesy"], note: "Slow but kind." }] };
        if (/summarize community feedback/.test(body.system)) return { overview: "Mostly positive.", praise: ["Kind crews"], concerns: ["Wait times"], themes: ["response time"], suggestedActions: ["Review turnout times"] };
        return null;
      },
    });
    assert.deepEqual(await feedback.analyzeResponses(db, req("chief-a", { departmentId: A }), { getClient: () => client }), { analyzed: 1, model: "claude-opus-5-5" });
    const s = await survey(result.surveyId);
    assert.deepEqual(s.analysis.themes, ["response time", "crew courtesy"]);
    assert.equal(s.analysis.sentiment, "mixed");
    const { summaryId } = await feedback.summarizePeriod(db, req("chief-a", { departmentId: A, from: "2026-12-01", to: "2026-12-31" }), { getClient: () => client });
    const sum = (await db.doc(`departments/${A}/communityFeedbackSummaries/${summaryId}`).get()).data();
    assert.equal(sum.model, "claude-opus-5-5");
    assert.equal(sum.stats.responded, 1);
    assert.equal(sum.draft, true);
  });
});
