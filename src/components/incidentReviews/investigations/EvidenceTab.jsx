import { useState } from "react";
import { ChevronDown, ChevronRight, Plus, ShieldCheck, Undo2, ArrowRightLeft } from "lucide-react";
import { Badge, Modal, Panel } from "../../shell/ui.jsx";
import { ErrorNote, SelectField, TextField, useAction } from "../common.jsx";
import { callableErrorMessage, investigationCall, newRequestId } from "../../../lib/incidentReviews/service.js";
import {
  CUSTODY_ACTION_LABELS, CUSTODY_CHOICES, CUSTODY_STATUS_LABELS, EVIDENCE_TYPE_LABELS, custodyRows, formatWhen, fromLocalInput, toLocalInput,
} from "../../../lib/incidentReviews/display.js";

const nowLocal = () => toLocalInput(new Date().toISOString());

function AddEvidenceModal({ departmentId, caseFile, me, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [item, setItem] = useState({ description: "", evidenceType: "debris", locationFound: "", collectedAt: nowLocal(), collectedBy: me, packaging: "", sealNumber: "", custodian: "", storageLocation: "", notes: "" });
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (value) => setItem((p) => ({ ...p, [key]: value }));
  return (
    <Modal title={`Log evidence on case ${caseFile.caseNumber}`} onClose={onClose}>
      <form className="ir-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => investigationCall(departmentId, "addEvidence", { requestId, caseId: caseFile.id, item: { ...item, collectedAt: fromLocalInput(item.collectedAt) } }),
          (r) => `Evidence ${r.itemNumber} logged. Custody entry 1 records the collection.`);
      }}>
        <ErrorNote error={error} />
        <div className="ir-grid">
          <label className="config-field ir-span-2"><span>Description *</span><textarea rows={2} value={item.description} onChange={(e) => set("description")(e.target.value)} maxLength={1000} required /></label>
          <SelectField label="Type" value={item.evidenceType} onChange={set("evidenceType")} options={EVIDENCE_TYPE_LABELS} blank={null} />
          <TextField label="Where it was found" value={item.locationFound} onChange={set("locationFound")} />
          <TextField label="Collected (date and time)" type="datetime-local" value={item.collectedAt} onChange={set("collectedAt")} required />
          <TextField label="Collected by" value={item.collectedBy} onChange={set("collectedBy")} maxLength={160} />
          <TextField label="Packaging" value={item.packaging} onChange={set("packaging")} placeholder="Unlined paint can, nylon bag…" maxLength={200} />
          <TextField label="Seal number" value={item.sealNumber} onChange={set("sealNumber")} maxLength={60} />
          <TextField label="Held by after collection" value={item.custodian} onChange={set("custodian")} placeholder="Same as collected by" maxLength={160} />
          <TextField label="Stored at" value={item.storageLocation} onChange={set("storageLocation")} placeholder="Evidence locker, vehicle…" maxLength={200} />
        </div>
        <p className="ir-muted ir-small">What you record here can't be edited later. Mistakes are fixed with a note in the custody log, which keeps the original.</p>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || !item.description.trim() || !item.collectedAt}>{saving ? "Saving…" : "Log evidence"}</button>
        </div>
      </form>
    </Modal>
  );
}

function CustodyModal({ departmentId, evidence, voidEntry, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ action: voidEntry ? "void" : "transfer", to: "", location: "", at: nowLocal(), purpose: "", sealNumber: evidence.custody?.sealNumber || "", sealIntact: "", notes: "" });
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (value) => setForm((p) => ({ ...p, [key]: value }));
  const isVoid = form.action === "void";
  const needsTo = !isVoid && form.action !== "destroyed";
  return (
    <Modal title={isVoid ? `Void custody entry ${voidEntry.seq} on ${evidence.itemNumber}` : `Record a hand-off: ${evidence.itemNumber}`} onClose={onClose}>
      <form className="ir-form" onSubmit={(e) => {
        e.preventDefault();
        // `action` routes the callable (recordCustody); the custody action goes as custodyAction.
        const { action: custodyAction, ...fields } = form;
        run(() => investigationCall(departmentId, "recordCustody", {
          requestId, evidenceId: evidence.id, ...fields, custodyAction, at: isVoid ? "" : fromLocalInput(form.at), voidsEntryId: voidEntry?.id || "",
          sealIntact: form.sealIntact === "" ? "" : form.sealIntact === "yes",
        }), isVoid ? "Entry voided. It stays on the log, struck through." : "Hand-off recorded.");
      }}>
        <ErrorNote error={error} />
        {isVoid ? (
          <p>Entry {voidEntry.seq} ({CUSTODY_ACTION_LABELS[voidEntry.action]}{voidEntry.to ? ` to ${voidEntry.to}` : ""}) stays on the record, marked as voided, and custody is worked out again without it.</p>
        ) : (
          <p className="ir-muted">From: <strong>{evidence.custody?.custodian || "—"}</strong> (whoever has it now).</p>
        )}
        <div className="ir-grid">
          {!isVoid ? (
            <>
              <SelectField label="What happened" value={form.action} onChange={set("action")} blank={null}
                options={Object.fromEntries(CUSTODY_CHOICES.map((k) => [k, CUSTODY_ACTION_LABELS[k]]))} />
              <TextField label="Date and time" type="datetime-local" value={form.at} onChange={set("at")} required />
              {needsTo ? <TextField label="Received by" value={form.to} onChange={set("to")} required maxLength={160} placeholder="Name, agency or lab" /> : null}
              <TextField label="Location" value={form.location} onChange={set("location")} maxLength={200} />
              <TextField label="Seal number" value={form.sealNumber} onChange={set("sealNumber")} maxLength={60} />
              <SelectField label="Seal intact?" value={form.sealIntact} onChange={set("sealIntact")} blank="Not checked" options={{ yes: "Yes", no: "No" }} />
            </>
          ) : null}
          <TextField label={isVoid ? "What was wrong with the entry? *" : "Purpose *"} value={form.purpose} onChange={set("purpose")} required maxLength={500} className="ir-span-2" />
          {!isVoid ? <label className="config-field ir-span-2"><span>Notes</span><textarea rows={2} value={form.notes} onChange={(e) => set("notes")(e.target.value)} maxLength={1000} /></label> : null}
        </div>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || !form.purpose.trim() || (needsTo && !form.to.trim())}>{saving ? "Saving…" : isVoid ? "Void entry" : "Record"}</button>
        </div>
      </form>
    </Modal>
  );
}

function CustodyLog({ departmentId, evidence, entries, canManage, onCustody, onVoid }) {
  const rows = custodyRows(entries);
  const [check, setCheck] = useState(null);
  const verify = async () => {
    setCheck({ busy: true });
    try {
      setCheck(await investigationCall(departmentId, "verifyCustody", { evidenceId: evidence.id }));
    } catch (e) {
      setCheck({ ok: false, problems: [callableErrorMessage(e)] });
    }
  };
  const ended = ["released", "destroyed"].includes(evidence.custody?.status);
  return (
    <div className="ir-card">
      <dl className="ir-detail-list">
        <dt>Found</dt><dd>{evidence.locationFound || "—"}</dd>
        <dt>Collected</dt><dd>{formatWhen(evidence.collectedAt)} by {evidence.collectedBy}</dd>
        {evidence.packaging || evidence.sealNumber ? <><dt>Packaging</dt><dd>{[evidence.packaging, evidence.sealNumber ? `seal ${evidence.sealNumber}` : ""].filter(Boolean).join(", ")}</dd></> : null}
      </dl>
      <div className="data-table-wrap">
        <table className="ir-table">
          <thead><tr><th>#</th><th>When</th><th>Action</th><th>From</th><th>To</th><th>Purpose</th><th>Seal</th><th>Recorded</th>{canManage ? <th /> : null}</tr></thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id} className={e.voided ? "ir-void" : ""}>
                <td className="ir-num">{e.seq}</td>
                <td className="ir-num">{formatWhen(e.at)}</td>
                <td>{CUSTODY_ACTION_LABELS[e.action] || e.action}{e.action === "void" ? ` (entry ${rows.find((x) => x.id === e.voidsEntryId)?.seq || "?"})` : ""}</td>
                <td>{e.from}</td>
                <td>{e.to}</td>
                <td>{e.purpose}{e.notes ? <span className="ir-muted ir-small"><br />{e.notes}</span> : null}</td>
                <td>{e.sealNumber}{e.sealIntact ? ` (intact: ${e.sealIntact})` : ""}</td>
                <td className="ir-small">{e.createdByName}<br />{formatWhen(e.recordedAt)}</td>
                {canManage ? (
                  <td>{!e.voided && e.action !== "void" && e.seq > 1 ? (
                    <button type="button" className="secondary-button ir-icon-button" title="Void this entry" onClick={() => onVoid(e)}><Undo2 size={14} /></button>
                  ) : null}</td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ir-actions">
        {canManage && !ended ? <button type="button" className="secondary-button" onClick={onCustody}><ArrowRightLeft size={14} /> Record hand-off</button> : null}
        <button type="button" className="secondary-button" onClick={verify} disabled={check?.busy}><ShieldCheck size={14} /> Check the chain</button>
        {check && !check.busy ? (
          check.ok
            ? <span className="ir-chain-ok">Chain intact: {check.count} entries, each fingerprinted with the one before.</span>
            : <span className="ir-chain-bad">Problem: {(check.problems || []).join(" ")}</span>
        ) : null}
      </div>
    </div>
  );
}

export default function EvidenceTab({ departmentId, caseFile, evidence, custody, canManage, me, onMessage }) {
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState("");
  const [custodyFor, setCustodyFor] = useState(null);
  const sorted = [...evidence].sort((a, b) => String(a.itemNumber).localeCompare(String(b.itemNumber)));
  const closed = caseFile.status === "closed";
  return (
    <Panel title="Evidence and chain of custody" icon={ShieldCheck}
      action={canManage && !closed ? <button type="button" className="primary-button" onClick={() => setAdding(true)}><Plus size={14} /> Log evidence</button> : null}>
      {!sorted.length ? <p className="ir-muted">No evidence logged.</p> : (
        <div className="data-table-wrap">
          <table className="ir-table">
            <thead><tr><th /><th>Item</th><th>Description</th><th>Type</th><th>Status</th><th>Held by</th><th>Entries</th></tr></thead>
            <tbody>
              {sorted.map((e) => {
                const isOpen = open === e.id;
                const entries = custody.filter((c) => c.evidenceId === e.id);
                return [
                  <tr key={e.id} className="ir-clickable" onClick={() => setOpen(isOpen ? "" : e.id)}>
                    <td>{isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                    <td className="ir-num"><strong>{e.itemNumber}</strong></td>
                    <td>{e.description}</td>
                    <td>{EVIDENCE_TYPE_LABELS[e.evidenceType] || e.evidenceType}</td>
                    <td><Badge>{CUSTODY_STATUS_LABELS[e.custody?.status] || "—"}</Badge></td>
                    <td>{e.custody?.custodian}</td>
                    <td className="ir-num">{entries.length}</td>
                  </tr>,
                  isOpen ? (
                    <tr key={`${e.id}-log`}><td colSpan={7}>
                      <CustodyLog departmentId={departmentId} evidence={e} entries={entries} canManage={canManage}
                        onCustody={() => setCustodyFor({ evidence: e })} onVoid={(entry) => setCustodyFor({ evidence: e, voidEntry: entry })} />
                    </td></tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
      {closed && canManage ? <p className="ir-muted ir-small">The case is closed: new evidence needs the case reopened, but hand-offs (release, destruction) can still be recorded.</p> : null}
      {adding ? <AddEvidenceModal departmentId={departmentId} caseFile={caseFile} me={me} onClose={() => setAdding(false)} onDone={(m) => { setAdding(false); onMessage(m); }} /> : null}
      {custodyFor ? <CustodyModal departmentId={departmentId} evidence={custodyFor.evidence} voidEntry={custodyFor.voidEntry} onClose={() => setCustodyFor(null)} onDone={(m) => { setCustodyFor(null); onMessage(m); }} /> : null}
    </Panel>
  );
}
