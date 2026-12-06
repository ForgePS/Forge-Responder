/**
 * NEMSIS fields for the RMS patient care report editor (desktop), in the NERIS editor's look (nr-*).
 * Every field comes from the NEMSIS schema (pcrModel sectionLayout) with the department's form settings applied
 * (pcrForm customizeLayout): its wording, its drop-down choices, hidden and required fields.
 */
import { useId, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Clock, CopyPlus, Plus, Trash2 } from "lucide-react";
import { Field, Picker, TextArea, TextInput } from "../neris/NerisControls.jsx";
import {
  SIGNATURE_FILE_FIELDS,
  SIGNATURE_GROUP,
  addGroupRow,
  composeLeaf,
  fieldPath,
  fromLocalInput,
  getLeaf,
  getValue,
  groupRows,
  nemsisDateTime,
  removeGroupRow,
  setLeaf,
  setSignature,
  clearSignature,
  signatureImage,
  toLocalInput,
  notValueChoices,
  pertinentNegativeChoices,
  ATTRIBUTE_NAMES,
  attributeCodeLabel,
} from "../../lib/nemsis/pcrModel.js";
import { readLeaf } from "../../lib/nemsis/schema.js";
import { countHidden } from "../../lib/pcr/pcrEditing.js";
import { VITALS, copyLastVitalSet, flowchartRowId } from "../../lib/pcr/pcrFlowchart.js";
import { roleRowIndexes } from "../../lib/pcr/pcrSignatures.js";
import { EMPLOYER_GROUP, INSURANCE_GROUP, removeInsuranceRow, workersCompRowIndex } from "../../lib/pcr/pcrWorkersComp.js";
import { SignatureBox } from "./PcrSignatureCards.jsx";
import { useWeightPair } from "./useWeightPair.js";
import { WEIGHT_EL } from "../../lib/nemsis/weight.js";
import { nemsisPhone } from "../../lib/nemsis/phone.js";
import { NEMSIS_PROCEDURES, PROCEDURE_EL, PROCEDURE_GROUP } from "../../lib/nemsis/procedureList.js";
import { DESTINATION_GROUP, OTHER_DESTINATION, applyDestination, clearListedDestination, destinationOptions, hasDestination, matchedDestinationId } from "../../lib/pcr/destinations.js";
import { countyState, placeName, placeOptions, placeStateFor, placesToClear } from "../../lib/nemsis/places.js";
import { useStatePlaces } from "../../lib/nemsis/usePlaces.js";
import { OTHER_CHOICE, LISTED_FIELDS, UNIT_FIELDS, listedFieldOptions, listedFieldValue, pickListedField } from "../../lib/pcr/crewUnitLists.js";
import { pickReportDevice, reportDeviceLabel } from "../../lib/pcr/reportDevice.js";
import { addCommonProcedure, commonProcedureOptions, procedureCodeForName, procedureCodeHint, procedureDisplayName, procedureNameOptions } from "../../lib/pcr/commonProcedures.js";

/** New rows of these groups start with the time filled in. */
const PREFILL_NOW = { "eVitals.VitalGroup": "eVitals.01", "eMedications.MedicationGroup": "eMedications.01", "eProcedures.ProcedureGroup": "eProcedures.01" };

/**
 * One charting section as a card: essential fields first, the rest behind "More fields".
 * ctx: { schema, pcr, setPcr, issues, readOnly, commonProcedures?, destinations?, crewUnitLists? }
 */
export function PcrSectionCard({ section, layout, ctx, icon: Icon, blocking = 0 }) {
  const [showAll, setShowAll] = useState(false);
  const hasEssential = layout.some((item) => item.essential);
  const hidden = countHidden(layout);
  return (
    <section className={`nr-section pcr-section${blocking ? " nr-section-missing" : ""}`} id={`pcr-section-${section.id}`}>
      <header>
        <div className="nr-section-title">
          {Icon ? <span className="nr-section-icon"><Icon size={16} /></span> : null}
          <div>
            <h3>{section.label}</h3>
            {blocking ? <p className="pcr-section-todo">{blocking} to fix before posting</p> : null}
          </div>
        </div>
        {hasEssential && hidden ? (
          <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => setShowAll((v) => !v)}>
            {showAll ? <><ChevronUp size={15} /> Fewer fields</> : <><ChevronDown size={15} /> More fields</>}
          </button>
        ) : null}
      </header>
      <div className="nr-grid">
        <LayoutItems items={layout} ctx={ctx} at={{}} showAll={showAll || !hasEssential} />
      </div>
    </section>
  );
}

function LayoutItems({ items, ctx, at, showAll }) {
  return items
    .filter((item) => showAll || item.essential)
    // A signature row's image fields are shown as the signature itself (RepeatGroup).
    .filter((item) => !(item.type === "field" && SIGNATURE_FILE_FIELDS.includes(item.field.el)))
    // The employer is edited in the workers' comp card (PcrWorkersComp).
    .filter((item) => item.name !== EMPLOYER_GROUP)
    .map((item) => {
      if (item.type === "field") {
        if (LISTED_FIELDS[item.field.el] && listedFieldOptions(item.field.el, ctx.crewUnitLists).length) {
          return <ListedField key={item.field.el} field={item.field} ctx={ctx} at={at} />;
        }
        return <LeafEditor key={item.field.el} field={item.field} ctx={ctx} at={at} />;
      }
      if (item.repeating) return <RepeatGroup key={item.name} item={item} ctx={ctx} at={at} showAll={showAll} />;
      return (
        <fieldset key={item.name} className="pcr-group nr-wide">
          <legend>{item.label}</legend>
          <div className="nr-grid">
            {item.name === DESTINATION_GROUP ? <DestinationPicker ctx={ctx} /> : null}
            <LayoutItems items={item.children} ctx={ctx} at={at} showAll={showAll} />
          </div>
        </fieldset>
      );
    });
}

/**
 * The department's destinations (Form settings) by name: picking one fills in the destination fields below, which
 * the crew can still change; "Other / not listed" leaves them free to type (destinations.js).
 */
function DestinationPicker({ ctx }) {
  const { schema, pcr, setPcr, readOnly, destinations } = ctx;
  const [other, setOther] = useState(false);
  const options = useMemo(() => destinationOptions(destinations), [destinations]);
  if (!options.length) return null;
  const matched = matchedDestinationId(schema, pcr, destinations);
  const value = matched || (other || hasDestination(schema, pcr) ? OTHER_DESTINATION : "");
  const pick = (id) => {
    if (id === OTHER_DESTINATION) {
      setOther(true);
      setPcr((current) => clearListedDestination(schema, current, destinations));
      return;
    }
    setOther(false);
    const entry = destinations.find((d) => d.id === id);
    if (entry) setPcr((current) => applyDestination(schema, current, entry));
  };
  return (
    <label className="nr-field nr-wide pcr-dest-picker">
      <span className="nr-label">Destination</span>
      <select className="nr-input" value={value} disabled={readOnly} onChange={(e) => pick(e.target.value)} aria-label="Choose the destination">
        <option value="" disabled>Choose a destination…</option>
        {options.map((o) => <option key={o.value} value={o.value} title={o.detail}>{o.label}</option>)}
        <option value={OTHER_DESTINATION}>Other / not listed</option>
      </select>
      <span className="nr-help">
        {matched
          ? "Filled in from your department's list. Change anything below if you need to."
          : value === OTHER_DESTINATION ? "Not on your department's list: type the destination in below." : "Picking one fills in the name, address and type below."}
      </span>
    </label>
  );
}

/**
 * A unit number, call sign, crew member or device field as a drop-down of the department's list (Form settings,
 * crewUnitLists.js). Picking fills in the NEMSIS field (a unit also its call sign and capability; a crew member also
 * their level). "Other / not listed" shows the field itself to type in.
 */
function ListedField({ field, ctx, at }) {
  const { schema, pcr, setPcr, readOnly, crewUnitLists: lists, update } = ctx;
  const [other, setOther] = useState(false);
  const spec = LISTED_FIELDS[field.el];
  const options = useMemo(() => listedFieldOptions(field.el, lists), [field.el, lists]);
  const matched = listedFieldValue(schema, pcr, field.el, lists, at);
  const current = readLeaf(getLeaf(schema, pcr, field.el, at));
  const typed = current.value !== undefined || Boolean(current.NV) || Boolean(current.PN);
  const value = matched || (other || typed ? OTHER_CHOICE : "");
  const unitField = field.el === UNIT_FIELDS.number || field.el === UNIT_FIELDS.callSign;
  const pick = (choice) => {
    setOther(choice === OTHER_CHOICE);
    const apply = (nemsis) => pickListedField(schema, nemsis || {}, field.el, lists, choice, at);
    // The report's unit (CAD times, lists) follows the call sign.
    if (unitField && update) {
      update((report) => {
        const nemsis = apply(report.nemsis);
        return { nemsis, unit: String(getValue(schema, nemsis, UNIT_FIELDS.callSign) ?? getValue(schema, nemsis, UNIT_FIELDS.number) ?? report.unit ?? "") };
      });
    } else {
      setPcr((nemsis) => apply(nemsis));
    }
  };
  // Plain words ("Unit number", "Crew member") unless the department renamed the field.
  const label = field.label && field.label !== field.nemsisLabel ? field.label : spec.title;
  return (
    <>
      <label className="nr-field pcr-listed-field">
        <span className="nr-label">{label}</span>
        <select className="nr-input" value={value} disabled={readOnly} onChange={(e) => pick(e.target.value)} aria-label={`Choose the ${spec.noun}`}>
          <option value="" disabled>Choose a {spec.noun}…</option>
          {options.map((o) => <option key={o.value} value={o.value} title={o.detail}>{o.detail ? `${o.label} (${o.detail})` : o.label}</option>)}
          <option value={OTHER_CHOICE}>Other / not listed</option>
        </select>
        <span className="nr-help">
          {matched ? `From your department's list. ${field.nemsisLabel || field.el}: ${current.value ?? ""}`
            : value === OTHER_CHOICE ? "Not on your department's list: type it in below." : `${field.nemsisLabel || field.el} (${field.el}).`}
        </span>
      </label>
      {value === OTHER_CHOICE ? <LeafEditor field={field} ctx={ctx} at={at} /> : null}
    </>
  );
}

/**
 * The tablet or phone the report was written on (reportDevice.js), as a card on the Devices section. Department-only:
 * not part of NEMSIS, so never sent to the state. list: settings/emsForm.reportDevices. onChange(next reportDevice).
 */
export function PcrReportDeviceCard({ value, list = [], readOnly, onChange }) {
  const pick = (id) => onChange(pickReportDevice(value, list.find((d) => d.id === id) || null));
  return (
    <section className="nr-section pcr-section">
      <header>
        <div className="nr-section-title">
          <div>
            <h3>Written on</h3>
            <p>The tablet or phone this report was written on. Kept for your department only; not part of NEMSIS, so it isn't sent to the state.</p>
          </div>
        </div>
      </header>
      <div className="nr-grid">
        {list.length ? (
          <label className="nr-field">
            <span className="nr-label">Tablet or phone</span>
            <select className="nr-input" value={value?.listedId || ""} disabled={readOnly} onChange={(e) => pick(e.target.value)}>
              <option value="">{value?.detected ? `Not on the list (${value.detected})` : "Not on the list"}</option>
              {list.map((d) => <option key={d.id} value={d.id}>{d.assetTag ? `${d.name} (asset tag ${d.assetTag})` : d.name}</option>)}
            </select>
            <span className="nr-help">{value?.detected ? `Detected: ${value.detected}${value.app ? ` · started in ${value.app}` : ""}.` : "Not recorded when the report started."}</span>
          </label>
        ) : (
          <p className="nr-help">{reportDeviceLabel(value) || "Not recorded"}{value?.app ? ` · started in ${value.app}` : ""}</p>
        )}
      </div>
    </section>
  );
}

function RepeatGroup({ item, ctx, at, showAll }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const rows = groupRows(schema, pcr, item.name, at);
  const signatures = item.name === SIGNATURE_GROUP;
  // The patient and receiving facility signatures have their own cards (PcrSignatureCards); the rest are listed here.
  // So are the workers' comp insurance row and the employer (the workers' comp card).
  const workersCompRow = item.name === INSURANCE_GROUP ? workersCompRowIndex(schema, pcr, ctx.workersComp) : -1;
  const skip = signatures ? roleRowIndexes(schema, pcr) : workersCompRow >= 0 ? [workersCompRow] : [];
  const shown = (rows.length ? rows : item.required ? [{}] : []).map((_, index) => index).filter((index) => !skip.includes(index));
  const label = signatures ? "Other signature" : item.label;
  // An insurance row goes through removeInsuranceRow so the workers' comp row stays the one the card tracks.
  const remove = (index) => (item.name === INSURANCE_GROUP && ctx.update
    ? ctx.update((current) => {
      const next = removeInsuranceRow(schema, current.nemsis || {}, current.workersComp, index);
      return { nemsis: next.pcr, workersComp: next.notes };
    })
    : setPcr((current) => removeGroupRow(schema, current, item.name, index, at)));
  const add = () => setPcr((current) => {
    const prefill = PREFILL_NOW[item.name];
    const row = prefill ? { [prefill]: nemsisDateTime() } : {};
    // A required first row is shown before it is stored: store it, then add the next.
    const base = rows.length || !item.required ? current : addGroupRow(schema, current, item.name, {}, at).pcr;
    return addGroupRow(schema, base, item.name, row, at).pcr;
  });
  // A repeat of the latest vital set, timed now, for the crew to update (pcrFlowchart copyLastVitalSet).
  const copyLast = item.name === VITALS && rows.length ? () => setPcr((current) => copyLastVitalSet(schema, current)?.pcr ?? current) : null;
  // Top-level rows get an anchor so the treatment flowchart can jump to them.
  const topLevel = !Object.keys(at || {}).length;
  return (
    <div className="pcr-repeat nr-wide">
      {shown.map((index, position) => {
        const here = { ...at, [item.name]: index };
        return (
          <fieldset key={index} className="pcr-group" id={topLevel ? flowchartRowId(item.name, index) : undefined}>
            <legend>
              <span>{label}{shown.length > 1 ? ` ${position + 1}` : ""}</span>
              {!readOnly && rows.length ? (
                <button type="button" className="nr-icon-btn" aria-label={`Remove ${label} ${position + 1}`} title="Remove" onClick={() => remove(index)}>
                  <Trash2 size={15} />
                </button>
              ) : null}
            </legend>
            <div className="nr-grid">
              <LayoutItems items={item.children} ctx={ctx} at={here} showAll={showAll} />
              {item.name === SIGNATURE_GROUP ? <SignatureView ctx={ctx} at={here} /> : null}
            </div>
          </fieldset>
        );
      })}
      {!readOnly ? (
        <div className="nr-actions">
          <button type="button" className="nr-btn nr-btn-soft pcr-add-row" onClick={add}><Plus size={15} /> Add {label.toLowerCase()}</button>
          {item.name === PROCEDURE_GROUP && !Object.keys(at || {}).length ? <CommonProcedurePicker ctx={ctx} /> : null}
          {copyLast ? (
            <button type="button" className="nr-btn nr-btn-ghost pcr-add-row" onClick={copyLast} title="Add a set with the latest set's values, timed now. Update anything that changed.">
              <CopyPlus size={15} /> Copy last set
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The department's common procedures (Form settings): picking one adds a procedure row timed now. */
function CommonProcedurePicker({ ctx }) {
  const { schema, setPcr, commonProcedures } = ctx;
  const options = useMemo(() => commonProcedureOptions(commonProcedures), [commonProcedures]);
  if (!options.length) return null;
  return (
    <select
      className="nr-input pcr-common-procedure"
      aria-label="Add a common procedure"
      value=""
      onChange={(event) => {
        const code = event.target.value;
        if (code) setPcr((current) => addCommonProcedure(schema, current, code).pcr);
      }}
    >
      <option value="">Add a common procedure…</option>
      {options.map((o) => <option key={o.code} value={o.code} title={o.nemsisLabel}>{o.label}</option>)}
    </select>
  );
}

/**
 * eProcedures.03 by name: crews search and pick procedure names (the department's own names, then the NEMSIS list),
 * and the SNOMED code behind the name is stored without being shown. Text that matches no name is left as typed
 * until it does, and goes back to the stored procedure's name when the field loses focus.
 */
function ProcedureNameInput({ listId, disabled, code, commonProcedures, onChange }) {
  const stored = String(code ?? "");
  const storedName = procedureDisplayName(stored, commonProcedures) || (stored ? "Procedure not on the NEMSIS list" : "");
  const [draft, setDraft] = useState(null);
  const names = useMemo(() => procedureNameOptions(commonProcedures), [commonProcedures]);
  return (
    <>
      <TextInput
        disabled={disabled}
        value={draft ?? storedName}
        list={listId}
        placeholder="Search procedures"
        onChange={(text) => {
          setDraft(text);
          if (!text.trim()) { onChange(""); return; }
          const next = procedureCodeForName(text, commonProcedures);
          if (next) onChange(next);
        }}
        onBlur={() => setDraft(null)}
      />
      <datalist id={listId}>{names.map((n) => <option key={n.code} value={n.label} />)}</datalist>
    </>
  );
}

function SignatureView({ ctx, at }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const image = signatureImage(schema, pcr, at);
  return (
    <div className="nr-field nr-wide">
      <span className="nr-label">Signature</span>
      <SignatureBox
        image={image}
        readOnly={readOnly}
        onSave={(dataUrl) => setPcr((current) => setSignature(schema, current, at, { dataUrl }))}
        onRemove={() => setPcr((current) => clearSignature(schema, current, at))}
      />
    </div>
  );
}

export function LeafEditor({ field, ctx, at }) {
  const { schema, pcr, setPcr, issues, readOnly } = ctx;
  const listId = useId();
  const raw = getLeaf(schema, pcr, field.el, at);
  const path = fieldPath(schema, field.el, at);
  const fieldIssues = issues.filter((i) => i.path === path || i.path.startsWith(`${path}[`) || i.path.startsWith(`${path}.`));
  const error = fieldIssues.find((i) => i.severity === "error")?.message;
  const write = (value) => setPcr((current) => setLeaf(schema, current, field.el, value, at));

  // Repeating fields hold a list; not-recorded / pertinent negative apply to the field as a whole.
  const values = field.repeating ? (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]) : null;
  const single = field.repeating ? readLeaf(values.find((v) => readLeaf(v).NV || readLeaf(v).PN)) : readLeaf(raw);
  const plainValues = field.repeating ? values.map((v) => readLeaf(v).value).filter((v) => v !== undefined) : [];
  const notValue = single.NV || "";
  const pertinentNegative = single.PN || "";
  const disabled = readOnly || Boolean(notValue);

  const options = useMemo(() => (field.options || []).map((o) => ({ value: o.code, label: o.label, pinned: o.pinned })), [field.options]);
  const pinned = options.some((o) => o.pinned);

  const setValue = (value) => {
    if (field.repeating) write(Array.isArray(value) ? value : [value].filter(Boolean));
    else write(composeLeaf(raw, { value: value === "" ? undefined : value, NV: undefined }));
  };
  // A place pick; a new state also clears the address's county and city from the old state (places.js).
  const setPlace = (value) => setPcr((current) => {
    const read = (el) => readLeaf(getLeaf(schema, current, el, at)).value;
    let next = setLeaf(schema, current, field.el, composeLeaf(getLeaf(schema, current, field.el, at), { value: value === "" ? undefined : value, NV: undefined }), at);
    if (field.place === "state") for (const el of placesToClear(field.el, value, read)) next = setLeaf(schema, next, el, undefined, at);
    return next;
  });
  const setNot = (choice) => {
    const [kind, code] = choice.split(":");
    if (field.repeating) {
      write(!code ? plainValues : kind === "NV" ? [{ NV: code }] : [{ PN: code }]);
      return;
    }
    if (!code) write(composeLeaf(raw, { NV: undefined, PN: undefined }));
    else if (kind === "NV") write({ NV: code });
    else write(composeLeaf(raw, { PN: code, NV: undefined }));
  };

  // States, counties, cities and countries: picked by name, saved as the NEMSIS code (places.js).
  const placeState = field.place === "city" || field.place === "county"
    ? placeStateFor(field.el, (el) => readLeaf(getLeaf(schema, pcr, el, at)).value) || (field.place === "county" ? countyState(single.value) : "")
    : "";

  let input;
  switch (field.place ? "place" : field.kind) {
    case "place":
      input = <PlacePicker kind={field.place} stateFips={placeState} value={single.value} disabled={disabled} notValue={notValue} onChange={setPlace} />;
      break;
    case "select":
      input = (
        <Picker
          value={single.value !== undefined ? String(single.value) : ""}
          options={options}
          disabled={disabled}
          placeholder={notValue ? "Not recorded" : "Choose…"}
          groupBy={pinned ? (o) => (o.pinned ? "Common" : "All choices") : undefined}
          onChange={(value) => setValue(value)}
        />
      );
      break;
    case "multiselect":
      input = <Picker multiple value={plainValues.map(String)} options={options} disabled={disabled} placeholder={notValue ? "Not recorded" : "Choose one or more…"} onChange={(picked) => setValue(picked)} />;
      break;
    case "datetime":
      input = (
        <div className="pcr-inline">
          <TextInput type="datetime-local" step="1" disabled={disabled} value={toLocalInput(single.value)} onChange={(value) => setValue(fromLocalInput(value))} />
          {!disabled ? <button type="button" className="nr-btn nr-btn-soft" title="Set to now" onClick={() => setValue(nemsisDateTime())}><Clock size={15} /> Now</button> : null}
        </div>
      );
      break;
    case "date":
      input = <TextInput type="date" disabled={disabled} value={single.value ?? ""} onChange={setValue} />;
      break;
    case "number":
      input = field.el === WEIGHT_EL
        ? <WeightInputs disabled={disabled} value={single.value} onChange={setValue} />
        : field.el === PROCEDURE_EL
          ? (
            <ProcedureNameInput listId={listId} disabled={disabled} code={single.value} commonProcedures={ctx.commonProcedures} onChange={setValue} />
          )
          : <TextInput inputMode="decimal" disabled={disabled} value={single.value ?? ""} min={field.min} max={field.max} onChange={(value) => setValue(value.trim())} />;
      break;
    case "textarea":
      input = <TextArea disabled={disabled} value={single.value ?? ""} onChange={setValue} rows={field.el === "eNarrative.01" ? 12 : 3} />;
      break;
    case "file":
      input = <small className="nr-help">Files are attached on the crew's device.</small>;
      break;
    default:
      input = field.repeating ? (
        <TextInput disabled={disabled} value={plainValues.join(", ")} placeholder={field.phone ? "555-555-5555 (separate more with commas)" : "Separate with commas"} type={field.phone ? "tel" : "text"} onChange={(value) => setValue(value.split(",").map((v) => (field.phone ? nemsisPhone(v.trim()) : v.trim())).filter(Boolean))} />
      ) : (
        <>
          <TextInput
            disabled={disabled}
            value={single.value ?? ""}
            maxLength={field.maxLength}
            list={field.choices?.length ? listId : undefined}
            placeholder={field.choices?.length ? "Choose or type…" : field.phone ? "555-555-5555" : undefined}
            type={field.phone ? "tel" : "text"}
            onChange={field.phone ? (value) => setValue(nemsisPhone(value)) : setValue}
          />
          {field.choices?.length ? <datalist id={listId}>{field.choices.map((c) => <option key={c} value={c} />)}</datalist> : null}
        </>
      );
  }

  // The "Not documented…" picker only in History and Assessment (pcrModel notValueChoices / pertinentNegativeChoices).
  const nvChoices = notValueChoices(field, notValue);
  const pnChoices = pertinentNegativeChoices(field, pertinentNegative);
  const notOptions = [...nvChoices.map((o) => ({ ...o, kind: "NV" })), ...pnChoices.map((o) => ({ ...o, kind: "PN" }))];
  const attrDefs = (field.attrs || []).filter((a) => a.codes?.length && !field.repeating);
  const nemsisRequired = field.usage === "Mandatory" || field.usage === "Required";
  // Under the procedure name: the NEMSIS name when the department uses its own name (names only, never the code).
  const procedureHint = field.el === PROCEDURE_EL ? procedureCodeHint(single.value, ctx.commonProcedures) : "";
  const codeName = procedureHint && procedureHint !== procedureDisplayName(single.value, ctx.commonProcedures) ? procedureHint : "";
  const help = (field.place && error ? placeError(field) : error) || codeName || field.help || (field.definition && field.definition.length < 170 ? field.definition : "");
  const wide = field.kind === "textarea" || field.kind === "multiselect";
  return (
    <Field
      label={<>{field.label} <small className="pcr-el" title={field.label !== field.nemsisLabel ? `NEMSIS: ${field.nemsisLabel}` : "NEMSIS element"}>{field.el}</small></>}
      required={nemsisRequired || field.departmentRequired}
      missing={Boolean(error)}
      wide={wide}
      help={help}
    >
      {input}
      {attrDefs.map((def) => (
        <label key={def.n} className="pcr-attr">
          <span>{ATTRIBUTE_NAMES[def.n] ?? def.n}</span>
          <select className="nr-input" disabled={readOnly} value={single.attrs?.[def.n] ?? ""} onChange={(event) => write(composeLeaf(raw, { attrs: { ...(single.attrs || {}), [def.n]: event.target.value } }))}>
            <option value="">—</option>
            {def.codes.map((code) => <option key={code} value={code}>{attributeCodeLabel(code)}</option>)}
          </select>
        </label>
      ))}
      {notOptions.length && !readOnly ? (
        <select
          className="nr-input pcr-not"
          aria-label={pnChoices.length ? `${field.label}: not recorded or pertinent negative` : `${field.label}: not recorded`}
          value={notValue ? `NV:${notValue}` : pertinentNegative ? `PN:${pertinentNegative}` : ""}
          onChange={(event) => setNot(event.target.value)}
        >
          <option value="">{notValue || pertinentNegative ? "Clear" : pnChoices.length ? "Not documented / pertinent negative…" : "Not documented…"}</option>
          {notOptions.map((o) => <option key={`${o.kind}:${o.code}`} value={`${o.kind}:${o.code}`}>{o.label}</option>)}
        </select>
      ) : readOnly && (notValue || pertinentNegative) ? (
        <small className="nr-help">{[...field.nv, ...field.pn].find((o) => o.code === (notValue || pertinentNegative))?.label}</small>
      ) : null}
    </Field>
  );
}

const PLACE_WORDS = { state: "state", county: "county", city: "city or town", country: "country" };

/** Under a place field with a problem: what to do, not the NEMSIS rule ("must be a positive whole number"). */
function placeError(field) {
  return `Choose the ${PLACE_WORDS[field.place]} from the list.`;
}

/**
 * A state, county, city or country by name. Counties and cities list the places in the address's state (or the
 * incident's state until one is chosen). A saved value that isn't on the list (typed before this was a list) shows
 * as it was saved until it's picked again.
 */
function PlacePicker({ kind, stateFips, value, disabled, notValue, onChange }) {
  const needsState = kind === "city" || kind === "county";
  const stateData = useStatePlaces(needsState ? stateFips : "");
  const options = useMemo(() => {
    const list = placeOptions(kind, stateData);
    const saved = value === undefined || value === null ? "" : String(value);
    // Keep a saved value the list doesn't have, so it still shows (and can be replaced).
    return saved && !list.some((o) => o.value === saved) ? [{ value: saved, label: placeName(kind, saved, stateData) || saved }, ...list] : list;
  }, [kind, stateData, value]);
  const waiting = needsState && !stateFips;
  return (
    <Picker
      value={value !== undefined && value !== null ? String(value) : ""}
      options={options}
      disabled={disabled || waiting}
      placeholder={notValue ? "Not recorded" : waiting ? "Choose the state first" : needsState && !stateData ? "Loading…" : "Choose or search…"}
      onChange={(picked) => onChange(picked)}
    />
  );
}

/** Patient weight in kilograms and pounds side by side: either one fills in the other (stored in kg, eExam.01). */
function WeightInputs({ value, onChange, disabled }) {
  const pair = useWeightPair(value, onChange);
  return (
    <div className="pcr-weight">
      <label className="pcr-weight-unit">
        <TextInput inputMode="decimal" disabled={disabled} value={pair.kg} aria-label="Weight in kilograms" onChange={pair.onKg} />
        <span>kg</span>
      </label>
      <label className="pcr-weight-unit">
        <TextInput inputMode="decimal" disabled={disabled} value={pair.lb} aria-label="Weight in pounds" onChange={pair.onLb} />
        <span>lb</span>
      </label>
    </div>
  );
}
