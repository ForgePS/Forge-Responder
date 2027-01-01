/**
 * When FORGE FIELD may offer "Submit to NERIS" (pure, unit tested).
 * The server (functions/lib/nerisSubmit.js) checks everything again; this only
 * keeps the phone's button honest.
 */

/** Records on the phone for this report that haven't reached FORGE yet. */
export function hasUnsentCopy(records = [], reportId = "") {
  return Boolean(reportId) && records.some((row) => row.kind === "incident" && row.data?.id === reportId && row.status !== "synced");
}

/**
 * Sending needs a signal and the exact copy FORGE has saved: nothing waiting on
 * the phone and no edits since it was downloaded.
 * @param {{ report: object, serverCopy: object|null, pendingOnDevice: boolean, online: boolean }} input
 * @returns {string} "" when sending is allowed, otherwise the reason
 */
export function fieldSubmitBlocker({ report = {}, serverCopy = null, pendingOnDevice = false, online = false } = {}) {
  if (!online) return "You're offline. Reports only go to NERIS with a signal, never from the phone's queue.";
  if (!serverCopy) return "This report isn't on the server yet. Save and send it, then open it again once it has synced.";
  if (pendingOnDevice) return "This report has changes waiting on this phone. Let them sync, then open the report again.";
  if (!report.updatedAt || !serverCopy.updatedAt || String(report.updatedAt) !== String(serverCopy.updatedAt)) {
    return "You've changed this report on the phone. Save and send it, then open it again once it has synced.";
  }
  return "";
}
