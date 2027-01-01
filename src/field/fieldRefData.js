/**
 * Reference data the field app needs offline (apparatus, checklists, hydrants,
 * personnel, recent logs and reports). Downloaded whenever the app is online
 * and kept on the device. Each part is refreshed on its own: if one part
 * fails, the previous copy of that part is kept.
 */
import { kvGet, kvSet } from "./fieldDb.js";
import { getFirestoreDb, loadFirebaseList } from "../lib/firebaseClient.js";
import { readTenantList } from "../lib/tenantListStore.js";
import { LIST_KEYS } from "../lib/tenantListKeys.js";
import { getPersonDisplayName } from "../lib/personnelSchema.js";
import { normalizeDailyLogRecord } from "../lib/dailyLogSchema.js";
import { restoreFromFirestore } from "../lib/firestoreSanitize.js";
import { ensureFleetAssets, legacyApparatusToFleetAsset, listFleetAssets } from "../lib/fleet/fleetAssetService.js";
import {
  ensureChecklistTemplatesSeeded,
  getPublishedChecklistSnapshot,
  listChecklistTemplates,
} from "../lib/fleet/fleetChecklistService.js";
import { loadDepartmentHydrants, loadTenantHydrantCollection } from "../lib/hydrantTenantService.js";
import { listRecords } from "../lib/firestoreService.js";
import { listViolationCatalog } from "../lib/inspections/violationService.js";
import { loadInspectionSettings } from "../lib/inspections/inspectionSettings.js";
import { inspectionResultOptions } from "../lib/inspections/inspectionResults.js";
import { listPreplanFiles, listPreplans } from "../lib/inspections/preplanService.js";
import { listInspectionTemplates, listInspectionTypes, listTemplateVersions } from "../lib/inspections/inspectionConfigService.js";
import { listOccupancyRecords } from "../lib/inspections/occupancyService.js";
import { resolveInspectionTemplate } from "../lib/inspections/inspectionWorkflow.js";
import { templateHasEmsItems } from "../lib/ems/checkoffLogic.js";
import { loadPlatformDefaultForm } from "../lib/inspections/platformDefaultFormService.js";
import { startableInspectionTypes, startableOccupancies } from "./inspectionStart.js";
import { fieldCapabilities } from "./fieldSession.js";
import { listCheckoffLists, loadFieldAppConfig } from "./fieldAdminService.js";
import { loadEmsSettings, loadPcrForm } from "../lib/pcrService.js";
import { localDate } from "./fieldValidation.js";
import { isObjectVisibleInActiveList } from "../lib/objectLifecycle.js";
import { referenceKind } from "./fieldReference.js";
import { recentDispatches } from "./fieldDispatch.js";
import { DEMO_DEPARTMENT_ID } from "../lib/tenantPaths.js";
import { getDepartmentPreplanFeatures, isPreplanFeatureEnabled } from "../lib/inspections/preplanFeatures.js";


const OPEN_INSPECTION_STATUSES = new Set(["draft", "scheduled", "in_progress", "overdue", "awaiting_approval"]);
const PREPLAN_HIDDEN_STATUSES = new Set(["archived", "retired", "deleted"]);

function refKey(departmentId) {
  return `ref:${departmentId}`;
}

export async function loadRefData(departmentId) {
  return (await kvGet(refKey(departmentId))) || { parts: {}, fetchedAt: "" };
}

function daysAgoIso(days) {
  const date = new Date(Date.now() - days * 86_400_000);
  return date.toISOString().slice(0, 10);
}

function unitLabel(asset = {}) {
  return String(asset.unitDesignation || asset.fleetNumber || asset.name || asset.id || "").trim();
}

const PART_LOADERS = {
  // EMS protocols and HazMat documents from Documents, for the EMS and HazMat cards.
  async referenceDocs({ departmentId, caps }) {
    if (!caps.referenceDocs) return [];
    const list = await readTenantList(getFirestoreDb(), departmentId, LIST_KEYS.documents);
    return (list.items || [])
      .filter((doc) => isObjectVisibleInActiveList(doc))
      .map((doc) => ({ doc, kind: referenceKind(doc) }))
      .filter(({ doc, kind }) => kind && doc.fileUrl && doc.fileUrl !== "#")
      .map(({ doc, kind }) => ({
        id: doc.id,
        kind,
        title: doc.title || doc.name || "Document",
        description: doc.description || "",
        fileUrl: doc.fileUrl,
        fileName: doc.fileName || "",
        updatedAt: doc.updatedAt || doc.uploadedAt || "",
      }))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  },

  async checkoffLists({ departmentId, caps }) {
    if (!caps.emsCheckoff && !caps.supplyCheckoff) return [];
    return (await listCheckoffLists(departmentId)).filter((list) => list.active && list.items.length);
  },

  async inspections({ departmentId, caps, snapshot }) {
    if (!caps.inspections) return [];
    const inspectorIds = [snapshot.personnelId, snapshot.uid].filter(Boolean);
    const rows = await listRecords(departmentId, "inspections");
    return rows
      .filter((row) => OPEN_INSPECTION_STATUSES.has(row.status) && !row.lockedAt)
      .filter((row) => (row.assignedInspectorIds || []).some((id) => inspectorIds.includes(id)))
      .map((row) => ({
        id: row.id,
        inspectionNumber: row.inspectionNumber || "",
        inspectionTypeSnapshot: row.inspectionTypeSnapshot || null,
        templateSnapshot: row.templateSnapshot || null,
        occupancyId: row.occupancyId || "",
        occupancyName: row.occupancyName || "",
        address: row.address || "",
        occupancySnapshot: row.occupancySnapshot || null,
        status: row.status,
        priority: row.priority || "",
        scheduledStart: row.scheduledStart || "",
        dueAt: row.dueAt || "",
        answers: row.answers || {},
        summary: row.summary || "",
        internalNotes: row.internalNotes || "",
        result: row.result || "",
        reinspectionRequired: Boolean(row.reinspectionRequired),
        nextReinspectionAt: row.nextReinspectionAt || "",
        recordVersion: Number(row.recordVersion) || 1,
        updatedAt: row.updatedAt || "",
      }))
      .sort((a, b) => String(a.scheduledStart || a.dueAt || "9").localeCompare(String(b.scheduledStart || b.dueAt || "9")));
  },

  // For starting an inspection on the device (New inspection), with no signal.
  async inspectionOccupancies({ departmentId, caps }) {
    if (!caps.inspectionStart) return [];
    return startableOccupancies(await listOccupancyRecords(departmentId));
  },

  async inspectionTypes({ departmentId, caps }) {
    if (!caps.inspectionStart) return [];
    const [types, templates, versions, platformDefault] = await Promise.all([
      listInspectionTypes(departmentId),
      listInspectionTemplates(departmentId),
      listTemplateVersions(departmentId),
      loadPlatformDefaultForm().catch(() => null),
    ]);
    const live = types.filter((row) => row?.id && row.lifecycleStatus !== "archived" && row.active !== false);
    const resolved = new Map();
    for (const type of live) {
      resolved.set(type.id, await resolveInspectionTemplate(departmentId, type, { templates, versions, platformDefault }).then((result) => ({
        templateId: result.template?.id || "",
        templateVersionId: result.templateVersionId,
        templateSnapshot: result.templateSnapshot,
      })));
    }
    return startableInspectionTypes(live, (type) => resolved.get(type.id));
  },

  async inspectionResults({ departmentId, caps }) {
    if (!caps.inspections) return [];
    return inspectionResultOptions(await loadInspectionSettings(departmentId));
  },

  async violationCatalog({ departmentId, caps }) {
    if (!caps.inspections) return [];
    return (await listViolationCatalog(departmentId))
      .filter((item) => item.active !== false && item.status !== "archived")
      .map((item) => ({
        id: item.id,
        name: item.name,
        codeCitation: item.codeCitation || "",
        severity: item.severity || "moderate",
        correctiveAction: item.correctiveAction || "",
        category: item.category || "",
      }));
  },

  async preplans({ departmentId, caps }) {
    if (!caps.preFirePlans || !caps.preplanModule) return [];
    const [plans, revisions, files] = await Promise.all([
      listPreplans(departmentId),
      listRecords(departmentId, "preplanRevisions"),
      listPreplanFiles(departmentId),
    ]);
    const revisionById = new Map(revisions.map((row) => [row.id, row]));
    return plans
      .filter((plan) => !PREPLAN_HIDDEN_STATUSES.has(String(plan.status || "").toLowerCase()))
      .map((plan) => {
        const published = revisionById.get(plan.publishedRevisionId);
        const current = revisionById.get(plan.currentRevisionId);
        const revision = published || current || null;
        return {
          id: plan.id,
          source: "preplan",
          preplanNumber: plan.preplanNumber || "",
          name: plan.facilityName || plan.businessName || plan.occupancyName || plan.address || plan.preplanNumber,
          address: plan.address || "",
          latitude: plan.latitude ?? null,
          longitude: plan.longitude ?? null,
          status: plan.status || "",
          riskLevel: plan.riskLevel || "",
          station: plan.responsibleStation || plan.stationId || "",
          firstDueCompany: plan.firstDueCompany || "",
          updatedAt: plan.updatedAt || "",
          publishedRevisionId: plan.publishedRevisionId || "",
          currentRevisionId: plan.currentRevisionId || "",
          currentRevisionStatus: current?.status || "",
          revisionId: revision?.id || "",
          revisionStatus: revision?.status || "",
          revisionUpdatedAt: revision?.updatedAt || "",
          sections: revision?.templateSnapshot?.sections || [],
          sectionAnswers: revision?.sectionAnswers || {},
          currentSectionAnswers: current?.sectionAnswers || {},
          narrative: revision ? {
            accessPlan: revision.accessPlan || "",
            waterSupply: revision.waterSupply || "",
            fireProtection: revision.fireProtection || "",
            utilities: revision.utilities || "",
            hazards: revision.hazards || "",
            tacticalPlan: revision.tacticalPlan || "",
            dispatchSummary: revision.dispatchSummary || "",
            contactsSummary: revision.contactsSummary || "",
          } : {},
          files: files
            .filter((file) => file.preplanId === plan.id && !file.archived && file.downloadUrl)
            .map((file) => ({ name: file.fileName || file.description || "File", url: file.downloadUrl, type: file.mimeType || "", category: file.category || "", sensitive: Boolean(file.sensitive) })),
        };
      });
  },

  async legacyPlans({ departmentId, caps }) {
    if (!caps.preFirePlans) return [];
    const rows = await loadTenantHydrantCollection(departmentId, "preFirePlans", []);
    return rows.map((row) => ({
      id: row.id,
      source: "legacy",
      name: row.businessName || row.address || "Pre-fire plan",
      address: row.address || "",
      occupancyType: row.occupancyType || "",
      contactName: row.contactName || "",
      contactPhone: row.contactPhone || "",
      hazards: row.hazards || "",
      utilities: row.utilities || "",
      fireProtection: row.fireProtection || "",
      hydrants: row.hydrants || "",
      notes: row.notes || "",
      updatedAt: row.updated_at || row.updatedAt || "",
      files: [row.fileUrl || (String(row.fileData || "").startsWith("http") ? row.fileData : "")]
        .filter(Boolean)
        .map((url) => ({ name: row.fileName || "Plan file", url, type: row.fileType || "" }))
        .concat(Array.isArray(row.photos) ? row.photos.map((photo) => ({ name: photo.name || "Photo", url: photo.url, type: "image/jpeg" })) : []),
    }));
  },

  async dailyActivity({ departmentId, caps }) {
    if (!caps.hydrants) return [];
    const today = localDate();
    const rows = await loadTenantHydrantCollection(departmentId, "dailyActivity", []);
    return rows
      .filter((row) => String(row.inspected_at || row.tested_at || row.created_at || "").slice(0, 10) >= today
        || localDate(new Date(row.created_at || 0)) === today)
      .map((row) => ({
        id: row.id,
        type: row.type || "",
        hydrant_id: row.hydrant_id || "",
        location_id: row.location_id || "",
        tested_by: row.tested_by || "",
        shift: row.shift || "",
        created_at: row.created_at || "",
        result: row.flow_result || row.nfpa_class || (Array.isArray(row.checklist) && row.checklist.some((item) => item.result === "No") ? "Problems found" : "OK"),
      }));
  },

  async assets({ departmentId, caps, actor }) {
    let assets = await listFleetAssets(departmentId);
    if (!assets.length) {
      const legacy = await readTenantList(getFirestoreDb(), departmentId, LIST_KEYS.apparatus).catch(() => ({ items: [] }));
      if (caps.truckChecks) {
        assets = await ensureFleetAssets(departmentId, legacy.items || [], actor);
      } else {
        assets = (legacy.items || []).map((item) => legacyApparatusToFleetAsset(item, departmentId));
      }
    }
    return assets
      .filter((asset) => !/retired|disposed|sold/i.test(String(asset.status || asset.lifecycleStatus || "")))
      .map((asset) => ({
        id: asset.id,
        fleetNumber: asset.fleetNumber || "",
        unitDesignation: asset.unitDesignation || "",
        name: asset.name || "",
        type: asset.type || "",
        station: asset.station || "",
        status: asset.status || "",
        readinessState: asset.readinessState || "",
        lastCheckAt: asset.lastCheckAt || "",
        lastCheckResult: asset.lastCheckResult || "",
        label: unitLabel(asset),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  },

  async templates({ departmentId, caps, actor }) {
    if (!caps.truckChecks) return [];
    let templates = await listChecklistTemplates(departmentId);
    if (!templates.length) templates = await ensureChecklistTemplatesSeeded(departmentId, actor);
    const usable = templates.filter((row) => row.lifecycleStatus === "published" || row.currentVersion > 0 || row.sections?.length);
    const snapshots = [];
    for (const template of usable) {
      const snapshot = await getPublishedChecklistSnapshot(departmentId, template.id);
      // Checklists with EMS items list the unit's equipment and supplies live, so they
      // aren't offered offline; crews do them from EMS Check-offs.
      if (snapshot?.sections?.length && !templateHasEmsItems(snapshot)) {
        snapshots.push({ ...snapshot, appliesTo: template.appliesTo || template.assetTypes || [] });
      }
    }
    return snapshots;
  },

  async hydrants({ departmentId, caps }) {
    if (!caps.hydrants && !caps.hydrantDamage) return [];
    return loadDepartmentHydrants(departmentId);
  },

  async personnel({ departmentId }) {
    const list = await readTenantList(getFirestoreDb(), departmentId, LIST_KEYS.personnel);
    return (list.items || [])
      .map((item) => restoreFromFirestore(item))
      .filter((person) => !/inactive|terminated|retired/i.test(String(person.status || "")))
      .map((person) => ({
        id: String(person.id || ""),
        name: getPersonDisplayName(person),
        rank: person.rank || "",
        shift: person.shift || "",
        station: person.station || "",
      }))
      .filter((person) => person.name && person.name !== "Unknown")
      .sort((a, b) => a.name.localeCompare(b.name));
  },

  async legacyUnits({ departmentId }) {
    const list = await readTenantList(getFirestoreDb(), departmentId, LIST_KEYS.apparatus);
    return [...new Set((list.items || [])
      .map((item) => String(item.unit || item.name || item.label || item.id || "").trim())
      .filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  },

  async dailyLogs({ departmentId, caps }) {
    if (!caps.dailyLogView) return [];
    const list = await readTenantList(getFirestoreDb(), departmentId, LIST_KEYS.dailyLogs);
    const since = daysAgoIso(4);
    return (list.items || [])
      .map((item, index) => normalizeDailyLogRecord(item, index))
      .filter((log) => String(log.date) >= since)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  },

  // Recent Active911 dispatches, so a new patient care report can start from one (fieldDispatch.js).
  async dispatches({ departmentId, caps }) {
    if (!caps.pcr) return [];
    const list = await readTenantList(getFirestoreDb(), departmentId, LIST_KEYS.active911Alerts).catch(() => ({ items: [] }));
    return recentDispatches(list.items || [], { hours: 48, limit: 40 });
  },

  // Recent calls for "Calls → preplan" (PlanCallScreens.jsx): Active911 dispatches and, in the demo
  // department, its sample CAD runs. { enabled, dispatches }; enabled follows the department's
  // "Incident Integration" preplan feature.
  async callPreplans({ departmentId, caps }) {
    if (!caps.preFirePlans || !caps.preplanModule) return { enabled: false, dispatches: [] };
    const features = await getDepartmentPreplanFeatures(departmentId).catch(() => ({}));
    if (!isPreplanFeatureEnabled(features, "incidentIntegration")) return { enabled: false, dispatches: [] };
    const list = await readTenantList(getFirestoreDb(), departmentId, LIST_KEYS.active911Alerts).catch(() => ({ items: [] }));
    const dispatches = recentDispatches(list.items || [], { hours: 24, limit: 30 });
    if (departmentId === DEMO_DEPARTMENT_ID) {
      const [{ buildDemoCadRuns }, { parseCadPayload }, { cadRecordFromPayload }] = await Promise.all([
        import("../data/demoCadRuns.js"), import("../lib/neris/cadImport.js"), import("../lib/pcr/pcrCad.js"),
      ]);
      for (const run of buildDemoCadRuns({ stage: "initial" })) {
        const parsed = parseCadPayload(JSON.stringify(run));
        if (!parsed.ok || !parsed.payload) continue;
        const record = cadRecordFromPayload(parsed.payload, { source: "demo-cad" });
        const [lat, lng] = String(record.gps || "").split(",");
        dispatches.push({
          id: record.id, source: "demo-cad", incidentNumber: record.incidentNumber, sentAt: record.sentAt,
          description: record.description || "Dispatch", address: record.address, city: "", state: "", crossStreet: "",
          units: (record.units || []).map((unit) => unit.id).join(", "), cadCode: "",
          latitude: lat ? Number(lat) : null, longitude: lng ? Number(lng) : null,
        });
      }
    }
    dispatches.sort((a, b) => (Date.parse(b.sentAt) || 0) - (Date.parse(a.sentAt) || 0));
    return { enabled: true, dispatches };
  },

  async incidents({ departmentId, caps }) {
    if (!caps.incidents) return [];
    const list = await readTenantList(getFirestoreDb(), departmentId, LIST_KEYS.nerisFireReports);
    const since = daysAgoIso(14);
    // Approved reports waiting for NERIS too (the final approval locks them), so they can be submitted from the phone.
    const awaitingNeris = (report) => ["Approved", "Ready for Submission"].includes(report.status);
    return (list.items || [])
      .map((item) => restoreFromFirestore(item))
      .filter((report) => (!report.locked || awaitingNeris(report))
        && (String(report.incidentDate) >= since || /draft/i.test(String(report.status || "")) || awaitingNeris(report)))
      // The whole report: FORGE FIELD edits it with the same editor as the RMS.
      .sort((a, b) => String(b.incidentDate || b.createdAt).localeCompare(String(a.incidentDate || a.createdAt)))
      .slice(0, 60);
  },

  async hoseInventory({ departmentId, caps }) {
    if (!caps.hoseTests) return [];
    let inventory = await loadTenantHydrantCollection(departmentId, "hoseInventory", []);
    if (!inventory.length) inventory = await loadFirebaseList("hoseInventory", []).catch(() => []);
    return (inventory || [])
      .filter((hose) => hose?.hoseId)
      .map((hose) => ({
        hoseId: String(hose.hoseId),
        apparatus: hose.apparatus || "",
        diameter: String(hose.diameter || "").replace(/"/g, "").trim(),
        length: hose.length || "",
      }));
  },

  async hoseTests({ departmentId, caps }) {
    if (!caps.hoseTests) return [];
    const year = String(new Date().getFullYear());
    const rows = await loadTenantHydrantCollection(departmentId, "hoseTests", []);
    return rows
      .filter((row) => String(row.testDate || "").startsWith(year))
      .map((row) => ({ hoseId: row.hoseId, testDate: row.testDate, result: row.result, apparatus: row.apparatus || "", diameter: row.diameter || "" }));
  },
};

/**
 * Refresh reference data from the server.
 * @returns {Promise<{ data: object, failed: string[] }>}
 */
export async function refreshRefData({ departmentId, snapshot, actor }) {
  const current = await loadRefData(departmentId);
  const parts = { ...(current.parts || {}) };
  const failed = [];
  // Department FORGE FIELD settings first: they decide what else is needed.
  try {
    const emsOn = snapshot?.modules?.ems !== false;
    const [config, ems, emsForm] = await Promise.all([
      loadFieldAppConfig(departmentId),
      // EMS agency settings prefill new patient care reports (eResponse.01/.02).
      emsOn ? loadEmsSettings(departmentId).catch(() => null) : null,
      // The department's patient care report form: wording, drop-downs, defaults, required and hidden fields.
      emsOn ? loadPcrForm(departmentId).catch(() => null) : null,
    ]);
    parts.config = { items: { ...config, ...(ems ? { ems } : {}), ...(emsForm ? { emsForm } : {}) }, fetchedAt: new Date().toISOString() };
  } catch (error) {
    console.warn("FORGE FIELD settings could not be refreshed", error);
    failed.push("config");
  }
  const caps = fieldCapabilities(snapshot, parts.config?.items || null);
  for (const [name, loader] of Object.entries(PART_LOADERS)) {
    try {
      const items = await loader({ departmentId, caps, actor, snapshot });
      parts[name] = { items, fetchedAt: new Date().toISOString() };
    } catch (error) {
      console.warn(`Field data "${name}" could not be refreshed`, error);
      failed.push(name);
    }
  }
  const data = { parts, fetchedAt: new Date().toISOString(), failed };
  await kvSet(refKey(departmentId), data);
  return { data, failed };
}

export function refItems(refData, name) {
  return refData?.parts?.[name]?.items || [];
}

/** Department FORGE FIELD settings from the last download (null if never downloaded). */
export function refConfig(refData) {
  const config = refData?.parts?.config?.items;
  return config && !Array.isArray(config) ? config : null;
}

/** Units for pickers: fleet assets first, then any extra names from the older apparatus list. */
export function unitOptions(refData) {
  const labels = refItems(refData, "assets").map((asset) => asset.label).filter(Boolean);
  const legacy = refItems(refData, "legacyUnits");
  return [...new Set([...labels, ...legacy])];
}

/* ---------- Recent picks (remembered per department on the device) ---------- */

function recentKey(departmentId) {
  return `recent:${departmentId}`;
}

export async function loadRecent(departmentId) {
  return (await kvGet(recentKey(departmentId))) || {};
}

export async function rememberRecent(departmentId, values = {}) {
  const current = await loadRecent(departmentId);
  const next = { ...current };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      next[key] = value;
      continue;
    }
    const listKey = `${key}List`;
    next[key] = value;
    next[listKey] = [value, ...(current[listKey] || []).filter((item) => item !== value)].slice(0, 6);
  }
  await kvSet(recentKey(departmentId), next);
  return next;
}
