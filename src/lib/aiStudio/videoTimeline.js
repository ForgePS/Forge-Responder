/**
 * Timing and layout for the incident summary video (pure; unit tested in
 * tests/unit/aiStudioBrowser.test.mjs). The scene plan comes from the server
 * (functions/lib/parity/aiStudio/video.js buildScenePlan).
 */

/** The scene playing at `t` seconds: { index, scene, elapsed, progress } (the last scene once past the end). */
export function sceneAt(plan, t) {
  const scenes = plan?.scenes || [];
  if (!scenes.length) return { index: -1, scene: null, elapsed: 0, progress: 0 };
  let index = scenes.findIndex((s) => t >= s.startSeconds && t < s.startSeconds + s.durationSeconds);
  if (index < 0) index = t < 0 ? 0 : scenes.length - 1;
  const scene = scenes[index];
  const elapsed = Math.max(0, Math.min(scene.durationSeconds, t - scene.startSeconds));
  return { index, scene, elapsed, progress: scene.durationSeconds ? elapsed / scene.durationSeconds : 1 };
}

/**
 * Where the incident-timeline playhead is at video time `t`: it moves from this scene's point
 * on the incident (timelineSeconds) toward the next scene's point while the scene plays.
 */
export function incidentTimeAt(plan, t) {
  const { index, scene, progress } = sceneAt(plan, t);
  if (!scene) return 0;
  const next = plan.scenes[index + 1];
  const from = scene.timelineSeconds || 0;
  const to = next ? next.timelineSeconds || 0 : from;
  return Math.round(from + (Math.max(from, to) - from) * progress);
}

/** A unit's state at incident second `s`. */
export function unitState(unit, s) {
  if (unit.cleared !== null && unit.cleared !== undefined && s >= unit.cleared) return "cleared";
  if (unit.arrived !== null && unit.arrived !== undefined && s >= unit.arrived) return "on scene";
  if (unit.enroute !== null && unit.enroute !== undefined && s >= unit.enroute) return "en route";
  if (unit.dispatched !== null && unit.dispatched !== undefined && s >= unit.dispatched) return "dispatched";
  return "";
}

/** Seconds from dispatch as "+mm:ss" (or "+h:mm:ss"). */
export function offsetLabel(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0");
  return `+${h ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
}

/** Video time as "m:ss". */
export function clockLabel(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Break text into lines no wider than `maxWidth` using `measure(text) -> width`; at most `maxLines` (last one ends with "…"). */
export function wrapText(text, maxWidth, measure, maxLines = 3) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last && measure(`${last}…`) > maxWidth) last = last.split(" ").slice(0, -1).join(" ");
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

/** Web-Mercator tile coordinates (fractional) of a point at `zoom`. */
export function lngLatToTile(lat, lng, zoom) {
  const n = 2 ** zoom;
  const x = ((lng + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return { x, y };
}

/**
 * The tiles that cover a `width` x `height` area centered on the point: [{ x, y, z, dx, dy }]
 * where dx/dy are canvas offsets of each tile's top-left corner.
 */
export function tilesAround(lat, lng, zoom, width, height, tileSize = 256) {
  const { x, y } = lngLatToTile(lat, lng, zoom);
  const cx = x * tileSize;
  const cy = y * tileSize;
  const left = cx - width / 2;
  const top = cy - height / 2;
  const n = 2 ** zoom;
  const tiles = [];
  for (let tx = Math.floor(left / tileSize); tx <= Math.floor((left + width) / tileSize); tx += 1) {
    for (let ty = Math.floor(top / tileSize); ty <= Math.floor((top + height) / tileSize); ty += 1) {
      if (ty < 0 || ty >= n) continue;
      tiles.push({ x: ((tx % n) + n) % n, y: ty, z: zoom, dx: Math.round(tx * tileSize - left), dy: Math.round(ty * tileSize - top) });
    }
  }
  return tiles;
}

/** The first WebM type this browser can record, or "" (pass MediaRecorder.isTypeSupported). */
export function pickRecordingType(isSupported) {
  const types = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  return types.find((t) => {
    try { return isSupported(t); } catch { return false; }
  }) || "";
}

/** A safe download name, e.g. "incident-26-001234-summary.webm". */
export function videoFileName(plan, ext = "webm") {
  const base = String(plan?.reportNumber || plan?.dateLabel || "incident").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "incident";
  return `incident-${base}-summary.${ext}`;
}
