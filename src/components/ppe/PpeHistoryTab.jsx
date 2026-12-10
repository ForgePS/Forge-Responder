import { useEffect, useMemo, useState } from "react";
import { History } from "lucide-react";
import { Panel } from "../shell/ui.jsx";
import { CATEGORY_LABELS, EVENT_LABELS, formatWhen } from "../../lib/ppe/ppeDisplay.js";
import { describeError, watchEvents } from "../../lib/ppe/ppeService.js";
import { eventLine } from "./GearDetailModal.jsx";

const GROUPS = {
  care: ["routine_inspection", "advanced_inspection", "routine_cleaning", "advanced_cleaning", "specialized_cleaning", "repair", "alteration"],
  problems: ["contaminated", "damage_reported"],
  assignments: ["registered", "assigned", "seat_assigned"],
  service: ["sent_for_service", "returned_from_service", "work_order_cancelled"],
  tests: ["flow_test", "hydro_test"],
  status: ["status_changed", "retired", "reinstated"],
};

/** The newest PPE and SCBA history across the department. */
export default function PpeHistoryTab({ departmentId, categories, onOpen }) {
  const [events, setEvents] = useState([]);
  const [group, setGroup] = useState("");
  const [error, setError] = useState("");
  useEffect(() => watchEvents(departmentId, { max: 300 }, setEvents, (e) => setError(describeError(e))), [departmentId]);
  const shown = useMemo(() => events
    .filter((e) => categories.includes(e.category))
    .filter((e) => !group || GROUPS[group].includes(e.type)), [events, group, categories]);
  return (
    <Panel title="History" icon={History}>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <div className="ems-filters">
        <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Show">
          <option value="">Everything</option>
          <option value="care">Inspections, cleanings, repairs</option>
          <option value="problems">Contamination and damage</option>
          <option value="assignments">Registration and assignments</option>
          <option value="service">Work orders</option>
          <option value="tests">SCBA tests</option>
          <option value="status">Status and retirement</option>
        </select>
      </div>
      <ol className="ems-history">
        {shown.map((e) => (
          <li key={e.id}>
            <span>
              <button type="button" className="link-button ems-open" onClick={() => onOpen(e.itemId)}><strong>{e.itemNumber || e.itemId}</strong></button>
              {" "}<small className="occupancy-muted">{CATEGORY_LABELS[e.category]}</small> · <strong>{EVENT_LABELS[e.type] || e.type}</strong>
            </span>
            <span>{eventLine(e)}</span>
            <small className="occupancy-muted">{formatWhen(e.at)} · {e.actorName}</small>
          </li>
        ))}
        {!shown.length ? <li className="occupancy-muted">No history yet.</li> : null}
      </ol>
    </Panel>
  );
}
