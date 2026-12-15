/**
 * Deleted hydrants. A hydrant can come from a file shipped with the app as well
 * as the database, so deleting one (functions/lib/recordDeletion.js) leaves its
 * document as a marker with deleted: true. Every hydrant list drops those, and
 * any hydrant from another source that matches one.
 */
export function isDeletedHydrant(hydrant) {
  return hydrant?.deleted === true;
}

function keysOf(hydrant = {}) {
  return [
    hydrant.location_id && `loc:${hydrant.location_id}`,
    hydrant.hydrant_id && `hyd:${hydrant.hydrant_id}`,
    hydrant.official_hydrant_id && `off:${hydrant.official_hydrant_id}`,
  ].filter(Boolean);
}

/** The identifying keys of the deleted hydrants among these records. */
export function deletedHydrantKeys(records = []) {
  return new Set(records.filter(isDeletedHydrant).flatMap(keysOf));
}

/** Whether a hydrant matches one of the deleted keys. */
export function matchesDeletedHydrant(hydrant, keys) {
  return Boolean(keys?.size) && keysOf(hydrant).some((key) => keys.has(key));
}

/**
 * The hydrants to show: drops deleted markers, and hydrants from any source
 * that match a marker found in `tenantRecords` (the department's database records).
 */
export function withoutDeletedHydrants(list = [], tenantRecords = list) {
  const keys = deletedHydrantKeys(tenantRecords);
  return list.filter((hydrant) => !isDeletedHydrant(hydrant) && !matchesDeletedHydrant(hydrant, keys));
}
