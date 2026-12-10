/**
 * Voice-to-text for narratives and notes: the browser's own speech recognition
 * (Chrome, Edge and Safari on desktop, iPad and phones). Speech is recognized by the
 * browser's provider; nothing is sent to FORGE until the text is saved with the record.
 *
 *   <DictationButton onText={(chunk) => setNarrative((v) => joinDictation(v, chunk))} />
 *
 * onText receives each finished phrase. onInterim (optional) receives the phrase in
 * progress, for showing it greyed out. The button hides itself where the browser has
 * no speech recognition, unless `showUnsupported` is set.
 */
import { useEffect, useRef, useState } from "react";
import { Mic, MicOff } from "lucide-react";

function recognitionClass() {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function dictationSupported() {
  return Boolean(recognitionClass());
}

/** Append a dictated phrase to existing text with sensible spacing and a capital letter. */
export function joinDictation(existing = "", chunk = "") {
  const next = String(chunk || "").trim();
  if (!next) return existing || "";
  const base = String(existing || "");
  const capital = next.charAt(0).toUpperCase() + next.slice(1);
  if (!base.trim()) return capital;
  const endsSentence = /[.!?]\s*$/.test(base);
  const sep = /\s$/.test(base) ? "" : " ";
  return `${base}${sep}${endsSentence ? capital : next}`;
}

export default function DictationButton({
  onText,
  onInterim,
  disabled = false,
  lang = "en-US",
  label = "Dictate",
  className = "",
  showUnsupported = false,
}) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const recognitionRef = useRef(null);
  const onTextRef = useRef(onText);
  const onInterimRef = useRef(onInterim);
  onTextRef.current = onText;
  onInterimRef.current = onInterim;

  useEffect(() => () => recognitionRef.current?.abort?.(), []);

  const Recognition = recognitionClass();
  if (!Recognition && !showUnsupported) return null;

  const stop = () => {
    recognitionRef.current?.stop?.();
  };

  const start = () => {
    if (!Recognition) {
      setError("Voice dictation isn't available in this browser.");
      return;
    }
    setError("");
    const recognition = new Recognition();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = Boolean(onInterimRef.current);
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const phrase = result[0]?.transcript || "";
        if (result.isFinal) onTextRef.current?.(phrase.trim());
        else interim += phrase;
      }
      onInterimRef.current?.(interim.trim());
    };
    recognition.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        setError("Allow microphone access to dictate.");
      } else if (event.error !== "no-speech" && event.error !== "aborted") {
        setError("Dictation stopped. Try again.");
      }
    };
    recognition.onend = () => {
      setListening(false);
      onInterimRef.current?.("");
      recognitionRef.current = null;
    };
    recognitionRef.current = recognition;
    recognition.start();
    setListening(true);
  };

  return (
    <span className={`dictation-control ${className}`.trim()}>
      <button
        type="button"
        className={`secondary-button dictation-button${listening ? " is-listening" : ""}`}
        onClick={listening ? stop : start}
        disabled={disabled}
        aria-pressed={listening}
        title={listening ? "Stop dictating" : "Dictate with your voice"}
      >
        {listening ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
        <span>{listening ? "Stop" : label}</span>
      </button>
      {error && <span className="dictation-error" role="alert">{error}</span>}
    </span>
  );
}
