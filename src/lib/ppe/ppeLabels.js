/**
 * Printable QR labels for PPE and SCBA. Each label's QR code holds the item's address in
 * this app (gearUrl), so scanning it with a phone's camera opens the item. The ID number
 * and serial are printed beside the code for typing in when a label is worn.
 */
import QRCode from "qrcode";
import { CATEGORY_LABELS, describeAssignee, gearUrl } from "./ppeDisplay.js";

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function gearQrDataUrl(item, width = 240) {
  return QRCode.toDataURL(gearUrl(item), { width, margin: 1, errorCorrectionLevel: "M" });
}

/** The label sheet as a complete HTML document (one label per item). */
export async function buildGearLabelSheet(items = [], departmentName = "") {
  const labels = await Promise.all(items.map(async (item) => ({ item, qr: await gearQrDataUrl(item) })));
  const body = labels.map(({ item, qr }) => `
    <div class="label">
      <img src="${qr}" alt="" />
      <div class="text">
        <strong>${escapeHtml(CATEGORY_LABELS[item.category] || "Gear")}${item.size ? ` · ${escapeHtml(item.size)}` : ""}</strong>
        <span class="id">${escapeHtml(item.itemNumber || item.id)}</span>
        ${item.serialNumber ? `<span>S/N ${escapeHtml(item.serialNumber)}</span>` : ""}
        ${item.manufactureDate ? `<span>Mfd ${escapeHtml(item.manufactureDate)}</span>` : ""}
        ${item.assignee?.kind ? `<span>${escapeHtml(describeAssignee(item.assignee))}</span>` : ""}
        ${departmentName ? `<span class="dept">${escapeHtml(departmentName)}</span>` : ""}
      </div>
    </div>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>PPE labels</title>
<style>
  @page { margin: 10mm; }
  body { font-family: Arial, Helvetica, sans-serif; margin: 0; color: #000; background: #fff; }
  .sheet { display: grid; grid-template-columns: repeat(auto-fill, 66mm); gap: 4mm; }
  .label { display: flex; gap: 3mm; align-items: center; border: 1px dashed #999; border-radius: 2mm; padding: 2mm; height: 30mm; box-sizing: border-box; break-inside: avoid; }
  .label img { width: 25mm; height: 25mm; flex: none; }
  .text { display: grid; gap: 0.6mm; font-size: 7.5pt; min-width: 0; }
  .text strong { font-size: 9pt; line-height: 1.15; }
  .id { font-family: "Courier New", monospace; font-size: 10pt; font-weight: bold; }
  .dept { color: #444; }
  .hint { font-size: 10pt; margin: 0 0 6mm; }
  @media print { .hint { display: none; } .label { border-color: #ccc; } }
</style></head><body>
<p class="hint">Print on durable label stock (laundry-safe labels for turnout gear). Scan with a phone camera to open the item.</p>
<div class="sheet">${body}</div>
<script>window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 200); });</script>
</body></html>`;
}

/** Open the label sheet in a new window and print it (opened from the click, so pop-up blockers allow it). */
export async function printGearLabels(items, departmentName) {
  const win = window.open("", "_blank");
  if (!win) throw new Error("Allow pop-ups for this site to print labels.");
  win.document.write("<p style=\"font-family:sans-serif\">Preparing labels…</p>");
  try {
    const html = await buildGearLabelSheet(items, departmentName);
    win.document.open();
    win.document.write(html);
    win.document.close();
  } catch (error) {
    win.close();
    throw error;
  }
}
