/**
 * FORGE FIELD: body diagram at the top of the Assessment step. Tap a part of the body, choose the exact location and
 * the findings there. Works offline: findings are written to the NEMSIS exam in the encrypted report on the device
 * (src/lib/pcr/pcrAnatomy.js), so the exam fields below show the same data.
 */
import { useState } from "react";
import { CheckCheck, PersonStanding, RotateCcw, Trash2, X } from "lucide-react";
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
import BodyCloseUp from "../../components/pcr/BodyCloseUp.jsx";
import BodyDiagram from "../../components/pcr/BodyDiagram.jsx";
import useAllNormal from "../../components/pcr/useAllNormal.js";
import { Field, PickerButton, PickerSheet, Section, Segmented } from "../ui.jsx";

const VIEWS = [{ value: "front", label: "Front" }, { value: "back", label: "Back" }];

/** ctx: { schema, pcr, setPcr, readOnly } (as the form screen's fields). form: the department's form settings (pcrForm.js). */
export default function PcrAnatomy({ ctx, form }) {
  const { schema, pcr, setPcr, readOnly } = ctx;
  const [view, setView] = useState("front");
  const [examChoice, setExamChoice] = useState(null);
  const [regionId, setRegionId] = useState(null);
  const [targetChoice, setTargetChoice] = useState(null);
  const [sheetOpen, setSheetOpen] = useState(false);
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
  const choices = target ? target.choices.map((c) => ({ value: c.code, label: c.label })) : [];

  const pick = (id) => {
    setRegionId(id === regionId ? null : id);
    setTargetChoice(null);
    setSurfaceChoice(null);
  };
  const open = (finding) => {
    const r = ANATOMY_REGIONS.find((x) => x.view === view && x.targets.includes(finding.targetId))
      || ANATOMY_REGIONS.find((x) => x.targets.includes(finding.targetId));
    if (!r) return;
    setView(r.view);
    setRegionId(r.id);
    setTargetChoice(finding.targetId);
    setSurfaceChoice(null);
  };
  const remove = (finding) => setPcr((p) => removeAnatomyFinding(schema, p, { exam, targetId: finding.targetId, code: finding.code }));

  return (
    <Section title={<><PersonStanding size={18} /> Body diagram</>}>
      <p className="fa-hint">{readOnly ? "Findings charted on the body." : "Tap a part of the body, then choose the findings there."}</p>
      {exams.length > 1 ? (
        <Field label="Exam">
          <select className="fa-input" value={exam} onChange={(event) => { setExamChoice(Number(event.target.value)); setRegionId(null); }}>
            {exams.map((e) => <option key={e.index} value={e.index}>{e.label}</option>)}
          </select>
        </Field>
      ) : null}
      {!readOnly ? (
        <div className="fa-all-normal">
          <button type="button" className="fa-btn fa-btn-secondary fa-btn-block" onClick={allNormal.fill} disabled={!allNormal.blanks.length}>
            <CheckCheck size={20} /> All normal
          </button>
          <p className="fa-hint">
            {allNormal.blanks.length
              ? "Charts Normal for every area of this exam that is still blank. Findings already charted are kept."
              : "Every area of this exam is charted."}
          </p>
          {allNormal.last ? (
            <div className="fa-all-normal-note" role="status">
              <span>Charted Normal for {allNormal.last.labels.join(", ")}. Change any of them below; the others stay as they are.</span>
              <div className="fa-all-normal-actions">
                <button type="button" className="fa-btn fa-btn-ghost fa-btn-sm" onClick={allNormal.undo}><RotateCcw size={18} /> Undo</button>
                <button type="button" className="fa-icon-btn sm" aria-label="Dismiss" onClick={allNormal.dismiss}><X size={18} /></button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="fa-anatomy-switches">
        <Segmented value={figure} options={FIGURE_OPTIONS} onChange={(v) => { if (v) setFigureChoice(v); }} ariaLabel="Body figure" />
        <Segmented value={view} options={VIEWS} onChange={(v) => { if (v) { setView(v); setRegionId(null); } }} ariaLabel="Side of the body" />
      </div>
      <div className="fa-anatomy-figure">
        <BodyDiagram figure={figure} views={[view]} charted={charted} selected={regionId} onPick={pick} readOnly={readOnly} />
        <p className="fa-hint fa-anatomy-sides">{view === "front" ? "Patient facing you: their right is on your left." : "Patient facing away: their right is on your right."}</p>
      </div>

      {region && target && !readOnly ? (
        <fieldset className="fa-pcr-group fa-anatomy-panel">
          <legend>{region.label}</legend>
          <button type="button" className="fa-icon-btn sm fa-anatomy-close" aria-label="Close" onClick={() => setRegionId(null)}><X size={20} /></button>
          {closeUp ? <BodyCloseUp closeUp={closeUp} surface={surface} selected={target.id} charted={chartedTargets} onPick={setTargetChoice} onSurface={showSurface} /> : null}
          {targets.length > 1 ? (
            <Field label="Location">
              <select className="fa-input" value={target.id} onChange={(event) => setTargetChoice(event.target.value)}>
                {targets.map((t) => {
                  const n = targetFindings(schema, pcr, exam, t.id).length;
                  return <option key={t.id} value={t.id}>{t.label}{n ? ` (${n})` : ""}</option>;
                })}
              </select>
            </Field>
          ) : <p className="fa-hint">{target.label}</p>}
          <Field label="Findings">
            <PickerButton
              value={current.map((code) => choices.find((c) => c.value === code)?.label || code).join(", ")}
              placeholder="Tap to choose findings"
              onClick={() => setSheetOpen(true)}
            />
          </Field>
          <PickerSheet
            open={sheetOpen}
            title={target.label}
            options={choices}
            multiple
            selected={current}
            searchPlaceholder="Search findings"
            onPick={(codes) => {
              setPcr((p) => setTargetFindings(schema, p, { exam, targetId: target.id, codes }).pcr);
              setSheetOpen(false);
            }}
            onClose={() => setSheetOpen(false)}
          />
        </fieldset>
      ) : null}

      <div className="fa-anatomy-list">
        <h3>Charted on the body{exams.length > 1 ? ` · ${exams[exam]?.label}` : ""}</h3>
        {findings.length ? (
          <ul>
            {findings.map((f) => (
              <li key={f.key}>
                {readOnly ? (
                  <span className="fa-anatomy-item"><strong>{f.label}</strong><small>{f.target}</small></span>
                ) : (
                  <button type="button" className="fa-anatomy-item" onClick={() => open(f)}>
                    <strong>{f.label}</strong><small>{f.target}</small>
                  </button>
                )}
                {!readOnly ? (
                  <button type="button" className="fa-icon-btn" aria-label={`Remove ${f.label}, ${f.target}`} onClick={() => remove(f)}>
                    <Trash2 size={20} />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="fa-hint">Nothing charted on the body yet.</p>}
      </div>
    </Section>
  );
}
