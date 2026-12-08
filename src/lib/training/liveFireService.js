/**
 * Firestore access for Live Fire Training (burn plans and acquired structures).
 *
 *   departments/{departmentId}/trainingLiveFireStructures/{structureId}
 *   departments/{departmentId}/trainingLiveFireBurns/{burnId}
 *
 * Status changes run in transactions against the stored document, re-check the
 * pure rules in liveFire.js, append to the document's history and write an audit
 * entry. firestore.rules enforces the same separation of duties server-side.
 */
import { doc, runTransaction } from "firebase/firestore";
import { getFirestoreDb } from "../firebaseClient.js";
import { writeAuditLog } from "../auditService.js";
import { uniqueRecordId } from "../recordIds.js";
import { clean, TRAINING_COLLECTIONS as C } from "./trainingService.js";
import { BURN_SERVER_FIELDS, BURN_TRANSITIONS, canBurnTransition, configStamp, planContentChanged, structureMoveProblems, STRUCTURE_STATUSES } from "./liveFire.js";

const nowIso = () => new Date().toISOString();
const STRUCTURE_SERVER_FIELDS = ["readyAt", "readyBy", "readyByName", "burnedAt", "burnId"];

function db() {
  const d = getFirestoreDb();
  if (!d) throw new Error("The database isn't available. Check your connection and try again.");
  return d;
}

const ref = (departmentId, name, id) => doc(db(), "departments", departmentId, name, id);

function audit(departmentId, actor, action, recordId, summary) {
  return writeAuditLog(departmentId, {
    action, module: "Training", recordId, summary, actorUid: actor?.uid || "system", actorName: actor?.name || "System",
  }).catch((error) => console.warn("Live fire audit write failed", error));
}

const entry = (actor, action, note = "", extra = {}) => clean({ action, by: actor.uid, byName: actor.name || "", at: nowIso(), note: note || undefined, ...extra });

// ---------------------------------------------------------------- structures

export async function saveStructure(departmentId, structure, actor) {
  const id = structure.id || uniqueRecordId("ACQ");
  const r = ref(departmentId, C.liveFireStructures, id);
  const saved = await runTransaction(db(), async (tx) => {
    const snap = await tx.get(r);
    const existing = snap.exists() ? snap.data() : null;
    if (existing?.status === "closed") throw new Error("This structure has been closed out and can't be edited.");
    const kept = Object.fromEntries(STRUCTURE_SERVER_FIELDS.filter((k) => existing && existing[k] !== undefined).map((k) => [k, existing[k]]));
    const payload = clean({
      ...Object.fromEntries(Object.entries(structure).filter(([k]) => !STRUCTURE_SERVER_FIELDS.includes(k))),
      ...kept,
      id,
      status: existing?.status || "prospect",
      createdAt: existing?.createdAt || nowIso(),
      createdBy: existing?.createdBy || actor.uid,
      createdByName: existing?.createdByName || actor.name || "",
      updatedAt: nowIso(),
      updatedBy: actor.uid,
      history: existing?.history || [entry(actor, "created")],
    });
    tx.set(r, payload);
    return payload;
  });
  audit(departmentId, actor, structure.id ? "update" : "create", id, `${structure.id ? "Updated" : "Added"} acquired structure ${saved.name || saved.address || id}`);
  return saved;
}

export async function moveStructure(departmentId, structureId, next, actor, config, note = "") {
  const r = ref(departmentId, C.liveFireStructures, structureId);
  const saved = await runTransaction(db(), async (tx) => {
    const snap = await tx.get(r);
    if (!snap.exists()) throw new Error("That structure no longer exists.");
    const current = snap.data();
    const problems = structureMoveProblems(current, next, config);
    if (problems.length) throw new Error(problems.join(" "));
    if (next === "withdrawn" && !String(note).trim()) throw new Error("Give a reason for withdrawing the structure.");
    const patch = { status: next, updatedAt: nowIso(), updatedBy: actor.uid, history: [...(current.history || []), entry(actor, `status:${next}`, note)] };
    if (next === "ready") Object.assign(patch, { readyAt: nowIso(), readyBy: actor.uid, readyByName: actor.name || "" });
    tx.update(r, clean(patch));
    return { ...current, ...patch };
  });
  audit(departmentId, actor, "update", structureId, `Acquired structure ${saved.name || structureId} → ${STRUCTURE_STATUSES[next].label}`);
  return saved;
}

// ---------------------------------------------------------------- burns

/**
 * Save a burn plan. Editing anything beyond the day-of fields on an approved plan
 * sends it back to planning so the go/no-go is approved again.
 */
export async function saveBurn(departmentId, burn, actor) {
  const id = burn.id || uniqueRecordId("BURN");
  const r = ref(departmentId, C.liveFireBurns, id);
  let reverted = false;
  const saved = await runTransaction(db(), async (tx) => {
    const snap = await tx.get(r);
    const existing = snap.exists() ? snap.data() : null;
    const status = existing?.status || "planning";
    if (["closed", "cancelled"].includes(status)) throw new Error(`This burn is ${status} and can't be edited.`);
    const history = existing?.history || [entry(actor, "created")];
    let next = status;
    let approval = {};
    if (status === "approved" && planContentChanged(existing, burn)) {
      next = "planning";
      reverted = true;
      approval = { approvedBy: "", approvedByName: "", approvedAt: "" };
      history.push(entry(actor, "approval-cleared", "Plan changed after approval; re-approval needed."));
    }
    // Workflow stamps come from the stored document, never from the form (it may be stale).
    const kept = Object.fromEntries(BURN_SERVER_FIELDS.filter((k) => existing && existing[k] !== undefined).map((k) => [k, existing[k]]));
    const form = Object.fromEntries(Object.entries(burn).filter(([k]) => !BURN_SERVER_FIELDS.includes(k)));
    const payload = clean({
      ...form,
      ...kept,
      ...approval,
      id,
      status: next,
      participantIds: (burn.participants || []).map((p) => String(p.personId || "")).filter(Boolean),
      createdAt: existing?.createdAt || nowIso(),
      createdBy: existing?.createdBy || actor.uid,
      createdByName: existing?.createdByName || actor.name || "",
      updatedAt: nowIso(),
      updatedBy: actor.uid,
      history,
    });
    tx.set(r, payload);
    return payload;
  });
  audit(departmentId, actor, burn.id ? "update" : "create", id, `${burn.id ? "Updated" : "Created"} burn plan ${saved.title || id}${reverted ? " (approval cleared)" : ""}`);
  return { saved, reverted };
}

/** Run a burn workflow action; closing an acquired-structure burn marks the structure burned. */
export async function transitionBurn(departmentId, burnId, action, actor, { config, reason = "" } = {}) {
  const t = BURN_TRANSITIONS[action];
  const r = ref(departmentId, C.liveFireBurns, burnId);
  const saved = await runTransaction(db(), async (tx) => {
    const snap = await tx.get(r);
    if (!snap.exists()) throw new Error("That burn plan no longer exists.");
    const burn = snap.data();
    let structure = null; let sRef = null;
    if (burn.siteType === "acquired" && burn.structureId) {
      sRef = ref(departmentId, C.liveFireStructures, burn.structureId);
      const sSnap = await tx.get(sRef);
      structure = sSnap.exists() ? sSnap.data() : null;
    }
    const check = canBurnTransition(burn, action, actor, { structure, config, reason });
    if (!check.ok) throw new Error(check.reason);
    const at = nowIso();
    const patch = { status: t.to, updatedAt: at, updatedBy: actor.uid, history: [...(burn.history || []), entry(actor, action, reason)] };
    if (action === "approve") Object.assign(patch, { approvedBy: actor.uid, approvedByName: actor.name || "", approvedAt: at, ...configStamp(config) });
    if (action === "revoke") Object.assign(patch, { approvedBy: "", approvedByName: "", approvedAt: "" });
    if (action === "start") Object.assign(patch, { startedAt: at, startedBy: actor.uid });
    if (action === "stop") Object.assign(patch, { endedAt: at, endedBy: actor.uid });
    if (action === "close") Object.assign(patch, { closedBy: actor.uid, closedByName: actor.name || "", closedAt: at });
    if (action === "cancel") Object.assign(patch, { cancelReason: reason });
    tx.update(r, clean(patch));
    if (action === "close" && structure && sRef && structure.status === "ready") {
      tx.update(sRef, clean({
        status: "burned", burnedAt: at, burnId, updatedAt: at, updatedBy: actor.uid,
        history: [...(structure.history || []), entry(actor, "status:burned", `Burn ${burn.title || burnId} closed out.`)],
      }));
    }
    return { ...burn, ...patch };
  });
  audit(departmentId, actor, "update", burnId, `Burn ${saved.title || burnId}: ${t.label}`);
  return saved;
}

/** Remember the training record created from a burn (allowed after close). */
export async function linkTrainingRecord(departmentId, burnId, recordId, actor) {
  const r = ref(departmentId, C.liveFireBurns, burnId);
  await runTransaction(db(), async (tx) => {
    const snap = await tx.get(r);
    if (!snap.exists()) throw new Error("That burn plan no longer exists.");
    const burn = snap.data();
    tx.update(r, { trainingRecordId: recordId, updatedAt: nowIso(), updatedBy: actor.uid, history: [...(burn.history || []), entry(actor, "record-linked", recordId)] });
  });
  audit(departmentId, actor, "update", burnId, `Linked training record ${recordId} to burn ${burnId}`);
}

/** Save the department's live fire rules (trainingSettings/main.liveFire). Configuration managers only. */
export async function saveLiveFireConfig(departmentId, serialized, actor) {
  const r = ref(departmentId, C.settings, "main");
  await runTransaction(db(), async (tx) => {
    const snap = await tx.get(r);
    const currentVersion = Number(snap.exists() ? snap.data()?.liveFire?.version : 0) || 0;
    if (currentVersion >= Number(serialized.version)) throw new Error("Someone else saved the live fire rules while you were editing. Reload and make your changes again.");
    tx.set(r, clean({ id: "main", liveFire: serialized, updatedAt: nowIso(), updatedBy: actor.uid }), { merge: true });
  });
  audit(departmentId, actor, "update", "liveFire", `Live fire rules saved (version ${serialized.version})`);
}
