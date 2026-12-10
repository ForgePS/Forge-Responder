/**
 * Community feedback in the browser: staff callables, read-only watches, and the public
 * survey page's unauthenticated callables (functions/lib/parity/engagement/feedback.js).
 */
import { httpsCallable } from "firebase/functions";
import { orderBy } from "firebase/firestore";
import { firebaseEnabled, getFirebaseFunctions } from "../firebaseClient.js";
import { callParity, newRequestId, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";

export const INCIDENT_TYPES = [
  { value: "medical", label: "Medical call" },
  { value: "vehicle_crash", label: "Vehicle crash" },
  { value: "structure_fire", label: "Structure fire" },
  { value: "vehicle_fire", label: "Vehicle fire" },
  { value: "outdoor_fire", label: "Outdoor fire" },
  { value: "fire_alarm", label: "Fire alarm" },
  { value: "rescue", label: "Rescue" },
  { value: "service", label: "Service call" },
  { value: "fire_other", label: "Other fire department call" },
];

export const QUESTION_LABELS = {
  overall: "Overall",
  timeliness: "Arrival time",
  courtesy: "Courtesy",
  communication: "Explained things",
};

export const SURVEY_STATUS_LABELS = {
  draft: "Not sent",
  queued: "Queued",
  link_ready: "Link ready",
  sent: "Sent",
  completed: "Answered",
  failed: "Not delivered",
  opted_out: "Opted out",
  cancelled: "Cancelled",
};

export const SENTIMENT_LABELS = { positive: "Positive", mixed: "Mixed", negative: "Negative", unknown: "No rating" };

// Staff
export const createSurvey = (departmentId, input) => callParity("communityFeedbackCreateSurvey", {
  departmentId, requestId: newRequestId(), origin: typeof window !== "undefined" ? window.location.origin : "", ...input,
});
export const sendSurvey = (departmentId, surveyId) => callParity("communityFeedbackSendSurvey", {
  departmentId, surveyId, origin: typeof window !== "undefined" ? window.location.origin : "",
});
export const cancelSurvey = (departmentId, surveyId) => callParity("communityFeedbackCancelSurvey", { departmentId, surveyId });
export const analyzeResponses = (departmentId, surveyIds) => callParity("communityFeedbackAnalyze", { departmentId, surveyIds }, 120000);
export const summarizePeriod = (departmentId, from, to) => callParity("communityFeedbackSummarize", { departmentId, from, to }, 300000);
export const draftReply = (departmentId, surveyId, staffNote) => callParity("communityFeedbackDraftReply", { departmentId, surveyId, staffNote }, 120000);
export const sendReply = (departmentId, surveyId, message, aiDraft) => callParity("communityFeedbackSendReply", {
  departmentId, surveyId, message, aiDrafted: Boolean(aiDraft), model: aiDraft?.model || "",
});
export const saveFeedbackSettings = (departmentId, settings) => callParity("communityFeedbackSaveSettings", { departmentId, settings });

export const watchSurveys = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "communityFeedbackSurveys", [orderBy("createdAt", "desc")], onData, onError);
export const watchFeedbackSummaries = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "communityFeedbackSummaries", [], onData, onError);
export const watchFeedbackSettings = (departmentId, onData, onError) =>
  watchTenantDoc(departmentId, "communityFeedbackSettings", "main", onData, onError);

/** Counts and themes across surveys (same rules as the server's feedbackStats). */
export function feedbackStats(surveys = []) {
  const responded = surveys.filter((s) => s.response?.submittedAt);
  const sentiment = { positive: 0, mixed: 0, negative: 0, unknown: 0 };
  const themes = new Map();
  let scoreSum = 0;
  let scored = 0;
  for (const s of responded) {
    const label = s.analysis?.sentiment || s.response?.band || "unknown";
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

/** A survey's sentiment: the AI's when analysed, otherwise from the score. */
export const sentimentOf = (survey) => survey?.analysis?.sentiment || survey?.response?.band || "unknown";

// Public survey page (no sign-in)
async function callPublic(name, payload) {
  if (!firebaseEnabled) throw new Error("This page isn't available right now.");
  const functions = getFirebaseFunctions();
  if (!functions) throw new Error("This page isn't available right now.");
  const result = await httpsCallable(functions, name, { timeout: 120000 })(payload);
  return result.data || {};
}

export const publicGetSurvey = (token) => callPublic("communityFeedbackPublicGet", { token });
export const publicSubmitSurvey = (token, input) => callPublic("communityFeedbackPublicSubmit", { token, ...input });
export const publicFollowUp = (token, message = "", stop = false) => callPublic("communityFeedbackPublicFollowUp", { token, message, stop });
export const publicOptOut = (token) => callPublic("communityFeedbackPublicOptOut", { token });
