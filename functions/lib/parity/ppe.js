/**
 * Parity workstream "ppe": PPE & SCBA (NFPA 1850). See functions/lib/parity/ppe/ for the
 * rules (logic.js), gear and its lifecycle (gear.js), service providers, work orders and
 * billing (providers.js), SCBA tests and seats (scba.js), due-date reminders
 * (reminders.js, reminderLogic.js) and the spreadsheet import (imports.js, importLogic.js).
 * docs/parity/ppe.md lists the collections and callables.
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 */
function register({ admin, onCall, onSchedule, secrets }) {
  const gear = require("./ppe/gear");
  const providers = require("./ppe/providers");
  const scba = require("./ppe/scba");
  const reminders = require("./ppe/reminders");
  const imports = require("./ppe/imports");
  const { sendTextEmail } = require("../mailer");
  const emailSecrets = secrets?.resendApiKey ? [secrets.resendApiKey] : [];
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
    // Spreadsheet import: a file of up to 2,000 rows checked, written in batches, undone.
    ppeImportPreview: call(imports.previewImport, { memory: "512MiB", timeoutSeconds: 120 }),
    ppeImportApply: call(imports.applyImport, { memory: "512MiB", timeoutSeconds: 540 }),
    ppeImportRollback: call(imports.rollbackImport, { memory: "512MiB", timeoutSeconds: 540 }),
    // Due-date reminders: a manager sends now; the daily job runs every department that turned them on.
    ppeSendRemindersNow: onCall({ ...options, memory: "512MiB", timeoutSeconds: 300, secrets: emailSecrets }, (request) =>
      reminders.sendNow(admin.firestore(), request, { send: sendTextEmail })),
    // Early morning Central (before day shift); 512 MiB gets a bigger CPU share on staging (see functions/index.js).
    ppeRemindersDaily: onSchedule(
      { schedule: "every day 05:40", timeZone: "America/Chicago", memory: "512MiB", timeoutSeconds: 540, retryCount: 1, secrets: emailSecrets },
      async () => {
        const result = await reminders.runAll(admin.firestore(), { send: sendTextEmail, deadline: Date.now() + 480_000 });
        // Counts and ids only.
        console.log("PPE reminders", JSON.stringify({ today: result.today, departments: result.departments, stoppedEarly: result.stoppedEarly, results: result.results.slice(0, 200) }));
      },
    ),
  };
}

module.exports = { register };
