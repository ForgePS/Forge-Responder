/**
 * Signature ink as data: a list of strokes, each a list of { x, y } points in the drawing area's CSS pixels.
 * Shared by the RMS signature box and the FORGE FIELD signing sheet (src/components/pcr/useSignatureCanvas.js),
 * so the pad can undo a stroke, redraw after the screen rotates or resizes, and save the ink centered in the
 * stored 600×200 image whatever shape the drawing area was.
 * Pure: no DOM, no React.
 */

/** The stored signature image size (eOther.18 is a 600×200 PNG on white). */
export const SIGNATURE_OUT_WIDTH = 600;
export const SIGNATURE_OUT_HEIGHT = 200;

/** Ink shorter than this (CSS px of pen travel) is a tap or a slip, not a signature. */
export const MIN_SIGNATURE_INK = 24;

/** The box around all the ink, or null when there is none. */
export function inkBounds(strokes) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of strokes ?? []) {
    for (const p of stroke ?? []) {
      if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** How far the pen travelled, in CSS px (a single tap counts as a little, so a dotted "i" still counts). */
export function inkLength(strokes) {
  let total = 0;
  for (const stroke of strokes ?? []) {
    if (!stroke?.length) continue;
    total += 1;
    for (let i = 1; i < stroke.length; i += 1) total += Math.hypot(stroke[i].x - stroke[i - 1].x, stroke[i].y - stroke[i - 1].y);
  }
  return total;
}

/** Whether there is enough ink to be a signature rather than a stray tap. */
export function looksLikeSignature(strokes) {
  return inkLength(strokes) >= MIN_SIGNATURE_INK;
}

/**
 * The scale and offset that fit the ink into a width×height box with padding, centered, keeping its shape.
 * maxScale stops a small scribble being blown up (1 keeps the ink its drawn size when it already fits).
 * Returns null when there is no ink.
 */
export function fitInk(bounds, { width, height, padding = 0, maxScale = Infinity }) {
  if (!bounds) return null;
  const room = { width: Math.max(1, width - padding * 2), height: Math.max(1, height - padding * 2) };
  const scaleX = bounds.width > 0 ? room.width / bounds.width : Infinity;
  const scaleY = bounds.height > 0 ? room.height / bounds.height : Infinity;
  let scale = Math.min(scaleX, scaleY, maxScale);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  const dx = (width - bounds.width * scale) / 2 - bounds.minX * scale;
  const dy = (height - bounds.height * scale) / 2 - bounds.minY * scale;
  return { scale, dx, dy };
}

/** The strokes moved by a { scale, dx, dy } transform. */
export function transformStrokes(strokes, { scale, dx, dy }) {
  return (strokes ?? []).map((stroke) => stroke.map((p) => ({ x: p.x * scale + dx, y: p.y * scale + dy })));
}

/**
 * The strokes for a drawing area that changed size (a phone rotated, a box went full screen): the old area is
 * scaled evenly into the new one and centered, so the ink keeps its place relative to the signing line and none
 * of it is cut off.
 */
export function strokesForArea(strokes, from, to) {
  if (!strokes?.length || !(from?.width > 0) || !(from?.height > 0) || !(to?.width > 0) || !(to?.height > 0)) return strokes ?? [];
  if (from.width === to.width && from.height === to.height) return strokes;
  const scale = Math.min(to.width / from.width, to.height / from.height);
  return transformStrokes(strokes, { scale, dx: (to.width - from.width * scale) / 2, dy: (to.height - from.height * scale) / 2 });
}

/**
 * The transform that puts the ink in the stored image: centered, with a margin, at most 2.5× its drawn size (so a
 * small signature on a phone still reads), never stretched out of shape.
 */
export function outputTransform(strokes, { width = SIGNATURE_OUT_WIDTH, height = SIGNATURE_OUT_HEIGHT, padding = 14 } = {}) {
  return fitInk(inkBounds(strokes), { width, height, padding, maxScale: 2.5 });
}

/** Pen width in the stored image: about 3 px, a little heavier when the ink was enlarged, so it prints clearly. */
export function outputLineWidth(scale) {
  return Math.min(4.5, Math.max(2.5, 2.4 * Math.sqrt(scale || 1)));
}

/**
 * A short caption for a captured signature: "Jane Doe · Dec 5, 2026, 10:53 PM". Either part may be missing.
 * signedAt is the stored NEMSIS date-time (eOther.19).
 */
export function signatureCaption({ name, signedAt, locale } = {}) {
  const date = signedAt ? new Date(signedAt) : null;
  const when = date && !Number.isNaN(date.getTime()) ? date.toLocaleString(locale || [], { dateStyle: "medium", timeStyle: "short" }) : "";
  return [String(name ?? "").trim(), when].filter(Boolean).join(" · ");
}
