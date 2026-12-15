// Run: npm run test:unit
// The parity modules' registry (docs/parity/PLAN.md) stays consistent with the
// permission list, the plan modules, the module catalog and the Firestore rules.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import {
  PARITY_MODULE_OPTIONS,
  PARITY_NAV_MODULES,
  PARITY_PAGE_ANY_OF,
  PARITY_PERMISSION_KEYS,
  PARITY_ROLE_DEFAULTS,
} from "../../src/data/parityPermissions.js";
import { PARITY_PAGES, PARITY_PORTAL_BY_NAME, PARITY_PORTAL_ITEMS, withParityNav, withParityPortalNav } from "../../src/data/parityModules.js";
import { CREATOR_PERMISSIONS } from "../../src/data/creatorPermissions.js";
import { defaultRoles } from "../../src/data/defaultRoles.js";
import { canAccessNavItem, mergeRolePermissions } from "../../src/lib/permissions.js";

const require = createRequire(import.meta.url);
const catalog = require("../../functions/lib/moduleCatalog.js");
const rules = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");

function parityPrefixPattern() {
  return rules.match(/function isParityCollection\(collection\) \{\s*return collection\.matches\("(\([^)]+\))\.\*"\)/)[1];
}

function* walk(dirUrl) {
  for (const entry of readdirSync(dirUrl, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dirUrl);
    if (entry.isDirectory()) yield* walk(url);
    else if (/\.(c?js|mjs)$/.test(entry.name)) yield url;
  }
}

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

  it("puts every portal page in a portal section, with My After Action Reviews for any member", () => {
    const groups = withParityPortalNav([
      { label: "Schedule & records", items: [] }, { label: "Requests", items: [] },
    ]);
    const placed = new Set(groups.flatMap((g) => g.items.map(([n]) => n)));
    for (const item of PARITY_PORTAL_ITEMS) assert.ok(placed.has(item.name), item.name);
    const aar = PARITY_PORTAL_BY_NAME["My After Action Reviews"];
    assert.equal(aar.module, "nerisFireReports");
    // Participants act on their own reviews without an AAR permission (afterActionReviews mine/submitInput/updateItem).
    assert.deepEqual(aar.anyOf, []);
    assert.ok(groups.find((g) => g.label === "Requests").items.some(([n]) => n === "My After Action Reviews"));
    assert.equal(canAccessNavItem("My After Action Reviews", {}), true);
  });

  it("opens pages with any one of their permissions", () => {
    assert.equal(canAccessNavItem("PPE & Gear", { servicePpe: true }), true);
    assert.equal(canAccessNavItem("PPE & Gear", { viewTraining: true }), false);
    assert.equal(canAccessNavItem("Permits", { viewInspections: true }), true);
    assert.equal(canAccessNavItem("My PPE", {}), true);
    assert.equal(canAccessNavItem("Culture Check", {}, { isCreator: true }), true);
  });

  it("offers My Exposures to every member (own records are a right), hidden only when the plan leaves out Personnel", () => {
    // The server's exposureMemberHistory serves any active member their own records, so the
    // portal menu (filterEmployeePortalNav checks PARITY_PORTAL_BY_NAME[name].anyOf, then the
    // module) must not ask for reportExposure: read-only members were offered it and refused.
    const entry = PARITY_PORTAL_BY_NAME["My Exposures"];
    assert.deepEqual(entry.anyOf, []);
    assert.equal(entry.module, "personnel");
    const readOnly = mergeRolePermissions(["readOnly"]);
    assert.notEqual(readOnly.reportExposure, true);
    assert.equal(canAccessNavItem("My Exposures", readOnly), true);
    assert.equal(canAccessNavItem("My Exposures", {}), true);
  });

  it("read-gates every parity collection prefix in firestore.rules", () => {
    const re = new RegExp(`^${parityPrefixPattern()}.*$`);
    const parityPrefixes = catalog.COLLECTION_PREFIX_MODULES.slice(catalog.COLLECTION_PREFIX_MODULES.findIndex(([p]) => p === "ppe"));
    for (const [prefix] of parityPrefixes) {
      assert.ok(re.test(`${prefix}Items`), `${prefix} is not a parity collection in the rules`);
    }
    for (const name of ["fleetAssets", "inspectionNotices", "trainingRecords", "pcrs", "emsInventoryItems"]) {
      assert.ok(!re.test(name), `${name} must not be a parity collection`);
    }
    // A misnamed collection is still caught (and closed) rather than left to the tenant catch-all.
    assert.ok(re.test("boardReports"));
  });

  it("names every collection the parity callables use with a prefix and a capital letter", () => {
    const prefixed = new RegExp(`^${parityPrefixPattern()}`);
    const named = new RegExp(`^${parityPrefixPattern()}[A-Z][A-Za-z0-9]*$`);
    const found = new Set();
    for (const file of walk(new URL("../../functions/lib/parity/", import.meta.url))) {
      const code = readFileSync(file, "utf8");
      for (const m of code.matchAll(/departments\/\$\{[^}]+\}\/([A-Za-z]+)(?:\$\{([A-Za-z]+)\})?/g)) {
        if (m[2]) continue; // a prefix plus a computed suffix (checked where the suffixes are listed)
        found.add(m[1]);
      }
    }
    // Existing collections the parity modules read (trainingRecords, pcrs, ...) are not theirs to name.
    const own = [...found].filter((name) => prefixed.test(name));
    assert.ok(own.length > 20, `only ${own.length} parity collections found`);
    const bad = own.filter((name) => !named.test(name));
    assert.deepEqual(bad, []);
  });
});
