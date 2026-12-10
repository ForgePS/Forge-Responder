import { useEffect, useState } from "react";
import {
  AlertTriangle, Armchair, Biohazard, ClipboardCheck, FileText, Gauge, Image as ImageIcon, Pencil, Printer, Tag, Trash2,
  Upload, UserRound, Wind,
} from "lucide-react";
import { Badge, Modal } from "../shell/ui.jsx";
import {
  CATEGORY_LABELS, DUE_KINDS, DUE_LABELS, EVENT_LABELS, PROVIDER_SERVICE_LABELS, SERVICE_LABELS, STATUS_INFO,
  describeAssignee, describeSeat, dueBadges, dueState, formatDate, formatMoney, formatWhen, gearAbilities, itemTitle,
} from "../../lib/ppe/ppeDisplay.js";
import { addItemFile, describeError, openFile, removeFile, watchEvents } from "../../lib/ppe/ppeService.js";
import { gearQrDataUrl, printGearLabels } from "../../lib/ppe/ppeLabels.js";
import GearActionForm, { ACTION_TITLES } from "./GearActionForm.jsx";

function Detail({ label, children }) {
  if (children === null || children === undefined || children === "") return null;
  return <div className="ems-detail"><dt>{label}</dt><dd>{children}</dd></div>;
}

/** One line describing a history event. */
export function eventLine(e) {
  const bits = [];
  if (e.type === "assigned") bits.push(`${describeAssignee(e.from)} → ${describeAssignee(e.to)}`);
  if (e.type === "registered" && e.to?.kind) bits.push(`to ${describeAssignee(e.to)}`);
  if (e.type === "seat_assigned") bits.push(`${describeSeat(e.from) || "No seat"} → ${describeSeat(e.to) || "No seat"}`);
  if (e.result) bits.push(e.result === "pass" ? "Passed" : "Failed");
  if (e.performedOn) bits.push(formatDate(e.performedOn));
  if (e.services?.length) bits.push(e.services.map((s) => PROVIDER_SERVICE_LABELS[s] || s).join(", "));
  if (e.providerName) bits.push(e.providerName + (e.verifiedIsp ? " (verified ISP)" : ""));
  if (e.performedBy?.providerName) bits.push(`${e.performedBy.providerName}${e.performedBy.verifiedIsp ? " (verified ISP)" : ""}`);
  if (e.performedBy?.technician) bits.push(e.performedBy.technician);
  if (e.incidentNumber) bits.push(`Incident ${e.incidentNumber}`);
  if (e.exposureId) bits.push(`Exposure ${e.exposureId}`);
  if (e.fromStatus && e.toStatus && e.fromStatus !== e.toStatus) bits.push(`${STATUS_INFO[e.fromStatus]?.label} → ${STATUS_INFO[e.toStatus]?.label}`);
  for (const key of ["findings", "description", "notes", "note", "reason"]) if (e[key]) bits.push(e[key]);
  if (e.name) bits.push(e.name);
  if (Number.isFinite(e.cost)) bits.push(formatMoney(e.cost));
  if (Number.isFinite(e.charge)) bits.push(formatMoney(e.charge));
  if (e.changedFields?.length) bits.push(`changed ${e.changedFields.join(", ")}`);
  return bits.join(" · ");
}

/** One gear item: what it is, who has it, what's due, the actions this person may take, files and history. */
export default function GearDetailModal({
  departmentId, item, can, settings, providers, personnel, stations, fleetAssets, departmentName, onClose, onEdit, onMessage,
}) {
  const [mode, setMode] = useState("");
  const [events, setEvents] = useState([]);
  const [qr, setQr] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => watchEvents(departmentId, { itemId: item.id, max: 100 }, setEvents, (e) => setError(describeError(e))), [departmentId, item.id]);
  useEffect(() => {
    let live = true;
    gearQrDataUrl(item, 200).then((src) => { if (live) setQr(src); }).catch(() => {});
    return () => { live = false; };
  }, [item]);

  const abilities = gearAbilities(item, can);
  const info = STATUS_INFO[item.status] || STATUS_INFO.in_service;
  const due = item.due || {};
  const last = item.last || {};

  async function run(fn, message) {
    setBusy(true);
    setError("");
    try {
      await fn();
      if (message) onMessage(message);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  async function upload(event, kind) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await run(() => addItemFile(departmentId, item.id, file, kind), `${kind === "photo" ? "Photo" : "Document"} added to ${item.itemNumber}.`);
  }

  const action = (key, Icon, primary = false) => (
    <button key={key} type="button" className={primary ? "primary-button" : "secondary-button"} onClick={() => setMode(key)}>
      <Icon size={15} /> {ACTION_TITLES[key]}
    </button>
  );

  const files = (list = [], kind) => (
    <ul className="ems-files">
      {list.map((f) => (
        <li key={f.path}>
          <button type="button" className="link-button" onClick={() => run(() => openFile(f.path))}>{f.name}</button>
          <small className="occupancy-muted">{formatWhen(f.addedAt)}</small>
          {abilities.removeFiles ? (
            <button type="button" className="secondary-button" disabled={busy} title={`Remove ${f.name}`}
              onClick={() => window.confirm(`Remove ${f.name}? The file is deleted.`) && run(() => removeFile(departmentId, item.id, f.path), `Removed ${f.name}.`)}>
              <Trash2 size={14} /><span className="sr-only">Remove {f.name}</span>
            </button>
          ) : null}
        </li>
      ))}
      {!list.length ? <li className="occupancy-muted">No {kind === "photo" ? "photos" : "documents"}.</li> : null}
    </ul>
  );

  return (
    <Modal title={itemTitle(item)} onClose={onClose}>
      <div className="ems-equipment-detail">
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <div className="ems-equipment-head">
          <div className="ems-equipment-summary">
            <div className="ems-badges">
              <Badge tone={info.tone}>{info.label}</Badge>
              {item.workOrder ? <Badge tone="info">At {item.workOrder.providerName} since {formatDate(item.workOrder.sentOn)}</Badge> : null}
              {dueBadges(item, undefined, settings).map((b) => <Badge key={b.label} tone={b.tone}>{b.label}</Badge>)}
            </div>
            <p className="ems-where"><UserRound size={15} /> {describeAssignee(item.assignee)}{item.seat ? ` · ${describeSeat(item.seat)}` : ""}</p>
            <p className="occupancy-muted">
              <Tag size={13} /> {CATEGORY_LABELS[item.category]}{item.serialNumber ? ` · S/N ${item.serialNumber}` : ""}{item.size ? ` · Size ${item.size}` : ""}
            </p>
            {item.status === "contaminated" && item.contamination ? (
              <div className="ems-problem" role="note"><Biohazard size={15} /> Contaminated {formatDate(item.contamination.occurredOn)}
                {item.contamination.incidentNumber ? ` at incident ${item.contamination.incidentNumber}` : ""}. Needs an advanced cleaning before use.</div>
            ) : null}
            {item.openProblem ? (
              <div className="ems-problem" role="note"><AlertTriangle size={15} /> {item.openProblem.description}
                {item.openProblem.reportedBy?.name ? <small> ({item.openProblem.reportedBy.name}{item.openProblem.reportedBy.self ? ", own gear" : ""})</small> : null}</div>
            ) : null}
            {item.status === "retired" ? <p className="occupancy-muted">Retired {formatWhen(item.retiredAt)}: {item.retirementReason}</p> : null}
          </div>
          {qr ? (
            <figure className="ems-qr">
              <img src={qr} alt={`QR label for ${item.itemNumber}`} width={120} height={120} />
              <button type="button" className="secondary-button" onClick={() => run(() => printGearLabels([item], departmentName))}><Printer size={14} /> Print label</button>
            </figure>
          ) : null}
        </div>

        {mode ? (
          <GearActionForm departmentId={departmentId} item={item} mode={mode} providers={providers} personnel={personnel}
            stations={stations} fleetAssets={fleetAssets} onCancel={() => setMode("")} onDone={(text) => { setMode(""); onMessage(text); }} />
        ) : (
          <div className="ems-actions" role="group" aria-label="Gear actions">
            {abilities.service ? action("service", ClipboardCheck, true) : null}
            {abilities.flowTest ? action("flow", Wind) : null}
            {abilities.hydroTest ? action("hydro", Gauge) : null}
            {abilities.contaminate ? action("contamination", Biohazard) : null}
            {abilities.damage ? action("damage", AlertTriangle) : null}
            {abilities.assign ? action("assign", UserRound) : null}
            {abilities.seat ? action("seat", Armchair) : null}
            {abilities.status ? action("status", Tag) : null}
            {abilities.edit ? <button type="button" className="secondary-button" onClick={onEdit}><Pencil size={15} /> Edit details</button> : null}
          </div>
        )}

        <h3 className="ems-subhead">Due dates</h3>
        <dl className="ems-details">
          {DUE_KINDS.filter((k) => due[k]).map((k) => {
            const state = dueState(due[k], undefined, k === "retirement" ? settings.retirementSoonDays : settings.dueSoonDays);
            return (
              <Detail key={k} label={DUE_LABELS[k]}>
                <span className={state === "overdue" ? "ppe-overdue" : state === "soon" ? "ppe-soon" : ""}>
                  {formatDate(due[k])}{state === "overdue" ? (k === "retirement" ? " (past)" : " (overdue)") : ""}
                  {k === "retirement" && due.retirementBasis === "estimated" ? " (estimated: add the manufacture date)" : ""}
                </span>
              </Detail>
            );
          })}
          {item.status === "retired" ? <Detail label="Due">Nothing: retired</Detail> : null}
        </dl>

        <h3 className="ems-subhead">Last done</h3>
        <dl className="ems-details">
          <Detail label={SERVICE_LABELS.routine_inspection}>{formatDate(last.routineInspection) || "—"}</Detail>
          <Detail label={SERVICE_LABELS.advanced_inspection}>{formatDate(last.advancedInspection) || "—"}</Detail>
          <Detail label={SERVICE_LABELS.routine_cleaning}>{formatDate(last.routineCleaning) || "—"}</Detail>
          <Detail label={SERVICE_LABELS.advanced_cleaning}>{formatDate(last.advancedCleaning) || "—"}</Detail>
          <Detail label={SERVICE_LABELS.specialized_cleaning}>{formatDate(last.specializedCleaning)}</Detail>
          <Detail label="Repair">{formatDate(last.repair)}</Detail>
          <Detail label="Alteration">{formatDate(last.alteration)}</Detail>
          {item.category === "scba_pack" ? <Detail label="Flow test">{formatDate(last.flowTest) || "—"}</Detail> : null}
          {item.category === "scba_cylinder" ? <Detail label="Hydrostatic test">{formatDate(last.hydroTest) || "—"}</Detail> : null}
        </dl>

        <h3 className="ems-subhead">Details</h3>
        <dl className="ems-details">
          <Detail label="Manufacturer / model">{[item.manufacturer, item.model].filter(Boolean).join(" · ")}</Detail>
          <Detail label="Manufactured">{formatDate(item.manufactureDate)}</Detail>
          <Detail label="In service since">{formatDate(item.inServiceDate)}</Detail>
          <Detail label="NFPA edition">{item.nfpaEdition}</Detail>
          <Detail label="Cylinder">{[item.cylinderType, item.cylinderCapacity].filter(Boolean).join(" · ")}</Detail>
          <Detail label="Color">{item.color}</Detail>
          <Detail label="Purchased">{[formatDate(item.purchaseDate), formatMoney(item.purchaseCost)].filter(Boolean).join(" · ")}</Detail>
          <Detail label="Notes"><span className="ems-pre">{item.notes}</span></Detail>
        </dl>

        <div className="ems-files-grid">
          <section>
            <h3 className="ems-subhead"><ImageIcon size={15} /> Photos</h3>
            {files(item.photos, "photo")}
            {abilities.files ? (
              <label className="secondary-button ems-upload"><Upload size={14} /> Add photo
                <input type="file" accept="image/*" capture="environment" onChange={(e) => upload(e, "photo")} disabled={busy} />
              </label>
            ) : null}
          </section>
          <section>
            <h3 className="ems-subhead"><FileText size={15} /> Documents</h3>
            {files(item.documents, "document")}
            {abilities.files ? (
              <label className="secondary-button ems-upload"><Upload size={14} /> Add PDF or photo
                <input type="file" accept="application/pdf,image/*" onChange={(e) => upload(e, "document")} disabled={busy} />
              </label>
            ) : null}
          </section>
        </div>

        <h3 className="ems-subhead">History</h3>
        <ol className="ems-history">
          {events.map((e) => (
            <li key={e.id}>
              <strong>{EVENT_LABELS[e.type] || e.type}</strong>
              <span>{eventLine(e)}</span>
              {e.photos?.length ? (
                <span className="ppe-event-photos">
                  {e.photos.map((p) => <button key={p.path} type="button" className="link-button" onClick={() => run(() => openFile(p.path))}>{p.name || "Photo"}</button>)}
                </span>
              ) : null}
              <small className="occupancy-muted">{formatWhen(e.at)} · {e.actorName}</small>
            </li>
          ))}
          {!events.length ? <li className="occupancy-muted">No history yet.</li> : null}
        </ol>
      </div>
    </Modal>
  );
}
