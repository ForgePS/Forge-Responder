/**
 * Creating an inspection in the Inspections module for a permit's required inspection
 * or a plan review's acceptance inspection.
 *
 * The app creates inspections from the browser (src/lib/inspections/inspectionWorkflow.js
 * createInspection). This writes the same shape with the Admin SDK, inside the caller's
 * transaction, so the permit or submittal and its inspection are saved together:
 *   - the number comes from the same shared counter (counters/inspection-YYYY) and the
 *     department's numbering settings (inspectionSettings/main.numbering), stepping past
 *     any number already on a record;
 *   - the checklist is the type's published template version, or the template's
 *     working sections (the platform default form for untouched starter templates is
 *     resolved by the browser only; such inspections get the starter checklist);
 *   - the status is "draft" (or "scheduled" with a date), unassigned, so it shows in the
 *     work queue for a scheduler to assign;
 *   - source "permit" / "planReview" and the permit or submittal id link it back.
 * Occupancy details are filled into the answers by the inspection screen while it is open
 * (answersWithOccupancy), the same as for inspections created before prefill existed.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { text, nowIso } = require("../common");
const logic = require("./logic");

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function numberingFormat(settings, year) {
  const numbering = settings?.numbering || {};
  const padding = Number(numbering.sequencePadding);
  return {
    prefix: text(numbering.prefix, 20) || "INS",
    separator: numbering.separator ?? "-",
    padding: Number.isFinite(padding) && padding > 0 ? Math.min(padding, 8) : 4,
    year,
  };
}

const yearHead = (f) => `${f.prefix}${f.separator}${f.year}${f.separator}`;
const formatInspectionNumber = (f, seq) => `${yearHead(f)}${String(seq).padStart(f.padding, "0")}`;
function parseSequence(number, f) {
  const match = new RegExp(`^${escapeRegExp(yearHead(f))}(\\d+)`).exec(String(number || ""));
  return match ? Number(match[1]) : 0;
}

function emptyAnswers(snapshot) {
  const answers = {};
  for (const section of Array.isArray(snapshot?.sections) ? snapshot.sections : []) {
    for (const field of section.fields || []) if (field?.key) answers[field.key] = "";
  }
  return answers;
}

async function readTypeAndChecklist(tx, db, d, inspectionTypeId) {
  const typeSnap = await tx.get(db.doc(`${d}/inspectionTypes/${inspectionTypeId}`));
  if (!typeSnap.exists) throw new HttpsError("failed-precondition", "That inspection type no longer exists. Update the required inspections.");
  const type = { id: typeSnap.id, ...typeSnap.data() };

  // The type's template: its default, or the first template for the type.
  let template = null;
  if (type.defaultTemplateId) {
    const snap = await tx.get(db.doc(`${d}/inspectionTemplates/${type.defaultTemplateId}`));
    if (snap.exists) template = { id: snap.id, ...snap.data() };
  }
  if (!template) {
    const snap = await tx.get(db.collection(`${d}/inspectionTemplates`).where("inspectionTypeId", "==", type.id).limit(1));
    if (!snap.empty) template = { id: snap.docs[0].id, ...snap.docs[0].data() };
  }
  let templateSnapshot = null;
  let templateVersionId = "";
  if (template?.publishedVersionId) {
    const snap = await tx.get(db.doc(`${d}/inspectionTemplateVersions/${template.publishedVersionId}`));
    if (snap.exists && snap.data().snapshot) {
      templateSnapshot = snap.data().snapshot;
      templateVersionId = snap.id;
    }
  }
  if (!templateSnapshot && template) {
    templateSnapshot = {
      name: template.name || "",
      description: template.description || "",
      inspectionTypeId: template.inspectionTypeId || type.id,
      remarksOnFail: Boolean(template.remarksOnFail),
      sections: Array.isArray(template.sections) ? template.sections : [],
    };
  }
  return { type, template, templateSnapshot, templateVersionId };
}

/**
 * Read everything new inspections of these types need, inside the transaction, before
 * any write in it. Returns plans (one per type, numbered in order) for writeInspections().
 */
async function prepareInspections(tx, db, departmentId, { inspectionTypeIds, occupancyId, year }) {
  const d = `departments/${departmentId}`;
  if (!occupancyId) throw new HttpsError("failed-precondition", "Link an occupancy from the Occupancies list first. Inspections are done at an occupancy.");
  const [occSnap, settingsSnap] = await Promise.all([
    tx.get(db.doc(`${d}/occupancies/${occupancyId}`)),
    tx.get(db.doc(`${d}/inspectionSettings/main`)),
  ]);
  if (!occSnap.exists) throw new HttpsError("failed-precondition", "The linked occupancy no longer exists. Link one from the Occupancies list.");
  const occupancy = { id: occSnap.id, ...occSnap.data() };
  const checklists = [];
  for (const typeId of inspectionTypeIds) checklists.push(await readTypeAndChecklist(tx, db, d, typeId));

  // Numbers: the shared counter, never below the highest number already used this year.
  const format = numberingFormat(settingsSnap.exists ? settingsSnap.data() : null, year);
  const counterRef = db.doc(`${d}/counters/inspection-${year}`);
  const counterSnap = await tx.get(counterRef);
  const head = yearHead(format);
  const highestSnap = await tx.get(db.collection(`${d}/inspections`)
    .where("inspectionNumber", ">=", head).where("inspectionNumber", "<", `${head}\uf8ff`)
    .orderBy("inspectionNumber", "desc").limit(1));
  const floor = highestSnap.empty ? 0 : parseSequence(highestSnap.docs[0].data().inspectionNumber, format);
  const stored = Number(counterSnap.data()?.value);
  let sequence = Math.max(Number.isInteger(stored) && stored > 0 ? stored : 0, floor);
  const plans = [];
  for (const checklist of checklists) {
    sequence += 1;
    // Step past a number already on a record (records numbered offline).
    for (let i = 0; i < 5; i += 1) {
      const taken = await tx.get(db.collection(`${d}/inspections`).where("inspectionNumber", "==", formatInspectionNumber(format, sequence)).limit(1));
      if (taken.empty) break;
      sequence += 1;
    }
    plans.push({ ...checklist, occupancy, format, sequence, counterRef });
  }
  return plans;
}

/**
 * Write one inspection planned by prepareInspections() (writeInspections moves the counter).
 * `link` = { source: "permit" | "planReview", permitId?, permitNumber?, planReviewId?, submittalNumber?, note }.
 */
function writeInspection(tx, db, departmentId, caller, plan, { link, scheduledStart = "", dueAt = "", idSuffix }) {
  const { type, occupancy, template, templateSnapshot, templateVersionId, format, sequence } = plan;
  const stamp = nowIso();
  const id = `INS-${text(idSuffix, 60).toUpperCase()}`;
  if (!/^INS-[A-Za-z0-9-]{3,60}$/.test(id)) throw new HttpsError("invalid-argument", "Invalid inspection id.");
  const inspectionNumber = formatInspectionNumber(format, sequence);
  const status = scheduledStart ? "scheduled" : "draft";
  const fee = Number.isFinite(Number(type.feeAmount)) ? Number(type.feeAmount) : 0;
  const record = {
    id,
    departmentId,
    inspectionNumber,
    inspectionTypeId: type.id,
    inspectionTypeSnapshot: { id: type.id, label: type.name || "Inspection", version: type.version || 1, category: type.category || "General", publishedAt: stamp },
    templateId: template?.id || "",
    templateVersionId,
    templateSnapshot,
    occupancyId: occupancy.id,
    occupancyName: occupancy.name || "",
    address: occupancy.address || "",
    occupancySnapshot: {
      id: occupancy.id,
      name: occupancy.name || "",
      address: occupancy.address || "",
      city: occupancy.city || "",
      state: occupancy.state || "",
      zip: occupancy.zip || "",
      occupancyType: occupancy.occupancyType || occupancy.type || "",
      hazard: occupancy.hazard || occupancy.riskLevel || "",
      primaryContactName: occupancy.primaryContactName || "",
      primaryContactPhone: occupancy.primaryContactPhone || "",
      primaryContactEmail: occupancy.primaryContactEmail || "",
      contacts: (Array.isArray(occupancy.contacts) ? occupancy.contacts : []).map((c) => ({
        name: c?.name || "", role: c?.role || "", phone: c?.phone || "", email: c?.email || "", isPrimary: Boolean(c?.isPrimary),
      })),
    },
    status,
    workflowStage: status,
    priority: "normal",
    riskLevel: occupancy.hazard || occupancy.riskLevel || "",
    assignedInspectorIds: [],
    assignedInspectorNames: [],
    supervisorId: "",
    scheduledStart,
    scheduledEnd: "",
    dueAt: dueAt || scheduledStart,
    startedAt: "",
    completedAt: "",
    approvedAt: "",
    result: "",
    summary: "",
    internalNotes: text(link.note, 1000),
    answers: emptyAnswers(templateSnapshot),
    openViolationCount: 0,
    totalViolationCount: 0,
    reinspectionRequired: false,
    nextReinspectionAt: "",
    attachments: [],
    emailDeliveries: [],
    lastEmailedAt: "",
    feeTotal: fee,
    balanceDue: fee,
    recordVersion: 1,
    lockedAt: "",
    historicalSnapshot: null,
    createdAt: stamp,
    updatedAt: stamp,
    createdBy: caller.name,
    updatedBy: caller.name,
    completedBy: "",
    approvedBy: "",
    source: link.source,
    ...(link.permitId ? { permitId: link.permitId, permitNumber: link.permitNumber || "" } : {}),
    ...(link.planReviewId ? { planReviewId: link.planReviewId, submittalNumber: link.submittalNumber || "" } : {}),
  };
  const ref = db.doc(`departments/${departmentId}/inspections/${id}`);
  tx.create(ref, record);
  // The inspections module's own audit stream, as the app writes it.
  const auditId = `IAE-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  tx.create(db.doc(`departments/${departmentId}/inspectionAuditEvents/${auditId}`), {
    id: auditId,
    action: "create",
    recordType: "inspection",
    recordId: id,
    summary: `Created inspection ${inspectionNumber} for ${occupancy.name || "occupancy"} (${link.source === "permit" ? `permit ${link.permitNumber || link.permitId}` : `plan review ${link.submittalNumber || link.planReviewId}`})`,
    actorUid: caller.uid,
    actorName: caller.name,
    before: null,
    after: { status },
    created_at: stamp,
    createdAt: stamp,
    updatedAt: stamp,
  });
  return {
    inspectionId: id,
    inspectionNumber,
    inspectionTypeId: type.id,
    inspectionTypeName: type.name || "Inspection",
    requestedAt: stamp,
    requestedBy: caller.name,
  };
}

/**
 * Write every planned inspection and move the shared counter past the last number.
 * `options(plan, index)` returns writeInspection's options for each. Returns the links.
 */
function writeInspections(tx, db, departmentId, caller, plans, options) {
  if (!plans.length) return [];
  const links = plans.map((plan, i) => writeInspection(tx, db, departmentId, caller, plan, options(plan, i)));
  const last = plans[plans.length - 1];
  tx.set(last.counterRef, { value: last.sequence, updatedAt: FieldValue.serverTimestamp() });
  return links;
}

/** Linked inspections' current status and result (read in a transaction or not). */
async function readLinkedInspections(getter, db, departmentId, links = []) {
  const snaps = await Promise.all(links.map((l) => getter(db.doc(`departments/${departmentId}/inspections/${l.inspectionId}`))));
  return links.map((l, i) => {
    const data = snaps[i].exists ? snaps[i].data() : null;
    return { ...l, status: data?.status || "missing", result: data?.result || "", completedAt: data?.completedAt || "", passed: logic.inspectionPassed(data) };
  });
}

module.exports = { prepareInspections, writeInspections, readLinkedInspections };
