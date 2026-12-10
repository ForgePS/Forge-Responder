import { useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, Download, Film, Pause, Play, RotateCcw, Search, Sparkles, Video } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import { Badge, Panel } from "../components/shell/ui.jsx";
import { callableErrorMessage } from "../lib/parity/callable.js";
import { videoReports, videoSave, videoScript, watchVideos } from "../lib/aiStudio/api.js";
import { clockLabel, pickRecordingType, videoFileName } from "../lib/aiStudio/videoTimeline.js";
import {
  VIDEO_H, VIDEO_W, createPlayer, loadMapBackdrop, recordPlayThrough, requestTabAudio, speechAvailable,
} from "../lib/aiStudio/videoRenderer.js";
import "../styles/aiStudio.css";

function ScriptEditor({ script, onChange, disabled }) {
  const setScene = (key, patch) => onChange({ ...script, scenes: script.scenes.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  return (
    <fieldset disabled={disabled} className="upload-form" style={{ border: 0, padding: 0, margin: 0 }}>
      <label className="rms-field"><span>Title</span><input value={script.title} onChange={(e) => onChange({ ...script, title: e.target.value })} /></label>
      {script.scenes.map((s, i) => (
        <div key={s.key} className="ais-scene-edit">
          <div className="ais-form-grid">
            <label className="rms-field"><span>Scene {i + 1} title</span><input value={s.title} onChange={(e) => setScene(s.key, { title: e.target.value })} /></label>
            <label className="rms-field"><span>Caption (on screen)</span><input value={s.caption} maxLength={120} onChange={(e) => setScene(s.key, { caption: e.target.value })} /></label>
            <label className="rms-field wide"><span>Narration (spoken)</span><textarea rows={3} value={s.narration} onChange={(e) => setScene(s.key, { narration: e.target.value })} /></label>
            <label className="rms-field wide"><span>Key facts (one per line, up to 4)</span>
              <textarea rows={2} value={(s.keyFacts || []).join("\n")} onChange={(e) => setScene(s.key, { keyFacts: e.target.value.split("\n").slice(0, 4) })} />
            </label>
          </div>
        </div>
      ))}
    </fieldset>
  );
}

function VideoStage({ video }) {
  const canvasRef = useRef(null);
  const playerRef = useRef(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [narrate, setNarrate] = useState(speechAvailable());
  const [mapState, setMapState] = useState("loading");
  const [recording, setRecording] = useState(false);
  const [withAudio, setWithAudio] = useState(false);
  const [download, setDownload] = useState(null);
  const [error, setError] = useState("");
  const plan = video.scenePlan;
  const mimeType = useMemo(() => (typeof MediaRecorder === "undefined" ? "" : pickRecordingType((t) => MediaRecorder.isTypeSupported(t))), []);
  const canRecord = Boolean(mimeType) && typeof HTMLCanvasElement !== "undefined" && "captureStream" in HTMLCanvasElement.prototype;

  useEffect(() => {
    let active = true;
    setMapState("loading");
    loadMapBackdrop(plan).then((backdrop) => {
      if (!active || !canvasRef.current) return;
      setMapState(backdrop ? "map" : "card");
      playerRef.current?.destroy();
      playerRef.current = createPlayer({
        canvas: canvasRef.current,
        plan,
        backdrop,
        onTick: (t) => setTime(t),
        onEnd: () => setPlaying(false),
      });
      playerRef.current.render();
    });
    return () => { active = false; playerRef.current?.destroy(); playerRef.current = null; };
  }, [plan]);

  useEffect(() => () => { if (download) URL.revokeObjectURL(download.url); }, [download]);

  function toggle() {
    const p = playerRef.current;
    if (!p) return;
    if (p.playing) { p.pause(); setPlaying(false); } else { p.play({ withNarration: narrate }); setPlaying(true); }
  }

  async function record() {
    const p = playerRef.current;
    if (!p || !canRecord) return;
    setError("");
    setDownload(null);
    let audioTrack = null;
    if (withAudio) {
      audioTrack = await requestTabAudio();
      if (!audioTrack) setError("Tab audio wasn't shared, so the video will have captions but no sound.");
    }
    setRecording(true);
    setPlaying(true);
    try {
      const blob = await recordPlayThrough({ canvas: canvasRef.current, player: p, plan, mimeType, audioTrack, withNarration: narrate || Boolean(audioTrack) });
      setDownload({ url: URL.createObjectURL(blob), name: videoFileName(plan), size: blob.size });
    } catch (e) {
      setError(e?.message || "Recording failed in this browser.");
    } finally {
      setRecording(false);
      setPlaying(false);
    }
  }

  return (
    <div>
      <div className="ais-stage"><canvas ref={canvasRef} width={VIDEO_W} height={VIDEO_H} aria-label={`Incident summary video: ${video.script?.title || ""}`} /></div>
      <div className="ais-row" style={{ marginTop: 8 }}>
        <button type="button" className="primary-button" onClick={toggle} disabled={recording || !playerRef.current}>{playing ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Play</>}</button>
        <button type="button" className="secondary-button" disabled={recording} onClick={() => { playerRef.current?.pause(); setPlaying(false); playerRef.current?.seek(0); }}><RotateCcw size={14} /> Restart</button>
        <input type="range" min="0" max={plan.totalSeconds} step="0.5" value={time} disabled={recording} aria-label="Position"
          onChange={(e) => playerRef.current?.seek(Number(e.target.value))} style={{ flex: "1 1 200px" }} />
        <span className="ais-muted ais-small">{clockLabel(time)} / {clockLabel(plan.totalSeconds)}</span>
      </div>
      <div className="ais-row" style={{ marginTop: 6 }}>
        <label className="ais-small"><input type="checkbox" checked={narrate} disabled={!speechAvailable() || recording} onChange={(e) => setNarrate(e.target.checked)} /> Spoken narration{speechAvailable() ? "" : " (not available in this browser)"}</label>
        <span className="ais-muted ais-small">{mapState === "map" ? "Street map of the incident area." : mapState === "card" ? "No map: the report has no coordinates or the map didn't load." : "Loading map…"}</span>
      </div>
      <div className="ais-note" style={{ marginTop: 10 }}>
        <strong>Download as a video file</strong>
        {!canRecord ? <p className="ais-muted ais-small">This browser can&apos;t record video from the page. Use a current Chrome, Edge or Firefox.</p> : (
          <>
            <p className="ais-muted ais-small">Plays the video once and records it as WebM (about {clockLabel(plan.totalSeconds)}). Keep this tab open and in front while it records. Captions are always in the picture. Browsers can&apos;t record spoken narration directly; to include it, tick the box and share this tab with audio when asked (Chrome and Edge).</p>
            <div className="ais-row">
              <label className="ais-small"><input type="checkbox" checked={withAudio} disabled={recording} onChange={(e) => setWithAudio(e.target.checked)} /> Include narration audio</label>
              <button type="button" className="secondary-button" disabled={recording || !playerRef.current} onClick={record}><Video size={14} /> {recording ? "Recording…" : "Record video"}</button>
              {download ? <a className="primary-button" href={download.url} download={download.name}><Download size={14} /> Download ({Math.round(download.size / 1024 / 102.4) / 10} MB)</a> : null}
            </div>
          </>
        )}
        {error ? <p className="ais-small ais-worse">{error}</p> : null}
      </div>
    </div>
  );
}

/**
 * Incident summary videos: Claude writes a short narrated script from a NERIS report (no
 * names or patient details); the page plays it as an animated briefing with the browser's
 * speech synthesis and records it to WebM. Scripts and scene plans are stored; video files
 * are made and downloaded in the browser.
 */
export default function IncidentVideosPage() {
  const { departmentId } = useTenant();
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;
  const [videos, setVideos] = useState([]);
  const [reports, setReports] = useState(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [script, setScript] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!ready) return undefined;
    return watchVideos(departmentId, setVideos, () => setError("Videos couldn't be loaded. Check your access and try again."));
  }, [departmentId, ready]);

  useEffect(() => {
    if (!ready) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      videoReports(departmentId, search).then((r) => active && setReports(r.reports || [])).catch((e) => active && setError(callableErrorMessage(e, "NERIS reports couldn't be loaded.")));
    }, search ? 350 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [departmentId, ready, search]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 8000);
    return () => clearTimeout(timer);
  }, [message]);

  const selected = videos.find((v) => v.id === selectedId) || null;
  useEffect(() => { setScript(selected?.script ? JSON.parse(JSON.stringify(selected.script)) : null); }, [selected?.id, selected?.updatedAt]);

  async function run(label, fn, done) {
    setError("");
    setBusy(label);
    try {
      const result = await fn();
      if (done) setMessage(done);
      return result;
    } catch (e) {
      setError(callableErrorMessage(e, "That didn't work. Try again."));
      return null;
    } finally {
      setBusy("");
    }
  }

  async function makeScript(reportId) {
    const result = await run(`script:${reportId}`, () => videoScript(departmentId, reportId), "Script written. Read it and fix anything before you share the video.");
    if (result?.videoId) setSelectedId(result.videoId);
  }

  const cleanScript = () => ({ ...script, scenes: script.scenes.map((s) => ({ ...s, keyFacts: (s.keyFacts || []).map((f) => f.trim()).filter(Boolean) })) });

  return (
    <div className="module-page ais-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><Clapperboard size={22} /></span>
          <div>
            <h1>Incident Videos</h1>
            <p>A one-minute narrated briefing of an incident from its NERIS report, for training and crew awareness. No names or patient details.</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          {message ? <div className="df-success" role="status">{message}</div> : null}
          <div className="ais-grid-2" style={{ gridTemplateColumns: "minmax(220px, 320px) minmax(0, 1fr)" }}>
            <div>
              <Panel title="New video from a NERIS report" icon={Sparkles}>
                <label className="rms-field"><span><Search size={12} /> Find a report</span>
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Number, type, street or date" />
                </label>
                {reports === null ? <p className="ais-muted">Loading…</p> : !reports.length ? <p className="ais-muted">No NERIS reports found.</p> : (
                  <ul className="ais-list" style={{ marginTop: 8, maxHeight: 360, overflow: "auto" }}>
                    {reports.map((r) => (
                      <li key={r.id}>
                        <button type="button" className="ais-list-item" disabled={Boolean(busy)} onClick={() => makeScript(r.id)} title="Write a video script for this report">
                          <span>{r.type || "Incident"}<br /><span className="ais-muted ais-small">{[r.reportNumber, r.date, r.location].filter(Boolean).join(" · ")}</span></span>
                          {busy === `script:${r.id}` ? <span className="ais-small">Writing…</span> : <Sparkles size={14} />}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="ais-muted ais-small">The AI gets the report&apos;s facts with names, patient details and house numbers removed.</p>
              </Panel>
              <Panel title="Videos" icon={Film}>
                {!videos.length ? <p className="ais-muted">No videos yet.</p> : (
                  <ul className="ais-list">
                    {videos.map((v) => (
                      <li key={v.id}>
                        <button type="button" className="ais-list-item" aria-current={selected?.id === v.id} onClick={() => setSelectedId(v.id)}>
                          <span>{v.script?.title || v.incidentType}<br /><span className="ais-muted ais-small">{[v.reportNumber, v.incidentDate, v.createdByName].filter(Boolean).join(" · ")}</span></span>
                          <Badge tone={v.status === "reviewed" ? "success" : "info"}>{v.status === "reviewed" ? "Reviewed" : "Draft"}</Badge>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
            <Panel title={selected ? (selected.script?.title || "Video") : "Video"} icon={Clapperboard}>
              {!selected ? <p className="ais-muted">Pick a NERIS report to write a new video, or open one from the list.</p> : (
                <>
                  <VideoStage key={`${selected.id}-${selected.updatedAt}`} video={selected} />
                  <h3 style={{ marginTop: 18 }}>Script</h3>
                  <p className="ais-muted ais-small">
                    Written by AI ({selected.model}) {new Date(selected.createdAt).toLocaleString()} for {selected.createdByName}.
                    {selected.status === "reviewed" ? ` Reviewed by ${selected.reviewedByName}.` : " Not reviewed yet: check every line against the report before showing it."}
                  </p>
                  {selected.script?.missing?.length ? <div className="ais-warning ais-small"><strong>Not in the report:</strong> {selected.script.missing.join("; ")}</div> : null}
                  {script ? <ScriptEditor script={script} onChange={setScript} disabled={Boolean(busy)} /> : null}
                  <div className="ais-row end" style={{ marginTop: 10 }}>
                    <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => run("save", () => videoSave(departmentId, selected.id, cleanScript()), "Script saved.")}>Save script</button>
                    <button type="button" className="primary-button" disabled={Boolean(busy)} onClick={() => run("approve", () => videoSave(departmentId, selected.id, cleanScript(), true), "Script saved and marked reviewed.")}>Save and mark reviewed</button>
                  </div>
                  <details style={{ marginTop: 12 }}>
                    <summary className="ais-small">What the AI was given</summary>
                    <pre className="ais-note ais-small" style={{ whiteSpace: "pre-wrap", maxHeight: 300, overflow: "auto" }}>{JSON.stringify(selected.factsSent || {}, null, 2)}</pre>
                  </details>
                </>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
