import { useEffect, useMemo, useState } from "react";
import { Download, Printer } from "lucide-react";
import {
  balancesAsOf, biennialInventory, discrepancyReport, formatDateTime, runningBalance, toCsv, todayIso, usageReport, wasteReport,
  ENTRY_TYPE_LABELS,
} from "../../lib/controlledSubstances/reports.js";
import { describeError, loadAllEntries } from "../../lib/controlledSubstances/service.js";

const REPORTS = {
  balance: "Running balance by container and lot",
  onHand: "On hand by container and lot",
  usage: "Usage by medication and unit",
  waste: "Waste",
  discrepancy: "Discrepancies",
  biennial: "DEA biennial inventory",
};

function monthStart() {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

/** Printable reports rebuilt from the whole ledger in the browser. */
export default function ReportsTab({ departmentId, containers, containersById, discrepancies, settings }) {
  const [report, setReport] = useState("balance");
  const [entries, setEntries] = useState(null);
  const [error, setError] = useState("");
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(todayIso);
  const [containerId, setContainerId] = useState("");
  const [asOf, setAsOf] = useState(() => `${todayIso()}T08:00`);
  const [timing, setTiming] = useState("opening");

  const load = () => {
    setEntries(null);
    setError("");
    loadAllEntries(departmentId).then(setEntries).catch((e) => setError(describeError(e)));
  };
  useEffect(load, [departmentId]); // eslint-disable-line react-hooks/exhaustive-deps

  const { head, rows } = useMemo(() => {
    if (!entries) return { head: [], rows: [] };
    if (report === "balance") {
      const cid = containerId || containers[0]?.id || "";
      return {
        head: ["#", "When", "Entry", "Medication", "Lot", "Change", "Balance after", "By", "Witness"],
        rows: runningBalance(entries, cid).filter((r) => r.at.slice(0, 10) >= from && r.at.slice(0, 10) <= to)
          .map((r) => [r.seq, formatDateTime(r.at), ENTRY_TYPE_LABELS[r.type] || r.type, r.medication, r.lot, r.delta > 0 ? `+${r.delta}` : r.delta, r.after, r.actor, r.witness]),
      };
    }
    if (report === "onHand") {
      return {
        head: ["Container", "Medication", "Schedule", "Lot", "Expiration", "On hand"],
        rows: [...balancesAsOf(entries).values()].filter((r) => r.quantity)
          .map((r) => [containersById[r.containerId]?.name || r.containerId, r.medication?.name || r.itemId, r.medication?.schedule || "", r.lot, r.expiration, r.quantity])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1]))),
      };
    }
    if (report === "usage") {
      return {
        head: ["Medication", "Schedule", "Container / unit", "Administered (units)", "Doses", "Wasted (units)", "Removed", "Returned"],
        rows: usageReport(entries, { from, to }).map((r) => [r.medication, r.schedule, r.containerName, r.administered, r.doses, r.wasted, r.removed, r.returned]),
      };
    }
    if (report === "waste") {
      return {
        head: ["#", "When", "Medication", "Lot", "Container", "Units wasted", "Amount wasted", "Dose given", "Reason", "PCR / incident", "By", "Witness"],
        rows: wasteReport(entries, { from, to }).map((r) => [r.seq, formatDateTime(r.actionAt || r.at), r.medication, r.lots, r.container, r.unitsWasted || "", r.amountWasted, r.dose, r.reason, r.reference, r.actor, r.witness]),
      };
    }
    if (report === "discrepancy") {
      return {
        head: ["Opened", "Container", "Kind", "Differences", "Seal problems", "Status", "Days open", "Outcome", "DEA 106", "Found by", "Witness"],
        rows: discrepancyReport(discrepancies, { from, to }).map((r) => [formatDateTime(r.openedAt), r.container, r.kind, r.rows, r.sealProblems, r.status, r.daysOpen, r.outcome, r.dea106Reference, r.foundBy, r.witnessedBy]),
      };
    }
    return { head: [], rows: [] };
  }, [entries, report, containerId, containers, from, to, containersById, discrepancies]);

  const biennial = useMemo(() => (entries && report === "biennial" ? biennialInventory(entries, new Date(asOf).toISOString(), containersById) : null), [entries, report, asOf, containersById]);
  const biennialHead = ["Medication", "Strength", "Form", "NDC", "Container", "Lot", "Expiration", "Units on hand"];
  const biennialRow = (r) => [r.medicationName, r.strength, r.dosageForm, r.ndc, r.containerName, r.lot, r.expiration, r.quantity];

  function downloadCsv() {
    const data = report === "biennial"
      ? [["Schedule", ...biennialHead], ...biennial.scheduleII.map((r) => ["II", ...biennialRow(r)]), ...biennial.scheduleIIItoV.map((r) => [r.schedule, ...biennialRow(r)])]
      : [head, ...rows];
    const blob = new Blob([toCsv(data)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `controlled-${report}-${todayIso()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const table = (h, r) => (
    <div className="data-table-wrap">
      <table className="ems-table">
        <thead><tr>{h.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{r.map((row, i) => <tr key={i}>{row.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
      {!r.length ? <div className="empty-table">Nothing in this report.</div> : null}
    </div>
  );

  return (
    <section className="panel cs-print-area">
      <div className="panel-body">
        <div className="ems-filters cs-no-print">
          <select value={report} onChange={(e) => setReport(e.target.value)} aria-label="Report">
            {Object.entries(REPORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {report === "balance" ? (
            <select value={containerId || containers[0]?.id || ""} onChange={(e) => setContainerId(e.target.value)} aria-label="Container">
              {containers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          ) : null}
          {["balance", "usage", "waste", "discrepancy"].includes(report) ? (
            <>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
            </>
          ) : null}
          {report === "biennial" ? (
            <>
              <input type="datetime-local" value={asOf} onChange={(e) => setAsOf(e.target.value)} aria-label="Inventory taken at" />
              <select value={timing} onChange={(e) => setTiming(e.target.value)} aria-label="Opening or close of business">
                <option value="opening">Opening of business</option>
                <option value="close">Close of business</option>
              </select>
            </>
          ) : null}
          <button type="button" className="secondary-button" onClick={load}>Reload</button>
          <button type="button" className="secondary-button" onClick={downloadCsv} disabled={!entries}><Download size={14} /> CSV</button>
          <button type="button" className="primary-button" onClick={() => window.print()} disabled={!entries}><Printer size={14} /> Print</button>
        </div>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <header className="cs-report-head">
          <h2>{REPORTS[report]}</h2>
          <span>{settings?.registrantName || "Registrant name not set"}{settings?.deaRegistrationNumber ? ` · DEA ${settings.deaRegistrationNumber}` : ""}</span>
          {settings?.registrantAddress ? <span>{settings.registrantAddress}</span> : null}
          <small className="occupancy-muted">
            {report === "biennial"
              ? `Inventory as of ${formatDateTime(new Date(asOf).toISOString())} (${timing === "opening" ? "opening" : "close"} of business), rebuilt from the ledger.`
              : report === "onHand" ? "Now, rebuilt from the ledger." : `${from} to ${to}.`}
            {" "}Printed {formatDateTime(new Date().toISOString())}.
          </small>
        </header>
        {!entries && !error ? <p className="occupancy-muted">Loading the ledger…</p> : null}
        {entries && report !== "biennial" ? table(head, rows) : null}
        {biennial ? (
          <>
            <h3>Schedule II (exact count)</h3>
            {table(biennialHead, biennial.scheduleII.map(biennialRow))}
            <h3>Schedules III–V</h3>
            {table(biennialHead, biennial.scheduleIIItoV.map(biennialRow))}
            <p className="cs-legal">
              21 CFR 1304.11: Schedule II is listed separately and counted exactly. Opened containers of III–V may be estimated unless
              they hold more than 1,000 units. Check this against a physical count before signing.
            </p>
            <div className="cs-signature-lines">
              <div>Inventory taken by (name, signature, date)</div>
              <div>Witness (name, signature, date)</div>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
