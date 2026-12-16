// Creator Console usage + export against the Firestore and Storage emulators.
// Run: npm run test:functions
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const { Timestamp } = require("firebase-admin/firestore");
const consoleFns = require("./lib/platformConsole.js");

const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const CREATOR = { auth: { uid: "creator-1", token: { email: "c@forge.test", firebase: { sign_in_second_factor: "totp" } } } };
const CREATOR_NO_2FA = { auth: { uid: "creator-1", token: { email: "c@forge.test" } } };
const MEMBER = { auth: { uid: "member-1", token: { email: "m@a.gov" } } };
let db;
let bucket;

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
  process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= "127.0.0.1:9199";
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID, storageBucket: BUCKET });
  db = admin.firestore();
  bucket = admin.storage().bucket(BUCKET);
});

after(async () => {
  await Promise.all(admin.apps.map((app) => app.delete()));
});

beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
  const [files] = await bucket.getFiles().catch(() => [[]]);
  await Promise.all(files.map((f) => f.delete().catch(() => {})));
  await Promise.all([
    db.doc("platformCreators/creator-1").set({ status: "active" }),
    db.doc("platformDepartments/dept-a").set({ name: "Dept A", status: "active", subdomain: "dept-a" }),
    db.doc("platformDepartments/old").set({ name: "Old", status: "disabled" }),
    db.doc("platformSubscriptions/dept-a").set({ planId: "standard", status: "trial", billingCycle: "annual", renewalDate: "2027-01-19" }),
    db.doc("rmsGateways/dept-a").set({ departmentId: "dept-a", status: "active" }),
    db.doc("departments/dept-a/profile/main").set({ name: "Dept A" }),
    db.doc("departments/dept-a/users/u1").set({ status: "active" }),
    db.doc("departments/dept-a/users/u2").set({ status: "disabled" }),
    db.doc("departments/dept-a/lists/hlfd-rms-personnel").set({ items: [{ id: "DA-101" }, { id: "DA-102" }] }),
    db.doc("departments/dept-a/incidents/i1").set({ summary: "fire", at: Timestamp.fromDate(new Date("2026-10-01T12:00:00Z")) }),
    db.doc("departments/dept-a/auditLogs/a1").set({ action: "x", created_at: "2026-10-20T10:00:00.000Z" }),
    db.doc("departments/dept-a/auditLogs/a2").set({ action: "y", createdAt: "2026-10-21T09:00:00.000Z" }),
    db.doc("departments/dept-a/integrations/twilio").set({ authToken: "SECRET-TOKEN" }),
    db.doc("departments/dept-a/fleetAssets/e1").set({ unit: "Engine 1" }),
    db.doc("departments/dept-a/fleetAssets/e1/history/h1").set({ note: "nested" }),
    db.doc("invites/inv1").set({ departmentId: "dept-a", status: "pending" }),
    bucket.file("departments/dept-a/logos/logo.png").save(Buffer.from("png-bytes"), { contentType: "image/png" }),
    // Parity module records live under departments/{d}/ and their files under parity/{d}/.
    db.doc("departments/dept-a/ppeItems/p1").set({ name: "Coat" }),
    db.doc("departments/dept-a/ppeReminderLog/r1").set({ sentTo: "x@a.gov" }),
    db.doc("departments/dept-a/ppeImports/imp1").set({ status: "done" }),
    db.doc("departments/dept-a/ppeSettings/config").set({ remindersOn: true }),
    db.doc("departments/dept-a/healthRecordEntries/h1").set({ memberUid: "u1", status: "pending" }),
    db.doc("departments/dept-a/exposureRecords/x1").set({ memberUid: "u1" }),
    bucket.file("parity/dept-a/ppe/items/p1/photo.jpg").save(Buffer.from("jpg"), { contentType: "image/jpeg" }),
    bucket.file("parity/dept-a/exposures/u1/h1/scan.pdf").save(Buffer.from("pdf-1"), { contentType: "application/pdf" }),
    bucket.file("parity/dept-a/reportAgents/dispatchAudio/rec1/audio.mp3").save(Buffer.from("mp3"), { contentType: "audio/mpeg" }),
    bucket.file("pcrFiles/dept-a/pcr1/sheet.pdf").save(Buffer.from("pcr"), { contentType: "application/pdf" }),
    // Another department whose id starts with "dept-a" must never leak in.
    bucket.file("parity/dept-ab/ppe/items/p9/other.jpg").save(Buffer.from("other"), { contentType: "image/jpeg" }),
    bucket.file("departments/dept-ab/logos/logo.png").save(Buffer.from("other"), { contentType: "image/png" }),
  ]);
});

describe("departmentUsage", () => {
  it("is creator-only", async () => {
    await assert.rejects(consoleFns.departmentUsage(db, bucket, MEMBER), (e) => e.code === "permission-denied");
    await assert.rejects(consoleFns.departmentUsage(db, bucket, { auth: null }), (e) => e.code === "unauthenticated");
  });

  it("reports members, invites, personnel, records, storage, activity and subscription", async () => {
    const { departments } = await consoleFns.departmentUsage(db, bucket, CREATOR);
    assert.deepEqual(departments.map((d) => d.departmentId), ["dept-a"], "disabled departments are skipped");
    const [row] = departments;
    assert.deepEqual(row.members, { active: 1, total: 2 });
    assert.equal(row.pendingInvites, 1);
    assert.equal(row.personnel, 2);
    assert.ok(row.records >= 8);
    assert.deepEqual(row.storage, { files: 5, bytes: 9 + 3 + 5 + 3 + 3 }, "department and parity files, not dept-ab's");
    assert.equal(row.lastActivity, "2026-10-21T09:00:00.000Z");
    assert.equal(row.subscription.status, "trial");
  });
});

describe("exportDepartmentData", () => {
  it("is creator-only", async () => {
    await assert.rejects(consoleFns.exportDepartmentData(db, bucket, { ...MEMBER, data: { departmentId: "dept-a" } }), (e) => e.code === "permission-denied");
  });

  it("exports every document (nested too), excludes credentials, and writes a readable file", async () => {
    const result = await consoleFns.exportDepartmentData(db, bucket, { ...CREATOR, data: { departmentId: "dept-a" } });
    assert.match(result.path, /^exports\/dept-a\/dept-a-.*\.json$/);

    const [contents] = await bucket.file(result.path).download();
    const data = JSON.parse(contents.toString("utf8"));
    const paths = Object.keys(data.documents);
    assert.ok(paths.includes("departments/dept-a/incidents/i1"));
    assert.ok(paths.includes("departments/dept-a/fleetAssets/e1/history/h1"), "nested subcollections included");
    assert.ok(paths.includes("platformSubscriptions/dept-a"));
    assert.ok(paths.includes("rmsGateways/dept-a"));
    assert.equal(data.documents["departments/dept-a/incidents/i1"].at, "2026-10-01T12:00:00.000Z", "timestamps as ISO");
    assert.ok(!contents.toString("utf8").includes("SECRET-TOKEN"), "integration secrets never exported");
    assert.ok(!paths.some((p) => p.startsWith("invites/")), "invite tokens never exported");
    for (const p of ["ppeItems/p1", "ppeReminderLog/r1", "ppeImports/imp1", "ppeSettings/config", "healthRecordEntries/h1", "exposureRecords/x1"]) {
      assert.ok(paths.includes(`departments/dept-a/${p}`), `parity collection ${p} exported`);
    }
    assert.deepEqual(data.files.map((f) => f.path).sort(), [
      "departments/dept-a/logos/logo.png",
      "parity/dept-a/exposures/u1/h1/scan.pdf",
      "parity/dept-a/ppe/items/p1/photo.jpg",
      "parity/dept-a/reportAgents/dispatchAudio/rec1/audio.mp3",
      "pcrFiles/dept-a/pcr1/sheet.pdf",
    ], "only dept-a's files, parity prefix included");
    assert.equal(data.counts.files, 5);
    assert.equal(result.counts.files, 5);
    const audio = data.files.find((f) => f.path.endsWith("audio.mp3"));
    assert.equal(audio.contentType, "audio/mpeg");
    assert.equal(audio.size, 3);
    assert.match(result.url, /token=/);

    const audit = await db.collection("platformAuditLogs").get();
    assert.equal(audit.docs[0].data().action, "department.exported");
  });

  it("refuses department ids containing a slash", async () => {
    await assert.rejects(consoleFns.exportDepartmentData(db, bucket, { ...CREATOR, data: { departmentId: "dept-a/x" } }), (e) => e.code === "invalid-argument");
  });

  it("refuses unknown departments", async () => {
    await assert.rejects(consoleFns.exportDepartmentData(db, bucket, { ...CREATOR, data: { departmentId: "nope" } }), (e) => e.code === "not-found");
  });
});
