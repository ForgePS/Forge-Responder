// Prepares the licensed body drawings for the body diagram (src/components/pcr/BodyDiagram.jsx).
//
//   node scripts/anatomy/prepare-body-art.mjs "<folder with body-male-front.svg, body-male-back.svg, body-female-front.svg, body-female-back.svg>"
//
// A view missing from the folder is taken from src/assets/anatomy/ as it is (the child and infant views are drawn there by
// scripts/anatomy/trace-child-art.mjs), so `node scripts/anatomy/prepare-body-art.mjs src/assets/anatomy` measures
// every view again.
//
// 1. Copies each view to src/assets/anatomy/, with the artwork's generated class names (uuid-…) renamed to readable,
//    unique ones (ba-skin, ba-line, …), so several drawings can be inlined in one page without colliding.
// 2. Measures each view's outline in headless Chrome (CHROME_PATH, as the field e2e scripts) and writes
//    src/lib/pcr/pcrAnatomyArt.js: where the drawing sits in the diagram's 200 × 424 box and, every 2 units down, the
//    spans across that are on the body. The regions and their dots are fitted to that outline (pcrAnatomyShapes.js).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome, openPage } from "../field-e2e/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SOURCE = process.argv[2];
const VIEWS = [
  ["male", "front"], ["male", "back"], ["female", "front"], ["female", "back"],
  ["child", "front"], ["child", "back"], ["infant", "front"], ["infant", "back"],
];
const ASSETS = path.join(ROOT, "src", "assets", "anatomy");
const OUT = path.join(ROOT, "src", "lib", "pcr", "pcrAnatomyArt.js");
// The artwork's fills → class names.
const NAMES = {
  "#f3e3d3": "skin", "#191919": "line", "#827060": "hair", "#76878e": "iris", "#f0bbb0": "lips", "#fff": "white",
  "#c27a4b": "crease",
};
// The diagram's box, as pcrAnatomyShapes.js: the drawing is fitted into 416 units tall from y = 4 and 196 wide, centred
// on x = 100 (a drawing too wide for that, as the infant with its arms out, is made smaller and centred down the box).
const BOX = { top: 4, height: 416, width: 196, middle: 100 };

if (!SOURCE) {
  console.error("Usage: node scripts/anatomy/prepare-body-art.mjs <folder with the split body drawings>");
  process.exit(1);
}

/** The artwork with readable class names, or an error if a fill isn't known. */
function renameClasses(svg, file) {
  const style = /<style>([\s\S]*?)<\/style>/.exec(svg)?.[1] || "";
  const rename = new Map();
  for (const [, selectors, fill] of style.matchAll(/([^{}]+)\{\s*fill:\s*(#[0-9a-f]+);\s*\}/gi)) {
    const name = NAMES[fill.toLowerCase()];
    if (!name) throw new Error(`${file}: unknown fill ${fill}`);
    for (const [, id] of selectors.matchAll(/\.(uuid-[0-9a-f-]+)/g)) rename.set(id, `ba-${name}`);
  }
  let out = svg.replace(/^<\?xml[^>]*>\s*/, "");
  for (const [id, name] of rename) out = out.split(id).join(name);
  const left = /uuid-[0-9a-f-]{8,}/.exec(out);
  if (left) throw new Error(`${file}: class ${left[0]} has no fill`);
  return out;
}

// Runs in the page: draws the SVG, then samples which points are on it (any shape: skin, hair or outline).
const MEASURE = `(svgText, box) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  host.innerHTML = svgText;
  const svg = host.querySelector("svg");
  const [vx, vy, vw, vh] = svg.getAttribute("viewBox").split(/[ ,]+/).map(Number);
  const s = Math.min(box.height / vh, box.width / vw);
  const tx = box.middle - (vx + vw / 2) * s;
  const ty = box.top + (box.height - vh * s) / 2 - vy * s;
  const shapes = [...svg.querySelectorAll("path, circle, ellipse, polygon, rect")];
  const pt = svg.createSVGPoint();
  const on = (x, y) => { pt.x = (x - tx) / s; pt.y = (y - ty) / s; return shapes.some((el) => el.isPointInFill(pt)); };
  const rows = [];
  for (let y = 0; y <= 424; y += 2) {
    const runs = [];
    let start = null;
    for (let x = 0; x <= 200; x += 0.5) {
      const v = on(x, y);
      if (v && start === null) start = x;
      if (!v && start !== null) { runs.push(start, x - 0.5); start = null; }
    }
    if (start !== null) runs.push(start, 200);
    rows.push(runs);
  }
  host.remove();
  const r = (v) => Math.round(v * 10000) / 10000;
  return { viewBox: [vx, vy, vw, vh], s: r(s), tx: r(tx), ty: r(ty), rows };
}`;

fs.mkdirSync(ASSETS, { recursive: true });
const chrome = await launchChrome({ port: Number(process.env.CDP_PORT || 9431) });
const art = {};
try {
  const page = await openPage(chrome.port);
  for (const [figure, view] of VIEWS) {
    const file = `body-${figure}-${view}.svg`;
    const from = fs.existsSync(path.join(SOURCE, file)) ? path.join(SOURCE, file) : path.join(ASSETS, file);
    const svg = renameClasses(fs.readFileSync(from, "utf8"), file);
    fs.writeFileSync(path.join(ASSETS, file), svg);
    const measured = await page.eval(`(${MEASURE})(${JSON.stringify(svg)}, ${JSON.stringify(BOX)})`);
    art[figure] = { ...art[figure], [view]: measured };
    console.log(`${file}: ${measured.rows.filter((r) => r.length).length} rows on the body`);
  }
} finally {
  chrome.proc.kill();
}

const lines = [
  "// Generated by scripts/anatomy/prepare-body-art.mjs from the drawings in src/assets/anatomy/. Do not edit.",
  "// Per figure and view: where the drawing sits in the body diagram's 200 × 424 box (translate tx, ty; scale s) and",
  "// its outline: rows[i] is y = 2i, a list of [from, to] x spans on the body, flattened.",
  "export const ANATOMY_ART = Object.freeze({",
];
for (const [figure, views] of Object.entries(art)) {
  lines.push(`  ${figure}: {`);
  for (const [view, m] of Object.entries(views)) {
    lines.push(`    ${view}: {`);
    lines.push(`      viewBox: ${JSON.stringify(m.viewBox)}, s: ${m.s}, tx: ${m.tx}, ty: ${m.ty},`);
    lines.push(`      rows: ${JSON.stringify(m.rows)},`);
    lines.push("    },");
  }
  lines.push("  },");
}
lines.push("});", "");
fs.writeFileSync(OUT, lines.join("\n"));
console.log(`${path.relative(ROOT, OUT)} written`);
