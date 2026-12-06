/**
 * FORGE FIELD patient care report (ePCR), NEMSIS 3.5.1.
 *
 * Charted section by section; every field comes from the NEMSIS schema (src/lib/nemsis/pcrModel.js), with the
 * Mandatory, Required and national fields shown first and the rest under "More fields". Saved on the device
 * (encrypted) as you type, sent when there's signal. Posting is blocked until NEMSIS validation has no errors.
 */
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, Clock, CopyPlus, GitCommitVertical, Loader2, Lock, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { version as APP_VERSION } from "../../../package.json";
import { useField, useRecordForm } from "../fieldContext.jsx";
import { describePcr, fieldPcrNumber, newPcrRecordData } from "../fieldPcr.js";
import { reopenIfUnlocked } from "../fieldPcrReopen.js";
import { dispatchPrefill, recentDispatches } from "../fieldDispatch.js";
import { refItems } from "../fieldRefData.js";
import {
  PCR_SECTIONS,
  SIGNATURE_FILE_FIELDS,
  SIGNATURE_GROUP,
  addGroupRow,
  composeLeaf,
  fieldPath,
  fillRecordDefaults,
  fromLocalInput,
  getLeaf,
  getValue,
  groupRows,
  nemsisDateTime,
  postCheck,
  removeGroupRow,
  sectionForPath,
  sectionLayout,
  sectionProgress,
  setLeaf,
  toLocalInput,
  notValueChoices,
  pertinentNegativeChoices,
  ATTRIBUTE_NAMES,
  attributeCodeLabel,
} from "../../lib/nemsis/pcrModel.js";
import { readLeaf } from "../../lib/nemsis/schema.js";
import { PCR_REPORTING_SECTIONS, applyFormDefaults, customizeLayout, normalizePcrForm, visibleSections, withDepartmentIssues } from "../../lib/pcr/pcrForm.js";
import { Banner, Field, PickerButton, PickerSheet, Screen, Section, TextArea, TextInput, cx, formatWhen } from "../ui.jsx";
import { UnitField } from "./common.jsx";
import SignaturePad from "./SignaturePad.jsx";
import { nemsisPhone } from "../../lib/nemsis/phone.js";
import { NEMSIS_PROCEDURES, PROCEDURE_EL, PROCEDURE_GROUP } from "../../lib/nemsis/procedureList.js";
import { DESTINATION_GROUP, OTHER_DESTINATION, applyDestination, clearListedDestination, destinationOptions, hasDestination, matchedDestinationId } from "../../lib/pcr/destinations.js";
import {
  DEVICE_FIELDS,
  DEVICE_GROUP,
  LISTED_FIELDS,
  OTHER_CHOICE,
  UNIT_FIELDS,
  applyShiftExtras,
  isShiftActive,
  listedFieldOptions,
  listedFieldValue,
  pickListedField,
  resolveShift,
  shiftReportInput,
} from "../../lib/pcr/crewUnitLists.js";
import { APP_NAMES, newReportDevice, pickReportDevice, reportDeviceLabel } from "../../lib/pcr/reportDevice.js";
import { addCommonProcedure, commonProcedureOptions, procedureCodeHint, procedureDisplayName } from "../../lib/pcr/commonProcedures.js";
import PcrSignatureCards from "./PcrSignatureCards.jsx";
import PcrRefusalCard from "./PcrRefusalCard.jsx";
import PcrWorkersComp from "./PcrWorkersComp.jsx";
import PcrAnatomy from "./PcrAnatomy.jsx";
import { reconcileAreaNormals } from "../../lib/pcr/pcrAnatomy.js";
import { roleRowIndexes } from "../../lib/pcr/pcrSignatures.js";
import { EMPLOYER_GROUP, INSURANCE_GROUP, removeInsuranceRow, workersCompRowIndex } from "../../lib/pcr/pcrWorkersComp.js";
import { WEIGHT_EL } from "../../lib/nemsis/weight.js";
import { countyState, placeName, placeOptions, placeStateFor, placesToClear } from "../../lib/nemsis/places.js";
import { useStatePlaces } from "../../lib/nemsis/usePlaces.js";
import { useWeightPair } from "../../components/pcr/useWeightPair.js";
import PcrBillingPhotos from "./PcrBillingPhotos.jsx";
import PcrFlowchart from "./PcrFlowchart.jsx";
import { VITALS, copyLastVitalSet, flowchartRowId } from "../../lib/pcr/pcrFlowchart.js";

/** The treatment flowchart is shown in place of a section (it isn't a NEMSIS section). */
const FLOWCHART = "flowchart";

/** The NEMSIS schema is large (≈1 MB of JSON): load it when a report is opened, not with the app. */
function useNemsisSchema() {
  const [state, setState] = useState({ schema: null, error: "" });
  useEffect(() => {
    let active = true;
    import("../../lib/nemsis/index.js")
      .then((mod) => active && setState({ schema: mod.nemsisSchema, error: "" }))
      .catch(() => active && setState({ schema: null, error: "The ePCR couldn't load. Open the app once with signal so it's available offline." }));
    return () => {
      active = false;
    };
  }, []);
  return state;
}

/** Before an existing report opens, reopen it if a supervisor unlocked it in the RMS (needs signal). */
function useUnlockCheck(localId) {
  const { snapshot, online, toast } = useField();
  const [done, setDone] = useState(!localId || !online);
  useEffect(() => {
    if (done) return undefined;
    let active = true;
    reopenIfUnlocked({ departmentId: snapshot.departmentId, localId }).then((reopened) => {
      if (!active) return;
      if (reopened) toast("A supervisor unlocked this report. You can edit it again.", "ok");
      setDone(true);
    });
    return () => {
      active = false;
    };
  }, []); // once, when the report is opened
  return done;
}

export default function PcrFormScreen({ params = {} }) {
  const { back, emsShiftLoaded } = useField();
  const { schema, error } = useNemsisSchema();
  const unlockChecked = useUnlockCheck(params.localId);
  const { refData } = useField();
  // A new report can start from a recent dispatch (Active911): times, address and location filled in.
  const dispatches = useMemo(() => (params.localId ? [] : recentDispatches(refItems(refData, "dispatches"))), [params.localId, refData]);
  const [start, setStart] = useState(params.localId ? { chosen: true } : null);
  if (!schema || !unlockChecked || (!params.localId && !emsShiftLoaded)) {
    return (
      <Screen title="Patient care report" onBack={back}>
        {error ? <Banner tone="warn" icon={<AlertTriangle size={22} />}>{error}</Banner> : (
          <div className="fa-map-loading" style={{ minHeight: 200 }}><Loader2 size={24} className="fa-spin" /></div>
        )}
      </Screen>
    );
  }
  if (!start && dispatches.length) {
    return <DispatchPicker dispatches={dispatches} onPick={(dispatch) => setStart({ chosen: true, dispatch })} onBlank={() => setStart({ chosen: true })} />;
  }
  return <PcrEditor schema={schema} params={params} dispatch={start?.dispatch ?? null} />;
}

function DispatchPicker({ dispatches, onPick, onBlank }) {
  const { back } = useField();
  return (
    <Screen title="New patient care report" onBack={back}>
      <Section title="Start from a dispatch" hint="Fills in when your unit was notified, the scene address and location. You can change them.">
        <div className="fa-list">
          {dispatches.map((dispatch) => (
            <button key={dispatch.id} type="button" className="fa-row" onClick={() => onPick(dispatch)}>
              <span className="fa-row-text">
                <strong>{dispatch.description}</strong>
                <small>{[formatWhen(dispatch.sentAt), dispatch.address, dispatch.city, dispatch.units && `Units: ${dispatch.units}`].filter(Boolean).join(" · ")}</small>
              </span>
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          ))}
        </div>
      </Section>
      <button type="button" className="fa-btn fa-btn-secondary fa-btn-block" onClick={onBlank}>Start a blank report</button>
    </Screen>
  );
}

const PREFILL_NOW = { "eVitals.VitalGroup": "eVitals.01", "eMedications.MedicationGroup": "eMedications.01", "eProcedures.ProcedureGroup": "eProcedures.01" };

function PcrEditor({ schema, params, dispatch = null }) {
  const { snapshot, back, caps, online, config, recent, emsShift, thisReportDevice } = useField();
  // The department's form settings (RMS Patient Care Reports → Form settings).
  const pcrForm = useMemo(() => normalizePcrForm(config?.emsForm), [config]);
  const [initial] = useState(() => {
    // Today's crew and unit (the EMS card's "Crew and unit"), when set on this device.
    const form = normalizePcrForm(config?.emsForm);
    const shift = isShiftActive(emsShift) ? resolveShift(emsShift, form) : null;
    const fromShift = shiftReportInput(shift);
    const record = newPcrRecordData(schema, {
    uuid: globalThis.crypto.randomUUID(),
    number: fieldPcrNumber(),
    softwareVersion: APP_VERSION,
    uid: snapshot.uid,
    agency: { number: config?.ems?.agencyNumber || "", name: config?.ems?.agencyName || snapshot.departmentName || "" },
    unit: fromShift.unit || (recent.unit ? { callSign: recent.unit, vehicleNumber: recent.unit } : undefined),
    crew: fromShift.crew,
    // The tablet or phone it's written on: detected, and the listed one this device was set to (not NEMSIS).
    reportDevice: newReportDevice({ app: APP_NAMES.field, nav: globalThis.navigator || {}, listed: form.reportDevices.find((d) => d.id === thisReportDevice) || null }),
    cad: { notified: params.notified || "", ...dispatchPrefill(dispatch) },
    });
    return { ...record, nemsis: applyShiftExtras(schema, applyFormDefaults(schema, record.nemsis, form), shift) };
  });
  const form = useRecordForm({ kind: "pcr", localId: params.localId, initialData: initial, describe: describePcr, validate: () => ({}) });
  const { data, update, submit, saving, existingStatus, loaded } = form;
  const [sectionId, setSectionId] = useState(params.section || "dispatch");
  const [showAll, setShowAll] = useState(false);
  const [showIssues, setShowIssues] = useState(false);

  const pcr = data.nemsis || {};
  const deferredPcr = useDeferredValue(pcr);
  const check = useMemo(
    () => withDepartmentIssues(postCheck(schema, deferredPcr), schema, deferredPcr, pcrForm, { signatureNotes: data.signatureNotes, refusal: data.refusal }),
    [schema, deferredPcr, pcrForm, data.signatureNotes, data.refusal],
  );
  const progress = useMemo(() => sectionProgress(schema, deferredPcr), [schema, deferredPcr]);
  const sections = useMemo(() => visibleSections(schema, pcrForm, { canViewReporting: Boolean(caps.pcrReporting) }), [schema, pcrForm, caps.pcrReporting]);
  const layout = useMemo(() => (sectionId === FLOWCHART ? [] : customizeLayout(sectionLayout(schema, sectionId), pcrForm)), [schema, sectionId, pcrForm]);
  const hasEssential = layout.some((item) => item.essential);

  const posted = data.status === "posted";
  const readOnly = !caps.pcr || existingStatus === "syncing" || (posted && existingStatus === "synced");
  const setPcr = (fn) => update((current) => ({ nemsis: fn(current.nemsis || {}) }));
  // The department's crew members, units and devices: drop-downs on the Crew, Response and Devices sections. A new
  // device row starts with today's monitor.
  const crewUnitLists = useMemo(() => ({ crewMembers: pcrForm.crewMembers, units: pcrForm.units, devices: pcrForm.devices }), [pcrForm]);
  const shiftDevice = useMemo(() => (isShiftActive(emsShift) ? resolveShift(emsShift, pcrForm).device : null), [emsShift, pcrForm]);
  // update and workersComp: the workers' comp row lives in NEMSIS but is tracked in report.workersComp (pcrWorkersComp.js).
  const ctx = { schema, pcr, setPcr, issues: check.issues, readOnly, update, workersComp: data.workersComp, commonProcedures: pcrForm.commonProcedures, destinations: pcrForm.destinations, crewUnitLists, shiftDevice };
  // Assessment: an abnormal finding charted at a location replaces the whole-area Normal (pcrAnatomy.js).
  const examCtx = { ...ctx, setPcr: (fn) => setPcr((current) => reconcileAreaNormals(schema, fn(current))) };
  const setSignatureNotes = (fn) => update((current) => ({ signatureNotes: fn(current.signatureNotes || {}) }));
  const setWorkersComp = (fn) => update((current) => ({ workersComp: fn(current.workersComp || {}) }));
  const setRefusal = (fn) => update((current) => ({ refusal: fn(current.refusal || {}) }));

  // The Report section (eRecord) is filled in by the software and hidden from crews: fill any blank value when the
  // report opens for editing, so NEMSIS checks never stop someone on a field they can't see.
  useEffect(() => {
    if (!loaded || readOnly) return;
    const nemsis = data.nemsis || {};
    const filled = fillRecordDefaults(schema, nemsis, { number: data.number, softwareVersion: APP_VERSION });
    if (filled !== nemsis) setPcr(() => filled);
  }, [loaded, readOnly, schema]);

  const sectionIndex = sections.findIndex((s) => s.id === sectionId);
  // A section this person can't see (the Report section, from an issue or a link) doesn't open.
  const sectionHidden = !caps.pcrReporting && PCR_REPORTING_SECTIONS.includes(sectionId);
  const nextSection = sections[sectionIndex + 1];
  const blockingBySection = useMemo(() => {
    const out = {};
    for (const issue of check.blocking) out[sectionForPath(issue.path)] = (out[sectionForPath(issue.path)] || 0) + 1;
    return out;
  }, [check.blocking]);

  if (!loaded) return <Screen title="Patient care report" onBack={back} />;

  const goTo = (id) => {
    setSectionId(id);
    setShowAll(false);
    window.scrollTo?.({ top: 0 });
  };

  // A flowchart entry: open its section, then scroll to its row (a key time opens Times).
  const goToEntry = (entry) => {
    goTo(entry.section);
    if (!entry.group) return;
    setTimeout(() => {
      const row = document.getElementById(flowchartRowId(entry.group, entry.row));
      if (!row) return;
      row.scrollIntoView({ behavior: "smooth", block: "start" });
      row.classList.add("is-target");
      setTimeout(() => row.classList.remove("is-target"), 1600);
    }, 60);
  };

  function post() {
    if (!check.ok) {
      setShowIssues(true);
      const first = check.blocking[0];
      if (first) goTo(sectionForPath(first.path));
      return;
    }
    submit({ finalize: (current) => ({ ...current, status: "posted" }), message: "Report posted" });
  }

  return (
    <Screen
      title={data.number || "Patient care report"}
      subtitle={[posted ? "Posted" : "Draft", data.unit, "NEMSIS 3.5.1"].filter(Boolean).join(" · ")}
      onBack={back}
      wide
      footer={readOnly ? null : (
        <div className="fa-pcr-footer">
          <button type="button" className="fa-btn fa-btn-secondary" disabled={saving} onClick={() => submit({ message: online ? "Saved and sent" : "Saved — sends when there's signal" })}>
            {online ? "Save and send" : "Save"}
          </button>
          <button type="button" className={cx("fa-btn", check.ok ? "fa-btn-primary" : "fa-btn-ghost")} disabled={saving} onClick={post}>
            {check.ok ? <ShieldCheck size={20} /> : <AlertTriangle size={20} />} {check.ok ? "Post report" : `Post (${check.blocking.length} left)`}
          </button>
        </div>
      )}
    >
      <Banner tone="info" icon={<Lock size={22} />}>
        Patient information is encrypted on this phone and removed when you sign out. Only the crew on this report and
        supervisors can open it in the RMS.
      </Banner>
      {posted && existingStatus === "synced" ? (
        <Banner tone="info" icon={<CheckCircle2 size={22} />} title="Posted">This report is locked. A supervisor can unlock it for an amendment.</Banner>
      ) : null}
      {!caps.pcr ? <Banner tone="info" title="View only">Your role can't chart patient care reports.</Banner> : null}

      <nav className="fa-pcr-sections" aria-label="Report sections">
        <button
          type="button"
          className={cx("fa-chip", sectionId === FLOWCHART && "is-active")}
          aria-current={sectionId === FLOWCHART ? "step" : undefined}
          onClick={() => goTo(FLOWCHART)}
        >
          <GitCommitVertical size={16} /> Flowchart
        </button>
        {sections.map((section) => {
          const p = progress[section.id];
          const blocking = blockingBySection[section.id] || 0;
          return (
            <button
              key={section.id}
              type="button"
              className={cx("fa-chip", section.id === sectionId && "is-active", blocking && "has-error")}
              aria-current={section.id === sectionId ? "step" : undefined}
              onClick={() => goTo(section.id)}
            >
              {section.label}
              {blocking ? <span className="fa-pcr-badge is-error" aria-label={`${blocking} to fix`}>{blocking}</span>
                : p?.total ? <span className="fa-pcr-badge">{p.filled}/{p.total}</span> : null}
            </button>
          );
        })}
      </nav>

      {sectionId === "response" && !readOnly && !pcrForm.units.length ? (
        <Section>
          <UnitField
            label="Unit"
            value={data.unit}
            onChange={(unit) => update((current) => ({
              unit,
              nemsis: setLeaf(schema, setLeaf(schema, current.nemsis || {}, "eResponse.14", unit), "eResponse.13", unit),
            }))}
          />
        </Section>
      ) : null}

      {sectionId === "exam" ? <PcrAnatomy ctx={examCtx} form={pcrForm} /> : null}
      {sectionId === "payment" ? <PcrWorkersComp ctx={ctx} notes={data.workersComp} setNotes={setWorkersComp} Editor={LeafEditor} /> : null}
      {sectionId === "devices" ? (
        <ReportDeviceField
          value={data.reportDevice}
          list={pcrForm.reportDevices}
          readOnly={readOnly}
          onChange={(listed) => update((current) => ({ reportDevice: pickReportDevice(current.reportDevice, listed) }))}
        />
      ) : null}
      {sectionId === "other" ? <PcrSignatureCards ctx={ctx} notes={data.signatureNotes} setNotes={setSignatureNotes} required={pcrForm.requiredSignatures} /> : null}

      {sectionHidden ? (
        <Banner tone="info" title="Filled in automatically">
          The report number and software details are filled in for you. An admin or billing user can review them in the RMS.
        </Banner>
      ) : sectionId === FLOWCHART ? <PcrFlowchart schema={schema} pcr={pcr} onGo={goToEntry} /> : (
        <Section title={sections[sectionIndex]?.label || PCR_SECTIONS.find((s) => s.id === sectionId)?.label}>
          <LayoutItems items={layout} ctx={sectionId === "exam" ? examCtx : ctx} at={{}} showAll={showAll || !hasEssential} />
          {hasEssential ? (
            <button type="button" className="fa-btn fa-btn-ghost fa-btn-block" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Fewer fields" : "More fields"}
            </button>
          ) : null}
        </Section>
      )}

      {sectionId === "disposition" ? (
        <PcrRefusalCard ctx={ctx} refusal={data.refusal} setRefusal={setRefusal} notes={data.signatureNotes} setNotes={setSignatureNotes} form={pcrForm} />
      ) : null}

      {sectionId === "payment" ? (
        <PcrBillingPhotos localId={form.localId} attachments={form.attachments} addPhoto={form.addPhoto} removePhoto={form.removePhoto} readOnly={readOnly} />
      ) : null}

      {nextSection ? (
        <button type="button" className="fa-btn fa-btn-secondary fa-btn-block" onClick={() => goTo(nextSection.id)}>
          Next: {nextSection.label} <ChevronRight size={20} />
        </button>
      ) : null}

      <IssuesPanel check={check} open={showIssues} onToggle={() => setShowIssues((v) => !v)} onGo={goTo} />
    </Screen>
  );
}

function IssuesPanel({ check, open, onToggle, onGo }) {
  const { blocking, warnings } = check;
  return (
    <Section
      title={check.ok ? "Ready to post" : `${blocking.length} to fix before posting`}
      aside={<button type="button" className="fa-btn fa-btn-sm" onClick={onToggle}>{open ? "Hide" : "Show"}</button>}
    >
      <p className="fa-hint">
        {check.ok
          ? `NEMSIS checks pass.${warnings.length ? ` ${warnings.length} recommended field${warnings.length === 1 ? " is" : "s are"} empty and will be reported as Not Recorded.` : ""}`
          : "Required by NEMSIS. Tap one to go to it."}
      </p>
      {open ? (
        <ul className="fa-pcr-issues">
          {[...blocking, ...warnings.slice(0, 50)].map((issue, index) => (
            <li key={`${issue.path}-${issue.code}-${index}`}>
              <button type="button" className={cx("fa-pcr-issue", issue.blocking && "is-error")} onClick={() => onGo(sectionForPath(issue.path))}>
                {issue.blocking ? <AlertTriangle size={16} /> : <Clock size={16} />} {issue.message}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

function LayoutItems({ items, ctx, at, showAll }) {
  return items
    .filter((item) => showAll || item.essential)
    // A signature row's file fields are drawn as one signature pad (RepeatGroup).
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
        <fieldset key={item.name} className="fa-pcr-group">
          <legend>{item.label}</legend>
          {item.name === DESTINATION_GROUP ? <DestinationPicker ctx={ctx} /> : null}
          <LayoutItems items={item.children} ctx={ctx} at={at} showAll={showAll} />
        </fieldset>
      );
    });
}

/**
 * The department's destinations (RMS Form settings) by name: picking one fills in the destination fields below,
 * which the crew can still change; "Other / not listed" leaves them free to type (destinations.js).
 */
function DestinationPicker({ ctx }) {
  const { schema, pcr, setPcr, readOnly, destinations } = ctx;
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState(false);
  const options = useMemo(() => [
    ...destinationOptions(destinations),
    { value: OTHER_DESTINATION, label: "Other / not listed", detail: "Type the destination in" },
  ], [destinations]);
  if (options.length < 2) return null;
  const matched = matchedDestinationId(schema, pcr, destinations);
  const value = matched || (other || hasDestination(schema, pcr) ? OTHER_DESTINATION : "");
  const shown = options.find((o) => o.value === value)?.label || "";
  const pick = (id) => {
    setOpen(false);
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
    <Field
      label="Destination"
      hint={matched
        ? "Filled in from your department's list. Change anything below if you need to."
        : value === OTHER_DESTINATION ? "Not on your department's list: type the destination in below." : "Picking one fills in the name, address and type below."}
    >
      <PickerButton value={shown} placeholder="Tap to choose a destination" onClick={() => !readOnly && setOpen(true)} />
      <PickerSheet
        open={open}
        title="Destination"
        options={options}
        searchPlaceholder="Search destinations"
        onPick={pick}
        onClose={() => setOpen(false)}
        selected={value ? [value] : []}
      />
    </Field>
  );
}

/**
 * A unit number, call sign, crew member or device field as a drop-down of the department's list (RMS Form settings,
 * crewUnitLists.js). Picking fills in the NEMSIS field (a unit also its call sign and capability; a crew member also
 * their level). "Other / not listed" shows the field itself to type in.
 */
function ListedField({ field, ctx, at }) {
  const { schema, pcr, setPcr, readOnly, crewUnitLists: lists, update } = ctx;
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState(false);
  const spec = LISTED_FIELDS[field.el];
  const options = useMemo(() => [
    ...listedFieldOptions(field.el, lists),
    { value: OTHER_CHOICE, label: "Other / not listed", detail: "Type it in" },
  ], [field.el, lists]);
  const matched = listedFieldValue(schema, pcr, field.el, lists, at);
  const current = readLeaf(getLeaf(schema, pcr, field.el, at));
  const typed = current.value !== undefined || Boolean(current.NV) || Boolean(current.PN);
  const value = matched || (other || typed ? OTHER_CHOICE : "");
  const shown = options.find((o) => o.value === value)?.label || "";
  const unitField = field.el === UNIT_FIELDS.number || field.el === UNIT_FIELDS.callSign;
  const pick = (choice) => {
    setOpen(false);
    setOther(choice === OTHER_CHOICE);
    const apply = (nemsis) => pickListedField(schema, nemsis || {}, field.el, lists, choice, at);
    // The report's unit (shown in lists, remembered for next time) follows the call sign.
    if (unitField) {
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
      <Field
        label={label}
        hint={matched ? `From your department's list${current.value && current.value !== shown ? ` · ${current.value}` : ""}.`
          : value === OTHER_CHOICE ? "Not on your department's list: type it in below." : undefined}
      >
        <PickerButton value={shown} placeholder={`Tap to choose a ${spec.noun}`} onClick={() => !readOnly && setOpen(true)} />
        <PickerSheet
          open={open}
          title={label}
          options={options}
          searchPlaceholder={`Search ${spec.noun}s`}
          onPick={pick}
          onClose={() => setOpen(false)}
          selected={value ? [value] : []}
        />
      </Field>
      {value === OTHER_CHOICE ? <LeafEditor field={field} ctx={ctx} at={at} /> : null}
    </>
  );
}

/**
 * The tablet or phone the report was written on (reportDevice.js): department-only, never sent to the state.
 * Filled in when the report starts; crews can pick another listed one.
 */
function ReportDeviceField({ value, list, readOnly, onChange }) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => [
    ...(list || []).map((d) => ({ value: d.id, label: d.name, detail: d.assetTag ? `Asset tag ${d.assetTag}` : "" })),
    { value: "", label: "Not on the list", detail: value?.detected ? `Keep "${value.detected}"` : "" },
  ], [list, value?.detected]);
  const label = reportDeviceLabel(value) || "Not recorded";
  return (
    <Section title="Written on" hint="The tablet or phone this report was written on. Kept for your department only; not part of NEMSIS.">
      {list?.length ? (
        <Field label="Tablet or phone" hint={value?.detected ? `Detected: ${value.detected}${value.app ? ` · ${value.app}` : ""}` : undefined}>
          <PickerButton value={value?.name || ""} placeholder={label} onClick={() => !readOnly && setOpen(true)} />
          <PickerSheet
            open={open}
            title="Tablet or phone"
            options={options}
            searchPlaceholder="Search tablets and phones"
            onPick={(id) => { setOpen(false); onChange((list || []).find((d) => d.id === id) || null); }}
            onClose={() => setOpen(false)}
            selected={[value?.listedId || ""]}
          />
        </Field>
      ) : <p className="fa-hint">{label}{value?.app ? ` · ${value.app}` : ""}</p>}
    </Section>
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
    // A device event starts with today's monitor (the EMS card's "Crew and unit").
    if (item.name === DEVICE_GROUP && ctx.shiftDevice?.serial) row[DEVICE_FIELDS.serial] = ctx.shiftDevice.serial;
    const target = rows.length || !item.required ? addGroupRow(schema, current, item.name, row, at).pcr
      // The required first row is shown but not stored yet: store it, then add the next.
      : addGroupRow(schema, addGroupRow(schema, current, item.name, {}, at).pcr, item.name, row, at).pcr;
    return target;
  });
  // A repeat of the latest vital set, timed now, for the crew to update (pcrFlowchart copyLastVitalSet).
  const copyLast = item.name === VITALS && rows.length ? () => setPcr((current) => copyLastVitalSet(schema, current)?.pcr ?? current) : null;
  // Top-level rows get an anchor so the treatment flowchart can jump to them.
  const topLevel = !Object.keys(at || {}).length;
  return (
    <div className="fa-pcr-repeat">
      {shown.map((index, position) => {
        const here = { ...at, [item.name]: index };
        return (
          <fieldset key={index} className="fa-pcr-group" id={topLevel ? flowchartRowId(item.name, index) : undefined}>
            <legend>
              {label} {shown.length > 1 ? position + 1 : ""}
              {!readOnly && rows.length ? (
                <button type="button" className="fa-icon-btn" aria-label={`Remove ${label} ${position + 1}`} onClick={() => remove(index)}>
                  <Trash2 size={18} />
                </button>
              ) : null}
            </legend>
            <LayoutItems items={item.children} ctx={ctx} at={here} showAll={showAll} />
            {item.name === SIGNATURE_GROUP ? <SignaturePad ctx={ctx} at={here} /> : null}
          </fieldset>
        );
      })}
      {!readOnly ? (
        <div className="fa-inline-actions">
          <button type="button" className="fa-btn fa-btn-secondary" onClick={add}><Plus size={20} /> Add {label.toLowerCase()}</button>
          {item.name === PROCEDURE_GROUP && topLevel ? <CommonProcedureButton ctx={ctx} /> : null}
          {copyLast ? <button type="button" className="fa-btn fa-btn-ghost" onClick={copyLast}><CopyPlus size={20} /> Copy last set</button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** The department's common procedures (RMS Form settings): picking one adds a procedure row timed now. */
function CommonProcedureButton({ ctx }) {
  const { schema, setPcr, commonProcedures } = ctx;
  const [open, setOpen] = useState(false);
  const options = useMemo(() => commonProcedureOptions(commonProcedures).map((o) => ({
    value: o.code,
    label: o.label,
    detail: o.label !== o.nemsisLabel ? o.nemsisLabel : "",
    keywords: `${o.nemsisLabel} ${o.code}`,
  })), [commonProcedures]);
  if (!options.length) return null;
  return (
    <>
      <button type="button" className="fa-btn fa-btn-secondary" onClick={() => setOpen(true)}><Plus size={20} /> Common procedure</button>
      <PickerSheet
        open={open}
        title="Common procedures"
        options={options}
        searchPlaceholder="Search common procedures"
        onPick={(code) => { setPcr((current) => addCommonProcedure(schema, current, code).pcr); setOpen(false); }}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/** Every procedure on the NEMSIS list, for the procedure field's chooser. */
const PROCEDURE_OPTIONS = NEMSIS_PROCEDURES.map((p) => ({ value: p.code, label: p.label, detail: p.category, keywords: p.code }));

function LeafEditor({ field, ctx, at }) {
  const { schema, pcr, setPcr, issues, readOnly } = ctx;
  const [sheet, setSheet] = useState(false);
  const raw = getLeaf(schema, pcr, field.el, at);
  const path = fieldPath(schema, field.el, at);
  const fieldIssues = issues.filter((i) => i.path === path || i.path.startsWith(`${path}[`));
  const error = fieldIssues.find((i) => i.severity === "error")?.message;
  const write = (value) => setPcr((current) => setLeaf(schema, current, field.el, value, at));

  // Repeating fields hold a list of codes/values; NV/PN apply to the field as a whole.
  const values = field.repeating ? (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]) : null;
  const single = field.repeating ? readLeaf(values.find((v) => readLeaf(v).NV || readLeaf(v).PN)) : readLeaf(raw);
  const plainValues = field.repeating ? values.map((v) => readLeaf(v).value).filter((v) => v !== undefined) : [];
  const notValue = single.NV || "";
  const pertinentNegative = single.PN || "";
  const label = (code) => field.options?.find((o) => o.code === String(code))?.label ?? String(code);

  const setValue = (value) => {
    if (field.repeating) write(value.map((v) => v));
    else write(composeLeaf(raw, { value, NV: undefined }));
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
  // Crews see procedure names only; the SNOMED code is stored but never shown. The hint adds the NEMSIS name
  // when the department uses its own name for the procedure.
  const procedureName = field.el === PROCEDURE_EL ? procedureDisplayName(single.value, ctx.commonProcedures) : "";
  const procedureHint = field.el === PROCEDURE_EL ? procedureCodeHint(single.value, ctx.commonProcedures) : "";
  const codeName = procedureHint && procedureHint !== procedureName ? procedureHint : "";
  const hint = codeName || field.help || (field.definition && field.definition.length < 160 ? field.definition : "");
  const disabled = readOnly || Boolean(notValue);
  // States, counties, cities and countries: picked by name, saved as the NEMSIS code (places.js).
  const placeState = field.place === "city" || field.place === "county"
    ? placeStateFor(field.el, (el) => readLeaf(getLeaf(schema, pcr, el, at)).value) || (field.place === "county" ? countyState(single.value) : "")
    : "";
  const shownError = field.place && error ? `Choose the ${PLACE_WORDS[field.place]} from the list.` : error;

  let input;
  switch (field.place ? "place" : field.kind) {
    case "place":
      input = <PlacePicker kind={field.place} title={field.label} stateFips={placeState} value={single.value} disabled={disabled} error={shownError} onChange={setPlace} />;
      break;
    case "select":
      input = (
        <>
          <PickerButton value={single.value !== undefined ? label(single.value) : ""} onClick={() => !disabled && setSheet(true)} error={error} />
          <PickerSheet
            open={sheet}
            title={field.label}
            options={field.options.map((o) => ({ value: o.code, label: o.label, keywords: o.code }))}
            onPick={(value) => { setValue(value); setSheet(false); }}
            onClose={() => setSheet(false)}
            selected={single.value !== undefined ? [String(single.value)] : []}
          />
        </>
      );
      break;
    case "multiselect":
      input = (
        <>
          <PickerButton value={plainValues.map(label).join(", ")} onClick={() => !disabled && setSheet(true)} error={error} />
          <PickerSheet
            open={sheet}
            title={field.label}
            multiple
            options={field.options.map((o) => ({ value: o.code, label: o.label, keywords: o.code }))}
            onPick={(picked) => { setValue(picked); setSheet(false); }}
            onClose={() => setSheet(false)}
            selected={plainValues.map(String)}
          />
        </>
      );
      break;
    case "datetime":
      input = (
        <div className="fa-inline-actions">
          <input className="fa-input" type="datetime-local" step="1" disabled={disabled} value={toLocalInput(single.value)} onChange={(event) => setValue(fromLocalInput(event.target.value))} />
          {!disabled ? <button type="button" className="fa-btn fa-btn-secondary" onClick={() => setValue(nemsisDateTime())}><Clock size={18} /> Now</button> : null}
        </div>
      );
      break;
    case "date":
      input = <input className="fa-input" type="date" disabled={disabled} value={single.value ?? ""} onChange={(event) => setValue(event.target.value)} />;
      break;
    case "number":
      input = field.el === WEIGHT_EL
        ? <WeightInputs disabled={disabled} value={single.value} onChange={setValue} />
        : field.el === PROCEDURE_EL ? (
          // Search the NEMSIS procedure list by name; the code is stored but not shown.
          <>
            <PickerButton value={single.value !== undefined && single.value !== "" ? (procedureName || "Procedure not on the NEMSIS list") : ""} placeholder="Tap to choose a procedure" onClick={() => !disabled && setSheet(true)} error={error} />
            <PickerSheet
              open={sheet}
              title={field.label}
              options={PROCEDURE_OPTIONS}
              searchPlaceholder="Search procedures"
              onPick={(value) => { setValue(String(value).trim()); setSheet(false); }}
              onClose={() => setSheet(false)}
              selected={single.value !== undefined ? [String(single.value)] : []}
            />
          </>
        )
        : <TextInput inputMode="decimal" disabled={disabled} value={single.value ?? ""} min={field.min} max={field.max} onChange={(value) => setValue(value.trim())} />;
      break;
    case "textarea":
      input = <TextArea disabled={disabled} value={single.value ?? ""} onChange={setValue} rows={field.el === "eNarrative.01" ? 10 : 3} />;
      break;
    case "file":
      input = <p className="fa-hint">File attachments aren't supported on the phone yet.</p>;
      break;
    default:
      input = field.repeating
        ? <TextInput disabled={disabled} value={plainValues.join(", ")} {...(field.phone ? { type: "tel", inputMode: "tel", placeholder: "555-555-5555" } : {})} onChange={(value) => setValue(value.split(",").map((v) => (field.phone ? nemsisPhone(v.trim()) : v.trim())).filter(Boolean))} />
        : (
          <>
            <TextInput disabled={disabled} value={single.value ?? ""} maxLength={field.maxLength} {...(field.phone ? { type: "tel", inputMode: "tel", placeholder: "555-555-5555" } : {})} onChange={field.phone ? (value) => setValue(nemsisPhone(value)) : setValue} list={field.choices?.length ? `pcr-choices-${field.el}` : undefined} />
            {field.choices?.length ? <datalist id={`pcr-choices-${field.el}`}>{field.choices.map((c) => <option key={c} value={c} />)}</datalist> : null}
          </>
        );
  }

  // The "Not documented…" picker only in History and Assessment (pcrModel notValueChoices / pertinentNegativeChoices).
  const nvChoices = notValueChoices(field, notValue);
  const pnChoices = pertinentNegativeChoices(field, pertinentNegative);
  const notOptions = [...nvChoices.map((o) => ({ ...o, kind: "NV" })), ...pnChoices.map((o) => ({ ...o, kind: "PN" }))];
  const attrDefs = (field.attrs || []).filter((a) => a.codes?.length && !field.repeating);
  return (
    <Field label={`${field.label} (${field.el})`} required={field.usage === "Mandatory" || field.departmentRequired} error={shownError} hint={hint}>
      {input}
      {attrDefs.map((def) => (
        <label key={def.n} className="fa-pcr-attr">
          <span>{ATTRIBUTE_NAMES[def.n] ?? def.n}</span>
          <select className="fa-input" disabled={readOnly} value={single.attrs?.[def.n] ?? ""} onChange={(event) => write(composeLeaf(raw, { attrs: { ...(single.attrs || {}), [def.n]: event.target.value } }))}>
            <option value="">—</option>
            {def.codes.map((code) => <option key={code} value={code}>{attributeCodeLabel(code)}</option>)}
          </select>
        </label>
      ))}
      {notOptions.length && !readOnly ? (
        <select
          className="fa-input fa-pcr-not"
          aria-label={pnChoices.length ? `${field.label}: not recorded or pertinent negative` : `${field.label}: not recorded`}
          value={notValue ? `NV:${notValue}` : pertinentNegative ? `PN:${pertinentNegative}` : ""}
          onChange={(event) => setNot(event.target.value)}
        >
          <option value="">{notValue || pertinentNegative ? "Clear" : pnChoices.length ? "Not documented / pertinent negative…" : "Not documented…"}</option>
          {notOptions.map((o) => <option key={`${o.kind}:${o.code}`} value={`${o.kind}:${o.code}`}>{o.label}</option>)}
        </select>
      ) : null}
    </Field>
  );
}

const PLACE_WORDS = { state: "state", county: "county", city: "city or town", country: "country" };

/**
 * A state, county, city or country by name. Counties and cities list the places in the address's state (or the
 * incident's state until one is chosen). A saved value that isn't on the list shows as it was saved.
 */
function PlacePicker({ kind, title, stateFips, value, disabled, error, onChange }) {
  const [open, setOpen] = useState(false);
  const needsState = kind === "city" || kind === "county";
  const stateData = useStatePlaces(needsState ? stateFips : "");
  const options = useMemo(() => placeOptions(kind, stateData), [kind, stateData]);
  const saved = value === undefined || value === null ? "" : String(value);
  const waiting = needsState && !stateFips;
  const shown = saved ? placeName(kind, saved, stateData) || (needsState && !stateData && stateFips ? "Loading…" : saved) : "";
  return (
    <>
      <PickerButton
        value={shown}
        placeholder={waiting ? "Choose the state first" : `Tap to choose a ${PLACE_WORDS[kind]}`}
        onClick={() => !disabled && !waiting && setOpen(true)}
        error={error}
      />
      <PickerSheet
        open={open}
        title={title}
        options={options}
        searchPlaceholder={`Search ${kind === "city" ? "cities and towns" : kind === "county" ? "counties" : kind === "state" ? "states" : "countries"}`}
        onPick={(picked) => { onChange(picked); setOpen(false); }}
        onClose={() => setOpen(false)}
        selected={saved ? [saved] : []}
      />
    </>
  );
}

/** Patient weight in kilograms and pounds side by side: either one fills in the other (stored in kg, eExam.01). */
function WeightInputs({ value, onChange, disabled }) {
  const pair = useWeightPair(value, onChange);
  return (
    <div className="fa-pcr-weight">
      <label className="fa-pcr-weight-unit">
        <TextInput inputMode="decimal" disabled={disabled} value={pair.kg} aria-label="Weight in kilograms" onChange={pair.onKg} />
        <span>kg</span>
      </label>
      <label className="fa-pcr-weight-unit">
        <TextInput inputMode="decimal" disabled={disabled} value={pair.lb} aria-label="Weight in pounds" onChange={pair.onLb} />
        <span>lb</span>
      </label>
    </div>
  );
}
