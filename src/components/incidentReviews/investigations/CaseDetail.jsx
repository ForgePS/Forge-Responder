/**
 * One fire investigation case: details (edited together and saved with a version check),
 * evidence and custody, photo, interview and lab logs, status changes and the printable
 * case report.
 */
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, Camera, ClipboardList, FileSearch, Flame, FlaskConical, History, Lightbulb, MapPin, MessagesSquare, Plus, Printer, Save, ShieldCheck, Trash2,
} from "lucide-react";
import { Badge, Modal, Panel } from "../../shell/ui.jsx";
import { DictatedTextArea, ErrorNote, MemberChecklist, SelectField, Tabs, TextField, useAction } from "../common.jsx";
import EvidenceTab from "./EvidenceTab.jsx";
import { InterviewsTab, LabTab, PhotosTab } from "./LogTabs.jsx";
import {
  callableErrorMessage, fileDataUrl, investigationCall, watchCaseLog, watchTenantDoc,
} from "../../../lib/incidentReviews/service.js";
import {
  CASE_STATUS_LABELS, CAUSE_CERTAINTY_LABELS, CAUSE_CLASS_LABELS, HYPOTHESIS_RESULT_LABELS, caseReportHtml, formatDate, formatWhen,
  fromLocalInput, latestEntries, openPrintWindow, toLocalInput,
} from "../../../lib/incidentReviews/display.js";

const MAX_PRINT_PHOTOS = 24;

function formFrom(c) {
  return {
    title: c.title || "",
    investigatorUids: c.investigatorUids || [],
    leadUid: c.leadUid || "",
    scene: { ...c.scene, arrivalAt: toLocalInput(c.scene?.arrivalAt), examinedAt: toLocalInput(c.scene?.examinedAt), releasedAt: toLocalInput(c.scene?.releasedAt) },
    origin: { ...c.origin },
    cause: { ...c.cause },
    hypotheses: (c.hypotheses || []).map((h) => ({ ...h })),
    narrative: c.narrative || "",
    referral: { ...c.referral },
  };
}

function StatusModal({ departmentId, caseFile, onClose, onDone }) {
  const options = Object.fromEntries(Object.entries(CASE_STATUS_LABELS).filter(([k]) => k !== caseFile.status));
  const [status, setStatus] = useState(caseFile.status === "closed" ? "open" : "closed");
  const [note, setNote] = useState("");
  const { error, saving, run } = useAction(onDone);
  const reopening = caseFile.status === "closed";
  return (
    <Modal title={`Change status: ${caseFile.caseNumber}`} onClose={onClose}>
      <ErrorNote error={error} />
      <SelectField label="New status" value={status} onChange={setStatus} options={options} blank={null} />
      {status === "closed" ? <p className="ir-muted ir-small">Closing needs a cause classification and a narrative, and locks the case details. Custody can still be recorded.</p> : null}
      <label className="config-field"><span>Note{reopening ? " *" : ""}</span><textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder={reopening ? "Why is the case being reopened?" : ""} /></label>
      <div className="df-actions">
        <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="button" className="primary-button" disabled={saving || (reopening && !note.trim())}
          onClick={() => run(() => investigationCall(departmentId, "setStatus", { caseId: caseFile.id, status, note }), `Case is now ${CASE_STATUS_LABELS[status].toLowerCase()}.`)}>
          Change status
        </button>
      </div>
    </Modal>
  );
}

function HypothesesEditor({ items, onChange, disabled }) {
  const set = (i, key, value) => onChange(items.map((h, j) => (j === i ? { ...h, [key]: value } : h)));
  return (
    <div className="ir-card-list">
      {items.map((h, i) => (
        <div className="ir-card" key={h.id || i}>
          <div className="ir-grid">
            <TextField label={`Hypothesis ${i + 1} *`} value={h.statement} onChange={(v) => set(i, "statement", v)} disabled={disabled} maxLength={1000} className="ir-span-2" />
            <label className="config-field ir-span-2"><span>How it was tested</span><textarea rows={2} value={h.testing || ""} onChange={(e) => set(i, "testing", e.target.value)} disabled={disabled} maxLength={3000} placeholder="Scientific method: data examined, experiments, cognitive testing against the evidence" /></label>
            <SelectField label="Result" value={h.result || "untested"} onChange={(v) => set(i, "result", v)} options={HYPOTHESIS_RESULT_LABELS} blank={null} disabled={disabled} />
            <TextField label="Notes" value={h.notes} onChange={(v) => set(i, "notes", v)} disabled={disabled} maxLength={2000} />
          </div>
          {h.updatedBy ? <span className="ir-muted ir-small">Last changed by {h.updatedBy} {formatWhen(h.updatedAt)}</span> : null}
          {!disabled ? <div className="ir-actions"><button type="button" className="secondary-button" onClick={() => onChange(items.filter((_, j) => j !== i))}><Trash2 size={14} /> Remove</button></div> : null}
        </div>
      ))}
      {!disabled ? <button type="button" className="secondary-button" onClick={() => onChange([...items, { statement: "", testing: "", result: "untested", notes: "" }])}><Plus size={14} /> Add hypothesis</button> : null}
      {!items.length && disabled ? <p className="ir-muted">No hypotheses recorded.</p> : null}
    </div>
  );
}

export default function CaseDetail({ departmentId, caseId, members, canManage, me, departmentName, onBack }) {
  const [caseFile, setCaseFile] = useState(null);
  const [evidence, setEvidence] = useState([]);
  const [custody, setCustody] = useState([]);
  const [photos, setPhotos] = useState([]);
  const [interviews, setInterviews] = useState([]);
  const [lab, setLab] = useState([]);
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState("overview");
  const [form, setForm] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState("");
  const [statusOpen, setStatusOpen] = useState(false);
  const { error, saving, run, setError } = useAction((m) => { setDirty(false); setMessage(m); });

  useEffect(() => {
    const onError = (e) => setLoadError(callableErrorMessage(e, "Couldn't load the case."));
    const stops = [
      watchTenantDoc(departmentId, "fireInvestigationCases", caseId, setCaseFile, onError),
      watchCaseLog(departmentId, "fireInvestigationEvidence", caseId, setEvidence, onError),
      watchCaseLog(departmentId, "fireInvestigationCustody", caseId, setCustody, onError),
      watchCaseLog(departmentId, "fireInvestigationPhotos", caseId, setPhotos, onError),
      watchCaseLog(departmentId, "fireInvestigationInterviews", caseId, setInterviews, onError),
      watchCaseLog(departmentId, "fireInvestigationLabSubmissions", caseId, setLab, onError),
    ];
    return () => stops.forEach((s) => s());
  }, [departmentId, caseId]);

  // Take the saved case into the form unless the member has unsaved changes.
  useEffect(() => {
    if (caseFile && !dirty) setForm(formFrom(caseFile));
  }, [caseFile?.version, caseFile?.status, dirty]);

  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(t);
  }, [message]);

  const editable = canManage && caseFile?.status !== "closed";
  const counts = useMemo(() => ({
    photos: latestEntries(photos).length,
    interviews: latestEntries(interviews).length,
    lab: lab.filter((l) => l.kind === "submission").length,
  }), [photos, interviews, lab]);

  if (loadError) return <div className="checklist-missing-alert" role="alert">{loadError}</div>;
  if (!caseFile || !form) return <p className="ir-muted">Loading the case…</p>;

  const update = (section, key) => (value) => {
    setDirty(true);
    setForm((f) => (key ? { ...f, [section]: { ...f[section], [key]: value } } : { ...f, [section]: value }));
  };

  const save = () => run(() => investigationCall(departmentId, "saveCase", {
    caseId,
    expectedVersion: caseFile.version,
    case: {
      ...form,
      scene: { ...form.scene, arrivalAt: fromLocalInput(form.scene.arrivalAt), examinedAt: fromLocalInput(form.scene.examinedAt), releasedAt: fromLocalInput(form.scene.releasedAt) },
    },
  }), "Case saved.");

  const discard = () => { setDirty(false); setForm(formFrom(caseFile)); setError(""); };

  const print = () => openPrintWindow(async () => {
    const photoUrls = {};
    const images = latestEntries(photos).filter((p) => p.kind === "photo").slice(0, MAX_PRINT_PHOTOS);
    await Promise.all(images.map(async (p) => {
      photoUrls[p.id] = await fileDataUrl(p.path).catch(() => "");
    }));
    return caseReportHtml({ caseFile, evidence, custody, photos, interviews, lab, departmentName, photoUrls });
  }).catch((e) => setError(e.message));

  const tabs = [
    { id: "overview", label: "Case", icon: ClipboardList },
    { id: "scene", label: "Scene", icon: MapPin },
    { id: "cause", label: "Origin and cause", icon: Flame },
    { id: "evidence", label: `Evidence (${evidence.length})`, icon: ShieldCheck },
    { id: "photos", label: `Photos (${counts.photos})`, icon: Camera },
    { id: "interviews", label: `Interviews (${counts.interviews})`, icon: MessagesSquare },
    { id: "lab", label: `Lab (${counts.lab})`, icon: FlaskConical },
    { id: "narrative", label: "Narrative and referral", icon: FileSearch },
    { id: "history", label: "History", icon: History },
  ];
  const scene = form.scene || {};
  const origin = form.origin || {};
  const cause = form.cause || {};
  const referral = form.referral || {};

  return (
    <div>
      <div className="ir-detail-head">
        <div>
          <button type="button" className="secondary-button" onClick={() => (dirty && !window.confirm("Leave without saving your changes?") ? null : onBack())}><ArrowLeft size={14} /> All cases</button>
          <h2>{caseFile.caseNumber}: {caseFile.title}</h2>
          <p className="ir-muted">
            {[formatDate(caseFile.incidentDate), caseFile.address, caseFile.incidentType, caseFile.nerisReportNumber ? `NERIS ${caseFile.nerisReportNumber}` : ""].filter(Boolean).join(" · ")}
          </p>
        </div>
        <div className="ir-actions">
          <Badge>{CASE_STATUS_LABELS[caseFile.status] || caseFile.status}</Badge>
          {canManage ? <button type="button" className="secondary-button" onClick={() => setStatusOpen(true)}>Change status</button> : null}
          <button type="button" className="secondary-button" onClick={print}><Printer size={14} /> Print case report</button>
        </div>
      </div>
      <Tabs tabs={tabs} value={tab} onChange={setTab} label="Case sections" />
      <ErrorNote error={error} />
      {message ? <div className="df-success" role="status">{message}</div> : null}
      {dirty ? (
        <div className="ir-actions ir-actions-end">
          <span className="ir-muted">Unsaved changes</span>
          <button type="button" className="secondary-button" onClick={discard} disabled={saving}>Discard</button>
          <button type="button" className="primary-button" onClick={save} disabled={saving}><Save size={14} /> {saving ? "Saving…" : "Save case"}</button>
        </div>
      ) : null}
      {caseFile.status === "closed" && canManage ? <p className="ir-muted ir-small">This case is closed. Reopen it (Change status) to edit its details.</p> : null}

      {tab === "overview" ? (
        <Panel title="Case" icon={ClipboardList}>
          <div className="ir-grid">
            <TextField label="Title" value={form.title} onChange={update("title")} disabled={!editable} maxLength={200} className="ir-span-2" />
          </div>
          <MemberChecklist legend="Investigators" members={members} selected={form.investigatorUids} disabled={!editable}
            onChange={(v) => { update("investigatorUids")(v); if (!v.includes(form.leadUid)) update("leadUid")(v[0] || ""); }} />
          <SelectField label="Lead investigator" value={form.leadUid} onChange={update("leadUid")} disabled={!editable} blank={null}
            options={Object.fromEntries(form.investigatorUids.map((uid) => [uid, members.find((m) => m.uid === uid)?.name || caseFile.investigators?.find((m) => m.uid === uid)?.name || uid]))} />
          {caseFile.nerisFire ? (
            <div className="ir-card">
              <strong>From NERIS report {caseFile.nerisReportNumber} when the case opened</strong>
              <dl className="ir-detail-list">
                <dt>Cause on the report</dt><dd>{caseFile.nerisFire.causeLabel || "—"}</dd>
                <dt>Room / floor of origin</dt><dd>{[caseFile.nerisFire.roomOfOrigin, caseFile.nerisFire.floorOfOrigin].filter(Boolean).join(" / ") || "—"}</dd>
                <dt>Investigation needed</dt><dd>{caseFile.nerisFire.investigationNeed || "—"}</dd>
                {caseFile.nerisFire.crewCauseNote ? <><dt>Crew's note</dt><dd>{caseFile.nerisFire.crewCauseNote}</dd></> : null}
                {caseFile.suggestedClassification ? <><dt>Suggests</dt><dd>{CAUSE_CLASS_LABELS[caseFile.suggestedClassification]} (your determination is on Origin and cause)</dd></> : null}
              </dl>
              <small className="ir-muted">Your findings don't change the NERIS report. Update it there if the cause changes.</small>
            </div>
          ) : null}
          <dl className="ir-detail-list">
            <dt>Opened</dt><dd>{formatWhen(caseFile.createdAt)} by {caseFile.createdByName}</dd>
            <dt>Evidence</dt><dd>{evidence.length} items, {custody.length} custody entries</dd>
          </dl>
        </Panel>
      ) : null}

      {tab === "scene" ? (
        <Panel title="Scene" icon={MapPin}>
          <div className="ir-grid">
            <TextField label="Investigator arrived" type="datetime-local" value={scene.arrivalAt} onChange={update("scene", "arrivalAt")} disabled={!editable} />
            <TextField label="Scene examined" type="datetime-local" value={scene.examinedAt} onChange={update("scene", "examinedAt")} disabled={!editable} />
            <TextField label="Weather" value={scene.weather} onChange={update("scene", "weather")} disabled={!editable} />
            <TextField label="Property type" value={scene.propertyType} onChange={update("scene", "propertyType")} disabled={!editable} placeholder="Single-family dwelling" />
            <TextField label="Occupancy / business" value={scene.occupancy} onChange={update("scene", "occupancy")} disabled={!editable} />
            <TextField label="Construction" value={scene.construction} onChange={update("scene", "construction")} disabled={!editable} placeholder="Type V wood frame" />
            <TextField label="Stories" value={scene.stories} onChange={update("scene", "stories")} disabled={!editable} maxLength={10} />
            <SelectField label="Occupied at the time" value={scene.occupiedAtTime} onChange={update("scene", "occupiedAtTime")} options={{ yes: "Yes", no: "No", unknown: "Unknown" }} disabled={!editable} blank="Not recorded" />
            <TextField label="Utilities (status, meters)" value={scene.utilities} onChange={update("scene", "utilities")} disabled={!editable} className="ir-span-2" />
            <TextField label="Scene secured by" value={scene.securedBy} onChange={update("scene", "securedBy")} disabled={!editable} />
            <TextField label="Scene released" type="datetime-local" value={scene.releasedAt} onChange={update("scene", "releasedAt")} disabled={!editable} />
            <TextField label="Released to" value={scene.releasedTo} onChange={update("scene", "releasedTo")} disabled={!editable} />
            <DictatedTextArea label="Scene notes" value={scene.notes} onChange={update("scene", "notes")} disabled={!editable} rows={5} maxLength={4000} className="ir-span-2" />
          </div>
        </Panel>
      ) : null}

      {tab === "cause" ? (
        <>
          <Panel title="Area and point of origin" icon={MapPin}>
            <div className="ir-grid">
              <TextField label="Area of origin" value={origin.area} onChange={update("origin", "area")} disabled={!editable} className="ir-span-2" />
              <TextField label="Point of origin" value={origin.point} onChange={update("origin", "point")} disabled={!editable} className="ir-span-2" />
              <TextField label="Floor" value={origin.floor} onChange={update("origin", "floor")} disabled={!editable} maxLength={10} />
              <TextField label="Room" value={origin.room} onChange={update("origin", "room")} disabled={!editable} maxLength={120} />
              <DictatedTextArea label="How origin was determined" value={origin.determinedBy} onChange={update("origin", "determinedBy")} disabled={!editable} rows={3} maxLength={2000} className="ir-span-2"
                hint="Fire patterns, arc mapping, witness statements, fire dynamics." />
            </div>
          </Panel>
          <Panel title="Cause" icon={Flame}>
            <div className="ir-grid">
              <SelectField label="Cause classification (NFPA 921)" value={cause.classification} onChange={update("cause", "classification")} options={CAUSE_CLASS_LABELS} disabled={!editable} blank="Not determined yet" />
              <SelectField label="Level of certainty" value={cause.certainty} onChange={update("cause", "certainty")} options={CAUSE_CERTAINTY_LABELS} disabled={!editable} blank="Not given" />
              <TextField label="Ignition (heat) source" value={cause.heatSource} onChange={update("cause", "heatSource")} disabled={!editable} />
              <TextField label="First fuel ignited" value={cause.firstFuel} onChange={update("cause", "firstFuel")} disabled={!editable} />
              <DictatedTextArea label="Ignition sequence" value={cause.ignitionSequence} onChange={update("cause", "ignitionSequence")} disabled={!editable} rows={3} maxLength={3000} className="ir-span-2"
                hint="How the heat source, first fuel and oxidizer came together." />
              <label className="config-field ir-span-2"><span>Contributing factors</span><textarea rows={2} value={cause.contributingFactors || ""} onChange={(e) => update("cause", "contributingFactors")(e.target.value)} disabled={!editable} maxLength={2000} /></label>
            </div>
          </Panel>
          <Panel title="Hypotheses tested" icon={Lightbulb}>
            <HypothesesEditor items={form.hypotheses} onChange={update("hypotheses")} disabled={!editable} />
          </Panel>
        </>
      ) : null}

      {tab === "evidence" ? <EvidenceTab departmentId={departmentId} caseFile={caseFile} evidence={evidence} custody={custody} canManage={canManage} me={me} onMessage={setMessage} /> : null}
      {tab === "photos" ? <PhotosTab departmentId={departmentId} caseFile={caseFile} photos={photos} evidence={evidence} canManage={canManage} me={me} onMessage={setMessage} /> : null}
      {tab === "interviews" ? <InterviewsTab departmentId={departmentId} caseFile={caseFile} interviews={interviews} canManage={canManage} me={me} onMessage={setMessage} /> : null}
      {tab === "lab" ? <LabTab departmentId={departmentId} caseFile={caseFile} lab={lab} evidence={evidence} canManage={canManage} onMessage={setMessage} /> : null}

      {tab === "narrative" ? (
        <>
          <Panel title="Narrative" icon={FileSearch}>
            <DictatedTextArea label="Case narrative" value={form.narrative} onChange={update("narrative")} disabled={!editable} rows={16} maxLength={30000}
              hint={caseFile.narrativeUpdatedBy ? `Last changed by ${caseFile.narrativeUpdatedBy} ${formatWhen(caseFile.narrativeUpdatedAt)}` : "Type or dictate. Save the case to keep it."} />
          </Panel>
          <Panel title="Law enforcement referral" icon={ShieldCheck}>
            <label className="ir-check"><input type="checkbox" checked={Boolean(referral.referred)} onChange={(e) => update("referral", "referred")(e.target.checked)} disabled={!editable} /> Referred to law enforcement</label>
            {referral.referred ? (
              <div className="ir-grid">
                <TextField label="Agency *" value={referral.agency} onChange={update("referral", "agency")} disabled={!editable} maxLength={160} />
                <TextField label="Agency case number" value={referral.agencyCaseNumber} onChange={update("referral", "agencyCaseNumber")} disabled={!editable} maxLength={80} />
                <TextField label="Referred on" type="date" value={referral.referredOn} onChange={update("referral", "referredOn")} disabled={!editable} />
                <TextField label="Contact" value={referral.contact} onChange={update("referral", "contact")} disabled={!editable} maxLength={200} />
                <label className="config-field ir-span-2"><span>Reason</span><textarea rows={3} value={referral.reason || ""} onChange={(e) => update("referral", "reason")(e.target.value)} disabled={!editable} maxLength={2000} /></label>
              </div>
            ) : null}
            <p className="ir-muted ir-small">Save the referral, then set the status to Referred to law enforcement.</p>
          </Panel>
        </>
      ) : null}

      {tab === "history" ? (
        <Panel title="Status history" icon={History}>
          <div className="data-table-wrap">
            <table className="ir-table">
              <thead><tr><th>When</th><th>Status</th><th>By</th><th>Note</th></tr></thead>
              <tbody>
                {[...(caseFile.statusHistory || [])].reverse().map((h, i) => (
                  <tr key={i}><td className="ir-num">{formatWhen(h.at)}</td><td>{CASE_STATUS_LABELS[h.status] || h.status}</td><td>{h.byName}</td><td>{h.note}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}

      {statusOpen ? <StatusModal departmentId={departmentId} caseFile={caseFile} onClose={() => setStatusOpen(false)} onDone={(m) => { setStatusOpen(false); setMessage(m); }} /> : null}
    </div>
  );
}
