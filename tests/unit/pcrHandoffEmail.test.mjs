// Hospital handoff: the Print button, and emailing it from the server (functions/lib/pcrHandoffEmail.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { ROOT } from "./helpers/nemsisSchema.mjs";
import { HANDOFF_PRINT_ID, handoffHtml, handoffRecipientProblem, handoffRecipients, handoffSummary } from "../../src/lib/pcr/pcrHandoff.js";

const require = createRequire(import.meta.url);
const core = require("../../functions/lib/nemsis/generated/nemsisCore.cjs");
const { buildHandoffEmail, parseRecipients, sendHandoffEmail } = require("../../functions/lib/pcrHandoffEmail.js");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "nemsis", "pcr-chest-pain.json"), "utf8"));
const pcr = { number: "P-26-0042", unit: "Medic 1", nemsis: fixture.data };
const now = new Date("2026-12-03T15:30:00Z");

test("the handoff page has a Print button only when asked, and it isn't printed", () => {
  const summary = handoffSummary(core.nemsisSchema, pcr);
  const plain = handoffHtml(summary);
  assert.ok(!plain.includes(HANDOFF_PRINT_ID));
  const withButton = handoffHtml(summary, { printButton: true });
  assert.match(withButton, new RegExp(`<button type="button" id="${HANDOFF_PRINT_ID}">Print</button>`));
  assert.match(withButton, /@media print\{[^}]*\}\.tools\{display:none\}/);
  assert.ok(!/<script/i.test(withButton), "no script in the page");
});

test("the footer says who printed or emailed it", () => {
  const summary = handoffSummary(core.nemsisSchema, pcr);
  assert.match(handoffHtml(summary, { printedBy: "Pat Medic", printedAt: "Dec 3" }), /Printed by Pat Medic Dec 3\./);
  assert.match(handoffHtml(summary, { printedBy: "Pat Medic", action: "Emailed" }), /Emailed by Pat Medic\./);
  assert.match(handoffHtml(summary), /complete patient care report\.<\/p>/);
});

test("the server bundle builds the same handoff as the app", () => {
  const summary = handoffSummary(core.nemsisSchema, pcr);
  assert.deepEqual(core.handoffSummary(core.nemsisSchema, pcr), summary);
  assert.equal(core.handoffHtml(summary, { agencyName: "X" }), handoffHtml(summary, { agencyName: "X" }));
});

test("recipients are trimmed, lower-cased, de-duplicated and checked", () => {
  assert.deepEqual(parseRecipients(" ER@Hospital.org; er@hospital.org,\ncharge@hospital.org "), ["er@hospital.org", "charge@hospital.org"]);
  assert.deepEqual(parseRecipients(["a@b.co"]), ["a@b.co"]);
  assert.throws(() => parseRecipients(""), /receiving facility's email/);
  assert.throws(() => parseRecipients("not-an-address"), /Check this email address: not-an-address/);
  assert.throws(() => parseRecipients(["a@b.co", "c@b.co", "d@b.co", "e@b.co", "f@b.co", "g@b.co"]), /at most 5/);
  assert.deepEqual(handoffRecipients("A@b.co, a@b.co\nc@d.org"), ["a@b.co", "c@d.org"]);
});

test("the email keeps patient details in the attachment only", () => {
  const email = buildHandoffEmail({ core, pcr, agencyName: "Forge EMS", senderName: "Pat Medic", senderEmail: "pat@forge.test", timeZone: "America/Chicago", now });
  const summary = handoffSummary(core.nemsisSchema, pcr);
  const phi = [summary.patient.name, summary.complaint, summary.impression, summary.transport.destination].filter((v) => v && v !== "Not identified");
  assert.ok(phi.length >= 2, "the fixture has patient details to look for");
  for (const value of phi) {
    assert.ok(!email.subject.includes(value), `subject leaks ${value}`);
    assert.ok(!email.text.includes(value), `body leaks ${value}`);
  }
  assert.equal(email.subject, "Patient handoff from Forge EMS");
  assert.match(email.text, /report P-26-0042/);
  assert.match(email.text, /Sent by Pat Medic with Forge RMS/);
  assert.equal(email.attachment.filename, "Patient-handoff-P-26-0042.html");
  assert.equal(email.attachment.type, "text/html");
  const html = email.attachment.content.toString("utf8");
  for (const value of phi) assert.ok(html.includes(value.replace(/&/g, "&amp;")), `attachment has ${value}`);
  assert.match(html, /Emailed by Pat Medic Dec 3, 2026, 9:30\sAM CST\./);
  assert.ok(!html.includes(HANDOFF_PRINT_ID));
});

test("a bad time zone falls back to UTC and odd report numbers make a safe file name", () => {
  const email = buildHandoffEmail({ core, pcr: { ...pcr, number: "../a b/\r\n" }, timeZone: "Mars/Base", now });
  assert.match(email.attachment.content.toString("utf8"), /3:30\sPM UTC/);
  assert.equal(email.attachment.filename, "Patient-handoff-a-b.html");
  assert.equal(email.subject, "Patient handoff");
});

test("sending: sent, logged, demo, not configured and failed", async () => {
  const sent = [];
  const send = (status) => async (message) => { sent.push(message); return status; };
  const base = { core, pcr, to: "er@hospital.org", agencyName: "Forge EMS", senderEmail: "pat@forge.test", now };

  assert.deepEqual(await sendHandoffEmail({ ...base, sendTextEmail: send("sent") }), { status: "sent", recipients: ["er@hospital.org"] });
  assert.equal(sent[0].replyTo, "pat@forge.test");
  assert.equal(sent[0].fromName, "Forge EMS");
  assert.equal(sent[0].attachments.length, 1);
  assert.equal((await sendHandoffEmail({ ...base, sendTextEmail: send("logged") })).status, "logged");

  const demoLog = [];
  const demo = await sendHandoffEmail({ ...base, demo: true, sendTextEmail: send("sent"), logDemo: (kind, details) => demoLog.push({ kind, details }) });
  assert.equal(demo.status, "logged");
  assert.equal(sent.length, 2, "the demo department never sends");
  assert.deepEqual(demoLog, [{ kind: "pcr handoff email", details: { to: ["er@hospital.org"], subject: "Patient handoff from Forge EMS" } }]);

  await assert.rejects(sendHandoffEmail({ ...base, sendTextEmail: send("not_configured") }), /Email isn't set up/);
  await assert.rejects(sendHandoffEmail({ ...base, sendTextEmail: send("failed") }), /couldn't be sent/);
});
