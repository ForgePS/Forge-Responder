/**
 * Fire investigations and after action reviews: labels, small helpers and the printable
 * case report and AAR. No Firebase here (tests/unit/incidentReviews.test.mjs).
 * The option keys match functions/lib/parity/incidentReviews/logic.js (a unit test checks).
 */

export const CASE_STATUS_LABELS = { open: "Open", pendingLab: "Pending lab", referred: "Referred to law enforcement", closed: "Closed" };
export const CAUSE_CLASS_LABELS = { accidental: "Accidental", natural: "Natural", incendiary: "Incendiary", undetermined: "Undetermined" };
export const CAUSE_CERTAINTY_LABELS = { probable: "Probable (more likely than not)", possible: "Possible" };
export const HYPOTHESIS_RESULT_LABELS = { untested: "Not yet tested", supported: "Supported", refuted: "Refuted (ruled out)", inconclusive: "Inconclusive" };
export const EVIDENCE_TYPE_LABELS = {
  debris: "Fire debris", liquid: "Liquid sample", electrical: "Electrical component", appliance: "Appliance",
  device: "Device or container of ignitable material", container: "Container", document: "Document",
  digital: "Digital (video, phone, data)", trace: "Trace (prints, DNA, tool marks)", other: "Other",
};
export const CUSTODY_ACTION_LABELS = {
  collected: "Collected", transfer: "Transferred", labSubmission: "Sent to lab", labReturn: "Returned from lab",
  storage: "Placed in storage", released: "Released", destroyed: "Destroyed", void: "Correction (entry voided)",
};
/** Actions a member can choose for a hand-off (collection is recorded with the item). */
export const CUSTODY_CHOICES = ["transfer", "storage", "labReturn", "released", "destroyed"];
export const CUSTODY_STATUS_LABELS = { none: "Not collected", inCustody: "In custody", atLab: "At lab", released: "Released", destroyed: "Destroyed" };
export const INTERVIEW_ROLE_LABELS = {
  witness: "Witness", occupant: "Occupant", owner: "Owner", reportingParty: "Reporting party",
  firefighter: "Firefighter", suspect: "Person of interest", other: "Other",
};
export const ACTION_STATUS_LABELS = { open: "Open", inProgress: "In progress", done: "Done", dropped: "Dropped" };
export const AAR_STATUS_LABELS = { gathering: "Gathering input", review: "Facilitator review", published: "Published" };

export const AAR_PROMPTS = [
  { key: "planned", label: "What was supposed to happen?", hint: "Your assignment, the plan or SOG, what you expected to find." },
  { key: "happened", label: "What actually happened?", hint: "What you saw and did, in order. Times help." },
  { key: "why", label: "Why was there a difference?", hint: "What helped or got in the way: staffing, water, comms, access, equipment." },
  { key: "sustain", label: "What should we keep doing?", hint: "What went well and should be repeated." },
  { key: "improve", label: "What should we do differently?", hint: "What to change next time, and who could fix it." },
];

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** "2026-11-02T14:05:00Z" -> local "Nov 2, 2026 14:05". */
export function formatWhen(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })} ${timelineTime(value)}`;
}

export function formatDate(value) {
  if (!value) return "";
  const d = new Date(`${String(value).slice(0, 10)}T12:00:00`);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Local 24-hour HH:MM. */
export function timelineTime(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** An ISO time as the value of a datetime-local input. */
export function toLocalInput(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A datetime-local input's value as ISO (the browser's time zone), or "". */
export function fromLocalInput(value) {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Ids of log entries a later entry corrected. */
export function correctedIds(entries = []) {
  return new Set(entries.map((e) => e.correctsId).filter(Boolean));
}

/** The latest version of each log entry (corrections replace what they correct), oldest first. */
export function latestEntries(entries = []) {
  const corrected = correctedIds(entries);
  return entries.filter((e) => !corrected.has(e.id)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

/** Custody entries in order, with `voided` set on entries a correction voided. */
export function custodyRows(entries = []) {
  const voided = new Set(entries.filter((e) => e.action === "void").map((e) => e.voidsEntryId));
  return [...entries].sort((a, b) => a.seq - b.seq).map((e) => ({ ...e, voided: voided.has(e.id) }));
}

/**
 * Put an AI draft into the facilitator's form. Sections they already wrote are kept unless
 * `replace`; lists gain the draft's new entries; suggested action items are added, unassigned.
 */
export function mergeAiDraft(form, draft, { replace = false } = {}) {
  const pick = (mine, theirs) => (replace || !String(mine || "").trim() ? theirs || mine || "" : mine);
  const mergeList = (mine = [], theirs = []) => (replace ? [...theirs] : [...mine, ...theirs.filter((t) => !mine.includes(t))]);
  const existingTexts = new Set((form.actionItems || []).map((a) => a.text));
  const newItems = (draft.actionItems || []).filter((a) => a.text && !existingTexts.has(a.text)).map((a, i) => ({
    id: `ai${Date.now().toString(36)}${i}`, text: a.text, ownerUid: "", ownerRole: a.ownerRole || "", dueDate: "",
    priority: a.priority || "medium", status: "open", source: "ai",
  }));
  const themeTitles = new Set((form.themes || []).map((t) => t.title));
  return {
    ...form,
    summary: pick(form.summary, draft.summary),
    planned: pick(form.planned, draft.planned),
    happened: pick(form.happened, draft.happened),
    why: pick(form.why, draft.why),
    sustains: mergeList(form.sustains, draft.sustains),
    improves: mergeList(form.improves, draft.improves),
    themes: replace ? (draft.themes || []).map((t) => ({ title: t.title, detail: t.detail }))
      : [...(form.themes || []), ...(draft.themes || []).filter((t) => !themeTitles.has(t.title)).map((t) => ({ title: t.title, detail: t.detail }))],
    actionItems: [...(form.actionItems || []), ...newItems],
  };
}

// ---------------------------------------------------------------- printing

const PRINT_STYLE = `
  @page { margin: 16mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; font-size: 11pt; line-height: 1.4; margin: 0; }
  h1 { font-size: 18pt; margin: 0 0 4px; }
  h2 { font-size: 13pt; margin: 18px 0 6px; border-bottom: 1px solid #444; padding-bottom: 2px; break-after: avoid; }
  h3 { font-size: 11pt; margin: 10px 0 4px; }
  .meta { color: #333; margin: 0 0 12px; }
  table { width: 100%; border-collapse: collapse; margin: 4px 0 8px; font-size: 10pt; }
  th, td { border: 1px solid #999; padding: 4px 6px; text-align: left; vertical-align: top; }
  th { background: #eee; }
  dl { display: grid; grid-template-columns: 200px 1fr; gap: 2px 10px; margin: 4px 0; }
  dt { font-weight: bold; }
  dd { margin: 0; }
  .pre { white-space: pre-wrap; }
  .void td { text-decoration: line-through; color: #666; }
  .note { font-size: 9pt; color: #444; }
  .photos { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
  .photos figure { margin: 0; break-inside: avoid; }
  .photos img { width: 100%; max-height: 90mm; object-fit: contain; border: 1px solid #ccc; }
  .sign { margin-top: 28px; display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
  .sign div { border-top: 1px solid #000; padding-top: 4px; font-size: 9pt; }
  .hint { font-family: sans-serif; color: #555; }
  @media print { .hint { display: none; } }
`;

const row = (label, value) => (value ? `<dt>${escapeHtml(label)}</dt><dd class="pre">${escapeHtml(value)}</dd>` : "");
const dl = (rows) => {
  const body = rows.join("");
  return body ? `<dl>${body}</dl>` : `<p class="note">Not recorded.</p>`;
};
const table = (head, rows, empty = "None recorded.") => (rows.length
  ? `<table><thead><tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`
  : `<p class="note">${escapeHtml(empty)}</p>`);
const td = (v) => `<td>${escapeHtml(v)}</td>`;

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${PRINT_STYLE}</style></head><body>
<p class="hint">Use your browser's print dialog to print or save as PDF.</p>
${body}
<script>window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 300); });</script>
</body></html>`;
}

/**
 * The printable case report: case file, origin and cause, hypotheses, evidence with its
 * full chain of custody, photo log, interviews, lab work, referral and narrative.
 * `photoUrls` maps photo id -> data URL for embedded images (optional).
 */
export function caseReportHtml({ caseFile: c, evidence = [], custody = [], photos = [], interviews = [], lab = [], departmentName = "", photoUrls = {} }) {
  const origin = c.origin || {};
  const cause = c.cause || {};
  const scene = c.scene || {};
  const referral = c.referral || {};
  const evidenceRows = [...evidence].sort((a, b) => String(a.itemNumber).localeCompare(String(b.itemNumber)));
  const custodyFor = (id) => custodyRows(custody.filter((e) => e.evidenceId === id));
  const photoLog = latestEntries(photos);
  const interviewLog = latestEntries(interviews);
  const submissions = lab.filter((l) => l.kind === "submission");
  const results = latestEntries(lab.filter((l) => l.kind === "result"));
  const body = `
<h1>Fire investigation case report</h1>
<p class="meta">${escapeHtml(departmentName)}${departmentName ? " · " : ""}Case ${escapeHtml(c.caseNumber)} · ${escapeHtml(CASE_STATUS_LABELS[c.status] || c.status)} · printed ${escapeHtml(formatWhen(new Date().toISOString()))}</p>
<h2>Case</h2>
${dl([
    row("Title", c.title),
    row("Incident date", formatDate(c.incidentDate)),
    row("Address", c.address),
    row("Incident type", c.incidentType),
    row("NERIS report", c.nerisReportNumber),
    row("Investigators", (c.investigators || []).map((m) => `${m.name}${m.uid === c.leadUid ? " (lead)" : ""}`).join(", ")),
    row("Opened", `${formatWhen(c.createdAt)}${c.createdByName ? ` by ${c.createdByName}` : ""}`),
    c.status === "closed" ? row("Closed", `${formatWhen(c.closedAt)} by ${c.closedByName || ""}`) : "",
  ])}
<h2>Scene</h2>
${dl([
    row("Investigator arrived", formatWhen(scene.arrivalAt)),
    row("Scene examined", formatWhen(scene.examinedAt)),
    row("Weather", scene.weather),
    row("Property type", scene.propertyType),
    row("Occupancy", scene.occupancy),
    row("Construction", scene.construction),
    row("Stories", scene.stories),
    row("Occupied at the time", scene.occupiedAtTime),
    row("Utilities", scene.utilities),
    row("Scene secured by", scene.securedBy),
    row("Scene released", [formatWhen(scene.releasedAt), scene.releasedTo ? `to ${scene.releasedTo}` : ""].filter(Boolean).join(" ")),
    row("Notes", scene.notes),
  ])}
<h2>Origin and cause</h2>
${dl([
    row("Area of origin", origin.area),
    row("Point of origin", origin.point),
    row("Floor / room", [origin.floor ? `Floor ${origin.floor}` : "", origin.room].filter(Boolean).join(", ")),
    row("How origin was determined", origin.determinedBy),
    row("Cause classification", CAUSE_CLASS_LABELS[cause.classification] || ""),
    row("Level of certainty", CAUSE_CERTAINTY_LABELS[cause.certainty] || ""),
    row("Ignition (heat) source", cause.heatSource),
    row("First fuel ignited", cause.firstFuel),
    row("Ignition sequence", cause.ignitionSequence),
    row("Contributing factors", cause.contributingFactors),
  ])}
${c.nerisFire?.causeCode ? `<p class="note">NERIS report cause at the time the case opened: ${escapeHtml(c.nerisFire.causeLabel || c.nerisFire.causeCode)}${c.nerisFire.roomOfOrigin ? `; room of origin ${escapeHtml(c.nerisFire.roomOfOrigin)}` : ""}.</p>` : ""}
<h2>Hypotheses tested</h2>
${table(["#", "Hypothesis", "How it was tested", "Result"], (c.hypotheses || []).map((h, i) => `<tr>${td(i + 1)}${td(h.statement)}${td([h.testing, h.notes].filter(Boolean).join("\n"))}${td(HYPOTHESIS_RESULT_LABELS[h.result] || h.result)}</tr>`))}
<h2>Evidence and chain of custody</h2>
${evidenceRows.length ? evidenceRows.map((e) => `
<h3>${escapeHtml(e.itemNumber)}: ${escapeHtml(e.description)}</h3>
${dl([
    row("Type", EVIDENCE_TYPE_LABELS[e.evidenceType] || e.evidenceType),
    row("Found", e.locationFound),
    row("Collected", `${formatWhen(e.collectedAt)}${e.collectedBy ? ` by ${e.collectedBy}` : ""}`),
    row("Packaging / seal", [e.packaging, e.sealNumber ? `seal ${e.sealNumber}` : ""].filter(Boolean).join(", ")),
    row("Now", `${CUSTODY_STATUS_LABELS[e.custody?.status] || ""}${e.custody?.custodian ? `: ${e.custody.custodian}` : ""}`),
  ])}
${table(["#", "When", "Action", "From", "To", "Purpose", "Seal", "Recorded by"], custodyFor(e.id).map((x) => `<tr class="${x.voided ? "void" : ""}">${td(x.seq)}${td(formatWhen(x.at))}${td(CUSTODY_ACTION_LABELS[x.action] || x.action)}${td(x.from)}${td(x.to)}${td(x.purpose)}${td([x.sealNumber, x.sealIntact ? `intact: ${x.sealIntact}` : ""].filter(Boolean).join(", "))}${td(`${x.createdByName || ""} ${formatWhen(x.recordedAt)}`)}</tr>`))}`).join("") : `<p class="note">No evidence collected.</p>`}
<p class="note">Each custody entry is fingerprinted with the one before it; struck-through entries were voided by a later correction and stay on the record.</p>
<h2>Photo and document log</h2>
${table(["#", "Taken", "Description", "Location / direction", "By"], photoLog.map((p) => `<tr>${td(p.photoNumber)}${td(formatWhen(p.takenAt))}${td(`${p.caption}${p.correctsId ? ` (corrected: ${p.correctionReason})` : ""}`)}${td([p.location, p.direction].filter(Boolean).join(", "))}${td(p.takenBy)}</tr>`))}
${Object.keys(photoUrls).length ? `<div class="photos">${photoLog.filter((p) => photoUrls[p.id]).map((p) => `<figure><img src="${photoUrls[p.id]}" alt=""><figcaption>${escapeHtml(p.photoNumber)}: ${escapeHtml(p.caption)}</figcaption></figure>`).join("")}</div>` : ""}
<h2>Interviews</h2>
${interviewLog.length ? interviewLog.map((i) => `<h3>${escapeHtml(i.interviewNumber)}: ${escapeHtml(i.personName)} (${escapeHtml(INTERVIEW_ROLE_LABELS[i.role] || i.role)})</h3>
${dl([row("When", formatWhen(i.conductedAt)), row("Where", i.location), row("By", i.conductedBy), row("Contact", i.contact),
    row("Recorded / signed statement", [i.recorded ? "Recorded" : "", i.statementSigned ? "Signed statement" : ""].filter(Boolean).join(", ")),
    i.correctsId ? row("Correction", i.correctionReason) : "", row("Summary", i.summary)])}`).join("") : `<p class="note">No interviews.</p>`}
<h2>Lab submissions</h2>
${table(["#", "Lab", "Submitted", "Items", "Analysis requested", "Results"], submissions.map((s) => {
    const r = results.filter((x) => x.submissionId === s.id);
    return `<tr>${td(s.submissionNumber)}${td([s.labName, s.labCaseNumber].filter(Boolean).join(" · "))}${td(formatWhen(s.submittedAt))}${td((s.itemNumbers || []).join(", "))}${td(s.requestedAnalysis)}${td(r.map((x) => `${formatWhen(x.receivedAt)}${x.labReportNumber ? ` (${x.labReportNumber})` : ""}: ${x.findings}`).join("\n\n") || "Pending")}</tr>`;
  }))}
<h2>Law enforcement referral</h2>
${referral.referred ? dl([row("Agency", referral.agency), row("Agency case number", referral.agencyCaseNumber), row("Referred on", formatDate(referral.referredOn)), row("Contact", referral.contact), row("Reason", referral.reason)]) : `<p class="note">Not referred.</p>`}
<h2>Narrative</h2>
<div class="pre">${escapeHtml(c.narrative || "Not written yet.")}</div>
<div class="sign"><div>Investigator signature and date</div><div>Reviewed by and date</div></div>`;
  return page(`Case ${c.caseNumber}`, body);
}

/** The printable AAR (works from the working review or the published copy). */
export function aarPrintHtml({ review: r, departmentName = "" }) {
  const list = (items) => (items?.length ? `<ul>${items.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>` : `<p class="note">None.</p>`);
  const body = `
<h1>After action review</h1>
<p class="meta">${escapeHtml(departmentName)}${departmentName ? " · " : ""}${escapeHtml(r.reviewNumber)}${r.version ? ` · version ${escapeHtml(r.version)}` : ""}${r.publishedAt ? ` · published ${escapeHtml(formatWhen(r.publishedAt))}` : ""}</p>
<h2>${escapeHtml(r.title)}</h2>
${dl([
    row("Incident date", formatDate(r.incidentDate)),
    row("Address", r.address),
    row("Incident type", r.incidentType),
    row("NERIS report", r.nerisReportNumber),
    row("Facilitator", r.facilitatorName),
    row("Participants", (r.participants || []).map((p) => [p.name, p.unit, p.role].filter(Boolean).join(", ")).join("; ")),
  ])}
<h2>Summary</h2><div class="pre">${escapeHtml(r.summary || "")}</div>
<h2>What was supposed to happen</h2><div class="pre">${escapeHtml(r.planned || "")}</div>
<h2>What happened</h2><div class="pre">${escapeHtml(r.happened || "")}</div>
<h2>Why there was a difference</h2><div class="pre">${escapeHtml(r.why || "")}</div>
${r.themes?.length ? `<h2>Themes</h2>${r.themes.map((t) => `<h3>${escapeHtml(t.title)}</h3><div class="pre">${escapeHtml(t.detail)}</div>`).join("")}` : ""}
<h2>Sustain</h2>${list(r.sustains)}
<h2>Improve</h2>${list(r.improves)}
<h2>Timeline</h2>
${table(["Time", "Unit", "Event"], [...(r.timeline || [])].map((t) => `<tr>${td(t.at ? formatWhen(t.at) : "")}${td(t.unit)}${td(t.label)}</tr>`))}
<h2>Action items</h2>
${table(["Action", "Owner", "Due", "Priority", "Status"], (r.actionItems || []).map((a) => `<tr>${td(a.text)}${td(a.ownerName || a.ownerRole)}${td(formatDate(a.dueDate))}${td(a.priority)}${td(ACTION_STATUS_LABELS[a.status] || a.status)}</tr>`))}
${r.aiAssisted || r.aiAssist ? `<p class="note">AI-assisted draft: the facilitator started from a draft written by an AI model (${escapeHtml((r.aiAssisted || r.aiAssist).model)}) from the participants' answers and the incident report, then edited and approved it.</p>` : ""}`;
  return page(`${r.reviewNumber} ${r.title}`, body);
}

/** Open a print window straight from the click (so pop-up blockers allow it), then fill it. */
export async function openPrintWindow(buildHtml) {
  const win = window.open("", "_blank");
  if (!win) throw new Error("Allow pop-ups for this site to print.");
  win.document.write("<p style=\"font-family:sans-serif\">Preparing the report…</p>");
  try {
    const html = await buildHtml();
    win.document.open();
    win.document.write(html);
    win.document.close();
  } catch (error) {
    win.close();
    throw error;
  }
}
