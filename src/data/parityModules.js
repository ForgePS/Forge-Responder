/**
 * Registry for the modules added to match the fire-service RMS market (docs/parity/PLAN.md):
 * PPE & SCBA (NFPA 1850), health and exposure records, fire investigations, after
 * action reviews, permits, plan review, the controlled substances ledger, response
 * performance and accreditation reporting, EMS performance, and the AI agents.
 *
 * One place says, for each new desktop page and Employee Portal page: its menu group,
 * icon, plan module, the permissions that open it and the component that renders it.
 * App.jsx, permissions.js, adminRegistry.js and employeePortalNav.js read from here so
 * the modules plug in without growing those files' hand-written chains.
 */
import { lazy } from "react";
import { PARITY_NAV_MODULES, PARITY_PAGE_ANY_OF } from "./parityPermissions.js";

export { PARITY_MODULE_OPTIONS } from "./parityPermissions.js";
import {
  Activity,
  AudioLines,
  Award,
  Biohazard,
  Clapperboard,
  ClipboardList,
  DraftingCompass,
  FileSearch,
  HeartHandshake,
  HeartPulse,
  Lock,
  MessageSquareHeart,
  Presentation,
  Radio,
  ScanLine,
  Shirt,
  Stamp,
  Timer,
  Wind,
} from "lucide-react";

/** Menu groups added to the desktop sidebar, in order, after the group named in `after`. */
export const PARITY_NAV_GROUPS = [
  {
    label: "PPE & SCBA",
    description: "NFPA 1850 turnout gear and SCBA lifecycle: inventory, assignments, cleaning, inspections, repairs and testing.",
    after: "Apparatus & Equipment",
  },
  {
    label: "AI Agents",
    description: "Purpose-built AI for the fire service: board reports, culture check-ins, community feedback, document capture and incident videos.",
    after: "Forge AI Assistant",
  },
];

/**
 * Desktop pages. `group` is an existing sidebar group label (or one of PARITY_NAV_GROUPS);
 * `prevention` places the page in the Occupancies & Fire Inspections tree instead.
 * Plan modules and the permissions that open each page: src/data/parityPermissions.js.
 */
export const PARITY_PAGES = [
  // Incident Reporting & NERIS
  { name: "After Action Reviews", icon: ClipboardList, group: "Incident Reporting & NERIS", load: () => import("../pages/AfterActionReviewsPage.jsx") },
  { name: "Fire Investigations", icon: FileSearch, group: "Incident Reporting & NERIS", load: () => import("../pages/FireInvestigationsPage.jsx") },
  { name: "Dispatch Audio", icon: AudioLines, group: "Incident Reporting & NERIS", load: () => import("../pages/DispatchAudioPage.jsx") },
  // EMS & ePCR
  { name: "Controlled Substances", icon: Lock, group: "EMS & ePCR", load: () => import("../pages/ControlledSubstancesPage.jsx") },
  { name: "EMS Performance", icon: Activity, group: "EMS & ePCR", load: () => import("../pages/EmsPerformancePage.jsx") },
  // PPE & SCBA
  { name: "PPE & Gear", icon: Shirt, group: "PPE & SCBA", load: () => import("../pages/PpePage.jsx") },
  { name: "SCBA", icon: Wind, group: "PPE & SCBA", load: () => import("../pages/ScbaPage.jsx") },
  // Prevention (Occupancies & Fire Inspections tree)
  { name: "Permits", icon: Stamp, prevention: true, load: () => import("../pages/PermitsPage.jsx") },
  { name: "Plan Review", icon: DraftingCompass, prevention: true, load: () => import("../pages/PlanReviewPage.jsx") },
  // Analytics & Heat Mapping
  { name: "Response Performance", icon: Timer, group: "Analytics & Heat Mapping", load: () => import("../pages/ResponsePerformancePage.jsx") },
  { name: "Accreditation & ISO", icon: Award, group: "Analytics & Heat Mapping", load: () => import("../pages/AccreditationReportsPage.jsx") },
  // AI Agents
  { name: "Board Reports", icon: Presentation, group: "AI Agents", load: () => import("../pages/BoardReportsPage.jsx") },
  { name: "Culture Check", icon: HeartHandshake, group: "AI Agents", load: () => import("../pages/CultureCheckPage.jsx") },
  { name: "Community Feedback", icon: MessageSquareHeart, group: "AI Agents", load: () => import("../pages/CommunityFeedbackPage.jsx") },
  { name: "Document Capture", icon: ScanLine, group: "AI Agents", load: () => import("../pages/DocumentCapturePage.jsx") },
  { name: "Incident Videos", icon: Clapperboard, group: "AI Agents", load: () => import("../pages/IncidentVideosPage.jsx") },
  // Administration & Security
  { name: "Health & Exposure", icon: HeartPulse, group: "Administration & Security", load: () => import("../pages/ExposureRecordsPage.jsx") },
];

/**
 * Employee Portal pages: every member sees their own records (PARITY_PAGE_ANY_OF lists any
 * permission one needs; none = any member of a department whose plan includes the module).
 */
export const PARITY_PORTAL_ITEMS = [
  { name: "My PPE", icon: Shirt, section: "Schedule & records",
    load: () => import("../components/employee/MyPpe.jsx") },
  { name: "My Exposures", icon: Biohazard, section: "Schedule & records",
    load: () => import("../components/employee/MyExposures.jsx") },
  { name: "My Incident Responses", icon: Radio, section: "Schedule & records",
    load: () => import("../components/employee/MyIncidentResponses.jsx") },
  { name: "My After Action Reviews", icon: ClipboardList, section: "Requests",
    load: () => import("../components/employee/MyAfterActionReviews.jsx") },
  { name: "My Check-in", icon: HeartHandshake, section: "Requests",
    load: () => import("../components/employee/MyCheckIn.jsx") },
];

const lazyCache = new Map();
/** The page's component, created once (React.lazy). */
export function parityComponent(entry) {
  if (!lazyCache.has(entry.name)) lazyCache.set(entry.name, lazy(entry.load));
  return lazyCache.get(entry.name);
}

/** The plan module each page belongs to (hidden when the plan leaves it out). */
export const parityModuleOf = (name) => PARITY_NAV_MODULES[name] || "";

const withAccess = (entry) => ({ ...entry, module: parityModuleOf(entry.name), anyOf: PARITY_PAGE_ANY_OF[entry.name] || [] });
export const PARITY_PAGE_BY_NAME = Object.fromEntries(PARITY_PAGES.map((p) => [p.name, withAccess(p)]));
export const PARITY_PORTAL_BY_NAME = Object.fromEntries(PARITY_PORTAL_ITEMS.map((p) => [p.name, withAccess(p)]));

/**
 * The desktop sidebar with the parity pages added: new groups after their anchor
 * group, and each page appended to its group's items. Prevention pages are placed by
 * src/data/preventionNav.js (their own branch of the tree).
 */
export function withParityNav(groups) {
  const out = groups.map((group) => ({ ...group, items: [...(group.items || [])] }));
  for (const extra of PARITY_NAV_GROUPS) {
    if (out.some((g) => g.label === extra.label)) continue;
    const at = out.findIndex((g) => g.label === extra.after);
    out.splice(at < 0 ? out.length : at + 1, 0, { label: extra.label, description: extra.description, items: [] });
  }
  for (const page of PARITY_PAGES) {
    if (page.prevention) continue;
    const group = out.find((g) => g.label === page.group);
    if (group && !group.items.some(([name]) => name === page.name)) group.items.push([page.name, page.icon]);
  }
  return out;
}

/** Employee Portal menu with the parity pages added to their sections. */
export function withParityPortalNav(groups) {
  const out = groups.map((group) => ({ ...group, items: [...(group.items || [])] }));
  for (const item of PARITY_PORTAL_ITEMS) {
    const group = out.find((g) => g.label === item.section);
    if (group && !group.items.some(([name]) => name === item.name)) group.items.push([item.name, item.icon]);
  }
  return out;
}

