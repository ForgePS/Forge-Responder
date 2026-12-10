/**
 * Parity workstream "aiStudio" (docs/parity/PLAN.md section 8): monthly board reports,
 * automated document capture and AI incident summary videos. Handlers live in
 * ./aiStudio/service.js; this file only declares the Cloud Functions.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 * deps: { admin, onCall, onRequest, onSchedule, onDocumentWritten, HttpsError, secrets }
 */
const common = require("./common");

function register({ admin, onCall, secrets }) {
  const service = require("./aiStudio/service");
  const db = () => admin.firestore();
  const getClient = () => common.anthropicClient(secrets.anthropicApiKey.value(), { timeout: 240_000 });
  const plain = (handler, timeoutSeconds = 60) => onCall({ memory: "256MiB", timeoutSeconds }, (request) =>
    handler(db(), request, { bucket: admin.storage().bucket() }));
  const ai = (handler) => onCall({ secrets: [secrets.anthropicApiKey], memory: "1GiB", timeoutSeconds: 540 }, (request) =>
    handler(db(), request, { getClient, bucket: admin.storage().bucket() }));

  return {
    // Board reports
    aiStudioBoardMetrics: plain(service.boardMetrics, 120),
    aiStudioBoardDraft: ai(service.boardDraft),
    aiStudioBoardRefreshMetrics: plain(service.boardRefreshMetrics, 120),
    aiStudioBoardSave: plain(service.boardSave),
    aiStudioBoardPublish: plain(service.boardPublish),
    // Document capture
    aiStudioCaptureCreate: plain(service.captureCreate),
    aiStudioCaptureExtract: ai(service.captureExtract),
    aiStudioCaptureSave: plain(service.captureSave),
    aiStudioCaptureFile: plain(service.captureFile),
    aiStudioCaptureDiscard: plain(service.captureDiscard),
    // Incident videos
    aiStudioVideoReports: plain(service.videoReports),
    aiStudioVideoScript: ai(service.videoScript),
    aiStudioVideoSave: plain(service.videoSave),
  };
}

module.exports = { register };
