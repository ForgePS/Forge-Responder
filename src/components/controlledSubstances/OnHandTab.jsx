import { useMemo, useState } from "react";
import { Lock, LockOpen, PackagePlus } from "lucide-react";
import { Badge, FleetSummary } from "../shell/ui.jsx";
import { CONTAINER_TYPE_LABELS, availableUnits, formatDateTime, todayIso } from "../../lib/controlledSubstances/reports.js";

function SealBadge({ seal }) {
  if (seal?.status === "sealed") return <span className="cs-seal"><Lock size={13} aria-hidden="true" /> Sealed <strong>{seal.number}</strong></span>;
  if (seal?.status === "open") return <span className="cs-seal"><LockOpen size={13} aria-hidden="true" /> Open (seal {seal.number || "—"} broken {formatDateTime(seal.openedAt)})</span>;
  return <span className="cs-seal occupancy-muted">No seal</span>;
}

/** Every container with what it holds, its seal, and the actions a member may start. */
export default function OnHandTab({ containers, balances, pending, canUse, canManage, onAction, onShowWitness }) {
  const [search, setSearch] = useState("");
  const today = todayIso();
  const active = containers.filter((c) => c.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  const byContainer = useMemo(() => {
    const map = new Map();
    for (const b of balances) {
      if (!(b.quantity > 0)) continue;
      if (!map.has(b.containerId)) map.set(b.containerId, []);
      map.get(b.containerId).push(b);
    }
    for (const list of map.values()) list.sort((a, b) => (a.medicationName || "").localeCompare(b.medicationName || "") || (a.expiration || "").localeCompare(b.expiration || ""));
    return map;
  }, [balances]);
  const term = search.trim().toLowerCase();
  const shown = active.filter((c) => !term
    || `${c.name} ${c.stationName || ""} ${c.unitName || ""}`.toLowerCase().includes(term)
    || (byContainer.get(c.id) || []).some((b) => `${b.medicationName} ${b.lot}`.toLowerCase().includes(term)));

  const totalUnits = balances.reduce((s, b) => s + (b.quantity || 0), 0);
  const expired = balances.filter((b) => b.quantity > 0 && b.expiration && b.expiration < today).length;
  const summary = [
    ["Containers", active.length, "neutral"],
    ["Units on hand", totalUnits, "neutral"],
    ["Waiting for a witness", pending.length, pending.length ? "warning" : "neutral"],
    ["Expired lots on hand", expired, expired ? "critical" : "neutral"],
    ["Unsealed containers", active.filter((c) => c.seal?.status !== "sealed").length, "neutral"],
  ];
  const act = (type, extra = {}) => onAction({ type, ...extra });

  return (
    <>
      <FleetSummary items={summary} />
      <div className="ems-filters">
        <input type="search" placeholder="Search container, medication or lot" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        {canManage ? <button type="button" className="primary-button" onClick={() => act("receive")}><PackagePlus size={14} /> Receive</button> : null}
      </div>
      {!active.length ? (
        <p className="occupancy-muted">No safes, unit boxes or drug bags yet. {canManage ? "Add them on the Setup tab." : "A controlled substance manager needs to add them."}</p>
      ) : null}
      <div className="cs-containers">
        {shown.map((c) => {
          const rows = byContainer.get(c.id) || [];
          const waiting = pending.filter((p) => p.containerId === c.id);
          return (
            <section key={c.id} className="cs-container-card" aria-label={c.name}>
              <header>
                <div>
                  <h3>{c.name}</h3>
                  <small className="occupancy-muted">{CONTAINER_TYPE_LABELS[c.type] || c.type}{c.stationName ? ` · ${c.stationName}` : ""}{c.unitName ? ` · ${c.unitName}` : ""}</small>
                </div>
                <SealBadge seal={c.seal} />
              </header>
              <small className="occupancy-muted">
                Last count: {c.lastCountAt ? formatDateTime(c.lastCountAt) : "never"} · Last seal check: {c.lastSealCheckAt ? formatDateTime(c.lastSealCheckAt) : "never"}
              </small>
              {waiting.length ? (
                <button type="button" className="link-button cs-pending-note" onClick={onShowWitness}>
                  {waiting.length} action{waiting.length === 1 ? "" : "s"} waiting for a witness
                </button>
              ) : null}
              {rows.length ? (
                <div className="data-table-wrap">
                  <table className="ems-table">
                    <thead><tr><th>Medication</th><th>Lot / exp</th><th>On hand</th><th><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody>
                      {rows.map((b) => {
                        const isExpired = b.expiration && b.expiration < today;
                        return (
                          <tr key={b.id}>
                            <td><strong>{b.medicationName}</strong>{b.schedule ? <small className="ems-block occupancy-muted">Schedule {b.schedule}</small> : null}</td>
                            <td>{b.lot}<small className="ems-block occupancy-muted">{b.expiration}</small>{isExpired ? <Badge tone="critical">Expired</Badge> : null}</td>
                            <td className="ems-num">
                              {b.quantity} <small className="occupancy-muted">{b.unitOfMeasure || "each"}</small>
                              {b.reserved ? <small className="ems-block occupancy-muted">{b.reserved} held for a witness</small> : null}
                            </td>
                            <td>
                              <div className="ems-row-actions">
                                {canUse && availableUnits(b) > 0 && !isExpired ? (
                                  <button type="button" className="secondary-button" onClick={() => act("administration", { containerId: c.id, itemId: b.itemId, lotKey: b.lotKey })}>Give</button>
                                ) : null}
                                {canUse && availableUnits(b) > 0 ? (
                                  <button type="button" className="secondary-button" onClick={() => act("waste", { containerId: c.id, itemId: b.itemId, lotKey: b.lotKey })}>Waste</button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : <p className="occupancy-muted">Empty.</p>}
              {canUse ? (
                <div className="df-card-actions">
                  <button type="button" className="secondary-button" onClick={() => act("count", { containerId: c.id })}>Count</button>
                  <button type="button" className="secondary-button" onClick={() => act("seal", { containerId: c.id })}>Seal</button>
                  {rows.length ? <button type="button" className="secondary-button" onClick={() => act("transfer", { containerId: c.id })}>Transfer</button> : null}
                  {canManage && rows.length ? <button type="button" className="secondary-button" onClick={() => act("removal", { containerId: c.id })}>Remove</button> : null}
                  {canManage && rows.length ? <button type="button" className="secondary-button" onClick={() => act("return", { containerId: c.id })}>Return</button> : null}
                  {canManage ? <button type="button" className="secondary-button" onClick={() => act("receive", { containerId: c.id })}>Receive</button> : null}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
