// Body diagram on the Assessment step of a patient care report (src/lib/pcr/pcrAnatomy.js, pcrAnatomyShapes.js).
import test from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";
import { loadNemsisSchema } from "./helpers/nemsisSchema.mjs";
import { addGroupRow, getLeaf, getValue, groupRows, postCheck, setLeaf } from "../../src/lib/nemsis/pcrModel.js";
import { buildEmsDataSetXml } from "../../src/lib/nemsis/xmlExport.js";
import {
  ANATOMY_REGIONS,
  ASSESSMENT_GROUP,
  addAnatomyFinding,
  anatomyExams,
  anatomyFindings,
  anatomyRegion,
  anatomyTargets,
  chartedRegions,
  clampExam,
  closeUpFor,
  defaultExam,
  defaultFigure,
  regionTargets,
  removeAnatomyFinding,
  setTargetFindings,
  targetFindings,
} from "../../src/lib/pcr/pcrAnatomy.js";
import { ANATOMY_FIGURES, FIGURE_OPTIONS, onOutline } from "../../src/lib/pcr/pcrAnatomyShapes.js";
import { closeUpDrawing } from "../../src/lib/pcr/pcrAnatomyCloseUps.js";

const schema = loadNemsisSchema();
const exam0 = { [ASSESSMENT_GROUP]: 0 };

const LACERATION = { head: "3505029", extremity: "3516041", chest: "3525027" };
const DEFORMITY_EXT = "3516025";
const PAIN_ABD = "3511041";
const BURN_FACE = "3506011";

test("every NEMSIS location in eExam is a target, with its own findings and no deprecated choices", () => {
  const targets = anatomyTargets(schema);
  assert.ok(targets.has("head") && targets.has("face") && targets.has("neck") && targets.has("pelvis"));
  // 15 back and spine, 56 extremity, 7 abdomen, 8 chest, 3 eye, 3 lung locations.
  const count = (area) => [...targets.values()].filter((t) => t.area === area).length;
  assert.deepEqual([count("spine"), count("extremity"), count("abdomen"), count("chest"), count("eye"), count("lung")], [15, 56, 7, 8, 3, 3]);
  const ankle = targets.get("extremity:3515001");
  assert.equal(ankle.label, "Extremity: Ankle-Left");
  assert.equal(ankle.findingEl, "eExam.16");
  assert.ok(ankle.choices.some((c) => c.label === "Fracture-Closed"));
  assert.ok(targets.get("chest:3524003").deprecated);
  assert.ok(!targets.get("chest:3524001").choices.some((c) => /DEPRECATED/.test(c.label)));
  const labels = targets.get("head").choices.map((c) => c.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b)));
});

test("regions: unique ids, a shape for each, and every target is a real location", () => {
  const targets = anatomyTargets(schema);
  const ids = ANATOMY_REGIONS.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
  // Numbers in a path, as [x, y] pairs (good enough for a bounding box of a path made of absolute commands).
  const box = (d) => {
    const v = (d.match(/-?\d+(\.\d+)?/g) || []).map(Number);
    const xs = v.filter((_, i) => i % 2 === 0);
    const ys = v.filter((_, i) => i % 2 === 1);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  assert.deepEqual(FIGURE_OPTIONS.map((o) => o.value), Object.keys(ANATOMY_FIGURES));
  for (const [name, figure] of Object.entries(ANATOMY_FIGURES)) {
    for (const view of ["front", "back"]) {
      const shapeIds = figure.shapes[view].map(([id]) => id);
      assert.equal(new Set(shapeIds).size, shapeIds.length, `${name} ${view} shapes are unique`);
      assert.deepEqual(new Set(shapeIds), new Set(ANATOMY_REGIONS.filter((r) => r.view === view).map((r) => r.id)), `${name} ${view}: one shape per region`);
      for (const [id, d, parts] of figure.shapes[view]) {
        assert.match(d, /^M[-\d.,]+.*Z$/);
        for (const part of parts) assert.ok(figure.parts[view][part], `${name} ${id}: part ${part}`);
        // The dot for a charted region sits on one of its parts, and on the drawing's outline where there is one.
        const [x, y] = figure.markers[view][id];
        const inside = parts.length === 0 || parts.some((part) => {
          const [x1, y1, x2, y2] = box(figure.parts[view][part]);
          return x >= x1 && x <= x2 && y >= y1 && y <= y2;
        });
        assert.ok(inside, `${name} ${id} marker at ${x},${y}`);
        if (figure.art) assert.ok(onOutline(figure.art[view].rows, x, y), `${name} ${id} marker at ${x},${y} is on the drawing`);
      }
      // Every figure is a drawing.
      assert.ok(figure.art[view].rows.length, `${name} ${view} drawing`);
    }
  }
  for (const region of ANATOMY_REGIONS) {
    assert.ok(region.targets.length, region.id);
    for (const id of region.targets) assert.ok(targets.has(id), `${region.id}: ${id}`);
  }
  // Every location a crew could chart (not deprecated) can be reached from the drawing.
  const reachable = new Set(ANATOMY_REGIONS.flatMap((r) => r.targets));
  const missing = [...targets.values()].filter((t) => !t.deprecated && !reachable.has(t.id)).map((t) => t.id);
  assert.deepEqual(missing, []);
});

test("sides: the front shows the patient's right on the viewer's left; the back on the viewer's right", () => {
  const x = (view, id) => Number(/^M([-\d.]+)/.exec(new Map(ANATOMY_FIGURES.male.shapes[view]).get(id))[1]);
  assert.ok(x("front", "front-hand-r") < 100 && x("front", "front-hand-l") > 100);
  assert.ok(x("back", "back-hand-r") > 100 && x("back", "back-hand-l") < 100);
  assert.equal(regionTargets(schema, "front-hand-r")[0].label, "Extremity: Hand-Whole Hand-Right");
  assert.equal(regionTargets(schema, "back-thoracic-l")[0].label, "Back and spine: Thoracic-Left");
  // Deprecated chest-posterior codes are read on the back but never offered.
  assert.ok(anatomyRegion("back-thoracic-l").targets.includes("chest:3524003"));
  assert.ok(!regionTargets(schema, "back-thoracic-l").some((t) => t.deprecated));
});

test("every figure is a drawing, with each region's dot on the drawing and both sides measured", () => {
  for (const name of ["male", "female", "child", "infant"]) {
    const figure = ANATOMY_FIGURES[name];
    for (const view of ["front", "back"]) {
      const art = figure.art[view];
      assert.ok(art.s > 0 && art.rows.length > 200, `${name} ${view} outline`);
      // Each arm's dot is on its own side of the picture, on the arm and not the body.
      const m = figure.markers[view];
      const [leftSide, rightSide] = view === "front" ? ["r", "l"] : ["l", "r"];
      for (const part of ["upperarm", "forearm", "hand", "knee", "foot"]) {
        assert.ok(m[`${view}-${part}-${leftSide}`][0] < 100 && m[`${view}-${part}-${rightSide}`][0] > 100, `${name} ${view} ${part}`);
      }
      assert.ok(m[`${view}-forearm-${leftSide}`][0] < 60, `${name} ${view} forearm on the arm`);
    }
  }
});

test("the child is one traced drawing for boys and girls: front and back from one outline, no hair or face", () => {
  const child = ANATOMY_FIGURES.child;
  const { front, back } = child.art;
  // The back is the front seen from behind: the same outline, mirrored.
  const width = (rows, y) => rows[y / 2].spans.reduce((t, [a, b]) => t + b - a, 0);
  for (const y of [40, 120, 200, 300, 380]) assert.ok(Math.abs(width(front.rows, y) - width(back.rows, y)) <= 1.5, `width at ${y}`);
  // The regions charted on it are the adults' (same NEMSIS locations), each dot where its part is.
  for (const view of ["front", "back"]) {
    assert.deepEqual(child.shapes[view].map(([id]) => id).sort(), ANATOMY_FIGURES.male.shapes[view].map(([id]) => id).sort());
  }
  const m = child.markers;
  assert.ok(m.front["front-head"][1] < m.front["front-face"][1] && m.front["front-face"][1] < m.front["front-neck"][1] + 10);
  assert.ok(m.front["front-knee-r"][1] > 300 && m.front["front-knee-r"][1] < 324, "knee dot on the knee lines");
  assert.ok(m.front["front-foot-r"][1] > m.front["front-ankle-r"][1] && m.front["front-hand-r"][1] > m.front["front-wrist-r"][1]);
  assert.ok(!m.back["back-face"], "no face on the back");
  // The drawings: outline, skin and knee lines, in colors bodyArt.css draws; no hair, so it fits any child.
  const css = fs.readFileSync(new URL("../../src/components/pcr/bodyArt.css", import.meta.url), "utf8");
  for (const view of ["front", "back"]) {
    const svg = fs.readFileSync(new URL(`../../src/assets/anatomy/body-child-${view}.svg`, import.meta.url), "utf8");
    const classes = [...new Set([...svg.matchAll(/class="([^"]+)"/g)].map((x) => x[1]))];
    assert.deepEqual(classes, ["ba-line", "ba-skin", "ba-crease"], view);
    for (const name of classes) assert.match(css, new RegExp(`\\.${name} \\{ fill: #[0-9a-f]{6}; \\}`), `${view}: ${name} colored`);
    assert.ok(!/ba-(hair|iris|lips|white)/.test(svg), `${view}: no hair or face drawn`);
  }
});

test("the infant is the traced picture: outlined, inside the box, its back mirrored with creases where the body folds", () => {
  const infant = ANATOMY_FIGURES.infant;
  const { front, back } = infant.art;
  const width = (rows, y) => rows[y / 2].spans.reduce((t, [a, b]) => t + b - a, 0);
  for (const y of [80, 160, 240, 300, 360]) assert.ok(Math.abs(width(front.rows, y) - width(back.rows, y)) <= 1.5, `width at ${y}`);
  // Arms out: fitted to the box's width (smaller than the child), so no hand is cut off at the edges.
  const xs = front.rows.flatMap((r) => r.spans.flat());
  assert.ok(Math.min(...xs) > 0 && Math.max(...xs) < 200, "inside the box");
  assert.ok(front.s < ANATOMY_FIGURES.child.art.front.s);
  for (const view of ["front", "back"]) {
    assert.deepEqual(infant.shapes[view].map(([id]) => id).sort(), ANATOMY_FIGURES.male.shapes[view].map(([id]) => id).sort());
  }
  const m = infant.markers.front;
  assert.ok(m["front-head"][1] < m["front-face"][1] && m["front-hand-r"][1] > m["front-wrist-r"][1] && m["front-foot-r"][1] > m["front-knee-r"][1]);
  // Same skin and outline as the other drawings; the back has creases, the front (as the picture) none.
  const classes = (view) => {
    const svg = fs.readFileSync(new URL(`../../src/assets/anatomy/body-infant-${view}.svg`, import.meta.url), "utf8");
    return [...new Set([...svg.matchAll(/class="([^"]+)"/g)].map((x) => x[1]))];
  };
  assert.deepEqual(classes("front"), ["ba-line", "ba-skin"]);
  assert.deepEqual(classes("back"), ["ba-line", "ba-skin", "ba-crease"]);
});

test("hands and feet open a close-up where each digit and surface is its own location", () => {
  assert.equal(closeUpFor("front-knee-r"), null);
  assert.equal(closeUpFor(null), null);
  const label = (id) => anatomyTargets(schema).get(id).label;
  const rightHand = closeUpFor("front-hand-r");
  assert.equal(rightHand.kind, "hand");
  assert.equal(rightHand.side, "right");
  assert.equal(rightHand.surface, "palm");
  assert.equal(closeUpFor("back-hand-r").surface, "back");
  assert.deepEqual(rightHand.digits.map((d) => label(d.targetId)), [
    "Extremity: Thumb-Right", "Extremity: Finger-2nd (Index)-Right", "Extremity: Finger-3rd (Middle)-Right",
    "Extremity: Finger-4th (Ring)-Right", "Extremity: Finger-5th (Smallest)-Right",
  ]);
  assert.deepEqual(rightHand.surfaces.map((x) => label(x.targetId)), ["Extremity: Hand-Palm-Right", "Extremity: Hand-Dorsal-Right"]);
  const leftFoot = closeUpFor("back-foot-l");
  assert.equal(leftFoot.surface, "sole");
  assert.deepEqual(leftFoot.digits.map((d) => label(d.targetId)), [
    "Extremity: Toe-1st (Big)-Left", "Extremity: Toe-2nd-Left", "Extremity: Toe-3rd-Left", "Extremity: Toe-4th-Left", "Extremity: Toe-5th (Smallest)-Left",
  ]);
  // Every close-up location is also offered by the region's chooser.
  for (const region of ANATOMY_REGIONS.filter((r) => /-(hand|foot)-/.test(r.id))) {
    const c = closeUpFor(region.id);
    for (const t of [...c.surfaces, ...c.digits]) assert.ok(region.targets.includes(t.targetId), `${region.id}: ${t.id}`);
    for (const surface of c.surfaces) {
      const drawing = closeUpDrawing(c.kind, c.side, surface.id);
      assert.deepEqual(Object.keys(drawing.digits), c.digits.map((d) => d.id), `${region.id} ${surface.id} digits drawn`);
    }
  }
  // Right palm: thumb on the left of the picture; turning the hand over, or the left hand, mirrors it.
  const thumbX = (side, surface) => closeUpDrawing("hand", side, surface).markers.thumb[0];
  assert.ok(thumbX("right", "palm") < 80 && thumbX("right", "back") > 80);
  assert.ok(thumbX("left", "palm") > 80 && thumbX("left", "back") < 80);
  // Top of the right foot (patient facing you): big toe toward the middle, on the right of the picture.
  const bigToeX = (side, surface) => closeUpDrawing("foot", side, surface).markers.toe1[0];
  assert.ok(bigToeX("right", "top") > 80 && bigToeX("left", "top") < 80 && bigToeX("right", "sole") < 80);
});

test("the figure starts from the patient's charted age and sex", () => {
  assert.equal(defaultFigure(schema, {}), "male");
  assert.equal(defaultFigure(schema, setLeaf(schema, {}, "ePatient.25", "9919001")), "female");
  assert.equal(defaultFigure(schema, setLeaf(schema, {}, "ePatient.25", "9919003")), "male");
  assert.equal(defaultFigure(schema, setLeaf(schema, {}, "ePatient.25", "9919005")), "male");
  const aged = (age, units, sex) => {
    let p = setLeaf(schema, {}, "ePatient.15", age);
    p = setLeaf(schema, p, "ePatient.16", units);
    return sex ? setLeaf(schema, p, "ePatient.25", sex) : p;
  };
  assert.equal(defaultFigure(schema, aged("3", "2516001")), "infant"); // 3 days
  assert.equal(defaultFigure(schema, aged("11", "2516007")), "infant"); // 11 months
  assert.equal(defaultFigure(schema, aged("18", "2516007", "9919001")), "child"); // 18 months
  assert.equal(defaultFigure(schema, aged("11", "2516009")), "child");
  assert.equal(defaultFigure(schema, aged("6", "2516009", "9919003")), "child"); // a 6-year-old boy
  assert.equal(defaultFigure(schema, aged("6", "2516009", "9919001")), "child"); // and girl: the same drawing
  assert.equal(defaultFigure(schema, aged("12", "2516009", "9919001")), "female");
  assert.equal(defaultFigure(schema, aged("40", "2516009")), "male");
  assert.equal(defaultFigure(schema, setLeaf(schema, {}, "ePatient.15", "4")), "male"); // no units: not guessed
});

test("adding a plain finding creates the exam and writes the head list", () => {
  const { pcr, exam } = addAnatomyFinding(schema, {}, { targetId: "head", code: LACERATION.head });
  assert.equal(exam, 0);
  assert.deepEqual(getLeaf(schema, pcr, "eExam.05", exam0), [LACERATION.head]);
  // Adding it again changes nothing; a second finding is appended.
  const again = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "head", code: LACERATION.head }).pcr;
  assert.deepEqual(getLeaf(schema, again, "eExam.05", exam0), [LACERATION.head]);
  const two = addAnatomyFinding(schema, again, { exam: 0, targetId: "head", code: "3505037" }).pcr;
  assert.deepEqual(targetFindings(schema, two, 0, "head"), [LACERATION.head, "3505037"]);
});

test("a finding replaces 'exam finding not present' and keeps other values", () => {
  let pcr = setLeaf(schema, {}, "eExam.06", [{ PN: "8801005" }], exam0);
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "face", code: BURN_FACE }).pcr;
  assert.deepEqual(getLeaf(schema, pcr, "eExam.06", exam0), [BURN_FACE]);
});

test("grouped findings go in the row for their location, added once", () => {
  let pcr = addAnatomyFinding(schema, {}, { targetId: "extremity:3515001", code: DEFORMITY_EXT }).pcr;
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "extremity:3515001", code: LACERATION.extremity }).pcr;
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "extremity:3515003", code: LACERATION.extremity }).pcr;
  const rows = groupRows(schema, pcr, "eExam.ExtremityGroup", exam0);
  assert.deepEqual(rows, [
    { "eExam.15": "3515001", "eExam.16": [DEFORMITY_EXT, LACERATION.extremity] },
    { "eExam.15": "3515003", "eExam.16": [LACERATION.extremity] },
  ]);
  // An existing row the crew charted in the form (with a not-present value) is reused.
  let form = addGroupRow(schema, {}, ASSESSMENT_GROUP, {}).pcr;
  form = addGroupRow(schema, form, "eExam.AbdomenGroup", { "eExam.10": "3510011", "eExam.11": [{ PN: "8801005" }] }, exam0).pcr;
  form = addAnatomyFinding(schema, form, { exam: 0, targetId: "abdomen:3510011", code: PAIN_ABD }).pcr;
  assert.deepEqual(groupRows(schema, form, "eExam.AbdomenGroup", exam0), [{ "eExam.10": "3510011", "eExam.11": [PAIN_ABD] }]);
});

test("unknown locations and findings that don't belong there are refused", () => {
  assert.throws(() => addAnatomyFinding(schema, {}, { targetId: "tail", code: "1" }), /unknown body location/);
  assert.throws(() => addAnatomyFinding(schema, {}, { targetId: "head", code: LACERATION.extremity }), /isn't a finding/);
});

test("listing, highlighting and exams", () => {
  let pcr = addAnatomyFinding(schema, {}, { targetId: "extremity:3515107", code: DEFORMITY_EXT }).pcr; // whole right leg
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "head", code: LACERATION.head }).pcr;
  const list = anatomyFindings(schema, pcr, 0);
  assert.deepEqual(list.map((f) => [f.target, f.label]), [["Head", "Laceration"], ["Extremity: Leg-Whole Leg-Right", "Deformity"]]);
  const charted = chartedRegions(schema, pcr, 0);
  for (const id of ["front-head", "back-head", "front-upperleg-r", "front-knee-r", "back-foot-r"]) assert.ok(charted.has(id), id);
  assert.ok(!charted.has("front-upperleg-l"));
  assert.ok(!charted.has("front-face"));

  // A second exam (later in the call) is charted on its own.
  pcr = setLeaf(schema, pcr, "eExam.03", "2026-12-04T14:03:00-06:00", { [ASSESSMENT_GROUP]: 1 });
  assert.deepEqual(anatomyExams(schema, pcr).map((e) => e.label), ["Exam 1", "Exam 2 · 14:03"]);
  assert.equal(defaultExam(schema, pcr), 1);
  assert.equal(anatomyFindings(schema, pcr, 1).length, 0);
  const second = addAnatomyFinding(schema, pcr, { exam: 1, targetId: "chest:3524001", code: LACERATION.chest }).pcr;
  assert.equal(anatomyFindings(schema, second, 1)[0].target, "Chest: Left - Anterior");
  assert.equal(anatomyFindings(schema, second, 0).length, 2);
  assert.equal(clampExam(schema, second, 7), 1);
  assert.equal(clampExam(schema, {}, 3), 0);
  assert.equal(defaultExam(schema, {}), 0);
});

test("removing findings removes emptied rows and an emptied exam, nothing else", () => {
  let pcr = addAnatomyFinding(schema, {}, { targetId: "extremity:3515001", code: DEFORMITY_EXT }).pcr;
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "extremity:3515001", code: LACERATION.extremity }).pcr;
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "head", code: LACERATION.head }).pcr;

  pcr = removeAnatomyFinding(schema, pcr, { exam: 0, targetId: "extremity:3515001", code: DEFORMITY_EXT });
  assert.deepEqual(targetFindings(schema, pcr, 0, "extremity:3515001"), [LACERATION.extremity]);
  pcr = removeAnatomyFinding(schema, pcr, { exam: 0, targetId: "extremity:3515001", code: LACERATION.extremity });
  assert.deepEqual(groupRows(schema, pcr, "eExam.ExtremityGroup", exam0), []);
  assert.deepEqual(targetFindings(schema, pcr, 0, "head"), [LACERATION.head]);
  pcr = removeAnatomyFinding(schema, pcr, { exam: 0, targetId: "head", code: LACERATION.head });
  assert.deepEqual(pcr, {});

  // A row with other data (the form's not-present value is a value of the findings list) or an exam with a time stays.
  let kept = setLeaf(schema, {}, "eExam.03", "2026-12-04T14:03:00-06:00", exam0);
  kept = addAnatomyFinding(schema, kept, { exam: 0, targetId: "neck", code: "3507033" }).pcr;
  kept = removeAnatomyFinding(schema, kept, { exam: 0, targetId: "neck", code: "3507033" });
  assert.equal(getValue(schema, kept, "eExam.03", exam0), "2026-12-04T14:03:00-06:00");
  assert.equal(getLeaf(schema, kept, "eExam.07", exam0), undefined);
  // An exam that isn't there: nothing changes.
  assert.equal(removeAnatomyFinding(schema, kept, { exam: 4, targetId: "neck", code: "3507033" }), kept);
});

test("setting a location's findings from a multi-select adds and removes the difference", () => {
  let { pcr, exam } = setTargetFindings(schema, {}, { targetId: "extremity:3515001", codes: [DEFORMITY_EXT, LACERATION.extremity] });
  assert.equal(exam, 0);
  assert.deepEqual(targetFindings(schema, pcr, 0, "extremity:3515001"), [DEFORMITY_EXT, LACERATION.extremity]);
  pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId: "head", code: LACERATION.head }).pcr;
  ({ pcr } = setTargetFindings(schema, pcr, { exam: 0, targetId: "extremity:3515001", codes: [LACERATION.extremity, "3516053"] }));
  assert.deepEqual(groupRows(schema, pcr, "eExam.ExtremityGroup", exam0), [{ "eExam.15": "3515001", "eExam.16": [LACERATION.extremity, "3516053"] }]);
  ({ pcr } = setTargetFindings(schema, pcr, { exam: 0, targetId: "extremity:3515001", codes: [] }));
  assert.deepEqual(anatomyFindings(schema, pcr, 0).map((f) => f.key), [`head|${LACERATION.head}`]);
  ({ pcr } = setTargetFindings(schema, pcr, { exam: 0, targetId: "head", codes: [] }));
  assert.deepEqual(pcr, {});
});

test("charted findings validate and export as NEMSIS exam data", () => {
  let pcr = {};
  for (const [targetId, code] of [
    ["head", LACERATION.head], ["face", BURN_FACE], ["neck", "3507033"], ["pelvis", "3512043"],
    ["chest:3524005", LACERATION.chest], ["abdomen:3510011", PAIN_ABD], ["spine:3513017", "3514043"],
    ["extremity:3515001", DEFORMITY_EXT], ["eye:3517003", "3518001"], ["lung:3522003", "3523001"],
  ]) {
    const choice = anatomyTargets(schema).get(targetId).choices.find((c) => c.code === code) ?? anatomyTargets(schema).get(targetId).choices[0];
    pcr = addAnatomyFinding(schema, pcr, { exam: 0, targetId, code: choice.code }).pcr;
  }
  const examIssues = postCheck(schema, pcr).issues.filter((i) => String(i.path).includes(".eExam"));
  assert.deepEqual(examIssues, []);
  const xml = buildEmsDataSetXml(schema, { agency: { number: "TEST" }, reports: [{ uuid: "u-1", data: pcr }] });
  assert.match(xml, /<eExam\.AssessmentGroup>[\s\S]*<eExam\.05>3505029<\/eExam\.05>/);
  assert.match(xml, /<eExam\.ExtremityGroup>\s*<eExam\.15>3515001<\/eExam\.15>\s*<eExam\.16>3516025<\/eExam\.16>/);
});
