/**
 * The drawings for the body diagram (pcrAnatomy.js): adult male and female, child and infant figures, front and back,
 * in a 200 × 424 box.
 *
 * Each figure is a flat silhouette made of body parts (head, neck, torso, arms, hands, legs, feet). Each clickable
 * region is a band cut out of one or more of those parts (an SVG clip), so regions follow the body's outline and the
 * whole body can be tapped. Bands are placed from each figure's landmarks (the adults share theirs).
 * Parts and bands are drawn for the left of the picture and mirrored for the right. Front view: the patient faces
 * you, so their right is on the left of the picture. Back view: their left is on the left of the picture. Later
 * regions are drawn on top (and win the tap where they overlap).
 */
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

const MALE = {
  side: 76,
  head: [...ellipseCmds(100, 30, 15, 19), ...ellipseCmds(85.5, 32, 2.6, 5), ...ellipseCmds(114.5, 32, 2.6, 5)],
  neck: [["M", 92, 44], ["C", 92, 54, 91, 60, 87, 67], ["L", 113, 67], ["C", 109, 60, 108, 54, 108, 44], ["Z"]],
  torso: [
    ["M", 88, 63], ["C", 74, 65, 62, 67, 57, 75], ["C", 53, 83, 58, 95, 64, 104], ["C", 67, 122, 69, 140, 70, 158],
    ["C", 69, 172, 67, 186, 67, 200], ["C", 67, 210, 69, 218, 73, 224], ["C", 82, 229, 92, 232, 100, 234],
    ["C", 108, 232, 118, 229, 127, 224], ["C", 131, 218, 133, 210, 133, 200], ["C", 133, 186, 131, 172, 130, 158],
    ["C", 131, 140, 133, 122, 136, 104], ["C", 142, 95, 147, 83, 143, 75], ["C", 138, 67, 126, 65, 112, 63], ["Z"],
  ],
  arm: [["M", 62, 68], ["C", 52, 70, 47, 78, 47, 92], ["C", 46, 112, 45, 132, 45, 150], ["C", 44, 170, 43, 190, 43, 208],
    ["L", 55, 209], ["C", 56, 190, 57, 170, 58, 152], ["C", 59, 134, 61, 116, 64, 102], ["Z"]],
  hand: [["M", 43, 205], ["C", 40, 214, 39, 228, 41, 240], ["C", 42, 249, 52, 251, 54, 243], ["C", 56, 232, 56, 218, 55, 206], ["Z"],
    ["M", 54, 212], ["C", 58, 216, 59, 224, 57, 230], ["C", 55, 233, 53, 228, 53, 222], ["Z"]],
  leg: [["M", 67, 196], ["C", 65, 236, 68, 270, 72, 300], ["C", 70, 322, 72, 352, 77, 390], ["L", 90, 390],
    ["C", 93, 352, 95, 323, 94, 300], ["C", 97, 270, 99, 240, 99, 214], ["Z"]],
  foot: [["M", 77, 386], ["C", 74, 399, 67, 406, 68, 413], ["C", 70, 419, 88, 419, 91, 414], ["C", 93, 406, 91, 397, 90, 386], ["Z"]],
};

const FEMALE = {
  side: 82,
  // A bob of hair is part of the head, as in a silhouette.
  head: [...ellipseCmds(100, 31, 14, 18),
    ["M", 85, 30], ["C", 83, 14, 92, 9, 100, 9], ["C", 108, 9, 117, 14, 115, 30], ["C", 116, 40, 117, 49, 121, 54],
    ["C", 116, 57, 110, 56, 106, 52], ["L", 94, 52], ["C", 90, 56, 84, 57, 79, 54], ["C", 83, 49, 84, 40, 85, 30], ["Z"]],
  neck: [["M", 93, 46], ["C", 93, 55, 92, 61, 89, 67], ["L", 111, 67], ["C", 108, 61, 107, 55, 107, 46], ["Z"]],
  torso: [
    ["M", 90, 64], ["C", 78, 66, 68, 68, 63, 75], ["C", 59, 82, 62, 94, 66, 104], ["C", 68, 118, 71, 134, 74, 150],
    ["C", 70, 166, 64, 180, 63, 198], ["C", 63, 210, 66, 220, 72, 226], ["C", 82, 231, 92, 233, 100, 235],
    ["C", 108, 233, 118, 231, 128, 226], ["C", 134, 220, 137, 210, 137, 198], ["C", 136, 180, 130, 166, 126, 150],
    ["C", 129, 134, 132, 118, 134, 104], ["C", 138, 94, 141, 82, 137, 75], ["C", 132, 68, 122, 66, 110, 64], ["Z"],
  ],
  arm: [["M", 64, 70], ["C", 56, 72, 52, 79, 52, 92], ["C", 51, 112, 50, 132, 49, 150], ["C", 48, 170, 47, 190, 47, 208],
    ["L", 58, 209], ["C", 59, 190, 60, 170, 61, 152], ["C", 62, 134, 64, 118, 66, 104], ["Z"]],
  hand: [["M", 47, 205], ["C", 44, 214, 43, 228, 45, 239], ["C", 46, 247, 55, 248, 57, 241], ["C", 59, 231, 59, 218, 58, 206], ["Z"],
    ["M", 57, 212], ["C", 61, 216, 61, 223, 59, 228], ["C", 57, 231, 56, 226, 56, 221], ["Z"]],
  leg: [["M", 64, 196], ["C", 62, 236, 68, 268, 73, 300], ["C", 71, 322, 73, 352, 78, 390], ["L", 89, 390],
    ["C", 92, 352, 94, 323, 93, 300], ["C", 97, 270, 99, 242, 99, 216], ["Z"]],
  foot: [["M", 78, 386], ["C", 75, 399, 70, 406, 71, 413], ["C", 73, 418, 87, 418, 90, 414], ["C", 92, 406, 91, 397, 89, 386], ["Z"]],
};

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
 * Adults share one set; a child and an infant have bigger heads and shorter limbs.
 */
const ADULT = {
  headEnd: 18, faceEnd: 60, neckTop: 38, neckEnd: 68,
  shoulderTop: 56, shoulderX: 73, shoulderMarker: [57, 82], armpit: 98,
  elbow: 150, elbowEnd: 165, wrist: 200, wristEnd: 212, handTop: 207, handEnd: 267,
  chestEnd: 142, thoracicEnd: 150, navel: 172, abdomenMid: 170, waist: 197, pelvisEnd: 236, hipX: [72, 80],
  legTop: 190, legX: [58, 102], knee: 296, kneeEnd: 320, ankle: 381, ankleEnd: 393, footTop: 386, footX: [50, 110],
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

const MALE_DETAILS = {
  front: [
    ...both(
      [["M", 82, 72], ["C", 88, 76, 95, 75, 99, 72]], // collarbone
      [["M", 76, 108], ["C", 82, 114, 92, 114, 97, 108]], // chest
      dot(87, 106),
      [["M", 47, 150], ["C", 49, 152, 50, 154, 50, 157]], // elbow
      [["M", 78, 214], ["C", 86, 220, 94, 226, 99, 231]], // groin
      [["M", 76, 300], ["C", 80, 304, 86, 304, 90, 300]], // knee
    ),
    toD(dot(100, 172)), // navel
  ],
  back: [
    ...both(
      [["M", 80, 86], ["C", 84, 98, 86, 106, 92, 108]], // shoulder blade
      [["M", 47, 150], ["C", 49, 152, 50, 154, 50, 157]], // elbow
      [["M", 80, 222], ["C", 86, 230, 94, 231, 99, 224]], // buttock
      [["M", 77, 304], ["C", 81, 307, 86, 307, 90, 304]], // back of knee
    ),
    ...one([["M", 100, 100], ["L", 100, 176]], [["M", 100, 206], ["L", 100, 226]]), // spine, cleft
  ],
};

const FEMALE_DETAILS = {
  front: [
    ...both(
      [["M", 84, 73], ["C", 89, 76, 95, 75, 99, 72]], // collarbone
      [["M", 74, 106], ["C", 74, 118, 86, 124, 96, 116]], // breast
      dot(86, 112),
      [["M", 52, 150], ["C", 54, 152, 55, 154, 55, 157]], // elbow
      [["M", 76, 214], ["C", 85, 220, 94, 226, 99, 231]], // groin
      [["M", 77, 300], ["C", 81, 304, 86, 304, 89, 300]], // knee
    ),
    toD(dot(100, 172)), // navel
  ],
  back: [
    ...both(
      [["M", 82, 88], ["C", 85, 98, 87, 104, 92, 106]], // shoulder blade
      [["M", 52, 150], ["C", 54, 152, 55, 154, 55, 157]], // elbow
      [["M", 70, 214], ["C", 76, 232, 92, 234, 99, 224]], // buttock
      [["M", 78, 304], ["C", 82, 307, 86, 307, 89, 304]], // back of knee
    ),
    ...one([["M", 100, 100], ["L", 100, 182]], [["M", 100, 206], ["L", 100, 226]]), // spine, cleft
  ],
};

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

function buildFigure(shapes, details) {
  const parts = partsOf(shapes);
  const L = shapes.landmarks || ADULT;
  const FRONT = frontRegions(L, shapes.side);
  const BACK = backRegions(L, shapes.side);
  const partBoxes = Object.fromEntries(Object.entries(parts).map(([id, cmds]) => [id, boxOf(cmds)]));
  const regions = (list) => list.map(([id, b]) => [id, b.d ?? toD(b.cmds), b.parts]);
  const markers = (list) => Object.fromEntries(list.map(([id, b]) => [id, markerFor(b, partBoxes)]));
  return Object.freeze({
    /** Body part id → SVG path. */
    parts: Object.freeze(Object.fromEntries(Object.entries(parts).map(([id, cmds]) => [id, toD(cmds)]))),
    /** Per view, in drawing order: [regionId, SVG path, parts it is cut from ([] = drawn as is)]. */
    shapes: Object.freeze({ front: regions(FRONT), back: regions(BACK) }),
    /** Per view: region id → [x, y] of its marker dot. */
    markers: Object.freeze({ front: markers(FRONT), back: markers(BACK) }),
    /** Per view: landmark lines. */
    details: Object.freeze(details),
  });
}

/** The figures crews can chart on. */
export const ANATOMY_FIGURES = Object.freeze({
  male: buildFigure(MALE, MALE_DETAILS),
  female: buildFigure(FEMALE, FEMALE_DETAILS),
  child: buildFigure(CHILD, youngDetails(CHILD.landmarks, 54, 76)),
  infant: buildFigure(INFANT, youngDetails(INFANT.landmarks, 47, 70)),
});
export const FIGURE_OPTIONS = Object.freeze([
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "child", label: "Child" },
  { value: "infant", label: "Infant" },
]);
