/**
 * Plain data for the parity modules (docs/parity/PLAN.md): plan module keys, permission
 * keys with their System Admin labels, and built-in role defaults. No React here: the
 * role defaults are read by Node tests and by functions/lib/defaultRolePermissions.json's
 * generator. The menu and page registry is src/data/parityModules.js.
 */

/** New plan modules (src/data/adminRegistry.js ADMIN_MODULE_OPTIONS, functions/lib/moduleCatalog.js). */
export const PARITY_MODULE_OPTIONS = [
  { key: "ppe", label: "PPE & SCBA (NFPA 1850 gear lifecycle)" },
  { key: "investigations", label: "Fire Investigations" },
  { key: "aiAgents", label: "AI Agents (report agent, dispatch audio, board reports, culture and community feedback)" },
];

/** Desktop and Employee Portal page name -> plan module (adminRegistry NAV_MODULE_MAP). */
export const PARITY_NAV_MODULES = {
  "After Action Reviews": "nerisFireReports",
  "Fire Investigations": "investigations",
  "Dispatch Audio": "aiAgents",
  "Controlled Substances": "emsManagement",
  "EMS Performance": "ems",
  "PPE & Gear": "ppe",
  "SCBA": "ppe",
  "Permits": "inspections",
  "Plan Review": "inspections",
  "Response Performance": "analytics",
  "Accreditation & ISO": "analytics",
  "Board Reports": "aiAgents",
  "Culture Check": "aiAgents",
  "Community Feedback": "aiAgents",
  "Document Capture": "aiAgents",
  "Incident Videos": "aiAgents",
  "Health & Exposure": "personnel",
  "My PPE": "ppe",
  "My Exposures": "personnel",
  "My Incident Responses": "nerisFireReports",
  "My After Action Reviews": "nerisFireReports",
  "My Check-in": "aiAgents",
};

/** Page name -> permissions, any one of which opens it (empty = any member). */
export const PARITY_PAGE_ANY_OF = {
  "After Action Reviews": ["viewAfterActionReviews", "manageAfterActionReviews"],
  "Fire Investigations": ["viewInvestigations", "manageInvestigations"],
  "Dispatch Audio": ["transcribeDispatchAudio"],
  "Controlled Substances": ["viewControlledSubstances", "useControlledSubstances", "manageControlledSubstances"],
  "EMS Performance": ["viewEmsPerformance"],
  "PPE & Gear": ["viewPpe", "servicePpe", "managePpe"],
  "SCBA": ["viewPpe", "servicePpe", "managePpe"],
  "Permits": ["viewPermits", "managePermits", "viewInspections"],
  "Plan Review": ["viewPlanReviews", "reviewPlans", "viewInspections"],
  "Response Performance": ["viewResponsePerformance"],
  "Accreditation & ISO": ["viewAccreditationReports"],
  "Board Reports": ["viewBoardReports", "manageBoardReports"],
  "Culture Check": ["viewCultureInsights", "manageCultureCheck"],
  "Community Feedback": ["viewCommunityFeedback", "manageCommunityFeedback"],
  "Document Capture": ["useAiAgents"],
  "Incident Videos": ["useAiAgents"],
  "Health & Exposure": ["viewExposureRecords", "manageExposureRecords"],
  "My PPE": [],
  // Every member sees their own exposure and health records (exposureMemberHistory);
  // reporting and adding records inside the page need reportExposure.
  "My Exposures": [],
  "My Incident Responses": [],
  // Participants and action item owners act on their own reviews without an AAR permission
  // (the afterActionReviews callable's mine / submitInput / updateItem only need membership).
  "My After Action Reviews": [],
  "My Check-in": [],
};

/** Permission keys, their System Admin labels and groups. */
export const PARITY_PERMISSION_GROUPS = [
  { label: "PPE & SCBA (NFPA 1850)", keys: {
    viewPpe: "View PPE and SCBA inventory, assignments and service history",
    servicePpe: "Record PPE and SCBA inspections, cleanings, repairs and tests",
    managePpe: "Manage PPE and SCBA: inventory, assignments, retirement, service providers, work orders, billing and settings",
  } },
  { label: "Health & Exposure", keys: {
    reportExposure: "Report your own exposures and add your own health records (every member sees their own records)",
    viewExposureRecords: "View every member's exposure and health records",
    manageExposureRecords: "Manage exposure and health records: follow-up, medical evaluations and physicals",
  } },
  { label: "Fire Investigations", keys: {
    viewInvestigations: "View fire investigation case files",
    manageInvestigations: "Open and work fire investigations: origin and cause, evidence and chain of custody, interviews",
  } },
  { label: "After Action Reviews", keys: {
    viewAfterActionReviews: "View after action reviews",
    manageAfterActionReviews: "Start, facilitate and publish after action reviews and assign their action items",
  } },
  { label: "Permits & Plan Review", keys: {
    viewPermits: "View permits and permit applications",
    managePermits: "Process permits: review applications, collect fees, issue, renew and revoke",
    viewPlanReviews: "View plan review submittals",
    reviewPlans: "Review construction and fire protection plans: comments, approvals and resubmittals",
  } },
  { label: "Controlled Substances", keys: {
    viewControlledSubstances: "View the controlled substances ledger, safes and counts",
    useControlledSubstances: "Record controlled substance administration, waste and counts, and witness them",
    manageControlledSubstances: "Manage controlled substances: receiving, safes and seals, discrepancies and DEA records",
  } },
  { label: "Reports & Analytics", keys: {
    viewResponsePerformance: "View response performance (NFPA 1710/1720), response time anomalies and standards of cover",
    viewAccreditationReports: "View accreditation reports (ISO and CFAI)",
    viewEmsPerformance: "View EMS performance and QA dashboards",
    manageResponsePerformance: "Manage response performance: refresh figures, set benchmarks and review response time flags",
  } },
  { label: "AI Agents", keys: {
    useAiAgents: "Use AI agents: the NERIS report agent, in-app chat, document capture and incident videos",
    transcribeDispatchAudio: "Transcribe dispatch audio and turn it into draft reports",
    viewBoardReports: "View monthly board reports",
    manageBoardReports: "Generate, edit and publish monthly board reports",
    viewCultureInsights: "View Culture Check results (summaries only; never individual answers)",
    manageCultureCheck: "Run Culture Check: open check-in rounds and choose who is invited",
    viewCommunityFeedback: "View community feedback from residents and patients",
    manageCommunityFeedback: "Manage community feedback: surveys, sending rules and replies",
  } },
];

export const PARITY_PERMISSION_LABELS = Object.assign({}, ...PARITY_PERMISSION_GROUPS.map((g) => g.keys));
export const PARITY_PERMISSION_KEYS = Object.keys(PARITY_PERMISSION_LABELS);

const ALL = Object.fromEntries(PARITY_PERMISSION_KEYS.map((k) => [k, true]));
const pick = (...keys) => Object.fromEntries(keys.map((k) => [k, true]));

/** Built-in role defaults for the new permissions (spread into src/data/defaultRoles.js). */
export const PARITY_ROLE_DEFAULTS = {
  creator: ALL,
  fireChief: ALL,
  battalionChief: pick(
    "viewPpe", "servicePpe", "managePpe",
    "reportExposure", "viewExposureRecords",
    "viewInvestigations", "manageInvestigations",
    "viewAfterActionReviews", "manageAfterActionReviews",
    "viewPermits", "viewPlanReviews",
    "viewControlledSubstances", "useControlledSubstances",
    "viewResponsePerformance", "viewAccreditationReports", "viewEmsPerformance", "manageResponsePerformance",
    "useAiAgents", "transcribeDispatchAudio", "viewBoardReports", "manageBoardReports", "viewCommunityFeedback",
  ),
  companyOfficer: pick(
    "viewPpe", "servicePpe",
    "reportExposure",
    "viewAfterActionReviews", "manageAfterActionReviews",
    "viewPermits", "viewPlanReviews",
    "viewControlledSubstances", "useControlledSubstances",
    "viewResponsePerformance",
    "useAiAgents", "transcribeDispatchAudio", "viewCommunityFeedback",
  ),
  firefighter: pick(
    "reportExposure",
    "viewAfterActionReviews",
    "useControlledSubstances",
    "useAiAgents",
  ),
  readOnly: pick(
    "viewPpe", "viewAfterActionReviews", "viewPermits", "viewPlanReviews", "viewControlledSubstances",
    "viewResponsePerformance", "viewAccreditationReports", "viewEmsPerformance", "viewBoardReports",
  ),
  itAdmin: pick("viewPpe", "reportExposure"),
};
