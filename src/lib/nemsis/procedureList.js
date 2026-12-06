/**
 * The NEMSIS defined list for eProcedures.03 (Procedure): SNOMED CT procedure codes, with the list's own names and
 * categories. Source: nemsis.org/media/nemsis_v3/master/DefinedLists/Procedure/Procedure.json (dated 2025-01-14,
 * NEMSIS 3.5.1). The NEMSIS data files the app bundles (src/data/nemsis) carry no SNOMED names, so this is the list
 * departments pick their common procedures from (pcr/commonProcedures.js) and the names crews see next to a code.
 */

export const PROCEDURE_EL = "eProcedures.03";
export const PROCEDURE_GROUP = "eProcedures.ProcedureGroup";

/** [code, name, category] */
const ROWS = [
  ["18629005", "Administration of drug or medicament", "Administration (drug, fluid, gas)"],
  ["386358000", "Administration of drug or medicament via intravenous route", "Administration (drug, fluid, gas)"],
  ["431393006", "Administration of intravenous fluid bolus", "Administration (drug, fluid, gas)"],
  ["103744005", "Administration of intravenous fluids", "Administration (drug, fluid, gas)"],
  ["56251003", "Nebulizer therapy", "Administration (drug, fluid, gas)"],
  ["57485005", "Oxygen therapy", "Administration (drug, fluid, gas)"],
  ["371907003", "Oxygen administration by nasal cannula", "Administration (drug, fluid, gas)"],
  ["371908008", "Oxygen administration by mask", "Administration (drug, fluid, gas)"],
  ["116859006", "Transfusion of blood product", "Administration (drug, fluid, gas)"],
  ["230040009", "Airway suction technique", "Airway, basic"],
  ["425447009", "Bag valve mask ventilation", "Airway, basic"],
  ["243140006", "Lung inflation by intermittent compression of reservoir bag", "Airway, basic"],
  ["284029005", "Respired carbon dioxide monitoring", "Airway, basic"],
  ["23690002", "Abdominal thrust", "Airway, basic"],
  ["182692007", "Nasopharyngeal airway insertion", "Airway, basic"],
  ["7443007", "Insertion of oropharyngeal airway", "Airway, basic"],
  ["232664002", "Manual establishment of airway", "Airway, basic"],
  ["243142003", "Dual pressure spontaneous ventilation support", "Airway, advanced"],
  ["47545007", "Continuous positive airway pressure ventilation treatment", "Airway, advanced"],
  ["225718003", "Checking position of endotracheal tube", "Airway, advanced"],
  ["425543005", "Digital respired carbon dioxide monitoring", "Airway, advanced"],
  ["429705000", "Insertion of esophageal tracheal combitube", "Airway, advanced"],
  ["427753009", "Insertion of esophageal tracheal double lumen supraglottic airway", "Airway, advanced"],
  ["424979004", "Laryngeal mask airway insertion", "Airway, advanced"],
  ["232674004", "Orotracheal intubation", "Airway, advanced"],
  ["450601000124103", "Orotracheal intubation using bougie device", "Airway, advanced"],
  ["241689008", "Rapid sequence induction", "Airway, advanced"],
  ["450611000124100", "Insertion of single lumen supraglottic airway device", "Airway, advanced"],
  ["45851008", "Positive end expiratory pressure ventilation therapy, initiation and management", "Airway, advanced"],
  ["385857005", "Ventilator care and adjustment", "Airway, advanced"],
  ["408994004", "Adult care assessment", "Assessment"],
  ["422618004", "Continuous physical assessment", "Assessment"],
  ["315639002", "Initial patient assessment", "Assessment"],
  ["225398001", "Neurological assessment", "Assessment"],
  ["423850004", "Pediatric continuous physical assessment", "Assessment"],
  ["386053000", "Evaluation procedure", "Assessment"],
  ["270352002", "Medical examinations/reports", "Assessment"],
  ["171397002", "Medical examination for suspected condition", "Assessment"],
  ["182777000", "Monitoring of patient", "Assessment"],
  ["23852006", "Cardiac monitoring", "Assessment, cardiac"],
  ["268400002", "12 lead electrocardiogram", "Assessment, cardiac"],
  ["428803005", "3 lead electrocardiographic monitoring", "Assessment, cardiac"],
  ["29303009", "Electrocardiographic procedure", "Assessment, cardiac"],
  ["46825001", "Electrocardiographic monitoring", "Assessment, cardiac"],
  ["250980009", "Cardioversion", "Cardiac"],
  ["429283006", "Mechanically assisted chest compression", "Cardiac"],
  ["89666000", "Cardiopulmonary resuscitation", "Cardiac"],
  ["450661000124102", "Defibrillation using automated external cardiac defibrillator", "Cardiac"],
  ["426220008", "External ventricular defibrillation", "Cardiac"],
  ["386237008", "Circulatory care: mechanical assist device", "Cardiac"],
  ["18590009", "Cardiac pacing", "Cardiac"],
  ["128968000", "Vagal stimulation physiologic challenge", "Cardiac"],
  ["228621007", "Provision of environmental control system", "Environmental"],
  ["431774007", "Active external cooling of subject", "Environmental"],
  ["431949004", "Active external warming of subject", "Environmental"],
  ["87750000", "Insertion of nasogastric tube", "Gastrointestinal"],
  ["235425002", "Insertion of orogastric tube", "Gastrointestinal"],
  ["33747003", "Glucose measurement, blood", "Glycemic management"],
  ["386328006", "Hypoglycemia management", "Glycemic management"],
  ["49689007", "Application of cervical collar", "Immobilization"],
  ["707794004", "Immobilization using extrication splint", "Immobilization"],
  ["450591000124106", "Immobilization using long board", "Immobilization"],
  ["182556001", "Pelvic sling", "Immobilization"],
  ["79321009", "Application of splint", "Immobilization"],
  ["302488007", "Application of traction using a traction device", "Immobilization"],
  ["78086002", "Holding patient", "Other"],
  ["409582008", "Isolation precautions", "Other"],
  ["182705007", "Tension pneumothorax relief", "Other"],
  ["22633006", "Vaginal delivery, medical personnel present", "Other"],
  ["423184003", "Adult pain assessment", "Pain"],
  ["423401003", "Pediatric pain assessment", "Pain"],
  ["225399009", "Pain assessment", "Pain"],
  ["278414003", "Pain management", "Pain"],
  ["58715004", "Moving a patient to a stretcher", "Patient positioning"],
  ["56469005", "Moving a patient", "Patient positioning"],
  ["225287004", "Procedures relating to positioning and support", "Patient positioning"],
  ["386423001", "Physical restraint", "Patient positioning"],
  ["398041008", "Cervical spine immobilization", "Spinal procedures"],
  ["449199004", "Manual inline stabilization of cervical spine", "Spinal procedures"],
  ["426498007", "Stabilization of spine", "Spinal procedures"],
  ["445828009", "Assessment using functional capacity evaluation", "Spinal procedures"],
  ["284405008", "Examination of cervical spine", "Spinal procedures"],
  ["284394000", "Examination of spine", "Spinal procedures"],
  ["304562007", "Informing doctor", "Transfer of care"],
  ["429202003", "Transfer of care to hospital", "Transfer of care"],
  ["308292007", "Transfer of care", "Transfer of care"],
  ["392247006", "Insertion of catheter into artery", "Vascular access"],
  ["226005007", "Care of central line", "Vascular access"],
  ["425074000", "Conversion of intravenous infusion to saline lock", "Vascular access"],
  ["430824005", "Intraosseous cannulation", "Vascular access"],
  ["392230005", "Catheterization of vein", "Vascular access"],
  ["353008", "Intravenous/irrigation monitoring", "Vascular access"],
  ["424287005", "Removal of peripheral intravenous catheter", "Vascular access"],
  ["396540005", "Phlebotomy", "Vascular access"],
  ["405427009", "Catheterization of external jugular vein", "Vascular access"],
  ["46973005", "Blood pressure taking", "Vital signs"],
  ["248753002", "Capillary refill", "Vital signs"],
  ["68664003", "Glasgow coma testing and evaluation", "Vital signs"],
  ["65653002", "Pulse taking", "Vital signs"],
  ["252465000", "Pulse oximetry", "Vital signs"],
  ["408867002", "Taking respiratory rate", "Vital signs"],
  ["56342008", "Temperature taking", "Vital signs"],
  ["61746007", "Taking patient vital signs", "Vital signs"],
  ["425058005", "Taking orthostatic vital signs", "Vital signs"],
  ["447686008", "Application of pressure to wound", "Wound care"],
  ["182555002", "Application of bandage", "Wound care"],
  ["373675000", "Application of pressure bandage", "Wound care"],
  ["133901003", "Burn care", "Wound care"],
  ["182531007", "Dressing of wound", "Wound care"],
  ["22206003", "Application of dressing, occlusive plastic", "Wound care"],
  ["26906007", "Application of dressing, pressure", "Wound care"],
  ["372045002", "Application of chemical hemostatic agents", "Wound care"],
  ["225116006", "Irrigation of wound", "Wound care"],
  ["20655006", "Application of tourniquet", "Wound care"],
  ["225358003", "Wound care", "Wound care"],
];

/** Every procedure on the NEMSIS list: [{ code, label, category }], in the list's order. */
export const NEMSIS_PROCEDURES = Object.freeze(ROWS.map(([code, label, category]) => Object.freeze({ code, label, category })));

const BY_CODE = new Map(NEMSIS_PROCEDURES.map((p) => [p.code, p]));

/** The NEMSIS list entry for a code, or null. */
export const nemsisProcedure = (code) => BY_CODE.get(String(code ?? "").trim()) ?? null;

/** A procedure's name ("SNOMED 123456" for a code that isn't on the list, "" for no code). */
export function procedureLabel(code) {
  const c = String(code ?? "").trim();
  if (!c) return "";
  return BY_CODE.get(c)?.label ?? `SNOMED ${c}`;
}

/** NEMSIS procedures whose name, category or code contains every word of `query` (all of them for a blank query). */
export function searchProcedures(query, list = NEMSIS_PROCEDURES) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...list];
  return list.filter((p) => {
    const text = `${p.label} ${p.category} ${p.code}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
