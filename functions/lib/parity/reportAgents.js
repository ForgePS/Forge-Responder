/**
 * Parity workstream "reportAgents" (docs/parity/PLAN.md, docs/parity/reportAgents.md):
 * the NERIS report agent (conversational report entry and in-editor questions) and
 * dispatch audio transcription (Speech-to-Text v2 batch, then the AI reads the transcript).
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 * deps: { admin, onCall, onRequest, onSchedule, onDocumentWritten, HttpsError, secrets }.
 *
 * Local emulator without keys: REPORT_AGENTS_AI=sample and DISPATCH_AUDIO_TRANSCRIBER=sample
 * use fixed stand-ins, so nothing is sent to Anthropic or Google.
 */
const common = require("./common");
const service = require("./reportAgents/service");
const { speechAdapter, sampleSpeech } = require("./reportAgents/speech");
const { sampleClient } = require("./reportAgents/sample");

function register(deps) {
  const { admin, onCall, secrets } = deps;
  const db = () => admin.firestore();
  const emulator = process.env.FUNCTIONS_EMULATOR === "true";
  const getClient = () => (emulator && process.env.REPORT_AGENTS_AI === "sample"
    ? sampleClient
    : common.anthropicClient(secrets.anthropicApiKey.value(), { timeout: 120_000 }));
  const speech = () => (emulator && process.env.DISPATCH_AUDIO_TRANSCRIBER === "sample" ? sampleSpeech : speechAdapter());
  const bucket = () => admin.storage().bucket();

  const plain = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) => handler(db(), request));
  const ai = (handler, timeoutSeconds = 300) => onCall(
    { secrets: [secrets.anthropicApiKey], memory: "512MiB", timeoutSeconds },
    (request) => handler(db(), request, { getClient, speech: speech(), bucket: bucket() }),
  );

  return {
    reportAgentSend: ai(service.reportAgentSend, 300),
    reportAgentDecide: plain(service.reportAgentDecide),
    reportAgentReset: plain(service.reportAgentReset),
    dispatchAudioRecentAlerts: plain(service.dispatchAudioRecentAlerts),
    dispatchAudioCreateUpload: plain(service.dispatchAudioCreateUpload),
    dispatchAudioUpdate: plain(service.dispatchAudioUpdate),
    dispatchAudioTranscribe: onCall({ memory: "256MiB", timeoutSeconds: 120 }, (request) =>
      service.dispatchAudioTranscribe(db(), request, { bucket: bucket(), speech: speech() })),
    dispatchAudioCheck: ai(service.dispatchAudioCheck, 300),
    dispatchAudioExtract: ai(service.dispatchAudioExtract, 300),
    dispatchAudioDelete: onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) =>
      service.dispatchAudioDelete(db(), request, { bucket: bucket() })),
  };
}

module.exports = { register };
