// Merges docs/parity/indexes/*.json (indexes each parity workstream asked for) into
// firestore.indexes.json, skipping ones already present. Safe to run repeatedly.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const target = new URL("firestore.indexes.json", root);
const main = JSON.parse(readFileSync(target, "utf8"));
main.indexes ||= [];
main.fieldOverrides ||= [];
const key = (o) => JSON.stringify(o);
const haveIndexes = new Set(main.indexes.map(key));
const haveOverrides = new Set(main.fieldOverrides.map((o) => `${o.collectionGroup}.${o.fieldPath}`));
const dir = new URL("docs/parity/indexes/", root);
let added = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
  const extra = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  for (const index of extra.indexes || []) {
    if (haveIndexes.has(key(index))) continue;
    main.indexes.push(index); haveIndexes.add(key(index)); added += 1;
  }
  for (const override of extra.fieldOverrides || []) {
    const id = `${override.collectionGroup}.${override.fieldPath}`;
    if (haveOverrides.has(id)) continue;
    main.fieldOverrides.push(override); haveOverrides.add(id); added += 1;
  }
}
writeFileSync(target, `${JSON.stringify(main, null, 2)}\n`);
console.log(`Added ${added} index entries.`);
