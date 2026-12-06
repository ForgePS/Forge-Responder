/**
 * FORGE FIELD: signatures on the "Signatures and files" step (patient, receiving facility, crew, driver, witness; the
 * refusal and its witness are in PcrRefusalCard on the Disposition step). Each card has a signature box (tap to sign
 * on a full-width pad), who signed, an "unable to sign" section with a NEMSIS reason and written documentation, and a
 * reminder when this report needs it. Tapping the box opens a full-screen signing sheet (SignaturePad.jsx); a signed
 * box shows who signed and when. Works offline: everything is part of the encrypted report on the device.
 */
import { useState } from "react";
import { AlertTriangle, CheckCircle2, PenLine, Trash2 } from "lucide-react";
import { signatureCaption } from "../../lib/pcr/signatureInk.js";
import { getValue, signatureImage } from "../../lib/nemsis/pcrModel.js";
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
import { Chips, Confirm, Field, Section, Segmented, TextArea, TextInput, cx } from "../ui.jsx";
import { SignatureTile, SigningSheet } from "./SignaturePad.jsx";

const codeOptions = (schema, el, codes) => codes.map((code) => ({ value: code, label: schema.codeLabel(el, code, "EMSDataSet") || code }));

/**
 * ctx: { schema, pcr, setPcr, readOnly }; notes: report.signatureNotes; setNotes(fn) changes them; required: the
 * role ids the department requires before posting.
 */
export default function PcrSignatureCards({ ctx, notes, setNotes, required = [] }) {
  const context = signatureContext(ctx.schema, ctx.pcr);
  return (
    <>
      {roleCards(ctx.schema, ctx.pcr, context).signatures.map((id) => (
        <RoleCard key={id} roleId={id} ctx={ctx} notes={notes} setNotes={setNotes} context={context} required={required} />
      ))}
    </>
  );
}

const PATIENT_ROLES = new Set(["patient", "refusal"]);
const NAME_LABELS = { facility: "Staff", crew: "Provider", driver: "Crew member", witness: "Witness" };

export function RoleCard({ roleId, ctx, notes, setNotes, context, required = [] }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const role = SIGNATURE_ROLES[roleId];
  const sig = roleSignature(schema, pcr, roleId);
  const image = sig.at ? signatureImage(schema, pcr, sig.at) : null;
  const [drawing, setDrawing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [unableOpen, setUnableOpen] = useState(false);
  const [error, setError] = useState("");
  const unable = sig.unable || unableOpen;
  const note = signatureNote({ signatureNotes: notes }, roleId);
  const set = (el, value) => setPcr((current) => setRoleField(schema, current, roleId, el, value));
  const representative = sig.signer === REPRESENTATIVE_SIGNER;
  const forPatient = PATIENT_ROLES.has(roleId);
  const patientName = [getValue(schema, pcr, "ePatient.03"), getValue(schema, pcr, "ePatient.02")].filter(Boolean).join(" ");
  const facility = String(getValue(schema, pcr, "eDisposition.01") ?? "");
  const expected = roleExpected(roleId, context || {});
  const departmentRequired = required.includes(roleId);
  const reminder = expected && !roleDone(schema, pcr, roleId, notes);
  const namesSigner = roleNamesSigner(roleId, sig.signer);
  const signerName = roleSignerName(schema, pcr, roleId);
  const caption = image ? signatureCaption({ name: signerName, signedAt: sig.signedAt }) : "";
  const signingFor = sig.reasons.map((r) => schema.codeLabel("eOther.13", r, "EMSDataSet") || r).join(", ");

  let status = "Not signed yet";
  if (image) status = "Signed";
  else if (sig.unable) status = sig.status === PAPER_COPY ? "Signed on paper" : "Unable to sign";

  const save = (dataUrl, names = {}) => {
    try {
      setPcr((current) => signRole(schema, current, roleId, { dataUrl, ...names }));
      setDrawing(false);
      setError("");
    } catch {
      setError("That signature couldn't be saved. Clear the pad and sign again.");
    }
  };

  return (
    <Section title={role.label} aside={<span className={cx("fa-sig-state", image && "is-signed", sig.unable && "is-unable")}>{image ? <CheckCircle2 size={16} /> : null}{status}</span>}>
      {reminder ? (
        <p className={cx("fa-sig-reminder", departmentRequired && "is-required")} role="status">
          <AlertTriangle size={18} /> <span>{departmentRequired ? "Required before posting." : "Needed for this report."} {role.hint}</span>
        </p>
      ) : !expected ? <p className="fa-hint">{role.hint}{departmentRequired ? " Required before posting when it applies." : ""}</p> : null}
      {forPatient ? (
        <p className="fa-hint">{patientName ? `Patient: ${patientName}` : "The patient's name isn't charted yet."}</p>
      ) : roleId === "facility" ? (
        <p className="fa-hint">{facility ? `Receiving facility: ${facility}` : "No destination charted yet (Transport)."}</p>
      ) : null}

      {forPatient ? (
        <>
          <Field label="Signed by">
            {readOnly ? <p>{schema.codeLabel("eOther.12", sig.signer || PATIENT_SIGNERS[0], "EMSDataSet")}</p> : (
              <Segmented ariaLabel="Signed by" value={sig.signer || PATIENT_SIGNERS[0]} options={codeOptions(schema, "eOther.12", PATIENT_SIGNERS)} onChange={(v) => set("eOther.12", v)} />
            )}
          </Field>
          {representative ? (
            <Field label="Relationship to the patient">
              <select className="fa-input" disabled={readOnly} value={sig.relationship} onChange={(event) => set("eOther.14", event.target.value)}>
                <option value="">Choose…</option>
                {codeOptions(schema, "eOther.14", Object.keys(schema.codes("eOther.14", "EMSDataSet") ?? {})).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </Field>
          ) : null}
          <Field label={roleId === "refusal" ? "Refusing" : "Signing for"}>
            {readOnly ? <p>{sig.reasons.map((r) => schema.codeLabel("eOther.13", r, "EMSDataSet")).join(", ") || "—"}</p> : (
              <Chips ariaLabel="Signing for" values={sig.reasons} options={codeOptions(schema, "eOther.13", role.reasonChoices)} onChange={(v) => set("eOther.13", v)} />
            )}
          </Field>
        </>
      ) : null}
      {namesSigner ? (
        <div className="fa-pcr-pair">
          <Field label={NAME_LABELS[roleId] ? `${NAME_LABELS[roleId]} first name` : "First name"}>
            <TextInput value={sig.firstName} disabled={readOnly} autoComplete="off" onChange={(v) => set("eOther.21", v)} />
          </Field>
          <Field label={NAME_LABELS[roleId] ? `${NAME_LABELS[roleId]} last name` : "Last name"}>
            <TextInput value={sig.lastName} disabled={readOnly} autoComplete="off" onChange={(v) => set("eOther.20", v)} />
          </Field>
        </div>
      ) : null}

      {!unable ? (
        <div className="fa-sig">
          <SignatureTile image={image} caption={caption} label={role.label} readOnly={readOnly} onSign={() => setDrawing(true)} />
          {error ? <p className="fa-error-text" role="alert">{error}</p> : null}
          {image && !readOnly ? (
            <div className="fa-inline-actions">
              <button type="button" className="fa-btn fa-btn-secondary" onClick={() => setDrawing(true)}><PenLine size={18} /> Sign again</button>
              <button type="button" className="fa-btn fa-btn-ghost" onClick={() => setConfirmRemove(true)}><Trash2 size={18} /> Remove</button>
            </div>
          ) : null}
        </div>
      ) : null}

      {!readOnly && !sig.unable ? (
        <label className="fa-sig-unable-toggle">
          <input type="checkbox" checked={unableOpen} onChange={(event) => setUnableOpen(event.target.checked)} />
          {forPatient ? "Patient unable to sign" : "Signature couldn't be obtained"}
        </label>
      ) : null}

      {unable ? (
        <fieldset className="fa-pcr-group fa-sig-unable">
          <legend>{forPatient ? "Unable to sign" : "Signature not obtained"}</legend>
          <Field label="Reason" required>
            <select
              className="fa-input"
              disabled={readOnly}
              value={sig.unable ? sig.status : ""}
              onChange={(event) => setPcr((current) => setRoleUnable(schema, current, roleId, event.target.value))}
            >
              <option value="">Choose why…</option>
              {codeOptions(schema, "eOther.15", role.unableStatuses).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>
          <Field
            label="Documentation"
            required={sig.status !== PAPER_COPY}
            error={sig.unable && sig.status !== PAPER_COPY && !note.trim() ? "Write why a signature couldn't be obtained." : undefined}
            hint={sig.status === PAPER_COPY ? "Optional: where the paper copy is kept." : "What happened, what was tried, and any witness."}
          >
            <TextArea value={note} rows={3} disabled={readOnly} onChange={(text) => setNotes((current) => withSignatureNote(current, roleId, text))} />
          </Field>
          {!readOnly ? (
            <button
              type="button"
              className="fa-btn fa-btn-ghost"
              onClick={() => {
                setUnableOpen(false);
                if (sig.unable) setPcr((current) => setRoleUnable(schema, current, roleId, ""));
              }}
            >
              <PenLine size={18} /> Sign instead
            </button>
          ) : null}
        </fieldset>
      ) : null}

      {drawing ? (
        <SigningSheet
          title={role.label}
          signer={signerName}
          detail={forPatient && signingFor ? `${roleId === "refusal" ? "Refusing" : "Signing for"}: ${signingFor}` : ""}
          nameFields={namesSigner ? { firstName: sig.firstName, lastName: sig.lastName, label: NAME_LABELS[roleId] || (representative ? "Representative" : "") } : null}
          onCancel={() => setDrawing(false)}
          onSave={save}
        />
      ) : null}
      <Confirm
        open={confirmRemove}
        title="Remove this signature?"
        body="Who signed stays filled in."
        confirmLabel="Remove"
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setPcr((current) => clearRoleSignature(schema, current, roleId));
          setConfirmRemove(false);
        }}
      />
    </Section>
  );
}
