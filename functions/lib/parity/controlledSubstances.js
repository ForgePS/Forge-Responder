/**
 * Parity workstream "controlledSubstances" (docs/parity/PLAN.md). Not built yet: registers no functions.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 * deps: { admin, onCall, onRequest, onSchedule, onDocumentWritten, HttpsError, secrets }
 * where secrets = { anthropicApiKey, resendApiKey, twilioAccountSid, twilioAuthToken, twilioFromNumber }.
 */
function register() {
  return {};
}

module.exports = { register };
