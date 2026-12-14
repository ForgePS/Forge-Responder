import { useEffect, useState } from "react";
import { Loader2, Upload, X } from "lucide-react";
import { useTenant } from "../../context/TenantContext.jsx";
import { callableErrorMessage } from "../../lib/parity/callable.js";
import { AUDIO_ACCEPT, MAX_AUDIO_BYTES, audioType, recentAlerts, uploadRecording } from "../../lib/reportAgents/client.js";

const STAGES = { reserving: "Getting ready…", uploading: "Uploading…", starting: "Starting the transcription…" };

/** Upload a dispatch recording: the file, when it started, and (optionally) its Active911 alert. */
export default function DispatchAudioUpload({ uid, onDone, onCancel }) {
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState("");
  const [recordedAt, setRecordedAt] = useState("");
  const [alertId, setAlertId] = useState("");
  const [alerts, setAlerts] = useState([]);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const { departmentId } = useTenant();

  useEffect(() => {
    let live = true;
    recentAlerts(departmentId).then((r) => { if (live) setAlerts(r.alerts || []); }).catch(() => undefined);
    return () => { live = false; };
  }, [departmentId]);

  function pick(next) {
    setError("");
    if (!next) { setFile(null); return; }
    if (!audioType(next)) { setError("Choose an MP3, WAV, M4A, OGG, WebM or FLAC audio file."); return; }
    if (next.size > MAX_AUDIO_BYTES) { setError("The recording is larger than 50 MB. Trim it to the call and try again."); return; }
    setFile(next);
    if (!title) setTitle(next.name.replace(/\.[^.]+$/, ""));
  }

  function chooseAlert(id) {
    setAlertId(id);
    const alert = alerts.find((a) => a.id === id);
    // An alert's time is a good first guess for when the recording starts.
    if (alert?.sentAt && !recordedAt) {
      const d = new Date(alert.sentAt);
      if (!Number.isNaN(d.getTime())) {
        const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        setRecordedAt(local);
      }
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!file || stage) return;
    setError("");
    try {
      const id = await uploadRecording({ departmentId, file, title: title.trim(), recordedAt, active911AlertId: alertId, uid }, setStage);
      onDone(id);
    } catch (e) {
      setError(callableErrorMessage(e, "The upload didn't finish. Try again."));
    } finally {
      setStage("");
    }
  }

  return (
    <form className="da-upload" onSubmit={submit}>
      <div className="da-upload-head">
        <h2>Upload a recording</h2>
        <button type="button" className="da-icon-btn" aria-label="Close" onClick={onCancel} disabled={Boolean(stage)}><X size={16} /></button>
      </div>
      <label className="da-field">
        <span>Audio file (MP3, WAV, M4A, OGG, WebM or FLAC, up to 50 MB)</span>
        <input type="file" accept={AUDIO_ACCEPT} disabled={Boolean(stage)} onChange={(e) => pick(e.target.files?.[0] || null)} />
      </label>
      <label className="da-field">
        <span>Name</span>
        <input className="da-input" value={title} maxLength={120} disabled={Boolean(stage)} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Structure fire, 412 Oak St" />
      </label>
      {alerts.length ? (
        <label className="da-field">
          <span>Active911 alert (optional)</span>
          <select className="da-input" value={alertId} disabled={Boolean(stage)} onChange={(e) => chooseAlert(e.target.value)}>
            <option value="">None</option>
            {alerts.map((a) => (
              <option key={a.id} value={a.id}>{[a.sentAt ? new Date(a.sentAt).toLocaleString() : "", a.description, a.address].filter(Boolean).join(" · ")}</option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="da-field">
        <span>When the recording starts (optional, used to turn what's heard into clock times)</span>
        <input type="datetime-local" step="1" className="da-input" value={recordedAt} disabled={Boolean(stage)} onChange={(e) => setRecordedAt(e.target.value)} />
      </label>
      <p className="occupancy-muted">The recording is transcribed by Google Speech-to-Text, then the transcript is read by an AI model to pick out units, times, the address and what happened. Personal details in the transcript are removed before the AI reads it. Check everything it finds against the recording.</p>
      {error ? <p className="checklist-missing-alert" role="alert">{error}</p> : null}
      <div className="da-upload-actions">
        <button type="submit" className="primary-button" disabled={!file || Boolean(stage)}>
          {stage ? <><Loader2 size={15} className="ra-spin" /> {STAGES[stage]}</> : <><Upload size={15} /> Upload and transcribe</>}
        </button>
        <button type="button" className="secondary-button" onClick={onCancel} disabled={Boolean(stage)}>Cancel</button>
      </div>
    </form>
  );
}
