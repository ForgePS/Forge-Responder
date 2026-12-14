import { useEffect, useRef, useState } from "react";
import { FilePlus2, Loader2, Play, RefreshCw, Save, Trash2, TriangleAlert } from "lucide-react";
import { useTenant } from "../../context/TenantContext.jsx";
import { callableErrorMessage } from "../../lib/parity/callable.js";
import {
  audioUrl, clock, deleteRecording, extractRecording, startTranscription, updateRecording,
} from "../../lib/reportAgents/client.js";

export const STATUS_LABELS = {
  awaiting_upload: "Waiting for the upload",
  transcribing: "Transcribing",
  extracting: "Reading the transcript",
  transcribed: "Transcribed",
  ready: "Ready",
  failed: "Failed",
};
const EVENT_LABELS = {
  dispatched: "Dispatched", enroute: "En route", on_scene: "On scene", command: "Command", under_control: "Under control",
  patient_contact: "Patient contact", transporting: "Transporting", cleared: "Cleared", other: "Other",
};
const KIND_LABELS = { fire: "Fire", ems: "Medical", rescue: "Rescue", hazmat: "Hazardous condition", service: "Public service", noemerg: "No emergency", unknown: "Not clear" };

/**
 * One dispatch recording: the audio, the transcript with time marks, and what the AI found
 * in it. "Start a NERIS draft from this" hands it to the report assistant, which proposes
 * fields for the member to accept.
 */
export default function DispatchAudioDetail({ recording, uid, isCreator, canDraft, onStartDraft, onDeleted }) {
  const r = recording;
  const { departmentId } = useTenant();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [title, setTitle] = useState(r.title || "");
  const [recordedAt, setRecordedAt] = useState(r.recordedAt || "");
  const [src, setSrc] = useState("");
  const audioRef = useRef(null);

  useEffect(() => { setTitle(r.title || ""); setRecordedAt(r.recordedAt || ""); setError(""); }, [r.id, r.title, r.recordedAt]);
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);
  useEffect(() => { setSrc(""); }, [r.id]);

  async function run(key, action) {
    if (busy) return;
    setBusy(key);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setBusy("");
    }
  }

  const loadAudio = () => run("audio", async () => setSrc(await audioUrl(r.uploadPath)));
  const seek = (seconds) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Number(seconds) || 0);
    el.play?.().catch(() => undefined);
  };
  const changed = title.trim() !== (r.title || "") || recordedAt !== (r.recordedAt || "");
  const x = r.extraction || null;
  const segments = r.transcript?.segments || [];
  const mine = r.createdBy === uid || isCreator;

  return (
    <section className="da-detail" aria-label="Recording">
      <div className="da-detail-head">
        <div>
          <h2>{r.title || r.fileName}</h2>
          <p className="occupancy-muted">
            {STATUS_LABELS[r.status] || r.status}
            {r.transcript?.durationSeconds ? ` · ${clock(r.transcript.durationSeconds)} long` : ""}
            {r.createdByName ? ` · uploaded by ${r.createdByName}` : ""}
          </p>
        </div>
        {mine ? (
          <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => {
            if (window.confirm("Delete this recording and its transcript? This can't be undone.")) run("delete", async () => { await deleteRecording(departmentId, r.id); onDeleted(); });
          }}><Trash2 size={15} /> Delete</button>
        ) : null}
      </div>

      {r.error ? <p className="checklist-missing-alert" role="alert"><TriangleAlert size={14} /> {r.error}</p> : null}
      {r.extractionError ? <p className="checklist-missing-alert" role="alert"><TriangleAlert size={14} /> The transcript couldn't be read: {r.extractionError}</p> : null}
      {error ? <p className="checklist-missing-alert" role="alert">{error}</p> : null}
      {["transcribing", "extracting"].includes(r.status) ? (
        <p className="da-working"><Loader2 size={15} className="ra-spin" /> {r.status === "transcribing" ? "Transcribing. Long recordings take a few minutes; this page checks on it." : "Reading the transcript…"}</p>
      ) : null}

      <div className="da-actions">
        {r.status === "ready" && canDraft ? (
          <button type="button" className="primary-button" onClick={() => onStartDraft(r)}><FilePlus2 size={15} /> Start a NERIS draft from this</button>
        ) : null}
        {["transcribed", "ready"].includes(r.status) ? (
          <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => run("extract", () => extractRecording(departmentId, r.id))}>
            {busy === "extract" ? <Loader2 size={15} className="ra-spin" /> : <RefreshCw size={15} />} Read the transcript again
          </button>
        ) : null}
        {r.status === "failed" ? (
          <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => run("retry", () => startTranscription(departmentId, r.id))}>
            {busy === "retry" ? <Loader2 size={15} className="ra-spin" /> : <RefreshCw size={15} />} Try the transcription again
          </button>
        ) : null}
        {r.uploadPath && r.status !== "awaiting_upload" && !src ? (
          <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={loadAudio}>
            {busy === "audio" ? <Loader2 size={15} className="ra-spin" /> : <Play size={15} />} Play the recording
          </button>
        ) : null}
      </div>
      {src ? <audio ref={audioRef} className="da-audio" src={src} controls /> : null}

      <form className="da-meta" onSubmit={(e) => { e.preventDefault(); run("save", () => updateRecording(departmentId, { recordingId: r.id, title: title.trim(), recordedAt })); }}>
        <label className="da-field">
          <span>Name</span>
          <input className="da-input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="da-field">
          <span>When the recording starts</span>
          <input type="datetime-local" step="1" className="da-input" value={recordedAt} onChange={(e) => setRecordedAt(e.target.value)} />
        </label>
        <button type="submit" className="secondary-button" disabled={!changed || Boolean(busy)}><Save size={15} /> Save</button>
      </form>
      {r.active911Alert ? (
        <p className="occupancy-muted">Active911 alert: {[r.active911Alert.description, r.active911Alert.address, r.active911Alert.units].filter(Boolean).join(" · ")}</p>
      ) : null}

      {x ? (
        <div className="da-extraction">
          <h3>What the AI found <small className="occupancy-muted">AI draft{r.extractionModel ? ` (${r.extractionModel})` : ""}: check it against the recording</small></h3>
          {x.summary ? <p>{x.summary}</p> : null}
          <dl className="da-facts">
            {x.nature ? <><dt>Nature</dt><dd>{x.nature}</dd></> : null}
            <dt>Kind of call</dt><dd>{KIND_LABELS[x.callKind] || x.callKind}</dd>
            {x.address ? <><dt>Address</dt><dd>{x.address}{x.crossStreet ? ` (cross street ${x.crossStreet})` : ""}</dd></> : null}
            {(x.units || []).length ? <><dt>Units</dt><dd>{x.units.map((u) => u.unitId).join(", ")}</dd></> : null}
          </dl>
          {(x.times || []).length ? (
            <div className="data-table-wrap">
              <table>
                <thead><tr><th>Time</th><th>What</th><th>Unit</th><th>Heard</th></tr></thead>
                <tbody>
                  {x.times.map((t, i) => (
                    <tr key={`${t.event}-${t.unitId}-${i}`}>
                      <td><button type="button" className="da-mark" onClick={() => (src ? seek(t.offsetSeconds) : loadAudio())}>{t.clockTime ? t.clockTime.replace("T", " ") : clock(t.offsetSeconds)}</button></td>
                      <td>{EVENT_LABELS[t.event] || t.event}</td>
                      <td>{t.unitId || ""}</td>
                      <td className="occupancy-muted">{t.quote ? `“${t.quote}”` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {(x.events || []).length ? (
            <ul className="da-events">
              {x.events.map((e, i) => <li key={i}><button type="button" className="da-mark" onClick={() => (src ? seek(e.offsetSeconds) : loadAudio())}>{e.clockTime ? e.clockTime.slice(11) : clock(e.offsetSeconds)}</button> {e.description}</li>)}
            </ul>
          ) : null}
          {!r.recordedAt ? <p className="occupancy-muted">Add when the recording starts to turn these into clock times.</p> : null}
          {(x.uncertain || []).length ? (
            <div className="da-uncertain"><strong>Not sure about:</strong><ul>{x.uncertain.map((u, i) => <li key={i}>{u}</li>)}</ul></div>
          ) : null}
        </div>
      ) : null}

      {segments.length ? (
        <div className="da-transcript">
          <h3>Transcript {r.transcript?.truncated ? <small className="occupancy-muted">(long recording: word timings kept for the first part)</small> : null}</h3>
          <ol>
            {segments.map((s, i) => (
              <li key={i}>
                <button type="button" className="da-mark" onClick={() => (src ? seek(s.start) : loadAudio())}>{clock(s.start)}</button>
                <span className={Number(s.confidence) > 0 && Number(s.confidence) < 0.6 ? "da-unsure" : ""}>{s.text}</span>
              </li>
            ))}
          </ol>
          <p className="occupancy-muted">Lighter text was hard to make out. Click a time to play from there.</p>
        </div>
      ) : r.transcript?.text ? <p className="da-transcript">{r.transcript.text}</p> : null}
    </section>
  );
}
