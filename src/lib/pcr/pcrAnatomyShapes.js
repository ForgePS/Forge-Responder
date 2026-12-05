/**
 * The drawings for the body diagram (pcrAnatomy.js), front and back, in a 200 × 424 box.
 *
 * Adults (male, female) are licensed drawings (src/assets/anatomy/, drawn by BodyDiagram.jsx) whose outline was measured
 * by scripts/anatomy/prepare-body-art.mjs (pcrAnatomyArt.js). The child and the infant are flat silhouettes drawn here
 * from body parts (head, neck, torso, arms, hands, legs, feet).
 *
 * Each clickable region is a band (rect or polygon) cut out of one or more parts (an SVG clip), so regions follow the
 * body. For the drawings, the parts are zones taken from the outline (where each arm and hand meets the body) and the
 * diagram also clips every region to the drawing's outline. Bands are placed from each figure's landmarks. Parts and
 * bands are drawn for the left of the picture and mirrored for the right. Front view: the patient faces you, so their
 * right is on the left of the picture. Back view: their left is on the left of the picture. Later regions are drawn
 * on top (and win the tap where they overlap).
 */
import { ANATOMY_ART } from "./pcrAnatomyArt.js";

export const ANATOMY_VIEWBOX = "0 0 200 424";
const W = 200;

const n = (v) => Math.round(v * 10) / 10;

// A path as commands: ["M", x, y], ["C", x1, y1, x2, y2, x, y], ["L", x, y], ["Z"]. Mirroring flips every x.
const toD = (cmds) => cmds.map(([c, ...p]) => c + p.map(n).join(",")).join("");
const flip = (cmds) => cmds.map(([c, ...p]) => [c, ...p.map((v, i) => (i % 2 === 0 ? W - v : v))]);
const rectCmds = (x, y, w, h) => [["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["Z"]];
const polyCmds = (points) => [...points.map(([x, y], i) => [i ? "L" : "M", x, y]), ["Z"]];
const roundRect = (x, y, w, h, r) => `M${x + r},${y}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}a${r},${r} 0 0 1 ${-r},${r}h${2 * r - w}a${r},${r} 0 0 1 ${-r},${-r}v${2 * r - h}a${r},${r} 0 0 1 ${r},${-r}Z`;
const circle = (cx, cy, r) => `M${n(cx - r)},${n(cy)}a${r},${r} 0 1 0 ${2 * r},0a${r},${r} 0 1 0 ${-2 * r},0Z`;
const ellipseCmds = (cx, cy, rx, ry) => {
  const k = 0.5523;
  return [["M", cx - rx, cy], ["C", cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry], ["C", cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy],
    ["C", cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry], ["C", cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy], ["Z"]];
};

// ---------------------------------------------------------------------------------------------------------------
// Silhouettes. Arms, hands, legs and feet are drawn for the left of the picture.
// ---------------------------------------------------------------------------------------------------------------

/** A child (about 2 to 11 years): a bigger head, a shorter body and limbs. */
const CHILD = {
  side: 80,
  head: [...ellipseCmds(100, 40, 25, 32), ...ellipseCmds(75.5, 44, 3, 6), ...ellipseCmds(124.5, 44, 3, 6)],
  neck: [["M", 94, 66], ["C", 94, 74, 93, 79, 90, 86], ["L", 110, 86], ["C", 107, 79, 106, 74, 106, 66], ["Z"]],
  torso: [
    ["M", 90, 82], ["C", 80, 83, 71, 85, 67, 92], ["C", 63, 99, 66, 110, 70, 118], ["C", 71, 136, 72, 154, 72, 172],
    ["C", 71, 190, 70, 208, 71, 222], ["C", 73, 236, 88, 244, 100, 246], ["C", 112, 244, 127, 236, 129, 222],
    ["C", 130, 208, 129, 190, 128, 172], ["C", 128, 154, 129, 136, 130, 118], ["C", 134, 110, 137, 99, 133, 92],
    ["C", 129, 85, 120, 83, 110, 82], ["Z"],
  ],
  arm: [["M", 68, 86], ["C", 60, 88, 56, 95, 56, 106], ["C", 55, 126, 54, 146, 54, 164], ["C", 53, 186, 52, 206, 52, 224],
    ["L", 63, 225], ["C", 64, 206, 65, 186, 66, 168], ["C", 67, 150, 68, 134, 70, 120], ["Z"]],
  hand: [["M", 52, 221], ["C", 49, 229, 48, 241, 50, 250], ["C", 51, 258, 60, 259, 62, 252], ["C", 64, 243, 64, 232, 63, 222], ["Z"],
    ["M", 62, 228], ["C", 65, 231, 66, 237, 64, 241], ["C", 62, 244, 61, 240, 61, 235], ["Z"]],
  leg: [["M", 71, 212], ["C", 69, 248, 72, 276, 75, 302], ["C", 73, 322, 75, 350, 78, 384], ["L", 90, 384],
    ["C", 93, 350, 95, 323, 94, 302], ["C", 97, 276, 99, 250, 99, 232], ["Z"]],
  foot: [["M", 78, 380], ["C", 75, 393, 69, 400, 70, 407], ["C", 72, 413, 88, 413, 91, 408], ["C", 93, 400, 92, 391, 90, 380], ["Z"]],
  landmarks: {
    headEnd: 22, faceEnd: 74, neckTop: 54, neckEnd: 88,
    shoulderTop: 80, shoulderX: 75, shoulderMarker: [61, 100], armpit: 118,
    elbow: 162, elbowEnd: 176, wrist: 214, wristEnd: 226, handTop: 222, handEnd: 262,
    chestEnd: 160, thoracicEnd: 170, navel: 192, abdomenMid: 190, waist: 214, pelvisEnd: 246, hipX: [74, 82],
    legTop: 208, legX: [62, 102], knee: 296, kneeEnd: 316, ankle: 372, ankleEnd: 384, footTop: 380, footX: [55, 110],
  },
};

/** An infant (under 1 year): a large head, a round trunk, short limbs. */
const INFANT = {
  side: 78,
  head: [...ellipseCmds(100, 60, 40, 50), ...ellipseCmds(61, 66, 3.5, 7), ...ellipseCmds(139, 66, 3.5, 7)],
  neck: [["M", 92, 104], ["C", 92, 110, 91, 114, 89, 118], ["L", 111, 118], ["C", 109, 114, 108, 110, 108, 104], ["Z"]],
  torso: [
    ["M", 90, 114], ["C", 78, 115, 66, 118, 62, 126], ["C", 58, 134, 60, 146, 63, 156], ["C", 63, 178, 62, 200, 62, 222],
    ["C", 61, 244, 62, 262, 66, 276], ["C", 72, 288, 88, 294, 100, 295], ["C", 112, 294, 128, 288, 134, 276],
    ["C", 138, 262, 139, 244, 138, 222], ["C", 138, 200, 137, 178, 137, 156], ["C", 140, 146, 142, 134, 138, 126],
    ["C", 134, 118, 122, 115, 110, 114], ["Z"],
  ],
  arm: [["M", 64, 118], ["C", 54, 121, 49, 130, 49, 142], ["C", 48, 160, 47, 176, 47, 190], ["C", 46, 206, 46, 220, 46, 232],
    ["L", 60, 233], ["C", 61, 220, 62, 206, 62, 192], ["C", 62, 178, 62, 164, 63, 154], ["Z"]],
  hand: [["M", 46, 229], ["C", 42, 237, 42, 250, 44, 258], ["C", 46, 266, 57, 266, 59, 259], ["C", 61, 250, 61, 240, 60, 230], ["Z"],
    ["M", 59, 236], ["C", 63, 239, 63, 245, 61, 249], ["C", 59, 251, 58, 247, 58, 243], ["Z"]],
  leg: [["M", 66, 260], ["C", 61, 290, 64, 316, 68, 336], ["C", 66, 352, 68, 372, 72, 394], ["L", 90, 394],
    ["C", 93, 372, 95, 353, 94, 336], ["C", 97, 316, 99, 298, 99, 284], ["Z"]],
  foot: [["M", 72, 390], ["C", 69, 400, 64, 406, 65, 412], ["C", 67, 418, 88, 418, 91, 413], ["C", 93, 406, 92, 398, 90, 390], ["Z"]],
  landmarks: {
    headEnd: 30, faceEnd: 112, neckTop: 96, neckEnd: 120,
    shoulderTop: 112, shoulderX: 74, shoulderMarker: [57, 134], armpit: 156,
    elbow: 184, elbowEnd: 198, wrist: 226, wristEnd: 236, handTop: 232, handEnd: 270,
    chestEnd: 204, thoracicEnd: 212, navel: 236, abdomenMid: 234, waist: 262, pelvisEnd: 294, hipX: [74, 84],
    legTop: 256, legX: [56, 102], knee: 334, kneeEnd: 352, ankle: 382, ankleEnd: 394, footTop: 390, footX: [55, 110],
  },
};

function partsOf(figure) {
  return {
    head: figure.head, neck: figure.neck, torso: figure.torso,
    "arm-pl": figure.arm, "arm-pr": flip(figure.arm), "hand-pl": figure.hand, "hand-pr": flip(figure.hand),
    "leg-pl": figure.leg, "leg-pr": flip(figure.leg), "foot-pl": figure.foot, "foot-pr": flip(figure.foot),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Regions: a band (rect or polygon) and the parts it is cut from. `pl` parts become `pr` when mirrored. `marker`
// (optional) is where the dot goes when the middle of the band isn't on the body.
// ---------------------------------------------------------------------------------------------------------------

const band = (cmds, parts, marker) => ({ cmds, parts, ...(marker ? { marker } : {}) });
const mirrorBand = (b) => ({
  cmds: flip(b.cmds),
  parts: b.parts.map((p) => p.replace(/-pl$/, "-pr")),
  ...(b.marker ? { marker: [W - b.marker[0], b.marker[1]] } : {}),
});

/**
 * Where each figure's bands fall: its landmarks (y, or x where named), so figures can have their own proportions.
 * Read off the drawings (male, female: per view, as arms meet the body lower on the back) or drawn with the figure.
 */
const MALE_ART = {
  side: 76,
  landmarks: {
    front: {
      headEnd: 22, faceEnd: 58, neckTop: 56, neckEnd: 78,
      shoulderTop: 76, shoulderX: 66, armpit: 114,
      elbow: 150, elbowEnd: 166, wrist: 200, wristEnd: 212, handTop: 208, handEnd: 250,
      chestEnd: 136, thoracicEnd: 158, navel: 166, abdomenMid: 166, waist: 184, pelvisEnd: 224, hipX: [72, 82],
      legTop: 196, legX: [56, 102], knee: 288, kneeEnd: 314, ankle: 362, ankleEnd: 376, footTop: 376, footX: [50, 110],
    },
    back: {
      headEnd: 22, faceEnd: 54, neckTop: 50, neckEnd: 78,
      shoulderTop: 76, shoulderX: 66, armpit: 120,
      elbow: 150, elbowEnd: 166, wrist: 200, wristEnd: 212, handTop: 208, handEnd: 250,
      chestEnd: 136, thoracicEnd: 158, navel: 166, abdomenMid: 166, waist: 192, pelvisEnd: 232, hipX: [72, 82],
      legTop: 200, legX: [56, 102], knee: 290, kneeEnd: 314, ankle: 362, ankleEnd: 378, footTop: 378, footX: [50, 110],
    },
  },
};

const FEMALE_ART = {
  side: 80,
  landmarks: {
    front: {
      headEnd: 30, faceEnd: 74, neckTop: 70, neckEnd: 94,
      shoulderTop: 92, shoulderX: 68, armpit: 126,
      elbow: 160, elbowEnd: 174, wrist: 206, wristEnd: 216, handTop: 214, handEnd: 252,
      chestEnd: 142, thoracicEnd: 168, navel: 176, abdomenMid: 174, waist: 198, pelvisEnd: 228, hipX: [72, 84],
      legTop: 208, legX: [56, 102], knee: 290, kneeEnd: 312, ankle: 366, ankleEnd: 378, footTop: 378, footX: [50, 110],
    },
    back: {
      headEnd: 30, faceEnd: 62, neckTop: 58, neckEnd: 94,
      shoulderTop: 92, shoulderX: 68, armpit: 128,
      elbow: 160, elbowEnd: 174, wrist: 206, wristEnd: 216, handTop: 214, handEnd: 252,
      chestEnd: 142, thoracicEnd: 168, navel: 176, abdomenMid: 174, waist: 196, pelvisEnd: 230, hipX: [72, 84],
      legTop: 208, legX: [56, 102], knee: 290, kneeEnd: 312, ankle: 366, ankleEnd: 380, footTop: 380, footX: [50, 110],
    },
  },
};

/** Arm and leg regions, left of the picture. */
const limbBands = (L) => ({
  shoulder: band(rectCmds(0, L.shoulderTop, L.shoulderX, L.armpit - L.shoulderTop), ["arm-pl", "torso"], L.shoulderMarker),
  upperarm: band(rectCmds(0, L.armpit, 80, L.elbow - L.armpit), ["arm-pl"]),
  elbow: band(rectCmds(0, L.elbow, 80, L.elbowEnd - L.elbow), ["arm-pl"]),
  forearm: band(rectCmds(0, L.elbowEnd, 80, L.wrist - L.elbowEnd), ["arm-pl"]),
  wrist: band(rectCmds(0, L.wrist, 80, L.wristEnd - L.wrist), ["arm-pl"]),
  hand: band(rectCmds(0, L.handTop, 80, L.handEnd - L.handTop), ["hand-pl"]),
  upperleg: band(rectCmds(L.legX[0], L.legTop, L.legX[1] - L.legX[0], L.knee - L.legTop), ["leg-pl"]),
  knee: band(rectCmds(L.legX[0], L.knee, L.legX[1] - L.legX[0], L.kneeEnd - L.knee), ["leg-pl"]),
  lowerleg: band(rectCmds(L.legX[0], L.kneeEnd, L.legX[1] - L.legX[0], L.ankle - L.kneeEnd), ["leg-pl"]),
  ankle: band(rectCmds(L.legX[0], L.ankle, L.legX[1] - L.legX[0], L.ankleEnd - L.ankle), ["leg-pl"]),
  foot: band(rectCmds(L.footX[0], L.footTop, L.footX[1] - L.footX[0], 424 - L.footTop), ["foot-pl"]),
});

/** Both arms and legs. `leftOfPicture` is the patient's side on the left of the picture ("r" front, "l" back). */
function limbs(L, view, leftOfPicture) {
  const rightOfPicture = leftOfPicture === "r" ? "l" : "r";
  return Object.entries(limbBands(L)).flatMap(([part, b]) => [
    [`${view}-${part}-${leftOfPicture}`, b],
    [`${view}-${part}-${rightOfPicture}`, mirrorBand(b)],
  ]);
}
function pair(view, part, leftOfPicture, b) {
  const rightOfPicture = leftOfPicture === "r" ? "l" : "r";
  return [[`${view}-${part}-${leftOfPicture}`, b], [`${view}-${part}-${rightOfPicture}`, mirrorBand(b)]];
}
const raw = (d, parts, marker) => ({ d, parts, marker });

/**
 * Regions of the front and back. `side` is where the side of the trunk (chest side, flank) ends and the chest or
 * lower back begins: the figures' waists differ, so each gives its own.
 */
const frontRegions = (L, side) => [
  ["front-neck", band(rectCmds(70, L.neckTop, 60, L.neckEnd - L.neckTop), ["neck"])],
  ["front-head", band(rectCmds(50, 0, 100, L.headEnd), ["head"])],
  ["front-face", band(rectCmds(50, L.headEnd, 100, L.faceEnd - L.headEnd), ["head"])],
  ...limbs(L, "front", "r"),
  ...pair("front", "chest", "r", band(polyCmds([[L.shoulderX, L.shoulderTop], [100, L.shoulderTop], [100, L.chestEnd], [side, L.chestEnd], [side, L.armpit], [L.shoulderX, L.armpit]]), ["torso"])),
  ...pair("front", "chestside", "r", band(rectCmds(40, L.armpit, side - 40, L.chestEnd - L.armpit), ["torso"])),
  ["front-ruq", band(rectCmds(40, L.chestEnd, 60, L.abdomenMid - L.chestEnd), ["torso"])],
  ["front-luq", band(rectCmds(100, L.chestEnd, 60, L.abdomenMid - L.chestEnd), ["torso"])],
  ["front-rlq", band(rectCmds(40, L.abdomenMid, 60, L.waist - L.abdomenMid), ["torso"])],
  ["front-llq", band(rectCmds(100, L.abdomenMid, 60, L.waist - L.abdomenMid), ["torso"])],
  ["front-epigastric", raw(roundRect(87, L.chestEnd + 1, 26, 15, 5), [], [100, L.chestEnd + 8.5])],
  ["front-periumbilical", raw(circle(100, L.navel, 7), [], [100, L.navel])],
  ...pair("front", "hip", "r", band(polyCmds([[40, L.waist], [L.hipX[0], L.waist], [L.hipX[1], L.pelvisEnd], [40, L.pelvisEnd]]), ["torso"])),
  ["front-pelvis", band(polyCmds([[L.hipX[0], L.waist], [W - L.hipX[0], L.waist], [W - L.hipX[1], L.pelvisEnd], [L.hipX[1], L.pelvisEnd]]), ["torso"])],
];

const backRegions = (L, side) => [
  ...pair("back", "neck", "l", band(rectCmds(70, L.neckTop, 26, L.neckEnd - L.neckTop), ["neck"])),
  ["back-neck-m", band(rectCmds(96, L.neckTop, 8, L.neckEnd - L.neckTop), ["neck"])],
  ["back-head", band(rectCmds(50, 0, 100, L.faceEnd), ["head"])],
  ...limbs(L, "back", "l"),
  ...pair("back", "thoracic", "l", band(polyCmds([[L.shoulderX, L.shoulderTop], [94, L.shoulderTop], [94, L.thoracicEnd], [40, L.thoracicEnd], [40, L.armpit], [L.shoulderX, L.armpit]]), ["torso"])),
  ["back-thoracic-m", band(rectCmds(94, L.shoulderTop, 12, L.thoracicEnd - L.shoulderTop), ["torso"])],
  ...pair("back", "flank", "l", band(rectCmds(40, L.thoracicEnd, side - 40, L.waist - L.thoracicEnd), ["torso"])),
  ...pair("back", "lumbar", "l", band(rectCmds(side, L.thoracicEnd, 94 - side, L.waist - L.thoracicEnd), ["torso"])),
  ["back-lumbar-m", band(rectCmds(94, L.thoracicEnd, 12, L.waist - L.thoracicEnd), ["torso"])],
  ...pair("back", "sacral", "l", band(rectCmds(40, L.waist, 54, L.pelvisEnd + 1 - L.waist), ["torso"])),
  ["back-sacral-m", band(rectCmds(94, L.waist, 12, L.pelvisEnd + 1 - L.waist), ["torso"])],
];

const boxOf = (cmds) => {
  const xs = [];
  const ys = [];
  cmds.forEach(([, ...p]) => p.forEach((v, i) => (i % 2 === 0 ? xs : ys).push(v)));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

/** Where the dot for a charted region goes: the middle of its band, kept inside its parts. */
function markerFor(b, partBoxes) {
  if (b.marker) return b.marker;
  const [x1, y1, x2, y2] = boxOf(b.cmds);
  const boxes = b.parts.map((part) => partBoxes[part]);
  const px1 = Math.min(...boxes.map((x) => x[0]));
  const py1 = Math.min(...boxes.map((x) => x[1]));
  const px2 = Math.max(...boxes.map((x) => x[2]));
  const py2 = Math.max(...boxes.map((x) => x[3]));
  return [n((Math.max(x1, px1) + Math.min(x2, px2)) / 2), n((Math.max(y1, py1) + Math.min(y2, py2)) / 2)];
}

// ---------------------------------------------------------------------------------------------------------------
// Detail: a few landmark lines (not clickable), drawn for the left of the picture; `both` lines are mirrored too.
// ---------------------------------------------------------------------------------------------------------------

const both = (...paths) => paths.flatMap((cmds) => [toD(cmds), toD(flip(cmds))]);
const one = (...paths) => paths.map(toD);
const dot = (x, y) => ellipseCmds(x, y, 1.3, 1.3);

/** Landmark lines for the child and infant, placed from their landmarks. */
function youngDetails(L, armX, kneeX) {
  return {
    front: [
      ...both(
        [["M", L.shoulderX + 10, L.shoulderTop + 8], ["C", L.shoulderX + 15, L.shoulderTop + 11, 94, L.shoulderTop + 10, 99, L.shoulderTop + 7]], // collarbone
        [["M", armX, L.elbow + 2], ["C", armX + 2, L.elbow + 4, armX + 3, L.elbow + 6, armX + 3, L.elbow + 9]], // elbow
        [["M", L.hipX[1] - 2, L.waist + 6], ["C", 86, L.waist + 12, 94, L.pelvisEnd - 14, 99, L.pelvisEnd - 9]], // groin
        [["M", kneeX, L.knee + 6], ["C", kneeX + 4, L.knee + 10, kneeX + 9, L.knee + 10, kneeX + 13, L.knee + 6]], // knee
      ),
      toD(dot(100, L.navel)), // navel
    ],
    back: [
      ...both(
        [["M", L.shoulderX + 8, L.shoulderTop + 26], ["C", L.shoulderX + 11, L.shoulderTop + 34, 87, L.shoulderTop + 40, 92, L.shoulderTop + 42]], // shoulder blade
        [["M", armX, L.elbow + 2], ["C", armX + 2, L.elbow + 4, armX + 3, L.elbow + 6, armX + 3, L.elbow + 9]], // elbow
        [["M", L.hipX[1] - 2, L.pelvisEnd - 18], ["C", 86, L.pelvisEnd - 6, 94, L.pelvisEnd - 6, 99, L.pelvisEnd - 14]], // buttock
        [["M", kneeX + 1, L.knee + 8], ["C", kneeX + 5, L.knee + 11, kneeX + 9, L.knee + 11, kneeX + 13, L.knee + 8]], // back of knee
      ),
      ...one([["M", 100, L.armpit], ["L", 100, L.waist - 16]], [["M", 100, L.pelvisEnd - 30], ["L", 100, L.pelvisEnd - 10]]), // spine, cleft
    ],
  };
}

/** A drawn figure (child, infant): its parts are the same in both views. */
function buildFigure(shapes, details) {
  const cmds = partsOf(shapes);
  const L = shapes.landmarks;
  const lists = { front: frontRegions(L, shapes.side), back: backRegions(L, shapes.side) };
  const partBoxes = Object.fromEntries(Object.entries(cmds).map(([id, c]) => [id, boxOf(c)]));
  const parts = Object.freeze(Object.fromEntries(Object.entries(cmds).map(([id, c]) => [id, toD(c)])));
  const regions = (list) => list.map(([id, b]) => [id, b.d ?? toD(b.cmds), b.parts]);
  const markers = (list) => Object.fromEntries(list.map(([id, b]) => [id, markerFor(b, partBoxes)]));
  return Object.freeze({
    /** Per view: body part id → SVG path. */
    parts: Object.freeze({ front: parts, back: parts }),
    /** Per view, in drawing order: [regionId, SVG path, parts it is cut from ([] = drawn as is)]. */
    shapes: Object.freeze({ front: regions(lists.front), back: regions(lists.back) }),
    /** Per view: region id → [x, y] of its marker dot. */
    markers: Object.freeze({ front: markers(lists.front), back: markers(lists.back) }),
    /** Per view: landmark lines. */
    details: Object.freeze(details),
    /** Per view: the licensed drawing under the regions (null: the parts are the drawing). */
    art: null,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// The licensed drawings: zones from their measured outline.
// ---------------------------------------------------------------------------------------------------------------

/** The outline as rows: [{ y, spans: [[from, to]] }]. */
const outlineRows = (outline) => outline.rows.map((flat, i) => {
  const spans = [];
  for (let k = 0; k < flat.length; k += 2) spans.push([flat[k], flat[k + 1]]);
  return { y: i * 2, spans };
});

/** Whether a point is on the drawing (within its outline). */
export function onOutline(rows, x, y) {
  const row = rows[Math.round(y / 2)];
  return Boolean(row && row.spans.some(([a, b]) => x >= a && x <= b));
}

/**
 * Where the arm (down to the fingertips) meets the body, on the left of the picture (or, mirrored, the right), from
 * `from` to `to`: [[y, x]]. On each row, the middle of the widest gap near the side of the body; where the arm
 * touches the body (no gap), the last gap found.
 */
function armDivider(rows, from, to, mirrored) {
  const out = [];
  let last = null;
  for (const { y, spans } of rows) {
    if (y < from || y > to) continue;
    const half = spans
      .map(([a, b]) => (mirrored ? [W - b, W - a] : [a, b]))
      .filter(([a]) => a < W / 2)
      .sort((p, q) => p[0] - q[0]);
    let best = null;
    for (let k = 1; k < half.length; k += 1) {
      const gap = half[k][0] - half[k - 1][1];
      const mid = (half[k][0] + half[k - 1][1]) / 2;
      if (mid > 30 && mid < 85 && gap > 0.5 && (!best || gap > best.gap)) best = { gap, mid };
    }
    if (best) last = best.mid;
    out.push([y, best ? best.mid : last]);
  }
  // Rows above the first gap (where the arm still touches the body) take the first gap found.
  const first = out.find(([, x]) => x != null)?.[1] ?? 60;
  return out.map(([y, x]) => [y, n(mirrored ? W - (x ?? first) : (x ?? first))]);
}

const pointsD = (points) => toD(polyCmds(points));

/** Zones for one view of a drawing: the parts its regions are cut from. */
function artParts(rows, L) {
  const from = L.shoulderTop;
  const to = L.handEnd;
  const left = armDivider(rows, from, to, false);
  const right = armDivider(rows, from, to, true);
  const pts = (divider) => divider.map(([y, x]) => [x, y]);
  const all = [[0, 0], [W, 424]];
  const box = pointsD([[all[0][0], all[0][1]], [W, 0], [W, 424], [0, 424]]);
  const legLeft = left.filter(([y]) => y >= L.legTop);
  const legRight = right.filter(([y]) => y >= L.legTop);
  return {
    head: box,
    neck: box,
    "arm-pl": pointsD([[0, from], ...pts(left), [0, to]]),
    "arm-pr": pointsD([[W, from], ...pts(right), [W, to]]),
    "hand-pl": pointsD([[0, from], ...pts(left), [0, to]]),
    "hand-pr": pointsD([[W, from], ...pts(right), [W, to]]),
    torso: pointsD([[0, 0], [W, 0], [W, from], ...pts(right), [W, to], [W, 424], [0, 424], [0, to], ...pts(left).reverse(), [0, from]]),
    "leg-pl": pointsD([[W / 2, L.legTop], [W / 2, 424], [0, 424], [0, to], ...pts(legLeft).reverse()]),
    "leg-pr": pointsD([[W / 2, L.legTop], [W / 2, 424], [W, 424], [W, to], ...pts(legRight).reverse()]),
    "foot-pl": pointsD([[0, 0], [W / 2, 0], [W / 2, 424], [0, 424]]),
    "foot-pr": pointsD([[W / 2, 0], [W, 0], [W, 424], [W / 2, 424]]),
  };
}

/** The corners of a polygon path made of M/L commands. */
const corners = (d) => [...d.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
function inPolygon(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Where a region's dot goes on a drawing: the middle of the body inside its band and parts (kept on the body). */
function artMarker(b, rows, partCorners) {
  if (b.marker) return b.marker;
  const band = corners(toD(b.cmds));
  const zones = b.parts.map((part) => partCorners[part]);
  const samples = [];
  for (const { y, spans } of rows) {
    for (const [a, c] of spans) {
      for (let x = a; x <= c; x += 1) {
        if (inPolygon(band, x, y) && zones.some((z) => inPolygon(z, x, y))) samples.push([x, y]);
      }
    }
  }
  if (!samples.length) return null;
  const cx = samples.reduce((t, [x]) => t + x, 0) / samples.length;
  const cy = samples.reduce((t, [, y]) => t + y, 0) / samples.length;
  if (samples.some(([x, y]) => Math.abs(x - cx) < 1 && Math.abs(y - cy) < 2)) return [n(cx), n(cy)];
  const near = samples.reduce((best, p) => (Math.hypot(p[0] - cx, p[1] - cy) < Math.hypot(best[0] - cx, best[1] - cy) ? p : best));
  return [n(near[0]), n(near[1])];
}

/** A figure on a licensed drawing (art: ANATOMY_ART[figure]). */
function buildArtFigure(name, spec) {
  const views = ["front", "back"];
  const out = { parts: {}, shapes: {}, markers: {}, details: {}, art: {} };
  for (const view of views) {
    const outline = ANATOMY_ART[name][view];
    const rows = outlineRows(outline);
    const L = spec.landmarks[view];
    const parts = artParts(rows, L);
    const partCorners = Object.fromEntries(Object.entries(parts).map(([id, d]) => [id, corners(d)]));
    const list = view === "front" ? frontRegions(L, spec.side) : backRegions(L, spec.side);
    out.parts[view] = Object.freeze(parts);
    out.shapes[view] = list.map(([id, b]) => [id, b.d ?? toD(b.cmds), b.parts]);
    out.markers[view] = Object.fromEntries(list.map(([id, b]) => [id, artMarker(b, rows, partCorners)]));
    out.details[view] = [];
    out.art[view] = Object.freeze({ s: outline.s, tx: outline.tx, ty: outline.ty, rows });
  }
  return Object.freeze(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Object.freeze(v)])));
}

/** The figures crews can chart on. */
export const ANATOMY_FIGURES = Object.freeze({
  male: buildArtFigure("male", MALE_ART),
  female: buildArtFigure("female", FEMALE_ART),
  child: buildFigure(CHILD, youngDetails(CHILD.landmarks, 54, 76)),
  infant: buildFigure(INFANT, youngDetails(INFANT.landmarks, 47, 70)),
});
export const FIGURE_OPTIONS = Object.freeze([
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "child", label: "Child" },
  { value: "infant", label: "Infant" },
]);
