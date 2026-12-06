// Traces the child body drawing (a raster picture of a boy, front view) into the vector views the body diagram uses
// (src/components/pcr/BodyDiagram.jsx), in the same form as the adult drawings:
//
//   node scripts/anatomy/trace-child-art.mjs "<child front picture: png, webp or jpg>"
//   node scripts/anatomy/prepare-body-art.mjs src/assets/anatomy     (then measure the outlines)
//
// Writes src/assets/anatomy/body-child-front.svg and body-child-back.svg. The picture is decoded in headless Chrome
// (CHROME_PATH, as the field e2e scripts), each color (outline, skin, hair, knee lines) becomes a mask, and each mask's
// edges are followed, smoothed and written as curves. The back is drawn from the front: the same outline seen from
// behind (mirrored), hair over the whole back of the head (no face), and creases behind the knees in place of the
// knee lines.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, openPage } from "../field-e2e/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ASSETS = path.join(ROOT, "src", "assets", "anatomy");
const SOURCE = process.argv[2];
if (!SOURCE) {
  console.error("Usage: node scripts/anatomy/trace-child-art.mjs <child front picture>");
  process.exit(1);
}

// The drawing's colors (as the adult drawings, so bodyArt.css draws them the same way) and the picture's own.
const COLORS = { line: "#191919", skin: "#f3e3d3", hairBrown: "#84532f", crease: "#c27a4b" };
const PICTURE = { line: [25, 25, 25], skin: [242, 226, 212], hair: [133, 83, 51], crease: [195, 122, 76] };

// ---------------------------------------------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------------------------------------------

async function decode(file) {
  const mime = { ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" }[path.extname(file).toLowerCase()];
  const b64 = fs.readFileSync(file).toString("base64");
  const chrome = await launchChrome({ port: Number(process.env.CDP_PORT || 9432) });
  try {
    const page = await openPage(chrome.port);
    const out = await page.eval(`(async () => {
      const im = new Image(); im.src = "data:${mime};base64,${b64}"; await im.decode();
      const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight;
      const g = c.getContext("2d"); g.drawImage(im, 0, 0);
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

/** Each pixel's class: 0 background (transparent or white), then the nearest of the picture's colors. */
function classify({ w, h, px }) {
  const names = Object.keys(PICTURE);
  const cls = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const [r, g, b, a] = [px[4 * i], px[4 * i + 1], px[4 * i + 2], px[4 * i + 3]];
    if (a < 128 || (r > 250 && g > 250 && b > 250)) continue;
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
  const style = Object.entries({ "ba-line": COLORS.line, "ba-skin": COLORS.skin, "ba-hair-brown": COLORS.hairBrown, "ba-crease": COLORS.crease })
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

const picture = classify(await decode(SOURCE));
const { w, h, cls } = picture;
const body = clean(maskOf(w, h, (x, y, i) => cls[i] > 0), w, h, 400);
const L = landmarks(body, w, h);
// Inside the outline: skin (with hair and knee lines over it).
const inner = clean(maskOf(w, h, (x, y, i) => body[i] && cls[i] !== picture.line), w, h, 400);
const hair = clean(maskOf(w, h, (x, y, i) => inner[i] && cls[i] === picture.hair), w, h, 400);
const knees = clean(maskOf(w, h, (x, y, i) => inner[i] && cls[i] === picture.crease && y > L.top + (L.bottom - L.top) * 0.6), w, h, 40);

const pad = 4;
const viewBox = [L.left - pad, L.top - pad, L.right - L.left + 2 * pad, L.bottom - L.top + 2 * pad].join(" ");
const opts = { radius: 2, tolerance: 0.45 };

fs.writeFileSync(path.join(ASSETS, "body-child-front.svg"), svg("child-front", viewBox, [
  ["ba-line", trace(body, w, h, opts)],
  ["ba-skin", trace(inner, w, h, opts)],
  ["ba-hair-brown", trace(hair, w, h, opts)],
  ["ba-crease", trace(knees, w, h, { ...opts, minArea: 10 })],
]));

// The back: the outline seen from behind (mirrored about the middle of the drawing).
const axis = L.middle;
const backBody = mirror(body, w, h, axis);
const backInner = mirror(inner, w, h, axis);
// The back of the head, read off the picture (663 × 2000): the head is widest just above the ears (y = 228), about 100
// either side of the middle, and the neck starts under the jaw at y = 380.
const HEAD = { earTop: 228, half: 100, neck: 380 };
// The hair comes in over the tops of the ears and narrows with the head down to the hairline at the nape: lowest in
// the middle (y = 305), curving up into the sides.
const hairHalf = (y) => HEAD.half - 24 * Math.max(0, (y - HEAD.earTop) / 60) ** 1.3;
const hairline = (x) => 305 - 24 * Math.min(1, Math.abs(x - axis) / 80) ** 2.5;
const backHair = clean(maskOf(w, h, (x, y, i) => backInner[i] && y < HEAD.neck
  && (y < HEAD.earTop || (Math.abs(x - axis) <= hairHalf(y) && y <= hairline(x)))), w, h, 400);
// Creases behind the knees: a short, flat line across the middle of each leg at the knee lines' height.
const backKnees = new Uint8Array(w * h);
for (const c of components(knees, w, h)) {
  const xs = c.pixels.map((i) => i % w);
  const ys = c.pixels.map((i) => Math.floor(i / w));
  const [x1, x2] = [Math.min(...xs), Math.max(...xs)];
  const mx = 2 * axis - (x1 + x2) / 2;
  const half = (x2 - x1) * 0.36;
  const y = Math.round(ys.reduce((t, v) => t + v, 0) / ys.length) + 4;
  crease(backKnees, w, h, [mx - half, y + 4], [mx + half, y + 4], -8, 6);
}
fs.writeFileSync(path.join(ASSETS, "body-child-back.svg"), svg("child-back", viewBox, [
  ["ba-line", trace(backBody, w, h, opts)],
  ["ba-skin", trace(backInner, w, h, opts)],
  ["ba-hair-brown", trace(backHair, w, h, opts)],
  ["ba-crease", trace(backKnees, w, h, { ...opts, minArea: 10 })],
]));
console.log(`body-child-front.svg, body-child-back.svg written (viewBox ${viewBox}, middle ${axis})`);
