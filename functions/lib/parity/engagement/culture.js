/**
 * Culture Check: check-in rounds, anonymous AI stay interviews, and summaries.
 *
 * Privacy design (docs/parity/engagement.md):
 * - departments/<id>/cultureInterviews is never readable from the browser (firestore.rules).
 *   While a round is open an interview's document id is HMAC(round key, member uid); the
 *   round key lives in cultureRoundKeys (also unreadable). The interview holds no name,
 *   uid, email, unit or shift: only the round, the conversation (scrubbed of names,
 *   emails and phone numbers) and the six ratings, with day-only dates.
 * - Only the member reaches their interview, through these callables, while the round is
 *   open: they can read, continue, finish or delete it.
 * - Closing a round deletes the round key, deletes unfinished interviews and moves each
 *   finished one to a random id: after that nobody (the department, FORGE staff with
 *   database access, or the member) can tell whose answers are whose, and they can't be deleted.
 * - A summary is written only after the round is closed and only from at least
 *   ANONYMITY_FLOOR finished interviews; Claude is told to quote and identify nothing, and
 *   its output is checked (roster names, rank + name, verbatim runs of 8+ words) before saving.
 * - Members' interview actions write no audit events (an audit trail of who took part
 *   would itself identify people). Staff actions (rounds, settings, summaries) are audited.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const ai = require("./ai");
const { readListItems } = require("../../listStore");

const MODULE = "aiAgents";
const VIEW = ["viewCultureInsights", "manageCultureCheck"];
const MANAGE = ["manageCultureCheck"];
const AUDIT = "cultureAuditEvents";
const INTERVIEW_DAILY_LIMIT = 3000;
const SUMMARY_DAILY_LIMIT = 20;
const MAX_INVITED = 1000;

const col = (departmentId, name) => `departments/${departmentId}/${name}`;
const today = (now) => new Date(now).toISOString().slice(0, 10);
const clock = (ctx) => (typeof ctx?.now === "function" ? ctx.now() : Date.now());

async function loadSettings(db, departmentId) {
  const snap = await db.doc(`${col(departmentId, "cultureSettings")}/main`).get();
  return snap.data() || {};
}

/** Names of the department's members and personnel, for scrubbing answers. */
async function rosterNames(db, departmentId) {
  const names = [];
  const users = await db.collection(col(departmentId, "users")).get();
  for (const d of users.docs) {
    const u = d.data() || {};
    names.push(u.displayName, u.name, u.fullName);
  }
  for (const key of ["hlfd-rms-personnel", "personnel"]) {
    const items = await readListItems(db, departmentId, key).catch(() => []);
    for (const p of items) names.push(p.name, [p.firstName, p.lastName].filter(Boolean).join(" "));
    if (items.length) break;
  }
  return names.filter(Boolean);
}

function cleanAnswer(value, names) {
  return logic.scrubIdentifiers(common.text(value, logic.MAX_ANSWER_CHARS), names, { scrubFreeText: common.scrubFreeText });
}

/** What a member sees of their own interview. */
function interviewView(roundId, data) {
  if (!data) return null;
  const state = data.state || logic.initialInterviewState();
  return {
    roundId,
    status: data.status,
    turns: data.turns || [],
    ratings: data.ratings || {},
    stage: state.stage,
    areaKey: logic.areaKeyFor(state),
    askRating: data.status === "in_progress" && state.stage === "area",
    areaNumber: state.stage === "final" ? logic.CULTURE_AREAS.length : state.areaIndex + 1,
    areaCount: logic.CULTURE_AREAS.length,
    canFinish: data.status === "in_progress" && (data.turns || []).some((t) => t.by === "member"),
    startedOn: data.startedOn || "",
    completedOn: data.completedOn || "",
  };
}

/** The open round a member is invited to, its key and their interview reference. */
async function memberContext(db, caller, roundId) {
  const roundRef = db.doc(`${col(caller.departmentId, "cultureRounds")}/${roundId}`);
  const keyRef = db.doc(`${col(caller.departmentId, "cultureRoundKeys")}/${roundId}`);
  const [roundSnap, keySnap] = await Promise.all([roundRef.get(), keyRef.get()]);
  const round = roundSnap.data();
  if (!round || round.status !== "open" || !keySnap.exists) {
    throw new HttpsError("failed-precondition", "This check-in is closed. Answers can't be changed after a check-in closes.");
  }
  if (!(round.invitedUids || []).includes(caller.uid)) {
    throw new HttpsError("permission-denied", "You aren't invited to this check-in.");
  }
  const key = logic.authorKey(keySnap.data().key, caller.uid);
  return { round, roundRef, keyRef, interviewRef: db.doc(`${col(caller.departmentId, "cultureInterviews")}/${key}`) };
}

async function memberCaller(db, request) {
  return common.resolveCaller(db, request, { moduleKey: MODULE });
}

// ---------------------------------------------------------------- Member callables

/** The caller's open check-ins and their own interview in each (theirs only, only while open). */
async function getMyCheckIns(db, request) {
  const caller = await memberCaller(db, request);
  const snap = await db.collection(col(caller.departmentId, "cultureRounds")).where("status", "==", "open").get();
  const rounds = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => (r.invitedUids || []).includes(caller.uid));
  const out = [];
  for (const round of rounds) {
    const keySnap = await db.doc(`${col(caller.departmentId, "cultureRoundKeys")}/${round.id}`).get();
    if (!keySnap.exists) continue;
    const ref = db.doc(`${col(caller.departmentId, "cultureInterviews")}/${logic.authorKey(keySnap.data().key, caller.uid)}`);
    const mine = await ref.get();
    out.push({
      id: round.id,
      title: round.title,
      opensOn: round.opensOn || "",
      closesOn: round.closesOn || "",
      interview: interviewView(round.id, mine.exists ? mine.data() : null),
    });
  }
  return { rounds: out, areas: logic.CULTURE_AREAS.map(({ key, label }) => ({ key, label })), floor: logic.effectiveFloor((await loadSettings(db, caller.departmentId)).minimumResponses) };
}

/** Bump the round's private finished count and its public progress (inside a transaction). */
function adjustProgress(tx, ctxRefs, keyData, delta, floorSetting) {
  const completed = Math.max(0, Number(keyData.completed || 0) + delta);
  tx.set(ctxRefs.keyRef, { completed }, { merge: true });
  tx.set(ctxRefs.roundRef, { progress: logic.publicProgress(completed, floorSetting) }, { merge: true });
}

/**
 * Start the interview, or record the member's answer and return the interviewer's next
 * message. data: { roundId, message?, rating?, skip? }.
 */
async function interviewTurn(db, request, ctx = {}) {
  const caller = await memberCaller(db, request);
  const roundId = common.cleanDocId(request.data?.roundId, "Check-in");
  const refs = await memberContext(db, caller, roundId);
  const now = clock(ctx);
  const existing = await refs.interviewRef.get();

  if (!existing.exists) {
    const state = logic.initialInterviewState();
    const data = {
      roundId,
      status: "in_progress",
      state,
      turns: [
        { by: "interviewer", area: "", text: logic.OPENING_MESSAGE },
        { by: "interviewer", area: logic.areaKeyFor(state), text: logic.questionFor(state) },
      ],
      ratings: {},
      startedOn: today(now),
    };
    await refs.interviewRef.create(data).catch((e) => {
      if (e.code === 6) return; // started twice at once: the first one stands
      throw e;
    });
    return { interview: interviewView(roundId, (await refs.interviewRef.get()).data()) };
  }

  const current = existing.data();
  if (current.status !== "in_progress") {
    throw new HttpsError("failed-precondition", "You've finished this check-in. Delete your answers if you want to start over.");
  }
  const state = current.state || logic.initialInterviewState();
  const areaKey = logic.areaKeyFor(state);
  const area = logic.CULTURE_AREAS.find((a) => a.key === areaKey);
  const skip = request.data?.skip === true;
  const names = await rosterNames(db, caller.departmentId);
  const answer = skip ? "" : cleanAnswer(request.data?.message, names);
  const rating = state.stage === "area" && !skip ? logic.clampRating(request.data?.rating) : null;
  if (!skip && !answer && rating === null) throw new HttpsError("invalid-argument", "Type an answer, choose a rating, or skip this one.");

  // The AI words an acknowledgement and decides on one follow-up; without it the interview goes on with the standard questions.
  let reply = null;
  const followUpAllowed = state.stage === "area" && (state.followUps || 0) < logic.MAX_FOLLOW_UPS && answer.length > 0;
  const client = answer && state.stage !== "final" ? ctx.getClient?.() : null;
  if (client) {
    try {
      await common.reserveAiUse(db, caller.departmentId, "cultureInterview", INTERVIEW_DAILY_LIMIT);
      try {
        const lastQuestion = [...(current.turns || [])].reverse().find((t) => t.by === "interviewer")?.text || "";
        reply = await ai.interviewTurn(client, { areaLabel: area?.label || "", question: lastQuestion, answer, rating, followUpAllowed });
      } catch (error) {
        await common.releaseAiUse(db, caller.departmentId, "cultureInterview");
        console.error("Culture interview turn: AI unavailable, using the standard questions", error?.status || error?.message);
      }
    } catch (error) {
      if (!(error instanceof HttpsError && error.code === "resource-exhausted")) throw error;
    }
  }

  const next = logic.nextInterviewState(state, { followUpWanted: Boolean(reply?.followUp && reply.followUpQuestion) });
  const turns = [...(current.turns || [])];
  turns.push(skip ? { by: "member", area: areaKey, text: "", skipped: true } : { by: "member", area: areaKey, text: answer });
  const parts = [];
  if (logic.mentionsCrisis(answer) || reply?.crisis) parts.push(logic.CRISIS_RESOURCES);
  if (reply?.acknowledgement && next.stage !== "done") parts.push(reply.acknowledgement);
  if (next.stage === "followup") parts.push(reply.followUpQuestion);
  else if (next.stage !== "done") parts.push(logic.questionFor(next));
  else parts.push("Thank you. Your check-in is finished. You can read or delete your answers here until the check-in closes.");
  turns.push({ by: "interviewer", area: logic.areaKeyFor(next), text: parts.join("\n\n") });

  const ratings = { ...(current.ratings || {}) };
  if (rating !== null) ratings[areaKey] = rating;
  const done = next.stage === "done";
  const settings = done ? await loadSettings(db, caller.departmentId) : null;

  await db.runTransaction(async (tx) => {
    const [snap, keySnap] = await Promise.all([tx.get(refs.interviewRef), tx.get(refs.keyRef)]);
    if (!snap.exists || (snap.data().turns || []).length !== (current.turns || []).length || snap.data().status !== "in_progress") {
      throw new HttpsError("aborted", "Your check-in changed in another window. Reload and try again.");
    }
    if (!keySnap.exists) throw new HttpsError("failed-precondition", "This check-in just closed.");
    tx.update(refs.interviewRef, {
      state: next,
      turns,
      ratings,
      status: done ? "completed" : "in_progress",
      ...(done ? { completedOn: today(now) } : {}),
      ...(reply?.model ? { model: reply.model } : {}),
    });
    if (done) adjustProgress(tx, refs, keySnap.data(), 1, settings.minimumResponses);
  });
  return { interview: interviewView(roundId, (await refs.interviewRef.get()).data()) };
}

/** Finish early with what's been answered. */
async function finishInterview(db, request, ctx = {}) {
  const caller = await memberCaller(db, request);
  const roundId = common.cleanDocId(request.data?.roundId, "Check-in");
  const refs = await memberContext(db, caller, roundId);
  const settings = await loadSettings(db, caller.departmentId);
  const now = clock(ctx);
  await db.runTransaction(async (tx) => {
    const [snap, keySnap] = await Promise.all([tx.get(refs.interviewRef), tx.get(refs.keyRef)]);
    if (!snap.exists) throw new HttpsError("not-found", "Start the check-in first.");
    const data = snap.data();
    if (data.status === "completed") return;
    if (!(data.turns || []).some((t) => t.by === "member" && (t.text || !t.skipped))) {
      throw new HttpsError("failed-precondition", "Answer at least one question before finishing, or delete the check-in.");
    }
    tx.update(refs.interviewRef, {
      status: "completed",
      completedOn: today(now),
      state: { ...(data.state || {}), stage: "done" },
      turns: [...(data.turns || []), { by: "interviewer", area: "", text: "Thank you. Your check-in is finished. You can read or delete your answers here until the check-in closes." }],
    });
    adjustProgress(tx, refs, keySnap.data(), 1, settings.minimumResponses);
  });
  return { interview: interviewView(roundId, (await refs.interviewRef.get()).data()) };
}

/** Delete the caller's own answers (only while the round is open). */
async function deleteMyInterview(db, request) {
  const caller = await memberCaller(db, request);
  const roundId = common.cleanDocId(request.data?.roundId, "Check-in");
  const refs = await memberContext(db, caller, roundId);
  const settings = await loadSettings(db, caller.departmentId);
  let deleted = false;
  await db.runTransaction(async (tx) => {
    const [snap, keySnap] = await Promise.all([tx.get(refs.interviewRef), tx.get(refs.keyRef)]);
    if (!snap.exists) return;
    deleted = true;
    tx.delete(refs.interviewRef);
    if (snap.data().status === "completed") adjustProgress(tx, refs, keySnap.data(), -1, settings.minimumResponses);
  });
  return { deleted };
}

// ---------------------------------------------------------------- Staff callables

function cleanUidList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((v) => common.text(v, 128)).filter((v) => /^[A-Za-z0-9_-]{1,128}$/.test(v)))];
}

/** Active members' uids. */
async function activeMemberUids(db, departmentId) {
  const snap = await db.collection(col(departmentId, "users")).get();
  return snap.docs.filter((d) => !d.data().status || d.data().status === "active").map((d) => d.id);
}

/**
 * Create or edit a round. data.round: { id?, title, opensOn, closesOn, inviteAll, invitedUids }.
 * While open, invitees can be added but not removed (someone may already have answered).
 */
async function saveRound(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE, message: "Only members who run Culture Check can change check-ins." });
  const input = request.data?.round || {};
  const title = common.text(input.title, 120);
  if (!title) throw new HttpsError("invalid-argument", "Give the check-in a name.");
  const opensOn = common.cleanDate(input.opensOn, "Opens on");
  const closesOn = common.cleanDate(input.closesOn, "Closes on");
  if (opensOn && closesOn && closesOn < opensOn) throw new HttpsError("invalid-argument", "The closing date is before the opening date.");
  const members = new Set(await activeMemberUids(db, caller.departmentId));
  const inviteAll = input.inviteAll === true;
  const invited = inviteAll ? [...members] : cleanUidList(input.invitedUids).filter((uid) => members.has(uid));
  if (!invited.length) throw new HttpsError("invalid-argument", "Invite at least one member.");
  if (invited.length > MAX_INVITED) throw new HttpsError("invalid-argument", `A check-in can invite at most ${MAX_INVITED} members.`);

  const id = input.id ? common.cleanDocId(input.id, "Check-in") : common.newId("CC");
  const ref = db.doc(`${col(caller.departmentId, "cultureRounds")}/${id}`);
  const at = common.nowIso();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prior = snap.data();
    if (prior?.status === "closed") throw new HttpsError("failed-precondition", "A closed check-in can't be changed.");
    let invitedUids = invited;
    if (prior?.status === "open") invitedUids = [...new Set([...(prior.invitedUids || []), ...invited])];
    const data = {
      id, title, opensOn, closesOn, inviteAll, invitedUids,
      invitedCount: invitedUids.length,
      status: prior?.status || "draft",
      updatedAt: at, updatedBy: caller.uid, updatedByName: caller.name,
      ...(prior ? {} : { createdAt: at, createdBy: caller.uid, createdByName: caller.name, progress: { completedCount: null, belowFloor: true } }),
    };
    tx.set(ref, data, { merge: true });
    common.auditEvent(db, tx, caller, AUDIT, { action: prior ? "round.update" : "round.create", recordType: "cultureRound", recordId: id, summary: `${title}: ${invitedUids.length} invited` });
  });
  return { roundId: id };
}

/** Open a draft round, or close an open one. data: { roundId, status: "open" | "closed" }. */
async function setRoundStatus(db, request, ctx = {}) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE, message: "Only members who run Culture Check can open or close check-ins." });
  const roundId = common.cleanDocId(request.data?.roundId, "Check-in");
  const status = common.cleanEnum(request.data?.status, ["open", "closed"], "status");
  const roundRef = db.doc(`${col(caller.departmentId, "cultureRounds")}/${roundId}`);
  const keyRef = db.doc(`${col(caller.departmentId, "cultureRoundKeys")}/${roundId}`);
  const now = clock(ctx);
  const at = common.nowIso();

  if (status === "open") {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(roundRef);
      if (!snap.exists) throw new HttpsError("not-found", "Check-in not found.");
      if (snap.data().status !== "draft") throw new HttpsError("failed-precondition", "Only a draft check-in can be opened.");
      tx.set(keyRef, { key: logic.newSecret(), completed: 0, createdAt: at });
      tx.update(roundRef, { status: "open", openedAt: at, openedOn: today(now), openedBy: caller.uid, openedByName: caller.name, progress: logic.publicProgress(0) });
      common.auditEvent(db, tx, caller, AUDIT, { action: "round.open", recordType: "cultureRound", recordId: roundId, summary: `Opened ${snap.data().title}` });
    });
    return { status };
  }

  // Close: delete unfinished interviews, move finished ones to random ids (unlinking them
  // from their authors), then delete the round key.
  const roundSnap = await roundRef.get();
  if (!roundSnap.exists) throw new HttpsError("not-found", "Check-in not found.");
  if (roundSnap.data().status !== "open") throw new HttpsError("failed-precondition", "Only an open check-in can be closed.");
  await roundRef.update({ status: "closing", closingAt: at });
  const settings = await loadSettings(db, caller.departmentId);
  const interviews = await db.collection(col(caller.departmentId, "cultureInterviews")).where("roundId", "==", roundId).get();
  let completed = 0;
  let writer = db.batch();
  let ops = 0;
  const flush = async () => {
    if (ops) await writer.commit();
    writer = db.batch();
    ops = 0;
  };
  for (const doc of interviews.docs) {
    const data = doc.data();
    if (data.closed === true) {
      completed += data.status === "completed" ? 1 : 0;
      continue;
    }
    if (data.status === "completed") {
      completed += 1;
      const target = db.collection(col(caller.departmentId, "cultureInterviews")).doc();
      writer.set(target, {
        roundId,
        status: "completed",
        closed: true,
        turns: (data.turns || []).filter((t) => t.by === "member" && t.text).map((t) => ({ area: t.area || "", text: t.text })),
        ratings: data.ratings || {},
      });
      ops += 1;
    }
    writer.delete(doc.ref);
    ops += 1;
    if (ops >= 400) await flush();
  }
  await flush();
  await db.runTransaction(async (tx) => {
    tx.delete(keyRef);
    tx.update(roundRef, {
      status: "closed", closedAt: at, closedOn: today(now), closedBy: caller.uid, closedByName: caller.name,
      progress: logic.publicProgress(completed, settings.minimumResponses),
      summaryAllowed: logic.meetsAnonymityFloor(completed, settings.minimumResponses),
    });
    common.auditEvent(db, tx, caller, AUDIT, { action: "round.close", recordType: "cultureRound", recordId: roundId, summary: `Closed ${roundSnap.data().title}` });
  });
  return { status: "closed", summaryAllowed: logic.meetsAnonymityFloor(completed, settings.minimumResponses) };
}

/** Write the round's summary with Claude: closed rounds with at least the floor of finished interviews only. */
async function summarizeRound(db, request, ctx = {}) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE, message: "Only members who run Culture Check can write summaries." });
  const roundId = common.cleanDocId(request.data?.roundId, "Check-in");
  const roundSnap = await db.doc(`${col(caller.departmentId, "cultureRounds")}/${roundId}`).get();
  const round = roundSnap.data();
  if (!round) throw new HttpsError("not-found", "Check-in not found.");
  if (round.status !== "closed") throw new HttpsError("failed-precondition", "Close the check-in first. Summaries are written only after members can no longer change their answers.");
  const settings = await loadSettings(db, caller.departmentId);
  const floor = logic.effectiveFloor(settings.minimumResponses);
  const snap = await db.collection(col(caller.departmentId, "cultureInterviews")).where("roundId", "==", roundId).get();
  const interviews = snap.docs.map((d) => d.data()).filter((d) => d.status === "completed" && d.closed === true);
  if (!logic.meetsAnonymityFloor(interviews.length, settings.minimumResponses)) {
    throw new HttpsError("failed-precondition", `A summary needs at least ${floor} finished check-ins so no one can be identified. This check-in has fewer.`);
  }
  const client = ctx.getClient?.();
  if (!client) throw new HttpsError("failed-precondition", "AI features aren't set up yet (missing API key).");

  const names = await rosterNames(db, caller.departmentId);
  const answersByArea = Object.fromEntries(logic.CULTURE_AREA_KEYS.map((k) => [k, []]));
  const finalAnswers = [];
  const sources = [];
  for (const i of interviews) {
    for (const t of i.turns || []) {
      const textValue = logic.scrubIdentifiers(t.text, names);
      if (!textValue) continue;
      sources.push(t.text);
      if (answersByArea[t.area]) answersByArea[t.area].push(textValue);
      else finalAnswers.push(textValue);
    }
  }
  const ratings = logic.aggregateRatings(interviews, floor);

  await common.reserveAiUse(db, caller.departmentId, "cultureSummary", SUMMARY_DAILY_LIMIT);
  let result;
  try {
    result = await ai.summarizeRound(client, { interviewCount: interviews.length, answersByArea, ratings, finalAnswers });
  } catch (error) {
    await common.releaseAiUse(db, caller.departmentId, "cultureSummary");
    throw common.aiError(error, "Culture Check summary");
  }
  const checked = logic.checkSummary(result.summary, { names, sourceShingles: logic.shingles(sources) });
  const at = common.nowIso();
  const ref = db.doc(`${col(caller.departmentId, "cultureSummaries")}/${roundId}`);
  await db.runTransaction(async (tx) => {
    tx.set(ref, {
      id: roundId,
      roundId,
      roundTitle: round.title,
      roundClosedOn: round.closedOn || "",
      interviewCount: interviews.length,
      invitedCount: round.invitedCount || (round.invitedUids || []).length,
      ratings,
      ...checked.summary,
      identifiabilityCheck: { namesRemoved: checked.issues.name, quotesRemoved: checked.issues.quote },
      model: result.model,
      draft: true,
      createdAt: at,
      createdBy: caller.uid,
      createdByName: caller.name,
    });
    common.auditEvent(db, tx, caller, AUDIT, { action: "summary.create", recordType: "cultureSummary", recordId: roundId, summary: `Summary of ${round.title} from ${interviews.length} check-ins` });
  });
  return { roundId, interviewCount: interviews.length, identifiabilityCheck: { namesRemoved: checked.issues.name, quotesRemoved: checked.issues.quote } };
}

/** Mark a summary reviewed (it stays a draft until a person reviews it). data: { roundId, leadershipNotes? }. */
async function reviewSummary(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE });
  const roundId = common.cleanDocId(request.data?.roundId, "Check-in");
  const ref = db.doc(`${col(caller.departmentId, "cultureSummaries")}/${roundId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Summary not found.");
    tx.update(ref, { draft: false, reviewedAt: common.nowIso(), reviewedBy: caller.uid, reviewedByName: caller.name, leadershipNotes: common.text(request.data?.leadershipNotes, 3000) });
    common.auditEvent(db, tx, caller, AUDIT, { action: "summary.review", recordType: "cultureSummary", recordId: roundId, summary: "Summary reviewed" });
  });
  return { ok: true };
}

/** data.settings: { minimumResponses } (never below the anonymity floor). */
async function saveSettings(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE });
  const s = request.data?.settings || {};
  const ref = db.doc(`${col(caller.departmentId, "cultureSettings")}/main`);
  const data = { minimumResponses: logic.effectiveFloor(s.minimumResponses), updatedAt: common.nowIso(), updatedBy: caller.uid, updatedByName: caller.name };
  await db.runTransaction(async (tx) => {
    tx.set(ref, data, { merge: true });
    common.auditEvent(db, tx, caller, AUDIT, { action: "settings.save", recordType: "cultureSettings", recordId: "main", summary: `Minimum finished check-ins: ${data.minimumResponses}` });
  });
  return { settings: { minimumResponses: data.minimumResponses } };
}

/** Active members (uid and name) for choosing invitees. */
async function listInvitees(db, request) {
  const caller = await common.resolveCaller(db, request, { moduleKey: MODULE, anyOf: MANAGE });
  const snap = await db.collection(col(caller.departmentId, "users")).get();
  const members = snap.docs
    .filter((d) => !d.data().status || d.data().status === "active")
    .map((d) => ({ uid: d.id, name: common.text(d.data().displayName || d.data().name || d.data().email, 120) || "Member", role: common.text(d.data().role, 60) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { members };
}

module.exports = {
  VIEW,
  MANAGE,
  getMyCheckIns,
  interviewTurn,
  finishInterview,
  deleteMyInterview,
  saveRound,
  setRoundStatus,
  summarizeRound,
  reviewSummary,
  saveSettings,
  listInvitees,
};
