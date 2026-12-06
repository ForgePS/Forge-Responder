/**
 * Body diagram for the Assessment step of a patient care report (pure; unit tested).
 *
 * A crew taps a part of the body and picks a finding (laceration, deformity, burn, pain…). Findings are written to the
 * NEMSIS exam itself, so they export and validate like the rest of the report, and the ordinary eExam fields show the
 * same data:
 *   - one exam (eExam.AssessmentGroup row; a report can have several, one per time the patient was assessed)
 *   - head, face, neck and pelvis findings are lists directly on the exam row (eExam.05, .06, .07, .12)
 *   - chest, abdomen, back and spine, extremities, eyes and lungs are rows of a location and its findings
 *     (eExam.ChestGroup: eExam.24 location + eExam.25 findings, and so on). A finding is added to the row for that
 *     location, which is added when there isn't one; a row left with no findings is removed.
 *
 * A "target" is one NEMSIS place a finding can be charted (Head, or Extremity: Ankle-Left). A "region" is a part of
 * the drawn body (front or back) and lists the targets it offers, most specific first: tapping the right hand offers
 * the whole hand, the palm, the back of the hand, the thumb and each finger. The drawing is pcrAnatomyShapes.js.
 */
import { readLeaf } from "../nemsis/schema.js";
import { addGroupRow, fieldInput, getLeaf, getValue, groupRows, removeGroupRow, setLeaf } from "../nemsis/pcrModel.js";

export const ASSESSMENT_GROUP = "eExam.AssessmentGroup";
export const ASSESSMENT_TIME_EL = "eExam.03";

/**
 * Findings kept directly on the exam row (no location). `normal` is the area's whole-area normal finding (NEMSIS
 * "Normal"; for eyes PERRL), as All normal charts it (pcrAllNormal.js).
 */
const PLAIN_AREAS = [
  { id: "head", label: "Head", findingEl: "eExam.05", normal: "3505033" },
  { id: "face", label: "Face", findingEl: "eExam.06", normal: "3506035" },
  { id: "neck", label: "Neck", findingEl: "eExam.07", normal: "3507029" },
  { id: "pelvis", label: "Pelvis/genitourinary", findingEl: "eExam.12", normal: "3512037" },
];

/** Findings kept in rows of a location and its findings. A row with no location is the whole area. */
const GROUPED_AREAS = [
  { id: "chest", label: "Chest", group: "eExam.ChestGroup", locationEl: "eExam.24", findingEl: "eExam.25", normal: "3525029" },
  { id: "abdomen", label: "Abdomen", group: "eExam.AbdomenGroup", locationEl: "eExam.10", findingEl: "eExam.11", normal: "3511037" },
  { id: "spine", label: "Back and spine", group: "eExam.SpineGroup", locationEl: "eExam.13", findingEl: "eExam.14", normal: "3514027" },
  { id: "extremity", label: "Extremity", group: "eExam.ExtremityGroup", locationEl: "eExam.15", findingEl: "eExam.16", normal: "3516049" },
  { id: "eye", label: "Eye", group: "eExam.EyeGroup", locationEl: "eExam.17", findingEl: "eExam.18", normal: "3518047" },
  { id: "lung", label: "Lung", group: "eExam.LungGroup", locationEl: "eExam.22", findingEl: "eExam.23", normal: "3523013" },
];

/** Each body area's whole-area normal finding, by area id (head, chest, eye…). */
export const AREA_NORMAL_CODES = Object.freeze(Object.fromEntries([...PLAIN_AREAS, ...GROUPED_AREAS].map((a) => [a.id, a.normal])));
const AREA_BY_ID = new Map([...PLAIN_AREAS, ...GROUPED_AREAS].map((a) => [a.id, a]));

const DEPRECATED = /\(DEPRECATED\)/i;
const text = (value) => String(value ?? "").trim();

/** Target id for a location row: "extremity:3515001". Plain areas use their own id ("head"). */
export const targetId = (areaId, locationCode) => (locationCode ? `${areaId}:${locationCode}` : areaId);

const cache = new WeakMap();

/**
 * Every place a finding can be charted, with its label and the findings NEMSIS allows there:
 * Map(id → { id, area, label, findingEl, group?, locationEl?, locationCode?, deprecated, choices: [{code, label}] }).
 * Choices leave out deprecated codes and are sorted by name.
 */
export function anatomyTargets(schema) {
  if (cache.has(schema)) return cache.get(schema);
  const choicesFor = (el) => (fieldInput(schema, el).options || [])
    .filter((o) => !DEPRECATED.test(o.label))
    .sort((a, b) => a.label.localeCompare(b.label));
  const targets = new Map();
  for (const area of PLAIN_AREAS) {
    targets.set(area.id, { id: area.id, area: area.id, label: area.label, findingEl: area.findingEl, deprecated: false, choices: choicesFor(area.findingEl) });
  }
  for (const area of GROUPED_AREAS) {
    const choices = choicesFor(area.findingEl);
    for (const option of fieldInput(schema, area.locationEl).options || []) {
      const id = targetId(area.id, option.code);
      targets.set(id, {
        id,
        area: area.id,
        label: `${area.label}: ${option.label.replace(DEPRECATED, "").trim()}`,
        findingEl: area.findingEl,
        group: area.group,
        locationEl: area.locationEl,
        locationCode: option.code,
        deprecated: DEPRECATED.test(option.label),
        choices,
      });
    }
  }
  cache.set(schema, targets);
  return targets;
}

// ---------------------------------------------------------------------------------------------------------------
// Regions of the drawing. Front view: the patient faces you (their right is on your left). Back view: their right is
// on your right. Codes are NEMSIS location codes; ids are matched by pcrAnatomyShapes.js.
// ---------------------------------------------------------------------------------------------------------------

const ext = (...codes) => codes.map((c) => targetId("extremity", c));
const spine = (...codes) => codes.map((c) => targetId("spine", c));
const chest = (...codes) => codes.map((c) => targetId("chest", c));
const abd = (...codes) => codes.map((c) => targetId("abdomen", c));
const eye = (...codes) => codes.map((c) => targetId("eye", c));
const lung = (...codes) => codes.map((c) => targetId("lung", c));

// Extremity codes for each side.
const LIMBS = {
  right: {
    shoulder: "3515067", upperArm: "3515007", elbow: "3515011", forearm: "3515039", wrist: "3515095", wholeArm: "3515099",
    hand: "3515103", palm: "3515047", backOfHand: "3515043", thumb: "3515071", fingers: ["3515015", "3515019", "3515023", "3515027"],
    hip: "3515051", upperLeg: "3515063", knee: "3515055", lowerLeg: "3515059", ankle: "3515003", wholeLeg: "3515107",
    foot: "3515111", topOfFoot: "3515031", sole: "3515035", toes: ["3515075", "3515079", "3515083", "3515087", "3515091"],
  },
  left: {
    shoulder: "3515065", upperArm: "3515005", elbow: "3515009", forearm: "3515037", wrist: "3515093", wholeArm: "3515097",
    hand: "3515101", palm: "3515045", backOfHand: "3515041", thumb: "3515069", fingers: ["3515013", "3515017", "3515021", "3515025"],
    hip: "3515049", upperLeg: "3515061", knee: "3515053", lowerLeg: "3515057", ankle: "3515001", wholeLeg: "3515105",
    foot: "3515109", topOfFoot: "3515029", sole: "3515033", toes: ["3515073", "3515077", "3515081", "3515085", "3515089"],
  },
};

function limbRegions(view, side) {
  const c = LIMBS[side];
  const Side = side === "right" ? "Right" : "Left";
  const s = side === "right" ? "r" : "l";
  const front = view === "front";
  return [
    { id: `${view}-shoulder-${s}`, label: `${Side} shoulder`, targets: ext(c.shoulder, c.wholeArm) },
    { id: `${view}-upperarm-${s}`, label: `${Side} upper arm`, targets: ext(c.upperArm, c.wholeArm) },
    { id: `${view}-elbow-${s}`, label: `${Side} elbow`, targets: ext(c.elbow, c.wholeArm) },
    { id: `${view}-forearm-${s}`, label: `${Side} forearm`, targets: ext(c.forearm, c.wholeArm) },
    { id: `${view}-wrist-${s}`, label: `${Side} wrist`, targets: ext(c.wrist, c.wholeArm) },
    {
      id: `${view}-hand-${s}`,
      label: `${Side} hand`,
      targets: ext(c.hand, ...(front ? [c.palm, c.backOfHand] : [c.backOfHand, c.palm]), c.thumb, ...c.fingers, c.wholeArm),
    },
    { id: `${view}-upperleg-${s}`, label: `${Side} thigh`, targets: ext(c.upperLeg, c.wholeLeg, c.hip) },
    { id: `${view}-knee-${s}`, label: `${Side} knee`, targets: ext(c.knee, c.wholeLeg) },
    { id: `${view}-lowerleg-${s}`, label: `${Side} lower leg`, targets: ext(c.lowerLeg, c.wholeLeg) },
    { id: `${view}-ankle-${s}`, label: `${Side} ankle`, targets: ext(c.ankle, c.wholeLeg) },
    {
      id: `${view}-foot-${s}`,
      label: `${Side} foot`,
      targets: ext(c.foot, ...(front ? [c.topOfFoot, c.sole] : [c.sole, c.topOfFoot]), ...c.toes, c.wholeLeg),
    },
  ];
}

const BACK_GENERAL = "3513001";
const ABD_GENERAL = "3510001";

/** The clickable parts of the body, front then back: [{ id, view, label, targets: [targetId] }]. */
export const ANATOMY_REGIONS = Object.freeze([
  ...[
    { id: "front-head", label: "Head", targets: ["head"] },
    { id: "front-face", label: "Face", targets: ["face", ...eye("3517003", "3517005", "3517001")] },
    { id: "front-neck", label: "Neck", targets: ["neck", ...spine("3513005")] },
    { id: "front-chest-r", label: "Right chest", targets: [...chest("3524005", "3524009"), ...lung("3522003", "3522005")] },
    { id: "front-chest-l", label: "Left chest", targets: [...chest("3524001", "3524009"), ...lung("3522001", "3522005")] },
    { id: "front-chestside-r", label: "Right side of chest", targets: chest("3524015") },
    { id: "front-chestside-l", label: "Left side of chest", targets: chest("3524013") },
    { id: "front-ruq", label: "Right upper abdomen", targets: abd("3510011", ABD_GENERAL) },
    { id: "front-luq", label: "Left upper abdomen", targets: abd("3510005", ABD_GENERAL) },
    { id: "front-rlq", label: "Right lower abdomen", targets: abd("3510009", ABD_GENERAL) },
    { id: "front-llq", label: "Left lower abdomen", targets: abd("3510003", ABD_GENERAL) },
    { id: "front-epigastric", label: "Upper middle abdomen", targets: abd("3510013", ABD_GENERAL) },
    { id: "front-periumbilical", label: "Around the navel", targets: abd("3510007", ABD_GENERAL) },
    { id: "front-pelvis", label: "Pelvis and groin", targets: ["pelvis"] },
    { id: "front-hip-r", label: "Right hip", targets: ext(LIMBS.right.hip) },
    { id: "front-hip-l", label: "Left hip", targets: ext(LIMBS.left.hip) },
    ...limbRegions("front", "right"),
    ...limbRegions("front", "left"),
  ].map((r) => ({ ...r, view: "front" })),
  ...[
    { id: "back-head", label: "Back of head", targets: ["head"] },
    { id: "back-neck-l", label: "Left back of neck", targets: [...spine("3513003", "3513005"), "neck"] },
    { id: "back-neck-m", label: "Back of neck (midline)", targets: [...spine("3513005"), "neck"] },
    { id: "back-neck-r", label: "Right back of neck", targets: [...spine("3513007", "3513005"), "neck"] },
    { id: "back-thoracic-l", label: "Left upper back", targets: [...spine("3513015", BACK_GENERAL), ...chest("3524011", "3524003"), ...lung("3522001", "3522005")] },
    { id: "back-thoracic-m", label: "Upper back (midline)", targets: spine("3513017", BACK_GENERAL) },
    { id: "back-thoracic-r", label: "Right upper back", targets: [...spine("3513019", BACK_GENERAL), ...chest("3524011", "3524007"), ...lung("3522003", "3522005")] },
    { id: "back-flank-l", label: "Left flank", targets: spine("3513029", BACK_GENERAL) },
    { id: "back-lumbar-l", label: "Left lower back", targets: spine("3513009", BACK_GENERAL) },
    { id: "back-lumbar-m", label: "Lower back (midline)", targets: spine("3513011", BACK_GENERAL) },
    { id: "back-lumbar-r", label: "Right lower back", targets: spine("3513013", BACK_GENERAL) },
    { id: "back-flank-r", label: "Right flank", targets: spine("3513031", BACK_GENERAL) },
    { id: "back-sacral-l", label: "Left buttock and sacrum", targets: [...spine("3513021"), ...ext(LIMBS.left.hip)] },
    { id: "back-sacral-m", label: "Sacrum (midline)", targets: spine("3513023") },
    { id: "back-sacral-r", label: "Right buttock and sacrum", targets: [...spine("3513025"), ...ext(LIMBS.right.hip)] },
    ...limbRegions("back", "right"),
    ...limbRegions("back", "left"),
  ].map((r) => ({ ...r, view: "back" })),
]);
const REGION_BY_ID = new Map(ANATOMY_REGIONS.map((r) => [r.id, r]));

export const anatomyRegion = (id) => REGION_BY_ID.get(id) || null;

/** The targets a region offers in its chooser (deprecated locations are only read, never offered). */
export function regionTargets(schema, regionId) {
  const targets = anatomyTargets(schema);
  return (anatomyRegion(regionId)?.targets || []).map((id) => targets.get(id)).filter((t) => t && !t.deprecated);
}

// ---------------------------------------------------------------------------------------------------------------
// Close-ups: a hand or foot drawn large, so each finger, the thumb and each toe can be tapped on its own.
// ---------------------------------------------------------------------------------------------------------------

/**
 * The close-up for a hand or foot region, or null for other regions:
 * { kind: "hand" | "foot", side: "right" | "left", surfaces: [{ id, label, targetId }] (palm or back of the hand; top
 * or sole of the foot), digits: [{ id, label, targetId }] (thumb to little finger; big toe to little toe),
 * surface: the surface the region's view shows (palm and top from the front, back of the hand and sole from behind) }.
 */
export function closeUpFor(regionId) {
  const m = /^(front|back)-(hand|foot)-([rl])$/.exec(regionId || "");
  if (!m) return null;
  const [, view, kind, s] = m;
  const side = s === "r" ? "right" : "left";
  const c = LIMBS[side];
  const t = (code) => targetId("extremity", code);
  if (kind === "hand") {
    return {
      kind, side,
      surface: view === "front" ? "palm" : "back",
      surfaces: [{ id: "palm", label: "Palm", targetId: t(c.palm) }, { id: "back", label: "Back of hand", targetId: t(c.backOfHand) }],
      digits: [
        { id: "thumb", label: "Thumb", targetId: t(c.thumb) },
        ...["Index", "Middle", "Ring", "Little"].map((label, i) => ({ id: label.toLowerCase(), label: `${label} finger`, targetId: t(c.fingers[i]) })),
      ],
    };
  }
  return {
    kind, side,
    surface: view === "front" ? "top" : "sole",
    surfaces: [{ id: "top", label: "Top of foot", targetId: t(c.topOfFoot) }, { id: "sole", label: "Sole", targetId: t(c.sole) }],
    digits: ["Big toe", "2nd toe", "3rd toe", "4th toe", "Little toe"].map((label, i) => ({ id: `toe${i + 1}`, label, targetId: t(c.toes[i]) })),
  };
}

export const PATIENT_SEX_EL = "ePatient.25";
const FEMALE = "9919001";

export const PATIENT_AGE_EL = "ePatient.15";
export const PATIENT_AGE_UNITS_EL = "ePatient.16";
// Age units (ePatient.16) → months.
const MONTHS_PER_UNIT = { 2516001: 1 / 30, 2516003: 1 / 720, 2516005: 1 / 43200, 2516007: 1, 2516009: 12 };

/** The patient's charted age in months, or null. */
function ageInMonths(schema, pcr) {
  const age = Number(getValue(schema, pcr, PATIENT_AGE_EL));
  const perUnit = MONTHS_PER_UNIT[String(getValue(schema, pcr, PATIENT_AGE_UNITS_EL) ?? "")];
  if (!Number.isFinite(age) || age < 0 || !perUnit || getValue(schema, pcr, PATIENT_AGE_EL) == null) return null;
  return age * perUnit;
}

/**
 * The figure to start on: an infant under 1 year, a child under 12, otherwise female when the patient's sex is
 * charted as Female and male otherwise. Crews can switch.
 */
export function defaultFigure(schema, pcr) {
  const months = ageInMonths(schema, pcr);
  if (months != null && months < 12) return "infant";
  if (months != null && months < 144) return "child";
  return String(getValue(schema, pcr, PATIENT_SEX_EL) ?? "") === FEMALE ? "female" : "male";
}

// ---------------------------------------------------------------------------------------------------------------
// Exams (eExam.AssessmentGroup rows)
// ---------------------------------------------------------------------------------------------------------------

/** The exams on the report: [{ index, label }]: "Exam 1", or "Exam 1 · 14:03" when its time is charted. */
export function anatomyExams(schema, pcr) {
  return groupRows(schema, pcr, ASSESSMENT_GROUP).map((row, index) => {
    const at = text(readLeaf(row?.[ASSESSMENT_TIME_EL]).value);
    const time = /T(\d{2}:\d{2})/.exec(at)?.[1];
    return { index, label: `Exam ${index + 1}${time ? ` · ${time}` : ""}` };
  });
}

/** The exam the diagram charts on by default: the latest one (0 when there is none yet; it is added on the first finding). */
export function defaultExam(schema, pcr) {
  return Math.max(groupRows(schema, pcr, ASSESSMENT_GROUP).length - 1, 0);
}

/** A chosen exam index kept in range (after a row is removed elsewhere). */
export function clampExam(schema, pcr, index) {
  const count = groupRows(schema, pcr, ASSESSMENT_GROUP).length;
  if (!count) return 0;
  return Number.isInteger(index) && index >= 0 && index < count ? index : count - 1;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading and charting findings
// ---------------------------------------------------------------------------------------------------------------

const asList = (raw) => (raw === undefined || raw === null ? [] : Array.isArray(raw) ? raw : [raw]);
const codesOf = (raw) => asList(raw).map((item) => text(readLeaf(item).value)).filter(Boolean);

const examAt = (exam) => ({ [ASSESSMENT_GROUP]: exam });

/** Row indexes (in the exam) of a location's rows. */
function locationRows(schema, pcr, target, exam) {
  return groupRows(schema, pcr, target.group, examAt(exam))
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => text(readLeaf(row?.[target.locationEl]).value) === target.locationCode);
}

/** The finding codes charted at a target in one exam (in charted order, without repeats). */
export function targetFindings(schema, pcr, exam, id) {
  const target = anatomyTargets(schema).get(id);
  if (!target) return [];
  if (!target.group) return [...new Set(codesOf(getLeaf(schema, pcr, target.findingEl, examAt(exam))))];
  return [...new Set(locationRows(schema, pcr, target, exam).flatMap(({ row }) => codesOf(row?.[target.findingEl])))];
}

/**
 * Every finding charted on the body in one exam: [{ key, targetId, target, code, label }], in drawing order of the
 * areas (head to toe as NEMSIS lists them). Rows with no location aren't on the body; they stay in the exam fields.
 */
export function anatomyFindings(schema, pcr, exam) {
  const targets = anatomyTargets(schema);
  const out = [];
  for (const target of targets.values()) {
    for (const code of targetFindings(schema, pcr, exam, target.id)) {
      const choice = target.choices.find((c) => c.code === code);
      const label = choice?.label ?? fieldInput(schema, target.findingEl).options?.find((o) => o.code === code)?.label ?? code;
      out.push({ key: `${target.id}|${code}`, targetId: target.id, target: target.label, code, label: label.replace(DEPRECATED, "").trim() });
    }
  }
  return out;
}

/** Region ids with at least one finding in the exam (for highlighting). */
export function chartedRegions(schema, pcr, exam) {
  const charted = new Set(anatomyFindings(schema, pcr, exam).map((f) => f.targetId));
  return new Set(ANATOMY_REGIONS.filter((r) => r.targets.some((t) => charted.has(t))).map((r) => r.id));
}

function requireTarget(schema, id) {
  const target = anatomyTargets(schema).get(id);
  if (!target) throw new Error(`pcrAnatomy: unknown body location ${id}`);
  return target;
}

/**
 * Is `code` a normal finding for the area: its whole-area normal, or a finding NEMSIS names "…Normal" (Pulse-Normal,
 * Breath Sounds-Normal). Anything else (a laceration, rales, deformity) is an abnormal finding.
 */
function isNormalFinding(schema, area, code) {
  if (code === area.normal) return true;
  const label = fieldInput(schema, area.findingEl).options?.find((o) => o.code === code)?.label ?? "";
  return /\bNormal\b/i.test(label);
}

/**
 * A finding list with `code` added. "Exam finding not present" (a pertinent negative) goes: there is a finding now.
 * So does the area's whole-area Normal (`normal`) when `code` is an abnormal finding: they can't both be true.
 */
function withCode(raw, code, normal) {
  const kept = asList(raw).filter((item) => readLeaf(item).value !== undefined && (!normal || text(readLeaf(item).value) !== normal));
  return codesOf(kept).includes(code) ? kept : [...kept, code];
}

/**
 * Charting an abnormal finding at a location replaces the whole-area Normal: in each exam (or only `exam`), when an
 * area has a located row with an abnormal finding, its whole-area normal finding is taken off the rows with no
 * location (All normal's rows; pcrAllNormal.js), and such a row left empty goes. Other findings on those rows stay.
 * Returns `pcr` itself when there is nothing to change. The editors run this on every Assessment change, so a hidden
 * whole-area Normal is never left next to an abnormal finding for the same area.
 */
export function reconcileAreaNormals(schema, pcr, exam = null) {
  let next = pcr ?? {};
  const exams = groupRows(schema, next, ASSESSMENT_GROUP).map((_, i) => i).filter((i) => exam === null || i === exam);
  for (const index of exams) {
    const at = examAt(index);
    for (const area of GROUPED_AREAS) {
      const rows = groupRows(schema, next, area.group, at);
      const located = (row) => Boolean(text(readLeaf(row?.[area.locationEl]).value));
      const abnormal = rows.some((row) => located(row) && codesOf(row?.[area.findingEl]).some((c) => !isNormalFinding(schema, area, c)));
      if (!abnormal) continue;
      // Last row first, so removing a row doesn't move the ones still to do.
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const row = rows[i];
        if (located(row) || !codesOf(row?.[area.findingEl]).includes(area.normal)) continue;
        const remaining = asList(row?.[area.findingEl]).filter((item) => text(readLeaf(item).value) !== area.normal);
        const others = Object.keys(row || {}).filter((k) => k !== area.locationEl && k !== area.findingEl);
        if (!remaining.length && !others.length) next = removeGroupRow(schema, next, area.group, i, at);
        else next = setLeaf(schema, next, area.findingEl, remaining, { ...at, [area.group]: i });
      }
    }
  }
  return next;
}

/**
 * Chart a finding at a body location in one exam. The exam is added when the report has none yet (exam must then
 * be 0, or the next index). Returns { pcr, exam }: the exam index used.
 */
export function addAnatomyFinding(schema, pcr, { exam = 0, targetId: id, code }) {
  const target = requireTarget(schema, id);
  const finding = text(code);
  if (!target.choices.some((c) => c.code === finding)) throw new Error(`pcrAnatomy: ${finding} isn't a finding for ${target.label}`);
  let next = pcr ?? {};
  let index = exam;
  const exams = groupRows(schema, next, ASSESSMENT_GROUP).length;
  if (!Number.isInteger(index) || index < 0 || index >= exams) {
    const added = addGroupRow(schema, next, ASSESSMENT_GROUP, {});
    next = added.pcr;
    index = added.index;
  }
  const at = examAt(index);
  const area = AREA_BY_ID.get(target.area);
  const abnormal = !isNormalFinding(schema, area, finding);
  if (!target.group) {
    const list = withCode(getLeaf(schema, next, target.findingEl, at), finding, abnormal ? area.normal : null);
    return { pcr: setLeaf(schema, next, target.findingEl, list, at), exam: index };
  }
  const existing = locationRows(schema, next, target, index)[0];
  if (existing) {
    const rowAt = { ...at, [target.group]: existing.index };
    next = setLeaf(schema, next, target.findingEl, withCode(existing.row?.[target.findingEl], finding, abnormal ? area.normal : null), rowAt);
  } else {
    next = addGroupRow(schema, next, target.group, { [target.locationEl]: target.locationCode, [target.findingEl]: [finding] }, at).pcr;
  }
  return { pcr: reconcileAreaNormals(schema, next, index), exam: index };
}

const isEmptyRow = (row) => !row || Object.keys(row).length === 0;

/**
 * Remove a finding from a body location in one exam. A location row left with nothing but its location is removed,
 * and so is an exam left completely empty. Returns the new PCR.
 */
export function removeAnatomyFinding(schema, pcr, { exam = 0, targetId: id, code }) {
  const target = requireTarget(schema, id);
  const finding = text(code);
  const at = examAt(exam);
  const drop = (raw) => asList(raw).filter((item) => text(readLeaf(item).value) !== finding);
  let next = pcr ?? {};
  if (!groupRows(schema, next, ASSESSMENT_GROUP)[exam]) return next;
  if (!target.group) {
    next = setLeaf(schema, next, target.findingEl, drop(getLeaf(schema, next, target.findingEl, at)), at);
  } else {
    // Last row first, so removing a row doesn't move the ones still to do.
    for (const { row, index } of locationRows(schema, next, target, exam).reverse()) {
      const remaining = drop(row?.[target.findingEl]);
      const others = Object.keys(row || {}).filter((k) => k !== target.locationEl && k !== target.findingEl);
      if (!remaining.length && !others.length) next = removeGroupRow(schema, next, target.group, index, at);
      else next = setLeaf(schema, next, target.findingEl, remaining, { ...at, [target.group]: index });
    }
  }
  if (isEmptyRow(groupRows(schema, next, ASSESSMENT_GROUP)[exam])) {
    next = removeGroupRow(schema, next, ASSESSMENT_GROUP, exam);
    // An exam section left with nothing in it goes too, as if it had never been charted.
    if (next.eExam && !Object.keys(next.eExam).length) {
      next = { ...next };
      delete next.eExam;
    }
  }
  return next;
}

/**
 * Make a location's findings in one exam exactly `codes` (a multi-select dropdown's value): new ones are added after
 * the ones already charted, missing ones removed. Returns { pcr, exam }.
 */
export function setTargetFindings(schema, pcr, { exam = 0, targetId: id, codes = [] }) {
  const wanted = [...new Set(codes.map(text).filter(Boolean))];
  const current = targetFindings(schema, pcr, exam, id);
  let next = pcr ?? {};
  let index = exam;
  for (const code of wanted.filter((c) => !current.includes(c))) ({ pcr: next, exam: index } = addAnatomyFinding(schema, next, { exam: index, targetId: id, code }));
  for (const code of current.filter((c) => !wanted.includes(c))) next = removeAnatomyFinding(schema, next, { exam: index, targetId: id, code });
  return { pcr: next, exam: index };
}

export { AREA_BY_ID as ANATOMY_AREAS };
