/**
 * Today's EMS crew and unit on this device (FORGE FIELD's EMS card, "Crew and unit"): the unit, crew members and
 * monitor picked from the department's lists (src/lib/pcr/crewUnitLists.js). New patient care reports start with
 * them filled in. Kept in IndexedDB per department for SHIFT_HOURS; only list ids are stored, never patient data.
 */
import { kvGet, kvSet } from "./fieldDb.js";
import { isShiftActive, newShift } from "../lib/pcr/crewUnitLists.js";

const key = (departmentId) => `emsShift:${departmentId}`;

/** The saved shift, or null when there is none or it has run out. */
export async function loadEmsShift(departmentId) {
  const shift = await kvGet(key(departmentId)).catch(() => null);
  return isShiftActive(shift) ? shift : null;
}

/** Save picks ({ unitId, crewIds, deviceId }); returns the saved shift. */
export async function saveEmsShift(departmentId, picks) {
  const shift = newShift(picks);
  await kvSet(key(departmentId), shift);
  return shift;
}

export async function clearEmsShift(departmentId) {
  await kvSet(key(departmentId), null);
}
