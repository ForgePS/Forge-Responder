/**
 * Parity workstream "performance" (docs/parity/PLAN.md, docs/parity/performance.md):
 * NFPA 1710/1720 response performance with anomaly detection, ISO and CFAI reporting,
 * EMS performance, and the portal's My Incident Responses and training hours.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 * The work is in ./performance/service.js; the math in ./performance/*.mjs.
 */
const service = require("./performance/service");
const common = require("./common");

function register(deps) {
  const { admin, onCall, onSchedule, secrets } = deps;
  const db = () => admin.firestore();

  return {
    /** Nightly: rows, anomaly flags, EMS rows and ISO hours for every department. */
    performanceNightly: onSchedule(
      { schedule: "every day 03:15", timeZone: "America/Chicago", memory: "1GiB", timeoutSeconds: 540, retryCount: 0 },
      async () => {
        const results = await service.runAll(db());
        // Counts and ids only.
        console.info("performance nightly", JSON.stringify(results));
      },
    ),

    /** A manager updates everything now (manageResponsePerformance or manageHeatZoneSettings). */
    performanceRefresh: onCall({ memory: "1GiB", timeoutSeconds: 300 }, (request) => service.refresh(db(), request)),

    /** Benchmarks, demand zones and anomaly settings; or ISO and CFAI settings (section). */
    performanceSaveSettings: onCall({ memory: "256MiB", timeoutSeconds: 30 }, (request) => service.saveSettings(db(), request)),

    /** Mark a flag reviewed or dismissed (with a reason), or reopen it. */
    performanceReviewAnomaly: onCall({ memory: "256MiB", timeoutSeconds: 30 }, (request) => service.reviewAnomaly(db(), request)),

    /** A plain-language explanation of a flag from Claude, stored on the flag as a draft. */
    performanceExplainAnomaly: onCall(
      { secrets: [secrets.anthropicApiKey], memory: "512MiB", timeoutSeconds: 120 },
      (request) => service.explainAnomaly(db(), request, {
        getClient: () => common.anthropicClient(secrets.anthropicApiKey.value()),
      }),
    ),

    /** Portal: the incidents the signed-in member responded to. */
    performanceMyResponses: onCall({ memory: "512MiB", timeoutSeconds: 60 }, (request) => service.myResponses(db(), request)),

    /** Portal: the signed-in member's training hours. */
    performanceMyTrainingHours: onCall({ memory: "256MiB", timeoutSeconds: 30 }, (request) => service.myTrainingHours(db(), request)),
  };
}

module.exports = { register };
