import {
  Activity,
  BookOpen,
  CalendarDays,
  Check,
  CirclePlus,
  ClipboardCheck,
  Clock3,
  FileCheck2,
  FileText,
  GraduationCap,
  Home,
  LifeBuoy,
  Mail,
  Tablet,
  Truck,
  UserRound,
  UserPlus,
  Wrench,
} from "lucide-react";
import { FORGE_ACADEMY_CLASS_SCHEDULE_URL } from "../lib/platformUrls.js";
import { PARITY_PORTAL_BY_NAME, withParityPortalNav } from "./parityModules.js";
import { PARITY_NAV_MODULES } from "./parityPermissions.js";

const baseEmployeePortalNavGroups = [
  {
    label: "",
    items: [
      ["Dashboard", Home],
      ["My Profile", UserRound],
    ],
  },
  {
    label: "Schedule & records",
    items: [
      ["My Schedule", CalendarDays],
      ["Time Card", Clock3],
      ["Daily Log", BookOpen],
      ["My Certifications", FileCheck2],
      ["My Training", Activity],
      ["Academy Class Schedule", GraduationCap, FORGE_ACADEMY_CLASS_SCHEDULE_URL],
      ["My Documents", FileText],
    ],
  },
  {
    label: "Requests",
    items: [
      ["Open Vacancies", UserPlus],
      ["Apparatus Checks", Truck],
      ["Maintenance Issues", Wrench],
    ],
  },
  {
    label: "Field tools",
    items: [
      ["Field App", Tablet],
    ],
  },
  {
    label: "Communications",
    items: [
      ["Messages", Mail],
      ["Help Desk", LifeBuoy],
    ],
  },
];

// The parity modules (docs/parity/PLAN.md) add My PPE, My Exposures, My Incident Responses,
// My After Action Reviews and My Check-in.
export const employeePortalNavGroups = withParityPortalNav(baseEmployeePortalNavGroups);

/** Employee Portal menu item -> the module it belongs to (hidden when that module is off). */
const PORTAL_ITEM_MODULES = {
  "My Schedule": "scheduling",
  "Open Vacancies": "scheduling",
  "Time Card": "timeSheets",
  "Daily Log": "dailyLog",
  "My Certifications": "certifications",
  "My Training": "training",
  "My Documents": "documents",
  "Apparatus Checks": "apparatus",
  "Maintenance Issues": "maintenance",
  Messages: "internalEmail",
  "Field App": "hydrants",
  ...Object.fromEntries(Object.keys(PARITY_PORTAL_BY_NAME).map((name) => [name, PARITY_NAV_MODULES[name]])),
};

export function filterEmployeePortalNav(
  groups = employeePortalNavGroups,
  {
    canViewInternalEmail = true,
    canViewDailyLog = true,
    canViewFieldApp = true,
    isModuleEnabled = () => true,
    academyConnected = false,
    // (key) => boolean; parity portal pages that need a permission check it.
    hasPermission = () => true,
  } = {}
) {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter(([name]) => {
        if (name === "Messages" && !canViewInternalEmail) return false;
        if (name === "Daily Log" && !canViewDailyLog) return false;
        if (name === "Field App" && !canViewFieldApp) return false;
        // Nothing to open until the department connects an Academy.
        if (name === "Academy Class Schedule" && !academyConnected) return false;
        const parity = PARITY_PORTAL_BY_NAME[name];
        if (parity?.anyOf?.length && !parity.anyOf.some((key) => hasPermission(key))) return false;
        const moduleKey = PORTAL_ITEM_MODULES[name];
        return !moduleKey || isModuleEnabled(moduleKey);
      }),
    }))
    .filter((group) => group.items.length > 0);
}
