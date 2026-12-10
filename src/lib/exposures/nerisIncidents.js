/**
 * Recent NERIS reports to link an exposure to, for members who can read NERIS reports.
 * Others type the incident number; the server links it to the report when it matches.
 */
import { getFirestoreDb } from "../firebaseClient.js";
import { readTenantList } from "../tenantListStore.js";
import { incidentOptions } from "./exposureLogic.js";

export const NERIS_LIST_KEY = "hlfd-rms-neris-fire-reports";

export async function loadIncidentOptions(departmentId) {
  const db = getFirestoreDb();
  if (!db || !departmentId) return [];
  const list = await readTenantList(db, departmentId, NERIS_LIST_KEY);
  return incidentOptions(list.items);
}
