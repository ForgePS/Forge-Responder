import { useState } from "react";
import { History, Trash2, Upload } from "lucide-react";
import { Panel } from "../shell/ui.jsx";
import { clearHeatZoneCadCalls, importHeatZoneCadCalls } from "../../lib/heatZone/heatZoneService.js";
import { readCadHistoryCsv } from "../../lib/heatZone/cadHistoryCsv.js";
import { formatInZone } from "../../lib/heatZone/heatZoneFilters.js";
import { rebuildSummary } from "../../lib/heatZone/heatZoneUi.js";
import SectionStatus from "./SectionStatus.jsx";

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const CHUNK = 500;
const FIELD_LABELS = {
  callNumber: "Call number",
  received: "Received",
  dispatch: "Dispatched",
  enroute: "En route",
  arrival: "On scene",
  clear: "Cleared",
  date: "Date",
  time: "Time",
  address: "Address",
  city: "City",
  state: "State",
  callType: "Call type",
  priority: "Priority",
  latitude: "Latitude",
  longitude: "Longitude",
  units: "Units",
};

const count = (n) => Number(n || 0).toLocaleString();

/** Import a CAD calls-for-service export as Heat Zone history, or remove it. */
export default function CadHistorySettings({ departmentId, cadHistory = {}, timeZone, status, run, onChanged }) {
  const [upload, setUpload] = useState(null);
  const [progress, setProgress] = useState("");
  const [fileKey, setFileKey] = useState(0);
  const busy = Boolean(status?.busy);
  const stored = Number(cadHistory.calls || 0);
  const lastImport = cadHistory.lastImport;

  async function readFile(file) {
    if (!file) { setUpload(null); return; }
    if (file.size > MAX_FILE_BYTES) {
      setUpload({ name: file.name, error: "That file is larger than 50 MB. Export a shorter period and import it in parts." });
      return;
    }
    try {
      const result = readCadHistoryCsv(await file.text());
      setUpload({ name: file.name, ...result });
    } catch {
      setUpload({ name: file.name, error: "This file could not be read as a CSV export." });
    }
  }

  const startImport = () => run(async () => {
    const rows = upload?.rows || [];
    let storedNow = 0;
    let invalid = 0;
    let rebuild = null;
    for (let offset = 0; offset < rows.length; offset += CHUNK) {
      const finish = offset + CHUNK >= rows.length;
      setProgress(finish ? `Saving the last calls and recalculating the map…` : `Imported ${count(offset)} of ${count(rows.length)} calls…`);
      const res = await importHeatZoneCadCalls(departmentId, rows.slice(offset, offset + CHUNK), { offset, finish });
      storedNow += res.stored || 0;
      invalid += res.invalidCount || 0;
      if (finish) rebuild = res.rebuild;
    }
    setProgress("");
    setUpload(null);
    setFileKey((k) => k + 1);
    await onChanged();
    return `Imported ${count(storedNow)} CAD call${storedNow === 1 ? "" : "s"}${invalid ? ` (${count(invalid)} rejected by the server)` : ""}. ${rebuildSummary(rebuild)}`;
  }).finally(() => setProgress(""));

  function clearHistory() {
    if (!window.confirm(`Remove all ${count(stored)} imported CAD calls from Heat Zone? NERIS reports are not affected. You can import the file again afterwards.`)) return;
    run(async () => {
      const res = await clearHeatZoneCadCalls(departmentId);
      await onChanged();
      return `Removed ${count(res.removed)} imported CAD calls. ${rebuildSummary(res.rebuild)}`;
    });
  }

  const summary = upload?.summary;
  return (
    <Panel title="CAD call history" icon={History}>
      <p className="hz-panel-note">
        Import past calls for service from your CAD system so the map, trends and district tables cover more than the reports written in FORGE.
        Export a CSV with one row per call: the CAD call number, the date and time, and the address or latitude/longitude (call type, priority,
        unit times and units are used when present). Narratives, comments and patient details are never read.
      </p>
      <p className="hz-panel-note">
        Imported calls are analytics only: they are not NERIS reports and are never submitted. When a NERIS report has the same CAD call number,
        the report replaces the imported call. Importing a call number again replaces the earlier copy.
      </p>
      <p className="hz-panel-note">
        {stored
          ? `${count(stored)} imported call${stored === 1 ? "" : "s"} stored.${lastImport?.at ? ` Last import ${formatInZone(lastImport.at, timeZone)}${lastImport.by ? ` by ${lastImport.by}` : ""}.` : ""}`
          : "No CAD history imported yet."}
      </p>
      <SectionStatus status={busy && progress ? { ...status, busyText: progress } : status} />
      <div className="hz-import">
        <div className="hz-form">
          <label className="config-field">
            <span>CSV export</span>
            <input key={fileKey} type="file" accept=".csv,.txt,text/csv" disabled={busy} onChange={(e) => readFile(e.target.files?.[0])} />
          </label>
        </div>
      </div>
      {upload?.error && <p className="hz-panel-note is-error" role="alert">{upload.name}: {upload.error}</p>}
      {summary && (
        <div>
          <p className="hz-panel-note">
            <strong>{upload.name}</strong>: {count(summary.ready)} call{summary.ready === 1 ? "" : "s"} ready
            {summary.from ? `, ${summary.from} to ${summary.to}` : ""}.
            {" "}{count(summary.withCoordinates)} with coordinates, {count(summary.withAddressOnly)} with an address only
            {summary.unlocated ? `, ${count(summary.unlocated)} with no location (counted, not mapped)` : ""}.
            {summary.duplicates ? ` ${count(summary.duplicates)} repeated call number${summary.duplicates === 1 ? "" : "s"} (the last row is kept).` : ""}
          </p>
          {summary.withAddressOnly > 0 && (
            <p className="hz-panel-note">Calls with an address only are placed on the map when address geocoding is turned on.</p>
          )}
          <p className="hz-panel-note">
            Columns used: {Object.entries(upload.columns).map(([field, header]) => `${FIELD_LABELS[field] || field} ← “${header}”`).join(", ")}.
          </p>
          {summary.problems > 0 && (
            <div className="hz-panel-note is-error">
              {count(summary.problems)} row{summary.problems === 1 ? "" : "s"} can&apos;t be imported and will be skipped:
              <ul>
                {upload.problems.slice(0, 8).map((p) => <li key={p.line}>Row {p.line}: {p.error}</li>)}
                {upload.problems.length > 8 && <li>…and {count(upload.problems.length - 8)} more</li>}
              </ul>
            </div>
          )}
        </div>
      )}
      <div className="hz-section-actions">
        <button type="button" className="primary-button hz-button" disabled={busy || !summary?.ready} onClick={startImport}>
          <Upload size={14} /> {summary?.ready ? `Import ${count(summary.ready)} calls` : "Import"}
        </button>
        {stored > 0 && (
          <button type="button" className="secondary-button danger-button hz-button" disabled={busy} onClick={clearHistory}>
            <Trash2 size={14} /> Remove imported history
          </button>
        )}
      </div>
    </Panel>
  );
}
