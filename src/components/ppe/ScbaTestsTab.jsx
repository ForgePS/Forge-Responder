import { useMemo, useState } from "react";
import { Gauge } from "lucide-react";
import { Badge, Panel } from "../shell/ui.jsx";
import { formatDate } from "../../lib/ppe/ppeDisplay.js";

/** The flow test and hydrostatic test log. Tests are recorded from each pack or cylinder. */
export default function ScbaTestsTab({ tests, onOpen }) {
  const [kind, setKind] = useState("");
  const [result, setResult] = useState("");
  const shown = useMemo(() => tests.filter((t) => (!kind || t.kind === kind) && (!result || t.result === result)), [tests, kind, result]);
  return (
    <Panel title="Flow and hydrostatic tests" icon={Gauge}>
      <p className="occupancy-muted ems-hint">Record a test from the pack or cylinder (open it, then Record a flow test or Record a hydrostatic test).</p>
      <div className="ems-filters">
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind">
          <option value="">All tests</option>
          <option value="flow">Flow tests</option>
          <option value="hydro">Hydrostatic tests</option>
        </select>
        <select value={result} onChange={(e) => setResult(e.target.value)} aria-label="Result">
          <option value="">Any result</option>
          <option value="pass">Passed</option>
          <option value="fail">Failed</option>
        </select>
      </div>
      <div className="data-table-wrap">
        <table className="ems-table">
          <thead><tr><th>Date</th><th>Test</th><th>Item</th><th>Result</th><th>By</th><th>Notes</th></tr></thead>
          <tbody>
            {shown.map((t) => (
              <tr key={t.id}>
                <td className="ems-num">{formatDate(t.testedOn)}</td>
                <td>{t.kind === "flow" ? "Flow test" : "Hydrostatic"}</td>
                <td><button type="button" className="link-button ems-open" onClick={() => onOpen(t.itemId)}><strong>{t.itemNumber}</strong></button></td>
                <td><Badge tone={t.result === "pass" ? "success" : "critical"}>{t.result === "pass" ? "Pass" : "Fail"}</Badge></td>
                <td>{[t.technician, t.retesterId && `RIN ${t.retesterId}`, t.facility, t.testEquipment].filter(Boolean).join(" · ") || t.createdByName}</td>
                <td>{t.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length ? <div className="empty-table">{tests.length ? "None match." : "No tests recorded yet."}</div> : null}
      </div>
    </Panel>
  );
}
