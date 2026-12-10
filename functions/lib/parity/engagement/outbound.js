/**
 * Outbound text and email for community feedback, built from the function's secrets.
 * Tests inject their own senders instead (ctx.sendSms / ctx.sendEmail).
 *
 * sendSms(to, body) → { status: "sent" | "logged" | "failed" | "not_configured" | "opted_out", sid? }
 * sendEmail({ to, subject, text, fromName }) → "sent" | "logged" | "failed" | "not_configured" | "no_recipient"
 */
const { sendTextEmail } = require("../../mailer");

// Twilio: the recipient replied STOP to this number (https://www.twilio.com/docs/api/errors/21610).
const TWILIO_UNSUBSCRIBED = 21610;

function smsSender(secrets) {
  return async (to, body) => {
    if (process.env.SMS_DELIVERY === "log") {
      console.log("[text not sent: SMS_DELIVERY=log]", JSON.stringify({ to: `…${String(to).slice(-4)}`, body }));
      return { status: "logged" };
    }
    const sid = secrets.twilioAccountSid?.value?.() || "";
    const token = secrets.twilioAuthToken?.value?.() || "";
    const from = secrets.twilioFromNumber?.value?.() || "";
    if (!sid || !token || !from) return { status: "not_configured" };
    try {
      const twilio = require("twilio");
      const message = await twilio(sid, token).messages.create({ to, from, body });
      return { status: "sent", sid: message.sid };
    } catch (error) {
      if (Number(error?.code) === TWILIO_UNSUBSCRIBED) return { status: "opted_out" };
      console.error("Community feedback text failed", error?.code, error?.message);
      return { status: "failed" };
    }
  };
}

function emailSender() {
  return ({ to, subject, text, fromName }) => sendTextEmail({ to: [to], subject, text, fromName });
}

module.exports = { smsSender, emailSender, TWILIO_UNSUBSCRIBED };
