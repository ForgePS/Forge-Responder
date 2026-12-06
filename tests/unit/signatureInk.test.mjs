// Signature ink (src/lib/pcr/signatureInk.js): the strokes the RMS box and the FORGE FIELD signing sheet keep, so
// they can undo, survive a rotation or full screen, ignore stray taps, and save the ink centered in a 600×200 image.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MIN_SIGNATURE_INK,
  SIGNATURE_OUT_HEIGHT,
  SIGNATURE_OUT_WIDTH,
  fitInk,
  inkBounds,
  inkLength,
  looksLikeSignature,
  outputLineWidth,
  outputTransform,
  signatureCaption,
  strokesForArea,
  transformStrokes,
} from "../../src/lib/pcr/signatureInk.js";

const line = (x1, y1, x2, y2) => [{ x: x1, y: y1 }, { x: x2, y: y2 }];
const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, `${message}: ${a} ≠ ${b}`);

test("bounds and length of the ink", () => {
  assert.equal(inkBounds([]), null);
  assert.equal(inkBounds([[]]), null);
  assert.equal(inkBounds(undefined), null);
  assert.deepEqual(inkBounds([line(10, 20, 50, 40), [{ x: 5, y: 60 }]]), { minX: 5, minY: 20, maxX: 50, maxY: 60, width: 45, height: 40 });
  assert.equal(inkLength([line(0, 0, 3, 4)]), 6, "5 px of travel plus 1 for the stroke");
  assert.equal(inkLength([[{ x: 1, y: 1 }], [{ x: 9, y: 9 }]]), 2, "taps count a little each");
});

test("a stray tap isn't a signature; a real stroke is", () => {
  assert.equal(looksLikeSignature([]), false);
  assert.equal(looksLikeSignature([[{ x: 10, y: 10 }]]), false);
  assert.equal(looksLikeSignature([line(10, 10, 14, 12)]), false);
  assert.equal(looksLikeSignature([line(10, 10, 10 + MIN_SIGNATURE_INK, 10)]), true);
});

test("ink is fitted into a box centered and in proportion", () => {
  const bounds = inkBounds([line(100, 100, 300, 150)]); // 200 × 50
  const t = fitInk(bounds, { width: 600, height: 200, padding: 10 });
  close(t.scale, 2.9, "wide ink is limited by the width (580 / 200)");
  const [moved] = transformStrokes([line(100, 100, 300, 150)], t);
  close(moved[0].x, 10, "left edge sits on the padding");
  close(moved[1].x, 590, "right edge sits on the padding");
  close((moved[0].y + moved[1].y) / 2, 100, "centered vertically");
  assert.equal(fitInk(null, { width: 10, height: 10 }), null);
  const capped = fitInk(bounds, { width: 600, height: 200, maxScale: 1 });
  assert.equal(capped.scale, 1, "maxScale stops a small signature being blown up");
  // A single dot (no width or height) is centered without scaling.
  const dot = fitInk(inkBounds([[{ x: 4, y: 4 }]]), { width: 100, height: 50 });
  assert.equal(dot.scale, 1);
  const [[p]] = transformStrokes([[{ x: 4, y: 4 }]], dot);
  assert.deepEqual(p, { x: 50, y: 25 });
});

test("rotating or resizing the pad scales the ink with it, keeping its place and keeping it all in view", () => {
  const strokes = [line(20, 20, 200, 80)];
  assert.equal(strokesForArea(strokes, { width: 400, height: 150 }, { width: 400, height: 150 }), strokes, "same size: unchanged");
  assert.equal(strokesForArea(strokes, { width: 0, height: 0 }, { width: 400, height: 150 }), strokes, "no earlier size: unchanged");
  assert.deepEqual(strokesForArea([], { width: 1, height: 1 }, { width: 10, height: 10 }), []);
  // Going full screen (600×200 → 1200×600): twice the size, centered vertically.
  const [big] = strokesForArea([line(0, 100, 600, 100)], { width: 600, height: 200 }, { width: 1200, height: 600 });
  assert.deepEqual(big, [{ x: 0, y: 300 }, { x: 1200, y: 300 }], "a line across the middle stays across the middle");
  // Turning a phone (340×600 portrait → 780×300 landscape): everything still in view, same shape.
  const turned = strokesForArea([line(10, 400, 330, 520)], { width: 340, height: 600 }, { width: 780, height: 300 });
  const b = inkBounds(turned);
  assert.ok(b.minX >= 0 && b.maxX <= 780 && b.minY >= 0 && b.maxY <= 300, "all ink is in view");
  close(b.width / b.height, 320 / 120, "the signature keeps its shape");
});

test("the saved image centers the ink, enlarges a small signature a little, and keeps the pen readable", () => {
  assert.equal(SIGNATURE_OUT_WIDTH, 600);
  assert.equal(SIGNATURE_OUT_HEIGHT, 200);
  assert.equal(outputTransform([]), null);
  // A small signature drawn on a phone (60 × 20 px) is enlarged at most 2.5×.
  const small = outputTransform([line(0, 0, 60, 20)]);
  close(small.scale, 2.5, "capped enlargement");
  // A wide signature from a landscape pad (900 × 150) is shrunk to fit.
  const wide = outputTransform([line(0, 0, 900, 150)]);
  assert.ok(wide.scale < 1);
  const [moved] = transformStrokes([line(0, 0, 900, 150)], wide);
  assert.ok(moved[0].x >= 14 - 1e-9 && moved[1].x <= 586 + 1e-9, "inside the margin");
  assert.ok(outputLineWidth(1) >= 2.4 && outputLineWidth(1) <= 3);
  assert.equal(outputLineWidth(100), 4.5);
  assert.equal(outputLineWidth(0.1), 2.5);
});

test("the caption says who signed and when", () => {
  const when = "2026-12-05T22:53:00-06:00";
  const caption = signatureCaption({ name: " Jane Doe ", signedAt: when, locale: "en-US" });
  assert.match(caption, /^Jane Doe · Dec \d+, 2026, \d{1,2}:\d{2}\s?[AP]M$/);
  assert.equal(signatureCaption({ name: "Jane Doe" }), "Jane Doe");
  assert.equal(signatureCaption({ name: "", signedAt: "not a date" }), "");
  assert.match(signatureCaption({ signedAt: when, locale: "en-US" }), /^Dec \d+, 2026/);
  assert.equal(signatureCaption(), "");
});
