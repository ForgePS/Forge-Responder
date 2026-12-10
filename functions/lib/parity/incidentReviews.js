/**
 * Parity workstream "incidentReviews" (docs/parity/PLAN.md, docs/parity/incidentReviews.md):
 * fire investigations and AI-facilitated after action reviews.
 *
 *   fireInvestigations   { action, departmentId, ... }  ./incidentReviews/investigations.js
 *   afterActionReviews   { action, departmentId, ... }  ./incidentReviews/afterActions.js
 *   afterActionAiDraft   { departmentId, reviewId }     Claude drafts the AAR for the facilitator
 *
 * One callable per area (dispatching on `action`) keeps the number of deployed functions
 * small; each action checks membership, permission and plan itself.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 */
function register(deps) {
  const { admin, onCall, secrets } = deps;
  const investigations = require("./incidentReviews/investigations");
  const afterActions = require("./incidentReviews/afterActions");
  const common = require("./common");
  const bucket = () => admin.storage().bucket();

  return {
    fireInvestigations: onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) =>
      investigations.dispatch(admin.firestore(), request, { bucket: bucket() })),
    afterActionReviews: onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) =>
      afterActions.dispatch(admin.firestore(), request, { bucket: bucket() })),
    afterActionAiDraft: onCall({ secrets: [secrets.anthropicApiKey], memory: "512MiB", timeoutSeconds: 180 }, (request) =>
      afterActions.aiDraft(admin.firestore(), request, {
        getClient: () => common.anthropicClient(secrets.anthropicApiKey.value(), { timeout: 150_000 }),
      })),
  };
}

module.exports = { register };
