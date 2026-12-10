/**
 * The case's photo and document log, interview log and lab submissions. Entries are never
 * edited: "Correct" records a new entry that replaces the old one on screen, and the
 * original stays on the record.
 */
import { useEffect, useState } from "react";
import { Camera, FileText, FlaskConical, MessagesSquare, Pencil, Plus, Upload } from "lucide-react";
import { Modal, Panel } from "../../shell/ui.jsx";
import { DictatedTextArea, ErrorNote, SelectField, TextField, useAction } from "../common.jsx";
import { fileObjectUrl, investigationCall, newRequestId, uploadReviewFile } from "../../../lib/incidentReviews/service.js";
import {
  CUSTODY_STATUS_LABELS, INTERVIEW_ROLE_LABELS, correctedIds, formatWhen, fromLocalInput, latestEntries, toLocalInput,
} from "../../../lib/incidentReviews/display.js";

const nowLocal = () => toLocalInput(new Date().toISOString());

// ---------------------------------------------------------------- photos

function PhotoModal({ departmentId, caseFile, evidence, original, me, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [file, setFile] = useState(null);
  const [form, setForm] = useState({
    caption: original?.caption || "", location: original?.location || "", direction: original?.direction || "",
    takenAt: original ? toLocalInput(original.takenAt) : "", takenBy: original?.takenBy || me, evidenceId: original?.evidenceId || "", correctionReason: "",
  });
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (value) => setForm((p) => ({ ...p, [key]: value }));
  const submit = async () => {
    let upload = null;
    if (!original) upload = await uploadReviewFile(departmentId, "investigations", caseFile.id, file);
    return investigationCall(departmentId, "addPhoto", {
      requestId, caseId: caseFile.id, ...form, takenAt: fromLocalInput(form.takenAt),
      ...(original ? { correctsId: original.id } : { path: upload.path, fileName: upload.fileName, kind: upload.contentType === "application/pdf" ? "document" : "photo" }),
    });
  };
  return (
    <Modal title={original ? `Correct ${original.photoNumber}` : "Add a photo or document"} onClose={onClose}>
      <form className="ir-form" onSubmit={(e) => { e.preventDefault(); run(submit, (r) => (original ? `${r.photoNumber} corrected.` : `${r.photoNumber} added to the log.`)); }}>
        <ErrorNote error={error} />
        <div className="ir-grid">
          {!original ? (
            <label className="config-field ir-span-2">
              <span>File * (JPEG, PNG, WebP or PDF, under 25 MB)</span>
              <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" capture="environment" onChange={(e) => setFile(e.target.files?.[0] || null)} required />
            </label>
          ) : null}
          <TextField label="What it shows *" value={form.caption} onChange={set("caption")} required maxLength={500} className="ir-span-2" />
          <TextField label="Location" value={form.location} onChange={set("location")} placeholder="Kitchen, east wall" />
          <TextField label="Direction" value={form.direction} onChange={set("direction")} placeholder="Facing north" maxLength={60} />
          <TextField label="Taken (date and time)" type="datetime-local" value={form.takenAt} onChange={set("takenAt")} />
          <TextField label="Taken by" value={form.takenBy} onChange={set("takenBy")} maxLength={160} />
          <SelectField label="Evidence item" value={form.evidenceId} onChange={set("evidenceId")} blank="None"
            options={Object.fromEntries(evidence.map((e) => [e.id, `${e.itemNumber}: ${e.description.slice(0, 60)}`]))} className="ir-span-2" />
          {original ? <TextField label="What was wrong? *" value={form.correctionReason} onChange={set("correctionReason")} required maxLength={500} className="ir-span-2" /> : null}
        </div>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || !form.caption.trim() || (!original && !file) || (original && !form.correctionReason.trim())}>
            {saving ? "Saving…" : original ? "Save correction" : <><Upload size={14} /> Add</>}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function PhotoThumb({ photo }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (photo.kind !== "photo") return undefined;
    let live = true;
    let made = "";
    fileObjectUrl(photo.path).then((u) => { made = u; if (live) setUrl(u); }).catch(() => {});
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [photo.path, photo.kind]);
  const open = async () => {
    const u = url || await fileObjectUrl(photo.path);
    window.open(u, "_blank", "noopener");
  };
  return (
    <button type="button" className="ir-photo-open" onClick={open} style={{ all: "unset", cursor: "pointer", display: "block" }} title="Open the original">
      {photo.kind === "photo" && url ? <img src={url} alt={photo.caption} /> : <div className="ir-photo-placeholder">{photo.kind === "photo" ? <Camera size={28} /> : <FileText size={28} />}</div>}
    </button>
  );
}

export function PhotosTab({ departmentId, caseFile, photos, evidence, canManage, me, onMessage }) {
  const [modal, setModal] = useState(null);
  const shown = latestEntries(photos);
  const closed = caseFile.status === "closed";
  return (
    <Panel title="Photo and document log" icon={Camera}
      action={canManage && !closed ? <button type="button" className="primary-button" onClick={() => setModal({})}><Plus size={14} /> Add photo or document</button> : null}>
      {!shown.length ? <p className="ir-muted">No photos yet.</p> : (
        <div className="ir-photo-grid">
          {shown.map((p) => (
            <div key={p.id} className="ir-photo">
              <PhotoThumb photo={p} />
              <div className="ir-photo-body">
                <strong>{p.photoNumber}</strong>
                <span>{p.caption}</span>
                <span className="ir-muted ir-small">{[p.location, p.direction].filter(Boolean).join(" · ")}</span>
                <span className="ir-muted ir-small">{p.takenAt ? formatWhen(p.takenAt) : ""}{p.takenBy ? ` · ${p.takenBy}` : ""}</span>
                {p.evidenceId ? <span className="ir-small">Evidence {evidence.find((e) => e.id === p.evidenceId)?.itemNumber}</span> : null}
                {p.correctsId ? <span className="ir-small ir-muted">Corrected: {p.correctionReason}</span> : null}
                {canManage ? <button type="button" className="secondary-button" onClick={() => setModal({ original: p })}><Pencil size={14} /> Correct</button> : null}
              </div>
            </div>
          ))}
        </div>
      )}
      {modal ? <PhotoModal departmentId={departmentId} caseFile={caseFile} evidence={evidence} original={modal.original} me={me}
        onClose={() => setModal(null)} onDone={(m) => { setModal(null); onMessage(m); }} /> : null}
    </Panel>
  );
}

// ---------------------------------------------------------------- interviews

function InterviewModal({ departmentId, caseFile, original, me, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({
    personName: original?.personName || "", role: original?.role || "witness", contact: original?.contact || "",
    conductedAt: original ? toLocalInput(original.conductedAt) : nowLocal(), conductedBy: original?.conductedBy || me, location: original?.location || "",
    summary: original?.summary || "", recorded: Boolean(original?.recorded), statementSigned: Boolean(original?.statementSigned), mirandaGiven: Boolean(original?.mirandaGiven),
  });
  const [correctionReason, setReason] = useState("");
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (value) => setForm((p) => ({ ...p, [key]: value }));
  return (
    <Modal title={original ? `Correct interview ${original.interviewNumber}` : "Log an interview"} onClose={onClose}>
      <form className="ir-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => investigationCall(departmentId, "addInterview", {
          requestId, caseId: caseFile.id, interview: { ...form, conductedAt: fromLocalInput(form.conductedAt) },
          ...(original ? { correctsId: original.id, correctionReason } : {}),
        }), (r) => `Interview ${r.interviewNumber} ${original ? "corrected" : "logged"}.`);
      }}>
        <ErrorNote error={error} />
        <div className="ir-grid">
          <TextField label="Person interviewed *" value={form.personName} onChange={set("personName")} required maxLength={160} />
          <SelectField label="Role" value={form.role} onChange={set("role")} options={INTERVIEW_ROLE_LABELS} blank={null} />
          <TextField label="Contact" value={form.contact} onChange={set("contact")} placeholder="Phone, address" />
          <TextField label="Date and time *" type="datetime-local" value={form.conductedAt} onChange={set("conductedAt")} required />
          <TextField label="Interviewed by" value={form.conductedBy} onChange={set("conductedBy")} maxLength={160} />
          <TextField label="Where" value={form.location} onChange={set("location")} />
          <DictatedTextArea label="Summary *" value={form.summary} onChange={set("summary")} rows={6} maxLength={20000} className="ir-span-2" />
          <div className="ir-chips ir-span-2">
            <label className="ir-chip"><input type="checkbox" checked={form.recorded} onChange={(e) => set("recorded")(e.target.checked)} /> Audio/video recorded</label>
            <label className="ir-chip"><input type="checkbox" checked={form.statementSigned} onChange={(e) => set("statementSigned")(e.target.checked)} /> Written statement signed</label>
            <label className="ir-chip"><input type="checkbox" checked={form.mirandaGiven} onChange={(e) => set("mirandaGiven")(e.target.checked)} /> Rights advisement given</label>
          </div>
          {original ? <TextField label="What was wrong? *" value={correctionReason} onChange={setReason} required maxLength={500} className="ir-span-2" /> : null}
        </div>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || !form.personName.trim() || !form.summary.trim() || (original && !correctionReason.trim())}>{saving ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function InterviewsTab({ departmentId, caseFile, interviews, canManage, me, onMessage }) {
  const [modal, setModal] = useState(null);
  const shown = latestEntries(interviews);
  const closed = caseFile.status === "closed";
  return (
    <Panel title="Witness and interview log" icon={MessagesSquare}
      action={canManage && !closed ? <button type="button" className="primary-button" onClick={() => setModal({})}><Plus size={14} /> Log interview</button> : null}>
      {!shown.length ? <p className="ir-muted">No interviews yet.</p> : (
        <div className="ir-card-list">
          {shown.map((i) => (
            <div key={i.id} className="ir-card">
              <div className="ir-card-head">
                <div>
                  <h3>{i.interviewNumber}: {i.personName} <span className="ir-muted ir-small">({INTERVIEW_ROLE_LABELS[i.role] || i.role})</span></h3>
                  <span className="ir-muted ir-small">{formatWhen(i.conductedAt)} · {i.conductedBy}{i.location ? ` · ${i.location}` : ""}{i.contact ? ` · ${i.contact}` : ""}</span>
                </div>
                {canManage ? <button type="button" className="secondary-button" onClick={() => setModal({ original: i })}><Pencil size={14} /> Correct</button> : null}
              </div>
              <p className="ir-pre">{i.summary}</p>
              <span className="ir-small ir-muted">{[i.recorded ? "Recorded" : "", i.statementSigned ? "Signed statement" : "", i.mirandaGiven ? "Rights advisement given" : ""].filter(Boolean).join(" · ")}</span>
              {i.correctsId ? <p className="ir-small ir-muted">Corrected: {i.correctionReason}</p> : null}
            </div>
          ))}
        </div>
      )}
      {modal ? <InterviewModal departmentId={departmentId} caseFile={caseFile} original={modal.original} me={me}
        onClose={() => setModal(null)} onDone={(m) => { setModal(null); onMessage(m); }} /> : null}
    </Panel>
  );
}

// ---------------------------------------------------------------- lab

function SubmitLabModal({ departmentId, caseFile, evidence, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ labName: "", labCaseNumber: "", submittedAt: nowLocal(), requestedAnalysis: "", shippedVia: "", trackingNumber: "", sealNumber: "", evidenceIds: [] });
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (value) => setForm((p) => ({ ...p, [key]: value }));
  const available = evidence.filter((e) => e.custody?.status === "inCustody");
  const toggle = (id) => set("evidenceIds")(form.evidenceIds.includes(id) ? form.evidenceIds.filter((x) => x !== id) : [...form.evidenceIds, id]);
  return (
    <Modal title="Send evidence to a lab" onClose={onClose}>
      <form className="ir-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => investigationCall(departmentId, "addLabSubmission", { requestId, caseId: caseFile.id, submission: { ...form, submittedAt: fromLocalInput(form.submittedAt) } }),
          (r) => `Lab submission ${r.submissionNumber} recorded; each item's custody log shows it went to the lab.`);
      }}>
        <ErrorNote error={error} />
        <fieldset className="config-field">
          <legend>Evidence sent *</legend>
          <div className="ir-chips">
            {available.map((e) => <label key={e.id} className="ir-chip"><input type="checkbox" checked={form.evidenceIds.includes(e.id)} onChange={() => toggle(e.id)} /> {e.itemNumber}: {e.description.slice(0, 50)}</label>)}
          </div>
          {!available.length ? <small className="ir-muted">No evidence in custody to send.</small> : null}
        </fieldset>
        <div className="ir-grid">
          <TextField label="Lab *" value={form.labName} onChange={set("labName")} required maxLength={160} />
          <TextField label="Lab case number" value={form.labCaseNumber} onChange={set("labCaseNumber")} maxLength={80} />
          <TextField label="Submitted *" type="datetime-local" value={form.submittedAt} onChange={set("submittedAt")} required />
          <TextField label="Seal number" value={form.sealNumber} onChange={set("sealNumber")} maxLength={60} />
          <TextField label="Shipped via" value={form.shippedVia} onChange={set("shippedVia")} placeholder="Hand delivered, courier…" maxLength={120} />
          <TextField label="Tracking number" value={form.trackingNumber} onChange={set("trackingNumber")} maxLength={120} />
          <label className="config-field ir-span-2"><span>Analysis requested *</span><textarea rows={3} value={form.requestedAnalysis} onChange={(e) => set("requestedAnalysis")(e.target.value)} maxLength={2000} required placeholder="Ignitable liquid residue (ASTM E1618), arc mapping…" /></label>
        </div>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || !form.evidenceIds.length || !form.labName.trim() || !form.requestedAnalysis.trim()}>{saving ? "Saving…" : "Record submission"}</button>
        </div>
      </form>
    </Modal>
  );
}

function LabResultModal({ departmentId, submission, original, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ receivedAt: original ? toLocalInput(original.receivedAt) : nowLocal(), labReportNumber: original?.labReportNumber || "", findings: original?.findings || "" });
  const [correctionReason, setReason] = useState("");
  const { error, saving, run } = useAction(onDone);
  const set = (key) => (value) => setForm((p) => ({ ...p, [key]: value }));
  return (
    <Modal title={`${original ? "Correct results" : "Record results"}: ${submission.submissionNumber} (${submission.labName})`} onClose={onClose}>
      <form className="ir-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => investigationCall(departmentId, "addLabResult", { requestId, submissionId: submission.id, result: { ...form, receivedAt: fromLocalInput(form.receivedAt) }, ...(original ? { correctsId: original.id, correctionReason } : {}) }),
          "Lab results recorded. Record the evidence's return in its custody log when it comes back.");
      }}>
        <ErrorNote error={error} />
        <div className="ir-grid">
          <TextField label="Results received *" type="datetime-local" value={form.receivedAt} onChange={set("receivedAt")} required />
          <TextField label="Lab report number" value={form.labReportNumber} onChange={set("labReportNumber")} maxLength={80} />
          <label className="config-field ir-span-2"><span>Findings *</span><textarea rows={6} value={form.findings} onChange={(e) => set("findings")(e.target.value)} maxLength={20000} required /></label>
          {original ? <TextField label="What was wrong? *" value={correctionReason} onChange={setReason} required maxLength={500} className="ir-span-2" /> : null}
        </div>
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || !form.findings.trim() || (original && !correctionReason.trim())}>{saving ? "Saving…" : "Save results"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function LabTab({ departmentId, caseFile, lab, evidence, canManage, onMessage }) {
  const [modal, setModal] = useState(null);
  const submissions = lab.filter((l) => l.kind === "submission").sort((a, b) => String(a.submissionNumber).localeCompare(String(b.submissionNumber)));
  const corrected = correctedIds(lab);
  const results = lab.filter((l) => l.kind === "result" && !corrected.has(l.id));
  const closed = caseFile.status === "closed";
  return (
    <Panel title="Lab submissions" icon={FlaskConical}
      action={canManage && !closed ? <button type="button" className="primary-button" onClick={() => setModal({ type: "submit" })}><Plus size={14} /> Send evidence to a lab</button> : null}>
      {!submissions.length ? <p className="ir-muted">Nothing sent to a lab.</p> : (
        <div className="ir-card-list">
          {submissions.map((s) => {
            const mine = results.filter((r) => r.submissionId === s.id);
            return (
              <div key={s.id} className="ir-card">
                <div className="ir-card-head">
                  <div>
                    <h3>{s.submissionNumber}: {s.labName}{s.labCaseNumber ? ` · ${s.labCaseNumber}` : ""}</h3>
                    <span className="ir-muted ir-small">Sent {formatWhen(s.submittedAt)} by {s.createdByName} · items {(s.itemNumbers || []).join(", ")}{s.trackingNumber ? ` · tracking ${s.trackingNumber}` : ""}</span>
                  </div>
                  {canManage ? <button type="button" className="secondary-button" onClick={() => setModal({ type: "result", submission: s })}><Plus size={14} /> Record results</button> : null}
                </div>
                <p className="ir-pre"><strong>Requested:</strong> {s.requestedAnalysis}</p>
                {mine.length ? mine.map((r) => (
                  <div key={r.id} className="ir-card">
                    <div className="ir-card-head">
                      <span><strong>Results</strong> {formatWhen(r.receivedAt)}{r.labReportNumber ? ` · ${r.labReportNumber}` : ""}</span>
                      {canManage ? <button type="button" className="secondary-button" onClick={() => setModal({ type: "result", submission: s, original: r })}><Pencil size={14} /> Correct</button> : null}
                    </div>
                    <p className="ir-pre">{r.findings}</p>
                    {r.correctsId ? <p className="ir-small ir-muted">Corrected: {r.correctionReason}</p> : null}
                  </div>
                )) : <p className="ir-muted ir-small">Results pending. Items now: {(s.evidenceIds || []).map((id) => {
                  const ev = evidence.find((e) => e.id === id);
                  return ev ? `${ev.itemNumber} ${CUSTODY_STATUS_LABELS[ev.custody?.status] || ""}` : "";
                }).filter(Boolean).join(", ")}</p>}
              </div>
            );
          })}
        </div>
      )}
      {modal?.type === "submit" ? <SubmitLabModal departmentId={departmentId} caseFile={caseFile} evidence={evidence} onClose={() => setModal(null)} onDone={(m) => { setModal(null); onMessage(m); }} /> : null}
      {modal?.type === "result" ? <LabResultModal departmentId={departmentId} submission={modal.submission} original={modal.original} onClose={() => setModal(null)} onDone={(m) => { setModal(null); onMessage(m); }} /> : null}
    </Panel>
  );
}
