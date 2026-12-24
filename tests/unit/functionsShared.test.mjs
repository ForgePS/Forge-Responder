// The server copies in functions/lib/generated/ must match the browser modules they come from.
// If this fails, run `npm run build:functions-shared` and commit the result.
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildShared } from "../../scripts/build-functions-shared.mjs";

it("generated server copies are up to date", async () => {
  for (const item of await buildShared({ write: false })) {
    const committed = readFileSync(new URL(`../../${item.output}`, import.meta.url), "utf8");
    assert.equal(committed, item.code, `${item.output} is out of date: run npm run build:functions-shared`);
  }
});
