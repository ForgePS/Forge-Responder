/**
 * The "All normal" button of the Assessment step, shared by the RMS editor and FORGE FIELD (the logic is
 * src/lib/pcr/pcrAllNormal.js). Keeps the last click so it can be undone; undo only takes back values still as the
 * click wrote them.
 */
import { useState } from "react";
import { blankNormalFindings, fillAllNormal, undoAllNormal } from "../../lib/pcr/pcrAllNormal.js";

/**
 * @param {{ schema, pcr, setPcr, exam: number, form?: object, onExam?: (index: number) => void }} args
 * @returns {{ blanks: object[], fill: () => void, undo: () => void, dismiss: () => void, last: object|null }}
 *   last: { exam, filled, addedExam, labels } after a click, until it is undone or dismissed.
 */
export default function useAllNormal({ schema, pcr, setPcr, exam, form, onExam }) {
  const [last, setLast] = useState(null);
  const blanks = blankNormalFindings(schema, pcr, { exam, form });

  const fill = () => {
    const now = new Date();
    const result = fillAllNormal(schema, pcr, { exam, form, now });
    if (!result.filled.length) return;
    setPcr((current) => fillAllNormal(schema, current, { exam, form, now }).pcr);
    setLast({ ...result, pcr: undefined, labels: blanks.map((b) => b.label) });
    onExam?.(result.exam);
  };
  const undo = () => {
    if (!last) return;
    const { exam: index, filled, addedExam } = last;
    setPcr((current) => undoAllNormal(schema, current, { exam: index, filled, addedExam }));
    setLast(null);
  };
  // A different exam picked: the note no longer matches what is on screen.
  const shown = last && last.exam === exam ? last : null;
  return { blanks, fill, undo, dismiss: () => setLast(null), last: shown };
}
