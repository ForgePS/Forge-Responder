import { useEffect, useMemo, useState } from "react";
import { BookOpenCheck, Paperclip } from "lucide-react";
import { getDownloadURL, ref } from "firebase/storage";
import { Modal, Panel } from "../shell/ui.jsx";
import { getFirebaseStorage } from "../../lib/firebaseClient.js";
import { ENTRY_TYPE_LABELS, formatDateTime } from "../../lib/controlledSubstances/reports.js";
import {
  attachDocument, describeError, newRequestId, reverseEntry, watchRecentEntries,
} from "../../lib/controlledSubstances/service.js";

const REVERSIBLE = ["receive", "transfer", "administration", "waste", "removal", "return", "adjustment"];
const ATTACHMENT_KINDS = { dea222: "DEA Form 222", csos: "CSOS order", invoice: "Invoice / packing slip", dea41: "DEA Form 41", dea106: "DEA Form 106", reverseDistributor: "Reverse distributor record", other: "Other" };

function detailText(e) {
  const d = e.details || {};
  const parts = [];
  if (e.type === "receive") parts.push(`from ${d.supplierName}`, d.dea222Number && `222 #${d.dea222Number}`, d.csosOrderNumber && `CSOS ${d.csosOrderNumber}`, d.invoiceNumber && `invoice ${d.invoiceNumber}`);
  if (e.type === "administration") parts.push(`${d.doseAmount} ${d.doseUnit}${d.route ? ` ${d.route}` : ""}`, d.wasteAmount && `wasted ${d.wasteAmount} ${d.wasteUnit}`, d.pcrNumber && `PCR ${d.pcrNumber}`, d.incidentNumber && `incident ${d.incidentNumber}`);
  if (e.type === "waste") parts.push(d.reason, d.wasteAmount && `${d.wasteAmount} ${d.wasteUnit}`);
  if (e.type === "removal") parts.push(d.removalReason, d.reason, d.reference && `ref ${d.reference}`);
  if (e.type === "return") parts.push(`to ${d.supplierName}`, d.reference && `ref ${d.reference}`, d.dea222Number && `222 #${d.dea222Number}`);
  if (e.type === "transfer") parts.push(d.reason);
  if (e.type === "count") parts.push(`${(d.rows || []).length} lines${e.discrepancyId ? ", DIDN'T MATCH" : ", all matched"}`);
  if (e.type === "seal") parts.push(d.action === "check" ? `checked ${d.sealNumberSeen}${(d.problems || []).length ? " — problem" : " — OK"}` : `new seal ${d.newSealNumber}`);
  if (e.type === "reversal") parts.push(`reverses #${d.reversedSeq}: ${d.reason}`);
  if (e.type === "adjustment") parts.push(d.outcome, d.reason, d.dea106Reference && `DEA 106 ${d.dea106Reference}`);
  if ((e.sealsBroken || []).length) parts.push(`seal ${e.sealsBroken.map((s) => s.sealNumber).join(", ")} broken`);
  if (e.note) parts.push(e.note);
  return parts.filter(Boolean).join(" · ");
}

function AttachmentLink({ a }) {
  const [url, setUrl] = useState("");
  async function open() {
    try {
      const link = url || await getDownloadURL(ref(getFirebaseStorage(), a.path));
      setUrl(link);
      window.open(link, "_blank", "noopener");
    } catch {
      setUrl("");
    }
  }
  return <button type="button" className="link-button" onClick={open}><Paperclip size={12} /> {ATTACHMENT_KINDS[a.kind] || a.kind}</button>;
}

/** The newest ledger entries, each with its lines, the people involved and its hash. */
export default function LedgerTab({ departmentId, containers, attachments, canManage, canUse, onMessage }) {
  const [entries, setEntries] = useState([]);
  const [count, setCount] = useState(200);
  const [filters, setFilters] = useState({ containerId: "", type: "" });
  const [error, setError] = useState("");
  const [reversing, setReversing] = useState(null);
  const [attaching, setAttaching] = useState(null);

  useEffect(() => watchRecentEntries(departmentId, count, setEntries, (e) => setError(describeError(e))), [departmentId, count]);

  const reversedBy = useMemo(() => new Map(entries.filter((e) => e.reversesEntryId).map((e) => [e.reversesEntryId, e.seq])), [entries]);
  const attachmentsByEntry = useMemo(() => {
    const map = new Map();
    for (const a of attachments) map.set(a.entryId, [...(map.get(a.entryId) || []), a]);
    return map;
  }, [attachments]);
  const shown = entries.filter((e) => (!filters.containerId || (e.containerIds || []).includes(filters.containerId)) && (!filters.type || e.type === filters.type));
  const setFilter = (key) => (ev) => setFilters((p) => ({ ...p, [key]: ev.target.value }));

  return (
    <Panel title="Ledger" icon={BookOpenCheck}>
      <p className="occupancy-muted">Entries are never edited or deleted. A correction is a new reversing entry. Each entry's hash covers its contents and the entry before it.</p>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <div className="ems-filters">
        <select value={filters.containerId} onChange={setFilter("containerId")} aria-label="Container">
          <option value="">All containers</option>
          {containers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={filters.type} onChange={setFilter("type")} aria-label="Type">
          <option value="">All entries</option>
          {Object.entries(ENTRY_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <div className="data-table-wrap">
        <table className="ems-table">
          <thead>
            <tr><th>#</th><th>When</th><th>Entry</th><th>Lines (after)</th><th>Details</th><th>By / witness</th><th>Hash</th><th><span className="sr-only">Actions</span></th></tr>
          </thead>
          <tbody>
            {shown.map((e) => (
              <tr key={e.id}>
                <td className="ems-num">{e.seq}</td>
                <td>{formatDateTime(e.at)}{e.actionAt && e.actionAt !== e.at ? <small className="ems-block occupancy-muted">done {formatDateTime(e.actionAt)}</small> : null}</td>
                <td>
                  <strong>{ENTRY_TYPE_LABELS[e.type] || e.type}</strong>
                  {e.medication ? <small className="ems-block">{e.medication.name} (C{e.medication.schedule})</small> : null}
                  {reversedBy.has(e.id) ? <small className="ems-block ems-out">Reversed by #{reversedBy.get(e.id)}</small> : null}
                </td>
                <td>
                  <ul className="ems-lots">
                    {(e.lines || []).map((l, i) => (
                      <li key={`${l.containerId}-${l.lotKey}-${i}`}>
                        <span className={l.delta < 0 ? "ems-out" : "ems-in"}>{l.delta > 0 ? "+" : ""}{l.delta}</span>
                        <span>{e.containerNames?.[l.containerId] || l.containerId} · lot {l.lot} → {l.after}</span>
                      </li>
                    ))}
                  </ul>
                </td>
                <td>{detailText(e)}
                  {(attachmentsByEntry.get(e.id) || []).map((a) => <AttachmentLink key={a.id} a={a} />)}
                </td>
                <td>{e.actor?.name}{e.witness ? <small className="ems-block occupancy-muted">witness: {e.witness.name}</small> : null}</td>
                <td><span className="cs-hash" title={`hash ${e.hash}\nprevious ${e.prevHash}`}>{String(e.hash || "").slice(0, 12)}…</span></td>
                <td>
                  <div className="ems-row-actions">
                    {canUse ? <button type="button" className="secondary-button" onClick={() => setAttaching(e)} title="Attach a receipt or DEA form"><Paperclip size={14} /></button> : null}
                    {canManage && REVERSIBLE.includes(e.type) && !reversedBy.has(e.id) ? (
                      <button type="button" className="secondary-button" onClick={() => setReversing(e)}>Reverse</button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length ? <div className="empty-table">No entries yet.</div> : null}
      </div>
      {entries.length >= count ? <button type="button" className="secondary-button" onClick={() => setCount((c) => c + 200)}>Show older entries</button> : null}
      {reversing ? <ReverseModal departmentId={departmentId} entry={reversing} onClose={() => setReversing(null)} onDone={(t) => { setReversing(null); onMessage(t); }} /> : null}
      {attaching ? <AttachModal departmentId={departmentId} entry={attaching} onClose={() => setAttaching(null)} onDone={(t) => { setAttaching(null); onMessage(t); }} /> : null}
    </Panel>
  );
}

function ReverseModal({ departmentId, entry, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function save(ev) {
    ev.preventDefault();
    setSaving(true);
    setError("");
    try {
      const r = await reverseEntry(departmentId, entry.id, reason, requestId);
      onDone(`Entry #${entry.seq} reversed by entry #${r.seq}.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal title={`Reverse entry #${entry.seq}`} onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <p>{ENTRY_TYPE_LABELS[entry.type]} {entry.medication?.name} — {detailText(entry)}</p>
        <p className="occupancy-muted">The original stays on the ledger. A new entry puts every unit back where it was. An entry can be reversed once.</p>
        <label className="config-field"><span>Reason *</span><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required /></label>
        <div className="df-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Reverse"}</button>
        </div>
      </form>
    </Modal>
  );
}

function AttachModal({ departmentId, entry, onClose, onDone }) {
  const [kind, setKind] = useState(entry.type === "receive" ? "dea222" : entry.type === "removal" ? "dea41" : "other");
  const [file, setFile] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function save(ev) {
    ev.preventDefault();
    if (!file) return setError("Choose a file.");
    setSaving(true);
    setError("");
    try {
      await attachDocument(departmentId, entry.id, file, kind);
      onDone(`Attached to entry #${entry.seq}.`);
    } catch (e) {
      setError(e?.code ? describeError(e) : e.message);
    } finally {
      setSaving(false);
    }
    return null;
  }
  return (
    <Modal title={`Attach to entry #${entry.seq}`} onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <label className="config-field">
          <span>Document</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(ATTACHMENT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="config-field">
          <span>File (PDF or photo, under 15 MB) *</span>
          <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} required />
        </label>
        <p className="occupancy-muted">Attached files can't be removed.</p>
        <div className="df-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Uploading…" : "Attach"}</button>
        </div>
      </form>
    </Modal>
  );
}
