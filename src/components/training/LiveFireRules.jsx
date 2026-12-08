import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CirclePlus, Download, Lock, RotateCcw, Save, Trash2, Upload } from "lucide-react";
import { useTraining } from "./useTrainingData.js";
import { ErrorNote, Field, Notice, Section } from "./TrainingUi.jsx";
import { SITE_TYPES } from "../../lib/training/liveFire.js";
import {
  allKeys, BASELINE_CONFIG, configProblems, exportConfig, importConfig, liveFireConfig, makeKey, reviewDue, serializeConfig,
} from "../../lib/training/liveFireConfig.js";
import { saveLiveFireConfig } from "../../lib/training/liveFireService.js";
import { friendlyError } from "../../lib/friendlyError.js";

const move = (arr, i, dir) => {
  const j = i + dir;
  if (j < 0 || j >= arr.length) return arr;
  const next = [...arr];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
};

function Reorder({ i, length, onMove, disabled }) {
  if (disabled) return null;
  return (
    <span className="lf-reorder">
      <button type="button" className="icon-button" aria-label="Move up" disabled={i === 0} onClick={() => onMove(-1)}><ArrowUp size={13} /></button>
      <button type="button" className="icon-button" aria-label="Move down" disabled={i === length - 1} onClick={() => onMove(1)}><ArrowDown size={13} /></button>
    </span>
  );
}

function Toggle({ checked, onChange, children, disabled, title }) {
  return <label className="trn-inline-label lf-toggle" title={title}><input type="checkbox" checked={Boolean(checked)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {children}</label>;
}

/** A list of plain strings (construction types, prohibited fuels). */
function StringList({ values, onChange, readOnly, addLabel, flagged, onFlag, flagLabel }) {
  const [draft, setDraft] = useState("");
  return (
    <div className="lf-rows">
      {values.map((v, i) => (
        <div key={`${v}-${i}`} className="lf-row">
          <input className="trn-grow" aria-label={addLabel} value={v} disabled={readOnly} onChange={(e) => onChange(values.map((x, j) => (j === i ? e.target.value : x)))} />
          {onFlag ? <Toggle checked={flagged?.includes(v)} disabled={readOnly} onChange={(on) => onFlag(v, on)}>{flagLabel}</Toggle> : null}
          {!readOnly ? <button type="button" className="icon-button" aria-label="Remove" onClick={() => onChange(values.filter((_, j) => j !== i))}><Trash2 size={14} /></button> : null}
        </div>
      ))}
      {!readOnly ? (
        <div className="lf-row">
          <input className="trn-grow" aria-label={`New ${addLabel}`} placeholder={`Add ${addLabel.toLowerCase()}…`} value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && draft.trim()) { onChange([...values, draft.trim()]); setDraft(""); } }} />
          <button type="button" className="secondary-button" disabled={!draft.trim()} onClick={() => { onChange([...values, draft.trim()]); setDraft(""); }}><CirclePlus size={14} /> Add</button>
        </div>
      ) : null}
    </div>
  );
}

/** Pre-burn / post-burn check list editor. */
function CheckList({ checks, onChange, readOnly, keys, addLabel }) {
  const up = (i, p) => onChange(checks.map((c, j) => (j === i ? { ...c, ...p } : c)));
  return (
    <div className="lf-cfg-list">
      {checks.map((c, i) => (
        <div key={c.key} className={`lf-cfg-row${c.active === false ? " inactive" : ""}`}>
          <Reorder i={i} length={checks.length} disabled={readOnly} onMove={(d) => onChange(move(checks, i, d))} />
          <div className="lf-cfg-main">
            <input aria-label="Wording" value={c.label} disabled={readOnly} onChange={(e) => up(i, { label: e.target.value })} />
            <input aria-label="Citation" placeholder="Regulation / SOG citation" value={c.citation || ""} disabled={readOnly} onChange={(e) => up(i, { citation: e.target.value })} />
          </div>
          <Toggle checked={c.required} disabled={readOnly} onChange={(v) => up(i, { required: v })}>Required</Toggle>
          <Toggle checked={c.active !== false} disabled={readOnly} onChange={(v) => up(i, { active: v })}>In use</Toggle>
          {!readOnly ? <button type="button" className="icon-button" aria-label="Remove" onClick={() => onChange(checks.filter((_, j) => j !== i))}><Trash2 size={14} /></button> : null}
        </div>
      ))}
      {!readOnly ? <button type="button" className="secondary-button" onClick={() => onChange([...checks, { key: makeKey("custom check", keys), label: "", required: true, active: true, citation: "" }])}><CirclePlus size={14} /> {addLabel}</button> : null}
    </div>
  );
}

const TABS = [["jurisdiction", "Jurisdiction & regulations"], ["limits", "Limits & sites"], ["structure", "Acquired structure checklist"], ["roles", "Roles"], ["checks", "Burn-day checks"], ["fuel", "Fuel"], ["transfer", "Import / export"]];

export default function LiveFireRules() {
  const t = useTraining();
  const saved = useMemo(() => liveFireConfig(t.settings), [t.settings]);
  const [draft, setDraft] = useState(saved);
  const [tab, setTab] = useState("jurisdiction");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [importText, setImportText] = useState("");
  const readOnly = !t.flags.canConfigure;
  const justSaved = useRef(false);
  // When the stored rules change: take them if we just saved (or had no edits); otherwise warn.
  const seenVersion = useRef(saved.version);
  const savedRef = useRef(saved);
  useEffect(() => {
    if (saved.version === seenVersion.current) return;
    seenVersion.current = saved.version;
    setDraft((d) => {
      const untouched = JSON.stringify(d) === JSON.stringify(savedRef.current);
      if (!untouched && !justSaved.current) setNotice(`Someone else saved version ${saved.version} of these rules. Discard your changes to load it.`);
      return untouched || justSaved.current ? saved : d;
    });
    justSaved.current = false;
    savedRef.current = saved;
  }, [saved]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const problems = configProblems(draft);
  const review = reviewDue(saved);
  const keys = allKeys(draft);
  const set = (p) => setDraft((d) => ({ ...d, ...p }));
  const setJ = (p) => setDraft((d) => ({ ...d, jurisdiction: { ...d.jurisdiction, ...p } }));
  const setT = (p) => setDraft((d) => ({ ...d, thresholds: { ...d.thresholds, ...p } }));
  const usedItemKeys = useMemo(() => new Set(t.liveFireStructures.flatMap((s) => Object.keys(s.items || {}).filter((k) => s.items[k]?.done))), [t.liveFireStructures]);

  async function save() {
    if (problems.length) { setError(problems.join(" ")); return; }
    if (!String(draft.jurisdiction.reviewedOn || "").trim() && !window.confirm("You haven't recorded when these rules were reviewed against local regulations. Save anyway?")) return;
    setBusy(true); setError("");
    try {
      const out = serializeConfig({ ...draft, version: saved.version }, t.actor);
      justSaved.current = true;
      await saveLiveFireConfig(t.departmentId, out, t.actor);
      setNotice(`Live fire rules saved as version ${out.version}. Burns already approved keep the version they were approved against; open plans are re-checked against the new rules.`);
    } catch (e) { justSaved.current = false; setError(friendlyError(e, "Couldn't save the live fire rules.")); } finally { setBusy(false); }
  }

  function download() {
    const blob = new Blob([exportConfig(draft)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `live-fire-rules-${(draft.jurisdiction.state || "department").replace(/\W+/g, "-").toLowerCase()}-v${draft.version}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function loadImport(text) {
    const { config, problems: p } = importConfig(text, saved);
    if (!config) { setError(p.join(" ")); return; }
    setDraft(config);
    setError(p.length ? `Imported with problems to fix before saving: ${p.join(" ")}` : "");
    setNotice("Imported. Review every tab, record your own review, then save.");
    setImportText("");
  }

  // ---- structure checklist helpers
  const sections = draft.structureSections;
  const setSections = (next) => set({ structureSections: next });
  const upSection = (si, p) => setSections(sections.map((s, j) => (j === si ? { ...s, ...p } : s)));
  const upItem = (si, ii, p) => upSection(si, { items: sections[si].items.map((x, j) => (j === ii ? { ...x, ...p } : x)) });
  const removeItem = (si, ii) => {
    const item = sections[si].items[ii];
    if (usedItemKeys.has(item.key) && !window.confirm(`"${item.label}" is already checked off on at least one structure. Remove it from the checklist? (Those records keep the entry; it just stops counting.) Consider unticking "In use" instead.`)) return;
    upSection(si, { items: sections[si].items.filter((_, j) => j !== ii) });
  };

  return (
    <div className="lf-rules">
      <Section title="Live fire rules for this department" actions={!readOnly ? (
        <>
          {dirty ? <button type="button" className="secondary-button" onClick={() => { setDraft(saved); setError(""); }}><RotateCcw size={14} /> Discard changes</button> : null}
          <button type="button" className="primary-button" onClick={save} disabled={busy || !dirty}><Save size={14} /> {busy ? "Saving…" : "Save rules"}</button>
        </>
      ) : null}>
        <ErrorNote error={error} onClose={() => setError("")} />
        <Notice message={notice} onClose={() => setNotice("")} />
        <p className="trn-muted">
          Everything the Live Fire module enforces comes from these rules: the acquired-structure checklist, permit and notice lead times, expirations,
          roles and who can't double up, instructor ratio, weather limits, burn-day and post-burn checks, and banned fuels. Set them to match your state and
          local regulations and the edition of the standard you've adopted, and cite the source on each item.
        </p>
        <p className="trn-muted">
          {saved.configured ? <>Version {saved.version}, saved {String(saved.updatedAt).slice(0, 10)}{saved.updatedByName ? ` by ${saved.updatedByName}` : ""}.</> : "Not yet configured — the Forge Responder baseline is in use."}
          {readOnly ? " Only members with the training configuration permission can change these rules." : ""}
        </p>
        {review.due ? <p className="trn-callout warning">{review.reason}</p> : null}
        {problems.length && dirty ? <ul className="trn-callout warning">{problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
      </Section>

      <nav className="inspections-subnav lf-tabs" aria-label="Live fire rules">
        {TABS.map(([k, label]) => <button key={k} type="button" className={`inspections-subnav-item${tab === k ? " active" : ""}`} onClick={() => setTab(k)}>{label}</button>)}
      </nav>

      {tab === "jurisdiction" ? (
        <>
          <Section title="Jurisdiction">
            <div className="trn-grid">
              <Field label="State"><input value={draft.jurisdiction.state} disabled={readOnly} onChange={(e) => setJ({ state: e.target.value })} placeholder="e.g. Mississippi" /></Field>
              <Field label="County / city"><input value={draft.jurisdiction.county} disabled={readOnly} onChange={(e) => setJ({ county: e.target.value })} /></Field>
              <Field label="Authority having jurisdiction"><input value={draft.jurisdiction.ahj} disabled={readOnly} onChange={(e) => setJ({ ahj: e.target.value })} placeholder="State fire marshal, fire academy, county…" /></Field>
              <Field label="Standard and edition adopted" wide><input value={draft.jurisdiction.standardRef} disabled={readOnly} onChange={(e) => setJ({ standardRef: e.target.value })} /></Field>
              <Field label="Notes for instructors" wide><textarea rows={3} value={draft.jurisdiction.notes} disabled={readOnly} onChange={(e) => setJ({ notes: e.target.value })} placeholder="Agency contacts, filing addresses, local policies, SOG numbers…" /></Field>
            </div>
          </Section>
          <Section title="Regulations and references">
            <div className="lf-cfg-list">
              {draft.jurisdiction.regulations.map((r, i) => (
                <div key={i} className="lf-cfg-row">
                  <div className="lf-cfg-main lf-cfg-grid">
                    <input aria-label="Regulation name" placeholder="Name (e.g. State open-burning regulation)" value={r.name} disabled={readOnly} onChange={(e) => setJ({ regulations: draft.jurisdiction.regulations.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                    <input aria-label="Citation" placeholder="Citation" value={r.citation} disabled={readOnly} onChange={(e) => setJ({ regulations: draft.jurisdiction.regulations.map((x, j) => (j === i ? { ...x, citation: e.target.value } : x)) })} />
                    <input aria-label="Link" placeholder="https://…" value={r.url} disabled={readOnly} onChange={(e) => setJ({ regulations: draft.jurisdiction.regulations.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} />
                    <input aria-label="What it requires" placeholder="What it requires" value={r.notes} disabled={readOnly} onChange={(e) => setJ({ regulations: draft.jurisdiction.regulations.map((x, j) => (j === i ? { ...x, notes: e.target.value } : x)) })} />
                  </div>
                  {r.url && /^https?:\/\//.test(r.url) ? <a href={r.url} target="_blank" rel="noreferrer" className="text-button">Open</a> : null}
                  {!readOnly ? <button type="button" className="icon-button" aria-label="Remove regulation" onClick={() => setJ({ regulations: draft.jurisdiction.regulations.filter((_, j) => j !== i) })}><Trash2 size={14} /></button> : null}
                </div>
              ))}
              {!readOnly ? <button type="button" className="secondary-button" onClick={() => setJ({ regulations: [...draft.jurisdiction.regulations, { name: "", citation: "", url: "", notes: "" }] })}><CirclePlus size={14} /> Add regulation</button> : null}
            </div>
          </Section>
          <Section title="Review">
            <div className="trn-grid">
              <Field label="Reviewed against local regulations by"><input value={draft.jurisdiction.reviewedBy} disabled={readOnly} onChange={(e) => setJ({ reviewedBy: e.target.value })} placeholder="Name, title" /></Field>
              <Field label="Review date"><input type="date" value={draft.jurisdiction.reviewedOn} disabled={readOnly} onChange={(e) => setJ({ reviewedOn: e.target.value })} /></Field>
              <Field label="Review again every (days)" hint="Blank = no reminder"><input type="number" min="0" value={draft.jurisdiction.reviewEveryDays} disabled={readOnly} onChange={(e) => setJ({ reviewEveryDays: e.target.value })} /></Field>
            </div>
          </Section>
        </>
      ) : null}

      {tab === "limits" ? (
        <>
          <Section title="Limits" actions={<small className="trn-muted">Leave a limit blank if your rules don't set one</small>}>
            <div className="trn-grid">
              <Field label="Max students per instructor"><input type="number" min="1" value={draft.thresholds.maxStudentsPerInstructor} disabled={readOnly} onChange={(e) => setT({ maxStudentsPerInstructor: e.target.value })} /></Field>
              <Field label="Max sustained wind (mph)"><input type="number" min="0" value={draft.thresholds.maxWindMph} disabled={readOnly} onChange={(e) => setT({ maxWindMph: e.target.value })} /></Field>
              <Field label="Max gusts (mph)"><input type="number" min="0" value={draft.thresholds.maxGustMph} disabled={readOnly} onChange={(e) => setT({ maxGustMph: e.target.value })} /></Field>
              <Field label="Min relative humidity (%)"><input type="number" min="0" max="100" value={draft.thresholds.minHumidityPct} disabled={readOnly} onChange={(e) => setT({ minHumidityPct: e.target.value })} /></Field>
              <Field label="Max heat index (°F)"><input type="number" min="0" value={draft.thresholds.maxHeatIndexF} disabled={readOnly} onChange={(e) => setT({ maxHeatIndexF: e.target.value })} /></Field>
              <Field label="Final inspections valid for (days before burn)"><input type="number" min="0" value={draft.thresholds.inspectionValidDays} disabled={readOnly} onChange={(e) => setT({ inspectionValidDays: e.target.value })} /></Field>
            </div>
          </Section>
          <Section title="Burn sites allowed">
            <div className="trn-checks">{Object.entries(SITE_TYPES).map(([k, label]) => (
              <Toggle key={k} checked={draft.siteTypes[k]} disabled={readOnly} onChange={(v) => set({ siteTypes: { ...draft.siteTypes, [k]: v } })}>{label}</Toggle>
            ))}</div>
            <p className="trn-muted">Some states and academies don't allow acquired-structure burns, or only allow them under specific conditions. Turning a site type off blocks new plans of that type.</p>
          </Section>
          <Section title="Construction types">
            <StringList values={draft.constructionTypes} readOnly={readOnly} addLabel="Construction type" onChange={(constructionTypes) => set({ constructionTypes, disallowedConstruction: draft.disallowedConstruction.filter((c) => constructionTypes.includes(c)) })}
              flagged={draft.disallowedConstruction} flagLabel="Not allowed" onFlag={(v, on) => set({ disallowedConstruction: on ? [...draft.disallowedConstruction, v] : draft.disallowedConstruction.filter((c) => c !== v) })} />
          </Section>
        </>
      ) : null}

      {tab === "structure" ? (
        <Section title="Acquired structure checklist" actions={!readOnly ? <button type="button" className="secondary-button" onClick={() => setSections([...sections, { key: makeKey("section", keys), title: "New section", active: true, items: [] }])}><CirclePlus size={14} /> Add section</button> : null}>
          <p className="trn-muted">
            <Lock size={12} /> Locked items drive the workflow (owner agreement, final inspections) and can be reworded and cited but not removed.
            <strong> Lead time</strong>: the item must be completed at least that many days before the burn (business days skip weekends, not holidays).
            <strong> Expires</strong>: a permit with an expiration date that must still be valid on the burn date.
          </p>
          {sections.map((s, si) => (
            <div key={s.key} className={`lf-cfg-section${s.active === false ? " inactive" : ""}`}>
              <div className="lf-cfg-section-head">
                <Reorder i={si} length={sections.length} disabled={readOnly} onMove={(d) => setSections(move(sections, si, d))} />
                <input aria-label="Section title" className="trn-grow" value={s.title} disabled={readOnly} onChange={(e) => upSection(si, { title: e.target.value })} />
                <Toggle checked={s.active !== false} disabled={readOnly || s.items.some((i) => i.locked)} onChange={(v) => upSection(si, { active: v })}>In use</Toggle>
                {!readOnly && !s.items.some((i) => i.locked) ? <button type="button" className="icon-button" aria-label="Remove section" onClick={() => { if (window.confirm(`Remove the "${s.title}" section and its ${s.items.length} items?`)) setSections(sections.filter((_, j) => j !== si)); }}><Trash2 size={14} /></button> : null}
              </div>
              {s.items.map((item, ii) => (
                <div key={item.key} className={`lf-cfg-row${item.active === false ? " inactive" : ""}`}>
                  <Reorder i={ii} length={s.items.length} disabled={readOnly} onMove={(d) => upSection(si, { items: move(s.items, ii, d) })} />
                  <div className="lf-cfg-main">
                    <div className="lf-row">{item.locked ? <Lock size={12} aria-label="Locked" /> : null}<input className="trn-grow" aria-label="Item wording" value={item.label} disabled={readOnly} onChange={(e) => upItem(si, ii, { label: e.target.value })} /></div>
                    <div className="lf-row">
                      <input className="trn-grow" aria-label="Citation" placeholder="Regulation / SOG citation" value={item.citation} disabled={readOnly} onChange={(e) => upItem(si, ii, { citation: e.target.value })} />
                      <input className="trn-grow" aria-label="Guidance" placeholder="Guidance for the person completing it" value={item.hint} disabled={readOnly} onChange={(e) => upItem(si, ii, { hint: e.target.value })} />
                    </div>
                    <div className="lf-row lf-cfg-flags">
                      <Toggle checked={item.required} disabled={readOnly || item.locked} onChange={(v) => upItem(si, ii, { required: v })}>Required</Toggle>
                      <Toggle checked={item.active !== false} disabled={readOnly || item.locked} onChange={(v) => upItem(si, ii, { active: v })}>In use</Toggle>
                      <Toggle checked={item.ref} disabled={readOnly} onChange={(v) => upItem(si, ii, { ref: v })} title="A permit / confirmation number is required">Needs reference #</Toggle>
                      <Toggle checked={item.dated} disabled={readOnly || item.locked} onChange={(v) => upItem(si, ii, { dated: v })}>Needs date</Toggle>
                      <Toggle checked={item.expires} disabled={readOnly} onChange={(v) => upItem(si, ii, { expires: v })}>Expires</Toggle>
                      <label className="lf-lead">Lead time
                        <input type="number" min="0" aria-label="Lead time days" placeholder="—" value={item.leadDays} disabled={readOnly} onChange={(e) => upItem(si, ii, { leadDays: e.target.value })} />
                        <select aria-label="Lead time basis" value={item.leadBasis} disabled={readOnly} onChange={(e) => upItem(si, ii, { leadBasis: e.target.value })}><option value="calendar">calendar days</option><option value="business">business days</option></select>
                      </label>
                    </div>
                  </div>
                  {!readOnly && !item.locked ? <button type="button" className="icon-button" aria-label="Remove item" onClick={() => removeItem(si, ii)}><Trash2 size={14} /></button> : null}
                </div>
              ))}
              {!readOnly ? <button type="button" className="secondary-button" onClick={() => upSection(si, { items: [...s.items, { key: makeKey("custom item", keys), label: "", required: true, active: true, ref: false, dated: false, expires: false, leadDays: "", leadBasis: "calendar", hint: "", citation: "" }] })}><CirclePlus size={14} /> Add item to {s.title}</button> : null}
            </div>
          ))}
        </Section>
      ) : null}

      {tab === "roles" ? (
        <>
          <Section title="Command and safety roles">
            <div className="lf-cfg-list">
              {draft.roles.map((r, i) => (
                <div key={r.key} className={`lf-cfg-row${r.active === false ? " inactive" : ""}`}>
                  <Reorder i={i} length={draft.roles.length} disabled={readOnly} onMove={(d) => set({ roles: move(draft.roles, i, d) })} />
                  <div className="lf-cfg-main lf-row">{r.locked ? <Lock size={12} aria-label="Locked" /> : null}<input className="trn-grow" aria-label="Role name" value={r.label} disabled={readOnly} onChange={(e) => set({ roles: draft.roles.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} /></div>
                  <Toggle checked={r.required} disabled={readOnly || r.locked} onChange={(v) => set({ roles: draft.roles.map((x, j) => (j === i ? { ...x, required: v } : x)) })}>Required</Toggle>
                  <Toggle checked={r.active !== false} disabled={readOnly || r.locked} onChange={(v) => set({ roles: draft.roles.map((x, j) => (j === i ? { ...x, active: v } : x)) })}>In use</Toggle>
                  {!readOnly && !r.locked ? <button type="button" className="icon-button" aria-label="Remove role" onClick={() => set({ roles: draft.roles.filter((_, j) => j !== i), exclusiveRoles: draft.exclusiveRoles.filter((p) => !p.includes(r.key)) })}><Trash2 size={14} /></button> : null}
                </div>
              ))}
              {!readOnly ? <button type="button" className="secondary-button" onClick={() => set({ roles: [...draft.roles, { key: makeKey("role", keys), label: "", required: true, active: true }] })}><CirclePlus size={14} /> Add role</button> : null}
            </div>
          </Section>
          <Section title="Roles one person can't hold together">
            <div className="lf-rows">
              {draft.exclusiveRoles.map(([a, b], i) => (
                <div key={i} className="lf-row">
                  {[a, b].map((v, side) => (
                    <select key={side} aria-label={side ? "Second role" : "First role"} value={v} disabled={readOnly} onChange={(e) => set({ exclusiveRoles: draft.exclusiveRoles.map((p, j) => (j === i ? (side ? [p[0], e.target.value] : [e.target.value, p[1]]) : p)) })}>
                      {draft.roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                    </select>
                  ))}
                  {!readOnly ? <button type="button" className="icon-button" aria-label="Remove rule" onClick={() => set({ exclusiveRoles: draft.exclusiveRoles.filter((_, j) => j !== i) })}><Trash2 size={14} /></button> : null}
                </div>
              ))}
              {!readOnly ? <button type="button" className="secondary-button" onClick={() => set({ exclusiveRoles: [...draft.exclusiveRoles, [draft.roles[0].key, draft.roles[1]?.key || draft.roles[0].key]] })}><CirclePlus size={14} /> Add rule</button> : null}
            </div>
          </Section>
        </>
      ) : null}

      {tab === "checks" ? (
        <>
          <Section title="Pre-burn safety checks (before ignition)"><CheckList checks={draft.preBurnChecks} keys={keys} readOnly={readOnly} addLabel="Add pre-burn check" onChange={(preBurnChecks) => set({ preBurnChecks })} /></Section>
          <Section title="Post-burn checks (before close-out)"><CheckList checks={draft.postBurnChecks} keys={keys} readOnly={readOnly} addLabel="Add post-burn check" onChange={(postBurnChecks) => set({ postBurnChecks })} /></Section>
        </>
      ) : null}

      {tab === "fuel" ? (
        <Section title="Prohibited fuels">
          <StringList values={draft.prohibitedFuels} readOnly={readOnly} addLabel="Prohibited fuel" onChange={(prohibitedFuels) => set({ prohibitedFuels })} />
          <p className="trn-muted">Instructors confirm none of these are used before a plan can be approved.</p>
        </Section>
      ) : null}

      {tab === "transfer" ? (
        <Section title="Import / export">
          <p className="trn-muted">Export these rules to share them with another department (for example, a county or state template), or import a file another department exported. Imports replace the draft here; nothing changes until you save.</p>
          <div className="trn-actions">
            <button type="button" className="secondary-button" onClick={download}><Download size={14} /> Export rules (.json)</button>
            {!readOnly ? <label className="secondary-button trn-file"><input type="file" accept="application/json,.json" onChange={async (e) => { const f = e.target.files?.[0]; if (f) loadImport(await f.text()); e.target.value = ""; }} /><Upload size={14} /> Import file</label> : null}
            {!readOnly ? <button type="button" className="secondary-button" onClick={() => { if (window.confirm("Replace the draft with the Forge Responder baseline? Nothing is saved until you choose Save rules.")) { setDraft(liveFireConfig({ liveFire: { ...BASELINE_CONFIG, version: saved.version } })); setNotice("Baseline loaded into the draft. Review it against your regulations, then save."); } }}><RotateCcw size={14} /> Start from baseline</button> : null}
          </div>
          {!readOnly ? (
            <Field label="…or paste exported rules" wide>
              <textarea rows={4} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder='{"kind": "forge-responder/live-fire-config", …}' />
              <button type="button" className="secondary-button" disabled={!importText.trim()} onClick={() => loadImport(importText)}>Load pasted rules</button>
            </Field>
          ) : null}
        </Section>
      ) : null}
    </div>
  );
}
