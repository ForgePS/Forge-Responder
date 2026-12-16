// Creator Console export/usage: which Storage folders count as one department's files
// (functions/lib/departmentFiles.js), checked against storage.rules.
// Run: npm run test:unit
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { departmentFilePrefixes } = require("../../functions/lib/departmentFiles.js");

const under = (path, id) => departmentFilePrefixes(id).some((prefix) => path.startsWith(prefix));

describe("departmentFilePrefixes", () => {
  it("covers the main app and parity module folders", () => {
    const prefixes = departmentFilePrefixes("abc");
    assert.ok(prefixes.includes("departments/abc/"));
    assert.ok(prefixes.includes("parity/abc/"));
    assert.ok(prefixes.every((p) => p.endsWith("/abc/")), "every prefix ends in the id and a slash");
  });

  it("includes every parity module's files", () => {
    for (const path of [
      "parity/abc/ppe/items/i1/photo.jpg",
      "parity/abc/ppe/reports/u1/damage.jpg",
      "parity/abc/ppe/workOrders/w1/invoice.pdf",
      "parity/abc/exposures/u1/r1/file.pdf",
      "parity/abc/exposures/unlinked/r1/file.pdf",
      "parity/abc/incidentReviews/investigations/c1/evidence.jpg",
      "parity/abc/incidentReviews/afterActions/a1/notes.pdf",
      "parity/abc/permits/planReviews/s1/set.pdf",
      "parity/abc/controlledSubstances/e1/receipt.pdf",
      "parity/abc/performance/exhibits/x.pdf",
      "parity/abc/reportAgents/dispatchAudio/rec1/audio.mp3",
      "parity/abc/aiStudio/captures/c1/source.pdf",
    ]) assert.ok(under(path, "abc"), path);
  });

  it("never matches another department whose id shares a prefix", () => {
    assert.ok(!under("parity/abcd/ppe/items/i1/photo.jpg", "abc"));
    assert.ok(!under("departments/abcd/logo.png", "abc"));
    assert.ok(!under("parity/ab/ppe/items/i1/photo.jpg", "abc"));
    assert.ok(!under("exports/abc/abc-1.json", "abc"), "earlier exports are not re-listed");
  });

  it("rejects empty ids and ids with a slash", () => {
    assert.throws(() => departmentFilePrefixes(""));
    assert.throws(() => departmentFilePrefixes("abc/def"));
  });

  it("covers every storage.rules folder keyed by department id", () => {
    const rules = readFileSync(new URL("../../storage.rules", import.meta.url), "utf8");
    const roots = new Set([...rules.matchAll(/match \/([A-Za-z]+)\/\{departmentId\}\//g)].map((m) => m[1]));
    assert.ok(roots.has("parity") && roots.has("departments"));
    for (const root of roots) {
      assert.ok(departmentFilePrefixes("abc").includes(`${root}/abc/`), `storage.rules folder ${root}/{departmentId}/ is exported`);
    }
  });
});
