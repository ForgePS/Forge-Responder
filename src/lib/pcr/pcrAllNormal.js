/**
 * "All normal" on the Assessment step of a patient care report (pure; unit tested).
 *
 * One click charts the NEMSIS "Normal" finding for every body area of one exam (eExam.AssessmentGroup row) that the
 * crew hasn't charted yet. It only ever fills blanks:
 *   - a list on the exam row (skin, head, face, neck, heart, pelvis, mental status, neuro) is filled when it has no
 *     value and no pertinent negative;
 *   - an area kept in location rows (chest, abdomen, back and spine, extremities, eyes, lungs) gets one row with the
 *     normal finding and no location (location is optional in NEMSIS; no location means the whole area) when the exam
 *     has no row for that area at all. An area with anything in it, such as an injury picked on the body diagram, is
 *     left alone: "normal" next to a charted injury would contradict it.
 *
 * The values written are ordinary field values, the same as picking "Normal" by hand, so each one can be changed or
 * removed on its own afterwards. On the body diagram, head, face, neck and pelvis show Normal (the diagram charts
 * those same lists); the whole-area rows have no location, so they aren't drawn on a part of the body. Charting an
 * abnormal finding for an area later (on the diagram or in the exam fields) takes that area's Normal off
 * (pcrAnatomy.js addAnatomyFinding, reconcileAreaNormals), so Normal never stays next to an injury.
 *
 * undoAllNormal takes back what one click added, value by value, but only values still exactly as written: anything
 * the crew has changed since stays.
 */
import { readLeaf } from "../nemsis/schema.js";
import { addGroupRow, getLeaf, groupRows, nemsisDateTime, removeGroupRow, setLeaf } from "../nemsis/pcrModel.js";
import { ASSESSMENT_GROUP, ASSESSMENT_TIME_EL } from "./pcrAnatomy.js";

/**
 * The normal finding for each part of the exam (NEMSIS 3.5.1 code lists). Most lists have a "Normal" code; the eye
 * list has none, so it uses PERRL (pupils equal, round, reactive to light); mental status and neuro use "Normal
 * Baseline for Patient".
 */
export const NORMAL_FINDINGS = Object.freeze([
  { id: "skin", label: "Skin", el: "eExam.04", code: "3504021" },
  { id: "head", label: "Head", el: "eExam.05", code: "3505033" },
  { id: "face", label: "Face", el: "eExam.06", code: "3506035" },
  { id: "eye", label: "Eyes", el: "eExam.18", code: "3518047", group: "eExam.EyeGroup" },
  { id: "neck", label: "Neck", el: "eExam.07", code: "3507029" },
  { id: "chest", label: "Chest", el: "eExam.25", code: "3525029", group: "eExam.ChestGroup" },
  { id: "lung", label: "Lungs", el: "eExam.23", code: "3523013", group: "eExam.LungGroup" },
  { id: "heart", label: "Heart", el: "eExam.09", code: "3509009" },
  { id: "abdomen", label: "Abdomen", el: "eExam.11", code: "3511037", group: "eExam.AbdomenGroup" },
  { id: "pelvis", label: "Pelvis/genitourinary", el: "eExam.12", code: "3512037" },
  { id: "spine", label: "Back and spine", el: "eExam.14", code: "3514027", group: "eExam.SpineGroup" },
  { id: "extremity", label: "Extremities", el: "eExam.16", code: "3516049", group: "eExam.ExtremityGroup" },
  { id: "mental", label: "Mental status", el: "eExam.19", code: "3519007" },
  { id: "neuro", label: "Neurological", el: "eExam.20", code: "3520021" },
]);

const examAt = (exam) => ({ [ASSESSMENT_GROUP]: exam });
const asList = (raw) => (raw === undefined || raw === null ? [] : Array.isArray(raw) ? raw : [raw]);
const blank = (raw) => asList(raw).every((item) => {
  const leaf = readLeaf(item);
  return leaf.value === undefined && !leaf.NV && !leaf.PN;
});
/** A stored list that is exactly the one code (as All normal writes it). */
const isOnly = (raw, code) => {
  const list = asList(raw);
  return list.length === 1 && typeof list[0] !== "object" && String(list[0]) === code;
};

/**
 * Whether the department's form lets this finding be charted: the field isn't hidden and, when the department limits
 * the list (Form settings → options), the normal code is on it.
 */
function allowed(form, item) {
  const cfg = form?.fields?.[item.el];
  if (!cfg) return true;
  if (cfg.hidden) return false;
  return !cfg.options?.length || cfg.options.includes(item.code);
}

/** Is this part of the exam still blank (nothing charted, not even a pertinent negative)? */
function isBlank(schema, pcr, exam, item) {
  const at = examAt(exam);
  if (!item.group) return blank(getLeaf(schema, pcr, item.el, at));
  return groupRows(schema, pcr, item.group, at).length === 0;
}

/** The parts of an exam All normal would fill now (for the button's label and tests). */
export function blankNormalFindings(schema, pcr, { exam = 0, form } = {}) {
  const exists = Number.isInteger(exam) && exam >= 0 && exam < groupRows(schema, pcr, ASSESSMENT_GROUP).length;
  return NORMAL_FINDINGS.filter((item) => allowed(form, item) && (!exists || isBlank(schema, pcr, exam, item)));
}

/**
 * Chart "Normal" for every blank part of one exam. When the report has no exam yet (or `exam` is past the last one),
 * an exam is added with its date/time (eExam.03) set to `now`.
 * @returns {{ pcr: object, exam: number, filled: {id, el, code, group?}[], addedExam: string|null }}
 *   filled: what was charted (empty when nothing was blank: then pcr is the input itself); addedExam: the time
 *   written on a new exam, or null.
 */
export function fillAllNormal(schema, pcr, { exam = 0, form, now = new Date() } = {}) {
  const todo = blankNormalFindings(schema, pcr ?? {}, { exam, form });
  if (!todo.length) return { pcr, exam, filled: [], addedExam: null };
  let next = pcr ?? {};
  let index = exam;
  let addedExam = null;
  if (!Number.isInteger(index) || index < 0 || index >= groupRows(schema, next, ASSESSMENT_GROUP).length) {
    addedExam = nemsisDateTime(now);
    const added = addGroupRow(schema, next, ASSESSMENT_GROUP, { [ASSESSMENT_TIME_EL]: addedExam });
    next = added.pcr;
    index = added.index;
  }
  const at = examAt(index);
  for (const item of todo) {
    next = item.group
      ? addGroupRow(schema, next, item.group, { [item.el]: [item.code] }, at).pcr
      : setLeaf(schema, next, item.el, [item.code], at);
  }
  return { pcr: next, exam: index, filled: todo.map(({ id, el, code, group }) => ({ id, el, code, ...(group ? { group } : {}) })), addedExam };
}

/**
 * Take back one All normal click (the result of fillAllNormal). Only values still exactly as it wrote them are
 * removed; a finding the crew has changed since stays. A new exam it added goes too when nothing else is left in it.
 */
export function undoAllNormal(schema, pcr, { exam, filled = [], addedExam = null }) {
  let next = pcr ?? {};
  const at = examAt(exam);
  if (!groupRows(schema, next, ASSESSMENT_GROUP)[exam]) return next;
  for (const item of filled) {
    if (!item.group) {
      if (isOnly(getLeaf(schema, next, item.el, at), item.code)) next = setLeaf(schema, next, item.el, undefined, at);
      continue;
    }
    const rows = groupRows(schema, next, item.group, at);
    const index = rows.findIndex((row) => row && Object.keys(row).length === 1 && isOnly(row[item.el], item.code));
    if (index >= 0) next = removeGroupRow(schema, next, item.group, index, at);
  }
  const row = groupRows(schema, next, ASSESSMENT_GROUP)[exam] || {};
  const keys = Object.keys(row);
  const untouchedNewExam = addedExam && keys.length === 1 && readLeaf(row[ASSESSMENT_TIME_EL]).value === addedExam;
  if (untouchedNewExam || !keys.length) {
    next = removeGroupRow(schema, next, ASSESSMENT_GROUP, exam);
    if (next.eExam && !Object.keys(next.eExam).length) {
      next = { ...next };
      delete next.eExam;
    }
  }
  return next;
}
