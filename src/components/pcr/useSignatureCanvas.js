/**
 * Drawing on a signature canvas with a mouse, finger or stylus (pointer events), shared by the RMS signature box
 * and the FORGE FIELD signature pad. The saved image is always a 600×200 PNG on white, whatever the screen size,
 * so it stays small and prints clearly.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const OUT_WIDTH = 600;
const OUT_HEIGHT = 200;

export function useSignatureCanvas() {
  const canvasRef = useRef(null);
  const last = useRef(null);
  const [empty, setEmpty] = useState(true);

  const setup = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = window.devicePixelRatio || 1;
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    const g = canvas.getContext("2d");
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.lineCap = "round";
    g.lineJoin = "round";
    g.lineWidth = 2.5;
    g.strokeStyle = "#111";
    g.fillStyle = "#111";
    setEmpty(true);
  }, []);

  useEffect(() => {
    setup();
  }, [setup]);

  const point = (event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const handlers = {
    onPointerDown: (event) => {
      event.preventDefault();
      canvasRef.current.setPointerCapture?.(event.pointerId);
      last.current = point(event);
      const g = canvasRef.current.getContext("2d");
      g.beginPath();
      g.arc(last.current.x, last.current.y, 1.2, 0, Math.PI * 2);
      g.fill();
      setEmpty(false);
    },
    onPointerMove: (event) => {
      if (!last.current) return;
      event.preventDefault();
      const p = point(event);
      const g = canvasRef.current.getContext("2d");
      g.beginPath();
      g.moveTo(last.current.x, last.current.y);
      g.lineTo(p.x, p.y);
      g.stroke();
      last.current = p;
    },
    onPointerUp: () => {
      last.current = null;
    },
    onPointerCancel: () => {
      last.current = null;
    },
  };

  const clear = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    setEmpty(true);
  }, []);

  /** The drawing as a PNG data: URL (600×200, white background). */
  const toDataUrl = useCallback(() => {
    const out = document.createElement("canvas");
    out.width = OUT_WIDTH;
    out.height = OUT_HEIGHT;
    const g = out.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, OUT_WIDTH, OUT_HEIGHT);
    g.drawImage(canvasRef.current, 0, 0, OUT_WIDTH, OUT_HEIGHT);
    return out.toDataURL("image/png");
  }, []);

  return { canvasRef, empty, handlers, clear, toDataUrl, resize: setup };
}
