import { useCallback, useEffect, useMemo, useState } from "react";
import { ArchiveRestore, RefreshCw, Trash2 } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import { useTenant } from "../context/TenantContext.jsx";
import { Badge, Panel } from "../components/shell/ui.jsx";
import InspectionPermissionGate from "../components/inspections/InspectionPermissionGate.jsx";
import InspectionsModuleLayout from "../components/inspections/InspectionsModuleLayout.jsx";
import { listDeletedRecords, restoreDeletedRecord } from "../lib/recordDeletionService.js";
import {
  DELETED_RECORD_KINDS,
  canRestoreKind,
  canViewDeletedRecords,
  deletedKindLabel,
  deletedRecordsScope,
  filterDeletedRecords,
  snapshotFacts,
} from "../lib/deletedRecordsView.js";
import { friendlyError } from "../lib/friendlyError.js";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import "../styles/digital-forms.css";

function formatWhen(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

/**
 * Deleted records (inspections, preplans, occupancies, violations, systems): who deleted each, when and why, and a
 * Restore button that puts it back (functions/lib/recordDeletion.js).
 */
export default function DeletedRecordsPage({ onNavigate }) {
  const { departmentId } = useTenant();
  const { permissions, isCreator } = useAuth();
  const allowed = canViewDeletedRecords(permissions, isCreator);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [kind, setKind] = useState("all");
  const [showRestored, setShowRestored] = useState(false);
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState("");
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async () => {
    if (!allowed || !departmentId || departmentId === PLATFORM_SCOPE_ID) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      setRows(await listDeletedRecords(departmentId, { kind: deletedRecordsScope(permissions, isCreator) }));
    } catch (loadError) {
      setError(friendlyError(loadError, "Couldn't load deleted records."));
    } finally {
      setLoading(false);
    }
  }, [allowed, departmentId, permissions, isCreator]);

  useEffect(() => { load(); }, [load]);

  const visible = useMemo(() => filterDeletedRecords(rows, { kind, showRestored, search }), [rows, kind, showRestored, search]);

  async function restore(row) {
    const noun = deletedKindLabel(row.kind).toLowerCase();
    const ok = window.confirm(
      `Restore ${noun} ${row.label || row.recordId}?\n\n`
      + `It goes back exactly as it was when it was deleted${row.relatedCount ? `, with the ${row.relatedCount} records deleted with it` : ""}. `
      + "The restore is recorded in the audit log.",
    );
    if (!ok) return;
    setBusyId(row.id);
    setError("");
    setMessage("");
    try {
      const result = await restoreDeletedRecord(departmentId, row.id);
      setMessage(`Restored ${noun} ${result.label || row.label || row.recordId}.`);
      await load();
    } catch (restoreError) {
      setError(friendlyError(restoreError, `Couldn't restore this ${noun}.`));
    } finally {
      setBusyId("");
    }
  }

  return (
    <InspectionsModuleLayout
      title="Deleted Records"
      description="Records administrators deleted: who, when and why. Restore one to put it back."
      activeNavName="Deleted Records"
      onNavigate={onNavigate}
      tabs={[]}
    >
      <InspectionPermissionGate
        allowed={allowed}
        description="Only administrators of inspections, preplans or hydrants can see deleted records."
      >
        <Panel
          title="Deleted records"
          icon={Trash2}
          action={(
            <button type="button" className="secondary-button" onClick={load} disabled={loading}>
              <RefreshCw size={14} /> Refresh
            </button>
          )}
        >
          <div className="cert-toolbar">
            <div className="segmented-control" role="tablist" aria-label="Kind of record">
              {DELETED_RECORD_KINDS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="tab"
                  aria-selected={kind === option.id}
                  className={kind === option.id ? "active" : ""}
                  onClick={() => setKind(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search number, name, reason or person"
              aria-label="Search deleted records"
            />
            <label className="rms-check">
              <input type="checkbox" checked={showRestored} onChange={(e) => setShowRestored(e.target.checked)} />
              Show restored
            </label>
          </div>

          {error ? <p className="checklist-field-error" role="alert">{error}</p> : null}
          {message ? <p className="occupancy-muted" role="status">{message}</p> : null}

          {loading ? <p className="occupancy-muted">Loading…</p> : null}
          {!loading && !visible.length ? (
            <p className="occupancy-muted">
              {rows.length ? "Nothing matches these filters." : "Nothing has been deleted."}
            </p>
          ) : null}

          <div className="df-card-list">
            {visible.map((row) => {
              const facts = snapshotFacts(row);
              const open = openId === row.id;
              return (
                <div key={row.id} className="df-card">
                  <div>
                    <strong>{row.label || row.recordId}</strong>
                    <small className="occupancy-muted">
                      Deleted {formatWhen(row.deletedAt)} by {row.deletedByName || "an administrator"}
                    </small>
                    <small>
                      <strong>Reason:</strong> {row.reason || "—"}{row.notes ? ` — ${row.notes}` : ""}
                    </small>
                    {row.restoredAt ? (
                      <small className="occupancy-muted">Restored {formatWhen(row.restoredAt)} by {row.restoredByName || "an administrator"}</small>
                    ) : null}
                    {open ? facts.map(([label, value]) => (
                      <small key={label}><span className="occupancy-muted">{label}:</span> {value}</small>
                    )) : null}
                  </div>
                  <div className="df-card-actions">
                    <Badge tone="neutral">{deletedKindLabel(row.kind)}</Badge>
                    {row.restoredAt ? <Badge tone="good">Restored</Badge> : null}
                    {facts.length ? (
                      <button type="button" className="secondary-button" onClick={() => setOpenId(open ? "" : row.id)}>
                        {open ? "Hide details" : "Details"}
                      </button>
                    ) : null}
                    {!row.restoredAt && canRestoreKind(row.kind, permissions, isCreator) ? (
                      <button type="button" className="primary-button" disabled={Boolean(busyId)} onClick={() => restore(row)}>
                        <ArchiveRestore size={14} /> {busyId === row.id ? "Restoring…" : "Restore"}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>
      </InspectionPermissionGate>
    </InspectionsModuleLayout>
  );
}
