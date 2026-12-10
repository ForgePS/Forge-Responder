/**
 * Turning a reviewed capture into the target module's own record shape (pure; unit tested in
 * tests/unit/aiStudioBrowser.test.mjs). The page then saves it through that module's writer:
 *  - training sign-in sheet -> saveRecordDraft (src/lib/training/trainingService.js), as a draft
 *  - hydrant test form      -> normalizeActivityRow + importHydrantActivityToTenant
 *                              (src/lib/hydrantActivityImport.js)
 * Certification cards are filed on the server; other kinds stay as filed captures.
 */

export const DOC_TYPE_LABELS = {
  training_signin: "Training sign-in sheet",
  certification_card: "Certification card",
  inspection_form: "Inspection form",
  apparatus_check: "Apparatus check sheet",
  receipt: "Receipt",
  hydrant_test: "Hydrant test form",
  other: "Other document",
};

/** Where each kind is filed, in words for the review screen. */
export const FILE_TARGET_TEXT = {
  training_signin: "Creates a draft training record in Training. The officer checks attendance and submits it there.",
  certification_card: "Adds the certification to Certifications.",
  hydrant_test: "Records the flow test or inspection on the hydrant in Hydrants.",
  inspection_form: "Keeps it as a filed document here (inspections are created from an occupancy in Inspections).",
  apparatus_check: "Keeps it as a filed document here (apparatus checks are done in Fleet with the unit's checklist).",
  receipt: "Keeps it as a filed document here.",
  other: "Keeps it as a filed document here.",
};

export const TRAINING_DISCIPLINES = ["Fire", "EMS", "HazMat", "Rescue", "Driver/Operator", "Officer Development", "Instructor", "Health & Safety", "Prevention", "Other"];

const norm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

function personName(p = {}) {
  return p.name || [p.firstName, p.lastName].filter(Boolean).join(" ");
}

/** "Smith, John A." -> "john a smith"; "J. Smith" stays "j smith". */
function canonical(name) {
  const raw = String(name || "").trim();
  const flipped = raw.includes(",") ? `${raw.split(",").slice(1).join(" ")} ${raw.split(",")[0]}` : raw;
  return norm(flipped);
}

/**
 * The roster member a written name (or ID number) refers to, or null. Exact ID first, then
 * full name, then first initial + last name when that is unique.
 */
export function matchPerson({ name = "", idNumber = "" } = {}, personnel = []) {
  const people = (Array.isArray(personnel) ? personnel : []).filter((p) => p && !p.deletedAt);
  const id = norm(idNumber);
  if (id) {
    const byId = people.find((p) => [p.employeeId, p.badgeNumber, p.employeeNumber].some((v) => v && norm(v) === id));
    if (byId) return byId;
  }
  const wanted = canonical(name);
  if (!wanted) return null;
  const exact = people.filter((p) => canonical(personName(p)) === wanted);
  if (exact.length === 1) return exact[0];
  const parts = wanted.split(" ");
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1];
  const initial = parts[0][0];
  const loose = people.filter((p) => {
    const pp = canonical(personName(p)).split(" ");
    return pp.length >= 2 && pp[pp.length - 1] === last && pp[0][0] === initial;
  });
  return loose.length === 1 ? loose[0] : null;
}

/**
 * Attendees matched to the roster: [{ attendee, person|null }] so the review screen can show
 * who will be credited and let the officer fix a match.
 */
export function matchAttendees(attendees = [], personnel = []) {
  return attendees.map((attendee) => ({ attendee, person: matchPerson(attendee, personnel) }));
}

/**
 * A draft training record (the Training module's shape) from a reviewed sign-in sheet.
 * Matched members are listed as participants (present when they signed, unmarked otherwise,
 * so the officer confirms); unmatched names are added as external attendees.
 * `matches`: output of matchAttendees, possibly corrected by the reviewer.
 */
export function trainingRecordFromCapture(fields, matches, { captureId, personnel = [], idFor = (i) => `EXT-${captureId}-${i + 1}` } = {}) {
  const participants = [];
  const seen = new Set();
  matches.forEach(({ attendee, person }, i) => {
    const attendance = attendee.signed ? "present" : "";
    if (person) {
      const personId = String(person.id);
      if (seen.has(personId)) return;
      seen.add(personId);
      participants.push({ personId, name: personName(person), rank: person.rank || "", attendance, creditedHours: "" });
    } else if (attendee.name) {
      participants.push({ personId: idFor(i), name: attendee.name, agency: "", external: true, attendance, creditedHours: "" });
    }
  });
  const instructors = (fields.instructors || []).map((name) => {
    const person = matchPerson({ name }, personnel);
    return person ? { personId: String(person.id), name: personName(person) } : { personId: "", name };
  });
  return {
    title: fields.topic,
    description: "",
    discipline: fields.discipline || "Other",
    type: "Company drill",
    date: fields.date,
    startTime: fields.startTime || "",
    endTime: fields.endTime || "",
    breakMinutes: 0,
    durationHours: fields.durationHours === "" ? "" : Number(fields.durationHours),
    location: fields.location || "",
    participants,
    instructors,
    objectives: "",
    skillsPerformed: "",
    standardsRef: "",
    notes: [fields.notes, `Entered from a scanned sign-in sheet (document capture ${captureId}).`].filter(Boolean).join("\n"),
    evidence: [],
    source: { kind: "documentCapture", captureId },
  };
}

/** The row the Hydrant module's activity import reads (normalizeActivityRow). */
export function hydrantActivityRow(fields) {
  return {
    record_type: fields.recordType === "flow" ? "Flow Test" : "Inspection",
    hydrant_id: fields.hydrantId,
    date: fields.date,
    time: fields.time || "",
    tested_by: fields.testedBy || "",
    status: fields.status || "",
    discharge_size: fields.dischargeSize || "",
    pitot_psi: fields.pitotPsi || "",
    static_psi: fields.staticPsi || "",
    residual_psi: fields.residualPsi || "",
    flow_gpm: fields.flowGpm || "",
    notes: [fields.notes, "Entered from a scanned hydrant form (document capture)."].filter(Boolean).join(" "),
    repair_needed: fields.repairNeeded === "yes" ? "Yes" : "No",
  };
}

/** Same checks as the server (functions/lib/parity/aiStudio/capture.js filingProblems), for instant feedback. */
export function filingProblems(docType, f = {}) {
  const iso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
  const p = [];
  if (docType === "training_signin") {
    if (!f.topic) p.push("Enter the training topic.");
    if (!iso(f.date)) p.push("Enter the training date (YYYY-MM-DD).");
  } else if (docType === "certification_card") {
    if (!f.holderName) p.push("Enter who holds the certification.");
    if (!f.certificationType) p.push("Enter the certification type.");
    if (!f.category) p.push("Choose a category.");
    if (!iso(f.expirationDate)) p.push("Enter the expiration date (YYYY-MM-DD).");
    if (f.issueDate && !iso(f.issueDate)) p.push("The issue date isn't a date (YYYY-MM-DD).");
  } else if (docType === "hydrant_test") {
    if (!f.recordType) p.push("Choose flow test or inspection.");
    if (!f.hydrantId) p.push("Enter the hydrant number.");
    if (!iso(f.date)) p.push("Enter the test date (YYYY-MM-DD).");
  }
  return p;
}
