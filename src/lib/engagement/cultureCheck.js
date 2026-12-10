/**
 * Culture Check in the browser: callables (functions/lib/parity/engagement/culture.js)
 * and read-only watches. Individual answers are never readable from Firestore; a member
 * reaches their own only through cultureMyCheckIns while the check-in is open.
 */
import { orderBy } from "firebase/firestore";
import { callParity, newRequestId, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";

export const CULTURE_AREAS = [
  { key: "leadership", label: "Leadership and trust" },
  { key: "communication", label: "Communication" },
  { key: "workload", label: "Workload and staffing" },
  { key: "growth", label: "Training and growth" },
  { key: "wellness", label: "Wellness and mental health" },
  { key: "belonging", label: "Belonging and morale" },
];
export const ANONYMITY_FLOOR = 5;
export const areaLabel = (key) => CULTURE_AREAS.find((a) => a.key === key)?.label || "";

export const ROUND_STATUS_LABELS = { draft: "Draft", open: "Open", closing: "Closing", closed: "Closed" };

// Members
export const fetchMyCheckIns = (departmentId) => callParity("cultureMyCheckIns", { departmentId });
export const sendInterviewTurn = (departmentId, roundId, { message = "", rating = null, skip = false } = {}) =>
  callParity("cultureInterviewTurn", { departmentId, roundId, message, rating, skip }, 120000);
export const startInterview = (departmentId, roundId) => callParity("cultureInterviewTurn", { departmentId, roundId }, 60000);
export const finishInterview = (departmentId, roundId) => callParity("cultureFinishInterview", { departmentId, roundId });
export const deleteMyInterview = (departmentId, roundId) => callParity("cultureDeleteMyInterview", { departmentId, roundId });

// Managers
export const listInvitees = (departmentId) => callParity("cultureListInvitees", { departmentId });
export const saveRound = (departmentId, round) => callParity("cultureSaveRound", { departmentId, round, requestId: newRequestId() });
export const setRoundStatus = (departmentId, roundId, status) => callParity("cultureSetRoundStatus", { departmentId, roundId, status }, 300000);
export const summarizeRound = (departmentId, roundId) => callParity("cultureSummarizeRound", { departmentId, roundId }, 300000);
export const reviewSummary = (departmentId, roundId, leadershipNotes) => callParity("cultureReviewSummary", { departmentId, roundId, leadershipNotes });
export const saveCultureSettings = (departmentId, settings) => callParity("cultureSaveSettings", { departmentId, settings });

// Reads (rounds, summaries, settings only)
export const watchRounds = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "cultureRounds", [orderBy("createdAt", "desc")], onData, onError);
export const watchSummaries = (departmentId, onData, onError) =>
  watchTenantCollection(departmentId, "cultureSummaries", [], onData, onError);
export const watchCultureSettings = (departmentId, onData, onError) =>
  watchTenantDoc(departmentId, "cultureSettings", "main", onData, onError);

/** Trend rows (oldest first) from summaries joined to their rounds. */
export function trendRows(summaries = []) {
  return [...summaries]
    .sort((a, b) => String(a.roundClosedOn || a.createdAt || "").localeCompare(String(b.roundClosedOn || b.createdAt || "")))
    .map((s) => ({
      roundId: s.roundId,
      title: s.roundTitle || s.roundId,
      closedOn: s.roundClosedOn || "",
      count: s.interviewCount,
      areas: Object.fromEntries(CULTURE_AREAS.map(({ key }) => [key, {
        rating: s.ratings?.[key]?.average ?? null,
        score: (s.areas || []).find((a) => a.key === key)?.score ?? null,
      }])),
    }));
}

/** Change from the previous round (null when either is missing). */
export function delta(current, previous) {
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  return Math.round((current - previous) * 10) / 10;
}

/** What the round's progress says, without an exact count below the floor. */
export function progressText(round, floor = ANONYMITY_FLOOR) {
  const p = round?.progress;
  if (!p || p.belowFloor) return `Fewer than ${floor} finished`;
  return `${p.completedCount} finished`;
}
