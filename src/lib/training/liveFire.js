/**
 * Live Fire Training — burn plans and acquired structures.
 *
 * Pure functions only (no Firestore): readiness, the go/no-go evaluation,
 * water-supply math, the burn workflow and the hand-off to a training record.
 *
 * Every checklist, role, limit, lead time and citation comes from the tenant's
 * configuration (liveFireConfig.js), so each department enforces its own state
 * and local regulations. Functions take that resolved `config`; when it's left
 * out they use the Forge Responder baseline.
 */
import { activeChecks, activeRoles, BASELINE_CONFIG, configItems, daysBetween, itemDueBy, liveFireConfig } from "./liveFireConfig.js";

export { liveFireConfig };
const BASE = liveFireConfig({});
const norm = (v) => String(v || "").trim().toLowerCase();
const today0 = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------- acquired structures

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
 * Readiness of an acquired structure against the tenant's checklist.
 * `burnDate` (optional) adds lead-time and expiry checks for that date.
 */
export function structureReadiness(structure = {}, config = BASE, { burnDate = "", today = today0() } = {}) {
  const items = structure.items || {};
  const all = configItems(config);
  const sections = config.structureSections.filter((s) => s.active !== false).map((s) => {
    const req = all.filter((i) => i.section === s.key && i.required);
    return { key: s.key, title: s.title, required: req.length, done: req.filter((i) => items[i.key]?.done).length };
  });
  const required = all.filter((i) => i.required);
  const open = required.filter((i) => !items[i.key]?.done);
  const missingRefs = required.filter((i) => i.ref && items[i.key]?.done && !String(items[i.key]?.ref || "").trim());
  const missingDates = required.filter((i) => (i.dated || i.leadDays !== "") && items[i.key]?.done && !items[i.key]?.date);
  const missingExpiry = required.filter((i) => i.expires && items[i.key]?.done && !items[i.key]?.expiresOn);
  const problems = [];
  if (!String(structure.address || "").trim()) problems.push("Enter the structure's address.");
  if (!String(structure.owner?.name || "").trim()) problems.push("Name the property owner.");
  if (structure.constructionType && config.disallowedConstruction.includes(structure.constructionType)) {
    problems.push(`${structure.constructionType} construction isn't allowed for live-fire training under this department's rules.`);
  }
  if (open.length) problems.push(`${open.length} required checklist item${open.length === 1 ? "" : "s"} still open.`);
  if (missingRefs.length) problems.push(`Add the reference number for: ${missingRefs.map((i) => i.label).join("; ")}.`);
  if (missingDates.length) problems.push(`Date: ${missingDates.map((i) => i.label).join("; ")}.`);
  if (missingExpiry.length) problems.push(`Enter the expiration date for: ${missingExpiry.map((i) => i.label).join("; ")}.`);
  const expired = required.filter((i) => i.expires && items[i.key]?.expiresOn && items[i.key].expiresOn < today);
  for (const i of expired) problems.push(`${i.label} expired ${items[i.key].expiresOn}.`);
  const exposureItem = all.find((i) => i.key === "exposuresIdentified");
  if (exposureItem && !(structure.exposures || []).length && !items.exposuresIdentified?.note) problems.push("List the exposures (or note that there are none) on the site tab.");
  const timing = burnDate ? structureTimingProblems(structure, config, burnDate) : [];
  const reqCount = sections.reduce((a, s) => a + s.required, 0);
  const doneCount = sections.reduce((a, s) => a + s.done, 0);
  return {
    sections, open, missingRefs, required: reqCount, done: doneCount,
    percent: reqCount ? Math.round((doneCount / reqCount) * 100) : 0,
    problems, timing, ready: problems.length === 0,
  };
}

/**
 * Lead times and expirations checked against a burn date: an item with a lead
 * time must be completed (dated) on or before its due date, and a permit with an
 * expiry must still be valid on the burn date.
 */
export function structureTimingProblems(structure = {}, config = BASE, burnDate = "") {
  if (!burnDate) return [];
  const items = structure.items || {};
  const problems = [];
  for (const i of configItems(config).filter((x) => x.required || items[x.key]?.done)) {
    const v = items[i.key] || {};
    const due = itemDueBy(i, burnDate);
    const cite = i.citation ? ` (${i.citation})` : "";
    if (due && (!v.done || !v.date)) problems.push(`${i.label} must be done by ${due} for a ${burnDate} burn${cite}.`);
    else if (due && v.date > due) problems.push(`${i.label} was done ${v.date}; for a ${burnDate} burn it was due by ${due}${cite}.`);
    if (i.expires && v.done && v.expiresOn && v.expiresOn < burnDate) problems.push(`${i.label} expires ${v.expiresOn}, before the burn date${cite}.`);
  }
  return problems;
}

/** Can a structure move to `next`? Returns problems (empty = OK). */
export function structureMoveProblems(structure = {}, next, config = BASE) {
  const from = structure.status || "prospect";
  if (!STRUCTURE_STATUSES[next]) return ["Unknown status."];
  if (!(STRUCTURE_FLOW[from] || []).includes(next)) return [`A structure that is ${STRUCTURE_STATUSES[from].label.toLowerCase()} can't move to ${STRUCTURE_STATUSES[next].label.toLowerCase()}.`];
  if (["agreement", "preparing", "ready"].includes(next) && !config.siteTypes.acquired) return ["This department's rules don't allow acquired-structure burns."];
  if (next === "agreement" && !structure.items?.ownerAgreement?.done) return ["Record the signed owner agreement first."];
  if (next === "ready") return structureReadiness(structure, config).problems;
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

export const EVOLUTION_BLANK = { scenario: "", fireRoom: "", crews: "", fuel: "", ignitionTime: "", ignitedBy: "", knockdownTime: "", parTime: "", notes: "" };

export function burnInstructors(burn = {}) {
  const list = (burn.instructors || []).filter((i) => String(i.name || i.personId || "").trim());
  const iic = String(burn.roles?.instructorInCharge || "").trim();
  if (iic && !list.some((i) => norm(i.name) === norm(iic))) list.unshift({ name: iic, assignment: "Instructor-in-charge" });
  return list;
}

export function burnStudents(burn = {}) {
  return (burn.participants || []).filter((p) => p.attendance !== "absent" && p.attendance !== "excused");
}

export function ratioCheck(burn = {}, config = BASE) {
  const students = burnStudents(burn).length;
  const instructors = burnInstructors(burn).length;
  const max = Number(config.thresholds.maxStudentsPerInstructor) || BASELINE_CONFIG.thresholds.maxStudentsPerInstructor;
  const ok = students === 0 ? true : instructors > 0 && students / instructors <= max;
  return { students, instructors, max, ok, needed: instructors >= Math.ceil(students / max) ? 0 : Math.ceil(students / max) - instructors };
}

export function roleProblems(burn = {}, config = BASE) {
  const roles = burn.roles || {};
  const problems = [];
  const defs = activeRoles(config);
  for (const r of defs) if (r.required && !String(roles[r.key] || "").trim()) problems.push(`Assign the ${r.label.toLowerCase()}.`);
  const labelOf = Object.fromEntries(config.roles.map((r) => [r.key, r.label]));
  for (const [a, b] of config.exclusiveRoles) {
    if (roles[a] && roles[b] && norm(roles[a]) === norm(roles[b])) problems.push(`The ${labelOf[a].toLowerCase()} can't also be the ${labelOf[b].toLowerCase()}.`);
  }
  const studentNames = new Set(burnStudents(burn).map((p) => norm(p.name)));
  for (const key of ["instructorInCharge", "safetyOfficer", "ignitionOfficer"]) {
    if (roles[key] && studentNames.has(norm(roles[key]))) problems.push(`The ${labelOf[key].toLowerCase()} is also listed as a student.`);
  }
  return problems;
}

const has = (v) => v !== "" && v !== undefined && v !== null && Number.isFinite(Number(v));

export function weatherProblems(burn = {}, config = BASE) {
  const w = burn.weather || {}; const th = config.thresholds;
  const problems = [];
  if (!w.checkedAt && !w.forecastChecked) problems.push("Check and record the weather for burn day.");
  if (has(th.maxWindMph) && has(w.windMph) && Number(w.windMph) > Number(th.maxWindMph)) problems.push(`Wind ${w.windMph} mph is over the department limit of ${th.maxWindMph} mph.`);
  if (has(th.maxGustMph) && has(w.gustMph) && Number(w.gustMph) > Number(th.maxGustMph)) problems.push(`Gusts of ${w.gustMph} mph are over the department limit of ${th.maxGustMph} mph.`);
  if (has(th.minHumidityPct) && Number(th.minHumidityPct) > 0 && has(w.humidityPct) && Number(w.humidityPct) < Number(th.minHumidityPct)) problems.push(`Relative humidity ${w.humidityPct}% is under the department minimum of ${th.minHumidityPct}%.`);
  if (has(th.maxHeatIndexF) && has(w.heatIndexF) && Number(w.heatIndexF) > Number(th.maxHeatIndexF)) problems.push(`Heat index ${w.heatIndexF}°F is over the department limit of ${th.maxHeatIndexF}°F.`);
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

/** Burn-day items: briefing, walkthrough and the department's pre-burn checks (needed to start, not to approve). */
export function burnDayProblems(burn = {}, config = BASE) {
  const problems = [];
  const students = burnStudents(burn);
  const notBriefed = students.filter((p) => !p.briefed);
  if (notBriefed.length) problems.push(`${notBriefed.length} student${notBriefed.length === 1 ? " hasn't" : "s haven't"} been briefed.`);
  const noWalk = students.filter((p) => !p.walkthrough);
  if (noWalk.length) problems.push(`${noWalk.length} student${noWalk.length === 1 ? " hasn't" : "s haven't"} done the walkthrough.`);
  const open = activeChecks(config.preBurnChecks).filter((c) => c.required && !burn.preBurn?.[c.key]);
  if (open.length) problems.push(`${open.length} pre-burn safety check${open.length === 1 ? "" : "s"} open.`);
  return problems;
}

/**
 * The go/no-go evaluation for a burn plan against the tenant's rules. Returns
 * groups of blockers; the plan can be approved only when every group is empty.
 * Burn-day items are reported separately (they're done on the day).
 */
export function goNoGo(burn = {}, { structure = null, config = BASE } = {}) {
  const groups = [];
  const add = (key, title, problems) => groups.push({ key, title, problems });
  const plan = [];
  if (!String(burn.title || "").trim()) plan.push("Name the burn.");
  if (!burn.date) plan.push("Set the burn date.");
  if (!SITE_TYPES[burn.siteType]) plan.push("Choose the type of site.");
  else if (!config.siteTypes[burn.siteType]) plan.push(`${SITE_TYPES[burn.siteType]} burns aren't allowed under this department's rules.`);
  if (!String(burn.emergencyPlan?.hospital || "").trim()) plan.push("Name the receiving hospital in the emergency plan.");
  if (!String(burn.comms?.primaryChannel || "").trim()) plan.push("Set the training radio channel.");
  if (!String(burn.comms?.emergencyChannel || "").trim()) plan.push("Set the emergency / mayday channel.");
  if (!String(burn.emergencyPlan?.evacSignal || "").trim()) plan.push("Describe the evacuation signal.");
  if (!(burn.evolutionsPlanned > 0) && !(burn.evolutions || []).length) plan.push("Plan the evolutions (scenarios and fire rooms).");
  add("plan", "Plan", plan);

  const site = [];
  const validDays = config.thresholds.inspectionValidDays;
  if (burn.siteType === "acquired") {
    if (!burn.structureId) site.push("Link the acquired structure.");
    else if (!structure) site.push("The linked structure couldn't be found.");
    else {
      if (!["ready", "burned"].includes(structure.status)) site.push(`The structure is ${STRUCTURE_STATUSES[structure.status || "prospect"]?.label.toLowerCase() || "not ready"} — it must be marked ready to burn.`);
      const r = structureReadiness(structure, config, { burnDate: burn.date });
      if (!r.ready) site.push(...r.problems.map((p) => `Structure: ${p}`));
      site.push(...r.timing.map((p) => `Structure: ${p}`));
      for (const key of ["iicInspection", "soInspection"]) {
        const done = structure.items?.[key];
        const who = key === "iicInspection" ? "instructor-in-charge" : "safety officer";
        const age = done?.date && burn.date ? daysBetween(done.date, burn.date) : null;
        if (done?.done && age !== null && validDays !== "" && (age > Number(validDays) || age < 0)) site.push(`The ${who} inspection (${done.date}) must be within ${validDays} days before the burn.`);
      }
      if (structure.status === "burned") site.push("This structure has already been burned and released.");
    }
  } else if (burn.siteType && !String(burn.siteName || burn.resourceId || "").trim()) {
    site.push("Choose the burn building or prop.");
  } else if (burn.siteType && burn.siteInspectionDue && burn.date && burn.siteInspectionDue < burn.date) {
    site.push(`The burn building / prop inspection expired ${burn.siteInspectionDue}.`);
  }
  add("site", "Site", site);

  add("roles", "Command & safety roles", roleProblems(burn, config));
  const ratio = ratioCheck(burn, config);
  add("people", "Students & instructors", [
    ...participantProblems(burn),
    ...(ratio.ok ? [] : [`${ratio.students} students with ${ratio.instructors} instructor${ratio.instructors === 1 ? "" : "s"} is over the ${ratio.max}:1 limit — add ${ratio.needed} more.`]),
  ]);
  add("water", "Water supply", waterSupplyProblems(burn.water));
  const fuel = [];
  if (!burn.fuel?.classAOnly) fuel.push("Confirm the fuel is ordinary Class A material only.");
  if (config.prohibitedFuels.length && !burn.fuel?.noProhibited) fuel.push("Confirm none of the prohibited fuels will be used.");
  if (!String(burn.fuel?.description || "").trim()) fuel.push("Describe the fuel and the load per evolution.");
  add("fuel", "Fuel", fuel);
  add("weather", "Weather", weatherProblems(burn, config));

  const blockers = groups.flatMap((g) => g.problems);
  return { groups, blockers, go: blockers.length === 0, ratio, burnDay: burnDayProblems(burn, config) };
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

export function postBurnProblems(burn = {}, config = BASE) {
  const problems = [];
  const open = activeChecks(config.postBurnChecks).filter((c) => c.required && !burn.postBurn?.[c.key]);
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
  "configVersion", "configStandardRef", "configJurisdiction",
];

/** Fields that may change on an approved plan without sending it back for re-approval (day-of updates). */
export const DAY_OF_FIELDS = ["weather", "participants", "preBurn", "updatedAt", "updatedBy", "history"];

export function canBurnTransition(burn = {}, action, actor = {}, { structure = null, config = BASE, reason = "" } = {}) {
  const t = BURN_TRANSITIONS[action];
  if (!t) return { ok: false, reason: "Unknown action." };
  const status = burn.status || "planning";
  if (!t.from.includes(status)) return { ok: false, reason: `A burn that is ${BURN_STATUSES[status]?.label.toLowerCase() || status} can't do that.` };
  if (t.needs === "approver" && !actor.canApprove) return { ok: false, reason: "Only training approvers can do this." };
  if (t.needs === "editor" && !(actor.canEdit || actor.canApprove)) return { ok: false, reason: "You don't have permission to run burns." };
  if (t.reasonRequired && !String(reason).trim()) return { ok: false, reason: "Give a reason." };
  if (action === "approve") {
    if (actor.uid && actor.uid === burn.createdBy) return { ok: false, reason: "Someone other than the person who wrote the plan must approve it." };
    const g = goNoGo(burn, { structure, config });
    if (!g.go) return { ok: false, reason: `Not ready: ${g.blockers[0]}${g.blockers.length > 1 ? ` (+${g.blockers.length - 1} more)` : ""}` };
  }
  if (action === "start") {
    const g = goNoGo(burn, { structure, config });
    if (!g.go) return { ok: false, reason: `Conditions changed: ${g.blockers[0]}` };
    if (g.burnDay.length) return { ok: false, reason: `Before ignition: ${g.burnDay[0]}` };
    if (burn.date && burn.date !== (actor.today || today0())) return { ok: false, reason: `This burn is planned for ${burn.date}.` };
  }
  if (action === "close") {
    const p = postBurnProblems(burn, config);
    if (p.length) return { ok: false, reason: p[0] };
  }
  return { ok: true, reason: "" };
}

/** What gets stamped on a burn when it's approved: which version of the department's rules it was checked against. */
export function configStamp(config = BASE) {
  return {
    configVersion: config.version || 0,
    configStandardRef: config.jurisdiction.standardRef || "",
    configJurisdiction: [config.jurisdiction.ahj, config.jurisdiction.county, config.jurisdiction.state].filter(Boolean).join(", "),
  };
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
    standardsRef: [burn.configStandardRef || burn.standardRef, burn.configJurisdiction].filter(Boolean).join(" — "),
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
