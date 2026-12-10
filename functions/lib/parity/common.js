/**
 * Shared by the parity modules' callables (docs/parity/PLAN.md): input cleaning, the
 * caller check (membership + one of the permissions + the plan's module), the audit
 * event written inside each change's transaction, and the Claude client with the
 * department's daily AI allowance.
 *
 * Each workstream's file in this folder exports `register(deps)`, returning
 * { exportName: cloudFunction }. functions/index.js adds them to its exports.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { assertDepartmentAccess, assertMemberPermission, isPlatformCreator, memberPermissions } = require("../access");

const text = (v, max = 200) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const nowIso = () => new Date().toISOString();

const MODULE_LABELS = {
  ppe: "PPE & SCBA",
  investigations: "Fire Investigations",
  aiAgents: "AI Agents",
  personnel: "Personnel",
  nerisFireReports: "NERIS Fire Reports",
  inspections: "Inspections",
  emsManagement: "EMS Management",
  ems: "EMS Patient Care Reports",
  analytics: "Analytics",
  training: "Training",
};

function cleanDepartmentId(value) {
  const id = text(value, 200);
  if (!id || id.length > 120 || id.includes("/") || id === "." || id === "..") {
    throw new HttpsError("invalid-argument", "departmentId is required.");
  }
  return id;
}

function cleanDocId(value, label = "Record") {
  const id = text(value, 200);
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) throw new HttpsError("invalid-argument", `${label} is required.`);
  return id;
}

/** Request ids come from the browser (crypto.randomUUID) and make retries safe. */
function cleanRequestId(value) {
  const id = text(value, 100);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw new HttpsError("invalid-argument", "requestId is required.");
  return id;
}

function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
}

/** A YYYY-MM-DD date, or "" when empty; throws on anything else. */
function cleanDate(value, label = "Date") {
  const v = text(value, 10);
  if (!v) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new HttpsError("invalid-argument", `${label} must be a date (YYYY-MM-DD).`);
  }
  return v;
}

/** One of `allowed`, or `fallback` (throws when no fallback and the value isn't allowed). */
function cleanEnum(value, allowed, label, fallback) {
  const v = text(value, 80);
  if (allowed.includes(v)) return v;
  if (fallback !== undefined && !v) return fallback;
  throw new HttpsError("invalid-argument", `Choose a ${label} from the list.`);
}

async function assertModuleOn(db, departmentId, moduleKey) {
  if (!moduleKey) return;
  const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
  const modules = ent.data()?.modules;
  if (Array.isArray(modules) && !modules.includes(moduleKey)) {
    throw new HttpsError("permission-denied", `${MODULE_LABELS[moduleKey] || moduleKey} isn't included in your department's plan.`);
  }
}

/**
 * Verify membership, one of `anyOf` (empty = any member), and that the plan includes
 * `moduleKey`. Returns { departmentId, uid, name, email, permissions, can(key), isCreator }.
 */
async function resolveCaller(db, request, { moduleKey, anyOf = [], message = "You don't have permission to do that." }) {
  const departmentId = cleanDepartmentId(request.data?.departmentId);
  if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in to continue.");
  let permissions;
  if (anyOf.length) {
    permissions = await assertMemberPermission(db, departmentId, request.auth, anyOf, message);
  } else {
    await assertDepartmentAccess(db, departmentId, request.auth);
    permissions = await memberPermissions(db, departmentId, request.auth);
  }
  await assertModuleOn(db, departmentId, moduleKey);
  return {
    departmentId,
    uid: request.auth.uid,
    name: text(request.auth.token?.name || request.auth.token?.email, 200) || request.auth.uid,
    email: text(request.auth.token?.email, 200),
    permissions,
    can: (key) => permissions[key] === true,
    isCreator: await isPlatformCreator(db, request.auth),
  };
}

/** One audit event in departments/<id>/<auditCollection>, written with the change (pass the transaction or batch). */
function auditEvent(db, tx, caller, auditCollection, { action, recordType, recordId, summary, details = null }) {
  const ref = db.collection(`departments/${caller.departmentId}/${auditCollection}`).doc();
  const data = {
    id: ref.id,
    action,
    recordType,
    recordId,
    summary: text(summary, 500),
    actorUid: caller.uid,
    actorName: caller.name,
    at: nowIso(),
    ...(details ? { details } : {}),
  };
  if (tx) tx.create(ref, data);
  else return ref.create(data);
  return null;
}

// ---------------------------------------------------------------- Claude

/** Models: the same ones the rest of the app uses. */
const MODELS = { reasoning: "claude-opus-5-5", fast: "claude-sonnet-5-5" };

/** Daily AI allowance per department and feature (platformAiUsage/<dept>_<day>.<feature>). */
const DEFAULT_DAILY_LIMIT = 200;

async function reserveAiUse(db, departmentId, feature, limit = DEFAULT_DAILY_LIMIT) {
  const day = new Date().toISOString().slice(0, 10);
  const ref = db.doc(`platformAiUsage/${departmentId}_${day}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const count = Number(snap.data()?.[feature] || 0);
    if (count >= limit) {
      throw new HttpsError("resource-exhausted", "Your department has reached today's limit for this AI feature. Try again tomorrow.");
    }
    tx.set(ref, { departmentId, day, [feature]: count + 1, updatedAt: nowIso() }, { merge: true });
  });
}

async function releaseAiUse(db, departmentId, feature) {
  const day = new Date().toISOString().slice(0, 10);
  const ref = db.doc(`platformAiUsage/${departmentId}_${day}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const count = Number(snap.data()?.[feature] || 0);
    if (count > 0) tx.set(ref, { [feature]: count - 1, updatedAt: nowIso() }, { merge: true });
  }).catch(() => undefined);
}

/** An Anthropic SDK client for the ANTHROPIC_API_KEY secret's value. */
function anthropicClient(apiKey, { timeout = 90_000 } = {}) {
  if (!apiKey) throw new HttpsError("failed-precondition", "AI features aren't set up yet (missing API key).");
  const Anthropic = require("@anthropic-ai/sdk");
  const AnthropicClient = Anthropic.default || Anthropic;
  return new AnthropicClient({ apiKey, timeout, maxRetries: 2 });
}

/** Turn an Anthropic SDK error into an HttpsError a member can act on. */
function aiError(error, label = "AI request") {
  if (error instanceof HttpsError) return error;
  const Anthropic = require("@anthropic-ai/sdk");
  const C = Anthropic.default || Anthropic;
  if (error instanceof C.RateLimitError) return new HttpsError("resource-exhausted", "The AI service is busy. Try again in a minute.");
  if (error instanceof C.AuthenticationError || error instanceof C.PermissionDeniedError) {
    console.error(`${label}: API key rejected`, error.status);
    return new HttpsError("failed-precondition", "AI features aren't set up correctly. Contact FORGE Public Safety.");
  }
  if (error instanceof C.APIConnectionError) return new HttpsError("unavailable", "Couldn't reach the AI service. Try again.");
  if (error instanceof C.APIError && /credit balance/i.test(String(error.message))) {
    console.error(`${label}: Anthropic account is out of credits`);
    return new HttpsError("failed-precondition", "AI features are paused right now. Contact FORGE Public Safety if this keeps happening.");
  }
  if (error instanceof C.APIError) {
    console.error(`${label}: API error`, error.status, error.message);
    return new HttpsError("internal", "The AI service had a problem. Try again.");
  }
  console.error(`${label} failed`, error);
  return new HttpsError("internal", `${label} failed. Try again.`);
}

/**
 * One structured (JSON-schema) answer from Claude. Returns { data, model }.
 * `content` may be a string or an array of content blocks (text, image, document).
 */
async function structuredJson(client, { system, content, schema, model = MODELS.reasoning, maxTokens = 8000, effort = "medium" }) {
  const response = await client.beta.messages.create({
    model,
    max_tokens: maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort, format: { type: "json_schema", schema } },
    system,
    messages: [{ role: "user", content }],
  });
  const block = (response.content || []).find((b) => b.type === "text");
  if (!block) throw new HttpsError("internal", "The AI returned no answer. Try again.");
  let data;
  try {
    data = JSON.parse(block.text);
  } catch {
    throw new HttpsError("internal", "The AI's answer couldn't be read. Try again.");
  }
  return { data, model: response.model || model };
}

/** Same scrubbing the NERIS narrative uses: no emails, SSNs, phone numbers, dates of birth or named people. */
function scrubFreeText(value, max = 1500) {
  return require("../nerisNarrative").scrubFreeText(value, max);
}

module.exports = {
  text,
  nowIso,
  cleanDepartmentId,
  cleanDocId,
  cleanRequestId,
  cleanDate,
  cleanEnum,
  newId,
  assertModuleOn,
  resolveCaller,
  auditEvent,
  MODELS,
  reserveAiUse,
  releaseAiUse,
  anthropicClient,
  aiError,
  structuredJson,
  scrubFreeText,
};
