import { useMemo, useState } from "react";
import { ClipboardList, Plus, Receipt, Truck } from "lucide-react";
import { Badge, Modal, Panel } from "../shell/ui.jsx";
import {
  BILLING_STATUS, CATEGORY_LABELS, INSPECTION_TYPES, SERVICE_LABELS, SERVICE_TYPES, WORK_ORDER_STATUS, describeAssignee,
  formatDate, formatMoney, itemSearchText, todayIso,
} from "../../lib/ppe/ppeDisplay.js";
import {
  cancelWorkOrder, createWorkOrder, describeError, newRequestId, openFile, recordInvoice, returnWorkOrderItems, uploadPpeFile,
  workOrderFolder,
} from "../../lib/ppe/ppeService.js";

function ServiceChecks({ value, onChange }) {
  const toggle = (s) => onChange(value.includes(s) ? value.filter((x) => x !== s) : [...value, s]);
  return (
    <div className="ems-chip-list">
      {SERVICE_TYPES.map((s) => (
        <label key={s} className="ems-inline-check"><input type="checkbox" checked={value.includes(s)} onChange={() => toggle(s)} /> {SERVICE_LABELS[s]}</label>
      ))}
    </div>
  );
}

/** Send a batch of gear to a provider. */
function NewWorkOrder({ departmentId, items, providers, onClose, onDone }) {
  const [requestId] = useState(newRequestId);
  const [form, setForm] = useState({ providerId: "", sentOn: todayIso(), expectedBack: "", notes: "" });
  const [services, setServices] = useState(["advanced_inspection", "advanced_cleaning"]);
  const [chosen, setChosen] = useState(() => new Set());
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const available = useMemo(() => items.filter((i) => i.status !== "retired" && !i.workOrderId)
    .filter((i) => !search.trim() || itemSearchText(i).includes(search.trim().toLowerCase()))
    .sort((a, b) => String(a.itemNumber).localeCompare(String(b.itemNumber), undefined, { numeric: true })), [items, search]);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const toggle = (id) => setChosen((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const active = providers.filter((p) => p.active !== false);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const { number } = await createWorkOrder(departmentId, requestId, { ...form, itemIds: [...chosen], requestedServices: services });
      onDone(`Work order ${number || ""} created: ${chosen.size} item${chosen.size === 1 ? "" : "s"} out for service.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal title="Send gear for service" onClose={onClose}>
      <form className="ems-form" onSubmit={save}>
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <div className="ems-form-grid">
          <label className="config-field">
            <span>Provider *</span>
            <select value={form.providerId} onChange={set("providerId")} required>
              <option value="">Choose</option>
              {active.map((p) => <option key={p.id} value={p.id}>{p.name}{p.verifiedIsp ? " (verified ISP)" : ""}</option>)}
            </select>
          </label>
          <label className="config-field"><span>Sent on *</span><input type="date" value={form.sentOn} onChange={set("sentOn")} required /></label>
          <label className="config-field"><span>Expected back</span><input type="date" value={form.expectedBack} onChange={set("expectedBack")} /></label>
          <fieldset className="ems-fieldset ems-span-2"><legend>Work requested *</legend><ServiceChecks value={services} onChange={setServices} /></fieldset>
          <label className="config-field ems-span-2"><span>Notes</span><textarea rows={2} value={form.notes} onChange={set("notes")} maxLength={1000} /></label>
        </div>
        <h3 className="ems-subhead">Items ({chosen.size} chosen)</h3>
        <div className="ems-filters"><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search ID, serial or member" aria-label="Search items" /></div>
        <div className="data-table-wrap ppe-pick-list">
          <table className="ems-table">
            <tbody>
              {available.map((i) => (
                <tr key={i.id}>
                  <td><input type="checkbox" checked={chosen.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Send ${i.itemNumber}`} /></td>
                  <td><strong>{i.itemNumber}</strong> <small className="occupancy-muted">{CATEGORY_LABELS[i.category]}</small></td>
                  <td>{describeAssignee(i.assignee)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!available.length ? <div className="empty-table">No items available to send.</div> : null}
        </div>
        <div className="ems-row-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || !chosen.size || !services.length}>{saving ? "Saving…" : "Send"}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Record items coming back from a work order. */
function ReturnForm({ departmentId, workOrder, onCancel, onDone }) {
  const [requestId] = useState(newRequestId);
  const open = workOrder.lines.filter((l) => !l.returned);
  const [returnedOn, setReturnedOn] = useState(todayIso());
  const [rows, setRows] = useState(() => Object.fromEntries(open.map((l) => [l.itemId, {
    include: true, services: workOrder.requestedServices || [], result: "pass", findings: "", charge: "", disposition: "in_service",
  }])));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const setRow = (id, patch) => setRows((p) => ({ ...p, [id]: { ...p[id], ...patch } }));

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const returns = open.filter((l) => rows[l.itemId].include).map((l) => {
        const r = rows[l.itemId];
        const hasInspection = r.services.some((s) => INSPECTION_TYPES.includes(s));
        return { itemId: l.itemId, services: r.services, result: hasInspection ? r.result : "", findings: r.findings, charge: r.charge, disposition: r.disposition };
      });
      const result = await returnWorkOrderItems(departmentId, workOrder.id, requestId, returnedOn, returns);
      onDone(`${returns.length} item${returns.length === 1 ? "" : "s"} back from ${workOrder.providerName}${result.status === "returned" ? "; work order complete" : ""}.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="ems-form ems-action-form" onSubmit={save}>
      <h3 className="ems-subhead">Record items back</h3>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <label className="config-field"><span>Returned on *</span><input type="date" value={returnedOn} max={todayIso()} onChange={(e) => setReturnedOn(e.target.value)} required /></label>
      {open.map((l) => {
        const r = rows[l.itemId];
        const hasInspection = r.services.some((s) => INSPECTION_TYPES.includes(s));
        return (
          <fieldset key={l.itemId} className="ems-fieldset ppe-return-line">
            <legend>
              <label className="ems-inline-check"><input type="checkbox" checked={r.include} onChange={(e) => setRow(l.itemId, { include: e.target.checked })} /> {l.itemNumber} · {CATEGORY_LABELS[l.category]}</label>
            </legend>
            {r.include ? (
              <div className="ems-form-grid">
                <div className="ems-span-2"><ServiceChecks value={r.services} onChange={(services) => setRow(l.itemId, { services })} /></div>
                {hasInspection ? (
                  <label className="config-field"><span>Inspection result</span>
                    <select value={r.result} onChange={(e) => setRow(l.itemId, { result: e.target.value, disposition: e.target.value === "fail" ? "out_for_service" : r.disposition })}>
                      <option value="pass">Pass</option><option value="fail">Fail</option>
                    </select>
                  </label>
                ) : null}
                <label className="config-field"><span>Then</span>
                  <select value={r.disposition} onChange={(e) => setRow(l.itemId, { disposition: e.target.value })}>
                    {r.result !== "fail" || !hasInspection ? <option value="in_service">Back in service</option> : null}
                    <option value="out_for_service">Keep out of service</option>
                    <option value="retire">Retire it</option>
                  </select>
                </label>
                <label className="config-field"><span>Charge ($)</span><input type="number" min="0" step="0.01" value={r.charge} onChange={(e) => setRow(l.itemId, { charge: e.target.value })} /></label>
                <label className="config-field ems-span-2"><span>Findings{(hasInspection && r.result === "fail") || r.disposition === "retire" ? " *" : ""}</span>
                  <textarea rows={2} value={r.findings} onChange={(e) => setRow(l.itemId, { findings: e.target.value })} maxLength={2000}
                    required={(hasInspection && r.result === "fail") || r.disposition === "retire"} />
                </label>
              </div>
            ) : null}
          </fieldset>
        );
      })}
      <div className="ems-row-actions">
        <button type="button" className="secondary-button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary-button" disabled={saving || !open.some((l) => rows[l.itemId].include)}>{saving ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

/** Record the provider's invoice (and payment), with an optional PDF. */
function InvoiceForm({ departmentId, workOrder, onCancel, onDone }) {
  const inv = workOrder.invoice || {};
  const [form, setForm] = useState({
    number: inv.number || "", invoiceDate: inv.invoiceDate || todayIso(), amount: inv.amount ?? "", status: inv.status || "invoiced",
    paidOn: inv.paidOn || todayIso(), note: inv.note || "",
  });
  const [charges, setCharges] = useState(() => Object.fromEntries(workOrder.lines.map((l) => [l.itemId, l.charge ?? ""])));
  const [file, setFile] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const lineTotal = Object.values(charges).reduce((sum, v) => sum + (Number(v) || 0), 0);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const document = file ? await uploadPpeFile(workOrderFolder(departmentId, workOrder.id), file) : null;
      await recordInvoice(departmentId, workOrder.id, { ...form, charges, ...(document ? { document } : {}) });
      onDone(`Invoice ${form.number} recorded.`);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="ems-form ems-action-form" onSubmit={save}>
      <h3 className="ems-subhead">Invoice</h3>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      <div className="ems-form-grid">
        <label className="config-field"><span>Invoice number *</span><input value={form.number} onChange={set("number")} maxLength={60} required /></label>
        <label className="config-field"><span>Invoice date</span><input type="date" value={form.invoiceDate} onChange={set("invoiceDate")} /></label>
        <label className="config-field"><span>Amount ($)</span><input type="number" min="0" step="0.01" value={form.amount} onChange={set("amount")} placeholder={lineTotal.toFixed(2)} /></label>
        <label className="config-field"><span>Status</span>
          <select value={form.status} onChange={set("status")}><option value="invoiced">Invoiced, not paid</option><option value="paid">Paid</option></select>
        </label>
        {form.status === "paid" ? <label className="config-field"><span>Paid on</span><input type="date" value={form.paidOn} onChange={set("paidOn")} /></label> : null}
        <label className="config-field"><span>Invoice PDF</span><input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} /></label>
        <label className="config-field ems-span-2"><span>Note</span><input value={form.note} onChange={set("note")} maxLength={500} /></label>
      </div>
      <h4 className="ems-subhead">Charges per item</h4>
      <div className="ems-form-grid">
        {workOrder.lines.map((l) => (
          <label key={l.itemId} className="config-field"><span>{l.itemNumber} · {CATEGORY_LABELS[l.category]}</span>
            <input type="number" min="0" step="0.01" value={charges[l.itemId]} onChange={(e) => setCharges((p) => ({ ...p, [l.itemId]: e.target.value }))} />
          </label>
        ))}
      </div>
      <p className="occupancy-muted">Line charges total {formatMoney(lineTotal)}.</p>
      <div className="ems-row-actions">
        <button type="button" className="secondary-button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save invoice"}</button>
      </div>
    </form>
  );
}

function WorkOrderDetail({ departmentId, workOrder, can, onClose, onMessage, onOpenItem }) {
  const [mode, setMode] = useState("");
  const [error, setError] = useState("");
  const status = WORK_ORDER_STATUS[workOrder.status] || WORK_ORDER_STATUS.open;
  const billing = BILLING_STATUS[workOrder.billingStatus] || BILLING_STATUS.unbilled;
  const done = (text) => { setMode(""); onMessage(text); };

  async function cancel() {
    const reason = window.prompt("Why is this work order cancelled?");
    if (!reason) return;
    try {
      await cancelWorkOrder(departmentId, workOrder.id, reason);
      onMessage(`Work order ${workOrder.number} cancelled. Its items are back.`);
      onClose();
    } catch (e) {
      setError(describeError(e));
    }
  }
  return (
    <Modal title={`Work order ${workOrder.number}`} onClose={onClose}>
      <div className="ems-equipment-detail">
        {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
        <div className="ems-badges">
          <Badge tone={status.tone}>{status.label}</Badge>
          <Badge tone={billing.tone}>{billing.label}</Badge>
          {workOrder.providerVerifiedIsp ? <Badge tone="success">Verified ISP</Badge> : null}
        </div>
        <p><strong>{workOrder.providerName}</strong> · sent {formatDate(workOrder.sentOn)}{workOrder.expectedBack ? ` · expected back ${formatDate(workOrder.expectedBack)}` : ""}</p>
        <p className="occupancy-muted">Requested: {(workOrder.requestedServices || []).map((s) => SERVICE_LABELS[s]).join(", ")}{workOrder.notes ? ` · ${workOrder.notes}` : ""}</p>
        {workOrder.status === "cancelled" ? <p className="occupancy-muted">Cancelled: {workOrder.cancelReason}</p> : null}
        <div className="data-table-wrap">
          <table className="ems-table">
            <thead><tr><th>Item</th><th>Assigned to</th><th>Back</th><th>Work done</th><th>Result</th><th>Charge</th></tr></thead>
            <tbody>
              {workOrder.lines.map((l) => (
                <tr key={l.itemId}>
                  <td><button type="button" className="link-button ems-open" onClick={() => onOpenItem(l.itemId)}><strong>{l.itemNumber}</strong></button> <small className="occupancy-muted">{CATEGORY_LABELS[l.category]}</small></td>
                  <td>{l.assigneeName || "—"}</td>
                  <td>{l.returned ? formatDate(l.returnedOn) : "Out"}</td>
                  <td>{(l.services || []).map((s) => SERVICE_LABELS[s]).join(", ")}{l.findings ? <small className="ems-block occupancy-muted">{l.findings}</small> : null}</td>
                  <td>{l.result ? (l.result === "pass" ? "Pass" : "Fail") : ""}{l.disposition === "retire" ? " · Retired" : l.disposition === "out_for_service" ? " · Kept out" : ""}</td>
                  <td className="ems-num">{formatMoney(l.charge) || "—"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={5}>Total</td><td className="ems-num">{formatMoney(workOrder.total)}</td></tr></tfoot>
          </table>
        </div>
        {workOrder.invoice ? (
          <p>
            Invoice {workOrder.invoice.number} · {formatDate(workOrder.invoice.invoiceDate)} · {formatMoney(workOrder.invoice.amount)}
            {workOrder.invoice.status === "paid" ? ` · paid ${formatDate(workOrder.invoice.paidOn)}` : ""}
            {workOrder.invoice.document ? <> · <button type="button" className="link-button" onClick={() => openFile(workOrder.invoice.document.path).catch((e) => setError(describeError(e)))}>View invoice</button></> : null}
          </p>
        ) : null}
        {mode === "return" ? <ReturnForm departmentId={departmentId} workOrder={workOrder} onCancel={() => setMode("")} onDone={done} /> : null}
        {mode === "invoice" ? <InvoiceForm departmentId={departmentId} workOrder={workOrder} onCancel={() => setMode("")} onDone={done} /> : null}
        {!mode ? (
          <div className="ems-actions">
            {can.service && ["open", "partly_returned"].includes(workOrder.status) ? <button type="button" className="primary-button" onClick={() => setMode("return")}><Truck size={15} /> Record items back</button> : null}
            {can.manage && workOrder.status !== "cancelled" ? <button type="button" className="secondary-button" onClick={() => setMode("invoice")}><Receipt size={15} /> {workOrder.invoice ? "Update invoice" : "Record invoice"}</button> : null}
            {can.manage && workOrder.status === "open" ? <button type="button" className="secondary-button" onClick={cancel}>Cancel work order</button> : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

/** Work orders with providers, and billing: what was charged, invoiced and paid. */
export default function WorkOrdersTab({ departmentId, items, providers, workOrders, can, onMessage, onOpenItem }) {
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState("");
  const [filter, setFilter] = useState("active");
  const shown = workOrders.filter((w) => (filter === "active" ? ["open", "partly_returned"].includes(w.status)
    : filter === "unbilled" ? w.status !== "cancelled" && w.billingStatus === "unbilled" && w.returnedCount > 0 : true));
  const open = workOrders.find((w) => w.id === openId);

  const billing = useMemo(() => {
    const byProvider = new Map();
    for (const w of workOrders) {
      if (w.status === "cancelled") continue;
      const row = byProvider.get(w.providerName) || { provider: w.providerName, charged: 0, invoiced: 0, paid: 0, orders: 0 };
      row.orders += 1;
      row.charged += w.total || 0;
      if (w.invoice && w.billingStatus === "invoiced") row.invoiced += w.invoice.amount || 0;
      if (w.invoice && w.billingStatus === "paid") row.paid += w.invoice.amount || 0;
      byProvider.set(w.providerName, row);
    }
    return [...byProvider.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  }, [workOrders]);

  return (
    <>
      <Panel title="Work orders" icon={ClipboardList}
        action={can.manage ? <button type="button" className="primary-button" onClick={() => setCreating(true)} disabled={!providers.some((p) => p.active !== false)}><Plus size={14} /> Send gear for service</button> : null}>
        {can.manage && !providers.length ? <p className="occupancy-muted">Add a service provider first.</p> : null}
        <div className="ems-filters">
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show">
            <option value="active">Out now</option>
            <option value="unbilled">Back, not invoiced</option>
            <option value="all">All</option>
          </select>
        </div>
        <div className="data-table-wrap">
          <table className="ems-table">
            <thead><tr><th>Work order</th><th>Provider</th><th>Sent</th><th>Items back</th><th>Status</th><th>Total</th></tr></thead>
            <tbody>
              {shown.map((w) => (
                <tr key={w.id}>
                  <td><button type="button" className="link-button ems-open" onClick={() => setOpenId(w.id)}><strong>{w.number}</strong></button></td>
                  <td>{w.providerName}</td>
                  <td>{formatDate(w.sentOn)}</td>
                  <td className="ems-num">{w.returnedCount} of {w.lineCount}</td>
                  <td><div className="ems-badges">
                    <Badge tone={WORK_ORDER_STATUS[w.status]?.tone}>{WORK_ORDER_STATUS[w.status]?.label}</Badge>
                    {w.status !== "cancelled" ? <Badge tone={BILLING_STATUS[w.billingStatus]?.tone}>{BILLING_STATUS[w.billingStatus]?.label}</Badge> : null}
                  </div></td>
                  <td className="ems-num">{formatMoney(w.total) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length ? <div className="empty-table">{workOrders.length ? "None match." : "No work orders yet."}</div> : null}
        </div>
      </Panel>
      <Panel title="Billing by provider" icon={Receipt}>
        <div className="data-table-wrap">
          <table className="ems-table">
            <thead><tr><th>Provider</th><th>Work orders</th><th>Charged</th><th>Invoiced, unpaid</th><th>Paid</th></tr></thead>
            <tbody>
              {billing.map((b) => (
                <tr key={b.provider}><td>{b.provider}</td><td className="ems-num">{b.orders}</td><td className="ems-num">{formatMoney(b.charged)}</td>
                  <td className="ems-num">{formatMoney(b.invoiced)}</td><td className="ems-num">{formatMoney(b.paid)}</td></tr>
              ))}
            </tbody>
          </table>
          {!billing.length ? <div className="empty-table">No charges yet.</div> : null}
        </div>
      </Panel>
      {creating ? <NewWorkOrder departmentId={departmentId} items={items} providers={providers} onClose={() => setCreating(false)}
        onDone={(text) => { setCreating(false); onMessage(text); }} /> : null}
      {open ? <WorkOrderDetail departmentId={departmentId} workOrder={open} can={can} onClose={() => setOpenId("")} onMessage={onMessage}
        onOpenItem={(id) => { setOpenId(""); onOpenItem(id); }} /> : null}
    </>
  );
}
