/**
 * PPE & SCBA bulk import: the spreadsheet rules, with no Firestore access.
 *
 * The browser reads a CSV or XLSX file into a header row and rows of cell text and sends
 * them as they are; everything is checked here (the browser's reading is never trusted):
 * the size limits, which columns are which (by header, with common aliases), each row's
 * required fields, choices and dates, duplicate ID numbers and serial numbers within the
 * file and against gear already registered, and the member each row assigns gear to
 * (matched by employee/badge id or by name in Personnel).
 *
 * The template's columns are mirrored in src/lib/ppe/ppeImport.js (tests/unit/ppeImport.test.mjs
 * checks they agree).
 */
const logic = require("./logic");

const MAX_ROWS = 2000;
const MAX_COLUMNS = 40;
const MAX_CELL = 2000;
const MAX_PAYLOAD_CHARS = 3_000_000;

class ImportError extends Error {}

/** The template, in order. `aliases` are other headers people use for the same column. */
const COLUMNS = [
  { key: "itemNumber", header: "ID number", aliases: ["id", "item number", "item id", "gear id", "gear number", "asset number", "asset id", "tag", "tag number"], example: "C-101", help: "Your department's number for the item. Uses the serial number when empty." },
  { key: "category", header: "Kind", aliases: ["category", "type", "gear type", "item type", "kind of gear"], required: true, example: "Coat", help: "Coat, Pants, Helmet, Hood, Gloves, Boots, Wildland gear, Technical rescue gear, Station wear, SCBA pack, SCBA cylinder, SCBA facepiece or Other." },
  { key: "serialNumber", header: "Serial number", aliases: ["serial", "serial no", "sn", "s n", "serial #"], example: "GX123456" },
  { key: "manufacturer", header: "Manufacturer", aliases: ["make", "mfr", "brand", "maker"], example: "Globe" },
  { key: "model", header: "Model", aliases: [], example: "G-Xtreme 3.0" },
  { key: "size", header: "Size", aliases: [], example: "44R" },
  { key: "color", header: "Color", aliases: ["colour"], example: "Tan" },
  { key: "manufactureDate", header: "Manufacture date", aliases: ["manufactured", "date of manufacture", "mfg date", "manufactured on", "dom"], example: "2021-03-15", help: "YYYY-MM-DD or MM/DD/YYYY." },
  { key: "inServiceDate", header: "In-service date", aliases: ["in service", "in service date", "issued", "issue date", "date issued", "placed in service"], example: "2021-06-01" },
  { key: "purchaseDate", header: "Purchase date", aliases: ["purchased", "date purchased"], example: "2021-05-01" },
  { key: "purchaseCost", header: "Purchase cost", aliases: ["cost", "price", "purchase price"], example: "1850.00" },
  { key: "nfpaEdition", header: "NFPA edition", aliases: ["nfpa", "edition", "nfpa standard"], example: "NFPA 1971 (2018)" },
  { key: "cylinderType", header: "Cylinder type", aliases: [], example: "", help: "Cylinders only: composite, aluminum or steel." },
  { key: "cylinderCapacity", header: "Cylinder capacity", aliases: ["capacity", "cylinder rating", "rating"], example: "" },
  { key: "status", header: "Status", aliases: ["condition"], example: "In service", help: "In service (default), Out for service or Retired." },
  { key: "assignedTo", header: "Assigned to", aliases: ["member", "member name", "assignee", "assigned member", "firefighter", "issued to", "owner"], example: "Pat Jones", help: "A member's name as it is in Personnel." },
  { key: "employeeId", header: "Employee ID", aliases: ["employee number", "employee #", "badge", "badge number", "personnel id", "payroll id", "member id"], example: "", help: "Matches the member by Personnel id, badge, agency, payroll or firefighter id. Wins over the name." },
  { key: "stationPool", header: "Station pool", aliases: ["pool", "station", "spare at station"], example: "", help: "For spare gear kept at a station instead of a member." },
  { key: "lastAdvancedInspection", header: "Last advanced inspection", aliases: ["advanced inspection", "last inspection", "last advanced inspection date"], example: "2026-02-10", help: "Sets when the next one is due." },
  { key: "lastAdvancedCleaning", header: "Last advanced cleaning", aliases: ["advanced cleaning", "last cleaning", "last advanced cleaning date"], example: "2026-02-10" },
  { key: "lastFlowTest", header: "Last flow test", aliases: ["flow test", "last posi check", "posi check"], example: "", help: "SCBA packs." },
  { key: "lastHydroTest", header: "Last hydrostatic test", aliases: ["hydro test", "last hydro", "last hydro test", "hydrostatic test"], example: "", help: "SCBA cylinders." },
  { key: "notes", header: "Notes", aliases: ["comments", "remarks"], example: "" },
];
const COLUMN_KEYS = COLUMNS.map((c) => c.key);

const normalize = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const cell = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

const HEADER_LOOKUP = new Map();
for (const column of COLUMNS) {
  for (const name of [column.key, column.header, ...column.aliases]) {
    const k = normalize(name);
    if (k && !HEADER_LOOKUP.has(k)) HEADER_LOOKUP.set(k, column.key);
  }
}

const CATEGORY_ALIASES = {
  jacket: "coat", turnoutcoat: "coat", bunkercoat: "coat", coats: "coat",
  trousers: "pants", turnoutpants: "pants", bunkerpants: "pants", pant: "pants",
  glove: "gloves", boot: "boots", helmets: "helmet", hoods: "hood", particulatehood: "hood",
  wildlandgear: "wildland", technicalrescue: "technical", technicalrescuegear: "technical", stationwear: "station", stationuniform: "station",
  scba: "scba_pack", pack: "scba_pack", scbapack: "scba_pack", airpack: "scba_pack",
  cylinder: "scba_cylinder", bottle: "scba_cylinder", scbacylinder: "scba_cylinder", scbabottle: "scba_cylinder",
  facepiece: "scba_facepiece", mask: "scba_facepiece", scbamask: "scba_facepiece", scbafacepiece: "scba_facepiece",
};
const CATEGORY_LOOKUP = new Map();
for (const c of logic.CATEGORIES) {
  CATEGORY_LOOKUP.set(normalize(c), c);
  CATEGORY_LOOKUP.set(normalize(logic.CATEGORY_LABELS[c]), c);
}
for (const [alias, c] of Object.entries(CATEGORY_ALIASES)) if (!CATEGORY_LOOKUP.has(alias)) CATEGORY_LOOKUP.set(alias, c);

const STATUS_LOOKUP = new Map([
  ["", "in_service"], ["inservice", "in_service"], ["active", "in_service"], ["frontline", "in_service"],
  ["outforservice", "out_for_service"], ["outofservice", "out_for_service"], ["oos", "out_for_service"],
  ["retired", "retired"],
]);

function parseCategory(value) {
  return CATEGORY_LOOKUP.get(normalize(value)) || "";
}

function parseStatus(value) {
  const key = normalize(value);
  return STATUS_LOOKUP.has(key) ? STATUS_LOOKUP.get(key) : null;
}

/** A date cell: YYYY-MM-DD, YYYY/MM/DD, M/D/YYYY or M/D/YY (US order). "" when empty; null when unreadable. */
function parseDate(value, today = logic.isoDate()) {
  const v = cell(value);
  if (!v) return "";
  let y; let m; let d;
  let match = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/);
  if (match) [, y, m, d] = match;
  else {
    match = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
    if (!match) return null;
    [, m, d, y] = match;
    if (y.length === 2) {
      const yy = Number(y);
      const cutoff = Number(today.slice(2, 4)) + 1;
      y = String(yy <= cutoff ? 2000 + yy : 1900 + yy);
    }
  }
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return logic.isIsoDate(iso) ? iso : null;
}

/** A dollar amount ($ and commas allowed). "" → null; returns NaN when unreadable. */
function parseMoney(value) {
  const v = cell(value).replace(/[$,\s]/g, "");
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return Number.NaN;
  return Math.round(n * 100) / 100;
}

/**
 * Check the sheet's shape and limits and work out which column is which. `input` is
 * { headers: [text], rows: [[text]], headerRow? }. Throws ImportError for a file that can't be used.
 * Returns { columns: { key: index }, ignored: [header], rows: [[text]] }.
 */
function readSheet(input = {}) {
  const headers = input.headers;
  const rows = input.rows;
  if (!Array.isArray(headers) || !headers.length) throw new ImportError("The file has no header row. Start from the template.");
  if (!Array.isArray(rows)) throw new ImportError("The file has no rows.");
  if (headers.length > MAX_COLUMNS) throw new ImportError(`The file has ${headers.length} columns; the most is ${MAX_COLUMNS}.`);
  if (rows.length > MAX_ROWS) throw new ImportError(`The file has ${rows.length} rows; import at most ${MAX_ROWS} at a time.`);
  let size = 0;
  for (const h of headers) {
    if (h !== null && typeof h === "object") throw new ImportError("The header row can only hold text.");
    size += String(h ?? "").length;
  }
  for (const row of rows) {
    if (!Array.isArray(row)) throw new ImportError("Each row must be a list of cells.");
    if (row.length > MAX_COLUMNS) throw new ImportError(`A row has more than ${MAX_COLUMNS} cells.`);
    for (const value of row) {
      if (value !== null && typeof value === "object") throw new ImportError("Cells can only hold text, numbers or dates.");
      const length = String(value ?? "").length;
      if (length > MAX_CELL) throw new ImportError(`A cell is longer than ${MAX_CELL} characters.`);
      size += length;
    }
    if (size > MAX_PAYLOAD_CHARS) throw new ImportError("The file is too large. Split it into smaller files.");
  }
  const columns = {};
  const ignored = [];
  headers.forEach((h, index) => {
    const key = HEADER_LOOKUP.get(normalize(h));
    if (!key) {
      if (cell(h)) ignored.push(cell(h).slice(0, 60));
      return;
    }
    if (columns[key] !== undefined) throw new ImportError(`Two columns are both "${COLUMNS.find((c) => c.key === key).header}". Keep one.`);
    columns[key] = index;
  });
  if (columns.category === undefined) throw new ImportError('The file needs a "Kind" column (coat, pants, helmet, SCBA pack, …).');
  if (columns.itemNumber === undefined && columns.serialNumber === undefined) {
    throw new ImportError('The file needs an "ID number" or a "Serial number" column.');
  }
  // Rows with nothing in them are dropped, keeping their spreadsheet row numbers (the
  // header is on row `headerRow`, 1 unless the sheet starts with blank rows).
  const headerRow = Number.isInteger(input.headerRow) && input.headerRow >= 1 && input.headerRow <= 1000 ? input.headerRow : 1;
  const kept = rows.map((row, i) => ({ rowNumber: headerRow + 1 + i, cells: row })).filter((r) => r.cells.some((v) => cell(v)));
  if (!kept.length) throw new ImportError("The file has no rows to import.");
  return { columns, ignored, rows: kept };
}

const textLimits = {
  itemNumber: 60, serialNumber: 80, manufacturer: 120, model: 120, size: 40, color: 40, nfpaEdition: 40,
  cylinderCapacity: 40, notes: 2000, assignedTo: 120, employeeId: 60, stationPool: 120,
};

/** One row's values by column key (text, trimmed and cut to the field's length). */
function rowValues(cells, columns) {
  const out = {};
  for (const key of COLUMN_KEYS) {
    const index = columns[key];
    const raw = index === undefined ? "" : cells[index];
    out[key] = key === "notes" ? String(raw ?? "").trim() : cell(raw);
  }
  return out;
}

/**
 * Check one row on its own (no other rows, no Firestore). Returns { details, last, status,
 * assignment: { name, employeeId, stationName }, errors, warnings }. `details` has the
 * same shape gear.js stores for a new item.
 */
function validateRow(values, today = logic.isoDate()) {
  const errors = [];
  const warnings = [];
  for (const [key, max] of Object.entries(textLimits)) {
    if (values[key] && values[key].length > max) errors.push(`${COLUMNS.find((c) => c.key === key).header} is longer than ${max} characters.`);
  }
  const category = parseCategory(values.category);
  if (!values.category) errors.push("Kind is required.");
  else if (!category) errors.push(`Kind "${values.category.slice(0, 40)}" isn't one of the kinds of gear.`);
  const serialNumber = values.serialNumber.slice(0, 80);
  const itemNumber = values.itemNumber.slice(0, 60) || serialNumber.slice(0, 60);
  if (!itemNumber) errors.push("Give an ID number or a serial number.");

  const date = (key, label) => {
    const v = parseDate(values[key], today);
    if (v === null) { errors.push(`${label} "${values[key].slice(0, 20)}" isn't a date (use YYYY-MM-DD or MM/DD/YYYY).`); return ""; }
    return v;
  };
  const manufactureDate = date("manufactureDate", "Manufacture date");
  const inServiceDate = date("inServiceDate", "In-service date");
  const purchaseDate = date("purchaseDate", "Purchase date");
  if (manufactureDate && manufactureDate > today) errors.push("Manufacture date can't be in the future.");
  if (manufactureDate && inServiceDate && inServiceDate < manufactureDate) errors.push("In-service date can't be before the manufacture date.");
  const purchaseCost = parseMoney(values.purchaseCost);
  if (Number.isNaN(purchaseCost)) errors.push("Purchase cost must be a dollar amount of zero or more.");

  let cylinderType = "";
  if (category === "scba_cylinder") {
    cylinderType = normalize(values.cylinderType);
    if (!logic.CYLINDER_TYPES.includes(cylinderType)) errors.push("Cylinders need a cylinder type: composite, aluminum or steel.");
  } else if (values.cylinderType) warnings.push("Cylinder type is only kept for SCBA cylinders.");

  const status = parseStatus(values.status);
  if (status === null) errors.push(`Status "${values.status.slice(0, 30)}" must be In service, Out for service or Retired.`);

  const rules = logic.categoryRules(category);
  const last = {};
  const lastDate = (key, field, label, applies) => {
    const v = date(key, label);
    if (!v) return;
    if (v > today) { errors.push(`${label} can't be in the future.`); return; }
    if (manufactureDate && v < manufactureDate) { errors.push(`${label} can't be before the manufacture date.`); return; }
    if (!applies) { warnings.push(`${label} doesn't apply to this kind of gear and was left out.`); return; }
    last[field] = v;
  };
  lastDate("lastAdvancedInspection", "advancedInspection", "Last advanced inspection", rules.advancedInspection);
  lastDate("lastAdvancedCleaning", "advancedCleaning", "Last advanced cleaning", rules.advancedCleaning);
  lastDate("lastFlowTest", "flowTest", "Last flow test", rules.flowTest);
  lastDate("lastHydroTest", "hydroTest", "Last hydrostatic test", rules.hydroTest);
  if (last.advancedInspection) last.routineInspection = last.advancedInspection;
  if (last.advancedCleaning) last.routineCleaning = last.advancedCleaning;

  const assignment = { name: values.assignedTo, employeeId: values.employeeId, stationName: values.stationPool };
  if ((assignment.name || assignment.employeeId) && assignment.stationName) errors.push("Assign to a member or a station pool, not both.");
  if (status === "retired" && (assignment.name || assignment.employeeId || assignment.stationName)) {
    warnings.push("Retired gear isn't assigned; the assignment was left out.");
    assignment.name = ""; assignment.employeeId = ""; assignment.stationName = "";
  }
  if (category && !manufactureDate && !inServiceDate && (rules.retirement || rules.hydroTest)) {
    warnings.push("No manufacture or in-service date: due dates start from today's import.");
  }

  const details = {
    itemNumber,
    category,
    manufacturer: values.manufacturer.slice(0, 120),
    model: values.model.slice(0, 120),
    serialNumber,
    size: values.size.slice(0, 40),
    color: values.color.slice(0, 40),
    manufactureDate,
    inServiceDate,
    purchaseDate,
    purchaseCost: Number.isNaN(purchaseCost) ? null : purchaseCost,
    nfpaEdition: values.nfpaEdition.slice(0, 40),
    cylinderType,
    cylinderCapacity: category === "scba_cylinder" ? values.cylinderCapacity.slice(0, 40) : "",
    notes: values.notes.slice(0, 2000),
  };
  return { details, last, status: status || "in_service", assignment, errors, warnings };
}

// ---------------------------------------------------------------- members

const nameKey = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const PERSON_ID_FIELDS = ["id", "badgeNumber", "agencyPersonnelId", "payrollId", "employeeId", "employeeNumber", "firefighterId"];

function personDisplayName(p = {}) {
  return String(p.name || [p.firstName, p.lastName].filter(Boolean).join(" ") || p.id || "").trim().slice(0, 120);
}

/** Lookups from Personnel: every id-like field, and the names a person might be written as. */
function buildPersonIndex(personnel = []) {
  const byId = new Map();
  const byName = new Map();
  const add = (map, key, person) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, new Map());
    map.get(key).set(String(person.id), person);
  };
  for (const p of personnel) {
    if (!p || !p.id) continue;
    if (p.status && /inactive|former|separated|terminated/i.test(String(p.status))) continue;
    for (const field of PERSON_ID_FIELDS) add(byId, logic.lookupKey(p[field]), p);
    const first = nameKey(p.firstName);
    const last = nameKey(p.lastName);
    const middle = nameKey(p.middleName);
    const names = [nameKey(p.name), `${first} ${last}`, `${last} ${first}`, middle ? `${first} ${middle} ${last}` : "", middle ? `${last} ${first} ${middle}` : ""];
    for (const n of names) add(byName, n.trim(), p);
  }
  return { byId, byName };
}

/** The Personnel record a row means: by employee id when given, else by name. { person } or { error }. */
function matchPerson(index, { name = "", employeeId = "" }) {
  if (employeeId) {
    const found = index.byId.get(logic.lookupKey(employeeId));
    if (!found || !found.size) return { error: `No member in Personnel has employee ID "${employeeId.slice(0, 40)}".` };
    if (found.size > 1) return { error: `More than one member in Personnel has employee ID "${employeeId.slice(0, 40)}".` };
    const person = [...found.values()][0];
    return { person };
  }
  // "Last, First" is read as "First Last".
  const written = name.includes(",") ? name.split(",").map((s) => s.trim()).reverse().join(" ") : name;
  const found = index.byName.get(nameKey(written));
  if (!found || !found.size) return { error: `No member in Personnel is named "${name.slice(0, 60)}". Check the spelling or add an Employee ID column.` };
  if (found.size > 1) return { error: `More than one member in Personnel is named "${name.slice(0, 60)}". Add an Employee ID column.` };
  return { person: [...found.values()][0] };
}

/**
 * Check every row: each on its own, then duplicate ID numbers and serial numbers within the
 * file and against `existing` ({ itemNumbers: Set, serials: Set } of lookup keys), then the
 * member each row assigns gear to. Returns [{ rowNumber, ok, errors, warnings, details,
 * last, status, assignee }] where assignee is { kind, personId, personName, stationName }.
 */
function validateRows(sheet, { existing = { itemNumbers: new Set(), serials: new Set() }, personnel = [], today = logic.isoDate() } = {}) {
  const index = buildPersonIndex(personnel);
  const results = sheet.rows.map(({ rowNumber, cells }) => ({ rowNumber, ...validateRow(rowValues(cells, sheet.columns), today) }));
  const seenNumbers = new Map();
  const seenSerials = new Map();
  for (const r of results) {
    const numberKey = logic.lookupKey(r.details.itemNumber);
    const serialKey = logic.lookupKey(r.details.serialNumber);
    if (numberKey) {
      if (existing.itemNumbers.has(numberKey)) r.errors.push(`ID number ${r.details.itemNumber} is already used by gear in FORGE.`);
      else if (seenNumbers.has(numberKey)) r.errors.push(`ID number ${r.details.itemNumber} is also on row ${seenNumbers.get(numberKey)}.`);
      else seenNumbers.set(numberKey, r.rowNumber);
    }
    if (serialKey) {
      if (existing.serials.has(serialKey)) r.errors.push(`Serial number ${r.details.serialNumber} is already used by gear in FORGE.`);
      else if (seenSerials.has(serialKey)) r.errors.push(`Serial number ${r.details.serialNumber} is also on row ${seenSerials.get(serialKey)}.`);
      else seenSerials.set(serialKey, r.rowNumber);
    }
    r.assignee = { kind: "", personId: "", personName: "", stationName: "" };
    const a = r.assignment;
    if (a.employeeId || a.name) {
      const match = matchPerson(index, a);
      if (match.error) r.errors.push(match.error);
      else r.assignee = { kind: "member", personId: String(match.person.id), personName: personDisplayName(match.person), stationName: "" };
    } else if (a.stationName) {
      r.assignee = { kind: "pool", personId: "", personName: "", stationName: a.stationName.slice(0, 120) };
    }
    delete r.assignment;
    r.ok = r.errors.length === 0;
  }
  return results;
}

/** Counts for a validated file. */
function summarize(results = []) {
  return {
    rowCount: results.length,
    validCount: results.filter((r) => r.ok).length,
    errorCount: results.filter((r) => !r.ok).length,
    warningCount: results.filter((r) => r.warnings.length).length,
    assignedCount: results.filter((r) => r.ok && r.assignee.kind === "member").length,
  };
}

/** The template as CSV text: the header row and one example row. */
function templateCsv() {
  const quote = (v) => (/[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return `${COLUMNS.map((c) => quote(c.header)).join(",")}\n${COLUMNS.map((c) => quote(c.example || "")).join(",")}\n`;
}

module.exports = {
  MAX_ROWS,
  MAX_COLUMNS,
  MAX_CELL,
  MAX_PAYLOAD_CHARS,
  COLUMNS,
  COLUMN_KEYS,
  ImportError,
  parseCategory,
  parseStatus,
  parseDate,
  parseMoney,
  readSheet,
  rowValues,
  validateRow,
  buildPersonIndex,
  matchPerson,
  validateRows,
  summarize,
  templateCsv,
};
