/**
 * Draws the incident summary video on a canvas, plays it with the browser's speech synthesis
 * and records it to WebM (canvas captureStream + MediaRecorder). Nothing leaves the browser:
 * there is no video service. The map uses the same Esri street tiles as the app's other maps,
 * loaded with CORS so the canvas can still be recorded; without coordinates (or if the tiles
 * don't load) a locator card is drawn instead.
 */
import { clockLabel, incidentTimeAt, offsetLabel, sceneAt, tilesAround, unitState, wrapText } from "./videoTimeline.js";

export const VIDEO_W = 1280;
export const VIDEO_H = 720;
const MAP_W = 760;
const TILE_URL = (t) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${t.z}/${t.y}/${t.x}`;
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const COLORS = {
  bg: "#0f1720",
  panel: "#16202b",
  text: "#f1f5f9",
  muted: "#a3b1c2",
  accent: "#e76624",
  dispatched: "#7b8794",
  enroute: "#d28e05",
  onScene: "#338ced",
  cleared: "#4b5563",
};

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("tile"));
    img.src = url;
  });
}

/** The street map around the incident as an offscreen canvas, or null (no coordinates, tiles blocked or not CORS-clean). */
export async function loadMapBackdrop(plan, zoom = 16) {
  const loc = plan?.location;
  if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lng) || typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = MAP_W;
  canvas.height = VIDEO_H;
  const ctx = canvas.getContext("2d");
  try {
    const tiles = tilesAround(loc.lat, loc.lng, zoom, MAP_W, VIDEO_H);
    const images = await Promise.all(tiles.map((t) => loadImage(TILE_URL(t))));
    images.forEach((img, i) => ctx.drawImage(img, tiles[i].dx, tiles[i].dy, 256, 256));
    ctx.getImageData(0, 0, 1, 1); // throws if a tile tainted the canvas (it then can't be recorded)
    return canvas;
  } catch {
    return null;
  }
}

function font(size, weight = 400) {
  return `${weight} ${size}px ${FONT}`;
}

function drawLocatorCard(ctx, plan) {
  const g = ctx.createLinearGradient(0, 0, MAP_W, VIDEO_H);
  g.addColorStop(0, "#1d2b3a");
  g.addColorStop(1, "#0f1720");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, MAP_W, VIDEO_H);
  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= MAP_W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, VIDEO_H); ctx.stroke(); }
  for (let y = 0; y <= VIDEO_H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(MAP_W, y); ctx.stroke(); }
  ctx.fillStyle = COLORS.muted;
  ctx.font = font(22, 600);
  ctx.textAlign = "center";
  ctx.fillText(plan.locationLabel || "Location not recorded", MAP_W / 2, 330);
  ctx.textAlign = "left";
}

function drawPin(ctx, x, y, pulse) {
  ctx.beginPath();
  ctx.arc(x, y, 14 + pulse * 26, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(231,102,36,${0.35 * (1 - pulse)})`;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 11, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.accent;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
}

function drawHeader(ctx, plan) {
  ctx.fillStyle = "rgba(15,23,32,0.82)";
  ctx.fillRect(0, 0, MAP_W, 92);
  ctx.fillStyle = COLORS.text;
  ctx.font = font(26, 700);
  ctx.fillText((plan.incidentType || "Incident").slice(0, 52), 28, 42);
  ctx.fillStyle = COLORS.muted;
  ctx.font = font(18);
  const when = [plan.dateLabel, plan.timeLabel].filter(Boolean).join(" ");
  ctx.fillText([when, plan.locationLabel].filter(Boolean).join("  ·  ").slice(0, 80), 28, 72);
}

function drawScenePanel(ctx, plan, current) {
  const x = MAP_W;
  ctx.fillStyle = COLORS.panel;
  ctx.fillRect(x, 0, VIDEO_W - MAP_W, 480);
  const scene = current.scene;
  if (!scene) return;
  const pad = x + 32;
  const width = VIDEO_W - MAP_W - 64;
  ctx.fillStyle = COLORS.accent;
  ctx.font = font(16, 700);
  ctx.fillText(`SCENE ${current.index + 1} OF ${plan.scenes.length}`, pad, 48);
  ctx.fillStyle = COLORS.text;
  ctx.font = font(34, 700);
  const titleLines = wrapText(scene.title, width, (s) => ctx.measureText(s).width, 2);
  titleLines.forEach((line, i) => ctx.fillText(line, pad, 92 + i * 40));
  let y = 92 + titleLines.length * 40 + 18;
  ctx.font = font(21);
  for (const [i, fact] of (scene.keyFacts || []).entries()) {
    const shown = Math.min(1, Math.max(0, current.elapsed - 0.6 - i * 0.7) / 0.5);
    if (shown <= 0) continue;
    ctx.globalAlpha = shown;
    ctx.fillStyle = COLORS.accent;
    ctx.fillRect(pad, y - 14, 6, 6);
    ctx.fillStyle = COLORS.text;
    const lines = wrapText(fact, width - 22, (s) => ctx.measureText(s).width, 2);
    lines.forEach((line, j) => ctx.fillText(line, pad + 20, y + j * 27));
    y += lines.length * 27 + 12;
    ctx.globalAlpha = 1;
  }
  if (plan.facts?.length && y < 400) {
    ctx.fillStyle = COLORS.muted;
    ctx.font = font(16);
    const line = plan.facts.map((f) => `${f.label}: ${f.value}`).join("   ");
    wrapText(line, width, (s) => ctx.measureText(s).width, 2).forEach((l, i) => ctx.fillText(l, pad, 440 + i * 22));
  }
}

function drawTimeline(ctx, plan, incidentSeconds) {
  const top = 480;
  const height = 160;
  ctx.fillStyle = "rgba(15,23,32,0.9)";
  ctx.fillRect(0, top, VIDEO_W, height);
  const units = plan.units || [];
  const left = 190;
  const right = VIDEO_W - 40;
  const span = Math.max(60, plan.spanSeconds || 60);
  const xAt = (s) => left + (Math.min(span, Math.max(0, s)) / span) * (right - left);
  ctx.font = font(14, 600);
  ctx.fillStyle = COLORS.muted;
  ctx.fillText("UNITS", 24, top + 22);
  // Legend
  [["En route", COLORS.enroute], ["On scene", COLORS.onScene]].forEach(([label, color], i) => {
    const lx = right - 220 + i * 110;
    ctx.fillStyle = color;
    ctx.fillRect(lx, top + 12, 14, 10);
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(label, lx + 20, top + 22);
  });
  if (!units.length) {
    ctx.fillStyle = COLORS.muted;
    ctx.font = font(16);
    ctx.fillText("No unit times on the report.", left, top + 80);
    return;
  }
  const rowsTop = top + 34;
  const rowH = Math.max(7, Math.min(22, (height - 44) / units.length));
  units.forEach((u, i) => {
    const y = rowsTop + i * rowH;
    const state = unitState(u, incidentSeconds);
    ctx.fillStyle = state ? COLORS.text : COLORS.muted;
    ctx.font = font(Math.min(14, rowH - 2), 600);
    if (rowH >= 10) ctx.fillText(u.unit.slice(0, 18), 24, y + rowH - 5);
    const seg = (from, to, color) => {
      if (from === null || from === undefined) return;
      const end = to === null || to === undefined ? span : to;
      const visibleEnd = Math.min(end, incidentSeconds);
      if (visibleEnd <= from) return;
      ctx.fillStyle = color;
      ctx.fillRect(xAt(from), y + 3, Math.max(2, xAt(visibleEnd) - xAt(from)), rowH - 6);
    };
    seg(u.dispatched, u.enroute ?? u.arrived, COLORS.dispatched);
    seg(u.enroute, u.arrived, COLORS.enroute);
    seg(u.arrived, u.cleared, COLORS.onScene);
  });
  const px = xAt(incidentSeconds);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px, top + 30);
  ctx.lineTo(px, top + height - 6);
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = font(13, 700);
  ctx.textAlign = px > right - 60 ? "right" : "left";
  ctx.fillText(offsetLabel(incidentSeconds), px + (px > right - 60 ? -6 : 6), top + 42);
  ctx.textAlign = "left";
}

function drawCaption(ctx, scene, t, total) {
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 640, VIDEO_W, 80);
  if (scene?.caption) {
    ctx.fillStyle = "#ffffff";
    ctx.font = font(26, 600);
    ctx.textAlign = "center";
    const lines = wrapText(scene.caption, VIDEO_W - 160, (s) => ctx.measureText(s).width, 2);
    lines.forEach((line, i) => ctx.fillText(line, VIDEO_W / 2, (lines.length === 1 ? 690 : 674) + i * 32));
    ctx.textAlign = "left";
  }
  ctx.fillStyle = COLORS.muted;
  ctx.font = font(13);
  ctx.fillText(`${clockLabel(t)} / ${clockLabel(total)}`, VIDEO_W - 110, 712);
  ctx.fillText("AI-drafted script, reviewed by the department", 16, 712);
}

/** Draw the frame at video time `t` seconds. */
export function drawFrame(ctx, plan, t, backdrop) {
  const current = sceneAt(plan, t);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, VIDEO_W, VIDEO_H);
  if (backdrop) {
    // Slow push-in over the whole video.
    const zoom = 1 + 0.08 * Math.min(1, t / Math.max(1, plan.totalSeconds));
    const w = MAP_W * zoom;
    const h = VIDEO_H * zoom;
    ctx.drawImage(backdrop, (MAP_W - w) / 2, (VIDEO_H - h) / 2 - 80 * (zoom - 1), w, h);
    ctx.fillStyle = "rgba(15,23,32,0.25)";
    ctx.fillRect(0, 0, MAP_W, VIDEO_H);
  } else {
    drawLocatorCard(ctx, plan);
  }
  drawPin(ctx, MAP_W / 2, backdrop ? VIDEO_H / 2 - 80 * 0.08 * Math.min(1, t / Math.max(1, plan.totalSeconds)) : 270, (t % 1.6) / 1.6);
  drawHeader(ctx, plan);
  drawScenePanel(ctx, plan, current);
  drawTimeline(ctx, plan, incidentTimeAt(plan, t));
  drawCaption(ctx, current.scene, t, plan.totalSeconds);
  if (backdrop) {
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.font = font(11);
    ctx.fillText("Map: Esri", 12, 470);
  }
}

// ---------------------------------------------------------------- playback

export function speechAvailable() {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
}

function speak(text, voice) {
  if (!speechAvailable() || !text) return;
  window.speechSynthesis.cancel();
  const u = new window.SpeechSynthesisUtterance(text);
  u.rate = 1;
  if (voice) u.voice = voice;
  window.speechSynthesis.speak(u);
}

/** An English voice, preferring a natural/enhanced one. */
export function pickVoice() {
  if (!speechAvailable()) return null;
  const voices = window.speechSynthesis.getVoices().filter((v) => /^en(-|_|$)/i.test(v.lang));
  return voices.find((v) => /natural|enhanced|premium/i.test(v.name)) || voices.find((v) => v.default) || voices[0] || null;
}

/**
 * A player for a scene plan on `canvas`. onTick(t) after each frame; onEnd() at the end.
 * narrate: speak each scene's narration as it starts.
 */
export function createPlayer({ canvas, plan, backdrop, onTick = () => {}, onEnd = () => {} }) {
  const ctx = canvas.getContext("2d");
  let t = 0;
  let playing = false;
  let narrate = true;
  let frame = 0;
  let startedAt = 0;
  let sceneIndex = -1;
  const voice = pickVoice();

  function render() {
    drawFrame(ctx, plan, t, backdrop);
    onTick(t);
  }

  function loop(now) {
    if (!playing) return;
    t = Math.min(plan.totalSeconds, (now - startedAt) / 1000);
    const { index, scene } = sceneAt(plan, t);
    if (index !== sceneIndex) {
      sceneIndex = index;
      if (narrate && scene) speak(scene.narration, voice);
    }
    render();
    if (t >= plan.totalSeconds) {
      playing = false;
      onEnd();
      return;
    }
    frame = requestAnimationFrame(loop);
  }

  return {
    play({ from = t >= plan.totalSeconds ? 0 : t, withNarration = true } = {}) {
      narrate = withNarration;
      t = from;
      sceneIndex = -1;
      playing = true;
      startedAt = performance.now() - from * 1000;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(loop);
    },
    pause() {
      playing = false;
      cancelAnimationFrame(frame);
      if (speechAvailable()) window.speechSynthesis.cancel();
    },
    seek(seconds) {
      t = Math.max(0, Math.min(plan.totalSeconds, seconds));
      if (playing) this.play({ from: t, withNarration: narrate });
      else render();
    },
    render,
    get playing() { return playing; },
    get time() { return t; },
    destroy() {
      playing = false;
      cancelAnimationFrame(frame);
      if (speechAvailable()) window.speechSynthesis.cancel();
    },
  };
}

/**
 * Ask to share this tab's audio so the spoken narration can go into the recording. Browsers
 * can't record speech synthesis directly; tab capture is the only way, and only some
 * browsers (Chromium) offer it. Returns an audio MediaStreamTrack or null.
 */
export async function requestTabAudio() {
  if (!navigator.mediaDevices?.getDisplayMedia) return null;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, preferCurrentTab: true, selfBrowserSurface: "include", systemAudio: "include" });
    stream.getVideoTracks().forEach((track) => track.stop());
    return stream.getAudioTracks()[0] || null;
  } catch {
    return null;
  }
}

/**
 * Record one full play-through to a WebM Blob. `player.play` drives the canvas; the canvas
 * stream (30 fps) plus an optional audio track go into MediaRecorder.
 */
export function recordPlayThrough({ canvas, player, plan, mimeType, audioTrack = null, withNarration = true, onEnd }) {
  return new Promise((resolve, reject) => {
    const stream = canvas.captureStream(30);
    if (audioTrack) stream.addTrack(audioTrack);
    let recorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 });
    } catch (error) {
      reject(error);
      return;
    }
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      resolve(new Blob(chunks, { type: mimeType.split(";")[0] || "video/webm" }));
    };
    recorder.onerror = (e) => reject(e.error || new Error("Recording failed."));
    recorder.start(1000);
    player.play({ from: 0, withNarration });
    const check = setInterval(() => {
      if (!player.playing) {
        clearInterval(check);
        setTimeout(() => { if (recorder.state !== "inactive") recorder.stop(); onEnd?.(); }, 400);
      }
    }, 200);
    // Safety stop well after the planned end.
    setTimeout(() => { clearInterval(check); if (recorder.state !== "inactive") recorder.stop(); }, (plan.totalSeconds + 15) * 1000);
  });
}
