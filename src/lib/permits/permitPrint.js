/**
 * Printable permits and letters (HTML opened in a new window and printed; the browser's
 * "Save as PDF" makes the PDF). Pure string builders so they can be unit tested.
 */
import {
  citationLabel, formatDate, formatMoney, outcomeLabel, paymentMethodLabel, permitCategoryLabel, planReviewTypeLabel,
} from "./permitConstants.js";

export function escapeHtml(value = "") {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const e = escapeHtml;

const STYLE = `
  @page { size: letter; margin: 0.6in; }
  * { box-sizing: border-box; }
  body { font-family: Georgia, "Times New Roman", serif; color: #111; font-size: 12pt; line-height: 1.4; margin: 0; }
  .sheet { max-width: 7.3in; margin: 0 auto; }
  header.letterhead { border-bottom: 3px double #111; padding-bottom: 8px; margin-bottom: 18px; text-align: center; }
  header.letterhead h1 { font-size: 18pt; margin: 0; letter-spacing: 0.04em; text-transform: uppercase; }
  header.letterhead p { margin: 2px 0 0; font-size: 10.5pt; }
  h2 { font-size: 15pt; margin: 18px 0 6px; }
  h3 { font-size: 12pt; margin: 16px 0 6px; text-transform: uppercase; letter-spacing: 0.03em; }
  .permit-title { text-align: center; margin: 10px 0 16px; }
  .permit-title .number { font-family: "Courier New", monospace; font-size: 16pt; font-weight: bold; }
  table.fields { width: 100%; border-collapse: collapse; margin: 6px 0 12px; }
  table.fields th { text-align: left; width: 32%; font-weight: normal; color: #444; padding: 4px 8px 4px 0; vertical-align: top; }
  table.fields td { padding: 4px 0; vertical-align: top; }
  table.grid { width: 100%; border-collapse: collapse; margin: 6px 0 12px; font-size: 10.5pt; }
  table.grid th, table.grid td { border: 1px solid #999; padding: 5px 6px; text-align: left; vertical-align: top; }
  table.grid th { background: #eee; }
  ol, ul { margin: 4px 0 12px 22px; padding: 0; }
  li { margin: 3px 0; }
  .muted { color: #555; }
  .box { border: 2px solid #111; padding: 10px 14px; margin: 12px 0; }
  .signature { margin-top: 36px; display: flex; justify-content: space-between; gap: 24px; }
  .signature div { flex: 1; border-top: 1px solid #111; padding-top: 4px; font-size: 10.5pt; }
  footer { margin-top: 24px; font-size: 9.5pt; color: #333; border-top: 1px solid #999; padding-top: 6px; }
  .stamp { display: inline-block; border: 3px solid #111; padding: 4px 12px; font-weight: bold; letter-spacing: 0.06em; text-transform: uppercase; }
  .void { color: #a00; border-color: #a00; }
`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${e(title)}</title><style>${STYLE}</style></head><body><div class="sheet">${body}</div></body></html>`;
}

function letterhead(ctx = {}) {
  const lines = [ctx.departmentAddress, ctx.departmentPhone].filter(Boolean);
  return `<header class="letterhead"><h1>${e(ctx.departmentName || "Fire Department")}</h1><p>${e(ctx.office || "Fire Prevention")}</p>${lines.map((l) => `<p>${e(l)}</p>`).join("")}</header>`;
}

function contactLines(c = {}) {
  return [c.company, c.name, c.address, c.phone, c.email].filter(Boolean).map(e).join("<br>");
}

const rows = (pairs) => `<table class="fields"><tbody>${pairs.filter(([, v]) => v).map(([k, v]) => `<tr><th>${e(k)}</th><td>${v}</td></tr>`).join("")}</tbody></table>`;

/** The permit itself, to post at the site. */
export function buildPermitHtml(permit = {}, ctx = {}) {
  const type = permit.typeSnapshot || {};
  const voided = ["revoked", "expired"].includes(permit.status);
  const conditions = permit.conditions || [];
  const body = `
    ${letterhead(ctx)}
    <div class="permit-title">
      <div class="stamp${voided ? " void" : ""}">${voided ? `${e(permit.status)} — not valid` : `${e(permitCategoryLabel(type.category))} permit`}</div>
      <h2>${e(type.name || "Fire Code Permit")}</h2>
      <div class="number">${e(permit.permitNumber || "")}</div>
      ${type.codeReference ? `<div class="muted">${e(type.codeReference)}</div>` : ""}
    </div>
    ${rows([
      ["Issued to", contactLines(permit.applicant)],
      ["Location", e(permit.address || "")],
      ["Occupancy", e(permit.occupancySnapshot?.name || "")],
      ["Activity / work", e(permit.description || "")],
      ["Effective", e(formatDate(permit.effectiveDate))],
      ["Expires", e(permit.expiresOn ? formatDate(permit.expiresOn) : "No set expiration")],
      ["Event dates", permit.startDate ? e(`${formatDate(permit.startDate)}${permit.endDate ? ` to ${formatDate(permit.endDate)}` : ""}`) : ""],
      ["Application", e(permit.applicationNumber || "")],
      ["Fee", permit.fee?.amount ? e(`${formatMoney(permit.fee.amount)} — ${permit.feeStatus === "waived" ? "waived" : permit.feeStatus === "paid" ? "paid" : `balance ${formatMoney(permit.balanceDue)}`}`) : ""],
    ])}
    <h3>Conditions</h3>
    ${conditions.length ? `<ol>${conditions.map((c) => `<li>${e(c)}</li>`).join("")}</ol>` : `<p class="muted">No special conditions. The adopted fire code applies.</p>`}
    <div class="signature">
      <div>${e(permit.signature?.official || ctx.issuingOfficial || permit.issuedByName || "")}<br><span class="muted">${e(permit.signature?.title || ctx.officialTitle || "Fire Code Official")}</span></div>
      <div>Issued ${e(formatDate(permit.issuedAt))}</div>
    </div>
    ${ctx.permitFooter ? `<footer>${e(ctx.permitFooter)}</footer>` : ""}`;
  return page(`Permit ${permit.permitNumber || ""}`, body);
}

/** Approval (with what remains before issue) or denial letter for an application. */
export function buildPermitDecisionLetterHtml(permit = {}, ctx = {}) {
  const type = permit.typeSnapshot || {};
  const denied = permit.status === "denied";
  const decision = permit.decision || {};
  const body = `
    ${letterhead(ctx)}
    <p>${e(formatDate(decision.at || permit.updatedAt))}</p>
    <p>${contactLines(permit.applicant)}</p>
    <p><strong>Re: ${e(type.name || "Permit")} application ${e(permit.applicationNumber || "")}</strong><br>${e(permit.address || "")}</p>
    ${denied
      ? `<p>Your application has been <strong>denied</strong> for the following reason:</p><div class="box">${e(decision.note || "")}</div><p>You may submit a new application once the reason above has been addressed. Contact the fire prevention office with questions.</p>`
      : `<p>Your application has been <strong>approved</strong>.${permit.balanceDue > 0 ? ` A fee of ${e(formatMoney(permit.balanceDue))} is due before the permit is issued.` : ""}${(type.requiredInspections || []).length && type.inspectionBeforeIssue ? ` The following inspections must pass before the permit is issued: ${e(type.requiredInspections.map((r) => r.name).join(", "))}.` : ""}</p>
         ${(permit.conditions || []).length ? `<h3>Conditions of approval</h3><ol>${permit.conditions.map((c) => `<li>${e(c)}</li>`).join("")}</ol>` : ""}`}
    <div class="signature"><div>${e(decision.byName || ctx.issuingOfficial || "")}<br><span class="muted">${e(ctx.officialTitle || "Fire Prevention")}</span></div><div></div></div>`;
  return page(`${denied ? "Denial" : "Approval"} ${permit.applicationNumber || ""}`, body);
}

/** A receipt for the payments on a permit. */
export function buildPermitReceiptHtml(permit = {}, ctx = {}) {
  const payments = (permit.payments || []).filter((p) => !p.voidedAt);
  const body = `
    ${letterhead(ctx)}
    <h2>Payment receipt</h2>
    ${rows([
      ["Application", e(permit.applicationNumber || "")],
      ["Permit", e(permit.permitNumber || "Not issued yet")],
      ["Permit type", e(permit.typeSnapshot?.name || "")],
      ["Paid by", contactLines(permit.applicant)],
    ])}
    <table class="grid"><thead><tr><th>Date</th><th>Method</th><th>Reference</th><th>Amount</th></tr></thead><tbody>
      ${payments.map((p) => `<tr><td>${e(formatDate(p.receivedOn))}</td><td>${e(paymentMethodLabel(p.method))}</td><td>${e(p.reference || "")}</td><td>${e(formatMoney(p.amount))}</td></tr>`).join("") || `<tr><td colspan="4">No payments recorded.</td></tr>`}
    </tbody></table>
    ${rows([
      ["Fee", e(formatMoney(permit.fee?.amount))],
      ["Paid", e(formatMoney(permit.amountPaid))],
      ["Balance due", e(permit.feeStatus === "waived" ? "Waived" : formatMoney(permit.balanceDue))],
    ])}`;
  return page(`Receipt ${permit.applicationNumber || ""}`, body);
}

/** The letter for one plan review cycle, from the snapshot taken when it was decided. */
export function buildPlanReviewLetterHtml(submittal = {}, cycle = {}, ctx = {}) {
  const letter = cycle.letter || {};
  const comments = letter.comments || [];
  const open = comments.filter((c) => c.status === "open");
  const resolved = comments.filter((c) => c.status === "resolved");
  const commentTable = (list) => `<table class="grid"><thead><tr><th>#</th><th>Sheet</th><th>Code section</th><th>Comment</th><th>Type</th></tr></thead><tbody>
    ${list.map((c, i) => `<tr><td>${i + 1}</td><td>${e([c.sheet, c.detail].filter(Boolean).join(" / "))}</td><td>${e(citationLabel(c.codeRef))}</td><td>${e(c.comment)}${c.status === "resolved" && c.resolution ? `<br><span class="muted">Resolved: ${e(c.resolution)}</span>` : ""}</td><td>${c.severity === "required" ? "Required" : "Advisory"}</td></tr>`).join("")}
  </tbody></table>`;
  const outcomeText = {
    approved: "The plans are <strong>approved</strong>.",
    approved_conditions: "The plans are <strong>approved with the conditions below</strong>.",
    revise_resubmit: "The plans are <strong>not approved</strong>. Revise them to address the comments below and resubmit. Respond to each comment in writing with the resubmittal.",
    denied: "The plans are <strong>denied</strong>.",
  }[letter.outcome] || "";
  const body = `
    ${letterhead(ctx)}
    <p>${e(formatDate(letter.date || cycle.decidedOn))}</p>
    <p>${contactLines(submittal.applicant)}</p>
    <p><strong>Re: Plan review ${e(submittal.submittalNumber || "")}, review ${e(cycle.number || 1)}</strong><br>
      ${e(submittal.projectName || "")} — ${e(planReviewTypeLabel(submittal.projectType))}<br>${e(submittal.address || "")}
      ${submittal.buildingPermitNumber ? `<br>Building permit ${e(submittal.buildingPermitNumber)}` : ""}</p>
    <p><span class="stamp">${e(outcomeLabel(letter.outcome))}</span></p>
    <p>${outcomeText}</p>
    ${letter.summary ? `<div class="box">${e(letter.summary).replace(/\n/g, "<br>")}</div>` : ""}
    ${(letter.planSets || []).length ? `<p class="muted">Documents reviewed: ${e(letter.planSets.map((p) => p.label || p.name).join("; "))}</p>` : ""}
    ${(letter.conditions || []).length ? `<h3>Conditions of approval</h3><ol>${letter.conditions.map((c) => `<li>${e(c)}</li>`).join("")}</ol>` : ""}
    ${open.length ? `<h3>${letter.outcome === "revise_resubmit" ? "Comments to address" : "Open comments"}</h3>${commentTable(open)}` : ""}
    ${resolved.length ? `<h3>Comments resolved in this review</h3>${commentTable(resolved)}` : ""}
    <div class="signature"><div>${e(letter.reviewerName || "")}<br><span class="muted">${e(letter.reviewerTitle || "Plans Examiner")}</span></div><div></div></div>
    ${letter.footer ? `<footer>${e(letter.footer)}</footer>` : ""}`;
  return page(`Plan review letter ${submittal.submittalNumber || ""} review ${cycle.number || ""}`, body);
}

/** Open the HTML in a new window and print it. Returns false when pop-ups are blocked. */
export function openPrintWindow(html) {
  const win = window.open("", "_blank");
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 250);
  return true;
}
