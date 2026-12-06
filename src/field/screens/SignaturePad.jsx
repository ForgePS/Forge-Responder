/**
 * Signature capture in FORGE FIELD.
 *   - SigningSheet: a full-screen signing sheet (phones; a large centered panel on tablets) with a big drawing area
 *     that doesn't scroll the page, a line to sign on, Undo, Clear and Done, who is signing and when, and optionally
 *     the signer's printed name. Shared by the role cards (PcrSignatureCards) and the plain signature list.
 *   - SignaturePad (default): a plain NEMSIS signature row (eOther.SignatureGroup) on the form, saved as a 600×200
 *     PNG through setSignature (eOther.16–.19).
 * Works offline; the image is part of the encrypted report on the device.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Eraser, PenLine, RotateCcw, Smartphone, Trash2, X } from "lucide-react";
import { clearSignature, getValue, setSignature, signatureImage } from "../../lib/nemsis/pcrModel.js";
import { signatureCaption } from "../../lib/pcr/signatureInk.js";
import { useSignatureCanvas } from "../../components/pcr/useSignatureCanvas.js";
import { Confirm, cx } from "../ui.jsx";

export default function SignaturePad({ ctx, at }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const [drawing, setDrawing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const image = signatureImage(schema, pcr, at);
  const name = [getValue(schema, pcr, "eOther.21", at), getValue(schema, pcr, "eOther.20", at)].filter(Boolean).join(" ");
  const caption = image ? signatureCaption({ name, signedAt: getValue(schema, pcr, "eOther.19", at) }) : "";

  const save = (dataUrl) => {
    try {
      setPcr((current) => setSignature(schema, current, at, { dataUrl }));
      setDrawing(false);
      setError("");
    } catch {
      setError("That signature couldn't be saved. Clear the pad and sign again.");
    }
  };

  return (
    <div className="fa-sig">
      <span className="fa-sig-label">Signature</span>
      <SignatureTile image={image} caption={caption} label="Signature" readOnly={readOnly} onSign={() => setDrawing(true)} />
      {error ? <p className="fa-error-text" role="alert">{error}</p> : null}
      {image && !readOnly ? (
        <div className="fa-inline-actions">
          <button type="button" className="fa-btn fa-btn-secondary" onClick={() => setDrawing(true)}><PenLine size={18} /> Sign again</button>
          <button type="button" className="fa-btn fa-btn-ghost" onClick={() => setConfirmClear(true)}><Trash2 size={18} /> Remove</button>
        </div>
      ) : null}
      {drawing ? <SigningSheet title="Signature" signer={name} onCancel={() => setDrawing(false)} onSave={save} /> : null}
      <Confirm
        open={confirmClear}
        title="Remove this signature?"
        body="Who signed and the reason stay filled in. Set the signature status again if it wasn't signed."
        confirmLabel="Remove"
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          setPcr((current) => clearSignature(schema, current, at));
          setConfirmClear(false);
        }}
      />
    </div>
  );
}

/** The signature on the form: a big "Tap to sign" box, or the captured signature with who signed and when. */
export function SignatureTile({ image, caption, label, readOnly, onSign }) {
  if (readOnly && !image) return <p className="fa-hint">Not signed on this device.</p>;
  return (
    <div className="fa-sig-tile">
      <button
        type="button"
        className={cx("fa-sig-box", image && "has-image")}
        disabled={readOnly}
        aria-label={image ? `${label}: signed${caption ? `, ${caption}` : ""}. Tap to sign again` : `${label}: tap to sign`}
        onClick={onSign}
      >
        {image ? <img className="fa-sig-image" src={image} alt="" /> : <span><PenLine size={22} /> Tap to sign</span>}
      </button>
      {image && caption ? <p className="fa-sig-caption">{caption}</p> : null}
    </div>
  );
}

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])";

/**
 * title: what is being signed ("Patient signature"); signer: the printed name, if known; detail: what they sign for;
 * nameFields: { firstName, lastName, label } to type the signer's printed name here (staff, crew, witness,
 * representative), or null. onSave(dataUrl, { firstName, lastName }) when Done is pressed.
 */
export function SigningSheet({ title = "Signature", signer = "", detail = "", nameFields = null, onCancel, onSave }) {
  const pad = useSignatureCanvas();
  const titleId = useId();
  const sheetRef = useRef(null);
  const [firstName, setFirstName] = useState(nameFields?.firstName ?? "");
  const [lastName, setLastName] = useState(nameFields?.lastName ?? "");
  const [discarding, setDiscarding] = useState(false);
  const [now] = useState(() => new Date().toISOString());
  const printed = nameFields ? [firstName, lastName].map((s) => s.trim()).filter(Boolean).join(" ") : signer;

  // Escape asks before throwing away ink; kept in a ref so the key listener below is set up once.
  const requestCancel = () => {
    if (pad.empty) onCancel();
    else setDiscarding(true);
  };
  const requestCancelRef = useRef(requestCancel);
  useEffect(() => {
    requestCancelRef.current = requestCancel;
  });
  const keepRef = useRef(null);
  useEffect(() => {
    if (discarding) keepRef.current?.focus();
  }, [discarding]);

  // While signing: no page scrolling behind the sheet, Escape cancels, Tab stays in the sheet, and focus goes back
  // to where it was afterwards.
  useEffect(() => {
    const before = document.activeElement;
    document.body.classList.add("fa-noscroll");
    sheetRef.current?.focus();
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestCancelRef.current();
        return;
      }
      if (event.key !== "Tab" || !sheetRef.current) return;
      const items = [...sheetRef.current.querySelectorAll(FOCUSABLE)];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === sheetRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("fa-noscroll");
      before?.focus?.();
    };
  }, []);

  const done = () => onSave(pad.toDataUrl(), nameFields ? { firstName, lastName } : {});

  return (
    <div className="fa-signing-backdrop">
      <div ref={sheetRef} className="fa-signing" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="fa-signing-head">
          <div className="fa-signing-who">
            <h2 id={titleId}>{title}</h2>
            <p>{[printed, signatureCaption({ signedAt: now })].filter(Boolean).join(" · ")}</p>
            {detail ? <p className="fa-signing-detail">{detail}</p> : null}
          </div>
          <button type="button" className="fa-btn fa-btn-ghost fa-signing-close" onClick={requestCancel} aria-label="Cancel signing">
            <X size={22} />
          </button>
        </header>

        <p className="fa-signing-rotate"><Smartphone size={16} /> Turn the phone sideways for more room.</p>

        <div className={cx("fa-signing-pad", pad.empty && "is-empty")}>
          <canvas
            ref={pad.canvasRef}
            className="fa-signing-canvas"
            role="img"
            aria-label={`${title}: draw the signature here with a finger or stylus`}
            {...pad.handlers}
          />
          <div className="fa-signing-line" aria-hidden="true"><span>✕</span></div>
          {pad.empty ? <p className="fa-signing-placeholder" aria-hidden="true">Sign here</p> : null}
        </div>

        {nameFields ? (
          <div className="fa-signing-names">
            <label>
              <span>{nameFields.label ? `${nameFields.label} first name` : "First name"}</span>
              <input className="fa-input" value={firstName} autoComplete="off" onChange={(event) => setFirstName(event.target.value)} />
            </label>
            <label>
              <span>{nameFields.label ? `${nameFields.label} last name` : "Last name"}</span>
              <input className="fa-input" value={lastName} autoComplete="off" onChange={(event) => setLastName(event.target.value)} />
            </label>
          </div>
        ) : null}

        <p className="fa-signing-status" role="status" aria-live="polite">
          {!pad.empty && !pad.ready ? "That's only a mark. Sign the whole signature, then press Done." : ""}
        </p>

        {discarding ? (
          <div className="fa-signing-discard" role="group" aria-label="Discard this signature?">
            <span>Discard this signature?</span>
            <button ref={keepRef} type="button" className="fa-btn fa-btn-secondary" onClick={() => setDiscarding(false)}>Keep signing</button>
            <button type="button" className="fa-btn fa-btn-danger" onClick={onCancel}>Discard</button>
          </div>
        ) : (
          <footer className="fa-signing-actions">
            <button type="button" className="fa-btn fa-btn-ghost" onClick={pad.undo} disabled={pad.empty}><RotateCcw size={18} /> Undo</button>
            <button type="button" className="fa-btn fa-btn-ghost" onClick={pad.clear} disabled={pad.empty}><Eraser size={18} /> Clear</button>
            <button type="button" className="fa-btn fa-btn-primary fa-signing-done" onClick={done} disabled={!pad.ready}>Done</button>
          </footer>
        )}
      </div>
    </div>
  );
}
