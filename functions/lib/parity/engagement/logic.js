/**
 * Pure logic for the engagement workstream (Culture Check and community feedback):
 * the anonymity floor, the interview's fixed path through the six areas, rating
 * aggregation, scrubbing names out of free text, the identifiability check on AI
 * summaries, survey tokens and scoring, opt-out keys, stop requests and rate windows.
 * No Firestore, no network: everything here is unit tested (tests/unit/engagement*.test.mjs).
 */
const crypto = require("crypto");

// ---------------------------------------------------------------- Culture Check

/** No summary from fewer finished interviews than this, whatever the settings say. */
const ANONYMITY_FLOOR = 5;

const CULTURE_AREAS = [
  { key: "leadership", label: "Leadership and trust",
    question: "Let's start with leadership. How much do you trust the decisions coming from leadership right now, and why?" },
  { key: "communication", label: "Communication",
    question: "How well does information reach you: changes, decisions, the reasons behind them?" },
  { key: "workload", label: "Workload and staffing",
    question: "How is the workload? Think about staffing, overtime, call volume and time off." },
  { key: "growth", label: "Training and growth",
    question: "Do you get the training and chances to grow that you want here?" },
  { key: "wellness", label: "Wellness and mental health",
    question: "How are you doing with stress, sleep and the calls that stay with you? Is the support you need available?" },
  { key: "belonging", label: "Belonging and morale",
    question: "Last area: how is morale on your crew and in the department? Do you feel like you belong here?" },
];
const CULTURE_AREA_KEYS = CULTURE_AREAS.map((a) => a.key);
const FINAL_QUESTION = "Is there anything else you want leadership to hear? You can also just press Finish.";
const OPENING_MESSAGE = "Thanks for taking a few minutes. This is a stay interview: what keeps you here and what would make the job better. "
  + "Your answers are never shown to anyone in the department with your name; leadership only sees a summary of everyone's answers once at least five people have finished. "
  + "Please don't use names. Six short areas; rate each from 1 (poor) to 5 (great) and say as much or as little as you like.";
const MAX_FOLLOW_UPS = 3;
const MAX_ANSWER_CHARS = 1500;

/** The interview's first state: the first area's question. */
function initialInterviewState() {
  return { stage: "area", areaIndex: 0, followUps: 0 };
}

/**
 * The state after the member answers. The path through the areas is fixed here (the AI
 * only words acknowledgements and the occasional follow-up): area → optional follow-up
 * (at most MAX_FOLLOW_UPS per interview) → next area → … → final question → done.
 */
function nextInterviewState(state, { followUpWanted = false } = {}) {
  const s = { stage: "area", areaIndex: 0, followUps: 0, ...(state || {}) };
  const advance = (i) => (i + 1 < CULTURE_AREAS.length
    ? { stage: "area", areaIndex: i + 1, followUps: s.followUps }
    : { stage: "final", areaIndex: CULTURE_AREAS.length - 1, followUps: s.followUps });
  if (s.stage === "area") {
    if (followUpWanted && s.followUps < MAX_FOLLOW_UPS) return { stage: "followup", areaIndex: s.areaIndex, followUps: s.followUps + 1 };
    return advance(s.areaIndex);
  }
  if (s.stage === "followup") return advance(s.areaIndex);
  return { stage: "done", areaIndex: s.areaIndex, followUps: s.followUps };
}

/** The interviewer's standard question for a state ("" once done). */
function questionFor(state) {
  if (state?.stage === "area") return CULTURE_AREAS[state.areaIndex]?.question || "";
  if (state?.stage === "final") return FINAL_QUESTION;
  return "";
}

/** The area key a state is on ("" for the final question). */
function areaKeyFor(state) {
  return state?.stage === "area" || state?.stage === "followup" ? CULTURE_AREAS[state.areaIndex]?.key || "" : "";
}

/** The floor that applies: the department's setting, never below ANONYMITY_FLOOR. */
function effectiveFloor(setting) {
  const n = Math.floor(Number(setting));
  return Number.isFinite(n) && n > ANONYMITY_FLOOR ? Math.min(n, 50) : ANONYMITY_FLOOR;
}

/** Whether a summary may be written from `completed` finished interviews. */
function meetsAnonymityFloor(completed, setting) {
  return Number(completed) >= effectiveFloor(setting);
}

/** What the round document shows of progress: an exact count only at or above the floor. */
function publicProgress(completed, setting) {
  const floor = effectiveFloor(setting);
  return Number(completed) >= floor
    ? { completedCount: Number(completed), belowFloor: false }
    : { completedCount: null, belowFloor: true };
}

const clampRating = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 5 ? n : null;
};

/**
 * Average rating per area across interviews. An area's average is published only when at
 * least `floor` members rated it; otherwise it reads as null with its count hidden.
 */
function aggregateRatings(interviews = [], floor = ANONYMITY_FLOOR) {
  const out = {};
  for (const key of CULTURE_AREA_KEYS) {
    const values = interviews.map((i) => clampRating(i?.ratings?.[key])).filter((v) => v !== null);
    const enough = values.length >= floor;
    out[key] = {
      average: enough ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null,
      responses: enough ? values.length : null,
    };
  }
  return out;
}

/** Trend rows across rounds' summaries (oldest first): [{ roundId, title, closedOn, areas: {key: average} }]. */
function cultureTrend(summaries = []) {
  return [...summaries]
    .filter((s) => s && s.ratings)
    .sort((a, b) => String(a.roundClosedOn || a.createdAt || "").localeCompare(String(b.roundClosedOn || b.createdAt || "")))
    .map((s) => ({
      roundId: s.roundId,
      title: s.roundTitle || "",
      closedOn: s.roundClosedOn || "",
      areas: Object.fromEntries(CULTURE_AREA_KEYS.map((k) => [k, s.ratings?.[k]?.average ?? null])),
      aiScores: Object.fromEntries(CULTURE_AREA_KEYS.map((k) => [k, (s.areas || []).find((a) => a.key === k)?.score ?? null])),
    }));
}

/** The member's key in one round: HMAC(round key, uid). The round key is deleted when the round closes. */
function authorKey(roundKey, uid) {
  return crypto.createHmac("sha256", String(roundKey)).update(`culture-author:${uid}`).digest("hex");
}

function newSecret(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

// ---------------------------------------------------------------- Scrubbing and the identifiability check

const RANKS = ["captain", "capt", "lieutenant", "lt", "chief", "bc", "dc", "engineer", "eng", "ff", "firefighter", "medic", "paramedic", "emt", "sergeant", "sgt", "major", "officer", "driver", "operator", "probie"];
const RANK_PATTERN = new RegExp(String.raw`\b(${RANKS.map((r) => `${r[0].toUpperCase()}${r.slice(1)}|${r.toUpperCase()}|${r}`).join("|")})\.?\s+([A-Z][a-zA-Z'’-]+)`, "g");
// Capitalised words a name list would otherwise remove from ordinary sentences.
const NAME_STOPWORDS = new Set(["will", "may", "mark", "bill", "hope", "grant", "june", "april", "joy", "faith", "chase", "rich", "sunny", "the", "and", "chief", "captain"]);

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Name tokens from a member roster: full names (any case) and single names of 3+ letters (capitalised only). */
function nameTokens(names = []) {
  const full = new Set();
  const single = new Set();
  for (const raw of names) {
    const name = String(raw || "").replace(/@.*$/, "").replace(/[._]/g, " ").replace(/\s+/g, " ").trim();
    if (!name) continue;
    const parts = name.split(" ").filter((p) => /^[A-Za-z'’-]{3,}$/.test(p));
    if (parts.length > 1) full.add(parts.join(" "));
    for (const p of parts) if (!NAME_STOPWORDS.has(p.toLowerCase())) single.add(p[0].toUpperCase() + p.slice(1).toLowerCase());
  }
  return { full: [...full].sort((a, b) => b.length - a.length), single: [...single] };
}

/** Remove roster names, "Captain X"-style references, emails and phone numbers from free text. */
function scrubIdentifiers(value, names = [], { scrubFreeText } = {}) {
  let out = String(value ?? "");
  if (scrubFreeText) out = scrubFreeText(out, MAX_ANSWER_CHARS * 2);
  out = out
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email removed]")
    .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, "[phone removed]")
    .replace(RANK_PATTERN, (m, rank) => `${rank} [name removed]`);
  const { full, single } = nameTokens(names);
  for (const n of full) out = out.replace(new RegExp(`\\b${escapeRegExp(n)}\\b`, "gi"), "[name removed]");
  for (const n of single) out = out.replace(new RegExp(`\\b${escapeRegExp(n)}\\b`, "g"), "[name removed]");
  return out;
}

const words = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9'\s]/g, " ").split(/\s+/).filter(Boolean);

/** Every run of `n` consecutive words in the source answers, for spotting verbatim quotes. */
function shingles(sources = [], n = 8) {
  const out = new Set();
  for (const s of sources) {
    const w = words(s);
    for (let i = 0; i + n <= w.length; i += 1) out.add(w.slice(i, i + n).join(" "));
  }
  return out;
}

/**
 * The identifiability check on one piece of AI-written summary text: removes roster
 * names and rank references, and drops any sentence that repeats 8 or more consecutive
 * words of one member's answer (a verbatim quote). Returns { text, issues }.
 */
function checkIdentifiable(value, { names = [], sourceShingles = new Set(), n = 8 } = {}) {
  const issues = [];
  const scrubbed = scrubIdentifiers(value, names);
  if (scrubbed !== String(value ?? "")) issues.push("name");
  const sentences = scrubbed.match(/[^.!?]+[.!?]*\s*/g) || [];
  const kept = sentences.filter((sentence) => {
    const w = words(sentence);
    for (let i = 0; i + n <= w.length; i += 1) {
      if (sourceShingles.has(w.slice(i, i + n).join(" "))) {
        issues.push("quote");
        return false;
      }
    }
    return true;
  });
  return { text: kept.join("").trim(), issues };
}

/** Apply checkIdentifiable to every string in a summary object; returns { summary, issues: { name, quote } }. */
function checkSummary(summary, options) {
  const counts = { name: 0, quote: 0 };
  const walk = (v) => {
    if (typeof v === "string") {
      const r = checkIdentifiable(v, options);
      for (const i of r.issues) counts[i] += 1;
      return r.text;
    }
    if (Array.isArray(v)) return v.map(walk).filter((x) => x !== "");
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "key" ? x : walk(x)]));
    return v;
  };
  return { summary: walk(summary), issues: counts };
}

/** Words that mean someone may be in crisis: the interviewer adds crisis resources. */
const CRISIS_PATTERN = /\b(kill (myself|me)|suicid\w*|end (it all|my life)|don'?t want to (live|be here)|self[- ]harm|hurt myself|no reason to live)\b/i;
const CRISIS_RESOURCES = "If you're struggling, you don't have to handle it alone. Call or text 988 (Suicide & Crisis Lifeline), "
  + "call Safe Call Now at 1-206-459-3020 (confidential, for first responders), or reach your department's employee assistance program or peer support team. "
  + "This interview is anonymous, so no one in the department is alerted by what you write here.";

function mentionsCrisis(value) {
  return CRISIS_PATTERN.test(String(value || ""));
}

// ---------------------------------------------------------------- Community feedback

const FEEDBACK_INCIDENT_TYPES = {
  structure_fire: { kind: "fire", label: "Structure fire" },
  vehicle_fire: { kind: "fire", label: "Vehicle fire" },
  outdoor_fire: { kind: "fire", label: "Outdoor fire" },
  fire_alarm: { kind: "fire", label: "Fire alarm" },
  fire_other: { kind: "fire", label: "Fire department call" },
  medical: { kind: "ems", label: "Medical call" },
  vehicle_crash: { kind: "ems", label: "Vehicle crash" },
  rescue: { kind: "fire", label: "Rescue" },
  service: { kind: "fire", label: "Service call" },
};

const FEEDBACK_QUESTIONS = [
  { key: "overall", label: "Overall, how satisfied are you with the help you received?" },
  { key: "timeliness", label: "How satisfied are you with how quickly help arrived?" },
  { key: "courtesy", label: "How courteous and respectful was the crew?" },
  { key: "communication", label: "How well did the crew explain what they were doing?" },
];
const FEEDBACK_KEYS = FEEDBACK_QUESTIONS.map((q) => q.key);
const MAX_FOLLOW_UP_QUESTIONS = 3;

/**
 * Score a survey: each answered question 1–5; the score is the average on a 0–100 scale.
 * Band: positive (avg ≥ 4), negative (avg ≤ 2.5), otherwise mixed; null when nothing was answered.
 */
function scoreSurvey(ratings = {}) {
  const values = FEEDBACK_KEYS.map((k) => clampRating(ratings?.[k])).filter((v) => v !== null);
  if (!values.length) return { average: null, score: null, band: null, answered: 0 };
  const average = values.reduce((a, b) => a + b, 0) / values.length;
  const score = Math.round(((average - 1) / 4) * 100);
  const band = average >= 4 ? "positive" : average <= 2.5 ? "negative" : "mixed";
  return { average: Math.round(average * 100) / 100, score, band, answered: values.length };
}

/** Only answered 1–5 ratings for the known questions. */
function cleanRatings(ratings = {}) {
  const out = {};
  for (const k of FEEDBACK_KEYS) {
    const v = clampRating(ratings?.[k]);
    if (v !== null) out[k] = v;
  }
  return out;
}

/** A new survey token: 32 random bytes, base64url (43 characters; fits /feedback/<token>). */
function newSurveyToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function hashToken(token) {
  return crypto.createHash("sha256").update(`community-feedback:${String(token || "")}`).digest("hex");
}

function isTokenShape(token) {
  return /^[A-Za-z0-9_-]{40,80}$/.test(String(token || ""));
}

/** Whether a token record can still be used at `now` (ms). */
function tokenState(record, now = Date.now()) {
  if (!record) return "missing";
  if (record.revokedAt) return "revoked";
  if (!record.expiresAt || Date.parse(record.expiresAt) <= now) return "expired";
  return "valid";
}

function normalizeEmail(value) {
  const v = String(value || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 200 ? v : "";
}

function normalizePhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return "";
}

/** The contact for a channel, normalized ("" when it isn't a valid phone or email). */
function normalizeContact(channel, value) {
  if (channel === "sms") return normalizePhone(value);
  if (channel === "email") return normalizeEmail(value);
  return "";
}

/** A contact as staff see it: (•••) •••-1234 or ja***@example.com. */
function maskContact(channel, value) {
  if (!value) return "";
  if (channel === "sms") return `(•••) •••-${String(value).slice(-4)}`;
  const [local = "", domain = ""] = String(value).split("@");
  return `${local.slice(0, 2)}${"*".repeat(Math.max(1, local.length - 2))}@${domain}`;
}

/** The opt-out key of a contact (server-only documents). */
function optOutKey(channel, normalized) {
  return crypto.createHash("sha256").update(`community-feedback-optout:${channel}:${normalized}`).digest("hex");
}

/** Replies that mean "stop": an SMS keyword or a resident ending the follow-up conversation. */
const STOP_SMS = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|optout|opt out|revoke)\s*[.!]?\s*$/i;
const STOP_CHAT = /\b(stop|unsubscribe|no thanks|no thank you|not interested|leave me alone|don'?t (contact|text|email) me|do not (contact|text|email) me|that'?s all|i'?m done|no more questions)\b/i;

function isSmsStop(value) {
  return STOP_SMS.test(String(value || ""));
}
function wantsToStop(value) {
  const v = String(value || "").trim();
  return /^(no|nope|nah)[.!]?$/i.test(v) || STOP_CHAT.test(v);
}

/**
 * A fixed-window rate limit. `state` = { windowStart, count } (or empty). Returns
 * { allowed, state } with the next state to store.
 */
function rateWindow(state, now, { limit, windowMs }) {
  const start = Number(state?.windowStart || 0);
  if (!start || now - start >= windowMs) return { allowed: true, state: { windowStart: now, count: 1 } };
  const count = Number(state?.count || 0);
  if (count >= limit) return { allowed: false, state: { windowStart: start, count } };
  return { allowed: true, state: { windowStart: start, count: count + 1 } };
}

/** The hour (0–23) at `date` in `timeZone` (falls back to UTC on a bad zone). */
function hourIn(date, timeZone) {
  try {
    return Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: timeZone || "UTC" }).format(date));
  } catch {
    return date.getUTCHours();
  }
}

/** Automatic invitations go out between 9:00 and 20:00 local time only. */
function withinSendingHours(date, timeZone) {
  const h = hourIn(date, timeZone);
  return h >= 9 && h < 20;
}

/** Sentiment from the score when no AI analysis is available. */
function sentimentFromScore(band) {
  return band || "unknown";
}

/** Counts by sentiment and the most common themes across analysed surveys. */
function feedbackStats(surveys = []) {
  const responded = surveys.filter((s) => s.response?.submittedAt);
  const sentiment = { positive: 0, mixed: 0, negative: 0, unknown: 0 };
  const themes = new Map();
  let scoreSum = 0;
  let scored = 0;
  for (const s of responded) {
    const label = s.analysis?.sentiment || sentimentFromScore(s.response?.band);
    sentiment[label in sentiment ? label : "unknown"] += 1;
    for (const t of s.analysis?.themes || []) themes.set(t, (themes.get(t) || 0) + 1);
    if (Number.isFinite(s.response?.score)) {
      scoreSum += s.response.score;
      scored += 1;
    }
  }
  const sent = surveys.filter((s) => s.sentAt).length;
  return {
    sent,
    responded: responded.length,
    responseRate: sent ? Math.round((responded.length / sent) * 100) : null,
    averageScore: scored ? Math.round(scoreSum / scored) : null,
    sentiment,
    themes: [...themes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([theme, count]) => ({ theme, count })),
  };
}

module.exports = {
  ANONYMITY_FLOOR,
  CULTURE_AREAS,
  CULTURE_AREA_KEYS,
  FINAL_QUESTION,
  OPENING_MESSAGE,
  MAX_FOLLOW_UPS,
  MAX_ANSWER_CHARS,
  initialInterviewState,
  nextInterviewState,
  questionFor,
  areaKeyFor,
  effectiveFloor,
  meetsAnonymityFloor,
  publicProgress,
  clampRating,
  aggregateRatings,
  cultureTrend,
  authorKey,
  newSecret,
  nameTokens,
  scrubIdentifiers,
  shingles,
  checkIdentifiable,
  checkSummary,
  CRISIS_RESOURCES,
  mentionsCrisis,
  FEEDBACK_INCIDENT_TYPES,
  FEEDBACK_QUESTIONS,
  FEEDBACK_KEYS,
  MAX_FOLLOW_UP_QUESTIONS,
  scoreSurvey,
  cleanRatings,
  newSurveyToken,
  hashToken,
  isTokenShape,
  tokenState,
  normalizeContact,
  maskContact,
  optOutKey,
  isSmsStop,
  wantsToStop,
  rateWindow,
  hourIn,
  withinSendingHours,
  sentimentFromScore,
  feedbackStats,
};
