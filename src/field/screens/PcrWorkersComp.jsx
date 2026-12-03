/**
 * FORGE FIELD: workers' compensation and employee information at the top of the Billing step. Works offline: the
 * NEMSIS fields and report.workersComp are part of the encrypted report on the device. See
 * src/lib/pcr/pcrWorkersComp.js. `Editor` is the form screen's NEMSIS field editor (passed in, so this file doesn't
 * import the screen that imports it).
 */
import { useState } from "react";
import { BriefcaseMedical, CheckCircle2, Trash2 } from "lucide-react";
import { fieldInput, groupRows } from "../../lib/nemsis/pcrModel.js";
import { nemsisPhone } from "../../lib/nemsis/phone.js";
import {
  CARRIER_FIELDS,
  EMPLOYEE_FIELDS,
  EMPLOYER_FIELDS,
  INSURANCE_GROUP,
  WORKERS_COMP_NOTE_FIELDS,
  WORK_RELATED_EL,
  billWorkersCompFirst,
  ensureWorkersCompRow,
  removeWorkersCompInsurance,
  withWorkersCompNote,
  workersCompState,
} from "../../lib/pcr/pcrWorkersComp.js";
import { Confirm, Field, Section, TextArea, TextInput } from "../ui.jsx";

const NOTE_INPUT = {
  tel: { type: "tel", inputMode: "tel", autoComplete: "off" },
  email: { type: "email", inputMode: "email", autoComplete: "off" },
  datetime: { type: "datetime-local" },
};

/** ctx: { schema, pcr, setPcr, issues, readOnly, update }; notes: report.workersComp; setNotes(fn) changes them. */
export default function PcrWorkersComp({ ctx, notes, setNotes, Editor }) {
  const { schema, pcr, readOnly, update } = ctx;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const state = workersCompState(schema, pcr, notes);
  const field = (el, label) => ({ ...fieldInput(schema, el), label });
  const rowAt = { [INSURANCE_GROUP]: state.rowIndex >= 0 ? state.rowIndex : groupRows(schema, pcr, INSURANCE_GROUP).length };
  // The carrier's fields write to the workers' comp insurance row, which is added on the first change.
  // The row is remembered in report.workersComp.carrierRow, so the row and the pointer change together.
  const carrierCtx = {
    ...ctx,
    setPcr: (fn) => update((current) => {
      const row = ensureWorkersCompRow(schema, current.nemsis || {}, current.workersComp);
      return { nemsis: fn(row.pcr), workersComp: row.notes };
    }),
  };
  const applyToReport = (change) => update((current) => {
    const next = change(schema, current.nemsis || {}, current.workersComp);
    return { nemsis: next.pcr, workersComp: next.notes };
  });

  const notesFor = (part) => WORKERS_COMP_NOTE_FIELDS.filter((f) => f.part === part).map((def) => {
    const value = notes?.[def.key] ?? "";
    const change = (v) => setNotes((current) => withWorkersCompNote(current, def.key, def.kind === "tel" ? nemsisPhone(v) : v));
    return (
      <Field key={def.key} label={def.label}>
        {def.kind === "textarea"
          ? <TextArea value={value} disabled={readOnly} onChange={change} />
          : <TextInput value={value} disabled={readOnly} maxLength={def.max} {...(NOTE_INPUT[def.kind] || { autoComplete: "off" })} onChange={change} />}
      </Field>
    );
  });

  return (
    <Section title={<><BriefcaseMedical size={18} /> Workers&apos; comp and employee</>}>
      <p className="fa-hint">For an injury or illness at work: who the patient works for, the workers&apos; comp carrier and claim, and who to call.</p>
      <Editor field={field(WORK_RELATED_EL, "Work-related injury or illness?")} ctx={ctx} at={{}} />

      <fieldset className="fa-pcr-group">
        <legend>Employee information</legend>
        {EMPLOYEE_FIELDS.map((f) => <Editor key={f.el} field={field(f.el, f.label)} ctx={ctx} at={{}} />)}
        {notesFor("employee")}
        {EMPLOYER_FIELDS.map((f) => <Editor key={f.el} field={field(f.el, f.label)} ctx={ctx} at={{}} />)}
      </fieldset>

      {state.open ? (
        <>
          <fieldset className="fa-pcr-group">
            <legend>Workers&apos; comp insurance</legend>
            {CARRIER_FIELDS.map((f) => <Editor key={f.el} field={field(f.el, f.label)} ctx={carrierCtx} at={rowAt} />)}
            {notesFor("carrier")}
            {state.billedFirst ? (
              <p className="fa-hint"><CheckCircle2 size={16} /> Billed to workers&apos; comp first.</p>
            ) : !readOnly ? (
              <button type="button" className="fa-btn fa-btn-secondary fa-btn-block" onClick={() => applyToReport(billWorkersCompFirst)}>
                Bill workers&apos; comp first
              </button>
            ) : null}
            {state.removable && !readOnly ? (
              <button type="button" className="fa-btn fa-btn-ghost fa-btn-block" onClick={() => setConfirmRemove(true)}>
                <Trash2 size={18} /> Remove workers&apos; comp insurance
              </button>
            ) : null}
            <Confirm
              open={confirmRemove}
              title="Remove the workers' comp insurance?"
              body="This removes the carrier, claim number and adjuster, and the Workers Compensation payment method. The employee information stays."
              confirmLabel="Remove"
              onConfirm={() => { applyToReport(removeWorkersCompInsurance); setConfirmRemove(false); }}
              onCancel={() => setConfirmRemove(false)}
            />
          </fieldset>

          <fieldset className="fa-pcr-group">
            <legend>Contact numbers</legend>
            {notesFor("contacts")}
          </fieldset>
          {notesFor("notes")}
        </>
      ) : (
        <p className="fa-hint">Choose Yes above for the workers&apos; comp carrier, claim and contact numbers.</p>
      )}
    </Section>
  );
}
