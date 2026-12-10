/**
 * Parity workstream "ppe": PPE & SCBA (NFPA 1850). See functions/lib/parity/ppe/ for the
 * rules (logic.js), gear and its lifecycle (gear.js), service providers, work orders and
 * billing (providers.js), and SCBA tests and seats (scba.js). docs/parity/ppe.md lists
 * the collections and callables.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 */
function register({ admin, onCall }) {
  const gear = require("./ppe/gear");
  const providers = require("./ppe/providers");
  const scba = require("./ppe/scba");
  const options = { memory: "256MiB", timeoutSeconds: 60 };
  const call = (handler, extra = {}) => onCall({ ...options, ...extra }, (request) =>
    handler(admin.firestore(), request, admin.storage().bucket()));
  return {
    ppeSaveSettings: call(gear.saveSettings, { timeoutSeconds: 300 }),
    ppeSaveItem: call(gear.saveItem),
    ppeAssignItem: call(gear.assignItem),
    ppeRecordService: call(gear.recordService),
    ppeReportContamination: call(gear.reportContamination),
    ppeReportProblem: call(gear.reportProblem),
    ppeSetStatus: call(gear.setStatus),
    ppeAddFile: call(gear.addFile),
    ppeRemoveFile: call(gear.removeFile),
    ppeMyGear: call(gear.myGear),
    ppeReportMyGear: call(gear.reportMyGear),
    ppeSaveProvider: call(providers.saveProvider),
    ppeCreateWorkOrder: call(providers.createWorkOrder),
    ppeReturnWorkOrderItems: call(providers.returnWorkOrderItems),
    ppeRecordInvoice: call(providers.recordInvoice),
    ppeCancelWorkOrder: call(providers.cancelWorkOrder),
    scbaRecordFlowTest: call(scba.recordFlowTest),
    scbaRecordHydroTest: call(scba.recordHydroTest),
    scbaRecordFitTest: call(scba.recordFitTest),
    scbaAssignSeat: call(scba.assignSeat),
  };
}

module.exports = { register };
