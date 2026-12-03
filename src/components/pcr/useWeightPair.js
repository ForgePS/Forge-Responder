/**
 * Paired kilogram / pound inputs for the patient's weight (eExam.01, stored in kilograms). Typing kilograms stores
 * them as typed; typing pounds stores the kilograms (one decimal place, as NEMSIS allows). The pounds stay as typed
 * while the stored kilograms are the ones they produced, so 150 lb doesn't turn into 149.9 lb under the cursor.
 */
import { useState } from "react";
import { kgFromLb, lbFromKg } from "../../lib/nemsis/weight.js";

export function useWeightPair(storedKg, writeKg) {
  const [lbDraft, setLbDraft] = useState(null);
  const kg = storedKg === undefined || storedKg === null ? "" : String(storedKg);
  const lb = lbDraft && lbDraft.kg === kg ? lbDraft.text : lbFromKg(kg);
  return {
    kg,
    lb,
    onKg: (text) => {
      setLbDraft(null);
      writeKg(String(text ?? "").trim());
    },
    onLb: (text) => {
      const next = kgFromLb(text);
      setLbDraft({ text, kg: next });
      writeKg(next);
    },
  };
}
