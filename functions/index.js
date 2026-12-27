const admin = require("firebase-admin");
const { setGlobalOptions } = require("firebase-functions/v2");
// Staging's Cloud Run quota is 20 vCPU per region and can't be raised yet (not enough usage history). By default
// every function gets a whole vCPU, so a full deploy runs out. On staging each function gets a share sized to its
// memory (256 MiB ≈ 1/6 vCPU, one request at a time). Production is unchanged.
// Keyed off the project id because the Firebase CLI reads these options without loading .env files (it only passes
// GCLOUD_PROJECT and FIREBASE_CONFIG), so FUNCTIONS_SMALL_CPU alone never reached a deploy.
const STAGING_PROJECT_ID = "forge-rms-staging";
if (process.env.GCLOUD_PROJECT === STAGING_PROJECT_ID || process.env.FUNCTIONS_SMALL_CPU === "true") {
  setGlobalOptions({ cpu: "gcf_gen1" });
}
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const twilio = require("twilio");
const { assertDepartmentAccess, assertDepartmentAccessOrPublicGateway, assertMemberPermission, assertPlatformSuperAdmin, isPlatformCreator } = require("./lib/access");
const { DEMO_OUTBOUND_MESSAGE, isDemoDepartment, logDemoOutbound } = require("./lib/demoGuard");
const { safeAppOrigin } = require("./lib/invites");
const { linkMyPersonnelRecord, resolvePersonnelPhones } = require("./lib/personnel");
const { toUsE164 } = require("./lib/phone");
const {
  connectIntegration,
  disconnectIntegration,
  loadIntegration,
  publicStatus,
  syncAlerts,
} = require("./lib/active911Store");
const {
  loadIntegration: loadGoogleApisIntegration,
  publicStatus: googleApisPublicStatus,
  clientConfig: googleApisClientConfig,
  saveIntegration: saveGoogleApisIntegration,
  clearIntegration: clearGoogleApisIntegration,
} = require("./lib/googleApisStore");
const {
  geocodeAddress,
  fetchDirections,
  lookupPlace,
} = require("./lib/googleMapsService");
const { loadPublicAlertDashboard } = require("./lib/alertDashboardPublic");
const { generateDamageFormPdfBuffer } = require("./lib/damageFormPdfGenerator");
const {
  generateHydrantDamagePdfBuffer,
  sendHydrantDamageEmail,
} = require("./lib/hydrantDamageEmail");
const {
  issueHydrantDamageAckToken,
  viewAckPortal,
  submitAckPortal,
} = require("./lib/hydrantDamageAckPortal");

admin.initializeApp();

const twilioAccountSid = defineSecret("TWILIO_ACCOUNT_SID");
const twilioAuthToken = defineSecret("TWILIO_AUTH_TOKEN");
const twilioFromNumber = defineSecret("TWILIO_FROM_NUMBER");

// Email (Resend). Set with: firebase functions:secrets:set RESEND_API_KEY
// Every function that sends email must list it in `secrets`.
const resendApiKey = defineSecret("RESEND_API_KEY");
const EMAIL_SECRETS = [resendApiKey];

function buildSmsBody(message = "", record = {}) {
  const custom = String(message || record.message || "").trim();
  const parts = [
    "FORGE Shift Broadcast",
    record.shift ? `${record.shift}` : "",
    record.dateLabel || record.dayId || "",
    record.position && record.position !== "Any" ? `Role: ${record.position}` : "",
    custom,
    "Accept or decline in the FORGE Employee Portal (Open Vacancies), or call your supervisor.",
  ].filter(Boolean);

  const body = parts.join(" · ");
  return body.length > 480 ? `${body.slice(0, 477)}...` : body;
}

function createTwilioClient(secrets) {
  // Staging (functions/.env.forge-rms-staging): log instead of texting anyone.
  if (process.env.SMS_DELIVERY === "log") {
    return {
      client: {
        messages: {
          create: async ({ to, body }) => {
            console.log("[text not sent: SMS_DELIVERY=log]", JSON.stringify({ to, body }));
            return { sid: "logged", status: "logged" };
          },
        },
      },
      fromNumber: "logged",
    };
  }
  const accountSid = secrets.TWILIO_ACCOUNT_SID;
  const authToken = secrets.TWILIO_AUTH_TOKEN;
  const fromNumber = secrets.TWILIO_FROM_NUMBER;

  if (!accountSid || !authToken || !fromNumber) {
    throw new HttpsError(
      "failed-precondition",
      "Twilio is not configured. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER as Firebase function secrets."
    );
  }

  return {
    client: twilio(accountSid, authToken),
    fromNumber,
  };
}

const SMS_BROADCAST_MAX_RECIPIENTS = 200;
const SMS_BROADCAST_MAX_CHARS = 640;

exports.sendShiftBroadcastSms = onCall(
  {
    secrets: [twilioAccountSid, twilioAuthToken, twilioFromNumber],
    region: "us-central1",
  },
  async (request) => {
    const db = admin.firestore();
    const {
      departmentId = "",
      broadcastId = "",
      personnelIds = [],
      message = "",
      record = {},
    } = request.data || {};

    // Same people who can manage call shifts in the app; one broadcast is capped.
    await assertMemberPermission(db, departmentId, request.auth, ["editSchedule", "manageSystemSettings"],
      "Only schedulers can send shift texts.");
    if (!Array.isArray(personnelIds) || personnelIds.length > SMS_BROADCAST_MAX_RECIPIENTS) {
      throw new HttpsError("invalid-argument", `A shift text can go to at most ${SMS_BROADCAST_MAX_RECIPIENTS} people.`);
    }
    if (String(message || "").length > SMS_BROADCAST_MAX_CHARS) {
      throw new HttpsError("invalid-argument", `Keep the message under ${SMS_BROADCAST_MAX_CHARS} characters.`);
    }

    if (isDemoDepartment(departmentId)) {
      logDemoOutbound("shift text", { broadcastId, recipients: personnelIds.length });
      return {
        broadcastId,
        attempted: personnelIds.length,
        sent: 0,
        skipped: personnelIds.map((personnelId) => ({ personnelId, reason: DEMO_OUTBOUND_MESSAGE })),
        failed: [],
        deliveries: [],
        demo: true,
      };
    }

    const secrets = {
      TWILIO_ACCOUNT_SID: twilioAccountSid.value(),
      TWILIO_AUTH_TOKEN: twilioAuthToken.value(),
      TWILIO_FROM_NUMBER: twilioFromNumber.value(),
    };

    const { client, fromNumber } = createTwilioClient(secrets);
    const targets = await resolvePersonnelPhones(db, departmentId, personnelIds);
    const smsBody = buildSmsBody(message, record);

    const results = {
      broadcastId,
      attempted: 0,
      sent: 0,
      skipped: [],
      failed: [],
      deliveries: [],
    };

    for (const target of targets) {
      results.attempted += 1;

      if (!target.smsOptIn) {
        results.skipped.push({
          personnelId: target.personnelId,
          reason: "SMS opt-out",
        });
        continue;
      }

      const to = toUsE164(target.phone);
      if (!to) {
        results.skipped.push({
          personnelId: target.personnelId,
          reason: "Missing or invalid phone",
        });
        continue;
      }

      try {
        const twilioMessage = await client.messages.create({
          to,
          from: fromNumber,
          body: smsBody,
        });

        results.sent += 1;
        results.deliveries.push({
          personnelId: target.personnelId,
          phone: to,
          sid: twilioMessage.sid,
          status: twilioMessage.status,
        });
      } catch (error) {
        results.failed.push({
          personnelId: target.personnelId,
          phone: to,
          error: error.message || "Twilio send failed",
        });
      }
    }

    return results;
  }
);

exports.pingTwilioConfig = onCall(
  {
    secrets: [twilioAccountSid, twilioAuthToken, twilioFromNumber],
    region: "us-central1",
  },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "" } = request.data || {};
    await assertDepartmentAccess(db, departmentId, request.auth);

    const secrets = {
      TWILIO_ACCOUNT_SID: twilioAccountSid.value(),
      TWILIO_AUTH_TOKEN: twilioAuthToken.value(),
      TWILIO_FROM_NUMBER: twilioFromNumber.value(),
    };

    createTwilioClient(secrets);

    return {
      configured: true,
      fromNumber: secrets.TWILIO_FROM_NUMBER,
    };
  }
);

exports.active911Connect = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const {
      departmentId = "",
      email = "",
      password = "",
      refreshToken = "",
    } = request.data || {};

    await assertPlatformSuperAdmin(db, departmentId, request.auth);

    if (!refreshToken && (!email || !password)) {
      throw new HttpsError(
        "invalid-argument",
        "Provide Active911 email and password, or paste an existing refresh token."
      );
    }

    try {
      const integration = await connectIntegration(db, departmentId, {
        email,
        password,
        refreshToken,
        connectedBy: request.auth.uid,
      });
      return publicStatus(integration);
    } catch (error) {
      throw new HttpsError("failed-precondition", error.message || "Active911 connection failed.");
    }
  }
);

exports.active911Disconnect = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "" } = request.data || {};
    await assertPlatformSuperAdmin(db, departmentId, request.auth);
    return disconnectIntegration(db, departmentId);
  }
);

exports.active911GetStatus = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "" } = request.data || {};
    await assertDepartmentAccess(db, departmentId, request.auth);
    const integration = await loadIntegration(db, departmentId);
    return publicStatus(integration);
  }
);

exports.active911SyncAlerts = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const {
      departmentId = "",
      alertDays = 10,
      alertMinutes = null,
    } = request.data || {};

    await assertDepartmentAccess(db, departmentId, request.auth);

    try {
      const result = await syncAlerts(db, departmentId, {
        alertDays,
        alertMinutes,
        userId: request.auth.uid,
      });
      return {
        ...result,
        status: publicStatus(await loadIntegration(db, departmentId)),
      };
    } catch (error) {
      const integration = await loadIntegration(db, departmentId);
      if (integration?.connected) {
        await db.doc(`departments/${departmentId}/integrations/active911`).set({
          lastError: error.message || "Sync failed",
          updatedAt: new Date().toISOString(),
        }, { merge: true });
      }
      throw new HttpsError("failed-precondition", error.message || "Active911 sync failed.");
    }
  }
);

exports.googleApisGetStatus = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "" } = request.data || {};
    await assertPlatformSuperAdmin(db, departmentId, request.auth);
    const integration = await loadGoogleApisIntegration(db, departmentId);
    return googleApisPublicStatus(integration || {});
  }
);

exports.googleApisGetClientConfig = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "" } = request.data || {};
    await assertDepartmentAccess(db, departmentId, request.auth);
    const integration = await loadGoogleApisIntegration(db, departmentId);
    return googleApisClientConfig(integration || {});
  }
);

exports.googleApisSave = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const {
      departmentId = "",
      mapsJsApiKey,
      geocodingApiKey,
      placesApiKey,
      youtubeDataApiKey,
      defaultMapCenter = "",
      defaultMapZoom,
      removeKeys = [],
    } = request.data || {};

    await assertPlatformSuperAdmin(db, departmentId, request.auth);

    const email = String(request.auth.token?.email || "").trim();
    const integration = await saveGoogleApisIntegration(db, departmentId, {
      mapsJsApiKey,
      geocodingApiKey,
      placesApiKey,
      youtubeDataApiKey,
      defaultMapCenter,
      defaultMapZoom,
      removeKeys: Array.isArray(removeKeys) ? removeKeys : [],
      updatedBy: request.auth.uid,
      updatedByHint: email ? email.replace(/(.{1}).*(@.*)/, "$1***$2") : "",
    });

    return googleApisPublicStatus(integration || {});
  }
);

exports.googleApisClear = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "" } = request.data || {};
    await assertPlatformSuperAdmin(db, departmentId, request.auth);
    return clearGoogleApisIntegration(db, departmentId);
  }
);

exports.alertDashboardPublicView = onCall(
  { region: "us-central1", invoker: "public" },
  async (request) => {
    const db = admin.firestore();
    const { gatewaySlug = "", displayKey = "" } = request.data || {};
    if (!String(gatewaySlug || "").trim()) {
      throw new HttpsError("invalid-argument", "gatewaySlug is required.");
    }
    try {
      return await loadPublicAlertDashboard(db, gatewaySlug, { sync: true, displayKey });
    } catch (error) {
      if (error.code === "permission-denied") throw new HttpsError("permission-denied", error.message);
      console.error("alertDashboardPublicView failed", error);
      throw new HttpsError("not-found", error.message || "Alert dashboard is unavailable.");
    }
  }
);

exports.googleGeocode = onCall(
  { region: "us-central1", invoker: "public" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "", address = "", gatewaySlug = "" } = request.data || {};
    await assertDepartmentAccessOrPublicGateway(db, departmentId, request.auth, gatewaySlug, request.data?.displayKey);
    try {
      return await geocodeAddress(db, departmentId, address);
    } catch (error) {
      throw new HttpsError("failed-precondition", error.message || "Geocoding failed.");
    }
  }
);

exports.googleDirections = onCall(
  { region: "us-central1", invoker: "public" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "", origin = "", destination = "", lat, lng, originLat, originLng, gatewaySlug = "" } = request.data || {};
    await assertDepartmentAccessOrPublicGateway(db, departmentId, request.auth, gatewaySlug, request.data?.displayKey);
    try {
      return await fetchDirections(db, departmentId, {
        origin, destination, lat, lng, originLat, originLng,
      });
    } catch (error) {
      throw new HttpsError("failed-precondition", error.message || "Directions failed.");
    }
  }
);

exports.googlePlacesLookup = onCall(
  { region: "us-central1", invoker: "public" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "", latitude, longitude, address = "", gatewaySlug = "" } = request.data || {};
    await assertDepartmentAccessOrPublicGateway(db, departmentId, request.auth, gatewaySlug, request.data?.displayKey);
    try {
      return await lookupPlace(db, departmentId, { latitude, longitude, address });
    } catch (error) {
      throw new HttpsError("failed-precondition", error.message || "Places lookup failed.");
    }
  }
);

function normalizeWebhookBody(req) {
  let body = req.body;

  if (Buffer.isBuffer(body)) {
    body = body.toString("utf8");
  }

  if (typeof body === "string") {
    const trimmed = body.trim();
    if (!trimmed) return {};
    if (trimmed.startsWith("{")) {
      try {
        return JSON.parse(trimmed);
      } catch {
        // Fall through to urlencoded parsing.
      }
    }
    if (trimmed.includes("=")) {
      const parsed = {};
      new URLSearchParams(trimmed).forEach((value, key) => {
        parsed[key] = value;
      });
      return parsed;
    }
  }

  if (body && typeof body === "object" && !Array.isArray(body)) {
    return { ...body };
  }

  const rawBody = req.rawBody;
  if (Buffer.isBuffer(rawBody)) {
    return normalizeWebhookBody({ body: rawBody.toString("utf8") });
  }
  if (typeof rawBody === "string" && rawBody.trim()) {
    return normalizeWebhookBody({ body: rawBody });
  }

  return {};
}

/**
 * Damage forms are filled in on the platform (Employee Portal and FORGE FIELD)
 * and saved to departments/{id}/damageForms. This builds a printable PDF of one.
 */
exports.getDamageFormPdf = onCall(
  { region: "us-central1" },
  async (request) => {
    const db = admin.firestore();
    const { departmentId = "", recordId = "" } = request.data || {};
    await assertDepartmentAccess(db, departmentId, request.auth);
    if (!recordId) throw new HttpsError("invalid-argument", "Pick a damage form.");

    const snap = await db.doc(`departments/${departmentId}/damageForms/${recordId}`).get();
    if (!snap.exists) throw new HttpsError("not-found", "Damage form record not found.");
    const record = { id: snap.id, ...snap.data() };

    const pdfBuffer = await generateDamageFormPdfBuffer(record);
    return {
      pdfBase64: pdfBuffer.toString("base64"),
      filename: `damage-form-${recordId}.pdf`,
      formTitle: record.formTitle || "Damage Form",
    };
  }
);

const { resolvePersonIdentityViaHub } = require("./lib/forgeHubIdentity");
const academyCallables = require("./lib/academy/callables");

/**
 * Resolve or create permanent forgePersonId via Forge Integration Hub.
 * RMS must call this before creating people when Hub is configured.
 */
exports.resolveForgePersonIdentity = onCall(async (request) => {
  const departmentId = String(request.data?.departmentId || "").trim();
  await assertDepartmentAccess(admin.firestore(), departmentId, request.auth);

  try {
    return await resolvePersonIdentityViaHub(admin.firestore(), departmentId, request.data?.person || {});
  } catch (error) {
    console.error("resolveForgePersonIdentity failed", {
      departmentId,
      message: error instanceof Error ? error.message : String(error),
      cause: error?.cause?.code || error?.cause?.message || undefined,
    });
    throw new HttpsError(
      "internal",
      error instanceof Error ? error.message : "Identity resolve failed."
    );
  }
});

function wrapAcademy(handler) {
  return onCall(async (request) => {
    try {
      return await handler(admin.firestore(), request);
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      throw new HttpsError(
        "internal",
        error instanceof Error ? error.message : "Academy integration error."
      );
    }
  });
}

exports.listAcademyConnections = wrapAcademy(academyCallables.handleListAcademyConnections);
exports.upsertAcademyConnection = wrapAcademy(academyCallables.handleUpsertAcademyConnection);
exports.testAcademyConnection = wrapAcademy(academyCallables.handleTestAcademyConnection);
exports.setPrimaryAcademyConnection = wrapAcademy(academyCallables.handleSetPrimaryAcademyConnection);
exports.disableAcademyConnection = wrapAcademy(academyCallables.handleDisableAcademyConnection);
exports.disconnectAcademyConnection = wrapAcademy(academyCallables.handleDisconnectAcademyConnection);
exports.listAcademyAuditLogs = wrapAcademy(academyCallables.handleListAcademyAuditLogs);
exports.migrateLegacyForgeAcademySettings = wrapAcademy(academyCallables.handleMigrateLegacyForgeAcademySettings);
exports.academyFindStudent = wrapAcademy((db, req) => academyCallables.handleAcademyPersonAction(db, req, "findStudent"));
exports.academyGetTranscript = wrapAcademy((db, req) => academyCallables.handleAcademyPersonAction(db, req, "getTranscript"));
exports.academyGetCompletions = wrapAcademy((db, req) => academyCallables.handleAcademyPersonAction(db, req, "getCourseCompletions"));
exports.academyGetCertificates = wrapAcademy((db, req) => academyCallables.handleAcademyPersonAction(db, req, "getCertificates"));
exports.academyGetEnrollments = wrapAcademy((db, req) => academyCallables.handleAcademyPersonAction(db, req, "getEnrollments"));
exports.academySubmitEnrollment = wrapAcademy((db, req) => academyCallables.handleAcademyPersonAction(db, req, "submitEnrollment"));
exports.academySyncPerson = wrapAcademy((db, req) => academyCallables.handleAcademyPersonAction(db, req, "syncPerson"));
exports.listAcademyLinks = wrapAcademy(academyCallables.handleListAcademyLinks);
exports.linkAcademyPerson = wrapAcademy(academyCallables.handleLinkAcademyPerson);
exports.unlinkAcademyPerson = wrapAcademy(academyCallables.handleUnlinkAcademyPerson);
exports.resolveAcademyMatchConflict = wrapAcademy(academyCallables.handleResolveAcademyMatchConflict);
exports.replayAcademyEvent = wrapAcademy(academyCallables.handleReplayAcademyEvent);
exports.ingestAcademyEvent = wrapAcademy(academyCallables.handleIngestAcademyEvent);
exports.listMyAcademyTraining = wrapAcademy(academyCallables.handleListMyAcademyTraining);

const {
  upsertAcademyEnrollment,
  upsertAcademyCompletion,
} = require("./lib/academy/academyTrainingSync");

function readIntegrationSecret(req) {
  return String(req.get("x-integration-secret") || req.get("X-Integration-Secret") || "").trim();
}

async function assertAcademyWebhookSecret(db, secretHeader, body = {}) {
  const expectedCandidates = [];
  const platformSnap = await db.doc("platformConfig/main").get().catch(() => ({ exists: false }));
  if (platformSnap.exists) {
    const fa = platformSnap.data()?.forgeAcademy || {};
    if (fa.webhookSecret) expectedCandidates.push(String(fa.webhookSecret).trim());
    if (fa.hubSecret) expectedCandidates.push(String(fa.hubSecret).trim());
    if (fa.outboundSecret) expectedCandidates.push(String(fa.outboundSecret).trim());
  }

  const departmentId = String(body.departmentId || body.forgeDepartmentId || "").trim();
  if (departmentId && departmentId !== "forge-platform") {
    const [deptSnap, secretSnap] = await Promise.all([
      db.doc(`departments/${departmentId}/settings/main`).get().catch(() => ({ exists: false })),
      db.doc(`departments/${departmentId}/integrations/forgeAcademyHub`).get().catch(() => ({ exists: false })),
    ]);
    for (const snap of [deptSnap, secretSnap]) {
      if (!snap.exists) continue;
      const fa = snap === deptSnap ? snap.data()?.forgeAcademy || {} : snap.data() || {};
      if (fa.webhookSecret) expectedCandidates.push(String(fa.webhookSecret).trim());
      if (fa.hubSecret) expectedCandidates.push(String(fa.hubSecret).trim());
      if (fa.outboundSecret) expectedCandidates.push(String(fa.outboundSecret).trim());
    }
  }

  const expected = expectedCandidates.filter(Boolean);
  // No secret configured means nobody can post training records (it used to let anyone in).
  if (!expected.length) return false;
  return expected.includes(String(secretHeader || "").trim());
}

/** Academy → RMS: student registered in a course (My Training). */
exports.trainingRegisteredWebhook = onRequest({ invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed." });
    return;
  }
  try {
    const db = admin.firestore();
    const body = normalizeWebhookBody(req);
    const allowed = await assertAcademyWebhookSecret(db, readIntegrationSecret(req), body);
    if (!allowed) {
      res.status(401).json({ error: "Invalid integration secret." });
      return;
    }
    const result = await upsertAcademyEnrollment(db, body);
    res.status(result.ok ? 200 : 422).json(result);
  } catch (error) {
    console.error("trainingRegisteredWebhook failed", error);
    res.status(500).json({
      error: error instanceof Error ? error.message : "Enrollment webhook failed.",
    });
  }
});

/** Academy → RMS: course completed / certificate released. */
exports.trainingCompletedWebhook = onRequest({ invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed." });
    return;
  }
  try {
    const db = admin.firestore();
    const body = normalizeWebhookBody(req);
    const allowed = await assertAcademyWebhookSecret(db, readIntegrationSecret(req), body);
    if (!allowed) {
      res.status(401).json({ error: "Invalid integration secret." });
      return;
    }
    const result = await upsertAcademyCompletion(db, body);
    res.status(result.ok ? 200 : 422).json(result);
  } catch (error) {
    console.error("trainingCompletedWebhook failed", error);
    res.status(500).json({
      error: error instanceof Error ? error.message : "Training completed webhook failed.",
    });
  }
});

/**
 * Send a hydrant damage report email with PDF attachment (Resend, same
 * settings as the rest of the platform; see lib/hydrantDamageEmail.js).
 * Never claims success unless the provider accepts the message. In log-only
 * mode (EMAIL_DELIVERY=log) or with no provider configured it reports
 * accepted:false with a plain reason.
 */
exports.sendHydrantDamageReport = onCall(
  {
    region: "us-central1",
    secrets: EMAIL_SECRETS,
  },
  async (request) => {
    const db = admin.firestore();
    const {
      departmentId = "",
      reportId = "",
      attemptId = "",
      idempotencyKey = "",
      departmentName = "",
      subject = "",
      bodyText = "",
    } = request.data || {};

    await assertDepartmentAccess(db, departmentId, request.auth);
    if (!reportId) {
      throw new HttpsError("invalid-argument", "reportId is required.");
    }

    const reportRef = db.doc(`departments/${departmentId}/hydrantDamageReports/${reportId}`);
    const reportSnap = await reportRef.get();
    if (!reportSnap.exists) {
      throw new HttpsError("not-found", "Damage report not found.");
    }
    const report = { id: reportSnap.id, ...reportSnap.data() };

    if (idempotencyKey && report.lastSendIdempotencyKey === idempotencyKey && report.providerMessageId) {
      return {
        accepted: true,
        emailStatus: report.emailStatus || "accepted",
        providerMessageId: report.providerMessageId,
        providerStatus: "idempotent",
        duplicate: true,
      };
    }

    const recipients = Array.isArray(report.recipientSnapshot)
      ? report.recipientSnapshot.map((row) => String(row.email || "").trim()).filter(Boolean)
      : [];
    if (!recipients.length) {
      throw new HttpsError("failed-precondition", "Report has no recipient emails.");
    }
    if (!String(report.description || "").trim()) {
      throw new HttpsError("failed-precondition", "Report description is required.");
    }

    const pdfBuffer = await generateHydrantDamagePdfBuffer(report, {
      departmentName: departmentName || "Fire Department",
    });

    if (isDemoDepartment(departmentId)) {
      logDemoOutbound("hydrant damage report", { reportId, to: recipients });
      if (attemptId) {
        await db.doc(`departments/${departmentId}/hydrantDamageEmailAttempts/${attemptId}`).set({
          status: "logged",
          providerStatus: "demo",
          error: DEMO_OUTBOUND_MESSAGE,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      return { accepted: false, error: DEMO_OUTBOUND_MESSAGE, providerStatus: "demo", providerMessageId: "" };
    }

    // Only our own app addresses: the link goes to a water utility, so it must
    // never point at a site the caller chose.
    const origin = safeAppOrigin(
      request.data?.origin
      || process.env.RMS_APP_ORIGIN
      || "https://app.forgeresponder.com"
    ).replace(/\/$/, "");
    const ackToken = await issueHydrantDamageAckToken(db, {
      departmentId,
      reportId,
      origin,
    });
    const bodyWithAck = `${bodyText || "A hydrant damage report PDF is attached."}

Secure acknowledgment link (expires ${ackToken.expiresAt}):
${ackToken.url}

Do not forward this link outside your utility. Internal fire-department notes are never included.`;

    const sendResult = await sendHydrantDamageEmail({
      to: recipients,
      // Replies go to the firefighter who sent it, not the no-reply sender.
      replyTo: String(request.auth?.token?.email || "").trim(),
      subject: subject || `Hydrant Damage Report ${report.reportNumber || reportId}`,
      text: bodyWithAck,
      pdfBuffer,
      filename: `${report.reportNumber || reportId}.pdf`,
    });

    if (attemptId) {
      await db.doc(`departments/${departmentId}/hydrantDamageEmailAttempts/${attemptId}`).set({
        status: sendResult.ok ? "accepted" : (sendResult.outcome === "logged" ? "logged" : "failed"),
        providerStatus: sendResult.outcome === "sent" ? String(sendResult.status || "") : sendResult.outcome,
        providerMessageId: sendResult.providerMessageId || "",
        error: sendResult.ok ? "" : (sendResult.errorText || "The email provider rejected the message."),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    if (!sendResult.ok) {
      return {
        accepted: false,
        error: sendResult.errorText || "The email provider rejected the message.",
        providerStatus: sendResult.outcome === "failed" ? String(sendResult.status || "failed") : sendResult.outcome,
        providerMessageId: sendResult.providerMessageId || "",
      };
    }

    await reportRef.set({
      lastSendIdempotencyKey: idempotencyKey || "",
      providerMessageId: sendResult.providerMessageId || "",
      emailStatus: "accepted",
      acknowledgmentPortalUrl: ackToken.url,
      acknowledgmentTokenExpiresAt: ackToken.expiresAt,
      updatedAt: new Date().toISOString(),
    }, { merge: true });

    return {
      accepted: true,
      emailStatus: "accepted",
      providerStatus: String(sendResult.status || "202"),
      providerMessageId: sendResult.providerMessageId || "",
      acknowledgmentPortalUrl: ackToken.url,
    };
  }
);

/**
 * Public utility acknowledgment portal — view report snapshot (no internal notes).
 */
exports.hydrantDamageAckPortalView = onCall(
  {
    region: "us-central1",
    invoker: "public",
  },
  async (request) => {
    const db = admin.firestore();
    try {
      return await viewAckPortal(db, request.data?.token || "");
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      console.error("hydrantDamageAckPortalView failed", error);
      throw new HttpsError("internal", error?.message || "Unable to open acknowledgment portal.");
    }
  }
);

/**
 * Public utility acknowledgment portal — submit ack / repair update.
 */
exports.hydrantDamageAckPortalSubmit = onCall(
  {
    region: "us-central1",
    invoker: "public",
  },
  async (request) => {
    const db = admin.firestore();
    try {
      return await submitAckPortal(db, request.data?.token || "", request.data || {});
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      console.error("hydrantDamageAckPortalSubmit failed", error);
      throw new HttpsError("internal", error?.message || "Unable to submit acknowledgment.");
    }
  }
);


// ---------------------------------------------------------------------------
// Department user invites (Phase 1). Memberships are created server-side only.
// ---------------------------------------------------------------------------
const invites = require("./lib/invites");

exports.createDepartmentInvite = onCall({ secrets: EMAIL_SECRETS }, async (request) =>
  invites.createInvite(admin.firestore(), request));

exports.revokeDepartmentInvite = onCall(async (request) =>
  invites.revokeInvite(admin.firestore(), request));

exports.acceptDepartmentInvite = onCall(async (request) =>
  invites.acceptInvite(admin.firestore(), request));

exports.previewDepartmentInvite = onCall({ invoker: "public" }, async (request) =>
  invites.previewInvite(admin.firestore(), request));

// Forge Admin: Forge staff fixing a department's users while working one of its open
// help requests. Each action is noted on the request and logged. See staffMembers.js.
const staffMembers = require("./lib/staffMembers");
const staffCall = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) => handler(admin.firestore(), request));

exports.staffOpenTickets = staffCall(staffMembers.openTickets);
exports.staffInviteMember = onCall({ secrets: EMAIL_SECRETS }, (request) => staffMembers.inviteMember(admin.firestore(), request));
exports.staffSetMemberStatus = staffCall(staffMembers.setMemberStatus);
exports.staffSetMemberRoles = staffCall(staffMembers.setMemberRoles);
exports.staffSendPasswordReset = onCall({ secrets: EMAIL_SECRETS }, (request) =>
  staffMembers.sendPasswordReset(admin.firestore(), admin.auth(), request));
exports.staffResetTwoFactor = onCall((request) => staffMembers.resetTwoFactor(admin.firestore(), admin.auth(), request));

// System Admin "Create account": Auth user + membership + grants together
// (manageUsers; links to an existing Auth user with the same email).
const departmentUsers = require("./lib/departmentUsers");

exports.createDepartmentUser = onCall({ secrets: EMAIL_SECRETS }, async (request) =>
  departmentUsers.createDepartmentUser(admin.firestore(), admin.auth(), request));

// Members link their own personnel record only through here (matched by verified email).
exports.linkMyPersonnelRecord = onCall(async (request) =>
  linkMyPersonnelRecord(admin.firestore(), request));

// ---------------------------------------------------------------------------
// Department subdomains (<department>.forgeresponder.com) on Firebase Hosting.
// ---------------------------------------------------------------------------
const departmentDomains = require("./lib/departmentDomains");

exports.registerDepartmentDomain = onCall(async (request) =>
  departmentDomains.registerDepartmentDomain(admin.firestore(), request));

exports.departmentDomainStatus = onCall(async (request) =>
  departmentDomains.departmentDomainStatus(admin.firestore(), request));

// ---------------------------------------------------------------------------
// Billing lifecycle (manual/check billing): daily reminders, past-due marking,
// complimentary renewals. Suspension stays a manual Creator Console decision.
// ---------------------------------------------------------------------------
const { onSchedule } = require("firebase-functions/v2/scheduler");
const billingLifecycle = require("./lib/billingLifecycle");

exports.billingLifecycleDaily = onSchedule(
  { schedule: "every day 08:00", timeZone: billingLifecycle.TIME_ZONE, retryCount: 1, secrets: EMAIL_SECRETS },
  async () => {
    const result = await billingLifecycle.runBillingLifecycle(admin.firestore());
    console.log(`Billing lifecycle ${result.today}: ${result.actions.length} action(s)`, result.actions.map((a) => `${a.departmentId}:${a.kind}`));
    // Nightly safety net: re-derive every department's entitlements.
    await entitlements.refreshAll(admin.firestore());
  }
);

exports.previewBillingLifecycle = onCall(async (request) =>
  billingLifecycle.previewBillingLifecycle(admin.firestore(), request));

// Creator-only: send a test email to yourself to confirm email delivery works.
const { sendTestEmail } = require("./lib/emailTest");
exports.sendTestEmail = onCall({ secrets: EMAIL_SECRETS }, async (request) =>
  sendTestEmail(admin.firestore(), request));

// Email-address verification, sent from our own mailer (Forge Public Safety)
// rather than Firebase's default sender.
const emailVerification = require("./lib/emailVerification");
exports.sendAccountVerificationEmail = onCall({ secrets: EMAIL_SECRETS }, async (request) =>
  emailVerification.sendVerificationEmail(admin.firestore(), admin.auth(), request));

// ---------------------------------------------------------------------------
// Creator Console: per-department usage and data export (creator only).
// ---------------------------------------------------------------------------
const platformConsole = require("./lib/platformConsole");

exports.departmentUsage = onCall({ memory: "512MiB", timeoutSeconds: 120 }, async (request) =>
  platformConsole.departmentUsage(admin.firestore(), admin.storage().bucket(), request));

exports.exportDepartmentData = onCall({ memory: "1GiB", timeoutSeconds: 540 }, async (request) =>
  platformConsole.exportDepartmentData(admin.firestore(), admin.storage().bucket(), request));

// ---------------------------------------------------------------------------
// Forge Admin: department lifecycle (create, suspend, reactivate, archive,
// restore) and the delete safeguard. Platform staff only; see tenantLifecycle.js.
// ---------------------------------------------------------------------------
const tenantLifecycle = require("./lib/tenantLifecycle");
const lifecycleCall = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) => handler(admin.firestore(), request));
exports.platformCreateDepartment = lifecycleCall(tenantLifecycle.createDepartment);
exports.platformSetDepartmentStatus = lifecycleCall(tenantLifecycle.setDepartmentStatus);
exports.platformDepartmentDeletionStatus = lifecycleCall(tenantLifecycle.departmentDeletionStatus);
exports.platformRequestDepartmentDeletion = lifecycleCall(tenantLifecycle.requestDepartmentDeletion);
exports.platformApproveDepartmentDeletion = lifecycleCall(tenantLifecycle.approveDepartmentDeletion);
exports.platformCancelDepartmentDeletion = lifecycleCall(tenantLifecycle.cancelDepartmentDeletion);
exports.platformExecuteDepartmentDeletion = onCall({ memory: "1GiB", timeoutSeconds: 540 }, (request) =>
  tenantLifecycle.executeDepartmentDeletion(admin.firestore(), admin.storage().bucket(), request));

// ---------------------------------------------------------------------------
// Forge Admin: a department's plan, billing, module and limit overrides
// (owners, creators, billing staff; each with a reason). See tenantPlans.js.
// The entitlements triggers below pick the changes up.
// ---------------------------------------------------------------------------
const tenantPlans = require("./lib/tenantPlans");
const planCall = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) => handler(admin.firestore(), request));
exports.platformSetDepartmentPlan = planCall(tenantPlans.setPlan);
exports.platformSetDepartmentBilling = planCall(tenantPlans.setBilling);
exports.platformSetDepartmentModule = planCall(tenantPlans.setModule);
exports.platformSetDepartmentLimit = planCall(tenantPlans.setLimit);

// ---- Entitlements (plan modules and limits, enforced by firestore.rules) ----
// platformEntitlements/<departmentId> is derived from the subscription, plan,
// department settings (disabledModules) and usage; these keep it current.
const entitlements = require("./lib/entitlements");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");

const refreshEntitlementsFor = (departmentId) =>
  entitlements.refreshDepartment(admin.firestore(), departmentId)
    .catch((error) => console.error(`Entitlements refresh failed for ${departmentId}`, error));

exports.entitlementsOnSubscription = onDocumentWritten("platformSubscriptions/{departmentId}", (event) =>
  refreshEntitlementsFor(event.params.departmentId));

exports.entitlementsOnPlan = onDocumentWritten("platformSubscriptionPlans/{planId}", (event) =>
  entitlements.refreshForPlan(admin.firestore(), event.params.planId));

exports.entitlementsOnSettings = onDocumentWritten("departments/{departmentId}/settings/main", (event) => {
  if (!entitlements.modulesChanged(event.data?.before?.data(), event.data?.after?.data())) return null;
  return refreshEntitlementsFor(event.params.departmentId);
});

exports.entitlementsOnProfile = onDocumentWritten("departments/{departmentId}/profile/main", (event) => {
  if (!entitlements.stationsChanged(event.data?.before?.data(), event.data?.after?.data())) return null;
  return refreshEntitlementsFor(event.params.departmentId);
});

exports.entitlementsOnMembers = onDocumentWritten("departments/{departmentId}/users/{uid}", (event) =>
  refreshEntitlementsFor(event.params.departmentId));

// departments/<id>/memberGrants/<uid>: each member's permissions, which the
// Firestore rules check. Kept current when a membership or a role changes.
const memberGrants = require("./lib/memberGrants");

exports.memberGrantsOnMember = onDocumentWritten("departments/{departmentId}/users/{uid}", (event) =>
  memberGrants.refreshMember(admin.firestore(), event.params.departmentId, event.params.uid)
    .catch((error) => console.error(`Member grant refresh failed for ${event.params.departmentId}/${event.params.uid}`, error)));

exports.memberGrantsOnRole = onDocumentWritten("departments/{departmentId}/roles/{roleId}", (event) => {
  if (!memberGrants.rolePermissionsChanged(event.data?.before?.data(), event.data?.after?.data())) return null;
  return memberGrants.refreshDepartment(admin.firestore(), event.params.departmentId)
    .catch((error) => console.error(`Member grant refresh failed for ${event.params.departmentId}`, error));
});

exports.entitlementsOnPersonnel = onDocumentWritten(
  `departments/{departmentId}/lists/${entitlements.PERSONNEL_LIST}/items/{itemId}`,
  (event) => {
    // Only adds and removes change the count.
    if (event.data?.before?.exists && event.data?.after?.exists) return null;
    return refreshEntitlementsFor(event.params.departmentId);
  }
);

/**
 * Creators: clear someone's two-factor setup (lost phone). They sign in with
 * their password next time and set it up again. Your own account: use
 * scripts/two-factor.mjs --reset instead, so you can't lock yourself out here.
 */
exports.resetTwoFactor = onCall(async (request) => {
  const db = admin.firestore();
  if (!(await isPlatformCreator(db, request.auth))) {
    throw new HttpsError("permission-denied", "Only platform creators (signed in with two-factor) can reset two-factor.");
  }
  const email = String(request.data?.email || "").trim().toLowerCase();
  if (!email) throw new HttpsError("invalid-argument", "Enter the person's email address.");
  let user;
  try {
    user = await admin.auth().getUserByEmail(email);
  } catch {
    throw new HttpsError("not-found", "No account uses that email address.");
  }
  if (user.uid === request.auth.uid) {
    throw new HttpsError("failed-precondition", "Reset your own two-factor with scripts/two-factor.mjs.");
  }
  await admin.auth().updateUser(user.uid, { multiFactor: { enrolledFactors: null } });
  await admin.auth().revokeRefreshTokens(user.uid);
  await db.collection("platformAuditLogs").add({
    action: "security.two-factor-reset",
    module: "Creator Console",
    recordId: user.uid,
    summary: `Reset two-factor login for ${email}`,
    actorUid: request.auth.uid,
    actorName: request.auth.token?.email || "",
    created_at: new Date().toISOString(),
  });
  return { email, cleared: true };
});

/** Creators: re-derive every department's entitlements now. */
exports.refreshEntitlements = onCall({ timeoutSeconds: 300 }, async (request) => {
  if (!request.auth?.uid || !(await isPlatformCreator(admin.firestore(), request.auth))) {
    throw new HttpsError("permission-denied", "Only platform creators can refresh entitlements.");
  }
  const results = await entitlements.refreshAll(admin.firestore());
  return { count: results.length };
});

// ---- ePCR: server-side NEMSIS check of a patient care report (XSD-level + national Schematron).
// PHI: never log the report or findings.
const pcrCheck = require("./lib/nemsis/pcrCheck");
const nemsisCore = require("./lib/nemsis/generated/nemsisCore.cjs");
const { memberPermissions } = require("./lib/access");

const nemsisStateProfiles = require("./lib/nemsisStateProfiles");
const nemsisStateStore = require("./lib/nemsisStateStore");
const nemsisStateWorker = require("./lib/nemsisStateWorker");

/**
 * The department's state NEMSIS connection and its state's active Schematron, so the check on post matches what
 * the state will run (NEMSIS requires state Schematron to be loaded at runtime). Without a connection, or if the
 * profile can't be loaded, the national rules alone apply (logged, never silently claimed as a state check).
 */
async function stateCheckContext(db, departmentId) {
  try {
    const connection = await nemsisStateStore.loadConnection(db, departmentId);
    if (!connection?.stateCode) return { connection: null, extraSchematron: [] };
    const profile = await nemsisStateProfiles.loadActiveProfile(db, admin.storage().bucket(), connection.stateCode);
    return { connection, extraSchematron: nemsisStateProfiles.extraSchematronFrom(profile, "EMSDataSet") };
  } catch (error) {
    console.error("state profile unavailable", departmentId, error?.code || error?.name || "");
    return { connection: null, extraSchematron: [] };
  }
}

exports.checkPcr = onCall({ memory: "1GiB", timeoutSeconds: 120 }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  const pcrId = String(request.data?.pcrId || "").trim();
  await assertDepartmentAccess(db, departmentId, request.auth);
  if (!pcrId || pcrId.includes("/")) throw new HttpsError("invalid-argument", "Choose a report.");

  const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
  const modules = ent.data()?.modules;
  if (Array.isArray(modules) && !modules.includes("ems")) {
    throw new HttpsError("permission-denied", "Patient care reports aren't included in your department's plan.");
  }

  const ref = db.doc(`departments/${departmentId}/pcrs/${pcrId}`);
  const [snap, userSnap, settingsSnap, creator] = await Promise.all([
    ref.get(),
    db.doc(`departments/${departmentId}/users/${request.auth.uid}`).get(),
    db.doc(`departments/${departmentId}/settings/ems`).get(),
    isPlatformCreator(db, request.auth),
  ]);
  // Same answer for "missing" and "not yours", so report ids can't be probed.
  const denied = new HttpsError("not-found", "That report isn't available to you.");
  if (!snap.exists) throw denied;
  const pcr = snap.data();
  const permissions = creator ? {} : await memberPermissions(db, departmentId, request.auth);
  if (!pcrCheck.canReadPcr(pcr, {
    uid: request.auth.uid,
    permissions,
    isAdmin: invites.isAdminMembership(userSnap.data() || {}),
    isCreator: creator,
  })) throw denied;

  let result;
  try {
    const state = await stateCheckContext(db, departmentId);
    result = await pcrCheck.runPcrCheck({ pcr, settings: settingsSnap.data() || {}, extraSchematron: state.extraSchematron });
  } catch (error) {
    console.error("checkPcr failed", error?.code || "", departmentId, pcrId);
    throw new HttpsError("internal", "The NEMSIS check couldn't run. Try again.");
  }
  const at = new Date().toISOString();
  await ref.set({ nemsisCheck: pcrCheck.checkStamp(result, { at, byUid: request.auth.uid, trigger: "manual" }) }, { merge: true });
  await db.collection(`departments/${departmentId}/auditLogs`).add({
    action: "pcr.nemsis-check",
    module: "EMS",
    recordId: pcrId,
    summary: `NEMSIS check: ${result.errorCount} error(s), ${result.warningCount} warning(s)`,
    actorUid: request.auth.uid,
    actorName: request.auth.token?.email || "",
    created_at: at,
  }).catch(() => undefined);
  return result;
});

// A report posted from FORGE FIELD gets the full server check (national + state Schematron) right away; the
// result (counts only) is stamped on the report so supervisors see posted reports that need review.
async function recordPosting(db, departmentId, pcrId, after) {
  const ref = db.doc(`departments/${departmentId}/pcrs/${pcrId}`);
  // Same value as the browser's contentHash (SHA-256 of the canonical JSON), with Node's crypto.
  const postedHash = require("node:crypto").createHash("sha256").update(nemsisCore.canonicalJson(after.nemsis || {})).digest("hex");
  const open = after.amendment?.open && after.amendment.revisionId ? after.amendment : null;
  let changes = null;
  if (open) {
    const revision = await ref.collection("revisions").doc(String(open.revisionId)).get();
    if (revision.exists) changes = nemsisCore.diffPcr(revision.data().nemsis || {}, after.nemsis || {});
  }
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() || {};
    if (current.status !== "posted" || (current.postedAt || "") !== (after.postedAt || "")) return;
    const patch = { postedHash };
    if (open && current.amendment?.open) {
      const count = Number(current.amendments || 0) + 1;
      tx.set(ref.collection("revisions").doc(`amendment-${count}`), pcrCheck.amendmentRevision({
        count, open, changes: changes || [], after: current, at: new Date().toISOString(),
      }));
      Object.assign(patch, { amendments: count, lastAmendedAt: current.postedAt || "", amendment: require("firebase-admin/firestore").FieldValue.delete() });
    }
    tx.set(ref, patch, { merge: true });
  });
}

exports.checkPcrOnPost = onDocumentWritten(
  { document: "departments/{departmentId}/pcrs/{pcrId}", memory: "1GiB", timeoutSeconds: 120 },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!pcrCheck.shouldCheckOnPost(before, after)) return null;
    const { departmentId, pcrId } = event.params;
    const db = admin.firestore();
    // Tamper check and amendments: every posting stores a hash of its content; a re-post after an unlock records
    // what changed against the posted version kept when it was unlocked (pcrs/{id}/revisions, never edited).
    try {
      await recordPosting(db, departmentId, pcrId, after);
    } catch (error) {
      console.error("checkPcrOnPost amendment record failed", error?.code || error?.name || "", departmentId, pcrId);
    }
    try {
      const settingsSnap = await db.doc(`departments/${departmentId}/settings/ems`).get();
      const state = await stateCheckContext(db, departmentId);
      const result = await pcrCheck.runPcrCheck({ pcr: after, settings: settingsSnap.data() || {}, extraSchematron: state.extraSchematron });
      const stamp = {
        ...pcrCheck.checkStamp(result, { at: new Date().toISOString(), trigger: "post", postedAt: after.postedAt || "" }),
        stateRules: state.extraSchematron.length,
      };
      // Only if it is still the same posting (an unlock in between makes this result stale). A checked report on an
      // operational state connection is queued for the state in the same write.
      await db.runTransaction(async (tx) => {
        const ref = db.doc(`departments/${departmentId}/pcrs/${pcrId}`);
        const now = await tx.get(ref);
        const current = now.data() || {};
        if (current.status !== "posted" || (current.postedAt || "") !== (after.postedAt || "")) return;
        const queued = nemsisStateWorker.queuePatch({ ...current, nemsisCheck: stamp }, state.connection);
        tx.set(ref, { nemsisCheck: stamp, ...(queued || {}) }, { merge: true });
      });
    } catch (error) {
      // No report contents in logs (PHI).
      console.error("checkPcrOnPost failed", error?.code || error?.name || "", departmentId, pcrId);
    }
    return null;
  },
);

// ---- State NEMSIS submission (functions/lib/nemsisState*.js). Profiles and connections are managed by FORGE staff;
// departments see status and can send or check a posted report. Credentials live in Secret Manager.
const nemsisStateCallables = require("./lib/nemsisStateCallables");
const { getSecretStore } = require("./lib/secretStore");

exports.nemsisStateAdmin = onCall({ memory: "1GiB", timeoutSeconds: 300 }, async (request) =>
  nemsisStateCallables.handleAdmin(admin.firestore(), admin.storage().bucket(), request, { secrets: getSecretStore() }));

exports.nemsisStatePcrAction = onCall({ memory: "1GiB", timeoutSeconds: 120 }, async (request) =>
  nemsisStateCallables.handlePcrAction(admin.firestore(), admin.storage().bucket(), request, { secrets: getSecretStore() }));

// Sends queued reports, polls reports the state is still processing, and sends the agency DEMDataSet.
exports.nemsisStateWorker = onSchedule(
  { schedule: "every 10 minutes", memory: "1GiB", timeoutSeconds: 540 },
  async () => {
    const results = await nemsisStateWorker.runWorker(admin.firestore(), admin.storage().bucket(), { secrets: getSecretStore() });
    // Counts and ids only.
    console.info("nemsis-state worker", JSON.stringify(results));
  },
);

// The agency's DEMDataSet is sent again whenever its EMS settings change.
exports.nemsisStateDemOnSettings = onDocumentWritten("departments/{departmentId}/settings/{docId}", async (event) => {
  if (!["ems", "emsDem"].includes(event.params.docId)) return null;
  const db = admin.firestore();
  const connection = await nemsisStateStore.loadConnection(db, event.params.departmentId);
  if (!connection?.operational || connection.demStatus?.status === "queued") return null;
  await nemsisStateStore.updateConnection(db, event.params.departmentId, {
    demStatus: { ...(connection.demStatus || {}), status: "queued", at: new Date().toISOString(), trigger: "settings-changed" },
  });
  return null;
});

// ---- AI narrative drafts for NERIS reports (Claude). Set the key with:
// firebase functions:secrets:set ANTHROPIC_API_KEY
const anthropicApiKey = defineSecret("ANTHROPIC_API_KEY");
const nerisNarrative = require("./lib/nerisNarrative");

exports.draftNerisNarrative = onCall(
  { secrets: [anthropicApiKey], timeoutSeconds: 120, memory: "512MiB" },
  async (request) => {
    const db = admin.firestore();
    const departmentId = String(request.data?.departmentId || "").trim();
    await assertDepartmentAccess(db, departmentId, request.auth);

    const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
    const modules = ent.data()?.modules;
    if (Array.isArray(modules) && !modules.includes("nerisFireReports")) {
      throw new HttpsError("permission-denied", "NERIS reports aren't included in your department's plan.");
    }

    const report = request.data?.report;
    if (!report || typeof report !== "object") {
      throw new HttpsError("invalid-argument", "Open a report first.");
    }
    const style = ["standard", "concise", "detailed"].includes(request.data?.style) ? request.data.style : "standard";
    const key = anthropicApiKey.value();
    if (!key) throw new HttpsError("failed-precondition", "AI narratives aren't set up yet (missing API key).");

    await nerisNarrative.reserveDailyUse(db, departmentId);

    const Anthropic = require("@anthropic-ai/sdk");
    const AnthropicClient = Anthropic.default || Anthropic;
    const client = new AnthropicClient({ apiKey: key, timeout: 90_000, maxRetries: 2 });
    try {
      const result = await nerisNarrative.draftNarrative(client, {
        report,
        notes: String(request.data?.notes || ""),
        style,
        existingNarrative: String(request.data?.existingNarrative || ""),
      });
      await db.collection(`departments/${departmentId}/auditLogs`).add({
        action: "neris.ai-narrative-draft",
        module: "NERIS",
        recordId: String(report.id || ""),
        summary: `AI narrative draft for ${String(report.reportNumber || "report")}`,
        actorUid: request.auth.uid,
        actorName: request.auth.token?.email || "",
        model: result.model,
        created_at: new Date().toISOString(),
      }).catch(() => undefined);
      return result;
    } catch (error) {
      await nerisNarrative.releaseDailyUse(db, departmentId).catch(() => undefined);
      if (error instanceof HttpsError) throw error;
      if (error instanceof AnthropicClient.RateLimitError) {
        throw new HttpsError("resource-exhausted", "The AI service is busy. Try again in a minute.");
      }
      if (error instanceof AnthropicClient.AuthenticationError || error instanceof AnthropicClient.PermissionDeniedError) {
        console.error("draftNerisNarrative: API key rejected", error.status);
        throw new HttpsError("failed-precondition", "AI narratives aren't set up correctly. Contact FORGE Public Safety.");
      }
      if (error instanceof AnthropicClient.APIConnectionError) {
        throw new HttpsError("unavailable", "Couldn't reach the AI service. Try again.");
      }
      if (error instanceof AnthropicClient.APIError && /credit balance/i.test(String(error.message))) {
        console.error("draftNerisNarrative: Anthropic account is out of credits");
        throw new HttpsError("failed-precondition", "AI drafting is paused right now. Write the narrative yourself, and contact FORGE Public Safety if this keeps happening.");
      }
      if (error instanceof AnthropicClient.APIError) {
        console.error("draftNerisNarrative: API error", error.status, error.message);
        throw new HttpsError("internal", "The AI service had a problem. Try again.");
      }
      console.error("draftNerisNarrative failed", error);
      throw new HttpsError("internal", "Couldn't draft the narrative. Try again.");
    }
  }
);

// ---- AI narrative drafts for patient care reports. The model gets de-identified clinical facts built here from
// the saved report (never the report sent by the browser), and only when the department switched the writer on.
const pcrNarrative = require("./lib/pcrNarrative");

exports.draftPcrNarrative = onCall(
  { secrets: [anthropicApiKey], timeoutSeconds: 120, memory: "1GiB" },
  async (request) => {
    const db = admin.firestore();
    const departmentId = String(request.data?.departmentId || "").trim();
    const pcrId = String(request.data?.pcrId || "").trim();
    await assertDepartmentAccess(db, departmentId, request.auth);
    if (!pcrId || pcrId.includes("/")) throw new HttpsError("invalid-argument", "Save the report first.");

    const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
    const modules = ent.data()?.modules;
    if (Array.isArray(modules) && !modules.includes("ems")) {
      throw new HttpsError("permission-denied", "Patient care reports aren't included in your department's plan.");
    }
    const [snap, userSnap, formSnap, creator] = await Promise.all([
      db.doc(`departments/${departmentId}/pcrs/${pcrId}`).get(),
      db.doc(`departments/${departmentId}/users/${request.auth.uid}`).get(),
      db.doc(`departments/${departmentId}/settings/emsForm`).get(),
      isPlatformCreator(db, request.auth),
    ]);
    if (formSnap.data()?.aiNarrative !== true) {
      throw new HttpsError("failed-precondition", "The AI narrative writer is switched off for your department. An administrator can switch it on in Form settings.");
    }
    const denied = new HttpsError("not-found", "That report isn't available to you.");
    if (!snap.exists) throw denied;
    const pcr = snap.data();
    const permissions = creator ? {} : await memberPermissions(db, departmentId, request.auth);
    const isAdmin = invites.isAdminMembership(userSnap.data() || {});
    if (!pcrCheck.canReadPcr(pcr, { uid: request.auth.uid, permissions, isAdmin, isCreator: creator })) throw denied;
    if (!(creator || isAdmin || permissions.editPcrs === true || permissions.unlockPcrs === true)) {
      throw new HttpsError("permission-denied", "Your role can't chart patient care reports.");
    }
    const key = anthropicApiKey.value();
    if (!key) throw new HttpsError("failed-precondition", "AI narratives aren't set up yet (missing API key).");

    const style = Object.keys(pcrNarrative.STYLES).includes(request.data?.style) ? request.data.style : "chronological";
    const facts = nemsisCore.pcrNarrativeFacts(nemsisCore.nemsisSchema, pcr.nemsis || {});
    await nerisNarrative.reserveDailyUse(db, departmentId);

    const Anthropic = require("@anthropic-ai/sdk");
    const AnthropicClient = Anthropic.default || Anthropic;
    const client = new AnthropicClient({ apiKey: key, timeout: 90_000, maxRetries: 2 });
    try {
      const result = await pcrNarrative.draftPcrNarrative(client, {
        facts,
        notes: String(request.data?.notes || ""),
        style,
      });
      await db.collection(`departments/${departmentId}/auditLogs`).add({
        action: "pcr.ai-narrative-draft",
        module: "EMS",
        recordId: pcrId,
        summary: `AI narrative draft for patient care report ${String(pcr.number || pcrId)}`,
        actorUid: request.auth.uid,
        actorName: request.auth.token?.email || "",
        model: result.model,
        created_at: new Date().toISOString(),
      }).catch(() => undefined);
      return result;
    } catch (error) {
      await nerisNarrative.releaseDailyUse(db, departmentId).catch(() => undefined);
      if (error instanceof HttpsError) throw error;
      if (error instanceof AnthropicClient.RateLimitError) {
        throw new HttpsError("resource-exhausted", "The AI service is busy. Try again in a minute.");
      }
      if (error instanceof AnthropicClient.AuthenticationError || error instanceof AnthropicClient.PermissionDeniedError) {
        console.error("draftPcrNarrative: API key rejected", error.status);
        throw new HttpsError("failed-precondition", "AI narratives aren't set up correctly. Contact FORGE Public Safety.");
      }
      if (error instanceof AnthropicClient.APIConnectionError) {
        throw new HttpsError("unavailable", "Couldn't reach the AI service. Try again.");
      }
      if (error instanceof AnthropicClient.APIError) {
        // Status only: the error text could echo report content.
        console.error("draftPcrNarrative: API error", error.status);
        throw new HttpsError("internal", "The AI service had a problem. Try again.");
      }
      console.error("draftPcrNarrative failed", error?.name || "");
      throw new HttpsError("internal", "Couldn't draft the narrative. Try again.");
    }
  }
);

// ---- Email the hospital handoff of a patient care report to the receiving facility. Built here from the saved
// report; anyone who can read the report can send it (like printing it). PHI: never log the report or the page.
const pcrHandoffEmail = require("./lib/pcrHandoffEmail");

exports.emailPcrHandoff = onCall({ secrets: EMAIL_SECRETS, memory: "1GiB", timeoutSeconds: 60 }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  const pcrId = String(request.data?.pcrId || "").trim();
  await assertDepartmentAccess(db, departmentId, request.auth);
  if (!pcrId || pcrId.includes("/")) throw new HttpsError("invalid-argument", "Save the report first.");
  const recipients = pcrHandoffEmail.parseRecipients(request.data?.to);

  const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
  const modules = ent.data()?.modules;
  if (Array.isArray(modules) && !modules.includes("ems")) {
    throw new HttpsError("permission-denied", "Patient care reports aren't included in your department's plan.");
  }
  const [snap, userSnap, settingsSnap, creator] = await Promise.all([
    db.doc(`departments/${departmentId}/pcrs/${pcrId}`).get(),
    db.doc(`departments/${departmentId}/users/${request.auth.uid}`).get(),
    db.doc(`departments/${departmentId}/settings/ems`).get(),
    isPlatformCreator(db, request.auth),
  ]);
  const denied = new HttpsError("not-found", "That report isn't available to you.");
  if (!snap.exists) throw denied;
  const pcr = snap.data();
  const permissions = creator ? {} : await memberPermissions(db, departmentId, request.auth);
  const isAdmin = invites.isAdminMembership(userSnap.data() || {});
  if (!pcrCheck.canReadPcr(pcr, { uid: request.auth.uid, permissions, isAdmin, isCreator: creator })) throw denied;

  const senderEmail = String(request.auth.token?.email || "").trim();
  const result = await pcrHandoffEmail.sendHandoffEmail({
    core: nemsisCore,
    pcr,
    to: recipients,
    agencyName: settingsSnap.data()?.agencyName || "",
    senderName: String(request.auth.token?.name || ""),
    senderEmail,
    timeZone: request.data?.timeZone,
    demo: isDemoDepartment(departmentId),
    sendTextEmail: require("./lib/mailer").sendTextEmail,
    logDemo: logDemoOutbound,
  });
  await db.collection(`departments/${departmentId}/auditLogs`).add({
    action: "pcr.handoff-email",
    module: "EMS",
    recordId: pcrId,
    summary: `Emailed the handoff of patient care report ${String(pcr.number || pcrId)} to ${result.recipients.join(", ")}`,
    actorUid: request.auth.uid,
    actorName: senderEmail,
    created_at: new Date().toISOString(),
  }).catch(() => undefined);
  return { ...result, demo: isDemoDepartment(departmentId) ? DEMO_OUTBOUND_MESSAGE : "" };
});

// ---- NERIS API connection. FORGE has one NERIS integration account; each
// department enrolls FORGE's client ID in the NERIS portal, then saves its
// NERIS ID here. Set the credentials with:
//   firebase functions:secrets:set NERIS_CLIENT_ID
//   firebase functions:secrets:set NERIS_CLIENT_SECRET
// NERIS_ENVIRONMENT is "test" (sandbox, default) or "production"; set it in
// functions/.env. (A plain env var, not defineString, so deploys never stop to ask.)
const nerisClientId = defineSecret("NERIS_CLIENT_ID");
const nerisClientSecret = defineSecret("NERIS_CLIENT_SECRET");
const nerisStore = require("./lib/nerisStore");
const { NerisError } = require("./lib/nerisClient");
const NERIS_SECRETS = [nerisClientId, nerisClientSecret];

function nerisCredentials() {
  return {
    clientId: nerisClientId.value(),
    clientSecret: nerisClientSecret.value(),
    environment: process.env.NERIS_ENVIRONMENT || "test",
  };
}

function nerisStatusResponse(connection) {
  const credentials = nerisCredentials();
  return nerisStore.publicStatus(connection, credentials);
}

// The demo department's sign-in is public (and that user is a department admin),
// so only platform creators may change its NERIS connection, and only against
// the NERIS test sandbox.
async function assertNerisDemoGuard(db, departmentId, auth) {
  if (!isDemoDepartment(departmentId)) return;
  if (!(await isPlatformCreator(db, auth))) {
    throw new HttpsError("permission-denied", "Only FORGE Public Safety can change the demo department's NERIS connection.");
  }
  if (nerisCredentials().environment !== "test") {
    throw new HttpsError("failed-precondition", "The demo department can only connect to the NERIS test sandbox.");
  }
}

async function assertNerisAdmin(db, departmentId, auth) {
  await invites.assertDepartmentAdmin(db, departmentId, auth);
  await assertNerisDemoGuard(db, departmentId, auth);
  await assertNerisPlan(db, departmentId);
}

async function assertNerisPlan(db, departmentId) {
  const ent = await db.doc(`platformEntitlements/${departmentId}`).get();
  const modules = ent.data()?.modules;
  if (Array.isArray(modules) && !modules.includes("nerisFireReports")) {
    throw new HttpsError("permission-denied", "NERIS reports aren't included in your department's plan.");
  }
}

function nerisAudit(db, departmentId, auth, action, summary) {
  return db.collection(`departments/${departmentId}/auditLogs`).add({
    action,
    module: "NERIS",
    recordId: "neris-connection",
    summary,
    actorUid: auth?.uid || "",
    actorName: auth?.token?.email || "",
    created_at: new Date().toISOString(),
  }).catch(() => undefined);
}

function nerisHttpsError(error) {
  if (error instanceof HttpsError) return error;
  if (error instanceof NerisError && error.code === "invalid") return new HttpsError("invalid-argument", error.message);
  if (error instanceof NerisError) return new HttpsError("failed-precondition", error.message);
  console.error("NERIS connection failed", error);
  return new HttpsError("internal", "Couldn't update the NERIS connection. Try again.");
}

/** Any member: connection status plus FORGE's client ID for the enrollment steps. */
exports.nerisGetConnection = onCall({ secrets: NERIS_SECRETS }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  await assertDepartmentAccess(db, departmentId, request.auth);
  return nerisStatusResponse(await nerisStore.loadConnection(db, departmentId));
});

/** Department admins: save the department's NERIS ID and test it right away. */
exports.nerisSaveConnection = onCall({ secrets: NERIS_SECRETS, timeoutSeconds: 60 }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  await assertNerisAdmin(db, departmentId, request.auth);
  try {
    const connection = await nerisStore.saveNerisId(db, departmentId, request.data?.nerisId, {
      savedBy: request.auth.uid,
      credentials: nerisCredentials(),
    });
    await nerisAudit(db, departmentId, request.auth, "neris.connection-saved",
      `Saved NERIS ID ${connection.nerisId} (${connection.status})`);
    return nerisStatusResponse(connection);
  } catch (error) {
    throw nerisHttpsError(error);
  }
});

/** Department admins: re-check that NERIS still accepts FORGE for this department. */
exports.nerisTestConnection = onCall({ secrets: NERIS_SECRETS, timeoutSeconds: 60 }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  await assertNerisAdmin(db, departmentId, request.auth);
  try {
    const connection = await nerisStore.checkConnection(db, departmentId, { credentials: nerisCredentials() });
    return nerisStatusResponse(connection);
  } catch (error) {
    throw nerisHttpsError(error);
  }
});

/** Department admins: forget the NERIS ID. (Removing FORGE's enrollment happens in the NERIS portal.) */
exports.nerisRemoveConnection = onCall({ secrets: NERIS_SECRETS }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  await invites.assertDepartmentAdmin(db, departmentId, request.auth);
  if (isDemoDepartment(departmentId) && !(await isPlatformCreator(db, request.auth))) {
    throw new HttpsError("permission-denied", "Only FORGE Public Safety can change the demo department's NERIS connection.");
  }
  const current = await nerisStore.loadConnection(db, departmentId);
  await nerisStore.removeConnection(db, departmentId);
  if (current?.nerisId) {
    await nerisAudit(db, departmentId, request.auth, "neris.connection-removed", `Removed NERIS ID ${current.nerisId}`);
  }
  return nerisStatusResponse(null);
});

// ---- Department, station and unit sync (FORGE → NERIS). Preview first, then send.
const nerisSync = require("./lib/nerisSync");
const { fetchEntity, nerisRequest } = require("./lib/nerisClient");
const { readListItems } = require("./lib/listStore");

async function loadNerisSyncInputs(db, departmentId, unitSettingsOverride = {}) {
  const connection = await nerisStore.loadConnection(db, departmentId);
  if (!connection?.nerisId) {
    throw new HttpsError("failed-precondition", "Save the department's NERIS ID first.");
  }
  const credentials = nerisCredentials();
  const [profileSnap, apparatus, entity] = await Promise.all([
    db.doc(`departments/${departmentId}/profile/main`).get(),
    readListItems(db, departmentId, "hlfd-rms-apparatus"),
    fetchEntity(connection.nerisId, { credentials }).catch((error) => { throw nerisHttpsError(error); }),
  ]);
  const unitSettings = { ...(connection.unitSettings || {}), ...nerisSync.cleanUnitSettings(unitSettingsOverride) };
  const profile = profileSnap.data() || {};
  const plan = nerisSync.buildSyncPlan({
    profile,
    apparatus,
    entity: entity.entity,
    connection: { ...connection, unitSettings },
  });
  return { connection, credentials, profile, plan, unitSettings };
}

/** Department admins: what would change in NERIS. Sends nothing. */
exports.nerisSyncPreview = onCall({ secrets: NERIS_SECRETS, timeoutSeconds: 60 }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  await assertNerisAdmin(db, departmentId, request.auth);
  const { plan } = await loadNerisSyncInputs(db, departmentId, request.data?.unitSettings);
  return { plan, unitTypes: nerisSync.NERIS_UNIT_TYPES };
});

/** Department admins: send the ticked department fields, stations and units to NERIS. */
exports.nerisSyncApply = onCall({ secrets: NERIS_SECRETS, timeoutSeconds: 300 }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  await assertNerisAdmin(db, departmentId, request.auth);
  const strings = (value) => (Array.isArray(value) ? value.map((v) => String(v)).slice(0, 500) : []);
  const selection = {
    departmentFields: strings(request.data?.selection?.departmentFields),
    stationIds: strings(request.data?.selection?.stationIds),
    unitIds: strings(request.data?.selection?.unitIds),
  };
  const { connection, credentials, profile, plan, unitSettings } = await loadNerisSyncInputs(db, departmentId, request.data?.unitSettings);

  let outcome;
  try {
    outcome = await nerisSync.applySyncPlan({
      plan,
      profile,
      nerisId: connection.nerisId,
      selection,
      request: (path, { method, body }) => nerisRequest(path, { credentials, method, body }),
    });
  } catch (error) {
    throw nerisHttpsError(error);
  }

  const sent = outcome.results.length;
  const failed = outcome.results.filter((r) => !r.ok).length;
  await nerisStore.saveSyncResult(db, departmentId, {
    stationLinks: outcome.stationLinks,
    unitLinks: outcome.unitLinks,
    unitSettings,
    summary: { sent, failed, by: request.auth.uid },
  });
  if (sent) {
    await nerisAudit(db, departmentId, request.auth, "neris.sync",
      `Sent ${sent} item${sent === 1 ? "" : "s"} to NERIS${failed ? ` (${failed} failed)` : ""}`);
  }

  // Fresh preview so the screen shows NERIS's state after the run.
  const after = await loadNerisSyncInputs(db, departmentId).catch(() => null);
  return { results: outcome.results, plan: after?.plan || plan, unitTypes: nerisSync.NERIS_UNIT_TYPES };
});

// ---- Incident submission (FORGE report → NERIS incident).
const nerisIncident = require("./lib/nerisIncident");
const NERIS_REPORTS_LIST = "hlfd-rms-neris-fire-reports";
const NERIS_SUBMITTABLE = ["Approved", "Ready for Submission"];

/**
 * Report editors: check an approved report with NERIS ("validate"), or send it
 * ("submit"). The first submit creates the incident; after that the same
 * report updates it (PUT), so corrections never create duplicates.
 * The report is read from Firestore, not from the browser.
 * Returns what the browser should record on the report.
 */
exports.nerisSubmitIncident = onCall({ secrets: NERIS_SECRETS, timeoutSeconds: 60 }, async (request) => {
  const db = admin.firestore();
  const departmentId = String(request.data?.departmentId || "").trim();
  const reportId = String(request.data?.reportId || "").trim();
  const mode = request.data?.mode === "submit" ? "submit" : "validate";
  await assertMemberPermission(db, departmentId, request.auth, ["editNerisReports"],
    "You need permission to edit NERIS reports.");
  await assertNerisDemoGuard(db, departmentId, request.auth);
  await assertNerisPlan(db, departmentId);
  if (!reportId) throw new HttpsError("invalid-argument", "Open a report first.");

  const connection = await nerisStore.loadConnection(db, departmentId);
  if (!connection?.nerisId) {
    throw new HttpsError("failed-precondition", "This department isn't connected to NERIS yet. An administrator can set it up under System Admin → Connected Services.");
  }

  const [reports, profileSnap, apparatus] = await Promise.all([
    readListItems(db, departmentId, NERIS_REPORTS_LIST),
    db.doc(`departments/${departmentId}/profile/main`).get(),
    readListItems(db, departmentId, "hlfd-rms-apparatus"),
  ]);
  const report = reports.find((r) => String(r?.id || "") === reportId);
  if (!report) throw new HttpsError("not-found", "FORGE hasn't saved this report yet. Wait a moment and try again.");
  // The browser autosaves; refuse if it has changes the server hasn't seen.
  const expected = String(request.data?.updatedAt || "");
  if (expected && report.updatedAt && expected !== String(report.updatedAt)) {
    throw new HttpsError("failed-precondition", "Your latest changes are still saving. Wait a moment and try again.");
  }
  if (!NERIS_SUBMITTABLE.includes(report.status)) {
    throw new HttpsError("failed-precondition", "The report must be approved before it goes to NERIS.");
  }

  const { payload, problems, warnings } = nerisIncident.buildIncidentPayload({
    report,
    nerisId: connection.nerisId,
    profile: profileSnap.data() || {},
    apparatus,
    unitLinks: connection.unitLinks || {},
  });
  if (!payload) return { ok: false, stage: "forge", problems, warnings };

  const credentials = nerisCredentials();
  const entityPath = `/incident/${encodeURIComponent(connection.nerisId)}`;
  const call = (path, method, body) => nerisRequest(path, { credentials, method, body })
    .catch((error) => { throw nerisHttpsError(error); });

  const validation = await call(`${entityPath}/validate`, "POST", payload);
  if (!validation.ok) {
    return { ok: false, stage: "neris", problems: nerisIncident.validationMessages(validation), warnings };
  }
  if (mode === "validate") return { ok: true, validated: true, warnings };

  const existing = connection.incidentLinks?.[reportId];
  const at = new Date().toISOString();
  let nerisIncidentId = existing?.nerisIncidentId || "";
  let incidentStatus = existing?.status || "";
  let action;
  if (nerisIncidentId) {
    action = "update";
    const result = await call(`${entityPath}/${encodeURIComponent(nerisIncidentId)}`, "PUT", payload);
    if (!result.ok) return { ok: false, stage: "neris", problems: nerisIncident.validationMessages(result), warnings };
  } else {
    action = "create";
    const result = await call(entityPath, "POST", payload);
    if (!result.ok || !result.data?.neris_id) {
      return { ok: false, stage: "neris", problems: nerisIncident.validationMessages(result), warnings };
    }
    nerisIncidentId = String(result.data.neris_id);
    incidentStatus = String(result.data.incident_status?.status || "");
  }

  const environment = credentials.environment === "production" ? "production" : "test";
  await nerisStore.saveIncidentLink(db, departmentId, reportId, {
    nerisIncidentId,
    reportNumber: String(report.reportNumber || ""),
    status: incidentStatus,
    environment,
    firstSubmittedAt: existing?.firstSubmittedAt || at,
    lastSubmittedAt: at,
    lastAction: action,
    submissions: (existing?.submissions || 0) + 1,
  });
  await nerisAudit(db, departmentId, request.auth, action === "create" ? "neris.incident-created" : "neris.incident-updated",
    `${action === "create" ? "Submitted" : "Sent correction for"} ${report.reportNumber || reportId} to NERIS (${nerisIncidentId})`);

  return {
    ok: true,
    action,
    warnings,
    submission: {
      nerisIncidentId,
      incidentStatus,
      environment,
      submittedAt: at,
      submittedBy: request.auth.token?.email || request.auth.uid,
      action,
    },
  };
});

// Hydrant app: email the daily activity CSV built in the browser.
const { sendDailyActivityEmail } = require("./lib/hydrantActivityEmail");
const { sendTextEmail } = require("./lib/mailer");
exports.sendHydrantDailyActivityEmail = onCall({ secrets: EMAIL_SECRETS }, (request) =>
  sendDailyActivityEmail(admin.firestore(), request, { sendTextEmail }));

// Internal messages carry toAll / recipientUids so the Firestore rules can give
// each message only to its sender, its recipients and message managers.
const messageRecipients = require("./lib/messageRecipients");

exports.internalMessageAudience = onDocumentWritten("departments/{departmentId}/internalEmails/{messageId}", (event) =>
  messageRecipients.handleMessageWritten(admin.firestore(), event)
    .catch((error) => console.error(`Message audience failed for ${event.params.departmentId}/${event.params.messageId}`, error)));

// Heat Zone Analytics: call-density analytics over NERIS incident reports.
// Triggers keep the derived projection (departments/<id>/heatZoneCalls) in step
// with the report list; callables verify membership + permissions server-side.
const heatZone = require("./lib/heatZone/service");
const HEAT_ZONE_SOURCE = "departments/{departmentId}/lists/hlfd-rms-neris-fire-reports";

// retry: processing is idempotent (re-reads the source, compares a content hash,
// and records each event id), so a retried delivery cannot double count.
exports.heatZoneOnReportItem = onDocumentWritten({ document: `${HEAT_ZONE_SOURCE}/items/{itemId}`, retry: true }, (event) =>
  heatZone.handleItemWritten(admin.firestore(), event));

exports.heatZoneOnReportList = onDocumentWritten({ document: HEAT_ZONE_SOURCE, retry: true }, (event) =>
  heatZone.handleListWritten(admin.firestore(), event));

const heatZoneCall = (handler, options = {}) => onCall({ memory: "512MiB", timeoutSeconds: 120, ...options }, (request) =>
  handler(admin.firestore(), request));

exports.heatZoneDashboard = heatZoneCall(heatZone.dashboard);
exports.heatZoneMarkers = heatZoneCall(heatZone.markers);
exports.heatZoneIncident = heatZoneCall(heatZone.incident, { memory: "256MiB", timeoutSeconds: 30 });
exports.heatZoneBoundaries = heatZoneCall(heatZone.boundaries, { memory: "256MiB", timeoutSeconds: 30 });
exports.heatZoneReport = heatZoneCall(heatZone.report);
exports.heatZoneGetSettings = heatZoneCall(heatZone.getSettings, { memory: "256MiB", timeoutSeconds: 30 });
exports.heatZoneSaveZones = heatZoneCall(heatZone.saveZones, { timeoutSeconds: 300 });
exports.heatZoneDeleteZone = heatZoneCall(heatZone.deleteZone, { timeoutSeconds: 300 });
exports.heatZoneSaveSettings = heatZoneCall(heatZone.saveSettings, { memory: "256MiB", timeoutSeconds: 30 });
exports.heatZoneSetDistrictAccess = heatZoneCall(heatZone.setDistrictAccess, { memory: "256MiB", timeoutSeconds: 30 });
exports.heatZoneRebuild = heatZoneCall(heatZone.rebuild, { timeoutSeconds: 540 });
exports.heatZoneSaveGeocoding = heatZoneCall(heatZone.saveGeocoding, { timeoutSeconds: 540 });
exports.heatZoneImportCadCalls = heatZoneCall(heatZone.importCadCalls, { timeoutSeconds: 540 });
exports.heatZoneClearCadCalls = heatZoneCall(heatZone.clearCadCalls, { timeoutSeconds: 540 });
exports.heatZoneStateDistricts = heatZoneCall(heatZone.stateDistrictOptions, { timeoutSeconds: 60 });
exports.heatZoneAddStateDistricts = heatZoneCall(heatZone.addStateDistricts, { timeoutSeconds: 300 });

// Gives a new department its district boundary from the bundled statewide map
// (functions/data/fire-districts) once its profile names a matching state and
// department. Idempotent: claims the assignment in heatZoneMeta before writing.
exports.heatZoneOnProfile = onDocumentWritten({ document: "departments/{departmentId}/profile/main", memory: "512MiB", timeoutSeconds: 300, retry: true }, (event) =>
  heatZone.handleProfileWritten(admin.firestore(), event));

// Forge AI Operations Copilot (functions/lib/forgeAi). Read-only over department
// records; every callable re-verifies membership, permissions and the
// department's Forge AI settings. Uses the same ANTHROPIC_API_KEY secret as the
// narrative writer; without a key (offline demo) answers come from the records
// alone, clearly labelled.
const forgeAi = require("./lib/forgeAi/service");

function forgeAiClient() {
  let key = "";
  try {
    key = anthropicApiKey.value();
  } catch {
    key = "";
  }
  if (!key) return null;
  const Anthropic = require("@anthropic-ai/sdk");
  const AnthropicClient = Anthropic.default || Anthropic;
  return new AnthropicClient({ apiKey: key, timeout: 90_000, maxRetries: 2 });
}

const forgeAiCall = (handler, options = {}) => onCall({ memory: "512MiB", timeoutSeconds: 60, ...options }, (request) =>
  handler(admin.firestore(), request));

exports.forgeAiBootstrap = onCall({ secrets: [anthropicApiKey], memory: "256MiB", timeoutSeconds: 30 }, (request) =>
  forgeAi.bootstrap(admin.firestore(), request, { modelConfigured: Boolean(forgeAiClient()) }));
exports.forgeAiAsk = onCall({ secrets: [anthropicApiKey], memory: "1GiB", timeoutSeconds: 180 }, (request) =>
  forgeAi.ask(admin.firestore(), request, { getClient: forgeAiClient }));
exports.forgeAiListConversations = forgeAiCall(forgeAi.listConversations, { memory: "256MiB" });
exports.forgeAiGetConversation = forgeAiCall(forgeAi.getConversation, { memory: "256MiB" });
exports.forgeAiRenameConversation = forgeAiCall(forgeAi.renameConversation, { memory: "256MiB" });
exports.forgeAiArchiveConversation = forgeAiCall(forgeAi.archiveConversation, { memory: "256MiB" });
exports.forgeAiFeedback = forgeAiCall(forgeAi.feedback, { memory: "256MiB" });
exports.forgeAiGetSettings = forgeAiCall(forgeAi.getSettings, { memory: "256MiB" });
exports.forgeAiSaveSettings = forgeAiCall(forgeAi.saveSettings, { memory: "256MiB" });
exports.forgeAiUsageReport = forgeAiCall(forgeAi.usageReport, { memory: "256MiB" });

// ---- Help Desk (functions/lib/helpDesk.js) ----
// Writes go through these callables; the triggers email the designated lists
// and requesters (logged, not sent, for forge-demo and EMAIL_DELIVERY=log).
const helpDesk = require("./lib/helpDesk");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const helpDeskCall = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 30 }, (request) => handler(admin.firestore(), request));
exports.helpDeskCreateTicket = helpDeskCall(helpDesk.createTicket);
exports.helpDeskAddMessage = helpDeskCall(helpDesk.addMessage);
exports.helpDeskUpdateTicket = helpDeskCall(helpDesk.updateTicket);
exports.helpDeskListAssignees = helpDeskCall(helpDesk.listAssignees);
exports.helpDeskGetSettings = helpDeskCall(helpDesk.getSettings);
exports.helpDeskSaveSettings = helpDeskCall(helpDesk.saveSettings);
// No retry policy: each email is claimed with create() before sending, so a retry
// would skip it anyway; failures are recorded in the notifications log.
exports.helpDeskOnTicketCreated = onDocumentCreated(
  { document: "helpDeskTickets/{ticketId}", secrets: EMAIL_SECRETS },
  (event) => helpDesk.handleTicketCreated(admin.firestore(), event)
);
exports.helpDeskOnMessageCreated = onDocumentCreated(
  { document: "helpDeskTickets/{ticketId}/messages/{messageId}", secrets: EMAIL_SECRETS },
  (event) => helpDesk.handleMessageCreated(admin.firestore(), event)
);

// ---- Forge Support access (functions/lib/supportAccess.js) ----
// Support staff see a department only through a grant its admin approved and a
// short read-only session; every step is written to supportAudit.
const supportAccess = require("./lib/supportAccess");
const supportCall = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 30 }, (request) => handler(admin.firestore(), request));
exports.supportStaffList = supportCall(supportAccess.listStaff);
exports.supportStaffSet = onCall({ memory: "256MiB", timeoutSeconds: 30 }, (request) =>
  supportAccess.setStaff(admin.firestore(), admin.auth(), request));
exports.supportRequestAccess = supportCall(supportAccess.requestAccess);
exports.supportApproveGrant = supportCall(supportAccess.approveGrant);
exports.supportGrantAccess = supportCall(supportAccess.grantAccess);
exports.supportDeclineGrant = supportCall(supportAccess.declineGrant);
exports.supportRevokeGrant = supportCall(supportAccess.revokeGrant);
exports.supportDepartmentOverview = supportCall(supportAccess.departmentOverview);
exports.supportStaffOverview = supportCall(supportAccess.staffOverview);
exports.supportListMembers = supportCall(supportAccess.listMembers);
exports.supportStartSession = supportCall(supportAccess.startSession);
exports.supportEndSession = supportCall(supportAccess.endSession);
exports.supportLogView = supportCall(supportAccess.logView);
exports.supportExpireGrants = onSchedule(
  { schedule: "every 15 minutes", retryCount: 0 },
  async () => {
    const result = await supportAccess.expireGrants(admin.firestore());
    if (result.expired) console.log(`Support access: marked ${result.expired} grant(s) expired`);
  }
);

// ---- Digital Forms (functions/lib/digitalForms) ----
// A department uploads a paper form (PDF/PNG/JPG); convert reads it with Claude
// (same ANTHROPIC_API_KEY secret) into a draft that an admin reviews before
// publishing. Every callable re-verifies membership and permissions; paths are
// built from the verified department. In the local emulator,
// DIGITAL_FORMS_EXTRACTOR=sample (functions/.env.demo-forge-rms) returns a fixed
// sample instead of calling the API, so nothing is sent out and nothing is billed.
const digitalForms = require("./lib/digitalForms/service");
const { sampleClient: digitalFormsSampleClient } = require("./lib/digitalForms/extract");

function digitalFormsClient() {
  if (process.env.FUNCTIONS_EMULATOR === "true" && process.env.DIGITAL_FORMS_EXTRACTOR === "sample") {
    return digitalFormsSampleClient;
  }
  let key = "";
  try {
    key = anthropicApiKey.value();
  } catch {
    key = "";
  }
  if (!key) throw new HttpsError("failed-precondition", "Form conversion isn't set up yet (missing API key).");
  const Anthropic = require("@anthropic-ai/sdk");
  const AnthropicClient = Anthropic.default || Anthropic;
  return new AnthropicClient({ apiKey: key, timeout: 240_000, maxRetries: 2 });
}

const digitalFormsCall = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 30 }, (request) =>
  handler(admin.firestore(), request));
exports.digitalFormsCreateImport = digitalFormsCall(digitalForms.createImport);
exports.digitalFormsConvert = onCall({ secrets: [anthropicApiKey], memory: "1GiB", timeoutSeconds: 540 }, (request) =>
  digitalForms.convertImport(admin.firestore(), admin.storage().bucket(), request, { getClient: digitalFormsClient }));
exports.digitalFormsSaveDraft = digitalFormsCall(digitalForms.saveDraft);
exports.digitalFormsPublish = digitalFormsCall(digitalForms.publish);
exports.digitalFormsRevise = digitalFormsCall(digitalForms.reviseTemplate);
exports.digitalFormsCopyPlatformDefault = digitalFormsCall(digitalForms.copyPlatformDefault);
exports.digitalFormsSetStatus = digitalFormsCall(digitalForms.setTemplateStatus);
exports.digitalFormsDiscardImport = onCall({ memory: "256MiB", timeoutSeconds: 30 }, (request) =>
  digitalForms.discardImport(admin.firestore(), admin.storage().bucket(), request));
exports.digitalFormsSubmit = onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) =>
  digitalForms.submit(admin.firestore(), admin.storage().bucket(), request));
exports.digitalFormsLinkOptions = digitalFormsCall(digitalForms.linkOptions);

// ---- EMS Management: supply inventory (functions/lib/emsInventory) ----
// Every stock change is one Firestore transaction (ledger record + balances +
// audit event); browsers only read. Each callable re-verifies membership,
// permissions and the plan's emsManagement module.
const emsInventory = require("./lib/emsInventory/service");
const emsInventoryCall = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) =>
  handler(admin.firestore(), request));
exports.emsInventorySaveSettings = emsInventoryCall(emsInventory.saveSettings);
exports.emsInventorySaveItem = emsInventoryCall(emsInventory.saveItem);
exports.emsInventorySaveLocation = emsInventoryCall(emsInventory.saveLocation);
exports.emsInventorySetPar = emsInventoryCall(emsInventory.setPar);
exports.emsInventoryPostTransaction = emsInventoryCall(emsInventory.postTransaction);
exports.emsInventoryReverseTransaction = emsInventoryCall(emsInventory.reverseTransaction);
exports.emsInventoryStartCount = emsInventoryCall(emsInventory.startCount);
exports.emsInventorySaveCount = emsInventoryCall(emsInventory.saveCount);
exports.emsInventorySubmitCount = emsInventoryCall(emsInventory.submitCount);
exports.emsInventoryApproveCount = emsInventoryCall(emsInventory.approveCount);
exports.emsInventoryRejectCount = emsInventoryCall(emsInventory.rejectCount);

// ---- EMS Management: equipment (functions/lib/emsEquipment) ----
// Serialized equipment: registration, moves, verification, inspections,
// problems, repairs, retirement, files and the classic Assets import. Each
// action writes the record, its history event and the audit event together.
const emsEquipment = require("./lib/emsEquipment/service");
const emsEquipmentFileCall = (handler) => onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) =>
  handler(admin.firestore(), admin.storage().bucket(), request));
exports.emsEquipmentSave = emsInventoryCall(emsEquipment.saveEquipment);
exports.emsEquipmentTransfer = emsInventoryCall(emsEquipment.transferEquipment);
exports.emsEquipmentVerify = emsInventoryCall(emsEquipment.verifyEquipment);
exports.emsEquipmentReportProblem = emsInventoryCall(emsEquipment.reportProblem);
exports.emsEquipmentRecordInspection = emsInventoryCall(emsEquipment.recordInspection);
exports.emsEquipmentCompleteMaintenance = emsInventoryCall(emsEquipment.completeMaintenance);
exports.emsEquipmentSetStatus = emsInventoryCall(emsEquipment.setStatus);
exports.emsEquipmentAddFile = emsEquipmentFileCall(emsEquipment.addFile);
exports.emsEquipmentRemoveFile = emsEquipmentFileCall(emsEquipment.removeFile);
exports.emsEquipmentPreviewImport = emsInventoryCall(emsEquipment.previewMigration);
exports.emsEquipmentApplyImport = onCall({ memory: "512MiB", timeoutSeconds: 300 }, (request) =>
  emsEquipment.applyMigration(admin.firestore(), request));
exports.emsEquipmentRollbackImport = onCall({ memory: "256MiB", timeoutSeconds: 300 }, (request) =>
  emsEquipment.rollbackMigration(admin.firestore(), request));

// ---- EMS Management: check-offs and readiness (functions/lib/emsCheckoffs) ----
// Check-offs run on the Fleet checklist engine; these record a finished check's EMS
// results (equipment answers into its history, supply counts against par), manage
// assignments and readiness rules, and sign-off by someone other than the checker.
const emsCheckoffs = require("./lib/emsCheckoffs/service");
exports.emsCheckoffsSaveAssignment = emsInventoryCall(emsCheckoffs.saveAssignment);
exports.emsCheckoffsSaveRules = emsInventoryCall(emsCheckoffs.saveReadinessRules);
exports.emsCheckoffsRecordResults = onCall({ memory: "256MiB", timeoutSeconds: 120 }, (request) =>
  emsCheckoffs.recordResults(admin.firestore(), request));
exports.emsCheckoffsSignOff = emsInventoryCall(emsCheckoffs.signOff);

// ---- EMS Management: medication recalls and lot holds (functions/lib/emsMedications) ----
const emsMedications = require("./lib/emsMedications/service");
exports.emsMedicationsCreateRecall = emsInventoryCall(emsMedications.createRecall);
exports.emsMedicationsCloseRecall = emsInventoryCall(emsMedications.closeRecall);
exports.emsMedicationsPlaceHold = emsInventoryCall(emsMedications.placeHold);
exports.emsMedicationsReleaseHold = emsInventoryCall(emsMedications.releaseHold);

// ---- Administrators delete an inspection or preplan, with a reason (functions/lib/recordDeletion.js) ----
exports.deleteRecordWithReason = onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) =>
  require("./lib/recordDeletion").deleteRecordWithReason(admin.firestore(), request));
exports.restoreDeletedRecord = onCall({ memory: "256MiB", timeoutSeconds: 60 }, (request) =>
  require("./lib/recordDeletion").restoreDeletedRecord(admin.firestore(), request));

// ---- Inspections: email a completed inspection report (functions/lib/inspectionEmail.js) ----
exports.emailInspectionReport = onCall({ secrets: EMAIL_SECRETS, memory: "512MiB", timeoutSeconds: 60 }, (request) =>
  require("./lib/inspectionEmail").emailInspectionReport(admin.firestore(), request));

// ---- Preplans: review tasks when an occupancy or inspection finding changes (functions/lib/preplanReviewTasks.js) ----
// retry: task ids are deterministic and written with create(), so a redelivery is a no-op.
// The task handlers only write preplanReviewTasks; the notify handler only writes
// notifications. No trigger watches notifications, so nothing loops.
exports.preplanReviewOnOccupancy = onDocumentWritten(
  { document: "departments/{departmentId}/occupancies/{occupancyId}", retry: true },
  (event) => require("./lib/preplanReviewTasks").handleOccupancyWritten(admin.firestore(), event),
);
exports.preplanReviewOnViolation = onDocumentWritten(
  { document: "departments/{departmentId}/violations/{violationId}", retry: true },
  (event) => require("./lib/preplanReviewTasks").handleViolationWritten(admin.firestore(), event),
);
exports.preplanReviewTaskNotify = onDocumentCreated(
  { document: "departments/{departmentId}/preplanReviewTasks/{taskId}", retry: true },
  (event) => require("./lib/preplanReviewTasks").handleReviewTaskCreated(admin.firestore(), event),
);

// Preplan field surveys: notify surveyors, reviewers and inspection schedulers.
// Writes notifications only; nothing watches notifications, so nothing loops.
exports.preplanSurveyNotify = onDocumentWritten(
  { document: "departments/{departmentId}/preplanSurveys/{surveyId}", retry: true },
  (event) => require("./lib/preplanSurveys").handleSurveyWritten(admin.firestore(), event),
);

// ---- Parity modules (docs/parity/PLAN.md) ----
// PPE & SCBA, health and exposure records, fire investigations and after action reviews,
// permits and plan review, controlled substances, response performance and accreditation,
// and the AI agents. Each workstream's file in lib/parity/ registers its own callables,
// scheduled jobs and triggers; the names it returns become exports here.
{
  const parityDeps = {
    admin,
    onCall,
    onRequest,
    onSchedule,
    onDocumentWritten,
    HttpsError,
    secrets: { anthropicApiKey, resendApiKey, twilioAccountSid, twilioAuthToken, twilioFromNumber },
  };
  const PARITY_WORKSTREAMS = [
    "ppe", "exposures", "incidentReviews", "permits", "controlledSubstances",
    "performance", "reportAgents", "aiStudio", "engagement",
  ];
  for (const workstream of PARITY_WORKSTREAMS) {
    const registered = require(`./lib/parity/${workstream}`).register(parityDeps);
    for (const [name, fn] of Object.entries(registered)) {
      if (exports[name]) throw new Error(`Parity workstream ${workstream} reuses the export name ${name}.`);
      exports[name] = fn;
    }
  }
}
