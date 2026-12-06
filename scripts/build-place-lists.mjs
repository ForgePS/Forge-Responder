/**
 * Builds the county and city name lists the ePCR uses to show and pick places by name (src/lib/nemsis/places.js).
 * NEMSIS stores a county as its 5-digit ANSI (FIPS) code and a city as its GNIS feature id; crews see names.
 *
 * Source: the US Census Bureau Gazetteer files (public domain), e.g. the 2024 national county and place files from
 * https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html
 *
 *   node scripts/build-place-lists.mjs <2024_Gaz_counties_national.txt> <2024_Gaz_place_national.txt>
 *
 * Writes src/data/places/<state FIPS>.json: { "counties": [[name, fips], …], "cities": [[name, gnis], …] }, sorted
 * by name. City names drop the Census descriptor ("Horn Lake city" → "Horn Lake"); when two places in a state would
 * then share a name, the descriptor stays in brackets ("Springfield (town)", "Springfield (village)"), and two of the
 * same kind are told apart by the county whose centre is nearest ("Bayview (CDP near Humboldt County)"), then by
 * which side of the others they lie ("Los Ebanos (CDP near Starr County, east)"). No two choices in a state read alike.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [countiesFile, placesFile] = process.argv.slice(2);
if (!countiesFile || !placesFile) {
  console.error("Usage: node scripts/build-place-lists.mjs <counties gazetteer .txt> <places gazetteer .txt>");
  process.exit(1);
}

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "data", "places");

/** Tab-separated rows as objects keyed by the header line. */
function rows(file) {
  const [head, ...lines] = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim());
  const keys = head.split("\t").map((k) => k.trim());
  return lines.map((line) => Object.fromEntries(line.split("\t").map((v, i) => [keys[i], v.trim()])));
}

/** "Horn Lake city" → ["Horn Lake", "city"]; "Nashville-Davidson metropolitan government (balance)" → ["Nashville-Davidson", "metropolitan government (balance)"]. */
export function splitPlaceName(name) {
  const m = /^(.*?[^\s])\s+((?:CDP|[a-z][\w()'.-]*)(?:\s+[a-z(][\w()'.-]*)*)$/.exec(name);
  return m ? [m[1], m[2]] : [name, ""];
}

const byState = new Map();
const stateOf = (fips) => {
  if (!byState.has(fips)) byState.set(fips, { counties: [], cities: [] });
  return byState.get(fips);
};

for (const r of rows(countiesFile)) {
  if (!/^\d{5}$/.test(r.GEOID)) continue;
  stateOf(r.GEOID.slice(0, 2)).counties.push([r.NAME, r.GEOID, Number(r.INTPTLAT), Number(r.INTPTLONG)]);
}

for (const r of rows(placesFile)) {
  const gnis = Number(r.ANSICODE);
  if (!/^\d{7}$/.test(r.GEOID) || !Number.isInteger(gnis) || gnis <= 0) continue;
  const [base, kind] = splitPlaceName(r.NAME);
  stateOf(r.GEOID.slice(0, 2)).cities.push({ base, kind, gnis: String(gnis), lat: Number(r.INTPTLAT), lon: Number(r.INTPTLONG) });
}

const byName = (a, b) => a[0].localeCompare(b[0], "en", { sensitivity: "base" }) || a[1].localeCompare(b[1]);
mkdirSync(outDir, { recursive: true });
let files = 0;
for (const [fips, data] of [...byState.entries()].sort()) {
  const tally = (names) => names.reduce((m, n) => m.set(n.toLowerCase(), (m.get(n.toLowerCase()) ?? 0) + 1), new Map());
  const nearestCounty = (c) => data.counties.reduce((best, k) => {
    const d = (k[2] - c.lat) ** 2 + ((k[3] - c.lon) * Math.cos((c.lat * Math.PI) / 180)) ** 2;
    return !best || d < best.d ? { d, name: k[0] } : best;
  }, null)?.name;
  const baseCount = tally(data.cities.map((c) => c.base));
  const named = data.cities.map((c) => ({ ...c, name: baseCount.get(c.base.toLowerCase()) > 1 && c.kind ? `${c.base} (${c.kind})` : c.base }));
  const nameCount = tally(named.map((c) => c.name));
  const nearCounty = named.map((c) => ({ ...c, name: nameCount.get(c.name.toLowerCase()) > 1 ? `${c.base} (${c.kind || "place"} near ${nearestCounty(c)}` : c.name }));
  // Still the same (same kind, same nearest county): tell them apart by where each lies relative to the others.
  const groups = new Map();
  for (const c of nearCounty) groups.set(c.name.toLowerCase(), [...(groups.get(c.name.toLowerCase()) ?? []), c]);
  const cities = nearCounty.map((c) => {
    if (!c.name.includes(" near ")) return [c.name, c.gnis];
    const group = groups.get(c.name.toLowerCase());
    if (group.length === 1) return [`${c.name})`, c.gnis];
    const lat = group.reduce((s, g) => s + g.lat, 0) / group.length;
    const lon = group.reduce((s, g) => s + g.lon, 0) / group.length;
    const dLat = c.lat - lat;
    const dLon = (c.lon - lon) * Math.cos((lat * Math.PI) / 180);
    const side = Math.abs(dLat) >= Math.abs(dLon) ? (dLat >= 0 ? "north" : "south") : dLon >= 0 ? "east" : "west";
    return [`${c.name}, ${side})`, c.gnis];
  });
  // Any label still shared gets a number, so no two choices ever read the same.
  const finalCount = tally(cities.map(([name]) => name));
  const seen = new Map();
  for (const city of cities.sort((a, b) => Number(a[1]) - Number(b[1]))) {
    const key = city[0].toLowerCase();
    if (finalCount.get(key) < 2) continue;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    city[0] = `${city[0]} #${seen.get(key)}`;
  }
  const counties = data.counties.map(([name, fips]) => [name, fips]);
  const out = { counties: counties.sort(byName), cities: cities.sort(byName) };
  writeFileSync(join(outDir, `${fips}.json`), `${JSON.stringify(out)}\n`);
  files += 1;
}
console.log(`Wrote ${files} state files to ${outDir}`);
