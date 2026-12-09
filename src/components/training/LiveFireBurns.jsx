import { useMemo, useState } from "react";
import { ArrowLeft, CirclePlus, ClipboardCheck, Flame, History, Printer, Save, Trash2, Users } from "lucide-react";
import { useTraining } from "./useTrainingData.js";
import { Badge, EmptyState, ErrorNote, Field, Notice, Section, Table, todayIso } from "./TrainingUi.jsx";
import { RecordEditor } from "./TrainingRecords.jsx";
import {
  BURN_STATUSES, BURN_TRANSITIONS, burnStudents, canBurnTransition, EVOLUTION_BLANK, evolutionWarnings, goNoGo,
  liveFireConfig, nfaFireFlow, postBurnProblems, SITE_TYPES, STRUCTURE_STATUSES, trainingRecordFromBurn, waterSupplyTotals,
} from "../../lib/training/liveFire.js";
import { activeChecks, activeRoles } from "../../lib/training/liveFireConfig.js";
import { linkTrainingRecord, saveBurn, transitionBurn } from "../../lib/training/liveFireService.js";
import { friendlyError } from "../../lib/friendlyError.js";

export function BurnStatus({ status }) {
  const s = BURN_STATUSES[status || "planning"] || BURN_STATUSES.planning;
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

function blankBurn(t, config, extra = {}) {
  const firstSite = Object.keys(SITE_TYPES).find((k) => config.siteTypes[k]) || "acquired";
  return {
    title: "", date: todayIso(), startTime: "08:00", endTime: "16:00", siteType: firstSite, structureId: "", resourceId: "", siteName: "", siteInspectionDue: "", siteInspected: false,
    objectives: "", standardRef: config.jurisdiction.standardRef, evolutionsPlanned: 0, exitPathRooms: "",
    roles: { instructorInCharge: t.actor.name || "" }, instructors: [], participants: [],
    water: { requiredGpm: "", calc: { lengthFt: "", widthFt: "", involvementPct: 25 }, attackLines: [{ label: "Attack 1", gpm: "" }], backupLines: [{ label: "Backup 1", gpm: "" }], primarySource: { type: "Hydrant", location: "", capacityGpm: "" }, secondarySource: { type: "Engine / tanker", location: "", capacityGpm: "" }, sourcesIndependent: false },
    fuel: { description: "", classAOnly: false, noProhibited: false },
    weather: { forecastChecked: false, checkedAt: "", conditions: "", tempF: "", windMph: "", gustMph: "", windDir: "", humidityPct: "", heatIndexF: "", redFlag: false },
    comms: { primaryChannel: "", emergencyChannel: "", dispatchNotified: false, notes: "" },
    emergencyPlan: { hospital: "", burnCenter: "", emsUnit: "", landingZone: "", evacSignal: "Three long air-horn blasts, repeated; all crews exit and report PAR", routes: "" },
    preBurn: {}, evolutions: [], postBurn: {},
    ...extra,
  };
}

const BURN_TABS = [
  ["plan", "Plan"], ["people", "Roles & people"], ["water", "Water supply"], ["fuelWeather", "Fuel & weather"], ["comms", "Comms & emergency"],
  ["go", "Go / No-Go"], ["day", "Burn day"], ["post", "Post-burn"], ["history", "History"],
];

function Check({ checked, onChange, children, disabled }) {
  return <label className="trn-inline-label"><input type="checkbox" checked={Boolean(checked)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {children}</label>;
}

function LineRows({ rows = [], onChange, readOnly, label }) {
  const update = (i, p) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="lf-rows">
      {rows.map((r, i) => (
        <div key={i} className="lf-row">
          <input aria-label={`${label} name`} value={r.label || ""} disabled={readOnly} onChange={(e) => update(i, { label: e.target.value })} />
          <input aria-label={`${label} size`} placeholder="Size (e.g. 1¾″)" value={r.size || ""} disabled={readOnly} onChange={(e) => update(i, { size: e.target.value })} />
          <input aria-label={`${label} flow`} type="number" min="0" placeholder="gpm" value={r.gpm ?? ""} disabled={readOnly} onChange={(e) => update(i, { gpm: e.target.value })} />
          <input aria-label={`${label} supplied by`} className="trn-grow" placeholder="Supplied by (engine / source)" value={r.suppliedBy || ""} disabled={readOnly} onChange={(e) => update(i, { suppliedBy: e.target.value })} />
          {!readOnly ? <button type="button" className="icon-button" aria-label="Remove line" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></button> : null}
        </div>
      ))}
      {!readOnly ? <button type="button" className="secondary-button" onClick={() => onChange([...rows, { label: `${label} ${rows.length + 1}`, gpm: "" }])}><CirclePlus size={14} /> Add {label.toLowerCase()} line</button> : null}
    </div>
  );
}

function GoNoGoPanel({ result, burn }) {
  return (
    <div className="lf-go">
      <div className={`lf-go-banner ${result.go ? "go" : "nogo"}`}>
        <strong>{result.go ? "GO — every planning requirement is met" : `NO-GO — ${result.blockers.length} item${result.blockers.length === 1 ? "" : "s"} open`}</strong>
        <small>Students {result.ratio.students} · Instructors {result.ratio.instructors} · Limit {result.ratio.max}:1</small>
      </div>
      <div className="trn-two">
        {result.groups.map((g) => (
          <div key={g.key} className={`lf-go-group ${g.problems.length ? "open" : "ok"}`}>
            <h4>{g.problems.length ? "✕" : "✓"} {g.title}</h4>
            {g.problems.length ? <ul>{g.problems.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="trn-muted">Complete.</p>}
          </div>
        ))}
      </div>
      <h4>Before ignition on burn day</h4>
      {result.burnDay.length ? <ul className="trn-callout warning">{result.burnDay.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="trn-callout success">Briefing, walkthrough and pre-burn checks complete.</p>}
      {burn.approvedByName ? <p className="trn-muted">Approved by {burn.approvedByName} on {String(burn.approvedAt).replace("T", " ").slice(0, 16)}{burn.configVersion !== undefined ? ` against version ${burn.configVersion} of the department's live fire rules` : ""}.</p> : null}
    </div>
  );
}

export function BurnDetail({ initial, onBack, focusTab }) {
  const t = useTraining();
  const config = useMemo(() => liveFireConfig(t.settings), [t.settings]);
  const live = t.liveFireBurns.find((b) => b.id === initial?.id);
  const [form, setForm] = useState(() => ({ ...blankBurn(t, config), ...(live || initial || {}) }));
  const roleDefs = activeRoles(config);
  const preChecks = activeChecks(config.preBurnChecks);
  const postChecks = activeChecks(config.postBurnChecks);
  const th = config.thresholds;
  const [tab, setTab] = useState(focusTab || "plan");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reason, setReason] = useState("");
  const [makeRecord, setMakeRecord] = useState(false);
  const set = (p) => setForm((f) => ({ ...f, ...p }));
  const setIn = (key, p) => setForm((f) => ({ ...f, [key]: { ...(f[key] || {}), ...p } }));
  const status = live?.status || "planning";
  const current = { ...form, status, createdBy: live?.createdBy || form.createdBy, approvedByName: live?.approvedByName, approvedAt: live?.approvedAt, configVersion: live?.configVersion };
  const structure = form.structureId ? t.liveFireStructures.find((s) => s.id === form.structureId) : null;
  const result = goNoGo(current, { structure, config });
  const warnings = evolutionWarnings(form);
  const closed = ["closed", "cancelled"].includes(status);
  const readOnly = !t.flags.canEdit || closed;
  const planLocked = readOnly || ["active", "completed"].includes(status);
  const dirty = JSON.stringify(stripMeta(live || {})) !== JSON.stringify(stripMeta({ ...form, status }));
  const actor = { ...t.actor, today: todayIso() };
  const names = useMemo(() => t.personnel.map((p) => p.name).filter(Boolean), [t.personnel]);
  const burnBuildings = t.resources.filter((r) => /burn|prop|ground/i.test(`${r.kind} ${r.name}`));
  const structures = t.liveFireStructures.filter((s) => !["closed", "withdrawn"].includes(s.status) || s.id === form.structureId);

  async function save() {
    if (!String(form.title).trim()) { setError("Name the burn."); return null; }
    setBusy("save"); setError("");
    try {
      const { saved, reverted } = await saveBurn(t.departmentId, form, t.actor);
      setForm((f) => ({ ...f, id: saved.id }));
      setNotice(reverted ? "Saved. The plan changed after approval, so it's back in planning and needs a new go/no-go approval." : "Burn plan saved.");
      return saved;
    } catch (e) { setError(friendlyError(e, "Couldn't save the burn plan.")); return null; } finally { setBusy(""); }
  }

  async function act(action) {
    setError("");
    let saved = form.id ? form : null;
    if (dirty && !closed) saved = await save();
    if (!saved?.id) return;
    setBusy(action);
    try {
      await transitionBurn(t.departmentId, saved.id, action, actor, { config, reason });
      setReason("");
      setNotice(`${BURN_TRANSITIONS[action].label}: done.`);
      if (action === "start") setTab("day");
      if (action === "stop") setTab("post");
    } catch (e) { setError(friendlyError(e, "Couldn't update the burn.")); } finally { setBusy(""); }
  }

  // ---- people
  function addPeople(ids) {
    const add = ids.filter((id) => !form.participants.some((p) => String(p.personId) === String(id))).map((id) => {
      const p = t.personnel.find((x) => String(x.id) === String(id));
      return p ? { personId: String(p.id), name: p.name, rank: p.rank || "", attendance: "", prereqVerified: false, scbaFit: false, briefed: false, walkthrough: false } : null;
    }).filter(Boolean);
    set({ participants: [...form.participants, ...add] });
  }
  const updateP = (i, p) => set({ participants: form.participants.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const [pick, setPick] = useState("");
  const [ext, setExt] = useState("");
  const certsFor = (personId) => t.certifications.filter((c) => String(c.personnelId || "") === String(personId)).map((c) => c.type).filter(Boolean);

  const totals = waterSupplyTotals(form.water);
  const calc = form.water?.calc || {};
  const suggested = nfaFireFlow(calc.lengthFt || structure?.lengthFt, calc.widthFt || structure?.widthFt, calc.involvementPct || 25);

  const actions = Object.entries(BURN_TRANSITIONS).filter(([, tr]) => tr.from.includes(status));
  const dayLocked = readOnly || !["approved", "active"].includes(status);

  return (
    <div className="trn-page lf-detail">
      <div className="trn-detail-head">
        <button type="button" className="text-button" onClick={onBack}><ArrowLeft size={14} /> Burn plans</button>
        <div className="trn-actions">
          <button type="button" className="secondary-button" onClick={() => window.print()}><Printer size={14} /> Print plan</button>
          {!readOnly ? <button type="button" className="primary-button" onClick={save} disabled={Boolean(busy) || (!dirty && form.id)}><Save size={14} /> {busy === "save" ? "Saving…" : "Save"}</button> : null}
        </div>
      </div>
      <header className="lf-title">
        <Flame size={18} />
        <div><h3>{form.title || "New burn plan"}</h3><p className="trn-muted">{[form.date, SITE_TYPES[form.siteType], structure ? structure.address : form.siteName].filter(Boolean).join(" · ")}</p></div>
        <BurnStatus status={status} />
      </header>
      <ErrorNote error={error} onClose={() => setError("")} />
      <Notice message={notice} onClose={() => setNotice("")} />

      <div className={`lf-go-strip ${result.go ? "go" : "nogo"}`}>
        <button type="button" className="text-button" onClick={() => setTab("go")}>{result.go ? "GO" : "NO-GO"} — {result.go ? "planning complete" : `${result.blockers.length} open`}</button>
        {actions.length && form.id ? (
          <div className="trn-actions">
            {actions.map(([key, tr]) => {
              const check = canBurnTransition(current, key, actor, { structure, config, reason: tr.reasonRequired ? reason || "x" : "" });
              return <button key={key} type="button" className={["approve", "start", "close"].includes(key) ? "primary-button" : "secondary-button"} disabled={Boolean(busy) || !check.ok} title={check.reason} onClick={() => act(key)}>{busy === key ? "Working…" : tr.label}</button>;
            })}
            {actions.some(([, tr]) => tr.reasonRequired) ? <input aria-label="Reason" placeholder="Reason (to cancel or revoke)" value={reason} onChange={(e) => setReason(e.target.value)} /> : null}
          </div>
        ) : null}
      </div>
      {status === "approved" && !readOnly ? <p className="trn-callout info">Approved. Weather, attendance, briefing and pre-burn checks can still be updated; changing anything else sends the plan back for a new approval.</p> : null}

      <nav className="inspections-subnav lf-tabs" aria-label="Burn plan sections">
        {BURN_TABS.map(([k, label]) => <button key={k} type="button" className={`inspections-subnav-item${tab === k ? " active" : ""}`} onClick={() => setTab(k)}>{label}</button>)}
      </nav>
      <datalist id="lf-people">{names.map((n) => <option key={n} value={n} />)}</datalist>

      {tab === "plan" ? (
        <Section title="Burn plan">
          <div className="trn-grid">
            <Field label="Title" wide><input value={form.title} disabled={planLocked} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Acquired structure burn — 1420 Elm St" /></Field>
            <Field label="Date"><input type="date" value={form.date} disabled={planLocked} onChange={(e) => set({ date: e.target.value })} /></Field>
            <Field label="Start"><input type="time" value={form.startTime} disabled={planLocked} onChange={(e) => set({ startTime: e.target.value })} /></Field>
            <Field label="End"><input type="time" value={form.endTime} disabled={planLocked} onChange={(e) => set({ endTime: e.target.value })} /></Field>
            <Field label="Site type"><select value={form.siteType} disabled={planLocked} onChange={(e) => set({ siteType: e.target.value })}>{Object.entries(SITE_TYPES).filter(([k]) => config.siteTypes[k] || k === form.siteType).map(([k, l]) => <option key={k} value={k}>{l}{config.siteTypes[k] ? "" : " — not allowed"}</option>)}</select></Field>
            {form.siteType === "acquired" ? (
              <Field label="Acquired structure" wide hint={structure ? `${STRUCTURE_STATUSES[structure.status || "prospect"].label}` : "Only structures marked ready to burn pass the go/no-go."}>
                <select value={form.structureId} disabled={planLocked} onChange={(e) => set({ structureId: e.target.value })}>
                  <option value="">Choose a structure…</option>
                  {structures.map((s) => <option key={s.id} value={s.id}>{s.name || s.address} — {STRUCTURE_STATUSES[s.status || "prospect"].label}</option>)}
                </select>
              </Field>
            ) : (
              <>
                <Field label="Burn building / prop" wide>
                  <input list="lf-props" value={form.siteName} disabled={planLocked} onChange={(e) => {
                    const r = burnBuildings.find((x) => x.name === e.target.value);
                    set({ siteName: e.target.value, resourceId: r?.id || "", siteInspectionDue: r?.inspectionDue || form.siteInspectionDue });
                  }} />
                  <datalist id="lf-props">{burnBuildings.map((r) => <option key={r.id} value={r.name} />)}</datalist>
                </Field>
                <Field label="Structure / prop inspection due"><input type="date" value={form.siteInspectionDue} disabled={planLocked} onChange={(e) => set({ siteInspectionDue: e.target.value })} /></Field>
                <Field label="Pre-burn inspection of the building / prop"><Check checked={form.siteInspected} disabled={planLocked} onChange={(v) => set({ siteInspected: v })}>Inspected and fit for use</Check></Field>
              </>
            )}
            <Field label="Evolutions planned"><input type="number" min="0" value={form.evolutionsPlanned} disabled={planLocked} onChange={(e) => set({ evolutionsPlanned: Number(e.target.value) || 0 })} /></Field>
            <Field label="Rooms on exit paths (never fire rooms)" hint="Comma-separated; the ignition log warns if one is used"><input value={form.exitPathRooms} disabled={planLocked} onChange={(e) => set({ exitPathRooms: e.target.value })} /></Field>
            <Field label="Standard / policy reference"><input value={form.standardRef} disabled={planLocked} onChange={(e) => set({ standardRef: e.target.value })} /></Field>
            <Field label="Learning objectives" wide><textarea rows={3} value={form.objectives} disabled={planLocked} onChange={(e) => set({ objectives: e.target.value })} placeholder="Fire behavior observation, interior attack, search, ventilation, RIT…" /></Field>
            <Field label="Scenario plan" wide><textarea rows={4} value={form.scenarioPlan || ""} disabled={planLocked} onChange={(e) => set({ scenarioPlan: e.target.value })} placeholder="Evolution order, fire rooms, crew rotations, rest/rehab cycles" /></Field>
          </div>
          {structure && form.siteType === "acquired" && structure.status !== "ready" ? <p className="trn-callout warning">{structure.name || structure.address} is {STRUCTURE_STATUSES[structure.status || "prospect"].label.toLowerCase()}. Finish its checklist on the Acquired Structures tab before this burn can be approved.</p> : null}
        </Section>
      ) : null}

      {tab === "people" ? (
        <>
          <Section title="Command & safety roles">
            <div className="trn-grid">
              {roleDefs.map(({ key, label, required }) => (
                <Field key={key} label={`${label}${required ? "" : " (optional)"}`}><input list="lf-people" value={form.roles?.[key] || ""} disabled={planLocked} onChange={(e) => setIn("roles", { [key]: e.target.value })} /></Field>
              ))}
            </div>
            {config.exclusiveRoles.length ? <p className="trn-muted">Can't be the same person: {config.exclusiveRoles.map(([a, b]) => `${config.roles.find((r) => r.key === a)?.label} / ${config.roles.find((r) => r.key === b)?.label}`).join("; ")}. Names can be mutual-aid members who aren't on your roster.</p> : null}
          </Section>
          <Section title="Instructors" actions={<small className="trn-muted">{result.ratio.instructors} instructor{result.ratio.instructors === 1 ? "" : "s"} (includes the instructor-in-charge)</small>}>
            <div className="lf-rows">
              {(form.instructors || []).map((ins, i) => (
                <div key={i} className="lf-row">
                  <input list="lf-people" aria-label="Instructor" placeholder="Name" value={ins.name || ""} disabled={planLocked} onChange={(e) => {
                    const p = t.personnel.find((x) => x.name === e.target.value);
                    set({ instructors: form.instructors.map((x, j) => (j === i ? { ...x, name: e.target.value, personId: p ? String(p.id) : "" } : x)) });
                  }} />
                  <input aria-label="Assignment" className="trn-grow" placeholder="Assignment (crew, interior, stairs…)" value={ins.assignment || ""} disabled={planLocked} onChange={(e) => set({ instructors: form.instructors.map((x, j) => (j === i ? { ...x, assignment: e.target.value } : x)) })} />
                  <input aria-label="Instructor qualification" placeholder="Qualification" value={ins.qualification || ""} disabled={planLocked} onChange={(e) => set({ instructors: form.instructors.map((x, j) => (j === i ? { ...x, qualification: e.target.value } : x)) })} />
                  {!planLocked ? <button type="button" className="icon-button" aria-label="Remove instructor" onClick={() => set({ instructors: form.instructors.filter((_, j) => j !== i) })}><Trash2 size={14} /></button> : null}
                </div>
              ))}
              {!planLocked ? <button type="button" className="secondary-button" onClick={() => set({ instructors: [...(form.instructors || []), { name: "", assignment: "" }] })}><CirclePlus size={14} /> Add instructor</button> : null}
            </div>
          </Section>
          <Section title="Students" actions={<span className={result.ratio.ok ? "trn-muted" : "trn-tone-critical"}>{result.ratio.students} student{result.ratio.students === 1 ? "" : "s"} · limit {result.ratio.max} per instructor</span>}>
            {!readOnly && status !== "completed" ? (
              <div className="trn-filters">
                <select aria-label="Add student" value={pick} onChange={(e) => { if (e.target.value) addPeople([e.target.value]); setPick(""); }}>
                  <option value="">Add a member…</option>
                  {t.personnel.filter((p) => !form.participants.some((x) => String(x.personId) === String(p.id))).map((p) => <option key={p.id} value={p.id}>{p.name}{p.rank ? ` (${p.rank})` : ""}</option>)}
                </select>
                <input aria-label="Outside participant" placeholder="Outside participant (name, agency)" value={ext} onChange={(e) => setExt(e.target.value)} />
                <button type="button" className="secondary-button" disabled={!ext.trim()} onClick={() => { set({ participants: [...form.participants, { personId: `EXT-${Date.now()}`, name: ext.trim(), attendance: "", external: true }] }); setExt(""); }}><Users size={14} /> Add</button>
              </div>
            ) : null}
            {form.participants.length ? (
              <div className="data-table-wrap"><table className="trn-table lf-roster">
                <thead><tr><th>Student</th><th>Prereqs verified</th><th>SCBA fit current</th><th>Briefed</th><th>Walkthrough</th><th>Attendance</th><th /></tr></thead>
                <tbody>{form.participants.map((p, i) => (
                  <tr key={p.personId || i}>
                    <td><strong>{p.name}</strong>{p.rank ? <small className="trn-muted"> {p.rank}</small> : null}{!p.external && certsFor(p.personId).length ? <div className="trn-muted lf-certs">{certsFor(p.personId).slice(0, 4).join(" · ")}</div> : null}</td>
                    <td><input type="checkbox" aria-label={`${p.name} prerequisites`} checked={Boolean(p.prereqVerified)} disabled={planLocked} onChange={(e) => updateP(i, { prereqVerified: e.target.checked })} /></td>
                    <td><input type="checkbox" aria-label={`${p.name} SCBA fit`} checked={Boolean(p.scbaFit)} disabled={planLocked} onChange={(e) => updateP(i, { scbaFit: e.target.checked })} /></td>
                    <td><input type="checkbox" aria-label={`${p.name} briefed`} checked={Boolean(p.briefed)} disabled={dayLocked} onChange={(e) => updateP(i, { briefed: e.target.checked })} /></td>
                    <td><input type="checkbox" aria-label={`${p.name} walkthrough`} checked={Boolean(p.walkthrough)} disabled={dayLocked} onChange={(e) => updateP(i, { walkthrough: e.target.checked })} /></td>
                    <td><select aria-label={`${p.name} attendance`} value={p.attendance || ""} disabled={readOnly} onChange={(e) => updateP(i, { attendance: e.target.value })}><option value="">—</option><option value="present">Present</option><option value="partial">Partial</option><option value="absent">Absent</option><option value="excused">Excused</option></select></td>
                    <td>{status === "planning" && !readOnly ? <button type="button" className="icon-button" aria-label={`Remove ${p.name}`} onClick={() => set({ participants: form.participants.filter((_, j) => j !== i) })}><Trash2 size={14} /></button> : null}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <p className="trn-muted">No students yet.</p>}
            <p className="trn-muted">Prerequisites: confirm each student has completed the training your department requires before live fire (e.g. Firefighter I or the equivalent modules). Their certifications on file are shown under their name.</p>
          </Section>
        </>
      ) : null}

      {tab === "water" ? (
        <Section title="Water supply" actions={<span className="trn-muted">Attack {totals.attack} gpm · Backup {totals.backup} gpm · Required {totals.required || "—"} gpm</span>}>
          <div className="trn-grid">
            <Field label="Fire area length (ft)"><input type="number" min="0" value={calc.lengthFt ?? ""} placeholder={structure?.lengthFt || ""} disabled={planLocked} onChange={(e) => setIn("water", { calc: { ...calc, lengthFt: e.target.value } })} /></Field>
            <Field label="Fire area width (ft)"><input type="number" min="0" value={calc.widthFt ?? ""} placeholder={structure?.widthFt || ""} disabled={planLocked} onChange={(e) => setIn("water", { calc: { ...calc, widthFt: e.target.value } })} /></Field>
            <Field label="Planned involvement (%)"><input type="number" min="1" max="100" value={calc.involvementPct ?? ""} disabled={planLocked} onChange={(e) => setIn("water", { calc: { ...calc, involvementPct: e.target.value } })} /></Field>
            <Field label="Required fire flow (gpm)" hint={suggested ? `NFA formula (L×W÷3 × involvement): ${suggested} gpm` : "Enter the fire area to calculate"}>
              <div className="trn-inline"><input type="number" min="0" value={form.water?.requiredGpm ?? ""} disabled={planLocked} onChange={(e) => setIn("water", { requiredGpm: e.target.value })} />
                {suggested && !planLocked ? <button type="button" className="secondary-button" onClick={() => setIn("water", { requiredGpm: suggested })}>Use {suggested}</button> : null}</div>
            </Field>
          </div>
          <h4>Attack lines</h4>
          <LineRows label="Attack" rows={form.water?.attackLines} readOnly={planLocked} onChange={(attackLines) => setIn("water", { attackLines })} />
          <h4>Backup lines</h4>
          <LineRows label="Backup" rows={form.water?.backupLines} readOnly={planLocked} onChange={(backupLines) => setIn("water", { backupLines })} />
          <h4>Sources</h4>
          <div className="trn-two">
            {[["primarySource", "Primary source (attack lines)"], ["secondarySource", "Secondary source (backup lines)"]].map(([key, label]) => (
              <div key={key} className="trn-fieldset"><strong>{label}</strong>
                <div className="trn-grid">
                  <Field label="Type"><select value={form.water?.[key]?.type || ""} disabled={planLocked} onChange={(e) => setIn("water", { [key]: { ...form.water?.[key], type: e.target.value } })}>{["Hydrant", "Engine / tanker", "Draft site", "Portable tank", "Other"].map((o) => <option key={o}>{o}</option>)}</select></Field>
                  <Field label="Location / ID"><input value={form.water?.[key]?.location || ""} disabled={planLocked} onChange={(e) => setIn("water", { [key]: { ...form.water?.[key], location: e.target.value } })} /></Field>
                  <Field label="Available flow (gpm)"><input type="number" min="0" value={form.water?.[key]?.capacityGpm || ""} disabled={planLocked} onChange={(e) => setIn("water", { [key]: { ...form.water?.[key], capacityGpm: e.target.value } })} /></Field>
                </div>
              </div>
            ))}
          </div>
          <Check checked={form.water?.sourcesIndependent} disabled={planLocked} onChange={(v) => setIn("water", { sourcesIndependent: v })}>The attack and backup lines are supplied from separate sources, so losing one doesn't stop both.</Check>
          {structure?.waterSources?.length ? <p className="trn-muted">Sources recorded for this structure: {structure.waterSources.map((w) => `${w.type} ${w.location} (${w.capacityGpm || "?"} gpm)`).join("; ")}</p> : null}
          {result.groups.find((g) => g.key === "water").problems.length ? <ul className="trn-callout warning">{result.groups.find((g) => g.key === "water").problems.map((p) => <li key={p}>{p}</li>)}</ul> : <p className="trn-callout success">Water supply meets the plan's checks.</p>}
        </Section>
      ) : null}

      {tab === "fuelWeather" ? (
        <>
          <Section title="Fuel">
            <Field label="Fuel and load per evolution" wide><textarea rows={3} value={form.fuel?.description || ""} disabled={planLocked} onChange={(e) => setIn("fuel", { description: e.target.value })} placeholder="e.g. 2 standard wood pallets + 1 bale untreated excelsior per evolution; kindling" /></Field>
            <Check checked={form.fuel?.classAOnly} disabled={planLocked} onChange={(v) => setIn("fuel", { classAOnly: v })}>Fuel is ordinary Class A material of known burning characteristics only</Check>
            {config.prohibitedFuels.length ? <>
              <Check checked={form.fuel?.noProhibited} disabled={planLocked} onChange={(v) => setIn("fuel", { noProhibited: v })}>None of these will be used:</Check>
              <ul className="trn-list lf-prohibited">{config.prohibitedFuels.map((f) => <li key={f}>{f}</li>)}</ul>
            </> : null}
          </Section>
          <Section title="Weather" actions={<small className="trn-muted">Limits: {[th.maxWindMph !== "" ? `wind ≤ ${th.maxWindMph} mph` : "", th.maxGustMph !== "" ? `gusts ≤ ${th.maxGustMph} mph` : "", th.minHumidityPct ? `humidity ≥ ${th.minHumidityPct}%` : "", th.maxHeatIndexF !== "" ? `heat index ≤ ${th.maxHeatIndexF}°F` : ""].filter(Boolean).join(", ") || "none set"}</small>}>
            <div className="trn-grid">
              <Field label="Conditions"><input value={form.weather?.conditions || ""} disabled={readOnly || status === "completed"} onChange={(e) => setIn("weather", { conditions: e.target.value })} placeholder="Clear, overcast, rain…" /></Field>
              <Field label="Temperature (°F)"><input type="number" value={form.weather?.tempF ?? ""} disabled={readOnly || status === "completed"} onChange={(e) => setIn("weather", { tempF: e.target.value })} /></Field>
              <Field label="Heat index (°F)"><input type="number" value={form.weather?.heatIndexF ?? ""} disabled={readOnly || status === "completed"} onChange={(e) => setIn("weather", { heatIndexF: e.target.value })} /></Field>
              <Field label="Wind (mph)"><input type="number" min="0" value={form.weather?.windMph ?? ""} disabled={readOnly || status === "completed"} onChange={(e) => setIn("weather", { windMph: e.target.value })} /></Field>
              <Field label="Gusts (mph)"><input type="number" min="0" value={form.weather?.gustMph ?? ""} disabled={readOnly || status === "completed"} onChange={(e) => setIn("weather", { gustMph: e.target.value })} /></Field>
              <Field label="Wind from"><input value={form.weather?.windDir || ""} disabled={readOnly || status === "completed"} onChange={(e) => setIn("weather", { windDir: e.target.value })} placeholder="SW" /></Field>
              <Field label="Relative humidity (%)"><input type="number" min="0" max="100" value={form.weather?.humidityPct ?? ""} disabled={readOnly || status === "completed"} onChange={(e) => setIn("weather", { humidityPct: e.target.value })} /></Field>
            </div>
            <Check checked={form.weather?.redFlag} disabled={readOnly || status === "completed"} onChange={(v) => setIn("weather", { redFlag: v })}>Red-flag warning or burn ban in effect</Check>
            <div className="trn-inline">
              <Check checked={form.weather?.forecastChecked} disabled={readOnly || status === "completed"} onChange={(v) => setIn("weather", { forecastChecked: v, checkedAt: v ? new Date().toISOString() : "" })}>Forecast checked</Check>
              {form.weather?.checkedAt ? <small className="trn-muted">at {String(form.weather.checkedAt).replace("T", " ").slice(0, 16)}</small> : null}
            </div>
            <p className="trn-muted">Re-check the weather on burn day; heat stress, wind shifts and smoke direction can stop a burn even after approval.</p>
          </Section>
        </>
      ) : null}

      {tab === "comms" ? (
        <>
          <Section title="Communications">
            <div className="trn-grid">
              <Field label="Training channel"><input value={form.comms?.primaryChannel || ""} disabled={planLocked} onChange={(e) => setIn("comms", { primaryChannel: e.target.value })} /></Field>
              <Field label="Emergency / mayday channel"><input value={form.comms?.emergencyChannel || ""} disabled={planLocked} onChange={(e) => setIn("comms", { emergencyChannel: e.target.value })} /></Field>
              <Field label="Dispatch notified"><Check checked={form.comms?.dispatchNotified} disabled={readOnly} onChange={(v) => setIn("comms", { dispatchNotified: v })}>Dispatch knows the time, location and channels</Check></Field>
              <Field label="Notes" wide><textarea rows={2} value={form.comms?.notes || ""} disabled={planLocked} onChange={(e) => setIn("comms", { notes: e.target.value })} /></Field>
            </div>
          </Section>
          <Section title="Emergency plan">
            <div className="trn-grid">
              <Field label="Receiving hospital"><input value={form.emergencyPlan?.hospital || ""} disabled={planLocked} onChange={(e) => setIn("emergencyPlan", { hospital: e.target.value })} /></Field>
              <Field label="Burn center"><input value={form.emergencyPlan?.burnCenter || ""} disabled={planLocked} onChange={(e) => setIn("emergencyPlan", { burnCenter: e.target.value })} /></Field>
              <Field label="EMS unit on scene"><input value={form.emergencyPlan?.emsUnit || ""} disabled={planLocked} onChange={(e) => setIn("emergencyPlan", { emsUnit: e.target.value })} /></Field>
              <Field label="Helicopter landing zone"><input value={form.emergencyPlan?.landingZone || ""} disabled={planLocked} onChange={(e) => setIn("emergencyPlan", { landingZone: e.target.value })} /></Field>
              <Field label="Evacuation signal" wide><input value={form.emergencyPlan?.evacSignal || ""} disabled={planLocked} onChange={(e) => setIn("emergencyPlan", { evacSignal: e.target.value })} /></Field>
              <Field label="Evacuation routes and meeting point" wide><textarea rows={2} value={form.emergencyPlan?.routes || ""} disabled={planLocked} onChange={(e) => setIn("emergencyPlan", { routes: e.target.value })} /></Field>
            </div>
          </Section>
        </>
      ) : null}

      {tab === "go" ? <Section title="Go / No-Go"><GoNoGoPanel result={result} burn={current} /></Section> : null}

      {tab === "day" ? (
        <>
          <Section title="Pre-burn safety checks" actions={<small className="trn-muted">Required before the burn can start</small>}>
            <div className="trn-checks">{preChecks.map((c) => <Check key={c.key} checked={form.preBurn?.[c.key]} disabled={dayLocked} onChange={(v) => setIn("preBurn", { [c.key]: v })}>{c.label}{c.required ? "" : " (optional)"}{c.citation ? <small className="trn-muted"> — {c.citation}</small> : null}</Check>)}</div>
            <p className="trn-muted">Mark each student briefed and walked through on the Roles & people tab.</p>
            {status === "planning" ? <p className="trn-callout info">These open once the plan is approved.</p> : null}
          </Section>
          <Section title="Evolutions & ignition log" actions={!readOnly && ["active", "approved", "planning"].includes(status) ? <button type="button" className="secondary-button" onClick={() => set({ evolutions: [...(form.evolutions || []), { ...EVOLUTION_BLANK, n: (form.evolutions || []).length + 1, ignitedBy: form.roles?.ignitionOfficer || "" }] })}><CirclePlus size={14} /> Add evolution</button> : null}>
            {(form.evolutions || []).length ? (
              <div className="data-table-wrap"><table className="trn-table lf-evolutions">
                <thead><tr><th>#</th><th>Scenario / crews</th><th>Fire room</th><th>Fuel</th><th>Lit</th><th>By</th><th>Knockdown</th><th>PAR</th><th>Notes</th><th /></tr></thead>
                <tbody>{form.evolutions.map((ev, i) => {
                  const up = (p) => set({ evolutions: form.evolutions.map((x, j) => (j === i ? { ...x, ...p } : x)) });
                  const lock = readOnly || status === "completed";
                  const now = () => new Date().toTimeString().slice(0, 5);
                  return (
                    <tr key={i}>
                      <td>{ev.n}</td>
                      <td><input aria-label="Scenario" value={ev.scenario} disabled={lock} onChange={(e) => up({ scenario: e.target.value })} /><input aria-label="Crews" placeholder="Crews" value={ev.crews} disabled={lock} onChange={(e) => up({ crews: e.target.value })} /></td>
                      <td><input aria-label="Fire room" value={ev.fireRoom} disabled={lock} onChange={(e) => up({ fireRoom: e.target.value })} /></td>
                      <td><input aria-label="Fuel" value={ev.fuel} disabled={lock} onChange={(e) => up({ fuel: e.target.value })} /></td>
                      <td><div className="trn-inline"><input type="time" aria-label="Ignition time" value={ev.ignitionTime} disabled={lock} onChange={(e) => up({ ignitionTime: e.target.value })} />{!lock && status === "active" && !ev.ignitionTime ? <button type="button" className="text-button" onClick={() => up({ ignitionTime: now() })}>Now</button> : null}</div></td>
                      <td><input list="lf-people" aria-label="Ignited by" value={ev.ignitedBy} disabled={lock} onChange={(e) => up({ ignitedBy: e.target.value })} /></td>
                      <td><div className="trn-inline"><input type="time" aria-label="Knockdown time" value={ev.knockdownTime} disabled={lock} onChange={(e) => up({ knockdownTime: e.target.value })} />{!lock && status === "active" && ev.ignitionTime && !ev.knockdownTime ? <button type="button" className="text-button" onClick={() => up({ knockdownTime: now() })}>Now</button> : null}</div></td>
                      <td><input type="time" aria-label="PAR time" value={ev.parTime} disabled={lock} onChange={(e) => up({ parTime: e.target.value })} /></td>
                      <td><input aria-label="Notes" value={ev.notes} disabled={lock} onChange={(e) => up({ notes: e.target.value })} /></td>
                      <td>{!lock && !ev.ignitionTime ? <button type="button" className="icon-button" aria-label="Remove evolution" onClick={() => set({ evolutions: form.evolutions.filter((_, j) => j !== i).map((x, j) => ({ ...x, n: j + 1 })) })}><Trash2 size={14} /></button> : null}</td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
            ) : <p className="trn-muted">Plan each evolution here; on burn day log ignition, knockdown and PAR times as they happen.</p>}
            {warnings.length ? <ul className="trn-callout warning">{warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
            {status === "active" && dirty ? <p className="trn-callout info">Save to record the log.</p> : null}
          </Section>
        </>
      ) : null}

      {tab === "post" ? (
        <Section title="Post-burn" actions={status === "closed" && !live?.trainingRecordId && t.flags.canEdit ? <button type="button" className="primary-button" onClick={() => setMakeRecord(true)}><ClipboardCheck size={14} /> Create training record</button> : (live?.trainingRecordId ? <small className="trn-muted">Training record {live.trainingRecordId}</small> : null)}>
          {!["completed", "closed"].includes(status) ? <p className="trn-callout info">Post-burn items open after the burn ends.</p> : null}
          <div className="trn-checks">{postChecks.map((c) => <Check key={c.key} checked={form.postBurn?.[c.key]} disabled={readOnly || status !== "completed"} onChange={(v) => setIn("postBurn", { [c.key]: v })}>{c.label}{c.required ? "" : " (optional)"}{c.citation ? <small className="trn-muted"> — {c.citation}</small> : null}</Check>)}</div>
          <div className="trn-grid">
            <Field label="Injuries and near misses" wide><textarea rows={2} value={form.postBurn?.injuries || ""} disabled={readOnly || status !== "completed"} onChange={(e) => setIn("postBurn", { injuries: e.target.value })} placeholder="None, or describe and reference the injury / incident report" /></Field>
            <Field label="Equipment damage"><textarea rows={2} value={form.postBurn?.equipmentDamage || ""} disabled={readOnly || status !== "completed"} onChange={(e) => setIn("postBurn", { equipmentDamage: e.target.value })} /></Field>
            <Field label="Fire watch / site hand-back"><textarea rows={2} value={form.postBurn?.fireWatch || ""} disabled={readOnly || status !== "completed"} onChange={(e) => setIn("postBurn", { fireWatch: e.target.value })} /></Field>
            <Field label="Debrief / after-action notes" wide><textarea rows={4} value={form.postBurn?.debriefNotes || ""} disabled={readOnly || status !== "completed"} onChange={(e) => setIn("postBurn", { debriefNotes: e.target.value })} placeholder="What went well, what to change, follow-ups" /></Field>
          </div>
          {status === "completed" ? (postBurnProblems(form, config).length ? <ul className="trn-callout warning">{postBurnProblems(form, config).map((p) => <li key={p}>{p}</li>)}</ul> : <p className="trn-callout success">Ready to close out. An approver closes the burn; then create the training record.</p>) : null}
          {status === "closed" ? <p className="trn-muted">Closed by {live?.closedByName} on {String(live?.closedAt || "").slice(0, 10)}. The training record carries the roster, roles, hours and the live-fire checklist into the normal approval workflow.</p> : null}
        </Section>
      ) : null}

      {tab === "history" ? (
        <Section title="History">
          <ul className="trn-history">{(live?.history || []).slice().reverse().map((h, i) => (
            <li key={i}><History size={12} /> <strong>{h.action}</strong> {h.byName} <small className="trn-muted">{String(h.at).replace("T", " ").slice(0, 16)}</small>{h.note ? <div className="trn-muted">{h.note}</div> : null}</li>
          ))}</ul>
        </Section>
      ) : null}

      {makeRecord ? (
        <RecordEditor title="Training record from burn" initial={trainingRecordFromBurn({ ...live, id: live.id }, structure)} onClose={() => setMakeRecord(false)}
          onSaved={async (rec, submitted) => {
            setMakeRecord(false);
            try { await linkTrainingRecord(t.departmentId, live.id, rec.id, t.actor); } catch (e) { setError(friendlyError(e, "The record was saved but couldn't be linked to the burn.")); }
            setNotice(`Training record ${submitted ? "submitted for approval" : "saved as a draft"}.`);
          }} />
      ) : null}
    </div>
  );
}

function stripMeta(b) {
  const { history, updatedAt, updatedBy, createdAt, createdBy, createdByName, approvedBy, approvedByName, approvedAt, startedAt, startedBy, endedAt, endedBy, closedAt, closedBy, closedByName, participantIds, trainingRecordId, cancelReason, ...rest } = b || {};
  return rest;
}

export default function LiveFireBurns({ onOpen }) {
  const t = useTraining();
  const config = useMemo(() => liveFireConfig(t.settings), [t.settings]);
  const [filter, setFilter] = useState("open");
  const rows = useMemo(() => t.liveFireBurns
    .filter((b) => filter === "all" || (filter === "open" ? !["closed", "cancelled"].includes(b.status) : b.status === filter))
    .map((b) => ({ ...b, gng: goNoGo(b, { structure: t.liveFireStructures.find((s) => s.id === b.structureId) || null, config }) }))
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || ""))),
  [t.liveFireBurns, t.liveFireStructures, filter, config]);
  return (
    <Section title="Burn plans" actions={t.flags.canEdit ? <button type="button" className="primary-button" onClick={() => onOpen({})}><CirclePlus size={14} /> New burn plan</button> : null}>
      <div className="trn-filters">
        <select aria-label="Status" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="open">Open</option><option value="all">All</option>
          {Object.entries(BURN_STATUSES).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
        </select>
      </div>
      {rows.length ? (
        <Table rows={rows} onRowClick={(b) => onOpen(b)}
          columns={[
            { key: "date", label: "Date" },
            { key: "title", label: "Burn", render: (b) => <><strong>{b.title}</strong><br /><small className="trn-muted">{SITE_TYPES[b.siteType] || ""}</small></> },
            { key: "iic", label: "Instructor-in-charge", render: (b) => b.roles?.instructorInCharge || "—" },
            { key: "students", label: "Students", render: (b) => burnStudents(b).length },
            { key: "gng", label: "Go / No-Go", render: (b) => (["planning", "approved"].includes(b.status || "planning") ? <span className={b.gng.go ? "trn-tone-success" : "trn-tone-critical"}>{b.gng.go ? "GO" : `NO-GO (${b.gng.blockers.length})`}</span> : "—") },
            { key: "status", label: "Status", render: (b) => <BurnStatus status={b.status} /> },
          ]} />
      ) : (
        <EmptyState title="No burn plans">Plan a live-fire burn: roles, students and instructor ratio, water supply, fuel, weather, emergency plan and the go/no-go approval, then run burn day and close it out into a training record.</EmptyState>
      )}
    </Section>
  );
}
