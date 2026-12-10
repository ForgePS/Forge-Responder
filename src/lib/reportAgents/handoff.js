/**
 * "Start a NERIS draft from this" on the Dispatch Audio page: the recording is kept
 * here until the NERIS page picks it up (it survives the lazy page load). The NERIS
 * page starts a draft and opens the report assistant on it; nothing is filled in
 * until the member accepts the assistant's proposals.
 */
import { INCIDENT_KINDS } from "../neris/reportModel.js";

export const NERIS_PAGE = "NERIS Fire Reports";

let pending = null;

/** @param {{recordingId:string, incidentDate?:string, incidentAddress?:string, disciplines?:string[], title?:string}} draft */
export function startDraftFromRecording(draft) {
  pending = draft?.recordingId ? {
    recordingId: String(draft.recordingId),
    incidentDate: String(draft.incidentDate || ""),
    incidentAddress: String(draft.incidentAddress || "").slice(0, 200),
    disciplines: Array.isArray(draft.disciplines) ? draft.disciplines.map(String) : [],
    title: String(draft.title || "").slice(0, 120),
    at: Date.now(),
  } : null;
}

/** The NERIS page takes the pending draft request (once). Requests older than a minute are dropped. */
export function takeDraftFromRecording() {
  const request = pending;
  pending = null;
  if (!request || Date.now() - request.at > 60_000) return null;
  return request;
}

/** NERIS disciplines for the kind of call the recording sounds like. */
export function disciplinesFor(callKind) {
  const kind = INCIDENT_KINDS.find((k) => k.id === callKind);
  return kind?.discipline ? [kind.discipline] : [];
}

/** "YYYY-MM-DD" of the recording's start time or the first time heard on it. */
export function incidentDateFor(recording) {
  const first = (recording?.extraction?.times || []).map((t) => t.clockTime).find(Boolean);
  const value = String(recording?.recordedAt || first || "");
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
}
