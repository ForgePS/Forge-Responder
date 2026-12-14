/**
 * Build the bundled statewide fire district map that Heat Zone uses to give a
 * department its boundary automatically (functions/data/fire-districts/<ST>.json.gz).
 *
 *   node scripts/heat-zone/build-state-fire-districts.mjs <FIRE_DISTRICTS.geojson> AR
 *
 * Input: a FeatureCollection in WGS84 longitude/latitude (CRS84) with the statewide
 * fire district attributes (name, fdid_nfirsid, service_area,
 * fire_district_type, revision_date, square_miles, objectid).
 * Geometry is simplified (Douglas-Peucker, about 2 m) and rounded to 6 decimals so
 * every district passes the Heat Zone boundary limits. Nothing is invented: a
 * district that cannot be simplified within the limits is left out and reported.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { validateGeometry } = require("../../functions/lib/heatZone/geo.js");

const [input, state = ""] = process.argv.slice(2);
if (!input || !/^[A-Z]{2}$/.test(state)) {
  console.error("Usage: node scripts/heat-zone/build-state-fire-districts.mjs <file.geojson> <STATE>");
  process.exit(1);
}

const source = JSON.parse(readFileSync(input, "utf8"));
const crs = source.crs?.properties?.name || "";
if (crs && !/CRS84|4326/.test(crs)) throw new Error(`Expected longitude/latitude (CRS84), got ${crs}`);

function perpendicular(p, a, b) {
  const [x, y] = p; const [x1, y1] = a; const [x2, y2] = b;
  const dx = x2 - x1; const dy = y2 - y1;
  if (!dx && !dy) return Math.hypot(x - x1, y - y1);
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

function simplifyRing(ring, tolerance) {
  if (ring.length <= 5) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = 1; keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop();
    let max = 0; let index = -1;
    for (let i = start + 1; i < end; i += 1) {
      const d = perpendicular(ring[i], ring[start], ring[end]);
      if (d > max) { max = d; index = i; }
    }
    if (index >= 0 && max > tolerance) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : ring;
}

const round = (n) => Math.round(n * 1e6) / 1e6;

function simplify(geometry, tolerance) {
  const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const coordinates = polys.map((poly) => poly.map((ring) => {
    const rounded = simplifyRing(ring, tolerance).map(([x, y]) => [round(x), round(y)]);
    // Drop repeated points created by rounding, keeping the ring closed.
    const clean = rounded.filter((p, i) => i === 0 || p[0] !== rounded[i - 1][0] || p[1] !== rounded[i - 1][1]);
    const [fx, fy] = clean[0]; const [lx, ly] = clean[clean.length - 1];
    if (fx !== lx || fy !== ly) clean.push([fx, fy]);
    return clean;
  }).filter((ring) => ring.length >= 4)).filter((poly) => poly.length);
  return { type: "MultiPolygon", coordinates };
}

const text = (v) => (v == null ? "" : String(v).trim());
const districts = [];
const skipped = [];
for (const feature of source.features || []) {
  const p = feature.properties || {};
  const name = text(p.name);
  if (!feature.geometry || !name) { skipped.push(`${p.objectid}: no name or geometry`); continue; }
  let geometry = null;
  for (const tolerance of [0.00002, 0.00005, 0.0001, 0.0002]) {
    const candidate = simplify(feature.geometry, tolerance);
    if (candidate.coordinates.length && validateGeometry(candidate).ok) { geometry = candidate; break; }
  }
  if (!geometry) { skipped.push(`${p.objectid} ${name}: could not fit the boundary limits`); continue; }
  districts.push({
    id: String(p.objectid),
    name,
    fdid: text(p.fdid_nfirsid),
    type: text(p.fire_district_type),
    counties: text(p.service_area),
    squareMiles: Number.isFinite(Number(p.square_miles)) ? Math.round(Number(p.square_miles) * 100) / 100 : null,
    revised: text(p.revision_date).slice(0, 10),
    geometry,
  });
}
districts.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

const out = { state, source: "Arkansas statewide fire district map (FIRE_DISTRICTS)", builtAt: new Date().toISOString().slice(0, 10), districts };
mkdirSync("functions/data/fire-districts", { recursive: true });
const json = JSON.stringify(out);
const gz = gzipSync(json, { level: 9 });
writeFileSync(`functions/data/fire-districts/${state}.json.gz`, gz);
const points = districts.reduce((n, d) => n + JSON.stringify(d.geometry.coordinates).split("],[").length, 0);
console.log(`${state}: ${districts.length} districts, ~${points} points, ${(json.length / 1e6).toFixed(1)} MB JSON, ${(gz.length / 1e6).toFixed(2)} MB gzipped`);
if (skipped.length) console.log(`Skipped ${skipped.length}:\n  ${skipped.join("\n  ")}`);
