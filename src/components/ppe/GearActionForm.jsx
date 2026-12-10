import { useRef, useState } from "react";
import { Camera } from "lucide-react";
import {
  INSPECTION_TYPES, SERVICE_LABELS, SERVICE_TYPES, STATUS_INFO, describeAssignee, describeSeat, todayIso,
} from "../../lib/ppe/ppeDisplay.js";
import {
  assignItem, assignSeat, describeError, itemFolder, newRequestId, recordFlowTest, recordHydroTest, recordService,
  reportContamination, reportProblem, setStatus, uploadPpeFile,
} from "../../lib/ppe/ppeService.js";
import AssigneeFields, { EMPTY_ASSIGNEE } from "./AssigneeFields.jsx";

export const ACTION_TITLES = {
  service: "Record care or maintenance",
  contamination: "Report contamination",
  damage: "Report damage",
  assign: "Assign",
  status: "Change status",
  flow: "Record a flow test",
  hydro: "Record a hydrostatic test",
  seat: "Apparatus seat",
};

/** Photos picked for a record. Uploaded once on the first save, so a retry doesn't upload them again. */
function usePhotos(folder) {
  const [files, setFiles] = useState([]);
  const uploaded = useRef(new Map());
  async function upload() {
    const out = [];
    for (const file of files) {
      if (!uploaded.current.has(file)) uploaded.current.set(file, await uploadPpeFile(folder, file, { imagesOnly: true }));
      out.push(uploaded.current.get(file));
    }
    return out;
  }
  const picker = (
    <label className="config-field ems-span-2">
      <span><Camera size={14} /> Photos (up to 6)</span>
      <input type="file" accept="image/*" capture="environment" multiple onChange={(e) => setFiles([...e.target.files].slice(0, 6))} />
      {files.length ? <small className="occupancy-muted">{files.length} photo{files.length === 1 ? "" : "s"} chosen</small> : null}
    </label>
  );
  return { picker, upload };
}

/**
 * One action on one item. The request id is made once when the form opens, so pressing
 * Save again after a dropped connection can't record it twice.
 */
export default function GearActionForm({
  departmentId, item, mode, providers, personnel, stations, fleetAssets, onCancel, onDone,
}) {
  const [requestId] = useState(newRequestId);
  const statusChoices = Object.keys(STATUS_INFO).filter((s) => s !== item.status && s !== "contaminated"
    && !(item.status === "contaminated" && s === "in_service"));
  const [form, setForm] = useState({
    type: "routine_inspection", result: "pass", performedOn: todayIso(), findings: "", cost: "", returnToService: true,
    performer: "in_house", providerId: "", technician: "",
    incidentNumber: "", exposureId: "", occurredOn: todayIso(), description: "", unsafe: false,
    status: statusChoices[0] || "", reason: "", note: "",
    testedOn: todayIso(), notes: "", testEquipment: "", technicianCertification: "", staticPressure: "", lowAirAlarm: "",
    retesterId: "", facility: "", testPressure: "",
    fleetAssetId: item.seat?.fleetAssetId || "", seat: item.seat?.seat || "",
  });
  const [assignee, setAssignee] = useState({ ...EMPTY_ASSIGNEE });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const photos = usePhotos(itemFolder(departmentId, item.id));
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const name = item.itemNumber;
  const inspection = INSPECTION_TYPES.includes(form.type);
  const activeProviders = (providers || []).filter((p) => p.active !== false);

  async function save(event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      let message = "";
      if (mode === "service") {
        await recordService(departmentId, item.id, requestId, {
          type: form.type, result: inspection ? form.result : "", performedOn: form.performedOn, findings: form.findings, cost: form.cost,
          returnToService: item.status === "out_for_service" && !inspection && form.returnToService,
          performedBy: form.performer === "provider" ? { kind: "provider", providerId: form.providerId, technician: form.technician } : { kind: "in_house", technician: form.technician },
          photos: await photos.upload(),
        });
        message = `${SERVICE_LABELS[form.type]} recorded for ${name}${inspection ? ` (${form.result === "pass" ? "passed" : "failed"})` : ""}.`;
      } else if (mode === "contamination") {
        await reportContamination(departmentId, item.id, requestId, {
          incidentNumber: form.incidentNumber, exposureId: form.exposureId, occurredOn: form.occurredOn, description: form.description, photos: await photos.upload(),
        });
        message = `${name} marked contaminated. Advanced cleaning is due now.`;
      } else if (mode === "damage") {
        await reportProblem(departmentId, item.id, requestId, { description: form.description, unsafe: form.unsafe, photos: await photos.upload() });
        message = `Damage reported for ${name}.`;
      } else if (mode === "assign") {
        await assignItem(departmentId, item.id, requestId, assignee, form.note);
        message = `${name} assigned.`;
      } else if (mode === "status") {
        await setStatus(departmentId, item.id, requestId, form.status, form.reason);
        message = `${name} is now ${STATUS_INFO[form.status].label.toLowerCase()}.`;
      } else if (mode === "flow") {
        await recordFlowTest(departmentId, item.id, requestId, {
          testedOn: form.testedOn, result: form.result, notes: form.notes, testEquipment: form.testEquipment, technician: form.technician,
          technicianCertification: form.technicianCertification, readings: { staticPressure: form.staticPressure, lowAirAlarm: form.lowAirAlarm },
        });
        message = `Flow test ${form.result === "pass" ? "passed" : "failed"} for ${name}.`;
      } else if (mode === "hydro") {
        await recordHydroTest(departmentId, item.id, requestId, {
          testedOn: form.testedOn, result: form.result, notes: form.notes, retesterId: form.retesterId, facility: form.facility, testPressure: form.testPressure,
        });
        message = form.result === "pass" ? `Hydrostatic test recorded for ${name}.` : `${name} failed and is retired.`;
      } else if (mode === "seat") {
        await assignSeat(departmentId, item.id, requestId, form.fleetAssetId, form.fleetAssetId ? form.seat : "");
        message = form.fleetAssetId ? `${name} is on its seat.` : `${name} is off its seat.`;
      }
      onDone(message);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  const textarea = (key, label, required = false, placeholder = "") => (
    <label className="config-field ems-span-2">
      <span>{label}{required ? " *" : ""}</span>
      <textarea rows={3} value={form[key]} onChange={set(key)} maxLength={2000} required={required} placeholder={placeholder} />
    </label>
  );
  const input = (key, label, { required = false, type = "text", ...rest } = {}) => (
    <label className="config-field">
      <span>{label}{required ? " *" : ""}</span>
      <input type={type} value={form[key]} onChange={set(key)} required={required} {...rest} />
    </label>
  );
  const passFail = (legend) => (
    <fieldset className="ems-radio-row ems-span-2">
      <legend>{legend}</legend>
      <label><input type="radio" checked={form.result === "pass"} onChange={() => setForm((p) => ({ ...p, result: "pass" }))} /> Pass</label>
      <label><input type="radio" checked={form.result === "fail"} onChange={() => setForm((p) => ({ ...p, result: "fail" }))} /> Fail</label>
    </fieldset>
  );

  return (
    <form className="ems-form ems-action-form" onSubmit={save}>
      <h3 className="ems-subhead">{ACTION_TITLES[mode]}</h3>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <div className="ems-form-grid">
        {mode === "service" ? (
          <>
            <label className="config-field">
              <span>What was done *</span>
              <select value={form.type} onChange={set("type")}>
                {SERVICE_TYPES.map((t) => <option key={t} value={t}>{SERVICE_LABELS[t]}</option>)}
              </select>
            </label>
            {input("performedOn", "Date done", { required: true, type: "date", max: todayIso() })}
            {inspection ? passFail("Result") : null}
            {textarea("findings", inspection ? "Findings" : "Details", (inspection && form.result === "fail") || ["repair", "alteration"].includes(form.type))}
            <fieldset className="ems-radio-row ems-span-2">
              <legend>Done by</legend>
              <label><input type="radio" checked={form.performer === "in_house"} onChange={() => setForm((p) => ({ ...p, performer: "in_house" }))} /> In-house</label>
              <label><input type="radio" checked={form.performer === "provider"} onChange={() => setForm((p) => ({ ...p, performer: "provider" }))} disabled={!activeProviders.length} /> A service provider</label>
            </fieldset>
            {form.performer === "provider" ? (
              <label className="config-field">
                <span>Provider *</span>
                <select value={form.providerId} onChange={set("providerId")} required>
                  <option value="">Choose</option>
                  {activeProviders.map((p) => <option key={p.id} value={p.id}>{p.name}{p.verifiedIsp ? " (verified ISP)" : ""}</option>)}
                </select>
              </label>
            ) : null}
            {input("technician", "Technician", { maxLength: 120 })}
            {input("cost", "Cost ($)", { type: "number", min: "0", step: "0.01", inputMode: "decimal" })}
            {item.status === "out_for_service" && !inspection ? (
              <label className="ems-check ems-span-2"><input type="checkbox" checked={form.returnToService} onChange={set("returnToService")} /> Put it back in service</label>
            ) : null}
            {form.type === "advanced_cleaning" && item.status === "contaminated" ? (
              <p className="ems-span-2 occupancy-muted">Recording the advanced cleaning ends the contamination.</p>
            ) : null}
            {photos.picker}
          </>
        ) : null}

        {mode === "contamination" ? (
          <>
            {input("incidentNumber", "Incident number", { required: !form.exposureId, maxLength: 60 })}
            {input("occurredOn", "Date of exposure", { required: true, type: "date", max: todayIso() })}
            {input("exposureId", "Exposure record ID", { maxLength: 120, pattern: "[A-Za-z0-9_-]+", placeholder: "From Health & Exposure, if recorded" })}
            {textarea("description", "What it was exposed to", false, "Smoke, products of combustion, body fluids, chemicals…")}
            <p className="ems-span-2 occupancy-muted">The item is marked contaminated and its advanced cleaning is due now. Bag it and keep it out of living areas until it is cleaned.</p>
            {photos.picker}
          </>
        ) : null}

        {mode === "damage" ? (
          <>
            {textarea("description", "What's wrong?", true)}
            <label className="ems-check ems-span-2"><input type="checkbox" checked={form.unsafe} onChange={set("unsafe")} /> Not safe to use: take it out of service</label>
            {photos.picker}
          </>
        ) : null}

        {mode === "assign" ? (
          <>
            <p className="ems-span-2 occupancy-muted">Now with {describeAssignee(item.assignee)}.</p>
            <div className="ems-span-2"><AssigneeFields value={assignee} onChange={setAssignee} personnel={personnel} stations={stations} /></div>
            {input("note", "Note", { maxLength: 300 })}
          </>
        ) : null}

        {mode === "status" ? (
          <>
            <label className="config-field">
              <span>New status *</span>
              <select value={form.status} onChange={set("status")} required>
                {statusChoices.map((s) => <option key={s} value={s}>{STATUS_INFO[s].label}</option>)}
              </select>
            </label>
            {textarea("reason", form.status === "retired" ? "Why it's retired" : "Reason", form.status !== "in_service" || item.status === "retired",
              form.status === "retired" ? "Reached 10 years, failed inspection and can't be repaired…" : "")}
            {form.status === "retired" ? <p className="ems-span-2 occupancy-muted">Retired gear is taken off its member or pool and its seat. Mark it so it can't be worn again.</p> : null}
            {item.status === "contaminated" ? <p className="ems-span-2 occupancy-muted">Contaminated gear goes back in service when its advanced or specialized cleaning is recorded.</p> : null}
          </>
        ) : null}

        {mode === "flow" ? (
          <>
            {input("testedOn", "Test date", { required: true, type: "date", max: todayIso() })}
            {passFail("Result")}
            {input("testEquipment", "Test bench", { maxLength: 120, placeholder: "e.g. Posi3 S/N" })}
            {input("technician", "Technician", { maxLength: 120 })}
            {input("technicianCertification", "Technician certification", { maxLength: 120 })}
            {input("staticPressure", "Static pressure (psi)", { type: "number", min: "0", step: "any" })}
            {input("lowAirAlarm", "Low air alarm (psi)", { type: "number", min: "0", step: "any" })}
            {textarea("notes", "Notes", form.result === "fail")}
          </>
        ) : null}

        {mode === "hydro" ? (
          <>
            {input("testedOn", "Test date", { required: true, type: "date", max: todayIso() })}
            {passFail("Result")}
            {input("retesterId", "Retester ID (RIN)", { maxLength: 40 })}
            {input("facility", "Facility", { maxLength: 120 })}
            {input("testPressure", "Test pressure (psi)", { type: "number", min: "0", step: "any" })}
            {textarea("notes", "Notes", form.result === "fail")}
            {form.result === "fail" ? <p className="ems-span-2 occupancy-muted">A cylinder that fails its hydrostatic test is condemned and retired.</p> : null}
          </>
        ) : null}

        {mode === "seat" ? (
          <>
            <p className="ems-span-2 occupancy-muted">{item.seat ? `Now on ${describeSeat(item.seat)}.` : "Not on a seat."}</p>
            <label className="config-field">
              <span>Apparatus</span>
              <select value={form.fleetAssetId} onChange={set("fleetAssetId")}>
                <option value="">No seat</option>
                {(fleetAssets || []).map((a) => <option key={a.id} value={a.id}>{a.unitDesignation || a.fleetNumber || a.name || a.id}</option>)}
              </select>
            </label>
            {form.fleetAssetId ? input("seat", "Seat", { required: true, maxLength: 40, placeholder: "Officer, Driver, Seat 3…" }) : null}
          </>
        ) : null}
      </div>
      <div className="ems-row-actions">
        <button type="button" className="secondary-button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}
