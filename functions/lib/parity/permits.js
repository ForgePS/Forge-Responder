/**
 * Parity workstream "permits" (docs/parity/PLAN.md): permits (IFC 105) and plan review.
 *
 * Two callables, each taking { departmentId, action, ... }, so the module adds two
 * functions rather than thirty:
 *   permitsApi     permit settings and types, applications, review, fees and payments,
 *                  required inspections, issue, revoke, withdraw, renew, documents
 *   planReviewApi  submittals, reviewer, plan sets, comments, cycle decisions and
 *                  letters, resubmittals, acceptance inspections
 * and one scheduled job:
 *   permitsDailyExpirations  marks permits expired and reminds permit staff before expiry
 *
 * Handlers live in ./permits/ (permitService.js, planReviewService.js) and take (db, request)
 * or (db, bucket, request) so the emulator tests call them directly.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 */
const permitService = require("./permits/permitService");
const planReviewService = require("./permits/planReviewService");

/** Route { action } to its handler; unknown actions are refused. */
function dispatcher(HttpsError, actions, fileActions, getDb, getBucket) {
  return (request) => {
    const action = String(request.data?.action || "");
    if (Object.prototype.hasOwnProperty.call(actions, action)) return actions[action](getDb(), request);
    if (Object.prototype.hasOwnProperty.call(fileActions, action)) return fileActions[action](getDb(), getBucket(), request);
    throw new HttpsError("invalid-argument", "Unknown action.");
  };
}

function register({ admin, onCall, onSchedule, HttpsError }) {
  const getDb = () => admin.firestore();
  const getBucket = () => admin.storage().bucket();
  const options = { memory: "256MiB", timeoutSeconds: 60 };
  return {
    permitsApi: onCall(options, dispatcher(HttpsError, permitService.ACTIONS, permitService.FILE_ACTIONS, getDb, getBucket)),
    planReviewApi: onCall(options, dispatcher(HttpsError, planReviewService.ACTIONS, planReviewService.FILE_ACTIONS, getDb, getBucket)),
    permitsDailyExpirations: onSchedule(
      { schedule: "every day 06:15", timeZone: "America/Chicago", retryCount: 1, timeoutSeconds: 540 },
      async () => {
        const result = await permitService.runDailyJob(getDb());
        console.log("permitsDailyExpirations", JSON.stringify(result));
      },
    ),
  };
}

module.exports = { register, dispatcher };
