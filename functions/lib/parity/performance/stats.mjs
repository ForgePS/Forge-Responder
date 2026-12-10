/**
 * Small statistics used by response performance (pure; no dependencies).
 *
 * Shared by Cloud Functions (functions/lib/parity/performance/service.js, through
 * dynamic import) and the browser (src/lib/performance/), so the numbers a chief
 * sees on screen are the numbers the nightly job stored.
 */

/** Finite numbers only, sorted ascending. */
export function sortedFinite(values = []) {
  return values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
}

/**
 * Nearest-rank percentile (the method NFPA 1710 and CFAI reports use: the value at or
 * below which p% of the measured incidents fall). null when nothing was measured.
 */
export function percentile(values = [], p = 90) {
  const sorted = sortedFinite(values);
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

export function median(values = []) {
  const sorted = sortedFinite(values);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function mean(values = []) {
  const list = sortedFinite(values);
  return list.length ? list.reduce((s, v) => s + v, 0) / list.length : null;
}

/** Median absolute deviation (unscaled). */
export function mad(values = [], center = median(values)) {
  if (center === null) return null;
  return median(sortedFinite(values).map((v) => Math.abs(v - center)));
}

/**
 * Robust z-score of x against a sample: 0.6745 (x - median) / MAD (Iglewicz and Hoaglin).
 * When most values are identical the MAD is 0; `minScale` keeps one ordinary value from
 * reading as infinitely unusual. Returns null for an empty sample.
 */
export function robustZ(x, sample = [], { minScale = 0 } = {}) {
  const center = median(sample);
  if (center === null || !Number.isFinite(x)) return null;
  const spread = Math.max(mad(sample, center) || 0, minScale);
  if (spread === 0) return x === center ? 0 : (x > center ? Infinity : -Infinity);
  return (0.6745 * (x - center)) / spread;
}

/** Share of values at or under the limit, as a whole percent (null when none measured). */
export function percentWithin(values = [], limit) {
  const list = sortedFinite(values);
  if (!list.length || !Number.isFinite(limit)) return null;
  return Math.round((list.filter((v) => v <= limit).length / list.length) * 1000) / 10;
}

/** Group items by a key function; returns a Map (insertion order). Blank keys go under `blank`. */
export function groupBy(items = [], keyOf, blank = "Not recorded") {
  const out = new Map();
  for (const item of items) {
    const raw = keyOf(item);
    const keys = Array.isArray(raw) ? (raw.length ? raw : [blank]) : [raw === undefined || raw === null || raw === "" ? blank : raw];
    for (const key of keys) {
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(item);
    }
  }
  return out;
}

/** Round to whole seconds (null stays null). */
export const roundSeconds = (v) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v));
