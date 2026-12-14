/**
 * Browser side of the report assistant and dispatch audio
 * (functions/lib/parity/reportAgents). Every change goes through a callable;
 * the browser only reads its own conversation and the department's recordings.
 */
import { orderBy, limit } from "firebase/firestore";
import { getBlob, ref, uploadBytes } from "firebase/storage";
import { getFirebaseStorage } from "../firebaseClient.js";
import { callParity, watchTenantCollection, watchTenantDoc } from "../parity/callable.js";

export const CONVERSATIONS = "aiAgentConversations";
export const RECORDINGS = "dispatchAudioRecordings";
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024;

/** File types the upload accepts (the same list the server and Storage rules check). */
export const AUDIO_TYPES = {
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav",
  "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/m4a": "m4a", "audio/ogg": "ogg", "audio/webm": "webm",
  "audio/flac": "flac", "audio/x-flac": "flac",
};
const BY_EXTENSION = { mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", webm: "audio/webm", flac: "audio/flac" };
export const AUDIO_ACCEPT = ".mp3,.wav,.m4a,.ogg,.webm,.flac,audio/*";

/** The file's audio type, from the browser or (when it doesn't say) the file name. "" if not accepted. */
export function audioType(file) {
  const type = String(file?.type || "").toLowerCase();
  if (AUDIO_TYPES[type]) return type;
  const ext = String(file?.name || "").toLowerCase().split(".").pop();
  return BY_EXTENSION[ext] || "";
}

export function conversationId(reportId, uid) {
  return reportId && uid ? `${reportId}__${uid}` : "";
}

export function watchConversation(departmentId, reportId, uid, onData, onError) {
  return watchTenantDoc(departmentId, CONVERSATIONS, conversationId(reportId, uid), onData, onError);
}

export function watchRecordings(departmentId, onData, onError) {
  return watchTenantCollection(departmentId, RECORDINGS, [orderBy("createdAt", "desc"), limit(100)], onData, onError);
}

// ---------------------------------------------------------------- report assistant

// Every callable checks membership in the department named by departmentId.
export const sendToAgent = (departmentId, { reportId, report, message, requestId, dispatchAudioId }) =>
  callParity("reportAgentSend", { departmentId, reportId, report, message, requestId, ...(dispatchAudioId ? { dispatchAudioId } : {}) }, 300000);
export const decideProposals = (departmentId, { reportId, proposalIds, decision }) => callParity("reportAgentDecide", { departmentId, reportId, proposalIds, decision });
export const resetConversation = (departmentId, reportId) => callParity("reportAgentReset", { departmentId, reportId });

// ---------------------------------------------------------------- dispatch audio

export const recentAlerts = (departmentId) => callParity("dispatchAudioRecentAlerts", { departmentId });
export const updateRecording = (departmentId, payload) => callParity("dispatchAudioUpdate", { ...payload, departmentId });
export const startTranscription = (departmentId, recordingId) => callParity("dispatchAudioTranscribe", { departmentId, recordingId }, 120000);
export const checkTranscription = (departmentId, recordingId) => callParity("dispatchAudioCheck", { departmentId, recordingId }, 300000);
export const extractRecording = (departmentId, recordingId) => callParity("dispatchAudioExtract", { departmentId, recordingId }, 300000);
export const deleteRecording = (departmentId, recordingId) => callParity("dispatchAudioDelete", { departmentId, recordingId });

/**
 * Reserve a recording, upload the audio to the path the server gave, then start the
 * transcription. Returns the recording id. `onStage` is told "reserving", "uploading", "starting".
 */
export async function uploadRecording({ departmentId, file, title, recordedAt, active911AlertId, uid }, onStage = () => {}) {
  const contentType = audioType(file);
  if (!contentType) throw new Error("Upload an MP3, WAV, M4A, OGG, WebM or FLAC audio file.");
  if (file.size > MAX_AUDIO_BYTES) throw new Error("The recording is larger than 50 MB.");
  onStage("reserving");
  const { recordingId, uploadPath } = await callParity("dispatchAudioCreateUpload", {
    departmentId, fileName: file.name, contentType, size: file.size, title, recordedAt, active911AlertId,
  });
  const storage = getFirebaseStorage();
  if (!storage) throw new Error("File storage isn't configured.");
  onStage("uploading");
  await uploadBytes(ref(storage, uploadPath), file, { contentType, customMetadata: { uploadedBy: uid } });
  onStage("starting");
  await startTranscription(departmentId, recordingId);
  return recordingId;
}

/** The recording's audio as an object URL for the player (the caller revokes it). */
export async function audioUrl(uploadPath) {
  const storage = getFirebaseStorage();
  if (!storage || !uploadPath) return "";
  return URL.createObjectURL(await getBlob(ref(storage, uploadPath)));
}

/** Seconds as m:ss (or h:mm:ss). */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${rest}` : `${m}:${rest}`;
}
