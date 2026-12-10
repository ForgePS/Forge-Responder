// Controlled substances ledger (EMS E5) against the Firestore and Storage emulators:
// containers and receiving, the hash chain and tamper detection, two-person witnessing
// (never the same person, recent sign-in only, pending until witnessed or expired),
// reserved units, counts and seal checks opening discrepancies, reversals, retries,
// concurrency, permissions, other departments and the plan's module.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms \
//   "node --test --test-concurrency=1 tests/functions/controlledSubstances.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const admin = require("firebase-admin");
const cs = require("./lib/parity/controlledSubstances/service.js");
const logic = require("./lib/parity/controlledSubstances/logic.js");
const inv = require("./lib/emsInventory/service.js");

const PROJECT_ID = "demo-forge-rms";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const A = "dept-a";
const B = "dept-b";

let db;
let bucket;
const nowSec = () => Math.floor(Date.now() / 1000);
const auth = (uid, authTime = nowSec()) => ({ uid, token: { email: `${uid}@example.test`, name: uid, auth_time: authTime } });
const req = (uid, data, authTime) => ({ auth: uid ? auth(uid, authTime) : undefined, data });
let seq = 0;
const rid = () => `req${Date.now().toString(36)}${(seq += 1)}xx`;

async function expectCode(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const member = (departmentId, uid, roleIds) =>
  db.doc(`departments/${departmentId}/users/${uid}`).set({ uid, status: "active", departmentId, roleIds, role: roleIds[0], email: `${uid}@example.test` });

const FENT = { id: "fent", itemClass: "medication", name: "Fentanyl 100 mcg/2 mL", genericName: "Fentanyl", strength: "100 mcg/2 mL", controlledSchedule: "II", unitOfMeasure: "vial", active: true };
const MIDAZ = { id: "midaz", itemClass: "medication", name: "Midazolam 5 mg/mL", genericName: "Midazolam", strength: "5 mg/mL", controlledSchedule: "IV", unitOfMeasure: "vial", active: true };
const EPI = { id: "epi", itemClass: "medication", name: "Epinephrine 1 mg/mL", genericName: "Epinephrine", controlledSchedule: "", active: true };

const D = (d = A) => ({ departmentId: d });
const call = (fn, uid, data, authTime) => fn(db, req(uid, { ...D(), ...data }, authTime));
const record = (uid, data) => call(cs.record, uid, { requestId: rid(), ...data });
const witness = (uid, pendingId, extra = {}, authTime) => call(cs.witness, uid, { pendingId, decision: "attest", ...extra }, authTime);
const balanceOf = async (containerId, itemId = "fent", lot = "L1", expiration = "2028-01-31") =>
  (await db.doc(`departments/${A}/emsControlledBalances/${logic.balanceId(containerId, itemId, logic.lotKey(lot, expiration))}`).get()).data();
const entries = async (d = A) => (await db.collection(`departments/${d}/emsControlledEntries`).orderBy("seq").get()).docs.map((x) => x.data());
const pendingDoc = async (id) => (await db.doc(`departments/${A}/emsControlledPending/${id}`).get()).data();

async function setup() {
  const { containerId: vault } = await call(cs.saveContainer, "chief-a", { container: { name: "Station 1 safe", type: "vault", stationName: "Station 1" } });
  const { containerId: medic } = await call(cs.saveContainer, "chief-a", { container: { name: "Medic 1 box", type: "unitBox", unitName: "Medic 1" } });
  await record("chief-a", { type: "receive", itemId: "fent", toContainerId: vault, quantity: 10, lot: "L1", expiration: "2028-01-31", supplierName: "Acme Pharma", dea222Number: "222-0001" });
  await record("chief-a", { type: "transfer", itemId: "fent", fromContainerId: vault, toContainerId: medic, quantity: 4 });
  return { vault, medic };
}

before(() => {
  process.env.FIRESTORE_EMULATOR_HOST ||= "127.0.0.1:8080";
  process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= "127.0.0.1:9199";
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT_ID, storageBucket: BUCKET });
  db = admin.firestore();
  bucket = admin.storage().bucket(BUCKET);
});

after(async () => {
  await admin.app().delete();
});

beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: "DELETE" });
  await Promise.all([
    member(A, "chief-a", ["fireChief"]),
    member(A, "officer-a", ["companyOfficer"]),
    member(A, "ff-a", ["firefighter"]),
    member(A, "ff2-a", ["firefighter"]),
    member(A, "viewer-a", ["readOnly"]),
    member(B, "chief-b", ["fireChief"]),
    ...[FENT, MIDAZ, EPI].map((m) => db.doc(`departments/${A}/emsInventoryItems/${m.id}`).set(m)),
  ]);
});

describe("containers and receiving", () => {
  it("managers add containers and receive; Schedule II needs a 222 or CSOS number", async () => {
    const { containerId } = await call(cs.saveContainer, "chief-a", { container: { name: "Safe", type: "vault" } });
    await expectCode(call(cs.saveContainer, "ff-a", { container: { name: "Box", type: "unitBox" } }), "permission-denied");
    await expectCode(record("chief-a", { type: "receive", itemId: "fent", toContainerId: containerId, quantity: 5, lot: "L1", expiration: "2028-01-31", supplierName: "Acme" }), "invalid-argument", /222/);
    await record("chief-a", { type: "receive", itemId: "midaz", toContainerId: containerId, quantity: 5, lot: "M1", expiration: "2028-01-31", supplierName: "Acme" });
    await expectCode(record("ff-a", { type: "receive", itemId: "midaz", toContainerId: containerId, quantity: 5, lot: "M1", expiration: "2028-01-31", supplierName: "Acme" }), "permission-denied", /managers/);
    // Only scheduled medications from the catalog.
    await expectCode(record("chief-a", { type: "receive", itemId: "epi", toContainerId: containerId, quantity: 5, lot: "E1", expiration: "2028-01-31", supplierName: "Acme" }), "failed-precondition", /isn't a scheduled/);
    const [entry] = await entries();
    assert.equal(entry.medication.schedule, "IV");
    assert.equal(entry.lines[0].after, 5);
    const { medications } = await call(cs.listMedications, "ff-a", {});
    assert.deepEqual(medications.map((m) => m.itemId), ["fent", "midaz"]);
  });

  it("a container holding stock can't be taken out of use", async () => {
    const { vault } = await setup();
    await expectCode(call(cs.saveContainer, "chief-a", { container: { id: vault, name: "Station 1 safe", type: "vault", active: false } }), "failed-precondition", /Move or remove/);
  });

  it("the E4 supply ledger still refuses scheduled medications", async () => {
    const { locationId } = await inv.saveLocation(db, req("chief-a", { departmentId: A, location: { name: "Med room", type: "storageArea" } }));
    await expectCode(inv.postTransaction(db, req("chief-a", { departmentId: A, requestId: rid(), type: "receive", itemId: "fent", toLocationId: locationId, quantity: 1, lot: "X", expiration: "2028-01-01" })),
      "failed-precondition", /controlled substance/);
  });
});

describe("hash chain", () => {
  it("every entry links to the one before, and the check passes", async () => {
    await setup();
    const list = await entries();
    assert.deepEqual(list.map((e) => e.seq), [1, 2]);
    assert.equal(list[0].prevHash, logic.GENESIS_HASH);
    assert.equal(list[1].prevHash, list[0].hash);
    const head = (await db.doc(`departments/${A}/emsControlledChain/head`).get()).data();
    assert.equal(head.hash, list[1].hash);
    const result = await call(cs.verifyChain, "viewer-a", {});
    assert.equal(result.ok, true);
    assert.equal(result.count, 2);
    const stored = (await db.doc(`departments/${A}/emsControlledChain/verification`).get()).data();
    assert.equal(stored.ok, true);
  });

  it("detects an entry changed or deleted behind the ledger's back", async () => {
    await setup();
    await record("ff-a", { type: "administration", itemId: "fent", fromContainerId: (await entries())[1].toContainerId, quantity: 1, doseAmount: 100, doseUnit: "mcg", incidentNumber: "26-100" });
    const list = await entries();
    await db.doc(`departments/${A}/emsControlledEntries/${list[1].id}`).update({ quantity: 3 });
    let result = await call(cs.verifyChain, "chief-a", {});
    assert.equal(result.ok, false);
    assert.equal(result.problems[0].seq, 2);
    const audit = (await db.collection(`departments/${A}/emsControlledAuditEvents`).where("action", "==", "controlled.chain.broken").get()).size;
    assert.equal(audit, 1);
    // Put it back, then delete the last entry instead.
    await db.doc(`departments/${A}/emsControlledEntries/${list[1].id}`).update({ quantity: list[1].quantity });
    assert.equal((await call(cs.verifyChain, "chief-a", {})).ok, true);
    await db.doc(`departments/${A}/emsControlledEntries/${list[2].id}`).delete();
    result = await call(cs.verifyChain, "chief-a", {});
    assert.equal(result.ok, false);
    assert.match(result.problems[0].problem, /should end at entry 3/);
  });
});

describe("administration and waste with a witness", () => {
  it("administration without waste posts at once, linked to the patient care report by id and number only", async () => {
    const { medic } = await setup();
    await db.doc(`departments/${A}/pcrs/pcr1`).set({ id: "pcr1", number: "PCR-2026-1", patient: { name: "Jane Doe" }, crewUids: ["ff-a"] });
    const { entryId } = await record("ff-a", { type: "administration", itemId: "fent", fromContainerId: medic, quantity: 1, doseAmount: 100, doseUnit: "mcg", route: "IV", pcrId: "pcr1" });
    const entry = (await db.doc(`departments/${A}/emsControlledEntries/${entryId}`).get()).data();
    assert.equal(entry.details.pcrId, "pcr1");
    assert.equal(entry.details.pcrNumber, "PCR-2026-1");
    assert.equal(JSON.stringify(entry).includes("Jane"), false);
    assert.equal(entry.witness, null);
    assert.equal((await balanceOf(medic)).quantity, 3);
    await expectCode(record("ff-a", { type: "administration", itemId: "fent", fromContainerId: medic, quantity: 1, doseAmount: 100, doseUnit: "mcg" }), "invalid-argument", /patient care report/);
    await expectCode(record("ff-a", { type: "administration", itemId: "fent", fromContainerId: medic, quantity: 1, doseAmount: 100, doseUnit: "mcg", pcrId: "nope" }), "not-found");
  });

  it("administration with waste stays pending, reserves the unit, and posts only when a different member witnesses", async () => {
    const { medic } = await setup();
    const { pendingId } = await record("ff-a", { type: "administration", itemId: "fent", fromContainerId: medic, quantity: 1, doseAmount: 50, doseUnit: "mcg", wasteAmount: 50, incidentNumber: "26-1" });
    assert.equal((await entries()).length, 2);
    let b = await balanceOf(medic);
    assert.deepEqual([b.quantity, b.reserved], [4, 1]);

    await expectCode(witness("ff-a", pendingId), "permission-denied", /can't witness your own/);
    await expectCode(witness("ff2-a", pendingId, {}, nowSec() - 6 * 60), "unauthenticated", /password again/);
    const noAuthTime = { auth: { uid: "ff2-a", token: { email: "ff2-a@example.test", name: "ff2-a" } }, data: { ...D(), pendingId, decision: "attest" } };
    await expectCode(cs.witness(db, noAuthTime), "unauthenticated", /couldn't be checked/);
    await expectCode(witness("viewer-a", pendingId), "permission-denied");
    await expectCode(witness("chief-b", pendingId), "permission-denied");
    assert.equal((await pendingDoc(pendingId)).status, "pending");
    await witness("ff2-a", pendingId);
    assert.equal((await pendingDoc(pendingId)).status, "witnessed");

    b = await balanceOf(medic);
    assert.deepEqual([b.quantity, b.reserved], [3, 0]);
    const list = await entries();
    const entry = list[2];
    assert.equal(entry.type, "administration");
    assert.equal(entry.actor.uid, "ff-a");
    assert.equal(entry.witness.uid, "ff2-a");
    assert.ok(entry.witness.authTime);
    assert.equal(entry.details.wasteAmount, 50);
    assert.equal(entry.details.wasteUnit, "mcg");
    assert.equal(entry.actionAt < entry.at || entry.actionAt === entry.at, true);
    assert.equal((await call(cs.verifyChain, "chief-a", {})).ok, true);
  });

  it("a stale sign-in is refused and the action stays pending", async () => {
    const { medic } = await setup();
    const { pendingId } = await record("ff-a", { type: "waste", itemId: "fent", fromContainerId: medic, quantity: 1, reason: "Vial broke" });
    await expectCode(witness("ff2-a", pendingId, {}, nowSec() - 3600), "unauthenticated");
    assert.equal((await pendingDoc(pendingId)).status, "pending");
    const r = await witness("ff2-a", pendingId);
    assert.ok(r.entryId);
    // Witnessing twice replays for the same witness.
    assert.equal((await witness("ff2-a", pendingId)).replayed, true);
  });

  it("an unwitnessed action expires and its reserved units come back", async () => {
    const { medic } = await setup();
    await call(cs.saveSettings, "chief-a", { settings: { witnessMinutes: 5 } });
    const { pendingId } = await record("ff-a", { type: "waste", itemId: "fent", fromContainerId: medic, quantity: 2, reason: "Drawn up, not given" });
    assert.equal((await balanceOf(medic)).reserved, 2);
    const later = Date.now() + 10 * 60_000;
    await expectCode(cs.witness(db, req("ff2-a", { ...D(), pendingId, decision: "attest" }, Math.floor(later / 1000) - 10), { now: () => later }), "deadline-exceeded");
    assert.equal((await pendingDoc(pendingId)).status, "expired");
    const b = await balanceOf(medic);
    assert.deepEqual([b.quantity, b.reserved], [4, 0]);
    assert.equal((await entries()).length, 2);

    // The scheduled sweep does the same for actions nobody touched.
    const second = await record("ff-a", { type: "waste", itemId: "fent", fromContainerId: medic, quantity: 1, reason: "Dropped" });
    const { expired } = await cs.expireStalePending(db, new Date(later).toISOString());
    assert.equal(expired, 1);
    assert.equal((await pendingDoc(second.pendingId)).status, "expired");
    assert.equal((await balanceOf(medic)).reserved, 0);
  });

  it("reserved units can't be taken by anyone else, and declining or cancelling releases them", async () => {
    const { medic } = await setup();
    const first = await record("ff-a", { type: "waste", itemId: "fent", fromContainerId: medic, quantity: 3, reason: "Contaminated" });
    await expectCode(record("ff2-a", { type: "administration", itemId: "fent", fromContainerId: medic, quantity: 2, doseAmount: 100, doseUnit: "mcg", incidentNumber: "1" }), "failed-precondition", /Only 1 available.*3 held/);
    await expectCode(witness("ff2-a", first.pendingId, { decision: "decline" }), "invalid-argument", /why/);
    await witness("ff2-a", first.pendingId, { decision: "decline", note: "Didn't see it" });
    assert.equal((await pendingDoc(first.pendingId)).status, "declined");
    assert.equal((await balanceOf(medic)).reserved, 0);
    const second = await record("ff-a", { type: "waste", itemId: "fent", fromContainerId: medic, quantity: 1, reason: "Dropped" });
    await expectCode(call(cs.cancelPending, "ff2-a", { pendingId: second.pendingId }), "permission-denied");
    await call(cs.cancelPending, "ff-a", { pendingId: second.pendingId });
    assert.equal((await balanceOf(medic)).reserved, 0);
    await expectCode(witness("ff2-a", second.pendingId), "failed-precondition", /cancelled/);
  });

  it("two people giving the last unit at once: one wins, nothing goes negative", async () => {
    const { vault, medic } = await setup();
    await record("chief-a", { type: "transfer", itemId: "fent", fromContainerId: medic, toContainerId: vault, quantity: 3 });
    const give = (uid) => record(uid, { type: "administration", itemId: "fent", fromContainerId: medic, quantity: 1, doseAmount: 100, doseUnit: "mcg", incidentNumber: "x" });
    const results = await Promise.allSettled([give("ff-a"), give("ff2-a")]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await balanceOf(medic)).quantity, 0);
    assert.equal((await call(cs.verifyChain, "chief-a", {})).ok, true);
  });

  it("a retried request posts once", async () => {
    const { medic } = await setup();
    const requestId = rid();
    const data = { type: "administration", itemId: "fent", fromContainerId: medic, quantity: 1, doseAmount: 100, doseUnit: "mcg", incidentNumber: "x", requestId };
    const one = await call(cs.record, "ff-a", data);
    const two = await call(cs.record, "ff-a", data);
    assert.equal(two.replayed, true);
    assert.equal(one.entryId, two.entryId);
    assert.equal((await balanceOf(medic)).quantity, 3);
    await expectCode(call(cs.record, "ff2-a", data), "already-exists");
  });
});

describe("counts, seals and discrepancies", () => {
  const fentLot = { itemId: "fent", lotKey: logic.lotKey("L1", "2028-01-31") };

  it("a matching count opens nothing; a short count opens a discrepancy when witnessed", async () => {
    const { medic } = await setup();
    const ok = await record("ff-a", { type: "count", containerId: medic, rows: [{ ...fentLot, counted: 4 }] });
    await witness("officer-a", ok.pendingId);
    assert.equal((await db.collection(`departments/${A}/emsControlledDiscrepancies`).get()).size, 0);

    const short = await record("ff-a", { type: "count", containerId: medic, rows: [{ ...fentLot, counted: 3 }] });
    assert.equal((await db.collection(`departments/${A}/emsControlledDiscrepancies`).get()).size, 0);
    const { discrepancyId } = await witness("officer-a", short.pendingId);
    const d = (await db.doc(`departments/${A}/emsControlledDiscrepancies/${discrepancyId}`).get()).data();
    assert.equal(d.status, "open");
    assert.deepEqual(d.rows.map((r) => [r.itemId, r.expected, r.counted, r.difference]), [["fent", 4, 3, -1]]);
    assert.equal(d.foundBy.uid, "ff-a");
    assert.equal(d.witnessedBy.uid, "officer-a");
    // A count changes no stock.
    assert.equal((await balanceOf(medic)).quantity, 4);
    // Every line must be counted.
    await expectCode(record("ff-a", { type: "count", containerId: medic, rows: [] }), "failed-precondition", /Count every line/);

    // Managers investigate and resolve; a confirmed loss can bring the books to the count.
    await expectCode(call(cs.updateDiscrepancy, "ff-a", { discrepancyId, action: "note", note: "x" }), "permission-denied");
    await call(cs.updateDiscrepancy, "chief-a", { discrepancyId, action: "investigate", note: "Checking run sheets" });
    await expectCode(call(cs.updateDiscrepancy, "chief-a", { discrepancyId, action: "resolve", outcome: "theftReported", note: "Missing", adjustBooks: true, requestId: rid() }), "invalid-argument", /106/);
    const { adjustment } = await call(cs.updateDiscrepancy, "chief-a", { discrepancyId, action: "resolve", outcome: "lossConfirmed", note: "Vial unaccounted for", adjustBooks: true, requestId: rid() });
    assert.ok(adjustment.entryId);
    assert.equal((await balanceOf(medic)).quantity, 3);
    const resolved = (await db.doc(`departments/${A}/emsControlledDiscrepancies/${discrepancyId}`).get()).data();
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.resolution.adjustmentEntryId, adjustment.entryId);
    assert.equal(resolved.notes.length, 2);
    assert.equal((await call(cs.verifyChain, "chief-a", {})).ok, true);
  });

  it("a count is refused if stock moved after it was taken", async () => {
    const { vault, medic } = await setup();
    const { pendingId } = await record("ff-a", { type: "count", containerId: medic, rows: [{ ...fentLot, counted: 4 }] });
    await record("chief-a", { type: "transfer", itemId: "fent", fromContainerId: vault, toContainerId: medic, quantity: 1 });
    await expectCode(witness("officer-a", pendingId), "failed-precondition", /changed after the count/);
    assert.equal((await pendingDoc(pendingId)).status, "pending");
  });

  it("stock found that isn't on the books is a discrepancy", async () => {
    const { medic } = await setup();
    const { pendingId } = await record("ff-a", { type: "count", containerId: medic, rows: [{ ...fentLot, counted: 4 }, { itemId: "midaz", lot: "M9", expiration: "2028-02-01", counted: 1 }] });
    const { discrepancyId } = await witness("officer-a", pendingId);
    const d = (await db.doc(`departments/${A}/emsControlledDiscrepancies/${discrepancyId}`).get()).data();
    assert.deepEqual(d.rows.map((r) => [r.itemId, r.difference, r.medicationName]), [["midaz", 1, MIDAZ.name]]);
    await call(cs.updateDiscrepancy, "chief-a", { discrepancyId, action: "resolve", outcome: "foundStock", note: "Left from a transfer", adjustBooks: true, requestId: rid() });
    assert.equal((await balanceOf(medic, "midaz", "M9", "2028-02-01")).quantity, 1);
  });

  it("a new seal needs a witness; moving stock breaks it; a wrong seal number opens a discrepancy", async () => {
    const { vault, medic } = await setup();
    const reseal = await record("ff-a", { type: "seal", containerId: medic, action: "reseal", newSealNumber: "s-1001" });
    let container = (await db.doc(`departments/${A}/emsControlledContainers/${medic}`).get()).data();
    assert.equal(container.seal.status, "none");
    await witness("ff2-a", reseal.pendingId);
    container = (await db.doc(`departments/${A}/emsControlledContainers/${medic}`).get()).data();
    assert.deepEqual([container.seal.number, container.seal.status], ["S-1001", "sealed"]);

    const check = await record("ff-a", { type: "seal", containerId: medic, action: "check", sealNumberSeen: "S-1001" });
    await witness("ff2-a", check.pendingId);
    assert.equal((await db.collection(`departments/${A}/emsControlledDiscrepancies`).get()).size, 0);
    const bad = await record("ff-a", { type: "seal", containerId: medic, action: "check", sealNumberSeen: "S-1002" });
    const { discrepancyId } = await witness("ff2-a", bad.pendingId);
    assert.equal((await db.doc(`departments/${A}/emsControlledDiscrepancies/${discrepancyId}`).get()).data().kind, "seal");

    const { entryId } = await record("ff-a", { type: "transfer", itemId: "fent", fromContainerId: medic, toContainerId: vault, quantity: 1 });
    const entry = (await db.doc(`departments/${A}/emsControlledEntries/${entryId}`).get()).data();
    assert.deepEqual(entry.sealsBroken, [{ containerId: medic, sealNumber: "S-1001" }]);
    container = (await db.doc(`departments/${A}/emsControlledContainers/${medic}`).get()).data();
    assert.equal(container.seal.status, "open");
  });
});

describe("reversals", () => {
  it("a manager reverses an entry once, with a reason; counts and reversals can't be reversed", async () => {
    const { medic } = await setup();
    const { entryId } = await record("ff-a", { type: "administration", itemId: "fent", fromContainerId: medic, quantity: 1, doseAmount: 100, doseUnit: "mcg", incidentNumber: "x" });
    await expectCode(call(cs.reverse, "ff-a", { entryId, reason: "Wrong box", requestId: rid() }), "permission-denied");
    await expectCode(call(cs.reverse, "chief-a", { entryId, reason: "", requestId: rid() }), "invalid-argument");
    const rev = await call(cs.reverse, "chief-a", { entryId, reason: "Recorded on the wrong box", requestId: rid() });
    assert.equal((await balanceOf(medic)).quantity, 4);
    await expectCode(call(cs.reverse, "chief-a", { entryId, reason: "again", requestId: rid() }), "failed-precondition", /already reversed/);
    await expectCode(call(cs.reverse, "chief-a", { entryId: rev.entryId, reason: "undo", requestId: rid() }), "failed-precondition", /can't be reversed/);
    const original = (await db.doc(`departments/${A}/emsControlledEntries/${entryId}`).get()).data();
    assert.equal(original.reversedBy, undefined); // the original is never edited
    assert.equal((await call(cs.verifyChain, "chief-a", {})).ok, true);
  });

  it("a reversal that would leave less than zero is refused", async () => {
    const { vault, medic } = await setup();
    const list = await entries();
    await record("ff-a", { type: "transfer", itemId: "fent", fromContainerId: medic, toContainerId: vault, quantity: 4 });
    await record("ff-a", { type: "administration", itemId: "fent", fromContainerId: vault, quantity: 8, doseAmount: 1, doseUnit: "mcg", incidentNumber: "x" });
    // Reversing the original transfer would take 4 back out of a box holding none.
    await expectCode(call(cs.reverse, "chief-a", { entryId: list[1].id, reason: "test", requestId: rid() }), "failed-precondition", /less than zero/);
  });
});

describe("access", () => {
  it("other departments, members without a permission and plans without the module are refused", async () => {
    const { medic } = await setup();
    // Another department's manager: refused in this department, and this department's ids mean nothing in theirs.
    await expectCode(cs.record(db, req("chief-b", { departmentId: A, requestId: rid(), type: "count", containerId: medic, rows: [] })), "permission-denied");
    await expectCode(cs.record(db, req("chief-b", { departmentId: B, requestId: rid(), type: "count", containerId: medic, rows: [] })), "not-found");
    await expectCode(record("viewer-a", { type: "count", containerId: medic, rows: [] }), "permission-denied");
    await expectCode(cs.verifyChain(db, req(undefined, D())), "unauthenticated");
    await db.doc(`platformEntitlements/${A}`).set({ modules: ["schedule"] });
    await expectCode(call(cs.verifyChain, "chief-a", {}), "permission-denied", /plan/);
  });

  it("the DEA registration number is checked", async () => {
    await expectCode(call(cs.saveSettings, "chief-a", { settings: { deaRegistrationNumber: "AB1234564" } }), "invalid-argument", /DEA/);
    const { settings } = await call(cs.saveSettings, "chief-a", { settings: { registrantName: "Example FD", deaRegistrationNumber: "ab1234563", witnessMinutes: 20 } });
    assert.equal(settings.deaRegistrationNumber, "AB1234563");
    await expectCode(call(cs.saveSettings, "officer-a", { settings: {} }), "permission-denied");
  });
});

describe("attachments", () => {
  it("lists an uploaded DEA form on its entry, only from the entry's folder", async () => {
    await setup();
    const [entry] = await entries();
    const path = `parity/${A}/controlledSubstances/${entry.id}/form222abc.pdf`;
    await bucket.file(path).save(Buffer.from("%PDF-1.4 test"), { contentType: "application/pdf" });
    await expectCode(cs.addAttachment(db, bucket, req("viewer-a", { ...D(), entryId: entry.id, kind: "dea222", path })), "permission-denied");
    const { attachmentId } = await cs.addAttachment(db, bucket, req("chief-a", { ...D(), entryId: entry.id, kind: "dea222", path }));
    const doc = (await db.doc(`departments/${A}/emsControlledAttachments/${attachmentId}`).get()).data();
    assert.equal(doc.entryId, entry.id);
    assert.equal(doc.contentType, "application/pdf");
    await expectCode(cs.addAttachment(db, bucket, req("chief-a", { ...D(), entryId: entry.id, kind: "dea222", path: `parity/${A}/controlledSubstances/other/form222abc.pdf` })), "invalid-argument");
    await expectCode(cs.addAttachment(db, bucket, req("chief-a", { ...D(), entryId: entry.id, kind: "dea222", path })), "already-exists");
  });
});
