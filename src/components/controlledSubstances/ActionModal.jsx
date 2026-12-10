import { useEffect, useMemo, useState } from "react";
import { Modal } from "../shell/ui.jsx";
import {
  ACTIONS, DOSE_UNITS, REMOVAL_REASONS, ROUTES, availableUnits, todayIso,
} from "../../lib/controlledSubstances/reports.js";
import { describeError, listControlledMedications, newRequestId, recordControlled } from "../../lib/controlledSubstances/service.js";

const AUTO = "";

/**
 * Start one controlled substance action. The request id is made once when the dialog
 * opens, so saving again after a dropped connection can't record it twice. Actions that
 * need a witness are saved as waiting; a second member witnesses them on the Witness tab.
 */
export default function ActionModal({ departmentId, preset, containers, balances, canUse, canManage, user, onClose, onDone }) {
  const allowed = Object.entries(ACTIONS).filter(([, a]) => (a.access === "manage" ? canManage : canUse));
  const [requestId] = useState(newRequestId);
  const [type, setType] = useState(allowed.some(([k]) => k === preset.type) ? preset.type : allowed[0]?.[0] || "");
  const active = containers.filter((c) => c.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  const [form, setForm] = useState({
    containerId: preset.containerId || "",
    toContainerId: "",
    itemId: preset.itemId || "",
    lotKey: preset.lotKey || AUTO,
    quantity: "1",
    lot: "", expiration: "", supplierName: "", supplierDeaNumber: "", invoiceNumber: "", dea222Number: "", csosOrderNumber: "",
    doseAmount: "", doseUnit: "mcg", route: "", wasteAmount: "", wasteUnit: "",
    pcrId: "", pcrNumber: "", incidentNumber: "",
    reason: "", removalReason: "expired", reference: "", reverseDistributor: "",
    sealAction: "check", sealNumberSeen: "", sealIntact: true, newSealNumber: "",
    note: "",
  });
  const [counts, setCounts] = useState({});
  const [found, setFound] = useState([]);
  const [medications, setMedications] = useState([]);
  const [pcrs, setPcrs] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm((prev) => ({ ...prev, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

  const needsCatalog = type === "receive" || (type === "count" && found.length > 0);
  useEffect(() => {
    if (!needsCatalog || medications.length) return;
    listControlledMedications(departmentId).then((r) => setMedications(r.medications || [])).catch((e) => setError(describeError(e)));
  }, [needsCatalog, medications.length, departmentId]);

  // The member's own recent patient care reports, to link an administration (optional).
  useEffect(() => {
    if (type !== "administration" || pcrs !== null || !user?.uid) return;
    import("../../lib/pcrService.js")
      .then(({ listPcrs }) => listPcrs(departmentId, { uid: user.uid, readAll: false }))
      .then((list) => setPcrs(list.slice(0, 30).map((p) => ({ id: p.id, number: p.number || p.id, at: p.updatedAt || p.createdAt || "" }))))
      .catch(() => setPcrs([]));
  }, [type, pcrs, user?.uid, departmentId]);

  const container = containers.find((c) => c.id === form.containerId);
  const inContainer = balances.filter((b) => b.containerId === form.containerId && b.quantity > 0);
  const itemsHere = useMemo(() => {
    const map = new Map();
    for (const b of inContainer) if (!map.has(b.itemId)) map.set(b.itemId, b.medicationName);
    return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [inContainer]);
  const today = todayIso();
  const lots = inContainer.filter((b) => b.itemId === form.itemId && availableUnits(b) > 0
    && !(type === "administration" && b.expiration && b.expiration < today));
  const medication = medications.find((m) => m.itemId === form.itemId);
  const witnessed = ACTIONS[type]?.witness === "always" || (type === "administration" && Number(form.wasteAmount) > 0);
  const moves = ["transfer", "administration", "waste", "removal", "return"].includes(type);

  function payload() {
    const base = { requestId, type, note: form.note };
    const q = Number(form.quantity);
    if (moves && (!Number.isInteger(q) || q < 1)) throw new Error("Quantity must be a whole number of one or more.");
    if (moves && !form.itemId) throw new Error("Choose the medication.");
    if (type === "receive") {
      if (!form.containerId || !form.itemId) throw new Error("Choose the container and the medication.");
      return {
        ...base, toContainerId: form.containerId, itemId: form.itemId, quantity: q, lot: form.lot, expiration: form.expiration,
        supplierName: form.supplierName, supplierDeaNumber: form.supplierDeaNumber, invoiceNumber: form.invoiceNumber,
        dea222Number: form.dea222Number, csosOrderNumber: form.csosOrderNumber,
      };
    }
    const from = { ...base, fromContainerId: form.containerId, itemId: form.itemId, lotKey: form.lotKey, quantity: q };
    if (type === "transfer") {
      if (!form.toContainerId) throw new Error("Choose where it goes.");
      return { ...from, toContainerId: form.toContainerId, reason: form.reason };
    }
    if (type === "administration") {
      return {
        ...from, doseAmount: form.doseAmount, doseUnit: form.doseUnit, route: form.route,
        wasteAmount: form.wasteAmount, wasteUnit: form.wasteAmount ? form.wasteUnit || form.doseUnit : "",
        pcrId: form.pcrId, pcrNumber: form.pcrNumber, incidentNumber: form.incidentNumber,
      };
    }
    if (type === "waste") return { ...from, reason: form.reason, wasteAmount: form.wasteAmount, wasteUnit: form.wasteAmount ? form.wasteUnit || "mL" : "", incidentNumber: form.incidentNumber };
    if (type === "removal") return { ...from, removalReason: form.removalReason, reason: form.reason, reference: form.reference, reverseDistributor: form.reverseDistributor };
    if (type === "return") return { ...from, supplierName: form.supplierName, reference: form.reference, dea222Number: form.dea222Number, reason: form.reason };
    if (type === "count") {
      const rows = inContainer.map((b) => {
        const v = counts[b.id];
        if (v === undefined || v === "") throw new Error(`Count ${b.medicationName} lot ${b.lot}.`);
        return { itemId: b.itemId, lotKey: b.lotKey, counted: Number(v) };
      });
      for (const f of found) {
        if (!f.itemId || !f.lot || f.counted === "") throw new Error("Finish or remove each line of stock found.");
        rows.push({ itemId: f.itemId, lot: f.lot, expiration: f.expiration, counted: Number(f.counted) });
      }
      return { ...base, containerId: form.containerId, rows, sealNumberSeen: form.sealNumberSeen, sealIntact: form.sealIntact };
    }
    if (type === "seal") {
      return { ...base, containerId: form.containerId, action: form.sealAction, sealNumberSeen: form.sealNumberSeen, sealIntact: form.sealIntact, newSealNumber: form.newSealNumber };
    }
    throw new Error("Choose what happened.");
  }

  async function save(event) {
    event.preventDefault();
    setError("");
    let data;
    try {
      if (!form.containerId) throw new Error("Choose the container.");
      data = payload();
    } catch (e) {
      setError(e.message);
      return;
    }
    setSaving(true);
    try {
      const result = await recordControlled(departmentId, data);
      if (result.pendingId) {
        onDone(`${ACTIONS[type].label} saved and waiting for a witness. Ask another member to witness it on the Witness tab${result.expiresAt ? ` before ${new Date(result.expiresAt).toLocaleTimeString()}` : ""}.`);
      } else {
        onDone(`${ACTIONS[type].label} recorded${result.seq ? ` as ledger entry #${result.seq}` : ""}.${result.replayed ? " (Already saved earlier.)" : ""}`);
      }
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }

  const field = (label, key, props = {}) => (
    <label className="config-field">
      <span>{label}{props.required ? " *" : ""}</span>
      <input value={form[key]} onChange={set(key)} {...props} />
    </label>
  );

  return (
    <Modal title="Controlled substances" onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <div className="ems-form-grid">
          <label className="config-field">
            <span>What happened *</span>
            <select value={type} onChange={(e) => { setType(e.target.value); setError(""); }}>
              {allowed.map(([key, a]) => <option key={key} value={key}>{a.label}</option>)}
            </select>
          </label>
          <label className="config-field">
            <span>{type === "receive" ? "Into" : type === "transfer" ? "From" : "Container"} *</span>
            <select value={form.containerId} onChange={(e) => setForm((p) => ({ ...p, containerId: e.target.value, itemId: type === "receive" ? p.itemId : "", lotKey: AUTO }))} required>
              <option value="">Choose a container</option>
              {active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          {type === "transfer" ? (
            <label className="config-field">
              <span>To *</span>
              <select value={form.toContainerId} onChange={set("toContainerId")} required>
                <option value="">Choose a container</option>
                {active.filter((c) => c.id !== form.containerId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          ) : null}

          {type === "receive" ? (
            <>
              <label className="config-field">
                <span>Medication *</span>
                <select value={form.itemId} onChange={set("itemId")} required>
                  <option value="">Choose a medication</option>
                  {medications.filter((m) => m.active).map((m) => <option key={m.itemId} value={m.itemId}>{m.name} (Schedule {m.schedule})</option>)}
                </select>
                {!medications.length ? <small className="occupancy-muted">Scheduled medications come from the EMS Medications catalog (DEA schedule set).</small> : null}
              </label>
              {field("Quantity", "quantity", { type: "number", min: 1, step: 1, required: true })}
              {field("Lot number", "lot", { required: true, maxLength: 60 })}
              {field("Expiration", "expiration", { type: "date", required: true })}
              {field("Supplier", "supplierName", { required: true, maxLength: 160 })}
              {field("Supplier DEA number", "supplierDeaNumber", { maxLength: 12 })}
              {field("Invoice / packing slip", "invoiceNumber", { maxLength: 60 })}
              {field(`DEA Form 222 number${medication?.schedule === "II" ? " (or CSOS)" : ""}`, "dea222Number", { maxLength: 40 })}
              {field("CSOS order number", "csosOrderNumber", { maxLength: 60 })}
            </>
          ) : null}

          {moves ? (
            <>
              <label className="config-field">
                <span>Medication *</span>
                <select value={form.itemId} onChange={(e) => setForm((p) => ({ ...p, itemId: e.target.value, lotKey: AUTO }))} required>
                  <option value="">Choose a medication</option>
                  {itemsHere.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </label>
              <label className="config-field">
                <span>Lot</span>
                <select value={form.lotKey} onChange={set("lotKey")}>
                  <option value={AUTO}>Soonest expiring</option>
                  {lots.map((b) => <option key={b.lotKey} value={b.lotKey}>{b.lot} · exp {b.expiration} · {availableUnits(b)} available</option>)}
                </select>
              </label>
              {field("Units (vials, ampules, syringes)", "quantity", { type: "number", min: 1, step: 1, required: true })}
            </>
          ) : null}

          {type === "administration" ? (
            <>
              {field("Dose given", "doseAmount", { type: "number", min: 0, step: "any", required: true })}
              <label className="config-field">
                <span>Dose unit *</span>
                <select value={form.doseUnit} onChange={set("doseUnit")}>{DOSE_UNITS.map((u) => <option key={u}>{u}</option>)}</select>
              </label>
              <label className="config-field">
                <span>Route</span>
                <select value={form.route} onChange={set("route")}><option value="">—</option>{ROUTES.map((r) => <option key={r}>{r}</option>)}</select>
              </label>
              {field("Amount wasted (rest of the unit)", "wasteAmount", { type: "number", min: 0, step: "any" })}
              <label className="config-field ems-span-2">
                <span>Patient care report</span>
                <select value={form.pcrId} onChange={set("pcrId")}>
                  <option value="">{pcrs === null ? "Loading your reports…" : "Not linked (give a number below)"}</option>
                  {(pcrs || []).map((p) => <option key={p.id} value={p.id}>{p.number}{p.at ? ` · ${p.at.slice(0, 10)}` : ""}</option>)}
                </select>
              </label>
              {!form.pcrId ? field("PCR number", "pcrNumber", { maxLength: 60 }) : null}
              {field("Incident number", "incidentNumber", { maxLength: 40 })}
            </>
          ) : null}

          {type === "waste" ? (
            <>
              {field("Amount wasted (optional, e.g. 2 mL)", "wasteAmount", { type: "number", min: 0, step: "any" })}
              <label className="config-field">
                <span>Unit</span>
                <select value={form.wasteUnit || "mL"} onChange={set("wasteUnit")}>{DOSE_UNITS.map((u) => <option key={u}>{u}</option>)}</select>
              </label>
              {field("Incident number", "incidentNumber", { maxLength: 40 })}
            </>
          ) : null}

          {type === "removal" ? (
            <>
              <label className="config-field">
                <span>Why *</span>
                <select value={form.removalReason} onChange={set("removalReason")}>
                  {Object.entries(REMOVAL_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              {field("Reverse distributor", "reverseDistributor", { maxLength: 160 })}
              {field("DEA Form 41 / shipment reference", "reference", { maxLength: 80 })}
            </>
          ) : null}

          {type === "return" ? (
            <>
              {field("Returned to", "supplierName", { required: true, maxLength: 160 })}
              {field("Reference (RMA, shipment)", "reference", { maxLength: 80 })}
              {field("DEA Form 222 number (Schedule II)", "dea222Number", { maxLength: 40 })}
            </>
          ) : null}

          {["transfer", "waste", "removal", "return"].includes(type) ? (
            <label className="config-field ems-span-2">
              <span>Reason{type === "waste" || (type === "removal" && form.removalReason === "other") ? " *" : ""}</span>
              <input value={form.reason} onChange={set("reason")} maxLength={300} required={type === "waste" || (type === "removal" && form.removalReason === "other")} />
            </label>
          ) : null}

          {type === "seal" ? (
            <>
              <label className="config-field">
                <span>Seal *</span>
                <select value={form.sealAction} onChange={set("sealAction")}>
                  <option value="check">Check the seal on it</option>
                  <option value="reseal">Put on a new seal</option>
                </select>
                {container ? <small className="occupancy-muted">On record: {container.seal?.status === "sealed" ? container.seal.number : "no seal"}</small> : null}
              </label>
              {form.sealAction === "check" ? (
                <>
                  {field("Seal number you see", "sealNumberSeen", { required: true, maxLength: 40 })}
                  <label className="config-field"><span>Intact</span><input type="checkbox" checked={form.sealIntact} onChange={set("sealIntact")} /></label>
                </>
              ) : field("New seal number", "newSealNumber", { required: true, maxLength: 40 })}
            </>
          ) : null}
        </div>

        {type === "count" ? (
          <div className="ems-found">
            <p className="occupancy-muted">Count what is physically in {container?.name || "the container"}. The expected numbers aren't shown; any difference opens a discrepancy once witnessed.</p>
            <table className="ems-table cs-count-table">
              <thead><tr><th>Medication</th><th>Lot / exp</th><th>Counted</th></tr></thead>
              <tbody>
                {inContainer.map((b) => (
                  <tr key={b.id}>
                    <td>{b.medicationName}</td>
                    <td>{b.lot} <small className="occupancy-muted">{b.expiration}</small></td>
                    <td><input type="number" min="0" step="1" inputMode="numeric" aria-label={`Counted ${b.medicationName} lot ${b.lot}`} value={counts[b.id] ?? ""} onChange={(e) => setCounts((p) => ({ ...p, [b.id]: e.target.value }))} required /></td>
                  </tr>
                ))}
                {found.map((f, i) => (
                  <tr key={`found-${i}`}>
                    <td>
                      <select aria-label="Medication found" value={f.itemId} onChange={(e) => setFound((p) => p.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)))}>
                        <option value="">Medication</option>
                        {medications.map((m) => <option key={m.itemId} value={m.itemId}>{m.name}</option>)}
                      </select>
                    </td>
                    <td>
                      <input aria-label="Lot" placeholder="Lot" value={f.lot} onChange={(e) => setFound((p) => p.map((x, j) => (j === i ? { ...x, lot: e.target.value } : x)))} />
                      <input aria-label="Expiration" type="date" value={f.expiration} onChange={(e) => setFound((p) => p.map((x, j) => (j === i ? { ...x, expiration: e.target.value } : x)))} />
                    </td>
                    <td>
                      <input type="number" min="0" step="1" aria-label="Counted" value={f.counted} onChange={(e) => setFound((p) => p.map((x, j) => (j === i ? { ...x, counted: e.target.value } : x)))} />
                      <button type="button" className="link-button" onClick={() => setFound((p) => p.filter((_, j) => j !== i))}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!inContainer.length ? <p className="occupancy-muted">Nothing is on the books in this container.</p> : null}
            <button type="button" className="secondary-button" onClick={() => setFound((p) => [...p, { itemId: "", lot: "", expiration: "", counted: "" }])}>Add stock that isn't listed</button>
            {container?.seal?.status === "sealed" ? (
              <div className="ems-form-grid">
                {field("Seal number you see (optional)", "sealNumberSeen", { maxLength: 40 })}
                <label className="config-field"><span>Seal intact</span><input type="checkbox" checked={form.sealIntact} onChange={set("sealIntact")} /></label>
              </div>
            ) : null}
          </div>
        ) : null}

        <label className="config-field">
          <span>Note</span>
          <textarea rows={2} value={form.note} onChange={set("note")} maxLength={500} />
        </label>
        {witnessed ? (
          <p className="cs-pending-note">A second member must witness this. It stays waiting (and the units are held) until they do, or it expires.</p>
        ) : null}
        <p className="cs-legal">Recorded as an action by you, signed in to FORGE. Not a legal signature.</p>
        <div className="df-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : witnessed ? "Save and wait for witness" : "Record"}</button>
        </div>
      </form>
    </Modal>
  );
}
