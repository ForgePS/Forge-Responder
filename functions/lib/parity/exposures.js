/**
 * Parity workstream "exposures": health and exposure records (docs/parity/PLAN.md,
 * docs/parity/exposures.md). The callables live in ./exposures/service.js, the pure
 * rules in ./exposures/logic.js.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 */
function register({ admin, onCall }) {
  const service = require("./exposures/service");
  const options = { memory: "256MiB", timeoutSeconds: 60 };
  const call = (handler) => onCall(options, (request) => handler(admin.firestore(), request));
  const callWithFiles = (handler) => onCall(options, (request) => handler(admin.firestore(), admin.storage().bucket(), request));
  return {
    exposureSaveRecord: call(service.saveExposure),
    exposureSetStatus: call(service.setExposureStatus),
    exposureSaveFollowUp: call(service.saveFollowUp),
    exposureAttachDocument: callWithFiles(service.attachDocument),
    exposureRemoveDocument: callWithFiles(service.removeDocument),
    exposureSaveHealthRecord: call(service.saveHealthRecord),
    exposureVoidHealthRecord: call(service.voidHealthRecord),
    exposureSaveMyHealthRecord: call(service.saveMyHealthRecord),
    exposureWithdrawMyHealthRecord: call(service.withdrawMyHealthRecord),
    exposureVerifyHealthRecord: call(service.verifyHealthRecord),
    exposureSaveSettings: call(service.saveSettings),
    exposureMemberHistory: call(service.memberHistory),
  };
}

module.exports = { register };
