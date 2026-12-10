import { useMemo } from "react";
import { Armchair } from "lucide-react";
import { Badge, Panel } from "../shell/ui.jsx";
import { STATUS_INFO, dueBadges } from "../../lib/ppe/ppeDisplay.js";

/** Packs on apparatus seats, by apparatus. Seats are set from each pack (Apparatus seat). */
export default function SeatsTab({ items, fleetAssets, settings, onOpen }) {
  const byUnit = useMemo(() => {
    const map = new Map();
    for (const i of items) {
      if (i.category !== "scba_pack" || !i.seat?.fleetAssetId) continue;
      const list = map.get(i.seat.fleetAssetId) || [];
      list.push(i);
      map.set(i.seat.fleetAssetId, list);
    }
    const name = (id) => {
      const a = fleetAssets.find((f) => f.id === id);
      return a ? a.unitDesignation || a.fleetNumber || a.name || id : map.get(id)?.[0]?.seat?.unitDesignation || id;
    };
    return [...map.entries()].map(([id, packs]) => ({ id, name: name(id), packs: packs.sort((a, b) => a.seat.seat.localeCompare(b.seat.seat, undefined, { numeric: true })) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [items, fleetAssets]);
  const unseated = items.filter((i) => i.category === "scba_pack" && i.status === "in_service" && !i.seat?.fleetAssetId);

  return (
    <Panel title="Pack seat assignments" icon={Armchair}>
      <p className="occupancy-muted ems-hint">Open a pack and choose Apparatus seat to put it on a seat or take it off. One pack per seat.</p>
      {byUnit.map((unit) => (
        <section key={unit.id}>
          <h3 className="ems-subhead">{unit.name}</h3>
          <div className="data-table-wrap">
            <table className="ems-table">
              <thead><tr><th>Seat</th><th>Pack</th><th>Status</th></tr></thead>
              <tbody>
                {unit.packs.map((p) => (
                  <tr key={p.id}>
                    <td>{p.seat.seat}</td>
                    <td><button type="button" className="link-button ems-open" onClick={() => onOpen(p.id)}><strong>{p.itemNumber}</strong></button></td>
                    <td><div className="ems-badges">
                      <Badge tone={STATUS_INFO[p.status]?.tone}>{STATUS_INFO[p.status]?.label}</Badge>
                      {dueBadges(p, undefined, settings).map((b) => <Badge key={b.label} tone={b.tone}>{b.label}</Badge>)}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      {!byUnit.length ? <div className="empty-table">No packs are on seats yet.</div> : null}
      {unseated.length ? <p className="occupancy-muted">In service but not on a seat: {unseated.map((p) => p.itemNumber).join(", ")}.</p> : null}
    </Panel>
  );
}
