// Run: npm run test:unit
// The parity modules' registry (docs/parity/PLAN.md) stays consistent with the
// permission list, the plan modules, the module catalog and the Firestore rules.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import {
  PARITY_MODULE_OPTIONS,
  PARITY_NAV_MODULES,
  PARITY_PAGE_ANY_OF,
  PARITY_PERMISSION_KEYS,
  PARITY_ROLE_DEFAULTS,
} from "../../src/data/parityPermissions.js";
import { PARITY_PAGES, PARITY_PORTAL_ITEMS, withParityNav } from "../../src/data/parityModules.js";
import { CREATOR_PERMISSIONS } from "../../src/data/creatorPermissions.js";
import { defaultRoles } from "../../src/data/defaultRoles.js";
import { canAccessNavItem } from "../../src/lib/permissions.js";

const require = createRequire(import.meta.url);
const catalog = require("../../functions/lib/moduleCatalog.js");
const rules = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");

describe("parity registry", () => {
  const names = [...PARITY_PAGES, ...PARITY_PORTAL_ITEMS].map((p) => p.name);

  it("gives every page a plan module and its permissions", () => {
    for (const name of names) {
      assert.ok(catalog.MODULE_KEYS.includes(PARITY_NAV_MODULES[name]), `${name}: module`);
      assert.ok(Array.isArray(PARITY_PAGE_ANY_OF[name]), `${name}: permissions`);
    }
    assert.deepEqual(Object.keys(PARITY_NAV_MODULES).sort(), [...names].sort());
  });

  it("uses only permission keys the app knows", () => {
    for (const [name, keys] of Object.entries(PARITY_PAGE_ANY_OF)) {
      for (const key of keys) assert.ok(key in CREATOR_PERMISSIONS, `${name}: unknown permission ${key}`);
    }
    for (const [roleId, perms] of Object.entries(PARITY_ROLE_DEFAULTS)) {
      for (const key of Object.keys(perms)) assert.ok(PARITY_PERMISSION_KEYS.includes(key), `${roleId}: ${key}`);
    }
  });

  it("adds the new plan modules to the catalog", () => {
    for (const { key } of PARITY_MODULE_OPTIONS) assert.ok(catalog.MODULE_KEYS.includes(key), key);
  });

  it("gives the built-in roles the parity defaults", () => {
    const chief = defaultRoles.find((r) => r.id === "fireChief");
    for (const key of PARITY_PERMISSION_KEYS) assert.equal(chief.permissions[key], true, key);
    const firefighter = defaultRoles.find((r) => r.id === "firefighter");
    assert.equal(firefighter.permissions.reportExposure, true);
    assert.notEqual(firefighter.permissions.viewExposureRecords, true);
  });

  it("puts every desktop page in a sidebar group", () => {
    const groups = withParityNav([
      { label: "Incident Reporting & NERIS", items: [] }, { label: "EMS & ePCR", items: [] },
      { label: "Apparatus & Equipment", items: [] }, { label: "Analytics & Heat Mapping", items: [] },
      { label: "Forge AI Assistant", items: [] }, { label: "Administration & Security", items: [] },
    ]);
    const placed = new Set(groups.flatMap((g) => g.items.map(([n]) => n)));
    for (const page of PARITY_PAGES.filter((p) => !p.prevention)) assert.ok(placed.has(page.name), page.name);
    assert.ok(groups.findIndex((g) => g.label === "PPE & SCBA") === groups.findIndex((g) => g.label === "Apparatus & Equipment") + 1);
  });

  it("opens pages with any one of their permissions", () => {
    assert.equal(canAccessNavItem("PPE & Gear", { servicePpe: true }), true);
    assert.equal(canAccessNavItem("PPE & Gear", { viewTraining: true }), false);
    assert.equal(canAccessNavItem("Permits", { viewInspections: true }), true);
    assert.equal(canAccessNavItem("My PPE", {}), true);
    assert.equal(canAccessNavItem("Culture Check", {}, { isCreator: true }), true);
  });

  it("read-gates every parity collection prefix in firestore.rules", () => {
    const regex = rules.match(/function isParityCollection\(collection\) \{\s*return collection\.matches\("([^"]+)"\)/)[1];
    const re = new RegExp(`^${regex}$`);
    const parityPrefixes = catalog.COLLECTION_PREFIX_MODULES.slice(catalog.COLLECTION_PREFIX_MODULES.findIndex(([p]) => p === "ppe"));
    for (const [prefix] of parityPrefixes) {
      assert.ok(re.test(`${prefix}Items`), `${prefix} is not a parity collection in the rules`);
    }
    for (const name of ["fleetAssets", "inspectionNotices", "trainingRecords", "pcrs", "emsInventoryItems"]) {
      assert.ok(!re.test(name), `${name} must not be a parity collection`);
    }
  });
});
