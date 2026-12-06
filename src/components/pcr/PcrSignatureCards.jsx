/**
 * Signatures in the RMS report editor (patient, receiving facility, crew, driver, witness; the refusal and its witness
 * are in PcrRefusalCard): a signature box to sign in (mouse, touch or stylus), who signed, and an "unable to sign"
 * section with a NEMSIS reason and written documentation. Each card says whether this report needs it and whether
 * the department requires it before posting. The box can go full screen (for signing on a tablet), has Undo and
 * Clear, says when a drawing isn't saved yet, and a saved signature shows who signed and when.
 * The rows themselves are NEMSIS signature rows (src/lib/pcr/pcrSignatures.js); the documentation is kept on the
 * report (report.signatureNotes).
 */
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Eraser, Maximize2, Minimize2, PenLine, RotateCcw, Trash2 } from "lucide-react";
import { Field, Picker, TextArea, TextInput } from "../neris/NerisControls.jsx";
import { getValue, signatureImage } from "../../lib/nemsis/pcrModel.js";
import { signatureCaption } from "../../lib/pcr/signatureInk.js";
import { trapFocus } from "../../lib/dialogFocus.js";
import {
  PAPER_COPY,
  PATIENT_SIGNERS,
  REPRESENTATIVE_SIGNER,
  SIGNATURE_ROLES,
  clearRoleSignature,
  roleCards,
  roleDone,
  roleExpected,
  roleNamesSigner,
  roleSignature,
  roleSignerName,
  signatureContext,
  setRoleField,
  setRoleUnable,
  signRole,
  signatureNote,
  withSignatureNote,
} from "../../lib/pcr/pcrSignatures.js";
import { useSignatureCanvas } from "./useSignatureCanvas.js";

const codeOptions = (schema, el, codes) => codes.map((code) => ({ value: code, label: schema.codeLabel(el, code, "EMSDataSet") || code }));
const allOptions = (schema, el) => Object.keys(schema.codes(el, "EMSDataSet") ?? {}).map((code) => ({ value: code, label: schema.codeLabel(el, code, "EMSDataSet") || code }));

/**
 * ctx: { schema, pcr, setPcr, readOnly }; report: the whole report (for signatureNotes); setNotes(fn) changes it;
 * required: the role ids the department requires before posting.
 */
export default function PcrSignatureCards({ ctx, report, setNotes, required = [] }) {
  const context = signatureContext(ctx.schema, ctx.pcr);
  const { signatures } = roleCards(ctx.schema, ctx.pcr, context);
  return (
    <section className="nr-section pcr-section pcr-sigs" id="pcr-signatures">
      <header>
        <div className="nr-section-title">
          <span className="nr-section-icon"><PenLine size={16} /></span>
          <div>
            <h3>Signatures</h3>
            <p className="nr-help">Sign in the box with a mouse, finger or stylus. If someone can't sign, say why.</p>
          </div>
        </div>
      </header>
      <div className="pcr-sig-cards">
        {signatures.map((id) => <RoleCard key={id} roleId={id} ctx={ctx} report={report} setNotes={setNotes} context={context} required={required} />)}
      </div>
    </section>
  );
}

/** Who signs for the patient (patient, refusal): the patient or a representative, with what they sign for. */
const PATIENT_ROLES = new Set(["patient", "refusal"]);
const NAME_LABELS = { facility: "Staff", crew: "Provider", driver: "Crew member", witness: "Witness" };

export function RoleCard({ roleId, ctx, report, setNotes, context, required = [] }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const role = SIGNATURE_ROLES[roleId];
  const sig = roleSignature(schema, pcr, roleId);
  const image = sig.at ? signatureImage(schema, pcr, sig.at) : null;
  const [unableOpen, setUnableOpen] = useState(false);
  const unable = sig.unable || unableOpen;
  const note = signatureNote(report, roleId);
  const set = (el, value) => setPcr((current) => setRoleField(schema, current, roleId, el, value));
  const facility = roleId === "facility" ? String(getValue(schema, pcr, "eDisposition.01") ?? "") : "";
  const forPatient = PATIENT_ROLES.has(roleId);
  const patientName = forPatient ? [getValue(schema, pcr, "ePatient.03"), getValue(schema, pcr, "ePatient.02")].filter(Boolean).join(" ") : "";
  const representative = sig.signer === REPRESENTATIVE_SIGNER;
  const expected = roleExpected(roleId, context || {});
  const done = roleDone(schema, pcr, roleId, report?.signatureNotes);
  const departmentRequired = required.includes(roleId);
  const reminder = expected && !done;
  const signerName = roleSignerName(schema, pcr, roleId);

  let status = "Not signed yet";
  if (image) status = "Signed";
  else if (sig.unable) status = sig.status === PAPER_COPY ? "Signed on paper" : "Unable to sign";

  return (
    <article className={`pcr-sig-card${image ? " is-signed" : ""}${sig.unable ? " is-unable" : ""}${reminder ? " is-needed" : ""}`} aria-label={role.label}>
      <header className="pcr-sig-head">
        <h4>{role.label}</h4>
        <span className="pcr-sig-status">{image ? <CheckCircle2 size={14} /> : null}{status}</span>
      </header>

      {reminder ? (
        <p className={`pcr-sig-reminder${departmentRequired ? " is-required" : ""}`} role="status">
          <AlertTriangle size={14} />
          {departmentRequired ? "Required before posting." : "Needed for this report."} {role.hint}
        </p>
      ) : !expected ? <p className="nr-help">{role.hint}{departmentRequired ? " Required before posting when it applies." : ""}</p> : null}

      {forPatient ? (
        <p className="nr-help">{patientName ? `Patient: ${patientName}` : "The patient's name isn't charted yet."}</p>
      ) : roleId === "facility" ? (
        <p className="nr-help">{facility ? `Receiving facility: ${facility}` : "No destination charted yet (Transport step)."}</p>
      ) : null}

      <div className="nr-grid">
        {forPatient ? (
          <>
            <Field label="Signed by">
              <Picker value={sig.signer || PATIENT_SIGNERS[0]} options={codeOptions(schema, "eOther.12", PATIENT_SIGNERS)} disabled={readOnly} onChange={(v) => set("eOther.12", v)} />
            </Field>
            {representative ? (
              <Field label="Relationship to the patient">
                <Picker value={sig.relationship} options={allOptions(schema, "eOther.14")} disabled={readOnly} onChange={(v) => set("eOther.14", v)} />
              </Field>
            ) : null}
            <Field label={roleId === "refusal" ? "Refusing" : "Signing for"} wide>
              <Picker multiple value={sig.reasons} options={codeOptions(schema, "eOther.13", role.reasonChoices)} disabled={readOnly} onChange={(v) => set("eOther.13", v)} />
            </Field>
          </>
        ) : null}
        {roleNamesSigner(roleId, sig.signer) ? (
          <>
            <Field label={NAME_LABELS[roleId] ? `${NAME_LABELS[roleId]} first name` : "First name"}>
              <TextInput value={sig.firstName} disabled={readOnly} onChange={(v) => set("eOther.21", v)} />
            </Field>
            <Field label={NAME_LABELS[roleId] ? `${NAME_LABELS[roleId]} last name` : "Last name"}>
              <TextInput value={sig.lastName} disabled={readOnly} onChange={(v) => set("eOther.20", v)} />
            </Field>
          </>
        ) : null}
      </div>

      {!unable ? (
        <SignatureBox
          image={image}
          caption={image ? signatureCaption({ name: signerName, signedAt: sig.signedAt }) : ""}
          signer={signerName}
          readOnly={readOnly}
          label={role.label}
          onSave={(dataUrl) => setPcr((current) => signRole(schema, current, roleId, { dataUrl }))}
          onRemove={() => setPcr((current) => clearRoleSignature(schema, current, roleId))}
        />
      ) : null}

      {!readOnly && !sig.unable ? (
        <label className="pcr-sig-unable-toggle">
          <input type="checkbox" checked={unableOpen} onChange={(event) => setUnableOpen(event.target.checked)} />
          {forPatient ? "Patient unable to sign" : "Signature couldn't be obtained"}
        </label>
      ) : null}

      {unable ? (
        <fieldset className="pcr-sig-unable">
          <legend>{forPatient ? "Unable to sign" : "Signature not obtained"}</legend>
          <div className="nr-grid">
            <Field label="Reason" required wide>
              <Picker
                value={sig.unable ? sig.status : ""}
                options={codeOptions(schema, "eOther.15", role.unableStatuses)}
                disabled={readOnly}
                placeholder="Choose why…"
                onChange={(v) => setPcr((current) => setRoleUnable(schema, current, roleId, Array.isArray(v) ? v[0] : v))}
              />
            </Field>
            <Field
              label="Documentation"
              wide
              required={sig.status !== PAPER_COPY}
              missing={sig.unable && sig.status !== PAPER_COPY && !note.trim()}
              help={sig.status === PAPER_COPY ? "Optional: where the paper copy is kept." : "What happened: why a signature couldn't be obtained, what was tried, and any witness."}
            >
              <TextArea value={note} rows={3} disabled={readOnly} onChange={(text) => setNotes((notes) => withSignatureNote(notes, roleId, text))} />
            </Field>
          </div>
          {!readOnly ? (
            <button
              type="button"
              className="nr-btn nr-btn-ghost nr-small"
              onClick={() => {
                setUnableOpen(false);
                if (sig.unable) setPcr((current) => setRoleUnable(schema, current, roleId, ""));
              }}
            >
              <PenLine size={14} /> Sign instead
            </button>
          ) : null}
        </fieldset>
      ) : null}
    </article>
  );
}

/**
 * The signature, or an empty box to sign in. caption: who signed and when, under a saved signature; signer: the
 * printed name shown while signing.
 */
export function SignatureBox({ image, caption = "", signer = "", readOnly, label = "Signature", onSave, onRemove }) {
  const [resign, setResign] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  if (image && !resign) {
    return (
      <div className="pcr-sig-box-wrap">
        <figure className="pcr-sig-saved">
          <img className="pcr-signature" src={image} alt={`${label}${caption ? `, ${caption}` : ""}`} />
          {caption ? <figcaption>{caption}</figcaption> : null}
        </figure>
        {!readOnly ? (
          <div className="pcr-sig-actions">
            <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => setResign(true)}><PenLine size={14} /> Sign again</button>
            {confirmRemove ? (
              <>
                <span className="nr-help">Remove this signature?</span>
                <button type="button" className="nr-btn nr-btn-danger nr-small" onClick={() => { setConfirmRemove(false); onRemove(); }}>Remove</button>
                <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => setConfirmRemove(false)}>Keep</button>
              </>
            ) : (
              <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => setConfirmRemove(true)}><Trash2 size={14} /> Remove</button>
            )}
          </div>
        ) : null}
      </div>
    );
  }
  if (readOnly) return <p className="nr-help">Not signed.</p>;
  return <DrawBox label={label} signer={signer} onSave={(dataUrl) => { setResign(false); onSave(dataUrl); }} onCancel={image ? () => setResign(false) : null} />;
}

/**
 * The box to sign in. "Full screen" turns the same box into a large signing panel over the page (for a patient or
 * nurse signing on a tablet); the ink carries over either way.
 */
function DrawBox({ label, signer, onSave, onCancel }) {
  const pad = useSignatureCanvas();
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef(null);

  // Full screen is a modal: the page behind can't be scrolled, focused or clicked, Tab stays in the panel, Escape
  // leaves full screen, and focus goes back to where it was.
  useEffect(() => {
    if (!expanded || !panelRef.current) return undefined;
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    const release = trapFocus(panelRef.current, { onEscape: () => setExpanded(false) });
    return () => {
      release();
      document.body.style.overflow = overflow;
    };
  }, [expanded]);

  const save = () => {
    try {
      onSave(pad.toDataUrl());
      setError("");
      setExpanded(false);
    } catch {
      setError("That signature couldn't be saved. Clear the box and sign again.");
    }
  };

  let hint = "";
  if (!pad.empty) hint = pad.ready ? "Not saved yet: press Save signature when done." : "That's only a mark. Sign the whole signature.";

  return (
    <div className={`pcr-sig-draw${expanded ? " is-expanded" : ""}`}>
      <div
        ref={panelRef}
        className="pcr-sig-draw-panel"
        role={expanded ? "dialog" : undefined}
        aria-modal={expanded ? "true" : undefined}
        aria-label={expanded ? label : undefined}
        tabIndex={expanded ? -1 : undefined}
      >
        {expanded ? (
          <header className="pcr-sig-draw-head">
            <h4>{label}</h4>
            {signer ? <span>{signer}</span> : null}
          </header>
        ) : null}
        <div className={`pcr-sig-pad${pad.empty ? " is-empty" : ""}`}>
          <canvas
            ref={pad.canvasRef}
            className="pcr-sig-box"
            role="img"
            aria-label={`${label}: draw the signature here with a mouse, finger or stylus`}
            {...pad.handlers}
          />
          <div className="pcr-sig-line" aria-hidden="true"><span>✕</span></div>
          {pad.empty ? <p className="pcr-sig-placeholder" aria-hidden="true">Sign here</p> : null}
        </div>
        {!expanded && signer ? <p className="pcr-sig-printed">{signer}</p> : null}
        {error ? <p className="nr-error" role="alert">{error}</p> : null}
        <p className={`pcr-sig-hint${pad.ready ? " is-unsaved" : ""}`} role="status" aria-live="polite">{hint}</p>
        <div className="pcr-sig-actions">
          <button type="button" className="nr-btn nr-btn-primary nr-small" disabled={!pad.ready} onClick={save}><CheckCircle2 size={14} /> Save signature</button>
          <button type="button" className="nr-btn nr-btn-ghost nr-small" disabled={pad.empty} onClick={pad.undo}><RotateCcw size={14} /> Undo</button>
          <button type="button" className="nr-btn nr-btn-ghost nr-small" disabled={pad.empty} onClick={pad.clear}><Eraser size={14} /> Clear</button>
          <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => setExpanded((open) => !open)}>
            {expanded ? <><Minimize2 size={14} /> Exit full screen</> : <><Maximize2 size={14} /> Full screen</>}
          </button>
          {onCancel ? <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={onCancel}>Cancel</button> : null}
        </div>
      </div>
    </div>
  );
}
