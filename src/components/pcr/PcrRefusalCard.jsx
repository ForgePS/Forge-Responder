/**
 * Patient refusal (against medical advice) in the RMS report editor, shown with the disposition when it charts a
 * refusal of care or transport: the reason for refusal (NEMSIS eDisposition.31), the decision-making capacity
 * checklist and the risks-explained attestation (report.refusal, NEMSIS has no elements for them), the patient's
 * refusal signature and a witness signature (NEMSIS signature rows). See src/lib/pcr/pcrRefusal.js.
 */
import { AlertTriangle, CheckCircle2, ShieldAlert } from "lucide-react";
import { Field, Picker, TextArea } from "../neris/NerisControls.jsx";
import { getValue, setLeaf } from "../../lib/nemsis/pcrModel.js";
import {
  CAPACITY_ITEMS,
  REFUSAL_REASON_EL,
  RISK_ITEMS,
  normalizeRefusal,
  refusalChecklist,
  refusalReasonCodes,
  withCapacityAnswer,
  withRefusalNote,
  withRiskChecked,
} from "../../lib/pcr/pcrRefusal.js";
import { roleCards, signatureContext } from "../../lib/pcr/pcrSignatures.js";
import { RoleCard } from "./PcrSignatureCards.jsx";

const allOptions = (schema, el) => Object.keys(schema.codes(el, "EMSDataSet") ?? {}).map((code) => ({ value: code, label: schema.codeLabel(el, code, "EMSDataSet") || code }));

/**
 * ctx: { schema, pcr, setPcr, readOnly }; report: the whole report; setRefusal(fn) changes report.refusal;
 * setNotes(fn) changes report.signatureNotes; form: the department's form settings (requiredSignatures,
 * requireRefusalChecklist).
 */
export default function PcrRefusalCard({ ctx, report, setRefusal, setNotes, form = {} }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const context = signatureContext(schema, pcr);
  if (!context.refusal) return null;
  const refusal = normalizeRefusal(report.refusal);
  const state = refusalChecklist(refusal);
  const reasons = refusalReasonCodes(schema, pcr);
  const care = String(getValue(schema, pcr, "eDisposition.28") ?? "");
  const transport = String(getValue(schema, pcr, "eDisposition.30") ?? "");
  const charted = [care && schema.codeLabel("eDisposition.28", care, "EMSDataSet"), transport && schema.codeLabel("eDisposition.30", transport, "EMSDataSet")].filter(Boolean).join(" · ");
  const required = form.requiredSignatures || [];

  return (
    <section className="nr-section pcr-section pcr-refusal" id="pcr-refusal" aria-label="Patient refusal">
      <header>
        <div className="nr-section-title">
          <span className="nr-section-icon"><ShieldAlert size={16} /></span>
          <div>
            <h3>Patient refusal</h3>
            <p className="nr-help">{charted}. Document capacity, the risks explained, and get the refusal signed and witnessed.</p>
          </div>
        </div>
        <span className={`pcr-refusal-state${state.complete ? " is-done" : ""}`}>
          {state.complete ? <><CheckCircle2 size={14} /> Checklist done</> : form.requireRefusalChecklist ? "Checklist required before posting" : "Checklist not finished"}
        </span>
      </header>

      <div className="nr-grid">
        <Field label="Reason for refusal / release" wide missing={!reasons.length} help="NEMSIS eDisposition.31.">
          <Picker
            multiple
            value={reasons}
            options={allOptions(schema, REFUSAL_REASON_EL)}
            disabled={readOnly}
            onChange={(v) => setPcr((current) => setLeaf(schema, current, REFUSAL_REASON_EL, Array.isArray(v) && v.length ? v : undefined))}
          />
        </Field>
      </div>

      <fieldset className="pcr-refusal-group">
        <legend>Decision-making capacity</legend>
        <p className="nr-help">Answer each one from your assessment.</p>
        <ul className="pcr-refusal-list">
          {CAPACITY_ITEMS.map((item) => {
            const answer = refusal.capacity[item.id];
            return (
              <li key={item.id} className={answer === false ? "is-concern" : ""}>
                <span>{item.label}</span>
                <div className="nr-segmented" role="radiogroup" aria-label={item.label}>
                  {[[true, "Yes"], [false, "No"]].map(([v, label]) => (
                    <button
                      key={label}
                      type="button"
                      role="radio"
                      aria-checked={answer === v}
                      className={answer === v ? "active" : ""}
                      disabled={readOnly}
                      onClick={() => setRefusal((current) => withCapacityAnswer(current, item.id, answer === v ? undefined : v))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
        {state.capacityConcerns.length ? (
          <p className="pcr-sig-reminder is-required" role="alert">
            <AlertTriangle size={14} /> A patient who may lack decision-making capacity may not be able to refuse. Follow your protocol (for example, contact medical control) and document what was done.
          </p>
        ) : null}
      </fieldset>

      <fieldset className="pcr-refusal-group">
        <legend>Risks explained</legend>
        <ul className="pcr-refusal-list">
          {RISK_ITEMS.map((item) => (
            <li key={item.id}>
              <label className="pcr-refusal-check">
                <input
                  type="checkbox"
                  checked={Boolean(refusal.risks[item.id])}
                  disabled={readOnly}
                  onChange={(event) => setRefusal((current) => withRiskChecked(current, item.id, event.target.checked))}
                />
                {item.label}
              </label>
            </li>
          ))}
        </ul>
        <Field label="Refusal notes" wide help="What was discussed, medical control contact, and who else was there.">
          <TextArea value={refusal.note || ""} rows={3} disabled={readOnly} onChange={(text) => setRefusal((current) => withRefusalNote(current, text))} />
        </Field>
      </fieldset>

      <div className="pcr-sig-cards">
        {roleCards(schema, pcr, context).refusal.map((id) => (
          <RoleCard key={id} roleId={id} ctx={ctx} report={report} setNotes={setNotes} context={context} required={required} />
        ))}
      </div>
    </section>
  );
}
