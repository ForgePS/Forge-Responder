/**
 * Close-up drawings of a hand and a foot for the body diagram (pcrAnatomy.js closeUpFor), in a 160 × 200 box: the
 * surface (palm or back of the hand; top or sole of the foot) and each digit as its own shape, so the thumb, each
 * finger and each toe can be tapped.
 *
 * Drawn once and mirrored: the hand as the right palm (thumb on the left of the picture), the foot as the top of the
 * right foot (big toe on the right of the picture, as seen with the patient facing you). Looking at the back of the
 * right hand, or the sole of the right foot, flips it; so does the left side.
 */
export const CLOSE_UP_VIEWBOX = "0 0 160 200";
const W = 160;

const n = (v) => Math.round(v * 10) / 10;
const toD = (cmds) => cmds.map(([c, ...p]) => c + p.map(n).join(",")).join("");
const flip = (cmds) => cmds.map(([c, ...p]) => [c, ...p.map((v, i) => (i % 2 === 0 ? W - v : v))]);

/** A rounded finger or toe from its base (x1, y1) to its tip (x2, y2), r wide on each side, as points. */
function capsule(x1, y1, x2, y2, r) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const pts = [];
  const steps = 10;
  for (let i = 0; i <= steps; i += 1) {
    const t = a + Math.PI / 2 - (Math.PI * i) / steps;
    pts.push([x2 + r * Math.cos(t), y2 + r * Math.sin(t)]);
  }
  for (let i = 0; i <= steps; i += 1) {
    const t = a - Math.PI / 2 - (Math.PI * i) / steps;
    pts.push([x1 + r * Math.cos(t), y1 + r * Math.sin(t)]);
  }
  return [...pts.map(([x, y], i) => [i ? "L" : "M", x, y]), ["Z"]];
}
/** Where a digit's dot goes: most of the way to its tip. */
const tipMarker = (x1, y1, x2, y2) => [n(x1 + (x2 - x1) * 0.62), n(y1 + (y2 - y1) * 0.62)];

const digit = (x1, y1, x2, y2, r) => ({ cmds: capsule(x1, y1, x2, y2, r), marker: tipMarker(x1, y1, x2, y2) });

const HAND = {
  surface: {
    cmds: [["M", 50, 96], ["C", 47, 122, 46, 148, 54, 166], ["C", 58, 178, 62, 190, 64, 200], ["L", 110, 200],
      ["C", 112, 190, 116, 178, 120, 166], ["C", 126, 148, 126, 120, 122, 96], ["C", 112, 90, 60, 90, 50, 96], ["Z"]],
    marker: [88, 146],
  },
  digits: {
    thumb: digit(56, 152, 24, 106, 10),
    index: digit(59, 98, 58, 36, 9),
    middle: digit(79, 96, 80, 22, 9.5),
    ring: digit(99, 96, 101, 30, 9),
    little: digit(115, 102, 120, 54, 8),
  },
};

const FOOT = {
  surface: {
    cmds: [["M", 50, 66], ["C", 45, 94, 44, 128, 50, 160], ["C", 54, 182, 68, 196, 86, 196], ["C", 104, 196, 116, 182, 118, 160],
      ["C", 122, 130, 124, 96, 120, 62], ["C", 104, 56, 66, 58, 50, 66], ["Z"]],
    marker: [86, 130],
  },
  digits: {
    toe1: digit(107, 68, 107, 28, 12),
    toe2: digit(87, 64, 87, 32, 7.5),
    toe3: digit(72, 66, 71, 38, 7),
    toe4: digit(59, 70, 57, 46, 6.5),
    toe5: digit(49, 78, 45, 58, 5.5),
  },
};

/** Base drawings, then mirrored ones, built once. */
function build(base, mirrored) {
  const d = (cmds) => toD(mirrored ? flip(cmds) : cmds);
  const m = ([x, y]) => (mirrored ? [n(W - x), y] : [x, y]);
  return Object.freeze({
    mirrored,
    surface: d(base.surface.cmds),
    surfaceMarker: m(base.surface.marker),
    digits: Object.freeze(Object.fromEntries(Object.entries(base.digits).map(([id, x]) => [id, d(x.cmds)]))),
    markers: Object.freeze(Object.fromEntries(Object.entries(base.digits).map(([id, x]) => [id, m(x.marker)]))),
  });
}
const DRAWINGS = {
  hand: [build(HAND, false), build(HAND, true)],
  foot: [build(FOOT, false), build(FOOT, true)],
};

/**
 * The drawing for a hand or foot: { mirrored, surface (path), surfaceMarker, digits: { id: path }, markers: { id: [x, y] } }.
 * kind "hand" | "foot"; side "right" | "left"; surface "palm" | "back" (hand), "top" | "sole" (foot).
 */
export function closeUpDrawing(kind, side, surface) {
  const flipped = (side === "left") !== (surface === "back" || surface === "sole");
  return DRAWINGS[kind === "foot" ? "foot" : "hand"][flipped ? 1 : 0];
}
