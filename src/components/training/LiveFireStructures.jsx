import { useMemo, useState } from "react";
import { ArrowLeft, CirclePlus, FileUp, History, Home, Printer, Save, Trash2 } from "lucide-react";
import { useTraining } from "./useTrainingData.js";
import { Badge, EmptyState, ErrorNote, Field, Notice, Section, Table } from "./TrainingUi.jsx";
import {
  liveFireConfig, nfaFireFlow, STRUCTURE_FLOW, STRUCTURE_STATUSES, structureMoveProblems, structureReadiness,
} from "../../lib/training/liveFire.js";
import { itemDueBy } from "../../lib/training/liveFireConfig.js";
import { moveStructure, saveStructure } from "../../lib/training/liveFireService.js";
import { uploadFirebaseFile } from "../../lib/firebaseClient.js";
import { safeFileName } from "../../lib/storagePaths.js";
import { friendlyError } from "../../lib/friendlyError.js";

export function StructureStatus({ status }) {
  const s = STRUCTURE_STATUSES[status || "prospect"] || STRUCTURE_STATUSES.prospect;
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

const DOC_KINDS = ["Owner agreement", "Proof of ownership", "Liability release", "Insurance letter", "Burn permit", "Air-quality notice", "Asbestos survey / report", "Asbestos notification", "Utility disconnect", "Site plan", "Floor plan", "Photo", "Demolition", "Other"];
const DIRECTIONS = ["A (front)", "B (left)", "C (rear)", "D (right)", "Overhead", "Other"];

function blankStructure(config) {
  return {
    name: "", address: "", city: "", state: "", zip: "", parcel: "", latitude: "", longitude: "",
    owner: { name: "", phone: "", email: "", mailingAddress: "" },
    constructionType: config.constructionTypes[0] || "", formerUse: "Single-family dwelling", stories: 1, lengthFt: "", widthFt: "", squareFeet: "", yearBuilt: "",
    basement: "none", roofType: "", conditionNotes: "", acquiredDate: "", targetBurnDate: "",
    items: {}, exposures: [], waterSources: [], documents: [], demolition: { responsibleParty: "", contractor: "", scheduledDate: "", completedDate: "", dispositionNote: "" },
    status: "prospect",
  };
}

/** One checklist item: done, date, reference number, expiry and note, with the department's citation and lead time. */
function ChecklistItem({ item, value = {}, onChange, readOnly, targetDate }) {
  const set = (p) => onChange({ ...value, ...p });
  const due = itemDueBy(item, targetDate);
  const late = due && value.done && value.date && value.date > due;
  return (
    <div className={`lf-item${value.done ? " done" : ""}${late ? " late" : ""}`}>
      <label className="trn-inline-label">
        <input type="checkbox" checked={Boolean(value.done)} disabled={readOnly}
          onChange={(e) => set({ done: e.target.checked, date: e.target.checked && !value.date ? new Date().toISOString().slice(0, 10) : value.date })} />
        <span>{item.label}{item.required ? "" : <small className="trn-muted"> (optional)</small>}</span>
      </label>
      {item.citation || item.leadDays !== "" ? (
        <small className="trn-muted lf-hint">
          {item.citation ? <>Ref: {item.citation}</> : null}
          {item.leadDays !== "" ? <>{item.citation ? " · " : ""}At least {item.leadDays} {item.leadBasis === "business" ? "business" : "calendar"} day{Number(item.leadDays) === 1 ? "" : "s"} before the burn{due ? <> — due by <strong className={late ? "trn-tone-critical" : ""}>{due}</strong> for the {targetDate} target</> : null}</> : null}
        </small>
      ) : null}
      {item.hint ? <small className="trn-muted lf-hint">{item.hint}</small> : null}
      {value.done || value.note || value.ref ? (
        <div className="lf-item-meta">
          <input type="date" aria-label={`${item.label} date`} value={value.date || ""} disabled={readOnly} onChange={(e) => set({ date: e.target.value })} />
          {item.ref ? <input placeholder="Reference / permit #" aria-label={`${item.label} reference`} value={value.ref || ""} disabled={readOnly} onChange={(e) => set({ ref: e.target.value })} /> : null}
          {item.expires ? <label className="lf-inline-date"><small className="trn-muted">Expires</small><input type="date" aria-label={`${item.label} expires`} value={value.expiresOn || ""} disabled={readOnly} onChange={(e) => set({ expiresOn: e.target.value })} /></label> : null}
          <input placeholder="Done by" aria-label={`${item.label} done by`} value={value.by || ""} disabled={readOnly} onChange={(e) => set({ by: e.target.value })} />
          <input className="trn-grow" placeholder="Note" aria-label={`${item.label} note`} value={value.note || ""} disabled={readOnly} onChange={(e) => set({ note: e.target.value })} />
        </div>
      ) : null}
    </div>
  );
}

function Rows({ rows = [], onChange, columns, blank, readOnly, addLabel }) {
  const update = (i, p) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="lf-rows">
      {rows.map((r, i) => (
        <div key={i} className="lf-row">
          {columns.map((c) => (
            c.options
              ? <select key={c.key} aria-label={c.label} value={r[c.key] || ""} disabled={readOnly} onChange={(e) => update(i, { [c.key]: e.target.value })}><option value="">{c.label}…</option>{c.options.map((o) => <option key={o}>{o}</option>)}</select>
              : <input key={c.key} aria-label={c.label} placeholder={c.label} type={c.type || "text"} className={c.grow ? "trn-grow" : ""} value={r[c.key] ?? ""} disabled={readOnly} onChange={(e) => update(i, { [c.key]: e.target.value })} />
          ))}
          {!readOnly ? <button type="button" className="icon-button" aria-label="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button> : null}
        </div>
      ))}
      {!readOnly ? <button type="button" className="secondary-button" onClick={() => onChange([...rows, { ...blank }])}><CirclePlus size={14} /> {addLabel}</button> : null}
    </div>
  );
}


export function StructureDetail({ initial, onBack, onSaved }) {
  const t = useTraining();
  const config = useMemo(() => liveFireConfig(t.settings), [t.settings]);
  const live = t.liveFireStructures.find((s) => s.id === initial?.id);
  const [form, setForm] = useState(() => ({ ...blankStructure(config), ...(live || initial || {}) }));
  const activeSections = config.structureSections.filter((s) => s.active !== false);
  const hasSite = activeSections.some((s) => s.key === "site");
  const structureTabs = [["property", "Property & owner"], ...activeSections.filter((s) => s.key !== "site").map((s) => [s.key, s.title]), ["site", hasSite ? activeSections.find((s) => s.key === "site").title : "Exposures & site"], ["documents", "Documents & photos"], ["closeout", "Demolition & close-out"], ["history", "History"]];
  const [tab, setTab] = useState("property");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [moveNote, setMoveNote] = useState("");
  const set = (p) => setForm((f) => ({ ...f, ...p }));
  const status = live?.status || form.status || "prospect";
  const readOnly = !t.flags.canEdit || status === "closed";
  const readiness = structureReadiness(form, config, { burnDate: form.targetBurnDate });
  const dirty = JSON.stringify({ ...live, history: null }) !== JSON.stringify({ ...form, status, history: null });
  const burns = t.liveFireBurns.filter((b) => b.structureId && b.structureId === form.id);

  async function save() {
    if (!String(form.address).trim() && !String(form.name).trim()) { setError("Enter a name or address for the structure."); return null; }
    setBusy("save"); setError("");
    try {
      const saved = await saveStructure(t.departmentId, { ...form, name: form.name || form.address }, t.actor);
      setForm((f) => ({ ...f, id: saved.id, history: saved.history }));
      setNotice("Structure saved.");
      onSaved?.(saved);
      return saved;
    } catch (e) { setError(friendlyError(e, "Couldn't save the structure.")); return null; } finally { setBusy(""); }
  }

  async function move(next) {
    setError("");
    const saved = dirty || !form.id ? await save() : form;
    if (!saved) return;
    setBusy("move");
    try {
      await moveStructure(t.departmentId, saved.id, next, t.actor, config, moveNote);
      setMoveNote("");
      setNotice(`Status changed to ${STRUCTURE_STATUSES[next].label.toLowerCase()}.`);
    } catch (e) { setError(friendlyError(e, "Couldn't change the status.")); } finally { setBusy(""); }
  }

  async function upload(file, kind) {
    if (!file) return;
    const saved = form.id ? form : await save();
    if (!saved) return;
    setBusy("upload"); setError("");
    try {
      const path = `departments/${t.departmentId}/training/liveFire/${saved.id}/${Date.now()}-${safeFileName(file.name)}`;
      const up = await uploadFirebaseFile(path, file);
      const documents = [...(form.documents || []), { name: file.name, kind, storagePath: up.storagePath, url: up.downloadUrl, contentType: up.contentType, uploadedBy: t.actor.uid, uploadedByName: t.actor.name, uploadedAt: new Date().toISOString() }];
      const next = await saveStructure(t.departmentId, { ...form, id: saved.id, documents }, t.actor);
      setForm((f) => ({ ...f, id: next.id, documents }));
      setNotice(`${file.name} attached.`);
    } catch (e) { setError(friendlyError(e, "Couldn't upload the file.")); } finally { setBusy(""); }
  }

  const sectionOf = (key) => activeSections.find((s) => s.key === key);
  const renderChecklist = (key) => {
    const section = sectionOf(key);
    if (!section) return null;
    const items = section.items.filter((i) => i.active !== false);
    return (
      <div className="lf-checklist">
        {items.map((item) => (
          <ChecklistItem key={item.key} item={item} targetDate={form.targetBurnDate} readOnly={readOnly}
            value={form.items?.[item.key]} onChange={(v) => set({ items: { ...(form.items || {}), [item.key]: v } })} />
        ))}
      </div>
    );
  };
  const flow = (STRUCTURE_FLOW[status] || []).filter((n) => t.flags.canEdit);
  const [docKind, setDocKind] = useState(DOC_KINDS[0]);
  const fireFlow = nfaFireFlow(form.lengthFt, form.widthFt, 100);

  return (
    <div className="trn-page lf-detail">
      <div className="trn-detail-head">
        <button type="button" className="text-button" onClick={onBack}><ArrowLeft size={14} /> Acquired structures</button>
        <div className="trn-actions">
          <button type="button" className="secondary-button" onClick={() => window.print()}><Printer size={14} /> Print</button>
          {!readOnly ? <button type="button" className="primary-button" onClick={save} disabled={Boolean(busy) || (!dirty && form.id)}><Save size={14} /> {busy === "save" ? "Saving…" : "Save"}</button> : null}
        </div>
      </div>
      <header className="lf-title">
        <Home size={18} />
        <div><h3>{form.name || form.address || "New acquired structure"}</h3><p className="trn-muted">{[form.address, form.city, form.state].filter(Boolean).join(", ")}</p></div>
        <StructureStatus status={status} />
      </header>
      <ErrorNote error={error} onClose={() => setError("")} />
      <Notice message={notice} onClose={() => setNotice("")} />

      <div className="lf-readiness">
        <div className="trn-progress" role="progressbar" aria-valuenow={readiness.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Readiness"><div style={{ width: `${readiness.percent}%` }} /></div>
        <strong>{readiness.done} / {readiness.required} required items</strong>
        <div className="lf-section-chips">{readiness.sections.map((s) => (
          <button key={s.key} type="button" className={`lf-chip${s.done === s.required ? " ok" : ""}`} onClick={() => setTab(s.key)}>{s.title} {s.done}/{s.required}</button>
        ))}</div>
        {readiness.problems.length ? <ul className="trn-callout warning">{readiness.problems.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="trn-callout success">Every required item is complete. This structure can be marked ready to burn.</p>}
        {readiness.timing.length ? <ul className="trn-callout warning">{readiness.timing.map((p) => <li key={p}>{p}</li>)}</ul> : null}
        {!config.siteTypes.acquired ? <p className="trn-callout warning">This department's live fire rules don't allow acquired-structure burns. Structures can be recorded but not prepared or scheduled.</p> : null}
        {flow.length ? (
          <div className="lf-moves">
            <span className="trn-muted">Move to:</span>
            {flow.map((n) => {
              const problems = structureMoveProblems({ ...form, status }, n, config);
              return <button key={n} type="button" className={n === "ready" ? "primary-button" : "secondary-button"} disabled={Boolean(busy) || problems.length > 0} title={problems.join(" ")} onClick={() => move(n)}>{STRUCTURE_STATUSES[n].label}</button>;
            })}
            <input className="trn-grow" placeholder="Note (required to withdraw)" value={moveNote} onChange={(e) => setMoveNote(e.target.value)} aria-label="Status change note" />
          </div>
        ) : null}
      </div>

      <nav className="inspections-subnav lf-tabs" aria-label="Structure sections">
        {structureTabs.map(([k, label]) => <button key={k} type="button" className={`inspections-subnav-item${tab === k ? " active" : ""}`} onClick={() => setTab(k)}>{label}</button>)}
      </nav>

      {tab === "property" ? (
        <>
          <Section title="Property">
            <div className="trn-grid">
              <Field label="Name / identifier"><input value={form.name} disabled={readOnly} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. 1420 Elm St house" /></Field>
              <Field label="Street address" wide><input value={form.address} disabled={readOnly} onChange={(e) => set({ address: e.target.value })} /></Field>
              <Field label="City"><input value={form.city} disabled={readOnly} onChange={(e) => set({ city: e.target.value })} /></Field>
              <Field label="State"><input value={form.state} disabled={readOnly} onChange={(e) => set({ state: e.target.value })} /></Field>
              <Field label="ZIP"><input value={form.zip} disabled={readOnly} onChange={(e) => set({ zip: e.target.value })} /></Field>
              <Field label="Parcel / tax ID"><input value={form.parcel} disabled={readOnly} onChange={(e) => set({ parcel: e.target.value })} /></Field>
              <Field label="Latitude"><input value={form.latitude} disabled={readOnly} onChange={(e) => set({ latitude: e.target.value })} /></Field>
              <Field label="Longitude"><input value={form.longitude} disabled={readOnly} onChange={(e) => set({ longitude: e.target.value })} /></Field>
              <Field label="Date acquired"><input type="date" value={form.acquiredDate} disabled={readOnly} onChange={(e) => set({ acquiredDate: e.target.value })} /></Field>
              <Field label="Target burn date"><input type="date" value={form.targetBurnDate} disabled={readOnly} onChange={(e) => set({ targetBurnDate: e.target.value })} /></Field>
            </div>
          </Section>
          <Section title="Building">
            <div className="trn-grid">
              <Field label="Construction"><select value={form.constructionType} disabled={readOnly} onChange={(e) => set({ constructionType: e.target.value })}>{[...new Set([...config.constructionTypes, form.constructionType].filter(Boolean))].map((c) => <option key={c}>{c}{config.disallowedConstruction.includes(c) ? " — not allowed" : ""}</option>)}</select></Field>
              <Field label="Former use"><input value={form.formerUse} disabled={readOnly} onChange={(e) => set({ formerUse: e.target.value })} /></Field>
              <Field label="Stories"><input type="number" min="1" value={form.stories} disabled={readOnly} onChange={(e) => set({ stories: e.target.value })} /></Field>
              <Field label="Length (ft)"><input type="number" min="0" value={form.lengthFt} disabled={readOnly} onChange={(e) => set({ lengthFt: e.target.value, squareFeet: form.squareFeet || "" })} /></Field>
              <Field label="Width (ft)"><input type="number" min="0" value={form.widthFt} disabled={readOnly} onChange={(e) => set({ widthFt: e.target.value })} /></Field>
              <Field label="Square feet" hint={form.lengthFt && form.widthFt ? `Footprint ${Number(form.lengthFt) * Number(form.widthFt)} sq ft · NFA fire flow ≈ ${fireFlow} gpm at full involvement` : ""}><input type="number" min="0" value={form.squareFeet} disabled={readOnly} onChange={(e) => set({ squareFeet: e.target.value })} /></Field>
              <Field label="Year built"><input value={form.yearBuilt} disabled={readOnly} onChange={(e) => set({ yearBuilt: e.target.value })} /></Field>
              <Field label="Basement"><select value={form.basement} disabled={readOnly} onChange={(e) => set({ basement: e.target.value })}><option value="none">None / slab</option><option value="crawl">Crawl space</option><option value="partial">Partial basement</option><option value="full">Full basement</option></select></Field>
              <Field label="Roof"><input value={form.roofType} disabled={readOnly} onChange={(e) => set({ roofType: e.target.value })} placeholder="Gable, asphalt shingle over plank…" /></Field>
              <Field label="Condition and hazards found" wide><textarea rows={3} value={form.conditionNotes} disabled={readOnly} onChange={(e) => set({ conditionNotes: e.target.value })} /></Field>
            </div>
            {config.disallowedConstruction.includes(form.constructionType) ? <p className="trn-callout warning">{form.constructionType} construction isn't allowed for live-fire training under this department's rules.</p> : null}
          </Section>
          <Section title="Owner">
            <div className="trn-grid">
              <Field label="Owner name"><input value={form.owner?.name || ""} disabled={readOnly} onChange={(e) => set({ owner: { ...form.owner, name: e.target.value } })} /></Field>
              <Field label="Phone"><input value={form.owner?.phone || ""} disabled={readOnly} onChange={(e) => set({ owner: { ...form.owner, phone: e.target.value } })} /></Field>
              <Field label="Email"><input type="email" value={form.owner?.email || ""} disabled={readOnly} onChange={(e) => set({ owner: { ...form.owner, email: e.target.value } })} /></Field>
              <Field label="Mailing address" wide><input value={form.owner?.mailingAddress || ""} disabled={readOnly} onChange={(e) => set({ owner: { ...form.owner, mailingAddress: e.target.value } })} /></Field>
            </div>
          </Section>
          {burns.length ? <Section title="Burn plans for this structure"><ul className="trn-list">{burns.map((b) => <li key={b.id}>{b.date} — {b.title} <small className="trn-muted">{b.status}</small></li>)}</ul></Section> : null}
        </>
      ) : null}

      {sectionOf(tab) && tab !== "site" ? <Section title={sectionOf(tab).title}>{renderChecklist(tab)}</Section> : null}

      {tab === "site" ? (
        <>
          {hasSite ? <Section title={`${sectionOf("site").title} checklist`}>{renderChecklist("site")}</Section> : null}
          <Section title="Exposures">
            <Rows rows={form.exposures} readOnly={readOnly} onChange={(exposures) => set({ exposures })} addLabel="Add exposure"
              blank={{ side: "", description: "", distanceFt: "", protection: "" }}
              columns={[{ key: "side", label: "Side", options: DIRECTIONS }, { key: "description", label: "Exposure", grow: true }, { key: "distanceFt", label: "Distance (ft)", type: "number" }, { key: "protection", label: "Protection plan", grow: true }]} />
          </Section>
          <Section title="Water sources near the site">
            <Rows rows={form.waterSources} readOnly={readOnly} onChange={(waterSources) => set({ waterSources })} addLabel="Add water source"
              blank={{ type: "", location: "", capacityGpm: "", distanceFt: "", notes: "" }}
              columns={[{ key: "type", label: "Type", options: ["Hydrant", "Draft site", "Tanker shuttle", "Portable tank", "Other"] }, { key: "location", label: "Location / hydrant #", grow: true }, { key: "capacityGpm", label: "Flow (gpm)", type: "number" }, { key: "distanceFt", label: "Distance (ft)", type: "number" }, { key: "notes", label: "Notes", grow: true }]} />
          </Section>
        </>
      ) : null}

      {tab === "documents" ? (
        <Section title="Documents & photos" actions={!readOnly ? (
          <>
            <select aria-label="Document type" value={docKind} onChange={(e) => setDocKind(e.target.value)}>{DOC_KINDS.map((k) => <option key={k}>{k}</option>)}</select>
            <label className="secondary-button trn-file"><input type="file" onChange={(e) => { upload(e.target.files?.[0], docKind); e.target.value = ""; }} disabled={Boolean(busy)} /><FileUp size={14} /> {busy === "upload" ? "Uploading…" : "Attach file"}</label>
          </>
        ) : null}>
          {(form.documents || []).length ? (
            <Table rowKey={(d) => d.storagePath || d.name} rows={form.documents}
              columns={[
                { key: "kind", label: "Type" },
                { key: "name", label: "File", render: (d) => <a href={d.url} target="_blank" rel="noreferrer">{d.name}</a> },
                { key: "uploadedByName", label: "Added by" },
                { key: "uploadedAt", label: "Added", render: (d) => String(d.uploadedAt || "").slice(0, 10) },
              ]} />
          ) : <p className="trn-muted">Attach the signed agreement, permits, asbestos report, utility confirmations, site plan and before photos.</p>}
        </Section>
      ) : null}

      {tab === "closeout" ? (
        <Section title="Demolition & close-out">
          <div className="trn-grid">
            <Field label="Responsible party"><input value={form.demolition?.responsibleParty || ""} disabled={readOnly} onChange={(e) => set({ demolition: { ...form.demolition, responsibleParty: e.target.value } })} placeholder="Owner, department, contractor" /></Field>
            <Field label="Contractor"><input value={form.demolition?.contractor || ""} disabled={readOnly} onChange={(e) => set({ demolition: { ...form.demolition, contractor: e.target.value } })} /></Field>
            <Field label="Scheduled"><input type="date" value={form.demolition?.scheduledDate || ""} disabled={readOnly} onChange={(e) => set({ demolition: { ...form.demolition, scheduledDate: e.target.value } })} /></Field>
            <Field label="Completed"><input type="date" value={form.demolition?.completedDate || ""} disabled={readOnly} onChange={(e) => set({ demolition: { ...form.demolition, completedDate: e.target.value } })} /></Field>
            <Field label="How the site was left / returned to the owner" wide><textarea rows={3} value={form.demolition?.dispositionNote || ""} disabled={readOnly} onChange={(e) => set({ demolition: { ...form.demolition, dispositionNote: e.target.value } })} /></Field>
          </div>
          <p className="trn-muted">A structure moves to "Burned" automatically when its burn is closed out. Record the demolition or hand-back here, then close it out.</p>
        </Section>
      ) : null}

      {tab === "history" ? (
        <Section title="History">
          <ul className="trn-history">{(live?.history || form.history || []).slice().reverse().map((h, i) => (
            <li key={i}><History size={12} /> <strong>{h.action.replace("status:", "→ ")}</strong> {h.byName} <small className="trn-muted">{String(h.at).replace("T", " ").slice(0, 16)}</small>{h.note ? <div className="trn-muted">{h.note}</div> : null}</li>
          ))}</ul>
        </Section>
      ) : null}
    </div>
  );
}

export default function LiveFireStructures({ onOpen }) {
  const t = useTraining();
  const config = useMemo(() => liveFireConfig(t.settings), [t.settings]);
  const [filter, setFilter] = useState("active");
  const [q, setQ] = useState("");
  const rows = useMemo(() => t.liveFireStructures
    .filter((s) => filter === "all" || (filter === "active" ? !["closed", "withdrawn"].includes(s.status) : s.status === filter))
    .filter((s) => !q.trim() || [s.name, s.address, s.city, s.owner?.name, s.parcel].join(" ").toLowerCase().includes(q.trim().toLowerCase()))
    .map((s) => ({ ...s, readiness: structureReadiness(s, config) }))
    .sort((a, b) => (STRUCTURE_STATUSES[a.status || "prospect"]?.order ?? 9) - (STRUCTURE_STATUSES[b.status || "prospect"]?.order ?? 9) || String(a.targetBurnDate || "9").localeCompare(String(b.targetBurnDate || "9"))),
  [t.liveFireStructures, filter, q, config]);

  return (
    <Section title="Acquired structures" actions={t.flags.canEdit ? <button type="button" className="primary-button" onClick={() => onOpen({})}><CirclePlus size={14} /> Add structure</button> : null}>
      <div className="trn-filters">
        <select aria-label="Status" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="active">Active (not closed or withdrawn)</option>
          <option value="all">All</option>
          {Object.entries(STRUCTURE_STATUSES).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
        </select>
        <input className="trn-grow" aria-label="Search structures" placeholder="Search address, owner, parcel…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {rows.length ? (
        <Table rows={rows} onRowClick={(s) => onOpen(s)}
          columns={[
            { key: "name", label: "Structure", render: (s) => <><strong>{s.name || s.address}</strong><br /><small className="trn-muted">{[s.address, s.city].filter(Boolean).join(", ")}</small></> },
            { key: "constructionType", label: "Construction", render: (s) => `${s.constructionType || ""}${s.stories ? ` · ${s.stories} story` : ""}` },
            { key: "owner", label: "Owner", render: (s) => s.owner?.name || "—" },
            { key: "status", label: "Status", render: (s) => <StructureStatus status={s.status} /> },
            { key: "readiness", label: "Readiness", render: (s) => <span className={s.readiness.ready ? "trn-tone-success" : ""}>{s.readiness.percent}% <small className="trn-muted">({s.readiness.done}/{s.readiness.required})</small></span> },
            { key: "targetBurnDate", label: "Target burn", render: (s) => s.targetBurnDate || "—" },
          ]} />
      ) : (
        <EmptyState title="No acquired structures">
          Add a building offered for live-fire training to track the owner agreement, permits, asbestos survey, utility disconnects, preparation and final inspections before it can be scheduled.
        </EmptyState>
      )}
    </Section>
  );
}
