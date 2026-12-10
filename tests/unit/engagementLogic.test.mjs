// Engagement workstream pure logic: the anonymity floor, the interview path, rating
// aggregation, scrubbing and the identifiability check, survey tokens and scoring,
// stop requests, rate windows and sending hours.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const logic = require("../../functions/lib/parity/engagement/logic.js");

describe("anonymity floor", () => {
  it("is never below 5, whatever the setting", () => {
    assert.equal(logic.effectiveFloor(undefined), 5);
    assert.equal(logic.effectiveFloor(2), 5);
    assert.equal(logic.effectiveFloor("0"), 5);
    assert.equal(logic.effectiveFloor(8), 8);
    assert.equal(logic.effectiveFloor(500), 50);
    assert.equal(logic.meetsAnonymityFloor(4), false);
    assert.equal(logic.meetsAnonymityFloor(5), true);
    assert.equal(logic.meetsAnonymityFloor(6, 8), false);
  });

  it("publishes an exact count only at or above the floor", () => {
    assert.deepEqual(logic.publicProgress(3), { completedCount: null, belowFloor: true });
    assert.deepEqual(logic.publicProgress(5), { completedCount: 5, belowFloor: false });
  });

  it("averages an area only when enough members rated it", () => {
    const interviews = [5, 4, 3, 4, 5].map((v, i) => ({ ratings: { leadership: v, wellness: i < 3 ? 2 : undefined } }));
    const r = logic.aggregateRatings(interviews, 5);
    assert.deepEqual(r.leadership, { average: 4.2, responses: 5 });
    assert.deepEqual(r.wellness, { average: null, responses: null });
    assert.deepEqual(r.growth, { average: null, responses: null });
  });

  it("builds a trend across rounds, oldest first", () => {
    const t = logic.cultureTrend([
      { roundId: "b", roundClosedOn: "2026-09-01", ratings: { leadership: { average: 3.5 } }, areas: [{ key: "leadership", score: 3.2 }] },
      { roundId: "a", roundClosedOn: "2026-03-01", ratings: { leadership: { average: 2.9 } } },
    ]);
    assert.deepEqual(t.map((x) => x.roundId), ["a", "b"]);
    assert.equal(t[1].areas.leadership, 3.5);
    assert.equal(t[1].aiScores.leadership, 3.2);
    assert.equal(t[0].areas.wellness, null);
  });
});

describe("interview path", () => {
  it("covers the six areas in order, then a final question, then done", () => {
    let s = logic.initialInterviewState();
    const seen = [];
    while (s.stage !== "done") {
      seen.push(`${s.stage}:${logic.areaKeyFor(s)}`);
      s = logic.nextInterviewState(s);
    }
    assert.deepEqual(seen, [...logic.CULTURE_AREA_KEYS.map((k) => `area:${k}`), "final:"]);
  });

  it("allows at most three follow-ups per interview", () => {
    let s = logic.initialInterviewState();
    let followUps = 0;
    while (s.stage !== "done") {
      s = logic.nextInterviewState(s, { followUpWanted: true });
      if (s.stage === "followup") followUps += 1;
    }
    assert.equal(followUps, logic.MAX_FOLLOW_UPS);
  });

  it("asks the standard question for each state", () => {
    assert.match(logic.questionFor({ stage: "area", areaIndex: 0 }), /leadership/i);
    assert.equal(logic.questionFor({ stage: "final" }), logic.FINAL_QUESTION);
    assert.equal(logic.questionFor({ stage: "done" }), "");
  });

  it("keys a member per round without revealing the uid", () => {
    const a = logic.authorKey("round-key-1", "uid-1");
    assert.equal(a, logic.authorKey("round-key-1", "uid-1"));
    assert.notEqual(a, logic.authorKey("round-key-2", "uid-1"));
    assert.ok(!a.includes("uid-1"));
    assert.match(a, /^[0-9a-f]{64}$/);
  });
});

describe("scrubbing and the identifiability check", () => {
  const roster = ["Jordan Smith", "Alex Rivera", "Bill Jones", "sam.taylor@example.com"];

  it("removes roster names, rank references, emails and phones", () => {
    const out = logic.scrubIdentifiers("Jordan Smith and Rivera are great but Captain Dawson yells. Call me 601-555-1234 or a@b.co. I will stay.", roster);
    assert.doesNotMatch(out, /Jordan|Smith|Rivera|Dawson|601|a@b\.co/);
    assert.match(out, /Captain \[name removed\]/);
    assert.match(out, /I will stay/); // ordinary words that are also first names stay
    assert.match(logic.scrubIdentifiers("Taylor covers my shifts", roster), /\[name removed\] covers/);
  });

  it("drops sentences that repeat a member's answer verbatim", () => {
    const sources = ["Honestly the overtime on B shift is crushing me and my family has noticed it badly"];
    const sh = logic.shingles(sources);
    const r = logic.checkIdentifiable("Workload is a concern. One said the overtime on b shift is crushing me and my family. Morale is fair.", { sourceShingles: sh });
    assert.equal(r.text, "Workload is a concern. Morale is fair.");
    assert.deepEqual(r.issues, ["quote"]);
  });

  it("checks every string in a summary and counts what it removed", () => {
    const { summary, issues } = logic.checkSummary({
      overview: "Alex Rivera is unhappy.",
      areas: [{ key: "leadership", summary: "Trust is mixed.", themes: ["Lt. Jones", "pay"] }],
    }, { names: roster, sourceShingles: new Set() });
    assert.doesNotMatch(JSON.stringify(summary), /Rivera|Jones/);
    assert.equal(summary.areas[0].key, "leadership");
    assert.equal(issues.name, 2);
  });

  it("spots crisis language", () => {
    assert.equal(logic.mentionsCrisis("some days I think about ending it, suicide crossed my mind"), true);
    assert.equal(logic.mentionsCrisis("the call volume kills me"), false);
  });
});

describe("survey tokens", () => {
  it("are 43-character base64url strings stored only as hashes", () => {
    const t = logic.newSurveyToken();
    assert.match(t, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(logic.isTokenShape(t), true);
    assert.equal(logic.isTokenShape("short"), false);
    assert.equal(logic.isTokenShape(`${t}.x`), false);
    assert.notEqual(logic.hashToken(t), t);
    assert.equal(logic.hashToken(t), logic.hashToken(t));
    assert.notEqual(logic.newSurveyToken(), t);
  });

  it("expire and can be revoked", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    assert.equal(logic.tokenState(null, now), "missing");
    assert.equal(logic.tokenState({ expiresAt: "2026-12-11T00:00:00Z" }, now), "valid");
    assert.equal(logic.tokenState({ expiresAt: "2026-12-09T00:00:00Z" }, now), "expired");
    assert.equal(logic.tokenState({ expiresAt: "2026-12-11T00:00:00Z", revokedAt: "x" }, now), "revoked");
    assert.equal(logic.tokenState({}, now), "expired");
  });
});

describe("survey scoring", () => {
  it("scores answered questions on 0–100 with a band", () => {
    assert.deepEqual(logic.scoreSurvey({ overall: 5, timeliness: 5, courtesy: 5, communication: 5 }), { average: 5, score: 100, band: "positive", answered: 4 });
    assert.deepEqual(logic.scoreSurvey({ overall: 1, timeliness: 2 }), { average: 1.5, score: 13, band: "negative", answered: 2 });
    assert.equal(logic.scoreSurvey({ overall: 3, courtesy: 4 }).band, "mixed");
    assert.deepEqual(logic.scoreSurvey({}), { average: null, score: null, band: null, answered: 0 });
  });

  it("ignores ratings outside 1–5 and unknown questions", () => {
    assert.deepEqual(logic.cleanRatings({ overall: 9, timeliness: "4", courtesy: 0, extra: 5 }), { timeliness: 4 });
  });

  it("summarizes stats across surveys", () => {
    const s = logic.feedbackStats([
      { sentAt: "x", response: { submittedAt: "x", score: 100, band: "positive" }, analysis: { sentiment: "positive", themes: ["crew courtesy"] } },
      { sentAt: "x", response: { submittedAt: "x", score: 0, band: "negative" }, analysis: { sentiment: "negative", themes: ["response time", "crew courtesy"] } },
      { sentAt: "x" },
      { sentAt: "x", response: { submittedAt: "x", score: 50, band: "mixed" } },
    ]);
    assert.equal(s.sent, 4);
    assert.equal(s.responded, 3);
    assert.equal(s.responseRate, 75);
    assert.equal(s.averageScore, 50);
    assert.deepEqual(s.sentiment, { positive: 1, mixed: 1, negative: 1, unknown: 0 });
    assert.deepEqual(s.themes[0], { theme: "crew courtesy", count: 2 });
  });
});

describe("contacts and opt-outs", () => {
  it("normalizes and masks contacts", () => {
    assert.equal(logic.normalizeContact("sms", "(601) 555-1234"), "+16015551234");
    assert.equal(logic.normalizeContact("sms", "555-1234"), "");
    assert.equal(logic.normalizeContact("email", " Pat@Example.COM "), "pat@example.com");
    assert.equal(logic.normalizeContact("email", "nope"), "");
    assert.equal(logic.maskContact("sms", "+16015551234"), "(•••) •••-1234");
    assert.equal(logic.maskContact("email", "pat@example.com"), "pa*@example.com");
    assert.equal(logic.optOutKey("sms", "+16015551234"), logic.optOutKey("sms", "+16015551234"));
    assert.notEqual(logic.optOutKey("sms", "+16015551234"), logic.optOutKey("email", "+16015551234"));
  });

  it("recognizes STOP texts and requests to end the follow-up", () => {
    for (const s of ["STOP", "stop.", "Unsubscribe", " cancel ", "STOPALL"]) assert.equal(logic.isSmsStop(s), true, s);
    for (const s of ["please don't stop", "stop by anytime"]) assert.equal(logic.isSmsStop(s), false, s);
    for (const s of ["no", "No thanks", "I'm done", "please don't contact me", "STOP"]) assert.equal(logic.wantsToStop(s), true, s);
    assert.equal(logic.wantsToStop("No complaints, they were quick and kind"), false);
  });
});

describe("rate windows and sending hours", () => {
  it("allows `limit` calls per window", () => {
    let state;
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i += 1) {
      const r = logic.rateWindow(state, t0 + i, { limit: 3, windowMs: 1000 });
      assert.equal(r.allowed, true);
      state = r.state;
    }
    assert.equal(logic.rateWindow(state, t0 + 10, { limit: 3, windowMs: 1000 }).allowed, false);
    assert.equal(logic.rateWindow(state, t0 + 1000, { limit: 3, windowMs: 1000 }).allowed, true);
  });

  it("sends automatically only in local daytime", () => {
    assert.equal(logic.withinSendingHours(new Date("2026-12-10T16:00:00Z"), "America/Chicago"), true); // 10:00
    assert.equal(logic.withinSendingHours(new Date("2026-12-10T04:00:00Z"), "America/Chicago"), false); // 22:00
    assert.equal(logic.withinSendingHours(new Date("2026-12-10T12:00:00Z"), "Not/AZone"), true);
  });
});
