/**
 * Response performance, accreditation (ISO, CFAI) and EMS performance: Firestore side.
 *
 * The math is in the ES modules next to this file (index.mjs), loaded with import().
 * This file reads the department's records, stores what the pages read, and implements
 * the callables registered in ../performance.js.
 *
 * Collections (departments/<id>/…, written only here; firestore.rules parity:performance):
 *   responsePerfSettings/main        benchmarks and anomaly settings
 *   responsePerfRows/<YYYY-MM>-<n>   one row per NERIS incident (times, units, crew, problems)
 *   responsePerfAnomalies/<flagId>   anomaly flags; people review or dismiss them
 *   responsePerfMeta/state           last run, counts and filter choices
 *   responsePerfAuditEvents/<id>     who changed settings, reviewed flags, ran a refresh, asked AI
 *   responsePerfEmsRows/<YYYY-MM>-<n> one row per patient care report (no patient data)
 *   responsePerfEmsMeta/state        last EMS run
 *   accreditationSettings/main       ISO targets and CFAI risk rules and benchmarks
 *   accreditationIsoYears/<YYYY>     ISO training report per year (members' hours and gaps)
 *
 * Sources read: lists/hlfd-rms-neris-fire-reports, lists/hlfd-rms-personnel, heatZoneCalls
 * and heatZoneZones (districts), pcrs (+ qaReviews), trainingRecords, settings/main (shift
 * rotation), profile/main (time zone).
 */
const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const { readList } = require("../../listStore");
const { parseToUtcMs, localParts, safeTimeZone } = require("../../heatZone/time");

let corePromise = null;
/** The shared math (ES modules). */
function core() {
  if (!corePromise) corePromise = import("./index.mjs");
  return corePromise;
}

const NERIS_LIST = "hlfd-rms-neris-fire-reports";
const PERSONNEL_LIST = "hlfd-rms-personnel";
const AUDIT = "responsePerfAuditEvents";
const MANAGE_KEYS = ["manageResponsePerformance", "manageHeatZoneSettings"];
const VIEW_KEYS = ["viewResponsePerformance"];
/** Months of incident rows kept (CFAI baselines compare several years). */
const ROW_MONTHS = 60;
const EMS_MONTHS = 24;
const CHUNK_ROWS = 300;
const BATCH = 400;
const MAX_NEW_FLAGS = 1000;
const REFRESH_GAP_MS = 60_000;
const DAY = 86_400_000;

const text = common.text;
const nowIso = common.nowIso;

const paths = {
  settings: (d) => `departments/${d}/responsePerfSettings/main`,
  rows: (d) => `departments/${d}/responsePerfRows`,
  anomalies: (d) => `departments/${d}/responsePerfAnomalies`,
  meta: (d) => `departments/${d}/responsePerfMeta/state`,
  emsRows: (d) => `departments/${d}/responsePerfEmsRows`,
  emsMeta: (d) => `departments/${d}/responsePerfEmsMeta/state`,
  accreditation: (d) => `departments/${d}/accreditationSettings/main`,
  isoYear: (d, y) => `departments/${d}/accreditationIsoYears/${y}`,
};

const hashOf = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

/** Firestore refuses undefined; JSON round-trip drops it (rows are plain data). */
const plain = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------- context

async function loadContext(db, departmentId) {
  const P = await core();
  const [profile, deptSettings, perf, acc, ent] = await Promise.all([
    db.doc(`departments/${departmentId}/profile/main`).get(),
    db.doc(`departments/${departmentId}/settings/main`).get(),
    db.doc(paths.settings(departmentId)).get(),
    db.doc(paths.accreditation(departmentId)).get(),
    db.doc(`platformEntitlements/${departmentId}`).get(),
  ]);
  const timeZone = safeTimeZone(profile.data()?.timezone);
  const rotation = deptSettings.data()?.shiftRotation || null;
  const modules = ent.data()?.modules;
  return {
    departmentId,
    timeZone,
    rotation: rotation && Array.isArray(rotation.sequence) ? rotation : null,
    settings: P.normalizeResponseSettings(perf.data() || {}),
    accreditation: P.normalizeAccreditationSettings(acc.data() || {}),
    moduleOn: (key) => !Array.isArray(modules) || modules.includes(key),
    parse: (value) => parseToUtcMs(value, timeZone),
    local: (ms) => localParts(ms, timeZone),
  };
}

/** Heat Zone districts: report id -> { id, name } (empty when Heat Zone hasn't run). */
async function loadDistricts(db, departmentId) {
  const [calls, zones] = await Promise.all([
    db.collection(`departments/${departmentId}/heatZoneCalls`).select("sourceId", "districtId").get(),
    db.collection(`departments/${departmentId}/heatZoneZones`).select("name", "kind").get(),
  ]);
  const names = new Map(zones.docs.map((d) => [d.id, text(d.data()?.name) || d.id]));
  const byReport = new Map();
  for (const doc of calls.docs) {
    const { sourceId, districtId } = doc.data() || {};
    if (!sourceId || !districtId || districtId === "unassigned") continue;
    byReport.set(String(sourceId), { id: String(districtId), name: names.get(districtId) || String(districtId) });
  }
  return { byReport, names };
}

async function buildIncidentRows(db, ctx, { now = Date.now() } = {}) {
  const P = await core();
  const [source, districts] = await Promise.all([readList(db, ctx.departmentId, NERIS_LIST), loadDistricts(db, ctx.departmentId)]);
  const cutoff = now - ROW_MONTHS * 31 * DAY;
  const rowCtx = {
    parse: ctx.parse,
    local: ctx.local,
    settings: ctx.settings,
    rotation: ctx.rotation,
    district: (report) => districts.byReport.get(String(report.id)) || null,
  };
  const rows = [];
  const seen = new Set();
  for (const report of source.items) {
    if (!report || !text(report.id) || seen.has(String(report.id))) continue;
    if (text(report.departmentId) && text(report.departmentId) !== ctx.departmentId) continue;
    seen.add(String(report.id));
    const row = P.incidentRow(report, rowCtx);
    if (row && row.at >= cutoff && row.at <= now + DAY) rows.push(row);
  }
  rows.sort((a, b) => a.at - b.at);
  return { rows, districts: [...districts.names.entries()].map(([id, name]) => ({ id, name })) };
}

// ---------------------------------------------------------------- chunked rows

function chunksOf(rows) {
  const byMonth = new Map();
  for (const row of rows) {
    if (!byMonth.has(row.month)) byMonth.set(row.month, []);
    byMonth.get(row.month).push(row);
  }
  const out = new Map();
  for (const [month, list] of byMonth) {
    for (let i = 0; i * CHUNK_ROWS < list.length; i += 1) {
      const part = plain(list.slice(i * CHUNK_ROWS, (i + 1) * CHUNK_ROWS));
      out.set(`${month}-${i}`, { month, chunk: i, count: part.length, hash: hashOf(part), rows: part });
    }
  }
  return out;
}

/** Write only the chunks that changed; delete chunks that no longer exist. */
async function writeChunks(db, collectionPath, rows) {
  const wanted = chunksOf(rows);
  const existing = await db.collection(collectionPath).select("hash").get();
  const have = new Map(existing.docs.map((d) => [d.id, d.data()?.hash]));
  const ops = [];
  const at = nowIso();
  for (const [id, data] of wanted) if (have.get(id) !== data.hash) ops.push(["set", id, { ...data, version: 1, computedAt: at }]);
  for (const id of have.keys()) if (!wanted.has(id)) ops.push(["delete", id]);
  for (let i = 0; i < ops.length; i += 20) {
    // Chunks are up to a few hundred KB each; small batches stay under the request limit.
    const batch = db.batch();
    for (const [op, id, data] of ops.slice(i, i + 20)) {
      const ref = db.collection(collectionPath).doc(id);
      if (op === "set") batch.set(ref, data); else batch.delete(ref);
    }
    await batch.commit();
  }
  return { chunks: wanted.size, written: ops.filter((o) => o[0] === "set").length, removed: ops.filter((o) => o[0] === "delete").length };
}

async function readChunks(db, collectionPath, { fromMonth = "", toMonth = "" } = {}) {
  let q = db.collection(collectionPath);
  if (fromMonth) q = q.where("month", ">=", fromMonth);
  if (toMonth) q = q.where("month", "<=", toMonth);
  const snap = await q.get();
  return snap.docs.flatMap((d) => d.data()?.rows || []).sort((a, b) => (a.at || 0) - (b.at || 0));
}

// ---------------------------------------------------------------- anomalies

const COMPUTED_FLAG_FIELDS = ["kind", "severity", "incidentId", "reportNumber", "date", "hour", "station", "category", "segment", "unit", "problem", "missing", "value", "usual", "z", "direction", "comparedWith", "sampleSize", "before", "after", "change", "recentCount", "priorCount", "series", "reason"];

async function writeAnomalies(db, ctx, flags, { now = Date.now() } = {}) {
  const col = db.collection(paths.anomalies(ctx.departmentId));
  const existing = await col.select("status", "date", "kind").get();
  const have = new Map(existing.docs.map((d) => [d.id, d.data() || {}]));
  const at = nowIso();
  const ops = [];
  const seen = new Set();
  let created = 0;
  for (const flag of flags) {
    seen.add(flag.id);
    const computed = plain(Object.fromEntries(COMPUTED_FLAG_FIELDS.filter((k) => flag[k] !== undefined).map((k) => [k, flag[k]])));
    const prev = have.get(flag.id);
    if (prev) {
      const reopen = prev.status === "resolved" ? { status: "open", resolvedAt: null, resolvedReason: "" } : {};
      ops.push([flag.id, { ...computed, ...reopen, lastSeenAt: at }, true]);
    } else {
      if (created >= MAX_NEW_FLAGS) continue;
      created += 1;
      ops.push([flag.id, { id: flag.id, ...computed, status: "open", detectedAt: at, lastSeenAt: at, note: "", reviewedBy: "", reviewedByName: "", reviewedAt: "" }, false]);
    }
  }
  // Open flags the run no longer finds (times corrected, or the drift ended) close themselves,
  // but only inside the window this run looked at.
  const windowStart = new Date(now - ctx.settings.anomalies.flagDays * DAY).toISOString().slice(0, 10);
  let resolved = 0;
  for (const [id, data] of have) {
    if (seen.has(id) || data.status !== "open") continue;
    if (data.kind !== "drift" && String(data.date || "") < windowStart) continue;
    resolved += 1;
    ops.push([id, { status: "resolved", resolvedAt: at, resolvedReason: "No longer found: the times were corrected or the pattern ended." }, true]);
  }
  for (let i = 0; i < ops.length; i += BATCH) {
    const batch = db.batch();
    for (const [id, data, merge] of ops.slice(i, i + BATCH)) batch.set(col.doc(id), data, merge ? { merge: true } : {});
    await batch.commit();
  }
  return { found: flags.length, created, resolved, truncated: Math.max(0, flags.filter((f) => !have.has(f.id)).length - created) };
}

// ---------------------------------------------------------------- EMS

async function buildEmsRows(db, ctx, { now = Date.now() } = {}) {
  const P = await core();
  const cutoff = new Date(now - EMS_MONTHS * 31 * DAY).toISOString();
  const snap = await db.collection(`departments/${ctx.departmentId}/pcrs`)
    .where("createdAt", ">=", cutoff)
    .select("nemsis", "status", "createdAt", "postedAt", "qa", "nemsisCheck", "deleted")
    .get();
  const docs = snap.docs.filter((d) => d.data()?.deleted !== true);
  // QA history only for reports a reviewer decided on (comments alone don't change report.qa).
  const reviews = new Map();
  const decided = docs.filter((d) => d.data()?.qa?.status);
  for (let i = 0; i < decided.length; i += 50) {
    await Promise.all(decided.slice(i, i + 50).map(async (d) => {
      const q = await d.ref.collection("qaReviews").get();
      reviews.set(d.id, q.docs.map((r) => r.data()));
    }));
  }
  const rows = [];
  for (const d of docs) {
    const row = P.emsRow({ id: d.id, ...d.data() }, { parse: ctx.parse, local: ctx.local, qaReviews: reviews.get(d.id) || [], now });
    if (row) rows.push({ ...row, at: ctx.parse(d.data()?.nemsis?.eTimes?.["eTimes.03"]) ?? ctx.parse(d.data()?.createdAt) ?? 0 });
  }
  rows.sort((a, b) => a.at - b.at);
  return rows;
}

// ---------------------------------------------------------------- ISO

async function buildIsoYears(db, ctx, { now = Date.now() } = {}) {
  const P = await core();
  const today = ctx.local(now).date;
  const year = Number(today.slice(0, 4));
  const [records, personnel] = await Promise.all([
    db.collection(`departments/${ctx.departmentId}/trainingRecords`).where("date", ">=", `${year - 1}-01-01`).get(),
    readList(db, ctx.departmentId, PERSONNEL_LIST),
  ]);
  const list = records.docs.map((d) => ({ id: d.id, ...d.data() }));
  const out = {};
  for (const y of [year - 1, year]) {
    out[y] = P.isoTrainingReport({ records: list, personnel: personnel.items, year: y, settings: ctx.accreditation, asOf: y === year ? today : "" });
  }
  return out;
}

// ---------------------------------------------------------------- the run

/**
 * Recompute and store everything for one department.
 * @param {{ now?: number, reason?: string, actor?: { uid, name } }} options
 */
async function computeDepartment(db, departmentId, { now = Date.now(), reason = "nightly", actor = null } = {}) {
  const P = await core();
  const ctx = await loadContext(db, departmentId);
  const result = { departmentId, reason };
  const at = nowIso();

  if (ctx.moduleOn("analytics") || ctx.moduleOn("nerisFireReports")) {
    const { rows, districts } = await buildIncidentRows(db, ctx, { now });
    result.rows = await writeChunks(db, paths.rows(departmentId), rows);
    const flags = P.detectAnomalies(rows, ctx.settings, { now });
    result.anomalies = await writeAnomalies(db, ctx, flags, { now });
    const lastYear = rows.filter((r) => r.at >= now - 365 * DAY);
    const counts = (list, key) => [...new Set(list.map((r) => r[key]).filter(Boolean))].sort();
    await db.doc(paths.meta(departmentId)).set(plain({
      lastRunAt: at,
      lastRunReason: reason,
      lastRunBy: actor?.name || "Nightly update",
      timeZone: ctx.timeZone,
      incidents: rows.length,
      firstDate: rows[0]?.date || "",
      lastDate: rows[rows.length - 1]?.date || "",
      months: [...new Set(rows.map((r) => r.month))].sort(),
      stations: counts(rows, "station"),
      units: [...new Set(rows.flatMap((r) => (r.units || []).map((u) => u.u)))].sort(),
      shifts: counts(rows, "shift"),
      categories: counts(rows, "cat"),
      districts,
      recordedShares: P.recordedShares(lastYear),
      lastYear: P.overview(lastYear, ctx.settings),
      anomalies: result.anomalies,
    }));
  }

  if (ctx.moduleOn("ems")) {
    const emsRows = await buildEmsRows(db, ctx, { now });
    result.ems = await writeChunks(db, paths.emsRows(departmentId), emsRows);
    await db.doc(paths.emsMeta(departmentId)).set({
      lastRunAt: at,
      lastRunReason: reason,
      lastRunBy: actor?.name || "Nightly update",
      timeZone: ctx.timeZone,
      reports: emsRows.length,
      units: [...new Set(emsRows.map((r) => r.unit).filter(Boolean))].sort(),
      months: [...new Set(emsRows.map((r) => r.month))].sort(),
    });
  }

  if (ctx.moduleOn("analytics")) {
    const years = await buildIsoYears(db, ctx, { now });
    for (const [year, report] of Object.entries(years)) {
      await db.doc(paths.isoYear(departmentId, year)).set(plain({ ...report, computedAt: at }));
    }
    result.isoYears = Object.keys(years);
  }
  return result;
}

/** Nightly: every active department whose plan includes analytics, NERIS reports or EMS. */
async function runAll(db, { now = Date.now() } = {}) {
  const departments = await db.collection("platformDepartments").get();
  const results = [];
  for (const doc of departments.docs) {
    if (["disabled", "archived"].includes(doc.data()?.status)) continue;
    try {
      const r = await computeDepartment(db, doc.id, { now });
      results.push({ departmentId: doc.id, incidents: r.rows?.chunks ?? null, flags: r.anomalies?.found ?? null, ems: r.ems?.chunks ?? null });
    } catch (error) {
      console.error("performance nightly failed", doc.id, error?.message || error);
      results.push({ departmentId: doc.id, error: String(error?.message || error).slice(0, 200) });
    }
  }
  return results;
}

// ---------------------------------------------------------------- callables

/** A manager asks for an update now. */
async function refresh(db, request, { now = Date.now() } = {}) {
  const caller = await common.resolveCaller(db, request, {
    moduleKey: "analytics",
    anyOf: MANAGE_KEYS,
    message: "Only members who manage response performance can update it.",
  });
  const meta = await db.doc(paths.meta(caller.departmentId)).get();
  const last = Date.parse(meta.data()?.lastRunAt || "");
  if (Number.isFinite(last) && now - last < REFRESH_GAP_MS) {
    throw new HttpsError("failed-precondition", "Response performance was updated less than a minute ago. Try again shortly.");
  }
  const result = await computeDepartment(db, caller.departmentId, { now, reason: "manual", actor: caller });
  await common.auditEvent(db, null, caller, AUDIT, {
    action: "refresh",
    recordType: "responsePerfMeta",
    recordId: "state",
    summary: `Updated response performance: ${result.rows?.chunks ?? 0} month groups, ${result.anomalies?.found ?? 0} flags.`,
  });
  return { ok: true, result };
}

async function saveSettings(db, request) {
  const P = await core();
  const caller = await common.resolveCaller(db, request, {
    moduleKey: "analytics",
    anyOf: MANAGE_KEYS,
    message: "Only members who manage response performance can change its settings.",
  });
  const section = common.cleanEnum(request.data?.section, ["response", "accreditation"], "settings section");
  const raw = request.data?.settings;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpsError("invalid-argument", "Settings are required.");
  const normalized = section === "response" ? P.normalizeResponseSettings(raw) : P.normalizeAccreditationSettings(raw);
  const ref = db.doc(section === "response" ? paths.settings(caller.departmentId) : paths.accreditation(caller.departmentId));
  await db.runTransaction(async (tx) => {
    const before = await tx.get(ref);
    tx.set(ref, plain({ ...normalized, updatedAt: nowIso(), updatedBy: caller.uid, updatedByName: caller.name, version: Number(before.data()?.version || 0) + 1 }));
    common.auditEvent(db, tx, caller, AUDIT, {
      action: "settings",
      recordType: section === "response" ? "responsePerfSettings" : "accreditationSettings",
      recordId: "main",
      summary: section === "response" ? "Changed response performance benchmarks and settings." : "Changed ISO and CFAI settings.",
    });
  });
  return { ok: true, settings: normalized };
}

const REVIEW_STATUSES = ["open", "reviewed", "dismissed"];

async function reviewAnomaly(db, request) {
  const caller = await common.resolveCaller(db, request, {
    moduleKey: "analytics",
    anyOf: MANAGE_KEYS,
    message: "Only members who manage response performance can review its flags.",
  });
  const id = common.cleanDocId(request.data?.anomalyId, "Flag");
  const status = common.cleanEnum(request.data?.status, REVIEW_STATUSES, "status");
  const note = text(request.data?.note, 1000);
  if (status === "dismissed" && !note) throw new HttpsError("invalid-argument", "Say why the flag is being dismissed.");
  const ref = db.doc(`${paths.anomalies(caller.departmentId)}/${id}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "That flag no longer exists.");
    tx.update(ref, {
      status,
      note,
      reviewedBy: caller.uid,
      reviewedByName: caller.name,
      reviewedAt: nowIso(),
    });
    common.auditEvent(db, tx, caller, AUDIT, {
      action: `anomaly-${status}`,
      recordType: "responsePerfAnomalies",
      recordId: id,
      summary: `${status === "open" ? "Reopened" : status === "reviewed" ? "Reviewed" : "Dismissed"} a response time flag${snap.data()?.reportNumber ? ` on report ${snap.data().reportNumber}` : ""}.`,
      details: note ? { note } : null,
    });
  });
  return { ok: true };
}

const EXPLAIN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "likelyCauses", "whatToCheck", "dataProblemLikely"],
  properties: {
    summary: { type: "string", description: "Two or three plain sentences for a fire officer." },
    likelyCauses: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["cause", "why"],
        properties: { cause: { type: "string" }, why: { type: "string" } },
      },
    },
    whatToCheck: { type: "array", items: { type: "string" } },
    dataProblemLikely: { type: "boolean", description: "True when the flag is more likely a recording error than a real delay." },
  },
};

const EXPLAIN_SYSTEM = [
  "You help a fire department officer understand a flag raised by their records system about response times.",
  "You get the flag, how the department's own times usually look for the same segment, station, unit and time of day, and related flags.",
  "Explain in plain, specific words what the pattern most likely means and what to check. Say when the numbers point to a recording error",
  "(copied or mistyped times, a wrong date, a unit status button pressed late) rather than a slow response.",
  "Do not blame people, do not guess names, do not invent facts that aren't in the data, and say when the data is too thin to tell.",
  "Keep the summary to two or three sentences, at most four likely causes and five things to check.",
].join(" ");

function segmentContext(rows, flag, P) {
  const segment = flag.segment;
  if (!segment || !P.SEGMENTS[segment]) return null;
  const perUnit = ["turnout", "travel"].includes(segment);
  const pick = (list) => (perUnit
    ? list.flatMap((r) => (r.units || []).filter((u) => (!flag.unit || u.u === flag.unit)).map((u) => ({ v: u.seg?.[segment], r })))
    : list.map((r) => ({ v: r.seg?.[segment], r }))).filter((x) => x.v !== null && x.v !== undefined);
  const summarize = (values) => ({ count: values.length, median: P.median(values), p90: P.percentile(values, 90) });
  const sameUnit = pick(rows);
  const byBlock = [0, 1, 2, 3].map((b) => ({ hours: `${b * 6}:00-${b * 6 + 5}:59`, ...summarize(sameUnit.filter((x) => Math.floor(x.r.hour / 6) === b).map((x) => x.v)) }));
  const station = flag.station ? rows.filter((r) => r.station === flag.station) : [];
  return {
    segment: P.SEGMENTS[segment].label,
    forThisUnitOrDispatch: summarize(sameUnit.map((x) => x.v)),
    forThisUnitByTimeOfDay: byBlock,
    forTheStation: station.length ? summarize(station.map((r) => r.seg?.[segment]).filter((v) => v !== null && v !== undefined)) : null,
    forTheDepartment: summarize(rows.map((r) => r.seg?.[segment]).filter((v) => v !== null && v !== undefined)),
  };
}

/** The incident's times as seconds after the first recorded step (no clock times, address or names). */
function incidentTimeline(rows, flag) {
  const row = rows.find((r) => r.id === flag.incidentId);
  if (!row) return null;
  const start = Math.min(...Object.values(row.t || {}).filter((v) => Number.isFinite(v)));
  const rel = (v) => (Number.isFinite(v) ? Math.round((v - start) / 1000) : null);
  return {
    callType: row.cat,
    priority: row.priority || "not recorded",
    hourOfDay: row.hour,
    secondsAfterFirstTime: Object.fromEntries(Object.entries(row.t || {}).map(([k, v]) => [k, rel(v)])),
    segments: row.seg,
    units: (row.units || []).map((u) => ({ unit: u.u, type: u.type, station: u.st, segments: u.seg })),
    problems: row.problems,
  };
}

/**
 * Claude explains one flag. The answer is stored on the flag as a draft a person reads;
 * it changes nothing else.
 * options.getClient() -> Anthropic client (tests pass a fake).
 */
async function explainAnomaly(db, request, options = {}) {
  const P = await core();
  const caller = await common.resolveCaller(db, request, {
    moduleKey: "analytics",
    anyOf: [...VIEW_KEYS, ...MANAGE_KEYS],
    message: "You need permission to view response performance to ask about a flag.",
  });
  const id = common.cleanDocId(request.data?.anomalyId, "Flag");
  const ref = db.doc(`${paths.anomalies(caller.departmentId)}/${id}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "That flag no longer exists.");
  const flag = snap.data();
  const now = options.now ?? Date.now();
  const from = new Date(now - 365 * DAY).toISOString().slice(0, 7);
  const rows = await readChunks(db, paths.rows(caller.departmentId), { fromMonth: from });
  const related = (await db.collection(paths.anomalies(caller.departmentId)).where("unit", "==", flag.unit || "").limit(50).get())
    .docs.map((d) => d.data()).filter((f) => f.id !== id && f.segment === flag.segment)
    .map((f) => ({ kind: f.kind, date: f.date, hour: f.hour, value: f.value ?? null, status: f.status }));
  const payload = {
    flag: {
      kind: flag.kind,
      severity: flag.severity,
      reason: flag.reason,
      segment: flag.segment || "",
      unit: flag.unit || "",
      station: flag.station || "",
      date: flag.date,
      hourOfDay: flag.hour ?? null,
      valueSeconds: flag.value ?? null,
      usualSeconds: flag.usual ?? null,
      robustZ: flag.z ?? null,
      before90thSeconds: flag.before ?? null,
      after90thSeconds: flag.after ?? null,
      weeklySeries: flag.series || null,
    },
    usualTimes: segmentContext(rows, flag, P),
    incident: flag.incidentId ? incidentTimeline(rows, flag) : null,
    relatedFlagsSameUnitAndSegment: related.slice(0, 20),
  };
  const feature = "responsePerfExplain";
  await common.reserveAiUse(db, caller.departmentId, feature, 100);
  let answer;
  try {
    const client = options.getClient ? options.getClient() : null;
    if (!client) throw new HttpsError("failed-precondition", "AI features aren't set up yet (missing API key).");
    answer = await common.structuredJson(client, {
      system: EXPLAIN_SYSTEM,
      content: `Explain this response time flag.\n\n${JSON.stringify(payload, null, 1)}`,
      schema: EXPLAIN_SCHEMA,
      model: common.MODELS.fast,
      maxTokens: 2000,
      effort: "low",
    });
  } catch (error) {
    await common.releaseAiUse(db, caller.departmentId, feature);
    throw common.aiError(error, "Flag explanation");
  }
  const explanation = plain({
    summary: text(answer.data?.summary, 1500),
    likelyCauses: (answer.data?.likelyCauses || []).slice(0, 4).map((c) => ({ cause: text(c?.cause, 300), why: text(c?.why, 600) })),
    whatToCheck: (answer.data?.whatToCheck || []).slice(0, 5).map((c) => text(c, 400)),
    dataProblemLikely: answer.data?.dataProblemLikely === true,
    model: answer.model,
    generatedAt: nowIso(),
    generatedBy: caller.uid,
    generatedByName: caller.name,
    draft: true,
  });
  await db.runTransaction(async (tx) => {
    tx.set(ref, { explanation }, { merge: true });
    common.auditEvent(db, tx, caller, AUDIT, {
      action: "anomaly-explained",
      recordType: "responsePerfAnomalies",
      recordId: id,
      summary: "Asked AI to explain a response time flag (draft for review).",
      details: { model: explanation.model },
    });
  });
  return { ok: true, explanation };
}

async function personnelIdFor(db, departmentId, uid) {
  const member = await db.doc(`departments/${departmentId}/users/${uid}`).get();
  return { personnelId: text(member.data()?.personnelId, 120), name: text(member.data()?.displayName || member.data()?.name, 120) };
}

/** The signed-in member's own incident responses for a year. */
async function myResponses(db, request, { now = Date.now() } = {}) {
  const P = await core();
  const caller = await common.resolveCaller(db, request, { moduleKey: "nerisFireReports" });
  const ctx = await loadContext(db, caller.departmentId);
  const thisYear = ctx.local(now).date.slice(0, 4);
  const year = /^\d{4}$/.test(text(request.data?.year)) ? text(request.data.year) : thisYear;
  const { personnelId, name } = await personnelIdFor(db, caller.departmentId, caller.uid);
  if (!personnelId) {
    return { linked: false, year, total: 0, incidents: [], byCategory: [], byRole: [], byUnit: [], byMonth: [], sceneHours: 0 };
  }
  let personName = name;
  const people = await readList(db, caller.departmentId, PERSONNEL_LIST);
  const person = people.items.find((p) => String(p?.id) === personnelId);
  if (person) personName = text([person.firstName, person.lastName].filter(Boolean).join(" ") || person.name, 120) || personName;
  let rows = await readChunks(db, paths.rows(caller.departmentId), { fromMonth: `${year}-01`, toMonth: `${year}-12` });
  const meta = await db.doc(paths.meta(caller.departmentId)).get();
  let live = false;
  if (!meta.exists) {
    // Not computed yet for this department: work it out from the reports now (nothing stored).
    rows = (await buildIncidentRows(db, ctx, { now })).rows.filter((r) => r.date.startsWith(year));
    live = true;
  }
  const result = P.memberResponses(rows, { personnelId, name: personName });
  return { linked: true, year, asOf: meta.data()?.lastRunAt || nowIso(), live, ...result, incidents: result.incidents.slice(0, 500) };
}

/** The signed-in member's own training hours (portal My Training). */
async function myTrainingHours(db, request, { now = Date.now() } = {}) {
  const P = await core();
  const caller = await common.resolveCaller(db, request, { moduleKey: "training" });
  const ctx = await loadContext(db, caller.departmentId);
  const { personnelId } = await personnelIdFor(db, caller.departmentId, caller.uid);
  if (!personnelId) return { linked: false };
  const today = ctx.local(now).date;
  const snap = await db.collection(`departments/${caller.departmentId}/trainingRecords`).where("participantIds", "array-contains", personnelId).get();
  const records = snap.docs.map((d) => d.data()).filter((r) => String(r.date || "") >= `${Number(today.slice(0, 4)) - 1}-01-01`);
  return { linked: true, today, ...P.memberTrainingHours(records, personnelId, ctx.accreditation, { today }) };
}

module.exports = {
  paths,
  core,
  loadContext,
  buildIncidentRows,
  buildEmsRows,
  computeDepartment,
  runAll,
  readChunks,
  refresh,
  saveSettings,
  reviewAnomaly,
  explainAnomaly,
  myResponses,
  myTrainingHours,
  MANAGE_KEYS,
};
