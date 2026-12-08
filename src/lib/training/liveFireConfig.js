/**
 * Live Fire configuration — one per tenant (department).
 *
 * Stored at departments/{id}/trainingSettings/main.liveFire. Every checklist,
 * role, limit, notice lead time and regulatory citation the Live Fire module
 * enforces comes from here, so each department matches its own state and local
 * rules and the edition of the standard it has adopted. A department with no saved
 * configuration runs on BASELINE until its training officer reviews and saves one.
 *
 * BASELINE wording is Forge Responder's own. It is a starting point, not text from
 * NFPA 1403 / NFPA 1400 or any state rule, and it carries no state-specific lead
 * times: those are entered per tenant with their citation.
 *
 * A few items drive workflow logic and are "locked" (they can be renamed, cited and
 * given lead times, but not removed or made optional): the owner agreement, the two
 * final inspections, and the instructor-in-charge, safety officer and ignition
 * officer roles.
 */

export const CONFIG_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------- baseline

const it = (key, label, opts = {}) => ({ key, label, required: !opts.optional, ref: false, dated: false, expires: false, leadDays: "", leadBasis: "calendar", hint: "", citation: "", ...opts, optional: undefined });
const chk = (key, label, opts = {}) => ({ key, label, required: true, citation: "", ...opts });

export const BASELINE_STRUCTURE_SECTIONS = [
  {
    key: "legal", title: "Acquisition & legal",
    items: [
      it("ownerAgreement", "Signed owner permission / donation agreement on file", { ref: true, locked: true }),
      it("proofOfOwnership", "Ownership verified (deed, tax roll or title)", { ref: true }),
      it("liabilityRelease", "Hold-harmless / liability release signed by the owner"),
      it("insuranceNotified", "Owner's property insurance cancelled or insurer notified in writing"),
      it("lienholderConsent", "Mortgage holder / lienholder consent obtained", { optional: true }),
      it("demolitionAgreed", "Responsibility for post-burn demolition, debris and foundation removal agreed in writing"),
      it("legalReview", "Agreement reviewed by the jurisdiction's attorney", { optional: true }),
    ],
  },
  {
    key: "permits", title: "Permits & notifications",
    items: [
      it("burnPermit", "Burn / open-burning permit issued", { ref: true, expires: true }),
      it("airQuality", "Air-quality / environmental agency notified or approval received", { ref: true }),
      it("asbestosNotice", "Asbestos / demolition notification filed with the regulating agency", { ref: true, hint: "Enter your state's required notice period as a lead time, with its citation." }),
      it("buildingOfficial", "Building official notified; demolition permit obtained if required", { ref: true }),
      it("neighbors", "Adjacent owners and residents notified of the burn date"),
      it("dispatch", "Dispatch / communications center notified"),
      it("lawEnforcement", "Law enforcement notified for traffic and scene control"),
      it("mutualAid", "Neighboring and mutual-aid departments notified", { optional: true }),
      it("roadClosure", "Road closure or traffic-control plan approved", { optional: true, ref: true }),
      it("publicInfo", "Public information release issued", { optional: true }),
    ],
  },
  {
    key: "environmental", title: "Environmental & hazards",
    items: [
      it("asbestosSurvey", "Asbestos inspection by an accredited inspector completed", { ref: true }),
      it("asbestosClear", "Asbestos-containing material abated, or confirmed not present"),
      it("leadPaint", "Lead-based paint evaluated", { optional: true }),
      it("hazmatRemoved", "Hazardous materials removed (fuels, chemicals, pesticides, paints, batteries)"),
      it("tanksCylinders", "Fuel tanks and propane / compressed-gas cylinders removed or made safe"),
      it("refrigerantsMercury", "Refrigerants, mercury devices and fluorescent lamps removed", { optional: true }),
      it("wellsSeptic", "Wells, cisterns and septic tanks located, covered and marked"),
      it("pests", "Structure checked for animals and insect nests", { optional: true }),
    ],
  },
  {
    key: "utilities", title: "Utilities",
    items: [
      it("electric", "Electric service disconnected by the utility (not just the main breaker)", { ref: true }),
      it("gas", "Natural gas / propane shut off and meter or tank removed by the provider", { ref: true }),
      it("water", "Water service status confirmed (shut off, or kept for training with backflow protection)"),
      it("telecom", "Telephone, cable and internet services disconnected", { ref: true }),
      it("overheadLines", "Overhead lines near the structure de-energized, relocated or protected"),
    ],
  },
  {
    key: "preparation", title: "Structure preparation",
    items: [
      it("structuralAssessment", "Structural condition assessed (floors, walls, roof, stairs, porches)"),
      it("floorOpenings", "Holes in floors and walls repaired; openings to lower levels secured"),
      it("stairs", "Stairs and railings sound and in place"),
      it("exitPaths", "At least two exit paths identified and kept clear from every fire room and the floor above"),
      it("openings", "Doors and windows operable for ventilation and egress; unused openings secured"),
      it("interiorFinishes", "Combustible finishes not part of the planned fire load removed (carpet, padding, low-density board, foam, plastics)"),
      it("debris", "Furniture, trash and debris removed from the structure and yard"),
      it("voids", "Attics and concealed spaces checked; voids opened or protected against hidden fire travel"),
      it("basement", "Basement and crawl spaces secured or made inaccessible"),
      it("chimneys", "Chimneys and masonry checked for collapse hazard"),
      it("fireRooms", "Fire rooms designated and marked; adjoining rooms checked"),
      it("collapseZone", "Collapse zone established and marked"),
      it("roofVent", "Roof checked; ventilation openings pre-cut", { optional: true }),
    ],
  },
  {
    key: "site", title: "Exposures & site",
    items: [
      it("exposuresIdentified", "Exposures identified (buildings, vehicles, lines, vegetation)"),
      it("exposureProtection", "Exposure protection planned (lines, wetting, covers, removal)"),
      it("vegetation", "Trees, brush and grass near the structure cleared or protected"),
      it("apparatusLayout", "Apparatus access, staging and parking laid out away from the collapse zone"),
      it("waterSources", "Water sources located and verified (hydrants flowed, drafting sites checked)"),
      it("smokeImpact", "Smoke impact on roads, schools, hospitals and neighbors reviewed"),
      it("siteSecurity", "Site secured against trespass between preparation and burn day"),
      it("sitePlan", "Site plan drawn (structure, exposures, apparatus, water, zones, rehab, EMS)"),
    ],
  },
  {
    key: "final", title: "Final inspection",
    items: [
      it("iicInspection", "Final pre-burn inspection by the instructor-in-charge", { dated: true, locked: true }),
      it("soInspection", "Final pre-burn inspection by the safety officer", { dated: true, locked: true }),
      it("beforePhotos", "Before photos taken of each side and every fire room"),
    ],
  },
];

export const BASELINE_ROLES = [
  { key: "instructorInCharge", label: "Instructor-in-charge", required: true, locked: true },
  { key: "safetyOfficer", label: "Safety officer", required: true, locked: true },
  { key: "ignitionOfficer", label: "Ignition officer", required: true, locked: true },
  { key: "waterSupplyOfficer", label: "Water supply officer", required: true },
  { key: "accountabilityOfficer", label: "Accountability officer", required: true },
  { key: "ricLeader", label: "Rapid intervention crew leader", required: true },
  { key: "emsLead", label: "EMS standby (unit / lead)", required: true },
  { key: "rehabLead", label: "Rehab", required: false },
  { key: "pio", label: "Public information / scene control", required: false },
];

export const BASELINE_PREBURN = [
  chk("ppeInspected", "Every participant's PPE and SCBA inspected; SCBA cylinders full"),
  chk("accountabilityInUse", "Accountability system in use (tags / board / electronic)"),
  chk("ricInPlace", "Rapid intervention crew staffed, equipped and in position"),
  chk("emsOnScene", "EMS unit on scene and assigned to the burn only"),
  chk("waterFlowed", "Attack and backup lines charged and flowed from their sources"),
  chk("commsChecked", "Radio check on the training and emergency channels"),
  chk("evacSignal", "Evacuation / emergency signal demonstrated to everyone"),
  chk("rehabSet", "Rehab area set up with shade, fluids and medical monitoring"),
  chk("decontSet", "Gross decontamination station set up"),
  chk("collapseZoneMarked", "Collapse zone and hot zone marked; spectators kept out"),
  chk("fuelInspected", "Fuel inspected: only approved materials, none of the prohibited ones"),
  chk("oneFireRule", "Everyone briefed: one fire at a time, no fire in an exit path, no ignition without the IIC's order"),
];

export const BASELINE_POSTBURN = [
  chk("fireOut", "All fire extinguished and overhauled; structure checked for extension"),
  chk("postBurnInspection", "Post-burn inspection of the structure / prop completed"),
  chk("par", "Final personnel accountability report — all accounted for"),
  chk("grossDecon", "Gross decontamination performed on scene"),
  chk("gearBagged", "Contaminated gear bagged and sent for cleaning"),
  chk("hygiene", "Participants washed / showered and changed clothes promptly"),
  chk("exposureLogged", "Exposure recorded for every participant"),
  chk("medicalCheck", "Post-burn medical check / rehab release for every participant"),
  chk("debrief", "Debrief / after-action review held"),
  chk("siteSecured", "Site secured; fire watch or owner hand-back arranged"),
];

export const BASELINE_CONFIG = {
  schemaVersion: CONFIG_SCHEMA_VERSION,
  version: 0,
  jurisdiction: {
    state: "", county: "", ahj: "", standardRef: "NFPA 1403 (2018) / NFPA 1400 Ch. 16–21",
    regulations: [], notes: "", reviewedBy: "", reviewedOn: "", reviewEveryDays: 365,
  },
  thresholds: {
    maxStudentsPerInstructor: 5,
    maxWindMph: 15,
    maxGustMph: "",
    minHumidityPct: "",
    maxHeatIndexF: "",
    inspectionValidDays: 7,
  },
  siteTypes: { acquired: true, burnBuilding: true, gasProp: true, exterior: true },
  constructionTypes: [
    "Wood frame", "Balloon frame", "Ordinary (masonry walls, wood interior)", "Masonry / block", "Brick veneer", "Metal",
    "Manufactured / mobile home", "Mixed", "Unknown",
  ],
  disallowedConstruction: [],
  prohibitedFuels: [
    "Flammable or combustible liquids (gasoline, diesel, kerosene, accelerants)",
    "Pressure-treated wood",
    "Rubber, tires and plastics",
    "Polyurethane foam and upholstered furniture",
    "Straw or hay treated with pesticides or harmful chemicals",
    "Materials of unknown composition",
  ],
  structureSections: BASELINE_STRUCTURE_SECTIONS,
  roles: BASELINE_ROLES,
  exclusiveRoles: [
    ["safetyOfficer", "instructorInCharge"],
    ["safetyOfficer", "ignitionOfficer"],
    ["safetyOfficer", "ricLeader"],
    ["ignitionOfficer", "instructorInCharge"],
  ],
  preBurnChecks: BASELINE_PREBURN,
  postBurnChecks: BASELINE_POSTBURN,
};

export const LOCKED_ITEM_KEYS = ["ownerAgreement", "iicInspection", "soInspection"];
export const LOCKED_ROLE_KEYS = ["instructorInCharge", "safetyOfficer", "ignitionOfficer"];

// ---------------------------------------------------------------- normalize

const str = (v) => (v === undefined || v === null ? "" : String(v));
const numOrBlank = (v) => (v === "" || v === null || v === undefined || !Number.isFinite(Number(v)) || Number(v) < 0 ? "" : Number(v));
const list = (v, fallback) => (Array.isArray(v) ? v : fallback);
const clone = (v) => JSON.parse(JSON.stringify(v));

function normItem(raw = {}, baseline = null) {
  const locked = LOCKED_ITEM_KEYS.includes(raw.key) || Boolean(baseline?.locked);
  return {
    key: str(raw.key),
    label: str(raw.label) || baseline?.label || str(raw.key),
    required: locked ? true : raw.required !== false,
    active: locked ? true : raw.active !== false,
    ref: Boolean(raw.ref),
    dated: Boolean(raw.dated) || ["iicInspection", "soInspection"].includes(raw.key),
    expires: Boolean(raw.expires),
    leadDays: numOrBlank(raw.leadDays),
    leadBasis: raw.leadBasis === "business" ? "business" : "calendar",
    hint: str(raw.hint),
    citation: str(raw.citation),
    locked,
  };
}

function normCheck(raw = {}) {
  return { key: str(raw.key), label: str(raw.label) || str(raw.key), required: raw.required !== false, active: raw.active !== false, citation: str(raw.citation) };
}

/** The tenant's configuration with every gap filled from BASELINE. Pass the trainingSettings/main doc. */
export function liveFireConfig(settings = {}) {
  const raw = settings?.liveFire || {};
  const base = BASELINE_CONFIG;
  const sections = list(raw.structureSections, base.structureSections).map((s) => ({
    key: str(s.key), title: str(s.title) || str(s.key), active: s.active !== false,
    items: list(s.items, []).map((i) => normItem(i, findBaselineItem(i.key))),
  }));
  // Locked items can't disappear: put any missing one back in its baseline section.
  for (const key of LOCKED_ITEM_KEYS) {
    if (!sections.some((s) => s.items.some((i) => i.key === key))) {
      const home = base.structureSections.find((s) => s.items.some((i) => i.key === key));
      let target = sections.find((s) => s.key === home.key);
      if (!target) { target = { key: home.key, title: home.title, active: true, items: [] }; sections.push(target); }
      target.items.push(normItem(home.items.find((i) => i.key === key)));
    }
  }
  for (const s of sections) if (s.items.some((i) => i.locked)) s.active = true;
  const roles = list(raw.roles, base.roles).map((r) => ({
    key: str(r.key), label: str(r.label) || str(r.key), locked: LOCKED_ROLE_KEYS.includes(r.key),
    required: LOCKED_ROLE_KEYS.includes(r.key) ? true : r.required !== false, active: LOCKED_ROLE_KEYS.includes(r.key) ? true : r.active !== false,
  }));
  for (const key of LOCKED_ROLE_KEYS) if (!roles.some((r) => r.key === key)) roles.unshift({ ...base.roles.find((r) => r.key === key), active: true });
  const roleKeys = new Set(roles.map((r) => r.key));
  const th = { ...base.thresholds, ...(raw.thresholds || {}) };
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    version: Number(raw.version) || 0,
    configured: Boolean(raw.version),
    updatedAt: str(raw.updatedAt),
    updatedByName: str(raw.updatedByName),
    jurisdiction: {
      ...base.jurisdiction, ...(raw.jurisdiction || {}),
      regulations: list(raw.jurisdiction?.regulations, []).map((r) => ({ name: str(r.name), citation: str(r.citation), url: str(r.url), notes: str(r.notes) })),
      reviewEveryDays: numOrBlank(raw.jurisdiction?.reviewEveryDays ?? base.jurisdiction.reviewEveryDays),
    },
    thresholds: {
      maxStudentsPerInstructor: Number(th.maxStudentsPerInstructor) > 0 ? Number(th.maxStudentsPerInstructor) : base.thresholds.maxStudentsPerInstructor,
      maxWindMph: numOrBlank(th.maxWindMph),
      maxGustMph: numOrBlank(th.maxGustMph),
      minHumidityPct: numOrBlank(th.minHumidityPct),
      maxHeatIndexF: numOrBlank(th.maxHeatIndexF),
      inspectionValidDays: numOrBlank(th.inspectionValidDays),
    },
    siteTypes: { ...base.siteTypes, ...(raw.siteTypes || {}) },
    constructionTypes: list(raw.constructionTypes, base.constructionTypes).map(str).filter(Boolean),
    disallowedConstruction: list(raw.disallowedConstruction, base.disallowedConstruction).map(str).filter(Boolean),
    prohibitedFuels: list(raw.prohibitedFuels, base.prohibitedFuels).map(str).filter(Boolean),
    structureSections: sections,
    roles,
    exclusiveRoles: list(raw.exclusiveRoles, base.exclusiveRoles).filter((p) => Array.isArray(p) && p.length === 2 && p[0] !== p[1] && roleKeys.has(p[0]) && roleKeys.has(p[1])),
    preBurnChecks: list(raw.preBurnChecks, base.preBurnChecks).map(normCheck),
    postBurnChecks: list(raw.postBurnChecks, base.postBurnChecks).map(normCheck),
  };
}

function findBaselineItem(key) {
  for (const s of BASELINE_STRUCTURE_SECTIONS) for (const i of s.items) if (i.key === key) return i;
  return null;
}

/** Active checklist items, flattened with their section. */
export function configItems(config) {
  return config.structureSections.filter((s) => s.active !== false).flatMap((s) => s.items.filter((i) => i.active !== false).map((i) => ({ ...i, section: s.key, sectionTitle: s.title })));
}

export const activeRoles = (config) => config.roles.filter((r) => r.active !== false);
export const activeChecks = (checks) => checks.filter((c) => c.active !== false);

/** What a saved document looks like (drops derived flags). */
export function serializeConfig(config, actor = {}) {
  const c = clone(config);
  delete c.configured;
  for (const s of c.structureSections) for (const i of s.items) delete i.locked;
  for (const r of c.roles) delete r.locked;
  return { ...c, version: (Number(config.version) || 0) + 1, updatedAt: new Date().toISOString(), updatedBy: actor.uid || "", updatedByName: actor.name || "" };
}

// ---------------------------------------------------------------- validate, keys, import / export

export function makeKey(label, taken = []) {
  const base = String(label || "item").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").slice(0, 4)
    .map((w, i) => (i ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join("") || "item";
  let key = base; let n = 2;
  const set = new Set(taken);
  while (set.has(key)) { key = `${base}${n}`; n += 1; }
  return key;
}

export function allKeys(config) {
  return [
    ...config.structureSections.map((s) => s.key), ...config.structureSections.flatMap((s) => s.items.map((i) => i.key)),
    ...config.roles.map((r) => r.key), ...config.preBurnChecks.map((c) => c.key), ...config.postBurnChecks.map((c) => c.key),
  ];
}

/** Problems that must be fixed before a configuration is saved. */
export function configProblems(config) {
  const problems = [];
  const dupes = (keys, what) => {
    const seen = new Set();
    for (const k of keys) { if (!k) problems.push(`A ${what} has no key.`); else if (seen.has(k)) problems.push(`Two ${what}s share the key "${k}".`); seen.add(k); }
  };
  dupes(config.structureSections.map((s) => s.key), "section");
  dupes(config.structureSections.flatMap((s) => s.items.map((i) => i.key)), "checklist item");
  dupes(config.roles.map((r) => r.key), "role");
  dupes(config.preBurnChecks.map((c) => c.key), "pre-burn check");
  dupes(config.postBurnChecks.map((c) => c.key), "post-burn check");
  for (const s of config.structureSections) {
    if (!String(s.title).trim()) problems.push("Every section needs a title.");
    for (const i of s.items) {
      if (!String(i.label).trim()) problems.push(`An item in "${s.title}" has no wording.`);
      if (i.leadDays !== "" && !(Number(i.leadDays) >= 0)) problems.push(`"${i.label}": the lead time must be a number of days.`);
    }
  }
  for (const r of config.roles) if (!String(r.label).trim()) problems.push("Every role needs a name.");
  for (const c of [...config.preBurnChecks, ...config.postBurnChecks]) if (!String(c.label).trim()) problems.push("Every check needs wording.");
  if (!Object.values(config.siteTypes).some(Boolean)) problems.push("Allow at least one type of burn site.");
  if (!(Number(config.thresholds.maxStudentsPerInstructor) > 0)) problems.push("Set the maximum students per instructor.");
  return [...new Set(problems)];
}

/** Configuration to share with another department (no tenant metadata). */
export function exportConfig(config) {
  const c = serializeConfig(config);
  delete c.updatedAt; delete c.updatedBy; delete c.updatedByName; c.version = 0;
  return JSON.stringify({ kind: "forge-responder/live-fire-config", schemaVersion: CONFIG_SCHEMA_VERSION, exportedAt: new Date().toISOString(), config: c }, null, 2);
}

/** Parse an exported file. Returns { config, problems }. The current version number is kept. */
export function importConfig(text, current = null) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { config: null, problems: ["That file isn't valid JSON."] }; }
  const body = parsed?.kind === "forge-responder/live-fire-config" ? parsed.config : parsed?.liveFire || parsed;
  if (!body || typeof body !== "object" || !Array.isArray(body.structureSections)) return { config: null, problems: ["That file isn't a Live Fire configuration export."] };
  const config = liveFireConfig({ liveFire: { ...body, version: current?.version || 0 } });
  return { config, problems: configProblems(config) };
}

// ---------------------------------------------------------------- dates

export function addDays(iso, days) {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t)) return "";
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

/** `days` business days (Mon–Fri) before `iso`. Holidays aren't known; add them to the lead time if your rule excludes them. */
export function subtractBusinessDays(iso, days) {
  let t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t)) return "";
  let left = Number(days) || 0;
  while (left > 0) {
    t -= 86400000;
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  return new Date(t).toISOString().slice(0, 10);
}

/** The latest date an item may be completed for a burn on `burnDate`, or "" if it has no lead time. */
export function itemDueBy(item, burnDate) {
  if (!burnDate || item.leadDays === "" || item.leadDays === undefined) return "";
  return item.leadBasis === "business" ? subtractBusinessDays(burnDate, item.leadDays) : addDays(burnDate, -Number(item.leadDays));
}

export function daysBetween(a, b) {
  const d1 = Date.parse(`${a}T00:00:00Z`); const d2 = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(d1) || !Number.isFinite(d2)) return null;
  return Math.round((d2 - d1) / 86400000);
}

/** Is the department's rule set due for its periodic regulatory review? */
export function reviewDue(config, today = new Date().toISOString().slice(0, 10)) {
  if (!config.configured) return { due: true, reason: "Live fire rules haven't been reviewed for this department yet — the Forge Responder baseline is in use." };
  const every = Number(config.jurisdiction.reviewEveryDays);
  const on = config.jurisdiction.reviewedOn;
  if (!on) return { due: true, reason: "Record who reviewed the live fire rules against local regulations, and when." };
  if (every && daysBetween(on, today) > every) return { due: true, reason: `The live fire rules were last reviewed ${on}; they're due for review every ${every} days.` };
  return { due: false, reason: "" };
}
