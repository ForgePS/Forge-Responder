/**
 * Workers' compensation and employee information in the RMS report editor, at the top of the Billing step.
 * NEMSIS fields (work-related, occupation, employer, the workers' comp insurance row, primary payment) are edited with
 * the same field editor as the rest of the report; the claim number, date of injury and contacts are kept on the
 * report (report.workersComp). See src/lib/pcr/pcrWorkersComp.js.
 */
import { BriefcaseMedical, CheckCircle2, Trash2 } from "lucide-react";
import { Field, TextArea, TextInput } from "../neris/NerisControls.jsx";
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
import { LeafEditor } from "./PcrFields.jsx";

const NOTE_TYPES = { tel: "tel", email: "email", datetime: "datetime-local" };

/** ctx: { schema, pcr, setPcr, issues, readOnly, update }; notes: report.workersComp; setNotes(fn) changes them. */
export default function PcrWorkersComp({ ctx, notes, setNotes }) {
  const { schema, pcr, readOnly, update } = ctx;
  const state = workersCompState(schema, pcr, notes);
  const field = (el, label) => ({ ...fieldInput(schema, el), label });

  // The carrier's fields write to the workers' comp insurance row, which is added on the first change.
  const rowAt = { [INSURANCE_GROUP]: state.rowIndex >= 0 ? state.rowIndex : groupRows(schema, pcr, INSURANCE_GROUP).length };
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

  const note = (key) => {
    const def = WORKERS_COMP_NOTE_FIELDS.find((f) => f.key === key);
    const value = notes?.[key] ?? "";
    const change = (v) => setNotes((current) => withWorkersCompNote(current, key, def.kind === "tel" ? nemsisPhone(v) : v));
    return (
      <Field key={key} label={def.label} wide={def.kind === "textarea"}>
        {def.kind === "textarea"
          ? <TextArea value={value} disabled={readOnly} rows={2} onChange={change} />
          : <TextInput value={value} disabled={readOnly} type={NOTE_TYPES[def.kind] || "text"} maxLength={def.max} onChange={change} />}
      </Field>
    );
  };
  const notesFor = (part) => WORKERS_COMP_NOTE_FIELDS.filter((f) => f.part === part).map((f) => note(f.key));

  return (
    <section className="nr-section pcr-section pcr-wc" id="pcr-workers-comp">
      <header>
        <div className="nr-section-title">
          <span className="nr-section-icon"><BriefcaseMedical size={16} /></span>
          <div>
            <h3>Workers&apos; compensation and employee information</h3>
            <p className="nr-help">For an injury or illness at work: who the patient works for, the workers&apos; comp carrier and claim, and who to call.</p>
          </div>
        </div>
      </header>

      <div className="nr-grid">
        <LeafEditor field={field(WORK_RELATED_EL, "Work-related injury or illness?")} ctx={ctx} at={{}} />
      </div>

      <fieldset className="pcr-group nr-wide">
        <legend>Employee information</legend>
        <div className="nr-grid">
          {EMPLOYEE_FIELDS.map((f) => <LeafEditor key={f.el} field={field(f.el, f.label)} ctx={ctx} at={{}} />)}
          {notesFor("employee")}
          {EMPLOYER_FIELDS.map((f) => <LeafEditor key={f.el} field={field(f.el, f.label)} ctx={ctx} at={{}} />)}
        </div>
      </fieldset>

      {state.open ? (
        <>
          <fieldset className="pcr-group nr-wide">
            <legend>Workers&apos; comp insurance</legend>
            <div className="nr-grid">
              {CARRIER_FIELDS.map((f) => <LeafEditor key={f.el} field={field(f.el, f.label)} ctx={carrierCtx} at={rowAt} />)}
              {notesFor("carrier")}
            </div>
            <div className="pcr-wc-bill">
              {state.billedFirst ? (
                <p className="nr-muted"><CheckCircle2 size={14} /> Billed to workers&apos; comp first (primary method of payment: Workers Compensation).</p>
              ) : !readOnly ? (
                <button type="button" className="nr-btn nr-btn-soft nr-small" onClick={() => applyToReport(billWorkersCompFirst)}>
                  Bill workers&apos; comp first
                </button>
              ) : null}
              {state.removable && !readOnly ? (
                <button
                  type="button"
                  className="nr-btn nr-btn-ghost nr-small"
                  onClick={() => {
                    if (window.confirm("Remove the workers' comp insurance? This removes the carrier, claim number and adjuster, and the Workers Compensation payment method. The employee information stays.")) applyToReport(removeWorkersCompInsurance);
                  }}
                >
                  <Trash2 size={14} /> Remove workers&apos; comp insurance
                </button>
              ) : null}
            </div>
          </fieldset>

          <fieldset className="pcr-group nr-wide">
            <legend>Contact numbers</legend>
            <div className="nr-grid">{notesFor("contacts")}</div>
          </fieldset>

          <div className="nr-grid">{notesFor("notes")}</div>
        </>
      ) : (
        <p className="nr-muted pcr-wc-closed">Choose Yes above for the workers&apos; comp carrier, claim and contact numbers.</p>
      )}
    </section>
  );
}
