/**
 * Remove records copied into a department from another one (the department-switch leak fixed in
 * useTenantPersistentState). Only list items whose id also exists in the same list of a source department
 * (forge-demo and its seed lists, plus any --against) are removed; anything else in the list is kept.
 * List headers are kept and their itemCount set to what is left, so browsers with an old cached copy load the
 * cleaned list instead of re-creating it.
 *
 * --identical-only: remove an item only when its content equals a source copy, so records the department has
 * since edited are kept (use it for a department that is in use).
 *
 * DRY RUN by default. --apply first saves everything it will remove to backups/leak-<dept>-<timestamp>.json
 * (gitignored), then deletes.
 *
 *   $env:GOOGLE_CLOUD_PROJECT = "rms-dashboard-7562e"; node scripts/clean-department-demo-leak.mjs '--department=alexander' '--against=horn-lake-fd'
 *   $env:GOOGLE_CLOUD_PROJECT = "rms-dashboard-7562e"; node scripts/clean-department-demo-leak.mjs '--department=alexander' '--against=horn-lake-fd' --apply
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { DEMO_LIST_SEEDS } from "../src/data/demoSeeds.js";

const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || "rms-dashboard-7562e";
const APPLY = process.argv.includes("--apply");
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || "").split("=").slice(1).join("=").trim();
const DEPT = arg("department");
const DEMO = "forge-demo";
const SOURCES = [DEMO, ...arg("against").split(",").map((s) => s.trim()).filter(Boolean)];

if (!DEPT) {
  console.error("Name the department: '--department=alexander'");
  process.exit(1);
}
if (SOURCES.includes(DEPT)) {
  console.error("That department is one of the sources.");
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID });
const db = getFirestore();

function parseItem(item) {
  if (typeof item !== "string") return item;
  try { return JSON.parse(item); } catch { return item; }
}
const idOf = (item) => String(item?.id ?? "").trim();

async function readList(ref) {
  const snap = await ref.get();
  const header = snap.exists ? snap.data() : null;
  if (header?.storage === "items") {
    const itemDocs = (await ref.collection("items").get()).docs;
    return { snap, header, perItem: true, itemDocs, items: itemDocs.map((d) => ({ id: d.id, ...d.data() })) };
  }
  return { snap, header, perItem: false, itemDocs: [], items: (Array.isArray(header?.items) ? header.items : []).map(parseItem) };
}

// --identical-only: remove an item only when its content equals a source copy (the department never changed it).
const IDENTICAL_ONLY = process.argv.includes("--identical-only");

/** An item's content without the storage and save stamps, keys sorted, for comparing copies. */
function contentKey(item) {
  const { _order, updatedAt, updatedBy, ...rest } = item || {};
  return JSON.stringify(Object.keys(rest).sort().reduce((out, key) => ({ ...out, [key]: rest[key] }), {}));
}

/** id -> the contents of every source copy with that id. */
async function sourceIds(listKey) {
  const ids = new Map();
  const add = (item) => {
    const id = idOf(item);
    if (!id) return;
    if (!ids.has(id)) ids.set(id, new Set());
    ids.get(id).add(contentKey(item));
  };
  (DEMO_LIST_SEEDS[listKey] || []).forEach(add);
  for (const src of SOURCES) {
    const { items } = await readList(db.doc(`departments/${src}/lists/${listKey}`));
    items.forEach(add);
  }
  return {
    has: (item, fallbackId = "") => {
      const copies = ids.get(idOf(item) || fallbackId);
      return Boolean(copies) && (!IDENTICAL_ONLY || copies.has(contentKey(item)));
    },
  };
}

async function main() {
  console.log(`\nProject ${PROJECT_ID}   Department ${DEPT}   Sources ${SOURCES.join(", ")}   Mode: ${APPLY ? "APPLY" : "DRY RUN"}\n`);
  const dept = await db.doc(`platformDepartments/${DEPT}`).get();
  if (!dept.exists) throw new Error(`platformDepartments/${DEPT} does not exist.`);

  const plan = [];
  for (const ref of await db.collection(`departments/${DEPT}/lists`).listDocuments()) {
    const list = await readList(ref);
    const ids = await sourceIds(ref.id);
    // Per-item docs are keyed by an encoded id; match on the item's own id field, falling back to the doc id.
    // Same shape as readList gives the source copies, so contents compare like for like.
    const removeDocs = list.itemDocs.filter((d) => ids.has({ id: d.id, ...d.data() }, decodeURIComponent(d.id)));
    const keepArray = list.perItem ? null : list.items.filter((item) => !ids.has(item));
    const removeCount = list.perItem ? removeDocs.length : list.items.length - keepArray.length;
    const left = list.perItem ? list.itemDocs.length - removeDocs.length : keepArray.length;
    // A header whose itemCount no longer matches its items (personnel: 48 counted, none stored) is corrected too.
    const countWrong = list.perItem && Number(list.header?.itemCount ?? left) !== left;
    if (!removeCount && !countWrong) continue;
    plan.push({ ref, list, removeDocs, keepArray, removeCount, left });
    console.log(`  ${ref.id}: remove ${removeCount} of ${list.items.length}, ${left} left`
      + `${countWrong ? `  (itemCount ${list.header?.itemCount} -> ${left})` : ""}`);
  }

  if (!plan.length) {
    console.log("\nNothing to remove.\n");
    return;
  }
  if (!APPLY) {
    console.log("\nDry run only. Nothing changed. Re-run with --apply to back up and remove.\n");
    return;
  }

  const backup = plan.map(({ ref, list, removeDocs }) => ({
    path: ref.path,
    header: list.snap.exists ? list.header : null,
    items: list.perItem ? removeDocs.map((d) => ({ path: d.ref.path, data: d.data() })) : list.items,
  }));
  mkdirSync("backups", { recursive: true });
  const path = `backups/leak-${DEPT}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(path, JSON.stringify(backup, null, 2));
  console.log(`\nBackup saved: ${path}`);

  for (const { ref, list, removeDocs, keepArray, left } of plan) {
    const stamp = { updatedAt: FieldValue.serverTimestamp(), clearedBy: "scripts/clean-department-demo-leak.mjs" };
    if (list.perItem) {
      for (let i = 0; i < removeDocs.length; i += 400) {
        const batch = db.batch();
        for (const d of removeDocs.slice(i, i + 400)) batch.delete(d.ref);
        await batch.commit();
      }
      await ref.update({ itemCount: left, ...stamp });
    } else {
      await ref.update({ items: keepArray, ...stamp });
    }
  }

  console.log("\nAfter:");
  for (const { ref } of plan) {
    const { items } = await readList(ref);
    console.log(`  ${ref.id}: ${items.length} left`);
  }
  console.log("");
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
