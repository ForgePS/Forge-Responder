// GENERATED from src/lib/departmentShell.js by scripts/build-functions-shared.mjs. Do not edit.
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
//#region src/data/parityPermissions.js
/**
* Plain data for the parity modules (docs/parity/PLAN.md): plan module keys, permission
* keys with their System Admin labels, and built-in role defaults. No React here: the
* role defaults are read by Node tests and by functions/lib/defaultRolePermissions.json's
* generator. The menu and page registry is src/data/parityModules.js.
*/
/** New plan modules (src/data/adminRegistry.js ADMIN_MODULE_OPTIONS, functions/lib/moduleCatalog.js). */
const PARITY_MODULE_OPTIONS = [
	{
		key: "ppe",
		label: "PPE & SCBA (NFPA 1850 gear lifecycle)"
	},
	{
		key: "investigations",
		label: "Fire Investigations"
	},
	{
		key: "aiAgents",
		label: "AI Agents (report agent, dispatch audio, board reports, culture and community feedback)"
	}
];
/** Desktop and Employee Portal page name -> plan module (adminRegistry NAV_MODULE_MAP). */
const PARITY_NAV_MODULES = {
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
	"My Check-in": "aiAgents"
};
/** Permission keys, their System Admin labels and groups. */
const PARITY_PERMISSION_GROUPS = [
	{
		label: "PPE & SCBA (NFPA 1850)",
		keys: {
			viewPpe: "View PPE and SCBA inventory, assignments and service history",
			servicePpe: "Record PPE and SCBA inspections, cleanings, repairs and tests",
			managePpe: "Manage PPE and SCBA: inventory, assignments, retirement, service providers, work orders, billing and settings"
		}
	},
	{
		label: "Health & Exposure",
		keys: {
			reportExposure: "Report your own exposures and add your own health records (every member sees their own records)",
			viewExposureRecords: "View every member's exposure and health records",
			manageExposureRecords: "Manage exposure and health records: follow-up, medical evaluations and physicals"
		}
	},
	{
		label: "Fire Investigations",
		keys: {
			viewInvestigations: "View fire investigation case files",
			manageInvestigations: "Open and work fire investigations: origin and cause, evidence and chain of custody, interviews"
		}
	},
	{
		label: "After Action Reviews",
		keys: {
			viewAfterActionReviews: "View after action reviews",
			manageAfterActionReviews: "Start, facilitate and publish after action reviews and assign their action items"
		}
	},
	{
		label: "Permits & Plan Review",
		keys: {
			viewPermits: "View permits and permit applications",
			managePermits: "Process permits: review applications, collect fees, issue, renew and revoke",
			viewPlanReviews: "View plan review submittals",
			reviewPlans: "Review construction and fire protection plans: comments, approvals and resubmittals"
		}
	},
	{
		label: "Controlled Substances",
		keys: {
			viewControlledSubstances: "View the controlled substances ledger, safes and counts",
			useControlledSubstances: "Record controlled substance administration, waste and counts, and witness them",
			manageControlledSubstances: "Manage controlled substances: receiving, safes and seals, discrepancies and DEA records"
		}
	},
	{
		label: "Reports & Analytics",
		keys: {
			viewResponsePerformance: "View response performance (NFPA 1710/1720), response time anomalies and standards of cover",
			viewAccreditationReports: "View accreditation reports (ISO and CFAI)",
			viewEmsPerformance: "View EMS performance and QA dashboards",
			manageResponsePerformance: "Manage response performance: refresh figures, set benchmarks and review response time flags"
		}
	},
	{
		label: "AI Agents",
		keys: {
			useAiAgents: "Use AI agents: the NERIS report agent, in-app chat, document capture and incident videos",
			transcribeDispatchAudio: "Transcribe dispatch audio and turn it into draft reports",
			viewBoardReports: "View monthly board reports",
			manageBoardReports: "Generate, edit and publish monthly board reports",
			viewCultureInsights: "View Culture Check results (summaries only; never individual answers)",
			manageCultureCheck: "Run Culture Check: open check-in rounds and choose who is invited",
			viewCommunityFeedback: "View community feedback from residents and patients",
			manageCommunityFeedback: "Manage community feedback: surveys, sending rules and replies"
		}
	}
];
const PARITY_PERMISSION_LABELS = Object.assign({}, ...PARITY_PERMISSION_GROUPS.map((g) => g.keys));
const PARITY_PERMISSION_KEYS = Object.keys(PARITY_PERMISSION_LABELS);
const ALL = Object.fromEntries(PARITY_PERMISSION_KEYS.map((k) => [k, true]));
const pick$1 = (...keys) => Object.fromEntries(keys.map((k) => [k, true]));
/** Built-in role defaults for the new permissions (spread into src/data/defaultRoles.js). */
const PARITY_ROLE_DEFAULTS = {
	creator: ALL,
	fireChief: ALL,
	battalionChief: pick$1("viewPpe", "servicePpe", "managePpe", "reportExposure", "viewExposureRecords", "viewInvestigations", "manageInvestigations", "viewAfterActionReviews", "manageAfterActionReviews", "viewPermits", "viewPlanReviews", "viewControlledSubstances", "useControlledSubstances", "viewResponsePerformance", "viewAccreditationReports", "viewEmsPerformance", "manageResponsePerformance", "useAiAgents", "transcribeDispatchAudio", "viewBoardReports", "manageBoardReports", "viewCommunityFeedback"),
	companyOfficer: pick$1("viewPpe", "servicePpe", "reportExposure", "viewAfterActionReviews", "manageAfterActionReviews", "viewPermits", "viewPlanReviews", "viewControlledSubstances", "useControlledSubstances", "viewResponsePerformance", "useAiAgents", "transcribeDispatchAudio", "viewCommunityFeedback"),
	firefighter: pick$1("reportExposure", "viewAfterActionReviews", "useControlledSubstances", "useAiAgents"),
	readOnly: pick$1("viewPpe", "viewAfterActionReviews", "viewPermits", "viewPlanReviews", "viewControlledSubstances", "viewResponsePerformance", "viewAccreditationReports", "viewEmsPerformance", "viewBoardReports"),
	itAdmin: pick$1("viewPpe", "reportExposure")
};
//#endregion
//#region src/data/defaultRoles.js
const defaultRoles = [
	{
		id: "creator",
		name: "Creator",
		description: "FORGE platform owner with access to all department branches",
		permissions: {
			...PARITY_ROLE_DEFAULTS.creator,
			viewEmsInventory: true,
			viewEmsEquipment: true,
			viewEmsMedications: true,
			useEmsMedications: true,
			manageEmsMedications: true,
			viewEmsCheckoffs: true,
			runEmsCheckoffs: true,
			signOffEmsCheckoffs: true,
			manageEmsCheckoffs: true,
			checkEmsEquipment: true,
			transferEmsEquipment: true,
			manageEmsEquipment: true,
			useEmsSupplies: true,
			manageEmsInventory: true,
			approveEmsInventoryAdjustments: true,
			manageEmsSettings: true,
			viewEmsAudit: true,
			isPlatformCreator: true,
			accessAllDepartments: true,
			manageDepartments: true,
			switchDepartments: true,
			manageUsers: true,
			manageRoles: true,
			managePermissions: true,
			manageDropdowns: true,
			manageSystemSettings: true,
			viewAuditLogs: true,
			viewPersonnel: true,
			editPersonnel: true,
			viewCertifications: true,
			editCertifications: true,
			viewTraining: true,
			approveCeCredits: true,
			manageTrainingConfig: true,
			evaluateSkills: true,
			approveTraining: true,
			editTraining: true,
			viewSchedule: true,
			editSchedule: true,
			viewDailyLog: true,
			editDailyLog: true,
			viewApparatus: true,
			editApparatus: true,
			viewAssets: true,
			editAssets: true,
			viewFleetDashboard: true,
			viewFleetAssets: true,
			editFleetAssets: true,
			manageFleetConfig: true,
			viewFleetReadiness: true,
			conductFleetChecks: true,
			viewFleetDefects: true,
			editFleetDefects: true,
			manageFleetStatus: true,
			viewFleetWorkOrders: true,
			editFleetWorkOrders: true,
			viewFleetPm: true,
			editFleetPm: true,
			viewFleetTests: true,
			editFleetTests: true,
			viewFleetFuel: true,
			editFleetFuel: true,
			viewFleetTelematics: true,
			editFleetTelematics: true,
			viewFleetComponents: true,
			editFleetComponents: true,
			viewFleetOperations: true,
			editFleetOperations: true,
			viewFleetRisk: true,
			editFleetRisk: true,
			viewFleetAccidentSensitive: true,
			viewFleetProcurement: true,
			editFleetProcurement: true,
			viewFleetCost: true,
			editFleetCost: true,
			viewFleetReporting: true,
			editFleetReporting: true,
			viewFleetVendorPortal: true,
			editFleetVendorPortal: true,
			viewDocuments: true,
			editDocuments: true,
			viewInspections: true,
			editInspections: true,
			manageInspectionConfig: true,
			viewInspectionDashboard: true,
			assignInspections: true,
			conductInspections: true,
			approveInspections: true,
			viewViolations: true,
			editViolations: true,
			viewPreplans: true,
			editPreplans: true,
			createPreplans: true,
			approvePreplans: true,
			managePreplanConfig: true,
			submitPreplans: true,
			conductPreplanSurveys: true,
			reviewPreplans: true,
			rejectPreplans: true,
			archivePreplans: true,
			restorePreplans: true,
			uploadPreplanFiles: true,
			viewPreplanSensitive: true,
			viewPreplanKnox: true,
			viewPreplanUtilities: true,
			viewPreplanHazmat: true,
			viewPreplanAudit: true,
			viewInspectionNotices: true,
			editInspectionNotices: true,
			manageInspectionDocuments: true,
			viewInspectionEnforcement: true,
			editInspectionEnforcement: true,
			viewFireProtectionSystems: true,
			editFireProtectionSystems: true,
			viewInspectionFees: true,
			editInspectionFees: true,
			viewInspectionReports: true,
			editInspectionReports: true,
			viewInspectionOffline: true,
			manageInspectionOffline: true,
			viewInspectionAutomation: true,
			manageInspectionAutomation: true,
			viewInspectionHardening: true,
			manageInspectionHardening: true,
			viewCodeLibrary: true,
			citeCodeSections: true,
			manageAdoptedCodes: true,
			manageCodeLibrary: true,
			viewHydrants: true,
			editHydrants: true,
			viewHydrantDamageReports: true,
			createHydrantDamageReports: true,
			editHydrantDamageDrafts: true,
			sendHydrantDamageReports: true,
			verifyHydrantDamageReports: true,
			viewWaterCompanies: true,
			manageWaterCompanies: true,
			viewWaterDistricts: true,
			manageWaterDistricts: true,
			acknowledgeHydrantDamageReports: true,
			escalateHydrantDamageReports: true,
			viewNerisReports: true,
			editNerisReports: true,
			editPcrs: true,
			viewAllPcrs: true,
			unlockPcrs: true,
			exportPcrs: true,
			reviewPcrs: true,
			accessAdminRms: true,
			manageDigitalForms: true,
			fillDigitalForms: true,
			viewDigitalFormSubmissions: true,
			viewHeatZoneAnalytics: true,
			viewHeatZoneMarkers: true,
			viewHeatZoneAllDistricts: true,
			viewHeatZoneHistory: true,
			viewHeatZoneRepeatLocations: true,
			exportHeatZoneReports: true,
			manageHeatZoneSettings: true,
			useForgeAi: true,
			useForgeAiBriefings: true,
			useForgeAiSupervisorQa: true,
			manageForgeAi: true,
			viewForgeAiUsage: true,
			accessEmployeePortal: true,
			viewInternalEmail: true,
			sendInternalEmail: true,
			manageInternalEmail: true,
			viewDigitalDashboard: true,
			editDigitalDashboard: true,
			manageDigitalDashboard: true,
			academyIntegrationsView: true,
			academyIntegrationsManage: true,
			academyIntegrationsTest: true,
			academyPersonSearch: true,
			academyPersonLink: true,
			academyPersonUnlink: true,
			academyPersonResolveConflict: true,
			academyTranscriptView: true,
			academyEnrollmentSubmit: true,
			academyEnrollmentApprove: true,
			academyPaymentAuthorize: true,
			academySyncRun: true,
			academySyncViewErrors: true,
			academyAuditView: true
		}
	},
	{
		id: "fireChief",
		name: "Fire Chief",
		description: "Full administrative access",
		permissions: {
			...PARITY_ROLE_DEFAULTS.fireChief,
			viewEmsInventory: true,
			viewEmsEquipment: true,
			viewEmsMedications: true,
			useEmsMedications: true,
			manageEmsMedications: true,
			viewEmsCheckoffs: true,
			runEmsCheckoffs: true,
			signOffEmsCheckoffs: true,
			manageEmsCheckoffs: true,
			checkEmsEquipment: true,
			transferEmsEquipment: true,
			manageEmsEquipment: true,
			useEmsSupplies: true,
			manageEmsInventory: true,
			approveEmsInventoryAdjustments: true,
			manageEmsSettings: true,
			viewEmsAudit: true,
			manageUsers: true,
			manageRoles: true,
			managePermissions: true,
			manageDropdowns: true,
			manageSystemSettings: true,
			viewAuditLogs: true,
			viewPersonnel: true,
			editPersonnel: true,
			viewCertifications: true,
			editCertifications: true,
			viewTraining: true,
			approveCeCredits: true,
			manageTrainingConfig: true,
			evaluateSkills: true,
			approveTraining: true,
			editTraining: true,
			viewSchedule: true,
			editSchedule: true,
			viewDailyLog: true,
			editDailyLog: true,
			viewApparatus: true,
			editApparatus: true,
			viewAssets: true,
			editAssets: true,
			viewFleetDashboard: true,
			viewFleetAssets: true,
			editFleetAssets: true,
			manageFleetConfig: true,
			viewFleetReadiness: true,
			conductFleetChecks: true,
			viewFleetDefects: true,
			editFleetDefects: true,
			manageFleetStatus: true,
			viewFleetWorkOrders: true,
			editFleetWorkOrders: true,
			viewFleetPm: true,
			editFleetPm: true,
			viewFleetTests: true,
			editFleetTests: true,
			viewFleetFuel: true,
			editFleetFuel: true,
			viewFleetTelematics: true,
			editFleetTelematics: true,
			viewFleetComponents: true,
			editFleetComponents: true,
			viewFleetOperations: true,
			editFleetOperations: true,
			viewFleetRisk: true,
			editFleetRisk: true,
			viewFleetAccidentSensitive: true,
			viewFleetProcurement: true,
			editFleetProcurement: true,
			viewFleetCost: true,
			editFleetCost: true,
			viewFleetReporting: true,
			editFleetReporting: true,
			viewFleetVendorPortal: true,
			editFleetVendorPortal: true,
			viewDocuments: true,
			editDocuments: true,
			viewInspections: true,
			editInspections: true,
			manageInspectionConfig: true,
			viewInspectionDashboard: true,
			assignInspections: true,
			conductInspections: true,
			approveInspections: true,
			viewViolations: true,
			editViolations: true,
			viewPreplans: true,
			editPreplans: true,
			createPreplans: true,
			approvePreplans: true,
			managePreplanConfig: true,
			submitPreplans: true,
			conductPreplanSurveys: true,
			reviewPreplans: true,
			rejectPreplans: true,
			archivePreplans: true,
			restorePreplans: true,
			uploadPreplanFiles: true,
			viewPreplanSensitive: true,
			viewPreplanKnox: true,
			viewPreplanUtilities: true,
			viewPreplanHazmat: true,
			viewPreplanAudit: true,
			viewInspectionNotices: true,
			editInspectionNotices: true,
			manageInspectionDocuments: true,
			viewInspectionEnforcement: true,
			editInspectionEnforcement: true,
			viewFireProtectionSystems: true,
			editFireProtectionSystems: true,
			viewInspectionFees: true,
			editInspectionFees: true,
			viewInspectionReports: true,
			editInspectionReports: true,
			viewInspectionOffline: true,
			manageInspectionOffline: true,
			viewInspectionAutomation: true,
			manageInspectionAutomation: true,
			viewInspectionHardening: true,
			manageInspectionHardening: true,
			viewCodeLibrary: true,
			citeCodeSections: true,
			manageAdoptedCodes: true,
			manageCodeLibrary: true,
			viewHydrants: true,
			editHydrants: true,
			viewHydrantDamageReports: true,
			createHydrantDamageReports: true,
			editHydrantDamageDrafts: true,
			sendHydrantDamageReports: true,
			verifyHydrantDamageReports: true,
			viewWaterCompanies: true,
			manageWaterCompanies: true,
			viewWaterDistricts: true,
			manageWaterDistricts: true,
			acknowledgeHydrantDamageReports: true,
			escalateHydrantDamageReports: true,
			viewNerisReports: true,
			editNerisReports: true,
			accessAdminRms: true,
			manageDigitalForms: true,
			fillDigitalForms: true,
			viewDigitalFormSubmissions: true,
			viewHeatZoneAnalytics: true,
			viewHeatZoneMarkers: true,
			viewHeatZoneAllDistricts: true,
			viewHeatZoneHistory: true,
			viewHeatZoneRepeatLocations: true,
			exportHeatZoneReports: true,
			manageHeatZoneSettings: true,
			useForgeAi: true,
			useForgeAiBriefings: true,
			useForgeAiSupervisorQa: true,
			manageForgeAi: true,
			viewForgeAiUsage: true,
			accessEmployeePortal: true,
			viewInternalEmail: true,
			sendInternalEmail: true,
			manageInternalEmail: true,
			viewDigitalDashboard: true,
			editDigitalDashboard: true,
			manageDigitalDashboard: true,
			academyIntegrationsView: true,
			academyIntegrationsManage: true,
			academyIntegrationsTest: true,
			academyPersonSearch: true,
			academyPersonLink: true,
			academyPersonUnlink: true,
			academyPersonResolveConflict: true,
			academyTranscriptView: true,
			academyEnrollmentSubmit: true,
			academyEnrollmentApprove: true,
			academyPaymentAuthorize: true,
			academySyncRun: true,
			academySyncViewErrors: true,
			academyAuditView: true
		}
	},
	{
		id: "firefighter",
		name: "Firefighter",
		description: "Employee portal access",
		permissions: {
			...PARITY_ROLE_DEFAULTS.firefighter,
			viewEmsInventory: true,
			viewEmsEquipment: true,
			viewEmsMedications: true,
			useEmsMedications: true,
			viewEmsCheckoffs: true,
			runEmsCheckoffs: true,
			checkEmsEquipment: true,
			useEmsSupplies: true,
			viewPersonnel: false,
			viewCertifications: true,
			viewTraining: true,
			approveCeCredits: false,
			manageTrainingConfig: false,
			evaluateSkills: false,
			approveTraining: false,
			editTraining: false,
			viewSchedule: true,
			viewDailyLog: true,
			editDailyLog: true,
			viewDocuments: true,
			accessAdminRms: false,
			manageDigitalForms: false,
			fillDigitalForms: true,
			viewDigitalFormSubmissions: false,
			viewHeatZoneAnalytics: false,
			viewHeatZoneMarkers: false,
			viewHeatZoneAllDistricts: false,
			viewHeatZoneHistory: false,
			viewHeatZoneRepeatLocations: false,
			exportHeatZoneReports: false,
			manageHeatZoneSettings: false,
			useForgeAi: false,
			useForgeAiBriefings: false,
			useForgeAiSupervisorQa: false,
			manageForgeAi: false,
			viewForgeAiUsage: false,
			accessEmployeePortal: true,
			submitLeaveRequests: true,
			submitShiftTrades: true,
			submitVacancyPickups: true,
			submitMaintenanceIssues: true,
			viewInternalEmail: true,
			sendInternalEmail: true,
			viewHydrants: true,
			createHydrantDamageReports: true
		}
	},
	{
		id: "companyOfficer",
		name: "Company Officer",
		description: "Captains and lieutenants: employee portal plus the Admin RMS views a company officer works in",
		permissions: {
			...PARITY_ROLE_DEFAULTS.companyOfficer,
			viewEmsInventory: true,
			viewEmsEquipment: true,
			viewEmsMedications: true,
			useEmsMedications: true,
			viewEmsCheckoffs: true,
			runEmsCheckoffs: true,
			signOffEmsCheckoffs: true,
			checkEmsEquipment: true,
			transferEmsEquipment: true,
			useEmsSupplies: true,
			viewPersonnel: true,
			viewCertifications: true,
			viewTraining: true,
			approveCeCredits: false,
			manageTrainingConfig: false,
			evaluateSkills: true,
			approveTraining: false,
			editTraining: true,
			viewSchedule: true,
			viewDailyLog: true,
			editDailyLog: true,
			viewApparatus: true,
			viewFleetDashboard: true,
			viewFleetAssets: true,
			viewFleetReadiness: true,
			conductFleetChecks: true,
			viewFleetDefects: true,
			viewFleetWorkOrders: true,
			viewDocuments: true,
			viewInspections: true,
			viewPreplans: true,
			conductPreplanSurveys: true,
			viewPreplanKnox: true,
			viewFireProtectionSystems: true,
			viewCodeLibrary: true,
			viewHydrants: true,
			viewHydrantDamageReports: true,
			createHydrantDamageReports: true,
			editHydrantDamageDrafts: true,
			viewNerisReports: true,
			editNerisReports: true,
			accessAdminRms: true,
			manageDigitalForms: false,
			fillDigitalForms: true,
			viewDigitalFormSubmissions: true,
			viewHeatZoneAnalytics: true,
			viewHeatZoneMarkers: true,
			viewHeatZoneAllDistricts: false,
			viewHeatZoneHistory: true,
			viewHeatZoneRepeatLocations: false,
			exportHeatZoneReports: false,
			manageHeatZoneSettings: false,
			useForgeAi: true,
			useForgeAiBriefings: true,
			useForgeAiSupervisorQa: false,
			manageForgeAi: false,
			viewForgeAiUsage: false,
			accessEmployeePortal: true,
			submitLeaveRequests: true,
			submitShiftTrades: true,
			submitVacancyPickups: true,
			submitMaintenanceIssues: true,
			viewInternalEmail: true,
			sendInternalEmail: true
		}
	},
	{
		id: "battalionChief",
		name: "Battalion Chief",
		description: "Shift command: everything a company officer has, plus the shift's schedule, unit status and hydrant damage follow-up",
		permissions: {
			...PARITY_ROLE_DEFAULTS.battalionChief,
			viewEmsInventory: true,
			viewEmsEquipment: true,
			viewEmsMedications: true,
			useEmsMedications: true,
			manageEmsMedications: true,
			viewEmsCheckoffs: true,
			runEmsCheckoffs: true,
			signOffEmsCheckoffs: true,
			manageEmsCheckoffs: true,
			checkEmsEquipment: true,
			transferEmsEquipment: true,
			manageEmsEquipment: true,
			useEmsSupplies: true,
			manageEmsInventory: true,
			approveEmsInventoryAdjustments: true,
			viewEmsAudit: true,
			viewPersonnel: true,
			viewCertifications: true,
			viewTraining: true,
			approveCeCredits: false,
			manageTrainingConfig: false,
			evaluateSkills: true,
			approveTraining: true,
			editTraining: true,
			viewSchedule: true,
			editSchedule: true,
			viewDailyLog: true,
			editDailyLog: true,
			viewApparatus: true,
			viewAssets: true,
			viewFleetDashboard: true,
			viewFleetAssets: true,
			viewFleetReadiness: true,
			conductFleetChecks: true,
			manageFleetStatus: true,
			viewFleetDefects: true,
			viewFleetWorkOrders: true,
			viewDocuments: true,
			viewInspections: true,
			viewInspectionDashboard: true,
			viewPreplans: true,
			conductPreplanSurveys: true,
			viewPreplanKnox: true,
			viewPreplanUtilities: true,
			viewFireProtectionSystems: true,
			viewCodeLibrary: true,
			viewHydrants: true,
			viewHydrantDamageReports: true,
			createHydrantDamageReports: true,
			editHydrantDamageDrafts: true,
			sendHydrantDamageReports: true,
			verifyHydrantDamageReports: true,
			viewWaterCompanies: true,
			viewNerisReports: true,
			editNerisReports: true,
			accessAdminRms: true,
			manageDigitalForms: false,
			fillDigitalForms: true,
			viewDigitalFormSubmissions: true,
			viewHeatZoneAnalytics: true,
			viewHeatZoneMarkers: true,
			viewHeatZoneAllDistricts: true,
			viewHeatZoneHistory: true,
			viewHeatZoneRepeatLocations: true,
			exportHeatZoneReports: true,
			manageHeatZoneSettings: false,
			useForgeAi: true,
			useForgeAiBriefings: true,
			useForgeAiSupervisorQa: true,
			manageForgeAi: false,
			viewForgeAiUsage: false,
			accessEmployeePortal: true,
			submitLeaveRequests: true,
			submitShiftTrades: true,
			submitVacancyPickups: true,
			submitMaintenanceIssues: true,
			viewInternalEmail: true,
			sendInternalEmail: true,
			viewDigitalDashboard: true
		}
	},
	{
		id: "readOnly",
		name: "Read Only",
		description: "View-only administrative access",
		permissions: {
			...PARITY_ROLE_DEFAULTS.readOnly,
			viewEmsInventory: true,
			viewEmsEquipment: true,
			viewEmsMedications: true,
			viewEmsCheckoffs: true,
			viewPersonnel: true,
			viewCertifications: true,
			viewTraining: true,
			approveCeCredits: false,
			manageTrainingConfig: false,
			evaluateSkills: false,
			approveTraining: false,
			editTraining: false,
			viewSchedule: true,
			viewDailyLog: true,
			viewApparatus: true,
			viewAssets: true,
			viewFleetDashboard: true,
			viewFleetAssets: true,
			viewFleetReadiness: true,
			viewFleetDefects: true,
			viewFleetWorkOrders: true,
			viewFleetPm: true,
			viewFleetTests: true,
			viewFleetFuel: true,
			viewFleetTelematics: true,
			viewFleetComponents: true,
			viewFleetOperations: true,
			viewFleetRisk: true,
			viewFleetProcurement: true,
			viewFleetCost: true,
			viewFleetReporting: true,
			viewFleetVendorPortal: true,
			viewDocuments: true,
			viewInspections: true,
			viewInspectionDashboard: true,
			viewViolations: true,
			viewPreplans: true,
			viewInspectionNotices: true,
			viewInspectionEnforcement: true,
			viewFireProtectionSystems: true,
			viewInspectionFees: true,
			viewInspectionReports: true,
			viewInspectionOffline: true,
			viewInspectionAutomation: true,
			viewInspectionHardening: true,
			viewCodeLibrary: true,
			viewNerisReports: true,
			accessAdminRms: true,
			manageDigitalForms: false,
			fillDigitalForms: false,
			viewDigitalFormSubmissions: false,
			viewHeatZoneAnalytics: true,
			viewHeatZoneMarkers: false,
			viewHeatZoneAllDistricts: false,
			viewHeatZoneHistory: true,
			viewHeatZoneRepeatLocations: false,
			exportHeatZoneReports: false,
			manageHeatZoneSettings: false,
			useForgeAi: false,
			useForgeAiBriefings: false,
			useForgeAiSupervisorQa: false,
			manageForgeAi: false,
			viewForgeAiUsage: false,
			accessEmployeePortal: false,
			viewDigitalDashboard: true
		}
	},
	{
		id: "itAdmin",
		name: "IT Admin",
		description: "System and user administration",
		permissions: {
			...PARITY_ROLE_DEFAULTS.itAdmin,
			viewEmsInventory: true,
			viewEmsEquipment: true,
			viewEmsMedications: true,
			viewEmsCheckoffs: true,
			manageEmsSettings: true,
			viewEmsAudit: true,
			approveCeCredits: false,
			manageTrainingConfig: false,
			evaluateSkills: false,
			approveTraining: false,
			editTraining: false,
			manageUsers: true,
			manageRoles: true,
			managePermissions: true,
			manageDropdowns: true,
			manageSystemSettings: true,
			viewAuditLogs: true,
			accessAdminRms: true,
			manageDigitalForms: true,
			fillDigitalForms: true,
			viewDigitalFormSubmissions: true,
			viewHeatZoneAnalytics: true,
			viewHeatZoneMarkers: true,
			viewHeatZoneAllDistricts: true,
			viewHeatZoneHistory: true,
			viewHeatZoneRepeatLocations: true,
			exportHeatZoneReports: true,
			manageHeatZoneSettings: true,
			useForgeAi: true,
			useForgeAiBriefings: false,
			useForgeAiSupervisorQa: false,
			manageForgeAi: true,
			viewForgeAiUsage: true,
			accessEmployeePortal: true,
			viewInternalEmail: true,
			sendInternalEmail: true,
			manageInternalEmail: true,
			viewDigitalDashboard: true,
			editDigitalDashboard: true,
			manageDigitalDashboard: true,
			academyIntegrationsView: true,
			academyIntegrationsManage: true,
			academyIntegrationsTest: true,
			academyAuditView: true,
			academySyncViewErrors: true
		}
	}
];
//#endregion
//#region src/lib/brandAssets.js
const DEFAULT_PLATFORM_LOGO_PATH = "/forge-logo.png";
//#endregion
//#region src/lib/subscriptionUtils.js
function defaultSubscriptionDates(referenceDate = /* @__PURE__ */ new Date()) {
	const start = new Date(referenceDate);
	const end = new Date(referenceDate);
	end.setFullYear(end.getFullYear() + 1);
	return {
		startDate: start.toISOString().slice(0, 10),
		expirationDate: end.toISOString().slice(0, 10)
	};
}
function normalizeSubscription(subscription = {}) {
	return {
		startDate: String(subscription.startDate || "").slice(0, 10),
		expirationDate: String(subscription.expirationDate || "").slice(0, 10),
		saasStatus: String(subscription.saasStatus || subscription.status || ""),
		planId: String(subscription.planId || "")
	};
}
//#endregion
//#region src/lib/stationProfile.js
function createStationId(name = "", index = 0) {
	const slug = String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	return slug ? `station-${slug}` : `station-${index + 1}`;
}
function createEmptyStation(name = "", index = 0) {
	return {
		id: createStationId(name, index),
		name: String(name || "").trim(),
		address: "",
		city: "",
		state: "",
		zip: "",
		phone: "",
		notes: ""
	};
}
function defaultStationDetails(stationNames = []) {
	return (stationNames.length ? stationNames : [
		"Station 1",
		"Station 2",
		"Station 3"
	]).map((name, index) => createEmptyStation(name, index));
}
const defaultShiftRotation = {
	preset: "24/48-abc",
	anchorDate: "2026-06-07",
	anchorShift: "A Shift",
	cycleDays: 3,
	sequence: [
		"A Shift",
		"B Shift",
		"C Shift"
	],
	shiftColors: {
		"A Shift": "#000000",
		"B Shift": "#22c55e",
		"C Shift": "#ef4444"
	}
};
//#endregion
//#region src/lib/shiftCalendar.js
function stripTime(date) {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}
function formatDayId(date) {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function parseDayId(id) {
	const [year, month, day] = String(id).split("-").map(Number);
	return new Date(year, month - 1, day);
}
function shiftForDate(date, rotation = defaultShiftRotation) {
	const sequence = rotation.sequence?.length ? rotation.sequence : defaultShiftRotation.sequence;
	const anchor = parseDayId(rotation.anchorDate || defaultShiftRotation.anchorDate);
	const anchorShift = sequence.includes(rotation.anchorShift) ? rotation.anchorShift : sequence[0];
	return sequence[((sequence.indexOf(anchorShift) + Math.round((stripTime(date) - stripTime(anchor)) / 864e5)) % sequence.length + sequence.length) % sequence.length];
}
//#endregion
//#region src/lib/payPeriods.js
const defaultPayPeriod = {
	startDate: "2026-06-07",
	endDate: "2026-06-20"
};
//#endregion
//#region src/lib/employeePortalRules.js
function clampInt(value, min, max, fallback) {
	const parsed = parseInt(String(value ?? ""), 10);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(max, Math.max(min, parsed));
}
const defaultEmployeePortalRules = {
	vacationMaxAdvanceDays: 60,
	shiftTradeMaxAdvanceMonths: 3
};
function normalizeEmployeePortalRules(input = {}) {
	return {
		vacationMaxAdvanceDays: clampInt(input.vacationMaxAdvanceDays, 1, 365, defaultEmployeePortalRules.vacationMaxAdvanceDays),
		shiftTradeMaxAdvanceMonths: clampInt(input.shiftTradeMaxAdvanceMonths, 1, 24, defaultEmployeePortalRules.shiftTradeMaxAdvanceMonths)
	};
}
//#endregion
//#region src/lib/payRules.js
const defaultPayRules = {
	workDayHours: 24,
	defaultHolidayPaidHours: 24,
	overtimeThresholdHours: 106,
	overtimeMultiplier: 1.5,
	holidayPayMultiplier: 1,
	autoCalculateOvertime: true,
	holidayPayPolicy: {
		nonWorkDay: "payHolidayHours",
		workDay: "holidayOnly",
		requireShiftAssignment: true
	},
	holidays: [
		{
			id: "hol-2026-ny",
			date: "2026-01-01",
			name: "New Year's Day",
			paidHours: 24
		},
		{
			id: "hol-2026-mem",
			date: "2026-05-25",
			name: "Memorial Day",
			paidHours: 24
		},
		{
			id: "hol-2026-jul",
			date: "2026-07-04",
			name: "Independence Day",
			paidHours: 24
		},
		{
			id: "hol-2026-lab",
			date: "2026-09-07",
			name: "Labor Day",
			paidHours: 24
		},
		{
			id: "hol-2026-thx",
			date: "2026-11-26",
			name: "Thanksgiving Day",
			paidHours: 24
		},
		{
			id: "hol-2026-xmas",
			date: "2026-12-25",
			name: "Christmas Day",
			paidHours: 24
		}
	]
};
normalizeEmployeePortalRules().vacationMaxAdvanceDays;
normalizeEmployeePortalRules().shiftTradeMaxAdvanceMonths;
Array.from({ length: 24 }, (_, index) => {
	const hour = (7 + index) % 24;
	return `${String(hour).padStart(2, "0")}00`;
});
const defaultSchedulingSettings = {
	displayApparatus: [
		"Battalion 1",
		"Engine 1",
		"Engine 2",
		"Engine 3",
		"Truck 3",
		"Rescue 1",
		"FD-2"
	],
	crewSlotsByUnit: {}
};
//#endregion
//#region src/lib/dailyLogSettings.js
const defaultDailyLogSettings = { shiftChangeTime: "07:00" };
//#endregion
//#region src/lib/callShiftRules.js
function createDefaultCallShiftRule(overrides = {}) {
	const now = (/* @__PURE__ */ new Date()).toISOString();
	return {
		id: overrides.id || "CSR-default",
		name: overrides.name || "Default Rule",
		isDefault: overrides.isDefault ?? true,
		useGlobalRanking: overrides.useGlobalRanking ?? false,
		qualifiers: Array.isArray(overrides.qualifiers) ? overrides.qualifiers : [],
		tieBreaker: overrides.tieBreaker || "hireDate",
		updatedAt: overrides.updatedAt || now
	};
}
const defaultCallShiftRules = [createDefaultCallShiftRule()];
//#endregion
//#region src/data/defaultDepartment.js
function createDepartmentProfileTemplate(departmentId = "", overrides = {}) {
	const name = overrides.name || "Fire Department";
	return {
		id: departmentId,
		name,
		shortName: overrides.shortName || name,
		displayTitle: overrides.displayTitle || name,
		productTitle: "FORGE RMS",
		themeName: overrides.themeName || name,
		branchLabel: "Department Branch",
		logoUrl: overrides.logoUrl || "/forge-logo.png",
		timezone: overrides.timezone || "America/Chicago",
		address: overrides.address || "",
		stateId: overrides.stateId || "",
		contactEmail: overrides.contactEmail || "",
		contactPhone: overrides.contactPhone || "",
		stations: overrides.stations || ["Station 1"],
		stationDetails: overrides.stationDetails || defaultStationDetails(overrides.stations || ["Station 1"]),
		shifts: overrides.shifts || [
			"A Shift",
			"B Shift",
			"C Shift"
		],
		status: overrides.status || "active",
		...overrides,
		id: departmentId
	};
}
function createDepartmentSettingsTemplate(departmentId = "", overrides = {}) {
	return {
		departmentId,
		enabledModules: overrides.enabledModules || [
			"dashboard",
			"personnel",
			"certifications",
			"training",
			"scheduling",
			"timeSheets",
			"dailyLog",
			"apparatus",
			"assets",
			"maintenance",
			"hoseTesting",
			"occupancies",
			"inspections",
			"preplans",
			"hydrants",
			"nerisFireReports",
			"documents",
			"analytics",
			"internalEmail",
			"digitalDashboard",
			"administration"
		],
		platform: overrides.platform || {
			name: "FORGE",
			tagline: "ONE PLATFORM. ONE MISSION.",
			logoUrl: "/forge-logo.png"
		},
		shiftRotation: overrides.shiftRotation || defaultShiftRotation,
		payPeriod: overrides.payPeriod || defaultPayPeriod,
		employeePortalRules: overrides.employeePortalRules || defaultEmployeePortalRules,
		payRules: overrides.payRules || defaultPayRules,
		schedulingSettings: overrides.schedulingSettings || defaultSchedulingSettings,
		dailyLogSettings: overrides.dailyLogSettings || defaultDailyLogSettings,
		callShiftRules: overrides.callShiftRules || defaultCallShiftRules,
		nerisFeatures: overrides.nerisFeatures || {
			nerisAdvancedValidation: true,
			incidentAutoPopulation: true,
			aiNarrativeBuilder: true,
			offlineIncidentReports: true,
			officerApprovalWorkflow: true,
			enhancedEmsModule: true,
			irwinWildlandIntegration: false,
			nfpa1710Analytics: true,
			nfpaAnnualSurvey: true,
			incidentHeatMapping: true,
			adHocIncidentReporting: true
		},
		internalEmailGroups: overrides.internalEmailGroups || [],
		subscription: overrides.subscription || defaultSubscriptionDates(),
		...overrides,
		departmentId
	};
}
createDepartmentProfileTemplate();
const defaultDepartmentSettings = createDepartmentSettingsTemplate();
//#endregion
//#region src/data/moduleDatasets.js
const MODULE_DATASETS = [
	{
		key: "hlfd-rms-personnel",
		label: "Personnel",
		group: "RMS"
	},
	{
		key: "hlfd-rms-certifications",
		label: "Certifications",
		group: "RMS"
	},
	{
		key: "hlfd-rms-training",
		label: "Training",
		group: "RMS"
	},
	{
		key: "hlfd-rms-schedule-days",
		label: "Schedule Days",
		group: "RMS"
	},
	{
		key: "hlfd-rms-roster",
		label: "Roster",
		group: "RMS"
	},
	{
		key: "hlfd-rms-leave-requests",
		label: "Leave Requests",
		group: "RMS"
	},
	{
		key: "hlfd-rms-overtime-offers",
		label: "Overtime Offers",
		group: "RMS"
	},
	{
		key: "hlfd-rms-vacancy-pickups",
		label: "Vacancy Pickups",
		group: "RMS"
	},
	{
		key: "hlfd-rms-shift-trades",
		label: "Shift Trades",
		group: "RMS"
	},
	{
		key: "hlfd-rms-call-shifts",
		label: "Shift Broadcast",
		group: "RMS"
	},
	{
		key: "hlfd-rms-daily-logs",
		label: "Daily Log",
		group: "RMS"
	},
	{
		key: "hlfd-rms-apparatus",
		label: "Apparatus",
		group: "Fleet"
	},
	{
		key: "hlfd-rms-work-orders",
		label: "Work Orders",
		group: "Fleet"
	},
	{
		key: "hlfd-rms-assets",
		label: "Assets",
		group: "Fleet"
	},
	{
		key: "hlfd-rms-hose-tests",
		label: "Hose Tests",
		group: "Fleet"
	},
	{
		key: "hlfd-rms-occupancies",
		label: "Occupancies",
		group: "Prevention"
	},
	{
		key: "hlfd-rms-inspections",
		label: "Inspections",
		group: "Prevention"
	},
	{
		key: "hlfd-rms-preplans",
		label: "Preplans",
		group: "Prevention"
	},
	{
		key: "hlfd-rms-documents",
		label: "Documents",
		group: "Documents"
	},
	{
		key: "hlfd-rms-dd-displays",
		label: "Digital Dashboard Displays",
		group: "Communications"
	},
	{
		key: "hlfd-rms-dd-media",
		label: "Digital Dashboard Media",
		group: "Communications"
	},
	{
		key: "hlfd-rms-dd-playlists",
		label: "Digital Dashboard Playlists",
		group: "Communications"
	},
	{
		key: "hlfd-rms-dd-schedules",
		label: "Digital Dashboard Schedules",
		group: "Communications"
	},
	{
		key: "hlfd-rms-active911-alerts",
		label: "Active911 Alerts",
		group: "Communications"
	},
	{
		key: "hlfd-rms-alert-dashboard-config",
		label: "Alert Dashboard Config",
		group: "Communications"
	},
	{
		key: "hlfd-rms-alert-business-directory",
		label: "Alert Business Directory",
		group: "Communications"
	},
	{
		key: "hlfd-rms-neris-fire-reports",
		label: "NERIS Fire Reports",
		group: "Reporting"
	}
];
({ ...Object.fromEntries(PARITY_PERMISSION_KEYS.map((key) => [key, true])) });
({ ...PARITY_NAV_MODULES });
const ADMIN_MODULE_OPTIONS = [
	{
		key: "dashboard",
		label: "Dashboard"
	},
	{
		key: "personnel",
		label: "Personnel"
	},
	{
		key: "certifications",
		label: "Certifications"
	},
	{
		key: "training",
		label: "Training"
	},
	{
		key: "scheduling",
		label: "Scheduling"
	},
	{
		key: "timeSheets",
		label: "Time Sheets"
	},
	{
		key: "dailyLog",
		label: "Daily Log"
	},
	{
		key: "apparatus",
		label: "Apparatus"
	},
	{
		key: "assets",
		label: "Assets"
	},
	{
		key: "maintenance",
		label: "Maintenance"
	},
	{
		key: "hoseTesting",
		label: "Hose Testing"
	},
	{
		key: "occupancies",
		label: "Occupancies"
	},
	{
		key: "inspections",
		label: "Inspections"
	},
	{
		key: "preplans",
		label: "Preplans"
	},
	{
		key: "hydrants",
		label: "Hydrants"
	},
	{
		key: "documents",
		label: "Documents"
	},
	{
		key: "analytics",
		label: "Analytics"
	},
	{
		key: "nerisFireReports",
		label: "NERIS Fire Reports"
	},
	{
		key: "internalEmail",
		label: "Messages (department inbox)"
	},
	{
		key: "digitalDashboard",
		label: "Digital Dashboard (signage)"
	},
	{
		key: "ems",
		label: "EMS Patient Care Reports"
	},
	{
		key: "emsManagement",
		label: "EMS Management (supplies, inventory, equipment and check-offs)"
	},
	...PARITY_MODULE_OPTIONS,
	{
		key: "administration",
		label: "System Admin"
	}
];
({ ...PARITY_PERMISSION_LABELS });
[...PARITY_PERMISSION_GROUPS.map((group) => ({
	label: group.label,
	keys: Object.keys(group.keys)
}))];
`${MODULE_DATASETS.length}`;
//#endregion
//#region src/lib/tenantPaths.js
const DEMO_DEPARTMENT_ID = "forge-demo";
function isDemoDepartment(departmentId) {
	return departmentId === DEMO_DEPARTMENT_ID;
}
defaultStationDetails([
	"Station 1",
	"Station 2",
	"Station 3"
]);
const demoDepartmentSettings = {
	departmentId: DEMO_DEPARTMENT_ID,
	enabledModules: ADMIN_MODULE_OPTIONS.map((module) => module.key),
	platform: {
		name: "FORGE",
		tagline: "ONE PLATFORM. ONE MISSION.",
		logoUrl: "/forge-logo.png"
	},
	subscription: defaultSubscriptionDates(),
	schedulingSettings: {
		displayApparatus: [
			"Battalion 1",
			"Engine 1",
			"Engine 2",
			"Truck 3",
			"Medic 1",
			"Medic 2"
		],
		crewSlotsByUnit: {
			"Battalion 1": ["Battalion Chief"],
			"Engine 1": [
				"Captain",
				"Driver",
				"Firefighter"
			],
			"Engine 2": [
				"Lieutenant",
				"Driver",
				"Firefighter"
			],
			"Truck 3": [
				"Lieutenant",
				"Driver",
				"Firefighter"
			],
			"Medic 1": ["Paramedic", "EMT/Driver"],
			"Medic 2": ["Paramedic", "EMT/Driver"]
		},
		minimumStaffing: 13
	},
	isDemo: true
};
//#endregion
//#region src/data/digitalDashboardSeeds.js
const now = /* @__PURE__ */ new Date();
const hoursAgo = (hours) => (/* @__PURE__ */ new Date(now.getTime() - hours * 60 * 60 * 1e3)).toISOString();
hoursAgo(72), hoursAgo(48), hoursAgo(36), hoursAgo(2), hoursAgo(24), hoursAgo(12);
hoursAgo(.2), hoursAgo(.5), hoursAgo(1.2), hoursAgo(18);
//#endregion
//#region src/data/sprintModuleSeeds.js
const initialDocuments = [
	{
		id: "DOC-001",
		title: "Emergency Response SOG",
		category: "SOG",
		subcategory: "Operations",
		version: "4.2",
		effectiveDate: "2026-01-01",
		uploadedBy: "Stephen White",
		uploadedDate: "2025-12-15",
		fileType: "PDF",
		fileUrl: "#",
		tags: "response,operations",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "Department emergency response standard operating guideline."
	},
	{
		id: "DOC-002",
		title: "Vehicle Accident Response SOG",
		category: "SOG",
		subcategory: "Operations",
		version: "3.1",
		effectiveDate: "2025-11-01",
		uploadedBy: "Stephen White",
		uploadedDate: "2025-10-20",
		fileType: "PDF",
		fileUrl: "#",
		tags: "mva,extrication",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Acknowledged",
		description: "MVA and extrication response procedures."
	},
	{
		id: "DOC-003",
		title: "HazMat Response SOG",
		category: "SOG",
		subcategory: "HazMat",
		version: "2.0",
		effectiveDate: "2025-09-01",
		uploadedBy: "Training Officer",
		uploadedDate: "2025-08-28",
		fileType: "PDF",
		fileUrl: "#",
		tags: "hazmat",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "Hazardous materials initial response."
	},
	{
		id: "DOC-004",
		title: "Personnel Accountability Policy",
		category: "Policy",
		subcategory: "Administration",
		version: "1.4",
		effectiveDate: "2026-02-01",
		uploadedBy: "Jeremy Powell",
		uploadedDate: "2026-01-18",
		fileType: "PDF",
		fileUrl: "#",
		tags: "personnel,accountability",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "Personnel accountability and PAR procedures."
	},
	{
		id: "DOC-005",
		title: "Social Media Policy",
		category: "Policy",
		subcategory: "Administration",
		version: "1.0",
		effectiveDate: "2025-06-01",
		uploadedBy: "Jeremy Powell",
		uploadedDate: "2025-05-22",
		fileType: "PDF",
		fileUrl: "#",
		tags: "communications",
		requiresAcknowledgement: "No",
		acknowledgementStatus: "Not Required",
		description: "Department social media use policy."
	},
	{
		id: "DOC-006",
		title: "Pediatric Airway Protocol",
		category: "EMS Protocol",
		subcategory: "Airway",
		version: "2026.1",
		effectiveDate: "2026-01-01",
		uploadedBy: "EMS Chief",
		uploadedDate: "2025-12-30",
		fileType: "PDF",
		fileUrl: "#",
		tags: "ems,pediatric,airway",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Acknowledged",
		description: "EMS pediatric advanced airway management."
	},
	{
		id: "DOC-007",
		title: "Chest Pain / ACS Protocol",
		category: "EMS Protocol",
		subcategory: "Cardiac",
		version: "2026.1",
		effectiveDate: "2026-01-01",
		uploadedBy: "EMS Chief",
		uploadedDate: "2025-12-30",
		fileType: "PDF",
		fileUrl: "#",
		tags: "ems,cardiac",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "Acute coronary syndrome field protocol."
	},
	{
		id: "DOC-008",
		title: "Stroke Assessment Protocol",
		category: "EMS Protocol",
		subcategory: "Neuro",
		version: "2026.1",
		effectiveDate: "2026-01-01",
		uploadedBy: "EMS Chief",
		uploadedDate: "2025-12-30",
		fileType: "PDF",
		fileUrl: "#",
		tags: "ems,stroke",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "Stroke alert and transport criteria."
	},
	{
		id: "DOC-009",
		title: "Leave Request Form",
		category: "Form",
		subcategory: "Scheduling",
		version: "1.0",
		effectiveDate: "2025-01-01",
		uploadedBy: "Administration",
		uploadedDate: "2024-12-10",
		fileType: "PDF",
		fileUrl: "#",
		tags: "leave,scheduling",
		requiresAcknowledgement: "No",
		acknowledgementStatus: "Not Required",
		description: "Vacation and leave request form."
	},
	{
		id: "DOC-010",
		title: "Apparatus Check-Off Form",
		category: "Form",
		subcategory: "Fleet",
		version: "2.1",
		effectiveDate: "2026-03-01",
		uploadedBy: "Fleet Captain",
		uploadedDate: "2026-02-14",
		fileType: "PDF",
		fileUrl: "#",
		tags: "apparatus,daily-check",
		requiresAcknowledgement: "No",
		acknowledgementStatus: "Not Required",
		description: "Daily apparatus readiness checklist."
	},
	{
		id: "DOC-011",
		title: "Inspection Violation Notice",
		category: "Form",
		subcategory: "Prevention",
		version: "1.2",
		effectiveDate: "2025-04-01",
		uploadedBy: "Prevention Bureau",
		uploadedDate: "2025-03-18",
		fileType: "PDF",
		fileUrl: "#",
		tags: "inspection,prevention",
		requiresAcknowledgement: "No",
		acknowledgementStatus: "Not Required",
		description: "Fire prevention violation notice template."
	},
	{
		id: "DOC-012",
		title: "2025 Annual Training Plan",
		category: "Upload",
		subcategory: "Training",
		version: "1.0",
		effectiveDate: "2025-01-15",
		uploadedBy: "Training Officer",
		uploadedDate: "2025-01-10",
		fileType: "PDF",
		fileUrl: "#",
		tags: "training,annual",
		requiresAcknowledgement: "No",
		acknowledgementStatus: "Not Required",
		description: "Annual department training calendar."
	},
	{
		id: "DOC-013",
		title: "Driver Operator SOG",
		category: "SOG",
		subcategory: "Fleet",
		version: "2.3",
		effectiveDate: "2025-08-01",
		uploadedBy: "Fleet Captain",
		uploadedDate: "2025-07-22",
		fileType: "PDF",
		fileUrl: "#",
		tags: "driver,operations",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Acknowledged",
		description: "Driver/operator procedures and qualifications."
	},
	{
		id: "DOC-014",
		title: "Rapid Intervention Team SOG",
		category: "SOG",
		subcategory: "Operations",
		version: "1.8",
		effectiveDate: "2025-10-01",
		uploadedBy: "Training Officer",
		uploadedDate: "2025-09-18",
		fileType: "PDF",
		fileUrl: "#",
		tags: "rit,fire",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "RIT deployment and accountability."
	},
	{
		id: "DOC-015",
		title: "Respiratory Protection Policy",
		category: "Policy",
		subcategory: "Safety",
		version: "1.1",
		effectiveDate: "2025-07-01",
		uploadedBy: "Safety Officer",
		uploadedDate: "2025-06-20",
		fileType: "PDF",
		fileUrl: "#",
		tags: "ppe,scba",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "SCBA and respiratory protection requirements."
	},
	{
		id: "DOC-016",
		title: "Allergic Reaction Protocol",
		category: "EMS Protocol",
		subcategory: "Medical",
		version: "2026.1",
		effectiveDate: "2026-01-01",
		uploadedBy: "EMS Chief",
		uploadedDate: "2025-12-30",
		fileType: "PDF",
		fileUrl: "#",
		tags: "ems,allergy",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "Anaphylaxis and allergic reaction treatment."
	},
	{
		id: "DOC-017",
		title: "Overtime Authorization Form",
		category: "Form",
		subcategory: "Scheduling",
		version: "1.0",
		effectiveDate: "2024-06-01",
		uploadedBy: "Administration",
		uploadedDate: "2024-05-28",
		fileType: "PDF",
		fileUrl: "#",
		tags: "overtime",
		requiresAcknowledgement: "No",
		acknowledgementStatus: "Not Required",
		description: "Overtime pre-authorization form."
	},
	{
		id: "DOC-018",
		title: "Fleet Maintenance Upload - Q2 Report",
		category: "Upload",
		subcategory: "Fleet",
		version: "1.0",
		effectiveDate: "2026-04-01",
		uploadedBy: "Fleet Captain",
		uploadedDate: "2026-04-05",
		fileType: "XLSX",
		fileUrl: "#",
		tags: "maintenance,fleet",
		requiresAcknowledgement: "No",
		acknowledgementStatus: "Not Required",
		description: "Quarterly fleet maintenance summary."
	},
	{
		id: "DOC-019",
		title: "Live Fire Training SOG",
		category: "SOG",
		subcategory: "Training",
		version: "3.0",
		effectiveDate: "2025-12-01",
		uploadedBy: "Training Officer",
		uploadedDate: "2025-11-18",
		fileType: "PDF",
		fileUrl: "#",
		tags: "training,fire",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Acknowledged",
		description: "Live fire evolution safety and operations."
	},
	{
		id: "DOC-020",
		title: "Bloodborne Pathogens Policy",
		category: "Policy",
		subcategory: "Safety",
		version: "2.0",
		effectiveDate: "2025-03-01",
		uploadedBy: "Safety Officer",
		uploadedDate: "2025-02-20",
		fileType: "PDF",
		fileUrl: "#",
		tags: "safety,ems",
		requiresAcknowledgement: "Yes",
		acknowledgementStatus: "Pending",
		description: "Exposure control and BBP policy."
	}
];
//#endregion
//#region src/data/demoNerisReports.js
function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a = a + 1831565813 >>> 0;
		let t = a;
		t = Math.imul(t ^ t >>> 15, t | 1);
		t ^= t + Math.imul(t ^ t >>> 7, t | 61);
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
}
const pad = (n, w = 2) => String(n).padStart(w, "0");
const dayId = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stamp = (d) => `${dayId(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const plus = (d, seconds) => new Date(d.getTime() + seconds * 1e3);
const CENTER = {
	lat: 32.3601,
	lng: -89.4762
};
const STREETS = [
	"Oak St",
	"Willow Ln",
	"Main St",
	"Riverfront Pkwy",
	"Cedar Ave",
	"Magnolia Dr",
	"Elm St",
	"Pine Ct",
	"Station Rd",
	"Riverside Rd",
	"Bluff Rd",
	"Cypress Way",
	"Dogwood Cir",
	"Hickory Ridge Rd",
	"Lakeview Dr",
	"Commerce Dr",
	"Mill St",
	"Church St",
	"Sycamore Ln",
	"Poplar Ave"
];
const BUILDINGS = [
	{
		name: "Riverside High School",
		address: "4710 Riverside Rd",
		use: "Educational"
	},
	{
		name: "Main Street Diner",
		address: "214 Main St",
		use: "Mercantile / Business"
	},
	{
		name: "Riverside Distribution Center",
		address: "2600 Commerce Dr",
		use: "Storage"
	},
	{
		name: "Riverside Inn",
		address: "880 Riverfront Pkwy",
		use: "Residential - hotel"
	},
	{
		name: "Riverside City Hall",
		address: "3101 Main St",
		use: "Business"
	},
	{
		name: "Riverside Regional Medical Center",
		address: "1500 Hospital Dr",
		use: "Health care"
	},
	{
		name: "Willow Creek Nursing Home",
		address: "455 Willow Creek Ln",
		use: "Health care"
	},
	{
		name: "Riverside Plaza Shopping Center",
		address: "7100 Riverside Plaza",
		use: "Mercantile"
	}
];
const BATTALION_BY_SHIFT = [
	"Battalion C. Demo",
	"Battalion Q. Scenario",
	"Battalion Y. Showcase"
];
const UNIT_INFO = {
	"Engine 1": ["Engine", "Station 1"],
	"Engine 2": ["Engine", "Station 2"],
	"Truck 3": ["Ladder", "Station 3"],
	"Medic 1": ["ALS Ambulance", "Station 1"],
	"Medic 2": ["ALS Ambulance", "Station 2"],
	"Rescue 1": ["Heavy Rescue", "Station 1"],
	"Battalion 1": ["Command", "Station 1"]
};
const CALL_TYPES = [
	{
		w: 9,
		kind: "ems",
		code: "MEDICAL: ILLNESS: CHEST_PAIN_NON_TRAUMA",
		complaint: "CHEST_PAIN",
		text: "chest pain"
	},
	{
		w: 8,
		kind: "ems",
		code: "MEDICAL: ILLNESS: BREATHING_PROBLEMS",
		complaint: "BREATHING_PROBLEM",
		text: "difficulty breathing"
	},
	{
		w: 9,
		kind: "ems",
		code: "MEDICAL: INJURY: FALL",
		complaint: "FALL",
		text: "a fall"
	},
	{
		w: 7,
		kind: "ems",
		code: "MEDICAL: ILLNESS: SICK_CASE",
		complaint: "SICK",
		text: "a sick person"
	},
	{
		w: 4,
		kind: "ems",
		code: "MEDICAL: ILLNESS: UNCONSCIOUS_VICTIM",
		complaint: "UNCONSCIOUS",
		text: "an unresponsive person"
	},
	{
		w: 3,
		kind: "ems",
		code: "MEDICAL: ILLNESS: STROKE_CVA",
		complaint: "STROKE",
		text: "possible stroke"
	},
	{
		w: 3,
		kind: "ems",
		code: "MEDICAL: ILLNESS: DIABETIC_PROBLEMS",
		complaint: "DIABETIC",
		text: "a diabetic emergency"
	},
	{
		w: 3,
		kind: "ems",
		code: "MEDICAL: ILLNESS: CONVULSIONS_SEIZURES",
		complaint: "SEIZURE",
		text: "a seizure"
	},
	{
		w: 2,
		kind: "ems",
		code: "MEDICAL: ILLNESS: OVERDOSE",
		complaint: "OVERDOSE",
		text: "a possible overdose"
	},
	{
		w: 1,
		kind: "ems",
		code: "MEDICAL: ILLNESS: CARDIAC_ARREST",
		complaint: "CARDIAC_ARREST",
		text: "a cardiac arrest"
	},
	{
		w: 4,
		kind: "ems",
		code: "MEDICAL: INJURY: MOTOR_VEHICLE_COLLISION",
		complaint: "TRAUMA",
		text: "a motor vehicle crash with injuries",
		road: true
	},
	{
		w: 2,
		kind: "fire",
		code: "FIRE: STRUCTURE_FIRE: CONFINED_COOKING_APPLIANCE_FIRE",
		structure: true,
		size: "small",
		text: "a kitchen fire"
	},
	{
		w: 1,
		kind: "fire",
		code: "FIRE: STRUCTURE_FIRE: ROOM_AND_CONTENTS_FIRE",
		structure: true,
		size: "room",
		text: "a house fire"
	},
	{
		w: .5,
		kind: "fire",
		code: "FIRE: STRUCTURE_FIRE: STRUCTURAL_INVOLVEMENT_FIRE",
		structure: true,
		size: "major",
		text: "a working structure fire"
	},
	{
		w: .6,
		kind: "fire",
		code: "FIRE: STRUCTURE_FIRE: CHIMNEY_FIRE",
		structure: true,
		size: "small",
		text: "a chimney fire"
	},
	{
		w: 1.5,
		kind: "fire",
		code: "FIRE: TRANSPORTATION_FIRE: VEHICLE_FIRE_PASSENGER",
		vehicle: true,
		road: true,
		text: "a vehicle fire"
	},
	{
		w: 1.5,
		kind: "fire",
		code: "FIRE: OUTSIDE_FIRE: VEGETATION_GRASS_FIRE",
		outside: true,
		text: "a grass fire"
	},
	{
		w: 1,
		kind: "fire",
		code: "FIRE: OUTSIDE_FIRE: DUMPSTER_OUTDOOR_CONTAINER_FIRE",
		outside: true,
		text: "a dumpster fire"
	},
	{
		w: 1.5,
		kind: "rescue",
		code: "RESCUE: TRANSPORTATION: MOTOR_VEHICLE_EXTRICATION_ENTRAPPED",
		road: true,
		text: "a crash with a person trapped"
	},
	{
		w: .5,
		kind: "rescue",
		code: "RESCUE: STRUCTURE: ELEVATOR_ESCALATOR_RESCUE",
		building: true,
		text: "people stuck in an elevator"
	},
	{
		w: 2.5,
		kind: "hazmat",
		code: "HAZSIT: HAZARDOUS_MATERIALS: GAS_LEAK_ODOR",
		text: "a natural gas odor"
	},
	{
		w: 1.5,
		kind: "hazmat",
		code: "HAZSIT: HAZARDOUS_MATERIALS: CARBON_MONOXIDE_RELEASE",
		text: "a carbon monoxide alarm with readings"
	},
	{
		w: 1.5,
		kind: "hazmat",
		code: "HAZSIT: HAZARD_NONCHEM: ELEC_POWER_LINE_DOWN_ARCHING_MALFUNC",
		text: "a power line down"
	},
	{
		w: 1,
		kind: "hazmat",
		code: "HAZSIT: HAZARDOUS_MATERIALS: FUEL_SPILL_ODOR",
		road: true,
		text: "a fuel spill"
	},
	{
		w: 5,
		kind: "service",
		code: "PUBSERV: CITIZEN_ASSIST: LIFT_ASSIST",
		text: "a lift assist"
	},
	{
		w: 2,
		kind: "service",
		code: "PUBSERV: CITIZEN_ASSIST: CITIZEN_ASSIST_SERVICE_CALL",
		text: "a citizen assist"
	},
	{
		w: 1,
		kind: "service",
		code: "PUBSERV: OTHER: STANDBY",
		building: true,
		text: "a standby"
	},
	{
		w: 4,
		kind: "noemerg",
		code: "NOEMERG: FALSE_ALARM: MALFUNCTIONING_ALARM",
		building: true,
		text: "a fire alarm activation"
	},
	{
		w: 3,
		kind: "noemerg",
		code: "NOEMERG: FALSE_ALARM: ACCIDENTAL_ALARM",
		building: true,
		text: "a fire alarm activation"
	},
	{
		w: 2,
		kind: "noemerg",
		code: "NOEMERG: CANCELLED",
		cancelled: true,
		text: "a call cancelled en route"
	},
	{
		w: 1,
		kind: "noemerg",
		code: "NOEMERG: GOOD_INTENT: SMOKE_FROM_NONHOSTILE_SOURCE",
		text: "reported smoke (controlled burn)"
	}
];
const TOTAL_WEIGHT = CALL_TYPES.reduce((sum, t) => sum + t.w, 0);
function pick(rand, list) {
	return list[Math.floor(rand() * list.length) % list.length];
}
function pickType(rand) {
	let r = rand() * TOTAL_WEIGHT;
	for (const type of CALL_TYPES) {
		r -= type.w;
		if (r <= 0) return type;
	}
	return CALL_TYPES[0];
}
function unitsFor(type, station2Side, rand) {
	const engine = station2Side ? "Engine 2" : "Engine 1";
	const medic = station2Side ? "Medic 2" : "Medic 1";
	switch (type.kind) {
		case "ems": return type.complaint === "CARDIAC_ARREST" || type.complaint === "TRAUMA" || rand() < .45 ? [medic, engine] : [medic];
		case "fire":
			if (type.structure && type.size !== "small") return [
				engine,
				"Truck 3",
				station2Side ? "Engine 1" : "Engine 2",
				medic,
				"Battalion 1"
			];
			if (type.structure) return [
				engine,
				"Truck 3",
				"Battalion 1"
			];
			return [engine];
		case "rescue": return type.road ? [
			engine,
			"Rescue 1",
			medic,
			"Battalion 1"
		] : [engine, "Truck 3"];
		case "hazmat": return type.road ? [engine] : [engine, "Truck 3"];
		case "service": return [engine];
		default: return type.building ? [engine, "Truck 3"] : [engine];
	}
}
function actionsFor(type, rand) {
	switch (type.kind) {
		case "ems": return ["EMERGENCY_MEDICAL_CARE: PATIENT_ASSESSMENT", [
			"CARDIAC_ARREST",
			"CHEST_PAIN",
			"STROKE",
			"UNCONSCIOUS",
			"OVERDOSE",
			"SEIZURE"
		].includes(type.complaint) || rand() < .4 ? "EMERGENCY_MEDICAL_CARE: PROVIDE_ADVANCED_LIFE_SUPPORT" : "EMERGENCY_MEDICAL_CARE: PROVIDE_BASIC_LIFE_SUPPORT"];
		case "fire":
			if (type.structure && type.size !== "small") return [
				"COMMAND_AND_CONTROL: ESTABLISH_INCIDENT_COMMAND",
				"SUPPRESSION: STRUCTURAL_FIRE_SUPPRESSION: INTERIOR",
				"SEARCH_STRUCTURE: DOOR_INITIATED_SEARCH: DURING_SUPPRESSION",
				"VENTILATION: POSITIVE_PRESSURE: POST_SUPPRESSION",
				"SALVAGE_AND_OVERHAUL",
				"PERSONNEL_CONTAMINATION_REDUCTION: ON_SCENE_CONTAMINATION_REDUCTION"
			];
			if (type.structure) return [
				"SUPPRESSION: STRUCTURAL_FIRE_SUPPRESSION: INTERIOR",
				"VENTILATION: POSITIVE_PRESSURE: POST_SUPPRESSION",
				"SALVAGE_AND_OVERHAUL"
			];
			return ["SUPPRESSION: OUTSIDE_FIRE_SUPPRESSION: FIRE_CONTROL_EXTINGUISHMENT", "SALVAGE_AND_OVERHAUL"];
		case "rescue": return [
			"COMMAND_AND_CONTROL: ESTABLISH_INCIDENT_COMMAND",
			"EMERGENCY_MEDICAL_CARE: PATIENT_ASSESSMENT",
			"EMERGENCY_MEDICAL_CARE: PROVIDE_ADVANCED_LIFE_SUPPORT"
		];
		case "hazmat": return type.code.includes("POWER_LINE") ? ["COMMAND_AND_CONTROL: NOTIFY_OTHER_AGENCIES", "HAZARDOUS_SITUATION_MITIGATION: REMOVE_HAZARD"] : ["HAZARDOUS_SITUATION_MITIGATION: ATMOSPHERIC_MONITORING_INTERIOR", "COMMAND_AND_CONTROL: NOTIFY_OTHER_AGENCIES"];
		case "service": return ["EMERGENCY_MEDICAL_CARE: PATIENT_ASSESSMENT"];
		default: return ["INVESTIGATION"];
	}
}
const DISCIPLINE = {
	fire: "fire",
	ems: "ems",
	rescue: "rescue",
	hazmat: "hazmat",
	service: "public_assist",
	noemerg: ""
};
function narrativeFor({ type, units, address, ic, transported, loss }) {
	const lead = units[0];
	const unitText = units.length > 1 ? `${units.slice(0, -1).join(", ")} and ${units[units.length - 1]}` : lead;
	switch (type.kind) {
		case "ems": return `${unitText} responded to ${address} for ${type.text}. Crews found one adult patient, completed an assessment and provided care. ${transported ? `Patient transported by ${units.find((u) => u.startsWith("Medic")) || lead} to Riverside Regional Medical Center in stable condition.` : "Patient refused transport after evaluation; refusal signed."}`;
		case "fire": return `${unitText} responded to ${address} for ${type.text}. ${type.structure ? `${lead} arrived to find ${type.size === "small" ? "light smoke showing" : "smoke and fire showing"} and made an interior attack. ${ic} established command. Fire was contained ${type.size === "major" ? "after a second line was deployed" : "to the area of origin"}. Overhaul completed and the scene turned over to the owner. Estimated loss $${loss.toLocaleString()}.` : `${lead} extinguished the fire with a single line. No exposures involved. Scene turned over to the property owner.`}`;
		case "rescue": return `${unitText} responded to ${address} for ${type.text}. ${type.road ? "One occupant was pinned by dash intrusion. Rescue 1 stabilized the vehicle and removed the door with hydraulic tools; extrication took about 14 minutes. Patient transported to Riverside Regional Medical Center." : "Occupants were removed safely using the elevator key. Elevator taken out of service and the building manager notified."} ${ic} was in command.`;
		case "hazmat": return `${unitText} responded to ${address} for ${type.text}. ${type.code.includes("POWER_LINE") ? "Area secured and the utility company requested; units stood by until the line was de-energized." : "Crews metered the structure, located the source and ventilated. Utility company notified and the occupants allowed back in after readings returned to zero."}`;
		case "service": return `${lead} responded to ${address} for ${type.text}. Crew assisted the resident, checked for injuries (none found) and cleared the scene.`;
		default: return type.cancelled ? `${lead} was dispatched to ${address} and cancelled en route by dispatch before arrival.` : `${unitText} responded to ${address} for ${type.text}. Crews investigated and found no fire or hazard. ${type.building ? "The alarm system was reset and the keyholder advised to have it serviced." : "Burn was authorized and attended; no action needed."}`;
	}
}
/** @param {Date} [now] */
function buildDemoNerisReports(now = /* @__PURE__ */ new Date()) {
	const rand = rng(20260101);
	const year = now.getFullYear();
	const start = new Date(year, 0, 1, 12);
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
	const reports = [];
	for (let day = new Date(start); day < today; day.setDate(day.getDate() + 1)) {
		const roll = rand();
		const calls = roll < .64 ? 0 : roll < .95 ? 1 : 2;
		for (let i = 0; i < calls; i += 1) {
			const type = pickType(rand);
			const hour = rand() < .75 ? 7 + Math.floor(rand() * 15) : Math.floor(rand() * 24);
			const received = new Date(day);
			received.setHours(hour, Math.floor(rand() * 60), Math.floor(rand() * 60), 0);
			const building = type.building || type.kind !== "fire" && rand() < .2 ? pick(rand, BUILDINGS) : null;
			const address = type.road && !building ? pick(rand, [
				"Hwy 51 & Main St",
				"I-55 SB at mile marker 289",
				"Riverside Rd & Commerce Dr",
				"Hwy 51 near Bluff Rd",
				"Main St & Church St"
			]) : building ? building.address : `${100 + Math.floor(rand() * 4800)} ${pick(rand, STREETS)}`;
			const units = unitsFor(type, rand() < .45, rand);
			const processing = Math.round(25 + rand() * 32 + (rand() < .1 ? 45 : 0));
			const turnout = Math.round(45 + rand() * 40 + (hour < 6 || hour >= 22 ? 25 : 0));
			const travel = Math.round(110 + rand() * 150 + (rand() < .12 ? 150 : 0));
			const sceneMinutes = type.kind === "fire" && type.structure && type.size !== "small" ? 90 + rand() * 90 : type.kind === "rescue" ? 45 + rand() * 40 : type.kind === "noemerg" ? 8 + rand() * 15 : 15 + rand() * 30;
			const dispatch = plus(received, processing);
			const enroute = plus(dispatch, turnout);
			const arrival = plus(enroute, travel);
			const clear = plus(arrival, Math.round(sceneMinutes * 60));
			const cancelled = Boolean(type.cancelled);
			const unitRows = units.map((unitId, index) => {
				const lag = index * Math.round(20 + rand() * 50);
				const uDispatch = plus(dispatch, index ? Math.round(rand() * 20) : 0);
				const uEnroute = plus(enroute, lag);
				const uArrival = cancelled ? null : plus(arrival, index ? lag + Math.round(30 + rand() * 120) : 0);
				const uClear = plus(cancelled ? plus(enroute, 120) : clear, -Math.round(rand() * 600 * (index ? 1 : 0)));
				const [apparatusType, stationName] = UNIT_INFO[unitId];
				return {
					unitId,
					apparatusType,
					station: stationName,
					dispatchTime: stamp(uDispatch),
					enrouteTime: stamp(uEnroute),
					arrivalTime: uArrival ? stamp(uArrival) : "",
					clearTime: stamp(uClear < (uArrival || uEnroute) ? plus(uArrival || uEnroute, 300) : uClear),
					source: "cad-import"
				};
			});
			const ic = BATTALION_BY_SHIFT[(Math.round((day - new Date(2026, 5, 7, 12)) / 864e5) % 3 + 3) % 3];
			const peoplePresent = type.kind === "ems" || type.kind === "rescue" || type.kind === "service" || type.structure && rand() < .7;
			const transported = type.kind === "rescue" ? true : type.kind === "ems" ? rand() < .78 : false;
			let loss = 0;
			if (type.structure) loss = type.size === "small" ? 800 + Math.round(rand() * 4e3) : type.size === "room" ? 18e3 + Math.round(rand() * 4e4) : 95e3 + Math.round(rand() * 12e4);
			if (type.vehicle) loss = 4e3 + Math.round(rand() * 14e3);
			if (type.outside && type.code.includes("DUMPSTER")) loss = 300 + Math.round(rand() * 900);
			const civilianInjuries = type.structure && type.size !== "small" && rand() < .35 || type.kind === "rescue" && type.road ? 1 : 0;
			const ffInjuries = type.structure && type.size === "major" && rand() < .5 ? 1 : 0;
			const modules = { core_mod_incident: {
				incident_final_type: [type.code],
				incident_people_present: peoplePresent ? "True" : "False",
				...cancelled ? { incident_noaction: "CANCELLED" } : { incident_actions_taken: actionsFor(type, rand) },
				...type.kind === "fire" && rand() < .15 ? {
					incident_aid_direction: "RECEIVED",
					incident_aid_type: "SUPPORT_AID",
					incident_aid_department_name: "Pearl County Fire District"
				} : {}
			} };
			if (type.kind === "fire") modules.mod_fire = {
				fire_water_supply: type.structure ? "HYDRANT_LESS_500" : "TANK_WATER",
				fire_investigation_need: type.size === "major" ? "YES" : "NO_CAUSE_OBVIOUS",
				...type.structure ? {
					structure_arrival_conditions: type.size === "small" ? "SMOKE_SHOWING" : type.size === "room" ? "SMOKE_FIRE_SHOWING" : "STRUCTURE_INVOLVED",
					structure_progression_conditions: type.size === "major" ? "True" : "False",
					structure_damage: type.size === "small" ? "MINOR_DAMAGE" : type.size === "room" ? "MODERATE_DAMAGE" : "MAJOR_DAMAGE",
					structure_floor_of_origin: "1",
					structure_room_of_origin: type.code.includes("COOKING") ? "KITCHEN" : type.code.includes("CHIMNEY") ? "LIVING_SPACE" : pick(rand, [
						"KITCHEN",
						"BEDROOM",
						"LIVING_SPACE",
						"GARAGE"
					]),
					structure_fire_cause: type.code.includes("COOKING") ? "COOKING" : type.code.includes("CHIMNEY") ? "HEAT_FROM_ANOTHER_OBJECT" : pick(rand, [
						"ELECTRICAL",
						"COOKING",
						"SMOKING_MATERIALS_ILLICIT_DRUGS",
						"UNABLE_TO_BE_DETERMINED"
					])
				} : {},
				...type.outside ? {
					outside_fire_cause: type.code.includes("DUMPSTER") ? "SMOKING_MATERIALS_ILLICIT_DRUGS" : "DEBRIS_OPEN_BURNING",
					outside_fire_acres_burned: type.code.includes("GRASS") ? String(Math.round((.1 + rand() * 2.4) * 10) / 10) : "0"
				} : {}
			};
			if (type.kind === "hazmat") modules.mod_hazard = {
				hazsit_disposition: type.code.includes("POWER_LINE") ? "RELEASED_TO_PRIVATE_AGENCY" : "COMPLETED_FIRE_SERVICE_ONLY",
				hazsit_evacuated: type.code.includes("GAS_LEAK") ? String(Math.floor(rand() * 12)) : "0"
			};
			if (type.kind === "ems") modules.mod_medical = {
				patient_evaluation_care: transported ? "PATIENT_EVALUATED_CARE_PROVIDED" : "PATIENT_EVALUATED_REFUSED_CARE",
				patient_improved_status: type.complaint === "CARDIAC_ARREST" ? "UNCHANGED" : rand() < .7 ? "IMPROVED" : "UNCHANGED",
				medical_disposition: transported ? "TRANSPORT_BY_EMS_UNIT" : "PATIENT_REFUSED_TRANSPORT"
			};
			const jitter = () => (rand() - .5) * .07;
			const reportDate = dayId(received);
			const narrative = narrativeFor({
				type,
				units,
				address,
				ic,
				transported,
				loss
			});
			const updated = plus(clear, 3600 * (2 + rand() * 20));
			const id = `NERIS-D${reportDate.replace(/-/g, "")}-${i + 1}`;
			reports.push({
				id,
				reportNumber: "",
				incidentDate: reportDate,
				incidentAddress: address,
				incidentTypeSummary: type.code,
				status: "Submitted",
				disciplines: DISCIPLINE[type.kind] ? [DISCIPLINE[type.kind]] : [],
				createdAt: `${stamp(clear)}`,
				updatedAt: `${stamp(updated)}`,
				syncStatus: "synced",
				workspace: {
					cad: {
						incidentNumber: "",
						cadCallNumber: "",
						receivedTime: stamp(received),
						dispatchTime: stamp(dispatch),
						enrouteTime: stamp(enroute),
						arrivalTime: cancelled ? "" : stamp(arrival),
						clearTime: stamp(cancelled ? plus(enroute, 150) : clear),
						priority: type.kind === "service" || type.kind === "noemerg" ? "Routine" : "Emergency",
						alarmLevel: "1"
					},
					location: {
						...building ? {
							occupancyName: building.name,
							propertyUse: building.use
						} : {},
						latitude: Number((CENTER.lat + jitter()).toFixed(5)),
						longitude: Number((CENTER.lng + jitter()).toFixed(5))
					},
					units: unitRows,
					personnel: [{
						name: ic,
						rank: "Battalion Chief",
						unitId: units.includes("Battalion 1") ? "Battalion 1" : units[0],
						role: units.includes("Battalion 1") ? "Incident Commander" : "Shift Commander"
					}],
					ems: type.kind === "ems" || type.kind === "rescue" && type.road ? {
						chiefComplaint: type.complaint || "TRAUMA",
						patientCount: "1",
						responseLevel: "ALS",
						disposition: transported ? "TRANSPORTED" : "REFUSED",
						transportAgency: transported ? "Riverside Fire & EMS" : ""
					} : {},
					casualties: type.kind === "fire" || type.kind === "rescue" || type.kind === "ems" ? {
						injuries: String(type.kind === "ems" ? 0 : civilianInjuries),
						fatalities: "0",
						ffInjuries: String(ffInjuries)
					} : {},
					propertyLoss: loss ? {
						property: String(Math.round(loss * .7)),
						contents: String(loss - Math.round(loss * .7))
					} : {},
					actions: [],
					narrative: {
						body: narrative,
						aiGenerated: false
					},
					attachments: [],
					approvals: [{
						stage: "company_officer",
						decision: "Approved",
						by: ic,
						at: stamp(updated)
					}],
					auditLog: [],
					disciplines: DISCIPLINE[type.kind] ? [DISCIPLINE[type.kind]] : []
				},
				autoPopulateSources: {
					"workspace.cad": "cad-import",
					"workspace.units": "cad-import"
				},
				fieldOverrides: {},
				fieldInputOverrides: {},
				modules,
				submittedAt: stamp(updated)
			});
		}
	}
	reports.sort((a, b) => a.workspace.cad.receivedTime.localeCompare(b.workspace.cad.receivedTime));
	reports.forEach((report, index) => {
		const number = `NERIS-${year}-${pad(index + 1, 3)}`;
		const cadNumber = `${year}-${pad(1e3 + index * 7 + index % 5, 5)}`;
		report.reportNumber = number;
		report.workspace.cad.incidentNumber = cadNumber;
		report.workspace.cad.cadCallNumber = cadNumber;
		report.modules.core_mod_incident.incident_internal_id = number;
	});
	const newest = [...reports].reverse();
	[
		"In Progress",
		"Draft",
		"Needs Review",
		"In Progress",
		"Needs Review",
		"Needs Review",
		"Approved",
		"Approved",
		"Approved"
	].forEach((status, index) => {
		const report = newest[index];
		if (!report) return;
		report.status = status;
		if (status === "Approved") return;
		delete report.submittedAt;
		report.workspace.approvals = [];
		if (status === "Draft" || status === "In Progress") report.workspace.narrative = {
			body: "",
			aiGenerated: false
		};
	});
	for (const report of reports) {
		const done = report.status === "Submitted" || report.status === "Approved";
		report.locked = done;
		report.reviewStage = done ? "complete" : report.status === "Needs Review" ? "company_officer" : "author";
	}
	return newest;
}
//#endregion
//#region src/data/demoSeeds.js
const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec"
];
const LONG_MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December"
];
const TODAY = (() => {
	const now = /* @__PURE__ */ new Date();
	return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
})();
function dayAt(offset = 0) {
	const date = new Date(TODAY);
	date.setDate(date.getDate() + offset);
	return date;
}
/** "Dec 18, 2026" — certifications, training, apparatus PM, assets, inspections. */
const longDate = (offset) => {
	const d = dayAt(offset);
	return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
};
/** "Dec 18" — leave, trades, overtime, work orders, schedule days. */
const shortDate = (offset) => {
	const d = dayAt(offset);
	return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
};
/** "2026-12-18" — day ids and ISO date fields. */
const isoDate = (offset) => formatDayId(dayAt(offset));
const weekday = (offset) => dayAt(offset).toLocaleDateString("en-US", { weekday: "short" });
const yearsAgoLong = (years, month, day) => `${LONG_MONTHS[month]} ${day}, ${TODAY.getFullYear() - years}`;
const timestampAt = (offset, hour = 9) => {
	const d = dayAt(offset);
	d.setHours(hour, 0, 0, 0);
	return d.toISOString();
};
const shiftOn = (offset) => shiftForDate(dayAt(offset), defaultShiftRotation);
/** Offset (days from today) of the first day >= `from` that `shift` works. */
function nextWorkDay(shift, from = 0) {
	for (let offset = from; offset < from + 30; offset += 1) if (shiftOn(offset) === shift) return offset;
	return from;
}
/** Same label the employee portal writes: "Nov 8", "Nov 11-Nov 13" or "Nov 15, Nov 18". */
function datesLabel(offsets = []) {
	const sorted = [...offsets].sort((a, b) => a - b);
	if (sorted.length === 1) return shortDate(sorted[0]);
	return sorted.every((offset, index) => index === 0 || offset === sorted[index - 1] + 1) ? `${shortDate(sorted[0])}-${shortDate(sorted[sorted.length - 1])}` : sorted.map(shortDate).join(", ");
}
const demoEmail = (role) => `${role}@demo.forge.demo`;
const DEMO_CITY = {
	city: "Riverside",
	state: "MS",
	zip: "38600"
};
/**
* [id, name, rank, shift, assignment, station, ems, driver, emailRole, supervisor, hire (years ago)]
* DEMO-001..006 are the original demo identities (referenced by demo sign-in,
* internal email seeds and the employee-portal walkthrough) — keep their ids/names.
*/
const PERSONNEL_SPEC = [
	[
		"DEMO-001",
		"Chief A. Sample",
		"Fire Chief",
		"Administration",
		"Administration",
		"Station 1",
		"Paramedic",
		"Approved",
		"chief",
		"City Administrator",
		16
	],
	[
		"DEMO-002",
		"Deputy B. Example",
		"Deputy Chief",
		"Administration",
		"Operations",
		"Station 1",
		"Paramedic",
		"Approved",
		"deputy",
		"Chief A. Sample",
		14
	],
	[
		"DEMO-007",
		"Marshal G. Inspector",
		"Fire Marshal",
		"Administration",
		"Fire Prevention",
		"Station 1",
		"EMT",
		"Approved",
		"marshal",
		"Chief A. Sample",
		12
	],
	[
		"DEMO-008",
		"Captain H. Instructor",
		"Captain",
		"Administration",
		"Training Division",
		"Station 1",
		"Paramedic",
		"Approved",
		"training",
		"Deputy B. Example",
		11
	],
	[
		"DEMO-009",
		"Captain K. Protocol",
		"Captain",
		"Administration",
		"EMS Division",
		"Station 1",
		"Paramedic",
		"Approved",
		"ems",
		"Deputy B. Example",
		13
	],
	[
		"DEMO-033",
		"Inspector L. Checklist",
		"Fire Inspector",
		"Administration",
		"Fire Prevention",
		"Station 1",
		"EMT",
		"Approved",
		"inspector",
		"Marshal G. Inspector",
		4
	],
	[
		"DEMO-003",
		"Battalion C. Demo",
		"Battalion Chief",
		"A Shift",
		"Battalion 1",
		"Station 1",
		"AEMT",
		"Approved",
		"battalion",
		"Deputy B. Example",
		12
	],
	[
		"DEMO-010",
		"Captain J. Pilot",
		"Captain",
		"A Shift",
		"Engine 1",
		"Station 1",
		"Paramedic",
		"Approved",
		"a-e1-captain",
		"Battalion C. Demo",
		10
	],
	[
		"DEMO-011",
		"Engineer K. Preview",
		"Engineer",
		"A Shift",
		"Engine 1",
		"Station 1",
		"EMT",
		"Approved",
		"a-e1-engineer",
		"Captain J. Pilot",
		7
	],
	[
		"DEMO-006",
		"Firefighter F. Roster",
		"Firefighter",
		"A Shift",
		"Engine 1",
		"Station 1",
		"Paramedic",
		"Trainee",
		"ff-medic",
		"Captain J. Pilot",
		5
	],
	[
		"DEMO-012",
		"Lieutenant L. Model",
		"Lieutenant",
		"A Shift",
		"Engine 2",
		"Station 2",
		"EMT",
		"Approved",
		"a-e2-lieutenant",
		"Battalion C. Demo",
		9
	],
	[
		"DEMO-013",
		"Engineer M. Draft",
		"Engineer",
		"A Shift",
		"Engine 2",
		"Station 2",
		"AEMT",
		"Approved",
		"a-e2-engineer",
		"Lieutenant L. Model",
		6
	],
	[
		"DEMO-014",
		"Firefighter N. Proxy",
		"Firefighter",
		"A Shift",
		"Engine 2",
		"Station 2",
		"Paramedic",
		"Trainee",
		"a-e2-ff",
		"Lieutenant L. Model",
		3
	],
	[
		"DEMO-015",
		"Lieutenant O. Template",
		"Lieutenant",
		"A Shift",
		"Truck 3",
		"Station 3",
		"EMT",
		"Approved",
		"a-t3-lieutenant",
		"Battalion C. Demo",
		8
	],
	[
		"DEMO-016",
		"Engineer P. Fixture",
		"Engineer",
		"A Shift",
		"Truck 3",
		"Station 3",
		"EMT",
		"Approved",
		"a-t3-engineer",
		"Lieutenant O. Template",
		6
	],
	[
		"DEMO-034",
		"Firefighter G. Baseline",
		"Firefighter",
		"A Shift",
		"Truck 3",
		"Station 3",
		"EMT",
		"Trainee",
		"a-t3-ff",
		"Lieutenant O. Template",
		2
	],
	[
		"DEMO-035",
		"Firefighter H. Sandbox",
		"Firefighter",
		"A Shift",
		"Medic 1",
		"Station 1",
		"Paramedic",
		"Approved",
		"a-m1-medic",
		"Captain J. Pilot",
		6
	],
	[
		"DEMO-036",
		"Firefighter I. Prototype",
		"Firefighter",
		"A Shift",
		"Medic 1",
		"Station 1",
		"EMT",
		"Approved",
		"a-m1-emt",
		"Captain J. Pilot",
		3
	],
	[
		"DEMO-037",
		"Firefighter J. Placeholder",
		"Firefighter",
		"A Shift",
		"Medic 2",
		"Station 2",
		"Paramedic",
		"Approved",
		"a-m2-medic",
		"Lieutenant L. Model",
		8
	],
	[
		"DEMO-038",
		"Firefighter K. Sketch",
		"Firefighter",
		"A Shift",
		"Medic 2",
		"Station 2",
		"AEMT",
		"Approved",
		"a-m2-emt",
		"Lieutenant L. Model",
		4
	],
	[
		"DEMO-017",
		"Battalion Q. Scenario",
		"Battalion Chief",
		"B Shift",
		"Battalion 1",
		"Station 1",
		"Paramedic",
		"Approved",
		"b-battalion",
		"Deputy B. Example",
		15
	],
	[
		"DEMO-004",
		"Captain D. Trainee",
		"Captain",
		"B Shift",
		"Engine 1",
		"Station 1",
		"Paramedic",
		"Approved",
		"captain",
		"Battalion Q. Scenario",
		10
	],
	[
		"DEMO-018",
		"Engineer R. Replica",
		"Engineer",
		"B Shift",
		"Engine 1",
		"Station 1",
		"EMT",
		"Approved",
		"b-e1-engineer",
		"Captain D. Trainee",
		8
	],
	[
		"DEMO-019",
		"Firefighter S. Standby",
		"Firefighter",
		"B Shift",
		"Engine 1",
		"Station 1",
		"Paramedic",
		"Trainee",
		"b-e1-ff",
		"Captain D. Trainee",
		4
	],
	[
		"DEMO-020",
		"Lieutenant T. Outline",
		"Lieutenant",
		"B Shift",
		"Engine 2",
		"Station 2",
		"Paramedic",
		"Approved",
		"b-e2-lieutenant",
		"Battalion Q. Scenario",
		9
	],
	[
		"DEMO-021",
		"Engineer U. Exercise",
		"Engineer",
		"B Shift",
		"Engine 2",
		"Station 2",
		"EMT",
		"Approved",
		"b-e2-engineer",
		"Lieutenant T. Outline",
		7
	],
	[
		"DEMO-022",
		"Firefighter V. Practice",
		"Firefighter",
		"B Shift",
		"Engine 2",
		"Station 2",
		"EMT",
		"Trainee",
		"b-e2-ff",
		"Lieutenant T. Outline",
		2
	],
	[
		"DEMO-023",
		"Lieutenant W. Tabletop",
		"Lieutenant",
		"B Shift",
		"Truck 3",
		"Station 3",
		"EMT",
		"Approved",
		"b-t3-lieutenant",
		"Battalion Q. Scenario",
		11
	],
	[
		"DEMO-024",
		"Engineer X. Walkthrough",
		"Engineer",
		"B Shift",
		"Truck 3",
		"Station 3",
		"AEMT",
		"Approved",
		"b-t3-engineer",
		"Lieutenant W. Tabletop",
		6
	],
	[
		"DEMO-039",
		"Firefighter L. Storyboard",
		"Firefighter",
		"B Shift",
		"Truck 3",
		"Station 3",
		"EMT",
		"Trainee",
		"b-t3-ff",
		"Lieutenant W. Tabletop",
		1
	],
	[
		"DEMO-040",
		"Firefighter M. Benchmark",
		"Firefighter",
		"B Shift",
		"Medic 1",
		"Station 1",
		"Paramedic",
		"Approved",
		"b-m1-medic",
		"Captain D. Trainee",
		9
	],
	[
		"DEMO-041",
		"Firefighter N. Simulation",
		"Firefighter",
		"B Shift",
		"Medic 1",
		"Station 1",
		"EMT",
		"Approved",
		"b-m1-emt",
		"Captain D. Trainee",
		2
	],
	[
		"DEMO-042",
		"Firefighter O. Wireframe",
		"Firefighter",
		"B Shift",
		"Medic 2",
		"Station 2",
		"Paramedic",
		"Approved",
		"b-m2-medic",
		"Lieutenant T. Outline",
		5
	],
	[
		"DEMO-043",
		"Firefighter P. Exhibit",
		"Firefighter",
		"B Shift",
		"Medic 2",
		"Station 2",
		"EMT",
		"Approved",
		"b-m2-emt",
		"Lieutenant T. Outline",
		3
	],
	[
		"DEMO-025",
		"Battalion Y. Showcase",
		"Battalion Chief",
		"C Shift",
		"Battalion 1",
		"Station 1",
		"Paramedic",
		"Approved",
		"c-battalion",
		"Deputy B. Example",
		17
	],
	[
		"DEMO-026",
		"Captain Z. Trial",
		"Captain",
		"C Shift",
		"Engine 1",
		"Station 1",
		"Paramedic",
		"Approved",
		"c-e1-captain",
		"Battalion Y. Showcase",
		12
	],
	[
		"DEMO-027",
		"Engineer A. Prospect",
		"Engineer",
		"C Shift",
		"Engine 1",
		"Station 1",
		"EMT",
		"Approved",
		"c-e1-engineer",
		"Captain Z. Trial",
		7
	],
	[
		"DEMO-028",
		"Firefighter B. Specimen",
		"Firefighter",
		"C Shift",
		"Engine 1",
		"Station 1",
		"Paramedic",
		"Trainee",
		"c-e1-ff",
		"Captain Z. Trial",
		3
	],
	[
		"DEMO-029",
		"Lieutenant C. Rehearsal",
		"Lieutenant",
		"C Shift",
		"Engine 2",
		"Station 2",
		"EMT",
		"Approved",
		"c-e2-lieutenant",
		"Battalion Y. Showcase",
		9
	],
	[
		"DEMO-030",
		"Engineer D. Mockup",
		"Engineer",
		"C Shift",
		"Engine 2",
		"Station 2",
		"EMT",
		"Approved",
		"c-e2-engineer",
		"Lieutenant C. Rehearsal",
		5
	],
	[
		"DEMO-031",
		"Firefighter E. Instance",
		"Firefighter",
		"C Shift",
		"Engine 2",
		"Station 2",
		"Paramedic",
		"Trainee",
		"c-e2-ff",
		"Lieutenant C. Rehearsal",
		1
	],
	[
		"DEMO-032",
		"Lieutenant F. Drill",
		"Lieutenant",
		"C Shift",
		"Truck 3",
		"Station 3",
		"Paramedic",
		"Approved",
		"c-t3-lieutenant",
		"Battalion Y. Showcase",
		10
	],
	[
		"DEMO-005",
		"Firefighter E. Member",
		"Firefighter",
		"C Shift",
		"Truck 3",
		"Station 3",
		"EMT",
		"Approved",
		"ff-emt",
		"Lieutenant F. Drill",
		6
	],
	[
		"DEMO-044",
		"Firefighter Q. Sampler",
		"Firefighter",
		"C Shift",
		"Medic 1",
		"Station 1",
		"Paramedic",
		"Approved",
		"c-m1-medic",
		"Captain Z. Trial",
		7
	],
	[
		"DEMO-045",
		"Firefighter R. Scaffold",
		"Firefighter",
		"C Shift",
		"Medic 1",
		"Station 1",
		"EMT",
		"Approved",
		"c-m1-emt",
		"Captain Z. Trial",
		2
	],
	[
		"DEMO-046",
		"Firefighter S. Blueprint",
		"Firefighter",
		"C Shift",
		"Medic 2",
		"Station 2",
		"Paramedic",
		"Approved",
		"c-m2-medic",
		"Lieutenant C. Rehearsal",
		10
	],
	[
		"DEMO-047",
		"Firefighter T. Facsimile",
		"Firefighter",
		"C Shift",
		"Medic 2",
		"Station 2",
		"AEMT",
		"Approved",
		"c-m2-emt",
		"Lieutenant C. Rehearsal",
		4
	],
	[
		"DEMO-048",
		"Firefighter U. Casefile",
		"Firefighter",
		"C Shift",
		"Truck 3",
		"Station 3",
		"EMT",
		"Trainee",
		"c-t3-ff",
		"Lieutenant F. Drill",
		1
	]
];
/** Certifications due within 90 days (feature showcase); everything else is comfortably current. */
const EXPIRING_SOON = {
	"DEMO-006:Paramedic": {
		offset: 18,
		renewal: "Submitted"
	},
	"DEMO-005:Firefighter II": {
		offset: 46,
		renewal: "Not Started"
	},
	"DEMO-004:Fire Instructor I": {
		offset: 73,
		renewal: "In Progress"
	}
};
const FIRE_OFFICER_BY_RANK = {
	"Fire Chief": "Fire Officer IV",
	"Deputy Chief": "Fire Officer III",
	"Battalion Chief": "Fire Officer III",
	Captain: "Fire Officer II",
	Lieutenant: "Fire Officer I"
};
function certTypesFor(spec) {
	const [id, , rank, , assignment, , ems] = spec;
	const types = [[
		ems === "Paramedic" ? "Paramedic" : ems === "AEMT" ? "AEMT" : "EMT",
		"EMS",
		2
	]];
	types.push([
		"Firefighter II",
		"Fire",
		3
	]);
	if (FIRE_OFFICER_BY_RANK[rank]) types.push([
		FIRE_OFFICER_BY_RANK[rank],
		"Fire",
		3
	]);
	if (rank === "Engineer") types.push([
		assignment === "Truck 3" ? "Driver/Operator - Aerial" : "Driver/Operator - Pumper",
		"Driver",
		3
	]);
	if (rank === "Fire Inspector") types.push([
		"Fire Inspector I",
		"Prevention",
		3
	]);
	if (rank === "Fire Marshal") types.push([
		"Fire Inspector II",
		"Prevention",
		3
	], [
		"Fire Investigator",
		"Prevention",
		3
	]);
	if (id === "DEMO-008") types.push([
		"Fire Instructor II",
		"Fire",
		3
	]);
	if (id === "DEMO-004") types.push([
		"Fire Instructor I",
		"Fire",
		3
	]);
	if (ems === "Paramedic" || ems === "AEMT") types.push([
		"ACLS",
		"EMS",
		2
	]);
	return types;
}
const demoCertifications = [];
const certificationsByPerson = {};
let certSeq = 100;
PERSONNEL_SPEC.forEach((spec, personIndex) => {
	const [id, name] = spec;
	certificationsByPerson[id] = [];
	certTypesFor(spec).forEach(([type, category, termYears], certIndex) => {
		const special = EXPIRING_SOON[`${id}:${type}`];
		const offset = special ? special.offset : 120 + (personIndex * 67 + certIndex * 151) % 670;
		const status = offset < 0 ? "Expired" : offset <= 30 ? "Due Soon" : "Active";
		certSeq += 1;
		demoCertifications.push({
			id: `CERT-D${certSeq}`,
			person: name,
			personnelId: id,
			type,
			category,
			issue: longDate(offset - termYears * 365),
			expires: longDate(offset),
			days: offset,
			renewal: special ? special.renewal : "Not Started",
			status,
			document: `${type.replace(/[^A-Za-z0-9]+/g, " ").trim()} Card.pdf`
		});
		certificationsByPerson[id].push([
			type,
			longDate(offset),
			status
		]);
	});
});
const demoPersonnel = PERSONNEL_SPEC.map((spec, index) => {
	const [id, name, rank, shift, assignment, station, ems, driver, emailRole, supervisor, hireYearsAgo] = spec;
	const initials = name.split(" ").slice(1).map((part) => part[0]).join("").replace(/[^A-Z]/g, "");
	const serial = String(index + 1).padStart(4, "0");
	return {
		id,
		name,
		initials,
		rank,
		shift,
		assignment,
		ems,
		driver,
		status: "Active",
		email: demoEmail(emailRole),
		phone: `(555) 010-${serial}`,
		station,
		hireDate: yearsAgoLong(hireYearsAgo, index * 5 % 12, index * 7 % 27 + 1),
		supervisor,
		address: `${100 + index * 12} Riverfront Pkwy`,
		...DEMO_CITY,
		emergencyFirstName: "Emergency",
		emergencyLastName: "Contact",
		emergencyRelationship: index % 3 === 0 ? "Parent" : "Spouse",
		emergencyPhone: `(555) 019-${serial}`,
		emergencySameAddress: index % 3 !== 0,
		documents: ["Sample Employment File.pdf"],
		certifications: certificationsByPerson[id]
	};
});
const personById = Object.fromEntries(demoPersonnel.map((person) => [person.id, person]));
const DEFICIT_DAY = nextWorkDay("B Shift", 5);
const ROSTER_A_VACATION = nextWorkDay("A Shift", 7);
const MEMBER_VACATION_1 = nextWorkDay("C Shift", 12);
const MEMBER_VACATION_2 = nextWorkDay("C Shift", MEMBER_VACATION_1 + 1);
const TRIAL_VACATION = nextWorkDay("C Shift", 18);
const MODEL_SICK_PAST = nextWorkDay("A Shift", -6);
function leaveRequest(id, personnelId, type, offsets, status, extra = {}) {
	const person = personById[personnelId];
	const sorted = [...offsets].sort((a, b) => a - b);
	const totalHours = person.shift === "Administration" ? 8 * offsets.length : 24 * offsets.length;
	return {
		id,
		person: person.name,
		personnelId,
		type,
		dates: datesLabel(sorted),
		selectedDates: sorted.map(isoDate),
		startTime: "07:00",
		totalHours: String(totalHours),
		hours: `${totalHours} hrs`,
		status,
		submittedAt: timestampAt(Math.min(sorted[0] - 9, -1)),
		...extra
	};
}
const demoLeaveRequests = [
	leaveRequest("L-D100", "DEMO-001", "Training", [
		10,
		11,
		12
	], "Approved", { notes: "State fire chiefs' conference" }),
	leaveRequest("L-D101", "DEMO-006", "Vacation", [ROSTER_A_VACATION], "Approved"),
	leaveRequest("L-D102", "DEMO-005", "Vacation", [MEMBER_VACATION_1, MEMBER_VACATION_2], "Pending", {
		approvalStage: "battalionChief",
		assignedOfficer: "Lieutenant F. Drill",
		assignedOfficerId: "DEMO-032",
		assignedBattalionChief: "Battalion Y. Showcase",
		assignedBattalionChiefId: "DEMO-025"
	}),
	leaveRequest("L-D103", "DEMO-018", "Vacation", [DEFICIT_DAY], "Approved"),
	leaveRequest("L-D104", "DEMO-022", "Military Leave", [DEFICIT_DAY], "Approved", { notes: "Annual training — orders on file" }),
	leaveRequest("L-D105", "DEMO-026", "Vacation", [TRIAL_VACATION], "Pending", {
		approvalStage: "battalionChief",
		assignedBattalionChief: "Battalion Y. Showcase",
		assignedBattalionChiefId: "DEMO-025"
	}),
	leaveRequest("L-D106", "DEMO-012", "Sick", [MODEL_SICK_PAST], "Approved")
];
function tradeRecord(id, requesterId, coverageId, giveOffset, receiveOffset, status, submittedOffset) {
	const requester = personById[requesterId];
	const coverage = personById[coverageId];
	const chiefs = [requester.shift, coverage.shift].map((shift) => {
		const chief = demoPersonnel.find((p) => p.rank === "Battalion Chief" && p.shift === shift);
		return {
			personnelId: chief.id,
			name: chief.name,
			shift
		};
	});
	const approved = /approved/i.test(status);
	return {
		id,
		requestedBy: requester.name,
		personnelId: requester.id,
		give: `${shortDate(giveOffset)} - ${requester.shift}`,
		receive: `${shortDate(receiveOffset)} - ${coverage.shift}`,
		giveDayId: isoDate(giveOffset),
		receiveDayId: isoDate(receiveOffset),
		giveShift: requester.shift,
		receiveShift: coverage.shift,
		coverage: coverage.name,
		assignedCoverageMember: coverage.name,
		coveragePersonnelId: coverage.id,
		assignedBattalionChiefs: chiefs,
		assignedBattalionChiefIds: chiefs.map((chief) => chief.personnelId),
		battalionApprovals: approved ? chiefs.map((chief) => ({
			...chief,
			decision: "Approved",
			at: timestampAt(submittedOffset + 1)
		})) : [],
		approvalStage: approved ? "complete" : /awaiting/i.test(status) ? "coverageMember" : "battalionChief",
		submitted: shortDate(submittedOffset),
		submittedAt: timestampAt(submittedOffset),
		status
	};
}
const TRADE_1_GIVE = nextWorkDay("C Shift", 8);
const TRADE_1_RECEIVE = nextWorkDay("B Shift", TRADE_1_GIVE + 1) === DEFICIT_DAY ? nextWorkDay("B Shift", DEFICIT_DAY + 1) : nextWorkDay("B Shift", TRADE_1_GIVE + 1);
const TRADE_2_GIVE = nextWorkDay("A Shift", 13);
const TRADE_2_RECEIVE = nextWorkDay("C Shift", TRADE_2_GIVE + 1);
const TRADE_3_GIVE = nextWorkDay("A Shift", 2);
const TRADE_3_RECEIVE = (() => {
	const candidate = nextWorkDay("B Shift", TRADE_3_GIVE + 1);
	return candidate === DEFICIT_DAY ? nextWorkDay("B Shift", DEFICIT_DAY + 1) : candidate;
})();
tradeRecord("TR-D301", "DEMO-005", "DEMO-022", TRADE_1_GIVE, TRADE_1_RECEIVE, "Awaiting Member", -1), tradeRecord("TR-D302", "DEMO-006", "DEMO-028", TRADE_2_GIVE, TRADE_2_RECEIVE, "Pending Review", -2), tradeRecord("TR-D303", "DEMO-013", "DEMO-021", TRADE_3_GIVE, TRADE_3_RECEIVE, "Approved", -6);
`${isoDate(DEFICIT_DAY)}`, isoDate(DEFICIT_DAY), shortDate(DEFICIT_DAY), timestampAt(-1, 14), `${isoDate(MODEL_SICK_PAST)}`, isoDate(MODEL_SICK_PAST), shortDate(MODEL_SICK_PAST), timestampAt(MODEL_SICK_PAST - 1, 18), timestampAt(MODEL_SICK_PAST - 1, 19);
const SHIFT_SIZE = 14;
const MINIMUM_STAFFING = 13;
Array.from({ length: 35 }, (_, index) => {
	const offset = index - 7;
	const id = isoDate(offset);
	const shift = shiftOn(offset);
	const leave = demoLeaveRequests.filter((request) => request.status === "Approved" && request.selectedDates.includes(id) && personById[request.personnelId]?.shift === shift).length;
	const staffed = SHIFT_SIZE - leave;
	return {
		id,
		weekday: weekday(offset),
		date: shortDate(offset),
		shift,
		staffed,
		minimum: MINIMUM_STAFFING,
		leave,
		status: staffed >= MINIMUM_STAFFING ? "Complete" : "Deficit"
	};
});
function training(id, course, category, offset, hours, attendees, capacity, completion, status, members, notes, { instructor = "Captain H. Instructor", expiresYears = 0, endOffset = offset } = {}) {
	return {
		id,
		course,
		category,
		date: longDate(offset),
		endDate: longDate(endOffset),
		instructor,
		hours,
		attendees,
		capacity,
		completion,
		expirationDate: expiresYears ? isoDate(offset + expiresYears * 365) : "",
		status,
		members,
		notes
	};
}
training("TRN-D090", "Live Fire Evolution — A Shift", "Fire", -40, 4, 9, 12, 100, "Complete", "A Shift", "Company-level live fire at the county burn building."), training("TRN-D091", "Live Fire Evolution — B Shift", "Fire", -39, 4, 9, 12, 100, "Complete", "B Shift", "Company-level live fire at the county burn building."), training("TRN-D092", "Live Fire Evolution — C Shift", "Fire", -38, 4, 9, 12, 100, "Complete", "C Shift", "Company-level live fire at the county burn building."), training("TRN-D093", "SCBA Confidence & Mayday Drills", "Fire", -33, 3, 27, 30, 100, "Complete", "All line personnel", "Annual air-management and Mayday procedures."), training("TRN-D094", "Pediatric Airway Management", "EMS CE", -28, 2, 14, 18, 100, "Complete", "EMS personnel", "Pediatric advanced airway skills lab.", {
	instructor: "Battalion Q. Scenario",
	expiresYears: 2
}), training("TRN-D095", "Hazmat Operations Refresher", "Fire", -25, 4, 26, 30, 100, "Complete", "All line personnel", "Annual Ops-level refresher with tabletop.", { expiresYears: 1 }), training("TRN-D096", "Vehicle Extrication", "Fire", -21, 4, 18, 18, 100, "Complete", "Engine 1 / Rescue 1 crews", "New-vehicle construction and hydraulic tool ops."), training("TRN-D097", "Driver Pump Operations", "Driver", -18, 4, 9, 12, 100, "Complete", "Driver/operators", "Pump operations and water supply.", { expiresYears: 1 }), training("TRN-D098", "Aerial Operations", "Driver", -16, 4, 6, 8, 100, "Complete", "Truck 3 crews", "Aerial set-up, scrub area and stabilization."), training("TRN-D099", "Stroke & STEMI Protocol Update", "EMS CE", -14, 2, 28, 30, 100, "Complete", "EMS personnel", "2026 protocol changes with medical director.", {
	instructor: "Deputy B. Example",
	expiresYears: 2
}), training("TRN-D100", "Command Staff Briefing", "Officer", -12, 2, 8, 10, 100, "Complete", "Administration", "Monthly command staff readiness briefing.", { instructor: "Chief A. Sample" }), training("TRN-D101", "Bloodborne Pathogens Annual", "EMS CE", -10, 1, 31, 31, 100, "Complete", "All personnel", "OSHA annual exposure-control training.", { expiresYears: 1 }), training("TRN-D102", "Search & Rescue Fundamentals", "Fire", -8, 3, 17, 18, 100, "Complete", "Probationary & line FFs", "Primary/secondary search and VES."), training("TRN-D103", "Hose Testing Procedures", "Fire", -5, 2, 12, 15, 100, "Complete", "Driver/operators", "NFPA 1962 annual hose test procedure."), training("TRN-D104", "Fire Inspection Basics for Crews", "Officer", -3, 2, 11, 12, 100, "Complete", "Company officers", "Company-level inspections and pre-plan updates.", { instructor: "Marshal G. Inspector" }), training("TRN-D105", "Rapid Intervention Team Ops", "Fire", -2, 4, 9, 12, 100, "Complete", "A Shift", "RIT deployment and accountability."), training("TRN-D106", "Company Officer Leadership Series", "Officer", -1, 16, 9, 10, 75, "In Progress", "Captains & lieutenants", "Four-session leadership course.", {
	instructor: "Deputy B. Example",
	endOffset: 13
}), training("TRN-D107", "Ice & Water Rescue Awareness", "Fire", 6, 3, 14, 24, 0, "Scheduled", "All line personnel", "Seasonal awareness and shore-based rescue."), training("TRN-D108", "Command Staff Briefing", "Officer", 18, 2, 7, 10, 0, "Scheduled", "Administration", "Monthly command staff readiness briefing.", { instructor: "Chief A. Sample" });
longDate(41), longDate(54), longDate(23), longDate(9), longDate(72), longDate(28), longDate(15), longDate(-4);
longDate(-6), longDate(-2), longDate(-9), longDate(-17);
longDate(64), longDate(38), longDate(97), longDate(5), longDate(120), longDate(46), longDate(152), longDate(201);
longDate(-40), longDate(325), longDate(-38), longDate(327), longDate(-345), longDate(20), longDate(-5), longDate(360), longDate(-200), longDate(165);
longDate(-350), longDate(15), longDate(-45), longDate(-4), longDate(-340), longDate(25), longDate(-20), longDate(8), longDate(-60), longDate(305), longDate(-330), longDate(35), longDate(-12), longDate(353), longDate(-355), longDate(10);
longDate(15), longDate(-4), longDate(25), longDate(-20), longDate(-60), longDate(35), longDate(-12), longDate(10), longDate(-45);
longDate(-70), longDate(-40), longDate(-300), longDate(-25), longDate(-12);
const DOCUMENT_AUTHORS = {
	"Stephen White": "Chief A. Sample",
	"Jeremy Powell": "Deputy B. Example",
	"EMS Chief": "Deputy B. Example",
	"Training Officer": "Captain H. Instructor",
	"Safety Officer": "Captain H. Instructor",
	"Fleet Captain": "Captain D. Trainee",
	"Prevention Bureau": "Marshal G. Inspector"
};
initialDocuments.map((doc) => ({
	...doc,
	title: doc.title.replace(/^\d{4} Annual Training Plan$/, "Annual Training Plan"),
	uploadedBy: DOCUMENT_AUTHORS[doc.uploadedBy] || doc.uploadedBy
})), buildDemoNerisReports();
//#endregion
//#region src/data/tenants/index.js
function resolveDepartmentSettingsDefaults(departmentId = "") {
	if (isDemoDepartment(departmentId)) return {
		...demoDepartmentSettings,
		departmentId
	};
	return createDepartmentSettingsTemplate(departmentId);
}
//#endregion
//#region src/lib/departmentBranchUtils.js
const STATE_CODE_PATTERN = /^[A-Z]{2}$/;
function composeDepartmentAddressLine({ address = "", city = "", stateId = "", zip = "" } = {}) {
	return [String(address || "").trim(), [String(city || "").trim(), [String(stateId || "").trim().toUpperCase(), String(zip || "").trim()].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter(Boolean).join(", ");
}
function inferStateIdFromAddress(address = "") {
	const text = String(address || "").trim();
	if (!text) return "";
	const trailingState = text.match(/,\s*([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/);
	if (trailingState) return trailingState[1].toUpperCase();
	const zipState = text.match(/\b([A-Za-z]{2})\b\s+\d{5}(?:-\d{4})?\b/);
	if (zipState) return zipState[1].toUpperCase();
	return "";
}
function normalizeDepartmentStateId(stateId = "", address = "") {
	const trimmed = String(stateId || "").trim().toUpperCase();
	if (STATE_CODE_PATTERN.test(trimmed)) return trimmed;
	return inferStateIdFromAddress(address);
}
String(process.env?.VITE_TENANT_ROOT_DOMAIN || "forgeresponder.com").trim().toLowerCase();
String(process.env?.VITE_TENANT_SUBDOMAINS || "").toLowerCase();
//#endregion
//#region src/lib/rmsAppUrl.js
function normalizeUrl$1(value, fallback) {
	const raw = (value || fallback || "").trim();
	if (!raw) return fallback;
	return (/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).replace(/\/$/, "");
}
const FORGE_RMS_APP_URL = normalizeUrl$1(process.env.VITE_RMS_APP_URL, "https://rms-dashboard-7562e.web.app");
new URL(FORGE_RMS_APP_URL).host;
//#endregion
//#region src/lib/gatewayRouting.js
function normalizeGatewayDepartmentId(value = "") {
	return String(value).trim().toLowerCase();
}
//#endregion
//#region src/lib/platformUrls.js
function normalizeUrl(value, fallback) {
	const raw = (value || fallback || "").trim();
	if (!raw) return fallback;
	return (/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).replace(/\/$/, "");
}
/** Public marketing site — company info, not the RMS application. */
const FORGE_PUBLIC_WEBSITE_URL = normalizeUrl(process.env.VITE_PUBLIC_WEBSITE_URL, "https://forgepublicsafety.com");
new URL(FORGE_PUBLIC_WEBSITE_URL).host;
`${FORGE_RMS_APP_URL}`;
`${FORGE_RMS_APP_URL}`;
`${normalizeUrl(process.env.VITE_ACADEMY_HOSTING_URL, "https://forge-academy-95f84.web.app")}`;
//#endregion
//#region src/data/platformBrand.js
const defaultPlatformConfig = {
	name: "FORGE PUBLIC SAFETY",
	platformTitle: "FORGE RMS",
	platformLabel: "FORGE RMS Platform",
	tagline: "ONE PLATFORM. ONE MISSION.",
	description: "Multi-department public safety RMS platform. Each agency runs as its own branch with shared core modules.",
	websiteUrl: FORGE_PUBLIC_WEBSITE_URL,
	rmsAppUrl: FORGE_RMS_APP_URL,
	logoUrl: DEFAULT_PLATFORM_LOGO_PATH,
	browserTitle: "FORGE Public Safety RMS",
	faviconUrl: "/favicon.png",
	poweredByLabel: "POWERED BY",
	version: "2.5.0",
	status: "active",
	availableModules: ADMIN_MODULE_OPTIONS.map((module) => module.key),
	/** Creator allowlist for Pre-Fire Plan feature flags (null/omitted = all allowed). */
	availablePreplanFeatures: null
};
({ ...defaultPlatformConfig });
//#endregion
//#region src/lib/platformInheritance.js
/** Keep platform module lists current when new modules ship after initial platform setup. */
function resolveAvailableModules(storedModules) {
	const defaults = defaultPlatformConfig.availableModules;
	if (!Array.isArray(storedModules) || !storedModules.length) return [...defaults];
	const merged = [...storedModules];
	for (const moduleKey of defaults) if (!merged.includes(moduleKey)) merged.push(moduleKey);
	return merged;
}
function normalizePlatformConfig(platformConfig = {}) {
	const merged = {
		...defaultPlatformConfig,
		...platformConfig
	};
	return {
		...merged,
		availableModules: resolveAvailableModules(merged.availableModules)
	};
}
function buildInheritedPlatformSnapshot(platformConfig = {}) {
	const merged = normalizePlatformConfig(platformConfig);
	return {
		name: merged.name,
		platformTitle: merged.platformTitle,
		platformLabel: merged.platformLabel,
		tagline: merged.tagline,
		description: merged.description,
		websiteUrl: merged.websiteUrl,
		rmsAppUrl: merged.rmsAppUrl,
		logoUrl: merged.logoUrl,
		poweredByLabel: merged.poweredByLabel,
		version: merged.version,
		status: merged.status,
		availableModules: merged.availableModules
	};
}
function applyPlatformToDepartmentProfile(profile = {}, platformConfig = {}, departmentId = "") {
	const inherited = buildInheritedPlatformSnapshot(platformConfig);
	return {
		...profile,
		id: departmentId || profile.id,
		productTitle: inherited.platformTitle
	};
}
function resolveEnabledModules(storedModules = [], platformConfig = {}) {
	const available = buildInheritedPlatformSnapshot(platformConfig).availableModules;
	const defaults = defaultDepartmentSettings.enabledModules.filter((moduleKey) => available.includes(moduleKey));
	const merged = [...Array.isArray(storedModules) && storedModules.length ? storedModules.filter((moduleKey) => available.includes(moduleKey)) : [...defaults]];
	for (const moduleKey of defaults) if (!merged.includes(moduleKey)) merged.push(moduleKey);
	return merged;
}
function applyPlatformToDepartmentSettings(settings = {}, platformConfig = {}, departmentId = "") {
	const inherited = buildInheritedPlatformSnapshot(platformConfig);
	const enabledModules = resolveEnabledModules(settings.enabledModules, platformConfig);
	return {
		...settings,
		departmentId: departmentId || settings.departmentId,
		enabledModules,
		platform: {
			name: inherited.name,
			platformTitle: inherited.platformTitle,
			platformLabel: inherited.platformLabel,
			tagline: inherited.tagline,
			description: inherited.description,
			websiteUrl: inherited.websiteUrl,
			rmsAppUrl: inherited.rmsAppUrl,
			logoUrl: inherited.logoUrl,
			poweredByLabel: inherited.poweredByLabel,
			version: inherited.version
		}
	};
}
//#endregion
//#region src/lib/departmentProvisioning.js
function slugifyDepartmentId(value = "") {
	return String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
/** State fire department ID (FDID / NFIRS ID): 5 digits, or "" when not given. */
function normalizeFdid(value = "") {
	const digits = String(value || "").replace(/\D/g, "");
	return digits.length >= 4 && digits.length <= 5 ? digits.padStart(5, "0") : "";
}
function buildNewDepartmentProfile(departmentId, input = {}, platformConfig = {}) {
	const name = input.name?.trim() || departmentId;
	const shortName = input.shortName?.trim() || name;
	const city = input.city?.trim() || "";
	const zip = input.zip?.trim() || "";
	const stateId = input.stateId?.trim().toUpperCase() || "";
	const addressLine = composeDepartmentAddressLine({
		address: input.address?.trim() || "",
		city,
		stateId,
		zip
	});
	return applyPlatformToDepartmentProfile({
		id: departmentId,
		name,
		shortName,
		displayTitle: input.displayTitle?.trim() || name,
		themeName: name,
		branchLabel: input.branchLabel?.trim() || "Department Branch",
		logoUrl: input.logoUrl || "/forge-logo.png",
		address: input.address?.trim() || "",
		city,
		zip,
		stateId: stateId || inferStateIdFromAddress(addressLine),
		fdid: normalizeFdid(input.fdid),
		contactEmail: input.contactEmail?.trim() || "",
		contactPhone: input.contactPhone?.trim() || "",
		timezone: input.timezone?.trim() || "America/Chicago",
		stations: [],
		shifts: [],
		status: "active"
	}, platformConfig, departmentId);
}
function buildDepartmentGatewayRecord(departmentId, profile = {}) {
	const gatewayId = normalizeGatewayDepartmentId(departmentId);
	return {
		gatewayId,
		departmentId: gatewayId,
		label: profile.name || gatewayId,
		departmentName: profile.name || gatewayId,
		departmentShortName: profile.shortName || profile.name || gatewayId,
		logoUrl: profile.logoUrl || "/forge-logo.png",
		status: profile.status || "active"
	};
}
//#endregion
//#region src/data/platformSubscriptions.js
/** @typedef {'trial' | 'active' | 'past_due' | 'suspended' | 'cancelled'} SubscriptionStatus */
/** @typedef {'monthly' | 'annual' | 'complimentary'} BillingCycle */
/** @typedef {'manual' | 'invoice' | 'stripe' | 'purchase_order'} PaymentMethod */
const SUBSCRIPTION_STATUSES = {
	TRIAL: "trial",
	ACTIVE: "active",
	PAST_DUE: "past_due",
	SUSPENDED: "suspended",
	CANCELLED: "cancelled"
};
function addDaysIso(isoDate, days) {
	const base = isoDate ? /* @__PURE__ */ new Date(`${isoDate.slice(0, 10)}T12:00:00`) : /* @__PURE__ */ new Date();
	base.setDate(base.getDate() + days);
	return base.toISOString().slice(0, 10);
}
//#endregion
//#region src/lib/departmentShell.js
/**
* Everything a brand-new department is made of, as plain data: profile, settings, default
* roles, the public registry record and the web address record. Pure (no Firestore), so the
* Creator Console (registerPlatformDepartment) and the server (functions/lib/tenantLifecycle.js,
* via the generated copy in functions/lib/generated/departmentShell.cjs) build the same thing.
*
* After changing this file or anything it imports, run `npm run build:functions-shared`.
*/
/**
* @returns {{ profile: object, subscription: object, term: object, writes: { path: string, data: object }[] }}
* `term` is the start and end dates chosen (or the default term); `subscription` is what settings store.
* Each write is a merge-set; apply them all in one batch.
*/
function buildDepartmentShell(departmentId, profile = {}, platformConfigInput = {}, now = (/* @__PURE__ */ new Date()).toISOString()) {
	const platformConfig = normalizePlatformConfig(platformConfigInput);
	const profileSubscription = normalizeSubscription(profile.subscription);
	const subscription = profileSubscription.startDate && profileSubscription.expirationDate ? profileSubscription : defaultSubscriptionDates(new Date(now));
	const departmentProfile = buildNewDepartmentProfile(departmentId, profile, platformConfig);
	const departmentSettings = applyPlatformToDepartmentSettings({
		...resolveDepartmentSettingsDefaults(departmentId),
		departmentId,
		subscription
	}, platformConfig, departmentId);
	const gatewayRecord = buildDepartmentGatewayRecord(departmentId, departmentProfile);
	const writes = [
		{
			path: `departments/${departmentId}/profile/main`,
			data: {
				...departmentProfile,
				createdAt: now,
				updatedAt: now
			}
		},
		{
			path: `departments/${departmentId}/settings/main`,
			data: {
				...departmentSettings,
				onboardingRequired: true,
				createdAt: now,
				updatedAt: now
			}
		},
		...defaultRoles.map((role) => ({
			path: `departments/${departmentId}/roles/${role.id}`,
			data: {
				...role,
				createdAt: now,
				updatedAt: now
			}
		})),
		{
			path: `platformDepartments/${departmentId}`,
			data: {
				id: departmentId,
				name: departmentProfile.name,
				shortName: departmentProfile.shortName,
				branchLabel: departmentProfile.branchLabel,
				status: departmentProfile.status || "active",
				stateId: normalizeDepartmentStateId(departmentProfile.stateId, departmentProfile.address),
				address: departmentProfile.address || "",
				city: departmentProfile.city || "",
				zip: departmentProfile.zip || "",
				subscription: departmentSettings.subscription,
				createdAt: now,
				updatedAt: now
			}
		},
		{
			path: `rmsGateways/${departmentId}`,
			data: {
				...gatewayRecord,
				createdAt: now,
				updatedAt: now
			}
		}
	];
	return {
		profile: departmentProfile,
		subscription: departmentSettings.subscription,
		term: subscription,
		writes
	};
}
/**
* The first platformSubscriptions record for a department. Departments are approved by hand,
* so a new one is active; a trial only when asked for, complimentary only when asked for.
*/
function buildInitialSubscription({ departmentId, departmentName = "", legacy = {}, billingContactEmail = "", trial = false, complimentary = false, planId, userId = "", now = (/* @__PURE__ */ new Date()).toISOString() } = {}) {
	const today = now.slice(0, 10);
	const term = normalizeSubscription(legacy);
	const isTrial = !complimentary && trial === true;
	const periodStart = term.startDate || today;
	const periodEnd = term.expirationDate || addDaysIso(today, isTrial ? 30 : 365);
	return {
		departmentId,
		departmentName: departmentName || departmentId,
		planId: planId ?? (complimentary ? "enterprise" : "standard"),
		status: isTrial ? SUBSCRIPTION_STATUSES.TRIAL : SUBSCRIPTION_STATUSES.ACTIVE,
		billingCycle: complimentary ? "complimentary" : "monthly",
		currency: "USD",
		amountCents: 0,
		trialEndsAt: isTrial ? periodEnd : "",
		currentPeriodStart: periodStart,
		currentPeriodEnd: periodEnd,
		renewalDate: periodEnd,
		billingContactEmail,
		paymentMethod: "manual",
		autoRenew: true,
		createdAt: now,
		updatedAt: now,
		updatedBy: userId
	};
}
//#endregion
exports.buildDepartmentShell = buildDepartmentShell;
exports.buildInitialSubscription = buildInitialSubscription;
exports.slugifyDepartmentId = slugifyDepartmentId;
