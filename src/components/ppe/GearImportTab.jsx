import { useEffect, useMemo, useState } from "react";
import { Download, FileSpreadsheet, History, Undo2, Upload } from "lucide-react";
import { Badge, Panel } from "../shell/ui.jsx";
import { CATEGORY_LABELS, DUE_LABELS, STATUS_INFO, formatDate, formatWhen } from "../../lib/ppe/ppeDisplay.js";
import { IMPORT_COLUMNS, MAX_IMPORT_ROWS, downloadTemplate, readImportFile } from "../../lib/ppe/ppeImport.js";
import {
  applyImport, describeError, newRequestId, previewImport, rollbackImport, watchImports,
} from "../../lib/ppe/ppeService.js";

const IMPORT_STATUS = {
  applying: { label: "Stopped part way", tone: "warning" },
  applied: { label: "Imported", tone: "success" },
  rolled_back: { label: "Rolled back", tone: "neutral" },
  partly_rolled_back: { label: "Partly rolled back", tone: "warning" },
};

/** Past imports, newest first, with rollback. */
function ImportHistory({ departmentId, onMessage }) {
  const [imports, setImports] = useState([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => watchImports(departmentId, setImports, (e) => setError(describeError(e))), [departmentId]);

  async function rollback(record) {
    if (!window.confirm(`Remove the ${record.createdCount} item${record.createdCount === 1 ? "" : "s"} imported from ${record.fileName}? Items someone has changed since (serviced, assigned, edited) are kept.`)) return;
    setBusy(record.id);
    setError("");
    try {
      const r = await rollbackImport(departmentId, record.id);
      onMessage(`Rolled back ${record.fileName}: removed ${r.removedCount}${r.keptCount ? `, kept ${r.keptCount} changed since` : ""}.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <Panel title="Past imports" icon={History}>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <div className="data-table-wrap">
        <table className="ems-table">
          <thead><tr><th>File</th><th>When</th><th>By</th><th className="ems-num">Items</th><th className="ems-num">Rows skipped</th><th>Status</th><th /></tr></thead>
          <tbody>
            {imports.map((r) => {
              const info = IMPORT_STATUS[r.status] || IMPORT_STATUS.applied;
              return (
                <tr key={r.id}>
                  <td>{r.fileName}</td>
                  <td>{formatWhen(r.createdAt)}</td>
                  <td>{r.createdByName}</td>
                  <td className="ems-num">{r.createdCount || 0}{r.removedCount ? ` (${r.removedCount} removed)` : ""}</td>
                  <td className="ems-num">{r.errorCount || 0}</td>
                  <td><Badge tone={info.tone}>{info.label}</Badge></td>
                  <td>
                    {["applied", "partly_rolled_back"].includes(r.status) && r.createdCount ? (
                      <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => rollback(r)}>
                        <Undo2 size={14} /> {busy === r.id ? "Rolling back…" : "Roll back"}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!imports.length ? <div className="empty-table">No imports yet.</div> : null}
      </div>
    </Panel>
  );
}

/**
 * Load gear from a spreadsheet: download the template, choose a CSV or XLSX file, check
 * every row on the server (nothing is written), then import the rows without problems.
 * An import can be rolled back while its items are unchanged.
 */
export default function GearImportTab({ departmentId, onMessage }) {
  const [file, setFile] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [preview, setPreview] = useState(null);
  const [requestId, setRequestId] = useState("");
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function choose(event) {
    const chosen = event.target.files?.[0] || null;
    event.target.value = "";
    setFile(chosen);
    setSheet(null);
    setPreview(null);
    setError("");
    if (!chosen) return;
    setBusy("check");
    try {
      const read = await readImportFile(chosen);
      setSheet(read);
      setRequestId(newRequestId());
      const result = await previewImport(departmentId, chosen.name, read);
      setPreview(result);
      setOnlyProblems(result.errorCount > 0);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy("");
    }
  }

  async function apply() {
    if (!sheet || !preview?.validCount) return;
    const skip = preview.errorCount ? ` ${preview.errorCount} row${preview.errorCount === 1 ? "" : "s"} with problems will be skipped.` : "";
    if (!window.confirm(`Import ${preview.validCount} item${preview.validCount === 1 ? "" : "s"} from ${file.name}?${skip}`)) return;
    setBusy("apply");
    setError("");
    try {
      // The same request id on a retry resumes the import instead of starting another.
      const r = await applyImport(departmentId, requestId, file.name, sheet);
      onMessage(`Imported ${r.createdCount} item${r.createdCount === 1 ? "" : "s"} from ${file.name}${r.errorCount ? `; skipped ${r.errorCount} row${r.errorCount === 1 ? "" : "s"}` : ""}.`);
      setFile(null);
      setSheet(null);
      setPreview(null);
    } catch (e) {
      setError(`${describeError(e)} Press Import again to pick up where it stopped.`);
    } finally {
      setBusy("");
    }
  }

  const rows = useMemo(() => (preview?.rows || []).filter((r) => !onlyProblems || !r.ok || r.warnings.length), [preview, onlyProblems]);

  return (
    <>
      <Panel title="Import gear from a spreadsheet" icon={FileSpreadsheet}
        action={<button type="button" className="secondary-button" onClick={downloadTemplate}><Download size={14} /> Download template</button>}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <p className="occupancy-muted ems-hint">
          Up to {MAX_IMPORT_ROWS.toLocaleString()} items per file, CSV or Excel (.xlsx). Start from the template; headers are matched by name, so
          columns can be in any order and extra columns are ignored. Kind and an ID or serial number are required. Members are matched to
          Personnel by Employee ID, or by name. SCBA packs, cylinders and facepieces can be in the same file.
        </p>
        <details className="ems-details">
          <summary>Columns</summary>
          <ul>
            {IMPORT_COLUMNS.map(([key, header, , help]) => <li key={key}><strong>{header}</strong>{help ? ` — ${help}` : ""}</li>)}
          </ul>
        </details>
        <div className="ems-row-actions">
          <label className="secondary-button ems-upload">
            <Upload size={14} /> {busy === "check" ? "Checking…" : file ? "Choose another file" : "Choose a file"}
            <input type="file" className="sr-only" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={choose} disabled={Boolean(busy)} />
          </label>
          {preview ? (
            <button type="button" className="primary-button" onClick={apply} disabled={Boolean(busy) || !preview.validCount}>
              {busy === "apply" ? "Importing…" : `Import ${preview.validCount} item${preview.validCount === 1 ? "" : "s"}`}
            </button>
          ) : null}
        </div>
        {preview ? (
          <>
            <p role="status">
              <strong>{preview.fileName}</strong>: {preview.rowCount} row{preview.rowCount === 1 ? "" : "s"} · {preview.validCount} ready
              {preview.errorCount ? ` · ${preview.errorCount} with problems (skipped)` : ""}
              {preview.warningCount ? ` · ${preview.warningCount} with notes` : ""}
              {preview.assignedCount ? ` · ${preview.assignedCount} assigned to members` : ""}
            </p>
            {preview.ignoredColumns?.length ? <p className="occupancy-muted">Columns not used: {preview.ignoredColumns.join(", ")}</p> : null}
            <label className="ems-inline-check"><input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> Only rows with problems or notes</label>
            <div className="data-table-wrap">
              <table className="ems-table">
                <thead><tr><th className="ems-num">Row</th><th>Item</th><th>Kind</th><th>Assigned to</th><th>Status</th><th>Next due</th><th>Problems and notes</th></tr></thead>
                <tbody>
                  {rows.slice(0, 500).map((r) => (
                    <tr key={r.rowNumber}>
                      <td className="ems-num">{r.rowNumber}</td>
                      <td>
                        <strong>{r.item.itemNumber || "—"}</strong>
                        <small className="ems-block occupancy-muted">{[r.item.manufacturer, r.item.model, r.item.size].filter(Boolean).join(" · ")}{r.item.serialNumber ? ` · S/N ${r.item.serialNumber}` : ""}</small>
                      </td>
                      <td>{CATEGORY_LABELS[r.item.category] || "—"}</td>
                      <td>{r.item.assignee}</td>
                      <td>{STATUS_INFO[r.item.status]?.label || ""}</td>
                      <td>{r.item.nextDueDate ? `${formatDate(r.item.nextDueDate)} (${DUE_LABELS[r.item.nextDueKind] || ""})` : "—"}</td>
                      <td>
                        {r.ok ? <Badge tone="success">Ready</Badge> : null}
                        {r.errors.map((e) => <div key={e} className="ems-problem">{e}</div>)}
                        {r.warnings.map((w) => <small key={w} className="ems-block occupancy-muted">{w}</small>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > 500 ? <div className="empty-table">Showing the first 500 of {rows.length} rows.</div> : null}
              {!rows.length ? <div className="empty-table">Every row is ready.</div> : null}
            </div>
          </>
        ) : null}
      </Panel>
      <ImportHistory departmentId={departmentId} onMessage={onMessage} />
    </>
  );
}
