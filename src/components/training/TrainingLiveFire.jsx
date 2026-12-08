import { useMemo, useState } from "react";
import { Flame, Home, Save, Settings } from "lucide-react";
import { useTraining } from "./useTrainingData.js";
import { EmptyState, ErrorNote, Field, Kpi, Notice, Section, Table, todayIso } from "./TrainingUi.jsx";
import LiveFireBurns, { BurnDetail, BurnStatus } from "./LiveFireBurns.jsx";
import LiveFireStructures, { StructureDetail, StructureStatus } from "./LiveFireStructures.jsx";
import { goNoGo, LIVE_FIRE_DEFAULT_SETTINGS, liveFireSettings, liveFireSummary, STRUCTURE_ITEMS, structureReadiness } from "../../lib/training/liveFire.js";
import { saveTrainingDoc, TRAINING_COLLECTIONS as C } from "../../lib/training/trainingService.js";
import { friendlyError } from "../../lib/friendlyError.js";

const VIEWS = [["overview", "Overview"], ["burns", "Burn plans"], ["structures", "Acquired structures"], ["settings", "Settings"]];

function Overview({ open }) {
  const t = useTraining();
  const settings = liveFireSettings(t.settings);
  const today = todayIso();
  const s = liveFireSummary({ burns: t.liveFireBurns, structures: t.liveFireStructures }, today);
  const upcoming = useMemo(() => t.liveFireBurns
    .filter((b) => !["closed", "cancelled"].includes(b.status) && String(b.date || "") >= today || b.status === "active" || b.status === "completed")
    .sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 8)
    .map((b) => ({ ...b, gng: goNoGo(b, { structure: t.liveFireStructures.find((x) => x.id === b.structureId) || null, settings }) })),
  [t.liveFireBurns, t.liveFireStructures, today, settings]);
  const pipeline = useMemo(() => t.liveFireStructures.filter((x) => !["closed", "withdrawn"].includes(x.status))
    .map((x) => ({ ...x, r: structureReadiness(x, settings) })).sort((a, b) => b.r.percent - a.r.percent).slice(0, 8), [t.liveFireStructures, settings]);
  return (
    <>
      <div className="inspections-kpi-grid">
        <Kpi label="Upcoming burns" value={s.upcoming} onClick={() => open("burns")} />
        <Kpi label="Awaiting go/no-go" value={s.awaitingGo} tone={s.awaitingGo ? "warning" : undefined} onClick={() => open("burns")} />
        <Kpi label="Burn in progress" value={s.active} tone={s.active ? "critical" : undefined} onClick={() => open("burns")} />
        <Kpi label="Post-burn open" value={s.postBurn} tone={s.postBurn ? "warning" : undefined} onClick={() => open("burns")} />
        <Kpi label="Structures in pipeline" value={s.structuresInPipeline} onClick={() => open("structures")} />
        <Kpi label="Ready to burn" value={s.structuresReady} tone={s.structuresReady ? "success" : undefined} onClick={() => open("structures")} />
        <Kpi label="Awaiting demolition close-out" value={s.structuresAwaitingCloseout} onClick={() => open("structures")} />
        <Kpi label="Burns closed this year" value={s.closedThisYear} />
      </div>
      <div className="trn-two">
        <Section title="Upcoming and open burns">
          {upcoming.length ? <Table rows={upcoming} onRowClick={(b) => open("burn", b)} columns={[
            { key: "date", label: "Date" },
            { key: "title", label: "Burn" },
            { key: "gng", label: "Go / No-Go", render: (b) => (["planning", "approved"].includes(b.status || "planning") ? <span className={b.gng.go ? "trn-tone-success" : "trn-tone-critical"}>{b.gng.go ? "GO" : `NO-GO (${b.gng.blockers.length})`}</span> : "—") },
            { key: "status", label: "Status", render: (b) => <BurnStatus status={b.status} /> },
          ]} /> : <EmptyState title="No upcoming burns" />}
        </Section>
        <Section title="Acquired structure pipeline">
          {pipeline.length ? <Table rows={pipeline} onRowClick={(x) => open("structure", x)} columns={[
            { key: "name", label: "Structure", render: (x) => x.name || x.address },
            { key: "r", label: "Readiness", render: (x) => `${x.r.percent}%` },
            { key: "status", label: "Status", render: (x) => <StructureStatus status={x.status} /> },
          ]} /> : <EmptyState title="No structures in progress" />}
        </Section>
      </div>
      <p className="trn-muted">Checklists follow {settings.standardRef}. The wording is the department's own; confirm each item against the edition you've adopted and your state and local rules.</p>
    </>
  );
}

function LiveFireSettings() {
  const t = useTraining();
  const current = liveFireSettings(t.settings);
  const [form, setForm] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const set = (p) => setForm((f) => ({ ...f, ...p }));
  const optional = STRUCTURE_ITEMS.filter((i) => i.optional && !i.setting);
  const readOnly = !t.flags.canConfigure;
  async function save() {
    setBusy(true); setError("");
    try {
      await saveTrainingDoc(t.departmentId, C.settings, { id: "main", liveFire: liveFireSettings({ liveFire: form }) }, t.actor, "SET", { create: false });
      setNotice("Live fire settings saved.");
    } catch (e) { setError(friendlyError(e, "Couldn't save the settings.")); } finally { setBusy(false); }
  }
  return (
    <Section title="Live fire settings" actions={!readOnly ? <button type="button" className="primary-button" onClick={save} disabled={busy}><Save size={14} /> {busy ? "Saving…" : "Save"}</button> : null}>
      <ErrorNote error={error} onClose={() => setError("")} />
      <Notice message={notice} onClose={() => setNotice("")} />
      {readOnly ? <p className="trn-muted">Only members with the training configuration permission can change these.</p> : null}
      <div className="trn-grid">
        <Field label="Standard / policy followed" wide><input value={form.standardRef} disabled={readOnly} onChange={(e) => set({ standardRef: e.target.value })} /></Field>
        <Field label="Max students per instructor" hint={`Default ${LIVE_FIRE_DEFAULT_SETTINGS.maxStudentsPerInstructor}`}><input type="number" min="1" value={form.maxStudentsPerInstructor} disabled={readOnly} onChange={(e) => set({ maxStudentsPerInstructor: e.target.value })} /></Field>
        <Field label="Max sustained wind (mph)" hint="Match your burn-permit limit"><input type="number" min="0" value={form.maxWindMph} disabled={readOnly} onChange={(e) => set({ maxWindMph: e.target.value })} /></Field>
        <Field label="Min relative humidity (%)" hint="0 = no minimum"><input type="number" min="0" max="100" value={form.minHumidityPct} disabled={readOnly} onChange={(e) => set({ minHumidityPct: e.target.value })} /></Field>
        <Field label="Final inspections valid for (days before burn)"><input type="number" min="0" value={form.inspectionValidDays} disabled={readOnly} onChange={(e) => set({ inspectionValidDays: e.target.value })} /></Field>
      </div>
      <h4>Acquired structure items your department requires</h4>
      <div className="trn-checks">
        <label className="trn-inline-label"><input type="checkbox" disabled={readOnly} checked={Boolean(form.requireLienholderConsent)} onChange={(e) => set({ requireLienholderConsent: e.target.checked })} /> Lienholder consent</label>
        <label className="trn-inline-label"><input type="checkbox" disabled={readOnly} checked={Boolean(form.requireLegalReview)} onChange={(e) => set({ requireLegalReview: e.target.checked })} /> Attorney review of the agreement</label>
        <label className="trn-inline-label"><input type="checkbox" disabled={readOnly} checked={Boolean(form.requireLeadPaintEval)} onChange={(e) => set({ requireLeadPaintEval: e.target.checked })} /> Lead-paint evaluation</label>
        {optional.map((i) => (
          <label key={i.key} className="trn-inline-label"><input type="checkbox" disabled={readOnly} checked={form.optionalItemsRequired.includes(i.key)}
            onChange={(e) => set({ optionalItemsRequired: e.target.checked ? [...form.optionalItemsRequired, i.key] : form.optionalItemsRequired.filter((k) => k !== i.key) })} /> {i.label}</label>
        ))}
      </div>
    </Section>
  );
}

export default function TrainingLiveFire() {
  const t = useTraining();
  const [view, setView] = useState("overview");
  const [open, setOpen] = useState(null); // { kind: "burn" | "structure", item }
  const go = (v, item) => {
    if (v === "burn" || v === "structure") { setOpen({ kind: v, item: item || {} }); setView(v === "burn" ? "burns" : "structures"); return; }
    setOpen(null); setView(v);
  };
  if (!t.loaded.liveFireBurns && !t.errors.liveFireBurns) return <p className="trn-muted">Loading live fire training…</p>;
  return (
    <div className="lf-module">
      <nav className="lf-views" aria-label="Live fire">
        {VIEWS.map(([k, label]) => (
          <button key={k} type="button" className={`lf-chip${view === k && !open ? " active" : ""}`} onClick={() => go(k)}>
            {k === "burns" ? <Flame size={13} /> : k === "structures" ? <Home size={13} /> : k === "settings" ? <Settings size={13} /> : null} {label}
          </button>
        ))}
      </nav>
      {open?.kind === "burn" ? <BurnDetail key={open.item.id || "new"} initial={open.item} onBack={() => go("burns")} /> : null}
      {open?.kind === "structure" ? <StructureDetail key={open.item.id || "new"} initial={open.item} onBack={() => go("structures")} onSaved={(s) => setOpen({ kind: "structure", item: s })} /> : null}
      {!open && view === "overview" ? <Overview open={go} /> : null}
      {!open && view === "burns" ? <LiveFireBurns onOpen={(b) => go("burn", b)} /> : null}
      {!open && view === "structures" ? <LiveFireStructures onOpen={(s) => go("structure", s)} /> : null}
      {!open && view === "settings" ? <LiveFireSettings /> : null}
    </div>
  );
}
