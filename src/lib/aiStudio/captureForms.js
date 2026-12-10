/**
 * The review form for each captured document kind: which fields, labels and inputs. The
 * fields match functions/lib/parity/aiStudio/capture.js FIELD_SCHEMAS.
 */
import { TRAINING_DISCIPLINES } from "./captureFiling.js";

export const CAPTURE_FORMS = {
  training_signin: {
    fields: [
      { key: "topic", label: "Topic or course", type: "text", wide: true },
      { key: "date", label: "Date", type: "date" },
      { key: "location", label: "Location", type: "text" },
      { key: "startTime", label: "Start time", type: "time" },
      { key: "endTime", label: "End time", type: "time" },
      { key: "durationHours", label: "Hours (if written)", type: "number" },
      { key: "discipline", label: "Discipline", type: "select", options: TRAINING_DISCIPLINES },
      { key: "notes", label: "Notes", type: "textarea", wide: true },
    ],
    lists: [
      { key: "instructors", label: "Instructors", strings: true },
      { key: "attendees", label: "Attendees", columns: [
        { key: "name", label: "Name", type: "text" },
        { key: "idNumber", label: "ID / badge", type: "text" },
        { key: "signed", label: "Signed", type: "checkbox" },
      ] },
    ],
  },
  certification_card: {
    fields: [
      { key: "holderName", label: "Holder (as printed)", type: "text" },
      { key: "certificationType", label: "Certification", type: "text" },
      { key: "category", label: "Category", type: "select", options: ["Fire", "EMS", "Other"] },
      { key: "issuingAgency", label: "Issued by", type: "text" },
      { key: "certificationNumber", label: "Number", type: "text" },
      { key: "issueDate", label: "Issued", type: "date" },
      { key: "expirationDate", label: "Expires", type: "date" },
    ],
    lists: [],
  },
  inspection_form: {
    fields: [
      { key: "occupancyName", label: "Occupancy", type: "text" },
      { key: "address", label: "Address", type: "text" },
      { key: "inspectionDate", label: "Date", type: "date" },
      { key: "inspectionType", label: "Inspection type", type: "text" },
      { key: "inspectorName", label: "Inspector", type: "text" },
      { key: "result", label: "Result", type: "text" },
      { key: "notes", label: "Notes", type: "textarea", wide: true },
    ],
    lists: [
      { key: "violations", label: "Violations", columns: [
        { key: "code", label: "Code", type: "text" },
        { key: "description", label: "Violation", type: "text" },
        { key: "correctBy", label: "Correct by", type: "date" },
      ] },
    ],
  },
  apparatus_check: {
    fields: [
      { key: "unit", label: "Unit", type: "text" },
      { key: "date", label: "Date", type: "date" },
      { key: "checkedBy", label: "Checked by", type: "text" },
      { key: "mileage", label: "Mileage", type: "number" },
      { key: "engineHours", label: "Engine hours", type: "number" },
      { key: "fuelLevel", label: "Fuel", type: "text" },
      { key: "notes", label: "Notes", type: "textarea", wide: true },
    ],
    lists: [
      { key: "items", label: "Checklist", columns: [
        { key: "item", label: "Item", type: "text" },
        { key: "result", label: "Result", type: "select", options: ["", "ok", "deficient", "missing", "na"] },
        { key: "note", label: "Note", type: "text" },
      ] },
    ],
  },
  receipt: {
    fields: [
      { key: "vendor", label: "Vendor", type: "text" },
      { key: "date", label: "Date", type: "date" },
      { key: "total", label: "Total", type: "number" },
      { key: "tax", label: "Tax", type: "number" },
      { key: "paymentMethod", label: "Paid with", type: "text" },
      { key: "purpose", label: "Purpose", type: "text" },
    ],
    lists: [
      { key: "lineItems", label: "Items", columns: [
        { key: "description", label: "Item", type: "text" },
        { key: "amount", label: "Amount", type: "number" },
      ] },
    ],
  },
  hydrant_test: {
    fields: [
      { key: "recordType", label: "Record", type: "select", options: ["flow", "inspection"], optionLabels: { flow: "Flow test", inspection: "Inspection" } },
      { key: "hydrantId", label: "Hydrant", type: "text" },
      { key: "date", label: "Date", type: "date" },
      { key: "time", label: "Time", type: "time" },
      { key: "testedBy", label: "Tested by", type: "text" },
      { key: "status", label: "Status", type: "text" },
      { key: "dischargeSize", label: "Outlet (in)", type: "number" },
      { key: "staticPsi", label: "Static psi", type: "number" },
      { key: "residualPsi", label: "Residual psi", type: "number" },
      { key: "pitotPsi", label: "Pitot psi", type: "number" },
      { key: "flowGpm", label: "Flow GPM", type: "number" },
      { key: "repairNeeded", label: "Repair needed", type: "select", options: ["no", "yes"], optionLabels: { no: "No", yes: "Yes" } },
      { key: "notes", label: "Notes", type: "textarea", wide: true },
    ],
    lists: [],
  },
  other: {
    fields: [
      { key: "title", label: "What it is", type: "text", wide: true },
      { key: "summary", label: "Summary", type: "textarea", wide: true },
    ],
    lists: [],
  },
};

/** An empty row for a list column set. */
export function blankRow(list) {
  return Object.fromEntries(list.columns.map((c) => [c.key, c.type === "checkbox" ? false : ""]));
}

/** Empty fields for a kind (when a person changes the kind before re-reading). */
export function blankFields(docType) {
  const form = CAPTURE_FORMS[docType] || CAPTURE_FORMS.other;
  return {
    ...Object.fromEntries(form.fields.map((f) => [f.key, ""])),
    ...Object.fromEntries(form.lists.map((l) => [l.key, []])),
  };
}
