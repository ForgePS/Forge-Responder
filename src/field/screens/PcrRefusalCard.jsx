/**
 * FORGE FIELD: patient refusal (against medical advice) on the Disposition step, shown when the disposition charts a
 * refusal of care or transport: the reason for refusal (NEMSIS eDisposition.31), the decision-making capacity
 * checklist and the risks-explained attestation (report.refusal), and the patient's refusal and witness signatures
 * (NEMSIS signature rows). Works offline: everything is part of the encrypted report on the device.
 * See src/lib/pcr/pcrRefusal.js.
 */
import { AlertTriangle, CheckCircle2 } from "lucide-react";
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
import { Chips, Field, Section, Segmented, TextArea, cx } from "../ui.jsx";
import { RoleCard } from "./PcrSignatureCards.jsx";

const YES_NO = [{ value: "yes", label: "Yes", clearable: true }, { value: "no", label: "No", tone: "danger", clearable: true }];

/**
 * ctx: { schema, pcr, setPcr, readOnly }; refusal: report.refusal; setRefusal(fn) changes it; notes:
 * report.signatureNotes; setNotes(fn) changes them; form: the department's form settings.
 */
export default function PcrRefusalCard({ ctx, refusal: raw, setRefusal, notes, setNotes, form = {} }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const context = signatureContext(schema, pcr);
  if (!context.refusal) return null;
  const refusal = normalizeRefusal(raw);
  const state = refusalChecklist(refusal);
  const reasons = refusalReasonCodes(schema, pcr);
  const reasonOptions = Object.keys(schema.codes(REFUSAL_REASON_EL, "EMSDataSet") ?? {}).map((code) => ({ value: code, label: schema.codeLabel(REFUSAL_REASON_EL, code, "EMSDataSet") || code }));
  const care = String(getValue(schema, pcr, "eDisposition.28") ?? "");
  const transport = String(getValue(schema, pcr, "eDisposition.30") ?? "");
  const charted = [care && schema.codeLabel("eDisposition.28", care, "EMSDataSet"), transport && schema.codeLabel("eDisposition.30", transport, "EMSDataSet")].filter(Boolean).join(" · ");

  return (
    <>
      <Section
        title="Patient refusal"
        hint={`${charted}. Document capacity and the risks explained, then get the refusal signed and witnessed.`}
        aside={<span className={cx("fa-sig-state", state.complete ? "is-signed" : "is-unable")}>{state.complete ? <><CheckCircle2 size={16} /> Checklist done</> : form.requireRefusalChecklist ? "Required before posting" : "Not finished"}</span>}
      >
        <Field label="Reason for refusal / release" hint={reasons.length ? undefined : "Not chosen yet. For example, Against Medical Advice."}>
          {readOnly ? <p>{reasons.map((r) => schema.codeLabel(REFUSAL_REASON_EL, r, "EMSDataSet")).join(", ") || "—"}</p> : (
            <Chips ariaLabel="Reason for refusal" values={reasons} options={reasonOptions} onChange={(v) => setPcr((current) => setLeaf(schema, current, REFUSAL_REASON_EL, v.length ? v : undefined))} />
          )}
        </Field>

        <fieldset className="fa-pcr-group">
          <legend>Decision-making capacity</legend>
          {CAPACITY_ITEMS.map((item) => {
            const answer = refusal.capacity[item.id];
            const value = answer === true ? "yes" : answer === false ? "no" : "";
            return (
              <Field key={item.id} label={item.label}>
                {readOnly ? <p>{value === "yes" ? "Yes" : value === "no" ? "No" : "—"}</p> : (
                  <Segmented
                    ariaLabel={item.label}
                    columns={2}
                    value={value}
                    options={YES_NO}
                    onChange={(v) => setRefusal((current) => withCapacityAnswer(current, item.id, v === "yes" ? true : v === "no" ? false : undefined))}
                  />
                )}
              </Field>
            );
          })}
          {state.capacityConcerns.length ? (
            <p className="fa-sig-reminder is-required" role="alert">
              <AlertTriangle size={18} /> <span>A patient who may lack decision-making capacity may not be able to refuse. Follow your protocol (for example, contact medical control) and document what was done.</span>
            </p>
          ) : null}
        </fieldset>

        <fieldset className="fa-pcr-group">
          <legend>Risks explained</legend>
          {RISK_ITEMS.map((item) => (
            <label key={item.id} className="fa-sig-unable-toggle">
              <input
                type="checkbox"
                checked={Boolean(refusal.risks[item.id])}
                disabled={readOnly}
                onChange={(event) => setRefusal((current) => withRiskChecked(current, item.id, event.target.checked))}
              />
              {item.label}
            </label>
          ))}
          <Field label="Refusal notes" hint="What was discussed, medical control contact, and who else was there.">
            <TextArea value={refusal.note || ""} rows={3} disabled={readOnly} onChange={(text) => setRefusal((current) => withRefusalNote(current, text))} />
          </Field>
        </fieldset>
      </Section>

      {roleCards(schema, pcr, context).refusal.map((id) => (
        <RoleCard key={id} roleId={id} ctx={ctx} notes={notes} setNotes={setNotes} context={context} required={form.requiredSignatures || []} />
      ))}
    </>
  );
}
