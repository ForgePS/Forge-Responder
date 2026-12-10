/**
 * SCBA (NFPA 1850, 2025 edition, formerly NFPA 1852): annual flow tests, cylinder
 * hydrostatic tests, member facepiece fit tests and pack seat assignments.
 *
 *   scbaTests/{testId}       flow tests (packs) and hydrostatic tests (cylinders); the item's
 *                            history event and last-tested date are written with each one
 *   scbaFitTests/{testId}    facepiece fit tests per member, with the next due date
 *
 * Packs, cylinders and facepieces are items in ppeItems (categories scba_pack,
 * scba_cylinder, scba_facepiece). A pack's seat is { fleetAssetId, unitDesignation, seat }
 * on the item, with seatKey keeping one pack per seat.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const logic = require("./logic");
const { SERVICE, MANAGE, paths, resolveCaller, audit, readSettings, optionalDate, applyItemAction } = require("./shared");
const { resolvePerson } = require("./gear");

const { text, nowIso, cleanDocId, cleanRequestId } = common;

function testDate(value) {
  const on = optionalDate(value, "Test date") || logic.isoDate();
  if (on > logic.isoDate()) throw new HttpsError("invalid-argument", "The test date can't be in the future.");
  return on;
}

function cleanResult(value) {
  const result = text(value, 10);
  if (!["pass", "fail"].includes(result)) throw new HttpsError("invalid-argument", "Choose pass or fail.");
  return result;
}

const optionalNumber = (value, label, max = 100000) => {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) throw new HttpsError("invalid-argument", `${label} must be a number from 0 to ${max}.`);
  return n;
};

/** Annual flow test (posi-check) of a pack. A failure takes the pack out of service. */
async function recordFlowTest(db, request) {
  const caller = await resolveCaller(db, request, SERVICE);
  const requestId = cleanRequestId(request.data?.requestId);
  const testedOn = testDate(request.data?.testedOn);
  const result = cleanResult(request.data?.result);
  const notes = text(request.data?.notes, 2000);
  if (result === "fail" && !notes) throw new HttpsError("invalid-argument", "Say what failed.");
  const fields = {
    testEquipment: text(request.data?.testEquipment, 120),
    technician: text(request.data?.technician, 120),
    technicianCertification: text(request.data?.technicianCertification, 120),
    readings: {
      staticPressure: optionalNumber(request.data?.readings?.staticPressure, "Static pressure"),
      lowAirAlarm: optionalNumber(request.data?.readings?.lowAirAlarm, "Low air alarm"),
      highPressureLeak: optionalNumber(request.data?.readings?.highPressureLeak, "High pressure leak"),
      exhalationResistance: optionalNumber(request.data?.readings?.exhalationResistance, "Exhalation resistance"),
    },
  };
  const d = caller.departmentId;
  return applyItemAction(db, caller, request, async (item, at, tx) => {
    if (item.category !== "scba_pack") throw new HttpsError("failed-precondition", "Flow tests are recorded on SCBA packs.");
    if (item.status === "retired") throw new HttpsError("failed-precondition", "Retired packs can't be tested.");
    const last = { ...(item.last || {}) };
    if (result === "pass" && (!last.flowTest || testedOn > last.flowTest)) last.flowTest = testedOn;
    const update = { last };
    if (result === "fail") {
      Object.assign(update, { status: item.status === "contaminated" ? "contaminated" : "out_for_service", statusSince: at, statusReason: `Failed flow test: ${notes}`, openProblem: { kind: "failed_flow_test", description: notes, at: testedOn } });
    }
    const testRef = db.doc(`${paths.scbaTests(d)}/FT-${requestId}`);
    tx.create(testRef, {
      id: testRef.id, kind: "flow", itemId: item.id, itemNumber: item.itemNumber || "", serialNumber: item.serialNumber || "",
      testedOn, result, notes, ...fields, createdAt: at, createdBy: caller.uid, createdByName: caller.name,
    });
    return {
      update,
      event: { type: "flow_test", details: { result, notes, performedOn: testedOn, testId: testRef.id, ...fields } },
      summary: `flow test ${result === "pass" ? "passed" : "failed"} on ${testedOn}${notes ? `: ${notes}` : ""}`,
      extra: { testId: testRef.id },
    };
  });
}

/** Hydrostatic test of a cylinder. A failed cylinder is condemned: it is retired. */
async function recordHydroTest(db, request) {
  const caller = await resolveCaller(db, request, SERVICE);
  const requestId = cleanRequestId(request.data?.requestId);
  const testedOn = testDate(request.data?.testedOn);
  const result = cleanResult(request.data?.result);
  const notes = text(request.data?.notes, 2000);
  if (result === "fail" && !notes) throw new HttpsError("invalid-argument", "Say why it failed.");
  const fields = {
    retesterId: text(request.data?.retesterId, 40),
    facility: text(request.data?.facility, 120),
    testPressure: optionalNumber(request.data?.testPressure, "Test pressure", 20000),
    permanentExpansion: optionalNumber(request.data?.permanentExpansion, "Permanent expansion", 100),
  };
  const d = caller.departmentId;
  return applyItemAction(db, caller, request, async (item, at, tx) => {
    if (item.category !== "scba_cylinder") throw new HttpsError("failed-precondition", "Hydrostatic tests are recorded on SCBA cylinders.");
    if (item.status === "retired") throw new HttpsError("failed-precondition", "Retired cylinders can't be tested.");
    const last = { ...(item.last || {}) };
    if (result === "pass" && (!last.hydroTest || testedOn > last.hydroTest)) last.hydroTest = testedOn;
    const update = { last };
    if (result === "fail") {
      const reason = `Failed hydrostatic test on ${testedOn}: ${notes}`;
      Object.assign(update, { status: "retired", statusSince: at, statusReason: reason, retiredAt: at, retirementReason: reason, seat: null, seatKey: "" });
    }
    const testRef = db.doc(`${paths.scbaTests(d)}/HT-${requestId}`);
    tx.create(testRef, {
      id: testRef.id, kind: "hydro", itemId: item.id, itemNumber: item.itemNumber || "", serialNumber: item.serialNumber || "",
      cylinderType: item.cylinderType || "", testedOn, result, notes, ...fields, createdAt: at, createdBy: caller.uid, createdByName: caller.name,
    });
    return {
      update,
      event: { type: result === "fail" ? "retired" : "hydro_test", details: { result, notes, performedOn: testedOn, testId: testRef.id, ...fields, reason: result === "fail" ? notes : "" } },
      summary: `hydrostatic test ${result === "pass" ? "passed" : "failed; cylinder condemned and retired"} on ${testedOn}${notes ? `: ${notes}` : ""}`,
      extra: { testId: testRef.id },
    };
  });
}

/** A member's facepiece fit test. The test id comes from the request id, so a retry records it once. */
async function recordFitTest(db, request) {
  const caller = await resolveCaller(db, request, SERVICE);
  const requestId = cleanRequestId(request.data?.requestId);
  const input = request.data?.test || {};
  const person = await resolvePerson(db, caller.departmentId, input.personId);
  const testedOn = testDate(input.testedOn);
  const result = cleanResult(input.result);
  const method = text(input.method, 20);
  if (!["quantitative", "qualitative"].includes(method)) throw new HttpsError("invalid-argument", "Choose quantitative or qualitative.");
  const fitFactor = method === "quantitative" ? optionalNumber(input.fitFactor, "Fit factor", 100000) : null;
  if (method === "quantitative" && fitFactor === null) throw new HttpsError("invalid-argument", "Give the fit factor.");
  const d = caller.departmentId;
  const ref = db.doc(`${paths.fitTests(d)}/FIT-${requestId}`);
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) {
      if (existing.data().createdBy !== caller.uid) throw new HttpsError("already-exists", "That request id was already used for something else.");
      return { testId: ref.id, nextDue: existing.data().nextDue, replayed: true };
    }
    const settings = await readSettings(db, d, tx);
    let facepiece = { itemId: "", itemNumber: "", make: text(input.make, 80), model: text(input.model, 80), size: text(input.size, 20) };
    if (input.facepieceItemId) {
      const itemId = cleanDocId(input.facepieceItemId, "Facepiece");
      const snap = await tx.get(db.doc(`${paths.items(d)}/${itemId}`));
      if (!snap.exists || snap.data().category !== "scba_facepiece") throw new HttpsError("not-found", "That facepiece wasn't found.");
      const f = snap.data();
      facepiece = { itemId, itemNumber: f.itemNumber || "", make: facepiece.make || f.manufacturer || "", model: facepiece.model || f.model || "", size: facepiece.size || f.size || "" };
    }
    const at = nowIso();
    const test = {
      id: ref.id, ...person, testedOn, result, method, protocol: text(input.protocol, 80), fitFactor, facepiece,
      tester: text(input.tester, 120), notes: text(input.notes, 1000),
      createdAt: at, createdBy: caller.uid, createdByName: caller.name,
    };
    test.nextDue = logic.fitTestDue(test, settings);
    tx.create(ref, test);
    audit(db, tx, caller, {
      action: "scba.fitTest.recorded", recordType: "scbaFitTest", recordId: ref.id,
      summary: `Fit test for ${person.personName} ${result === "pass" ? "passed" : "failed"} on ${testedOn} (${method}${fitFactor !== null ? `, fit factor ${fitFactor}` : ""})${test.nextDue ? `; next due ${test.nextDue}` : ""}`,
    });
    return { testId: ref.id, nextDue: test.nextDue, replayed: false };
  });
}

/** Put a pack on an apparatus seat, or take it off (no fleetAssetId). One pack per seat. */
async function assignSeat(db, request) {
  const caller = await resolveCaller(db, request, MANAGE);
  const d = caller.departmentId;
  const fleetAssetId = request.data?.fleetAssetId ? cleanDocId(request.data.fleetAssetId, "Apparatus") : "";
  const seat = text(request.data?.seat, 40);
  if (fleetAssetId && !seat) throw new HttpsError("invalid-argument", "Name the seat (for example Officer, Driver, Seat 3).");
  const key = logic.seatKey(fleetAssetId, seat);
  return applyItemAction(db, caller, request, async (item, at, tx) => {
    if (item.category !== "scba_pack") throw new HttpsError("failed-precondition", "Only SCBA packs go on seats.");
    if (fleetAssetId && item.status === "retired") throw new HttpsError("failed-precondition", "Retired packs can't go on a seat.");
    if ((item.seatKey || "") === key) throw new HttpsError("failed-precondition", key ? "It's already on that seat." : "It isn't on a seat.");
    let next = null;
    if (fleetAssetId) {
      const [asset, clash] = await Promise.all([
        tx.get(db.doc(`${paths.fleetAssets(d)}/${fleetAssetId}`)),
        tx.get(db.collection(paths.items(d)).where("seatKey", "==", key).limit(2)),
      ]);
      if (!asset.exists) throw new HttpsError("not-found", "That apparatus isn't in Fleet.");
      const other = clash.docs.find((doc) => doc.id !== item.id);
      if (other) throw new HttpsError("already-exists", `Pack ${other.data().itemNumber || other.id} is already on that seat. Take it off first.`);
      const a = asset.data();
      next = { fleetAssetId, unitDesignation: text(a.unitDesignation || a.fleetNumber || a.name || fleetAssetId, 60), seat };
    }
    const from = item.seat || null;
    const describe = (s) => (s ? `${s.unitDesignation} ${s.seat}` : "no seat");
    return {
      update: { seat: next, seatKey: key },
      event: { type: "seat_assigned", details: { from, to: next } },
      summary: `${describe(from)} → ${describe(next)}`,
    };
  });
}

module.exports = {
  recordFlowTest,
  recordHydroTest,
  recordFitTest,
  assignSeat,
};
