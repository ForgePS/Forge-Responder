import {
  ClipboardCheck,
  FileBarChart2,
  Landmark,
  PackageSearch,
  Pill,
  Settings2,
  Wrench,
} from "lucide-react";
import { groupHasNavTree, groupNavLeavesAsItems } from "../lib/navTree.js";

/**
 * How the desktop sidebar is organized: sections by task, the pages people open
 * most at the top of each, and rarely used pages in collapsible sub-groups.
 *
 * Pages themselves (name, icon, link) are declared in App.jsx's baseNavGroups and
 * src/data/parityModules.js; this file only says where each one goes. A page that
 * isn't placed here still shows, in a "More" section at the end (and the
 * sidebarLayout unit test fails), so a new page never silently disappears.
 *
 * Section entry:
 *   { label, description, items: [name | { branch, id, icon, items: [name] }] }
 *   { label, description, treeFrom: "<label in the source menu>" }  keeps that tree as is
 */
export const SIDEBAR_LAYOUT = [
  {
    label: "Home",
    description: "Your department at a glance, messages and help.",
    items: ["Dashboard", "Messages", "Digital Dashboard", "Help Desk"],
  },
  // Responder Hub (your own schedule, time and requests) is inserted here by App.jsx.
  {
    label: "Incidents",
    description: "Fire reports, the daily log, reviews and investigations.",
    items: ["NERIS Fire Reports", "Daily Log", "After Action Reviews", "Fire Investigations", "Dispatch Audio"],
  },
  {
    label: "EMS",
    description: "Patient care reports, protocols, medications and supplies.",
    items: [
      "Patient Care Reports",
      "EMS Check-offs",
      "EMS Protocols",
      {
        branch: "Medications & Supplies",
        id: "sb-ems-supplies",
        icon: Pill,
        items: ["EMS Medications", "Controlled Substances", "EMS Supply Inventory", "EMS Equipment"],
      },
      "EMS Performance",
    ],
  },
  {
    label: "Apparatus & Fleet",
    description: "Daily readiness, defects, work orders, maintenance and testing.",
    items: [
      "Readiness Board",
      "Apparatus",
      "Fleet Defects",
      "Fleet Work Orders",
      {
        branch: "Maintenance & Testing",
        id: "sb-fleet-maintenance",
        icon: Wrench,
        items: ["Maintenance Dashboard", "PM Forecast", "Fleet Tests", "Hose Testing", "Fuel & Energy"],
      },
      {
        branch: "Assets & Inventory",
        id: "sb-fleet-assets",
        icon: PackageSearch,
        items: ["All Fleet Assets", "Assets"],
      },
      {
        branch: "Fleet Management",
        id: "sb-fleet-management",
        icon: Landmark,
        items: [
          "Fleet Dashboard",
          "Fleet Operations",
          "Components & Warranty",
          "Accident & Risk",
          "Fleet Procurement",
          "Cost & Replacement",
          "Vendor Portal",
          "Reporting & Automation",
          "Fleet Hardening",
        ],
      },
      {
        branch: "Setup",
        id: "sb-fleet-setup",
        icon: Settings2,
        items: ["Apparatus Check Setup", "Fleet Configuration Studio"],
      },
    ],
  },
  {
    label: "PPE & SCBA",
    description: "Turnout gear and SCBA: inventory, cleaning, inspections and testing.",
    items: ["PPE & Gear", "SCBA"],
  },
  {
    label: "Fire Prevention",
    description: "Occupancies, inspections, code enforcement, permits and hydrants.",
    treeFrom: "Occupancies & Fire Inspections",
  },
  {
    label: "Preplans",
    description: "Building preplans: create, review and use them on scene.",
    items: [
      "Preplan Dashboard",
      "All Preplans",
      "My Preplans",
      "New Preplan",
      "Nearby Preplans",
      "Target Hazards",
      "Incident Preplans",
      {
        branch: "Review Workflow",
        id: "sb-preplan-review",
        icon: ClipboardCheck,
        items: ["Preplan Work Queue", "Field Surveys", "Draft Preplans", "Awaiting Review", "Approved Preplans"],
      },
      {
        branch: "Templates & Reports",
        id: "sb-preplan-setup",
        icon: FileBarChart2,
        items: ["Templates", "Preplan Reports", "Preplan Offline", "QR Scan"],
      },
    ],
  },
  {
    label: "Training",
    description: "Training records, live fire, certifications and Academy classes.",
    items: ["Training", "Live Fire", "Certifications", "Academy Class Schedule"],
  },
  {
    label: "Personnel & Scheduling",
    description: "Roster, staffing schedule, time sheets and health records.",
    items: ["Personnel", "Scheduling", "Time Sheets", "Health & Exposure"],
  },
  {
    label: "Documents & Forms",
    description: "SOGs, policies, forms and uploaded files.",
    items: ["SOGs / Policies", "Forms", "Digital Forms", "Uploads"],
  },
  {
    label: "Analytics & Reports",
    description: "Incident trends, response times, heat maps and accreditation.",
    items: ["Analytics", "NERIS Analytics", "Response Performance", "Heat Zone Analytics", "Accreditation & ISO"],
  },
  {
    label: "Forge AI",
    description: "Ask Forge AI, and AI tools for reports, documents and video.",
    items: ["Forge AI", "Board Reports", "Document Capture", "Incident Videos", "Culture Check", "Community Feedback"],
  },
  {
    label: "Administration",
    description: "Department settings, users and permissions.",
    items: ["System Admin", "Creator Console"],
  },
];

/** Label of the section Responder Hub follows. */
export const SIDEBAR_HOME_LABEL = "Home";

/**
 * Rebuild `sourceGroups` (the page declarations) into the layout above.
 * Sections become trees when they have sub-groups; pages the layout doesn't
 * name end up in "More", so nothing is lost.
 */
export function organizeSidebar(sourceGroups = [], layout = SIDEBAR_LAYOUT) {
  const leaves = new Map();
  for (const group of sourceGroups) {
    for (const [name, icon, externalUrl] of groupNavLeavesAsItems(group)) {
      if (!leaves.has(name)) leaves.set(name, { name, icon, ...(externalUrl ? { externalUrl } : {}) });
    }
  }
  const placed = new Set();
  const take = (name) => {
    const leaf = leaves.get(name);
    if (!leaf || placed.has(name)) return null;
    placed.add(name);
    return leaf;
  };

  const out = [];
  for (const section of layout) {
    if (section.treeFrom) {
      const source = sourceGroups.find((group) => group.label === section.treeFrom);
      if (!source) continue;
      groupNavLeavesAsItems(source).forEach(([name]) => placed.add(name));
      out.push({ ...source, label: section.label, description: section.description });
      continue;
    }
    const nodes = section.items
      .map((entry) => {
        if (typeof entry === "string") return take(entry);
        const children = entry.items.map(take).filter(Boolean);
        return children.length ? { id: entry.id, label: entry.branch, icon: entry.icon, children } : null;
      })
      .filter(Boolean);
    if (!nodes.length) continue;
    const isTree = nodes.some((node) => Array.isArray(node.children));
    out.push(isTree
      ? { label: section.label, description: section.description, tree: nodes, items: [] }
      : { label: section.label, description: section.description, items: nodes.map(toItem) });
  }

  const unplaced = [...leaves.values()].filter((leaf) => !placed.has(leaf.name));
  if (unplaced.length) {
    out.push({ label: "More", description: "Other pages.", items: unplaced.map(toItem) });
  }
  return out;
}

function toItem(leaf) {
  return leaf.externalUrl ? [leaf.name, leaf.icon, leaf.externalUrl] : [leaf.name, leaf.icon];
}

/** Every page name the sidebar offers, in menu order. */
export function sidebarPageNames(groups = []) {
  return groups.flatMap((group) => groupNavLeavesAsItems(group).map(([name]) => name));
}

/** Other words people use for a page, so "Find a page" finds it. */
export const SIDEBAR_SEARCH_KEYWORDS = {
  "NERIS Fire Reports": "incident report nfirs run report",
  "Patient Care Reports": "pcr epcr patient chart ems report",
  "Controlled Substances": "narcotics drugs ledger",
  "EMS Medications": "drugs meds",
  "Readiness Board": "apparatus checks truck check rig check",
  Apparatus: "trucks engines rigs vehicles units",
  "Fleet Defects": "broken repair problem",
  "Fleet Work Orders": "repair mechanic shop",
  "PPE & Gear": "turnout bunker gear",
  Personnel: "roster members staff employees users",
  Scheduling: "shifts staffing calendar",
  "Time Sheets": "payroll hours time card",
  "SOGs / Policies": "sop guidelines policy",
  "Heat Zone Analytics": "heat map call density",
  "System Admin": "settings configuration permissions roles",
  "Help Desk": "support ticket help",
  "Hydrant Overview": "hydrants water",
  "Live Fire": "burn training live burn",
  "Health & Exposure": "exposure cancer health records",
};

/**
 * Pages in `groups` matching `query`, best first. Every word must match the page's
 * name, its label, its section or its keywords; names that start with the query lead.
 * @returns {{ name: string, label: string, icon: any, externalUrl?: string, section: string }[]}
 */
export function searchSidebar(groups = [], query = "", limit = 12) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const q = words.join(" ");
  const seen = new Set();
  const results = [];
  for (const group of groups) {
    const leaves = groupHasNavTree(group)
      ? leavesWithTrail(group.tree)
      : (group.items || []).map(([name, icon, externalUrl]) => ({ name, icon, externalUrl, trail: [] }));
    for (const leaf of leaves) {
      if (!leaf?.name || seen.has(leaf.name)) continue;
      const label = leaf.label || leaf.name;
      const title = `${label} ${leaf.name}`.toLowerCase();
      const where = [group.label, ...leaf.trail].filter(Boolean);
      const haystack = `${title} ${where.join(" ")} ${SIDEBAR_SEARCH_KEYWORDS[leaf.name] || ""}`.toLowerCase();
      if (!words.every((word) => haystack.includes(word))) continue;
      seen.add(leaf.name);
      const rank = label.toLowerCase().startsWith(q) ? 0
        : title.split(/[^a-z0-9]+/).some((part) => part.startsWith(words[0])) ? 1
        : title.includes(q) ? 2 : 3;
      results.push({ name: leaf.name, label, icon: leaf.icon, externalUrl: leaf.externalUrl, section: where.join(" › "), rank });
    }
  }
  return results
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ rank, ...rest }) => rest);
}

/** Tree leaves with the labels of the sub-groups above them. */
function leavesWithTrail(tree, trail = []) {
  return (tree || []).flatMap((node) => (Array.isArray(node.children)
    ? leavesWithTrail(node.children, [...trail, node.label])
    : node?.name ? [{ ...node, trail }] : []));
}
