/**
 * Drawing on a signature canvas with a mouse, finger or stylus (pointer events), shared by the RMS signature box
 * and the FORGE FIELD signing sheet. The ink is kept as strokes (src/lib/pcr/signatureInk.js), so the pad can undo
 * the last stroke and redraw itself when the screen rotates or the box goes full screen. Only one pointer draws at
 * a time (a second finger or a resting hand doesn't add marks), and once a stylus is used, touches are ignored.
 * The saved image is always a 600×200 PNG on white with the ink centered, whatever the drawing area's shape, so it
 * stays small and prints clearly.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  SIGNATURE_OUT_HEIGHT,
  SIGNATURE_OUT_WIDTH,
  looksLikeSignature,
  outputLineWidth,
  outputTransform,
  strokesForArea,
} from "../../lib/pcr/signatureInk.js";

const INK = "#111";
const PEN_WIDTH = 2.6;

function drawStrokes(g, strokes, lineWidth) {
  g.lineCap = "round";
  g.lineJoin = "round";
  g.strokeStyle = INK;
  g.fillStyle = INK;
  g.lineWidth = lineWidth;
  for (const stroke of strokes) {
    if (!stroke.length) continue;
    if (stroke.length === 1) {
      g.beginPath();
      g.arc(stroke[0].x, stroke[0].y, lineWidth / 2, 0, Math.PI * 2);
      g.fill();
      continue;
    }
    // A smooth curve through the midpoints, so fast strokes don't look jagged.
    g.beginPath();
    g.moveTo(stroke[0].x, stroke[0].y);
    for (let i = 1; i < stroke.length - 1; i += 1) {
      g.quadraticCurveTo(stroke[i].x, stroke[i].y, (stroke[i].x + stroke[i + 1].x) / 2, (stroke[i].y + stroke[i + 1].y) / 2);
    }
    const end = stroke[stroke.length - 1];
    g.lineTo(end.x, end.y);
    g.stroke();
  }
}

export function useSignatureCanvas() {
  const canvasRef = useRef(null);
  const strokes = useRef([]);
  const active = useRef(null); // { id, stroke } while a pointer is drawing
  const sawPen = useRef(false);
  const size = useRef({ width: 0, height: 0 });
  const [ink, setInk] = useState({ strokes: 0, enough: false });

  const report = useCallback(() => {
    setInk({ strokes: strokes.current.length, enough: looksLikeSignature(strokes.current) });
  }, []);

  /** The 2d context, scaled so drawing is in CSS px. */
  const context = useCallback(() => {
    const canvas = canvasRef.current;
    const g = canvas.getContext("2d");
    const ratio = canvas.width / Math.max(1, size.current.width);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    return g;
  }, []);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const g = canvas.getContext("2d");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    drawStrokes(context(), strokes.current, PEN_WIDTH);
  }, [context]);

  /** Match the canvas to its size on screen (sharp on high-density screens) and keep the ink in view. */
  const fit = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    if (!active.current) strokes.current = strokesForArea(strokes.current, size.current, { width, height });
    size.current = { width, height };
    redraw();
  }, [redraw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    fit();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", fit);
      return () => window.removeEventListener("resize", fit);
    }
    const observer = new ResizeObserver(() => fit());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [fit]);

  const point = (event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const finish = (event) => {
    if (!active.current || active.current.id !== event.pointerId) return;
    active.current = null;
    redraw(); // the smoothed version of what was just drawn
    report();
  };

  const handlers = {
    onPointerDown: (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (active.current) return; // one pointer at a time: a second finger or a resting hand doesn't draw
      if (event.pointerType === "pen") sawPen.current = true;
      else if (event.pointerType === "touch" && sawPen.current) return; // a palm while signing with a stylus
      event.preventDefault();
      canvasRef.current.setPointerCapture?.(event.pointerId);
      const p = point(event);
      const stroke = [p];
      strokes.current = [...strokes.current, stroke];
      active.current = { id: event.pointerId, stroke };
      const g = context();
      g.fillStyle = INK;
      g.beginPath();
      g.arc(p.x, p.y, PEN_WIDTH / 2, 0, Math.PI * 2);
      g.fill();
      setInk((current) => ({ ...current, strokes: strokes.current.length }));
    },
    onPointerMove: (event) => {
      const drawing = active.current;
      if (!drawing || drawing.id !== event.pointerId) return;
      event.preventDefault();
      const coalesced = event.nativeEvent?.getCoalescedEvents?.() ?? [];
      const g = context();
      g.lineCap = "round";
      g.lineJoin = "round";
      g.strokeStyle = INK;
      g.lineWidth = PEN_WIDTH;
      for (const e of coalesced.length ? coalesced : [event]) {
        const p = point(e);
        const last = drawing.stroke[drawing.stroke.length - 1];
        if (Math.abs(p.x - last.x) < 0.5 && Math.abs(p.y - last.y) < 0.5) continue;
        drawing.stroke.push(p);
        g.beginPath();
        g.moveTo(last.x, last.y);
        g.lineTo(p.x, p.y);
        g.stroke();
      }
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onLostPointerCapture: finish,
  };

  const undo = useCallback(() => {
    if (active.current) return;
    strokes.current = strokes.current.slice(0, -1);
    redraw();
    report();
  }, [redraw, report]);

  const clear = useCallback(() => {
    active.current = null;
    strokes.current = [];
    redraw();
    report();
  }, [redraw, report]);

  /** The drawing as a PNG data: URL (600×200, white background, ink centered). */
  const toDataUrl = useCallback(() => {
    const out = document.createElement("canvas");
    out.width = SIGNATURE_OUT_WIDTH;
    out.height = SIGNATURE_OUT_HEIGHT;
    const g = out.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, SIGNATURE_OUT_WIDTH, SIGNATURE_OUT_HEIGHT);
    const transform = outputTransform(strokes.current);
    if (transform) {
      g.setTransform(transform.scale, 0, 0, transform.scale, transform.dx, transform.dy);
      drawStrokes(g, strokes.current, outputLineWidth(transform.scale) / transform.scale);
    }
    return out.toDataURL("image/png");
  }, []);

  return {
    canvasRef,
    handlers,
    /** No ink at all. */
    empty: ink.strokes === 0,
    /** Enough ink to save (more than a stray tap). */
    ready: ink.enough,
    undo,
    clear,
    toDataUrl,
    resize: fit,
  };
}
