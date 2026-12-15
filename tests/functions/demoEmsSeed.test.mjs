// The demo department's EMS seed (scripts/offline-demo/seedEms.mjs), against the Firestore emulator:
// a fresh demo gets the EMS settings, sample reports and Active911 dispatches, and seeding again changes
// nothing visitors made. Also covers the list header write it relies on (listStore's items: delete()).
// Run: npm run test:functions
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const lists = require("./lib/listStore.js");

// seedEms.mjs writes to the offline demo's project.
const PROJECT_ID = "demo-forge-rms";
const DEPT = "forge-demo";
const A911 = "hlfd-rms-active911-alerts";
let db;
let seedOfflineEms;

before(async () => {
  process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID });
  db = admin.firestore();
  ({ seedOfflineEms } = await import("../../scripts/offline-demo/seedEms.mjs"));
});

after(async () => {
  await Promise.all(admin.apps.map((app) => app.delete()));
});

beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
});

async function freshDemoDepartment() {
  const dept = db.doc(`departments/${DEPT}`);
  await dept.collection("roles").doc("fireChief").set({ id: "fireChief", name: "Fire Chief", permissions: { accessAdminRms: true } });
  await dept.collection("roles").doc("firefighter").set({ id: "firefighter", name: "Firefighter", permissions: {} });
  await dept.collection("users").doc("demo-uid").set({
    uid: "demo-uid", email: "demo@forge.demo", role: "fireChief", roleIds: ["fireChief"], status: "active", isDemoUser: true,
  });
}

const size = async (path) => (await db.collection(path).get()).size;

describe("demo EMS seed", () => {
  it("populates a fresh demo department", async () => {
    await freshDemoDepartment();
    const result = await seedOfflineEms();
    assert.deepEqual(result, { reports: 3, dispatches: 3 });

    const dept = `departments/${DEPT}`;
    assert.equal((await db.doc(`${dept}/settings/ems`).get()).data().agencyNumber, "DEMO01");
    assert.equal((await db.doc(`${dept}/settings/emsForm`).get()).data().aiNarrative, true);
    assert.equal((await db.doc(`${dept}/roles/fireChief`).get()).data().permissions.editPcrs, true);
    assert.equal((await db.doc(`${dept}/roles/firefighter`).get()).data().permissions.editPcrs, true);
    assert.equal(await size(`${dept}/pcrs`), 3);
    const posted = (await db.collection(`${dept}/pcrs`).where("status", "==", "posted").get()).docs;
    assert.ok(posted.length > 0 && posted.every((d) => d.data().nemsisCheck), "posted samples get the server check");

    const header = (await db.doc(`${dept}/lists/${A911}`).get()).data();
    assert.equal(header.storage, "items");
    assert.equal(header.items, undefined);
    assert.equal(header.itemCount, 3);
    assert.equal(await size(`${dept}/lists/${A911}/items`), 3);
  });

  it("is idempotent and keeps what visitors changed", async () => {
    await freshDemoDepartment();
    await seedOfflineEms();
    const dept = `departments/${DEPT}`;
    const [first] = (await db.collection(`${dept}/pcrs`).limit(1).get()).docs;
    await first.ref.set({ visitorEdit: true }, { merge: true });
    await db.doc(`${dept}/settings/emsForm`).set({ aiNarrative: false }, { merge: true });

    const again = await seedOfflineEms();
    assert.deepEqual(again, { reports: 0, dispatches: 3 });
    assert.equal(await size(`${dept}/pcrs`), 3);
    assert.equal((await first.ref.get()).data().visitorEdit, true);
    assert.equal((await db.doc(`${dept}/settings/emsForm`).get()).data().aiNarrative, false);
    assert.equal(await size(`${dept}/lists/${A911}/items`), 3);
  });

  it("drops a stale items array from a per-item list header", async () => {
    // A per-item header that still carries an old items array: the reseed drops the array (FieldValue.delete()
    // in a merge set) and writes the items as records.
    await db.doc(`departments/${DEPT}/lists/${A911}`).set({ storage: "items", items: [{ id: "old" }] });
    const result = await lists.replaceListItems(db, DEPT, A911, [{ id: "a" }, { id: "b" }], { updatedBy: "test" });
    assert.equal(result.storage, "items");
    const header = (await db.doc(`departments/${DEPT}/lists/${A911}`).get()).data();
    assert.equal(header.items, undefined);
    assert.equal(header.itemCount, 2);
    assert.deepEqual((await lists.readListItems(db, DEPT, A911)).map((i) => i.id), ["a", "b"]);
  });
});
