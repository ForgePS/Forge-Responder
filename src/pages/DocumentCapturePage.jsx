import { useEffect, useMemo, useRef, useState } from "react";
import { FileStack, ScanLine, Upload } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { Badge, Panel } from "../components/shell/ui.jsx";
import CaptureReview from "../components/aiStudio/CaptureReview.jsx";
import { callableErrorMessage } from "../lib/parity/callable.js";
import { discardCapture, extractCapture, fileCapture, saveCapture, startCapture, watchCaptures } from "../lib/aiStudio/api.js";
import { ACCEPTED_TYPES, prepareCaptureFile } from "../lib/aiStudio/imagePrep.js";
import { DOC_TYPE_LABELS, hydrantActivityRow, trainingRecordFromCapture } from "../lib/aiStudio/captureFiling.js";
import { saveRecordDraft } from "../lib/training/trainingService.js";
import { importHydrantActivityToTenant, normalizeActivityRow } from "../lib/hydrantActivityImport.js";
import "../styles/aiStudio.css";

const STATUS = {
  awaiting_upload: ["Uploading", "info"],
  reading: ["Reading", "info"],
  review: ["Needs review", "warning"],
  failed: ["Couldn't read", "critical"],
  filed: ["Filed", "success"],
  discarded: ["Discarded", "neutral"],
};
const VIEWS = [
  { id: "open", label: "To review", match: (c) => ["awaiting_upload", "reading", "review", "failed"].includes(c.status) },
  { id: "filed", label: "Filed", match: (c) => c.status === "filed" },
  { id: "discarded", label: "Discarded", match: (c) => c.status === "discarded" },
];

/**
 * Document capture: photograph or scan a paper record, Claude classifies it and reads its
 * fields, a person checks them against the original and files it into the right module.
 */
export default function DocumentCapturePage({ personnel = [], user = null, membership = null }) {
  const { departmentId } = useTenant();
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;
  const [captures, setCaptures] = useState([]);
  const [view, setView] = useState("open");
  const [selectedId, setSelectedId] = useState("");
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const fileInput = useRef(null);

  useEffect(() => {
    if (!ready) return undefined;
    return watchCaptures(departmentId, setCaptures, () => setError("Captures couldn't be loaded. Check your access and try again."));
  }, [departmentId, ready]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(timer);
  }, [message]);

  const shown = useMemo(() => captures.filter(VIEWS.find((v) => v.id === view).match), [captures, view]);
  const selected = captures.find((c) => c.id === selectedId) || null;
  const actor = useMemo(() => {
    const me = (personnel || []).find((p) => user?.email && String(p.email || "").toLowerCase() === String(user.email).toLowerCase());
    return { uid: user?.uid || "", name: me?.name || membership?.displayName || user?.displayName || user?.email || "", personId: me ? String(me.id) : "" };
  }, [personnel, user, membership]);

  async function run(label, fn, done) {
    setError("");
    setBusy(label);
    try {
      const result = await fn();
      if (done) setMessage(done);
      return result;
    } catch (e) {
      setError(callableErrorMessage(e, e?.message || "That didn't work. Try again."));
      return null;
    } finally {
      setBusy("");
    }
  }

  async function upload(file) {
    if (!file) return;
    const id = await run("upload", async () => {
      const prepared = await prepareCaptureFile(file);
      const captureId = await startCapture(departmentId, prepared, hint);
      setSelectedId(captureId);
      setView("open");
      await extractCapture(departmentId, captureId, hint);
      return captureId;
    }, "Read. Check every field against the original, then file it.");
    if (fileInput.current) fileInput.current.value = "";
    if (id) setSelectedId(id);
  }

  async function fileIt(docType, fields, extra) {
    await run("file", async () => {
      if (docType === "training_signin") {
        const record = trainingRecordFromCapture(fields, extra.matches || [], { captureId: selected.id, personnel });
        const saved = await saveRecordDraft(departmentId, { ...record, id: `TR-${selected.id}` }, actor);
        await fileCapture(departmentId, selected.id, docType, fields, { recordId: saved.id });
      } else if (docType === "hydrant_test") {
        const { record, error: rowError } = normalizeActivityRow(hydrantActivityRow(fields), 1);
        if (!record) throw new Error(rowError || "The hydrant record couldn't be built.");
        await importHydrantActivityToTenant(departmentId, [record]);
        await fileCapture(departmentId, selected.id, docType, fields, { recordId: record.id });
      } else if (docType === "certification_card") {
        await fileCapture(departmentId, selected.id, docType, fields, { personName: extra.personName, personnelId: extra.personnelId });
      } else {
        await fileCapture(departmentId, selected.id, docType, fields);
      }
    }, docType === "training_signin" ? "Filed. A draft training record is waiting in Training for the officer to check and submit."
      : docType === "certification_card" ? "Filed in Certifications."
        : docType === "hydrant_test" ? "Filed on the hydrant record."
          : "Filed as a captured document.");
  }

  return (
    <div className="module-page ais-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><ScanLine size={22} /></span>
          <div>
            <h1>Document Capture</h1>
            <p>Photograph or scan a paper record. AI reads it into the right kind of record; you check it against the original and file it.</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          {message ? <div className="df-success" role="status">{message}</div> : null}
          <Panel title="Capture a document" icon={Upload}>
            <div className="ais-drop">
              <div className="ais-row" style={{ justifyContent: "center" }}>
                <label className="rms-field" style={{ minWidth: 240 }}>
                  <span>What is it?</span>
                  <select value={hint} onChange={(e) => setHint(e.target.value)}>
                    <option value="">Let the AI decide</option>
                    {Object.entries(DOC_TYPE_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  </select>
                </label>
                <label className="primary-button" style={{ cursor: busy ? "wait" : "pointer" }}>
                  <Upload size={15} /> {busy === "upload" ? "Uploading and reading… (up to a minute)" : "Take photo or choose file"}
                  <input ref={fileInput} type="file" accept={ACCEPTED_TYPES.join(",")} hidden disabled={Boolean(busy)} onChange={(e) => upload(e.target.files?.[0])} />
                </label>
              </div>
              <p className="ais-muted ais-small">Training sign-in sheets, certification cards, inspection forms, apparatus check sheets, receipts and hydrant test forms. JPG, PNG, WebP or PDF. Photos are shrunk before upload. The file is sent to the AI service to be read; one page per photo works best.</p>
            </div>
          </Panel>
          <section className="cert-toolbar">
            <div className="segmented-control" role="tablist" aria-label="Capture views">
              {VIEWS.map((v) => (
                <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={view === v.id ? "active" : ""} onClick={() => setView(v.id)}>
                  {v.label} ({captures.filter(v.match).length})
                </button>
              ))}
            </div>
          </section>
          <div className="ais-grid-2" style={{ gridTemplateColumns: "minmax(200px, 300px) minmax(0, 1fr)" }}>
            <Panel title="Captures" icon={FileStack}>
              {!shown.length ? <p className="ais-muted">Nothing here.</p> : (
                <ul className="ais-list">
                  {shown.map((c) => {
                    const [label, tone] = STATUS[c.status] || [c.status, "neutral"];
                    return (
                      <li key={c.id}>
                        <button type="button" className="ais-list-item" aria-current={selected?.id === c.id} onClick={() => setSelectedId(c.id)}>
                          <span>{DOC_TYPE_LABELS[c.docType] || "Not read yet"}<br /><span className="ais-muted ais-small">{c.fileName} · {new Date(c.createdAt).toLocaleDateString()} · {c.createdByName}</span></span>
                          <Badge tone={tone}>{label}</Badge>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
            <Panel title={selected ? (DOC_TYPE_LABELS[selected.docType] || selected.fileName) : "Review"} icon={ScanLine}>
              {!selected ? <p className="ais-muted">Choose a capture to review it.</p>
                : selected.status === "reading" || selected.status === "awaiting_upload" ? <p className="ais-muted" role="status">{selected.status === "reading" ? "Reading the document…" : "Waiting for the upload to finish…"}</p>
                  : selected.status === "failed" ? (
                    <div>
                      <p className="ais-worse">This document couldn&apos;t be read{selected.error ? `: ${selected.error}` : "."}</p>
                      <div className="ais-row">
                        <button type="button" className="primary-button" disabled={Boolean(busy)} onClick={() => run("extract", () => extractCapture(departmentId, selected.id), "Read.")}>Try again</button>
                        <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => run("discard", () => discardCapture(departmentId, selected.id), "Discarded.")}>Discard</button>
                      </div>
                    </div>
                  ) : selected.status === "discarded" ? <p className="ais-muted">Discarded {new Date(selected.updatedAt).toLocaleString()}. The file was deleted.</p> : (
                    <CaptureReview
                      key={selected.id}
                      capture={selected}
                      personnel={personnel}
                      busy={Boolean(busy)}
                      onSave={(docType, fields) => run("save", () => saveCapture(departmentId, selected.id, docType, fields), "Saved.")}
                      onReread={(docType) => run("extract", () => extractCapture(departmentId, selected.id, docType), "Read again.")}
                      onFile={fileIt}
                      onDiscard={() => { if (window.confirm("Discard this capture and delete the file?")) run("discard", () => discardCapture(departmentId, selected.id), "Discarded."); }}
                    />
                  )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
