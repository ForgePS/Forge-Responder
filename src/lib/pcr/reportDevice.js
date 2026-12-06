/**
 * The tablet, phone or computer a patient care report was written on (pure; unit tested). NEMSIS has no element for
 * this, so it is department-only report data: kept on the report as `reportDevice`, next to signatureNotes and
 * workersComp, synced like them (fieldPcr.js pcrMergePaths), and never part of the NEMSIS document (`nemsis`), the
 * XML export or its validation.
 *
 *   reportDevice: {
 *     app,          // "FORGE FIELD" or "RMS": where the report was started
 *     detected,     // what the app could tell about the device it ran on, e.g. "Android tablet · Chrome"
 *     listedId?,    // the department's tablet or phone (settings/emsForm.reportDevices) it is, when known
 *     name?,        // that entry's name when picked, e.g. "Medic 1 tablet"
 *     assetTag?,    // and its asset tag
 *   }
 *
 * FORGE FIELD fills it in when a report starts: `detected` always, and the listed tablet this device was set to on
 * the EMS card's "Crew and unit" screen. Crews (and the RMS) can pick another listed tablet or clear the pick.
 */

export const REPORT_DEVICE_KEY = "reportDevice";
export const APP_NAMES = Object.freeze({ field: "FORGE FIELD", rms: "RMS" });

const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * A short, non-identifying description of the device from the browser: "iPad · Safari", "Android phone · Chrome",
 * "Windows computer · Edge". Never a serial number, IP address or anything that identifies a person.
 * nav: { userAgent, maxTouchPoints, platform } (navigator, or a stand-in in tests).
 */
export function describeThisDevice(nav = {}) {
  const ua = String(nav.userAgent || "");
  const touch = Number(nav.maxTouchPoints || 0) > 1;
  let kind = "";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch)) kind = "iPad";
  else if (/iPhone|iPod/.test(ua)) kind = "iPhone";
  else if (/Android/.test(ua)) kind = /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  else if (/CrOS/.test(ua)) kind = "Chromebook";
  else if (/Windows/.test(ua)) kind = touch ? "Windows tablet" : "Windows computer";
  else if (/Macintosh|Mac OS X/.test(ua)) kind = "Mac";
  else if (/Linux/.test(ua)) kind = "Linux computer";
  let browser = "";
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/SamsungBrowser\//.test(ua)) browser = "Samsung Internet";
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = "Firefox";
  else if (/Chrome\/|CriOS\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua)) browser = "Safari";
  return [kind, browser].filter(Boolean).join(" · ") || "Unknown device";
}

/** The stored value, cleaned (null when there's nothing worth keeping). */
export function normalizeReportDevice(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  const app = text(raw.app, 40);
  if (app) out.app = app;
  const detected = text(raw.detected, 80);
  if (detected) out.detected = detected;
  const listedId = /^[A-Za-z0-9_-]{1,40}$/.test(String(raw.listedId ?? "")) ? String(raw.listedId) : "";
  const name = text(raw.name, 50);
  if (listedId && name) {
    out.listedId = listedId;
    out.name = name;
    const assetTag = text(raw.assetTag, 50);
    if (assetTag) out.assetTag = assetTag;
  }
  return Object.keys(out).length ? out : null;
}

/** A new report's reportDevice: where it was started, what device that was, and the listed tablet when known. */
export function newReportDevice({ app, nav, listed = null } = {}) {
  return normalizeReportDevice({
    app,
    detected: describeThisDevice(nav),
    ...(listed ? { listedId: listed.id, name: listed.name, assetTag: listed.assetTag } : {}),
  });
}

/** Pick a listed tablet or phone for the report (null/undefined clears the pick; what was detected stays). */
export function pickReportDevice(current, listed) {
  const base = normalizeReportDevice(current) || {};
  const { listedId: _l, name: _n, assetTag: _a, ...rest } = base;
  return normalizeReportDevice(listed ? { ...rest, listedId: listed.id, name: listed.name, assetTag: listed.assetTag } : rest);
}

/** One line for the report: "Medic 1 tablet (asset tag T-104)", or "Android tablet · Chrome (detected)". */
export function reportDeviceLabel(value) {
  const d = normalizeReportDevice(value);
  if (!d) return "";
  if (d.name) return d.assetTag ? `${d.name} (asset tag ${d.assetTag})` : d.name;
  return d.detected ? `${d.detected} (detected)` : "";
}
