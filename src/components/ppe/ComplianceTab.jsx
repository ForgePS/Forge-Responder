import { useMemo } from "react";
import { ShieldCheck } from "lucide-react";
import { Badge, Panel } from "../shell/ui.jsx";
import {
  CATEGORY_LABELS, STATUS_INFO, complianceSummary, describeAssignee, formatDate,
} from "../../lib/ppe/ppeDisplay.js";

const SECTIONS = [
  { key: "inspectionOverdue", title: "Advanced inspection overdue", date: "advancedInspection", tone: "critical",
    help: "NFPA 1850 calls for an advanced inspection at least every 12 months." },
  { key: "cleaningOverdue", title: "Advanced cleaning overdue", date: "advancedCleaning", tone: "critical",
    help: "At least every 12 months, and after every exposure to contamination." },
  { key: "flowTestOverdue", title: "SCBA flow test overdue", date: "flowTest", tone: "critical", help: "Annual flow test of each pack." },
  { key: "hydroTestOverdue", title: "Hydrostatic test overdue", date: "hydroTest", tone: "critical", help: "Cylinders can't be filled past their hydro date." },
  { key: "retirementPast", title: "Past retirement", date: "retirement", tone: "critical",
    help: "Ensembles retire 10 years from manufacture; SCBA 15 years; composite cylinders at the end of their service life." },
  { key: "retirementSoon", title: "Reaching retirement", date: "retirement", tone: "warning", help: "Plan the replacement now." },
  { key: "contaminated", title: "Contaminated", date: "advancedCleaning", tone: "critical", help: "Waiting for an advanced or specialized cleaning." },
  { key: "outForService", title: "Out for service", date: "", tone: "warning", help: "Being repaired, at a provider, or failed inspection." },
  { key: "dueSoon", title: "Due soon", date: "next", tone: "warning", help: "Inspections, cleanings and tests due in the next few weeks." },
];

/** Overdue advanced inspections and cleanings, SCBA tests, retirement, contamination and items out for service. */
export default function ComplianceTab({ items, categories, settings, onOpen }) {
  const scoped = useMemo(() => items.filter((i) => categories.includes(i.category)), [items, categories]);
  const summary = useMemo(() => complianceSummary(scoped, undefined, settings), [scoped, settings]);
  const shown = SECTIONS.filter((s) => summary.lists[s.key].length);

  return (
    <Panel title="Compliance" icon={ShieldCheck}>
      <p className="ppe-compliance-head">
        <strong>{summary.compliancePercent}%</strong> of {summary.activeCount} active item{summary.activeCount === 1 ? "" : "s"} have nothing overdue.
      </p>
      {!scoped.length ? <div className="empty-table">No gear yet.</div> : null}
      {scoped.length && !shown.length ? <div className="df-success" role="status">Nothing overdue, contaminated or out for service.</div> : null}
      {shown.map((section) => {
        const list = summary.lists[section.key];
        return (
          <section key={section.key} className="ppe-compliance-section">
            <h3 className="ems-subhead">{section.title} <Badge tone={section.tone}>{list.length}</Badge></h3>
            <p className="occupancy-muted ems-hint">{section.help}</p>
            <div className="data-table-wrap">
              <table className="ems-table">
                <thead><tr><th>Item</th><th>Kind</th><th>Assigned to</th><th>Status</th>{section.date ? <th>Date</th> : null}</tr></thead>
                <tbody>
                  {list.slice().sort((a, b) => String(a.due?.[section.date] || "").localeCompare(String(b.due?.[section.date] || ""))).map((i) => (
                    <tr key={i.id}>
                      <td><button type="button" className="link-button ems-open" onClick={() => onOpen(i.id)}><strong>{i.itemNumber}</strong></button></td>
                      <td>{CATEGORY_LABELS[i.category]}</td>
                      <td>{describeAssignee(i.assignee)}</td>
                      <td><Badge tone={STATUS_INFO[i.status]?.tone}>{STATUS_INFO[i.status]?.label}</Badge></td>
                      {section.date ? <td className="ems-num">{formatDate(i.due?.[section.date]) || "—"}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </Panel>
  );
}
