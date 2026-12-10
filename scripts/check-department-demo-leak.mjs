/**
 * READ-ONLY: find demo-department records that were copied into a real department (the department-switch leak
 * fixed in useTenantPersistentState). Nothing is written.
 *
 * For every collection under departments/<id> (and every list under departments/<id>/lists), counts the records
 * whose id also exists in the same place under departments/forge-demo, or in the demo seed lists.
 *
 *   $env:GOOGLE_CLOUD_PROJECT = "rms-dashboard-7562e"; node scripts/check-department-demo-leak.mjs '--name=Alexander'
 *   $env:GOOGLE_CLOUD_PROJECT = "rms-dashboard-7562e"; node scripts/check-department-demo-leak.mjs '--department=<id>' '--against=horn-lake-fd'
 *
 * Uses Application Default Credentials (gcloud auth application-default login).
 */
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { DEMO_LIST_SEEDS } from "../src/data/demoSeeds.js";

const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || "rms-dashboard-7562e";
const DEMO = "forge-demo";
const arg0 = (process.argv.find((a) => a.startsWith("--against=")) || "").split("=")[1];
// Departments to compare against: the demo, plus any named (a real department's data can leak too).
const SOURCES = [DEMO, ...(arg0 ? arg0.split(",").map((s) => s.trim()).filter(Boolean) : [])];
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || "").split("=").slice(1).join("=").trim();

initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID });
const db = getFirestore();

function parseItem(item) {
  if (typeof item !== "string") return item;
  try { return JSON.parse(item); } catch { return item; }
}

async function readList(ref) {
  const snap = await ref.get();
  if (!snap.exists) return { exists: false, header: null, items: [] };
  const header = snap.data();
  if (header?.storage === "items") {
    const docs = (await ref.collection("items").get()).docs;
    return { exists: true, header, items: docs.map((d) => ({ id: d.id, ...d.data() })) };
  }
  return { exists: true, header, items: (Array.isArray(header?.items) ? header.items : []).map(parseItem) };
}

const idOf = (item) => String(item?.id ?? "").trim();
const label = (item) => String(item?.name || [item?.firstName, item?.lastName].filter(Boolean).join(" ")
  || item?.unitDesignation || item?.fleetNumber || item?.title || item?.address || "").trim();
const when = (v) => (v?.toDate ? v.toDate().toISOString() : v || "");

async function findDepartment() {
  const id = arg("department");
  if (id) return id;
  const name = arg("name").toLowerCase();
  if (!name) throw new Error("Give '--name=Alexander' or '--department=<id>'");
  const all = await db.collection("platformDepartments").get();
  const hits = all.docs.filter((d) => {
    const data = d.data();
    return `${d.id} ${data.name || ""} ${data.departmentName || ""}`.toLowerCase().includes(name);
  });
  for (const d of hits) console.log(`  match: ${d.id}  "${d.data().name || d.data().departmentName || ""}"  created ${when(d.data().createdAt)}`);
  if (hits.length !== 1) throw new Error(`${hits.length} departments match "${name}"; pass --department=<id>`);
  return hits[0].id;
}

async function main() {
  console.log(`\nProject ${PROJECT_ID}  (read-only)\n`);
  const dept = await findDepartment();
  if (SOURCES.includes(dept)) throw new Error("That department is one of the sources.");
  console.log(`\nDepartment: ${dept}\n`);

  // Lists: compare with the demo department's lists and the seed lists.
  console.log("== Lists (departments/<id>/lists) ==");
  const listDocs = await db.collection(`departments/${dept}/lists`).listDocuments();
  for (const ref of listDocs) {
    const mine = await readList(ref);
    if (!mine.items.length) continue;
    const bySource = {};
    for (const src of SOURCES) {
      const other = await readList(db.doc(`departments/${src}/lists/${ref.id}`));
      const ids = new Set([...other.items, ...(src === DEMO ? DEMO_LIST_SEEDS[ref.id] || [] : [])].map(idOf).filter(Boolean));
      const n = mine.items.filter((item) => ids.has(idOf(item))).length;
      if (n) bySource[src] = { n, ids };
    }
    const leaked = mine.items.filter((item) => Object.values(bySource).some((s) => s.ids.has(idOf(item))));
    const h = mine.header || {};
    const from = Object.entries(bySource).map(([src, s]) => `${src}:${s.n}`).join(" ");
    console.log(`${leaked.length ? "LEAK" : "ok  "}  ${ref.id}: ${leaked.length} of ${mine.items.length} match ${from || "nothing"}`
      + `  [storage=${h.storage || "array"} created=${when(h.createdAt)} by=${h.createdBy || h.updatedBy || ""}]`);
    for (const item of leaked.slice(0, 5)) console.log(`        - ${idOf(item)}  ${label(item)}`);
    if (leaked.length > 5) console.log(`        ... ${leaked.length - 5} more`);
  }

  // Other collections: ids also present in the demo department's same collection.
  console.log("\n== Collections (departments/<id>/*) ==");
  for (const col of await db.doc(`departments/${dept}`).listCollections()) {
    if (col.id === "lists") continue;
    const mineIds = (await col.select().get()).docs.map((d) => d.id);
    if (!mineIds.length) continue;
    const demoIds = new Set((await db.collection(`departments/${DEMO}/${col.id}`).select().get()).docs.map((d) => d.id));
    const leaked = mineIds.filter((id) => demoIds.has(id));
    console.log(`${leaked.length ? "LEAK" : "ok  "}  ${col.id}: ${leaked.length} of ${mineIds.length} ids match demo`);
    for (const id of leaked.slice(0, 5)) console.log(`        - ${id}`);
    if (leaked.length > 5) console.log(`        ... ${leaked.length - 5} more`);
  }
  console.log("\nRead-only. Nothing changed.\n");
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
