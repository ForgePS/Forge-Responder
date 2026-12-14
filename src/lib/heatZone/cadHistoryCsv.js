/**
 * Read a CAD calls-for-service export (CSV, one row per call) into the rows the
 * heatZoneImportCadCalls callable accepts. Runs in the browser so the file
 * never has to be uploaded whole; the server validates every row again.
 *
 * Column names are matched loosely ("Call Number", "call_no", "INCIDENT_NUMBER"
 * all work). Times are kept as wall-clock "YYYY-MM-DDTHH:mm:ss" and read in the
 * department's time zone on the server. Narrative, comment and patient columns
 * are never read.
 */

const normalizeKey = (key) => String(key).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** Field -> accepted column names (after normalizeKey). First match wins. */
export const CAD_HISTORY_COLUMNS = {
  callNumber: [
    "cad_call_number", "cad_number", "cad_incident_number", "call_number", "call_no", "call_num", "call_id", "callnumber",
    "incident_number", "incident_no", "incident_num", "incident_id", "incidentnumber", "event_number", "event_no", "event_id",
    "master_incident_number", "dispatch_id", "run_number", "call",
  ],
  received: [
    "received_time", "call_received", "call_received_time", "time_received", "received", "received_at", "psap_answer_time",
    "answer_time", "call_created", "created_time", "created_at", "call_date_time", "call_datetime", "incident_date_time",
    "incident_datetime", "event_date_time", "date_time", "datetime",
  ],
  dispatch: ["dispatch_time", "dispatched", "dispatched_at", "time_dispatched", "dispatch_date_time", "alarm_time", "first_dispatch"],
  enroute: ["enroute_time", "en_route_time", "enroute", "en_route", "responding_time", "first_enroute"],
  arrival: ["arrival_time", "arrived", "arrived_at", "on_scene_time", "on_scene", "onscene_time", "at_scene_time", "first_arrival", "first_on_scene"],
  clear: ["clear_time", "cleared", "cleared_at", "closed_time", "close_time", "closed", "end_time", "available_time", "in_service_time"],
  date: ["call_date", "incident_date", "event_date", "dispatch_date", "date_received", "received_date", "date"],
  time: ["call_time", "incident_time", "event_time", "time_received", "received_time_only", "time"],
  address: [
    "incident_address", "address", "full_address", "location_address", "street_address", "location", "call_location",
    "incident_location", "street",
  ],
  city: ["city", "incident_city", "location_city", "municipality", "town"],
  state: ["state", "incident_state", "st"],
  callType: [
    "call_type", "nature", "nature_code", "incident_type", "event_type", "problem", "problem_type", "type", "call_nature",
    "complaint", "final_call_type", "initial_call_type",
  ],
  priority: ["priority", "call_priority", "dispatch_priority", "response_priority"],
  latitude: ["latitude", "lat", "incident_latitude", "location_latitude", "y", "geo_y", "geoy", "lat_y"],
  longitude: ["longitude", "lon", "lng", "long", "incident_longitude", "location_longitude", "x", "geo_x", "geox", "lon_x"],
  units: ["units", "unit", "units_assigned", "assigned_units", "responding_units", "apparatus", "resources", "unit_ids"],
};

/** RFC 4180 CSV (quoted fields, "" escapes, line breaks inside quotes); comma, tab or semicolon separated. */
export function parseCsv(text) {
  const source = String(text || "").replace(/^﻿/, "");
  const firstLine = source.slice(0, source.search(/\r?\n|$/));
  const delimiter = [",", "\t", ";"].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i += 1;
      row.push(cell); cell = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  return rows.map((r) => r.map((v) => v.trim()));
}

/** Which header column feeds each field ({ field: columnIndex }), and the header names used. */
export function mapColumns(headers) {
  const keys = headers.map(normalizeKey);
  const used = new Set();
  const columns = {};
  for (const [field, aliases] of Object.entries(CAD_HISTORY_COLUMNS)) {
    for (const alias of aliases) {
      const index = keys.indexOf(alias);
      if (index >= 0 && !used.has(index)) { columns[field] = index; used.add(index); break; }
    }
  }
  return columns;
}

const pad = (n) => String(n).padStart(2, "0");

/** "2026-01-05", "1/5/2026", "01/05/26", "2026/01/05" -> "2026-01-05"; otherwise "". */
export function parseDatePart(value) {
  const raw = String(value || "").trim();
  let m = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return validDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return validDate(year, Number(m[1]), Number(m[2]));
  }
  return "";
}

function validDate(y, mo, d) {
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return "";
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1) return "";
  return `${y}-${pad(mo)}-${pad(d)}`;
}

/** "14:03", "14:03:22", "2:03 PM", "2:03:22 pm", "1403" -> "14:03:22"; otherwise "". */
export function parseTimePart(value) {
  const raw = String(value || "").trim();
  let m = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp][Mm])?$/);
  if (!m) {
    const compact = raw.match(/^(\d{2})(\d{2})(\d{2})?$/);
    if (!compact) return "";
    m = [raw, compact[1], compact[2], compact[3], undefined];
  }
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = Number(m[3] || 0);
  if (m[4]) {
    if (hour < 1 || hour > 12) return "";
    hour = (hour % 12) + (/p/i.test(m[4]) ? 12 : 0);
  }
  if (hour > 23 || minute > 59 || second > 59) return "";
  return `${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/**
 * A date-and-time cell -> "YYYY-MM-DDTHH:mm:ss" (or an ISO time with its zone),
 * using `fallbackDate` for a bare time. Returns "" when there is no time of day,
 * null when the value is present but unreadable.
 */
export function parseDateTime(value, fallbackDate = "") {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const iso = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?\s*([zZ]|[+-]\d{2}:?\d{2})?$/);
  if (iso) {
    const date = parseDatePart(iso[1]);
    const time = parseTimePart(iso[2]);
    if (!date || !time) return null;
    return `${date}T${time}${iso[3] ? iso[3].toUpperCase() : ""}`;
  }
  const split = raw.match(/^(\S+)\s+(.+)$/);
  if (split && parseDatePart(split[1])) {
    const time = parseTimePart(split[2]);
    return time ? `${parseDatePart(split[1])}T${time}` : null;
  }
  const timeOnly = parseTimePart(raw);
  if (timeOnly) return fallbackDate ? `${fallbackDate}T${timeOnly}` : null;
  if (parseDatePart(raw)) return "";
  return null;
}

const cell = (row, index) => (index === undefined ? "" : String(row[index] ?? "").trim());

/**
 * Parse a CAD export. Returns rows ready to send, rows that can't be used (with
 * the reason), the columns found, and a summary for the preview.
 */
export function readCadHistoryCsv(text, { maxRows = 100_000 } = {}) {
  const table = parseCsv(text);
  if (table.length < 2) return { error: "The file has no call rows. Export one row per call with a header row." };
  const [headers, ...body] = table;
  const columns = mapColumns(headers);
  const missing = [];
  if (columns.callNumber === undefined) missing.push("a CAD call or incident number");
  if (columns.received === undefined && columns.dispatch === undefined && columns.date === undefined) missing.push("the call date and time");
  if (columns.address === undefined && (columns.latitude === undefined || columns.longitude === undefined)) missing.push("an address or latitude/longitude");
  if (missing.length) return { error: `Could not find ${missing.join(", ")} in the column names.`, headers, columns };
  if (body.length > maxRows) return { error: `The file has ${body.length.toLocaleString()} rows; import at most ${maxRows.toLocaleString()} at a time.`, headers, columns };

  const rows = [];
  const problems = [];
  const seen = new Map();
  let duplicates = 0;

  body.forEach((values, i) => {
    const line = i + 2; // spreadsheet row number (header is row 1)
    const callNumber = cell(values, columns.callNumber);
    if (!callNumber) { problems.push({ line, error: "No call number" }); return; }
    const dateCell = cell(values, columns.date);
    const date = parseDatePart(dateCell) || parseDatePart(dateCell.split(/\s+/)[0]);
    const time = parseTimePart(cell(values, columns.time));
    const times = {};
    for (const field of ["received", "dispatch", "enroute", "arrival", "clear"]) {
      const value = parseDateTime(cell(values, columns[field]), date);
      if (value === null) { times.error = `Unreadable ${field} time "${cell(values, columns[field]).slice(0, 40)}"`; break; }
      times[field] = value;
    }
    if (times.error) { problems.push({ line, error: times.error }); return; }
    if (!times.received && !times.dispatch) {
      // Separate date and time columns, or a "Date" column holding the full date and time.
      if (date && time) times.received = `${date}T${time}`;
      else if (parseDateTime(dateCell)) times.received = parseDateTime(dateCell);
    }
    if (!times.received && !times.dispatch) {
      const dateOnly = date || ["received", "dispatch"].some((field) => parseDatePart(cell(values, columns[field])));
      problems.push({ line, error: dateOnly ? "No time of day" : "No call date and time" });
      return;
    }
    let address = cell(values, columns.address);
    const city = cell(values, columns.city);
    const state = cell(values, columns.state);
    // Add the city unless the address already names it after a comma ("1 Main St, Alexander, AR").
    const hasCity = address.split(",").slice(1).some((part) => part.trim().toLowerCase().startsWith(city.toLowerCase()));
    if (address && city && !hasCity) address = `${address}, ${city}${state ? `, ${state}` : ""}`;
    const lat = cell(values, columns.latitude);
    const lng = cell(values, columns.longitude);
    const latN = Number(lat);
    const lngN = Number(lng);
    const hasPoint = lat !== "" && lng !== "" && Number.isFinite(latN) && Number.isFinite(lngN)
      && Math.abs(latN) <= 90 && Math.abs(lngN) <= 180 && !(latN === 0 && lngN === 0);
    const units = cell(values, columns.units).split(/[,;|/\s]+/).map((u) => u.trim()).filter(Boolean);
    const row = {
      callNumber,
      receivedAt: times.received || "",
      dispatchAt: times.dispatch || "",
      enrouteAt: times.enroute || "",
      arrivalAt: times.arrival || "",
      clearAt: times.clear || "",
      address,
      callType: cell(values, columns.callType),
      priority: cell(values, columns.priority),
      latitude: hasPoint ? latN : "",
      longitude: hasPoint ? lngN : "",
      units,
    };
    const key = callNumber.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (seen.has(key)) { duplicates += 1; rows[seen.get(key)] = row; return; }
    seen.set(key, rows.length);
    rows.push(row);
  });

  let withCoordinates = 0;
  let withAddressOnly = 0;
  let unlocated = 0;
  let first = "";
  let last = "";
  for (const row of rows) {
    if (row.latitude !== "") withCoordinates += 1;
    else if (row.address) withAddressOnly += 1;
    else unlocated += 1;
    const at = (row.receivedAt || row.dispatchAt).slice(0, 10);
    if (!first || at < first) first = at;
    if (!last || at > last) last = at;
  }

  const found = Object.fromEntries(Object.entries(columns).map(([field, index]) => [field, headers[index]]));
  return {
    rows,
    problems,
    columns: found,
    summary: { total: body.length, ready: rows.length, problems: problems.length, duplicates, withCoordinates, withAddressOnly, unlocated, from: first, to: last },
  };
}
