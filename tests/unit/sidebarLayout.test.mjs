// Run: npm run test:unit
// The sidebar layout (src/data/sidebarLayout.js) places every page exactly once,
// and "Find a page" finds pages by name, section and everyday words.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SIDEBAR_HOME_LABEL,
  SIDEBAR_LAYOUT,
  organizeSidebar,
  searchSidebar,
  sidebarPageNames,
} from "../../src/data/sidebarLayout.js";
import { PARITY_PAGES } from "../../src/data/parityModules.js";
import { PREPLAN_NAV_ITEMS, PREVENTION_NAV_TREE, flattenNavLeaves } from "../../src/data/preventionNav.js";

const Icon = () => null;

/** The page names App.jsx declares in baseNavGroups (read from its source: it is JSX). */
function appBaseNavPageNames() {
  const app = readFileSync(new URL("../../src/App.jsx", import.meta.url), "utf8");
  const start = app.indexOf("const baseNavGroups = [");
  const end = app.indexOf("\n];", start);
  assert.ok(start > 0 && end > start, "baseNavGroups found in App.jsx");
  return [...app.slice(start, end).matchAll(/\[\s*"([^"]+)",\s*[A-Z]\w*/g)].map((match) => match[1]);
}

function layoutNames(layout = SIDEBAR_LAYOUT) {
  return layout.flatMap((section) => (section.items || []).flatMap((entry) => (typeof entry === "string" ? [entry] : entry.items)));
}

describe("sidebar layout", () => {
  it("names each page once", () => {
    const names = layoutNames();
    const dupes = names.filter((name, index) => names.indexOf(name) !== index);
    assert.deepEqual(dupes, []);
  });

  it("places every page the app declares (none fall into More)", () => {
    const declared = new Set([
      ...appBaseNavPageNames(),
      ...PARITY_PAGES.filter((page) => !page.prevention).map((page) => page.name),
      ...PREPLAN_NAV_ITEMS.map((leaf) => leaf.name),
    ]);
    const placed = new Set(layoutNames());
    const preventionLeaves = new Set(flattenNavLeaves(PREVENTION_NAV_TREE).map((leaf) => leaf.name));
    const missing = [...declared].filter((name) => !placed.has(name) && !preventionLeaves.has(name));
    assert.deepEqual(missing, [], "add these pages to SIDEBAR_LAYOUT");
    const stale = [...placed].filter((name) => !declared.has(name));
    assert.deepEqual(stale, [], "these layout names are not pages");
  });

  it("starts with Home, which Responder Hub follows", () => {
    assert.equal(SIDEBAR_LAYOUT[0].label, SIDEBAR_HOME_LABEL);
  });
});

describe("organizeSidebar", () => {
  const source = [
    { label: "A", items: [["One", Icon], ["Two", Icon], ["Link", Icon, "https://example.test"]] },
    { label: "Tree", tree: [{ id: "b", label: "B", children: [{ name: "Leaf", icon: Icon }] }], items: [] },
    { label: "B", items: [["Three", Icon], ["Stray", Icon]] },
  ];
  const layout = [
    { label: "First", description: "d1", items: ["Three", "One", "Link"] },
    { label: "Grouped", description: "d2", items: ["Two", { branch: "Sub", id: "sub", icon: Icon, items: ["Missing"] }] },
    { label: "Nested", description: "d3", items: [{ branch: "Sub2", id: "sub2", icon: Icon, items: ["Two", "Nope"] }] },
    { label: "Kept", description: "d4", treeFrom: "Tree" },
  ];
  const out = organizeSidebar(source, layout);

  it("orders pages as the layout says and keeps links", () => {
    assert.deepEqual(out[0].items.map(([name]) => name), ["Three", "One", "Link"]);
    assert.equal(out[0].items[2][2], "https://example.test");
  });

  it("drops empty sub-groups and keeps a section flat without them", () => {
    assert.equal(out[1].label, "Grouped");
    assert.equal(out[1].tree, undefined);
    assert.deepEqual(out[1].items.map(([name]) => name), ["Two"]);
  });

  it("drops a section whose pages are all placed already", () => {
    assert.ok(!out.some((group) => group.label === "Nested"));
  });

  it("keeps a source tree under its new label", () => {
    const kept = out.find((group) => group.label === "Kept");
    assert.equal(kept.description, "d4");
    assert.equal(kept.tree[0].children[0].name, "Leaf");
  });

  it("puts pages the layout misses in More", () => {
    assert.deepEqual(out.at(-1), { label: "More", description: "Other pages.", items: [["Stray", Icon]] });
    assert.deepEqual(sidebarPageNames(out), ["Three", "One", "Link", "Two", "Leaf", "Stray"]);
  });

  it("builds sub-groups as tree branches", () => {
    const tree = organizeSidebar(source, [{ label: "S", items: ["One", { branch: "Sub", id: "sub", icon: Icon, items: ["Two"] }] }]);
    assert.deepEqual(tree[0].tree.map((node) => node.name || node.label), ["One", "Sub"]);
    assert.equal(tree[0].tree[1].children[0].name, "Two");
  });
});

describe("searchSidebar", () => {
  const groups = [
    { label: "EMS", items: [["Patient Care Reports", Icon], ["Controlled Substances", Icon]] },
    { label: "Apparatus & Fleet", items: [["Readiness Board", Icon], ["Apparatus", Icon]] },
    { label: "Fire Prevention", tree: [{ id: "h", label: "Hydrants", children: [{ name: "Open Damage Reports", label: "Not Sent Yet", icon: Icon }] }], items: [] },
  ];

  it("returns nothing for an empty query", () => {
    assert.deepEqual(searchSidebar(groups, "  "), []);
  });

  it("puts names that start with the query first", () => {
    assert.deepEqual(searchSidebar(groups, "app").map((r) => r.name), ["Apparatus", "Readiness Board"]);
  });

  it("matches everyday words and the section", () => {
    assert.equal(searchSidebar(groups, "narcotics")[0].name, "Controlled Substances");
    assert.equal(searchSidebar(groups, "pcr")[0].name, "Patient Care Reports");
    assert.deepEqual(searchSidebar(groups, "ems").map((r) => r.name), ["Patient Care Reports", "Controlled Substances"]);
  });

  it("needs every word to match, and shows a leaf's display label", () => {
    const [hit] = searchSidebar(groups, "not sent");
    assert.equal(hit.name, "Open Damage Reports");
    assert.equal(hit.label, "Not Sent Yet");
    assert.equal(hit.section, "Fire Prevention › Hydrants");
    assert.deepEqual(searchSidebar(groups, "patient zebra"), []);
  });

  it("finds pages by the sub-group they sit in", () => {
    assert.deepEqual(searchSidebar(groups, "hydrant").map((r) => r.name), ["Open Damage Reports"]);
  });
});
