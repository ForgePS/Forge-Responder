/**
 * Live Fire Training — burn plans and acquired structures.
 *
 * Pure functions only (no Firestore): checklists, readiness, the go/no-go
 * evaluation, water-supply math, the burn workflow and the hand-off to a
 * training record. The service layer and the UI call these; the unit tests
 * exercise them directly.
 *
 * The checklist wording is the department's own, written for this module. It is
 * not text from NFPA 1403 / NFPA 1400 (Ch. 16–21) or any other standard: each
 * department maps the items to the edition it has adopted and its state and local
 * rules, and can switch optional items on or off in Live Fire settings.
 */

// ---------------------------------------------------------------- settings

export const LIVE_FIRE_DEFAULT_SETTINGS = {
  standardRef: "NFPA 1403 (2018) / NFPA 1400 Ch. 16–21",
  maxStudentsPerInstructor: 5,
  maxWindMph: 15,
  minHumidityPct: 0,
  inspectionValidDays: 7,
  requireLienholderConsent: false,
  requireLegalReview: false,
  requireLeadPaintEval: false,
  optionalItemsRequired: [],
};

export function liveFireSettings(settings = {}) {
  const lf = settings?.liveFire || {};
  const merged = { ...LIVE_FIRE_DEFAULT_SETTINGS, ...lf };
  for (const k of ["maxStudentsPerInstructor", "maxWindMph", "minHumidityPct", "inspectionValidDays"]) {
    const n = Number(merged[k]);
    merged[k] = Number.isFinite(n) && n >= 0 ? n : LIVE_FIRE_DEFAULT_SETTINGS[k];
  }
  merged.optionalItemsRequired = Array.isArray(merged.optionalItemsRequired) ? merged.optionalItemsRequired : [];
  return merged;
}

// ---------------------------------------------------------------- acquired structures

export const CONSTRUCTION_TYPES = [
  "Wood frame", "Balloon frame", "Ordinary (masonry walls, wood interior)", "Masonry / block", "Brick veneer", "Metal",
  "Manufactured / mobile home", "Mixed", "Unknown",
];

export const STRUCTURE_STATUSES = {
  prospect: { label: "Prospect", tone: "neutral", order: 0 },
  agreement: { label: "Under agreement", tone: "info", order: 1 },
  preparing: { label: "Preparing", tone: "warning", order: 2 },
  ready: { label: "Ready to burn", tone: "success", order: 3 },
  burned: { label: "Burned", tone: "info", order: 4 },
  closed: { label: "Closed out", tone: "neutral", order: 5 },
  withdrawn: { label: "Withdrawn", tone: "critical", order: 6 },
};

/** Allowed status moves for a structure. "ready" is gated by structureReadiness. */
export const STRUCTURE_FLOW = {
  prospect: ["agreement", "withdrawn"],
  agreement: ["preparing", "prospect", "withdrawn"],
  preparing: ["ready", "agreement", "withdrawn"],
  ready: ["preparing", "burned", "withdrawn"],
  burned: ["closed"],
  closed: [],
  withdrawn: ["prospect"],
};

/**
 * Checklist sections. Each item: [key, label, { optional, setting, ref, hint }]
 *  - optional: not required unless switched on (settings.optionalItemsRequired or `setting`)
 *  - ref: the item takes a reference number (permit #, confirmation #, report #)
 */
export const STRUCTURE_SECTIONS = [
  {
    key: "legal", title: "Acquisition & legal",
    items: [
      ["ownerAgreement", "Signed owner permission / donation agreement on file", { ref: true }],
      ["proofOfOwnership", "Ownership verified (deed, tax roll or title)", { ref: true }],
      ["liabilityRelease", "Hold-harmless / liability release signed by the owner"],
      ["insuranceNotified", "Owner's property insurance cancelled or insurer notified in writing"],
      ["lienholderConsent", "Mortgage holder / lienholder consent obtained", { optional: true, setting: "requireLienholderConsent" }],
      ["demolitionAgreed", "Responsibility for post-burn demolition, debris and foundation removal agreed in writing"],
      ["legalReview", "Agreement reviewed by the jurisdiction's attorney", { optional: true, setting: "requireLegalReview" }],
    ],
  },
  {
    key: "permits", title: "Permits & notifications",
    items: [
      ["burnPermit", "Burn / open-burning permit issued", { ref: true }],
      ["airQuality", "State air-quality / environmental agency notified or approval received", { ref: true }],
      ["asbestosNotice", "Asbestos / demolition notification filed with the regulating agency", { ref: true, hint: "The federal asbestos NESHAP requires written notice before demolition, including intentional burning. Confirm the lead time with your state agency." }],
      ["buildingOfficial", "Building official notified; demolition permit obtained if required", { ref: true }],
      ["neighbors", "Adjacent owners and residents notified of the burn date"],
      ["dispatch", "Dispatch / communications center notified"],
      ["lawEnforcement", "Law enforcement notified for traffic and scene control"],
      ["mutualAid", "Neighboring and mutual-aid departments notified", { optional: true }],
      ["roadClosure", "Road closure or traffic-control plan approved", { optional: true, ref: true }],
      ["publicInfo", "Public information release issued", { optional: true }],
    ],
  },
  {
    key: "environmental", title: "Environmental & hazards",
    items: [
      ["asbestosSurvey", "Asbestos inspection by an accredited inspector completed", { ref: true }],
      ["asbestosClear", "Asbestos-containing material abated, or confirmed not present"],
      ["leadPaint", "Lead-based paint evaluated", { optional: true, setting: "requireLeadPaintEval" }],
      ["hazmatRemoved", "Hazardous materials removed (fuels, chemicals, pesticides, paints, batteries)"],
      ["tanksCylinders", "Fuel tanks and propane / compressed-gas cylinders removed or made safe"],
      ["refrigerantsMercury", "Refrigerants, mercury devices and fluorescent lamps removed", { optional: true }],
      ["wellsSeptic", "Wells, cisterns and septic tanks located, covered and marked"],
      ["pests", "Structure checked for animals and insect nests", { optional: true }],
    ],
  },
  {
    key: "utilities", title: "Utilities",
    items: [
      ["electric", "Electric service disconnected by the utility (not just the main breaker)", { ref: true }],
      ["gas", "Natural gas / propane shut off and meter or tank removed by the provider", { ref: true }],
      ["water", "Water service status confirmed (shut off, or kept for training with backflow protection)"],
      ["telecom", "Telephone, cable and internet services disconnected", { ref: true }],
      ["overheadLines", "Overhead lines near the structure de-energized, relocated or protected"],
    ],
  },
  {
    key: "preparation", title: "Structure preparation",
    items: [
      ["structuralAssessment", "Structural condition assessed (floors, walls, roof, stairs, porches)"],
      ["floorOpenings", "Holes in floors and walls repaired; openings to lower levels secured"],
      ["stairs", "Stairs and railings sound and in place"],
      ["exitPaths", "At least two exit paths identified and kept clear from every fire room and the floor above"],
      ["openings", "Doors and windows operable for ventilation and egress; unused openings secured"],
      ["interiorFinishes", "Combustible finishes not part of the planned fire load removed (carpet, padding, low-density board, foam, plastics)"],
      ["debris", "Furniture, trash and debris removed from the structure and yard"],
      ["voids", "Attics and concealed spaces checked; voids opened or protected against hidden fire travel"],
      ["basement", "Basement and crawl spaces secured or made inaccessible"],
      ["chimneys", "Chimneys and masonry checked for collapse hazard"],
      ["fireRooms", "Fire rooms designated and marked; adjoining rooms checked"],
      ["collapseZone", "Collapse zone established and marked"],
      ["roofVent", "Roof checked; ventilation openings pre-cut", { optional: true }],
    ],
  },
  {
    key: "site", title: "Exposures & site",
    items: [
      ["exposuresIdentified", "Exposures identified (buildings, vehicles, lines, vegetation)"],
      ["exposureProtection", "Exposure protection planned (lines, wetting, covers, removal)"],
      ["vegetation", "Trees, brush and grass near the structure cleared or protected"],
      ["apparatusLayout", "Apparatus access, staging and parking laid out away from the collapse zone"],
      ["waterSources", "Water sources located and verified (hydrants flowed, drafting sites checked)"],
      ["smokeImpact", "Smoke impact on roads, schools, hospitals and neighbors reviewed"],
      ["siteSecurity", "Site secured against trespass between preparation and burn day"],
      ["sitePlan", "Site plan drawn (structure, exposures, apparatus, water, zones, rehab, EMS)"],
    ],
  },
  {
    key: "final", title: "Final inspection",
    items: [
      ["iicInspection", "Final pre-burn inspection by the instructor-in-charge", { dated: true }],
      ["soInspection", "Final pre-burn inspection by the safety officer", { dated: true }],
      ["beforePhotos", "Before photos taken of each side and every fire room"],
    ],
  },
];

export const STRUCTURE_ITEMS = STRUCTURE_SECTIONS.flatMap((s) => s.items.map(([key, label, opts = {}]) => ({ key, label, section: s.key, sectionTitle: s.title, ...opts })));

export function isItemRequired(item, settings = LIVE_FIRE_DEFAULT_SETTINGS) {
  if (!item.optional) return true;
  if (item.setting && settings[item.setting]) return true;
  return (settings.optionalItemsRequired || []).includes(item.key);
}

/** Items still open for a structure, and per-section progress. */
export function structureReadiness(structure = {}, settings = LIVE_FIRE_DEFAULT_SETTINGS) {
  const items = structure.items || {};
  const sections = STRUCTURE_SECTIONS.map((s) => {
    const all = STRUCTURE_ITEMS.filter((i) => i.section === s.key && (isItemRequired(i, settings) || items[i.key]?.done));
    const required = all.filter((i) => isItemRequired(i, settings));
    const done = required.filter((i) => items[i.key]?.done);
    return { key: s.key, title: s.title, required: required.length, done: done.length };
  });
  const open = STRUCTURE_ITEMS.filter((i) => isItemRequired(i, settings) && !items[i.key]?.done);
  const missingRefs = STRUCTURE_ITEMS.filter((i) => i.ref && items[i.key]?.done && isItemRequired(i, settings) && !String(items[i.key]?.ref || "").trim());
  const required = sections.reduce((a, s) => a + s.required, 0);
  const done = sections.reduce((a, s) => a + s.done, 0);
  const problems = [];
  if (!String(structure.address || "").trim()) problems.push("Enter the structure's address.");
  if (!String(structure.owner?.name || "").trim()) problems.push("Name the property owner.");
  if (open.length) problems.push(`${open.length} required checklist item${open.length === 1 ? "" : "s"} still open.`);
  if (missingRefs.length) problems.push(`Add the reference number for: ${missingRefs.map((i) => i.label.split(" (")[0].toLowerCase()).join("; ")}.`);
  if (!(structure.exposures || []).length && !items.exposuresIdentified?.note) problems.push("List the exposures (or note that there are none) on the site tab.");
  return { sections, open, missingRefs, required, done, percent: required ? Math.round((done / required) * 100) : 0, problems, ready: problems.length === 0 };
}

/** Can a structure move to `next`? Returns problems (empty = OK). */
export function structureMoveProblems(structure = {}, next, settings = LIVE_FIRE_DEFAULT_SETTINGS) {
  const from = structure.status || "prospect";
  if (!STRUCTURE_STATUSES[next]) return ["Unknown status."];
  if (!(STRUCTURE_FLOW[from] || []).includes(next)) return [`A structure that is ${STRUCTURE_STATUSES[from].label.toLowerCase()} can't move to ${STRUCTURE_STATUSES[next].label.toLowerCase()}.`];
  if (next === "agreement" && !structure.items?.ownerAgreement?.done) return ["Record the signed owner agreement first."];
  if (next === "ready") return structureReadiness(structure, settings).problems;
  if (next === "closed" && !String(structure.demolition?.completedDate || "").trim() && !String(structure.demolition?.dispositionNote || "").trim()) {
    return ["Record the demolition / debris removal date or how the site was returned to the owner."];
  }
  return [];
}

// ---------------------------------------------------------------- water supply

/**
 * National Fire Academy quick formula: (length × width) / 3 × involvement.
 * Returns gallons per minute, rounded up to the next 5.
 */
export function nfaFireFlow(lengthFt, widthFt, involvementPct = 100) {
  const l = Number(lengthFt); const w = Number(widthFt); const pct = Number(involvementPct);
  if (!(l > 0 && w > 0 && pct > 0)) return 0;
  // Fire-floor figure only; exposure and extra-floor additions are department policy.
  const base = ((l * w) / 3) * (Math.min(pct, 100) / 100);
  return Math.ceil(base / 5) * 5;
}

const sumGpm = (lines = []) => lines.reduce((a, l) => a + (Number(l.gpm) || 0), 0);

export function waterSupplyTotals(water = {}) {
  const attack = sumGpm(water.attackLines);
  const backup = sumGpm(water.backupLines);
  return { attack, backup, total: attack + backup, required: Number(water.requiredGpm) || 0 };
}

export function waterSupplyProblems(water = {}) {
  const t = waterSupplyTotals(water);
  const problems = [];
  if (!(t.required > 0)) problems.push("Calculate and enter the required fire flow.");
  if (!(water.attackLines || []).length) problems.push("Add at least one attack line.");
  if (!(water.backupLines || []).length) problems.push("Add at least one backup line.");
  if ((water.attackLines || []).length && (water.backupLines || []).length) {
    const maxAttack = Math.max(...water.attackLines.map((l) => Number(l.gpm) || 0));
    const minBackup = Math.min(...water.backupLines.map((l) => Number(l.gpm) || 0));
    if (minBackup < maxAttack) problems.push("Each backup line should flow at least as much as the largest attack line.");
  }
  if (t.required > 0 && t.attack < t.required) problems.push(`Attack lines flow ${t.attack} gpm; the required fire flow is ${t.required} gpm.`);
  const p = water.primarySource || {}; const s = water.secondarySource || {};
  if (!String(p.location || "").trim()) problems.push("Name the primary water source.");
  if (!String(s.location || "").trim()) problems.push("Name the secondary (backup) water source.");
  if (p.location && s.location && !water.sourcesIndependent) problems.push("Confirm the attack and backup lines are supplied from separate, independent sources.");
  if (p.location && s.location && String(p.location).trim().toLowerCase() === String(s.location).trim().toLowerCase()) problems.push("The primary and secondary water sources can't be the same source.");
  const cap = Number(p.capacityGpm) || 0;
  if (cap && t.attack && cap < t.attack) problems.push(`The primary source (${cap} gpm) can't supply the attack lines (${t.attack} gpm).`);
  const capB = Number(s.capacityGpm) || 0;
  if (capB && t.backup && capB < t.backup) problems.push(`The secondary source (${capB} gpm) can't supply the backup lines (${t.backup} gpm).`);
  return problems;
}

// ---------------------------------------------------------------- burn plans

export const SITE_TYPES = {
  acquired: "Acquired structure",
  burnBuilding: "Live-fire training structure (burn building)",
  gasProp: "Gas-fired structure / mobile prop",
  exterior: "Exterior prop (Class A / Class B)",
};

export const BURN_STATUSES = {
  planning: { label: "Planning", tone: "neutral" },
  approved: { label: "Go — approved", tone: "success" },
  active: { label: "Burn in progress", tone: "critical" },
  completed: { label: "Completed — post-burn", tone: "info" },
  closed: { label: "Closed", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

/** Command and safety roles on burn day. [key, label, required] */
export const BURN_ROLES = [
  ["instructorInCharge", "Instructor-in-charge", true],
  ["safetyOfficer", "Safety officer", true],
  ["ignitionOfficer", "Ignition officer", true],
  ["waterSupplyOfficer", "Water supply officer", true],
  ["accountabilityOfficer", "Accountability officer", true],
  ["ricLeader", "Rapid intervention crew leader", true],
  ["emsLead", "EMS standby (unit / lead)", true],
  ["rehabLead", "Rehab", false],
  ["pio", "Public information / scene control", false],
];

/** Roles that can't be filled by the same person. */
export const EXCLUSIVE_ROLE_PAIRS = [
  ["safetyOfficer", "instructorInCharge"],
  ["safetyOfficer", "ignitionOfficer"],
  ["safetyOfficer", "ricLeader"],
  ["ignitionOfficer", "instructorInCharge"],
];

export const PROHIBITED_FUELS = [
  "Flammable or combustible liquids (gasoline, diesel, kerosene, accelerants)",
  "Pressure-treated wood",
  "Rubber, tires and plastics",
  "Polyurethane foam and upholstered furniture",
  "Straw or hay treated with pesticides or harmful chemicals",
  "Materials of unknown composition",
];

/** Burn-day safety checks done before the first ignition. */
export const PREBURN_CHECKS = [
  ["ppeInspected", "Every participant's PPE and SCBA inspected; SCBA cylinders full"],
  ["accountabilityInUse", "Accountability system in use (tags / board / electronic)"],
  ["ricInPlace", "Rapid intervention crew staffed, equipped and in position"],
  ["emsOnScene", "EMS unit on scene and assigned to the burn only"],
  ["waterFlowed", "Attack and backup lines charged and flowed from their sources"],
  ["commsChecked", "Radio check on the training and emergency channels"],
  ["evacSignal", "Evacuation / emergency signal demonstrated to everyone"],
  ["rehabSet", "Rehab area set up with shade, fluids and medical monitoring"],
  ["decontSet", "Gross decontamination station set up"],
  ["collapseZoneMarked", "Collapse zone and hot zone marked; spectators kept out"],
  ["fuelInspected", "Fuel inspected: Class A only, none of the prohibited materials"],
  ["oneFireRule", "Everyone briefed: one fire at a time, no fire in an exit path, no ignition without the IIC's order"],
];

export const POSTBURN_CHECKS = [
  ["fireOut", "All fire extinguished and overhauled; structure checked for extension"],
  ["postBurnInspection", "Post-burn inspection of the structure / prop completed"],
  ["par", "Final personnel accountability report — all accounted for"],
  ["grossDecon", "Gross decontamination performed on scene"],
  ["gearBagged", "Contaminated gear bagged and sent for cleaning"],
  ["hygiene", "Participants washed / showered and changed clothes promptly"],
  ["exposureLogged", "Exposure recorded for every participant"],
  ["medicalCheck", "Post-burn medical check / rehab release for every participant"],
  ["debrief", "Debrief / after-action review held"],
  ["siteSecured", "Site secured; fire watch or owner hand-back arranged"],
];

export const EVOLUTION_BLANK = { scenario: "", fireRoom: "", crews: "", fuel: "", ignitionTime: "", ignitedBy: "", knockdownTime: "", parTime: "", notes: "" };

const norm = (v) => String(v || "").trim().toLowerCase();

export function burnInstructors(burn = {}) {
  const list = (burn.instructors || []).filter((i) => String(i.name || i.personId || "").trim());
  const iic = String(burn.roles?.instructorInCharge || "").trim();
  if (iic && !list.some((i) => norm(i.name) === norm(iic))) list.unshift({ name: iic, assignment: "Instructor-in-charge" });
  return list;
}

export function burnStudents(burn = {}) {
  return (burn.participants || []).filter((p) => p.attendance !== "absent" && p.attendance !== "excused");
}

export function ratioCheck(burn = {}, settings = LIVE_FIRE_DEFAULT_SETTINGS) {
  const students = burnStudents(burn).length;
  const instructors = burnInstructors(burn).length;
  const max = Number(settings.maxStudentsPerInstructor) || LIVE_FIRE_DEFAULT_SETTINGS.maxStudentsPerInstructor;
  const ok = students === 0 ? true : instructors > 0 && students / instructors <= max;
  return { students, instructors, max, ok, needed: instructors >= Math.ceil(students / max) ? 0 : Math.ceil(students / max) - instructors };
}

export function roleProblems(burn = {}) {
  const roles = burn.roles || {};
  const problems = [];
  for (const [key, label, required] of BURN_ROLES) if (required && !String(roles[key] || "").trim()) problems.push(`Assign the ${label.toLowerCase()}.`);
  const labelOf = Object.fromEntries(BURN_ROLES.map(([k, l]) => [k, l]));
  for (const [a, b] of EXCLUSIVE_ROLE_PAIRS) {
    if (roles[a] && roles[b] && norm(roles[a]) === norm(roles[b])) problems.push(`The ${labelOf[a].toLowerCase()} can't also be the ${labelOf[b].toLowerCase()}.`);
  }
  const studentNames = new Set(burnStudents(burn).map((p) => norm(p.name)));
  for (const key of ["instructorInCharge", "safetyOfficer", "ignitionOfficer"]) {
    if (roles[key] && studentNames.has(norm(roles[key]))) problems.push(`The ${labelOf[key].toLowerCase()} is also listed as a student.`);
  }
  return problems;
}

export function weatherProblems(burn = {}, settings = LIVE_FIRE_DEFAULT_SETTINGS) {
  const w = burn.weather || {};
  const problems = [];
  if (!w.checkedAt && !w.forecastChecked) problems.push("Check and record the weather for burn day.");
  const wind = Number(w.windMph); const gust = Number(w.gustMph);
  if (Number.isFinite(wind) && w.windMph !== "" && settings.maxWindMph && wind > settings.maxWindMph) problems.push(`Wind ${wind} mph is over the department limit of ${settings.maxWindMph} mph.`);
  if (Number.isFinite(gust) && w.gustMph !== "" && settings.maxWindMph && gust > settings.maxWindMph * 1.5) problems.push(`Gusts of ${gust} mph are well over the wind limit.`);
  const rh = Number(w.humidityPct);
  if (settings.minHumidityPct && Number.isFinite(rh) && w.humidityPct !== "" && rh < settings.minHumidityPct) problems.push(`Relative humidity ${rh}% is under the department minimum of ${settings.minHumidityPct}%.`);
  if (w.redFlag) problems.push("A red-flag warning or burn ban is in effect.");
  return problems;
}

export function participantProblems(burn = {}) {
  const students = burnStudents(burn);
  const problems = [];
  if (!students.length) problems.push("Add the students taking part.");
  const noPrereq = students.filter((p) => !p.prereqVerified);
  if (noPrereq.length) problems.push(`Verify prerequisite training for ${noPrereq.length} student${noPrereq.length === 1 ? "" : "s"}.`);
  const noFit = students.filter((p) => !p.scbaFit);
  if (noFit.length) problems.push(`Confirm a current SCBA fit test for ${noFit.length} student${noFit.length === 1 ? "" : "s"}.`);
  return problems;
}

/** Burn-day items: briefing, walkthrough and pre-burn checks (needed to start, not to approve). */
export function burnDayProblems(burn = {}) {
  const problems = [];
  const students = burnStudents(burn);
  const notBriefed = students.filter((p) => !p.briefed);
  if (notBriefed.length) problems.push(`${notBriefed.length} student${notBriefed.length === 1 ? " hasn't" : "s haven't"} been briefed.`);
  const noWalk = students.filter((p) => !p.walkthrough);
  if (noWalk.length) problems.push(`${noWalk.length} student${noWalk.length === 1 ? " hasn't" : "s haven't"} done the walkthrough.`);
  const open = PREBURN_CHECKS.filter(([k]) => !burn.preBurn?.[k]);
  if (open.length) problems.push(`${open.length} pre-burn safety check${open.length === 1 ? "" : "s"} open.`);
  return problems;
}

function daysBetween(a, b) {
  const d1 = Date.parse(`${a}T00:00:00Z`); const d2 = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(d1) || !Number.isFinite(d2)) return null;
  return Math.round((d2 - d1) / 86400000);
}

/**
 * The go/no-go evaluation for a burn plan. Returns groups of blockers; the plan
 * can be approved only when every group is empty. Burn-day items are reported
 * separately (they're done on the day, before ignition).
 */
export function goNoGo(burn = {}, { structure = null, settings = LIVE_FIRE_DEFAULT_SETTINGS } = {}) {
  const groups = [];
  const add = (key, title, problems) => groups.push({ key, title, problems });
  const plan = [];
  if (!String(burn.title || "").trim()) plan.push("Name the burn.");
  if (!burn.date) plan.push("Set the burn date.");
  if (!SITE_TYPES[burn.siteType]) plan.push("Choose the type of site.");
  if (!String(burn.emergencyPlan?.hospital || "").trim()) plan.push("Name the receiving hospital in the emergency plan.");
  if (!String(burn.comms?.primaryChannel || "").trim()) plan.push("Set the training radio channel.");
  if (!String(burn.comms?.emergencyChannel || "").trim()) plan.push("Set the emergency / mayday channel.");
  if (!String(burn.emergencyPlan?.evacSignal || "").trim()) plan.push("Describe the evacuation signal.");
  if (!(burn.evolutionsPlanned > 0) && !(burn.evolutions || []).length) plan.push("Plan the evolutions (scenarios and fire rooms).");
  add("plan", "Plan", plan);

  const site = [];
  if (burn.siteType === "acquired") {
    if (!burn.structureId) site.push("Link the acquired structure.");
    else if (!structure) site.push("The linked structure couldn't be found.");
    else {
      if (!["ready", "burned"].includes(structure.status)) site.push(`The structure is ${STRUCTURE_STATUSES[structure.status || "prospect"]?.label.toLowerCase() || "not ready"} — it must be marked ready to burn.`);
      const r = structureReadiness(structure, settings);
      if (!r.ready) site.push(...r.problems.map((p) => `Structure: ${p}`));
      for (const key of ["iicInspection", "soInspection"]) {
        const done = structure.items?.[key];
        const age = done?.date && burn.date ? daysBetween(done.date, burn.date) : null;
        if (done?.done && age !== null && settings.inspectionValidDays && (age > settings.inspectionValidDays || age < 0)) {
          site.push(`The ${key === "iicInspection" ? "instructor-in-charge" : "safety officer"} inspection (${done.date}) must be within ${settings.inspectionValidDays} days before the burn.`);
        }
        if (done?.done && !done.date) site.push(`Date the ${key === "iicInspection" ? "instructor-in-charge" : "safety officer"} inspection.`);
      }
      if (structure.status === "burned") site.push("This structure has already been burned and released.");
    }
  } else if (burn.siteType && !String(burn.siteName || burn.resourceId || "").trim()) {
    site.push("Choose the burn building or prop.");
  } else if (burn.siteType && burn.siteInspectionDue && burn.date && burn.siteInspectionDue < burn.date) {
    site.push(`The burn building / prop inspection expired ${burn.siteInspectionDue}.`);
  }
  add("site", "Site", site);

  add("roles", "Command & safety roles", roleProblems(burn));
  const ratio = ratioCheck(burn, settings);
  add("people", "Students & instructors", [
    ...participantProblems(burn),
    ...(ratio.ok ? [] : [`${ratio.students} students with ${ratio.instructors} instructor${ratio.instructors === 1 ? "" : "s"} is over the ${ratio.max}:1 limit — add ${ratio.needed} more.`]),
  ]);
  add("water", "Water supply", waterSupplyProblems(burn.water));
  const fuel = [];
  if (!burn.fuel?.classAOnly) fuel.push("Confirm the fuel is Class A materials only.");
  if (!burn.fuel?.noProhibited) fuel.push("Confirm none of the prohibited fuels will be used.");
  if (!String(burn.fuel?.description || "").trim()) fuel.push("Describe the fuel and the load per evolution.");
  add("fuel", "Fuel", fuel);
  add("weather", "Weather", weatherProblems(burn, settings));

  const blockers = groups.flatMap((g) => g.problems);
  return { groups, blockers, go: blockers.length === 0, ratio, burnDay: burnDayProblems(burn) };
}

/** Ignition log sanity checks: one fire at a time, ignition officer lights. */
export function evolutionWarnings(burn = {}) {
  const evs = (burn.evolutions || []).filter((e) => e.ignitionTime);
  const warnings = [];
  const sorted = [...evs].sort((a, b) => String(a.ignitionTime).localeCompare(String(b.ignitionTime)));
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]; const cur = sorted[i];
    if (!prev.knockdownTime || String(cur.ignitionTime) < String(prev.knockdownTime)) {
      warnings.push(`Evolution ${cur.n || i + 1} was lit at ${cur.ignitionTime} before evolution ${prev.n || i} was knocked down — only one fire at a time.`);
    }
  }
  const ign = norm(burn.roles?.ignitionOfficer);
  for (const e of evs) if (ign && e.ignitedBy && norm(e.ignitedBy) !== ign) warnings.push(`Evolution ${e.n}: lit by ${e.ignitedBy}, not the designated ignition officer.`);
  for (const e of evs) if (e.knockdownTime && String(e.knockdownTime) < String(e.ignitionTime)) warnings.push(`Evolution ${e.n}: knockdown is before ignition.`);
  for (const e of evs) if (e.fireRoom && burn.exitPathRooms && String(burn.exitPathRooms).toLowerCase().split(/[,;]/).map((s) => s.trim()).includes(norm(e.fireRoom))) warnings.push(`Evolution ${e.n}: the fire room is on an exit path.`);
  return warnings;
}

export function postBurnProblems(burn = {}) {
  const problems = [];
  const open = POSTBURN_CHECKS.filter(([k]) => !burn.postBurn?.[k]);
  if (open.length) problems.push(`${open.length} post-burn item${open.length === 1 ? "" : "s"} open.`);
  if (!String(burn.postBurn?.debriefNotes || "").trim()) problems.push("Record the debrief notes.");
  if (!String(burn.postBurn?.injuries || "").trim()) problems.push("Record injuries and near misses (or \"None\").");
  const unmarked = (burn.participants || []).filter((p) => !p.attendance);
  if (unmarked.length) problems.push(`Mark attendance for ${unmarked.length} participant${unmarked.length === 1 ? "" : "s"}.`);
  return problems;
}

/** Burn workflow. action -> { from, to, needs } */
export const BURN_TRANSITIONS = {
  approve: { from: ["planning"], to: "approved", needs: "approver", label: "Approve go" },
  revoke: { from: ["approved"], to: "planning", needs: "approver", reasonRequired: true, label: "Revoke approval" },
  start: { from: ["approved"], to: "active", needs: "editor", label: "Start burn" },
  stop: { from: ["active"], to: "completed", needs: "editor", label: "End burn" },
  close: { from: ["completed"], to: "closed", needs: "approver", label: "Close out" },
  cancel: { from: ["planning", "approved"], to: "cancelled", needs: "editor", reasonRequired: true, label: "Cancel burn" },
  reopen: { from: ["cancelled"], to: "planning", needs: "editor", label: "Reopen plan" },
};

/** Fields only the service sets (workflow stamps); a client save never overwrites them. */
export const BURN_SERVER_FIELDS = [
  "createdAt", "createdBy", "createdByName", "approvedBy", "approvedByName", "approvedAt", "startedAt", "startedBy",
  "endedAt", "endedBy", "closedBy", "closedByName", "closedAt", "cancelReason", "trainingRecordId",
];

/** Fields that may change on an approved plan without sending it back for re-approval (day-of updates). */
export const DAY_OF_FIELDS = ["weather", "participants", "preBurn", "updatedAt", "updatedBy", "history"];

export function canBurnTransition(burn = {}, action, actor = {}, { structure = null, settings = LIVE_FIRE_DEFAULT_SETTINGS, reason = "" } = {}) {
  const t = BURN_TRANSITIONS[action];
  if (!t) return { ok: false, reason: "Unknown action." };
  const status = burn.status || "planning";
  if (!t.from.includes(status)) return { ok: false, reason: `A burn that is ${BURN_STATUSES[status]?.label.toLowerCase() || status} can't do that.` };
  if (t.needs === "approver" && !actor.canApprove) return { ok: false, reason: "Only training approvers can do this." };
  if (t.needs === "editor" && !(actor.canEdit || actor.canApprove)) return { ok: false, reason: "You don't have permission to run burns." };
  if (t.reasonRequired && !String(reason).trim()) return { ok: false, reason: "Give a reason." };
  if (action === "approve") {
    if (actor.uid && actor.uid === burn.createdBy) return { ok: false, reason: "Someone other than the person who wrote the plan must approve it." };
    const g = goNoGo(burn, { structure, settings });
    if (!g.go) return { ok: false, reason: `Not ready: ${g.blockers[0]}${g.blockers.length > 1 ? ` (+${g.blockers.length - 1} more)` : ""}` };
  }
  if (action === "start") {
    const g = goNoGo(burn, { structure, settings });
    if (!g.go) return { ok: false, reason: `Conditions changed: ${g.blockers[0]}` };
    if (g.burnDay.length) return { ok: false, reason: `Before ignition: ${g.burnDay[0]}` };
    if (burn.date && burn.date !== (actor.today || new Date().toISOString().slice(0, 10))) return { ok: false, reason: `This burn is planned for ${burn.date}.` };
  }
  if (action === "close") {
    const p = postBurnProblems(burn);
    if (p.length) return { ok: false, reason: p[0] };
  }
  return { ok: true, reason: "" };
}

/** Did an edit change anything beyond the day-of fields? (Approved plans then go back for re-approval.) */
export function planContentChanged(before = {}, after = {}) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const ignore = new Set([...DAY_OF_FIELDS, ...BURN_SERVER_FIELDS, "status", "participantIds", "id"]);
  for (const k of keys) {
    if (ignore.has(k)) continue;
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) return true;
  }
  return false;
}

function hoursBetween(start, end) {
  const [sh, sm] = String(start || "").split(":").map(Number); const [eh, em] = String(end || "").split(":").map(Number);
  if (![sh, sm, eh, em].every(Number.isFinite)) return 0;
  let mins = (eh * 60 + em) - (sh * 60 + sm);
  if (mins < 0) mins += 24 * 60;
  return Math.round((mins / 60) * 4) / 4;
}

/** A draft training record (type "Live fire") carrying the burn's documentation. */
export function trainingRecordFromBurn(burn = {}, structure = null) {
  const roles = burn.roles || {};
  const pre = burn.preBurn || {}; const post = burn.postBurn || {};
  const durationHours = hoursBetween(burn.startTime, burn.endTime) || "";
  const evolutions = (burn.evolutions || []).length;
  const site = burn.siteType === "acquired" && structure ? `${structure.name || "Acquired structure"} — ${structure.address || ""}`.trim() : (burn.siteName || SITE_TYPES[burn.siteType] || "");
  return {
    title: burn.title || "Live fire training",
    type: "Live fire",
    deliveryMethod: "Live fire",
    discipline: "Fire",
    date: burn.date || "",
    startTime: burn.startTime || "",
    endTime: burn.endTime || "",
    durationHours,
    location: site,
    description: [burn.objectives, burn.siteType ? SITE_TYPES[burn.siteType] : ""].filter(Boolean).join("\n"),
    objectives: burn.objectives || "",
    standardsRef: burn.standardRef || "",
    liveFireBurnId: burn.id || "",
    participants: (burn.participants || []).map((p) => ({ personId: String(p.personId || `EXT-${norm(p.name).replace(/\W+/g, "-")}`), name: p.name || "", rank: p.rank || "", attendance: p.attendance || "", creditedHours: "" })),
    instructors: burnInstructors(burn).map((i) => ({ personId: i.personId || "", name: i.name || "" })),
    notes: [
      `Burn plan ${burn.id || ""}: ${evolutions} evolution${evolutions === 1 ? "" : "s"}.`,
      post.debriefNotes ? `Debrief: ${post.debriefNotes}` : "",
    ].filter(Boolean).join("\n"),
    liveFire: {
      instructorInCharge: roles.instructorInCharge || "",
      safetyOfficer: roles.safetyOfficer || "",
      ignitionOfficer: roles.ignitionOfficer || "",
      site,
      fuel: burn.fuel?.description || "",
      weather: [burn.weather?.conditions, burn.weather?.tempF !== undefined && burn.weather?.tempF !== "" ? `${burn.weather.tempF}°F` : "", burn.weather?.windMph !== undefined && burn.weather?.windMph !== "" ? `wind ${burn.weather.windDir || ""} ${burn.weather.windMph} mph` : ""].filter(Boolean).join(", "),
      evolutions: String(evolutions || ""),
      incidents: post.injuries || "",
      checks: {
        structureInspected: Boolean(burn.siteType === "acquired" ? structure?.items?.iicInspection?.done && structure?.items?.soInspection?.done : burn.siteInspected),
        fuelDocumented: Boolean(burn.fuel?.classAOnly && burn.fuel?.noProhibited && burn.fuel?.description),
        waterSupply: Boolean(pre.waterFlowed),
        ricAssigned: Boolean(pre.ricInPlace),
        emsStandby: Boolean(pre.emsOnScene),
        ppeChecked: Boolean(pre.ppeInspected),
        walkthrough: burnStudents(burn).length > 0 && burnStudents(burn).every((p) => p.walkthrough),
        briefing: burnStudents(burn).length > 0 && burnStudents(burn).every((p) => p.briefed) && Boolean(pre.evacSignal),
        accountability: Boolean(pre.accountabilityInUse),
        communications: Boolean(pre.commsChecked),
        rehab: Boolean(pre.rehabSet),
        postBurn: Boolean(post.postBurnInspection && post.debrief),
      },
    },
  };
}

/** Summary counts for the overview. */
export function liveFireSummary({ burns = [], structures = [] } = {}, today = new Date().toISOString().slice(0, 10)) {
  const live = burns.filter((b) => !["cancelled"].includes(b.status));
  return {
    upcoming: live.filter((b) => ["planning", "approved"].includes(b.status || "planning") && String(b.date || "") >= today).length,
    awaitingGo: live.filter((b) => (b.status || "planning") === "planning").length,
    approved: live.filter((b) => b.status === "approved").length,
    active: live.filter((b) => b.status === "active").length,
    postBurn: live.filter((b) => b.status === "completed").length,
    closedThisYear: live.filter((b) => b.status === "closed" && String(b.date || "").slice(0, 4) === today.slice(0, 4)).length,
    structuresInPipeline: structures.filter((s) => ["prospect", "agreement", "preparing"].includes(s.status || "prospect")).length,
    structuresReady: structures.filter((s) => s.status === "ready").length,
    structuresAwaitingCloseout: structures.filter((s) => s.status === "burned").length,
  };
}
