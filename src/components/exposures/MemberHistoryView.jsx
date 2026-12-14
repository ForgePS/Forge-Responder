import { useState } from "react";
import { Biohazard, CalendarClock, Download, HeartPulse, Plus, Printer } from "lucide-react";
import { Panel } from "../shell/ui.jsx";
import {
  exposureTypeLabel, formatDate, healthRecordLabel, historyCsv, historyFileName, historyPrintHtml, incidentLabel,
  memberDueItems, todayIso, HEALTH_RESULTS,
} from "../../lib/exposures/exposureLogic.js";
import { describeError, memberHistory, openPrintable } from "../../lib/exposures/exposureService.js";
import { downloadTextFile } from "../../lib/downloadTextFile.js";
import { DueBadge, ErrorNote, ExposureStatusBadge, HealthStatusBadge } from "./exposureUi.jsx";

/**
 * One member's health and exposure history: what's due, exposures, health records,
 * and the export (CSV, or a printable page to print or save as PDF) for
 * presumptive-cancer and workers' compensation claims. Exports are fetched fresh from
 * the server, which records each one in the audit log.
 */
export default function MemberHistoryView({
  departmentId, history, target = {}, departmentName = "", onOpenExposure, onOpenHealth, onReport, reportLabel = "Report an exposure",
  onAddHealth = null, addHealthLabel = "Add a health record",
}) {
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState("");
  const today = todayIso();
  const exposures = history?.exposures || [];
  const healthRecords = history?.healthRecords || [];
  const due = memberDueItems({ exposures, healthRecords, settings: history?.settings, today });

  async function exportAs(format) {
    setError("");
    setExporting(format);
    // Open the window before the request so pop-up blockers allow it.
    const win = format === "print" ? window.open("", "_blank") : null;
    try {
      const fresh = await memberHistory(departmentId, { ...target, exportFormat: format });
      if (format === "csv") {
        downloadTextFile(historyFileName(fresh.member, "csv", today), historyCsv(fresh));
      } else {
        const html = historyPrintHtml({ ...fresh, departmentName });
        if (win) {
          win.document.open();
          win.document.write(html);
          win.document.close();
        } else openPrintable(html);
      }
    } catch (e) {
      win?.close();
      setError(describeError(e) || e?.message);
    } finally {
      setExporting("");
    }
  }

  return (
    <div className="exposure-history">
      <ErrorNote error={error} />
      <div className="exposure-toolbar">
        {onReport ? <button type="button" className="primary-button" onClick={onReport}><Plus size={14} /> {reportLabel}</button> : null}
        <span className="exposure-toolbar-spacer" />
        <button type="button" className="secondary-button" disabled={Boolean(exporting) || !history} onClick={() => exportAs("csv")}>
          <Download size={14} /> {exporting === "csv" ? "Exporting…" : "Export CSV"}
        </button>
        <button type="button" className="secondary-button" disabled={Boolean(exporting) || !history} onClick={() => exportAs("print")}>
          <Printer size={14} /> {exporting === "print" ? "Preparing…" : "Print / PDF"}
        </button>
      </div>

      <Panel title="Due and coming up" icon={CalendarClock}>
        {due.length ? (
          <ul className="exposure-due-list">
            {due.map((item) => (
              <li key={`${item.kind}-${item.recordId}-${item.followUpId || item.label}`}>
                <div>
                  <strong>{item.label}</strong>
                  <small className="ems-block occupancy-muted">
                    {item.kind === "followUp" ? `Follow-up: ${item.context}`
                      : item.status === "pending" ? `Dated ${formatDate(item.lastDate)}; counts once verified`
                        : item.lastDate ? `Last ${formatDate(item.lastDate)}` : "Required: none on file"}
                  </small>
                </div>
                <DueBadge status={item.status} dueDate={item.dueDate} />
                {item.status === "ok" ? <small className="occupancy-muted">Next {formatDate(item.dueDate)}</small> : null}
              </li>
            ))}
          </ul>
        ) : <p className="occupancy-muted">Nothing due.</p>}
      </Panel>

      <Panel title={`Exposures (${exposures.length})`} icon={Biohazard}>
        <div className="data-table-wrap">
          <table className="ems-table">
            <thead><tr><th>Date</th><th>Exposure</th><th>Incident</th><th>Status</th><th><span className="sr-only">Open</span></th></tr></thead>
            <tbody>
              {exposures.map((e) => (
                <tr key={e.id}>
                  <td>{formatDate(e.occurredDate)}{e.occurredTime ? <small className="ems-block occupancy-muted">{e.occurredTime}</small> : null}</td>
                  <td><strong>{exposureTypeLabel(e)}</strong>{e.agent ? <small className="ems-block occupancy-muted">{e.agent}</small> : null}</td>
                  <td>{incidentLabel(e.incident) || "—"}</td>
                  <td><ExposureStatusBadge status={e.status} /></td>
                  <td><button type="button" className="link-button" onClick={() => onOpenExposure?.(e)}>View</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!exposures.length ? <div className="empty-table">No exposures recorded.</div> : null}
        </div>
      </Panel>

      <Panel title={`Health records (${healthRecords.length})`} icon={HeartPulse}
        action={onAddHealth ? <button type="button" className="secondary-button" onClick={onAddHealth}><Plus size={14} /> {addHealthLabel}</button> : null}>
        <div className="data-table-wrap">
          <table className="ems-table">
            <thead><tr><th>Date</th><th>Record</th><th>Result</th><th>Next due</th><th><span className="sr-only">Open</span></th></tr></thead>
            <tbody>
              {healthRecords.map((r) => (
                <tr key={r.id}>
                  <td>{formatDate(r.date)}</td>
                  <td><strong>{healthRecordLabel(r)}</strong>{r.provider ? <small className="ems-block occupancy-muted">{r.provider}</small> : null}</td>
                  <td>{HEALTH_RESULTS[r.result] || r.result}{r.status && r.status !== "active" ? <> <HealthStatusBadge status={r.status} /></> : null}</td>
                  <td>{r.nextDueDate ? formatDate(r.nextDueDate) : "—"}</td>
                  <td><button type="button" className="link-button" onClick={() => onOpenHealth?.(r)}>View</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!healthRecords.length ? <div className="empty-table">No health records yet.</div> : null}
        </div>
      </Panel>
    </div>
  );
}
