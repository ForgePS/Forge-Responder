import { useEffect, useMemo, useRef, useState } from "react";
import { AudioLines, Upload } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import { useTenant } from "../context/TenantContext.jsx";
import DispatchAudioUpload from "../components/reportAgents/DispatchAudioUpload.jsx";
import DispatchAudioDetail, { STATUS_LABELS } from "../components/reportAgents/DispatchAudioDetail.jsx";
import { checkTranscription, watchRecordings } from "../lib/reportAgents/client.js";
import { NERIS_PAGE, disciplinesFor, incidentDateFor, startDraftFromRecording } from "../lib/reportAgents/handoff.js";
import "../styles/reportAgents.css";

const POLL_MS = 15000;

function when(value) {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Dispatch audio: upload a dispatch or radio recording, get a transcript with time marks,
 * and the units, times, address and events the AI found in it; then start a NERIS draft
 * from it with the report assistant.
 */
export default function DispatchAudioPage({ onNavigate }) {
  const { departmentId, isModuleEnabled } = useTenant();
  const { user, permissions, isCreator } = useAuth();
  const uid = user?.uid || "";
  const canUse = isCreator || permissions?.transcribeDispatchAudio === true;
  const canDraft = isCreator || permissions?.useAiAgents === true;
  const moduleOn = isModuleEnabled("aiAgents");
  const [recordings, setRecordings] = useState([]);
  const [loadError, setLoadError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [uploading, setUploading] = useState(false);
  const checking = useRef(new Set());

  useEffect(() => {
    if (!departmentId || !canUse || !moduleOn) return undefined;
    setLoadError("");
    return watchRecordings(departmentId, setRecordings, () => setLoadError("Recordings couldn't be loaded. Check your connection and permissions."));
  }, [departmentId, canUse, moduleOn]);

  // Speech-to-Text runs in the background; ask the server to check on recordings being
  // transcribed (it stores the transcript and reads it when done). Only while this page is open.
  const transcribing = useMemo(() => recordings.filter((r) => r.status === "transcribing").map((r) => r.id).join(","), [recordings]);
  useEffect(() => {
    if (!transcribing) return undefined;
    const ids = transcribing.split(",");
    const tick = () => ids.forEach((id) => {
      if (checking.current.has(id)) return;
      checking.current.add(id);
      checkTranscription(departmentId, id).catch(() => undefined).finally(() => checking.current.delete(id));
    });
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }, [departmentId, transcribing]);

  const selected = recordings.find((r) => r.id === selectedId) || null;

  function startDraft(recording) {
    const x = recording.extraction || {};
    startDraftFromRecording({
      recordingId: recording.id,
      incidentDate: incidentDateFor(recording),
      incidentAddress: x.address || recording.active911Alert?.address || "",
      disciplines: disciplinesFor(x.callKind),
      title: recording.title,
    });
    onNavigate?.(NERIS_PAGE);
  }

  return (
    <div className="module-page da-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><AudioLines size={22} /></span>
          <div>
            <h1>Dispatch Audio</h1>
            <p>Transcribe dispatch and radio recordings, see the units, times and address heard on them, and start an incident report from one.</p>
          </div>
        </div>
      </section>

      {!departmentId ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p>
        : !moduleOn ? <p className="occupancy-muted">AI Agents isn't part of your department's plan.</p>
          : !canUse ? <p className="occupancy-muted">You don't have permission to transcribe dispatch audio. Ask an administrator for the "Transcribe dispatch audio" permission.</p>
            : (
              <>
                <section className="cert-toolbar">
                  <button type="button" className="primary-button" onClick={() => setUploading(true)} disabled={uploading}><Upload size={15} /> Upload a recording</button>
                </section>
                {uploading ? <DispatchAudioUpload uid={uid} onCancel={() => setUploading(false)} onDone={(id) => { setUploading(false); setSelectedId(id); }} /> : null}
                {loadError ? <p className="checklist-missing-alert" role="alert">{loadError}</p> : null}

                <div className={`da-layout${selected ? " has-detail" : ""}`}>
                  <div className="data-table-wrap">
                    <table>
                      <thead><tr><th>Recording</th><th>Starts</th><th>Status</th><th>Uploaded</th></tr></thead>
                      <tbody>
                        {recordings.map((r) => (
                          <tr key={r.id} className={r.id === selectedId ? "is-selected" : ""} onClick={() => setSelectedId(r.id)}>
                            <td><button type="button" className="da-row-link" onClick={() => setSelectedId(r.id)}>{r.title || r.fileName}</button></td>
                            <td>{r.recordedAt ? r.recordedAt.replace("T", " ") : ""}</td>
                            <td><span className={`da-status da-status-${r.status}`}>{STATUS_LABELS[r.status] || r.status}</span></td>
                            <td>{when(r.createdAt)}{r.createdByName ? ` · ${r.createdByName}` : ""}</td>
                          </tr>
                        ))}
                        {!recordings.length ? <tr><td colSpan={4} className="occupancy-muted">No recordings yet. Upload one to get a transcript.</td></tr> : null}
                      </tbody>
                    </table>
                  </div>
                  {selected ? (
                    <DispatchAudioDetail
                      recording={selected}
                      uid={uid}
                      isCreator={isCreator}
                      canDraft={canDraft}
                      onStartDraft={startDraft}
                      onDeleted={() => setSelectedId("")}
                    />
                  ) : null}
                </div>
              </>
            )}
    </div>
  );
}
