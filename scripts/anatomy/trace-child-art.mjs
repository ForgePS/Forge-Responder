// Traces the child and infant body drawings (raster pictures, front view) into the vector views the body diagram uses
// (src/components/pcr/BodyDiagram.jsx), in the same form as the adult drawings:
//
//   node scripts/anatomy/trace-child-art.mjs child "<child front picture: png, webp or jpg>"
//   node scripts/anatomy/trace-child-art.mjs infant "<infant front picture>"
//   node scripts/anatomy/prepare-body-art.mjs src/assets/anatomy     (then measure the outlines)
//
// Writes src/assets/anatomy/body-<child|infant>-front.svg and -back.svg. The picture is decoded in headless Chrome
// (CHROME_PATH, as the field e2e scripts), each color becomes a mask, and each mask's edges are followed, smoothed and
// written as curves. The child picture is outlined (outline, skin, hair, knee lines); its hair is drawn as skin, so
// the one figure serves boys and girls alike. The infant picture is a flat silhouette: it is drawn larger for smooth
// edges, in the same skin, with an outline added around it. Each back is drawn from its front: the same outline seen
// from behind (mirrored), with creases where the back of the body folds (behind the knees; for the infant, also the
// buttocks) in place of the front's knee lines.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, openPage } from "../field-e2e/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ASSETS = path.join(ROOT, "src", "assets", "anatomy");
const [FIGURE, SOURCE] = process.argv.slice(2);

/**
 * Each picture: `scale` it is drawn at before tracing; `outline` (silhouettes): the width of the outline to add,
 * in the picture's pixels; `backCreases` (silhouettes): creases on the back, in the front picture's pixels (the back
 * mirrors them) as [from, to, bow (negative: arched up), width]. An outlined picture's back creases come from its own
 * knee lines.
 */
const FIGURES = {
  child: { scale: 1 },
  // 696 × 905: the infant (another figure's edge at the right of the picture is left out).
  infant: {
    scale: 2,
    outline: 2.2,
    backCreases: [
      [[258, 731], [302, 731], -4, 2.6], // behind the knees
      [[423, 731], [467, 731], -4, 2.6],
      [[362.5, 588], [362.5, 619], 0, 2.4], // between the buttocks
      [[327, 638], [283, 627], 4, 2.6], // under each buttock, across the top of the thigh
      [[398, 638], [442, 627], 4, 2.6],
    ],
  },
};
const FIG = FIGURES[FIGURE];
if (!FIG || !SOURCE) {
  console.error("Usage: node scripts/anatomy/trace-child-art.mjs <child|infant> <their front picture>");
  process.exit(1);
}

// The drawing's colors (as the adult drawings, so bodyArt.css draws them the same way) and the picture's own.
const COLORS = { line: "#191919", skin: "#f3e3d3", crease: "#c27a4b" };
const PICTURE = { line: [25, 25, 25], skin: [242, 226, 212], hair: [133, 83, 51], crease: [195, 122, 76] };

// ---------------------------------------------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------------------------------------------

async function decode(file, scale) {
  const mime = { ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" }[path.extname(file).toLowerCase()];
  const b64 = fs.readFileSync(file).toString("base64");
  const chrome = await launchChrome({ port: Number(process.env.CDP_PORT || 9432) });
  try {
    const page = await openPage(chrome.port);
    const out = await page.eval(`(async () => {
      const im = new Image(); im.src = "data:${mime};base64,${b64}"; await im.decode();
      const c = document.createElement("canvas"); c.width = im.naturalWidth * ${scale}; c.height = im.naturalHeight * ${scale};
      const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(im, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let s = "";
      for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000));
      return { w: c.width, h: c.height, b64: btoa(s) };
    })()`);
    return { w: out.w, h: out.h, px: Buffer.from(out.b64, "base64") };
  } finally {
    chrome.proc.kill();
  }
}

// Background: transparent, or near-white (a JPG's off-white). The lightest drawing color, the skin, is well below this
// in blue (212), so no part of a body is taken for background.
const BACKGROUND_MIN = 232;

/** Each pixel's class: 0 background (transparent or near-white), then the nearest of the picture's colors. */
function classify({ w, h, px }) {
  const names = Object.keys(PICTURE);
  const cls = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const [r, g, b, a] = [px[4 * i], px[4 * i + 1], px[4 * i + 2], px[4 * i + 3]];
    if (a < 128 || Math.min(r, g, b) >= BACKGROUND_MIN) continue;
    let best = 0;
    let bestD = Infinity;
    names.forEach((name, k) => {
      const [cr, cg, cb] = PICTURE[name];
      const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
      if (d < bestD) { bestD = d; best = k + 1; }
    });
    cls[i] = best;
  }
  return Object.fromEntries(names.map((name, k) => [name, k + 1]).concat([["w", w], ["h", h], ["cls", cls]]));
}

// ---------------------------------------------------------------------------------------------------------------
// Masks
// ---------------------------------------------------------------------------------------------------------------

/** Connected areas (4-neighbours) of a mask: [{ size, pixels }]. */
function components(mask, w, h) {
  const seen = new Uint8Array(w * h);
  const out = [];
  const stack = [];
  for (let start = 0; start < w * h; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const pixels = [];
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop();
      pixels.push(i);
      const x = i % w;
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (j >= 0 && j < w * h && mask[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    out.push({ size: pixels.length, pixels });
  }
  return out;
}

/** The mask without areas smaller than `min` pixels, and with holes smaller than `min` filled. */
function clean(mask, w, h, min) {
  const out = new Uint8Array(w * h);
  for (const c of components(mask, w, h)) if (c.size >= min) for (const i of c.pixels) out[i] = 1;
  const holes = out.map((v) => 1 - v);
  for (const c of components(holes, w, h)) if (c.size < min) for (const i of c.pixels) out[i] = 1;
  return out;
}

const maskOf = (w, h, on) => {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (on(x, y, y * w + x)) m[y * w + x] = 1;
  return m;
};
const mirror = (mask, w, h, axis) => maskOf(w, h, (x, y) => {
  const mx = Math.round(2 * axis - x);
  return mx >= 0 && mx < w && mask[y * w + mx] === 1;
});

// ---------------------------------------------------------------------------------------------------------------
// Tracing: follow each mask's pixel edges into loops, smooth them, write them as curves.
// ---------------------------------------------------------------------------------------------------------------

/** Every edge between the mask and the outside, as loops of corner points (inside on the right, y down). */
function loops(mask, w, h) {
  const W = w + 1;
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
  const out = new Map(); // corner → edges leaving it: [to, direction]
  const add = (x1, y1, x2, y2, dir) => {
    const k = y1 * W + x1;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push({ to: y2 * W + x2, dir, used: false });
  };
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) add(x, y, x + 1, y, 0); // →
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1, 1); // ↓
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1, 2); // ←
      if (!at(x - 1, y)) add(x, y + 1, x, y, 3); // ↑
    }
  }
  const result = [];
  for (const [startKey, edges] of out) {
    for (const first of edges) {
      if (first.used) continue;
      const points = [];
      let key = startKey;
      let edge = first;
      while (edge && !edge.used) {
        edge.used = true;
        points.push([key % W, Math.floor(key / W)]);
        key = edge.to;
        const next = (out.get(key) || []).filter((e) => !e.used);
        // Where two loops touch at a corner, turn right (stay with this area's pixel).
        edge = next.find((e) => e.dir === (edge.dir + 1) % 4) || next.find((e) => e.dir === edge.dir) || next[0];
      }
      if (points.length > 2) result.push(points);
    }
  }
  return result;
}

const area = (pts) => pts.reduce((t, [x, y], i) => {
  const [x2, y2] = pts[(i + 1) % pts.length];
  return t + x * y2 - x2 * y;
}, 0) / 2;

/** A moving average around the loop (takes the pixel steps out). */
function smooth(pts, radius) {
  const n = pts.length;
  if (n < 2 * radius + 3) return pts;
  return pts.map((_, i) => {
    let sx = 0;
    let sy = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const [x, y] = pts[(i + k + n) % n];
      sx += x;
      sy += y;
    }
    return [sx / (2 * radius + 1), sy / (2 * radius + 1)];
  });
}

/** Fewer points, none more than `tolerance` off the line (Ramer–Douglas–Peucker, on a closed loop). */
function simplify(pts, tolerance) {
  const rdp = (list) => {
    if (list.length < 3) return list;
    const [ax, ay] = list[0];
    const [bx, by] = list[list.length - 1];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let worst = 0;
    let at = 0;
    for (let i = 1; i < list.length - 1; i += 1) {
      const [px, py] = list[i];
      const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > worst) { worst = d; at = i; }
    }
    if (worst <= tolerance) return [list[0], list[list.length - 1]];
    return [...rdp(list.slice(0, at + 1)).slice(0, -1), ...rdp(list.slice(at))];
  };
  const half = Math.floor(pts.length / 2);
  return [...rdp(pts.slice(0, half + 1)).slice(0, -1), ...rdp([...pts.slice(half), pts[0]]).slice(0, -1)];
}

const r1 = (v) => Math.round(v * 10) / 10;

/** A closed loop as smooth curves through its points (Catmull-Rom as cubic Béziers). */
function curve(pts) {
  const n = pts.length;
  const p = (i) => pts[(i + n) % n];
  let d = `M${r1(p(0)[0])},${r1(p(0)[1])}`;
  for (let i = 0; i < n; i += 1) {
    const [x0, y0] = p(i - 1);
    const [x1, y1] = p(i);
    const [x2, y2] = p(i + 1);
    const [x3, y3] = p(i + 2);
    d += `C${r1(x1 + (x2 - x0) / 6)},${r1(y1 + (y2 - y0) / 6)},${r1(x2 - (x3 - x1) / 6)},${r1(y2 - (y3 - y1) / 6)},${r1(x2)},${r1(y2)}`;
  }
  return `${d}Z`;
}

/** A mask as one path (holes included, filled even-odd). */
function trace(mask, w, h, { radius = 2, tolerance = 0.5, minArea = 20 } = {}) {
  return loops(mask, w, h)
    .filter((pts) => Math.abs(area(pts)) >= minArea)
    .map((pts) => curve(simplify(smooth(smooth(pts, radius), radius), tolerance)))
    .join("");
}

// ---------------------------------------------------------------------------------------------------------------
// The drawing
// ---------------------------------------------------------------------------------------------------------------

/** Where the parts of the picture are (rows and columns, read off the picture: 663 × 2000). */
function landmarks(body, w, h) {
  const rows = [];
  for (let y = 0; y < h; y += 1) {
    let a = -1;
    let b = -1;
    for (let x = 0; x < w; x += 1) if (body[y * w + x]) { if (a < 0) a = x; b = x; }
    rows.push([a, b]);
  }
  const used = rows.map(([a], y) => (a >= 0 ? y : -1)).filter((y) => y >= 0);
  const top = used[0];
  const bottom = used[used.length - 1];
  const left = Math.min(...rows.filter(([a]) => a >= 0).map(([a]) => a));
  const right = Math.max(...rows.map(([, b]) => b));
  return { top, bottom, left, right, middle: (left + right) / 2, rows };
}

function svg(id, viewBox, layers) {
  const style = Object.entries({ "ba-line": COLORS.line, "ba-skin": COLORS.skin, "ba-crease": COLORS.crease })
    .map(([name, fill]) => `      .${name} {\n        fill: ${fill};\n      }`).join("\n\n");
  const body = layers.filter(([, d]) => d).map(([name, d]) => `    <path class="${name}" fill-rule="evenodd" d="${d}"/>`).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><defs>\n    <style>\n${style}\n    </style>\n  </defs>\n  <g id="${id}">\n${body}\n  </g>\n</svg>\n`;
}

/** A crease: a thin crescent from (x1, y1) to (x2, y2), bowed by `bow` (negative: up), `width` thick in the middle. */
function crease(mask, w, h, [x1, y1], [x2, y2], bow, width) {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2 + bow;
  for (let t = 0; t <= 1; t += 0.002) {
    const x = (1 - t) ** 2 * x1 + 2 * (1 - t) * t * mx + t ** 2 * x2;
    const y = (1 - t) ** 2 * y1 + 2 * (1 - t) * t * my + t ** 2 * y2;
    const r = (width / 2) * Math.sin(Math.PI * t) ** 0.7;
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy += 1) {
      for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx += 1) {
        if (dx * dx + dy * dy > r * r) continue;
        const px = Math.round(x + dx);
        const py = Math.round(y + dy);
        if (px >= 0 && py >= 0 && px < w && py < h) mask[py * w + px] = 1;
      }
    }
  }
}

/** The mask grown by `r` pixels all round. */
function grow(mask, w, h, r) {
  const out = new Uint8Array(w * h);
  const R = Math.ceil(r);
  const disk = [];
  for (let dy = -R; dy <= R; dy += 1) for (let dx = -R; dx <= R; dx += 1) if (dx * dx + dy * dy <= r * r) disk.push([dx, dy]);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (!mask[i]) continue;
      // Only edge pixels can reach outside the mask.
      if (x > 0 && x < w - 1 && y > 0 && y < h - 1 && mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w]) { out[i] = 1; continue; }
      for (const [dx, dy] of disk) {
        const px = x + dx;
        const py = y + dy;
        if (px >= 0 && py >= 0 && px < w && py < h) out[py * w + px] = 1;
      }
    }
  }
  return out;
}

/** The largest connected area of a mask. */
function largest(mask, w, h) {
  const out = new Uint8Array(w * h);
  const biggest = components(mask, w, h).reduce((a, b) => (b.size > a.size ? b : a));
  for (const i of biggest.pixels) out[i] = 1;
  return out;
}

const picture = classify(await decode(SOURCE, FIG.scale));
const { w, h, cls } = picture;
const k = FIG.scale;
let body;
let inner;
let knees;
if (FIG.outline) {
  // A silhouette: all of it is skin, with an outline added around it.
  inner = clean(largest(maskOf(w, h, (x, y, i) => cls[i] > 0), w, h), w, h, 400 * k * k);
  body = grow(inner, w, h, FIG.outline * k);
  knees = new Uint8Array(w * h);
} else {
  body = clean(maskOf(w, h, (x, y, i) => cls[i] > 0), w, h, 400);
  // Inside the outline: skin, the hair included (with the knee lines over it).
  inner = clean(maskOf(w, h, (x, y, i) => body[i] && cls[i] !== picture.line), w, h, 400);
}
const L = landmarks(body, w, h);
if (!FIG.outline) {
  knees = clean(maskOf(w, h, (x, y, i) => inner[i] && cls[i] === picture.crease && y > L.top + (L.bottom - L.top) * 0.6), w, h, 40);
}

const pad = 4 * k;
const viewBox = [L.left - pad, L.top - pad, L.right - L.left + 2 * pad, L.bottom - L.top + 2 * pad].join(" ");
const opts = { radius: 2, tolerance: 0.45 };

fs.writeFileSync(path.join(ASSETS, `body-${FIGURE}-front.svg`), svg(`${FIGURE}-front`, viewBox, [
  ["ba-line", trace(body, w, h, opts)],
  ["ba-skin", trace(inner, w, h, opts)],
  ["ba-crease", trace(knees, w, h, { ...opts, minArea: 10 })],
]));

// The back: the outline seen from behind (mirrored about the middle of the drawing).
const axis = L.middle;
const backBody = mirror(body, w, h, axis);
const backInner = mirror(inner, w, h, axis);
const backCreases = new Uint8Array(w * h);
if (FIG.backCreases) {
  const flipX = ([x, y]) => [2 * axis - x * k, y * k];
  for (const [from, to, bow, width] of FIG.backCreases) crease(backCreases, w, h, flipX(from), flipX(to), bow * k, width * k);
} else {
  // Creases behind the knees: a short, flat line across the middle of each leg at the knee lines' height.
  for (const c of components(knees, w, h)) {
    const xs = c.pixels.map((i) => i % w);
    const ys = c.pixels.map((i) => Math.floor(i / w));
    const [x1, x2] = [Math.min(...xs), Math.max(...xs)];
    const mx = 2 * axis - (x1 + x2) / 2;
    const half = (x2 - x1) * 0.36;
    const y = Math.round(ys.reduce((t, v) => t + v, 0) / ys.length) + 4;
    crease(backCreases, w, h, [mx - half, y + 4], [mx + half, y + 4], -8, 6);
  }
}
fs.writeFileSync(path.join(ASSETS, `body-${FIGURE}-back.svg`), svg(`${FIGURE}-back`, viewBox, [
  ["ba-line", trace(backBody, w, h, opts)],
  ["ba-skin", trace(backInner, w, h, opts)],
  ["ba-crease", trace(backCreases, w, h, { ...opts, minArea: 10 })],
]));
console.log(`body-${FIGURE}-front.svg, body-${FIGURE}-back.svg written (viewBox ${viewBox}, middle ${axis})`);
