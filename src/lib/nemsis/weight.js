/**
 * Patient weight in kilograms and pounds. NEMSIS stores weight only in kilograms (eExam.01 Estimated Body Weight in
 * Kilograms: 0.1–999.9, one decimal place); pounds are worked out from it for entry and display.
 */

export const WEIGHT_EL = "eExam.01";
export const KG_PER_LB = 0.45359237;

/** A positive number from typed text ("150", "68.5", " 70 "), or null. */
export function parseWeight(text) {
  const s = String(text ?? "").trim();
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** One decimal place, without a trailing ".0": 68.04 → "68", 68.46 → "68.5". */
export function formatWeight(n) {
  if (!Number.isFinite(n)) return "";
  const rounded = Math.round(n * 10) / 10;
  return String(Number(rounded.toFixed(1)));
}

/** Kilograms (as NEMSIS stores them) for typed pounds, or "" when it isn't a weight. */
export function kgFromLb(lbText) {
  const lb = parseWeight(lbText);
  return lb === null ? "" : formatWeight(lb * KG_PER_LB);
}

/** Pounds for stored or typed kilograms, or "" when it isn't a weight. */
export function lbFromKg(kgText) {
  const kg = parseWeight(kgText);
  return kg === null ? "" : formatWeight(kg / KG_PER_LB);
}

/** "68 kg (149.9 lb)" for display; text that isn't a number (such as "Not Recorded") as given. */
export function weightText(kgText) {
  const kg = String(kgText ?? "").trim();
  if (!kg) return "";
  const lb = lbFromKg(kg);
  return lb ? `${kg} kg (${lb} lb)` : kg;
}
