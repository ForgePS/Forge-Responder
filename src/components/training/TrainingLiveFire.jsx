import { useMemo, useState } from "react";
import { Flame, Home, Scale } from "lucide-react";
import { useTraining } from "./useTrainingData.js";
import { EmptyState, Kpi, Section, Table, todayIso } from "./TrainingUi.jsx";
import LiveFireBurns, { BurnDetail, BurnStatus } from "./LiveFireBurns.jsx";
import LiveFireStructures, { StructureDetail, StructureStatus } from "./LiveFireStructures.jsx";
import LiveFireRules from "./LiveFireRules.jsx";
import { goNoGo, liveFireConfig, liveFireSummary, structureReadiness } from "../../lib/training/liveFire.js";
import { reviewDue } from "../../lib/training/liveFireConfig.js";

const VIEWS = [["overview", "Overview"], ["burns", "Burn plans"], ["structures", "Acquired structures"], ["rules", "Rules & regulations"]];

function Overview({ open }) {
  const t = useTraining();
  const config = useMemo(() => liveFireConfig(t.settings), [t.settings]);
  const today = todayIso();
  const review = reviewDue(config, today);
  const s = liveFireSummary({ burns: t.liveFireBurns, structures: t.liveFireStructures }, today);
  const upcoming = useMemo(() => t.liveFireBurns
    .filter((b) => !["closed", "cancelled"].includes(b.status) && String(b.date || "") >= today || b.status === "active" || b.status === "completed")
    .sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 8)
    .map((b) => ({ ...b, gng: goNoGo(b, { structure: t.liveFireStructures.find((x) => x.id === b.structureId) || null, config }) })),
  [t.liveFireBurns, t.liveFireStructures, today, config]);
  const pipeline = useMemo(() => t.liveFireStructures.filter((x) => !["closed", "withdrawn"].includes(x.status))
    .map((x) => ({ ...x, r: structureReadiness(x, config) })).sort((a, b) => b.r.percent - a.r.percent).slice(0, 8), [t.liveFireStructures, config]);
  const where = [config.jurisdiction.ahj, config.jurisdiction.county, config.jurisdiction.state].filter(Boolean).join(", ");
  return (
    <>
      {review.due ? <p className="trn-callout warning">{review.reason} <button type="button" className="text-button" onClick={() => open("rules")}>Review the rules</button></p> : null}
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
      <p className="trn-muted">Rules: {config.jurisdiction.standardRef}{where ? ` · ${where}` : ""}{config.configured ? ` · version ${config.version}${config.jurisdiction.reviewedOn ? `, reviewed ${config.jurisdiction.reviewedOn}` : ""}` : " · Forge Responder baseline"}.</p>
    </>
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
            {k === "burns" ? <Flame size={13} /> : k === "structures" ? <Home size={13} /> : k === "rules" ? <Scale size={13} /> : null} {label}
          </button>
        ))}
      </nav>
      {open?.kind === "burn" ? <BurnDetail key={open.item.id || "new"} initial={open.item} onBack={() => go("burns")} /> : null}
      {open?.kind === "structure" ? <StructureDetail key={open.item.id || "new"} initial={open.item} onBack={() => go("structures")} onSaved={(s) => setOpen({ kind: "structure", item: s })} /> : null}
      {!open && view === "overview" ? <Overview open={go} /> : null}
      {!open && view === "burns" ? <LiveFireBurns onOpen={(b) => go("burn", b)} /> : null}
      {!open && view === "structures" ? <LiveFireStructures onOpen={(s) => go("structure", s)} /> : null}
      {!open && view === "rules" ? <LiveFireRules /> : null}
    </div>
  );
}
