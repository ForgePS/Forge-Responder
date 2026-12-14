/**
 * PPE bulk import in the browser: the CSV template and reading a CSV or XLSX file into a
 * header row and rows of cell text. Nothing is checked here beyond the file being
 * readable: the server (functions/lib/parity/ppe/importLogic.js) checks every row, on
 * preview and again on apply. IMPORT_COLUMNS mirrors importLogic.COLUMNS
 * (tests/unit/ppeImport.test.mjs checks they agree).
 */
export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;

/** [key, header, example, help] in template order. */
export const IMPORT_COLUMNS = [
  ["itemNumber", "ID number", "C-101", "Your department's number for the item. Uses the serial number when empty."],
  ["category", "Kind", "Coat", "Required. Coat, Pants, Helmet, Hood, Gloves, Boots, Wildland gear, Technical rescue gear, Station wear, SCBA pack, SCBA cylinder, SCBA facepiece or Other."],
  ["serialNumber", "Serial number", "GX123456", ""],
  ["manufacturer", "Manufacturer", "Globe", ""],
  ["model", "Model", "G-Xtreme 3.0", ""],
  ["size", "Size", "44R", ""],
  ["color", "Color", "Tan", ""],
  ["manufactureDate", "Manufacture date", "2021-03-15", "YYYY-MM-DD or MM/DD/YYYY."],
  ["inServiceDate", "In-service date", "2021-06-01", ""],
  ["purchaseDate", "Purchase date", "2021-05-01", ""],
  ["purchaseCost", "Purchase cost", "1850.00", ""],
  ["nfpaEdition", "NFPA edition", "NFPA 1971 (2018)", ""],
  ["cylinderType", "Cylinder type", "", "Cylinders only: composite, aluminum or steel."],
  ["cylinderCapacity", "Cylinder capacity", "", ""],
  ["status", "Status", "In service", "In service (default), Out for service or Retired."],
  ["assignedTo", "Assigned to", "Pat Jones", "A member's name as it is in Personnel."],
  ["employeeId", "Employee ID", "", "Matches the member by Personnel id, badge, agency, payroll or firefighter id. Wins over the name."],
  ["stationPool", "Station pool", "", "For spare gear kept at a station instead of a member."],
  ["lastAdvancedInspection", "Last advanced inspection", "2026-02-10", "Sets when the next one is due."],
  ["lastAdvancedCleaning", "Last advanced cleaning", "2026-02-10", ""],
  ["lastFlowTest", "Last flow test", "", "SCBA packs."],
  ["lastHydroTest", "Last hydrostatic test", "", "SCBA cylinders."],
  ["notes", "Notes", "", ""],
];

const quote = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** The template: the header row and one example row (delete it before importing). */
export function templateCsv() {
  return `${IMPORT_COLUMNS.map(([, header]) => quote(header)).join(",")}\n${IMPORT_COLUMNS.map(([, , example]) => quote(example)).join(",")}\n`;
}

export function downloadTemplate() {
  const blob = new Blob([templateCsv()], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "ppe-import-template.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const pad = (n) => String(n).padStart(2, "0");

/** One cell as text: dates from a spreadsheet become YYYY-MM-DD. */
export function cellText(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).trim();
}

/**
 * Rows of cells (the first sheet's, or the CSV's) → { headers, rows, headerRow }, dropping empty
 * rows at the end. Throws with a message a member can act on.
 */
export function sheetFromRows(table = []) {
  const rows = table.map((row) => (Array.isArray(row) ? row.map(cellText) : []));
  while (rows.length && !rows[rows.length - 1].some(Boolean)) rows.pop();
  const headerIndex = rows.findIndex((row) => row.some(Boolean));
  if (headerIndex < 0) throw new Error("The file is empty.");
  const headers = rows[headerIndex];
  const body = rows.slice(headerIndex + 1).map((row) => row.slice(0, headers.length));
  if (!body.length) throw new Error("The file has a header row but no gear rows.");
  if (body.length > MAX_IMPORT_ROWS) throw new Error(`The file has ${body.length} rows. Import at most ${MAX_IMPORT_ROWS} at a time; split the file.`);
  return { headers, rows: body, headerRow: headerIndex + 1 };
}

/** Read a .csv, .xlsx or .xls file in the browser. Returns { headers, rows, headerRow }. */
export async function readImportFile(file) {
  if (!file) throw new Error("Choose a file.");
  if (file.size > MAX_IMPORT_FILE_BYTES) throw new Error("The file is larger than 5 MB. Split it into smaller files.");
  const name = String(file.name || "").toLowerCase();
  const XLSX = await import("xlsx");
  let workbook;
  if (name.endsWith(".csv") || file.type === "text/csv") {
    // Read CSV text as text: serial numbers keep their leading zeros and dates stay as written.
    workbook = XLSX.read(await file.text(), { type: "string", raw: true });
  } else if (/\.(xlsx|xls)$/.test(name)) {
    workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  } else {
    throw new Error("Choose a .csv or .xlsx file.");
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error("The file has no sheets.");
  const table = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "", blankrows: true });
  return sheetFromRows(table);
}
