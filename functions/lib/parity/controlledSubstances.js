/**
 * Parity workstream "controlledSubstances" (docs/parity/PLAN.md): the EMS controlled
 * substances ledger (slice E5). The logic lives in ./controlledSubstances/.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 * deps: { admin, onCall, onRequest, onSchedule, onDocumentWritten, HttpsError, secrets }.
 */
function register({ admin, onCall, onSchedule }) {
  const service = require("./controlledSubstances/service");
  const call = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) => handler(admin.firestore(), request));
  return {
    controlledSubstancesSaveSettings: call(service.saveSettings),
    controlledSubstancesSaveContainer: call(service.saveContainer),
    controlledSubstancesListMedications: call(service.listMedications),
    controlledSubstancesRecord: call(service.record),
    controlledSubstancesWitness: call(service.witness),
    controlledSubstancesCancelPending: call(service.cancelPending),
    controlledSubstancesReverse: call(service.reverse),
    controlledSubstancesUpdateDiscrepancy: call(service.updateDiscrepancy),
    controlledSubstancesVerifyChain: onCall({ memory: "512MiB", timeoutSeconds: 300 }, (request) => service.verifyChain(admin.firestore(), request)),
    controlledSubstancesAddAttachment: onCall({ memory: "256MiB", timeoutSeconds: 60 },
      (request) => service.addAttachment(admin.firestore(), admin.storage().bucket(), request)),
    // Pending witness actions past their window: mark expired and release reserved units.
    controlledSubstancesExpirePending: onSchedule({ schedule: "every 15 minutes", timeoutSeconds: 300, memory: "256MiB" },
      () => service.expireStalePending(admin.firestore()).then(() => undefined)),
  };
}

module.exports = { register };
