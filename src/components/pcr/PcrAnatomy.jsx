/**
 * Body diagram in the RMS report editor, above the Assessment (eExam) fields: click a part of the body, choose the
 * exact location and the findings there (laceration, deformity, burn, pain…). Findings are written to the NEMSIS exam
 * (src/lib/pcr/pcrAnatomy.js), so the exam fields below show the same data.
 */
import { useState } from "react";
import { CheckCheck, PersonStanding, RotateCcw, Trash2, X } from "lucide-react";
import { Picker } from "../neris/NerisControls.jsx";
import {
  ANATOMY_REGIONS,
  anatomyExams,
  anatomyFindings,
  anatomyRegion,
  chartedRegions,
  clampExam,
  closeUpFor,
  defaultFigure,
  regionTargets,
  removeAnatomyFinding,
  setTargetFindings,
  targetFindings,
} from "../../lib/pcr/pcrAnatomy.js";
import { FIGURE_OPTIONS } from "../../lib/pcr/pcrAnatomyShapes.js";
import BodyCloseUp from "./BodyCloseUp.jsx";
import BodyDiagram from "./BodyDiagram.jsx";
import useAllNormal from "./useAllNormal.js";

/** The first region (front view first) that offers a location, to open a charted finding from the list. */
const regionFor = (targetId) => ANATOMY_REGIONS.find((r) => r.targets[0] === targetId) || ANATOMY_REGIONS.find((r) => r.targets.includes(targetId));

/** ctx: { schema, pcr, setPcr, readOnly } (as the section cards). form: the department's form settings (pcrForm.js). */
export default function PcrAnatomy({ ctx, form }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const [examChoice, setExamChoice] = useState(null);
  const [regionId, setRegionId] = useState(null);
  const [targetChoice, setTargetChoice] = useState(null);
  const [figureChoice, setFigureChoice] = useState(null);
  const [surfaceChoice, setSurfaceChoice] = useState(null);

  const exams = anatomyExams(schema, pcr);
  const figure = figureChoice ?? defaultFigure(schema, pcr);
  const exam = clampExam(schema, pcr, examChoice ?? exams.length - 1);
  const findings = anatomyFindings(schema, pcr, exam);
  const allNormal = useAllNormal({ schema, pcr, setPcr, exam, form, onExam: setExamChoice });
  const charted = chartedRegions(schema, pcr, exam);
  const region = regionId ? anatomyRegion(regionId) : null;
  const targets = regionId ? regionTargets(schema, regionId) : [];
  const target = targets.find((t) => t.id === targetChoice) || targets[0] || null;
  const current = target ? targetFindings(schema, pcr, exam, target.id) : [];
  // Hands and feet open a close-up, where each finger and toe can be tapped.
  const closeUp = closeUpFor(regionId);
  const surface = closeUp
    ? (closeUp.surfaces.find((x) => x.targetId === target?.id)?.id || surfaceChoice || closeUp.surface)
    : null;
  const chartedTargets = new Set(findings.map((f) => f.targetId));
  const showSurface = (id) => {
    setSurfaceChoice(id);
    // Charting the palm and turning the hand over goes to the back of the hand.
    if (closeUp.surfaces.some((x) => x.targetId === target?.id)) setTargetChoice(closeUp.surfaces.find((x) => x.id === id).targetId);
  };

  const pick = (id) => {
    setRegionId(id === regionId ? null : id);
    setTargetChoice(null);
    setSurfaceChoice(null);
  };
  const open = (finding) => {
    const r = regionFor(finding.targetId);
    if (!r) return;
    setRegionId(r.id);
    setTargetChoice(finding.targetId);
    setSurfaceChoice(null);
  };
  const setFindings = (codes) => setPcr((p) => setTargetFindings(schema, p, { exam, targetId: target.id, codes }).pcr);
  const remove = (finding) => setPcr((p) => removeAnatomyFinding(schema, p, { exam, targetId: finding.targetId, code: finding.code }));

  return (
    <section className="nr-section pcr-section pcr-anatomy" id="pcr-anatomy">
      <header>
        <div className="nr-section-title">
          <span className="nr-section-icon"><PersonStanding size={16} /></span>
          <div>
            <h3>Body diagram</h3>
            <p className="nr-help">
              {readOnly ? "Findings charted on the body." : "Click a part of the body, then choose the findings there. They are saved in the exam fields below."}
            </p>
          </div>
        </div>
        <div className="pcr-anatomy-tools">
          <div className="pcr-anatomy-figures" role="radiogroup" aria-label="Body figure">
            {FIGURE_OPTIONS.map((o) => (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={figure === o.value}
                className={`nr-btn nr-small ${figure === o.value ? "nr-btn-soft" : "nr-btn-ghost"}`}
                onClick={() => setFigureChoice(o.value)}
              >
                {o.label}
              </button>
            ))}
          </div>
        {exams.length > 1 ? (
          <label className="pcr-anatomy-exam">
            <span>Exam</span>
            <select className="nr-input" value={exam} onChange={(event) => { setExamChoice(Number(event.target.value)); setRegionId(null); }}>
              {exams.map((e) => <option key={e.index} value={e.index}>{e.label}</option>)}
            </select>
          </label>
        ) : null}
        {!readOnly ? (
          <button
            type="button"
            className="nr-btn nr-btn-soft nr-small"
            onClick={allNormal.fill}
            disabled={!allNormal.blanks.length}
            title={allNormal.blanks.length
              ? `Chart Normal for every blank area of this exam: ${allNormal.blanks.map((b) => b.label).join(", ")}. Findings already charted are kept.`
              : "Every area of this exam is already charted."}
          >
            <CheckCheck size={15} /> All normal
          </button>
        ) : null}
        </div>
      </header>

      {allNormal.last && !readOnly ? (
        <div className="pcr-all-normal-note" role="status">
          <span>
            Charted Normal for {allNormal.last.labels.join(", ")}. Each one is its own field below: change any of them without
            affecting the others.
          </span>
          <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={allNormal.undo}><RotateCcw size={14} /> Undo</button>
          <button type="button" className="nr-btn nr-btn-ghost nr-small" aria-label="Dismiss" onClick={allNormal.dismiss}><X size={14} /></button>
        </div>
      ) : null}

      <div className="pcr-anatomy-body">
        <BodyDiagram figure={figure} charted={charted} selected={regionId} onPick={pick} readOnly={readOnly} />

        <div className="pcr-anatomy-side">
          {region && target && !readOnly ? (
            <div className="pcr-anatomy-panel" aria-live="polite">
              <div className="pcr-anatomy-panel-head">
                <h4>{region.label}</h4>
                <button type="button" className="nr-btn nr-btn-ghost nr-small" aria-label="Close" onClick={() => setRegionId(null)}><X size={15} /></button>
              </div>
              {closeUp ? <BodyCloseUp closeUp={closeUp} surface={surface} selected={target.id} charted={chartedTargets} onPick={setTargetChoice} onSurface={showSurface} /> : null}
              {targets.length > 1 ? (
                <label className="pcr-anatomy-field">
                  <span>Location</span>
                  <select className="nr-input" value={target.id} onChange={(event) => setTargetChoice(event.target.value)}>
                    {targets.map((t) => {
                      const n = targetFindings(schema, pcr, exam, t.id).length;
                      return <option key={t.id} value={t.id}>{t.label}{n ? ` (${n})` : ""}</option>;
                    })}
                  </select>
                </label>
              ) : <p className="pcr-anatomy-location">{target.label}</p>}
              <div className="pcr-anatomy-field">
                <span>Findings</span>
                <Picker
                  multiple
                  value={current}
                  options={target.choices.map((c) => ({ value: c.code, label: c.label }))}
                  placeholder="Choose the findings…"
                  onChange={setFindings}
                />
              </div>
            </div>
          ) : !readOnly ? (
            <p className="nr-muted pcr-anatomy-hint">Click a part of the body to chart a finding there. Front: the patient&apos;s right is on your left.</p>
          ) : null}

          <div className="pcr-anatomy-list">
            <h4>Charted on the body{exams.length > 1 ? ` · ${exams[exam]?.label}` : ""}</h4>
            {findings.length ? (
              <ul>
                {findings.map((f) => (
                  <li key={f.key}>
                    {readOnly ? (
                      <span className="pcr-anatomy-item"><b>{f.label}</b> <span>{f.target}</span></span>
                    ) : (
                      <button type="button" className="pcr-anatomy-item" onClick={() => open(f)} title="Edit">
                        <b>{f.label}</b> <span>{f.target}</span>
                      </button>
                    )}
                    {!readOnly ? (
                      <button type="button" className="nr-btn nr-btn-ghost nr-small" aria-label={`Remove ${f.label}, ${f.target}`} onClick={() => remove(f)}>
                        <Trash2 size={14} />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : <p className="nr-muted">Nothing charted on the body yet.</p>}
          </div>
        </div>
      </div>
    </section>
  );
}
