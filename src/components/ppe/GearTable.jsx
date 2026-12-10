import { useMemo, useState } from "react";
import { Plus, Printer, Shirt } from "lucide-react";
import { Badge, Panel } from "../shell/ui.jsx";
import {
  CATEGORY_LABELS, STATUS_INFO, describeAssignee, describeSeat, dueBadges, findGear, formatDate, itemSearchText,
} from "../../lib/ppe/ppeDisplay.js";
import { describeError } from "../../lib/ppe/ppeService.js";
import { printGearLabels } from "../../lib/ppe/ppeLabels.js";

/**
 * Gear (or SCBA parts) with filters, what's due, label printing and registration.
 * `categories` limits the kinds shown and offered; `showSeat` adds the apparatus seat column.
 */
export default function GearTable({
  title = "Gear", icon = Shirt, items, categories, settings, canManage, departmentName, onOpen, onAdd, showSeat = false,
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [holder, setHolder] = useState("");
  const [due, setDue] = useState("");
  const [showRetired, setShowRetired] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [error, setError] = useState("");

  const scoped = useMemo(() => items.filter((i) => categories.includes(i.category)), [items, categories]);
  const holders = useMemo(() => [...new Set(scoped.map((i) => describeAssignee(i.assignee)))].sort(), [scoped]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const scanned = q && /^https?:\/\//i.test(search.trim()) ? new Set(findGear(search, scoped).map((i) => i.id)) : null;
    return scoped
      .map((i) => ({ ...i, badges: dueBadges(i, undefined, settings) }))
      .filter((i) => showRetired || status === "retired" || i.status !== "retired")
      .filter((i) => !category || i.category === category)
      .filter((i) => !status || i.status === status)
      .filter((i) => !holder || describeAssignee(i.assignee) === holder)
      .filter((i) => !due || (due === "overdue" ? i.badges.some((b) => b.tone === "critical") : i.badges.length > 0))
      .filter((i) => (scanned ? scanned.has(i.id) : !q || itemSearchText(i).includes(q)))
      .sort((a, b) => String(a.itemNumber).localeCompare(String(b.itemNumber), undefined, { numeric: true }));
  }, [scoped, search, category, status, holder, due, showRetired, settings]);

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const allShownSelected = shown.length > 0 && shown.every((i) => selected.has(i.id));
  const toggleAll = () => setSelected(allShownSelected ? new Set() : new Set(shown.map((i) => i.id)));

  async function print() {
    setError("");
    const records = selected.size ? scoped.filter((i) => selected.has(i.id)) : shown;
    if (!records.length) return;
    try {
      await printGearLabels(records, departmentName);
    } catch (e) {
      setError(describeError(e));
    }
  }

  return (
    <Panel title={title} icon={icon}
      action={(
        <div className="ems-row-actions">
          <button type="button" className="secondary-button" onClick={print} disabled={!shown.length && !selected.size}>
            <Printer size={14} /> {selected.size ? `Print ${selected.size} label${selected.size === 1 ? "" : "s"}` : "Print labels"}
          </button>
          {canManage ? <button type="button" className="primary-button" onClick={onAdd}><Plus size={14} /> Add {title === "Gear" ? "gear" : "item"}</button> : null}
        </div>
      )}>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <div className="ems-filters">
        <input type="search" placeholder="Search ID, serial, maker, member, or paste a label link" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search gear" />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kind">
          <option value="">All kinds</option>
          {categories.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {Object.entries(STATUS_INFO).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select value={holder} onChange={(e) => setHolder(e.target.value)} aria-label="Assigned to">
          <option value="">Anyone</option>
          {holders.map((h) => <option key={h} value={h}>{h}</option>)}
        </select>
        <select value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due">
          <option value="">Any due state</option>
          <option value="overdue">Overdue</option>
          <option value="any">Overdue or due soon</option>
        </select>
        <label className="ems-inline-check"><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired</label>
      </div>
      <div className="data-table-wrap">
        <table className="ems-table">
          <thead>
            <tr>
              <th><input type="checkbox" checked={allShownSelected} onChange={toggleAll} aria-label="Select all shown" /></th>
              <th>Item</th><th>Kind</th><th>Assigned to</th>{showSeat ? <th>Seat</th> : null}<th>Status</th><th>Next due</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((i) => {
              const info = STATUS_INFO[i.status] || STATUS_INFO.in_service;
              return (
                <tr key={i.id}>
                  <td><input type="checkbox" checked={selected.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Select ${i.itemNumber}`} /></td>
                  <td>
                    <button type="button" className="link-button ems-open" onClick={() => onOpen(i.id)}><strong>{i.itemNumber}</strong></button>
                    <small className="ems-block occupancy-muted">
                      {[i.manufacturer, i.model, i.size].filter(Boolean).join(" · ")}{i.serialNumber ? ` · S/N ${i.serialNumber}` : ""}
                    </small>
                  </td>
                  <td>{CATEGORY_LABELS[i.category]}</td>
                  <td>{describeAssignee(i.assignee)}</td>
                  {showSeat ? <td>{describeSeat(i.seat) || "—"}</td> : null}
                  <td>
                    <div className="ems-badges">
                      <Badge tone={info.tone}>{info.label}</Badge>
                      {i.workOrder ? <Badge tone="info">At {i.workOrder.providerName}</Badge> : null}
                      {i.badges.map((b) => <Badge key={b.label} tone={b.tone}>{b.label}</Badge>)}
                    </div>
                  </td>
                  <td className="ems-num">{i.status === "retired" ? "—" : formatDate(i.nextDueDate) || "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!shown.length ? (
          <div className="empty-table">
            {scoped.length ? "Nothing matches." : `Nothing here yet.${canManage ? " Add the first item to start tracking it." : ""}`}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
