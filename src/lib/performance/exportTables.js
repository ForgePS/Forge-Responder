/**
 * Downloads and printable reports for the performance pages: CSV (RFC 4180), XLSX
 * workbooks (the xlsx package, loaded when first used) and a print window with plain
 * tables that prints the same in any theme.
 */

/** Rows -> CSV text. `columns` = [{ key, label }] (default: the first row's keys). */
export function toCsv(rows = [], columns = null) {
  const cols = columns || Object.keys(rows[0] || {}).map((key) => ({ key, label: key }));
  const q = (v) => {
    let s = v === null || v === undefined ? "" : String(v);
    // Text that a spreadsheet would run as a formula gets a leading apostrophe.
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.map((c) => q(c.label)).join(","), ...rows.map((r) => cols.map((c) => q(r[c.key])).join(","))].join("\r\n");
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsv(filename, rows, columns) {
  save(new Blob([toCsv(rows, columns)], { type: "text/csv;charset=utf-8" }), filename);
}

/** sheets = [{ name, rows: [{...}] }] (sheet names are cut to Excel's 31 characters). */
export async function downloadXlsx(filename, sheets = []) {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const used = new Set();
  for (const sheet of sheets) {
    let name = String(sheet.name || "Sheet").replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Sheet";
    for (let i = 2; used.has(name); i += 1) name = `${name.slice(0, 28)} ${i}`;
    used.add(name);
    const ws = XLSX.utils.json_to_sheet(sheet.rows?.length ? sheet.rows : [{ Note: "Nothing to show for these filters." }]);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  XLSX.writeFile(wb, filename);
}

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * Open a print window. sections = [{ title, note?, columns: [{ key, label }], rows }].
 * Everything is escaped; no scripts.
 */
export function printReport({ title, subtitle = "", sections = [] }) {
  const win = window.open("", "_blank", "width=1000,height=800");
  if (!win) return false;
  const body = sections.map((s) => `
    <section>
      <h2>${esc(s.title)}</h2>
      ${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}
      <table>
        <thead><tr>${s.columns.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead>
        <tbody>${(s.rows.length ? s.rows : [{}]).map((r) => `<tr>${s.columns.map((c) => `<td>${esc(r[c.key] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>
    </section>`).join("");
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
    <style>
      body { font: 12px/1.4 system-ui, sans-serif; color: #111; margin: 24px; }
      h1 { font-size: 20px; margin: 0 0 4px; } h2 { font-size: 15px; margin: 22px 0 6px; }
      .sub, .note { color: #555; margin: 0 0 8px; }
      table { border-collapse: collapse; width: 100%; page-break-inside: auto; }
      th, td { border: 1px solid #bbb; padding: 4px 6px; text-align: left; vertical-align: top; }
      th { background: #eee; } tr { page-break-inside: avoid; }
      @page { margin: 14mm; }
    </style></head><body>
    <h1>${esc(title)}</h1>${subtitle ? `<p class="sub">${esc(subtitle)}</p>` : ""}${body}
    <p class="note">Printed ${esc(new Date().toLocaleString())} from FORGE Responder.</p>
    </body></html>`);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 250);
  return true;
}
