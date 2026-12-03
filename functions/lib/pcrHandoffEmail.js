/**
 * Email the hospital handoff summary of a patient care report to the receiving facility.
 *
 * The page is built here from the saved report (never from what the browser sends) and goes as an HTML attachment.
 * The subject and body carry no patient details, so the staging log mode (EMAIL_DELIVERY=log, which logs the body)
 * and provider logs never see PHI in them. The caller checks access and writes the audit entry.
 *
 * PHI: the attachment goes through the email provider (Resend). A BAA with the provider is required before real
 * patient data.
 */
const { HttpsError } = require("firebase-functions/v2/https");

const MAX_RECIPIENTS = 5;
const EMAIL_PATTERN = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** Lower-cased, de-duplicated recipients from a list or a comma/semicolon/newline separated string. */
function parseRecipients(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(/[;,\n]/);
  const cleaned = [...new Set(list.map((email) => String(email || "").trim().toLowerCase()).filter(Boolean))];
  if (!cleaned.length) throw new HttpsError("invalid-argument", "Enter the receiving facility's email address.");
  if (cleaned.length > MAX_RECIPIENTS) throw new HttpsError("invalid-argument", `Send to at most ${MAX_RECIPIENTS} addresses at a time.`);
  const invalid = cleaned.filter((email) => email.length > 254 || !EMAIL_PATTERN.test(email));
  if (invalid.length) throw new HttpsError("invalid-argument", `Check this email address: ${invalid.slice(0, 3).join(", ")}`);
  return cleaned;
}

/** A valid IANA time zone, or "UTC". */
function safeTimeZone(value) {
  const zone = String(value || "").trim();
  if (!zone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

function sentAtText(now, timeZone) {
  const zone = safeTimeZone(timeZone);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short" }).format(now);
}

const oneLine = (value, max) => String(value || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Subject, body and attachment for one handoff email. No PHI outside the attachment. */
function buildHandoffEmail({ core, pcr, agencyName = "", senderName = "", senderEmail = "", timeZone = "", now = new Date() }) {
  const summary = core.handoffSummary(core.nemsisSchema, pcr);
  const agency = oneLine(agencyName, 120);
  const number = oneLine(pcr.number || "", 40);
  const sentBy = oneLine(senderName || senderEmail, 120);
  const html = core.handoffHtml(summary, { agencyName: agency, printedBy: sentBy, printedAt: sentAtText(now, timeZone), action: "Emailed" });
  const subject = `Patient handoff${agency ? ` from ${agency}` : ""}`;
  const text = [
    `A patient handoff${agency ? ` from ${agency}` : ""}${number ? ` (report ${number})` : ""} is attached. Open the attachment to view or print it.`,
    "",
    sentBy ? `Sent by ${sentBy} with Forge RMS.` : "Sent with Forge RMS.",
    "",
    "The attachment contains protected health information for the receiving care team only. It is not the complete patient care report. If you received this in error, delete it and tell the sender.",
  ].join("\n");
  const safeNumber = number.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "report";
  return {
    subject,
    text,
    attachment: { filename: `Patient-handoff-${safeNumber}.html`, content: Buffer.from(html, "utf8"), type: "text/html" },
  };
}

/**
 * Build and send. Returns { status: "sent" | "logged", recipients }; throws an HttpsError when nothing went out.
 * `demo`: the public demo department, logged and never sent.
 */
async function sendHandoffEmail({ core, pcr, to, agencyName, senderName, senderEmail, timeZone, demo = false, sendTextEmail, logDemo = () => {}, now }) {
  const recipients = parseRecipients(to);
  const email = buildHandoffEmail({ core, pcr, agencyName, senderName, senderEmail, timeZone, now });
  if (demo) {
    logDemo("pcr handoff email", { to: recipients, subject: email.subject });
    return { status: "logged", recipients };
  }
  const status = await sendTextEmail({
    to: recipients,
    replyTo: senderEmail,
    fromName: oneLine(agencyName, 80),
    subject: email.subject,
    text: email.text,
    attachments: [email.attachment],
  });
  if (status === "sent" || status === "logged") return { status, recipients };
  if (status === "not_configured") throw new HttpsError("failed-precondition", "Email isn't set up for Forge yet. Print the handoff instead.");
  throw new HttpsError("unavailable", "The email couldn't be sent. Try again, or print the handoff.");
}

module.exports = { MAX_RECIPIENTS, buildHandoffEmail, parseRecipients, safeTimeZone, sendHandoffEmail };
