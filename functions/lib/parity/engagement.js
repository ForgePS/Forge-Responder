/**
 * Parity workstream "engagement" (docs/parity/PLAN.md, docs/parity/engagement.md):
 * Culture Check (anonymous AI stay interviews, summaries only above an anonymity floor)
 * and community feedback (post-incident surveys of residents and patients).
 *
 * register(deps) returns { exportName: cloudFunction }; functions/index.js adds them.
 * The services live in ./engagement/; this file only wires them to Cloud Functions.
 */
const common = require("./common");
const culture = require("./engagement/culture");
const feedback = require("./engagement/feedback");
const autoSurvey = require("./engagement/autoSurvey");
const { smsSender, emailSender } = require("./engagement/outbound");

function register(deps) {
  const { admin, onCall, onRequest, onSchedule, onDocumentWritten, HttpsError, secrets } = deps;
  const db = () => admin.firestore();

  const getClient = () => {
    const key = String(secrets.anthropicApiKey.value() || "").trim();
    return key ? common.anthropicClient(key) : null;
  };
  const outbound = () => ({ sendSms: smsSender(secrets), sendEmail: emailSender() });

  const guarded = (name, handler) => async (request) => {
    try {
      return await handler(db(), request);
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      console.error(`${name} failed`, error);
      throw new HttpsError("internal", "Something went wrong. Try again.");
    }
  };
  const call = (name, handler, options = {}) => onCall({ memory: "256MiB", timeoutSeconds: 60, ...options }, guarded(name, handler));
  const aiCall = (name, handler, options = {}) => call(name, (d, r) => handler(d, r, { getClient }),
    { secrets: [secrets.anthropicApiKey], timeoutSeconds: 120, memory: "512MiB", ...options });
  const sendSecrets = [secrets.resendApiKey, secrets.twilioAccountSid, secrets.twilioAuthToken, secrets.twilioFromNumber];
  const sendCall = (name, handler) => call(name, (d, r) => handler(d, r, { getClient, ...outbound() }),
    { secrets: [secrets.anthropicApiKey, ...sendSecrets], timeoutSeconds: 60 });
  const publicCall = (name, handler, options = {}) => call(name, (d, r) => handler(d, r, { getClient }),
    { invoker: "public", secrets: [secrets.anthropicApiKey], maxInstances: 10, ...options });

  return {
    // Culture Check: members (their own interview only)
    cultureMyCheckIns: call("cultureMyCheckIns", culture.getMyCheckIns),
    cultureInterviewTurn: aiCall("cultureInterviewTurn", culture.interviewTurn),
    cultureFinishInterview: call("cultureFinishInterview", culture.finishInterview),
    cultureDeleteMyInterview: call("cultureDeleteMyInterview", culture.deleteMyInterview),
    // Culture Check: managers
    cultureSaveRound: call("cultureSaveRound", culture.saveRound),
    cultureSetRoundStatus: call("cultureSetRoundStatus", culture.setRoundStatus, { timeoutSeconds: 300 }),
    cultureSummarizeRound: aiCall("cultureSummarizeRound", culture.summarizeRound, { timeoutSeconds: 300, memory: "1GiB" }),
    cultureReviewSummary: call("cultureReviewSummary", culture.reviewSummary),
    cultureSaveSettings: call("cultureSaveSettings", culture.saveSettings),
    cultureListInvitees: call("cultureListInvitees", culture.listInvitees),

    // Community feedback: staff
    communityFeedbackSaveSettings: call("communityFeedbackSaveSettings", feedback.saveSettings),
    communityFeedbackCreateSurvey: sendCall("communityFeedbackCreateSurvey", feedback.createSurvey),
    communityFeedbackSendSurvey: sendCall("communityFeedbackSendSurvey", feedback.sendSurvey),
    communityFeedbackCancelSurvey: call("communityFeedbackCancelSurvey", feedback.cancelSurvey),
    communityFeedbackAnalyze: aiCall("communityFeedbackAnalyze", feedback.analyzeResponses),
    communityFeedbackSummarize: aiCall("communityFeedbackSummarize", feedback.summarizePeriod, { timeoutSeconds: 300 }),
    communityFeedbackDraftReply: aiCall("communityFeedbackDraftReply", feedback.draftReply),
    communityFeedbackSendReply: sendCall("communityFeedbackSendReply", feedback.sendReply),

    // Community feedback: the public survey page (/feedback/<token>), no sign-in
    communityFeedbackPublicGet: publicCall("communityFeedbackPublicGet", feedback.publicGetSurvey),
    communityFeedbackPublicSubmit: publicCall("communityFeedbackPublicSubmit", feedback.publicSubmit),
    communityFeedbackPublicFollowUp: publicCall("communityFeedbackPublicFollowUp", feedback.publicFollowUp, { timeoutSeconds: 120 }),
    communityFeedbackPublicOptOut: publicCall("communityFeedbackPublicOptOut", feedback.publicOptOut),

    // Automatic sending (only for departments whose manager switched it on)
    communityFeedbackSendDue: onSchedule(
      { schedule: "every 60 minutes", timeZone: "America/Chicago", secrets: sendSecrets, timeoutSeconds: 540, memory: "256MiB" },
      async () => {
        const result = await feedback.sendDue(db(), outbound());
        console.log("Community feedback automatic sending", JSON.stringify(result));
      },
    ),

    // Automatic post-incident surveys: queue one when a NERIS report is completed. Queues only
    // (communityFeedbackSendDue sends). retry: the handler is idempotent (deterministic survey
    // id per report, created in a transaction that does nothing when it already exists).
    communityFeedbackAutoOnReportItem: onDocumentWritten(
      { document: `departments/{departmentId}/lists/${autoSurvey.NERIS_REPORTS_LIST}/items/{itemId}`, retry: true, memory: "256MiB", timeoutSeconds: 60 },
      (event) => autoSurvey.handleReportItemWritten(db(), event),
    ),
    communityFeedbackAutoOnReportList: onDocumentWritten(
      { document: `departments/{departmentId}/lists/${autoSurvey.NERIS_REPORTS_LIST}`, retry: true, memory: "256MiB", timeoutSeconds: 120 },
      (event) => autoSurvey.handleReportListWritten(db(), event),
    ),

    // Inbound texts (Twilio messaging webhook): STOP replies are recorded as opt-outs.
    communityFeedbackSmsInbound: onRequest({ invoker: "public", secrets: [secrets.twilioAuthToken], memory: "256MiB", maxInstances: 5 }, async (req, res) => {
      try {
        const twilio = require("twilio");
        const url = process.env.COMMUNITY_FEEDBACK_SMS_WEBHOOK_URL || `https://${req.get("host")}${req.originalUrl}`;
        const valid = req.method === "POST" && twilio.validateRequest(
          String(secrets.twilioAuthToken.value() || ""), String(req.get("X-Twilio-Signature") || ""), url, req.body || {});
        if (!valid) {
          res.status(403).send("Forbidden");
          return;
        }
        await feedback.handleInboundSms(db(), { from: req.body?.From, body: req.body?.Body });
        res.type("text/xml").send("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>");
      } catch (error) {
        console.error("communityFeedbackSmsInbound failed", error);
        res.status(500).send("Error");
      }
    }),
  };
}

module.exports = { register };
